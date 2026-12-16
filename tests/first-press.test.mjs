import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium,expect,firefox,webkit} from '@playwright/test';
import {runCase,write} from '../lib/browser.mjs';
import {customJourney,customSteps,project} from '../lib/custom.mjs';

const origin = 'http://user-lab.test';
const heading = {role: 'heading', name: 'Pickup details'};
const step = {do: 'firstPress', id: 'open-pickup', role: 'link', name: 'Pickup', ready: heading};

function fixture({covered, idle, visible}) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      .slot {position:absolute;left:24px;top:32px;width:120px;height:44px}
      #message {z-index:1}
    </style>
    <a class="slot" href="/done"${idle?' onclick="event.preventDefault()"':''}><span>Pickup</span></a>
    ${covered?'<button class="slot" id="message" onclick="this.hidden=true">Close message</button>':''}
    ${visible?'<h1>Pickup details</h1>':''}`;
}

function serveFixture(page) {
  return page.route(origin+'/**', route => {
    const path = new URL(route.request().url()).pathname;
    const body = path==='/done'
      ? '<h1>Pickup details</h1>'
      : fixture({covered:path==='/covered',idle:path==='/idle',visible:path==='/visible'});
    return route.fulfill({contentType:'text/html',body});
  });
}

function toolsFor(page, device) {
  return {
    page, job: {device}, result: {}, expect: expect.configure({timeout: 450}),
    action: (_name, run) => run(), screen: (_name, run) => run(), step: (_name, run) => run(),
  };
}

test('profile accepts a first press with a visible outcome and stable checkpoint', t => {
  const temp = mkdtempSync(fileURLToPath(new URL('../.first-press-', import.meta.url)));
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  const file = join(temp, 'profile.json');
  const write = steps => writeFileSync(file, JSON.stringify({
    name: 'Pickup fixture', root: '.', ready: '#main', flows: {pickup: {steps}},
  }));
  write([step]);
  assert.deepEqual(project(file).flows.pickup.steps, [step]);
  for (const invalid of [
    [{...step, ready: undefined}], [{...step, id: 'invalid id'}],
    [{...step, ready: {auto: true}}], [step, step],
  ]) {
    write(invalid);
    assert.throws(() => project(file), /unique checkpoint id/);
  }
});

for (const engine of [chromium,firefox,webkit]) {
  test(engine.name()+' observes one trusted first press and a visible outcome across navigation', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    for (const device of ['desktop','phone']) {
      const page = await browser.newPage({hasTouch:device==='phone',viewport:{width:390,height:844}});
      try {
        await serveFixture(page);
        const run = async path => {
          await page.goto(origin+path);
          const lab = toolsFor(page,device);
          return {lab, done:customSteps(lab,[step])};
        };
        const assertEvidence = (lab,landing,ready) => {
          assert.deepEqual(lab.result.firstPresses,[{
            id:step.id,gesture:device==='phone'?'touch':'mouse',landing,ready,
          }]);
        };
        const covered = await run('/covered');
        await assert.rejects(covered.done,{labType:'First press',message:/landed on another element/});
        assertEvidence(covered.lab,'other','unchecked');
        assert.equal(new URL(page.url()).pathname,'/covered');
        assert.equal(await page.locator('#message').isVisible(),false);
        const normal = toolsFor(page,device);
        await customSteps(normal,[{do:'tap',role:'link',name:'Pickup'},{do:'visible',...heading}]);
        assert.equal(normal.result.firstPresses,undefined);

        const clear = await run('/');
        await clear.done;
        assertEvidence(clear.lab,'intended','visible');
        assert.equal(new URL(page.url()).pathname,'/done');

        const idle = await run('/idle');
        await assert.rejects(idle.done,{labType:'First press',message:/did not become visible/});
        assertEvidence(idle.lab,'intended','missing');

        const existing = await run('/visible');
        await assert.rejects(existing.done,{labType:'First press',message:/already visible/});
        assertEvidence(existing.lab,'unchecked','already-visible');
        assert.equal(new URL(page.url()).pathname,'/visible');
      } finally {
        await page.close();
      }
    }
  });
}


test('the scripted runner retains first-press evidence on failure and success', async t => {
  const out = mkdtempSync(fileURLToPath(new URL('../.first-press-', import.meta.url)));
  t.after(() => rmSync(out, {recursive: true, force: true}));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const app = {
    name:'Pickup fixture',ready:{role:'link',name:'Pickup'},
    flows:{covered:{path:'/covered',steps:[step]},clear:{steps:[step]}},
  };
  for (const scenario of ['covered','clear']) {
    const job = {id:scenario,scenario,suite:'journeys',device:'phone',browser:'chromium'};
    const row = await runCase(browser,{base:origin},job,out,async lab => {
      await serveFixture(lab.page);
      await customJourney(lab,app);
    },{trace:false,timeout:1000});
    assert.equal(row.status,scenario==='covered'?'fail':'pass');
    if (scenario==='covered') {
      assert.deepEqual(row.issues.map(({type,step}) => [type,step]),[
        ['First press','First press · open-pickup'],
      ]);
      assert(row.artifacts.includes('covered-1/failure.png'));
    }
    const file = join(out,scenario+'.result.json');
    write(file,row);
    const json = readFileSync(file,'utf8');
    assert.equal(JSON.parse(json).firstPresses[0].id,'open-pickup');
    assert.doesNotMatch(json,/Close message|Pickup details/);
  }
});
