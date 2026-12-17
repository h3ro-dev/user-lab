# Chat draft recovery

Dispatch chat is a fictional two-device conversation. Playwright holds the first send's HTTP response after the local server puts that message in history. The next draft includes text and an attachment. The suite checks what happens when the receipt arrives and when another device sends exactly the words still in the draft.

## Try it

From the repository root, start the fixture and open the printed chat URL.

```sh
node tests/recovery/drafts/chat.mjs
```

1. Send any message from the main device. The chat shows **Waiting for confirmation**.
2. Change the draft and attach a small file. Try switching to the other-device URL in a second window and sending the same words as the new draft.
3. Press Return in the fixture's terminal to deliver the first receipt. The original message appears in history. The new draft and file stay in the composer. Reload and send the restored draft.
4. Compare with `node tests/recovery/drafts/chat.mjs clear-on-receipt` or `node tests/recovery/drafts/chat.mjs match-message-text`. Each run starts with an empty conversation on a new local port.

The fixture holds the response until you release it, so you can inspect every step. The other-device page has its own composer and sends a real message to the fixture. Message history is held in the running server. Draft text and up to 4 KB of attachment data use browser storage.

## Run the regressions

Install this repository's dependencies and Playwright browsers as described in the root README, then run:

```sh
npx playwright test tests/recovery/drafts/chat.spec.mjs --browser=all \
  --workers=3 --fully-parallel --reporter=list --output=test-results/drafts
```

The suite runs two scenarios in Chromium, Firefox and WebKit on desktop and emulated touch. Each scenario tests the corrected behavior and verifies the expected outcome of a seeded failure. Browser retries are disabled. Playwright uses touch taps for the touch profile and attaches a synthetic file through the file input. Output includes screenshots and an `observations.json` record of each run's browser state and the fixture's message ledger.

To see the success assertions fail against the seeded defects, run these two commands. Each should report six failures at its draft assertion.

```sh
USER_LAB_DRAFTS_MODE=clear-on-receipt npx playwright test tests/recovery/drafts/chat.spec.mjs \
  --browser=all --grep 'late receipt preserves' --output=test-results/drafts-late-receipt
USER_LAB_DRAFTS_MODE=match-message-text npx playwright test tests/recovery/drafts/chat.spec.mjs \
  --browser=all --grep 'same words on another device preserves' --output=test-results/drafts-same-words
```

## How the race is handled

- **Identify the send.** Each submission has a unique ID. The response confirms that ID. Messages from the other device update history independently and can share the same text.
- **Keep the next draft.** The app records the editor revision when Send is pressed. Clearing the composer requires a receipt for that submission and an unchanged revision. Typing or attaching a file advances the revision.
- **Check the user outcome.** The test inspects the draft, visible attachment, focus and caret before and after delivery. Reload restores the draft and focuses the editor. The test sends that recovered draft, compares the saved payload byte for byte and verifies the confirmed history row after a second reload.
