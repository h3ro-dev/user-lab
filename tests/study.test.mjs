import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {recount} from '../scripts/check-study.mjs';

const data = () => JSON.parse(readFileSync(new URL('../docs/benchmark-data.json', import.meta.url), 'utf8'));

test('the shared-window totals include every reproduced failure', () => {
  const result = recount(data());
  assert.equal(result.passing + result.reproducedFailures, 5098);
  assert.equal(result.distinctCases, 193);
  assert.equal(result.factor, 10.32);
});

test('removing failures, partial rounds, double-counted workers and late runs are visible', () => {
  for (const change of [
    sample => { sample.apps[2].reproducedFailuresPerRun = 0; },
    sample => { sample.apps[0].fleetVisitsPerRun--; },
    sample => { sample.fleet.workers++; },
    sample => { sample.fleet.commandElapsedMs[2] = 300001; },
    sample => { sample.apps[0].name = sample.apps[1].name; },
  ]) {
    const sample = data();
    change(sample);
    assert.throws(() => recount(sample));
  }
});
