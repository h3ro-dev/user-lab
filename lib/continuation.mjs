// The previous screen map guides selection. Never import its pass/fail rows,
// timings, old screenshots or coverage credit into the new browser sample.
import {basename} from 'node:path';

export const sameScope=(a,b)=>['product','device','browser','start'].every(k=>a[k]===b[k]);
export function continueFrom(data,folder,opts,selected={}){
  const includes=(kind,value)=>!selected[kind]||selected[kind].split(',').includes(value);
  const scopes=(data.coverage??[]).filter(c=>includes('product',c.product)&&includes('devices',c.device)
    &&includes('browsers',c.browser)&&includes('starts',c.start));
  if(!scopes.length)throw Error('No matching map. Choose a run from the exploration suite.');
  const depth=selected.depth?opts.depth:(data.options.depth||1)+1;
  const history=[],lanes=[];
  const [part,parts]=(opts.shard||'1/1').split('/').map(Number);
  if(!/^\d+\/\d+$/.test(opts.shard||'1/1')||part>parts||part<1)throw Error('Use --shard 1/3, 2/3, etc.');
  for(const [index,scope] of scopes.entries()){
    if(index%parts!==part-1)continue;
    const {states,previous,...lane}=scope;
    const previousPaths=new Set(previous??[]),recipes=new Map();
    for(const r of data.rows){
      if(r.suite!=='explore'||!sameScope(r,scope))continue;
      if(r.stateId&&!recipes.has(r.stateId))recipes.set(r.stateId,r.actions);
      if(r.source&&r.actions.length)previousPaths.add(r.source+'/'+r.actions.at(-1).key);
    }
    const sources=states.map(state=>{
      const actions=state.recipe??recipes.get(state.id);
      if(!actions)throw Error('Missing action sequence for state '+state.id);
      return {state,actions};
    });
    history.push({sources,previous:[...previousPaths]});
    lanes.push({...lane,seed:Object.hasOwn(selected,'seed')?opts.seed:lane.seed,budgetMs:opts.readyMs||lane.budgetMs||undefined});
  }
  if(!lanes.length)throw Error('This shard contains no starting views.');
  Object.assign(opts,{suite:'explore',depth,seed:lanes[0].seed});
  for(const [flag,key] of [['browsers','browser'],['devices','device']]){
    const values=[...new Set(scopes.map(c=>c[key]))];
    opts[flag]=values.join(',');
  }
  return {lanes,history,jobs:[],load:[],extension:{from:basename(folder),started:data.started,builds:data.sites}};
}
