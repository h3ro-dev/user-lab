import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {chromium,webkit,firefox} from '@playwright/test';
import {activeGoogleModel,decide,decideTogether,payload,providerRoutes} from '../lib/learning/providers.mjs';
import {actionGuidance} from '../lib/learning/guidance.mjs';
import {ballot,restoreChoice} from '../lib/learning/ballot.mjs';
import {inspect} from '../lib/learning/controls.mjs';
import {learn,replay} from '../lib/learning/index.mjs';

const fake=()=>Promise.resolve('local-fixture');
const action={intent:'action',state:{done:['Opened note'],available:[{id:'A9',label:'Save'}]},
  instructions:'Keep the note',criteria:{A9:'Save',STOP:'Finish now'},keyFor:fake};
const response=(json,status=200)=>new Response(JSON.stringify(json),{status});
const gen='gemini-decision-2',via='google/'+gen;

test('Decision 2 is the Google default and an explicit pin restores version 1',async t=>{
  const current=process.env.USER_LAB_GOOGLE_MODEL;
  t.after(()=>{if(current===undefined)delete process.env.USER_LAB_GOOGLE_MODEL;else process.env.USER_LAB_GOOGLE_MODEL=current});
  delete process.env.USER_LAB_GOOGLE_MODEL;
  assert.equal(providerRoutes().google,gen);
  assert.equal(activeGoogleModel(),gen);
  process.env.USER_LAB_GOOGLE_MODEL='gemini-decision-1';
  const fetchImpl=async (_,init)=>{
    const req=JSON.parse(init.body);
    assert.equal(req.model,'gemini-decision-1');
    assert.equal(req.input,JSON.stringify(action.state));
    assert.deepEqual(req.questions.answer.criteria,action.criteria);
    return response({answers:{answer:{choice:'A9'}}});
  };
  assert.equal((await decide({...action,provider:'gemini',fetchImpl})).choice,'A9');
  assert.throws(()=>activeGoogleModel('latest'),/Unknown/);
});

test('The direct and OpenRouter paths ask the same question and restore STOP',async()=>{
  const calls=[];
  const fetchImpl=async (url,init)=>{
    const body=JSON.parse(init.body);calls.push({url,body});
    return response({model:via+'-20261215',usage:{input_tokens:32,cost:0.0000032},provider:'Google',answers:{answer:{choice:'B'}}});
  };
  const args={...action,googleModel:gen,routerModel:via,fetchImpl};
  const direct=await decide({...args,provider:'gemini'});
  const router=await decide({...args,provider:'openrouter'});
  assert.equal(calls.length,2);assert.equal(direct.choice,'STOP');assert.equal(router.choice,'STOP');
  assert.equal(calls[0].body.input,calls[1].body.state);
  assert.match(calls[0].body.input,/A "Save"/);
  assert.ok(!calls[0].body.input.includes('A9'));
  assert.deepEqual(calls[0].body.questions,calls[1].body.questions);
  assert.ok(calls[0].body.questions.answer.instructions.endsWith(actionGuidance));
  assert.equal(direct.format,'actions-v2');assert.equal(router.inputTokens,32);
  assert.equal(router.servedModel,via+'-20261215');assert.equal(router.costUsd,0.0000032);
  assert.equal(router.upstream,'Google');
});

test('Action codes preserve repeated labels, punctuation and more than 26 controls',()=>{
  const criteria=Object.fromEntries(Array.from({length:28},(_,i)=>['CLICK:'+i,'Save']));
  const question=ballot({state:{elements:[{r:'status',l:'Already completed'}]},instructions:'Choose',criteria});
  assert.equal(question.map.Z,'CLICK:25');
  assert.equal(restoreChoice({choice:'AB'},question.map).choice,'CLICK:27');
  assert.match(question.inputText,/Already completed/);
  assert.throws(()=>restoreChoice({choice:'toString'},question.map),/offered/);
});

test('An unoffered choice, refusal, wrong served model or error remains a failed decision',async()=>{
  for(const [json,status,pattern] of [
    [{model:via,answers:{answer:{choice:'toString'}}},200,/offered/],
    [{model:via,answers:{answer:{type:'refusal'}}},200,/declined/],
    [{model:via,answers:{}},200,/offered/],
    [{model:via+'-different',answers:{answer:{choice:'A'}}},200,/unexpected model/],
    [{error:{message:'Email and personal data should never appear here'}},429,/HTTP 429\.$/]
  ]){
    let n=0;
    await assert.rejects(decide({...action,provider:'openrouter',routerModel:via,
      fetchImpl:async()=>{n++;return response(json,status)}}),pattern);
    assert.equal(n,1);
  }
  let calls=0;
  await assert.rejects(decide({...action,provider:'gemini',googleModel:gen,
    fetchImpl:async(url)=>{calls++;assert.match(url,/googleapis/);return response({},403)}}),/403/);
  assert.equal(calls,1);
});

test('Luna through OpenRouter is explicit, scoped, pinned and visible in receipts',async()=>{
  const keys=[];
  const keyFor=Object.assign(async provider=>{keys.push(provider);return 'test'}, {openaiRoute:'openrouter'});
  const model='openai/gpt-6-luna-decisions';
  const row=await decide({...action,keyFor,provider:'openai',routerModel:via,openaiRoute:'openrouter',
    fetchImpl:async(url,init)=>{
      assert.equal(url,'https://openrouter.ai/api/v1/decisions');
      assert.equal(JSON.parse(init.body).model,model);
      return response({model,answers:{answer:{choice:'A'}}});
    }});
  assert.deepEqual(keys,['openrouter']);assert.equal(row.provider,'openai');
  assert.equal(row.transport,'openrouter');assert.equal(row.choice,'A9');assert.equal(row.model,model);
  await assert.rejects(decide({...action,provider:'openai',openaiRoute:'bad'}),/Unknown OpenAI/);
});

