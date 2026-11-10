import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeProjectCommand } from '../src/commands.js';
import { parseSpec } from '../src/spec.js';
export class Conflict extends Error { constructor(message='Revision conflict. Reload or recover your draft before retrying.'){super(message);this.status=409;} }
const validId=id=>typeof id==='string'&&/^[a-z][a-z0-9._-]{0,79}$/.test(id)&&!id.includes('..');
function check(value,message){if(!value)throw new Error(message);}
export function validateSkill(value){
 check(value&&Object.keys(value).every(key=>['id','title','description','license','provenance','markdown','resources'].includes(key)),'Unknown skill metadata field');
 check(value&&validId(value.id),'Invalid stable skill ID');check(typeof value.title==='string'&&value.title.trim()&&value.title.length<=160,'Skill title required');
 check(typeof value.description==='string'&&value.description.trim()&&value.description.length<=1000,'Skill description required');
 check(typeof value.license==='string'&&value.license.trim()&&value.license.length<=300,'Preserve a license or explicit rights status');
 check(typeof value.provenance==='string'&&value.provenance.trim()&&value.provenance.length<=2000,'Preserve provenance');
 check(typeof value.markdown==='string'&&value.markdown.length<=100000&&value.markdown.startsWith('---\n'),'SKILL.md needs YAML front matter');
 const match=value.markdown.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);check(match,'Complete YAML front matter required');const front=match[1];check(front.split('\n').includes('name: '+value.id)&&/^description: .+/m.test(front),'Front matter name must match stable ID and include description');
 const resources=value.resources??{};check(typeof resources==='object'&&!Array.isArray(resources),'Resources must be a text resource map');check(Object.keys(resources).length<=32,'Maximum 32 supporting text resources');
 for(const [name,text] of Object.entries(resources)){check(/^(?:references\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(md|json|txt)$/.test(name)&&!name.includes('..'),'Unsupported resource path');check(typeof text==='string'&&text.length<=100000,'Resource exceeds size limit');}
 check(Buffer.byteLength(JSON.stringify(value))<=500000,'Skill package too large');return structuredClone({...value,resources});
}
export class Store {
 constructor(root){this.root=path.resolve(root);this.queue=Promise.resolve();this.monitor={lastOperation:null,lastClient:null,error:null,connectedAt:null};}
 async init(){await fs.mkdir(this.root,{recursive:true});this.root=await fs.realpath(this.root);}
 async safe(...parts){const target=path.resolve(this.root,...parts);check(target.startsWith(this.root+path.sep),'Outside data root');let cursor=this.root;for(const part of parts){cursor=path.join(cursor,part);try{check(!(await fs.lstat(cursor)).isSymbolicLink(),'Symlinks are not allowed in data roots');}catch(error){if(error.code!=='ENOENT')throw error;}}return target;}
 async history(kind,id){check(['projects','skills','proposals'].includes(kind)&&validId(id),'Invalid entity path');const dir=await this.safe(kind,id);try{return (await fs.readdir(dir)).filter(n=>/^r[0-9]+$/.test(n)).map(n=>Number(n.slice(1))).sort((a,b)=>b-a);}catch(e){if(e.code==='ENOENT')return [];throw e;}}
 async read(kind,id,revision){const revisions=await this.history(kind,id);if(!revisions.length)return null;const rev=revision??revisions[0];check(revisions.includes(rev),'Unknown revision');return JSON.parse(await fs.readFile(await this.safe(kind,id,'r'+rev,'record.json'),'utf8'));}
 async page(kind,{offset=0,limit=25,query=''}={}){check(['projects','skills','proposals'].includes(kind),'Invalid entity kind');let ids;try{ids=(await fs.readdir(await this.safe(kind))).filter(validId).filter(id=>id.includes(query)).sort();}catch(e){if(e.code!=='ENOENT')throw e;ids=[];}const records=(await Promise.all(ids.slice(offset,offset+limit).map(id=>this.read(kind,id)))).filter(Boolean);return {items:records.map(r=>({id:r.id,revision:r.revision,title:r.data.title??r.data.working?.title??r.id,updated:r.updated})),total_count:ids.length,has_more:offset+limit<ids.length,next_offset:offset+limit<ids.length?offset+limit:null};}
 async list(kind){return (await this.page(kind,{limit:100})).items;}
 async transaction(work){const next=this.queue.then(work);this.queue=next.catch(()=>{});return next;}
 async write(kind,id,expectedRevision,data,actor='human',operation='save'){
 return this.transaction(async()=>{const previous=await this.read(kind,id);if((previous?.revision??0)!==expectedRevision)throw new Conflict();
 const revision=expectedRevision+1,record={id,revision,updated:new Date().toISOString(),actor,operation,data};
 const base=await this.safe(kind,id);await fs.mkdir(base,{recursive:true});const temp=await this.safe(kind,id,'tmp-'+randomUUID());await fs.mkdir(temp);
 try{await fs.writeFile(path.join(temp,'record.json'),JSON.stringify(record,null,2),{flag:'wx'});
 if(kind==='skills'){await fs.writeFile(path.join(temp,'SKILL.md'),data.markdown);await fs.writeFile(path.join(temp,'metadata.json'),JSON.stringify({id,title:data.title,description:data.description,license:data.license,provenance:data.provenance},null,2));for(const [name,text]of Object.entries(data.resources)){const file=path.join(temp,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);}}
 await fs.rename(temp,await this.safe(kind,id,'r'+revision));
 }catch(error){await fs.rm(temp,{recursive:true,force:true});throw error;}
 this.monitor={...this.monitor,lastOperation:operation,lastClient:actor,error:null,updated:record.updated};return record;});
 }
 async saveSkill(id,expectedRevision,data,actor){check(id===data.id,'Skill ID is immutable');return this.write('skills',id,expectedRevision,validateSkill(data),actor,'skill.save');}
 async saveProject(id,expectedRevision,data,actor){parseSpec(JSON.stringify(data.working));parseSpec(JSON.stringify(data.baseline));check(data.working.id===id,'Project ID mismatch');
 const positions=data.editor?.positions??{};check(Object.keys(positions).length<=data.working.screens.length,'Unknown frame positions');for(const [key,p]of Object.entries(positions))check(data.working.screens.some(s=>s.id===key)&&p&&[p.x,p.y].every(n=>Number.isFinite(n)&&Math.abs(n)<=100000),'Invalid frame position');
 const previous=await this.read('projects',id);if(previous&&JSON.stringify(previous.data.baseline)!==JSON.stringify(data.baseline))throw new Error('Imported baseline is immutable; create a new project ID to import another baseline');
 return this.write('projects',id,expectedRevision,{...data,revision:expectedRevision+1,editor:{positions,space:'frames-v1'}},actor,'project.save');}
 async commandProject(id,command,actor){const record=await this.read('projects',id);check(record,'Project not found');const next=executeProjectCommand({...record.data,revision:record.revision},command);return this.saveProject(id,command.expectedRevision,{...record.data,...next},actor);}
 async apply(operation,payload,actor){if(operation==='skill.save')return this.saveSkill(payload.id,payload.expectedRevision,payload.data,actor);if(operation==='project.command')return this.commandProject(payload.id,payload.command,actor);throw new Error('Unsupported proposed operation');}
}
