import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from '@playwright/test';
import {runCase,pool} from '../lib/browser.mjs';
import {run} from '../lib/runner.mjs';
import {report} from '../lib/report.mjs';
import {timeline,settle} from '../lib/timing.mjs';

const scratch=t=>{
  const dir=mkdtempSync(join(tmpdir(),'userlab-timing-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
};

test('failed measurements survive and metadata never overwrites identities or includes input text',async()=>{
  let now=7.8;
  const target={};
  const {measure}=timeline(target,4,()=>now);
  const cause=new Error('synthetic cause');
  await assert.rejects(measure('action','editor.save',async()=>{now=10.2;throw cause},
     {index:2,kind:4,url:'/orders/213',nested:{text:'secret'},ms:10,status:0,invalid:Infinity}),error=>error===cause);
  assert.deepEqual(target.performance,{version:1,phases:[{kind:'action',name:'editor.save',atMs:4,ms:2,status:'fail',index:2}]});
  await measure('screen','/private/path?token=test',async()=>{});
  assert.equal(target.performance.phases[1].name,'unnamed');
});

test('failed parallel work drains already-started workers and stops allocating more',async()=>{
  const events=[];
  await assert.rejects(pool([1,2,3,4],2,async id=>{
    events.push(id);
    if(id===1)throw Error('failed worker');
    await delay(20);events.push('closed');
  }),/failed worker/);
  assert.deepEqual(events,[1,2,'closed']);
  await assert.rejects(settle([Promise.reject(Error('one')),Promise.reject(Error('two'))]),
    error=>error instanceof AggregateError&&error.errors.length===2);
});

test('build setup failure records completed browser launch and cleanup before rejection',async t=>{
  const out=scratch(t);
  const plan={jobs:[{suite:'journeys',browser:'chromium',target:'custom'}],load:[],lanes:[]};
  await assert.rejects(run(plan,{jobs:1},{name:'Fixture'},out),/build folder/);
  const result=JSON.parse(readFileSync(join(out,'results.json')));
  assert.ok(result.interrupted&&!result.completed);
  assert.equal(result.cleanupErrors,0);
  assert.deepEqual(result.performance.phases.map(x=>[x.kind,x.name,x.status].join('/')).sort(),
    ['cleanup/browser.chromium/pass','startup/browser.chromium/pass','startup/site.custom/fail']);
});

test('each navigation, SPA action, reload and failed control leaves separate evidence on desktop and phone',async t=>{
  const out=scratch(t);
  const server=createServer((req,res)=>{
    res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><button onclick="this.textContent=123">Start</button>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const site={base:'http://127.0.0.1:'+server.address().port};
  for(const device of ['desktop','phone']){
    const job={device,browser:'chromium',target:'custom',product:'custom',id:'proof-'+device};
    const row=await runCase(browser,site,job,out,async({go,action,screen,reload,page,expect})=>{
      const ready=p=>p.getByRole('button',{name:'Start'}).waitFor();
      await go('/secret-test-path',ready,'first');
      await action('edit',async()=>{
        await page.getByRole('button').click();
        await expect(page.getByRole('button')).toHaveText('123');
      });
      await go('/other',ready,'second');
      await reload(ready,'restored');
      await screen('unavailable',()=>page.getByRole('button',{name:'Missing'}).waitFor({timeout:90}));
    },{trace:false,timeout:4000});
    assert.equal(row.status,'fail');
    assert.ok(row.artifacts.some(f=>f.endsWith('failure.png')));
    const phases=row.performance.phases;
    const screens=phases.filter(r=>r.kind==='screen');
    assert.deepEqual(screens.map(r=>[r.name,r.status,r.index]),[
      ['first','pass',1],['second','pass',2],['restored','pass',3],['unavailable','fail',undefined]]);
    assert.equal(row.metrics.readyMs,screens[1].ms);
    assert.ok(screens[0].ttfbMs>=0);
    assert.ok(phases.find(r=>r.kind==='action'&&r.name==='edit'));
    assert.ok(phases.find(r=>r.kind==='evidence'&&r.status==='pass'));
    assert.ok(phases.every(r=>r.atMs>=0&&r.ms>=0));
    assert.equal(phases.at(-1).kind,'cleanup');
    assert.equal(browser.contexts().length,0);
    assert.ok(!JSON.stringify(row.performance).includes('secret-test-path'));
  }
});


test('timing summary retains the first screen even after a faster second visit',async()=>{
  const {timing}=await import('../lib/summary.mjs');
  const visit={target:'custom',browser:'chromium',device:'phone',metrics:{readyMs:45},performance:{phases:[
    {kind:'screen',index:1,status:'pass',ms:720,ttfbMs:10},{kind:'screen',index:2,status:'pass',ms:45}
  ]}};
  const [stats]=timing({rows:[visit]});
  assert.equal(stats.p50,720);
  assert.equal(stats.ttfb,10);
  visit.performance.phases[0].status='fail';
  assert.equal(timing({rows:[visit]})[0].missing,1);
  delete visit.performance;
  assert.equal(timing({rows:[visit]})[0].p50,45);
});


test('a browser setup error and a later cleanup error both appear in the case',async t=>{
  const out=scratch(t);
  const context={
    setDefaultTimeout(){},
    setDefaultNavigationTimeout(){},
    on(){},
    async addInitScript(){},
    async route(){},
    async routeWebSocket(){},
    async newPage(){throw Error('First failure')},
    async close(){throw Error('Second failure')},
  };
  const browser={version:()=>'fixture',newContext:async()=>context};
  const row=await runCase(browser,{base:'http://127.0.0.1:1'},
    {device:'desktop',browser:'chromium',target:'custom',id:'fixture'},out,()=>assert.fail('page unavailable'));
  assert.equal(row.status,'fail');
  assert.deepEqual(row.issues.map(issue=>issue.detail),['First failure','Browser context cleanup failed. Second failure']);
  assert.deepEqual(row.performance.phases.map(phase=>[phase.name,phase.status]),[
    ['browser.context','pass'],['browser.page','fail'],['browser.context','fail'],
  ]);
});

test('the report groups timing phases, reloads and failures without printing arbitrary phase data',t=>{
  const out=scratch(t);
  report({
    started:'2026-01-01T00:00:00.000Z',completed:true,wallMs:250,startupMs:100,cleanupMs:20,
    options:{jobs:1},sites:{},rows:[],coverage:[],load:[],
    performance:{phases:[
      {kind:'navigation',name:'reload.dom',status:'pass',ms:18,source:'/sensitive/input'},
      {kind:'navigation',name:'reload.dom',status:'fail',ms:23},
      {kind:'cleanup',name:'site.custom',status:'pass',ms:12},
    ]},
  },out);
  const html=readFileSync(join(out,'report.html'),'utf8');
  assert.match(html,/Screen and action times/);
  assert.match(html,/<td>reload.dom<\/td><td>1<\/td><td>1<\/td><td>18<\/td>/);
  assert.match(html,/Startup, screenshots and cleanup/);
  assert.doesNotMatch(html,/sensitive\/input/);
});
