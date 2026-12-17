import {createHash} from 'node:crypto';
import {ballot,restoreChoice} from './ballot.mjs';
import {actionGuidance} from './guidance.mjs';

// A provider can nominate one of the offered choices. It cannot supply executable steps.
export const providers = Object.freeze({
  gemini: {key:'GEMINI_API_KEY', model:'gemini-decision-2', url:'https://generativelanguage.googleapis.com/v1beta/decisions'},
  jev: {key:'TYPESAFE_API_KEY', model:'jev-1.14.0', url:'https://api.typesafe.ai/v1/systemone'},
  openrouter: {key:'OPENROUTER_API_KEY', model:'google/gemini-decision-2', url:'https://openrouter.ai/api/v1/decisions'},
  openai: {key:'OPENAI_API_KEY', model:'gpt-6-luna', url:'https://api.openai.com/v1/decisions'}
});

export const googleModels = Object.freeze(['gemini-decision-1', 'gemini-decision-2']);

export function activeGoogleModel(override) {
  const model=override ?? process.env.USER_LAB_GOOGLE_MODEL ?? providers.gemini.model;
  if (!googleModels.includes(model)) throw new Error('Unknown Google decision model.');
  return model;
}

export function providerRoutes(keyFor,routerModel) {
  return {
    google:process.env.USER_LAB_GOOGLE_MODEL??providers.gemini.model,
    openrouter:routerModel??process.env.USER_LAB_OPENROUTER_MODEL??providers.openrouter.model,
    openaiRoute:process.env.USER_LAB_OPENAI_ROUTE??keyFor?.openaiRoute??'direct'
  };
}

export function payload({provider, state = {}, instructions, criteria, image, googleModel, inputText, routerModel}) {
  const model = provider === 'gemini' ? activeGoogleModel(googleModel)
    : provider === 'openrouter' ? routerModel ?? process.env.USER_LAB_OPENROUTER_MODEL ?? providers.openrouter.model
    : providers[provider]?.model;
  const data = image && Buffer.from(image).toString('base64');
  const input = inputText ?? JSON.stringify(state);
  const question = {type:'choice', instructions, criteria};
  switch (provider) {
    case 'gemini':
      return {model, input:data ? [{type:'image', mime_type:'image/png', data}] : input,
        questions:{answer:question}};
    case 'openrouter':
      if(typeof model!=='string'||!model.includes('/'))throw Error('Choose an OpenRouter Decisions model.');
      return {model,state:data?[{type:'image_url',image_url:{url:'data:image/png;base64,'+data}}]:inputText??state,questions:{answer:question}};
    case 'jev':
      return {model, ...(data ? {state:{screen:'user-lab-image'},
        assets:{'user-lab-image':{type:'image',format:'png',data_base64:data}}} : {state}),
        questions:{answer:question}};
    case 'openai':
      return {model, input:data ? [{role:'user', content:[{type:'input_image',
        image_url:'data:image/png;base64,'+data}]}] : input, questions:[{
          name:'answer', type:'choice', instructions,
          choices:Object.entries(criteria).map(([value, description])=>({value, description}))
        }]};
    default: throw new Error('Unknown decision provider.');
  }
}

