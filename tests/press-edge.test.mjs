import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium, firefox, webkit} from '@playwright/test';
import {pressDuringUpdate} from '../lib/press.mjs';

function startFixtureServer() {
  let html = '', held = null, arrived = null;
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (path === '/roster') { held = res; if (arrived) arrived(); return; }
    if (path === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
    res.end(html);
  });
  return {
    async listen() {
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      return `http://127.0.0.1:${server.address().port}`;
    },
    async show(page, baseUrl, markup) {
      html = markup;
      held = null;
      const ready = new Promise(r => { arrived = r; });
      await page.goto(`${baseUrl}/`, {waitUntil: 'domcontentloaded'});
      await ready;
    },
    async finish(page) {
      held.writeHead(200, {'Content-Type': 'text/plain'});
      held.end('ready');
      held = null;
      await page.getByText('Updated').waitFor();
    },
    close: () => new Promise(r => server.close(r)),
  };
}

// 1) Exact captured WebKit loss: <details open><summary><span> -> <code>,
//    pointer down at untouched y=528, scroll 1563 -> 1624 (-61), click on DETAILS.
function detailsScrollFixture({fixed}) {
  return `<!doctype html><meta name="viewport" content="width=device-width">
    <style>
      html,body{margin:0;padding:0;overflow-anchor:none}
      .top{height:2070px}.bottom{height:2000px}
      details{margin:0 16px;width:320px}
      summary{display:block;height:42px;line-height:42px}
      summary span{display:inline-block;width:236px;height:42px;line-height:42px}
      code{display:block;height:96px;width:300px}
    </style>
    <div class="top"></div>
    <details id="rec" open>
      <summary><span id="lbl">View entry</span></summary>
      <code id="code">Entry information</code>
    </details>
    <output>Waiting</output>
    <div class="bottom"></div>
    <script>
      window.scrollTo(0, 1563);
      window.__ev = [];
      for (const t of ['pointerdown','pointerup','click']) {
        document.addEventListener(t, e => window.__ev.push({
          t, tag: e.target.tagName, y: Math.round(e.clientY), s: Math.round(window.scrollY)
        }), true);
      }
      fetch('/roster').then(r => r.text()).then(() => {
        if (!${fixed}) window.scrollTo(0, 1624);
        document.querySelector('output').textContent = 'Updated';
      });
    </script>`;
}

test('captured WebKit details/summary/span scroll loss (y=528, 1563->1624)', async t => {
  const srv = startFixtureServer();
  const baseUrl = await srv.listen();
  t.after(() => srv.close());
  for (const [engine, gesture, phone] of [
    [webkit, 'mouse', false],
    [chromium, 'mouse', false],
    [firefox, 'mouse', false],
    [chromium, 'touch', true],
  ]) {
    const browser = await engine.launch({headless: true});
    try {
      const context = await browser.newContext({
        hasTouch: phone,
        viewport: phone ? {width: 390, height: 844} : {width: 1280, height: 800},
      });
      const page = await context.newPage();
      page.setDefaultTimeout(3000);
      for (const fixed of [false, true]) {
        await srv.show(page, baseUrl, detailsScrollFixture({fixed}));
        const span = page.locator('#lbl');
        const box = await span.boundingBox();
        assert.equal(Math.round(box.y + box.height / 2), 528);
        const report = await pressDuringUpdate(page, {
          target: span,
          gesture,
          update: () => srv.finish(page),
          observe: async () => ({
            intended: !(await page.locator('#rec').evaluate(el => el.open)),
            wrongItem: false,
          }),
        });
        assert.equal(report.dy, fixed ? 0 : -61);
        assert.equal(report.outcome, fixed ? 'activated' : 'missed');
        const open = await page.locator('#rec').evaluate(el => el.open);
        assert.equal(open, !fixed);
        if (!fixed && gesture === 'mouse') {
          const ev = await page.evaluate(() => window.__ev);
          assert.deepEqual(ev, [
            {t: 'pointerdown', tag: 'SPAN', y: 528, s: 1563},
            {t: 'pointerup', tag: 'CODE', y: 528, s: 1624},
            {t: 'click', tag: 'DETAILS', y: 528, s: 1624},
          ]);
        }
      }
      await context.close();
    } finally {
      await browser.close();
    }
  }
});

