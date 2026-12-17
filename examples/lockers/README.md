# Which locker matches the ticket?

You arrive at Juniper Station with a ticket for **B6018**. On the left, both buttons read **B601**. A browser test can find the right button by its accessible name, click it and confirm the reservation. Could you pick it from the screen?

| Last digit covered | Both numbers readable |
| --- | --- |
| ![Two locker buttons both appear to say B601](covered.png) | ![The first button says B6012 and the second says B6018](readable.png) |

These are screenshots from the same fictional page at 320 CSS pixels. To try it, run this command from the project root.

```sh
python3 -m http.server 7341 --bind 127.0.0.1 --directory examples/lockers
```

Open [the covered example](http://127.0.0.1:7341/?mode=cover). Make a choice, then clear **Cover the last digit**. The selected number stays in the current tab. Press Ctrl+C in the terminal to stop the server.

## What the test measures

The page puts a small patch over the last digit. The patch lets pointer events through. The text, accessible name and click target still agree. The previous version of User Lab checked for visible marks in each word, so the first four characters were enough for the whole number to pass.

The [wording check](../../docs/profiles.md#visible-words-and-accessible-labels) now inspects each character cluster within a single temporary screenshot of the label. A cluster can be a letter and its accent. A blank final cell fails the visible text check even when the name still matches. This check uses pixel variation. A patterned patch can fool it.

The example also tests the reverse mistake. A wrapper with `display: contents` can have no layout box while its text remains visible. User Lab checks the text and the surrounding layout so the readable version passes.

## Run the comparison

Install the dependencies and browsers described in the [quick start](../../README.md#quick-start). Both commands run locally. Each uses Chromium, Firefox and WebKit at 320, 390, 768 and 1,440 CSS pixels.

```sh
npm run lab -- --app examples/lockers.json --suite journeys --jobs 4 \
  --browsers chromium,firefox,webkit --devices small,phone,tablet,desktop \
  --library off --no-recheck --shots --out runs/lockers

npm run lab -- --app examples/lockers-faults.json --suite journeys --jobs 4 \
  --browsers chromium,firefox,webkit --devices small,phone,tablet,desktop \
  --library off --no-recheck --shots --out runs/covered
```

The first command should pass all 24 cases. The second should exit with code `1` and report 24 intentional failures. Open `runs/covered/report.html` for screenshots and `runs/covered/results.json` for the individual checks. Each covered case should record `visibleText: false` and `accessibleName: true`.

| Journey | Earlier runner [d3b18be](https://github.com/h3ro-dev/user-lab/commit/d3b18be472bc42d0be798e35fb2125b2ef4dfac4) | Updated runner |
| --- | --- | --- |
| Read both numbers and keep the chosen locker after reload | 12 passed | 12 passed |
| Read text inside a wrapper without a layout box | 12 false alarms | 12 passed |
| Detect a white patch over the last digit | 12 missed | 12 detected |
| Detect a tinted patch over the last digit | 12 missed | 12 detected |

These 48 browser visits exercise four paths on the same demonstration page. The [regression test](../../tests/lockers.test.mjs) also uncovers the number, checks it again, and verifies that a fully transparent parent still hides its text.
