# Can you trust the confirmation?

Run `npm run confirmation` to exercise a fictional observatory desk on Chromium, WebKit and Firefox. Six sequences run on desktop and touch in each browser. All 36 tests use real browser events and loopback HTTP. Each one gets its own desk and browser context.

## Try it yourself

Start a desk with Node 22 or later. Pick one of these commands and open the printed address.

| Command | What the desk does |
| --- | --- |
| `node examples/confirmation/desk.mjs` | Accepts both requests |
| `node examples/confirmation/desk.mjs reject-parent` | Declines the first request |
| `node examples/confirmation/desk.mjs reject-child` | Accepts the first request and declines the second |

1. Type **Check the guide camera**. Attach a small fictional text checklist if you like. Press **Submit request**.
2. Type **Reserve the alignment tool**. Press **Queue next request**, then type **Bring a spare battery**. Leave those last words in the editor.
3. Type `parent` in the terminal and press Return. If the first request was accepted, check that **Accepted requests** lists only the camera. Type `child` to release the second reply.
4. Refresh. The battery reminder should still be in the editor. Open any saved draft to check its words and its own checklist. Opening the draft leaves the server history alone. Reopen the battery reminder to get back to your latest words.
5. Press Ctrl+C. Start a new desk to try a different sequence. This time refresh before one of the replies. Release the reply, refresh again, and compare the two lists.

## What the tests measure

The desk holds each reply until the test can compare what a person sees with the exact body and status on the server. If the first request fails, the second should never leave the browser. If the second fails, only that one needs recovery.

The test pauses a file read, double-presses Submit and types the next words. It expects one file read, one request and an intact editor. Another check sends identical words with two different checklists. A late reply can retire only the draft with the matching ID.

A real browser difference surfaced here. When we saved pending work only in a failed request handler, a refresh in Chromium could clear the page before the handler ran. The example now saves pending work before sending and checks accepted IDs on reload. A reload during a file read can require selecting the file again. This is a local teaching example with a single tab, temporary server history, and fictional data. Keep personal information out of it.

## Verify that a broken desk fails

Run these one at a time. Each command should fail six checks for the named fault.

```sh
USER_LAB_CONFIRMATION_MODE=announce-early npm run confirmation -- --grep 'both requests must succeed'
USER_LAB_CONFIRMATION_MODE=reuse-key npm run confirmation -- --grep 'child rejects'
```

The first desk announces success while the second response is still pending. The second reuses a declined ID for fresh text. The test catches the duplicate key and the desk returns HTTP 409. The attached observations include both the accepted list and the sequence of requests.
