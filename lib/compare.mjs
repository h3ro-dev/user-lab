import {join} from 'node:path';
import {readJSON} from './serve.mjs';
import {hard,pctl,display} from './summary.mjs';

export function recorded(input) {
  const j=input?.job;
  if(!j||!/^[a-z]+-[a-f0-9]{12}$/.test(j.id)||j.target!=='custom'||
    !['chromium','webkit','firefox'].includes(j.browser)||!['desktop','phone','tablet','small'].includes(j.device))
    throw Error('Expected an input JSON file from the cases directory');
  return input;
}

export function findingsToRerun(dir){
  const data=readJSON(join(dir,'results.json'));
  const selected=data.rows.filter(r=>r.status!=='pass');
  if(!selected.length)throw Error('No flagged browser cases in that run. Use --compare to run a full new selection.');
  return selected.map(row=>{
    if(!/^[a-z]+-[a-f0-9]{12}$/.test(row.id))throw Error('Invalid recorded case ID');
    const input=recorded(readJSON(join(dir,'cases',row.id+'.json')));
    if(input.job.id!==row.id)throw Error('Replay input has the wrong case ID');
    return input;
  });
}

// A status comparison can use one case, but timing comparisons need
// repeated observations. Use the same passing pairs for both percentiles.
function durations(pairs,earlier,now){
  const groups=new Map();
  const add=(r,checkpoint,prior,current)=>{
    if(!Number.isFinite(prior)||!Number.isFinite(current))return;
    const {target,browser,device,suite,scenario,theme}=r;
    const key=JSON.stringify([target,browser,device,suite,scenario,theme,checkpoint]);
    if(!groups.has(key))groups.set(key,{target,browser,device,suite,scenario,theme,checkpoint,
      product:display(target,now),before:[],after:[]});
    const group=groups.get(key);
    group.before.push(prior);group.after.push(current);
  };
  for(const [old,r] of pairs){
    if(old.status!=='pass'||r.status!=='pass'||!r.target)continue;
    add(r,'Ready',old.metrics?.readyMs,r.metrics?.readyMs);
    for(let i=1;i<r.steps?.length;i++){
      const step=r.steps[i],previous=old.steps?.[i];
      if(step.label&&step.label===previous?.label&&!previous.failed&&!step.failed)
        add(r,i+' · '+step.label,previous.ms,step.ms);
    }
  }
  const rows=[];
  for(const {before,after,...base} of groups.values()){
    if(before.length<2)continue;
    const metric=rank=>{
      const old=pctl(before,rank),current=pctl(after,rank);
      return {before:old,after:current,ms:current-old,percent:old?Math.round((current/old-1)*1000)/10:null};
    };
    rows.push({...base,n:before.length,p50:metric(.5),p95:metric(.95)});
  }
  const changed=[];
  for(const [k,names] of [['options',['jobs','trace','shots']],['environment',['platform','arch','node','cpus']]]){
    for(const name of names)if(earlier[k]?.[name]!==now[k]?.[name])changed.push(name);
  }
  const versions=d=>[...new Set(d.rows.map(r=>r.browser+' '+r.version))].sort().join();
  if(versions(earlier)!==versions(now))changed.push('browser versions');
  return {changed,rows};
}

// Only compare exact job IDs. Differences in seed, device, input and path get new IDs.
export function compare(earlier,now){
  const before=new Map(earlier.rows.map(r=>[r.id,r]));
  const transitions=[],pairs=[];
  let unmatched=0,same=0;
  for(const row of now.rows){
    const old=before.get(row.id);
    if(!old){unmatched++;continue}
    before.delete(row.id);
    if(row.target==='custom'&&earlier.sites.custom?.product!==now.sites.custom?.product)
      throw Error('Custom app names differ. Choose a comparison for the same product.');
    pairs.push([old,row]);
    if(old.status===row.status){same++;continue}
    const change=hard.includes(old.status)&&row.status==='pass'?'recovered':
      !hard.includes(old.status)&&hard.includes(row.status)?'regression':
      old.status==='review'&&row.status==='pass'?'cleared':'changed';
    transitions.push({id:row.id,browser:row.browser,device:row.device,product:row.product,title:row.title,
      before:old.status,after:row.status,change});
  }
  const totals={};
  for(const type of ['recovered','regression','cleared','changed'])
    totals[type]=transitions.filter(x=>x.change===type).length;
  return {earlier:earlier.started,complete:!!earlier.completed&&!!now.completed,builds:earlier.sites,
    matched:transitions.length+same,same,unmatched,omitted:before.size,totals,transitions,timing:durations(pairs,earlier,now)};
}
