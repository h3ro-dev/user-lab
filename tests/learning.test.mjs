import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium, webkit} from '@playwright/test';
import {inspect} from '../lib/learning/controls.mjs';
import {learn, replay} from '../lib/learning/index.mjs';
import {readJSON} from '../lib/serve.mjs';

const cli = fileURLToPath(new URL('../cli.mjs',import.meta.url));
const demo = fileURLToPath(new URL('../examples/learning.json',import.meta.url));
const discoveryDemo = fileURLToPath(new URL('../examples/discovery.json',import.meta.url));
const demoHTML = fileURLToPath(new URL('../examples/learning/index.html',import.meta.url));
const run = async (args,env = process.env) => {
  try {
    const result = await promisify(execFile)(process.execPath,[cli,...args],{timeout:65000,env});
    return {code:0,stdout:result.stdout};
  } catch (error) {
    return {code:error.code,stdout:error.stdout,stderr:error.stderr};
  }
};

test('a successful discovery is saved after fresh replay, and fails visibly when a later version loses the note', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-learn-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const learn = join(home,'learn'), library = join(home,'library');
  const first = await run(['--app',demo,'--suite','learn','--devices','desktop,phone',
    '--library',library,'--out',learn,'--shots']);
  assert.equal(first.code,0,first.stderr + first.stdout);
  const learned = readJSON(join(learn,'results.json')).rows;
  for (const [index,device] of ['desktop','phone'].entries()) {
    const row = learned[index];
    assert.equal(row.device,device);
    assert.equal(row.status,'pass');
    assert.equal(row.learning.status,'pass');
    assert.equal(row.learning.calls,0);
    assert.equal(row.learning.actions,3);
    assert.ok(row.steps.every(step => !step.label.includes('See fares')));
    assert.ok(row.steps.some(step => step.label === 'Verify the return visit' && !step.failed));
    assert.ok(row.learning.checks.some(check => check.target === 'Try again' && check.ok));
    assert.ok(row.steps.some(step => step.label === 'Before Try again' && !step.failed));
    assert.equal(row.recheck.learning.status,'pass');
    assert.equal(row.recheck.learning.calls,0);
    assert.ok(row.artifacts.some(path => path.endsWith('end.png')));
    assert.ok(row.libraryId);
    assert.ok(readdirSync(library).includes(row.libraryId + '.json'));
    assert.match(readFileSync(join(learn,'report.html'),'utf8'), /Download compiled journey/);
  }
  const program = resolve(learn,learned[0].programFile);
  const replayed = join(home,'replayed');
  const second = await run(['--app',demo,'--program',program,'--out',replayed]);
  assert.equal(second.code,0,second.stderr + second.stdout);
  for (const row of readJSON(join(replayed,'results.json')).rows) {
    assert.equal(row.status,'pass');
    assert.equal(row.learning.calls,0);
  }
  const fixture = join(home,'fixture');
  mkdirSync(fixture);
  copyFileSync(demoHTML,join(fixture,'index.html'));
  const broken = join(home,'broken.json');
  writeFileSync(broken,JSON.stringify({...readJSON(demo),root:'fixture',revision:'broken'}));
  const target = join(fixture,'index.html');
  writeFileSync(target, readFileSync(target,'utf8')
    .replace("if (new URL(location.href).searchParams.get('broken') === '1') note.value = '';", "note.value = '';"));
  const failed = join(home,'failed');
  const third = await run(['--app',broken,'--program',program,'--out',failed,'--timeout','1500']);
  assert.equal(third.code,1,third.stderr + third.stdout);
  const misses = readJSON(join(failed,'results.json')).rows;
  assert.equal(misses.length,2);
  for (const row of misses) {
    assert.equal(row.status,'fail');
    assert.equal(row.recheck.status,'fail');
    assert.ok(row.artifacts.some(path => path.endsWith('failure.png')));
    assert.ok(row.artifacts.some(path => path.endsWith('trace.zip')));
  }
  assert.match(readFileSync(join(failed,'DEV.md'),'utf8'), /Pickup note/i);

  writeFileSync(target,readFileSync(demoHTML,'utf8').replace("note.value = saved.note;", "note.value = '';"));
  const returnVisit = join(home,'return-visit');
  const lostAfterReload = await run(['--app',broken,'--program',program,'--devices','phone','--out',returnVisit]);
  assert.equal(lostAfterReload.code,1,lostAfterReload.stderr + lostAfterReload.stdout);
  const [resumed] = readJSON(join(returnVisit,'results.json')).rows;
  assert.ok(resumed.steps.some(step => step.label === 'Verify the journey outcome' && !step.failed));
  assert.ok(resumed.steps.some(step => step.label === 'Verify the return visit' && step.failed));
  assert.equal(resumed.recheck.status,'fail');
  assert.equal(resumed.recheck.learning.calls,0);
});

