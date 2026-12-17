#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {providerRoutes} from './lib/learning/providers.mjs';
import {resolve, relative, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync, existsSync, readdirSync} from 'node:fs';
import {merge} from './lib/merge.mjs';
import {project} from './lib/custom.mjs';
import {plan} from './lib/plan.mjs';
import {continueFrom} from './lib/continuation.mjs';
import {run} from './lib/runner.mjs';
import {readJSON} from './lib/serve.mjs';
import {report} from './lib/report.mjs';
import {compare, findingsToRerun, recorded} from './lib/compare.mjs';
import {write} from './lib/browser.mjs';
import {unpack} from './lib/programs.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const flags = {
  suite:'', browsers:'chromium', devices:'desktop,phone', app:'', only:'', out:'', trace:'failures', shard:'',
  replay:'', program:'', rerun:'', extend:'', compare:'', report:'', merge:'', library:'',
  provider:'offline', reviewer:'off', routerModel:'', maxSteps:6, providerJobs:4,
  jobs:4, seed:42, repeat:1, steps:8, timeout:12000, depth:2, budget:12, iterations:500, vus:8, p95:0, readyMs:0,
};
const help = [
  'User Lab · browser QA for applications',
  '',
  'node cli.mjs --app examples/learning.json --suite learn',
  'node cli.mjs --app examples/retry.json --suite journeys',
  '',
  '--suite journeys,explore,simulate,variants,readiness,audit,load,learn',
  '--only recovery             restrict journeys to IDs in the app profile',
  '--devices desktop,phone    desktop, phone, small, tablet',
  '--browsers chromium        chromium, firefox, webkit',
  '--jobs 4 --seed 42 --repeat 1 --timeout 12000 --shard 1/3',
  '--trace failures           failures, all, retry, off',
  '--shots --minimize --no-recheck',
  '--steps 8                  actions per simulated session',
  '--budget 12 --depth 2       branch budget and depth for control exploration',
  '--readyMs 0                 optional readiness budget in milliseconds',
  '--provider offline          offline, gemini, openrouter, openai, jev, consult',
  '--routerModel <id>          OpenRouter Decisions model for this run',
  '--reviewer off              off, jev, gemini, openrouter, openai',
  '--providerJobs 4            concurrent hosted decision requests per run',
  '--coalesce-decisions         share identical pending votes within a run',
  '--maxSteps 6                action budget for each learning mission',
  '--library .user-lab/programs local program library, or off',
  '--program file.json         replay a compiled journey without a model',
  '--out runs/check            output directory for the report and case evidence',
  '--replay runs/check/cases/<id>.json  replay one recorded case',
  '--rerun runs/check          replay flagged cases and compare outcomes',
  '--extend runs/check         use the previous exploration map to select new paths',
  '--compare runs/check        compare matching cases in the new run',
  '--merge runs/a,runs/b       merge sharded browser runs',
  '--report runs/check         regenerate the HTML report and developer handoff',
  '--iterations 500 --vus 8 --p95 0   local k6 reads and optional p95 budget',
].join('\n');

function outcome(data) {
  if (!data.completed) process.exitCode = data.stopped ? 130 : 1;
  else if (data.rows.some(r => ['fail','unstable','incomplete'].includes(r.status))
      || data.load.some(l => l.status !== 'pass')) process.exitCode = 1;
}

