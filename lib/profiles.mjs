import {mkdirSync,readdirSync,statSync,writeFileSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {project} from './custom.mjs';

export const simpleSteps={
  tap:['Activate button','role','button'],link:['Follow link','role','link'],
  fill:['Fill field','label','value'],press:['Press key in field','label','key'],
  reload:['Reload this page'],back:['Go back'],
  visible:['See exact text','content'],hidden:['Text disappears','content'],
  value:['Check field value','label','value'],hittable:['Check button is reachable','role','button'],
  url:['Check page address','value'],text:['Check element text','selector','value'],
  click:['Click CSS selector','selector']
};
const required=(value,name)=>{
  if(typeof value!=='string'||!value.trim())throw Error('Enter '+name+'.');
  return value.trim();
};
export function makeProfile(input){
  const app={name:required(input.name,'a product name'),revision:input.revision?.trim()||'local'};
  const location=required(input.location,'a test URL or a build folder');
  if(/^https?:\/\//i.test(location)){
    const u=new URL(location);
    if(u.username||u.password)throw Error('Use a test URL without sign-in credentials.');
    app.base=u.origin;app.path=u.pathname+u.search+u.hash;
  }else{
    app.root=resolve(location.startsWith('~/')?join(homedir(),location.slice(2)):location);
    if(!statSync(join(app.root,'index.html'),{throwIfNoEntry:false})?.isFile())
      throw Error('Use a full HTTP or HTTPS address, or a folder containing index.html.');
  }
  app.ready=input.ready?.trim()||{auto:true};
  if(input.steps?.length){
    const steps=input.steps.map((row,i)=>{
      const hint='the control or text in step '+(i+1);
      if(!Object.hasOwn(simpleSteps,row.action))throw Error('Choose an action for step '+(i+1));
      const [,locator,detail]=simpleSteps[row.action];
      const step={do:row.action==='link'?'tap':row.action};
      if(locator==='role')Object.assign(step,{role:detail,name:required(row.target,hint)});
      else if(locator)step[locator]=required(row.target,hint);
      if(detail==='value')step.value=String(row.value??'');
      if(detail==='key')step.key=required(row.value,'a key such as Enter');
      return step;
    });
    app.flows={task:{title:input.goal?.trim()||'Check '+app.name,steps}};
  }
  return app;
}

export function addProfile(dir,input){
  const app=makeProfile(input);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file=(app.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48)||'app')+
    '-'+randomUUID().slice(0,8)+'.json';
  const path=join(dir,file);
  writeFileSync(path,JSON.stringify(app,null,2)+'\n',{mode:0o600,flag:'wx'});
  try{ project(path) }catch(e){unlinkSync(path);throw e}
  return 'local-'+file;
}

export function listedProfiles(dir,prefix){
  if(!statSync(dir,{throwIfNoEntry:false})?.isDirectory())return [];
  const apps=[];
  for(const name of readdirSync(dir).sort()){
    if(!/^[a-z0-9][a-z0-9_.-]*\.json$/i.test(name))continue;
    try{
      const file=join(dir,name),app=project(file);
      apps.push({id:prefix+name,name:app.name,file});
    }catch(e){console.warn('Skipped profile',name,e.message)}
  }
  return apps;
}
