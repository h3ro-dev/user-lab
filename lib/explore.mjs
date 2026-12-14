import {digest} from './browser.mjs';
import {textSpills} from './layout.mjs';

const controls='a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=menuitem], [role=link], [role=checkbox], [role=radio], [role=tab], [role=switch], [role=combobox], [contenteditable=true], [tabindex="0"]';

async function settle(page,after=false,changed=false) {
  // Wait for a short gap in DOM changes. Open streams are valid application behavior.
  await page.evaluate(({after,changed})=>new Promise(done=>{
    let gap;
    const stop=()=>{observer.disconnect();clearTimeout(gap);clearTimeout(deadline);done()};
    const reset=()=>{
      clearTimeout(gap);
      gap=setTimeout(()=>{
        const busy=after&&[...document.querySelectorAll('[aria-busy=true],progress:not([value]),[role=status],[aria-live=polite],[aria-live=assertive]')]
          .some(e=>e.offsetWidth&&(e.matches('[aria-busy=true],progress')||/^\s*(?:loading|working|checking|marking|fetching)\b/i.test(e.innerText)));
        if(busy)reset();
        else stop();
      },changed?670:after?205:115);
    };
    const deadline=setTimeout(stop,changed?5800:after?2400:850), observer=new MutationObserver(reset);
    observer.observe(document.body,{subtree:true,childList:true,characterData:true});
    reset();
  }),{after,changed});
}

