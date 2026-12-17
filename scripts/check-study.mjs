// Recount the public aggregates, without requiring the private applications.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function recount(study) {
  const {apps, baseline, fleet, windowSeconds} = study;
  const whole = n => assert.ok(Number.isSafeInteger(n) && n > 0, 'Expected a positive whole number');
  whole(windowSeconds);
  whole(baseline.workersPerRun);
  whole(baseline.runsPerApp);
  assert.equal(baseline.concurrentProducts, false);
  assert.equal(new Set(apps.map(app => app.name)).size, apps.length);
  assert.equal(apps.length, 3);
  whole(fleet.machines);
  whole(fleet.sharedRuns);
  assert.equal(fleet.commandElapsedMs.length, fleet.sharedRuns);
  for (const ms of fleet.commandElapsedMs) {
    whole(ms);
    assert.ok(ms <= windowSeconds * 1000, 'Run exceeded the measurement window');
  }
  for (const app of apps) {
    for (const key of ['workers','distinctCases','scenarios','completeRoundsPerRun','baselineVisits','passingVisitsPerRun']) whole(app[key]);
    const failures = app.reproducedFailuresPerRun;
    assert.ok(Number.isSafeInteger(failures) && failures >= 0);
    assert.equal(app.distinctCases * app.completeRoundsPerRun, app.fleetVisitsPerRun, app.name + ' has a partial round');
    assert.equal(app.passingVisitsPerRun + failures, app.fleetVisitsPerRun, app.name + ' has unaccounted outcomes');
  }
  const sum = key => apps.reduce((total, a) => total + a[key], 0);
  assert.equal(sum('workers'), fleet.workers);
  const baselineSum = sum('baselineVisits');
  const fleetPerRun = sum('fleetVisitsPerRun');
  return {baselineSum, fleetPerRun, factor: Number((fleetPerRun / baselineSum).toFixed(2)),
    scenarios: sum('scenarios'), distinctCases: sum('distinctCases'),
    passing: sum('passingVisitsPerRun'), reproducedFailures: sum('reproducedFailuresPerRun')};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const file = process.argv[2] ?? new URL('../docs/benchmark-data.json', import.meta.url);
  const study = JSON.parse(readFileSync(file, 'utf8'));
  const totals = recount(study);
  assert.deepEqual(totals, {baselineSum:494, fleetPerRun:5098, factor:10.32,
    scenarios:47, distinctCases:193, passing:4994, reproducedFailures:104});
  console.log('Separate baseline windows compared with one shared fleet window');
  console.table(study.apps.map(({name, baselineVisits, fleetVisitsPerRun}) => ({
    app:name, baselineVisits, fleetVisitsPerRun, factor:(fleetVisitsPerRun / baselineVisits).toFixed(2)
  })));
  console.log(totals);
  console.log('Verified aggregate arithmetic. No application was executed.');
}
