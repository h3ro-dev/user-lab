# Counting browser visits

The [Utlyze Labs study](https://www.utlyze.com/notes/user-lab-browser-tests) measured a fixed set of synthetic browser journeys on prepared application builds. The workloads below have descriptive names to keep product data private.

| Workload | Separate five-minute control | Cases | Complete rounds per fleet run | Visits per fleet run | Workers |
| --- | ---: | ---: | ---: | ---: | ---: |
| Operations workspace | 188 | 109 | 18 | 1,962 | 22 |
| Coaching workspace | 234 | 56 | 43 | 2,408 | 59 |
| Practice diary | 72 | 28 | 26 | 728 | 18 |
| Total | 494 | 193 | | 5,098 | 99 |

A visit is one completed browser case with its outcome checks and evidence. A case pins the scenario, device, browser and inputs. Each round runs the app’s entire list of cases. Across the three apps we repeated 47 scenarios and 193 cases.

## What the comparison measures

We scheduled 5,098 visits in advance to test whether a larger setup could finish at least ten times each app’s original count within five minutes. Each fleet run stopped when it finished that list. Maximum throughput remains unknown.

On December 15, each app ran separately with four workers. Counting visits completed before each cutoff, including those in unfinished rounds, gives 494 across the three windows. The fleet finished 10.32 times that sum in one shared window on December 16.

We also tested the three apps simultaneously with four workers each on three Macs. This control gives a second comparison with consistent scoring.

| Workload | Visits within five minutes | Visits in complete rounds | Visits in partial rounds | Excluded late visits |
| --- | ---: | ---: | ---: | ---: |
| Operations workspace | 662 | 654 | 8 | 101 |
| Coaching workspace | 274 | 224 | 50 | 6 |
| Practice diary | 159 | 140 | 19 | 9 |
| Total | 1,095 | 1,018 | 77 | 116 |

The fleet completed 5.01 times as many visits when both sides count only full rounds, or 4.66 times as many when both sides count every on-time visit. The fleet used 99 workers across nine Macs. Scheduling, hardware and two application builds changed. The comparisons describe these setups as a whole. They cannot isolate any one change or tell us how fast an individual screen loads.

Three runs finished in 289.510, 288.138 and 296.932 seconds. The measured interval included worker startup, browser execution, collection, cleanup and recount. App builds, distribution and initial input checks occurred beforehand.

Each distributed run included 4,994 passes and 104 reproductions of a known duplicate save on that snapshot. The failures count toward throughput because the full checks ran and their first outcomes matched the reference. Each reproduction means the same bug surfaced again.

## Verify the arithmetic

Run `npm run check:study` after installing Node.js 22 or later. The [recount](../scripts/check-study.mjs) checks the [public data](benchmark-data.json), including both controls, assigned workload, complete rounds, outcomes, worker assignments and the cutoff. It operates on the published summary. The private visit traces, product builds and nine-machine scheduler remain outside this repository.

## Reproduce the failure patterns

After `npm ci` and `npx playwright install chromium firefox webkit`, run `npm run recovery`. The fictional [reservation](../tests/recovery/reservation.spec.mjs), [chat](../tests/recovery/drafts/README.md), [voice note](../tests/recovery/voice/README.md) and [gallery](../tests/recovery/outbox/README.md) examples exercise browser actions, network interruption, reload, storage and receipt identity. They include both working and deliberately broken flows. Inspect the saved observations in `test-results/recovery/`. Use `npm test` for the queue, routing and other runner regressions.

In the gallery, a user can submit the exact same words twice on purpose. The second press should create a second caption. A retry of the first press should produce only one. The receipt identifies the submission. The recording belongs to a particular draft. When the first receipt arrives, the original recording should clear while any new recording stays. The browser tests compare the second request with what the server stored and what the user sees.

For a product release, keep the first failed visit, promote the exact inputs and assertions to a replay, and independently run the corrected candidate. For writes, verify the returned identity, the number of records, and the value a user can see after opening the screen again.