// Resolve the control and its label in the same DOM snapshot. A global nth()
// can switch targets if an account list hydrates between observation and click.
function readPage({controls,op,version}){
    const elements=Array.from(document.querySelectorAll(controls));
    const space=s=>(s||'').trim().replace(/\s+/g,' ').slice(0,130);
    const counts=new Map(),items=[];
    // A visible modal owns interaction until dismissed. Some apps leave the background
    // attached and painted without marking it inert.
    const dialogs=[...document.querySelectorAll('dialog[open],[aria-modal=true]')].filter(e=>{
      const r=e.getBoundingClientRect(),s=getComputedStyle(e);
      return r.height&&r.width&&r.left<innerWidth&&r.right>0&&r.top<innerHeight&&r.bottom>0
        &&s.visibility==='visible'&&Number(s.opacity)>0&&(e.matches('[aria-modal=true]')||e.matches(':modal'));
    });
    // Some drawers are marked as non-modal but have a sibling dismiss control
    // over the entire viewport. Only the sheet and the dismiss action are usable.
    const sheets=[...document.querySelectorAll('[role=dialog]')].filter(e=>{
      const b=e.previousElementSibling;
      if(!b?.matches('button,[role=button]')||!e.offsetWidth||!e.offsetHeight)return false;
      const r=b.getBoundingClientRect(),s=getComputedStyle(b),card=e.getBoundingClientRect();
      return r.width>=innerWidth*.94&&r.height>=innerHeight*.9&&r.left<=1&&r.top<=1&&
        s.visibility==='visible'&&s.pointerEvents!=='none'&&['fixed','absolute'].includes(s.position)&&
        card.right>0&&card.bottom>0&&card.left<innerWidth&&card.top<innerHeight;
    });
    const modal=dialogs.findLast(e=>e.contains(document.activeElement))??dialogs.at(-1)??sheets.at(-1);
    const dismiss=sheets.includes(modal)?modal.previousElementSibling:null;
    const largeSheet=[...document.querySelectorAll('[role=dialog],aside[aria-label],aside[aria-labelledby],[role=complementary][aria-label]')].findLast(e=>{
      const r=e.getBoundingClientRect(),s=getComputedStyle(e);
      const width=Math.min(innerWidth,r.right)-Math.max(0,r.left);
      const height=Math.min(innerHeight,r.bottom)-Math.max(0,r.top);
      return width>0&&height>0&&width*height>innerWidth*innerHeight*.6&&
        s.visibility==='visible'&&['absolute','fixed'].includes(s.position)&&e.contains(document.elementFromPoint(innerWidth/2,innerHeight/2));
    });
    const sheetCovers=(e,r)=>{
      if(!largeSheet||e===dismiss||largeSheet.contains(e)||e.contains(largeSheet))return false;
      const x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
      return !e.contains(document.elementFromPoint(x,y));
    };
    const popups=[...document.querySelectorAll('[aria-expanded=true][aria-controls]')]
      .map(e=>document.getElementById(e.getAttribute('aria-controls'))).filter(e=>e&&e.offsetWidth);
    const covered=(e,r)=>{
      if(!popups.length)return false;
      const x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
      const top=document.elementFromPoint(x,y);
      // Embedded side panels may cover the rest of their container with
      // an aria-hidden scrim, leaving the rest of the page available.
      return top&&!e.contains(top)&&popups.some(p=>{
        if(p.contains(e))return false;
        if(p.contains(top))return true;
        if(top!==p.nextElementSibling&&top!==p.previousElementSibling)return false;
        const style=getComputedStyle(top),r=top.getBoundingClientRect(),a=p.getBoundingClientRect();
        return top.matches('[aria-hidden=true]')&&['absolute','fixed'].includes(style.position)&&
          r.left<=a.left+1&&r.top<=a.top+1&&r.right>=a.right-1&&r.bottom>=a.bottom-1;
      });
    };
    const reachable=(el,rect)=>{
      const checkX=rect.right<=0||rect.left>=innerWidth;
      const checkY=rect.bottom<=0||rect.top>=innerHeight;
      if(!checkX&&!checkY)return true;
      let horizontal=!checkX,vertical=!checkY;
      for(let a=el.parentElement;a;a=a.parentElement){
        const css=getComputedStyle(a),r=a.getBoundingClientRect();
        if(!horizontal&&a.scrollWidth>a.clientWidth&&/auto|scroll/.test(css.overflowX)&&r.right>0&&r.left<innerWidth)horizontal=true;
        if(!vertical&&a.scrollHeight>a.clientHeight&&/auto|scroll/.test(css.overflowY)&&r.bottom>0&&r.top<innerHeight)vertical=true;
        if(css.position==='fixed')return horizontal&&vertical;
      }
      if(!vertical&&rect.top+scrollY>=0&&document.scrollingElement.scrollHeight>innerHeight&&
        !['clip','hidden'].includes(getComputedStyle(document.documentElement).overflowY))vertical=true;
      return horizontal&&vertical;
    };
    for(const [index,e] of elements.entries()){
      const rect=e.getBoundingClientRect();
      if(!rect.width||!rect.height||e.closest('[hidden],[inert]')||getComputedStyle(e).visibility==='hidden')continue;
      if(e.checkVisibility && !e.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
      const tag=e.localName;
      const role=e.getAttribute('role')??(tag==='input'?e.type:tag);
      const referenced=e.getAttribute('aria-labelledby')?.split(/\s+/).map(id=>document.getElementById(id)?.innerText).join(' ');
      const label=space(referenced||e.ariaLabel||e.getAttribute('aria-label')||e.labels?.[0]?.innerText||
        e.getAttribute('title')||e.placeholder||(tag==='select'?null:e.innerText)||e.getAttribute('data-testid')||
        e.name||e.querySelector('img')?.alt||e.id)||'unnamed';
      const kind=/^skip to (?:main )?content$/i.test(label)?'keyboard':
        role==='separator'||e.getAttribute('aria-roledescription')==='carousel'?'arrow':
        tag==='span'&&role==='span'&&e.tabIndex===0?'focus':tag==='select'?'select':tag==='textarea'||e.isContentEditable||(tag==='input'&&['text','email','search','number','tel','url','date','time','datetime-local','month','week'].includes(e.type))?'fill':'click';
      const key=JSON.stringify([role,label,kind]),ordinal=counts.get(key)??0;
      counts.set(key,ordinal+1);
      let skip='';
      if(modal&&!modal.contains(e)&&dismiss!==e)skip='behind modal';
      else if(!['keyboard','focus'].includes(kind)&&!reachable(e,rect))skip='off canvas';
      else if(!['keyboard','focus'].includes(kind)&&sheetCovers(e,rect))skip='behind drawer';
      else if(!['keyboard','focus'].includes(kind)&&covered(e,rect))skip='behind popup';
      else if(e.matches(':disabled,[aria-disabled=true]')||e.readOnly)skip='disabled';
      else if(tag==='input'&&['file','password'].includes(e.type))skip='needs input';
      else if(tag==='a'&&(e.download||e.hasAttribute('download')))skip='download';
      else if(tag==='a'&&e.origin!==location.origin)skip='outside build';
      else if(tag==='select' && !Array.from(e.options).some(o=>!o.disabled&&!o.selected))skip='no other option';
      else if(e.closest('[aria-hidden=true]'))skip='hidden from assistive technology';
      if(op){
        if(!skip&&op.role===role&&op.label===label&&op.kind===kind&&op.ordinal===ordinal)return e;
        continue;
      }
      const active=(tag==='input'&&['checkbox','radio'].includes(e.type)&&e.checked)||e.ariaSelected==='true'||e.getAttribute('aria-current')==='page'||e.ariaPressed==='true';
      const hints={};
      if(version>=5&&kind==='click'&&e.tabIndex===0){
        if(role==='log'||role==='region')hints.probe='reading';
        else if(role==='div'&&!e.hasAttribute('onclick'))hints.probe='keyboard';
      }
      if(version>=5&&kind==='fill'&&tag==='input'&&['date','number','time','month','datetime-local','week'].includes(e.type)){
        // Test candidate values on a detached native control. A prefilled date
        // may equal the usual input or be constrained to a narrow interval.
        const copy=e.cloneNode();
        for(const dir of [-1,1]){
          copy.value=e.value;
          try{if(dir<0)copy.stepDown();else copy.stepUp()}catch{continue}
          if(copy.value&&copy.value!==e.value&&copy.validity.valid){hints.alternate=copy.value;break}
        }
        if(!e.value&&e.min)hints.alternate=e.min;
      }
      items.push({index,role,label,kind,ordinal,skip,active,...hints,state:[e.ariaSelected,e.ariaExpanded,e.ariaPressed,e.checked,
        tag==='select'?e.selectedIndex:kind==='fill'?String(e.value||e.innerText||''):null,e.getAttribute('aria-current'),e.getAttribute('aria-valuenow')]});
    }
    if(op)return null;
    return {items,path:location.pathname,headings:[...document.querySelectorAll('h1,h2,[role=dialog]')].filter(e=>e.offsetWidth)
      .map(e=>space(e.getAttribute('aria-label')||e.innerText)).slice(0,8),
      live:[...document.querySelectorAll('[role=status],[role=alert],[aria-live=polite],[aria-live=assertive]')]
        .filter(e=>e.offsetWidth).map(e=>space(e.innerText)).filter(Boolean).slice(0,12),
      warnings:[...document.querySelectorAll('[role=alert],[role=status],[aria-live=polite],[aria-live=assertive]')]
        .filter(e=>e.offsetWidth>=5&&e.offsetHeight>=5&&getComputedStyle(e).visibility==='visible')
        .map(e=>space(e.innerText)).filter(s=>/\b((?:could(?: not|n[’']t)|failed to|unable to) (?:load|read|save|open|connect|fetch|retrieve|be (?:read|saved|loaded|opened|updated|retrieved))|did(?: not|n[’']t) (?:load|save)|something went wrong|is unavailable|try again later|unexpected error)\b/i.test(s)).slice(0,8),
      hash:location.hash,
      expanded:[...document.querySelectorAll('details')].filter(e=>e.offsetWidth).map(e=>e.open),
      body:document.body.innerText.slice(0,20000),
      hiddenDialogs:[...document.querySelectorAll('[role=dialog]')].filter(e=>!e.offsetWidth&&e.getAttribute('aria-hidden')!=='true'&&!e.hidden)
        .map(e=>space(e.getAttribute('aria-label')||e.getAttribute('aria-labelledby')||e.id)).filter(Boolean)};
}
export async function inventory(page,version=5) {
  const snap=await page.evaluate(readPage,{controls,version});
  const items=snap.items.map(({state,...i})=>({...i,key:digest([i.role,i.label,i.kind,i.ordinal])}));
  const signature=items.map((a,i)=>[a.key,a.skip,snap.items[i].state]);
  // Keep raw live text for effects and normalize clock values only for path
  // planning. Legacy replays retain the planning keys their runs stored.
  const live=snap.live.map(t=>t.replace(/\b\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g,'<timestamp>'));
  const id=digest(version===1?[snap.path,snap.headings,snap.live,signature]:
    version<4?[snap.path,snap.hash,snap.headings,live,signature]:
    [snap.path,snap.hash,snap.headings,live.map(t=>t.replace(/\b\d{1,2}:\d\d(?::\d\d)?\s?[ap]m\b/gi,'<time>')),signature,snap.expanded]);
  return {id,path:snap.path,heading:snap.headings[0]||snap.path,items,
    ...(snap.warnings.length?{warnings:[...new Set(snap.warnings)]}:{}),
    ...(snap.hiddenDialogs.length?{hiddenDialogs:snap.hiddenDialogs}:{}),
    effect:digest([id,snap.live,snap.body,snap.expanded])};
}

// Backdrops occupy a viewport. Their center often lies underneath a sheet.
// Choose an exposed point on a large surface and let Playwright verify the hit.
export async function exposedPoint(el){
  return el.evaluate(e=>{
    const r=e.getBoundingClientRect(),x0=Math.max(0,r.left),y0=Math.max(0,r.top);
    const w=Math.min(innerWidth,r.right)-x0,h=Math.min(innerHeight,r.bottom)-y0;
    if(w<=0||h<=0||w*h<innerWidth*innerHeight*.45)return null;
    const hit=(x,y)=>e.contains(document.elementFromPoint(x,y));
    if(hit(x0+w/2,y0+h/2))return null;
    for(const v of [.2,.8,.5,.08,.92,.03,.97])for(const u of [.5,.2,.8,.08,.92,.03,.97]){
      const x=x0+w*u,y=y0+h*v;
      if(hit(x,y)&&hit(x-3,y)&&hit(x+3,y)&&hit(x,y-3)&&hit(x,y+3))
        return {x:Math.round(x-r.left-e.clientLeft),y:Math.round(y-r.top-e.clientTop)};
    }
    return null;
  });
}

async function apply(page,op,device) {
  let el;
  const find=async()=>{
    const handle=await page.evaluateHandle(readPage,{controls,op});
    el=handle.asElement();
    if(!el)await handle.dispose();
    return !!el;
  };
  const limit=performance.now()+1800;
  while(!await find()){
    if(performance.now()>=limit){
      const err=Error('Control is no longer offered in this state: '+op.label);
      err.labType='Replay drift';throw err;
    }
    await settle(page);
  }
  try{
    return await activate(page,el,op,device);
  }finally{await el.dispose().catch(()=>{})}
}

async function readWithKeyboard(page,el,probe){
  // Simulate returning with Tab to make focus-visible styles and tooltips observable.
  await el.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const before=await el.evaluate(e=>({focused:document.activeElement===e,x:e.scrollLeft,y:e.scrollTop,
    width:e.scrollWidth-e.clientWidth,height:e.scrollHeight-e.clientHeight}));
  if(!before.focused)return {focused:false,probe};
  const outcome={focused:true,probe};
  if(probe==='reading'&&(before.width>2||before.height>2)){
    const key=before.height>2?(before.y>2?'ArrowUp':'ArrowDown'):(before.x>2?'ArrowLeft':'ArrowRight');
    await page.keyboard.press(key);
    const end=performance.now()+600;
    do{
      outcome.scrolled=await el.evaluate((e,b)=>e.scrollLeft!==b.x||e.scrollTop!==b.y,before);
      if(outcome.scrolled)break;
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>done())));
    }while(performance.now()<end);
    outcome.key=key;
  }
  return outcome;
}