async function send(request,body) {
  const {provider, signal, image, onRequest, decisionPool, fetchImpl = fetch} = request;
  signal?.throwIfAborted();
  const config = Object.hasOwn(providers,provider) && providers[provider];
  if (!config) throw new Error('Unknown decision provider.');
  const key = request.keyFor ? await request.keyFor(provider) : process.env[config.key]?.trim();
  if (!key) throw new Error('Set '+config.key+' to use '+provider+'.');
  const headers = {'content-type':'application/json'};
  if (provider === 'gemini') headers['x-goog-api-key'] = key;
  else headers.authorization = 'Bearer '+key;
  if (provider === 'jev' && image) headers['TypeSafe-Danger-Zone-Images'] = 'true';
  signal?.throwIfAborted();
  const serialized = JSON.stringify(body);
  const perform = async activeSignal => {
    activeSignal?.throwIfAborted();
    const start = performance.now();
    const timeout = AbortSignal.timeout(20000);
    let response, reply;
    try {
      response = await fetchImpl(config.url, {method:'POST', redirect:'error', headers,
        body:serialized, signal:activeSignal ? AbortSignal.any([activeSignal, timeout]) : timeout});
      reply = await response.json().catch(()=>null);
    } catch {
      activeSignal?.throwIfAborted();
      throw new Error(provider+(timeout.aborted ? ' request timed out.' : ' connection failed.'));
    }
    const ms = Math.round(performance.now()-start);
    if (!response.ok) {
      // Never copy a service's raw errors into a report. They may quote the submitted data.
      const error = reply?.error;
      const reason = error?.message?.includes?.('api.decisions.write') ? ' (missing api.decisions.write)'
        : error?.message?.includes?.('image moderation is not available') ? ' (image review unavailable on endpoint)'
        : ['credit_balance_exhausted','insufficient_quota','rate_limit_exceeded','invalid_api_key'].includes(error?.code)
        ? ' ('+error.code+')' : '';
      throw new Error(provider+' returned HTTP '+response.status+reason+'.');
    }
    const trace={};
    if(provider==='openrouter'){
      const id=body.model.replace(/:free$/,'');
      const served=reply?.model;
      if(typeof served!=='string'||(served!==body.model&&served!==id&&!(served.startsWith(id+'-')&&/^\d{8}$/.test(served.slice(id.length+1)))))throw Error('An unexpected model served the OpenRouter decision.');
      trace.servedModel=served;
      if(typeof reply.provider==='string')trace.upstream=reply.provider;
      if(Number.isFinite(reply.usage?.cost))trace.costUsd=reply.usage.cost;
    }
    const tokens = reply?.usage?.total_input_tokens ?? reply?.usage?.input_tokens;
    return {answers:reply?.answers,info:{provider,model:body.model,ms,...trace,
      ...(Number.isFinite(tokens)?{inputTokens:tokens}:{})}};
  };
  if (!decisionPool) {
    onRequest?.();
    return perform(signal);
  }

  // Compare the exact wire payload, effective route, and credential identity.
  // The digest stays in the pool and is discarded when the intent settles.
  const identity = decisionPool.stats().coalesce ? createHash('sha256')
    .update(JSON.stringify([request.routeIdentity ?? provider,request.intent ?? null,config.url,headers,serialized]))
    .digest('hex') : undefined;
  const {value,...timing} = await decisionPool.submit({key:identity,transport:fetchImpl,signal,onRequest},perform);
  const {costUsd,inputTokens,...info} = value.info;
  return {answers:value.answers,info:{...info,...timing,...(timing.requestIssued
    ? {...(costUsd === undefined ? {} : {costUsd}),...(inputTokens === undefined ? {} : {inputTokens})} : {})}};
}

function offered(provider,answer,criteria) {
  if (answer?.type === 'refusal') throw new Error(provider+' declined the question.');
  if (typeof answer?.choice !== 'string' || !Object.hasOwn(criteria, answer.choice)) {
    throw new Error(provider+' did not select an offered choice.');
  }
  return {choice:answer.choice,...(Number.isFinite(answer.confidence)?{confidence:answer.confidence}:{})};
}

