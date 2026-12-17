# Application profiles

A profile is a JSON file. Set `root` to the build folder relative to the file, or set `base` to a complete HTTP or HTTPS origin. Set `path` to the entry path on that origin. The `ready` locator identifies the first control a user needs.

```json
{
  "name": "Ferry desk",
  "base": "http://localhost:3000",
  "path": "/pickup",
  "ready": {"role":"button","name":"Check times"},
  "revision": "preview-42"
}
```

A locator can use an accessible role and name, a label, a test ID, visible text with `content`, or CSS with `selector`. The first usable control can also be a CSS string. Add `origins` for staging APIs or asset hosts the browser needs. Add `storageState` as the relative path to a local [Playwright storage state](https://playwright.dev/docs/auth) for a dedicated test account when needed. New browser contexts start from that captured state.

## Scripted journeys

Add one `flows` entry per journey. An entry can override `path` or `ready`, and can limit `devices`. List actions and browser expectations in order.

```json
{
  "recover": {
    "title": "Keep the pickup note after a schedule outage",
    "example": "Meet by the blue sign",
    "interruptions": [{"path":"/schedule.json","statuses":[503],"expectedReads":2}],
    "steps": [
      {"do":"fill","label":"Pickup note","value":"{{input}}"},
      {"do":"tap","role":"button","name":"Check times"},
      {"do":"text","role":"status","value":"Times are temporarily unavailable"},
      {"do":"hittable","role":"button","name":"Try again"},
      {"do":"press","role":"button","name":"Try again","key":"Enter"},
      {"do":"text","role":"status","value":"Friday at 10 AM"},
      {"do":"value","label":"Pickup note","value":"{{input}}"}
    ]
  }
}
```

An interruption intercepts only matching GETs on the test origin. Once the error statuses are used, the remaining requests proceed to the target. The runner verifies the injected statuses and total matching read count. Optional `headers` and `json` set the intercepted response.

Use `{{input}}` for data varied by `--suite variants`. Use `inputs` to supply a finite list of example strings. Otherwise the variant suite generates seeded values starting with common text boundaries. Set `multiline` for a field that accepts line breaks.

Common actions include `tap`, `click`, `fill`, `press`, `check`, `select`, `hover`, `focus`, `reload` and `back`. Common checks include `visible`, `hidden`, `text`, `value`, `url`, `checked`, `enabled`, `focused`, and `hittable`. `track` stores a nearby control’s position before an action, and `steady` checks its position afterwards.

### Reconnecting after an offline press

Use `connection` inside flow steps or a simulation action. Check the outcome separately. This sequence expects a single reservation even when the page gets two online notifications.

```json
[
  {"do":"connection","online":false},
  {"do":"tap","role":"button","name":"Reserve one packet"},
  {"do":"text","selector":"#basil-count","value":"0"},
  {"do":"connection","online":true,"events":2},
  {"do":"text","selector":"#basil-count","value":"1"},
  {"do":"text","selector":"#mint-count","value":"0"}
]
```

Set `online` to a boolean. The optional `events` count accepts 1 (the default) or 2. Each event fires on the current window with the requested `navigator.onLine` value, even if that value has stayed the same. Two events run synchronously, before a queued microtask can clear a pending action. Returning to the original state restores the original property. Reloading creates a fresh document.

These are synthetic events. Other pages, the host network and HTTP requests keep working. Use `interruptions` to exercise a failed read. A `Connection` error means the page could not report the requested state or receive the requested number of events. Each entry in `results.json` under `connections` records the requested state, the event count and how many were dispatched. Check the app’s own result to see whether it handled them correctly.

[Run both the working and faulty journeys](../examples/reconnect/README.md) to see how switching an item can misdirect an earlier press.

### Physical presses

Use `firstPress` when the first physical press matters, such as opening a tab while a temporary message covers the navigation. Give the action a unique checkpoint `id`, an explicit target locator, and a `ready` locator for the visible result.

```json
{"do":"firstPress","id":"open-pickup","role":"tab","name":"Pickup","ready":{"role":"heading","name":"Pickup details"}}
```

Place the target's center in the current viewport and put the step at the point where the user would press. User Lab sends one mouse click or emulated touch at that center without scrolling or waiting for the target to become clickable. The result must come into view after the press. User Lab treats a fully transparent control or ancestor as unavailable, including one hidden by a CSS opacity filter. A result at zero opacity may fade in, and it must be visible within the viewport to count. A press delivered to a different element fails even if that element dismisses itself. The visible outcome can be on a newly navigated page.

Case data records the checkpoint ID, gesture, landing category and whether the expected result appeared. The checkpoint does not store locators, coordinates or page text. Existing screenshots and traces can include the page.

Use `uncoveredText` in a scripted journey when a floating button or other interactive control might obscure a specific text label. Give each checkpoint a stable `id`, and supply a `selector` that matches one element on that screen.

```json
{"do":"uncoveredText","id":"published-hours","selector":"#gallery-window"}
```

Place the check after the screen is ready. The probe samples rendered character centers in the current viewport, even when the text extends beyond the label's box. It fails when another control wins hit-testing at a sample or when no text can be sampled. The probe skips text with `pointer-events: none` and cannot detect overlays that ignore pointer input. Use a screenshot to check those cases and separate expectations for clipping, content, or readability.

The case data records the checkpoint ID and the counts of checked and covered samples. Existing failure screenshots and traces can include the page. The probe does not store sampled text, selectors, coordinates, or image data.

### Visible words and accessible labels

Use `wording` to check what someone can read and what the control exposes to assistive software. This example tests the button and the title field separately.

```json
[
  {"do":"wording","id":"border-action","selector":"#border","visibleText":"Remove border","accessibleName":"Remove border"},
  {"do":"wording","id":"title-help","selector":"#caption","accessibleName":"Título del cartel","accessibleDescription":"El título se guarda en esta pestaña."}
]
```

Use one explicit locator and an `id` unique within the step list. Start the ID with a lowercase letter, then use lowercase letters, digits or hyphens, up to 64 characters in total. Pick at least one field to check. Omitted fields are unchecked. These steps work in scripted journeys, state checks and transition steps.

| Field | What the runner checks |
| --- | --- |
| `visibleText` | Compares the text in view with the expected words, including case. Collapses whitespace and normalizes Unicode to NFC. |
| `accessibleName` | Asks Playwright to check the computed name, including any associated label. |
| `accessibleDescription` | Asks Playwright to check the computed description, including hidden help referenced by `aria-describedby`. Use `""` to require an empty description. |

Wait for the screen to settle first. The step requires a single matching target and leaves the scroll position unchanged. Use a stable locator such as a test ID when testing a changing name. A missing or ambiguous target, replacement or change during observation fails the checkpoint.

For visible words, the runner checks the bounds and hit target of each character cluster. It checks for pixel variation in the same clusters using one temporary screenshot crop per label. A uniformly blank digit can fail even when the rest of the number is visible. A wrapper with `display: contents` can pass when its text is visible. Only visible text checks take a crop.

Use this heuristic for ordinary HTML labels in the viewport. It does not read pixels as letters or measure contrast. A patterned overlay can fool it. Very small or overlapping characters may be hard to distinguish. Use visual checks for CSS-generated content, transformed text, icons and canvas graphics.

A failed step reports `Wording` and the failed dimensions. In `results.json`, the case's `wording` array stores the ID, each requested result as a boolean and a target status when relevant. The checkpoint does not save the crop or copy expected and observed words into that record. Screenshots, traces and other steps can still contain page content.

Run the [Mesa Press example](../examples/wording/README.md) to compare four deliberate faults with working journeys. Try the [bike locker example](../examples/lockers/README.md) to compare choices that differ by one digit.

## Missions

A mission states the goal and lists checks the browser can verify. An `allow` list scopes the exploration controls and defines explicit fill values. For offline mode, available unvisited choices are considered in list order. A hosted explorer can choose among available actions within the same run budget.

```json
{
  "id": "keep-the-note",
  "goal": "Enter the note, check times, retry after the interruption, and preserve the note.",
  "allow": [
    {"role":"textbox","name":"Pickup note","op":"fill","value":"Blue sign"},
    {"role":"button","name":"Check times","op":"click"},
    {"role":"button","name":"Try again","op":"click","terminal":true}
  ],
  "required": [{"role":"button","name":"Try again"}],
  "expect": [
    {"role":"status","text":"Friday at 10 AM"},
    {"role":"textbox","name":"Pickup note","value":"Blue sign"}
  ],
  "timeoutMs": 3000,
  "expectAfterReload": [
    {"role":"textbox","name":"Pickup note","value":"Blue sign"}
  ],
  "visual": "The time and preserved pickup note are both readable."
}
```

Add missions in the profile’s `missions` array. Use `role` with an accessible `name`, `testId`, `css`, or `exactText` for a target. The `exactText` locator selects an element by its complete normalized text. A `text` assertion checks the content of the selected element and accepts `exact: true`. Expectations can also check a field value, visibility, whether the control is enabled, and whether a pointer can reach it. Use `readable` to check for visible clipping or covering content or `attributes` to check attribute names and values. A mission can override the entry `path`. A required control lets the harness distinguish a recovery journey from a direct path to the same final screen. Attach checks to an action with `before` and `after`. For example, require the interruption message and retry button to be legible and reachable before selecting Retry.

Set `terminal: true` on the last action in a journey to stop choosing controls and wait for the final expectations. After the required actions finish, the explorer waits for the outcome before choosing another action. Use `timeoutMs` to set the wait for browser checks, including delayed results. The default is 6000 milliseconds. Add `expectAfterReload` to reload the resulting page in the same browser context and verify what the user will see when they return.

Add `wholeWords: true` to a text expectation to catch words split across lines or cut off by the viewport or a clipping container. Wrapping at spaces is allowed. Pair it with `readable: true` to also check the containing element for overflow and overlays.

Omit `allow` to discover named buttons, links, tabs, and checkboxes. After each action the explorer checks for the goal before choosing another control. Set `settleMs` to tune that wait within `timeoutMs`. It defaults to 1000 milliseconds for auto-discovery and 200 milliseconds with an allow list. See the [ferry schedule mission](../examples/discovery.json).

User Lab saves the learned steps and checks as JSON and replays them in a fresh context. When both checks pass, the program is stored in `.user-lab/programs/`. Use `--library off` to keep evidence without adding to the library. Download any run’s compiled program through its report. Supply a target profile with `--app` when moving the program to another checkout or environment.

## State simulations

For the `simulate` suite, add a `model` with a named `initial` state and a `states` object. Each state has browser `checks` and named transitions under `on`.

```json
{
  "initial": "Empty",
  "states": {
    "Empty": {
      "checks": [{"do":"value","label":"Pickup note","value":""}],
      "on": {
        "Type note": {
          "to": "Draft",
          "steps": [{"do":"fill","label":"Pickup note","value":"Blue sign"}]
        }
      }
    },
    "Draft": {
      "checks": [{"do":"value","label":"Pickup note","value":"Blue sign"}],
      "on": {
        "Reload": {"to":"Empty","steps":[{"do":"reload"}]}
      }
    }
  }
}
```

The simulator prioritizes new transitions and pairs of transitions. The seed and run count define the generated paths regardless of job concurrency. The report counts only transitions whose assertions passed.

## Local HTTP load

Install [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) and add a `load` array with two entries such as `{"name":"Pickup form","path":"/","contains":"Pickup note"}`. The `load` suite requires a local build folder. Configure the iteration count with `--iterations` and the virtual user count with `--vus`. Use `--p95` to give HTTP latency a budget in milliseconds.


## Test an update during a press

Use `pressDuringUpdate` from `lib/press.mjs` in a Playwright script when a slow response can move a control after the user has aimed. Set `target` to the original control and use `update` to release the held fixture response and wait for the page to render. In `observe`, return two booleans, `intended` and `wrongItem`. Check both the expected result and any unexpected change to a different item.

The helper keeps the original coordinates. Use `mouse` for a held mouse press, `touch` for a held touch on Chromium, or `tap` for an emulated tap at those coordinates after the update. The returned record describes the target movement, timing, and outcome. Check recovery by letting the user see the current state and aim again. The tests use only synthetic data and emulated input.

Use a read-only observation that is false for both outcomes before release. The helper rejects results that were already present when the page updated. It follows the original element if a duplicate appears and reports a null displacement if the original disappears. Delayed responses get a 350 ms observation window by default. Pass `settleMs` to tune it for the fixture. The helper never retries the gesture.

```sh
node --test tests/press.test.mjs tests/press-edge.test.mjs
```