// Start at the trusted click. Playwright may have scrolled to reach the
// control and the browser may have already focused it on pointer down.
// Neither alone is evidence that the application responded.
function watchGesture(el){
  let focus;
  const positions=[];
  el.addEventListener('click',event=>{
    if(!event.isTrusted)return;
    focus=document.activeElement;
    for(let n=el.parentElement;n;n=n.parentElement)positions.push([n,n.scrollTop,n.scrollLeft]);
  },{capture:true,once:true});
  return ()=>{
    const now=document.activeElement;
    const moved=focus&&now&&now!==focus&&now!==document.body&&now!==document.documentElement&&!el.contains(now);
    const distance=Math.round(Math.max(0,...positions.map(([n,y,x])=>n.isConnected?Math.hypot(n.scrollTop-y,n.scrollLeft-x):0)));
    return {...(moved?{movedFocus:now.getAttribute('role')||now.localName}:{}),...(distance>2?{scrolledPx:distance}:{})};
  };
}

async function activate(page,el,op,device){
  const options={timeout:3000};
  // Keyboard-only controls can live inside a visually clipped parent until focus.
  if(op.kind==='click'&&await el.evaluate(e=>{
    if(e.tabIndex<0)return false;
    for(let n=e;n;n=n.parentElement){
      const s=getComputedStyle(n);
      if(s.clip==='rect(0px, 0px, 0px, 0px)'||s.clipPath==='inset(50%)')return true;
    }
    return false;
  })){
    await el.focus();
    await el.press('Enter',options);
    return {via:'keyboard'};
  }
  if(op.probe==='reading')return {via:'keyboard',...await readWithKeyboard(page,el,op.probe)};
  if(op.kind==='keyboard'){
    await el.focus(options);
    await el.press('Enter',options);
  }else if(op.kind==='focus'){
    // Keyboard navigation is observable in UIs that distinguish hover, Tab and pointer focus.
    for(let i=0;i<180;i++){
      await page.keyboard.press('Tab');
      if(await el.evaluate(e=>document.activeElement===e))return;
    }
    throw Error('Could not reach '+op.label+' with Tab');
  }else if(op.kind==='arrow'){
    await el.focus(options);
    await el.press('ArrowRight',options);
  }else if(op.kind==='select'){
    const next=await el.evaluate(e=>Array.from(e.options).findIndex(o=>!o.disabled&&!o.selected));
    await el.selectOption({index:next},options);
  }else if(op.kind==='fill'){
    await el.fill(op.value,options);
  }else{
    const position=await exposedPoint(el);
    if(position)options.position=position;
    const gesture=await el.evaluateHandle(watchGesture);
    try{
      if(device!=='desktop')await el.tap(options);
      else await el.click(options);
      if(op.probe==='keyboard'&&await el.evaluate(e=>e.isConnected&&e.tabIndex===0&&document.activeElement===e)){
        return {gesture,via:'click then keyboard',...await readWithKeyboard(page,el,op.probe)};
      }
      return {gesture,...(position?{position}:{})};
    }catch(err){await gesture.dispose().catch(()=>{});throw err}
  }
}
export function actionOf(item,seed){
  const {key,role,label,kind,ordinal}=item;
  const temporal={date:'2026-10-16',time:'10:30','datetime-local':'2026-10-16T10:30',month:'2026-10',week:'2026-W42'};
  const value=Object.hasOwn(temporal,role)?temporal[role]:role==='number'?'2':role==='email'?'test@example.invalid':role==='tel'?'5550100':role==='url'?'https://example.invalid/':'Lab '+seed;
  return {key,role,label,kind,ordinal,...(item.probe?{probe:item.probe}:{}),...(kind==='fill'?{value:item.alternate??value}:{})};
}

