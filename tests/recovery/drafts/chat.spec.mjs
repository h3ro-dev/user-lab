import {expect, test} from '@playwright/test';
import {mkdir, writeFile} from 'node:fs/promises';
import {startChat} from './chat.mjs';

const originalText = 'The loading dock opens at nine.';
const followingText = 'Move the pickup to Friday.';
const file = {name: 'pickup-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Dispatch note for the next pickup.\n')};
const outgoingAttachment = {name: file.name, base64: file.buffer.toString('base64')};
const layouts = {
  desktop: {viewport: {width: 1366, height: 768}, hasTouch: false},
  touch: {viewport: {width: 375, height: 667}, hasTouch: true},
};

test.describe.configure({retries: 0});
const draft = page => page.getByRole('textbox', {name: 'Draft'});
const confirm = page => page.getByRole('status');
const rows = page => page.getByRole('list', {name: 'Messages'}).getByRole('listitem');
const attachment = page => page.locator('#attached');
const send = page => page.getByRole('button', {name: 'Send message'});

async function snapshot(page) {
  await expect(draft(page)).toBeVisible();
  const attached = await attachment(page).isVisible();
  if (attached) await expect(attachment(page)).toBeInViewport();
  return {
    text: await draft(page).inputValue(),
    attachment: attached ? await attachment(page).innerText() : null,
    focused: await draft(page).evaluate(editor => editor === document.activeElement),
    caret: await draft(page).evaluate(editor => editor.selectionStart),
  };
}

const savedDraft = caret => ({
  text: followingText,
  attachment: 'Attached file: ' + file.name,
  focused: true,
  caret,
});

