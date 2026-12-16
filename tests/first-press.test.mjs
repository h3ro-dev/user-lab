import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium,expect,firefox,webkit} from '@playwright/test';
import {runCase,write} from '../lib/browser.mjs';
import {candidates,inspect} from '../lib/learning/controls.mjs';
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

const visibilityFixtures = {
  '/transparent-target': fixture({})+'<style>.slot {opacity:0}</style>',
  '/invisible-layer': fixture({covered:true})+'<style>#message {opacity:0}</style>',
  '/transparent-ancestor': fixture({})+'<style>body {opacity:0}</style>',
  '/filtered-target': fixture({})+'<style>.slot {filter:opacity(0%)}</style>',
  '/filtered-ancestor': fixture({})+'<style>body {filter:brightness(2) opacity(0)}</style>',
  '/show-filtered-result': fixture({}).replace('href="/done"','href="/filtered-result"'),
  '/filtered-result': '<main style="filter:opacity(0%)"><h1>Pickup details</h1></main>',
  '/show-transparent-result': fixture({}).replace('href="/done"','href="/transparent-result"'),
  '/transparent-result': '<h1 style="opacity:0">Pickup details</h1>',
  '/show-offscreen-result': fixture({}).replace('href="/done"','href="/offscreen-result"'),
  '/offscreen-result': '<h1 style="position:absolute;left:-3200px;top:24px">Pickup details</h1>',
  '/fade-in-result': `${fixture({}).replace('href="/done"',`href="#details" onclick="event.preventDefault();document.querySelector('#details').classList.add('shown')"`)}
    <style>
      #details {margin-top:120px;opacity:0;transition:opacity 120ms linear}
      #details.shown {opacity:1}
    </style>
    <h1 id="details">Pickup details</h1>`,
};

function serveFixture(page) {
  return page.route(origin+'/**', route => {
    const path = new URL(route.request().url()).pathname;
    const body = visibilityFixtures[path] ?? (path==='/done'
      ? '<h1>Pickup details</h1>'
      : fixture({covered:path==='/covered',idle:path==='/idle',visible:path==='/visible'}));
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

        await t.test(device+' detects a transparent layer stealing the first press', async () => {
          const covered = await run('/invisible-layer');
          await assert.rejects(covered.done,{labType:'First press',message:/landed on another element/});
          assertEvidence(covered.lab,'other','unchecked');
          assert.equal(new URL(page.url()).pathname,'/invisible-layer');
          assert.equal(await page.locator('#message').isVisible(),false);
        });

        for (const path of ['/transparent-target','/transparent-ancestor','/filtered-target','/filtered-ancestor']) {
          await t.test(device+' does not press '+path.slice(1), async () => {
            await page.goto(origin+path);
            await page.evaluate(() => {
              window.addEventListener('pointerdown', event => {
                if (event.isTrusted) document.body.dataset.physicalPressSeen = 'yes';
              }, {capture:true});
            });
            const lab = toolsFor(page,device);
            await assert.rejects(customSteps(lab,[step]),{labType:'First press'});
            assertEvidence(lab,'unavailable','unchecked');
            assert.equal(new URL(page.url()).pathname,path);
            assert.equal(await page.locator('body').getAttribute('data-physical-press-seen'),null);
          });
        }

        for (const path of ['/transparent-result','/offscreen-result','/filtered-result']) {
          await t.test(device+' rejects '+path.slice(1)+' after navigation', async () => {
            const result = await run('/show'+path.replace('/','-'));
            await assert.rejects(result.done,{labType:'First press'});
            assertEvidence(result.lab,'intended','missing');
            assert.equal(new URL(page.url()).pathname,path);
          });
        }

        await t.test(device+' excludes filtered controls from discovery and outcome checks', async () => {
          const link={role:'link',name:'Pickup'};
          await page.goto(origin+'/filtered-ancestor');
          assert.equal(await inspect(page,link),'transparent');
          assert.deepEqual(await candidates(page,[link],[]),[]);
          await page.locator('body').evaluate(el=>el.style.filter='contrast(1) opacity(90%)');
          assert.equal(await inspect(page,link),null);
          assert.equal((await candidates(page,[link],[])).length,1);
        });

        await t.test(device+' accepts a visible control and a nonzero opacity filter',async () => {
          await page.goto(origin+'/');
          await page.locator('body').evaluate(el=>el.style.filter='contrast(1) opacity(90%)');
          const lab=toolsFor(page,device);
          await customSteps(lab,[step]);
          assertEvidence(lab,'intended','visible');
        });

        await t.test(device+' accepts an outcome that fades in from zero opacity', async () => {
          await page.goto(origin+'/fade-in-result');
          const result = page.locator('#details');
          const lab = toolsFor(page,device);
          await lab.expect(result).toHaveCSS('opacity','0');
          await customSteps(lab,[step]);
          assertEvidence(lab,'intended','visible');
          await lab.expect(result).toHaveCSS('opacity','1');
        });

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
