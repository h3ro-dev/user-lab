import {setTimeout as delay} from 'node:timers/promises';

// Re-ask a transiently unavailable service once, before any browser action.
export async function requestDecision(request, ask, summary, signal) {
  try { return await ask(request); }
  catch (error) {
    signal?.throwIfAborted();
    if (!/\bHTTP (?:502|503|504|529)\b/.test(error.message)) throw error;
    summary.serviceEvents.push({provider:request.provider, type:'retry', detail:error.message});
    await delay(250,undefined,{signal});
    return ask(request);
  }
}

// Both primary proposals see the same untouched question. A third opinion is
// useful only on a disagreement. No proposed answer is a browser assertion.
export async function consult(request, ask, summary, signal) {
  const tryProvider = async provider => {
    try { return await ask({...request,provider}); }
    catch (error) {
      signal?.throwIfAborted();
      summary.serviceEvents.push({provider,type:'unavailable',detail:error.message});
      return {provider,unavailable:true};
    }
  };
  const start=performance.now();
  const votes=await Promise.all(['gemini','jev'].map(tryProvider));
  const [google,jev]=votes;
  let chosen,reason;
  if (google.unavailable && jev.unavailable) throw Error('Google and Jev were unavailable. No control was chosen.');
  if (google.unavailable || jev.unavailable) {
    chosen=google.unavailable ? jev : google;
    reason='one available proposal';
  } else if (google.choice===jev.choice) {
    chosen=google;
    reason='agreement';
  } else {
    const third=await tryProvider('openai');
    votes.push(third);
    chosen=third.unavailable ? google : third;
    reason=third.unavailable ? 'Google fallback after disagreement' : 'OpenAI on disagreement';
  }
  return {...chosen,votes,reason,ms:Math.round(performance.now()-start)};
}
