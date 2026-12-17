import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium,firefox,webkit} from '@playwright/test';
import {observeSubmissionOrder} from '../lib/submission-order.mjs';

test('queue signals are distinct from the browser click', async () => {
  for (const name of [undefined, null, '  ', 'click']) {
    await assert.rejects(observeSubmissionOrder(null,name), /queue event name/);
  }
});

for (const engine of [chromium,firefox,webkit]) {
  test(engine.name() + ' retains enqueue order, ignores unrelated clicks and drops form content', async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({hasTouch:true});
      await page.setContent('<button id="play">Listen</button><button id="save"><span>Save</span></button>');
      const control = page.getByRole('button',{name:'Save'});
      const log = await observeSubmissionOrder(control,'draft-queued');
      const queue = id => page.evaluate(id => {
        document.dispatchEvent(new CustomEvent('draft-queued',{detail:{id,text:'Example body'}}));
      },id);
      try {
        await page.getByRole('button',{name:'Listen'}).click();
        await control.evaluate(el => el.click());
        await control.dispatchEvent('click');
        assert.deepEqual(await log.read(),[]);

        await queue('early');
        const first = await log.read();
        await control.locator('span').tap();
        await control.press('Enter');
        await queue('one');
        await queue('one');
        await queue(null);
        assert.deepEqual(first,[{kind:'queued',id:'early'}]);
        assert.deepEqual(await log.read(),[
          {kind:'queued',id:'early'},{kind:'press'},{kind:'press'},
          {kind:'queued',id:'one'},{kind:'queued',id:'one'},{kind:'queued',id:null},
        ]);
      } finally {
        await log.dispose();
      }
    } finally {
      await browser.close();
    }
  });
}