export async function explore(t,open,afterAction) {
  await open(t);
  const {job,page,result}=t;
  await settle(page);
  const scan=()=>inventory(page,job.graphVersion??1);
  let state=await scan();
  const notices=async(prev,next)=>{
    const added=(next.warnings??[]).filter(s=>!prev?.warnings?.includes(s));
    for(const detail of added)if(!result.notes.some(n=>n.type==='notice'&&n.detail===detail))
      result.notes.push({type:'notice',detail});
    if(added.length&&t.shot)await t.shot('notice-'+(result.transitions?.length??0),true);
  };
  if(!job.actions.length)await notices(null,state);
  for (const [index,op] of job.actions.entries()) {
    if(job.source&&index===job.actions.length-1&&state.id!==job.source){
      // A lazily populated section can replace links after its parent is ready.
      // Give it a chance to match the recorded state without changing the control.
      const until=performance.now()+2000;
      do{
        await settle(page);
        state=await scan();
      }while(state.id!==job.source && performance.now()<until);
      if(state.id!==job.source)result.notes.push({type:'drift',detail:'The page changed before this interaction. The matching control was still sought by its original key.'});
    }
    const before=state,requests=result.network.requests;
    let method;
    // An upload button can open a system file picker without mutating the DOM.
    let filePicker=false;
    const markPicker=()=>{filePicker=true};
    page.on('filechooser',markPicker);
    try{await t.step((op.probe==='reading'?'focus and read':op.kind)+' '+op.role+' “'+op.label+'”',async()=>{
      method=await apply(page,op,job.device);
      if(afterAction)await afterAction(t,before,op);
      const changed=before.path!==new URL(page.url()).pathname;
      await settle(page,true,changed);
      state=await scan();
      if(method?.gesture&&before.effect===state.effect){
        const visible=await method.gesture.evaluate(read=>read()).catch(()=>({}));
        Object.assign(method,visible);
      }
    })}finally{
      page.off('filechooser',markPicker);
      if(method?.gesture){
        await method.gesture.dispose().catch(()=>{});
        delete method.gesture;
      }
    }
    if(filePicker)method={...method,nativeFilePicker:true};
    result.transition={from:before.id,to:state.id,control:op.key,path:state.path,
      via:op.kind==='click'&&job.device!=='desktop'?'tap':op.kind,...method};
    (result.transitions??=[]).push(result.transition);
    if(index===job.actions.length-1)await notices(before,state);
    const selected=before.items.find(item=>item.key===op.key)?.active;
    const read=method?.probe==='reading'&&method.focused&&method.scrolled!==false;
    result.noEffect=!read&&!filePicker&&!method?.movedFocus&&!method?.scrolledPx&&!['keyboard','focus'].includes(op.kind)&&!selected&&before.effect===state.effect&&result.network.requests===requests;
    for(const label of state.hiddenDialogs??[]){
      if(!before.hiddenDialogs?.includes(label))result.notes.push({type:'dialog-hidden',detail:'“'+op.label+'” added a dialog called “'+label+'” with no displayed area.'});
    }
    if(op.role==='tab'&&op.kind==='click'){
      const mismatch=await selectedTabMismatch(page);
      if(mismatch)result.notes.push({type:'tab',detail:mismatch});
    }
    if(op.kind==='keyboard' && !await page.evaluate(()=>!!document.activeElement?.closest('main,[role=main]')))result.notes.push({type:'focus',detail:'Verify where focus landed after Skip to content.'});
  }
  const spills=await textSpills(page);
  if(spills.length){
    result.spills=spills;
    for(const x of spills)result.notes.push({type:'spill',detail:x.label+' extends '+x.pixels+' px past its '+x.role+'.'});
    if(t.shot)await t.shot('spill',true);
  }
  result.state=state;
}

