import {sample, string, integer, constantFrom, record, oneof} from 'fast-check';
import {parameterized, sampleValue} from './custom.mjs';
import {simulate} from './simulate.mjs';
import {digest, sizes} from './browser.mjs';

export const suites = ['journeys', 'explore', 'simulate', 'variants', 'readiness', 'audit', 'load', 'learn'];

function choose(value, valid, dimension) {
  const values = [...new Set(value.split(',').filter(Boolean))];
  if (!values.length || values.some(item => !valid.includes(item))) {
    throw Error('Choose ' + dimension + ' from ' + valid.join(', ') + '.');
  }
  return values;
}

function variants(seed, count) {
  const boundaries = ['0', 'a', 'é', 'e\u0301', 'רשימת משימות 12.50', '李\nPlan B', '  Friday  ',
    '🧑🏽‍💻 ☕ 🗓', 'Line one\n\nLine three', 'No\u00a0break',
    'A'.repeat(256), 'B'.repeat(1024), '1234 5678 '.repeat(204) + 'end'];
  return sample(record({
    name: constantFrom('Élodie', 'Milo', '李', 'Ana', 'راشد', 'Quinn'),
    number: integer({min: 0, max: 9999}),
    phrase: oneof(constantFrom('☕', 'Montréal — revised', '1.20%', '“Draft”', 'é + é'),
      string({unit: 'grapheme-ascii', maxLength: 128})),
  }), {seed, numRuns: count}).map(({name, number, phrase}, index) =>
    boundaries[index] ?? (name + ' ' + number + ' · ' + phrase + ' end ' + (index + 1)));
}

export function plan(options, app, program) {
  const browsers = choose(options.browsers || 'chromium', ['chromium', 'webkit', 'firefox'], 'browsers');
  const devices = choose(options.devices || 'desktop,phone', Object.keys(sizes), 'viewports');
  const flows = app.flows ?? {};
  const missions = Object.fromEntries((app.missions ?? []).map(mission => [mission.id, mission]));
  const defaults = Object.keys(flows).length ? 'journeys' : 'explore';
  const chosen = program ? ['program'] : choose(options.suite || defaults, suites, 'suites');
  const only = options.only ? choose(options.only, [...new Set([...Object.keys(flows), ...Object.keys(missions)])], 'scenarios') : null;
  const shard = options.shard || '1/1';
  const [part, parts] = shard.split('/').map(Number);
  if (!/^\d+\/\d+$/.test(shard) || !Number.isSafeInteger(parts) || !parts || part > parts || part < 1) {
    throw Error('Use --shard 1/3, 2/3, etc.');
  }
  const selection = {jobs: [], lanes: [], load: []};
  let position = 0;
  const belongs = () => position++ % parts === part - 1;
  const texts = chosen.includes('variants') ? variants(options.seed, options.repeat) : [];
  if (chosen.includes('load')) {
    if (!app.load || !app.root) throw Error('Add two observed HTTP reads and a local build folder to the profile.');
    if (belongs()) selection.load.push('custom');
  }
  for (const browser of browsers) {
    for (const device of devices) {
      const base = {product: 'custom', target: 'custom', browser, device, seed: options.seed,
        budgetMs: options.readyMs || undefined, start: 'entry'};
      const add = (suite, extra) => {
        if (!belongs()) return;
        const row = {...base, suite, ...extra};
        selection.jobs.push({...row, id: suite + '-' + digest(row)});
      };
      for (const suite of chosen) {
        switch (suite) {
          case 'load':
            break;
          case 'program':
            add(suite, {program: program.program, entryPath: program.path, scenario: '@program',
              title: program.title || 'Replay compiled journey'});
            break;
          case 'learn':
            for (const mission of Object.values(missions)) {
              if (!only || only.includes(mission.id)) {
                add(suite, {scenario: mission.id, title: mission.title || mission.id, mission});
              }
            }
            break;
          case 'simulate':
            if (!app.model) throw Error('Add a state model to run simulated sessions.');
            for (const session of simulate(app.model, options.seed, options.steps, options.repeat, true)) add(suite, session);
            break;
          case 'readiness':
            for (let index = 0; index < options.repeat; index++) {
              add(suite, {title: 'Reach the first usable screen', scenario: '@entry', seed: options.seed + index});
            }
            break;
          case 'audit':
            add(suite, {title: 'Accessibility and layout', scenario: '@entry'});
            break;
          case 'explore':
            if (belongs()) selection.lanes.push({...base, title: 'Explore visible controls',
              scenario: '@entry', suite, graphVersion: 5});
            break;
          default:
            for (const [scenario, flow] of Object.entries(flows)) {
              if ((only && !only.includes(scenario)) || (flow.devices && !flow.devices.includes(device))) continue;
              if (suite === 'variants' && !parameterized(flow)) continue;
              for (let index = 0; index < options.repeat; index++) {
                add(suite, {scenario, seed: options.seed + index, title: flow.title || scenario,
                  ...(suite === 'variants' ? {input: sampleValue(flow, texts[index], index)} : {})});
              }
            }
        }
      }
    }
  }
  if (!selection.jobs.length && !selection.lanes.length && !selection.load.length) {
    throw Error('No cases match this selection. Check the profile, suite, and shard.');
  }
  return selection;
}
