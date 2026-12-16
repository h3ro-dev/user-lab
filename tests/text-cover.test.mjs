import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {chromium,firefox,webkit} from '@playwright/test';
import {textUnderControls} from '../lib/text-cover.mjs';

const exec=promisify(execFile);
const root=fileURLToPath(new URL('../',import.meta.url));
const html=`<!doctype html>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  #gallery-window { position:absolute; left:16px; top:80px; width:0; white-space:nowrap; font:20px/24px monospace }
  #shortcut { position:absolute; left:112px; top:80px; width:58px; height:26px; background:white; z-index:1 }
  #shortcut.moved { left:300px }
</style>
<h1>Gallery hours</h1>
<span id="gallery-window">Gallery closes at four</span>
<button id="shortcut" onclick="this.classList.add('moved')">Help</button>`;

for(const engine of [chromium,firefox,webkit])test(engine.name()+' samples rendered text outside a zero-width box and ignores its own control',async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  await page.setContent(html+'<button><span id="own">Visitor information</span></button>');
  const label=page.locator('#gallery-window');
  assert.equal(await label.evaluate(node=>node.getBoundingClientRect().width),0);
  const blocked=await textUnderControls(label);
  assert(blocked.checked>0);
  assert(blocked.covered>0);
  assert(blocked.covered<blocked.checked);
  await page.getByRole('button',{name:'Help'}).click();
  assert.deepEqual(await textUnderControls(label),{matched:1,checked:blocked.checked,covered:0});
  const own=await textUnderControls(page.locator('#own'));
  assert(own.checked>0);
  assert.equal(own.covered,0);
  await label.evaluate(node=>{node.style.overflow='hidden'});
  assert.deepEqual(await textUnderControls(label),{matched:1,checked:0,covered:0});
  await label.evaluate(node=>{node.style.overflow='visible';node.style.pointerEvents='none'});
  assert.deepEqual(await textUnderControls(label),{matched:1,checked:0,covered:0});
  await label.evaluate(node=>{node.style.pointerEvents='auto';node.style.display='none'});
  assert.deepEqual(await textUnderControls(label),{matched:1,checked:0,covered:0});
});

test('the opt-in journey reports covered text while clear and standard checks pass',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'user-lab-text-cover-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const build=join(dir,'build'), profile=join(dir,'profile.json'), out=join(dir,'out');
  mkdirSync(build);
  writeFileSync(join(build,'index.html'),html);
  const ready={role:'heading',name:'Gallery hours'};
  const control={do:'uncoveredText',id:'published-hours',selector:'#gallery-window'};
  writeFileSync(profile,JSON.stringify({
    name:'Gallery hours fixture',root:'build',ready,
    flows:{
      obstructed:{title:'See opening information',steps:[control]},
      clear:{title:'Move the help shortcut',steps:[{do:'click',role:'button',name:'Help'},control]},
      existing:{title:'Open the gallery page',steps:[{do:'visible',...ready}]},
    },
  }));
  try{
    await exec(process.execPath,['cli.mjs','--suite','journeys','--devices','desktop,phone',
      '--jobs','2','--no-recheck','--app',profile,'--out',out],{cwd:root,timeout:45000});
    assert.fail('An obstructed journey should fail.');
  }catch(error){
    assert.equal(error.code,1,error.stderr??error.message);
  }
  const result=JSON.parse(readFileSync(join(out,'results.json')));
  assert.equal(result.rows.length,6);
  for(const row of result.rows){
    if(row.scenario==='existing'){
      assert.equal(row.status,'pass');
      assert.equal(row.textVisibility,undefined);
      continue;
    }
    assert.equal(row.textVisibility[0].id,'published-hours');
    assert(row.textVisibility[0].checked>0);
    assert.doesNotMatch(JSON.stringify(row.textVisibility),/#gallery-window|Gallery closes/);
    if(row.scenario==='clear'){
      assert.equal(row.status,'pass');
      assert.equal(row.textVisibility[0].covered,0);
    }else{
      assert.equal(row.status,'fail');
      assert(row.textVisibility[0].covered>0);
      assert(row.issues.some(issue=>issue.type==='Text visibility'&&
        issue.step==='Check uncovered text · published-hours'));
    }
  }
  const report=readFileSync(join(out,'report.html'),'utf8');
  assert.match(report,/Text visibility/);
  assert.match(report,/Another control covered \d+ of \d+ rendered text samples/);
  assert.doesNotMatch(report,/#gallery-window|Gallery closes at four/);
});
