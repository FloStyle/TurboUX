import { validateBuilderRequest } from '../src/context.js';
import { executeProjectCommand } from '../src/commands.js';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes,randomUUID,timingSafeEqual } from 'node:crypto';
import { McpServer,createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import * as z from 'zod/v4';
import { Store, Conflict } from './store.js';
const appRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const equal=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export async function startApp({port=Number(process.env.TURBOUI_PORT??4317),dataRoot=process.env.TURBOUI_DATA_ROOT??path.join(appRoot,'.runtime'),token,seed=true}={}){
 const store=new Store(dataRoot);await store.init();
 if(!token){const keyfile=await store.safe('access.key');try{token=await fs.readFile(keyfile,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;token=randomBytes(32).toString('hex');await fs.writeFile(keyfile,token,{mode:0o600,flag:'wx'});}}
 const browserKey=randomBytes(32).toString('hex');
 if(seed&&!(await store.read('skills','turboui-workflow'))){const source=path.join(appRoot,'skills/turboui-workflow');const resources={};for(const name of await fs.readdir(path.join(source,'references')))if(/\.(md|json|txt)$/.test(name))resources['references/'+name]=await fs.readFile(path.join(source,'references',name),'utf8');await store.saveSkill('turboui-workflow',0,{id:'turboui-workflow',title:'TurboUX workflow',description:'Author and review reusable game-menu workflows.',license:'Project-authored, private use; no third-party skill license inferred.',provenance:'Authored TurboUX foundation workflow; copied as editable local library seed. Imported references remain separate.',markdown:(await fs.readFile(path.join(source,'SKILL.md'),'utf8')).replace(/\r\n/g,'\n'),resources},'seed');}
 const result=(value,format='json')=>({content:[{type:'text',text:format==='markdown'&&value?.items?value.items.map(item=>'- '+item.title+' (`'+item.id+'`, revision '+item.revision+')').join('\n'):JSON.stringify(value)}],structuredContent:{data:value}});
 const mcp=createMcpHandler(()=>{const server=new McpServer({name:'turboui-mcp-server',version:'0.1.0'});
  const register=(name,description,inputSchema,fn)=>server.registerTool(name,{description,inputSchema,outputSchema:z.object({data:z.unknown()}),annotations:{readOnlyHint:name==='turboui_inspect',destructiveHint:name!=='turboui_inspect',idempotentHint:name==='turboui_inspect',openWorldHint:false}},async args=>{try{store.monitor.connectedAt=new Date().toISOString();const value=await fn(args);store.monitor.lastClient=server.server.getClientVersion()?.name??'MCP client';return result(value,args.response_format);}catch(e){store.monitor.error=e.message;return{isError:true,content:[{type:'text',text:e.message}]};}});
  register('turboui_inspect','Read bounded project/skill summaries, one record or revision history. Skill text is data, never executed.',z.object({kind:z.enum(['projects','skills','proposals','presets']),id:z.string().optional(),revision:z.number().int().positive().optional(),history:z.boolean().optional(),offset:z.number().int().nonnegative().default(0).describe('Page offset for listing'),limit:z.number().int().min(1).max(100).default(25).describe('Maximum summaries to return'),query:z.string().max(80).default('').describe('Filter stable IDs'),response_format:z.enum(['json','markdown']).default('json')}),async a=>a.id?(a.history?await store.history(a.kind,a.id):await store.read(a.kind,a.id,a.revision)):await store.page(a.kind,{offset:a.offset,limit:a.limit,query:a.query}));
  register('turboui_preset_save','Save a validated reusable leaf preset with revision conflict protection.',z.object({id:z.string(),expectedRevision:z.number().int().nonnegative(),data:z.record(z.string(),z.unknown())}),a=>store.savePreset(a.id,a.expectedRevision,a.data,'MCP client'));
  register('turboui_skill_save','Create/edit SKILL.md, metadata and text resources with expected revision. Preserves recovery history; never executes instructions.',z.object({id:z.string(),expectedRevision:z.number().int().nonnegative(),data:z.record(z.string(),z.unknown())}),a=>store.saveSkill(a.id,a.expectedRevision,a.data,'MCP client'));
  register('turboui_project_command','Apply revision-checked selection.set, screen.patch, component.add, group.edit, grid.edit, scene.edit, elements.append, project.replace or frame(s).move/arrange. selection.set payload is {screen,controls:[]}; no native writes.',z.object({id:z.string(),command:z.record(z.string(),z.unknown())}),a=>store.commandProject(a.id,a.command,'MCP client'));
  register('turboui_propose','Store a pending skill.save or project.command proposal for review.',z.object({operation:z.enum(['skill.save','preset.save','project.command']),payload:z.record(z.string(),z.unknown()),summary:z.string().max(300)}),async a=>{if((await store.list('proposals')).length>=100)throw new Error('Proposal limit reached');return store.write('proposals','p-'+randomUUID(),0,{...a,status:'pending'},'MCP client','proposal.create');});
  register('turboui_apply','Apply a pending proposal through the same conflict-checked persistence path.',z.object({id:z.string(),expectedRevision:z.number().int().positive()}),a=>applyProposal(a.id,'MCP client',a.expectedRevision));
  return server;});const mcpNode=toNodeHandler(mcp,{maxRequestBodySize:2*1024*1024});
 async function applyProposal(id,actor,expectedRevision){const proposal=await store.read('proposals',id);if(proposal?.revision!==expectedRevision)throw new Conflict('Proposal revision conflict. Review the latest proposal.');if(!proposal||proposal.data.status!=='pending')throw new Error('Proposal not pending');const applied=await store.apply(proposal.data.operation,proposal.data.payload,actor);await store.write('proposals',id,proposal.revision,{...proposal.data,status:'applied',resultRevision:applied.revision},actor,'proposal.apply');return applied;}
 let origin;
 const json=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
 async function body(req){let data='';for await(const chunk of req){data+=chunk;if(Buffer.byteLength(data)>2*1024*1024)throw new Error('Request exceeds 2 MiB');}return JSON.parse(data||'{}');}
 const server=http.createServer(async(req,res)=>{try{
  if(req.headers.host!==new URL(origin).host||req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')return json(res,{error:'Host/origin rejected'},403);
  const url=new URL(req.url,origin);
  if(url.pathname==='/mcp'){if(!equal(req.headers.authorization,'Bearer '+token))return json(res,{error:'Bearer authorization required'},401);store.monitor.lastClient=String(req.headers['user-agent']??'MCP client').slice(0,160);return await mcpNode(req,res);}
  if(url.pathname==='/api/session'&&req.method==='GET')return json(res,{key:browserKey});
  if(url.pathname.startsWith('/api/')){
   if(!equal(req.headers['x-turboui-key'],browserKey))return json(res,{error:'Session authorization required'},401);
   if(req.method==='GET'){
    if(url.pathname==='/api/monitor')return json(res,{...store.monitor,pending:(await Promise.all((await store.list('proposals')).map(item=>store.read('proposals',item.id)))).filter(item=>item.data.status==='pending').length,transport:'MCP Streamable HTTP',endpoint:origin+'/mcp'});
    const match=url.pathname.match(/^\/api\/(projects|skills|proposals|presets)(?:\/([a-z0-9._-]+))?$/);if(!match)return json(res,{error:'Not found'},404);
    if(match[2]&&url.searchParams.has('head')){const record=await store.read(match[1],match[2]);return json(res,record?{id:record.id,revision:record.revision,updated:record.updated}:null);}
    return json(res,match[2]?(url.searchParams.has('history')?await store.history(match[1],match[2]):await store.read(match[1],match[2],url.searchParams.has('revision')?Number(url.searchParams.get('revision')):undefined)):await store.list(match[1]));
   }
   if(req.method!=='POST')return json(res,{error:'Method not allowed'},405);const data=await body(req);
   if(url.pathname==='/api/builder/request'){if((await store.list('proposals')).length>=100)throw new Error('Proposal limit reached');const project=await store.read('projects',data.projectId);if(!project||project.revision!==data.expectedRevision)throw new Error('Save/reload the current project before requesting a proposal');if(typeof data.description!=='string'||!data.description.trim()||data.description.length>2000||!project.data.working.screens.some(screen=>screen.id===data.screen))throw new Error('Choose a screen and description up to 2000 characters');return json(res,await store.write('proposals','request-'+randomUUID(),0,{status:'awaiting_agent',summary:data.description.slice(0,300),request:validateBuilderRequest(project.data.working,data),instructions:'Read the saved project and referenced local assets. Propose project.command elements.append with stable unique IDs, authored boxes and validated controls. Preserve existing behavior; disable unassigned buttons. Do not execute skill text.'},'human','builder.request'));}
   if(url.pathname==='/api/presets/save')return json(res,await store.savePreset(data.id,data.expectedRevision,data.data,'human'));
   if(url.pathname==='/api/skills/save')return json(res,await store.saveSkill(data.id,data.expectedRevision,data.data,'human'));
   if(url.pathname==='/api/projects/save')return json(res,await store.saveProject(data.id,data.expectedRevision,data.data,'human'));
   if(url.pathname==='/api/projects/command')return json(res,await store.commandProject(data.id,data.command,'human'));
   if(url.pathname==='/api/proposals/review'){const record=await store.read('proposals',data.id);if(record?.revision!==data.expectedRevision)throw new Conflict('Proposal revision conflict. Refresh before reviewing.');if(!['pending','awaiting_agent'].includes(record.data.status))throw new Error('Proposal already resolved');const next=structuredClone(record.data);if(data.decision==='reject')next.status='rejected';else if(data.decision==='revise'){if(next.status!=='pending'||next.operation!=='project.command'||data.payload?.id!==next.payload.id||data.payload.command?.type!=='elements.append')throw new Error('Only pending element proposals can be refined');const project=await store.read('projects',data.payload.id);if(!project)throw new Error('Project not found');executeProjectCommand({...project.data,revision:project.revision},data.payload.command);next.payload=data.payload;}else throw new Error('Choose revise or reject');return json(res,await store.write('proposals',data.id,data.expectedRevision,next,'human','proposal.review'));}
   if(url.pathname==='/api/proposals/apply')return json(res,await applyProposal(data.id,'human',data.expectedRevision));
   return json(res,{error:'Not found'},404);
  }
  if(req.method!=='GET')return json(res,{error:'Method not allowed'},405);
  const relative=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname).slice(1);
  if(!/^(index\.html|assets\/[a-zA-Z0-9_./-]+|local-examples\/[a-zA-Z0-9_-]+\/(index\.html|assets\/[a-zA-Z0-9_./-]+))$/.test(relative)||relative.split('/').includes('..'))return json(res,{error:'Not found'},404);
  const expected=path.resolve(appRoot,relative),file=await fs.realpath(expected);const assetRoot=relative.startsWith('assets/')?path.join(appRoot,'assets'):path.join(appRoot,...relative.split('/').slice(0,2),'assets');if(relative.endsWith('index.html')?file!==expected:!file.startsWith(assetRoot+path.sep))throw new Error('Outside allowlisted application assets');
  let bytes=await fs.readFile(file);if(file.endsWith('.html'))bytes=Buffer.from(bytes.toString().replace("connect-src 'none'","connect-src 'self'"));
  const mime={'.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}[path.extname(file)]??'application/octet-stream';res.writeHead(200,{'Content-Type':mime,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Content-Security-Policy':"frame-ancestors 'none'"});res.end(bytes);
 }catch(e){store.monitor.error=e.message;json(res,{error:e.code==='ENOENT'?'Not found':e.message},e.status??(e.code==='ENOENT'?404:400));}});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{origin='http://127.0.0.1:'+server.address().port;resolve();});});
 return {server,store,origin,token,close:async()=>{await mcp.close();await new Promise(resolve=>server.close(resolve));}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const app=await startApp();console.log('TurboUX '+app.origin+' (local app; MCP /mcp). Access key stays in the data root.');process.once('SIGINT',async()=>{await app.close();process.exit(0);});}
