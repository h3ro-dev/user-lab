// A provider can nominate one of the offered choices. It cannot supply executable steps.
export const providers = Object.freeze({
  gemini: {key:'GEMINI_API_KEY', model:'gemini-decision-1', url:'https://generativelanguage.googleapis.com/v1beta/decisions'},
  jev: {key:'TYPESAFE_API_KEY', model:'jev-1.14.0', url:'https://api.typesafe.ai/v1/systemone'},
  openai: {key:'OPENAI_API_KEY', model:'gpt-6-luna', url:'https://api.openai.com/v1/decisions'}
});

export function payload({provider, state = {}, instructions, criteria, image}) {
  const model = providers[provider]?.model;
  const data = image?.toString('base64');
  const input = JSON.stringify(state);
  const question = {type:'choice', instructions, criteria};
  switch (provider) {
    case 'gemini':
      return {model, input:data ? [{type:'image', mime_type:'image/png', data}] : input,
        questions:{answer:question}};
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

export async function decide(request) {
  const {provider, criteria, signal, image, onRequest, fetchImpl = fetch} = request;
  const config = Object.hasOwn(providers,provider) && providers[provider];
  if (!config) throw new Error('Unknown decision provider.');
  const key = process.env[config.key]?.trim();
  if (!key) throw new Error('Set '+config.key+' to use '+provider+'.');
  const body = payload(request);
  const headers = {'content-type':'application/json'};
  if (provider === 'gemini') headers['x-goog-api-key'] = key;
  else headers.authorization = 'Bearer '+key;
  if (provider === 'jev' && image) headers['TypeSafe-Danger-Zone-Images'] = 'true';
  signal?.throwIfAborted();
  const start = performance.now();
  const timeout = AbortSignal.timeout(20000);
  onRequest?.();
  let response, reply;
  try {
    response = await fetchImpl(config.url, {method:'POST', redirect:'error', headers,
      body:JSON.stringify(body), signal:signal ? AbortSignal.any([signal, timeout]) : timeout});
    reply = await response.json().catch(()=>null);
  } catch {
    signal?.throwIfAborted();
    throw new Error(provider+(timeout.aborted ? ' request timed out.' : ' connection failed.'));
  }
  const ms = Math.round(performance.now()-start);
  if (!response.ok) {
    // Never copy a service's raw errors into a report. They may quote the submitted data.
    const error = reply?.error;
    const reason = error?.message?.includes?.('api.decisions.write') ? ' (missing api.decisions.write)'
      : ['credit_balance_exhausted','insufficient_quota','rate_limit_exceeded','invalid_api_key'].includes(error?.code)
      ? ' ('+error.code+')' : '';
    throw new Error(provider+' returned HTTP '+response.status+reason+'.');
  }
  const answer = provider === 'openai' ? reply?.answers?.find?.(v=>v.name==='answer') : reply?.answers?.answer;
  if (answer?.type === 'refusal') throw new Error(provider+' declined the question.');
  if (typeof answer?.choice !== 'string' || !Object.hasOwn(criteria, answer.choice)) {
    throw new Error(provider+' did not select an offered choice.');
  }
  const tokens = reply.usage?.total_input_tokens ?? reply.usage?.input_tokens;
  return {provider, model:body.model, choice:answer.choice, ms,
    ...(Number.isFinite(answer.confidence) ? {confidence:answer.confidence} : {}),
    ...(Number.isFinite(tokens) ? {inputTokens:tokens} : {})};
}
