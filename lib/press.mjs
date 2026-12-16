// A user commits to a location before a slow update arrives. Keep that point
// even if the page moves. Playwright locator.click() intentionally re-aims.
export async function pressDuringUpdate(page,{target,update,observe,gesture='mouse'}){
  if(!['mouse','touch','tap'].includes(gesture))throw Error('Unknown gesture '+gesture);
  await target.scrollIntoViewIfNeeded();
  const box=await target.boundingBox();
  if(!box||!await target.isEnabled())throw Error('The intended control is unavailable');
  const x=box.x+box.width/2,y=box.y+box.height/2;
  if(!await target.evaluate((node,{x,y})=>node.contains(document.elementFromPoint(x,y)),{x,y}))
    throw Error('The intended control is obscured before input');
  const started=performance.now();
  let after,released,down=false,contextMenu=false,monitor;
  const session=gesture==='touch'?await page.context().newCDPSession(page):null;
  const send=(type,touchPoints=[])=>session.send('Input.dispatchTouchEvent',{type,touchPoints});
  try{
    if(gesture==='mouse'){
      await page.mouse.move(x,y);
      await page.mouse.down();
      down=true;
    }else if(gesture==='touch'){
      monitor=await page.evaluateHandle(()=>{
        const state={menu:false};
        const onMenu=()=>{state.menu=true};
        document.addEventListener('contextmenu',onMenu,true);
        state.stop=()=>document.removeEventListener('contextmenu',onMenu,true);
        return state;
      });
      await send('touchStart',[{x,y,id:1,radiusX:6,radiusY:6,force:1}]);
      down=true;
    }
    await update();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
    after=await target.boundingBox();
    released=performance.now();
    if(gesture==='mouse')await page.mouse.up();
    else if(gesture==='touch')await send('touchEnd');
    else await page.touchscreen.tap(x,y);
    down=false;
    const result=await observe();
    if(typeof result?.intended!=='boolean'||typeof result?.wrongItem!=='boolean')
      throw Error('Check both the intended result and unintended changes');
    if(monitor)contextMenu=await monitor.evaluate(state=>state.menu).catch(()=>false);
    const outcome=result.wrongItem?'wrong-item':result.intended?'activated':contextMenu?'long-press':'missed';
    return {gesture,outcome,dx:after?after.x-box.x:null,dy:after?after.y-box.y:null,
      updateMs:Math.round(released-started),outcomeMs:Math.round(performance.now()-released)};
  }finally{
    if(down){
      if(session)await send('touchCancel').catch(()=>{});
      else {
        // A release over the still-live control would activate it on abort.
        await page.mouse.move(-1,-1).catch(()=>{});
        await page.mouse.up().catch(()=>{});
      }
    }
    if(session){
      if(monitor){
        await monitor.evaluate(state=>state.stop()).catch(()=>{});
        await monitor.dispose().catch(()=>{});
      }
      await session.detach().catch(()=>{});
    }
  }
}