test('missing and covered controls cannot become a passing journey, and an invalid choice cannot click', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const spec = {role:'button',name:'Retry',op:'click'};
  const expect = [{role:'status',text:'Recovered'}];
  const mission = {id:'recover',goal:'Retry',allow:[spec],required:[spec],expect};
  const button = '<button onclick="document.querySelector(\'p\').textContent=\'Recovered\'">Retry</button><p role="status">Waiting</p>';
  await page.setContent('<p role="status">Waiting</p>');
  await assert.rejects(learn({page,mission,settings:{timeoutMs:180}}),error =>
    error.summary.status === 'incomplete' && error.summary.actions === 0 && /No eligible controls/.test(error.message));
  await page.setContent(button+'<div style="position:fixed;inset:0;background:rgba(0,0,0,.3)"></div>');
  await assert.rejects(learn({page,mission,settings:{timeoutMs:180}}),error =>
    error.summary.status === 'incomplete' && error.summary.actions === 0);
  await page.setContent(button);
  await assert.rejects(learn({page,mission,settings:{provider:'gemini',decide:async () => ({choice:'unavailable'})}}),error =>
    error.summary.status === 'incomplete' && error.summary.actions === 0 && error.summary.calls === 1
    && /unavailable action/.test(error.message));
  assert.equal(await page.getByRole('status').innerText(),'Waiting');
});

test('a visual warning retains the submitted screenshot and sends a passing browser check to review', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-review-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const preload = join(home,'synthetic-review.mjs');
  writeFileSync(preload,`
    import assert from 'node:assert/strict';
    const original = globalThis.fetch;
    globalThis.fetch = async (url, request) => {
      if (url !== 'https://api.typesafe.ai/v1/systemone') return original(url,request);
      assert.equal(request.headers['TypeSafe-Danger-Zone-Images'],'true');
      assert.equal(request.headers.authorization,'Bearer synthetic-review-credential');
      const body = JSON.parse(request.body);
      assert.equal(body.state.screen,'user-lab-image');
      const png = Buffer.from(body.assets['user-lab-image'].data_base64,'base64');
      assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a');
      return Response.json({answers:{answer:{type:'choice',choice:'issue'}}});
    };
  `);
  const out = join(home,'review');
  const result = await run(['--app',demo,'--suite','learn','--reviewer','jev','--devices','desktop','--out',out,'--library','off'],
    {...process.env,TYPESAFE_API_KEY:'synthetic-review-credential',NODE_OPTIONS:'--import=' + pathToFileURL(preload)});
  assert.equal(result.code,0,result.stderr + result.stdout);
  const [row] = readJSON(join(out,'results.json')).rows;
  assert.equal(row.status,'review');
  assert.equal(row.learning.status,'pass');
  assert.equal(row.learning.calls,1);
  assert.equal(row.recheck.learning.calls,0);
  assert.ok(row.notes.some(note => note.type === 'visual-review' && note.detail.includes('flagged issue')));
  assert.ok(row.artifacts.some(path => path.endsWith('visual-review.png')));
  assert.match(readFileSync(join(out,'DEV.md'),'utf8'),/Visual review flagged issue/);
});

test('discovery waits for delayed records after required actions without choosing a different screen', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-wait-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const app = readJSON(demo);
  app.root = fileURLToPath(new URL('../examples/learning',import.meta.url));
  delete app.missions[0].allow.find(action => action.name === 'Try again').terminal;
  const file = join(home,'no-terminal.json');
  const out = join(home,'run');
  writeFileSync(file,JSON.stringify(app));
  const result = await run(['--app',file,'--suite','learn','--devices','phone','--library','off','--out',out]);
  assert.equal(result.code,0,result.stderr + result.stdout);
  const [row] = readJSON(join(out,'results.json')).rows;
  assert.equal(row.learning.actions,3);
  assert.ok(row.steps.every(step => !step.label.includes('See fares')));
  assert.ok(row.steps.some(step => step.label === 'Verify the return visit' && !step.failed));
  assert.equal(row.recheck.status,'pass');
});

