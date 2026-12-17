// Monotonic per-run / per-visit intervals. Intervals can nest and overlap.
// They are never summed to estimate the wall clock. Use static names, separate from page content.
const identifier=(value,fallback)=>typeof value==='string'&&/^[a-z][a-z0-9._-]{0,63}$/i.test(value)?value:fallback;
export function timeline(target,origin=performance.now(),now=()=>performance.now()){
  const report=target.performance??={version:1,phases:[]};
  const record=(kind,name,began,status,meta,end)=>{
    const phase={kind:identifier(kind,'other'),name:identifier(name,'unnamed'),atMs:Math.max(0,Math.round(began-origin)),ms:Math.max(0,Math.round(end-began)),status};
    for(const [key,value] of Object.entries(meta??{})){
      if(!Object.hasOwn(phase,key)&&/^[a-zA-Z][a-zA-Z0-9]*$/.test(key)&&Number.isFinite(value))phase[key]=value;
    }
    report.phases.push(phase);
    return phase;
  };
  const add=(kind,name,startMs,status='pass',meta={})=>record(kind,name,startMs,status,meta,now());
  const measure=async(kind,name,fn,meta={})=>{
    const start=now();
    let status='fail';
    try{
      const result=await fn();
      status='pass';
      return result;
    }finally{add(kind,name,start,status,meta)}
  };
  return {add,measure};
}

// Wait for every startup (or worker) that has already begun before teardown.
// A rejection from one branch must not leave another starting a process later.
export async function settle(tasks){
  const done=await Promise.allSettled(tasks);
  const errors=done.filter(item=>item.status==='rejected').map(item=>item.reason);
  if(errors.length===1)throw errors[0];
  if(errors.length)throw new AggregateError(errors,'Multiple User Lab tasks failed. '+String(errors[0]?.message??''));
  return done.map(item=>item.value);
}
