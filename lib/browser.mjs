import {mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {expect} from '@playwright/test';
import {AxeBuilder} from '@axe-core/playwright';

export const sizes={desktop:{width:1440,height:900},phone:{width:390,height:844},small:{width:320,height:700},tablet:{width:768,height:1024}};
export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,12);
export function write(file,data){
  const tmp=file+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{mode:0o600});
  renameSync(tmp,file);
}
export const clean=s=>String(s).replace(/\x1B\[[0-9;]*m/g,'').replace(/https?:\/\/127\.0\.0\.1:\d+/g,'').slice(0,1900);
export async function pool(list,n,work){
  const results=Array(list.length);
  let next=0;
  await Promise.all(Array.from({length:Math.min(n,list.length)},async()=>{
    while(next<list.length) {const k=next++;results[k]=await work(list[k],k)}
  }));
  return results;
}

function vitals(){
  const m=window.__labVitals={};
  for(const type of ['largest-contentful-paint','layout-shift','longtask']){
    if(!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    if(type==='layout-shift')m.shifts=0;
    if(type==='longtask')m.longTasks=0;
    new PerformanceObserver(batch=>{
      for(const e of batch.getEntries()){
        if(type==='largest-contentful-paint')m.lcpMs=Math.round(e.startTime);
        if(type==='layout-shift'&&!e.hadRecentInput)m.shifts+=e.value;
        if(type==='longtask')m.longTasks++;
      }
    }).observe({type,buffered:true});
  }
}
async function readTiming(page){
  return page.evaluate(()=>{
    const nav=performance.getEntriesByType('navigation')[0];
    const fcp=performance.getEntriesByName('first-contentful-paint')[0];
    return {ttfbMs:Math.round(nav.responseStart),domMs:Math.round(nav.domContentLoadedEventEnd),
      loadMs:Math.round(nav.loadEventEnd)||null,fcpMs:fcp?Math.round(fcp.startTime):null,...window.__labVitals};
  });
}
export async function inspectAccessibility(page){
  const {violations,incomplete,passes}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
  return {passes:passes.length,incomplete:incomplete.length,violations:violations.map(v=>({
    id:v.id,impact:v.impact,description:v.help,url:v.helpUrl,affected:v.nodes.length,
    examples:v.nodes.slice(0,5).map(e=>({selector:e.target.join(' '),detail:e.failureSummary?.slice(0,440)}))
  }))};
}

export async function runCase(browser,site,job,out,execute,{trace=true,retainAll=false,shots=false,attempt=1,timeout=12000}={}){
  const dir=join(out,job.id+'-'+attempt);
  const result={...job,attempt,version:browser.version(),status:'pass',steps:[],metrics:{},issues:[],notes:[],network:{requests:0,failed:[],external:[],unmodeled:[]},artifacts:[]};
  const {steps,issues,network,metrics}=result;
  const root=new URL(site.base).origin;
  const start=performance.now();
  const location=()=>Math.round(performance.now()-start);
  const context=await browser.newContext({
    viewport:sizes[job.device],hasTouch:job.device!=='desktop',
    ...(job.browser!=='firefox'?{isMobile:job.device!=='desktop'}:{}),
    locale:'en-US',timezoneId:site.timezone??'UTC',serviceWorkers:'block',reducedMotion:'reduce',
    colorScheme:'dark',acceptDownloads:false,baseURL:site.base,
    ...(site.storageState ? {storageState:site.storageState}:{})
  });
  context.setDefaultTimeout(timeout);
  context.setDefaultNavigationTimeout(Math.max(timeout,18000));
  const expectNow=expect.configure({timeout});
  const ignore=new Set();
  const references=[];
  const add=(type,detail)=>{if(!issues.some(x=>x.type===type&&x.detail===detail))issues.push({type,detail,step:steps.at(-1)?.label,atMs:location()})};
  const capture=async(name)=>{
    mkdirSync(dir,{recursive:true});
    await page.screenshot({path:join(dir,name+'.png'),animations:'disabled',timeout:4500});
    result.artifacts.push(job.id+'-'+attempt+'/'+name+'.png');
  };
  let leave=false;
  function track(p){
    p.on('pageerror',e=>add('JavaScript',clean(e.stack??e.message)));
    p.on('crash',()=>add('Crash','Page crashed'));
    p.on('console',m=>{
      if(m.type()==='error'&&!/Failed to load resource|net::ERR_|^Load failed/.test(m.text())) {
        const where=m.location();
        const note={type:'console',detail:clean(m.text()).slice(0,360),
          atMs:location(),step:steps.at(-1)?.label,
          source:where.url?clean(where.url.split(/[?#]/)[0])+':'+(where.lineNumber+1):undefined};
        result.notes.push(note);
        // Firefox can report only a JSHandle. Retain the diagnostic fields while
        // its execution context is still present, excluding arbitrary payloads.
        if(/JSHandle@|\[object Object\]|^Object\b/.test(note.detail)){
          const inspect=m.args().slice(0,4).map(handle=>handle.evaluate(value=>{
            if(!value||typeof value!=='object')return '';
            const names=['name','message','code','status','error','reason','description'];
            const fields=names.map(k=>[k,value[k]]).filter(([,v])=>['string','number','boolean'].includes(typeof v));
            if(fields.length)return JSON.stringify(Object.fromEntries(fields)).slice(0,320);
            return 'Object fields · '+Object.keys(value).slice(0,8).join(', ');
          }).catch(()=>''));
          references.push(Promise.all(inspect).then(fields=>{
            const text=fields.filter(Boolean).join(' ');
            if(text)note.detail=clean(text).slice(0,360);
          }));
        }
      }
    });
    p.on('dialog',d=>{result.notes.push({type:'dialog',detail:d.type()});void (d.type()==='beforeunload'&&leave ? d.accept() : d.dismiss()).catch(()=>{})});
  }
  context.on('page',track);
  await context.addInitScript(vitals);
  const origins=new Set([root,...(site.origins??[])]);
  await context.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(origins.has(url.origin)) return r.continue();
    network.external.push(url.origin);return r.abort();
  });
  await context.routeWebSocket(/.*/,ws=>{
    const url=new URL(ws.url().replace(/^ws/,'http'));
    if(origins.has(url.origin)) ws.connectToServer();
    else {network.external.push(url.origin);void ws.close()}
  });
  context.on('request',r=>{
    network.requests++;
    if(!site.meta?.simulatedReads)return;
    const path=new URL(r.url()).pathname;
    if(site.meta.simulatedReads.some(e=>e.path===path)&&!network.simulated?.includes(path))(network.simulated??=[]).push(path);
  });
  const slow=[];
  context.on('requestfinished',req=>{
    if(!['document','script','fetch','xhr'].includes(req.resourceType()))return;
    const url=new URL(req.url());
    if(!origins.has(url.origin))return;
    const ms=Math.round(req.timing().responseEnd);
    if(ms<1||!Number.isFinite(ms))return;
    slow.push({path:url.pathname,method:req.method(),ms});
    slow.sort((a,b)=>b.ms-a.ms);
    if(slow.length>5)slow.pop();
  });
  context.on('requestfailed',req=>{
    const url=new URL(req.url());
    const error=req.failure()?.errorText||'failed';
    if(origins.has(url.origin) && !/abort|cancel|binding_aborted|interrupted|NS_ERROR_NET_RESET/i.test(error))
      network.failed.push({path:url.pathname,error});
  });
  context.on('response',res=>{
    if(res.status()<400)return;
    const path=new URL(res.url()).pathname;
    if(ignore.has(res.request())) return;
    const detail=res.status()+' '+path;
    add('HTTP',detail);
  });
  const page=await context.newPage();
  const step=async(label,fn)=>{
    const row={label,atMs:location()};steps.push(row);
    try {return await fn()}catch(e){row.failed=true;throw e}finally{row.ms=location()-row.atMs}
  };
  const go=async(path,ready)=>{
    const pathUrl=new URL(path,site.base);
    if(pathUrl.origin!==root)throw Error('Start path is outside this test target');
    await step('Open '+path+' and wait for the first usable control',async()=>{
      const now=performance.now();
      const res=await page.goto(pathUrl.href,{waitUntil:'domcontentloaded'});
      if(!res?.ok())throw Error('Navigation returned '+res?.status());
      await ready(page);
      metrics.readyMs=Math.round(performance.now()-now);
      Object.assign(metrics,await readTiming(page));
      if(job.budgetMs && metrics.readyMs>job.budgetMs)add('Speed','Ready in '+metrics.readyMs+' ms, budget '+job.budgetMs+' ms');
    });
  };
  const reload=async()=>{
    leave=true;
    try {await page.reload({waitUntil:'domcontentloaded'})} finally {leave=false}
  };
  const tools={reload,job,page,context,site,step,go,expect:expectNow,result,add,ignore,
    shot:async(name,force=false)=>{if(force||shots)await capture(name)}};
  try{
    if(trace)await context.tracing.start({screenshots:true,snapshots:true,sources:false});
    await execute(tools);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const layout=await page.evaluate(()=>({overflow:Math.max(0,document.documentElement.scrollWidth-(document.documentElement.clientWidth||innerWidth)),
      viewport:document.documentElement.clientWidth,inner:innerWidth,
      empty:!document.body.innerText.trim()&&!document.querySelector('canvas,video,img,svg,iframe')}));
    metrics.overflowPx=layout.overflow;metrics.layoutViewportPx=layout.viewport;metrics.innerWidthPx=layout.inner;
    if(layout.overflow>2)add('Layout','Page scrolls horizontally by '+layout.overflow+' px');
    if(layout.empty)add('Blank','No visible content after the journey');
    if(shots&&!result.artifacts.some(file=>file.endsWith('.png')))await capture('end');
  }catch(e){
    add(e.labType??'Outcome',clean(e.message??e));
  }finally{
    result.path=page.url().replace(root,'').split('?')[0].split('#')[0];
    await Promise.allSettled(references);
    if(network.failed.length)result.notes.push({type:'transport',detail:JSON.stringify(network.failed.slice(0,6))});
    if(issues.length||network.unmodeled.length||network.external.length){
      result.status=issues.length?'fail':'incomplete';
      await capture('failure').catch(()=>{});
    }
    if(trace){
      const keep=retainAll||result.status!=='pass';
      if(keep)mkdirSync(dir,{recursive:true});
      await context.tracing.stop(keep?{path:join(dir,'trace.zip')}:{}).then(()=>{
        if(keep)result.artifacts.push(job.id+'-'+attempt+'/trace.zip')
      }).catch(e=>result.notes.push({type:'trace',detail:clean(e.message)}));
    }
    await context.close().catch(()=>{});
    network.longest=slow;
    if(issues.length)result.status='fail';
    else if(network.unmodeled.length||network.external.length)result.status='incomplete';
    result.durationMs=location();
  }
  return result;
}