test('Images stay on the original visual question, including a byte view',async()=>{
  const image=new Uint8Array([0,1,255]);
  const body=payload({...action,image,provider:'openrouter',routerModel:via});
  assert.equal(body.state[0].image_url.url,'data:image/png;base64,AAH/');
  assert.deepEqual(body.questions.answer.criteria,action.criteria);
  assert.equal(payload({...action,image,provider:'gemini',googleModel:gen}).input[0].data,'AAH/');
  const row=await decide({...action,image,provider:'openrouter',routerModel:'perplexity/pplx-decider-v1.3:free',
    fetchImpl:async()=>response({model:'perplexity/pplx-decider-v1.3',answers:{answer:{choice:'STOP'}}})});
  assert.equal(row.choice,'STOP');assert.equal(row.format,undefined);
});

test('Multiple decisions share one input and reject missing parts or unoffered votes',async()=>{
  const questions={place:{instructions:'Where?',criteria:{a:'First',b:'Second'}},day:{instructions:'When?',criteria:{x:'Now',y:'Later'}}};
  const input=['Details',...['application/pdf','audio/wav','video/mp4','image/png'].map(mimeType=>({mimeType,data:Buffer.from('sample')}))];
  for(const provider of ['gemini','openrouter']){
    let calls=0;
    const args={provider,input,questions,googleModel:gen,keyFor:fake,onRequest:()=>calls++};
    const result=await decideTogether({...args,fetchImpl:async(_,init)=>{
      const b=JSON.parse(init.body);
      if(provider==='gemini')assert.deepEqual(b.input.map(x=>x.type),['text','document','audio','video','image']);
      else {
        assert.equal(b.state[0],'Details');
        assert.deepEqual(b.state.slice(1).map(x=>x.type),['file','input_audio','video_url','image_url']);
        assert.ok(b.state[1].file.file_data.startsWith('data:application/pdf;base64,'));
        assert.equal(b.state[2].input_audio.format,'wav');
      }
      assert.equal(b.questions.place.type,'choice');
      return response({model:via,answers:{day:{choice:'x'},place:{choice:'b'}}});
    }});
    assert.equal(calls,1);assert.equal(result.answers.place.choice,'b');assert.equal(result.answers.day.choice,'x');
    const fetchImpl=async()=>response({model:via,answers:{day:{choice:'y'}}});
    await assert.rejects(decideTogether({...args,fetchImpl}),/offered/);
    await assert.rejects(decideTogether({...args,fetchImpl,input:[]}),/input/);
    await assert.rejects(decideTogether({...args,fetchImpl,input:{mimeType:'audio/wav',data:'wrong'}}),/bytes/);
    await assert.rejects(decideTogether({...args,fetchImpl,questions:{}}),/questions/);
    await assert.rejects(decideTogether({...args,fetchImpl,questions:{bad:{instructions:'test',criteria:{a:'one'}}}}),/Invalid/);
    assert.equal(calls,2);
  }
});

test('Blind screenshot fixtures are intact, balanced, and contain no labels in the prompt records',()=>{
  const read=file=>readFileSync(new URL('./decision-visuals/'+file,import.meta.url));
  const spec=JSON.parse(read('eval-spec.json')),answers=JSON.parse(read('answer-key.json'));
  assert.equal(spec.items.length,15);assert.equal(answers.items.length,15);
  const byFile=new Map(answers.items.map(a=>[a.file,a]));assert.equal(byFile.size,15);
  const labels={clear:0,issue:0,unclear:0};
  for(const row of spec.items){
    const ans=byFile.get(row.file);
    assert.equal(row.sha256,createHash('sha256').update(read(row.file)).digest('hex'));
    assert.equal(row.sha256,ans.sha256);
    assert.deepEqual(Object.keys(row).sort(),['file','instructions','sha256']);
    labels[ans.expected]++;byFile.delete(row.file);
  }
  assert.equal(byFile.size,0);assert.deepEqual(labels,{clear:5,issue:5,unclear:5});
});

for(const engine of [chromium,webkit,firefox])test(engine.name()+' keeps the finished draft and rejects a clipped receipt on phone and desktop',async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  for(const width of [390,1440]){
    const page=await browser.newPage({viewport:{width,height:780},hasTouch:width===390});
    const code='RC-4928K7M2';
    const doc=width=>'<main><h1>Saved draft</h1><button onclick="document.querySelector(\'h1\').remove()">Reopen</button>'+
      '<div style="width:'+width+'px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:18px monospace" data-testid="code">'+code+'</div></main>';
    let visits=0;
    await page.route('**/*',route=>{visits++;return route.fulfill({body:doc(310),contentType:'text/html'})});
    await page.goto('https://fixture.invalid/draft');
    const check={role:'heading',name:'Saved draft'};
    const mission={id:'complete-draft',goal:'Preserve the saved draft',allowInitial:true,expect:[check],expectAfterReload:[check]};
    const stop=()=>{throw Error('Reopening a finished draft is a regression.')};
    const {program,summary}=await learn({page,mission,settings:{provider:'gemini',decide:stop}});
    assert.equal(summary.actions,0);assert.equal(summary.calls,0);assert.equal(program.steps.length,0);
    assert.equal((await replay({page,program})).summary.calls,0);assert.ok(visits>=3);
    const spec={testId:'code',text:code,exact:true,wholeWords:true};
    assert.equal(await inspect(page,spec),null);
    await page.setContent(doc(65));
    assert.equal(await inspect(page,{...spec,wholeWords:false}),null);
    assert.match(await inspect(page,spec),/clipped/);
    await page.close();
  }
});
