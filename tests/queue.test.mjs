import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {pool} from '../lib/browser.mjs';
import {run} from '../lib/runner.mjs';

test('a delayed first visit leaves other workers free to start past the old checkpoint boundary', {timeout:20000}, async t => {
  const out = mkdtempSync(join(tmpdir(), 'user-lab-queue-'));
  t.after(() => rmSync(out, {recursive:true, force:true}));
  const visits = [];
  let slowResponse, lastStarted, safety;
  const end = res => res.writeHead(200, {'content-type':'text/html'}).end('<main><h1>Open</h1></main>');
  const server = createServer((req, res) => {
    if (!/^\/case\/[0-9]+$/.test(req.url)) return end(res);
    const index = Number(req.url.split('/').at(-1));
    visits.push(index);
    if (index === 20) {
      lastStarted = true;
      if (slowResponse) {
        clearTimeout(safety);
        end(slowResponse);
      }
    }
    if (index !== 0 || lastStarted) return end(res);
    slowResponse = res;
    // Release an older runner after enough time to expose its batch barrier.
    safety = setTimeout(() => {
      slowResponse = undefined;
      res.writeHead(503).end('The next queued visit did not start.');
    }, 6500);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    clearTimeout(safety);
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const hello = {role:'heading', name:'Open'};
  const jobs = Array.from({length:21}, (_, i) => ({
    id:`visit-${i}`, scenario:`visit-${i}`, title:`Visit ${i}`, suite:'journeys', browser:'chromium', device:'desktop',
  }));
  const app = {
    name:'Queue fixture', base:'http://127.0.0.1:' + server.address().port, ready:hello,
    flows:Object.fromEntries(jobs.map((job, i) => [job.scenario, {path:`/case/${i}`, steps:[]}])),
  };
  const data = await run({jobs, lanes:[], load:[]}, {jobs:2}, app, out);
  assert.equal(data.rows[0].status, 'pass', JSON.stringify(data.rows[0].issues));
  assert.deepEqual(data.rows.map(row => row.id), jobs.map(job => job.id));
  assert(data.rows.every(row => row.status === 'pass'), JSON.stringify(data.rows.filter(row => row.status !== 'pass')));
  assert.deepEqual(visits.toSorted((a,b) => a-b), Array.from({length:21}, (_, i) => i));
  assert.equal(data.cleanupErrors, 0);
  for (const row of data.rows) assert.equal(JSON.parse(readFileSync(join(out, 'cases', row.id + '.result.json'))).status, 'pass');
});

test('a failed case write preserves its active sibling and cleans up the failed temporary file', {timeout:15000}, async t => {
  const out = mkdtempSync(join(tmpdir(), 'user-lab-queue-error-'));
  t.after(() => rmSync(out, {recursive:true, force:true}));
  const cases = join(out, 'cases');
  mkdirSync(join(cases, 'blocked.result.json'), {recursive:true});
  const visits = new Map();
  const server = createServer((req, res) => {
    if (!['/blocked','/remaining'].includes(req.url)) return res.writeHead(204).end();
    visits.set(req.url, res);
    if (visits.size === 2) for (const visit of visits.values()) {
      visit.writeHead(200, {'content-type':'text/html'}).end('<main><h1>Open</h1></main>');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const jobs = ['blocked','remaining'].map(id => ({id, scenario:id, title:id, suite:'journeys', browser:'chromium', device:'desktop'}));
  const app = {
    name:'Checkpoint fixture', base:'http://127.0.0.1:' + server.address().port, ready:{role:'heading', name:'Open'},
    flows:Object.fromEntries(jobs.map(job => [job.id, {path:`/${job.id}`, steps:[]}])),
  };
  await assert.rejects(run({jobs, lanes:[], load:[]}, {jobs:2}, app, out), /rename/);
  const data = JSON.parse(readFileSync(join(out, 'results.json')));
  assert.equal(data.interrupted, true);
  assert.equal(data.completed, undefined);
  assert.equal(data.cleanupErrors, 0);
  assert.deepEqual(data.rows.map(row => [row.id,row.status]), [['remaining','pass']]);
  assert.deepEqual(data.rows[0], JSON.parse(readFileSync(join(cases, 'remaining.result.json'))));
  assert.deepEqual(readdirSync(cases).sort(), ['blocked.json','blocked.result.json','remaining.json','remaining.result.json']);
});

test('cancelling a queue lets active visits finish and starts no further visits', async () => {
  const stop = new AbortController();
  const {resolve:finish, promise:finishing} = Promise.withResolvers();
  const starts = [];
  const work = pool([0,1,2,3], 2, async id => {
    starts.push(id);
    await finishing;
    return id;
  }, stop.signal);
  assert.deepEqual(starts, [0,1]);
  stop.abort();
  finish();
  const results = await work;
  assert.deepEqual(starts, [0,1]);
  assert.deepEqual(results.filter(Number.isInteger), [0,1]);
});
