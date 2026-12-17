import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {chromium, firefox, webkit, expect} from '@playwright/test';
import {customSteps, project} from '../lib/custom.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const step={do:'wording',id:'remove-border',testId:'edge',visibleText:'Remove border',accessibleName:'Remove border'};
const fixture=`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  .sr{position:absolute;overflow:hidden;clip-path:inset(50%);height:1px;width:1px;white-space:nowrap}
  button{font:18px/1.5 sans-serif;padding:6px 12px}
</style>
<h1>Print options</h1>
<button data-testid="edge" aria-label="Remove border">Remove<span class="sr"> border</span></button>
<p hidden id="reason">Try again later.</p>
<label>Print title<input aria-describedby="reason"></label>
<p role="alert">Falta el borde.</p></html>`;
function tools(page){
  return {page,job:{device:'desktop'},result:{},expect:expect.configure({timeout:400}),step:(_label,fn)=>fn()};
}
function example(t){
  const dir=mkdtempSync(join(tmpdir(),'wording-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const profile=join(dir,'profile.json');
  mkdirSync(join(dir,'build'));
  writeFileSync(join(dir,'build','index.html'),fixture);
  const config={name:'Label fixture',root:'build',ready:'h1',flows:{check:{title:'Check print options',steps:[step]}}};
  const save=(cfg=config)=>writeFileSync(profile,JSON.stringify(cfg));
  save();
  return {profile,config,save,dir};
}

test('wording is a standalone check and requires an explicit target, unique ID and expected words',t=>{
  const {profile,config,save}=example(t);
  assert.deepEqual(project(profile).flows.check.steps,[step]);
  for(const invalid of [
    [step,step],[{...step,id:'unsafe id'}],[{...step,testId:''}],[{...step,auto:true}],
    [{...step,visibleText:'  '}],[{...step,accessibleName:42}],[{...step,accessibleDescription:null}],
    [{do:'wording',id:'edge',selector:'button'}],[{...step,accessibleDescription:'   '}]
  ]){
    config.flows.check.steps=invalid;
    save();
    assert.throws(()=>project(profile),/wording/);
  }
  config.flows.check.steps=[{do:'wording',testId:'edge',id:'no-help',accessibleDescription:''}];
  save();
  assert.equal(project(profile).flows.check.steps[0].accessibleDescription,'');
  delete config.flows;
  config.model={initial:'start',states:{start:{checks:[step],on:{again:{to:'start',steps:[{do:'reload'}]}}}}};
  save();
  assert.equal(project(profile).model.states.start.checks[0].id,step.id);
  config.model.states.start.on.again.steps=[{...step,visibleText:false}];
  save();
  assert.throws(()=>project(profile),/wording/);
  config.model.states.start.on.again.steps=[{do:'reload'}];
  config.model.states.start.checks=[{...step,visibleText:false}];
  save();
  assert.throws(()=>project(profile),/wording/);
});

for(const engine of [chromium,firefox,webkit]){
  test(engine.name()+' separates visible words, accessible names and live descriptions',async t=>{
    const browser=await engine.launch();
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    await page.setContent(fixture);
    const sample=async (s=step,failed)=>{
      const lab=tools(page);
      const run=customSteps(lab,[s]);
      if(failed){
        await assert.rejects(run,e=>e.labType==='Wording'&&e.message.includes(failed));
      }else await run;
      const [record]=lab.result.wording;
      assert.equal(record.id,s.id);
      assert.doesNotMatch(JSON.stringify(record),/Remove |Try again|Falta|reason|Print title|\.sr|testId/);
      return record;
    };
    const edge=page.getByTestId('edge');
    // These all pass although only "Remove" is drawn.
    await expect(edge).toHaveText('Remove border');
    await expect(edge).toHaveAccessibleName('Remove border');
    await expect(edge).toBeVisible();
    const short=await sample(step,'visible text');
    assert.equal(short.visibleText,false);assert.equal(short.accessibleName,true);
    await sample({...step,visibleText:'Remove'});
    await edge.locator('span').evaluate(el=>el.className='');
    await sample();
    await edge.evaluate(b=>b.setAttribute('aria-label','Clear all'));
    const stale=await sample(step,'accessible name');
    assert.equal(stale.visibleText,true);assert.equal(stale.accessibleName,false);
    const desc={do:'wording',id:'title-help',label:'Print title',accessibleDescription:'Inténtalo de nuevo.'};
    await sample(desc,'accessible description');
    await page.locator('#reason').evaluate(p=>p.textContent='Inténtalo de nuevo.');
    await sample(desc);
    const noDescription={...desc,accessibleDescription:''};
    await sample(noDescription,'accessible description');
    await page.locator('input').evaluate(el=>el.removeAttribute('aria-describedby'));
    await sample(noDescription);
    await sample({do:'wording',id:'notice',role:'alert',visibleText:'Falta el borde.'});
    await sample({do:'wording',id:'notice',role:'alert',visibleText:'Border missing.'},'visible text');
    await sample({...step,testId:'missing'},'one target');
    await sample({...step,selector:'p'},'one target');
    await edge.evaluate(b=>{
      b.innerHTML='Remove<br><strong>border</strong>';
      b.removeAttribute('aria-label');
    });
    await sample();
    await edge.evaluate(b=>{b.innerHTML='<span>Re</span>move&nbsp; <strong>border</strong>'});
    await sample();
    for(const css of ['opacity:0','filter:brightness(.8) opacity(0%)','color:transparent','visibility:hidden',
      'position:absolute;left:-2000px','position:absolute;clip-path:inset(50%)','display:none']){
      await edge.locator('strong').evaluate((el,css)=>el.style.cssText=css,css);
      await sample({do:'wording',id:step.id,testId:'edge',visibleText:step.visibleText},'visible text');
    }
    await edge.evaluate(b=>{b.textContent='Remove border';b.style.cssText='white-space:nowrap;overflow:hidden;width:74px;text-overflow:ellipsis'});
    await sample(step,'visible text');
    await edge.evaluate(b=>{
      b.style.cssText='background:white;color:black';
      b.innerHTML='Remove <span style="color:white">border</span>';
    });
    const blank=await sample(step,'visible text');
    assert.equal(blank.visibleText,false);
    await edge.locator('span').evaluate(el=>el.style.color='black');
    await sample();
    await page.evaluate(()=>{
      const cover=document.createElement('div');
      cover.setAttribute('id','veil');
      cover.style.cssText='position:fixed;inset:0;background:white;pointer-events:none';
      document.body.append(cover);
    });
    await sample(step,'visible text');
    await page.locator('#veil').evaluate(el=>el.remove());
    await page.evaluate(()=>{
      document.body.style.paddingTop='1200px';
      window.scrollTo(0,1180);
    });
    await sample();
  });
}

test('wording rejects a target swap between checks and one that changes back',async t=>{
  const b=await chromium.launch();t.after(()=>b.close());
  const page=await b.newPage();await page.setContent(fixture);
  for(const swap of [true,false]){
    await page.setContent('<button data-testid="edge">Remove border</button>');
    const lab=tools(page);
    const real=lab.expect;
    lab.expect=locator=>({
      async toHaveAccessibleName(...args){
        await real(locator).toHaveAccessibleName(...args);
        await locator.evaluate((el,swap)=>{
          if(swap)el.replaceWith(el.cloneNode(true));
          else{el.textContent='Clear';el.textContent='Remove border'}
        },swap);
      }
    });
    await assert.rejects(customSteps(lab,[step]),e=>e.labType==='Wording'&&e.message.includes('changed'));
    assert.equal(lab.result.wording[0].target,'changed');
  }
});

test('a replacement of a referenced help node cannot combine two states into one pass',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent(fixture);
  const lab=tools(page);
  const real=lab.expect;
  lab.expect=target=>({
    async toHaveAccessibleDescription(...args){
      await real(target).toHaveAccessibleDescription(...args);
      await page.locator('#reason').evaluate(el=>{
        const replacement=el.cloneNode();
        replacement.textContent='Different instructions';
        el.replaceWith(replacement);
      });
    }
  });
  const check={do:'wording',id:'help',label:'Print title',accessibleDescription:'Try again later.'};
  await assert.rejects(customSteps(lab,[check]),error=>error.labType==='Wording'&&error.message.includes('changed'));
  assert.equal(lab.result.wording[0].target,'changed');
});

test('a failed journey stores the checkpoint and the failed dimension without copying its text',async t=>{
  const {profile,config,dir,save}=example(t);
  config.flows.check.steps=[{...step,visibleText:'Private proof 224'}];
  config.flows.ok={title:'Check an alert',steps:[{do:'wording',id:'missing',role:'alert',visibleText:'Falta el borde.'}]};
  save();
  const out=join(dir,'report');
  const args=['cli.mjs','--app',profile,'--suite','journeys','--devices','desktop,phone','--jobs','2','--library','off','--no-recheck','--out',out];
  await assert.rejects(promisify(execFile)(process.execPath,args,{cwd:root,timeout:45000}),e=>e.code===1);
  const rows=JSON.parse(readFileSync(join(out,'results.json'))).rows;
  assert.equal(rows.length,4);
  for(const row of rows){
    if(row.scenario==='ok'){assert.equal(row.status,'pass');continue}
    assert.equal(row.status,'fail');
    assert.equal(row.wording[0].visibleText,false);
    assert(row.issues.some(i=>i.type==='Wording'&&i.step==='Check wording · remove-border'));
    assert.doesNotMatch(JSON.stringify([row.issues,row.wording]),/Private proof|Remove border|data-testid/);
  }
  const report=readFileSync(join(out,'report.html'),'utf8');
  assert.match(report,/visible text/);assert.doesNotMatch(report,/Private proof|Remove border/);
});

test('the poster proof catches each seeded fault on its own channel and preserves the corrected outcomes',async t=>{
  const {dir}=example(t);
  const jobs=['chromium','firefox','webkit'];
  const faults={
    short:{id:'border-action',visibleText:false,accessibleName:true},
    name:{id:'border-action',visibleText:true,accessibleName:false},
    alert:{id:'border-alert',visibleText:false},
    description:{id:'title-help',accessibleName:true,accessibleDescription:false}
  };
  const working=project(join(root,'examples','wording.json'));
  const broken=project(join(root,'examples','wording-faults.json'));
  const profile=join(dir,'mesa.json'),out=join(dir,'run');
  writeFileSync(profile,JSON.stringify({...working,flows:{...working.flows,...broken.flows}}));
  const args=['cli.mjs','--app',profile,'--suite','journeys','--browsers',jobs.join(','),'--devices','phone',
    '--jobs','3','--library','off','--no-recheck','--out',out];
  await assert.rejects(promisify(execFile)(process.execPath,args,{cwd:root,timeout:90000}),e=>e.code===1);
  const result=JSON.parse(readFileSync(join(out,'results.json')));
  assert(result.completed);
  assert.equal(result.rows.length,21);
  for(const browser of jobs){
    for(const scenario of ['border','language','clear',...Object.keys(faults)]){
      const row=result.rows.find(item=>item.browser===browser&&item.scenario===scenario);
      assert(row, browser+' '+scenario);
      assert.equal(row.device,'phone');
      assert.equal(row.network.external.length,0);
      if(Object.hasOwn(faults,scenario)){
        assert.equal(row.status,'fail');
        assert.deepEqual(row.issues.map(i=>i.type),['Wording']);
        assert.deepEqual(row.wording,[faults[scenario]]);
      }else{
        assert.equal(row.status,'pass');
        assert.deepEqual(row.wording.map(i=>i.id),working.flows[scenario].steps.filter(s=>s.do==='wording').map(s=>s.id));
      }
    }
  }
});

test('a seeded poster simulation checks the state after every move and the alert on restore',async t=>{
  const {dir}=example(t);
  const out=join(dir,'simulation');
  await promisify(execFile)(process.execPath,['cli.mjs','--app','examples/wording.json','--suite','simulate',
    '--steps','6','--seed','42','--devices','desktop','--library','off','--no-recheck','--out',out],{cwd:root,timeout:45000});
  const result=JSON.parse(readFileSync(join(out,'results.json')));
  assert.equal(result.rows.length,1);
  const [row]=result.rows;
  assert.equal(row.status,'pass');
  assert.equal(row.simulation.verified,6);
  assert.deepEqual(row.wording.map(w=>w.id),['remove','add','add','overlap','remove','add','overlap','remove','add']);
});
