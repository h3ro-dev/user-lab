import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {overview,timing,display,coverage,groupSignals,signals,priority,pctl} from './summary.mjs';
import {escape as h,replay,runLabel,duration,paths,developerReport} from './developer.mjs';
import {simulationStats} from './simulate.mjs';
import {sizes,write} from './browser.mjs';

const asset=f=>readFileSync(new URL('./'+f,import.meta.url),'utf8');
const fmt=n=>n.toLocaleString('en-US');
const pip=status=>`<span class="pip ${h(status)}">${h(status)}</span>`;
const table=(headers,rows)=>`<div class="table" tabindex="0" role="region" aria-label="${h(headers[0])} table">
  <table><thead><tr>${headers.map(t=>`<th scope="col">${h(t)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(s=>`<td>${s}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const bar=(n,d)=>`<span class="track" aria-hidden="true"><span style="width:${d?Math.min(100,Math.round(n/d*100)):0}%"></span></span>`;
const badge=(label,value,state='')=>`<div><b class="${state}">${h(value)}</b><span>${h(label)}</span></div>`;
const ms=n=>n==null?'—':fmt(n);
const shell=(out,r)=>`<div class="row"><code>${h(replay(out,r))}</code><button class="copy">Copy command</button></div>`;
const product=(d,id)=>h(display(id,d));
function simSection(data,stats){
  if(!stats.length)return '';
  return `<section id="simulation"><h2>Simulated sessions</h2>
  <p>Each action has an expected outcome. The runner varies their order and checks the resulting screen before continuing. A pair is two consecutive actions in one session.</p>
  ${table(['Product','Browser and screen','Sessions','Distinct paths','Checks passed / planned','State changes covered','Pairs covered'],stats.map(g=>[
    product(data,g.product),h(g.browser+' · '+g.device),fmt(g.sessions),fmt(g.paths),
    fmt(g.verified)+' / '+fmt(g.attempts),g.edges.length+' / '+g.model.actions,g.pairs+' / '+g.model.pairs
  ]))}
  <p class="note">Coverage counts only completed checks. Staying in the same state, such as after a reload, can be a valid action. Totals describe the actions in the model. <a href="simulation.json">View action evidence</a></p>
  </section>`;
}
function phaseSection(data){
  const groups=new Map();
  function add(target,view,phase){
    if(phase.kind==='step'||!Number.isFinite(phase.ms))return;
    const key=JSON.stringify([target,view,phase.kind,phase.name]);
    if(!groups.has(key))groups.set(key,{target,view,phase,values:[],failed:0});
    const group=groups.get(key);
    if(phase.status==='pass')group.values.push(phase.ms);
    else group.failed++;
  }
  for(const phase of data.performance?.phases??[])add(null,'Run',phase);
  for(const row of data.rows){
    for(const phase of row.performance?.phases??[])add(row.target,row.browser+' · '+row.device,phase);
  }
  if(!groups.size)return '';
  const body=values=>table(['Surface','Browser and view','Phase','Completed','Failed','p50 ms','p95 ms'],values.map(g=>[
    g.target?product(data,g.target):'Shared',h(g.view),h(g.phase.name),g.values.length,g.failed,
    ms(pctl(g.values,.5)),ms(pctl(g.values,.95))
  ]));
  const user=[],system=[];
  for(const group of groups.values()){
    (['screen','action','navigation'].includes(group.phase.kind)?user:system).push(group);
  }
  return `<section id="phases"><h2>Screen and action times</h2>
    <p>Screen timing ends when the required control or state is visible. Reload timing also shows when the document is ready. Percentiles use completed measurements from the first attempt. Phases can overlap.</p>
    ${user.length?body(user):''}
    ${system.length?`<details><summary>Startup, screenshots and cleanup</summary>
      ${Number.isFinite(data.startupMs)?`<p>Startup ${duration(data.startupMs)} · cleanup ${duration(data.cleanupMs)}</p>`:''}
      ${body(system)}</details>`:''}
  </section>`;
}
function timingSection(data){
  if(!data.rows.length)return '';
  const rows=timing(data),max=Math.max(...rows.map(r=>r.p95));
  return `<section id="timing"><h2>Time to first use</h2>
  <p>Milliseconds from navigation to the first control or heading required by the scenario. Phone sizes use browser emulation.</p>
  ${table(['Build and surface','Engine','View','Samples','Missing','TTFB p50','FCP p50','Ready p50','Ready p95','Max'],rows.map(r=>[
    product(data,r.target)+(r.interrupt?' · 503':''),h(r.browser),h(r.device),r.n,r.missing,ms(r.ttfb),ms(r.fcp),ms(r.p50),ms(r.p95)+bar(r.p95,max),ms(r.max)
  ]))}
  <p class="note">Nearest-rank percentiles use the available samples. With fewer than 20 samples p95 is the maximum. A dash means the browser had no measurement at the checkpoint. These lab timings include local worker contention.</p></section>`;
}
function timingChanges(t){
  if(!t?.rows?.length)return '';
  const change=val=>ms(val.before)+' → '+ms(val.after)+' ('+(val.ms>0?'+':'')+ms(val.ms)+')';
  const ordered=t.rows.slice().sort((a,b)=>b.p95.ms-a.p95.ms);
  return `<h3>Matched timings</h3>
    <p>Milliseconds before → after (change), sorted by the largest p95 increase. Each pair passed on both builds. Only repeated matching checkpoints appear.</p>
    ${t.changed.length?'<p class="help">Conditions differed for '+h(t.changed.join(', '))+'. Recheck under the same conditions before attributing a change to the build.</p>':''}
    ${table(['Product and case','Browser and layout','Checkpoint','Pairs','Median (ms)','p95 (ms)'],ordered.map(r=>[
      h(r.product+' · '+r.scenario),h([r.browser,r.device,r.theme].filter(Boolean).join(' · ')),h(r.checkpoint),r.n,change(r.p50),change(r.p95)
    ]))}
    <p class="note">With fewer than 20 pairs p95 is the maximum. Differences reflect the local test environment and run order too.</p>`;
}
function changes(c){
  if(!c)return '';
  const t=c.totals;
  const intro=`${c.matched} matching cases · ${t.recovered} recovered · ${t.regression} new failures · ${t.cleared} reviews cleared · ${t.changed} other changes`;
  const context=`${c.same} unchanged · ${c.unmatched} only in this selection · ${c.omitted} prior cases outside this comparison.`;
  return `<section id="changes"><h2>Compared with the selected run</h2><p>${h(intro)}</p>
  ${c.complete?'':'<p class="help">At least one run is incomplete. Interpret changes as provisional.</p>'}
  ${c.transitions.length?table(['Case','Browser','Layout','Previous','Current'],c.transitions.map(t=>[
    `<a href="#${h(t.id)}">${h(t.title)}</a>`,h(t.browser),h(t.device),pip(t.before),pip(t.after)])):''}
  <p class="muted">${h(context)} <a href="changes.json">Comparison data</a></p>${timingChanges(c.timing)}</section>`;
}

function loadSection(data){
  if(!data.load?.length)return '';
  return `<section id="load"><h2>HTTP load</h2><p>Each iteration requests two local resources and checks the response content. Request counts exclude browser traffic.</p>
    ${table(['Target','Status','Users','Pairs','Requests','Checks','Req/s','p50 ms','p95 ms','p99 ms'],data.load.map(l=>[
      `<a href="k6-${h(l.product)}.json">${h(l.scope)}</a>`,pip(l.status),l.vus,fmt(l.completed)+' / '+fmt(l.requested),fmt(l.requests),
      (l.checkRate*100).toFixed(2)+'%',l.rate.toFixed(1),l.p50.toFixed(2),l.p95.toFixed(2),l.p99.toFixed(2)
    ]))}
    <p class="note">${data.options.p95?'Configured p95 below '+data.options.p95+' ms. ':''}These measurements cover only the two declared local reads on this machine.</p></section>`;
}
function coverageSection(data,scopes){
  if(!scopes.length)return '';
  const selected=scopes.reduce((n,c)=>n+c.roots.exercised,0),eligible=scopes.reduce((n,c)=>n+c.roots.eligible,0);
  const n=field=>fmt(scopes.reduce((s,c)=>s+c.actions[field],0));
  const follow=data.extension;
  const extra=follow?`<p><strong>Continuing ${h(follow.from)}</strong> · The earlier map identified ${n('prior')} attempted paths. ${n('untried')} of the ${n('selected')} targets selected here were untried in their recorded state. ${n('matched')} actions completed from the expected state. They included ${n('newKeys')} distinct controls the planner had never selected in these roles and layouts.</p>
    <p class="note">Only this run contributes results. The inventory includes previously seen states used for planning. Controls are matched by role, label, interaction and position among identical labels. ${follow.changed.length?'The installed build changed for '+follow.changed.map(t=>product(data,t)).join(', ')+'.':''}</p>`:'';
  return `<section id="coverage"><h2>Control coverage</h2>${extra}
    <p>${selected} of ${eligible} eligible starting controls exercised. Each role, browser, screen size and observed state has its own count. Actions count only when they completed from the matching state. An interaction can still reveal an error.</p>
    ${table(['Product and start','Engine','View','Eligible at start','Exercised','Skipped','State changes¹','Max depth','States seen','All states²'],scopes.map(c=>[
      product(data,c.product)+' · '+h(c.start),h(c.browser),h(c.device),c.roots.eligible,
      c.roots.exercised+bar(c.roots.exercised,c.roots.eligible),c.roots.skipped,c.drift,c.maxDepth,c.stateCount,c.total.exercised+' / '+fmt(c.total.eligible)
    ]))}
    <p class="note">¹ A changed source state during replay can leave an action uncredited. ² Includes controls in new states at the depth or path limit. The denominator covers only observed states. <a href="coverage.json">Control inventory</a></p>
    ${scopes.map(c=>{
      const list=c.items.filter(e=>e.root&&!e.tested);
      if(!list.length)return '';
      return `<details><summary><strong>${product(data,c.product)} · ${h(c.start)} · ${h(c.browser)} · ${h(c.device)}</strong>${list.length} skipped or unconfirmed</summary><div class="body"><ul>${list.map(e=>`<li>${h(e.item.label)} · ${h(e.item.skip||(e.planned?'attempted, source state or result differed':follow?'not sampled again':'outside budget'))}</li>`).join('')}</ul></div></details>`
    }).join('')}
  </section>`;
}
function findings(data,out){
  const groups=groupSignals(data);
  if(!groups.length)return '';
  return `<section id="findings"><h2>Findings</h2><p>Grouped by build and symptom. An automated flag calls for investigation. The case log retains every attempt.</p>
    <div class="findings">${groups.map(g=>`<details><summary>${pip(g.status)}<strong>${product(data,g.target)} · ${h(g.title)}</strong><span class="meta">${h(g.type)} · ${g.rows.length} ${g.rows.length===1?'case':'cases'}</span></summary>
      <div class="body"><pre>${h(g.detail)}</pre>
      ${g.rule?`<p>${h(g.rule.impact)} · ${h(g.rule.affected)} affected in the first sample</p><ul>${g.rule.examples.map(e=>`<li><code>${h(e.selector)}</code> · ${h(e.detail)}</li>`).join('')}</ul>`:''}
      <div class="links">${g.rows.map(r=>`<a href="#${h(r.id)}">${h(runLabel(r))} · ${h(r.id.slice(-6))}</a>`).join('')}</div>
      ${shell(out,g.rows[0])}</div></details>`).join('')}</div></section>`;
}

function learning(r) {
  if (!r.learning && !r.programFile) return '';
  const s = r.learning ?? {};
  const recheck = r.recheck?.learning;
  const providerName = id => ({gemini:'Gemini',jev:'Jev',openai:'OpenAI',openrouter:'OpenRouter'})[id] ?? id;
  const votes = (s.decisions ?? []).filter(decision => decision.votes?.length);
  const responses = [...(s.decisions ?? []).flatMap(row=>row.votes ?? [row]),...(s.reviews ?? [])];
  const models = [...new Set(responses.filter(row=>row.model).map(row=>
    (row.servedModel ?? row.model)+((row.transport==='openrouter'||row.provider==='openrouter')?' via OpenRouter':'')))];
  const events = s.serviceEvents ?? [];
  const hosted = responses.filter(row=>Number.isFinite(row.queueMs));
  const shared = hosted.filter(row=>row.coalesced).length;
  const longestQueue = Math.max(0,...hosted.map(row=>row.queueMs));
  return `<h3>Journey learning</h3><p>${h(s.status)} · ${h(s.actions ?? 0)} actions · ${h(s.calls ?? 0)} model calls${recheck?` · fresh replay ${h(recheck.status)}, ${h(recheck.calls ?? 0)} model calls`:''}</p>
    ${models.length?'<p>Models used · '+models.map(name=>h(name)).join(', ')+'</p>':''}
    ${hosted.length?`<p>Hosted responses · ${fmt(shared)} shared · Longest queue wait ${fmt(longestQueue)} ms</p>`:''}
    ${s.provider==='consult'?'<p>Exploration provider · Consult</p>':''}
    ${votes.length?`<h4>Consult decisions</h4><ol>${votes.map(decision=>`<li><strong>${h(decision.choiceLabel ?? decision.choice)}</strong> · ${h(decision.reason)}
      <ul>${decision.votes.map(vote=>`<li>${h(providerName(vote.provider))} · ${h(vote.unavailable ? 'Unavailable' : vote.choiceLabel ?? vote.choice)}</li>`).join('')}</ul></li>`).join('')}</ol>`:''}
    ${events.length?`<h4>Provider service events</h4><ul>${events.map(event=>`<li>${h(providerName(event.provider))} · ${h(event.type)} · ${h(event.detail)}</li>`).join('')}</ul>`:''}
    ${r.libraryId?'<p>Saved to the local program library.</p>':''}
    ${r.programFile?`<p><a download href="${h(r.programFile)}">Download compiled journey</a></p>`:''}`;
}
function evidence(row){
  const files=paths(row),pics=files.filter(f=>f.endsWith('.png')),links=files.filter(f=>f.endsWith('.zip')||f.endsWith('/learning.json'));
  const label=f=>(f.includes('-2/')?'Recheck · ':'')+f.split('/').pop();
  return (pics.length?`<div class="row">${pics.map(f=>`<figure><a href="${h(f)}"><img loading="lazy" alt="${h(row.title+' · '+label(f))}" src="${h(f)}"><figcaption>${h(label(f))}</figcaption></a></figure>`).join('')}</div>`:'')+
    `<div class="links"><a href="cases/${h(row.id)}.json">Replay input</a><a href="cases/${h(row.id)}.result.json">Case data</a>
    ${links.map(f=>`<a download href="${h(f)}">${h(label(f))}</a>`).join('')}</div>`;
}
function caseItem(d,r,out){
  const view=sizes[r.device]||{};
  const metrics=Object.entries(r.metrics).filter(([,v])=>v!=null).map(([k,v])=>h(k)+' '+h(typeof v==='object'?JSON.stringify(v):v)).join(' · ');
  return `<details class="case" id="${h(r.id)}" data-product="${h(r.target)}" data-device="${h(r.device)}" data-status="${h(r.status)}" data-suite="${h(r.suite)}">
    <summary>${pip(r.status)}<strong>${h(r.title)}</strong><span class="meta">${product(d,r.target)} · ${h(runLabel(r))}</span><span class="metric">${duration(r.durationMs)}</span></summary>
    <div class="body"><div class="muted">${h(r.suite)} · ${h(r.id)} · seed ${h(r.seed)} · ${h(r.browser)} ${h(r.version)} · ${h(view.width)} × ${h(view.height)} · ${h(d.sites[r.target]?.revision?.slice(0,12))}</div>
    ${r.recheck?`<p class="help">The fresh browser session returned <b>${h(r.recheck.status)}</b> after ${duration(r.recheck.durationMs)}.</p>`:''}
    ${signals(r).map(i=>`<div><h3>${h(i.type)} · ${h(i.title)}</h3><pre>${h(i.detail)}</pre></div>`).join('')}
    ${r.audit?`<p>${r.audit.passes} rules passed · ${r.audit.incomplete} inconclusive · ${r.audit.violations.length} violations</p>
      ${r.audit.violations.map(v=>`<div><b>${h(v.id)} · ${h(v.impact)} · ${v.affected} affected</b><ul>${v.examples.map(e=>`<li><code>${h(e.selector)}</code> · ${h(e.detail)}</li>`).join('')}</ul></div>`).join('')}`:''}
    ${r.reduction?`<p class="help">First failure at action ${r.reduction.originalLength}. Shortest confirmed sequence · ${r.reduction.shortest} actions. ${r.reduction.extraSessions} extra sessions used for reduction, counted separately.</p>`:''}
    ${r.reduction?.replay?`<h3>Replay a shorter example</h3><a href="${h(r.reduction.replay)}">Download input</a>${shell(out,{id:r.reduction.replay.split('/').pop().slice(0,-5)})}`:''}
    ${r.moves?`<p>Simulated path · ${h(r.pathId)} · ${r.simulation?.verified??0} / ${r.moves.length} actions verified</p>
    <p>${h([r.model.initial,...r.moves.map(m=>m.action)].join(' → '))}</p>`:''}
    <h3>Actions and checks</h3><ol>${r.steps.map(s=>`<li class="${s.failed?'fail':''}">${h(s.label)} <small>· ${duration(s.ms)}</small></li>`).join('')}</ol>
    ${r.notes?.some(n=>n.type==='console'&&n.step)?`<h3>Console context</h3><ul>${r.notes.filter(n=>n.type==='console'&&n.step).map(n=>`<li>${h(n.step)} · ${duration(n.atMs)} · ${h(n.source||'browser console')}<pre>${h(n.detail)}</pre></li>`).join('')}</ul>`:''}
    ${r.interruptions?.map(i=>`<p>Interrupted ${h(i.path)} · ${h(i.reads)} ${h(i.method||'GET')} requests · injected ${h(i.simulated.join(', '))}</p>`).join('')??''}
    ${r.transition?`<div class="muted">Control ${h(r.transition.control)} · ${h(r.transition.via??'interaction')} · ${h(r.transition.from)} → ${h(r.transition.to)}${r.transition.movedFocus?' · Focus moved to '+h(r.transition.movedFocus):''}${r.transition.scrolledPx?' · Scrolled '+h(r.transition.scrolledPx)+' px':''}</div>`:''}
    <p class="muted">${r.network.requests} requests · ${metrics}</p>
    ${r.network.longest?.length?`<p class="muted">Longest completed requests · ${r.network.longest.slice(0,3).map(x=>h(x.method+' '+x.path+' '+duration(x.ms))).join(' · ')}</p>`:''}
    ${learning(r)}${evidence(r)}${shell(out,r)}</div>
  </details>`;
}
function caseList(data,out,counts){
  if(!data.rows.length)return '';
  const select=(field,key,label)=>`<select aria-label="${label}" data-field="${field}"><option value="">All ${label}</option>
    ${[...new Set(data.rows.map(r=>r[key]))].map(s=>`<option value="${h(s)}">${field==='product'?product(data,s):h(s)}</option>`).join('')}</select>`;
  return `<section id="cases"><h2>Case log</h2><p>Expand a case for the exact steps, measurements and replay command.</p>
    <div class="filters"><input id="search" type="search" aria-label="Search the case log" placeholder="Find an action, issue or ID">
      ${select('product','target','builds')}${select('suite','suite','suites')}${select('device','device','views')}</div>
    <div class="filters"><button data-filter="all" aria-pressed="true">All</button>
      ${priority.filter(s=>counts[s]).map(s=>`<button data-filter="${s}" aria-pressed="false">${s[0].toUpperCase()+s.slice(1)} <b>${counts[s]}</b></button>`).join('')}
      <span id="showing" role="status" class="muted"></span></div>
    <div class="rows">${[...data.rows].sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status)).map(r=>caseItem(data,r,out)).join('')}</div></section>`;
}

export function runCard(data){
  const {counts,verdict,requests,complete,problems}=overview(data);
  const fields=['suite','app','devices','browsers','provider','reviewer','seed','rerun','replay','shard','jobs','providerJobs','coalesce-decisions','depth','steps','repeat','extend'];
  const options=Object.fromEntries(fields.map(k=>[k,data.options[k]]));
  return {started:data.started,wallMs:data.wallMs,startupMs:data.startupMs,cleanupMs:data.cleanupMs,cleanupErrors:data.cleanupErrors,worker:data.environment?.worker,options,complete,counts,verdict,requests,problems,
    ...(data.decisionRequests ? {decisionRequests:data.decisionRequests} : {}),
    maps:data.coverage?.length??0,tests:data.rows.length,flags:data.rows.filter(r=>r.status!=='pass').length,
    products:[...new Set(Object.keys(data.sites).map(p=>display(p,data)))],
    builds:Object.values(data.sites).map(s=>s.revision?.slice(0,10))};
}
export function report(data,out) {
  developerReport(data,out);
  if(data.comparison)write(join(out,'changes.json'),data.comparison);
  const {counts,verdict,requests,complete,problems}=overview(data);
  const simulations=simulationStats(data);
  if(simulations.length)write(join(out,'simulation.json'),simulations);
  const scopes=coverage(data);
  if(scopes.length)write(join(out,'coverage.json'),scopes);
  const o=data.options,local=new Date(data.started).toLocaleString('en-US',{timeZone:'UTC',dateStyle:'medium',timeStyle:'short'});
  const phases=phaseSection(data);
  const html=`<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${h(verdict)} · User Lab</title><link rel="icon" href="data:,">
    <style>${asset('report.css')}</style></head><body>
    <header><nav aria-label="Run artifacts"><div class="row"><span class="mark" aria-hidden="true"></span><strong>User Lab</strong></div>
    <div class="links">${data.rows.length?'<a href="#cases">Case log</a>':''}${phases?'<a href="#phases">Timings</a>':''}<a href="DEV.md">Developer notes</a><a href="results.json">JSON</a><a href="junit.xml">JUnit</a></div></nav></header>
    <main><div class="hero"><div class="label">Test run · ${h(local)} UTC</div>
    <h1>${h(verdict)}</h1><p>${h([...new Set(Object.keys(data.sites).map(p=>display(p,data)))].join(' + '))} · ${h(o.suite||'selected journeys')}</p>
    <div class="meta"><span>${duration(data.wallMs)} ${data.environment?.worker?'on '+h(data.environment.worker):'total'}</span>${data.environment?.worker?`<span>${duration(data.environment.elapsedWithTransferMs)} with transfer</span>`:''}<span>${data.shards?data.environment.shards.map(s=>s.jobs).join(" + ")+" workers across "+data.shards.received+" of "+data.shards.expected+" shards":o.jobs+" browser workers"}</span><span>Seed ${h(o.seed)}</span>
    ${o.shard?`<span>Shard ${h(o.shard)}</span>`:''}${o.replay?'<span>Recorded replay</span>':''}</div></div>
    <div class="kpis">${data.rows.length?badge('Browser cases',fmt(data.rows.length))+badge('Passed',fmt(counts.pass),'pass')+badge('Failed',counts.fail,counts.fail?'fail':'')+
      badge('Unstable',counts.unstable,counts.unstable?'unstable':'')+badge('Incomplete',counts.incomplete,counts.incomplete?'incomplete':'')+badge('Review',counts.review,counts.review?'review':''):''}
      ${data.load?.length?badge('HTTP requests',fmt(requests))+badge('Load tests passed',data.load.filter(l=>l.status==='pass').length+' / '+data.load.length):''}</div>
    ${data.decisionRequests?`<div class="meta"><span>Hosted decisions · ${fmt(data.decisionRequests.requests)} requests · ${fmt(data.decisionRequests.shared)} joined a pending vote · peak ${fmt(data.decisionRequests.peakInFlight)} of ${fmt(data.decisionRequests.concurrency)} simultaneous requests</span></div>`:''}
    ${data.shards?.missing.length?'<div class="help">Missing shards · '+h(data.shards.missing.join(', '))+'</div>':''}
    ${!complete?'<div class="help">Partial run. The last saved checkpoint may omit work in progress.</div>':''}
    <div class="meta">${Object.entries(data.sites).map(([id,s])=>`<span><b>${product(data,id)}</b> · ${h(s.mode)} · <code title="${h(s.revision)}">${h(s.revision?.slice(0,12))}</code></span>`).join('')}</div>
    ${changes(data.comparison)}${findings(data,out)}${loadSection(data)}${coverageSection(data,scopes)}${simSection(data,simulations)}${timingSection(data)}${phases}${caseList(data,out,counts)}
    <footer>Browser cases use isolated sessions. A passing case establishes only the outcomes checked in its steps. Grouped findings · <a href="findings.csv">CSV</a> · <a href="findings.json">JSON</a></footer>
    </main><script>${asset('report-ui.js')}</script></body></html>`;
  writeFileSync(join(out,'report.html'),html);
  write(join(out,'run.json'),runCard(data));
  console.log(data.rows.length,'browser cases ·',counts.pass,'passed ·',problems,'failed, unstable or incomplete ·',counts.review,'for review ·',requests,'load requests');
  console.log(join(out,'report.html'));
}
