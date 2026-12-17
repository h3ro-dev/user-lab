// Recount the public aggregates, without requiring the private applications.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function recount(study) {
  const {apps, baseline, concurrentControl: control, fleet, windowSeconds} = study;
  const whole = n => assert.ok(Number.isSafeInteger(n) && n > 0, 'Expected a positive whole number');
  whole(windowSeconds);
  whole(baseline.workersPerRun);
  whole(baseline.runsPerApp);
  assert.equal(baseline.concurrentProducts, false);
  assert.equal(new Set(apps.map(app => app.name)).size, apps.length);
  assert.equal(apps.length, 3);
  whole(control.sharedRuns);
  assert.equal(control.sharedRuns, 1);
  whole(control.machines);
  assert.equal(control.workersPerApp, baseline.workersPerRun);
  assert.equal(control.workersPerApp * apps.length, control.workers);
  whole(fleet.scheduledVisits);
  whole(fleet.machines);
  whole(fleet.sharedRuns);
  assert.equal(fleet.commandElapsedMs.length, fleet.sharedRuns);
  for (const ms of fleet.commandElapsedMs) {
    whole(ms);
    assert.ok(ms <= windowSeconds * 1000, 'Run exceeded the measurement window');
  }
  for (const app of apps) {
    for (const key of ['workers','distinctCases','scenarios','completeRoundsPerRun','baselineVisits','passingVisitsPerRun']) whole(app[key]);
    whole(app.concurrentRounds);
    whole(app.concurrentVisits);
    for (const value of [app.concurrentPartialVisits, app.concurrentLateVisits]) {
      assert.ok(Number.isSafeInteger(value) && value >= 0, 'Invalid partial or late count');
    }
    assert.ok(app.concurrentPartialVisits < app.distinctCases, 'Partial visits form an extra round');
    assert.equal(app.concurrentRounds * app.distinctCases + app.concurrentPartialVisits,
      app.concurrentVisits, app.name + ' has inconsistent control rounds');
    const failures = app.reproducedFailuresPerRun;
    assert.ok(Number.isSafeInteger(failures) && failures >= 0);
    assert.equal(app.distinctCases * app.completeRoundsPerRun, app.fleetVisitsPerRun, app.name + ' has a partial round');
    assert.equal(app.passingVisitsPerRun + failures, app.fleetVisitsPerRun, app.name + ' has unaccounted outcomes');
  }
  const sum = key => apps.reduce((total, a) => total + a[key], 0);
  assert.equal(sum('workers'), fleet.workers);
  const baselineSum = sum('baselineVisits');
  const fleetPerRun = sum('fleetVisitsPerRun');
  assert.equal(fleetPerRun, fleet.scheduledVisits);
  const concurrentAll = sum('concurrentVisits');
  const concurrentFull = concurrentAll - sum('concurrentPartialVisits');
  const multiple = n => Number((fleetPerRun / n).toFixed(2));
  return {baselineSum, fleetPerRun, factor: multiple(baselineSum),
    concurrentAll, concurrentFull, concurrentLate: sum('concurrentLateVisits'),
    allVisitFactor: multiple(concurrentAll), fullRoundFactor: multiple(concurrentFull),
    scenarios: sum('scenarios'), distinctCases: sum('distinctCases'),
    passing: sum('passingVisitsPerRun'), reproducedFailures: sum('reproducedFailuresPerRun')};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const file = process.argv[2] ?? new URL('../docs/benchmark-data.json', import.meta.url);
  const study = JSON.parse(readFileSync(file, 'utf8'));
  const totals = recount(study);
  assert.deepEqual(totals, {baselineSum:494, fleetPerRun:5098, factor:10.32,
    concurrentAll:1095, concurrentFull:1018, concurrentLate:116, allVisitFactor:4.66, fullRoundFactor:5.01,
    scenarios:47, distinctCases:193, passing:4994, reproducedFailures:104});
  console.log('Separate baseline windows, simultaneous control, and fixed fleet assignment');
  console.table(study.apps.map(app => ({
    app:app.name, separate:app.baselineVisits, concurrent:app.concurrentVisits,
    fullRoundsOnly:app.concurrentRounds * app.distinctCases, scheduledAndCompleted:app.fleetVisitsPerRun
  })));
  console.log(totals);
  console.log('Verified aggregate arithmetic. No application was executed.');
}
