import {signalConnection,validateConnection} from './connection.mjs';
import {hitTarget,beginAim,checkAim} from './layout.mjs';
import {checkWording,validateWording} from './wording.mjs';
import {textUnderControls} from './text-cover.mjs';
import {firstPress,outcomeInView} from './first-press.mjs';
import {describe} from './simulate.mjs';
import {readJSON} from './serve.mjs';
import {dirname,resolve} from 'node:path';

export const parameterized=flow=>flow.steps?.some(s=>typeof s.value==='string'&&s.value.includes('{{input}}'));
export function sampleValue(flow,input,index){
  if(flow.inputs?.length)return flow.inputs[index%flow.inputs.length];
  return flow.multiline?input:input.replace(/[\r\n]+/g,' ');
}
export function project(file) {
  const cfg=readJSON(file);
  if(!cfg.name || !cfg.ready || (!!cfg.root===!!cfg.base))throw Error('Supply a name, ready locator, and one root or base in '+file);
  for(const key of ['root','storageState'])if(cfg[key])cfg[key]=resolve(dirname(file),cfg[key]);
  if(cfg.base){
    const u=new URL(cfg.base);
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)
      throw Error('Use an origin in base, a start URL in path, and a separate storageState for sessions');
  }
  if(cfg.load){
    if(!cfg.root||!Array.isArray(cfg.load)||cfg.load.length!==2||cfg.load.some(r=>!localPath(r.path)||!r.name||!r.contains))
      throw Error('A local root and two named reads with path and contains are required for load');
  }
  if(cfg.model){
    describe(cfg.model,true);
    for(const [id,state] of Object.entries(cfg.model.states)){
      validateWording(state.checks,id,explicitLocator);
      for(const [name,action] of Object.entries(state.on??{})){
        validateWording(action.steps,id+' / '+name,explicitLocator);
        validateConnection(action.steps,id+' / '+name);
      }
    }
  }
  if (cfg.missions !== undefined) {
    if (!Array.isArray(cfg.missions)) throw Error('Use an array of missions in the profile.');
    const ids = new Set();
    for (const mission of cfg.missions) {
      if (mission === null || typeof mission !== 'object' || !/^[a-z][a-z0-9-]{0,63}$/.test(mission.id ?? '')
          || typeof mission.goal !== 'string' || !mission.goal.trim() || !Array.isArray(mission.expect) || !mission.expect.length
          || ids.has(mission.id)) {
        throw Error('Each mission requires a unique ID, a goal, and at least one browser expectation.');
      }
      ids.add(mission.id);
    }
  }

  for(const [id,flow] of Object.entries(cfg.flows??{})){
    if(!Array.isArray(flow.steps)||!flow.steps.some(s=>['visible','hidden','text','value','url','checked','enabled','focused','hittable','steady','uncoveredText','firstPress','wording'].includes(s.do)))
      throw Error('Flow '+id+' needs an expectation. Add a step to check text, a control, a field value or an address.');
    validateWording(flow.steps,id,explicitLocator);
    validateConnection(flow.steps,id);
    for(const step of flow.steps.filter(s=>s.do==='uncoveredText')){
      if(typeof step.id!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(step.id)||typeof step.selector!=='string'||!step.selector.trim())
        throw Error('An uncoveredText step needs a checkpoint id and a selector in '+id+'.');
    }
    const pressIds=new Set();
    for(const step of flow.steps.filter(s=>s.do==='firstPress')){
      const validId=typeof step.id==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(step.id)&&!pressIds.has(step.id);
      if(!validId||!explicitLocator(step)||!explicitLocator(step.ready))
        throw Error('A firstPress step needs a unique checkpoint id, a target locator and a ready locator in '+id+'.');
      pressIds.add(step.id);
    }
    if(flow.inputs!==undefined&&(!Array.isArray(flow.inputs)||!flow.inputs.length||flow.inputs.some(value=>typeof value!=='string')))
      throw Error('Supply a nonempty list of strings in inputs for '+id+'.');
    const paths=new Set();
    for(const x of flow.interruptions??[]){
      if(!localPath(x.path)||paths.has(x.path)||!Array.isArray(x.statuses)||!x.statuses.length||
         x.statuses.some(n=>!Number.isInteger(n)||n<400||n>599)||
         !Number.isInteger(x.expectedReads)||x.expectedReads<x.statuses.length)
        throw Error('Invalid interruption in '+id+'. Supply a unique local path, HTTP error statuses and expectedReads.');
      paths.add(x.path);
    }
  }
  return cfg;
}
function localPath(url){
  return typeof url==='string'&&url.startsWith('/')&&!url.startsWith('//')&&!url.includes('\\')&&!url.includes('?')&&!url.includes('#');
}
function explicitLocator(value){
  if(typeof value==='string')return !!value.trim();
  return !!value&&!value.auto&&['content','selector','role','label','testId']
    .some(key=>typeof value[key]==='string'&&value[key].trim());
}
function locate(p,s){
  if(typeof s==='string')return p.locator(s);
  if(s.auto)return p.locator('button:visible,a[href]:visible,input:visible,textarea:visible,select:visible,[role=button]:visible,[role=tab]:visible,main:visible,[role=main]:visible').first();
  if(s.content)return p.getByText(s.content,{exact:s.exact!==false});
  if(s.selector)return p.locator(s.selector);
  if(s.role)return p.getByRole(s.role,{name:s.name,exact:s.exact!==false});
  if(s.label)return p.getByLabel(s.label,{exact:true});
  if(s.testId)return p.getByTestId(s.testId);
  throw Error('Specify a role, label, selector or testId');
}
export async function customJourney(t,cfg){
  const {go,job,expect}=t;
  const flow=['learn','program'].includes(job.suite)?{}:cfg.flows?.[job.scenario]??{};
  if(['journeys','variants'].includes(job.suite)&&!flow.steps)throw Error('Recorded flow no longer exists in this app. Check its revision.');
  const faults=flow.interruptions??[];
  const observed=[];
  if(faults.length)t.result.interruptions=observed;
  const origin=new URL(t.site.base).origin;
  for(const x of faults){
    const counter={path:x.path,reads:0,simulated:[]};
    observed.push(counter);
    t.intercept('configured-read',
      (url,request)=>url.origin===origin&&url.pathname===x.path&&request.method()==='GET',
      (request,{forward,fulfill})=>{
        const status=x.statuses[counter.reads++];
        if(!status)return forward();
        counter.simulated.push(status);
        t.ignore.add(request);
        return fulfill({status,headers:x.headers??{},json:x.json??{code:'LAB_INTERRUPTION'}});
      });
  }
  const start=flow.path??cfg.path??'/';
  await go(start,async p=>{await expect(locate(p,flow.ready??cfg.ready)).toBeVisible()});
  await customSteps(t,flow.steps??[],flow.example);
  if(faults.length)await t.step('Check interruption sequence and read counts',async()=>{
    for(const [i,x] of faults.entries()){
      expect(observed[i].simulated).toEqual(x.statuses);
      expect(observed[i].reads).toBe(x.expectedReads);
    }
  });
}
const userActions=new Set(['click','tap','focus','fill','select','press','check','hover','back']);

