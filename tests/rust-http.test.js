import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import os from 'node:os';import path from 'node:path';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
test('Rust HTTP host shares revisioned skills/projects with real MCP client and protects assets',{timeout:30000},async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'turboui-rust-http-'));let child,client;
 try{
 child=spawn(path.resolve('rust-host/target/debug/turboui-host.exe'),[],{cwd:process.cwd(),env:{...process.env,TURBOUI_APP_ROOT:process.cwd(),TURBOUI_DATA_ROOT:root,TURBOUI_PORT:'0'},windowsHide:true,stdio:['ignore','pipe','pipe']});
 const origin=await new Promise((resolve,reject)=>{let output='';child.once('error',reject);child.once('exit',code=>reject(new Error('Rust host exited '+code)));child.stdout.on('data',chunk=>{output+=chunk;const match=output.match(/http:\/\/127\.0\.0\.1:[0-9]+/);if(match)resolve(match[0]);});child.stderr.on('data',chunk=>{if(String(chunk).includes('panicked'))reject(new Error(String(chunk)));});});
 assert.equal((await fetch(origin)).status,200);assert.equal((await fetch(origin+'/.runtime/access.key')).status,404);assert.equal((await fetch(origin+'/api/session',{headers:{Origin:'https://untrusted.invalid'}})).status,403);
 const session=await(await fetch(origin+'/api/session')).json();const post=async(url,data)=>fetch(origin+'/api/'+url,{method:'POST',headers:{'Content-Type':'application/json','X-TurboUI-Key':session.key},body:JSON.stringify(data)});
 const seed=await(await fetch(origin+'/api/skills/turboui-workflow',{headers:{'X-TurboUI-Key':session.key}})).json();assert.equal(seed.revision,1);
 const data={id:'shared-rust',title:'Shared Rust',description:'Check',category:'Review',tags:['menus','focus'],license:'private',provenance:'test',markdown:'---\nname: shared-rust\ndescription: Check\n---\n# Body',resources:{'references/example.template.md':'text'}};
 assert.equal((await post('skills/save',{id:data.id,expectedRevision:0,data})).status,200);assert.equal(JSON.parse(await fs.readFile(path.join(root,'skills/shared-rust/r1/metadata.json'),'utf8')).category,'Review');assert.equal((await post('skills/save',{id:data.id,expectedRevision:0,data})).status,409);
 const key=await fs.readFile(path.join(root,'access.key'),'utf8');client=new Client({name:'TurboUI Rust focused check',version:'0.1.0'});await client.connect(new StreamableHTTPClientTransport(new URL(origin+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+key}}}));
 assert.equal((await client.listTools()).tools.length,6);let result=await client.callTool({name:'turboui_skill_save',arguments:{id:data.id,expectedRevision:1,data:{...data,title:'Agent edit'}}});assert.ok(!result.isError,JSON.stringify(result));assert.equal(result.structuredContent.data.revision,2);
 result=await client.callTool({name:'turboui_skill_save',arguments:{id:data.id,expectedRevision:1,data}});assert.equal(result.isError,true);
 const preset={id:'shared-preset',name:'Shared heading',type:'text',size:[500,80],appearance:{fontSize:36,ink:'#eeeeee'}};
 assert.equal((await post('presets/save',{id:preset.id,expectedRevision:0,data:preset})).status,200);
 result=await client.callTool({name:'turboui_preset_save',arguments:{id:preset.id,expectedRevision:1,data:{...preset,name:'Agent heading'}}});assert.ok(!result.isError,JSON.stringify(result));assert.equal(result.structuredContent.data.revision,2);
 assert.equal((await post('presets/save',{id:preset.id,expectedRevision:1,data:preset})).status,409);
 const raw=JSON.parse(await fs.readFile('examples/pause-settings.json','utf8'));assert.equal((await post('projects/save',{id:raw.id,expectedRevision:0,data:{baseline:raw,working:raw,editor:{positions:{},space:'frames-v1'}}})).status,200);
 result=await client.callTool({name:'turboui_project_command',arguments:{id:raw.id,command:{type:'screen.patch',expectedRevision:1,origin:'assistant',summary:'Rename',payload:{screen:raw.start,fields:{title:'Rust proposed title'}}}}});assert.ok(!result.isError,JSON.stringify(result));assert.equal(result.structuredContent.data.revision,2);
 const request=await post('builder/request',{projectId:raw.id,expectedRevision:2,screen:raw.start,description:'Add a short heading'});assert.equal(request.status,200);const requestRecord=await request.json();assert.equal(requestRecord.data.status,'awaiting_agent');assert.equal((await post('proposals/review',{id:requestRecord.id,expectedRevision:1,decision:'reject'})).status,200);
 const control={id:'agent-heading',type:'text',label:'Proposed heading',box:{x:100,y:100,width:500,height:80},appearance:{fontSize:36}};
 result=await client.callTool({name:'turboui_propose',arguments:{operation:'project.command',summary:'Add heading',payload:{id:raw.id,command:{type:'elements.append',expectedRevision:2,origin:'assistant',summary:'Add heading',payload:{screen:raw.start,controls:[control]}}}}});assert.ok(!result.isError,JSON.stringify(result));
 const proposedId=result.structuredContent.data.id;const proposal=result.structuredContent.data.data;proposal.payload.command.payload.controls[0].label='Refined heading';const refined=await post('proposals/review',{id:proposedId,expectedRevision:1,decision:'revise',payload:proposal.payload});assert.equal(refined.status,200);assert.equal((await post('proposals/apply',{id:proposedId,expectedRevision:1})).status,409);const accepted=await post('proposals/apply',{id:proposedId,expectedRevision:2});assert.equal(accepted.status,200);const acceptedRecord=await accepted.json();assert.equal(acceptedRecord.revision,3);assert.deepEqual(acceptedRecord.data.baseline,raw);assert.equal(acceptedRecord.data.working.screens.find(s=>s.id===raw.start).controls.at(-1).id,control.id);
 assert.notEqual((await post('proposals/apply',{id:proposedId,expectedRevision:2})).status,200);
 result=await client.callTool({name:'turboui_project_command',arguments:{id:raw.id,command:{type:'component.add',expectedRevision:3,origin:'assistant',summary:'Insert shared preset',payload:{screen:raw.start,component:preset.id,preset,box:{x:200,y:100,width:500,height:80}}}}});assert.ok(!result.isError,JSON.stringify(result));assert.equal(result.structuredContent.data.revision,4);
 await client.callTool({name:"turboui_inspect",arguments:{kind:"projects",id:raw.id}});
 const monitor=await(await fetch(origin+'/api/monitor',{headers:{'X-TurboUI-Key':session.key}})).json();assert.equal(monitor.lastClient,'TurboUI Rust focused check');assert.equal(typeof monitor.elapsedMs,'number');assert.ok(monitor.calls.some(call=>call.operation==='proposal.review'));assert.ok(monitor.calls.length<=32);
 assert.equal(JSON.parse(await fs.readFile(path.join(root,'skills/shared-rust/r1/record.json'),'utf8')).data.title,'Shared Rust');
 }finally{if(client)await client.close();if(child&&!child.killed){const stopped=new Promise(resolve=>child.once('exit',resolve));child.kill();await stopped;}assert.ok(root.startsWith(path.join(os.tmpdir(),'turboui-rust-http-')));await fs.rm(root,{recursive:true,force:true});}
});
