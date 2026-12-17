# Counting browser visits

The [Utlyze Labs study](https://www.utlyze.com/notes/user-lab-browser-tests) measured a fixed set of synthetic browser journeys on prepared application builds. The workloads below have descriptive names to keep product data private.

| Workload | Separate five-minute control | Cases | Complete rounds per fleet run | Visits per fleet run | Workers |
| --- | ---: | ---: | ---: | ---: | ---: |
| Operations workspace | 188 | 109 | 18 | 1,962 | 22 |
| Coaching workspace | 234 | 56 | 43 | 2,408 | 59 |
| Practice diary | 72 | 28 | 26 | 728 | 18 |
| Total | 494 | 193 | | 5,098 | 99 |

Each control ran with four workers for five minutes on its own. The sum of those three counts was 494. The distributed run used 99 workers across nine Macs in one shared window. The ratio was 10.32×. The hardware and scheduling both changed. These numbers measure overall capacity for these workloads. They cannot establish a per-worker speedup.

A visit is one completed browser case with its outcome checks and evidence. A case pins the scenario, device, browser and inputs. One scenario can have several cases. All 47 scenarios and 193 cases were repeated. Each distributed round had to complete the full case list for its app. The controls also count completed visits in partial rounds.

Three runs finished in 289.510, 288.138 and 296.932 seconds. The measured interval included worker startup, browser execution, collection, cleanup and recount. App builds, distribution and initial input checks occurred beforehand.

Each distributed run included 4,994 passes and 104 reproductions of a known duplicate save on that snapshot. The failures count toward throughput because the full checks ran and their first outcomes matched the reference. Each reproduction means the same bug surfaced again.

## Verify the arithmetic

Run `npm run check:study` after installing Node.js 22 or later. The [recount](../scripts/check-study.mjs) checks the [public data](benchmark-data.json), including complete rounds, outcomes, worker assignments and the cutoff. It operates on the published summary. The private visit traces, product builds and nine-machine scheduler remain outside this repository.

## Reproduce the failure patterns

After `npm ci` and `npx playwright install chromium firefox webkit`, run `npm run recovery`. The fictional [reservation](../tests/recovery/reservation.spec.mjs) and [chat](../tests/recovery/drafts/README.md) examples exercise browser actions, network interruption, reload, storage and receipt identity. They include both working and deliberately broken flows. Inspect the saved observations in `test-results/recovery/`. Use `npm test` for the queue, routing and other runner regressions.

For a product release, keep the first failed visit, promote the exact inputs and assertions to a replay, and independently run the corrected candidate. For writes, verify the returned identity, the number of records, and the value a user can see after opening the screen again.
