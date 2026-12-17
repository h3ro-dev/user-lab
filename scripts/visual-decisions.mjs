// Render once for every provider. The answer key is loaded only after the last choice.
import {chromium} from '@playwright/test';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import assert from 'node:assert/strict';
import {decide} from '../lib/learning/providers.mjs';

const fixtures=fileURLToPath(new URL('../tests/decision-visuals/',import.meta.url));
const read=f=>JSON.parse(readFileSync(f,'utf8'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const save=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2)+'\n',{mode:0o600});

export async function renderFixtures(dir) {
  const spec=read(join(fixtures,'eval-spec.json'));
  const dest=join(dir,'png');mkdirSync(dest,{recursive:true,mode:0o700});
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:spec.renderSize,deviceScaleFactor:2});
    await page.route('**/*',r=>r.abort());
    for(const t of spec.items){
      const svg=readFileSync(join(fixtures,t.file));assert.equal(sha(svg),t.sha256);
      const tag='data:image/svg+xml;base64,'+svg.toString('base64');
      await page.setContent('<style>body{margin:0}img{display:block}</style><img alt="" src="'+tag+'">');
      await page.locator('img').evaluate(im=>im.decode());
      t.png=t.file.split('/').at(-1).replace('.svg','.png');
      const png=await page.screenshot({path:join(dest,t.png)});
      t.pngSha=sha(png);
    }
    assert.equal(new Set(spec.items.map(t=>t.pngSha)).size,15);
    save(join(dir,'rendered.json'),spec);
    return spec;
  }finally{await browser.close()}
}

export function scoreFixtures(spec,rows) {
  const source=read(join(fixtures,'eval-spec.json'));
  const answers=read(join(fixtures,'answer-key.json')).items;
  assert.deepEqual(spec.criteria,source.criteria);
  assert.equal(rows.length,source.items.length);
  assert.equal(spec.items.length,source.items.length);
  const byFile=new Map(answers.map(a=>[a.file,a]));
  const correct={clear:0,issue:0,unclear:0},misses=[];
  for (const [i,t] of spec.items.entries()){
    const {png,pngSha,...original}=t;
    assert.deepEqual(original,source.items[i]);
    const r=rows[i],a=byFile.get(t.file);
    assert.equal(r.file,t.file);assert.equal(r.sha256,pngSha);
    assert.equal(a.sha256,t.sha256);assert.ok(Object.hasOwn(correct,r.choice));
    byFile.delete(t.file);
    if(r.choice===a.expected)correct[r.choice]++;
    else misses.push({file:t.file,expected:a.expected,choice:r.choice});
  }
  assert.equal(byFile.size,0);
  return {count:rows.length,passed:rows.length-misses.length,correct,misses};
}
export async function checkFixtures(dir,{provider,routerModel,googleModel,keyFor,choose=decide}) {
  const spec=await renderFixtures(dir),rows=[];
  for(const t of spec.items){
    const image=readFileSync(join(dir,'png',t.png));assert.equal(sha(image),t.pngSha);
    const choice=await choose({provider,routerModel,googleModel,keyFor,image,criteria:spec.criteria,instructions:t.instructions});
    rows.push({file:t.file,sha256:t.pngSha,...choice});
    save(join(dir,'decisions.json'),{provider,rows});
  }
  const result=scoreFixtures(spec,rows);
  save(join(dir,'score.json'),result);return result;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {values}=parseArgs({options:{out:{type:'string'},provider:{type:'string'}}});
  if(!values.out||existsSync(values.out))throw Error('Choose a fresh --out directory.');
  const dir=resolve(values.out);
  if(values.provider){
    if(!['gemini','openrouter','jev','openai'].includes(values.provider))throw Error('Choose a single visual provider.');
    const scores=await checkFixtures(dir,{provider:values.provider});
    console.log(scores.passed+' / '+scores.count+' correct',scores.correct);
  }else{
    const spec=await renderFixtures(dir);
    console.log(spec.items.length+' blind screenshots ready, no provider requests.');
  }
}
