// Find controls cut by a non-scrollable ancestor. Ellipsis and scrollable panels can be intentional.
export async function clippedLabels(page){
  return page.evaluate(()=>{
    const result=[];
    for(const el of document.querySelectorAll('button,a[href],summary,[role=button],[role=tab],[tabindex="0"]')){
      if(!el.offsetWidth||!el.innerText?.trim()||el.closest('[aria-hidden=true],[hidden],[inert]'))continue;
      const bounds=el.getBoundingClientRect();
      if(bounds.right<=0||bounds.left>=innerWidth||bounds.bottom<0||bounds.top>=innerHeight)continue;
      if(el.checkVisibility&&!el.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
      const text=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      let clipped=0;
      while(text.nextNode()){
        const node=text.currentNode;
        if(!node.textContent.trim())continue;
        const range=document.createRange();
        range.selectNodeContents(node);
        const r=range.getBoundingClientRect();
        if(!r.width||!r.height)continue;
        for(let e=node.parentElement;e&&e!==document.body;e=e.parentElement){
          const css=getComputedStyle(e);
          if(css.textOverflow==='ellipsis'||css.overflowX==='auto'||css.overflowX==='scroll'||(e.clientWidth<4&&css.display!=='inline'))break;
          if(!['hidden','clip'].includes(css.overflowX))continue;
          const outer=e.getBoundingClientRect();
          if(r.left>=outer.right||r.right<=outer.left)break;
          const diff=Math.max(0,outer.left-r.left,r.right-outer.right);
          if(diff>=2){clipped=Math.max(clipped,Math.ceil(diff));break}
        }
      }
      if(clipped)result.push({label:el.innerText.trim().replace(/\s+/g,' ').slice(0,80),pixels:clipped});
    }
    return result.slice(0,15);
  });
}

// A screen-reader-only explanation next to a disabled field is not a second visual banner.
export function visibleCopies(page,phrase){
  return page.evaluate(needle=>{
    let count=0;
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      const node=walker.currentNode;
      if(!node.textContent.toLowerCase().includes(needle))continue;
      const range=document.createRange();range.selectNodeContents(node);
      const rect=range.getBoundingClientRect();
      if(rect.width<=1||rect.height<=1||rect.bottom<=0||rect.top>=innerHeight||rect.left>=innerWidth||rect.right<=0)continue;
      // An overlay can explicitly restore visibility inside a visibility:hidden application shell.
      if(getComputedStyle(node.parentElement).visibility!=='visible')continue;
      let seen=true;
      for(let el=node.parentElement;el;el=el.parentElement){
        const css=getComputedStyle(el),parent=el.getBoundingClientRect();
        if(css.display==='none'||Number(css.opacity)===0||
            (css.clip!=='auto'&&css.clip==='rect(0px, 0px, 0px, 0px)')||
            (css.overflow!=='visible'&&(parent.width<=1||parent.height<=1))){seen=false;break}
      }
      if(seen)count+=node.textContent.toLowerCase().split(needle).length-1;
    }
    return count;
  },phrase.toLowerCase());
}

// Unlike Playwright's automatic scroll into view, this observes the unmodified
// viewport. A sheet, clipped panel or fixed navigation can cover a visible node.
export function hitTarget(locator){
  return locator.evaluate(el=>{
    const r=el.getBoundingClientRect();
    const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    const inside=x>=0&&y>=0&&x<innerWidth&&y<innerHeight;
    const hit=document.elementFromPoint(x,y);
    const reached=!!hit&&el.contains(hit);
    return {inside,reached,x,y,width:Math.round(r.width),height:Math.round(r.height),
      ...(reached?{}:{blockedBy:inside?hit?.getAttribute('aria-label')||hit?.localName||'unknown':'outside viewport'})};
  });
}

