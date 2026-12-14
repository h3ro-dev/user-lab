import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {chromium,expect} from '@playwright/test';
import {calibrate} from '../scripts/calibrate.mjs';
import {readJSON} from '../lib/serve.mjs';
import {clippedLabels,visibleCopies} from '../lib/layout.mjs';
import {inspectAccessibility} from '../lib/browser.mjs';
import {report} from '../lib/report.mjs';

const run=promisify(execFile);
const folder=t=>{
  const dir=mkdtempSync(join(tmpdir(),'user-lab-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
};
const engine=async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  return browser;
};
async function cli(out,args,expected=0){
  let code=0,msg='';
  try {await run(process.execPath,['cli.mjs','--out',out,...args],{timeout:120000})}
  catch(e){code=e.code;msg=e.stderr+' '+e.stdout}
  assert.equal(code,expected,msg);
  return readJSON(join(out,'results.json'));
}

test('Visible notices count restored overlays, ignore visually hidden help, and detect clipped labels',async t=>{
  const b=await engine(t),p=await b.newPage();
  await p.setContent(`<main style="visibility:hidden">
    <div style="visibility:visible">Slow down<span style="position:absolute;width:1px;height:1px;clip:rect(0,0,0,0);overflow:hidden">Slow down</span></div>
    <div>Slow down</div></main>
    <div style="opacity:0">Slow down</div><p>Slow down</p>
    <div style="width:45px;overflow:hidden"><button style="white-space:nowrap">Clipped label here</button></div>
    <button style="white-space:nowrap;width:40px;overflow:hidden;text-overflow:ellipsis">Intentional ellipsis</button>`);
  assert.equal(await visibleCopies(p,'slow down'),2);
  const clips=await clippedLabels(p);
  assert.deepEqual(clips.map(c=>c.label),['Clipped label here']);
});

test('Calibration catches each seeded failure, saves evidence and renders an operable report',async t=>{
  const out=folder(t);
  const cases=await calibrate(out);
  assert.equal(cases.filter(c=>c.status==='fail').length,8);
  const data=readJSON(join(out,'results.json'));
  assert.equal(data.rows.filter(r=>r.status==='pass').length,2);
  data.rows[0].title='Do not execute <script>window.unsafe = true</script> & 李';
  report(data,out);
  assert.match(readFileSync(join(out,'junit.xml'),'utf8'),/tests="10" failures="8"/);
  assert.equal(readJSON(join(out,'findings.json')).some(g=>g.detail.includes('SHOP_FAULT_CRASH_E01')),true);
  const b=await engine(t);
  for(const width of [1440,390]){
    const ctx=await b.newContext({viewport:{width,height:844}});
    const page=await ctx.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const file=pathToFileURL(join(out,'report.html')).href;
    await page.goto(file);
    assert.equal(await page.evaluate(()=>!!window.unsafe),false);
    assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
    const paths=await page.evaluate(()=>Array.from(document.querySelectorAll('a[href],img[src]'),e=>e.href||e.src));
    for(const url of paths)if(url.startsWith('file:'))assert.ok(existsSync(new URL(url)),url);
    if(width===390)assert.deepEqual((await inspectAccessibility(page)).violations.map(v=>v.id),[]);
    await page.locator('[data-filter=fail]').click();
    await expect(page.locator('.case:visible')).toHaveCount(8);
    await page.locator('#search').fill('phone');
    await expect(page.locator('.case:visible')).toHaveCount(4);
    const pass=data.rows.find(r=>r.status==='pass').id;
    await page.goto(file+'#'+pass);
    await expect(page.locator('#'+pass)).toHaveAttribute('open','');
    assert.deepEqual(errors,[]);
    await ctx.close();
  }
});
test('A generic profile interrupts a read once and regains the exact draft on desktop and touch',async t=>{
  const dir=folder(t);
  const data=await cli(join(dir,'good'),['--app','examples/retry.json','--jobs','2']);
  assert.deepEqual(data.rows.map(r=>r.status),['pass','pass']);
  assert.deepEqual(data.rows[0].interruptions,[{path:'/time.json',reads:2,simulated:[503]}]);
  const cfg=readJSON('examples/retry.json');
  cfg.root=resolve('examples/retry');
  cfg.flows.recover.interruptions[0].expectedReads=3;
  const profile=join(dir,'bad.json');writeFileSync(profile,JSON.stringify(cfg));
  const bad=await cli(join(dir,'bad'),['--app',profile,'--devices','desktop','--no-recheck'],1);
  assert.equal(bad.rows[0].issues[0].step,'Check interruption sequence and read counts');
});
test('Unscripted discovery reaches a checkout crash, preserves a trace and replays the same path',async t=>{
  const dir=folder(t),out=join(dir,'blind');
  const data=await cli(out,['--app','examples/browse.json','--suite','explore','--devices','desktop','--budget','30','--depth','3','--jobs','2'],1);
  const cause=r=>r.issues.some(i=>i.type==='JavaScript'&&i.detail.includes('SHOP_FAULT_CRASH_E01'));
  const failure=data.rows.find(cause);
  assert.ok(failure);
  assert.deepEqual(failure.actions.map(a=>a.label),['Add','Cart','Checkout']);
  assert.equal(failure.recheck.status,'fail');
  assert.ok(failure.recheck.artifacts.some(path=>path.endsWith('trace.zip')&&existsSync(join(out,path))));
  const data2=await cli(join(dir,'replay'),['--replay',join(out,'cases',failure.id+'.json'),'--trace','failures','--no-recheck'],1);
  assert.equal(data2.rows.length,1);
  assert.deepEqual(data2.rows[0].actions,failure.actions);
  assert.ok(cause(data2.rows[0]));
});

test('The explorer follows visible modals and distinguishes a popup from the page beneath',async t=>{
  const {inventory}=await import('../lib/explore.mjs');
  const b=await engine(t),p=await b.newPage({viewport:{width:390,height:844}});
  await p.setContent(`<button>Background</button>
    <aside style="position:fixed;left:-200px;width:180px"><button>Drawer action</button></aside>
    <div role="dialog" aria-modal="true"><button>Finish</button></div>`);
  const snapshot=await inventory(p);
  assert.deepEqual(snapshot.items.filter(i=>!i.skip).map(i=>i.label),['Finish']);
  await p.locator('[role=dialog]').evaluate(e=>e.remove());
  assert.equal((await inventory(p)).items.find(i=>i.label==='Drawer action').skip,'off canvas');
  await p.setContent(`<style>.over{position:fixed;left:10px;top:40px;width:260px;height:50px}</style>
    <button aria-controls="box" aria-haspopup="true" aria-expanded="true">Inbox</button>
    <button class="over">Clear All</button>
    <div id="box" class="over" style="background:white;z-index:1"><button>Clear All</button></div>`);
  assert.deepEqual((await inventory(p)).items.filter(i=>i.label==='Clear All').map(i=>i.skip),['behind popup','']);
  await p.setContent(`<button>Top</button><button style="position:absolute;left:80px;top:190px">Covered</button>
    <aside role="dialog" style="position:fixed;inset:65px 10px;background:white"><button>Close</button></aside>`);
  const items=(await inventory(p)).items;
  assert.deepEqual(items.map(i=>i.skip),['','behind drawer','']);
});

test('Exploration sees mismatched tabs, uses exposed backdrop space and activates clipped keyboard shortcuts',async t=>{
  const {selectedTabMismatch,inventory,exposedPoint,explore,actionOf}=await import('../lib/explore.mjs');
  const {hitTarget}=await import('../lib/layout.mjs');
  const b=await engine(t),p=await b.newPage({viewport:{width:390,height:844},hasTouch:true});
  await p.setContent(`<style>aside{position:fixed;inset:35% 0 0;background:white}#shade{position:fixed;inset:0}
    .kb:not(:focus-within){position:absolute;overflow:hidden;height:1px;width:1px;clip:rect(0 0 0 0)}</style>
    <div role="tablist"><button role="tab">Today 3</button><button role="tab" aria-selected=true>Yesterday 2</button></div>
    <h2>Today</h2><h2 hidden>Yesterday</h2><div class="kb"><button aria-pressed="false" onclick="this.ariaPressed='true'">Flip</button></div>
    <button id="shade" onclick="this.nextElementSibling.remove();this.remove()">Dismiss</button><aside>Sheet</aside>`);
  await p.locator('aside').evaluate(e=>{e.setAttribute('role','dialog');e.innerHTML='<button>Next</button>'});
  const choices=(await inventory(p)).items.filter(x=>!x.skip).map(x=>x.label);
  assert.deepEqual(choices,['Dismiss','Next']);
  const shade=p.locator('#shade'),spot=await exposedPoint(shade);
  assert.equal((await hitTarget(shade)).reached,false);
  assert.ok(spot.y<844*.35);await shade.tap({position:spot});
  assert.match(await selectedTabMismatch(p),/yesterday.*Today/);
  await p.locator('h2').evaluateAll(([a,b])=>{a.hidden=true;b.hidden=false});
  assert.equal(await selectedTabMismatch(p),undefined);
  const scan=await inventory(p),op=actionOf(scan.items.find(t=>t.label==='Flip'),1);
  const context={page:p,job:{device:'phone',actions:[op]},step:(_s,fn)=>fn(),result:{notes:[],network:{requests:0}}};
  await explore(context,async()=>{});
  assert.equal(context.result.transition.via,'keyboard');
  assert.equal(await p.getByRole('button',{name:'Flip'}).getAttribute('aria-pressed'),'true');
  await p.close();
});


test('Parallel shards merge into a replayable report and a missing shard stays incomplete',async t=>{
  const dir=folder(t);
  const app=['--app','examples/retry.json','--shots','--jobs','1'];
  const one=join(dir,'one'),two=join(dir,'two'),out=join(dir,'complete');
  await Promise.all([cli(one,[...app,'--shard','1/2']),cli(two,[...app,'--shard','2/2'])]);
  const combined=await cli(out,['--merge',one+','+two]);
  assert.ok(combined.completed);assert.equal(combined.rows.length,2);
  assert.deepEqual(combined.shards.missing,[]);
  assert.deepEqual(combined.rows.map(r=>r.device),['desktop','phone']);
  for(const row of combined.rows){
    assert.ok(existsSync(join(out,'cases',row.id+'.json')));
    assert.ok(existsSync(join(out,'cases',row.id+'.result.json')));
    assert.ok(row.artifacts.length);
    for(const a of row.artifacts)assert.ok(existsSync(join(out,a)));
  }
  const missed=await cli(join(dir,'missed'),['--merge',two],1);
  assert.equal(missed.completed,undefined);
  assert.deepEqual(missed.shards.missing,[1]);
  assert.match(readFileSync(join(dir,'missed','report.html'),'utf8'),/Missing shards · 1/);
  assert.match(readFileSync(join(dir,'missed','junit.xml'),'utf8'),/failures="1"/);
  await assert.rejects(run(process.execPath,['cli.mjs','--out',join(dir,'bad'),'--merge',one+','+one]),/Repeated or inconsistent/);
});
test('A target swap is reported without activating the replacement button',async t=>{
  const {beginAim,checkAim}=await import('../lib/layout.mjs');
  const b=await engine(t),p=await b.newPage();
  await p.setContent(`<style>button{width:120px;height:44px;display:block}</style>
    <button onclick="window.clicked=true">Reset</button><button id="tracked">Sign out</button>`);
  await beginAim(p,{selector:'#tracked'});
  await p.locator('body').evaluate(el=>el.style.paddingTop='44px');
  const result={},issues=[];
  await checkAim({page:p,result,add:(kind,detail)=>issues.push({kind,detail})},'Sign out');
  assert.equal(result.aim[0].deltaY,44);
  assert.equal(issues[0].kind,'Moving control');
  assert.match(issues[0].detail,/Reset/);
  assert.equal(await p.evaluate(()=>!!window.clicked),false);
});

test('A clock tick changes effect but preserves the planning key, a disclosure changes state, and a new warning is distinct',async t=>{
  const {inventory}=await import('../lib/explore.mjs');
  const b=await engine(t),p=await b.newPage();
  await p.setContent('<p role="status">Inbox ready 09:43 AM</p><details><summary>Record Details</summary>Active</details>');
  const previous=await inventory(p),legacy=await inventory(p,3);
  await p.locator('p').evaluate(e=>e.innerText='Inbox ready 09:44 AM');
  const tick=await inventory(p);
  assert.equal(tick.id,previous.id);assert.notEqual(tick.effect,previous.effect);
  assert.notEqual(legacy.id,(await inventory(p,3)).id);
  await p.locator('summary').click();
  const opened=await inventory(p);
  assert.notEqual(opened.id,tick.id);
  await p.locator('p').evaluate(e=>e.textContent='The play flow did not load. Reload to try again.');
  assert.deepEqual((await inventory(p)).warnings,['The play flow did not load. Reload to try again.']);
  const refusal='Web search could not be read or saved. Try again.';
  await p.locator('p').evaluate((e,refusal)=>e.textContent=refusal,refusal);
  assert.deepEqual((await inventory(p)).warnings,[refusal]);
  await p.locator('p').evaluate(e=>e.textContent='Web search is now on.');
  assert.deepEqual((await inventory(p)).warnings,undefined);
});

test('Trace all keeps passing traces and a native file chooser counts as a browser effect',async t=>{
  const dir=folder(t);
  writeFileSync(join(dir,'index.html'),'<main><label hidden>File<input type="file" id="upload"></label><button onclick="upload.click()">Browse</button></main>');
  const profile=join(dir,'profile.json');
  writeFileSync(profile,JSON.stringify({name:'Upload',root:dir,ready:{auto:true}}));
  const out=join(dir,'result');
  const run=await cli(out,['--app',profile,'--suite','explore','--budget','5','--trace','all','--devices','desktop']);
  assert.equal(run.rows.length,2);
  assert.equal(run.rows[1].transition.nativeFilePicker,true);
  assert.equal(run.rows[1].status,'pass');
  for(const r of run.rows)assert.ok(r.artifacts.some(f=>f.endsWith('/trace.zip')&&existsSync(join(out,f))));
});

test('A reading area accepts keyboard focus, a tooltip is reachable, and dates change within their allowed range',async t=>{
  const {inventory,actionOf,explore}=await import('../lib/explore.mjs');
  const p=await (await engine(t)).newPage();
  await p.setContent(`<button>Start</button>
    <div tabindex="0" role="log" aria-label="Conversation">One chat line</div>
    <div role="region" tabindex="0" aria-label="Team" style="height:50px;overflow:auto"><p style="height:400px">Team</p></div>
    <div tabindex="0" onfocus="if(this.matches(':focus-visible'))document.querySelector('aside').hidden=false" onblur="document.querySelector('aside').hidden=true">Definition</div>
    <aside role="tooltip" hidden>Expanded definition</aside>
    <label>Day<input type="date" min="2026-10-02" max="2026-10-16" value="2026-10-16"></label>
    <button>Broken</button>`);
  const tryOne=async name=>{
    const scan=await inventory(p);
    const op=actionOf(scan.items.find(s=>s.label===name),42);
    const result={notes:[],network:{requests:0}};
    await explore({page:p,job:{device:'desktop',graphVersion:5,actions:[op]},step:(_s,fn)=>fn(),result},async()=>{});
    return result;
  };
  const log=await tryOne('Conversation');
  assert.equal(log.transition.focused,true);
  assert.equal(log.noEffect,false);
  assert.equal((await tryOne('Team')).transition.scrolled,true);
  assert.equal((await tryOne('Definition')).noEffect,false);
  await expect(p.getByRole('tooltip')).toBeVisible();
  assert.equal((await tryOne('Day')).noEffect,false);
  assert.equal(await p.getByLabel('Day').inputValue(),'2026-10-15');
  assert.equal((await tryOne('Broken')).noEffect,true);
});

test('Long identifiers can escape a grid without page overflow. Wrapping, scrolling and hidden text stay clear',async t=>{
  const {textSpills}=await import('../lib/layout.mjs');
  const p=await (await engine(t)).newPage({viewport:{width:820,height:500}});
  const code='af782e78'.repeat(8);
  const card=(style,extra='')=>`<article style="display:grid;width:180px;${style}" ${extra}><div><code>${code}</code></div></article>`;
  await p.setContent(card('overflow-wrap:break-word')+card('overflow-wrap:anywhere')+card('overflow:auto')+card('visibility:hidden')+card('display:none'));
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  const spills=await textSpills(p);
  assert.equal(spills.length,1);
  assert.equal(spills[0].role,'article');
  assert.ok(spills[0].pixels>160);
  assert.ok(!JSON.stringify(spills).includes(code));
  await p.locator('article').first().evaluate(e=>e.style.overflowWrap='anywhere');
  assert.deepEqual(await textSpills(p),[]);
});

test('Custom variant cases preserve literals and replay their recorded input when examples change',async t=>{
  const dir=folder(t),profile=join(dir,'profile.json'),out=join(dir,'generated');
  const cfg=readJSON('examples/retry.json');
  cfg.root=resolve('examples/retry');
  const flow=cfg.flows.recover;
  flow.inputs=['', '$&: Side door — 李', '  Friday  '];
  for(const s of flow.steps)if(s.label==='Note for pickup')s.value='{{input}}';
  writeFileSync(profile,JSON.stringify(cfg));
  await run(process.execPath,['cli.mjs','--app',profile,'--suite','variants','--devices','phone','--repeat','3','--out',out]);
  const cases=readJSON(join(out,'results.json')).rows;
  assert.deepEqual(cases.map(r=>r.input),flow.inputs);
  flow.inputs=['changed'];
  writeFileSync(profile,JSON.stringify(cfg));
  await run(process.execPath,['cli.mjs','--replay',join(out,'cases',cases[1].id+'.json'),'--out',join(dir,'again')]);
  assert.equal(readJSON(join(dir,'again','results.json')).rows[0].input,cases[1].input);
});

test('Jump links can move focus or scroll without rewriting text. Scrolling to reach a dead button does not count',async t=>{
  const {inventory,actionOf,explore}=await import('../lib/explore.mjs');
  const p=await (await engine(t)).newPage({viewport:{width:640,height:480}});
  await p.setContent(`<button onclick="document.querySelector('textarea').focus()">Compose</button>
    <textarea aria-label="Notes"></textarea>
    <button onclick="window.scrollTo(0,490)">Jump</button>
    <div style="height:1500px"></div><button>Broken</button>`);
  async function probe(label){
    const op=actionOf((await inventory(p)).items.find(e=>e.label===label),42);
    const result={notes:[],network:{requests:0}};
    await explore({page:p,job:{device:'desktop',graphVersion:5,actions:[op]},step:(_s,fn)=>fn(),result},async()=>{});
    return result;
  }
  const compose=await probe('Compose');
  assert.equal(compose.transition.movedFocus,'textarea');
  assert.equal(compose.noEffect,false);
  const jump=await probe('Jump');
  assert.equal(jump.transition.scrolledPx,490);
  assert.equal(jump.noEffect,false);
  const inert=await probe('Broken');
  assert.equal(inert.noEffect,true);
  assert.equal(await p.evaluate(()=>document.activeElement.innerText),'Broken');
});


test('A second and third exploration try new paths and preserve the map without inheriting earlier pass counts',async t=>{
  const {coverage}=await import('../lib/summary.mjs');
  const dir=folder(t),app=join(dir,'profile.json');
  writeFileSync(join(dir,'index.html'),`<main><h1>Desk</h1><button onclick="this.hidden=true;document.querySelector('#b').hidden=false">First</button>
    <button id="b" hidden onclick="this.hidden=true;document.querySelector('#c').hidden=false">Second</button>
    <button id="c" hidden onclick="this.replaceWith('Done')">Third</button></main>`);
  const profile={name:'Follow-up',revision:'v1',root:dir,ready:{role:'heading',name:'Desk'}};
  writeFileSync(app,JSON.stringify(profile));
  const first=join(dir,'one'),second=join(dir,'two'),third=join(dir,'three');
  const a=await cli(first,['--app',app,'--suite','explore','--devices','phone','--depth','1','--budget','3','--seed','17']);
  assert.deepEqual(a.rows.map(r=>r.actions.length),[0,1]);
  const b=await cli(second,['--extend',first,'--budget','3']);
  assert.deepEqual(b.rows.map(r=>r.actions.length),[0,2]);
  assert.equal(b.rows[1].actions.at(-1).label,'Second');
  assert.equal(b.options.seed,17);
  assert.equal(b.options.depth,2);
  assert.deepEqual(coverage(b)[0].actions,{prior:1,selected:1,matched:1,untried:1,newKeys:1});
  writeFileSync(app,JSON.stringify({...profile,revision:'v2'}));
  rmSync(first,{recursive:true});
  const c=await cli(third,['--extend',second,'--seed','0','--budget','2']);
  assert.equal(c.options.seed,0);
  assert.deepEqual(c.rows.map(r=>r.actions.length),[0,3]);
  assert.deepEqual(c.rows[1].actions.map(r=>r.label),['First','Second','Third']);
  assert.equal(c.rows[1].device,'phone');
  assert.deepEqual(c.extension.changed,['custom']);
  assert.deepEqual(coverage(c)[0].actions,{prior:2,selected:1,matched:1,untried:1,newKeys:1});
  assert.match(readFileSync(join(third,'report.html'),'utf8'),/Continuing two/);
  assert.match(readFileSync(join(second,'DEV.md'),'utf8'),/--extend/);
});


test('The reload probe distinguishes a visible connection warning, hidden text and a console-only event',async t=>{
  const {watch}=await import('../lib/observe-notice.mjs');
  const browser=await engine(t),p=await browser.newPage();
  const message='The sample scheduler couldn’t be reached';
  const events=[];
  p.on('console',m=>{
    if(m.text().startsWith('user-lab lifecycle '))events.push(JSON.parse(m.text().slice('user-lab lifecycle '.length)).event);
  });
  await p.addInitScript(watch,message);
  await p.goto('data:text/html,<body><main></main></body>');
  const insert=hidden=>p.evaluate(async({hidden,message})=>{
    console.error(message);
    const notice=document.createElement('p');
    notice.textContent=message;
    notice.hidden=hidden;
    document.querySelector('main').appendChild(notice);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  },{hidden,message});
  await insert(true);
  await expect.poll(()=>events.includes('inserted')).toBe(true);
  assert.equal(events.includes('frame'),false);
  await insert(false);
  await expect.poll(()=>events.filter(s=>s==='frame').length).toBe(1);
  assert.equal(events.filter(s=>s==='inserted').length,2);
  await p.reload();
  await expect.poll(()=>events.filter(s=>s==='started').length).toBe(2);
});
