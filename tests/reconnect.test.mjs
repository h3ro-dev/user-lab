import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {project} from '../lib/custom.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const browsers = ['chromium','firefox','webkit'];

test('the same offline presses catch both duplicate and misdirected reservations', async t => {
  const directory = mkdtempSync(join(tmpdir(),'fern-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const app = project(join(root,'examples/reconnect.json'));
  const faults = project(join(root,'examples/reconnect-faults.json'));
  assert.deepEqual(Object.keys(app.flows).sort(), ['once','switch']);
  assert.equal(app.root, faults.root);
  for (const [name, flow] of Object.entries(faults.flows)) {
    assert.deepEqual(flow.steps,app.flows[name].steps);
    app.flows[name+'-fault'] = flow;
  }
  const profile = join(directory,'profile.json');
  writeFileSync(profile,JSON.stringify(app));
  const out = join(directory,'results');
  const args = ['cli.mjs','--app',profile,'--suite','journeys','--devices','phone',
    '--browsers',browsers.join(','),'--library','off','--no-recheck','--jobs','3','--timeout','2000','--out',out];
  await assert.rejects(promisify(execFile)(process.execPath,args,{cwd:root,timeout:90000}), e => e.code === 1);
  const report = JSON.parse(readFileSync(join(out,'results.json')));
  assert(report.completed && !report.cleanupErrors?.length);
  assert.equal(report.rows.length,12);
  const outcomes = {
    'once-fault': ['Exactly one Basil packet was reserved', /#basil-count[\s\S]*Received:\s*"2"/],
    'switch-fault': ['The queued press did not reserve Mint', /#mint-count[\s\S]*Received:\s*"1"/]
  };
  for (const browser of browsers) {
    for (const scenario of ['once','switch','once-fault','switch-fault']) {
      const row = report.rows.find(r => r.browser === browser && r.scenario === scenario);
      assert(row, browser+' '+scenario);
      assert.equal(row.attempt,1);
      assert.deepEqual(row.connections,[
        {online:false,events:1,dispatched:1},
        {online:true,events:2,dispatched:2}
      ]);
      assert.equal(row.network.external.length + row.network.unmodeled.length + row.network.failed.length,0);
      const fault = outcomes[scenario];
      assert.equal(row.status,fault ? 'fail' : 'pass');
      assert.deepEqual(row.issues.map(i => [i.type,i.step]),fault ? [['Outcome',fault[0]]] : []);
      if (fault) assert.match(row.issues[0].detail,fault[1]);
    }
  }
});
