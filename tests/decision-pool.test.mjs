import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {setImmediate as turn} from 'node:timers/promises';
import {createDecisionPool} from '../lib/learning/decision-pool.mjs';
import {decide,decideTogether} from '../lib/learning/providers.mjs';

const keyFor = () => 'fixture-account';
const base = {
  provider:'gemini', googleModel:'gemini-decision-2',
  inputText:'Friday is confirmed.', instructions:'What does the receipt show?',
  criteria:{saved:'Saved',missing:'Missing'}, keyFor,
};

function transport() {
  const requests = [];
  const fetchImpl = (url, init) => new Promise((resolve,reject) => {
    const body = JSON.parse(init.body);
    const aborted = () => reject(init.signal.reason);
    init.signal.addEventListener('abort',aborted,{once:true});
    requests.push({
      url, body, signal:init.signal,
      finish(status=200) {
        init.signal.removeEventListener('abort',aborted);
        const answers = Object.fromEntries(Object.keys(body.questions).map(id=>[id,{choice:'saved'}]));
        resolve(new Response(JSON.stringify({model:body.model,answers,
          usage:{input_tokens:19,cost:0.001}}),{status}));
      },
    });
  });
  return {requests,fetchImpl};
}

test('the shared budget starts queued hosted votes in order and measures queue time separately', async () => {
  let now = 0, attempts = 0;
  const decisionPool = createDecisionPool({concurrency:2,now:()=>now});
  const {requests,fetchImpl} = transport();
  const votes = [0,1,2,3].map(i => decide({...base,decisionPool,fetchImpl,
    instructions:'Question '+i,onRequest:()=>attempts++}));
  await turn();
  assert.equal(attempts,2);
  assert.equal(decisionPool.stats().queued,2);
  now = 37;
  requests[1].finish();
  await turn();
  assert.equal(requests[2].body.questions.answer.instructions,'Question 2');
  assert.equal(attempts,3);
  now = 51;
  requests[0].finish();
  await turn();
  assert.equal(requests[3].body.questions.answer.instructions,'Question 3');
  requests[2].finish();
  requests[3].finish();
  const replies = await Promise.all(votes);
  assert.deepEqual(replies.map(v=>v.queueMs),[0,0,37,51]);
  assert.deepEqual(replies.map(v=>v.requestId),[1,2,3,4]);
  assert(replies.every(v=>v.requestIssued && !v.coalesced));
  assert.equal(decisionPool.stats().peakInFlight,2);
  assert.equal(decisionPool.stats().completed,4);
});

test('identical questions share pending requests with per-request charges and no completed cache', async () => {
  let attempts = 0;
  const decisionPool = createDecisionPool({concurrency:2,coalesce:true});
  const {requests,fetchImpl} = transport();
  const args = {...base,provider:'openrouter',routerModel:'google/gemini-decision-2',decisionPool,fetchImpl,onRequest:()=>attempts++};
  const pair = [decide(args),decide(args)];
  await turn();
  assert.equal(requests.length,1);
  requests[0].finish();
  const [owner,shared] = await Promise.all(pair);
  assert.equal(owner.choice,shared.choice);
  assert.equal(owner.requestId,shared.requestId);
  assert.equal(owner.requestIssued,true);
  assert.equal(owner.costUsd,0.001);
  assert.equal(owner.inputTokens,19);
  assert.equal(shared.coalesced,true);
  assert.equal(shared.requestIssued,false);
  assert.equal(shared.inputTokens,undefined);
  assert.equal(shared.costUsd,undefined);

  const next = decide(args);
  const otherRun = decide({...args,decisionPool:createDecisionPool({coalesce:true})});
  await turn();
  assert.equal(requests.length,3);
  requests[1].finish();
  requests[2].finish();
  assert.equal((await next).requestId,2);
  assert.equal((await otherRun).requestId,1);
  assert.equal(attempts,3);
});

