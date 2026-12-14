// Install through page.addInitScript to observe a known message across navigations.
// A frame means text occupied a point in the viewport at an animation callback.
export function watch(text){
  const id=performance.timeOrigin;
  const emit=(event,extra={})=>console.debug('user-lab lifecycle '+JSON.stringify({id,event,ms:Math.round(performance.now()),...extra}));
  emit('started');
  addEventListener('pagehide',()=>emit('pagehide'));
  let sampled=false;
  const inFrame=()=>{
    sampled=false;
    const root=document.body;
    if(!root||!root.innerText.includes(text)||document.visibilityState!=='visible')return;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      if(!walker.currentNode.data.includes(text))continue;
      const range=document.createRange();
      range.selectNodeContents(walker.currentNode);
      for(const rect of range.getClientRects()){
        const l=Math.max(0,rect.left),t=Math.max(0,rect.top),r=Math.min(innerWidth,rect.right),b=Math.min(innerHeight,rect.bottom);
        if(l>=r||t>=b)continue;
        const el=walker.currentNode.parentElement,hit=document.elementFromPoint((l+r)/2,(t+b)/2);
        if(el.contains(hit)&&getComputedStyle(el).opacity!=='0'){
          emit('frame');return;
        }
      }
    }
  };
  // Search newly inserted text only. Never record unrelated app content.
  new MutationObserver(ms=>{
    for(const m of ms){
      const nodes=m.type==='characterData'?[m.target]:m.addedNodes;
      for(const node of nodes){
        if(sampled||['SCRIPT','STYLE'].includes(node.nodeName)||!node.textContent?.includes(text))continue;
        emit('inserted');sampled=true;requestAnimationFrame(inFrame);
      }
    }
  }).observe(document,{subtree:true,childList:true,characterData:true});
}
