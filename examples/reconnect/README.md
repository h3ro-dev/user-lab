# One press through a reconnect

At Fernbank Seed Library, a visitor reserves a Basil packet while offline. They switch to Mint and edit the planting note while they wait. When the browser sends two `online` events back to back, the page adds one Basil reservation. Mint stays selected and the edited note survives.

| While offline | After two online events |
| --- | --- |
| ![Mint is selected while the Basil reservation waits. Both counts are zero.](offline-queued.png) | ![Mint stays selected and the note is intact. Basil has one reservation and Mint has zero.](after-reconnect.png) |

The demo captures the selected seed when the visitor presses Reserve. On reconnect, the handler claims and clears that pending action synchronously before applying it in a microtask. The second notification finds an empty queue.

User Lab sets `navigator.onLine` and dispatches browser events on the current page. The two `online` events fire in a single JavaScript turn. The fixture runs over loopback and keeps all reservations in the page. These journeys exercise notification handling. Simulating interrupted HTTP requests requires a separate test.

## Run the journeys

Run both profiles from the repository root after installing the project dependencies and Playwright browsers.

```sh
evidence="$(mktemp -d "${TMPDIR:-/tmp}/fern-reconnect.XXXXXX")"

npm run lab -- --app examples/reconnect.json --suite journeys --jobs 3 \
  --browsers chromium,firefox,webkit --devices desktop,phone \
  --library off --no-recheck --shots --timeout 2000 --out "$evidence/good"

npm run lab -- --app examples/reconnect-faults.json --suite journeys --jobs 3 \
  --browsers chromium,firefox,webkit --devices desktop,phone \
  --library off --no-recheck --shots --timeout 2000 --out "$evidence/faults"
```

The first run should pass all 12 cases. The second is a negative control. It runs the same assertions and should exit with code 1 after all 12 cases fail. Six catch duplicate replay when Basil shows 2. Six catch a reservation applied to the wrong seed when Mint shows 1. Both reports are saved under the temporary evidence directory.
