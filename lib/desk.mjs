import {spawn} from 'node:child_process';
import {providerRoutes} from './learning/providers.mjs';
import {randomUUID} from 'node:crypto';
import {createReadStream, existsSync, realpathSync, readdirSync, statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join, resolve, dirname, extname, sep} from 'node:path';
import {serve, readJSON} from './serve.mjs';
import {addProfile, listedProfiles} from './profiles.mjs';
import {listPrograms, programId} from './programs.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = /^\d{13}-[a-f0-9]{8}$/;
const trustedArtifacts = /^(?:report\.html|DEV\.md|[a-z0-9-]+\.(?:json|csv|xml)|cases\/[a-z0-9.-]+\.json|programs\/[a-z0-9-]+\.json|[a-z0-9-]+\/[a-z0-9_.-]+\.(?:json|png|zip))$/;
const mime = {
  '.html':'text/html; charset=utf-8', '.md':'text/plain; charset=utf-8', '.json':'application/json',
  '.csv':'text/csv; charset=utf-8', '.xml':'application/xml', '.png':'image/png', '.zip':'application/zip',
};
const suites = ['journeys','learn','explore','simulate','variants','readiness','audit','replay'];
const list = (input, choices, name) => {
  if (!Array.isArray(input) || !input.length || input.some(value => !choices.includes(value))) throw Error('Choose a ' + name + '.');
  return [...new Set(input)].join(',');
};
const number = (value, min, max, name) => {
  if (!Number.isInteger(value) || value < min || value > max) throw Error('Choose ' + name + ' between ' + min + ' and ' + max + '.');
  return String(value);
};
async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw Error('Supply a JSON request.');
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 32768) throw Error('The request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

export async function startDesk({port = 0, home = join(root,'.user-lab')} = {}) {
  const runs = join(home,'runs');
  const programs = join(home,'programs');
  const profiles = join(home,'profiles');
  const jobs = new Map();
  const examples = () => listedProfiles(join(root,'examples'),'example-');
  function apps() {
    return [...examples(), ...listedProfiles(profiles,'local-')].map(entry => {
      const cfg = readJSON(entry.file);
      return {...entry, options:{
        journeys:Boolean(Object.keys(cfg.flows ?? {}).length), learn:Boolean(cfg.missions?.length),
        simulate:Boolean(cfg.model), variants:Boolean(cfg.flows && Object.values(cfg.flows).some(flow =>
          flow.steps?.some(step => typeof step.value === 'string' && step.value.includes('{{input}}')))),
      }};
    });
  }
  function history() {
    if (!existsSync(runs)) return [];
    return readdirSync(runs).filter(id => runId.test(id)).sort().reverse().slice(0,30).flatMap(id => {
      try {
        const {verdict, started, products, tests, counts, options} = readJSON(join(runs,id,'run.json'));
        return [{id,verdict,started,products,tests,counts,suite:options.suite}];
      } catch { return []; }
    });
  }
  function run(input) {
    if (!suites.includes(input.suite)) throw Error('Choose a test suite.');
    const app = apps().find(entry => entry.id === input.app);
    if (!app) throw Error('Choose an application profile.');
    if (['journeys','variants','learn','simulate'].includes(input.suite) && !app.options[input.suite]) {
      throw Error('The profile has no definition for that suite.');
    }
    if ([...jobs.values()].filter(job => job.info.code === null).length >= 4) throw Error('Four runs are active. Stop one or wait for it to finish.');
    const id = Date.now() + '-' + randomUUID().slice(0,8);
    const out = join(runs,id);
    const argv = ['cli.mjs','--app',app.file,'--out',out,'--library',programs,
      '--browsers',list(input.browsers,['chromium','firefox','webkit'],'browser'),
      '--devices',list(input.devices,['desktop','phone','small','tablet'],'viewport'),
      '--jobs',number(input.jobs,1,16,'concurrency'),'--seed',number(input.seed,0,2147483647,'a seed')];
    if (input.suite === 'replay') {
      if (!programId.test(input.program ?? '')) throw Error('Choose a saved program.');
      const match = listPrograms(programs).find(entry => entry.id === input.program && resolve(programs,entry.profile) === app.file);
      if (!match) throw Error('Choose a saved program for this application.');
      argv.push('--program',join(programs,match.id+'.json'));
    } else {
      argv.push('--suite',input.suite);
    }
    if (input.suite === 'learn') {
      if (!['offline','gemini','openrouter','openai','jev','consult'].includes(input.provider) || !['off','openai','jev','gemini','openrouter'].includes(input.reviewer)) {
        throw Error('Choose an available provider.');
      }
      if ((input.provider !== 'offline' || input.reviewer !== 'off') && input.hosted !== true) {
        throw Error('Confirm this mission uses synthetic data before enabling hosted models.');
      }
      if (input.provider !== 'offline' || input.reviewer !== 'off') {
        argv.push('--providerJobs',number(input.providerJobs ?? 4,1,64,'provider concurrency'));
        if (input.coalesceDecisions === true) argv.push('--coalesce-decisions');
      }
      if(input.routerModel && [input.provider,input.reviewer].includes('openrouter'))argv.push('--routerModel',String(input.routerModel));
      argv.push('--provider',input.provider,'--reviewer',input.reviewer,'--maxSteps',number(input.limit,1,24,'an action budget'));
    }
    if (input.suite === 'explore') argv.push('--budget',number(input.limit,1,128,'a path budget'));
    if (['readiness','variants','simulate'].includes(input.suite)) {
      argv.push('--repeat',number(input.limit,1,128,'a session count'));
    }
    if (input.shots) argv.push('--shots');
    const child = spawn(process.execPath,argv,{cwd:root, stdio:['ignore','pipe','pipe'], windowsHide:true});
    const info = {id,title:app.name,suite:input.suite,code:null,log:'',cases:0,report:false};
    jobs.set(id,{child,info});
    const log = chunk => {
      info.log = (info.log+chunk.toString()).slice(-36000);
      info.cases = Math.max(info.cases, ...[...info.log.matchAll(/^\s*(\d+)\s+(pass|fail|unstable|incomplete|review)\s/gm)].map(match => Number(match[1])));
    };
    child.stdout.on('data',log);
    child.stderr.on('data',log);
    child.once('error',error => { log(error.message); info.code = 2; });
    child.once('close',(code,signal) => {
      info.code = code ?? (signal ? 130 : 2);
      info.report = existsSync(join(out,'report.html'));
      for (const [,entry] of [...jobs].slice(0,-30)) if (entry.info.code !== null) jobs.delete(entry.info.id);
    });
    return info;
  }
  let desk;
  const api = async ({req,res,path,send}) => {
    if (req.headers.host !== new URL(desk.base).host) { send(421,{error:'Open the console by its local URL.'}); return true; }
    res.setHeader('X-Content-Type-Options','nosniff');
    if (path.startsWith('/runs/')) {
      const [, ,id,...rest] = path.split('/');
      const file = rest.join('/');
      if (req.method !== 'GET' || !runId.test(id) || !trustedArtifacts.test(file)) {
        send(404,{error:'Artifact unavailable.'});
        return true;
      }
      const folder = join(runs,id);
      const location = realpathSync(join(folder,file));
      if (!location.startsWith(realpathSync(folder)+sep) || !statSync(location).isFile()) {
        send(404,{error:'Artifact unavailable.'});
        return true;
      }
      res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      res.writeHead(200,{'Content-Type':mime[extname(file)] ?? 'application/octet-stream'});
      const stream = createReadStream(location);
      stream.on('error',error => res.destroy(error)).pipe(res);
      res.on('close',() => stream.destroy());
      return true;
    }
    if (!path.startsWith('/api/')) return false;
    res.setHeader('Cache-Control','no-store');
    try {
      if (req.method === 'GET' && path === '/api/desk') {
        const records = apps();
        const saved = listPrograms(programs).flatMap(({profile,id,title,scenario}) => {
          const app = records.find(entry => entry.file === resolve(programs,profile));
          return app ? [{id,title,scenario,app:app.id}] : [];
        });
        send(200,{routes:providerRoutes(), apps:records.map(({file,...app}) => app), saved, history:history(),
          active:[...jobs.values()].filter(job => job.info.code === null).map(job => job.info)});
      } else if (req.method === 'GET' && path.startsWith('/api/run/')) {
        const job = jobs.get(path.slice(9));
        send(job?200:404,job?.info ?? {error:'Run unavailable.'});
      } else if (req.method === 'POST' && req.headers.origin === desk.base) {
        if (path === '/api/run') send(201,run(await json(req)));
        else if (path === '/api/profile') send(201,{id:addProfile(profiles,await json(req))});
        else if (path === '/api/stop') {
          const {id} = await json(req);
          const job = jobs.get(id);
          if (!job || job.info.code !== null) throw Error('No active run matches that ID.');
          job.child.kill('SIGTERM');
          send(200,{stopping:true});
        } else send(404,{error:'Unknown action.'});
      } else send(405,{error:'This action is available from the local console.'});
    } catch (error) {
      send(400,{error:error.message});
    }
    return true;
  };
  desk = await serve({root:join(root,'desk'),port,api,spa:false});
  return {...desk, close() {
    for (const {child,info} of jobs.values()) if (info.code === null) child.kill('SIGTERM');
    desk.close();
  }};
}