test('delayed touch outcome settles both intended activation and wrong-item hit', async t => {
  const srv = startFixtureServer();
  const baseUrl = await srv.listen();
  t.after(() => srv.close());
  for (const [engine, gesture] of [[chromium, 'touch'], [webkit, 'tap']]) {
    const browser = await engine.launch({headless: true});
    try {
      const context = await browser.newContext({hasTouch: true, viewport: {width: 390, height: 844}});
      const page = await context.newPage();
      page.setDefaultTimeout(3000);
      for (const replace of [false, true]) {
        const html = `<!doctype html><meta name="viewport" content="width=device-width">
          <style>body{margin:40px 16px}div,button{width:236px;height:42px;margin:0;padding:0}
          div{height:${replace ? 0 : 42}px}button{display:block}[hidden]{display:none}</style>
          <div><button id="other" hidden>Flag a different entry</button></div>
          <button id="entry">View entry</button>
          <code id="note" hidden>Entry information</code>
          <output>Waiting</output>
          <script>
            const slot=document.querySelector('div'),entry=document.querySelector('#entry');
            const other=document.querySelector('#other'),note=document.querySelector('#note');
            other.onclick=()=>setTimeout(()=>{other.textContent='Flagged'},60);
            entry.onclick=()=>setTimeout(()=>{note.hidden=false},60);
            fetch('/roster').then(r=>r.text()).then(()=>{
              if(${replace}){slot.style.height='42px';other.hidden=false;}
              document.querySelector('output').textContent='Updated';
            });
          </script>`;
        await srv.show(page, baseUrl, html);
        const report = await pressDuringUpdate(page, {
          target: page.locator('#entry'),
          gesture,
          update: () => srv.finish(page),
          observe: () => page.evaluate(() => ({
            intended: !document.querySelector('#note').hidden,
            wrongItem: document.querySelector('#other').textContent === 'Flagged',
          })),
        });
        assert.equal(report.outcome, replace ? 'wrong-item' : 'activated');
      }
      await context.close();
    } finally {
      await browser.close();
    }
  }
});

