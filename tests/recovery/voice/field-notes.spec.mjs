import {test, expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import {startFieldNotes} from './field-notes.mjs';

const original = 'Tracks by the boardwalk';
const replacement = 'Fresh tracks by the footbridge';
const scenarios = [
  {name:'unchanged draft', text:original, clip:'Creek clip', defect:'ignore-late-receipt'},
  {name:'fresh text', text:replacement, clip:'Creek clip', defect:'match-upload-id'},
  {name:'replacement recording', text:original, clip:'Rain clip', defect:'match-upload-id'},
];
const hash = source => source ? createHash('sha256').update(source).digest('hex') : null;

test.describe.configure({retries:0});
for (const touch of [false, true]) {
  test.describe(touch ? 'touch' : 'desktop', () => {
    test.use({hasTouch:touch, viewport:touch ? {width:375,height:667} : {width:1366,height:768}});
    for (const scenario of scenarios) {
      for (const seeded of [false, true]) {
        const title = scenario.name + (seeded ? ' exposes the seeded defect' : ' reconciles the late receipt');
        test(title, async ({page}, testInfo) => {
          const mode = seeded ? scenario.defect : process.env.USER_LAB_VOICE_MODE ?? 'fixed';
          const app = await startFieldNotes(mode);
          const editor = page.getByRole('textbox', {name:'Observation'});
          const warning = page.locator('#warning');
          const save = page.getByRole('button', {name:'Save note'});
          const preview = page.locator('#preview');
          const history = page.getByRole('list', {name:'Saved observations'}).getByRole('listitem');
          const press = button => touch ? button.tap() : button.click();
          try {
            await page.goto(app.origin);
            await expect(page.getByRole('status')).toHaveText('No saved observations yet');
            await editor.fill(original);
            await press(page.getByRole('button', {name:'Use creek clip'}));
            const initialAudio = await preview.getAttribute('src');
            expect(initialAudio).toMatch(/^data:audio\/wav;base64,/);
            await press(save);
            await expect(warning).toBeVisible();
            const accepted = app.observe();
            expect(accepted.lost).toBe(1);
            expect(accepted.ledger).toHaveLength(1);
            const first = accepted.ledger[0];
            expect(first).toMatchObject({text:original, clip:{name:'Creek clip', source:initialAudio, uploadId:'sample-audio-slot'}});
            expect(accepted.postRequests).toEqual([first.id]);
            expect(accepted.published).toEqual([]);
            if (scenario.text !== original) await editor.fill(scenario.text);

            await page.reload({waitUntil:'domcontentloaded'});
            await expect(page.getByRole('status')).toHaveText('No saved observations yet');
            await expect(history).toHaveCount(0);
            await expect(warning).toBeVisible();
            await expect(editor).toHaveValue(scenario.text);
            await expect(preview).toHaveAttribute('src', initialAudio);
            await expect.poll(() => app.observe().receiptRequests).toEqual([first.id]);
            const stale = app.observe();
            expect(stale.reads).toEqual([[], []]);
            expect(stale.published).toEqual([]);

            if (scenario.clip !== 'Creek clip') await press(page.getByRole('button', {name:'Use rain clip'}));
            await expect(page.getByRole('button', {name:'Use ' + scenario.clip.toLowerCase()})).toHaveAttribute('aria-pressed', 'true');
            const currentAudio = await preview.getAttribute('src');
            await expect(page.locator('#attachment')).toHaveText(scenario.clip);
            await expect(preview).toBeInViewport();
            if (scenario.clip !== 'Creek clip') expect(currentAudio).not.toBe(initialAudio);
            await expect(warning).toBeVisible();
            await expect(history).toHaveCount(0);
            await page.screenshot({path:testInfo.outputPath('before-receipt.png')});

            app.release();
            await expect(history).toHaveText([original + ' · Creek clip']);
            const retain = seeded ? scenario.defect === 'ignore-late-receipt' : scenario.name !== 'unchanged draft';
            if (retain) {
              await expect(editor).toHaveValue(scenario.text);
              await expect(preview).toHaveAttribute('src', currentAudio);
              await expect(page.locator('#attachment')).toHaveText(scenario.clip);
            } else {
              await expect(editor).toHaveValue('');
              await expect(preview).toBeHidden();
              await expect(page.locator('#attachment')).toHaveText('No recording attached');
              await expect(save).toBeDisabled();
            }
            if (seeded && scenario.defect === 'ignore-late-receipt') await expect(warning).toBeVisible();
            else await expect(warning).toBeHidden();
            await page.screenshot({path:testInfo.outputPath('after-receipt.png')});

            if (!seeded) {
              await page.reload({waitUntil:'domcontentloaded'});
              await expect(history).toHaveText([original + ' · Creek clip']);
              await expect(editor).toHaveValue(retain ? scenario.text : '');
              await expect(warning).toBeHidden();
              if (retain) {
                await expect(preview).toHaveAttribute('src', currentAudio);
                await press(save);
                await expect(history).toHaveText([original + ' · Creek clip', scenario.text + ' · ' + scenario.clip]);
                const [prior, next] = app.observe().ledger;
                expect(next.id).not.toBe(prior.id);
                expect(next).toMatchObject({text:scenario.text, clip:{name:scenario.clip, source:currentAudio, uploadId:prior.clip.uploadId}});
                await expect(editor).toHaveValue('');
              }
              expect(app.observe().ledger).toHaveLength(retain ? 2 : 1);
              expect(app.observe().postRequests).toEqual(app.observe().ledger.map(record => record.id));
              expect(app.observe().receiptRequests).toEqual([first.id]);
              expect(app.observe().lost).toBe(1);
            }
          } finally {
            const report = app.observe();
            const ledger = report.ledger.map(({id, text, clip}) => ({id, text, recording:clip?.name, uploadId:clip?.uploadId, audioDigest:hash(clip?.source)}));
            await app.close();
            await testInfo.attach('observations', {body:JSON.stringify({...report, ledger, mode, touch}, null, 2), contentType:'application/json'});
          }
        });
      }
    }
  });
}
