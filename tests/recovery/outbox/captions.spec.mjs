import {expect, test} from '@playwright/test';
import {startCaptions} from './captions.mjs';

const sentWords = 'An arch from the north gallery';
const nextWords = 'Dimensions for the west wall';
const editedWords = 'Dimensions for the west wall, with frame';
const replacementTranscript = 'A folded linen panel';
const scenarios = [
  {name:'used recording', defect:'retain-used-clip'},
  {name:'retyped caption', defect:'clear-retyped-words'},
  {name:'replacement recording', defect:'clear-new-clip'},
  {name:'delayed transcript', defect:'apply-stale-transcript'},
];

test.describe.configure({retries:0});
for (const touch of [false, true]) {
  test.describe(touch ? 'touch' : 'desktop', () => {
    test.use({hasTouch:touch, viewport:touch ? {width:375,height:667} : {width:1366,height:768}});
    for (const scenario of scenarios) {
      for (const seeded of [false,true]) {
        test(`${scenario.name} ${seeded ? 'exposes the seeded defect' : 'sends the next caption correctly'}`, async ({page}, testInfo) => {
          const mode = seeded ? scenario.defect : process.env.USER_LAB_OUTBOX_MODE ?? 'fixed';
          const retyped = scenario.defect === 'clear-retyped-words';
          const secondWords = retyped ? sentWords : editedWords;
          const replace = !retyped && scenario.defect !== 'retain-used-clip';
          const checkTranscript = scenario.defect === 'apply-stale-transcript';
          const app = await startCaptions(mode);
          const editor = page.getByRole('textbox', {name:'Caption'});
          const send = page.getByRole('button', {name:'Send caption'});
          const clip = page.locator('#clip');
          const transcript = page.locator('#transcript');
          const warning = page.locator('#warning');
          const history = page.getByRole('list', {name:'Sent captions'}).getByRole('listitem');
          const press = button => touch ? button.tap() : button.click();
          const navigations = [];
          let afterReceipt;
          try {
            await page.goto(app.origin);
            page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
            await page.evaluate(() => document.documentElement.dataset.testPage = 'initial');
            await expect(page.getByRole('status')).toHaveText('Ready');
            await editor.fill(sentWords);
            await press(page.getByRole('button', {name:'Attach stone sample'}));
            await expect(clip).toHaveText('Stone sample');
            await expect.poll(() => app.observe().transcripts.length).toBe(1);
            const [original] = app.observe().uploads;
            await press(send);
            await expect(page.getByRole('status')).toHaveText('Sending caption');
            await expect.poll(() => app.observe().saved.length).toBe(1);
            const [first] = app.observe().saved;
            expect(first).toMatchObject({id:expect.stringMatching(/\S/), text:sentWords, uploadId:original.id});
            expect(app.observe().bound).toEqual([original.id]);
            expect(app.observe().posts).toEqual([{entry:first, status:0}]);

            await editor.fill(nextWords);
            await expect(editor).toHaveValue(nextWords);
            await expect(send).toBeDisabled();
            await expect(history).toHaveCount(0);
            app.lose();
            await expect(warning).toHaveText('The reply was lost. Checking whether the caption was sent.');
            await expect(warning).toBeVisible();
            await expect.poll(() => app.observe().receipts).toEqual([first.id]);
            await editor.fill(secondWords);
            await expect(editor).toHaveValue(secondWords);
            let newer;
            if (replace) {
              await press(page.getByRole('button', {name:'Attach linen sample'}));
              await expect(clip).toHaveText('Linen sample');
              await expect(transcript).toHaveText(replacementTranscript);
              [,newer] = app.observe().uploads;
              expect(newer).toMatchObject({sample:'linen'});
              expect(newer.id).not.toBe(original.id);
              await expect(page.locator('#preview')).toHaveAttribute('src', '/audio?id=' + newer.id);
            }
            await expect(history).toHaveCount(0);
            await page.screenshot({path:testInfo.outputPath('before-receipt.png')});

            app.deliver();
            await expect(history).toHaveText([sentWords]);
            await expect(warning).toBeHidden();
            if (seeded && retyped) {
              // The draft was independently typed while the first response was missing.
              await expect(editor).toHaveValue('');
              await expect(send).toBeDisabled();
              await expect(clip).toHaveText('No recording attached');
              expect(app.observe().posts).toHaveLength(1);
              expect(app.observe().saved).toEqual([first]);
              expect(navigations).toEqual([]);
              await page.screenshot({path:testInfo.outputPath('erased-draft.png')});
              return;
            }
            await expect(editor, 'an earlier receipt must preserve freshly typed words').toHaveValue(secondWords);
            await expect(send).toBeEnabled();
            if (checkTranscript) {
              await page.evaluate(id => {
                window.reviewedTranscript = new Promise(resolve => {
                  function reviewed(event) {
                    if (event.detail !== id) return;
                    document.removeEventListener('transcript-processed', reviewed);
                    resolve();
                  }
                  document.addEventListener('transcript-processed', reviewed);
                });
              }, original.id);
              app.finishTranscript();
              await page.evaluate(() => window.reviewedTranscript);
            }
            afterReceipt = {clip:await clip.textContent(), transcript:await transcript.textContent()};
            await page.screenshot({path:testInfo.outputPath('after-receipt.png')});

            const response = page.waitForResponse(res => new URL(res.url()).pathname === '/captions' && res.request().method() === 'POST');
            await press(send);
            const observed = await response;
            const [attemptedFirst, second] = app.observe().posts;
            expect(app.observe().posts).toHaveLength(2);
            expect(attemptedFirst).toEqual({entry:first, status:'response-lost'});
            expect(observed.request().postDataJSON()).toEqual(second.entry);
            expect(second.entry.text).toBe(secondWords);
            expect(second.entry.id).toMatch(/\S/);
            expect(second.entry.id).not.toBe(first.id);
            expect(app.observe().receipts).toEqual([first.id]);
            await expect(page.locator('html')).toHaveAttribute('data-test-page', 'initial');
            expect(navigations).toEqual([]);

            if (seeded && scenario.defect === 'retain-used-clip') {
              expect(second.entry.uploadId).toBe(original.id);
              expect(observed.status()).toBe(409);
              expect(second.status).toBe(409);
              expect(app.observe().saved).toEqual([first]);
              await expect(warning).toHaveText('This recording has already been used. Attach another recording to try again.');
              await expect(warning).toBeVisible();
              await expect(editor).toHaveValue(secondWords);
              await expect(history).toHaveText([sentWords]);
            } else {
              const expectedUpload = seeded && scenario.defect === 'clear-new-clip' ? undefined : newer?.id;
              if (expectedUpload) expect(second.entry.uploadId, 'second request uses the replacement upload').toBe(expectedUpload);
              else expect(second.entry, 'second request omits the used upload').not.toHaveProperty('uploadId');
              expect(observed.status()).toBe(200);
              expect(second.status).toBe(200);
              expect(app.observe().saved).toEqual([first, second.entry]);
              expect(app.observe().bound).toEqual(expectedUpload ? [original.id, expectedUpload] : [original.id]);
              expect(afterReceipt.clip).toBe(expectedUpload ? 'Linen sample' : 'No recording attached');
              await expect(history).toHaveText([sentWords, secondWords]);
              await expect(editor).toHaveValue('');
              await expect(send).toBeDisabled();
              await expect(warning).toBeHidden();
              if (checkTranscript) expect(afterReceipt.transcript, 'late transcript leaves the newer transcript in view')
                .toBe(seeded ? 'A stone arch' : replacementTranscript);
            }
            await page.screenshot({path:testInfo.outputPath('after-second-send.png')});
          } finally {
            const observed = {mode, touch, afterReceipt, navigations, ...app.observe()};
            await app.close();
            await testInfo.attach('observations', {body:JSON.stringify(observed,null,2), contentType:'application/json'});
          }
        });
      }
    }
  });
}
