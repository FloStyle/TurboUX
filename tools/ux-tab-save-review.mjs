import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {chromium} from '../.runtime/browser-check/node_modules/playwright/index.mjs';

const root=process.cwd()+'/.runtime/tab-save-'+Date.now(),checks=[],errors=[];
await fs.mkdir(root,{recursive:true});
const child=spawn('desktop-host/target/debug/turboui-desktop.exe',['--web'],{windowsHide:true,env:{...process.env,TURBOUI_PORT:'0',TURBOUI_APP_ROOT:process.cwd(),TURBOUI_DATA_ROOT:root+'/data'}});
let browser,client,page,promptId;
const pause=()=>new Promise(resolve=>setTimeout(resolve,100));
try{
 const origin=await new Promise((resolve,reject)=>{child.once('error',reject);child.stdout.on('data',chunk=>{const match=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(match)resolve(match[0]);});});
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(7000);
 page.on('dialog',dialog=>dialog.accept(dialog.type()==='prompt'?promptId:undefined));page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'||/^(data|blob):/.test(route.request().url())?route.continue():route.abort());
 await page.goto(origin);await page.locator('#save-local-project').waitFor();
 const token=(await fs.readFile(root+'/data/access.key','utf8')).trim();
 client=new Client({name:'inactive-tab-review',version:'1'});await client.connect(new StreamableHTTPClientTransport(new URL(origin+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
 const call=async(name,args={})=>{const result=await client.callTool({name,arguments:args});assert(!result.isError,JSON.stringify(result));return result.structuredContent.data;};
 const png=Buffer.from(await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=960;canvas.height=540;const ctx=canvas.getContext('2d');ctx.fillStyle='#315678';ctx.fillRect(0,0,960,540);return canvas.toDataURL('image/png').split(',')[1];}),'base64');
 for(const actor of ['human','assistant']){
  const folder=root+'/'+actor;await fs.mkdir(folder+'/assets',{recursive:true});
  const raw=JSON.parse((await fs.readFile('examples/pause-settings.json','utf8')).replaceAll('assets/pause-reference.svg','assets/reference.png'));
  raw.id='inactive-'+actor;raw.title='Inactive '+actor;promptId=raw.id;
  await fs.writeFile(folder+'/flow.json',JSON.stringify(raw));await fs.writeFile(folder+'/assets/reference.png',png);
  await page.locator('#private-folder').setInputFiles(folder);await page.getByRole('tab',{name:raw.title,exact:true}).waitFor();
  await page.locator('.ux-workspaces').getByRole('button',{name:'Styles',exact:true}).click();await page.locator('.ux-workspace').getByLabel('Style name',{exact:true}).fill('Close test');await page.getByRole('button',{name:'Save style',exact:true}).click();
  await page.locator('#project-tabs').getByRole('button',{name:'New project',exact:false}).click();await page.locator('#new-project-name').fill('Active '+actor);await page.locator('#create-project').click();await page.getByRole('tab',{name:new RegExp('^Active '+actor)}).waitFor();
  if(actor==='human'){
   await page.getByRole('button',{name:'Close '+raw.title,exact:true}).click();await page.locator('.close-project-dialog').getByRole('button',{name:'Save',exact:true}).click();
  }else{
   let live,tab;for(let i=0;i<40;i++){live=(await call('turboux_session_inspect')).sessions[0];tab=live?.state.tabs.find(t=>t.title===raw.title);if(tab&&!tab.active&&live.state.tabs.some(t=>t.active&&t.title==='Active '+actor))break;await pause();}
   assert(tab&&!tab.active);const queued=await call('turboux_session_command',{session:live.session,expectedRevision:live.revision,command:{type:'project.tab.close',payload:{id:tab.id,decision:'save'}}});
   let result;for(let i=0;i<60;i++){result=await call('turboux_session_inspect',{session:live.session,request:queued.request});if(['applied','refused'].includes(result.result?.status))break;await pause();}assert.equal(result.result?.status,'applied',JSON.stringify(result));
  }
  await page.getByRole('button',{name:'Close '+raw.title,exact:true}).waitFor({state:'hidden'});
  assert.equal(await page.getByRole('tab',{name:new RegExp('^Active '+actor)}).getAttribute('aria-selected'),'true');
  const saved=await call('turboui_inspect',{kind:'projects',id:raw.id});assert.deepEqual(saved.data.baseline,raw);assert.equal(saved.data.working.authoring.styles[0].name,'Close test');
  const ids=saved.data.editor.assets['assets/reference.png'];assert.equal(ids.length,1);const binary=await call('turboui_asset_read',{id:ids[0],includeBytes:true});assert.deepEqual(Buffer.from(binary.base64,'base64'),png);
  await page.locator('.project-menu>summary').click();await page.getByRole('button',{name:'Saved projects',exact:true}).click();await page.waitForFunction(title=>document.querySelector('.project-tab[aria-selected=true]')?.textContent===title,raw.title);
  await page.locator('.ux-workspaces').getByRole('button',{name:'Canvas',exact:true}).click();await page.locator('#screen-tree button').filter({hasText:/^Pause/}).click();await page.locator('#canvas-play').click();await page.locator('.application-menus').getByText('View',{exact:true}).click();await page.locator('[data-view=reference]').click();await page.locator('#stage .reference-media img').waitFor();assert(await page.locator('#stage .reference-media img').evaluate(image=>image.complete&&image.naturalWidth===960));
  checks.push(actor+' inactive folder-tab Save keeps active project, baseline and original asset bytes; saved project reopens');
 }
 assert.deepEqual(errors,[]);await fs.writeFile('.runtime/ux-review/tab-save-result.json',JSON.stringify({checks,errors},null,2));console.log('PASS',checks.length,'inactive tab Save groups');
}catch(error){await page?.screenshot({path:'.runtime/ux-review/tab-save-failure.png'});await fs.writeFile('.runtime/ux-review/tab-save-result.json',JSON.stringify({checks,errors,failure:String(error)},null,2));console.error(error);process.exitCode=1;}
finally{await client?.close();await browser?.close();child.kill();}