test('The public auto-discovery mission waits for Friday, reloads, and compiles with zero provider calls', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-discovery-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const out = join(home,'discovery');
  const result = await run(['--app',discoveryDemo,'--suite','learn','--out',out,'--library','off']);
  assert.equal(result.code,0,result.stderr + result.stdout);
  assert.equal(readJSON(discoveryDemo).missions[0].allow,undefined);
  const learned = readJSON(join(out,'results.json')).rows;
  assert.deepEqual(learned.map(row=>row.device),['desktop','phone']);
  for (const row of learned) {
    const {program} = readJSON(join(out,row.programFile));
    assert.deepEqual(program.steps.map(step=>step.name),['Check times','Try again']);
    assert.equal(row.learning.calls,0);
    assert.equal(row.recheck.learning.calls,0);
    assert.equal(row.recheck.learning.status,'pass');
    assert.equal(row.learning.checks.filter(check=>check.target==='Friday at 10 AM' && check.ok).length,2);
    assert.equal(row.recheck.learning.checks.filter(check=>check.target==='Friday at 10 AM' && check.ok).length,2);
    assert.ok(row.steps.some(step=>step.label==='Verify the return visit' && !step.failed));
  }
});

test('The CLI runs Consult with offline responses and reports its decisions and replay', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-consult-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const preload = join(home,'synthetic-consult.mjs');
  writeFileSync(preload,`
    import assert from 'node:assert/strict';
    globalThis.fetch = async (url,{body}) => {
      const endpoints = {
        'https://generativelanguage.googleapis.com/v1beta/decisions':'gemini',
        'https://api.typesafe.ai/v1/systemone':'jev',
        'https://api.openai.com/v1/decisions':'openai',
      };
      const provider = endpoints[url];
      assert.ok(provider,'Unexpected external request');
      const data=JSON.parse(body);
      const state=provider==='jev' ? data.state.screen : data.input;
      const question=provider==='openai' ? data.questions[0] : data.questions.answer;
      assert.ok(question.instructions.includes('Check available pickup times, recover from an interruption if needed, and wait for Friday at 10 AM.'));
      if(provider==='openai')assert.ok(JSON.parse(state).pending.some(label=>label.includes('Friday at 10 AM')));
      else assert.ok(state.split('\\n').some(line=>line.startsWith('pending =') && line.includes('Friday at 10 AM')));
      if (provider==='jev') return Response.json({answers:{answer:{type:'choice',choice:Object.keys(question.criteria).at(-1)}}});
      if (provider==='openai') return Response.json({answers:[{name:'answer',type:'choice',choice:'A0'}]});
      return Response.json({answers:{answer:{type:'choice',choice:'A'}}});
    };
  `);
  const env = {...process.env, OPENAI_API_KEY:'synthetic', TYPESAFE_API_KEY:'synthetic', GEMINI_API_KEY:'synthetic',
    NODE_OPTIONS:'--import='+pathToFileURL(preload)};
  const out=join(home,'consult');
  const result=await run(['--app',discoveryDemo,'--suite','learn','--provider','consult','--devices','desktop','--out',out,'--library','off'],env);
  assert.equal(result.code,0,result.stderr + result.stdout);
  assert.match(result.stdout,/Gemini and Jev, plus OpenAI when they disagree/);
  const [row]=readJSON(join(out,'results.json')).rows;
  assert.equal(row.learning.calls,6);
  assert.equal(row.recheck.learning.calls,0);
  assert.equal(row.recheck.learning.status,'pass');
  for (const decision of row.learning.decisions) {
    assert.deepEqual(decision.votes.map(vote=>vote.provider),['gemini','jev','openai']);
    assert.equal(decision.reason,'OpenAI on disagreement');
  }
  const html=readFileSync(join(out,'report.html'),'utf8');
  assert.match(html,/Consult decisions/);
  assert.match(html,/OpenAI on disagreement/);
  assert.match(html,/Jev · Stop if none of the offered actions helps/);
  assert.match(html,/fresh replay pass, 0 model calls/);
});