// Plan in stable waves. Completion order never changes the chosen paths.
export function frontier(seed,depth,previous=[]){
  const prior=new Set(previous);
  const seen=new Map(),queue=[],tried=new Set(previous.map(k=>k.split('/').at(-1))),priority=new WeakMap();
  let cycle=0;
  function observe(row){
    if(!row.state||seen.has(row.state.id))return;
    const {state,actions}=row;
    seen.set(state.id,{...state,via:actions.map(a=>a.label),recipe:actions});
    if(actions.length>=depth)return;
    for(const item of state.items){
      if(item.skip||prior.has(state.id+'/'+item.key))continue;
      const op=actionOf(item,seed);
      const edge={source:state.id,actions:[...actions,op],rank:digest([seed,item.key,state.id])};
      // Once controls have been tried, prefer a different, inactive action
      // over repeating the previous action or clicking a selected tab. A new
      // button can unlock a whole branch before the path budget runs out.
      priority.set(edge,Number(item.active===true)*4+Number(actions.some(a=>a.key===item.key))*2+
        Number(op.kind!=='click'));
      queue.push(edge);
    }
  }
  function take(n) {
    const batch=[];
    for(let i=0;i<n&&queue.length;i++){
      // Complete starting controls first, then rotate between available
      // depths. A large second screen must not starve all deeper paths.
      const levels=[...new Set(queue.map(e=>e.actions.length))].sort((a,b)=>a-b);
      const level=levels[0]===1?1:levels[cycle++%levels.length];
      const cost=e=>Number(e.actions.length!==level)*16+
        (tried.has(e.actions.at(-1).key)?8+priority.get(e):0);
      let best=0,lowest=cost(queue[0]);
      for(let j=1;j<queue.length;j++){
        const score=cost(queue[j]);
        if(score<lowest||score===lowest&&queue[j].rank<queue[best].rank){best=j;lowest=score}
      }
      const [next]=queue.splice(best,1);
      tried.add(next.actions.at(-1).key);batch.push(next);
    }
    return batch;
  }
  return {observe,take,states:()=>[...seen.values()]};
}