// Follow the center a person could aim for when a button first appears. Measure
// later hit tests without activating the button at either coordinate.
export async function beginAim(page,{selector,text}){
  await page.evaluate(({selector,text})=>{
    if(window.__labAim?.frame)cancelAnimationFrame(window.__labAim.frame);
    document.querySelectorAll(selector);
    const track=window.__labAim={samples:[]};
    let start;
    const draw=()=>{
      const el=[...document.querySelectorAll(selector)].find(el=>el.getClientRects().length&&(!text||el.innerText.trim()===text));
      if(el){
        const r=el.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
        const hit=document.elementFromPoint(x,y);
        if(start||el.contains(hit)){
          start??={x,y,time:performance.now()};
          const original=document.elementFromPoint(start.x,start.y);
          const same=el.contains(original);
          const other=original?.closest('a,button,[role=button],[role=link]');
          const now=same?'same':(other?.getAttribute('aria-label')||other?.innerText||original?.localName||'offscreen').trim().replace(/\s+/g,' ').slice(0,60);
          const sample=track.samples.at(-1);
          if(sample&&x===sample.x&&y===sample.y&&sample.atPointer===now&&sample.same===same)sample.frames++;
          else track.samples.push({atMs:Math.round(performance.now()-start.time),x,y,same,atPointer:now,frames:1});
        }
      }
      track.frame=requestAnimationFrame(draw);
    };
    draw();
  },{selector,text});
}
export async function checkAim(t,description){
  const samples=await t.page.evaluate(async()=>{
    const track=window.__labAim;
    if(!track)throw Error('Start tracking on this page before testing a pointer location');
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    cancelAnimationFrame(track.frame);delete window.__labAim;
    return track.samples;
  });
  if(!samples.length)throw Error('The tracked control never offered a visible target');
  const first=samples[0],last=samples.at(-1);
  const displaced=samples.find(s=>!s.same&&s.frames>=2);
  const record={description,samples,deltaX:last.x-first.x,deltaY:last.y-first.y};
  (t.result.aim??=[]).push(record);
  if(displaced){
    t.add('Moving control','The center of “'+description+'” reached “'+displaced.atPointer+'” after '+displaced.atMs+' ms. The control moved from ('+first.x+', '+first.y+') to ('+displaced.x+', '+displaced.y+').');
  }
  return record;
}

// A long identifier can push a grid track past the edge of a card even when
// document.scrollWidth never grows. Measure actual text fragments, not an
// element's bounding box. Keep values out of the report.
export async function textSpills(page){
  return page.evaluate(()=>{
    const found=[],seen=new Set();
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()&&found.length<12){
      const text=walker.currentNode,el=text.parentElement;
      if(text.length<20||!el||el.closest('script,style,template,noscript,textarea,[aria-hidden=true],[hidden],[inert]'))continue;
      const terms=[...text.data.matchAll(/\S{20,}/gu)];
      if(!terms.length||!el.getClientRects().length)continue;
      if(el.checkVisibility&&!el.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
      const ancestors=[];
      for(let a=el;a&&a!==document.body;a=a.parentElement){
        const style=getComputedStyle(a);
        if(style.visibility!=='visible'||style.opacity==='0'||style.clip!=='auto'||
          style.clipPath==='inset(50%)'||style.textOverflow==='ellipsis'||
          ['auto','scroll'].includes(style.overflowX)&&a.scrollWidth>a.clientWidth+1){
          ancestors.length=0;break;
        }
        if(style.display==='inline'||style.display==='contents'||a.clientWidth<12)continue;
        const boundary=['clip','hidden'].includes(style.overflowX)||
          a.matches('article,aside,dialog,details,section,fieldset,figure,td,th,[role=region],[role=dialog]')||
          parseFloat(style.borderLeftWidth)+parseFloat(style.borderRightWidth)>0;
        if(boundary)ancestors.push(a);
      }
      if(!ancestors.length)continue;
      for(const m of terms){
        const range=document.createRange();
        range.setStart(text,m.index);range.setEnd(text,m.index+m[0].length);
        const lines=[...range.getClientRects()].filter(r=>r.width>2&&r.height>2&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight);
        if(!lines.length)continue;
        for(const parent of ancestors){
          const edge=parent.getBoundingClientRect();
          const spill=Math.max(...lines.map(r=>Math.max(edge.left-r.left,r.right-edge.right)));
          if(spill<=3||edge.right<=0||edge.left>=innerWidth)continue;
          if(!seen.has(parent)){
            const length=[...m[0]].length;
            found.push({label:length+'-character text in '+el.localName,pixels:Math.ceil(spill),
              container:parent.localName,role:parent.getAttribute('role')||parent.localName});
            seen.add(parent);
          }
          break;
        }
        if(found.length>=12)break;
      }
    }
    return found;
  });
}
