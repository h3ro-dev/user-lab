import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium, firefox, webkit} from '@playwright/test';
import {customSteps, project} from '../lib/custom.mjs';
import {signalConnection} from '../lib/connection.mjs';

const away = {do:'connection', online:false};
const back = {do:'connection', online:true, events:2};
const check = {do:'text', selector:'h1', value:'Ready'};
const fixture = () => ({
  name:'Reconnect', root:'.', ready:'h1',
  flows:{reserve:{steps:[away, back, check]}},
  model:{initial:'ready',states:{ready:{checks:[check],on:{resume:{to:'ready',steps:[away, back]}}}}}
});

test('connection needs a state, a bounded count and a separate outcome in flows or simulations', t => {
  const directory = mkdtempSync(join(tmpdir(),'connection-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const file = join(directory,'profile.json');
  function load(config) {
    writeFileSync(file, JSON.stringify(config));
    return project(file);
  }
  assert.deepEqual(load(fixture()).flows, fixture().flows);
  for (const bad of [{}, {online:0}, {online:'false'}, {online:null},
    ...[null, false, 0, -1, 1.5, '1', 3, 1000000].map(events => ({online:true, events}))]) {
    const step = {do:'connection', ...bad};
    const flow = fixture();
    flow.flows.reserve.steps = [step, check];
    assert.throws(() => load(flow), /connection step in reserve/);
    const model = fixture();
    model.model.states.ready.on.resume.steps = [step];
    assert.throws(() => load(model), /connection step in ready \/ resume/);
  }
  const alone = fixture();
  alone.flows.reserve.steps = [away, back];
  assert.throws(() => load(alone), /needs an expectation/);
  const asCheck = fixture();
  asCheck.model.states.ready.checks = [away];
  assert.throws(() => load(asCheck), /expected results/);
});

for (const engine of [chromium, firefox, webkit]) {
  test(engine.name()+' dispatches both events before microtasks and restores the original descriptor', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    const other = await context.newPage();
    const untouched = await other.evaluate(() => {
      window.received = [];
      for (const event of ['online','offline']) {
        window.addEventListener(event, () => window.received.push(event));
      }
      return navigator.onLine;
    });
    const labels = [];
    const run = {page, result:{}, step:(label,fn) => {labels.push(label);return fn();}};
    await page.evaluate(() => {
      window.log = [];
      window.initialGetter = () => true;
      Object.defineProperty(navigator,'onLine',{configurable:true,enumerable:true,get:window.initialGetter});
      for (const event of ['online','offline']) {
        window.addEventListener(event, () => {
          log.push([event,navigator.onLine]);
          queueMicrotask(() => log.push('after '+event));
        });
      }
    });
    await customSteps(run, [{...away,note:'Private draft contents'}]);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    assert.equal(await other.evaluate(() => navigator.onLine), untouched);
    await customSteps(run, [back]);
    assert.deepEqual(await other.evaluate(() => [navigator.onLine,window.received]),[untouched,[]]);
    assert.deepEqual(await page.evaluate(() => window.log), [
      ['offline',false], 'after offline',
      ['online',true], ['online',true], 'after online', 'after online'
    ]);
    assert.ok(await page.evaluate(() => {
      const descriptor = Object.getOwnPropertyDescriptor(navigator,'onLine');
      return descriptor.get === window.initialGetter && descriptor.enumerable && descriptor.configurable;
    }));
    assert.deepEqual(labels, ['Signal offline','Signal online twice']);
    assert.deepEqual(run.result, {connections:[
      {online:false,events:1,dispatched:1},
      {online:true,events:2,dispatched:2}
    ]});

    // Start fresh with a browser-provided property. Reload must drop the signal.
    await page.reload();
    assert.equal(await page.evaluate(() => Object.hasOwn(navigator,'onLine')), false);
    // A container with networking disabled can start offline.
    const initial = await page.evaluate(() => navigator.onLine);
    const switchState = initial ? away : back;
    const restore = initial ? back : away;
    await customSteps(run,[switchState,switchState,restore]);
    assert.equal(await page.evaluate(() => navigator.onLine), initial);
    assert.equal(await page.evaluate(() => Object.hasOwn(navigator,'onLine')), false);
    await customSteps(run,[switchState]);
    assert.equal(await page.evaluate(() => navigator.onLine), !initial);
    await page.reload();
    assert.equal(await page.evaluate(() => navigator.onLine), initial);
    assert.equal(await page.evaluate(() => Object.hasOwn(navigator,'onLine')), false);
  });
}

test('a page that changes the requested state fails with the event count and no page text', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const run = {page, result:{}};
  await page.evaluate(() => {
    window.addEventListener('offline', () => {
      Object.defineProperty(navigator,'onLine',{configurable:true,value:true});
    });
  });
  for (const events of [2,1]) {
    await assert.rejects(signalConnection(run,{...away,events}), {labType:'Connection'});
    assert.deepEqual(run.result.connections.at(-1),{online:false,events,dispatched:1});
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator,'onLine',{configurable:false,get(){throw Error('Private details');}});
  });
  await assert.rejects(signalConnection(run,away), {
    labType:'Connection',message:'The page could not report the requested connection state.'
  });
  assert.deepEqual(run.result.connections.at(-1),{online:false,events:1,dispatched:0});
  await assert.rejects(signalConnection(run,{...away,events:1000000}), /Invalid connection signal/);
});
