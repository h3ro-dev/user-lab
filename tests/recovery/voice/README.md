# Recover a field note after a lost save response

Wetland field notes is a fictional editor for a text observation and a short audio sample. The fixture accepts the first save, then drops the connection before the response body finishes. After a reload, history comes back empty. A separate loopback request asks for the receipt by submission ID and waits until the fixture releases it.

Run the demo from the repository root and open the printed URL.

```sh
node tests/recovery/voice/field-notes.mjs
```

Enter a note, choose **Use creek clip**, and save. When the warning appears, reload. Optionally change the text or choose **Use rain clip**. Press Return in the terminal to deliver the receipt. The accepted note appears in history, the warning clears, and any edits or replacement clip remain in the editor.

Two optional arguments seed defects. `ignore-late-receipt` leaves the warning and unchanged draft even after the receipt arrives. `match-upload-id` clears newer work when the replacement uses the same upload slot. Each server run starts with an empty history on a new local port.

```sh
npx playwright test tests/recovery/voice/field-notes.spec.mjs --browser=all \
  --workers=3 --fully-parallel --reporter=list --output=test-results/voice
```

The suite checks an unchanged draft, fresh text, and a replacement recording in Chromium, Firefox, and WebKit on desktop and emulated touch. Each scenario checks the fix and confirms the visible outcome of its seeded defect. The server holds the receipt behind a test-controlled promise. The audio is a small synthesized WAV played locally. The sample uses no microphone, external services, or browser retries.

The receipt ID and the draft revision play different roles. A matching receipt confirms the original submission and clears the warning. The composer clears only when its revision still matches the one that was sent. Two distinct recordings can share an upload ID, so upload identity alone cannot establish whether a draft changed.
