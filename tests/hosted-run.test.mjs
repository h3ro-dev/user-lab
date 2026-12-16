import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../',import.meta.url));

test('one hosted browser run shares a request budget and its saved paths replay without votes', async t => {
  const dir = mkdtempSync(join(tmpdir(),'user-lab-hosted-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const fake = join(dir,'transport.mjs'), receipts = join(dir,'requests.jsonl'), out = join(dir,'results');
  writeFileSync(fake,`
    import assert from 'node:assert/strict';
    import {appendFileSync} from 'node:fs';
    import {setTimeout as delay} from 'node:timers/promises';
    globalThis.fetch = async (url, options) => {
      const host = new URL(url).hostname;
      assert(['generativelanguage.googleapis.com','api.typesafe.ai'].includes(host),'Unexpected fetch host');
      const body = JSON.parse(options.body);
      const visual = host === 'api.typesafe.ai';
      assert.equal(body.model,visual?'jev-1.14.0':'gemini-decision-2');
      if (visual) assert(body.assets['user-lab-image'].data_base64.length > 0);
      const choice = visual ? 'clear' : Object.keys(body.questions.answer.criteria)[0];
      appendFileSync(${JSON.stringify(receipts)},JSON.stringify({host,visual,choice})+'\\n');
      await delay(120,undefined,{signal:options.signal});
      return new Response(JSON.stringify({answers:{answer:{choice}},usage:{input_tokens:42}}));
    };
  `);
  const env = {...process.env, GEMINI_API_KEY:'fixture', TYPESAFE_API_KEY:'fixture',
    USER_LAB_GOOGLE_MODEL:'gemini-decision-2', NODE_OPTIONS:''};
  await exec(process.execPath,['--import',fake,'cli.mjs','--app','examples/learning.json','--suite','learn',
    '--devices','desktop,phone','--provider','gemini','--reviewer','jev','--jobs','2','--providerJobs','1',
    '--coalesce-decisions','--library','off','--out',out],{cwd:root,env,timeout:45000});
  const calls = readFileSync(receipts,'utf8').trim().split('\n').map(JSON.parse);
  const {rows,decisionRequests} = JSON.parse(readFileSync(join(out,'results.json')));
  assert.equal(decisionRequests.requests,calls.length);
  assert.equal(decisionRequests.completed,calls.length);
  assert.equal(decisionRequests.submissions,8);
  assert.equal(decisionRequests.peakInFlight,1);
  assert.equal(decisionRequests.coalesce,true);
  assert.equal(calls.filter(call=>call.visual).length,2);
  assert.equal(rows.reduce((sum,row)=>sum+row.learning.calls,0),calls.length);
  assert.deepEqual(rows.map(row=>row.device).sort(),['desktop','phone']);
  for (const row of rows) {
    assert.equal(row.status,'pass');
    assert.equal(row.learning.decisions.length,3);
    assert.equal(row.recheck.status,'pass');
    assert.equal(row.recheck.learning.calls,0);
    assert(row.learning.decisions.every(vote=>Number.isFinite(vote.queueMs)));
    assert.equal(row.performance.phases.filter(phase=>phase.kind==='action').length,3);
    assert.equal(row.recheck.performance.phases.filter(phase=>phase.kind==='action').length,3);
  }
  const html = readFileSync(join(out,'report.html'),'utf8');
  assert.match(html,/Hosted decisions · \d+ requests/);
});


test('stopping a hosted run waits for the last request before final reporting', {timeout:30000}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'user-lab-hosted-stop-'));
  const fake = join(dir,'transport.mjs'), receipt = join(dir,'cleanup.json'), out = join(dir,'results');
  writeFileSync(fake,`
    import assert from 'node:assert/strict';
    import {existsSync,writeFileSync} from 'node:fs';
    import {setTimeout as delay} from 'node:timers/promises';
    globalThis.fetch = async (url,{signal}) => {
      assert.equal(new URL(url).hostname,'generativelanguage.googleapis.com');
      const running = delay(20000,undefined,{signal});
      process.send({event:'started'});
      try {
        await running;
        assert.fail('Fixture request should be cancelled');
      } finally {
        await delay(800);
        writeFileSync(${JSON.stringify(receipt)},JSON.stringify({
          aborted:signal.aborted, reportWritten:existsSync(${JSON.stringify(join(out,'run.json'))}),
        }));
      }
    };
  `);
  const env = {...process.env,GEMINI_API_KEY:'fixture',NODE_OPTIONS:''};
  const child = fork('cli.mjs',['--app','examples/learning.json','--suite','learn','--provider','gemini',
    '--devices','desktop','--library','off','--out',out],
  {cwd:root,env,execArgv:['--import',fake],silent:true});
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(dir,{recursive:true,force:true});
  });
  child.stdout.resume();
  child.stderr.resume();
  let started = false;
  child.once('message',message => {
    started = message.event === 'started';
    child.kill('SIGTERM');
  });
  const [,exitSignal] = await once(child,'close');
  assert.equal(started,true);
  assert.equal(exitSignal,null);
  assert.deepEqual(JSON.parse(readFileSync(receipt,'utf8')),{aborted:true,reportWritten:false});
  const result = JSON.parse(readFileSync(join(out,'results.json')));
  const report = JSON.parse(readFileSync(join(out,'run.json')));
  assert(result.stopped);
  assert.equal(report.decisionRequests.concurrency,4);
  assert.equal(report.decisionRequests.coalesce,false);
  assert.equal(report.cleanupErrors,0);
  assert(result.performance.phases.some(phase=>phase.name==='providers'&&phase.status==='pass'));
  assert.equal(report.decisionRequests.cancelledRequests,1);
  assert.equal(report.decisionRequests.queued,0);
  assert.equal(report.decisionRequests.inFlight,0);
});
