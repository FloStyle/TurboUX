const validId=id=>typeof id==='string'&&/^[a-z][a-z0-9._-]{0,79}$/.test(id)&&!id.includes('..');
function check(value,message){if(!value)throw new Error(message);}
// Drafts may contain incomplete metadata/front matter; Save still uses validateSkill.
export function validateSkillDraft(value){
 check(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>['data','revision'].includes(key)),'Invalid recovery envelope');
 check(Number.isSafeInteger(value.revision)&&value.revision>=0,'Invalid recovery revision');
 const data=value.data,limits={id:80,title:160,description:1000,license:300,provenance:2000,markdown:100000,category:80};
 check(data&&typeof data==='object'&&!Array.isArray(data)&&Object.keys(data).every(key=>Object.hasOwn(limits,key)||['tags','resources'].includes(key)),'Invalid recovery fields');
 for(const [key,limit]of Object.entries(limits))check((key==='category'&&data[key]===undefined)||(typeof data[key]==='string'&&data[key].length<=limit),'Invalid recovery '+key);
 check(data.tags===undefined||(Array.isArray(data.tags)&&data.tags.length<=12&&data.tags.every(tag=>typeof tag==='string'&&tag.length<=40)),'Invalid recovery tags');
 const resources=data.resources??{};check(resources&&typeof resources==='object'&&!Array.isArray(resources)&&Object.keys(resources).length<=32,'Invalid recovery resources');
 for(const [name,text]of Object.entries(resources)){check(/^(?:references\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(md|json|txt)$/.test(name)&&!name.includes('..'),'Unsupported recovery resource path');check(typeof text==='string'&&text.length<=100000,'Invalid recovery resource text');}
 check(new TextEncoder().encode(JSON.stringify(value)).length<=500000,'Recovery draft too large');return structuredClone({...value,data:{...data,resources}});
}
export function validateSkill(value){
 check(value&&Object.keys(value).every(key=>['id','title','description','license','provenance','markdown','resources','category','tags'].includes(key)),'Unknown skill metadata field');
 check(value&&validId(value.id),'Invalid stable skill ID');check(typeof value.title==='string'&&value.title.trim()&&value.title.length<=160,'Skill title required');
 check(typeof value.description==='string'&&value.description.trim()&&value.description.length<=1000,'Skill description required');
 check(typeof value.license==='string'&&value.license.trim()&&value.license.length<=300,'Preserve a license or explicit rights status');
 check(typeof value.provenance==='string'&&value.provenance.trim()&&value.provenance.length<=2000,'Preserve provenance');
 if(value.category!==undefined)check(typeof value.category==='string'&&value.category.trim()&&value.category.length<=80,'Category requires 1–80 characters');
 if(value.tags!==undefined)check(Array.isArray(value.tags)&&value.tags.length<=12&&value.tags.every(tag=>typeof tag==='string'&&tag.trim()&&tag.length<=40),'Tags require up to 12 short labels');
 check(typeof value.markdown==='string'&&value.markdown.length<=100000&&value.markdown.startsWith('---\n'),'SKILL.md needs YAML front matter');
 const match=value.markdown.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);check(match,'Complete YAML front matter required');const front=match[1];check(front.split('\n').includes('name: '+value.id)&&/^description: .+/m.test(front),'Front matter name must match stable ID and include description');
 const resources=value.resources??{};check(typeof resources==='object'&&!Array.isArray(resources),'Resources must be a text resource map');check(Object.keys(resources).length<=32,'Maximum 32 supporting text resources');
 for(const [name,text] of Object.entries(resources)){check(/^(?:references\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(md|json|txt)$/.test(name)&&!name.includes('..'),'Unsupported resource path');check(typeof text==='string'&&text.length<=100000,'Resource exceeds size limit');}
 check(new TextEncoder().encode(JSON.stringify(value)).length<=500000,'Skill package too large');return structuredClone({...value,resources});
}
