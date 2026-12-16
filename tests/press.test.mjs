import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from '@playwright/test';
import {pressDuringUpdate} from '../lib/press.mjs';

// Once loaded, both versions work. The broken one moves the control 42 px
// under an already-committed pointer, or puts a different control in its place.
function fixture({fixed,open,replace,scroll=false}){
  return `<!doctype html><meta name="viewport" content="width=device-width">
    <style>body{margin:40px 16px;min-height:200vh;overflow-anchor:none}button,div{width:236px;height:42px;margin:0;padding:0}
    div{height:${fixed||scroll?42:0}px}code{display:block;height:64px;width:240px}button{display:block}[hidden]{display:none}</style>
    <main><div><button id="other" hidden>Flag a different entry</button></div>
    <button id="entry" aria-expanded="${open}">View entry</button>
    <code id="note" ${open?'':'hidden'}>Entry information</code>
    <output>Waiting</output></main>
    <script>
      const slot=document.querySelector('div'),entry=document.querySelector('#entry');
      const other=document.querySelector('#other'),note=document.querySelector('#note');
      other.onclick=()=>other.textContent='Flagged';
      entry.onclick=()=>{
        note.hidden=!note.hidden;
        entry.setAttribute('aria-expanded',String(!note.hidden));
      };
      fetch('/roster').then(r=>r.text()).then(()=>{
        slot.style.height='42px';
        if(${scroll&&!fixed})window.scrollBy(0,61);
        other.hidden=${!replace};
        document.querySelector('output').textContent='Updated';
      });
    </script>`;
}

for(const [engine,gesture] of [[chromium,'mouse'],[firefox,'mouse'],[chromium,'touch'],[webkit,'tap']]){
  test(engine.name()+' '+gesture+' keeps the original aim across an update',async t=>{
    const browser=await engine.launch({headless:true});
    t.after(()=>browser.close());
    const phone=gesture!=='mouse';
    const context=await browser.newContext({hasTouch:phone,viewport:phone?{width:390,height:844}:{width:1280,height:800}});
    const page=await context.newPage();
    page.setDefaultTimeout(5000);
    let html,held,arrived;
    await page.route('**/*',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/roster'){held=route;arrived();return}
      return route.fulfill({contentType:'text/html',body:html});
    });
    const entry=page.getByRole('button',{name:'View entry'});
    const panel=page.getByText('Entry information');
    const update=async()=>{
      await held.fulfill({body:'ready'});
      await page.getByText('Updated').waitFor();
    };
    async function show(options){
      html=fixture(options);
      const request=new Promise(resolve=>{arrived=resolve});
      await page.goto('http://127.0.0.1:41223/',{waitUntil:'domcontentloaded'});
      await request;
      await entry.waitFor();
    }
    for(const fixed of [false,true]){
      await show({fixed,open:false,replace:false});
      await update();
      await entry.click();
      assert.equal(await panel.isVisible(),true);
      await entry.click();
      assert.equal(await panel.isVisible(),false);
      for(const open of [false,true]){
        await show({fixed,open,replace:true});
        const report=await pressDuringUpdate(page,{target:entry,gesture,update,observe:async()=>{
          const intended=(await panel.isVisible())!==open&&await entry.getAttribute('aria-expanded')===String(!open);
          const wrongItem=await page.getByRole('button',{name:'Flagged'}).isVisible();
          return {intended,wrongItem};
        }});
        assert.equal(report.dy,fixed?0:42);
        assert.equal(report.outcome,fixed?'activated':phone?'wrong-item':'missed');
        if(!fixed){
          assert.equal(await panel.isVisible(),open);
          // A user can see the unexpected state, re-aim and continue.
          if(phone)await entry.tap();else await entry.click();
          assert.equal(await panel.isVisible(),!open);
        }
      }
    }
    // A scroll can move the aim from the summary to text inside the very
    // same record. Record identity alone cannot detect this lost release.
    for(const fixed of [false,true])for(const open of [false,true]){
      await show({fixed,open,replace:false,scroll:true});
      const report=await pressDuringUpdate(page,{target:entry,gesture,update,observe:async()=>({
        intended:(await panel.isVisible())!==open&&await entry.getAttribute('aria-expanded')===String(!open),wrongItem:await page.getByText('Flagged').isVisible()
      })});
      assert.equal(report.dy,fixed?0:-61);
      assert.equal(report.outcome,fixed?'activated':'missed');
      if(!fixed){
        assert.equal(await panel.isVisible(),open);
        if(phone)await entry.tap();else await entry.click();
        assert.equal(await panel.isVisible(),!open);
      }
    }
    await show({fixed:true,open:false,replace:false});
    await page.evaluate(()=>{window.__labTouch=()=>42});
    await assert.rejects(pressDuringUpdate(page,{target:entry,gesture,update:async()=>{
      await update();throw Error('Interrupted update');
    },observe:()=>{throw Error('unexpected observation')}}),/Interrupted update/);
    assert.equal(await page.evaluate(()=>window.__labTouch()),42);
    assert.equal(await panel.isVisible(),false,'An interrupted gesture should not click');
    const before=await panel.isVisible();
    if(phone)await entry.tap();else await entry.click();
    assert.notEqual(await panel.isVisible(),before);
    await context.close();
  });
}
