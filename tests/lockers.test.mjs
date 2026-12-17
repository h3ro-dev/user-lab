import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium, firefox, webkit, expect} from '@playwright/test';
import {customSteps, project} from '../lib/custom.mjs';
import {serve} from '../lib/serve.mjs';

const profile = name => project(fileURLToPath(new URL('../examples/' + name + '.json', import.meta.url)));
const clear = profile('lockers');
const covered = profile('lockers-faults');

for (const engine of [chromium, firefox, webkit]) {
  test(engine.name() + ' distinguishes a covered digit from a readable number', async t => {
    const site = await serve(clear);
    t.after(() => site.close());
    const browser = await engine.launch();
    t.after(() => browser.close());

    for (const device of ['small', 'desktop']) {
      const touch = device === 'small';
      const page = await browser.newPage({
        viewport:touch ? {width:320, height:700} : {width:1440, height:900}, hasTouch:touch
      });
      const tools = () => ({
        page, job:{device}, result:{}, expect,
        step:(_label, run) => run(), action:(_name, run) => run(),
        async reload(ready) { await page.reload(); await ready(); }
      });
      for (const flow of Object.values(covered.flows)) {
        await page.goto(site.base + flow.path);
        const step = flow.steps[0];
        const choice = page.getByRole('button', {name:step.name});
        // A locator, exact text, accessibility and an actionability check all succeed.
        await expect(choice).toHaveText(step.visibleText);
        await expect(choice).toHaveAccessibleName(step.accessibleName);
        await choice.click({trial:true});
        const lab = tools();
        await assert.rejects(customSteps(lab, flow.steps),
          err => err.labType === 'Wording' && err.message === 'Unexpected visible text.');
        assert.deepEqual(lab.result.wording, [{id:'digit', accessibleName:true, visibleText:false}]);
        await expect(page.getByRole('status')).toHaveText('No locker selected.');
        await page.getByRole('checkbox').uncheck();
        await customSteps(tools(), flow.steps);
      }

      const {wrapper, choose} = clear.flows;
      await page.goto(site.base + wrapper.path);
      const label = page.locator('button[value=B6018] .number span');
      assert.equal(await label.evaluate(el => el.getClientRects().length), 0);
      await customSteps(tools(), wrapper.steps);
      // An ancestor can still hide the text inside a boxless wrapper.
      await label.evaluate(el => { el.parentElement.style.opacity = '0'; });
      await assert.rejects(customSteps(tools(), wrapper.steps), err =>
        err.labType === 'Wording' && err.message.includes('visible text'));
      await page.goto(site.base);
      await customSteps(tools(), choose.steps);
      await expect(page.getByRole('button', {pressed:true})).toHaveAccessibleName('Locker B6018');
      await page.close();
    }
  });
}
