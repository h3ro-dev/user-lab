# Gallery caption outbox

The gallery caption desk attaches a synthetic recording to a caption. The server binds each upload to one caption. The first caption is saved, but the browser loses the HTTP response before it can read the receipt. The same editor keeps the next draft open while a separate request waits for the exact first receipt.

## Try it

```sh
node tests/recovery/outbox/captions.mjs
```

1. Open the printed local URL. Write a caption, attach the stone sample, and send.
2. Start another caption while the first is sending. Type `loss` in the terminal and press Return. Once the warning appears, edit the new caption. You can also attach the linen sample as a replacement.
3. Type `receipt` in the terminal and press Return. The first caption appears in history. The next text stays in the editor. The used stone attachment clears, and a linen replacement stays attached.
4. If you selected the linen sample, type `transcript` in the terminal, then press Return. The delayed stone transcript leaves the linen transcript intact. Send the second caption.

Run `node tests/recovery/outbox/captions.mjs retain-used-clip` to try the broken version. Four modes reproduce failures in the same editor.

| Mode | What the user sees |
| --- | --- |
| `retain-used-clip` | Without a replacement, the second send carries the first clip again. The server returns HTTP 409 and the second caption stays unsent. |
| `clear-retyped-words` | Type the first caption again on purpose while waiting. The original receipt erases the new draft. |
| `clear-new-clip` | The receipt removes the linen sample along with the original. The second caption arrives without its recording. |
| `apply-stale-transcript` | The stone transcript appears on the linen recording. |

## Run the regressions

```sh
npm run recovery:outbox
```

The 48 checks cover all four scenarios and their seeded counterparts in Chromium, Firefox, and WebKit on desktop and emulated touch. It checks the second request body, the server's commit records, and what the caption editor shows without reloading. The fixture uses synthesized WAV samples and a loopback server. It uses no microphone or browser retries.