async function checkUncoveredText(t,s){
  const fail=(message,cause)=>Object.assign(new Error(message,{cause}),{labType:'Text visibility'});
  let probe;
  try{
    const target=t.page.locator(s.selector);
    await t.expect(target).toHaveCount(1);
    probe=await textUnderControls(target);
  }catch(error){
    throw fail('Could not sample text from one matching element.',error);
  }
  const {matched,checked,covered}=probe;
  (t.result.textVisibility??=[]).push({id:s.id,checked,covered});
  if(matched!==1)throw fail('The checkpoint stopped matching one element.');
  if(!checked)throw fail('No rendered text samples were in view.');
  if(covered)throw fail('Another control covered '+covered+' of '+checked+' rendered text samples.');
}

async function checkFirstPress(t,s){
  const touch=t.job.device!=='desktop';
  const record={id:s.id,gesture:touch?'touch':'mouse',landing:'unchecked',ready:'unchecked'};
  (t.result.firstPresses??=[]).push(record);
  const fail=message=>Object.assign(new Error(message),{labType:'First press'});
  let ready;
  let wasVisible;
  try{
    ready=locate(t.page,s.ready);
    wasVisible=await outcomeInView(ready);
  }catch{
    record.ready='unavailable';
    throw fail('Could not resolve the expected visible outcome.');
  }
  if(wasVisible){
    record.ready='already-visible';
    throw fail('The expected outcome was already visible before the press.');
  }
  try{
    record.landing=await t.action('journey.firstPress',()=>firstPress(locate(t.page,s),touch));
  }catch{
    record.landing='unavailable';
    throw fail('Could not dispatch a physical press at the intended control.');
  }
  if(record.landing==='other')throw fail('The first press landed on another element.');
  if(record.landing==='unobserved')throw fail('The browser did not report a trusted pointer press.');
  if(record.landing==='unavailable')throw fail('The center of the intended control was unavailable in the current viewport.');
  try{
    await t.screen('firstPress.ready',async()=>{
      await t.expect(ready).toBeVisible();
      await t.expect(ready).toBeInViewport();
      await t.expect.poll(()=>outcomeInView(ready)).toBe(true);
    });
    record.ready='visible';
  }catch{
    record.ready='missing';
    throw fail('The expected outcome did not become visible after the first press.');
  }
}

