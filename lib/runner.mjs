import {chromium, firefox, webkit} from '@playwright/test';
import {join, resolve} from 'node:path';
import {availableParallelism, loadavg, platform, arch} from 'node:os';
import {existsSync, mkdirSync} from 'node:fs';
import {target} from './target.mjs';
import {clean, digest, pool, runCase, write, inspectAccessibility} from './browser.mjs';
import {explore, frontier} from './explore.mjs';
import {loadTest} from './load.mjs';
import {clippedLabels, textSpills} from './layout.mjs';
import {customJourney, customSteps} from './custom.mjs';
import {walk} from './simulate.mjs';
import {minimize} from './minimize.mjs';
import {sameScope} from './continuation.mjs';
import {promote} from './programs.mjs';
import {createDecisionPool} from './learning/decision-pool.mjs';
import {timeline, settle} from './timing.mjs';

const engines = {chromium, firefox, webkit};
const reviewNotes = new Set(['console','transport','focus','drift','dialog-hidden','tab','notice','spill','visual-review']);

async function learningCase(t, app, settings, out, attempt, signal) {
  const {job, page, step, result} = t;
  const dir = join(out, job.id + '-' + attempt);
  await customJourney(t, {...app, path: job.entryPath ?? job.mission?.path ?? app.path});
  const {learn, replay} = await import('./learning/index.mjs');
  const args = {page, dir, onStep:step, onAction:t.action, onScreen:t.screen, onNavigation:t.navigation, signal};
  mkdirSync(dir, {recursive: true, mode: 0o700});
  try {
    const answer = job.suite === 'learn'
      ? await learn({...args, mission: job.mission, settings})
      : await replay({...args, program: job.program});
    result.learning = answer.summary;
    if (answer.program) result.discoveredProgram = answer.program;
  } catch (error) {
    result.learning = error.summary;
    if (error.program) result.discoveredProgram = error.program;
    if (job.suite === 'learn' && (!error.summary || error.summary.status === 'incomplete')) {
      result.learnerIncomplete = true;
      result.notes.push({type: 'exploration', detail: clean(error.message)});
    } else {
      error.labType ??= 'Verification';
      throw error;
    }
  } finally {
    for (const warning of result.learning?.warnings ?? []) {
      result.notes.push({type:'visual-review', detail:clean(warning)});
    }
    for (const file of ['program.json','learning.json','visual-review.png']) {
      if (existsSync(join(dir,file))) result.artifacts.push(job.id + '-' + attempt + '/' + file);
    }
  }
}

function action(job, app, settings, out, attempt, signal) {
  const start = t => customJourney(t, app);
  if (job.suite === 'learn' || job.suite === 'program') {
    return t => learningCase(t, app, settings, out, attempt, signal);
  }
  if (job.suite === 'explore') return t => explore(t, start);
  if (job.suite === 'simulate') return t => walk(t, app.model, {
    start: () => start(t),
    act: move => customSteps(t, app.model.states[move.from].on[move.action].steps, app.model.example),
    check: state => customSteps(t, app.model.states[state].checks, app.model.example),
  });
  if (job.suite === 'audit') return async t => {
    await start(t);
    await t.step('Check WCAG rules on the rendered page', async () => {
      await t.page.evaluate(() => document.fonts.ready);
      const audit = t.result.audit = await inspectAccessibility(t.page);
      audit.clipped = await clippedLabels(t.page);
      audit.spills = await textSpills(t.page);
      for (const {label,pixels,role} of audit.spills) {
        t.result.notes.push({type:'spill', detail: label + ' extends ' + pixels + ' px past its ' + role + '.'});
      }
      for (const {label,pixels} of audit.clipped) {
        t.result.notes.push({type:'clip', detail: label + ' clips about ' + pixels + ' pixels of text.'});
      }
      if (audit.violations.length || audit.clipped.length || audit.spills.length) await t.shot('scan', true);
    });
  };
  return start;
}

function publicRow(row) {
  const {state, discoveredProgram, learnerIncomplete, mission, program, ...evidence} = row;
  return state ? {...evidence, stateId: state.id} : evidence;
}

