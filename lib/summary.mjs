export const display=(product,data)=>data?.sites[product]?.product??product;
export const hard=['fail','unstable','incomplete'];
export const priority=['fail','unstable','incomplete','review','pass'];
export const count=(list,where)=>list.filter(where).length;
export const pctl=(values,fraction)=>{
  const v=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return v.length?v[Math.max(0,Math.ceil(v.length*fraction)-1)]:null;
};
export function overview(data){
  const rows=data.rows,loads=data.load||[];
  const counts=Object.fromEntries(priority.map(k=>[k,count(rows,r=>r.status===k)]));
  const problems=hard.reduce((s,k)=>s+counts[k],0)+count(loads,l=>l.status!=='pass');
  const requests=loads.reduce((s,l)=>s+l.requests,0);
  const complete=!!data.completed;
  return {counts,requests,problems,complete,verdict:!complete?'Partial run':problems?'Follow-up needed':counts.review?'Review findings':rows.some(r=>r.notes?.some(n=>n.type==='state'))?'Passed with notes':'Checks passed'};
}

export function timing(data) {
  const groups=new Map();
  for(const r of data.rows){
    const key=[r.target,r.browser,r.device].join('-');
    if(!groups.has(key))groups.set(key,{target:r.target,browser:r.browser,device:r.device,rows:[]});
    groups.get(key).rows.push(r);
  }
  return [...groups.values()].map(({rows,...group})=>{
    const visits=rows.map(r=>{
      const first=r.performance?.phases?.find(phase=>phase.kind==='screen'&&phase.index===1);
      if(!first)return r.metrics??{};
      return first.status==='pass'?{...first,readyMs:first.ms}:{};
    });
    const val=(name,f)=>pctl(visits.map(r=>r[name]),f);
    const n=count(visits,r=>Number.isFinite(r.readyMs));
    return {...group,n,missing:rows.length-n,ttfb:val('ttfbMs',0.5),fcp:val('fcpMs',0.5),
      p50:val('readyMs',0.5),p95:val('readyMs',0.95),max:val('readyMs',1)};
  });
}

export function coverage(data){
  return (data.coverage||[]).map(c=>{
    const rows=data.rows.filter(r=>r.suite==='explore'&&['product','browser','device','start'].every(k=>r[k]===c[k]));
    const completed=rows.filter(r=>r.actions.length&&r.actions.length===(r.transitions?.length??(r.transition?1:0)));
    const exercised=new Set(completed.flatMap(r=>(r.transitions??[r.transition]).map(t=>t.from+'/'+t.control)));
    const previous=new Set(c.previous??[]);
    const priorKeys=new Set([...previous].map(k=>k.split('/').at(-1)));
    const inspected=new Set(rows.filter(r=>r.actions.length).map(r=>r.source+'/'+r.actions.at(-1).key));
    const completedTargets=completed.filter(r=>r.source===r.transition.from);
    const actions={
      prior:previous.size,selected:inspected.size,
      untried:[...inspected].filter(k=>!previous.has(k)).length,
      matched:completedTargets.length,
      newKeys:new Set(completedTargets.map(r=>r.transition.control).filter(key=>!priorKeys.has(key))).size,
    };
    const items=c.states.flatMap(s=>s.items.map(item=>{
      const id=s.id+'/'+item.key;
      return {state:s.id,heading:s.heading,via:s.via,root:s.via.length===0,item,
        tested:exercised.has(id),planned:inspected.has(id)};
    }));
    const totals=list=>({seen:list.length,eligible:count(list,e=>!e.item.skip),attempted:count(list,e=>e.planned),
      exercised:count(list,e=>e.tested),skipped:count(list,e=>!!e.item.skip)});
    return {product:c.product,browser:c.browser,device:c.device,start:c.start,stateCount:c.states.length,actions,
      maxDepth:Math.max(0,...completed.map(r=>r.actions.length)),
      roots:totals(items.filter(e=>e.root)),total:totals(items),items,
      drift:count(completed,r=>r.source!==r.transition.from),
      incomplete:count(rows,r=>r.status==='incomplete')};
  });
}

export function signals(r) {
  const list=[];
  for(const issue of r.issues){
    const label=issue.type==='HTTP'?issue.detail:issue.step||issue.type;
    list.push({type:issue.type,title:label,detail:issue.detail});
  }
  if(r.network?.unmodeled?.length)list.push({type:'Fixture',title:'Missing application request',detail:[...new Set(r.network.unmodeled)].join(', ')});
  if(r.network?.external?.length)list.push({type:'Fixture',title:'Outside this build',detail:[...new Set(r.network.external)].join(', ')});
  for(const v of r.audit?.violations??[])list.push({type:'Accessibility',title:v.id,detail:v.description,rule:v});
  for(const note of r.notes??[])if(['transport','clip','spill','drift','focus','dialog-hidden','tab','notice','console','state','trace','exploration','visual-review'].includes(note.type))
    list.push({type:note.type,title:note.type==='state'?'Confirm expected behavior':note.type,detail:note.detail});
  if(r.noEffect)list.push({type:'Review',title:'No change observed',detail:'Check the action “'+r.actions.at(-1).label+'”. The sampled text, controls and request count did not change. Check prerequisites, selection or animation.'});
  if(!list.length&&r.status!=='pass')list.push({type:'Review',title:r.title,detail:'Review the step log.'});
  return list;
}

export function groupSignals(data){
  const groups=new Map();
  for(const row of data.rows)for(const issue of signals(row)){
    const key=[row.target,issue.type,issue.title,issue.type==='Accessibility'?'':row.scenario,
      ['Review','Fixture','Recovery','console','transport','clip','spill','notice'].includes(issue.type)?issue.detail:''].join('|');
    if(!groups.has(key))groups.set(key,{...issue,target:row.target,rows:[]});
    const group=groups.get(key);
    if(!group.rows.includes(row))group.rows.push(row);
  }
  return [...groups.values()].map(g=>{
    g.rows.sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status));
    return {...g,status:g.rows[0].status==='pass'?'review':g.rows[0].status};
  }).sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status)||b.rows.length-a.rows.length);
}
