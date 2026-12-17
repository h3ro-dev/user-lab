# User Lab

User Lab explores browser applications, verifies outcomes, and turns successful discoveries into repeatable Playwright tests. Use the local console to run a mission or put the CLI in CI.

A learning mission has a goal and browser assertions. The explorer chooses actions from the available controls. User Lab saves the resulting journey, opens a fresh browser context, and replays the same actions and checks. Verified journeys are saved locally for reuse. The replay requires no model or API key.

## Quick start

Use Node.js 22 or newer.

```sh
git clone https://github.com/h3ro-dev/user-lab.git
cd user-lab
npm ci
npx playwright install chromium
npm start
```

Open [the local console](http://127.0.0.1:7340), choose **Ferry desk**, and run **Learn a journey**. The fictional ferry form records a pickup note, encounters a temporary interruption, and tries again. The report shows the delay before the confirmed time appears and verifies that the note survives a return visit. Select **Replay a saved journey** to rerun it.

```sh
npm run lab -- --app examples/learning.json --suite learn --out runs/first --shots
program=$(find runs/first/programs -name '*.json' -print -quit)
npm run lab -- --app examples/learning.json --program "$program"
```

Open `runs/first/report.html` for the first run. The report links to the compiled journey JSON. With desktop and phone selected, each case has a separate program artifact.

Try the ferry schedule mission to discover controls from a goal and an exact text check.

```sh
npm run lab -- --app examples/discovery.json --suite learn --out runs/discovery
```

The mission checks times, retries after an interruption, and waits for **Friday at 10 AM** while **See fares** is available. It verifies the same text after a reload and compiles the two actions into a fresh replay.

## Choose how to test

| Suite | What it does |
| --- | --- |
| `learn` | Finds a journey toward declared assertions and verifies it with a fresh Playwright replay. |
| `journeys` | Executes scripted actions and checks. It can inject HTTP failures for specific reads and verify recovery. |
| `explore` | Uses a seeded control inventory and a bounded search to try reachable branches and surface browser errors. |
| `simulate` | Generates seeded action sequences from a state model and checks each resulting screen. |
| `variants` | Runs parameterized journeys with repeatable variations in field data. |
| `readiness` | Measures the time until a declared control is visible, along with browser navigation timings. |
| `audit` | Runs axe rules and checks the first screen for clipped text and layout overflow. |
| `load` | Uses k6 to sample two declared reads against a local web build. |

Run the pickup outage on desktop and phone. The harness injects a single 503, checks that the failure can be seen, checks that the note survives, and retries with Enter.

```sh
npm run lab -- --app examples/retry.json --suite journeys --out runs/recovery
```

To exercise more paths, run 20 seeded sessions across the same two viewports.

```sh
npm run lab -- --app examples/retry.json --suite simulate --seed 42 --repeat 20 --steps 8 --jobs 4
```

Select `--devices desktop,phone,small,tablet` and `--browsers chromium,firefox,webkit` as needed. Install the selected Playwright browser engines first. To split a large selection across CI jobs, use the same profile and options with `--shard 1/2` and `--shard 2/2`, then combine their evidence with `--merge`.

## Interrupt a real browser flow

Try four fictional apps. Each lets you interrupt a save or deliver a late reply while the next draft is open.

```sh
npx playwright install chromium firefox webkit
npm run recovery
```

The recovery suite runs 156 checks in Chromium, Firefox and WebKit across desktop and touch layouts. Some tests deliberately select faulty versions of the app. They pass only when the expected defect is observed. All four examples run locally without a model or API key.

### Reservation recovery

Run `npm run recovery:reservation` to isolate the 48 reservation checks. Playwright forwards the first reservation to a fictional library desk and withholds the response from the browser after the server handles it. The healthy flow shows the interruption and keeps Retry reachable without scrolling, including after a reload. Retrying saves exactly one Friday reservation with the original note. A second reload verifies the saved note and record ID. The demo runs offline across desktop and phone viewports in Chromium, Firefox, and WebKit.


| Seeded defect | What the test catches |
| --- | --- |
| Stale confirmation | Thursday's confirmation is visible even though the Friday submission failed. |
| Duplicate write | One Friday card hides two server writes under the same idempotency key. |
| Covered Retry | A banner intercepts taps on the visible Retry button on a phone. |
| Below-the-fold Retry | The notice appears on a phone while Retry sits outside the viewport. |
| Wrong saved note | The right note appears immediately, then changes after reloading. |
| Wrong reservation day | The server saves Saturday after the user requests Friday. |
| Lost recovery state | Reloading before retry removes the interruption notice and Retry button. |

Each case records its checks and server observations in `test-results/recovery/`. Screenshots and viewport measurements preserve what the user sees after the interruption and again after reloading, before any retry.

### Two devices and a delayed receipt

Run `npm run recovery:drafts` for the 24 chat checks. [Try the two-device example](tests/recovery/drafts/README.md) to hold a reply while you attach a file or type on a second device. The test matches the receipt to a submission ID, preserves the next draft and its attachment through reload, and checks the file bytes and message history after sending. It also verifies focus and cursor position while a reply arrives.

### A recording that comes back after Send

Run `npm run recovery:voice` for the 36 [field note checks](tests/recovery/voice/README.md). The first save reaches the server. Its reply goes missing. Reload, then type new words or attach a second sound before the original receipt arrives. The old warning should disappear. Your new work should stay, even when the server reuses the upload ID. The demo generates the sounds locally and never opens the microphone.

### Press Send a second time

Run `npm run recovery:outbox` for the 48 [gallery caption checks](tests/recovery/outbox/README.md). Send a recording, type the next caption and lose the first reply. When the receipt arrives, press Send again. The test checks the request that actually left the editor. It needs a fresh ID, the words you just typed and only the file you chose for this caption. A late transcript belongs to the original recording. Half the gallery checks deliberately trigger a defect to show that the test catches it.

### Can the user trust a confirmation?

Run `npm run confirmation` for 36 additional checks at a fictional [observatory equipment desk](examples/confirmation/README.md). Request a camera check, queue a tool reservation and start typing a third request. Hold each reply until the test has inspected the screen and the server history. Decline either request, refresh and recover the drafts. The last press must send the new words on a fresh key with no earlier attachment. Refresh before either reply and compare two identical requests with different files to see why the request ID matters.

### Did the right recording play?

Start the [Dune sound check](examples/soundcheck/README.md) with `node examples/soundcheck/desk.mjs`. Load the low tone, switch to the high tone and start playing it. Click **Release reply**. If the delayed recording replaces the high tone, the label can still look right. User Lab compares the audio bytes and checks that playback advances.

Run `npm run soundcheck` for 30 checks in three browsers on desktop and emulated touch. They also catch a lost selection, a playback retry that queues a draft before the user presses Save, and a late save that clears text someone deliberately typed again. The [queue example](examples/soundcheck/README.md#when-did-the-browser-decide-to-save) shows why one correct server record can hide a premature write.

### Does the button say what it does?

A poster editor has two actions, **Remove border** and **Clear design**. When the word *border* is clipped, a browser can still find and click the correct button by its full accessible name. A person sees only *Remove*.

[Compare the two screens and run the Mesa Press example](examples/wording/README.md). The [`wording` check](docs/profiles.md#visible-words-and-accessible-labels) tests visible words, the accessible name and the accessible description independently. The example also switches to Spanish, reloads and verifies that removing the border keeps the title.

[Try the bike locker example](examples/lockers/README.md) to see how a single covered digit can make two choices look identical. The browser still finds the right button and the selected number survives a reload. The test checks that a person can read both numbers before choosing.

### Did one offline press turn into two orders?

A visitor reserves a packet of basil while offline, switches to mint and edits a note. The browser announces it is online twice. One version reserves two packets. Another reserves mint. Both defects can hide behind a success message.

[Try the Fernbank example](examples/reconnect/README.md) and compare the screenshots. The [`connection` action](docs/profiles.md#reconnecting-after-an-offline-press) sends both notifications in the same JavaScript turn. The tests count each kind of seed separately and check the edited note.

### What changed in the runner

Each browser context uses one route handler. Removing a simulated fault leaves any request already in progress with its original handler. Shutdown cancels held requests. A free worker takes the next visit as soon as it finishes, even when another worker is still waiting for a reply. Reports retain completed visits when a later write fails.

[Read the measurement notes](docs/browser-study.md) and run `npm run check:study` to check the published totals. The examples above run locally. The large benchmark used private synthetic app builds on a separate fleet.

## Test your app

Make a JSON profile for a local build or staging origin. Start with a first usable control, a high-value journey, and a visible business outcome. If a flow can fail midway, assert what the user sees and what survives the recovery. See [app profiles](docs/profiles.md) for examples of scripted journeys, missions, input variations, and state models.

```sh
npm run lab -- --app my-profile.json --suite journeys,readiness,audit --out runs/my-app
```

The console can create basic profiles for a URL or build directory. Add missions and scripted flows directly to the JSON. Profiles saved from the console live in `.user-lab/profiles/`.

Offline exploration is the default. Select Gemini Decision 2, OpenRouter Decisions, OpenAI, Jev, or Consult for hosted exploration. Consult shares the mission, observed control labels, and pending checks with Gemini and Jev. OpenAI receives the same question on disagreement. An optional visual reviewer receives a screenshot and a focused question. Use fictional data on disposable targets. See [provider configuration](docs/providers.md). Run `npm run visual -- --out runs/screen-examples` to render 15 fictional visual checks locally.

## Evidence and CI

Every report collects per-step results, browser timings, and an exact replay command. Runs also produce `DEV.md`, grouped CSV and JSON findings, and JUnit XML. Failing cases can retain a screenshot and Playwright trace. Open a trace with the [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer).

```sh
npm run lab -- --replay "runs/recovery/cases/<case-id>.json"
npm run lab -- --rerun runs/recovery
npm run lab -- --app examples/retry.json --suite journeys --compare runs/recovery
```

A passing run establishes its stated assertions in the sampled browsers and paths. Use the coverage map to see which controls were reached, skipped, or outside the search budget. Accessibility scans and lab latency checks cover the configured rules and environment. Consult customer research for questions about how people understand and use a feature.

Exit codes are `0` for pass or review, `1` for a failed, unstable, or incomplete run, `2` for setup failures, and `130` for a stopped run. Run `npm run browsers` to install Chromium, Firefox, and WebKit before running `npm test`. Use `npm run calibrate` to produce a report from fictional defects deliberately inserted into the test fixture.

## Timing evidence

Run results record elapsed time and status for browser startup, screen readiness, actions, reloads, evidence capture, and cleanup. The report groups successful measurements by browser and viewport and counts failed measurements separately. Screen and action intervals can overlap.

In a JSON journey a reload step can include a `ready` locator. That records both document readiness and when the selected control becomes visible. Code-based journeys can use `action(name, work)`, `screen(name, check)`, and `reload(check, name)` to measure specific outcomes. Use static names such as `cart.saved`.

For a learned journey, `learning.observations` shows the sample count, observation budget, longest read and causes of any unavailable reads. A late confirmation or an unavailable observation alone raises a harness issue. If another expectation found a visible mismatch in the same sample, the mismatch remains a verification failure. A passing second attempt never replaces the original failure.

Timing phase records contain identifiers, durations, and status. The full run bundle can also include page paths, control labels, error messages, screenshots, traces, and replay steps. Review those artifacts before sharing a bundle, and keep credentials in the environment or a local Playwright storage state file.

[MIT License](LICENSE) · [Contributing](CONTRIBUTING.md)
