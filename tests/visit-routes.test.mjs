import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {chromium, firefox, webkit, expect} from '@playwright/test';
import {runCase} from '../lib/browser.mjs';

async function fixture(t) {
  const ledger = [];
  const html = `<!doctype html><meta name="viewport" content="width=device-width">
    <button type="button">Save note</button><p role="status">Ready</p>
    <script>
      let attempt = 0;
      document.querySelector('button').onclick = async () => {
        const id = ++attempt, status = document.querySelector('[role=status]');
        status.textContent = 'Saving ' + id;
        try {
          const reply = await fetch('/save?sample=local', {method:'POST', body:String(id)});
          status.textContent = reply.ok ? 'Saved ' + id : 'Try again';
        } catch { status.textContent = 'Try again'; }
      };
    </script>`;
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      let body = '';
      for await (const piece of req) body += piece;
      ledger.push(body);
      res.writeHead(200).end();
    } else if (req.url === '/barrier') {
      res.writeHead(204).end();
    } else {
      res.writeHead(200, {'content-type':'text/html'}).end(html);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return {base:'http://127.0.0.1:' + server.address().port, ledger};
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'user-lab-visit-routes-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

const makeJob = (engine, device, id) => ({browser:engine.name(), device, id});
const matchesSave = (url, req) => url.pathname === '/save' && req.method() === 'POST';
const open = lab => lab.go('/', page => expect(page.getByRole('status')).toHaveText('Ready'));

for (const engine of [chromium, firefox, webkit]) {
  test(`${engine.name()} lets desktop and touch finish a held request exactly once`, {timeout:25000}, async t => {
    const outside = await fixture(t);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const out = scratch(t);
    const rows = await Promise.all(['desktop','phone'].map(async device => {
      const site = await fixture(t);
      return runCase(browser, site, makeJob(engine, device, device), out, async lab => {
        await open(lab);
        const {page} = lab;
        const {resolve:release, promise:hold} = Promise.withResolvers();
        const {resolve:entered, promise:pending} = Promise.withResolvers();
        const remove = lab.intercept('held-save', matchesSave, async (_, {forward}) => {
          entered();
          await hold;
          await forward();
        });
        const button = page.getByRole('button', {name:'Save note'});
        const press = () => device === 'phone' ? button.tap() : button.click();
        try {
          await press();
          await pending;
          remove();
          remove();
          assert.equal(await page.evaluate(() => fetch('/barrier').then(r => r.status)), 204);
          await expect(page.getByRole('status')).toHaveText('Saving 1');
          assert.deepEqual(site.ledger, []);
        } finally { release(); }
        await expect(page.getByRole('status')).toHaveText('Saved 1');
        assert.deepEqual(site.ledger, ['1']);
        await press();
        await expect(page.getByRole('status')).toHaveText('Saved 2');
        assert.deepEqual(site.ledger, ['1','2']);
        // The same local interception cannot observe an unlisted origin.
        let matched = false;
        lab.intercept('denied-origin', matchesSave, () => { matched = true; });
        assert.equal(await page.evaluate(url => fetch(url + '/save', {method:'POST', mode:'no-cors'}).then(() => true, () => false), outside.base), false);
        assert.equal(matched, false);
      }, {trace:false});
    }));
    for (const row of rows) {
      assert.equal(row.status, 'incomplete', JSON.stringify(row.issues));
      assert.deepEqual(row.issues, []);
      assert.deepEqual(row.network.external, [outside.base]);
      assert.equal(row.performance.phases.at(-1).name, 'browser.context');
    }
    assert.deepEqual(outside.ledger, []);
    assert.equal(browser.contexts().length, 0);
  });
}

test('a double settlement, a thrown route and an unsettled route fail only their own visit', {timeout:20000}, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const out = scratch(t);
  const cases = await Promise.all(['duplicate','throw','missing','normal'].map(async mode => {
    const site = await fixture(t);
    const row = await runCase(browser, site, makeJob(chromium, 'desktop', mode), out, async lab => {
      await open(lab);
      if (mode !== 'normal') lab.intercept('seeded-fault', matchesSave, async (_, {forward}) => {
        if (mode === 'throw') throw Error('sample request content is not a diagnostic');
        if (mode === 'missing') return;
        await forward();
        await forward();
      }, {once:true});
      await lab.page.getByRole('button', {name:'Save note'}).click();
      await expect(lab.page.getByRole('status')).toHaveText(['throw','missing'].includes(mode) ? 'Try again' : 'Saved 1');
      await lab.page.getByRole('button', {name:'Save note'}).click();
      await expect(lab.page.getByRole('status')).toHaveText('Saved 2');
    }, {trace:false});
    return {mode, row, ledger:site.ledger};
  }));
  for (const {mode, row, ledger} of cases) {
    assert.equal(row.status, mode === 'normal' ? 'pass' : 'fail', JSON.stringify(row.issues));
    assert.deepEqual(ledger, ['throw','missing'].includes(mode) ? ['2'] : ['1','2']);
    if (mode !== 'normal') {
      const code = {throw:'driver-error', duplicate:'already-handled', missing:'unsettled'}[mode];
      assert.deepEqual(row.network.routing, [{phase:'seeded-fault', code}]);
      assert.deepEqual(row.issues.map(issue => issue.type), ['Harness']);
      assert.doesNotMatch(JSON.stringify(row), /sample request content|sample=local/);
      assert(row.artifacts.some(file => file.endsWith('failure.png')));
    }
  }
  assert.equal(browser.contexts().length, 0);
});

test('a held interception can cancel during context cleanup without issuing the request', {timeout:15000}, async t => {
  const site = await fixture(t), out = scratch(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let cancelled = false;
  const row = await runCase(browser, site, makeJob(chromium, 'desktop', 'cancel'), out, async lab => {
    await open(lab);
    const {resolve:entered, promise:pending} = Promise.withResolvers();
    lab.intercept('cancel-held-save', matchesSave, async (_, {forward, signal}) => {
      entered();
      await once(signal, 'abort');
      cancelled = true;
      await forward();
    });
    await lab.page.getByRole('button', {name:'Save note'}).click();
    await pending;
    await expect(lab.page.getByRole('status')).toHaveText('Saving 1');
  }, {trace:false});
  assert.equal(row.status, 'pass', JSON.stringify(row.issues));
  assert(cancelled);
  assert.deepEqual(site.ledger, []);
  assert.equal(browser.contexts().length, 0);
});

test('a delayed callback that ignores cancellation cannot keep its browser context open or forward after cleanup', {timeout:15000}, async t => {
  const site = await fixture(t), out = scratch(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const {resolve:release, promise:held} = Promise.withResolvers();
  const {resolve:done, promise:finished} = Promise.withResolvers();
  try {
    const row = await runCase(browser, site, makeJob(chromium, 'desktop', 'abandoned'), out, async lab => {
      await open(lab);
      const {resolve:entered, promise:pending} = Promise.withResolvers();
      lab.intercept('abandoned-save', matchesSave, async (_, {forward}) => {
        entered();
        await held;
        try { await forward(); }
        finally { done(); }
      });
      await lab.page.getByRole('button', {name:'Save note'}).click();
      await pending;
    }, {trace:false});
    assert.equal(row.status, 'pass', JSON.stringify(row.issues));
    assert.equal(browser.contexts().length, 0);
    assert.deepEqual(site.ledger, []);
  } finally { release(); }
  await finished;
  assert.deepEqual(site.ledger, []);
});
