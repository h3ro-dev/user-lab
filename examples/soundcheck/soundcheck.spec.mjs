import {expect, test} from '@playwright/test';
import {startDesk} from './desk.mjs';
import {observeSubmissionOrder} from '../../lib/submission-order.mjs';

test.describe.configure({retries:0});
for (const touch of [false,true]) {
  test.describe(touch ? 'touch' : 'desktop', () => {
    test.use({hasTouch:touch, viewport:touch ? {width:390,height:740} : {width:1366,height:768}});

    function controls(page) {
      const audio = page.locator('#player');
      const press = name => {
        const button = page.getByRole('button',{name,exact:true});
        return touch ? button.tap() : button.click();
      };
      const digest = () => audio.evaluate(async node => {
        if (!node.getAttribute('src')) return null;
        const bytes = await fetch(node.src).then(response => response.arrayBuffer());
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2,'0')).join('');
      });
      return {
        audio, press, digest,
        selected:page.getByLabel('Recording',{exact:true}),
        draft:page.getByRole('textbox',{name:'Draft note'}),
        listStatus:page.getByRole('status',{name:'List status'}),
        playStatus:page.getByRole('status',{name:'Playback status'}),
        history:page.getByRole('list',{name:'Saved notes'}).getByRole('listitem'),
        async playTone(id, desk) {
          await expect.poll(digest).toBe(desk.digest(id));
          await audio.evaluate(node => { node.muted = true; });
          await press('Play recording');
          await expect.poll(() => audio.evaluate(node => !node.paused && !node.error && node.currentTime > 0.15)).toBe(true);
          return audio.evaluate(node => node.currentTime);
        },
      };
    }

    async function withDesk(page, testInfo, scenario, exercise) {
      const mode = process.env.USER_LAB_SOUNDCHECK_MODE ?? 'fixed';
      const desk = await startDesk({scenario,mode});
      const ui = controls(page);
      const evidence = {};
      try {
        await page.goto(desk.origin);
        await expect(ui.listStatus).toHaveText('Recordings ready');
        await exercise(desk,ui,evidence);
      } finally {
        const capture = {scene:scenario,mode,touch,...desk.observe(),...evidence};
        await desk.close();
        await testInfo.attach('observations', {body:JSON.stringify(capture,null,2),contentType:'application/json'});
      }
    }

    test('late playback keeps the recording the person chose', async ({page},testInfo) => {
      await withDesk(page,testInfo,'late-playback',async (desk,ui,evidence) => {
        const note = 'Compare the two marker tones';
        await ui.draft.fill(note);
        await ui.press('Load playback');
        await expect.poll(() => desk.observe().reads).toEqual([{id:'low',status:null}]);
        await ui.selected.selectOption('high');
        await ui.press('Load playback');
        await expect(ui.playStatus).toHaveText('High tone ready');
        evidence.highStartedAt = await ui.playTone('high',desk);
        await page.evaluate(() => {
          window.staleAudioReviewed = new Promise(resolve => {
            function reviewed(event) {
              if (event.detail !== 'low') return;
              document.removeEventListener('audio-read-processed',reviewed);
              resolve();
            }
            document.addEventListener('audio-read-processed',reviewed);
          });
        });
        await ui.press('Release reply');
        await page.evaluate(() => window.staleAudioReviewed);
        await expect(ui.selected).toHaveValue('high');
        evidence.afterLateRead = await ui.digest();
        expect(evidence.afterLateRead, 'a late response cannot replace the bytes of the playing recording').toBe(desk.digest('high'));
        await expect.poll(() => ui.audio.evaluate(node => node.currentTime)).toBeGreaterThan(evidence.highStartedAt);
        await expect(ui.draft).toHaveValue(note);
        await ui.selected.selectOption('low');
        await ui.press('Load playback');
        await expect(ui.playStatus).toHaveText('Low tone ready');
        evidence.lowStartedAt = await ui.playTone('low',desk);
        evidence.lowDigest = await ui.digest();
        expect(evidence.lowDigest).not.toBe(evidence.afterLateRead);
        expect(desk.observe().postRequests).toEqual([]);
        expect(desk.observe().notes).toEqual([]);
      });
    });

    test('late list keeps the current draft and selection', async ({page},testInfo) => {
      await withDesk(page,testInfo,'late-list',async (desk,ui,evidence) => {
        await ui.draft.fill('Check the lower marker');
        await ui.press('Save note');
        await expect(ui.history).toHaveText(['Check the lower marker · Low tone']);
        const [first] = desk.observe().notes;
        await ui.press('Refresh list');
        await expect.poll(() => desk.observe().listReads).toBe(2);
        await expect(ui.listStatus).toHaveText('Refreshing recordings');
        await ui.selected.selectOption('high');
        const newest = 'High marker confirmed at the north flag';
        await ui.draft.fill(newest);
        await ui.press('Load playback');
        await expect(ui.playStatus).toHaveText('High tone ready');
        evidence.highStartedAt = await ui.playTone('high',desk);
        await ui.draft.focus();
        evidence.selectionBeforeRefresh = await ui.draft.evaluate(node => {
          window.originalDraftNode = node;
          node.setSelectionRange(5,11,'backward');
          return {start:node.selectionStart,end:node.selectionEnd,direction:node.selectionDirection,text:node.value.slice(node.selectionStart,node.selectionEnd)};
        });
        expect(evidence.selectionBeforeRefresh.text).toBe('marker');
        await expect(ui.draft).toBeFocused();
        desk.releaseList();
        await expect(ui.listStatus).toHaveText('Recordings ready');
        expect(await ui.selected.locator('option').allTextContents()).toEqual(['High tone','Low tone']);
        evidence.selectionAfterRefresh = await ui.selected.inputValue();
        evidence.draftAfterRefresh = await ui.draft.inputValue();
        expect(evidence.selectionAfterRefresh, 'a stale list cannot reset the selected recording').toBe('high');
        expect(evidence.draftAfterRefresh).toBe(newest);
        evidence.editorAfterRefresh = await ui.draft.evaluate(node => ({
          sameNode:node === window.originalDraftNode, focused:document.activeElement === node,
          start:node.selectionStart,end:node.selectionEnd,direction:node.selectionDirection,text:node.value.slice(node.selectionStart,node.selectionEnd),
        }));
        expect(evidence.editorAfterRefresh).toEqual({sameNode:true,focused:true,...evidence.selectionBeforeRefresh});
        expect(await ui.digest()).toBe(desk.digest('high'));
        expect(desk.observe().postRequests).toEqual([first]);
        expect(desk.observe().notes).toEqual([first]);

        const response = page.waitForResponse(r => new URL(r.url()).pathname === '/notes' && r.request().method() === 'POST');
        await ui.press('Save note');
        const request = await response;
        expect(request.status()).toBe(201);
        const [prior, next] = desk.observe().notes;
        expect(prior).toMatchObject({recordingId:'low',text:'Check the lower marker'});
        expect(next).toEqual({id:expect.any(String),recordingId:'high',text:newest});
        expect(request.request().postDataJSON()).toEqual(next);
        expect(next.id).not.toBe(prior.id);
        await expect(ui.history).toHaveText(['Check the lower marker · Low tone',newest + ' · High tone']);
        expect(desk.observe().postRequests).toEqual([prior,next]);
        expect(desk.observe().notes).toHaveLength(2);
      });
    });

    test('retry playback leaves the draft unsent', async ({page},testInfo) => {
      await withDesk(page,testInfo,'retry-playback',async (desk,ui,evidence) => {
        const note = 'Listen again near the dune marker';
        const save = page.getByRole('button',{name:'Save note', exact:true});
        const order = await observeSubmissionOrder(save,'note-queued');
        try {
          await ui.draft.fill(note);
          await ui.press('Load playback');
          await expect(page.getByRole('alert')).toBeVisible();
          expect(desk.observe().reads).toEqual([{id:'low',status:503}]);
          await ui.press('Retry playback');
          await expect(ui.playStatus).toHaveText('Low tone ready');
          evidence.lowStartedAt = await ui.playTone('low',desk);
          expect(desk.observe().reads).toEqual([{id:'low',status:503},{id:'low',status:200}]);
          evidence.beforeSave = await order.read();
          expect(desk.observe().postRequests, 'retrying playback cannot submit the draft').toEqual([]);
          expect(desk.observe().notes).toEqual([]);
          await expect(ui.history).toHaveCount(0);
          await expect(ui.draft).toHaveValue(note);
          await expect(ui.selected).toHaveValue('low');

          // The same words and one server record can hide a request already
          // waiting in the browser. Compare queue entry with the actual press.
          await ui.press('Save note');
          await expect(ui.history).toHaveText([note + ' · Low tone']);
          const {notes, postRequests} = desk.observe();
          expect(notes).toEqual([{id:expect.stringMatching(/\S/),recordingId:'low',text:note}]);
          expect(postRequests).toEqual(notes);
          evidence.afterSave = await order.read();
          expect(evidence.beforeSave, 'retrying playback cannot queue the draft').toEqual([]);
          expect(evidence.afterSave).toEqual([{kind:'press'},{kind:'queued',id:notes[0].id}]);
        } finally {
          await order.dispose();
        }
      });
    });

    for (const next of [{id:'low',name:'Low tone',kind:'the same recording'},{id:'high',name:'High tone',kind:'a different recording'}]) {
      test(`late save preserves identical words retyped on ${next.kind}`, async ({page},testInfo) => {
        await withDesk(page,testInfo,'late-save',async (desk,ui,evidence) => {
          const text = 'Measure the north marker again';
          const waitForSave = () => page.waitForResponse(response => new URL(response.url()).pathname === '/notes' && response.request().method() === 'POST');
          await ui.draft.fill(text);
          const firstResponse = waitForSave();
          await ui.press('Save note');
          await expect.poll(() => desk.observe().notes.length).toBe(1);
          const [first] = desk.observe().notes;
          expect(first).toEqual({id:expect.any(String),recordingId:'low',text});
          expect(desk.observe().postRequests).toEqual([first]);
          expect(desk.observe().saveReplies).toEqual([]);
          await expect(ui.history).toHaveCount(0);

          if (next.id !== 'low') await ui.selected.selectOption(next.id);
          await ui.draft.fill('');
          await ui.draft.fill(text);
          await expect(ui.draft).toHaveValue(text);
          await expect(page.getByRole('button',{name:'Save note'})).toBeDisabled();
          expect(desk.observe().postRequests).toEqual([first]);
          desk.releaseSave();
          const saved = await firstResponse;
          expect(saved.status()).toBe(201);
          expect(saved.request().postDataJSON()).toEqual(first);
          await expect(ui.history).toHaveText([text + ' · Low tone']);
          evidence.nextRecording = next.id;
          evidence.draftAfterReceipt = await ui.draft.inputValue();
          expect(evidence.draftAfterReceipt, 'a receipt cannot clear identical words retyped after submission').toBe(text);
          await expect(ui.selected).toHaveValue(next.id);
          await expect(page.getByRole('button',{name:'Save note'})).toBeEnabled();
          expect(desk.observe().postRequests).toEqual([first]);
          expect(desk.observe().saveReplies).toEqual([first.id]);

          const secondResponse = waitForSave();
          await ui.press('Save note');
          const savedAgain = await secondResponse;
          expect(savedAgain.status()).toBe(201);
          const [original,second] = desk.observe().notes;
          expect(original).toEqual(first);
          expect(second).toEqual({id:expect.any(String),recordingId:next.id,text});
          expect(second.id).not.toBe(first.id);
          expect(savedAgain.request().postDataJSON()).toEqual(second);
          await expect(ui.history).toHaveText([text + ' · Low tone',text + ' · ' + next.name]);
          await expect(ui.draft).toHaveValue('');
          expect(desk.observe().postRequests).toEqual([first,second]);
          expect(desk.observe().saveReplies).toEqual([first.id,second.id]);
        });
      });
    }
  });
}