test('pending sharing respects an explicit time window and never merges different prompts, media, credentials or routes', async () => {
  let now = 0;
  const decisionPool = createDecisionPool({concurrency:20,coalesce:true,coalesceMs:5,now:()=>now});
  const primary = transport();
  const alternate = transport();
  const a = {...base,decisionPool,fetchImpl:primary.fetchImpl};
  const starts = [
    a, {...a}, {...a,instructions:'What does the time label say?'}, {...a,image:Buffer.from('image 1')},
    {...a,image:Buffer.from('image 2')}, {...a,keyFor:()=>'other-account'}, {...a,fetchImpl:alternate.fetchImpl},
    {...a,provider:'jev'}, {...a,provider:'openrouter',routerModel:'google/gemini-decision-2'},
  ].map(x=>decide(x));
  await turn();
  assert.equal(primary.requests.length,7);
  assert.equal(alternate.requests.length,1);
  now = 6;
  starts.push(decide(a));
  await turn();
  assert.equal(primary.requests.length,8);
  for (const r of [...primary.requests,...alternate.requests]) r.finish();
  await Promise.all(starts);
  assert.equal(decisionPool.stats().submissions,10);
  assert.equal(decisionPool.stats().shared,1);
});

test('the pool supports a shared observation with multiple decisions', async () => {
  const decisionPool = createDecisionPool({coalesce:true});
  const {requests,fetchImpl} = transport();
  const values = {provider:'gemini',googleModel:'gemini-decision-2',input:base.inputText,
    questions:{first:base,second:base},decisionPool,fetchImpl,keyFor};
  const pair = [decideTogether(values),decideTogether(values)];
  await turn();
  assert.deepEqual(Object.keys(requests[0].body.questions),['first','second']);
  assert.equal(requests.length,1);
  requests[0].finish();
  const [first,second] = await Promise.all(pair);
  assert.equal(first.requestId,second.requestId);
  assert.deepEqual(first.answers,{first:{choice:'saved'},second:{choice:'saved'}});
});

test('a provider failure reaches all waiters without a retry or a cached failure', async () => {
  const decisionPool = createDecisionPool({coalesce:true});
  const {requests,fetchImpl} = transport();
  const a = {...base,decisionPool,fetchImpl};
  const errors = Promise.all([assert.rejects(decide(a),/HTTP 503/),assert.rejects(decide(a),/HTTP 503/)]);
  await turn();
  requests[0].finish(503);
  await errors;
  assert.equal(requests.length,1);
  assert.equal(decisionPool.stats().failed,1);
  const later = decide(a);
  await turn();
  requests[1].finish();
  assert.equal((await later).choice,'saved');
});

test('queued aborts skip transport and an active shared request survives a single waiter leaving', async () => {
  const decisionPool = createDecisionPool({concurrency:1,coalesce:true});
  const {requests,fetchImpl} = transport();
  const a = {...base,decisionPool,fetchImpl};
  const first = new AbortController(), queued = new AbortController();
  const cancelled = assert.rejects(decide({...a,signal:first.signal}),{name:'AbortError'});
  const survivor = decide(a);
  const skipped = assert.rejects(decide({...a,instructions:'queued',signal:queued.signal}),{name:'AbortError'});
  await turn();
  assert.equal(decisionPool.stats().queued,1);
  first.abort();
  queued.abort();
  await Promise.all([cancelled,skipped]);
  assert.equal(requests[0].signal.aborted,false);
  requests[0].finish();
  assert.equal((await survivor).coalesced,true);
  assert.equal(requests.length,1);
  assert.equal(decisionPool.stats().abortedQueued,1);
  assert.equal(decisionPool.stats().abortedActive,1);
});