test('a zero-step provider failure spends one call and keeps only diagnostic evidence', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-no-program-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const preload = join(home,'synthetic-decision.mjs');
  writeFileSync(preload,`
    import assert from 'node:assert/strict';
    globalThis.fetch = async url => {
      assert.equal(url,'https://api.openai.com/v1/decisions');
      return Response.json({error:{code:'rate_limit_exceeded'}},{status:429});
    };
  `);
  const app = readJSON(demo);
  app.root = fileURLToPath(new URL('../examples/learning',import.meta.url));
  app.missions[0].allowInitial = true;
  const file = join(home,'allow-initial.json');
  const out = join(home,'run');
  writeFileSync(file,JSON.stringify(app));
  const result = await run(['--app',file,'--suite','learn','--provider','openai','--devices','desktop','--out',out],
    {...process.env,OPENAI_API_KEY:'synthetic-decision-credential',NODE_OPTIONS:'--import=' + pathToFileURL(preload)});
  assert.equal(result.code,1,result.stderr + result.stdout);
  const [row] = readJSON(join(out,'results.json')).rows;
  assert.equal(row.status,'incomplete');
  assert.equal(row.learning.calls,1);
  assert.equal(row.learning.actions,0);
  assert.equal(row.recheck,undefined);
  assert.equal(row.programFile,undefined);
  const [finding] = readJSON(join(out,'findings.json'));
  assert.match(finding.detail,/rate_limit_exceeded/);
});

for (const engine of [chromium, webkit]) {
  test(`Whole words reject split and clipped labels while allowing wrapping at spaces in ${engine.name()}`, async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width:375,height:667}});
    await page.setContent(`
      <html lang="en">
      <style>
        main { font: 16px/24px monospace }
        .split { width: 8ch; overflow-wrap: anywhere }
        .normal { width: 8ch; white-space: normal }
        #narrow { width: 7ch; white-space: nowrap; overflow-x: hidden; border-right: 5ch solid transparent }
        #ellipsis { width: 56px; font: 16px/1.2 Arial, serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
        #short { width: 9ch; height: 24px; overflow-y: clip }
        .tight { font: 16px/1.2 "Avenir Next", "Arial Unicode MS", serif; overflow: hidden }
        #tight-clip { height: 12px }
        #serif { font: 20px/1.2 Georgia, serif; width: 7rem; overflow: hidden }
      </style>
      <main>
        <div id="split" class="split">Registration</div>
        <div id="inline" class="split">Regis<b>tration</b></div>
        <div id="normal" class="normal">Ferry   status</div>
        <div id="narrow"><span>Ready to sail</span></div>
        <div id="ellipsis"><span>Schedule confirmed</span></div>
        <div id="short"><span>Ferry departing</span></div>
        <div id="tight" class="tight"><span>Seat confirmation</span></div>
        <div id="tight-clip" class="tight"><span>Seat confirmation</span></div>
        <div id="serif"><span>Harbor passengers</span></div>
      </main>
    `);
    const wordCheck = css => ({css,wholeWords:true});
    assert.equal(await inspect(page,{css:'#split',text:'Registration',readable:true}),null);
    assert.equal(await inspect(page,wordCheck('#split')),'word split across lines');
    assert.equal(await inspect(page,wordCheck('#inline')),'word split across lines');
    for (const selector of ['#normal','#serif span']) {
      const normalLines = await page.locator(selector).evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set(Array.from(range.getClientRects(),rect=>rect.top)).size;
      });
      assert.equal(normalLines,2,selector);
      assert.equal(await inspect(page,wordCheck(selector)),null,selector);
    }
    assert.equal(await inspect(page,wordCheck('#narrow span')),'word clipped');
    assert.equal(await inspect(page,wordCheck('#ellipsis span')),'word clipped');
    assert.equal(await inspect(page,wordCheck('#short span')),'word clipped');
    assert.equal(await inspect(page,wordCheck('#tight span')),null);
    assert.equal(await inspect(page,wordCheck('#tight-clip span')),'word clipped');

    const program = {version:1,id:'read-the-status',steps:[],required:[],allowInitial:true,timeoutMs:150,
      expect:[{...wordCheck('#narrow span'),text:'Ready to sail',exact:true}]};
    await assert.rejects(replay({page,program}),error =>
      error.summary.calls === 0 && error.summary.checks.some(check => check.reason === 'word clipped'));

    await page.addStyleTag({content:'.split{width:14ch} #narrow,#ellipsis{width:15rem} #short{height:48px} #tight-clip{height:auto}'});
    for (const selector of ['#split','#inline','#narrow span','#ellipsis span','#short span','#tight-clip span']) {
      assert.equal(await inspect(page,wordCheck(selector)),null,selector);
    }
    const {summary} = await replay({page,program});
    assert.equal(summary.status,'pass');
    assert.equal(summary.calls,0);
  });
}