export async function run(plan, options, app, out, externalSignal) {
  const started = new Date();
  const start = performance.now();
  const all = [...plan.jobs, ...plan.lanes];
  const browsers = {};
  const environment = {platform:platform(), arch:arch(), node:process.version, cpus:availableParallelism(), loadAtStart:loadavg()[0]};
  const data = {started:started.toISOString(), environment, options, sites:{}, rows:[], coverage:[], load:[]};
  const hosted = plan.jobs.some(job => job.suite === 'learn') &&
    [options.provider,options.reviewer].some(model => model && !['offline','off'].includes(model));
  const decisionPool = hosted ? createDecisionPool({
    concurrency:options.providerJobs, coalesce:options['coalesce-decisions'],
  }) : undefined;
  const providerStop = hosted ? new AbortController() : undefined;
  const signal = providerStop && externalSignal ? AbortSignal.any([providerStop.signal,externalSignal])
    : providerStop?.signal ?? externalSignal;
  const life = timeline(data,start);
  const errors = [];
  const save = () => {
    if (decisionPool) data.decisionRequests = decisionPool.stats();
    write(join(out, 'results.json'), data);
  };
  mkdirSync(join(out, 'cases'), {recursive:true, mode:0o700});
  let site;
  let count = 0;
  const settings = {provider:options.provider, reviewer:options.reviewer, routerModel:options.routerModel, maxSteps:options.maxSteps, decisionPool};

  async function one(job) {
    const browser = browsers[job.browser];
    const input = {job, app:options.app, revision:site.meta.revision};
    const casePath = join(out, 'cases', job.id + '.json');
    write(casePath, input);
    const attempt = async (number, current = job) => {
      const trace = options.trace === 'all' || options.trace === 'failures' || (number > 1 && options.trace === 'retry');
      const result = await runCase(browser, site, current, out, action(current, app, settings, out, number, signal), {
        trace, shots:options.shots, retainAll:options.trace === 'all', attempt:number, timeout:options.timeout,
      });
      if (result.learnerIncomplete && result.status === 'pass') result.status = 'incomplete';
      return result;
    };
    const row = await attempt(1);
    const saveCheck = other => {
      const {status, issues, durationMs, artifacts, learning, performance} = other;
      row.recheck = {status, issues, durationMs, artifacts, learning, performance};
    };
    const hasProgram = row.discoveredProgram?.steps?.length
      || (row.status === 'pass' && row.discoveredProgram?.allowInitial);
    if (job.suite === 'learn' && hasProgram) {
      const program = row.discoveredProgram;
      const entryPath = job.mission.path ?? app.path ?? '/';
      const {mission, ...base} = job;
      const compiled = {...base, suite:'program', program, entryPath};
      const record = {userLabProgram:1, title:job.title, path:entryPath, program};
      const where = join(out, 'programs');
      mkdirSync(where, {recursive:true, mode:0o700});
      row.programFile = 'programs/' + job.id + '.json';
      write(join(out, row.programFile), record);
      write(casePath, {...input, job:compiled});
      if (!signal?.aborted && (row.status === 'pass' || options.recheck)) {
        const other = await attempt(2, compiled);
        saveCheck(other);
        if (row.status === 'pass' && other.status === 'pass' && row.learning?.status === 'pass'
            && other.learning?.status === 'pass' && options.library !== 'off') {
          row.libraryId = promote(resolve(options.library), {program, app, profile:resolve(options.app), job, path:entryPath});
        } else if ((row.status === 'pass') !== (other.status === 'pass')) {
          row.status = 'unstable';
        }
      }
    } else if (!signal?.aborted && row.status === 'fail' && options.recheck && job.suite !== 'learn') {
      const other = await attempt(2);
      saveCheck(other);
      if (other.status === 'pass') row.status = 'unstable';
      if (options.minimize && job.suite === 'simulate' && other.status === 'fail') {
        const reduced = await minimize(job, row, other, (candidate, number) => attempt(number, candidate), signal);
        if (reduced) {
          row.reduction = reduced.summary;
          if (reduced.summary.replay) write(join(out, reduced.summary.replay), {...input, job:reduced.job});
        }
      }
    }
    if (row.status === 'pass' && (row.audit?.violations.length || row.audit?.clipped.length
        || row.noEffect || row.notes.some(note => reviewNotes.has(note.type)))) row.status = 'review';
    write(join(out, 'cases', job.id + '.result.json'), publicRow(row));
    console.log(String(++count).padStart(3), row.status.padEnd(10), job.browser, job.device, job.title,
      row.durationMs + 'ms', row.issues[0]?.type ?? '');
    return row;
  }

  try {
    const prepareSite = async () => {
      site = await life.measure('startup','site.custom',()=>target(app));
      data.sites.custom = site.meta;
      console.log('Ready', app.name, site.meta.revision, site.meta.mode);
    };
    const launches = Array.from(new Set(all.map(job => job.browser)), async name => {
      browsers[name] = await life.measure('startup','browser.'+name,()=>engines[name].launch({headless:true}));
    });
    await settle([...launches, prepareSite()]);
    data.startupMs = Math.round(performance.now() - start);
    if (plan.extension) {
      const changed = ['revision', 'product'].some(key => plan.extension.builds.custom?.[key] !== site.meta[key]);
      data.extension = {...plan.extension, changed:changed ? ['custom'] : []};
    }
    const time = performance.now();
    const checkpointEvery = options.jobs * 10;
    const runBatch = async batch => {
      const earlier = data.rows;
      const rows = Array(batch.length);
      let finished = 0;
      const record = () => { data.rows = earlier.concat(rows.filter(Boolean).map(publicRow)); };
      try {
        await pool(batch, options.jobs, async (job, index) => {
          rows[index] = await one(job);
          if (++finished % checkpointEvery === 0 && finished < batch.length) {
            record();
            save();
          }
        }, signal);
      } finally {
        // Keep results from finished visits even if a sibling failed or stopped.
        record();
      }
      save();
      return rows.filter(Boolean);
    };
    if (plan.jobs.length && !signal?.aborted) await runBatch(plan.jobs);
    const lanes = plan.lanes.map((lane, index) => {
      const history = plan.history?.[index];
      const graph = frontier(lane.seed, options.depth, history?.previous);
      if (history) for (const row of history.sources) graph.observe(row);
      return {lane, graph, remaining:options.budget, previous:history?.previous};
    });
    let wave = lanes.map(l => ({...l.lane, actions:[]}));
    while (wave.length && !signal?.aborted) {
      const batch = wave.map(job => ({...job, id:'explore-' + digest(job),
        title:job.title + (job.actions.length ? ' → ' + job.actions.at(-1).label : '')}));
      for (const row of await runBatch(batch)) lanes.find(l => sameScope(l.lane, row)).graph.observe(row);
      wave = [];
      for (const lane of lanes) {
        for (const edge of lane.graph.take(Math.min(8, lane.remaining))) {
          wave.push({...lane.lane, ...edge});
          lane.remaining--;
        }
      }
      data.coverage = lanes.map(l => ({...l.lane, states:l.graph.states(), ...(l.previous ? {previous:l.previous} : {})}));
    }
    data.browserMs = Math.round(performance.now() - time);
    if (plan.load.length && !signal?.aborted) data.load.push(await loadTest(site, options, out));
  } catch (error) {
    errors.push(error);
    data.interrupted = true;
    providerStop?.abort(error);
  } finally {
    const began = performance.now();
    const results = await Promise.allSettled([
      ...(decisionPool ? [life.measure('cleanup','providers',()=>decisionPool.onIdle())] : []),
      ...Object.entries(browsers).map(([name,browser]) => life.measure('cleanup','browser.'+name,()=>browser.close())),
    ]);
    if (site) results.push(...await Promise.allSettled([life.measure('cleanup','site.custom',()=>site.close())]));
    const cleanupErrors = results.filter(result => result.status === 'rejected');
    data.cleanupMs = Math.round(performance.now() - began);
    data.cleanupErrors = cleanupErrors.length;
    if (cleanupErrors.length) {
      data.interrupted = true;
      errors.push(...cleanupErrors.map(result => result.reason));
    }
    environment.loadAtEnd = loadavg()[0];
    data.wallMs = Math.round(performance.now() - start);
    if (!data.interrupted) data[externalSignal?.aborted ? 'stopped' : 'completed'] = new Date().toISOString();
    try { save(); } catch (error) { errors.push(error); }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors,'User Lab run failed. '+String(errors[0]?.message??''));
  return data;
}
