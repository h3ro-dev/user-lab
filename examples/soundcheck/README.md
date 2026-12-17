# Dune sound check

A recording is still loading when you select a different one. Which recording plays when the first server reply arrives?

This example uses a local web server and two generated WAV files. It needs Node.js 22 or later. The page never asks for microphone access. Only use fictional notes. The server keeps the example data in memory until you close it.

## Try it

From the repository root, run `node examples/soundcheck/desk.mjs` and open the printed loopback URL.

1. Choose **Low tone** and press **Load playback**. The server holds the recording.
2. Choose **High tone**. Press **Load playback** and **Play recording**.
3. Press **Release reply** while the high tone plays. The sound should stay at 660 Hz. The earlier 220 Hz response has arrived too late.
4. Press Ctrl+C in the terminal to end the exercise. Start a fresh server for each comparison.

To hear the defect, run `node examples/soundcheck/desk.mjs late-playback play-stale` and repeat the same steps. The high tone stops. Press **Play recording** again and you hear the low tone while the selector still shows High tone.

## Three more experiments

Append a scenario to `node examples/soundcheck/desk.mjs`.

| Scenario | What to do | What should happen |
| --- | --- | --- |
| `late-list` | Refresh the list, select the other recording, type a note and release the reply. | The list reverses order. Your choice and words survive. |
| `retry-playback` | Type a note, load Low tone and retry after the simulated 503 error. | The audio loads, the editor keeps the draft and the server has no saved note. |
| `late-save` | Save a note. While the reply is pending, erase it and type the same words again. Release the reply. | The first note appears once in history. The new draft stays editable. Only a deliberate second save sends another request. |

The delayed save happens after the server has stored the first note. Comparing the text alone loses the next draft. The editor counts changes to the text and recording. It clears the draft only if that count still matches the count when Save was pressed.

You can also release a held reply from the terminal with `list`, `playback` or `save`, depending on the exercise.

## Run the tests

From the repository root, run `npm ci`, `npm run browsers` and `npm run soundcheck`. Five checks run on desktop and emulated touch in Chromium, Firefox and WebKit. The recording tests compare SHA-256 hashes of the bytes in the player and observe its playback time advancing with sound muted. The list test tracks the original editor, focus, selection range and direction. The two delayed saves cover the same recording and a different one. Both inspect what the server received and the unique ID assigned to each deliberate press.

Each test attaches a JSON observation to the Playwright result. For a negative control, run the same assertions with a seeded defect. Each command below should fail at its corresponding check.

```sh
USER_LAB_SOUNDCHECK_MODE=play-stale npm run soundcheck -- --grep "late playback"
USER_LAB_SOUNDCHECK_MODE=reset-on-list npm run soundcheck -- --grep "late list"
USER_LAB_SOUNDCHECK_MODE=save-on-retry npm run soundcheck -- --grep "retry playback"
USER_LAB_SOUNDCHECK_MODE=clear-next npm run soundcheck -- --grep "late save"
```