export async function customSteps(t,steps,example){
  const {job,page:p,expect}=t;
  for(const raw of steps){
    const s=typeof raw.value==='string'&&raw.value.includes('{{input}}')
      ?{...raw,value:raw.value.replaceAll('{{input}}',()=>job.input??example??'Sample note')}:raw;
    const execute=async()=>{
      const el=()=>locate(p,s);
      switch(s.do){
        case 'connection':await signalConnection(t,s);break;
        case 'wording':await checkWording(t,el(),s);break;
        case 'firstPress':await checkFirstPress(t,s);break;
        case 'click':await el().click();break;
        case 'tap':await (job.device==='desktop'?el().click():el().tap());break;
        case 'focus':await el().focus();break;
        case 'focused':await expect(el()).toBeFocused();break;
        case 'fill':await el().fill(s.value);break;
        case 'select':await el().selectOption(s.value);break;
        case 'press':await el().press(s.key);break;
        case 'check':await el().setChecked(s.value!==false);break;
        case 'hover':await el().hover();break;
        case 'back':await p.goBack({waitUntil:'domcontentloaded'});break;
        case 'reload':await t.reload(s.ready?()=>expect(locate(p,s.ready)).toBeVisible():undefined);break;
        case 'visible':await expect(el()).toBeVisible();break;
        case 'hidden':await expect(el()).toBeHidden();break;
        case 'text':await expect(el()).toHaveText(s.value);break;
        case 'value':await expect(el()).toHaveValue(s.value);break;
        case 'url':await expect(p).toHaveURL(new URL(s.value,t.site.base).href);break;
        case 'track':await beginAim(p,s);break;
        case 'steady':await checkAim(t,s.name||'control');break;
        case 'uncoveredText':await checkUncoveredText(t,s);break;
        case 'hittable':await expect(el()).toBeVisible();expect(await hitTarget(el())).toMatchObject({reached:true});break;
        case 'enabled':await expect(el()).toBeEnabled({enabled:s.value!==false});break;
        case 'checked':await expect(el()).toBeChecked({checked:s.value!==false});break;
        default:throw Error('Unknown action '+s.do);
      }
    };
    const title=s.do==='connection'?'Signal '+(s.online?'online':'offline')+(s.events===2?' twice':'')
      :s.do==='firstPress'?'First press · '+s.id
      :s.do==='wording'?'Check wording · '+s.id
      :s.do==='uncoveredText'?'Check uncovered text · '+s.id
      :s.note??[s.do,s.name??s.label??s.content??s.selector??s.testId].filter(Boolean).join(' ');
    await t.step(title,userActions.has(s.do)?()=>t.action('journey.'+s.do,execute):execute);
  }
}
