import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {replay} from '../lib/learning/index.mjs';
import {observations} from '../lib/learning/controls.mjs';

const control={css:'#draft'};
const program={version:1,allowInitial:true,steps:[],required:[],expect:[control],timeoutMs:2000};
const pageFor=read=>({locator:name=>({
  count:async()=>1,isVisible:async()=>true,evaluate:()=>read(name)
})});

test('Observation faults distinguish driver delay, navigation, closed and detached controls without exposing details',async()=>{
  for(const [message,kind] of [
    ['Timeout 750ms exceeded on locator.evaluate','timeout'],
    ['Execution context was destroyed','navigation'],
    ['Target page, context or browser has been closed','closed'],
    ['Element is not attached to the DOM','remount'],['transport error','driver']
  ]){
    const page=pageFor(()=>{throw Error(message+' private body')});
    const rows=await observations(page,[control]);
    assert.deepEqual(rows,[{target:'#draft',ok:false,reason:'observation unavailable ('+kind+')',fault:kind}]);
  }
  await assert.rejects(observations(pageFor(()=>{throw Error('Invalid selector')}),[control]),/Invalid selector/);
});

test('Observations retain a transient fault and require fresh confirmation',async()=>{
  let count=0;
  const page=pageFor(()=>{if(!count++)throw Error('Timeout');return null});
  const {summary}=await replay({page,program});
  assert.equal(summary.status,'pass');
  assert.equal(summary.observations[0].samples,2);
  assert.deepEqual(summary.observations[0].faults,{timeout:1});
  assert.equal(summary.checks[0].ok,true);
});

test('Unavailable observations stay distinct from a visible product mismatch, including simultaneous failure',async()=>{
  const page=pageFor(name=>{if(name==='#other')return 'value differs';throw Error('Target closed')});
  for(const mixed of [false,true]){
    const expect=mixed?[control,{css:'#other'}]:[control];
    await assert.rejects(replay({page,program:{...program,expect}}),err=>{
      assert.equal(err.summary.status,'fail');
      assert.equal(err.labType,mixed?undefined:'Harness');
      assert.equal(err.summary.checks[0].fault,'closed');
      if(mixed)assert.equal(err.summary.checks[1].reason,'value differs');
      return true;
    });
  }
});

test('A late affirmative read cannot turn an unmeasured deadline into a pass',async()=>{
  const page=pageFor(async()=>{await delay(25);return null});
  await assert.rejects(replay({page,program:{...program,timeoutMs:4}}),err=>{
    assert.equal(err.labType,'Harness');
    assert.equal(err.summary.status,'fail');
    assert.ok(err.summary.observations[0].overrunMs>0);
    assert.equal(err.summary.checks[0].ok,true);
    return true;
  });
});

test('A return measurement includes visible confirmation after the document is ready',async()=>{
  const order=[],page=pageFor(()=>{order.push('visible');return null});
  page.reload=async()=>{order.push('reload')};
  const measure=async(name,fn)=>{order.push(name);await fn();order.push('end '+name)};
  await replay({page,program:{...program,expectAfterReload:[control]},onScreen:measure,onNavigation:measure});
  assert.deepEqual(order,['visible','learning.return','reload.dom','reload','end reload.dom','visible','end learning.return']);
});