test('the last subscriber aborts the transport and one run signal can cancel many queued votes', async () => {
  const decisionPool = createDecisionPool({concurrency:1,coalesce:true});
  const {requests,fetchImpl} = transport();
  const stop = new AbortController();
  const votes = Array.from({length:24},(_,i)=>assert.rejects(decide({...base,decisionPool,fetchImpl,
    signal:stop.signal,instructions:'Question '+i}),{name:'AbortError'}));
  await turn();
  assert.equal(decisionPool.stats().queued,23);
  stop.abort();
  await Promise.all(votes);
  await turn();
  assert.equal(requests.length,1);
  assert.equal(requests[0].signal.aborted,true);
  assert.equal(decisionPool.stats().cancelledRequests,1);
  assert.equal(decisionPool.stats().inFlight,0);
  assert.equal(decisionPool.stats().queued,0);
});

test('an explicit alternate transport and opt-out keep separate even when the model is the same', async () => {
  const {requests,fetchImpl} = transport();
  const decisionPool = createDecisionPool({coalesce:true,concurrency:4});
  const a = {...base,decisionPool,fetchImpl};
  const votes = [
    decide({...a,provider:'openai',openaiRoute:'openrouter'}),
    decide({...a,provider:'openrouter',routerModel:'openai/gpt-6-luna-decisions'}),
  ];
  const independent = {...a,decisionPool:createDecisionPool({concurrency:4})};
  votes.push(decide(independent),decide(independent));
  await turn();
  assert.equal(requests.length,4);
  assert.equal(requests[0].url,requests[1].url);
  assert.deepEqual(requests[0].body,requests[1].body);
  for (const request of requests) request.finish();
  assert((await Promise.all(votes)).every(reply=>reply.requestIssued));
});

test('a surviving queued waiter owns the request when the original waiter cancels', async () => {
  const {requests,fetchImpl} = transport();
  const decisionPool = createDecisionPool({concurrency:1,coalesce:true});
  const a = {...base,decisionPool,fetchImpl};
  const first = decide(a);
  let attempts = 0;
  const stop = new AbortController();
  const queued = {...a,instructions:'New question'};
  const cancelled = assert.rejects(decide({...queued,signal:stop.signal}),{name:'AbortError'});
  const surviving = decide({...queued,onRequest:()=>attempts++});
  await turn();
  assert.equal(decisionPool.stats().queued,1);
  stop.abort();
  await cancelled;
  requests[0].finish();
  await first;
  await turn();
  assert.equal(requests.length,2);
  requests[1].finish();
  assert.equal((await surviving).requestIssued,true);
  assert.equal(attempts,1);
});


test('idle waits for transport cleanup after active and queued callers have cancelled', async () => {
  const decisionPool = createDecisionPool({concurrency:1});
  const stop = new AbortController();
  const cleanup = Promise.withResolvers();
  async function fetchImpl(_url,{signal}) {
    try {
      await new Promise((_,reject) => {
        signal.addEventListener('abort',() => reject(signal.reason),{once:true});
      });
    } finally {
      await cleanup.promise;
    }
  }
  const a = {...base,decisionPool,fetchImpl,signal:stop.signal};
  const votes = [decide(a),decide(a)].map(result => assert.rejects(result,{name:'AbortError'}));
  await turn();
  assert.equal(decisionPool.stats().inFlight,1);
  assert.equal(decisionPool.stats().queued,1);
  assert.equal(getEventListeners(stop.signal,'abort').length,1);
  const idle = decisionPool.onIdle();
  assert.equal(decisionPool.onIdle(),idle);
  let settled = false;
  const done = idle.then(() => { settled = true; });
  stop.abort();
  await Promise.all(votes);
  await turn();
  assert.equal(settled,false);
  assert.equal(getEventListeners(stop.signal,'abort').length,0);
  assert.equal(decisionPool.stats().queued,0);
  assert.equal(decisionPool.stats().inFlight,1);
  cleanup.resolve();
  await done;
  assert.equal(decisionPool.stats().inFlight,0);
  assert.equal(decisionPool.stats().cancelledRequests,1);
  await decisionPool.onIdle();
});
