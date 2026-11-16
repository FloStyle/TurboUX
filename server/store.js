import { validateSelection } from '../src/context.js';
import { validateAssetBindings } from '../src/assets.js';
import { validatePreset } from '../src/preset.js';
import { validateSkill } from '../src/skill.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeProjectCommand } from '../src/commands.js';
import { parseSpec } from '../src/spec.js';
export class Conflict extends Error { constructor(message='Revision conflict. Reload or recover your draft before retrying.'){super(message);this.status=409;} }
const validId=id=>typeof id==='string'&&/^[a-z][a-z0-9._-]{0,79}$/.test(id)&&!id.includes('..');
function check(value,message){if(!value)throw new Error(message);}
export class Store {
 constructor(root){this.root=path.resolve(root);this.queue=Promise.resolve();this.monitor={lastOperation:null,lastClient:null,error:null,connectedAt:null};}
 async init(){await fs.mkdir(this.root,{recursive:true});this.root=await fs.realpath(this.root);}
 async safe(...parts){const target=path.resolve(this.root,...parts);check(target.startsWith(this.root+path.sep),'Outside data root');let cursor=this.root;for(const part of parts){cursor=path.join(cursor,part);try{check(!(await fs.lstat(cursor)).isSymbolicLink(),'Symlinks are not allowed in data roots');}catch(error){if(error.code!=='ENOENT')throw error;}}return target;}
 async history(kind,id){check(['projects','skills','proposals','presets'].includes(kind)&&validId(id),'Invalid entity path');const dir=await this.safe(kind,id);try{return (await fs.readdir(dir)).filter(n=>/^r[0-9]+$/.test(n)).map(n=>Number(n.slice(1))).sort((a,b)=>b-a);}catch(e){if(e.code==='ENOENT')return [];throw e;}}
 async read(kind,id,revision){const revisions=await this.history(kind,id);if(!revisions.length)return null;const rev=revision??revisions[0];check(revisions.includes(rev),'Unknown revision');return JSON.parse(await fs.readFile(await this.safe(kind,id,'r'+rev,'record.json'),'utf8'));}
 async page(kind,{offset=0,limit=25,query=''}={}){check(['projects','skills','proposals','presets'].includes(kind),'Invalid entity kind');let ids;try{ids=(await fs.readdir(await this.safe(kind))).filter(validId).filter(id=>id.includes(query)).sort();}catch(e){if(e.code!=='ENOENT')throw e;ids=[];}const records=(await Promise.all(ids.slice(offset,offset+limit).map(id=>this.read(kind,id)))).filter(Boolean);return {items:records.map(r=>({id:r.id,revision:r.revision,title:r.data.title??r.data.name??r.data.working?.title??r.id,updated:r.updated,description:r.data.description,category:r.data.category,tags:r.data.tags})),total_count:ids.length,has_more:offset+limit<ids.length,next_offset:offset+limit<ids.length?offset+limit:null};}
 async list(kind){return (await this.page(kind,{limit:100})).items;}
 async transaction(work){const next=this.queue.then(work);this.queue=next.catch(()=>{});return next;}
 async write(kind,id,expectedRevision,data,actor='human',operation='save'){
 return this.transaction(async()=>{const previous=await this.read(kind,id);if((previous?.revision??0)!==expectedRevision)throw new Conflict();
 const revision=expectedRevision+1,record={id,revision,updated:new Date().toISOString(),actor,operation,data};
 const base=await this.safe(kind,id);await fs.mkdir(base,{recursive:true});const temp=await this.safe(kind,id,'tmp-'+randomUUID());await fs.mkdir(temp);
 try{await fs.writeFile(path.join(temp,'record.json'),JSON.stringify(record,null,2),{flag:'wx'});
 if(kind==='skills'){await fs.writeFile(path.join(temp,'SKILL.md'),data.markdown);await fs.writeFile(path.join(temp,'metadata.json'),JSON.stringify({id,title:data.title,description:data.description,license:data.license,provenance:data.provenance,category:data.category,tags:data.tags},null,2));for(const [name,text]of Object.entries(data.resources)){const file=path.join(temp,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);}}
 await fs.rename(temp,await this.safe(kind,id,'r'+revision));
 }catch(error){await fs.rm(temp,{recursive:true,force:true});throw error;}
 this.monitor={...this.monitor,lastOperation:operation,lastClient:actor,error:null,updated:record.updated};return record;});
 }
 async savePreset(id,expectedRevision,data,actor){const value=validatePreset(data);check(id===value.id,'Preset ID is immutable');return this.write('presets',id,expectedRevision,value,actor,'preset.save');}
 async saveSkill(id,expectedRevision,data,actor){check(id===data.id,'Skill ID is immutable');return this.write('skills',id,expectedRevision,validateSkill(data),actor,'skill.save');}
 async saveProject(id,expectedRevision,data,actor){parseSpec(JSON.stringify(data.working));parseSpec(JSON.stringify(data.baseline));check(data.working.id===id,'Project ID mismatch');
 const positions=data.editor?.positions??{};check(Object.keys(positions).length<=data.working.screens.length,'Unknown frame positions');for(const [key,p]of Object.entries(positions))check(data.working.screens.some(s=>s.id===key)&&p&&[p.x,p.y].every(n=>Number.isFinite(n)&&Math.abs(n)<=100000),'Invalid frame position');
 const previous=await this.read('projects',id);if(actor!=='human'){const human=v=>(v?.working?.inputs?.decisions??[]).filter(d=>d.origin==='human');check(JSON.stringify(human(previous?.data))===JSON.stringify(human(data)),'Only human commands may create or change human decisions');}if(previous&&JSON.stringify(previous.data.baseline)!==JSON.stringify(data.baseline))throw new Error('Imported baseline is immutable; create a new project ID to import another baseline');
 return this.write('projects',id,expectedRevision,{...data,revision:expectedRevision+1,editor:{positions,space:'frames-v1',...(data.editor?.assets?{assets:validateAssetBindings(data.editor.assets)}:{}),...(data.editor?.selection?{selection:validateSelection(data.working,data.editor.selection)}:{})}},actor,'project.save');}
 async commandProject(id,command,actor){const record=await this.read('projects',id);check(record,'Project not found');const next=executeProjectCommand({...record.data,revision:record.revision},{...command,origin:actor==='human'?'human':'assistant'});if(next.readOnly)return next;return this.saveProject(id,command.expectedRevision,{...record.data,...next},actor);}
 async apply(operation,payload,actor){if(operation==='preset.save')return this.savePreset(payload.id,payload.expectedRevision,payload.data,actor);if(operation==='skill.save')return this.saveSkill(payload.id,payload.expectedRevision,payload.data,actor);if(operation==='project.command')return this.commandProject(payload.id,payload.command,actor);throw new Error('Unsupported proposed operation');}
}
