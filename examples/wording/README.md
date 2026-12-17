# Mesa Press wording walkthrough

Mesa Press is a fictional poster proofing desk. These Playwright screenshots show the same screen in a 390-pixel touch viewport. The left button shows **Remove** and the right shows **Remove border**. Both have the accessible name **Remove border**.

| Short label | Complete label |
| --- | --- |
| ![Mesa Press with a button labeled Remove](short-label.png) | ![Mesa Press with a button labeled Remove border](complete-label.png) |

User Lab checks visible wording, accessible names, and accessible descriptions separately. In this case, checking the button’s accessible name alone would let the short label pass.

| Fault | What the journey catches |
| --- | --- |
| `short` | The button shows **Remove** while its accessible name stays **Remove border**. |
| `name` | The button shows **Remove border** and has the accessible name **Clear design**. |
| `alert` | The Spanish screen shows the border warning in English. |
| `description` | The Spanish title field keeps its Spanish name and has English help in its accessible description. |

## Run both profiles

From the repository root, with the project dependencies and Playwright browsers installed, run these commands. The reports include a screenshot for each case.

```sh
MESA_LAB_OUT="${TMPDIR:-/tmp}/mesa-press-user-lab"

npm run lab -- --app examples/wording.json --suite journeys --jobs 3 \
  --browsers chromium,firefox,webkit --devices desktop,phone \
  --library off --no-recheck --shots --out "$MESA_LAB_OUT/good"

npm run lab -- --app examples/wording-faults.json --suite journeys --jobs 3 \
  --browsers chromium,firefox,webkit --devices desktop,phone \
  --library off --no-recheck --shots --out "$MESA_LAB_OUT/faults"
```

The working profile passed **18 of 18** cases. Its three journeys check border removal, the switch to Spanish, and clearing the design. The fault profile failed **24 of 24** cases as intended, six per fault, and exits with code `1`. Both runs used Chromium, Firefox, and WebKit on desktop and emulated phone without rechecks. Open `report.html` in either output folder to see the verdicts and screenshots.

## Run a repeatable simulation

The same profile also describes two states, a framed print and a plain print. User Lab can choose whether to restore the border or reload the plain print. It checks the action label after each move. Reuse the seed to replay the sequence.

```sh
npm run lab -- --app examples/wording.json --suite simulate --steps 6 --seed 42 \
  --jobs 3 --browsers chromium,firefox,webkit --devices desktop,phone \
  --library off --no-recheck --out "$MESA_LAB_OUT/simulated"
```
