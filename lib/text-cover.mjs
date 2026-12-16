// Check rendered text, including a line that overflows a zero-width label box.
// Sample actual character cells after font loading and clipping. This measures
// obstruction by a different control without saving page text or CSS selectors.
export async function textUnderControls(labels){
 return labels.evaluateAll(async nodes=>{
  await document.fonts?.ready;
  const selector='button,a[href],input,select,textarea,[role=button],[role=tab],[role=link]';
  const seen=new Set();
  let checked=0,covered=0;
  function clear(el){
   if(!el||getComputedStyle(el).visibility!=='visible')return false;
   for(let p=el;p;p=p.parentElement){
    const s=getComputedStyle(p);
    if(s.display==='none'||Number(s.opacity)===0||s.contentVisibility==='hidden')return false;
   }
   return true;
  }
  for(const label of nodes){
   const walk=document.createTreeWalker(label,NodeFilter.SHOW_TEXT);
   for(let node;node=walk.nextNode();){
    const parent=node.parentElement;
    if(seen.has(node)||!node.data.trim()||!clear(parent)||getComputedStyle(parent).pointerEvents==='none')continue;
    seen.add(node);
    let left=0,top=0,right=innerWidth,bottom=innerHeight;
    for(let el=parent;el;el=el.parentElement){
     const css=getComputedStyle(el);
     if(css.display==='inline')continue;
     if(css.overflowX==='visible'&&css.overflowY==='visible')continue;
     const box=el.getBoundingClientRect();
     if(css.overflowX!=='visible'){left=Math.max(left,box.left);right=Math.min(right,box.right)}
     if(css.overflowY!=='visible'){top=Math.max(top,box.top);bottom=Math.min(bottom,box.bottom)}
    }
    const range=document.createRange();
    let i=0;
    for(const value of node.data){
     const start=i;i+=value.length;
     if(!value.trim())continue;
     range.setStart(node,start);range.setEnd(node,i);
     const r=range.getBoundingClientRect();
     if(r.width<1||r.height<2)continue;
     const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
     if(x<left||x>=right||y<top||y>=bottom)continue;
     checked++;
     const hit=document.elementFromPoint(x,y)?.closest(selector);
     if(!hit||hit.contains(parent)||!clear(hit))continue;
     covered++;
    }
   }
  }
  return {matched:nodes.length,checked,covered};
 });
}