test('pre-existing or update-mutated observed state rejects instead of misreporting', async t => {
  const srv = startFixtureServer();
  const baseUrl = await srv.listen();
  t.after(() => srv.close());
  const browser = await chromium.launch({headless: true});
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 800}});
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    // Pre-existing wrongItem on a fixed page must reject (not FP wrong-item) and not click #entry.
    await srv.show(page, baseUrl, `<!doctype html><meta name="viewport" content="width=device-width">
      <style>body{margin:40px 16px}button{width:236px;height:42px;display:block}[hidden]{display:none}</style>
      <button id="stale">Flagged</button>
      <button id="entry">View entry</button>
      <code id="note" hidden>Info</code>
      <output>Waiting</output>
      <script>
        document.querySelector('#entry').onclick=()=>{document.querySelector('#note').hidden=false};
        fetch('/roster').then(r=>r.text()).then(()=>{document.querySelector('output').textContent='Updated'});
      </script>`);
    await assert.rejects(pressDuringUpdate(page, {
      target: page.locator('#entry'),
      gesture: 'mouse',
      update: () => srv.finish(page),
      observe: async () => ({
        intended: await page.locator('#note').isVisible(),
        wrongItem: await page.getByRole('button', {name: 'Flagged'}).isVisible(),
      }),
    }), /before release/);
    assert.equal(await page.locator('#note').isVisible(), false);

    // update() itself satisfies intended while press misses (-61 scroll) must reject (not FN activated).
    await srv.show(page, baseUrl, `<!doctype html><meta name="viewport" content="width=device-width">
      <style>body{margin:40px 16px;min-height:200vh;overflow-anchor:none}button{width:236px;height:42px;display:block}
      code{display:block;height:64px}[hidden]{display:none}</style>
      <button id="entry">View entry</button>
      <code id="note">Info</code>
      <output>Waiting</output>
      <script>
        document.querySelector('#entry').onclick=()=>{document.querySelector('#note').hidden=!document.querySelector('#note').hidden};
        fetch('/roster').then(r=>r.text()).then(()=>{
          window.scrollBy(0,61);
          document.querySelector('#note').hidden=true;
          document.querySelector('output').textContent='Updated';
        });
      </script>`);
    await assert.rejects(pressDuringUpdate(page, {
      target: page.locator('#entry'),
      gesture: 'mouse',
      update: () => srv.finish(page),
      observe: async () => ({
        intended: !(await page.locator('#note').isVisible()),
        wrongItem: false,
      }),
    }), /before release/);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('replacement item (removed, duplicated, or replaced in-place) never hangs or throws', async t => {
  const srv = startFixtureServer();
  const baseUrl = await srv.listen();
  t.after(() => srv.close());
  for (const [engine, gesture, phone] of [
    [chromium, 'mouse', false],
    [chromium, 'touch', true],
    [firefox, 'mouse', false],
    [webkit, 'mouse', false],
  ]) {
    const browser = await engine.launch({headless: true});
    try {
      const context = await browser.newContext({
        hasTouch: phone,
        viewport: phone ? {width: 390, height: 844} : {width: 1280, height: 800},
      });
      const page = await context.newPage();
      page.setDefaultTimeout(2000);

      // 4a) Target removed and replaced by #other -> no TimeoutError, dx/dy null
      await srv.show(page, baseUrl, `<!doctype html><meta name="viewport" content="width=device-width">
        <style>body{margin:40px 16px}button{width:236px;height:42px;display:block}</style>
        <div id="slot"><button id="entry">View entry</button></div>
        <output>Waiting</output>
        <script>
          fetch('/roster').then(r=>r.text()).then(()=>{
            document.querySelector('#slot').innerHTML='<button id="other">Flag</button>';
            const other=document.querySelector('#other');
            other.onclick=()=>{other.textContent='Flagged'};
            document.querySelector('output').textContent='Updated';
          });
        </script>`);
      const removedReport = await pressDuringUpdate(page, {
        target: page.getByRole('button', {name: 'View entry'}),
        gesture,
        update: () => srv.finish(page),
        observe: async () => ({
          intended: false,
          wrongItem: await page.getByRole('button', {name: 'Flagged'}).isVisible(),
        }),
      });
      assert.equal(removedReport.dx, null);
      assert.equal(removedReport.dy, null);
      assert.equal(removedReport.outcome, phone ? 'wrong-item' : 'missed');

      // 4b) Duplicate matching button prepended -> no strict-mode violation, measures original (+42)
      await srv.show(page, baseUrl, `<!doctype html><meta name="viewport" content="width=device-width">
        <style>body{margin:40px 16px}button{width:236px;height:42px;display:block}[hidden]{display:none}</style>
        <div id="list"><button id="entry">View entry</button></div>
        <code id="note" hidden>Info</code>
        <output>Waiting</output>
        <script>
          document.querySelector('#entry').onclick=()=>{document.querySelector('#note').hidden=false};
          fetch('/roster').then(r=>r.text()).then(()=>{
            const b=document.createElement('button');
            b.id='dup'; b.textContent='View entry';
            b.onclick=()=>{b.textContent='Flagged'};
            document.querySelector('#list').prepend(b);
            document.querySelector('output').textContent='Updated';
          });
        </script>`);
      const dupReport = await pressDuringUpdate(page, {
        target: page.getByRole('button', {name: 'View entry'}),
        gesture,
        update: () => srv.finish(page),
        observe: async () => ({
          intended: await page.locator('#note').isVisible(),
          wrongItem: await page.getByRole('button', {name: 'Flagged'}).isVisible(),
        }),
      });
      assert.equal(dupReport.dy, 42);
      assert.equal(dupReport.outcome, phone ? 'wrong-item' : 'missed');

      // 4c) DOM node replaced in-place at same (x,y) -> dx/dy null (node detached), mouse misses while touch activates
      await srv.show(page, baseUrl, `<!doctype html><meta name="viewport" content="width=device-width">
        <style>body{margin:40px 16px}button{width:236px;height:42px;display:block}[hidden]{display:none}</style>
        <div id="slot"><button id="entry">View entry</button></div>
        <code id="note" hidden>Info</code>
        <output>Waiting</output>
        <script>
          const bind=b=>{b.onclick=()=>{document.querySelector('#note').hidden=false}};
          bind(document.querySelector('#entry'));
          fetch('/roster').then(r=>r.text()).then(()=>{
            document.querySelector('#slot').innerHTML='<button id="entry">View entry</button>';
            bind(document.querySelector('#entry'));
            document.querySelector('output').textContent='Updated';
          });
        </script>`);
      const repReport = await pressDuringUpdate(page, {
        target: page.getByRole('button', {name: 'View entry'}),
        gesture,
        update: () => srv.finish(page),
        observe: async () => ({
          intended: await page.locator('#note').isVisible(),
          wrongItem: false,
        }),
      });
      assert.equal(repReport.dx, null);
      assert.equal(repReport.dy, null);
      assert.equal(repReport.outcome, phone ? 'activated' : 'missed');

      await context.close();
    } finally {
      await browser.close();
    }
  }
});

