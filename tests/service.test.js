import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../server/app.js';
import { exportScene,importScene } from '../src/interchange.js';
import { parseSpec } from '../src/spec.js';
import { Client,StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
const skill=(id='shared-test')=>({id,title:'Shared test',description:'Check collaborative editing',license:'Private authored test',provenance:'Focused service test fixture',markdown:`---
name: ${id}
description: Check collaborative editing
---

# Instructions
Never executed.`,resources:{'references/example.md':'Supporting text'}});
test('local persistence, conflicts, path limits and real MCP operations',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'turboui-check-'));const app=await startApp({port:0,dataRoot:root,token:'test-only-token',seed:true});let client;
 try{
  const session=await(await fetch(app.origin+'/api/session')).json();const headers={'X-TurboUI-Key':session.key,'Content-Type':'application/json'};
  const post=(endpoint,data)=>fetch(app.origin+'/api/'+endpoint,{method:'POST',headers,body:JSON.stringify(data)});
  assert.equal((await fetch(app.origin+'/api/session',{headers:{Origin:'https://untrusted.invalid'}})).status,403);
  assert.equal((await fetch(app.origin+'/mcp',{method:'POST',body:'{}'})).status,401);
  let response=await post('skills/save',{id:'shared-test',expectedRevision:0,data:skill()});assert.equal(response.status,200);assert.equal((await response.json()).revision,1);
  response=await post('skills/save',{id:'shared-test',expectedRevision:0,data:skill()});assert.equal(response.status,409);
  const escaped=skill('unsafe');escaped.resources={'../outside.md':'no'};assert.equal((await post('skills/save',{id:'unsafe',expectedRevision:0,data:escaped})).status,400);
  assert.match(await fs.readFile(path.join(root,'skills/shared-test/r1/SKILL.md'),'utf8'),/# Instructions/);
  client=new Client({name:'TurboUI focused check',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL(app.origin+'/mcp'),{requestInit:{headers:{Authorization:'Bearer test-only-token'}}}));
  const tools=await client.listTools();assert.ok(tools.tools.some(t=>t.name==='turboui_skill_save'));
  const updated=skill();updated.title='Edited by agent';let result=await client.callTool({name:'turboui_skill_save',arguments:{id:'shared-test',expectedRevision:1,data:updated}});assert.ok(!result.isError,JSON.stringify(result));assert.equal(JSON.parse(result.content[0].text).revision,2);
  result=await client.callTool({name:'turboui_skill_save',arguments:{id:'shared-test',expectedRevision:1,data:updated}});assert.equal(result.isError,true);
  assert.equal((await app.store.read('skills','shared-test',1)).data.title,'Shared test');assert.equal((await app.store.read('skills','shared-test')).data.title,'Edited by agent');
  const raw=JSON.parse(await fs.readFile(new URL('../examples/pause-settings.json',import.meta.url),'utf8'));const record=await app.store.saveProject(raw.id,0,{baseline:raw,working:raw,editor:{positions:{},space:'frames-v1'}},'check');assert.equal(record.revision,1);
  result=await client.callTool({name:'turboui_project_command',arguments:{id:raw.id,command:{type:'screen.patch',expectedRevision:1,origin:'assistant',summary:'Rename selected menu',payload:{screen:raw.start,fields:{title:'Agent proposed title'}}}}});assert.ok(!result.isError,JSON.stringify(result));assert.equal((await app.store.read('projects',raw.id)).revision,2);
  const reopened=new (app.store.constructor)(root);await reopened.init();assert.equal((await reopened.read('skills','shared-test')).revision,2);
  const page=await client.callTool({name:'turboui_inspect',arguments:{kind:'skills',limit:1,offset:0}});assert.equal(page.structuredContent.data.items.length,1);assert.equal(page.structuredContent.data.has_more,true);
  const proposal=await client.callTool({name:'turboui_propose',arguments:{operation:'skill.save',summary:'Recover original content',payload:{id:'shared-test',expectedRevision:2,data:skill()}}});const proposalId=JSON.parse(proposal.content[0].text).id;
  const applied=await client.callTool({name:'turboui_apply',arguments:{id:proposalId,expectedRevision:1}});assert.ok(!applied.isError);assert.equal((await reopened.read('skills','shared-test')).revision,3);assert.equal((await reopened.read('skills','shared-test',2)).data.title,'Edited by agent');
  assert.equal((await fetch(app.origin+'/server/app.js')).status,404);assert.equal((await fetch(app.origin+'/.runtime/access.key')).status,404);
  const current=(await app.store.read('projects',raw.id)).data,scene=exportScene(current);scene.nodes[0].name='Scene subset edit';const imported=importScene(current,scene);assert.equal(imported.working.screens[0].title,'Scene subset edit');assert.throws(()=>importScene({...current,revision:current.revision+1},scene),/conflict/);
  const malformedMotion=structuredClone(raw);const leaf=malformedMotion.screens.flatMap(s=>s.controls).find(c=>c.type!=='tabs');leaf.motion=[{trigger:'hover',duration:9999,easing:'linear',from:{opacity:0},to:{opacity:1}}];assert.throws(()=>parseSpec(JSON.stringify(malformedMotion)),/duration/);

  app.store.monitor.lastClient='test-only-token';app.store.monitor.error='fixture '+session.key;app.store.monitor.calls=[{client:'test-only-token',error:session.key}];
  const monitor=await(await fetch(app.origin+'/api/monitor',{headers})).json(),monitorText=JSON.stringify(monitor);
  assert(!monitorText.includes('test-only-token'),'Monitor must redact the bearer token');assert(!monitorText.includes(session.key),'Monitor must redact the browser key');assert(monitor.error==='fixture [redacted]');assert(monitor.calls[0].client==='[redacted]');
  const malformed=skill('bad-frontmatter');malformed.markdown='Run arbitrary code';assert.equal((await post('skills/save',{id:malformed.id,expectedRevision:0,data:malformed})).status,400);
 }finally{if(client)await client.close();await app.close();assert.ok(root.startsWith(path.join(os.tmpdir(),'turboui-check-')));await fs.rm(root,{recursive:true,force:true});}
});
