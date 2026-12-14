import {join,resolve,dirname} from 'node:path';
import {copyFileSync,existsSync,mkdirSync,readdirSync} from 'node:fs';
import {readJSON} from './serve.mjs';
import {write} from './browser.mjs';
import {paths} from './developer.mjs';
import {recorded} from './compare.mjs';

const fields=['suite','extend','app','only','browsers','devices','provider','reviewer','maxSteps','program','seed','repeat','steps','minimize','depth','budget','iterations','vus','readyMs','p95','timeout'];
const signature=o=>JSON.stringify(fields.map(k=>o[k]??null));

// Preserve every shard's screenshots and replay inputs. A subset can be inspected
// as a partial run. Never treat a missing or unfinished shard as a passing result.
export function merge(folders,out){
  if(!folders.length)throw Error('Supply one or more shard folders.');
  if(existsSync(out)&&readdirSync(out).length)throw Error('Choose a new output folder.');
  const parts=folders.map(dir=>({dir:resolve(dir),data:readJSON(join(dir,'results.json'))}));
  const first=parts[0].data;
  const merged={started:first.started,sites:{},rows:[],coverage:[],load:[],
    options:{...first.options,shard:'',out:''},environment:{shards:[]}};
  if(first.extension)merged.extension={...first.extension,changed:[...new Set(parts.flatMap(p=>p.data.extension?.changed??[]))]};
  const seen=new Set(),numbers=new Set(),files=[];
  let n=0,end='',complete=true;
  for(const {dir,data} of parts){
    const shard=data.options.shard;
    if(!/^\d+\/\d+$/.test(shard)||data.options.replay||data.options.rerun)
      throw Error('Use original runs generated with --shard.');
    const [i,size]=shard.split('/').map(Number);
    if(i<1||i>size||numbers.has(i)||n&&n!==size)throw Error('Repeated or inconsistent shard '+shard);
    n=size;numbers.add(i);
    if(signature(data.options)!==signature(first.options))throw Error('Selections or seeds differ. Check shard '+shard);
    if(data.started<merged.started)merged.started=data.started;
    if(data.completed>end)end=data.completed;
    if(!data.completed)complete=false;
    merged.environment.shards.push({shard,started:data.started,completed:data.completed,wallMs:data.wallMs,
      jobs:data.options.jobs,environment:data.environment});
    for(const [id,site] of Object.entries(data.sites)){
      const existing=merged.sites[id];
      if(existing&&['revision','product','mode'].some(k=>existing[k]!==site[k]))
        throw Error('Shards ran different builds of '+id);
      merged.sites[id]=site;
    }
    for(const row of data.rows){
      if(!/^[a-z]+-[a-f0-9]{12}$/.test(row.id)||seen.has(row.id))throw Error('Repeated or invalid case ID.');
      const input='cases/'+row.id+'.json';
      if(recorded(readJSON(join(dir,input))).job.id!==row.id)throw Error('Replay record does not match result.');
      seen.add(row.id);
      if(row.reduction?.replay){
        const path=row.reduction.replay;
        if(!/^cases\/simulate-[a-f0-9]{12}\.json$/.test(path)||'cases/'+recorded(readJSON(join(dir,path))).job.id+'.json'!==path)
          throw Error('Shorter replay record does not match the result.');
        files.push({dir,path});
      }
      if (row.programFile) {
        if (row.programFile !== 'programs/' + row.id + '.json') throw Error('Unexpected compiled program filename.');
        files.push({dir,path:row.programFile});
      }
      for(const path of [input,'cases/'+row.id+'.result.json',...paths(row)])files.push({dir,path});
      merged.rows.push(row);
    }
    for(const l of data.load){
      if(!/^[a-z-]+$/.test(l.product)||merged.load.some(x=>x.product===l.product))throw Error('Repeated or invalid load workload.');
      files.push({dir,path:'k6-'+l.product+'.json'});merged.load.push(l);
    }
    merged.coverage.push(...data.coverage);
  }
  const missing=Array.from({length:n},(_,i)=>i+1).filter(i=>!numbers.has(i));
  merged.shards={expected:n,received:parts.length,missing};
  if(!missing.length&&complete)merged.completed=end;
  if(end)merged.wallMs=Date.parse(end)-Date.parse(merged.started);
  for(const {dir,path} of files)if(!existsSync(join(dir,path)))throw Error('Missing evidence '+path);
  mkdirSync(join(out,'cases'),{recursive:true,mode:0o700});
  for(const {dir,path} of files){
    mkdirSync(dirname(join(out,path)),{recursive:true,mode:0o700});
    copyFileSync(join(dir,path),join(out,path));
  }
  write(join(out,'results.json'),merged);
  return merged;
}