async function exercise({page, browser, layout, info, mode, collision, expectLoss}) {
  const fixture = await startChat(mode);
  const tap = layout.hasTouch ? control => control.tap() : control => control.click();
  const evidence = {mode, browser: info.project.name, touch: layout.hasTouch, collision, expectLoss, checkpoints: {}};
  const track = async name => {
    const state = await snapshot(page);
    evidence.checkpoints[name] = state;
    await page.screenshot({path: info.outputPath(name + '.png'), animations: 'disabled'});
    return state;
  };
  let other;
  try {
    await page.goto(fixture.base);
    await expect(draft(page)).toBeEnabled();
    await expect.poll(() => fixture.observe().listening).toEqual(['desk']);

    await test.step('Commit the first message and hold its receipt', async () => {
      await draft(page).fill(originalText);
      await tap(send(page));
      await expect(confirm(page)).toHaveText('Waiting for confirmation.');
      await expect.poll(() => fixture.observe().holding).toBe(true);
      evidence.initial = fixture.observe();
      expect(evidence.initial.history).toEqual([
        {id: expect.stringMatching(/^desk-/), device: 'desk', text: originalText, attachment: null},
      ]);
      expect(evidence.initial.received).toBe(1);
      await expect(rows(page)).toHaveCount(0);
    });

    const caret = followingText.length - 1;
    await test.step('Write the following draft and attach a different file', async () => {
      await draft(page).fill(followingText);
      await page.getByLabel('Attach a file').setInputFiles(file);
      await expect(attachment(page)).toBeVisible();
      await draft(page).focus();
      await draft(page).press('ArrowLeft');
      expect(await track('following-draft')).toEqual(savedDraft(caret));
    });

    if (collision) {
      await test.step('Let a second device send exactly the same words', async () => {
        other = await browser.newPage({...layout});
        await other.goto(fixture.base + '/?device=other');
        await expect(draft(other)).toBeEnabled();
        await expect.poll(() => fixture.observe().listening).toEqual(['desk', 'other']);
        await draft(other).fill(followingText);
        await tap(send(other));
        await expect(confirm(other)).toHaveText('Message confirmed.');
        const message = rows(page).filter({hasText: 'Other device'});
        await expect(message).toBeVisible();
        await expect(message).toHaveText('Other device' + followingText);
        const state = await track('other-device-message');
        if (expectLoss) {
          expect(state).toEqual({text: '', attachment: null, focused: true, caret: 0});
        } else {
          expect(state).toEqual(savedDraft(caret));
        }
        expect(fixture.observe().holding).toBe(true);
      });
    }

    await test.step('Deliver the original receipt and inspect the current draft', async () => {
      fixture.releaseReceipt();
      await expect(confirm(page)).toHaveText('Message confirmed.');
      const message = rows(page).filter({hasText: 'This device'});
      await expect(message).toBeVisible();
      await expect(message).toHaveText('This device' + originalText);
      await expect(rows(page)).toHaveCount(collision ? 2 : 1);
      const state = await track('own-receipt');
      if (expectLoss) {
        expect(state).toEqual({text: '', attachment: null, focused: true, caret: 0});
      } else {
        expect(state).toEqual(savedDraft(caret));
      }
    });

    await test.step('Reload, recover the draft, and verify the exact history', async () => {
      await page.reload();
      await expect(draft(page)).toBeEnabled();
      const state = await track('after-reload');
      if (expectLoss) {
        expect(state.text).toBe('');
        expect(state.attachment).toBeNull();
      } else {
        expect(state).toEqual(savedDraft(followingText.length));
      }
      const {history, received} = fixture.observe();
      expect(history[0]).toEqual(evidence.initial.history[0]);
      expect(received).toBe(collision ? 2 : 1);
      if (collision) {
        expect(history[1]).toEqual({
          id: expect.stringMatching(/^other-/), device: 'other', text: followingText, attachment: null,
        });
      }
      expect(await rows(page).evaluateAll(items => items.map(item => item.dataset.messageId)))
        .toEqual(history.map(message => message.id));
      for (const [index, message] of history.entries()) {
        await expect(rows(page).nth(index)).toBeVisible();
        const sender = message.device === 'desk' ? 'This device' : 'Other device';
        await expect(rows(page).nth(index)).toHaveText(sender + message.text);
      }
    });

    if (!expectLoss) {
      await test.step('Send the restored draft and check the uploaded bytes', async () => {
        await tap(send(page));
        await expect(confirm(page)).toHaveText('Message confirmed.');
        await expect(draft(page)).toHaveValue('');
        await expect(attachment(page)).toBeHidden();
        const restored = fixture.observe().history.at(-1);
        expect(restored).toEqual({
          id: expect.stringMatching(/^desk-/), device: 'desk', text: followingText, attachment: outgoingAttachment,
        });
        expect(restored.id).not.toBe(evidence.initial.history[0].id);
        await page.reload();
        await expect(draft(page)).toBeEnabled();
        await expect(draft(page)).toHaveValue('');
        const message = rows(page).last();
        await expect(message).toBeVisible();
        await expect(message).toHaveAttribute('data-message-id', restored.id);
        await expect(message).toHaveText('This device' + followingText + ' · ' + file.name);
        await track('following-message-confirmed');
      });
    }
    evidence.verified = true;
  } finally {
    evidence.final = fixture.observe();
    try {
      await other?.close();
    } finally {
      await fixture.close();
      await mkdir(info.outputDir, {recursive: true});
      await writeFile(info.outputPath('observations.json'), JSON.stringify(evidence, null, 2) + '\n');
    }
  }
}

const modeOverride = process.env.USER_LAB_DRAFTS_MODE;

for (const [name, layout] of Object.entries(layouts)) {
  test.describe(name, () => {
    test.use({...layout, serviceWorkers: 'block'});
    for (const [scenario, bugMode, collision] of [
      ['late receipt', 'clear-on-receipt', false],
      ['same words on another device', 'match-message-text', true],
    ]) {
      test(scenario + ' preserves the next draft', async ({page, browser}, info) => {
        await exercise({page, browser, layout, info, mode: modeOverride ?? 'correct', collision, expectLoss: false});
      });

      test(scenario + ' exposes the seeded draft loss', async ({page, browser}, info) => {
        await exercise({page, browser, layout, info, mode: bugMode, collision, expectLoss: true});
      });
    }
  });
}