export async function decide(request) {
  // Routing is explicit. Direct requests never migrate to another service after an error.
  const route=request.openaiRoute??providerRoutes(request.keyFor).openaiRoute;
  if(request.provider==='openai'&&!['direct','openrouter'].includes(route))throw Error('Unknown OpenAI route.');
  const viaRouter=request.provider==='openai' && route==='openrouter';
  if(viaRouter)request={...request,provider:'openrouter',routerModel:'openai/gpt-6-luna-decisions',routeIdentity:'openai-via-openrouter'};
  const {provider}=request;
  const action=request.intent==='action' && !request.image &&
    (provider==='jev'||provider==='openrouter'||(provider==='gemini' && activeGoogleModel(request.googleModel)==='gemini-decision-2'));
  const projection=action?ballot({...request,instructions:request.instructions+'\n'+actionGuidance}):null;
  let prepared=action?{...request,...projection}:request;
  const routerModel=request.routerModel??providerRoutes().openrouter;
  if(action && (provider==='jev'||(provider==='openrouter' && routerModel.startsWith('typesafe/jev-')))){
    prepared={...prepared,state:{screen:prepared.inputText},inputText:undefined};
  }
  const {info,answers}=await send(prepared,payload(prepared));
  const answer = provider === 'openai' ? answers?.find?.(v=>v.name==='answer') : answers?.answer;
  const vote={...info,...offered(provider,answer,prepared.criteria)};
  const result=action?{...restoreChoice(vote,projection.map),format:'actions-v2'}:vote;
  return viaRouter?{...result,provider:'openai',transport:'openrouter'}:result;
}

// One shared input. Each question is a separate choice. A result describes data only.
export async function decideTogether({input,questions,googleModel,provider='gemini',routerModel,...options}) {
  if(!['gemini','openrouter'].includes(provider))throw Error('Choose gemini or openrouter for a shared input.');
  const model=provider==='gemini'?activeGoogleModel(googleModel):
    routerModel??(googleModel?'google/'+activeGoogleModel(googleModel):providerRoutes().openrouter);
  if(provider==='openrouter'&&(typeof model!=='string'||!model.includes('/')))throw Error('Choose an OpenRouter Decisions model.');
  const entries=Object.entries(questions??{});
  if(!entries.length || entries.length>1000)throw Error('Supply 1 to 1,000 questions.');
  const specs=Object.fromEntries(entries.map(([id,q])=>{
    const criteria=q?.criteria, n=Object.keys(criteria??{}).length;
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(id)||typeof q?.instructions!=='string'||!q.instructions.trim()||
      typeof criteria!=='object'||Array.isArray(criteria)||n<2||n>255||
      !Object.values(criteria).every(v=>typeof v==='string'&&v.trim()))throw Error('Invalid choice question.');
    return [id,{type:'choice',instructions:q.instructions,criteria}];
  }));
  const shared=typeof input==='string'?input:[].concat(input??[]).map(part=>{
    if(typeof part==='string')return {type:'text',text:part};
    const {mimeType,data}=part??{};
    const type=mimeType==='application/pdf'?'document':mimeType?.split('/')[0];
    if(!['audio','video','document','image'].includes(type)||!mimeType?.includes('/')||
      !(data instanceof Uint8Array)||!data.byteLength)throw Error('Supply text or media bytes with a MIME type.');
    return {type,mime_type:mimeType,data:Buffer.from(data).toString('base64')};
  });
  if(!shared.length)throw Error('Supply a shared input.');
  const body={model,questions:specs};
  if(provider==='gemini')body.input=shared;
  else body.state=typeof shared==='string'?shared:shared.map(part=>{
    const {type,mime_type:mime,data}=part;
    if(type==='text')return part.text;
    const url='data:'+mime+';base64,'+data;
    if(type==='document')return {type:'file',file:{file_data:url,filename:'input.pdf'}};
    if(type==='audio')return {type:'input_audio',input_audio:{data,format:mime.split('/')[1]}};
    if(type==='video')return {type:'video_url',video_url:{url}};
    return {type:'image_url',image_url:{url}};
  });
  const {answers,info}=await send({...options,provider},body);
  return {...info,answers:Object.fromEntries(entries.map(([id,q])=>
    [id,offered(provider,Object.hasOwn(answers??{},id)?answers[id]:null,q.criteria)]))};
}