async function main() {
  const options = Object.fromEntries(Object.entries(flags).map(([key,value]) => [key,{type:'string', default:String(value)}]));
  for (const key of ['shots','no-recheck','minimize','help','coalesce-decisions']) options[key] = {type:'boolean'};
  const {values:o, tokens} = parseArgs({options, tokens:true});
  if (o.help) return console.log(help);
  for (const [key, value] of Object.entries(flags)) {
    if (typeof value !== 'number') continue;
    o[key] = Number(o[key]);
    if (!Number.isSafeInteger(o[key]) || o[key] < (['p95','readyMs','seed'].includes(key) ? 0 : 1)) {
      throw Error('Invalid --' + key);
    }
  }
  if (o.providerJobs > 64) throw Error('Choose --providerJobs between 1 and 64.');
  if (!['all','failures','retry','off'].includes(o.trace)) throw Error('Unknown trace mode.');
  if (!['offline','gemini','openrouter','openai','jev','consult'].includes(o.provider)) throw Error('Unknown exploration provider.');
  if (!['off','openai','jev','gemini','openrouter'].includes(o.reviewer)) throw Error('Unknown visual reviewer.');
  if ([o.report,o.rerun,o.replay,o.merge,o.extend,o.program].filter(Boolean).length > 1) {
    throw Error('Choose one of --report, --rerun, --replay, --extend, --merge, and --program.');
  }
  if (o.rerun && o.compare) throw Error('--rerun already compares against the original run.');
  const before = o.compare || o.rerun;
  const prior = before ? readJSON(join(resolve(before),'results.json')) : null;
  const finish = (data,folder) => {
    if (prior) {
      data.comparison = compare(prior,data);
      write(join(folder,'results.json'),data);
    }
    report(data,folder);
  };
  if (o.report) {
    const folder = resolve(o.report);
    return finish(readJSON(join(folder,'results.json')),folder);
  }
  if (o.merge) {
    const folder = resolve(o.out || join(root,'runs','merged-' + Date.now()));
    const data = merge(o.merge.split(',').filter(Boolean),folder);
    finish(data,folder);
    return outcome(data);
  }
  const program = o.program ? unpack(resolve(o.program)) : null;
  if (!o.app && program?.profile) o.app = resolve(dirname(resolve(o.program)), program.profile);
  const records = o.replay ? [recorded(readJSON(resolve(o.replay)))]
    : o.rerun ? findingsToRerun(resolve(o.rerun)) : null;
  if (!o.app && records?.[0].app) o.app = resolve(root,records[0].app);
  let continuation;
  if (o.extend) {
    const folder = resolve(o.extend);
    const history = readJSON(join(folder,'results.json'));
    const supplied = Object.fromEntries(tokens.filter(token => token.kind === 'option').map(token => [token.name,o[token.name]]));
    continuation = continueFrom(history,folder,o,supplied);
    if (!o.app && history.options.app) o.app = resolve(root,history.options.app);
    o.extend = relative(root,folder);
  }
  if (!o.app) o.app = join(root,'examples','retry.json');
  const app = project(resolve(o.app));
  const out = resolve(o.out || join(root,'runs',new Date().toISOString().replaceAll(':','-')));
  if (existsSync(out) && readdirSync(out).length) throw Error('Choose a fresh --out directory.');
  o.app = relative(root,resolve(o.app));
  o.library = o.library === 'off' ? 'off' : resolve(o.library || join(root,'.user-lab','programs'));
  o.recheck = !o['no-recheck'];
  process.chdir(root);
  const selection = continuation ?? (records ? {jobs:records.map(r => r.job), lanes:[], load:[]} : plan(o,app,program));
  if (program || (records?.length && records.every(record => record.job.suite === 'program'))) o.suite = 'program';
  if (selection.jobs.some(job => job.suite === 'learn')) {
    const routes=providerRoutes(), selected=[o.provider,o.reviewer];
    if(selected.includes('gemini')||o.provider==='consult')console.log('Google model',routes.google);
    if(selected.includes('openrouter'))console.log('OpenRouter model',o.routerModel||routes.openrouter);
    if(selected.includes('openai')||o.provider==='consult')console.log('OpenAI route',routes.openaiRoute);
    if (o.provider !== 'offline') {
      const recipients = o.provider === 'consult' ? 'Gemini and Jev, plus OpenAI when they disagree' : o.provider;
      console.log('Hosted exploration shares the mission, control labels and pending checks with '+recipients+'. Use synthetic data.');
    }
    if (o.reviewer !== 'off') console.log('Visual review can send a screenshot to '+o.reviewer+'.');
    if (o.provider !== 'offline' || o.reviewer !== 'off') {
      console.log('Hosted decision concurrency',o.providerJobs,o['coalesce-decisions']?'with pending vote reuse':'with one request per vote');
    }
  }
  mkdirSync(out,{recursive:true, mode:0o700});
  const stop = new AbortController();
  const interrupt = () => { console.warn('Stopping after active cases finish.'); stop.abort(); };
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',interrupt);
  try {
    const data = await run(selection,o,app,out,stop.signal);
    const changed = records?.filter(r => r.revision !== data.sites.custom.revision);
    if (changed?.length) console.warn(changed.length,'replayed cases use a different revision.');
    finish(data,out);
    outcome(data);
  } finally {
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',interrupt);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 2; });
