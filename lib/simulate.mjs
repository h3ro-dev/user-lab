import {sample,array,nat} from 'fast-check';
import {digest} from './browser.mjs';

// A state is a screen or condition the user can check. The graph only lists
// actions legal in that state. Generate before scheduling or splitting a run.
const key=m=>JSON.stringify([m.from,m.action,m.to]);
const pair=(left,right)=>JSON.stringify([key(left),key(right)]);
export function describe(model,custom=false){
  if(!model?.states||typeof model.initial!=='string'||!Object.hasOwn(model.states,model.initial))
    throw Error('The simulation needs an initial state listed in model.states.');
  const legal=new Map(),states=model.states;
  const checks=new Set(['enabled','checked','value','text','hidden','visible','focused','url','hittable','steady','wording']);
  for(const [from,state] of Object.entries(states)){
    if(custom&&(!Array.isArray(state.checks)||!state.checks.length||state.checks.some(i=>!checks.has(i.do))))
      throw Error('Supply one or more expected results in checks for '+from+'.');
    const moves=[];
    for(const [action,m] of Object.entries(state.on??{})){
      if(!action||typeof m.to!=='string'||!Object.hasOwn(states,m.to))throw Error('Unknown destination in '+from+' · '+action);
      if(custom&&(!Array.isArray(m.steps)||!m.steps.length))throw Error('Supply steps for '+from+' · '+action);
      moves.push({from,action,to:m.to});
    }
    legal.set(from,moves);
  }
  if(!legal.get(model.initial).length)throw Error('The initial state needs an outgoing action.');
  const seen=new Set([model.initial]);
  for(const state of seen)for(const m of legal.get(state))seen.add(m.to);
  if(seen.size!==legal.size)throw Error('Unreachable simulation states · '+[...legal.keys()].filter(k=>!seen.has(k)).join(', '));
  const paths=[...legal.values()].flat(),pairs=paths.reduce((n,m)=>n+legal.get(m.to).length,0);
  return {legal,meta:{version:digest(model),initial:model.initial,actions:paths.length,pairs}};
}

// Prefer unused transitions and pairs of consecutive transitions. Randomness
// only breaks ties. Reusing a seed gives the same paths for every worker count.
export function simulate(model,seed,steps,count,custom=false){
  const {legal,meta}=describe(model,custom),visits=new Map(),pairs=new Map(),used=new Set();
  const random=sample(array(nat(),{minLength:steps,maxLength:steps}),{numRuns:count,seed});
  const add=(map,k)=>map.set(k,(map.get(k)||0)+1);
  return random.map((values,index)=>{
    const moves=[];
    let state=model.initial;
    for(const value of values){
      const legalMoves=legal.get(state);
      if(!legalMoves.length)break;
      const last=moves.at(-1);
      const score=m=>{
        const seen=visits.get(key(m))??0,adjacent=last?(pairs.get(pair(last,m))??0):0;
        return [Number(seen>0),adjacent,seen];
      };
      const options=legalMoves.map(m=>({m,score:score(m)}));
      const order=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];
      options.sort((a,b)=>order(a.score,b.score));
      const best=options.filter(o=>order(o.score,options[0].score)===0);
      const choice=best[value%best.length].m;
      if(last)add(pairs,pair(last,choice));
      add(visits,key(choice));
      moves.push(choice);
      state=choice.to;
    }
    const path=digest(moves),repeat=used.has(path);
    used.add(path);
    return {scenario:'@simulation',title:model.title||'Follow a sequence of user actions',seed:seed+index,
      model:meta,moves,pathId:path,repeatPath:repeat};
  });
}

export async function walk(t,model,driver){
  const {job,result}=t;
  if(job.model.version!==digest(model))throw Error('The saved simulation uses a different model. Load the matching product profile.');
  const progress=result.simulation={verified:0};
  await driver.start();
  await t.step('Check the starting state · '+model.initial,()=>driver.check(model.initial));
  let state=model.initial;
  for(const [index,m] of job.moves.entries()){
    if(m.from!==state||model.states[state].on[m.action]?.to!==m.to)throw Error('Action no longer available · '+m.action);
    await t.step(m.action+' → '+m.to,async()=>{
      await driver.act(m,index);
      await driver.check(m.to);
    });
    state=m.to;progress.verified++;
  }
  await driver.finish?.();
}

export function simulationStats(data){
  const groups=new Map();
  for(const row of data.rows){
    if(row.suite!=='simulate')continue;
    const {product,browser,device,model,moves}=row;
    const k=JSON.stringify([product,browser,device,model.version]);
    if(!groups.has(k))groups.set(k,{product,browser,device,model,paths:new Set(),sessions:0,attempts:0,verified:0,edges:new Map(),pairs:new Set()});
    const g=groups.get(k);
    g.sessions++;g.paths.add(row.pathId);
    g.attempts+=moves.length;
    const n=row.simulation?.verified??0;
    g.verified+=n;
    for(let i=0;i<n;i++){
      const m=moves[i],id=key(m);
      if(!g.edges.has(id))g.edges.set(id,{...m,verified:0,example:row.id});
      g.edges.get(id).verified++;
      if(i)g.pairs.add(pair(moves[i-1],m));
    }
  }
  return [...groups.values()].map(g=>({...g,paths:g.paths.size,pairs:g.pairs.size,edges:[...g.edges.values()]}));
}
