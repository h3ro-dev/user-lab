import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {learn,replay} from '../lib/learning/index.mjs';
import {consult,requestDecision} from '../lib/learning/consult.mjs';
import {decide} from '../lib/learning/providers.mjs';

test('Both proposals are blind, the third is conditional, and unavailability is recorded',async()=>{
  for(const [votes,choice,count] of [
    [['A0','A0'],'A0',2],[['A1','A0','A2'],'A2',3],[['A0','A1',null],'A0',3],
    [[null,'A1'],'A1',2],[['A0',null],'A0',2],[[null,null],null,2]
  ]){
    const calls=[];
    const summary={serviceEvents:[]};
    const request={state:{screen:'fictional'},instructions:'Find Friday',criteria:{A0:'Thursday',A1:'Friday',A2:'Saturday'}};
    const ask=async({provider,...input})=>{
      assert.deepEqual(input,request);
      const answer=votes[calls.length];
      calls.push(provider);
      if(!answer)throw Error('unavailable');
      return {provider,choice:answer,ms:2};
    };
    const promise=consult(request,ask,summary);
    if(choice)assert.equal((await promise).choice,choice);
    else await assert.rejects(promise,/unavailable/);
    assert.deepEqual(calls,['gemini','jev','openai'].slice(0,count));
    assert.equal(summary.serviceEvents.length,votes.filter(v=>!v).length);
  }
});

test('A transient model error retries the decision once. A rejected key does not retry.',async()=>{
  let n=0;
  const summary={serviceEvents:[]};
  const answer=await requestDecision({provider:'jev'},async()=>{
    if(++n===1)throw Error('jev returned HTTP 529.');
    return {choice:'A0'};
  },summary);
  assert.equal(n,2);
  assert.equal(answer.choice,'A0');
  assert.equal(summary.serviceEvents[0].type,'retry');
  await assert.rejects(requestDecision({provider:'openai'},async()=>{n++;throw Error('HTTP 403');},summary),/403/);
  assert.equal(n,3);
});

test('OpenAI adapter recognizes offered choices, hides errors and ignores other fields',async t=>{
  const key=process.env.OPENAI_API_KEY;
  t.after(()=>{if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key});
  process.env.OPENAI_API_KEY='synthetic';
  const request={provider:'openai',state:{screen:'fictional'},instructions:'Check',criteria:{A:'a',B:'b'}};
  const send=(answer,status=200)=>decide({...request,fetchImpl:async(url,{body})=>{
    assert.equal(url,'https://api.openai.com/v1/decisions');
    assert.deepEqual(JSON.parse(body).questions[0].choices,[{value:'A',description:'a'},{value:'B',description:'b'}]);
    return Response.json({answers:[{name:'answer',type:'choice',choice:answer}],error:{message:'secret api.decisions.write'}},{status});
  }});
  assert.equal((await send('B')).choice,'B');
  await assert.rejects(send('unknown'),/offered choice/);
  await assert.rejects(send(null,403),e=>e.message.includes('missing api.decisions.write')&&!e.message.includes('secret'));
});

test('One action after a disagreement, no model on replay, and no success based only on a model answer',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const html='<button onclick="n++;document.querySelector(\'p\').textContent=\'Booked once\'">Try again</button><button>Close</button><p></p><script>var n=0</script>';
  const init=()=>page.setContent(html);
  const mission={id:'recovery',goal:'Try again',allow:[{role:'button',name:'Try again'},{role:'button',name:'Close'}],
    expect:[{exactText:'Booked once'}],timeoutMs:250};
  const decide=async({provider})=>({provider,choice:provider==='jev'?'A1':'A0',ms:2});
  await init();
  const {program,summary}=await learn({page,mission,settings:{provider:'consult',decide}});
  assert.equal(summary.calls,3);
  assert.equal(summary.actions,1);
  assert.equal(summary.decisions[0].provider,'openai');
  assert.equal(await page.evaluate(()=>n),1);
  await init();
  const second=await replay({page,program});
  assert.equal(second.summary.calls,0);
  assert.equal(await page.evaluate(()=>n),1);
  await init();
  for(const choice of ['STOP','unoffered']){
    await assert.rejects(learn({page,mission,settings:{provider:'gemini',decide:async()=>({choice})}}),err=>err.summary.status==='incomplete');
    assert.equal(await page.evaluate(()=>n),0);
  }
  await page.setContent('<button>Try again</button><p>Wrong record</p>');
  await assert.rejects(replay({page,program}),err=>err.summary.status==='fail'&&err.summary.calls===0);
});

test('Discovery checks the outcome again if it arrives while controls are sampled',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const getByRole=page.getByRole.bind(page);
  let revealed=false;
  await page.setContent(`
    <button onclick="this.remove(); document.querySelector('#fares').hidden=false">Check times</button>
    <button id="fares" onclick="document.querySelector('p').textContent='Fares from $4'" hidden>See fares</button>
    <p>Finding times</p>
  `);
  t.mock.method(page,'getByRole',(role,options)=>{
    const locator=getByRole(role,options);
    if (role==='button' && !options) {
      const all=locator.all.bind(locator);
      locator.all=async()=>{
        if (!revealed && await getByRole('button',{name:'See fares'}).isVisible()) {
          revealed=true;
          await page.locator('p').evaluate(el=>{el.textContent='Friday at 10 AM';});
        }
        return all();
      };
    }
    return locator;
  });
  const mission={id:'delayed-outcome',goal:'Find the available time',settleMs:0,timeoutMs:250,expect:[{exactText:'Friday at 10 AM'}]};
  const {program,summary}=await learn({page,mission});
  assert.deepEqual(program.steps.map(step=>step.name),['Check times']);
  assert.equal(summary.actions,1);
  assert.equal(await page.locator('p').textContent(),'Friday at 10 AM');
});