// This is a review signal. No opinion about the product's business rules is needed.
// A competing panel matters only if the current tab has its own matching label.
export async function selectedTabMismatch(page){
  return page.evaluate(()=>{
    const norm=s=>String(s||'').trim().replace(/\s+/g,' ').replace(/\s*\(?\d+\)?$/,'').trim().toLowerCase();
    const exposed=e=>{
      const r=e.getBoundingClientRect();
      const x=Math.max(0,r.left),y=Math.max(0,r.top);
      const endX=Math.min(innerWidth,r.right),endY=Math.min(innerHeight,r.bottom);
      return endX>x&&endY>y&&e.contains(document.elementFromPoint((x+endX)/2,(y+endY)/2));
    };
    const headings=[...document.querySelectorAll('h1,h2,h3,[role=heading]')];
    for(const list of document.querySelectorAll('[role=tablist]')){
      const chosen=list.querySelector('[role=tab][aria-selected=true]');
      if(!chosen||!exposed(chosen))continue;
      const selected=norm(chosen.innerText);
      const alternatives=[...list.querySelectorAll('[role=tab]')].filter(t=>t!==chosen).map(t=>norm(t.innerText));
      const linked=document.getElementById(chosen.getAttribute('aria-controls'));
      if(linked&&(linked.hidden||linked.getAttribute('aria-hidden')==='true'||!linked.getClientRects().length))
        return 'The selected tab “'+selected+'” points to a hidden panel.';
      const expected=headings.filter(h=>norm(h.textContent)===selected);
      const other=headings.find(h=>alternatives.includes(norm(h.textContent))&&exposed(h));
      if(selected&&expected.length&&other&&!expected.some(exposed))
        return 'The selected tab is “'+selected+'”. The visible heading is “'+other.innerText.trim()+'”. Check the active panel.';
    }
  });
}
