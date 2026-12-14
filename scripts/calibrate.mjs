import {mkdirSync,existsSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {readJSON} from '../lib/serve.mjs';
import {write} from '../lib/browser.mjs';
import {plan} from '../lib/plan.mjs';
import {run} from '../lib/runner.mjs';
import {project} from '../lib/custom.mjs';
import {report} from '../lib/report.mjs';

export async function calibrate(out) {
  mkdirSync(out,{recursive:true,mode:0o700});
  const manifest=join(out,'shop.json');
  if(existsSync(manifest))throw Error('Choose a new calibration folder');
  const shop=readJSON('examples/shop.json');
  const tests={ordinary:'Working checkout',dead:'Inert Add',lost:'Cart lost after refresh',crash:'Checkout exception',slow:'Slow shop'};
  const flows=Object.fromEntries(Object.entries(tests).map(([fault,title])=>
    [fault,{...shop.flows.order,title,path:fault==='ordinary'?'/':'/?fault='+fault}]));
  write(manifest,{...shop,root:relative(out,resolve('examples/shop')),flows});
  const app=project(manifest);
  const options={app:relative(process.cwd(),manifest),product:'custom',browsers:'chromium',devices:'desktop,phone',
    suite:'journeys',repeat:1,trace:'failures',jobs:2,seed:47,recheck:false,timeout:2500};
  const schedule=plan(options,app);
  for(const job of schedule.jobs)if(job.scenario==='slow')job.budgetMs=900;
  const data=await run(schedule,options,app,out);
  report(data,out);
  const evidence=data.rows.map(row=>{
    const {scenario:id,device,status,issues,artifacts}=row;
    const signal=id==='ordinary'?status==='pass':(status==='fail'&&issues.some(i=>{
      if(id==='dead')return i.type==='Outcome'&&i.step==='Adding the tote increments the count';
      if(id==='lost')return i.type==='Outcome'&&i.step==='The tote survives a reload';
      if(id==='crash')return i.type==='JavaScript'&&i.detail.includes('SHOP_FAULT_CRASH_E01');
      return id==='slow'&&i.type==='Speed'&&row.metrics.readyMs>=1190;
    }));
    return {scenario:id,device,status,signal,issues:issues.map(i=>i.type),artifacts};
  });
  write(join(out,'calibration.json'),evidence);
  assert.equal(evidence.length,10);
  for(const c of evidence){
    assert.ok(c.signal,JSON.stringify(c));
    if(c.status==='fail')for(const suffix of ['failure.png','trace.zip'])
      assert.ok(c.artifacts.some(a=>a.endsWith(suffix)&&existsSync(join(out,a))),suffix+' missing for '+c.scenario);
  }
  console.log('Calibration passed. Two working controls passed, eight seeded failures detected with the correct cause.');
  return evidence;
}
if(import.meta.url===pathToFileURL(process.argv[1]).href)await calibrate(resolve(process.argv[2]||'runs/calibrate-'+Date.now()));
