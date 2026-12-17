import {expect, test} from '@playwright/test';
import {startDesk} from './desk.mjs';

const firstWords = 'Check the guide camera';
const queuedWords = 'Reserve the alignment tool';
const newestWords = 'Reserve the alignment tool for Tuesday';
const camera = {name:'camera.txt', text:'Bring the short guide-camera cable.'};
const checklist = {name:'alignment.txt', text:'Confirm the tool fits the small mount.'};

test.describe.configure({retries:0});
for (const touch of [false,true]) {
  test.describe(touch ? 'touch' : 'desktop', () => {
    test.use({hasTouch:touch, viewport:touch ? {width:390,height:740} : {width:1366,height:768}});

    for (const [outcome, title, interrupt] of [
      ['success','both requests must succeed before confirmation'],
      ['reject-parent','parent rejects before the dependent write'],
      ['reject-child','child rejects after the first is accepted'],
      ['reject-parent','refresh before the first reply preserves both pending requests','parent'],
      ['reject-child','refresh before the second reply recovers only the outstanding request','child'],
    ]) {
      test(title, async ({page}, testInfo) => {
        const mode = process.env.USER_LAB_CONFIRMATION_MODE ?? 'fixed';
        const desk = await startDesk({outcome,mode});
        const editor = page.getByRole('textbox', {name:'Equipment request'});
        const file = page.getByLabel('Checklist attachment');
        const status = page.getByRole('status');
        const error = page.locator('#error');
        const accepted = page.getByRole('list', {name:'Accepted requests'}).getByRole('listitem');
        const saved = page.getByRole('list', {name:'Saved drafts'});
        const restoredFile = page.locator('#restored-file');
        const button = name => page.getByRole('button',{name,exact:true});
        const activate = locator => touch ? locator.tap() : locator.click();
        const press = name => activate(button(name));
        const pick = attachment => file.setInputFiles({name:attachment.name, mimeType:'text/plain', buffer:Buffer.from(attachment.text)});

        try {
          await page.addInitScript(name => {
            const original = File.prototype.text;
            const {promise:held, resolve:release} = Promise.withResolvers();
            window.readProbe = {calls:0,release};
            File.prototype.text = function () {
              if (this.name !== name) return original.call(this);
              window.readProbe.calls++;
              return held.then(() => original.call(this));
            };
          }, camera.name);
          await page.goto(desk.origin);
          await expect(status).toHaveText('Ready');
          await editor.fill(firstWords);
          await pick(camera);
          await press('Submit request');
          await expect.poll(() => page.evaluate(() => window.readProbe.calls)).toBe(1);
          await editor.fill(queuedWords);
          const submit = page.locator('#send');
          await submit.scrollIntoViewIfNeeded();
          const {x,y,width,height} = await submit.boundingBox();
          const point = [x+width/2,y+height/2];
          if (touch) {
            await page.touchscreen.tap(...point);
            await page.touchscreen.tap(...point);
          } else await page.mouse.dblclick(...point);
          expect(await page.evaluate(() => window.readProbe.calls), 'a double press cannot start another file read').toBe(1);
          await expect(submit).toBeDisabled();
          expect(desk.observe().requests).toEqual([]);
          await page.evaluate(() => window.readProbe.release());
          await expect.poll(() => desk.observe().requests.length).toBe(1);
          const first = desk.observe().requests[0].entry;
          expect(first).toMatchObject({text:firstWords,file:camera});
          await expect(editor, 'text typed during the file read stays in the editor').toHaveValue(queuedWords);

          await pick(checklist);
          await press('Queue next request');
          await expect(status).toHaveText('Waiting for first request');
          await expect(accepted).toHaveCount(0);
          expect(desk.observe().requests).toEqual([{entry:first,status:null}]);
          expect(desk.observe().accepted).toEqual([]);
          await editor.fill(newestWords);

          const interruptBeforeReply = async pending => {
            const snapshot = desk.observe();
            await page.reload({waitUntil:'domcontentloaded'});
            await expect(status).not.toHaveText('Loading history');
            await expect(editor).toHaveValue(newestWords);
            await expect(saved.getByRole('listitem'), 'reload must recover every unconfirmed request before a reply arrives')
              .toHaveCount(pending, {timeout:2000});
            await expect(status).toHaveText('Request needs attention');
            await expect(error).toContainText('Could not confirm');
            expect(desk.observe(), 'refresh cannot start another write').toEqual(snapshot);
          };
          if (interrupt === 'parent') await interruptBeforeReply(2);
          desk.releaseParent();
          let second;
          if (outcome === 'reject-parent') {
            await expect(status).toHaveText('Request needs attention');
            if (!interrupt) await expect(error).toHaveText('First request declined. The next request was never sent.');
            await expect.poll(() => desk.observe().requests[0].status).toBe(422);
            await expect(accepted).toHaveCount(0);
            expect(desk.observe().requests).toEqual([{entry:first,status:422}]);
          } else {
            await expect.poll(() => desk.observe().requests.length).toBe(2);
            second = desk.observe().requests[1].entry;
            expect(second).toMatchObject({parentId:first.id, text:queuedWords, file:checklist});
            expect(second.id).not.toBe(first.id);
            await expect(status, 'a pending dependent write cannot be announced as accepted').toHaveText('Sending next request');
            await expect(accepted).toHaveText([firstWords]);
            expect(desk.observe().accepted).toEqual([first]);
            expect(desk.observe().requests[1].status).toBeNull();
            if (interrupt === 'child') await interruptBeforeReply(1);
            desk.releaseChild();

            if (outcome === 'reject-child') {
              await expect(status).toHaveText('Request needs attention');
              if (!interrupt) await expect(error).toHaveText('The equipment desk declined this request.');
              await expect(accepted).toHaveText([firstWords]);
              await expect.poll(() => desk.observe().requests[1].status).toBe(422);
            } else {
              await expect(status).toHaveText('Next request accepted');
              await expect(accepted).toHaveText([firstWords,queuedWords]);
              expect(desk.observe().accepted).toEqual([first,second]);
            }
          }
          await expect(editor).toHaveValue(newestWords);

          const completed = desk.observe();
          await page.reload({waitUntil:'domcontentloaded'});
          await expect(status).toHaveText(outcome === 'success' ? 'Ready' : 'Request needs attention');
          await expect(editor).toHaveValue(newestWords);
          if (outcome !== 'success') await expect(error).toBeVisible();
          if (outcome === 'reject-parent') await expect(accepted).toHaveCount(0);
          else await expect(accepted).toHaveText(completed.accepted.map(entry => entry.text));
          expect(desk.observe()).toEqual(completed);
          expect(await file.evaluate(input => input.files.length)).toBe(0);

          const remaining = outcome === 'reject-parent' ? [[firstWords,camera],[queuedWords,checklist]]
            : outcome === 'reject-child' ? [[queuedWords,checklist]] : [];
          await expect(saved.getByRole('listitem'), 'every outstanding draft is available after reload').toHaveCount(remaining.length);
          for (const entry of completed.accepted) await expect(saved.getByRole('button', {name:'Open ' + entry.text, exact:true})).toHaveCount(0);
          for (const [text,attachment] of remaining) {
            const open = saved.getByRole('button', {name:'Open ' + text, exact:true});
            await expect(open).toBeVisible();
            await expect(open.locator('..')).toContainText(attachment.name);
            await activate(open);
            await expect(editor).toHaveValue(text);
            await activate(restoredFile.locator('summary'));
            await expect(restoredFile.locator('pre')).toHaveText(attachment.text);
            expect(desk.observe()).toEqual(completed);

            await press('Open ' + newestWords);
            await expect(editor).toHaveValue(newestWords);
            await expect(restoredFile).toBeHidden();
            expect(desk.observe()).toEqual(completed);
          }
          await expect(saved.getByRole('listitem')).toHaveCount(remaining.length);
          await press('Submit request');
          await expect.poll(() => desk.observe().requests.length).toBe(completed.requests.length + 1);
          const newAttempt = desk.observe().requests.at(-1);
          expect(newAttempt.entry.text).toBe(newestWords);
          expect(newAttempt.entry, 'a deliberate next request carries no inherited file').not.toHaveProperty('file');
          expect(newAttempt.entry).not.toHaveProperty('parentId');
          expect(completed.requests.map(request => request.entry.id), 'a deliberate next request uses a fresh key').not.toContain(newAttempt.entry.id);
          await expect(status).toHaveText('Request accepted');
          await expect(accepted).toHaveText([...completed.accepted.map(entry => entry.text),newestWords]);
          const confirmed = desk.observe().accepted;
          expect(new Set(confirmed.map(entry => entry.id)).size).toBe(confirmed.length);
          expect(desk.observe().requests.at(-1).status).toBe(201);
        } finally {
          const data = {outcome, mode, touch, ...desk.observe()};
          await desk.close();
          await testInfo.attach('observations', {body:JSON.stringify(data,null,2), contentType:'application/json'});
        }
      });
    }

    test('two identical requests keep their own checklist when a late reply arrives', async ({page}, testInfo) => {
      const desk = await startDesk();
      const editor = page.getByRole('textbox', {name:'Equipment request'});
      const file = page.getByLabel('Checklist attachment');
      const status = page.getByRole('status');
      const saved = page.getByRole('list', {name:'Saved drafts'});
      const press = async name => {
        const control = page.getByRole('button',{name,exact:true});
        if (touch) await control.tap();
        else await control.click();
      };
      const enter = async (item,button) => {
        await editor.fill(firstWords);
        await file.setInputFiles({name:item.name, mimeType:'text/plain', buffer:Buffer.from(item.text)});
        await press(button);
      };
      try {
        await page.goto(desk.origin);
        await expect(status).toHaveText('Ready');
        await enter(camera,'Submit request');
        await expect.poll(() => desk.observe().requests.length).toBe(1);
        await enter(checklist,'Queue next request');
        await expect(status).toHaveText('Waiting for first request');
        await editor.fill(newestWords);
        await page.reload();
        await expect(saved.getByRole('listitem')).toHaveCount(2);
        await expect(saved).toContainText(camera.name);
        await expect(saved).toContainText(checklist.name);
        const first = desk.observe().requests[0].entry;
        desk.releaseParent();
        await expect.poll(() => desk.observe().accepted).toEqual([first]);
        await page.reload();
        await expect(saved.getByRole('listitem')).toHaveCount(1);
        await expect(saved).toContainText(checklist.name);
        await expect(saved).not.toContainText(camera.name);
        await expect(page.getByRole('list',{name:'Accepted requests'})).toHaveText([firstWords]);
        await expect(editor).toHaveValue(newestWords);
        await press('Open ' + firstWords);
        await expect(editor).toHaveValue(firstWords);
        await expect(saved).toContainText(newestWords);
        expect(desk.observe().requests).toEqual([{entry:first,status:201}]);
        await press('Submit request');
        await expect.poll(() => desk.observe().requests.length).toBe(2);
        const second = desk.observe().requests[1].entry;
        expect(second).toMatchObject({text:firstWords,file:checklist});
        expect(second.id).not.toBe(first.id);
        expect(second).not.toHaveProperty('parentId');
        desk.releaseChild();
        await expect(status).toHaveText('Request accepted');
        await page.reload();
        await expect(status).toHaveText('Ready');
        await expect(saved.getByRole('listitem')).toHaveCount(1);
        await press('Open ' + newestWords);
        await expect(editor).toHaveValue(newestWords);
        await expect(page.locator('#restored-file')).toBeHidden();
        expect(desk.observe().accepted).toEqual([first,second]);
        expect(desk.observe().requests).toHaveLength(2);
      } finally {
        const data = {outcome:'late-reply',touch, ...desk.observe()};
        await desk.close();
        await testInfo.attach('observations', {body:JSON.stringify(data,null,2), contentType:'application/json'});
      }
    });
  });
}
