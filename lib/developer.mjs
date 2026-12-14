import {join,relative,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFileSync} from 'node:fs';
import {display,groupSignals,hard,overview,signals} from './summary.mjs';

export const escape=value=>String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const shell=s=>"'"+s.replaceAll("'","'\\''")+"'";
const clean=s=>String(s??'').replace(/[\r\n]+/g,' ').replace(/([\\`*_{}[\]()#<>|])/g,'\\$1').trim();
export function replay(out,r){
  const file=relative(root,join(out,'cases',r.id+'.json'));
  return 'node cli.mjs --replay '+shell(file)+' --trace failures --shots';
}
export const paths=r=>[...(r.artifacts??[]),...(r.recheck?.artifacts??[])].filter(a=>/^[\w.-]+\/[\w-]+\.(png|zip|json)$/.test(a)&&!a.startsWith('.'));
export const runLabel=r=>[r.browser,r.device,r.theme].filter(Boolean).join(' · ');
export const duration=ms=>!Number.isFinite(ms)?'—':ms>=60000?Math.floor(ms/60000)+'m '+Math.floor(ms%60000/1000)+'s':ms>=1000?(ms/1000).toFixed(2)+' s':Math.round(ms)+' ms';
const entry=s=>String(s).replaceAll('`','ˋ');
const examples=rule=>rule?.examples?.map(e=>'  - `'+entry(e.selector)+'` '+clean(e.detail)).join('\n')||'';

// Keep multi-line descriptions in one spreadsheet cell. Prefix possible
// formulae in user-provided titles, selector values and error text.
export function csv(rows){
  const cell=value=>{
    const text=String(value??'').replace(/\u0000/g,'');
    const prefix=/^(?:[\t\r\n]|\s*[=+@\-＝＋＠－])/u.test(text)?"'":'';
    return '"'+prefix+text.replaceAll('"','""')+'"';
  };
  return rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}

export function developerReport(data,out){
  const groups=groupSignals(data);
  const {verdict,counts,requests}=overview(data);
  const md=['# '+verdict,'',
    data.started+' · '+data.rows.length+' browser cases · '+requests+' HTTP load requests',
    '',Object.entries(counts).map(([k,v])=>v+' '+k).join(' · '),'',
    'Open [the run report](report.html) for all steps and timings. Run commands from the user-lab directory.',
    'Download grouped browser findings as [CSV](findings.csv) or [JSON](findings.json).',
    '','## Builds','',...Object.entries(data.sites).map(([id,s])=>'- '+clean(display(id,data))+' · '+clean(s.mode)+' · `'+entry(s.revision)+'`')];
  if(data.rows.some(r=>r.moves))md.push('','[Simulated sessions](report.html#simulation) · [Action coverage](simulation.json)');
  if(data.coverage?.length){
    const depth=(data.options.depth||1)+1;
    const folder=shell(relative(root,out));
    md.push('','## Explore further','',
      'Use the saved map to prioritize untried controls in new browser sessions. Each starting view gets up to 12 more paths.',
      '','```sh','node cli.mjs --extend '+folder+' --depth '+depth+' --budget 12','```');
    if(data.extension)md.push('','This run used the map from '+clean(data.extension.from)+'. Only the new cases contribute test results.');
  }
  if(data.shards)md.push('',data.shards.received+' of '+data.shards.expected+' shards'+(data.shards.missing.length?' · missing '+data.shards.missing.join(', '):''));
  if(data.comparison){
    const c=data.comparison;
    md.push('','## Comparison with the selected run','',c.matched+' matching tests · '+c.totals.recovered+' recovered · '+c.totals.regression+' new failures · '+c.totals.cleared+' reviews cleared','',
      ...c.transitions.map(t=>'- ['+clean(t.title)+'](report.html#'+t.id+') · '+clean(t.browser)+' · '+clean(t.device)+' · '+t.before+' → '+t.after),
      '','[Comparison data](changes.json)');
    if(c.timing?.rows.length){
      md.push('','## Matched timings','',
        'Repeated checkpoints that passed in both runs, sorted by the largest p95 increase. Values are milliseconds. With fewer than 20 pairs p95 is the maximum.');
      if(c.timing.changed.length)md.push('','Conditions differed for '+c.timing.changed.join(', ')+'.');
      md.push('','| Case | Browser | Checkpoint | Pairs | Median | p95 | Change at p95 |','| --- | --- | --- | ---: | ---: | ---: | ---: |');
      for(const m of c.timing.rows.slice().sort((a,b)=>b.p95.ms-a.p95.ms)){
        md.push('| '+[clean(m.product+' · '+m.scenario),clean([m.browser,m.device,m.theme].filter(Boolean).join(' · ')),
          clean(m.checkpoint),m.n,m.p50.before+' → '+m.p50.after,m.p95.before+' → '+m.p95.after,(m.p95.ms>0?'+':'')+m.p95.ms].join(' | ')+' |');
      }
    }
  }
  if(!data.completed)md.push('','This run is incomplete. Counts reflect the last checkpoint.');
  if(data.load?.length)md.push('','## Local load','',...data.load.map(l=>'- '+clean(l.scope)+' · '+l.status+' · '+l.completed+'/'+l.requested+' pairs · '+l.vus+' virtual users · p95 '+l.p95.toFixed(2)+' ms · '+(100*l.checkRate).toFixed(2)+'% of checks passed'));
  if(groups.length)md.push('','## Findings','');
  const machine=[];
  const sheet=[['Summary','Status','Product','Build','Case count','Affected browsers and layouts','Observation','Steps','Replay','Case IDs','Evidence']];
  for(const [i,g] of groups.entries()){
    const row=g.rows[0],title=display(row.target,data)+' · '+g.type+' · '+g.title;
    const affected=[...new Set(g.rows.map(runLabel))];
    md.push('### '+(i+1)+'. '+clean(title),'',
      '**'+g.status+'** · '+g.rows.length+' case(s) · '+affected.join(', '),'',
      clean(g.detail),examples(g.rule),'',
      '**Reproduce**','',...row.steps.map((s,n)=>(n+1)+'. '+clean(s.label)+(s.failed?' **failed**':'')),
      '','```sh',replay(out,row),'```','');
    if(row.reduction?.replay)md.push('A shorter sequence repeated the same failed assertion twice. The first failure took '+row.reduction.originalLength+' actions. The shortest confirmed sequence took '+row.reduction.shortest+'.','','```sh',replay(out,{id:row.reduction.replay.split('/').pop().slice(0,-5)}),'```','');
    if(row.recheck)md.push('Fresh context recheck produced **'+row.recheck.status+'**. The first result stays on record.','');
    for(const r of g.rows)md.push('- '+clean(runLabel(r))+' · [case](report.html#'+r.id+') · [data](cases/'+r.id+'.result.json)'+
      paths(r).map(path=>' · ['+path.split('/').pop()+']('+path+')').join(''));
    md.push('');
    sheet.push([title,g.status,display(row.target,data),data.sites[row.target]?.revision,g.rows.length,affected.join(', '),
      g.detail,row.steps.map((s,i)=>(i+1)+'. '+s.label).join('\n'),replay(out,row),g.rows.map(r=>r.id).join(', '),
      g.rows.flatMap(r=>['report.html#'+r.id,...paths(r)]).join('\n')]);
    machine.push({title,status:g.status,detail:g.detail,rule:g.rule,revision:data.sites[row.target]?.revision,
      cases:g.rows.map(r=>({id:r.id,title:r.title,view:runLabel(r),replay:replay(out,r),shortened:r.reduction?.replay,evidence:paths(r),recheck:r.recheck?.status}))});
  }
  if(!groups.length)md.push('','No browser findings in this selection.');
  writeFileSync(join(out,'DEV.md'),md.join('\n')+'\n');
  writeFileSync(join(out,'findings.csv'),csv(sheet));
  writeFileSync(join(out,'findings.json'),JSON.stringify(machine,null,2)+'\n');
  const tests=[
    ...data.rows.map(r=>({label:r.product+'.'+r.suite+'.'+r.browser+'.'+r.device,
      name:r.title+' ['+r.id+']',duration:r.durationMs,status:r.status,
      detail:[...signals(r).map(s=>s.type+' · '+s.title+'\n'+s.detail),replay(out,r),...paths(r)].join('\n')})),
    ...(data.load||[]).map(l=>({label:'load.'+l.product,name:l.scope,duration:l.durationMs,status:l.status,
      detail:l.requests+' requests, p95 '+l.p95.toFixed(2)+' ms, '+l.completed+'/'+l.requested+' pairs, check rate '+l.checkRate})),
    ...(!data.completed?[{label:'runner',name:'Completion',status:'incomplete',detail:'Result snapshot predates the end of the run.'}]:[])
  ];
  const xml=['<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="User Lab" tests="${tests.length}" failures="${tests.filter(t=>hard.includes(t.status)).length}" errors="0" time="${(data.wallMs||0)/1000}">`];
  for(const t of tests){
    xml.push(`  <testcase classname="${escape(t.label)}" name="${escape(t.name)}" time="${(t.duration||0)/1000}">`);
    if(hard.includes(t.status))xml.push(`    <failure type="${t.status}" message="${escape(t.detail.split('\n')[0])}">${escape(t.detail)}</failure>`);
    else xml.push(`    <system-out>${escape(t.status+'\n'+t.detail)}</system-out>`);
    xml.push('  </testcase>');
  }
  xml.push('</testsuite>','');
  writeFileSync(join(out,'junit.xml'),xml.join('\n'));
}
