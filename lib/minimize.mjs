import {digest} from './browser.mjs';

// For an action assertion, compare the failing transition, UI check and
// assertion text. Keep expected and received values. Poll counts and handles
// below Playwright's call log can vary independently of the failure.
export function symptom(result,moves){
  const issue=result?.issues?.[0];
  const action=moves?.[result?.simulation?.verified];
  if(result?.status!=='fail'||!action||issue?.type!=='Outcome')return null;
  return digest([action,issue.step,issue.detail.split('\nCall log:')[0].trim()]);
}
function* shorter(moves){
  // Drop closed loops, trying the largest first. Keep the failing edge.
  for(let length=moves.length-1;length>=1;length--){
    for(let i=0;i+length<moves.length;i++){
      if(moves[i].from===moves[i+length].from)yield [...moves.slice(0,i),...moves.slice(i+length)];
    }
  }
}
export async function minimize(job,first,recheck,attempt,signal){
  const signature=symptom(first,job.moves);
  if(!signature||symptom(recheck,job.moves)!==signature)return;
  const originalLength=first.simulation.verified+1;
  const seen=new Set([job.pathId]);
  const summary={originalLength,planned:job.moves.length,signature,trials:[],extraSessions:0};
  let best=job;
  async function matches(moves){
    const pathId=digest(moves);
    if(seen.has(pathId)||signal?.aborted)return false;
    seen.add(pathId);
    const candidate={...job,pathId,moves,repeatPath:false};
    delete candidate.id;
    candidate.id='simulate-'+digest(candidate);
    const trial={id:candidate.id,pathId,length:moves.length,statuses:[]};
    summary.trials.push(trial);
    for(const i of [1,2]){
      if(signal?.aborted)return false;
      const result=await attempt(candidate,i);
      summary.extraSessions++;
      trial.statuses.push(result.status);
      if(result.simulation?.verified!==moves.length-1||symptom(result,moves)!==signature)return false;
    }
    trial.confirmed=true;
    best=candidate;
    return true;
  }
  // A failure stops the original test. Also verify its truncated path alone.
  const prefix=job.moves.slice(0,originalLength);
  if(prefix.length<job.moves.length)await matches(prefix);
  while(!signal?.aborted){
    let improved=false;
    for(const next of shorter(best===job?prefix:best.moves)){
      if(await matches(next)){improved=true;break}
      if(signal?.aborted)break;
    }
    if(!improved)break;
  }
  if(best!==job)summary.replay='cases/'+best.id+'.json';
  summary.shortest=best===job?originalLength:best.moves.length;
  return {summary,job:best};
}