test('interrupted update cancels held press without clicking target or corner', async t => {
  const srv = startFixtureServer();
  const baseUrl = await srv.listen();
  t.after(() => srv.close());
  for (const [engine, gesture, phone] of [
    [chromium, 'mouse', false],
    [firefox, 'mouse', false],
    [webkit, 'mouse', false],
    [chromium, 'touch', true],
  ]) {
    const browser = await engine.launch({headless: true});
    try {
      const context = await browser.newContext({
        hasTouch: phone,
        viewport: phone ? {width: 390, height: 844} : {width: 1280, height: 800},
      });
      const page = await context.newPage();
      page.setDefaultTimeout(3000);
      await srv.show(page, baseUrl, `<!doctype html><meta name="viewport" content="width=device-width">
        <style>html,body{margin:0;padding:0}button{position:fixed;width:236px;height:42px}
        #corner{top:0;left:0}#entry{top:60px;left:16px}[hidden]{display:none}</style>
        <button id="corner">Corner</button>
        <button id="entry">View entry</button>
        <code id="note" hidden>Info</code>
        <output>Waiting</output>
        <script>
          window.__cornerUp = 0;
          document.querySelector('#corner').addEventListener('mouseup', () => { window.__cornerUp++; });
          document.querySelector('#entry').onclick = () => {
            const n = document.querySelector('#note'); n.hidden = !n.hidden;
          };
          fetch('/roster').then(r=>r.text()).then(()=>{document.querySelector('output').textContent='Updated'});
        </script>`);
      const entry = page.locator('#entry');
      const note = page.locator('#note');
      await assert.rejects(pressDuringUpdate(page, {
        target: entry,
        gesture,
        update: async () => { await srv.finish(page); throw Error('Interrupted update'); },
        observe: () => { throw Error('unexpected observation'); },
      }), /Interrupted update/);
      // Crucial assertion missing from press.test.mjs:104-106: panel must stay closed!
      assert.equal(await note.isVisible(), false);
      assert.equal(await page.evaluate(() => window.__cornerUp), 0);
      assert.equal(await page.evaluate(() => typeof window.__labTouch), 'undefined');
      if (phone) await entry.tap(); else await entry.click();
      assert.equal(await note.isVisible(), true);
      await context.close();
    } finally {
      await browser.close();
    }
  }
});
