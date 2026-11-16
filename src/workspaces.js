import { node, buildControlPreview } from './view.js';
import { executeProjectCommand } from './commands.js';
import { screenInputs } from './input-domain.js';
import { allLayerControls } from './hierarchy.js';

export function mountWorkspaces(editor,flow){
 const $=id=>document.getElementById(id),nav=node('nav','ux-workspaces'),host=node('section','ux-workspace');
 nav.setAttribute('aria-label','Workspaces');host.hidden=true;document.querySelector('.workbar').after(nav);$('flow-workspace').after(host);
 let current='Canvas',sub='Contexts',device='all',query='',chosenState='',selection='',statusText='',styleSelection='',skillSelection='';
 const buttons=new Map(),panels=new Map();
 function button(label,action){const b=node('button','',label);b.type='button';b.onclick=()=>{try{action();}catch(e){statusText=e.message;status.textContent=statusText;}};return b;}
 const status=node('output','ux-status');status.setAttribute('role','status');
 function command(type,payload,origin='human',expectedRevision=editor.snapshot().revision){const c={type,payload,origin,expectedRevision,summary:type};document.dispatchEvent(new CustomEvent('turboux-command',{detail:c}));const result=editor.dispatch(c);statusText=type+' applied · revision '+editor.snapshot().revision;return result;}
 function read(type,payload){const s=editor.snapshot();return executeProjectCommand(s,{type,payload,origin:'human',expectedRevision:s.revision,summary:type}).result;}
 function download(value,name){const a=node('a'),url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)],{type:'application/json'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 function field(label,control){const l=node('label','',label);l.append(control);return l;}
 function input(value='',type='text'){const i=node('input');i.type=type;i.value=value;return i;}
 function select(items,value){const s=node('select');for(const item of items){const [v,label]=Array.isArray(item)?item:[item,item];const o=node('option','',label);o.value=v;s.append(o);}s.value=value;return s;}
 function table(headers,rows){const t=node('table','ux-table'),head=node('thead'),tr=node('tr');for(const h of headers)tr.append(node('th','',h));head.append(tr);t.append(head);const body=node('tbody');for(const row of rows){const line=node('tr');for(const value of row){const cell=node('td');if(value instanceof Node)cell.append(value);else cell.textContent=String(value??'—');line.append(cell);}body.append(line);}t.append(body);return t;}
 function details(value){const d=node('details'),summary=node('summary','','Inspect metadata / evidence'),pre=node('pre','',JSON.stringify(value,null,2));d.append(summary,pre);return d;}
 function switchTo(name){current=name;for(const [n,b]of buttons)b.setAttribute('aria-current',n===name?'page':'false');document.body.dataset.uxWorkspace=name;
  $('guide').hidden=true;$('workbench').hidden=true;$('flow-workspace').hidden=name!=='Canvas';host.hidden=name==='Canvas';
  for(const p of panels.values())p.hidden=true;
  if(name==='Canvas'){flow.show();return;}render();
 }
 for(const name of ['Canvas','Element Factory','Styles','Skills','Inputs','Library']){const b=button(name,()=>switchTo(name));buttons.set(name,b);nav.append(b);}
 document.addEventListener('turboux-workspace',e=>switchTo(e.detail));
 document.addEventListener('turboui-project',()=>{if(current!=='Canvas')render();});
 document.addEventListener('turboui-presets',()=>{const p=document.querySelector('.element-browser');if(current==='Element Factory'&&p)p.hidden=false;});
 function dock(selector,name){const panel=document.querySelector(selector);if(!panel)return null;if(!panels.has(name)){panel.classList.add('ux-docked');panel.hidden=true;panel.showModal=()=>{panel.open=true;if(current!==name)switchTo(name);};panel.close=()=>switchTo('Canvas');host.append(panel);panels.set(name,panel);}return panel;}
 dock('.element-browser','Element Factory');dock('.asset-library','Library');
 function render(){
  $('flow-workspace').hidden=current!=='Canvas';
  for(const child of [...host.children])if(!child.classList.contains('ux-docked'))child.remove();
  const title=node('header','ux-heading');title.append(node('h1','',current),node('span','',editor.snapshot()?.working.title??'Open a project'));host.prepend(title);host.append(status);status.textContent=statusText;
  if(current==='Element Factory'){const p=panels.get(current);if(p){p.hidden=false;p.open=true;p.querySelector('[data-close]').hidden=true;document.querySelector('#canvas-palette button[data-factory-launch]')?.click();}return;}
  if(current==='Library'){const p=panels.get(current);if(p){p.hidden=false;p.open=true;p.querySelector('[data-close]').hidden=true;}return;}
  if(!editor.snapshot())return;
  if(current==='Inputs')inputs();if(current==='Styles')styles();if(current==='Skills')skills();
 }
 function inputs(){
  const raw=editor.snapshot().working,doc=raw.inputs,tools=node('div','ux-tools'),file=input('','file');file.accept='.json';file.hidden=true;
  file.onchange=async()=>{try{if(!file.files[0])return;if(file.files[0].size>750000)throw Error('Input file exceeds 750 KB');command('input.import',{doc:JSON.parse(await file.files[0].text())},'import');statusText='Imported evidence. Cached conflicts discarded; all views recomputed.';render();}catch(e){status.textContent=e.message;}};
  tools.append(button('Import input JSON',()=>file.click()),file,button('Export input JSON',()=>download(read('input.export',{}),'inputs.turboux.json')));host.append(tools);
  if(!doc){host.append(node('p','','Import a connector input JSON to inspect states, mapping contexts, actions and review decisions.'));return;}
  host.append(node('p','ux-summary',doc.actions.length+' actions · '+doc.contexts.length+' contexts · '+doc.states.length+' states · '+(doc.decisions?.length??0)+' decisions'));
  const adapter=raw.authoring?.inputAdapter;if(adapter)host.append(node('p','ux-limits',Object.values(adapter.labels??{}).join(' · ')+' · '+(adapter.activation??'')));
  const tabs=node('nav','ux-subviews');for(const name of ['Contexts','States','Actions','Devices','Conflicts','Screen links','Review','Proposals']){const b=button(name,()=>{sub=name;query='';render();});b.setAttribute('aria-pressed',String(name===sub));tabs.append(b);}host.append(tabs);
  const filters=node('div','ux-tools'),search=input(query,'search'),devices=select([['all','All devices'],...doc.devices.map(d=>[d.id,d.label??d.id])],device);search.placeholder='Filter '+sub.toLowerCase();search.onchange=()=>{query=search.value;render();};devices.onchange=()=>{device=devices.value;render();};filters.append(field('Search',search),field('Device',devices));host.append(filters);
  const match=x=>JSON.stringify(x).toLowerCase().includes(query.toLowerCase());
  if(sub==='Contexts'){
   const form=node('details','ux-card');form.append(node('summary','','Propose a mapping change'));const context=select(doc.contexts.map(c=>c.id),doc.contexts[0]?.id),action=select(doc.actions.map(a=>a.id),doc.actions[0]?.id),key=input(''),dev=select(doc.devices.map(d=>d.id),'keyboard'),index=input('','number');form.append(field('Context',context),field('Action',action),field('Key',key),field('Device mapping',dev),field('Existing mapping index · blank appends',index),button('Apply mapping proposal',()=>command('input.mapping.set',{context:context.value,action:action.value,key:key.value,device:dev.value,...(index.value!==''?{index:Number(index.value)}:{})})));host.append(form);
  }
  if(sub==='Contexts')host.append(table(['Context','Mappings','Used by states','Evidence'],doc.contexts.filter(match).map(c=>[c.label??c.id,c.mappings.filter(m=>device==='all'||m.device===device).map(m=>m.key+' → '+m.action).join('\n'),doc.states.filter(s=>s.contexts.some(v=>v.context===c.id)).map(s=>s.id).join('\n'),details(c)])));
  if(sub==='States'){
   chosenState=doc.states.some(s=>s.id===chosenState)?chosenState:doc.states[0]?.id;const picker=select(doc.states.map(s=>[s.id,s.label??s.id]),chosenState);picker.onchange=()=>{chosenState=picker.value;render();};host.append(field('State',picker));
   if(chosenState){const edit=node('details','ux-card');edit.append(node('summary','','Propose context activation'));const c=select(doc.contexts.map(c=>c.id),doc.contexts[0]?.id),priority=input('0','number');edit.append(field('Mapping context',c),field('Context priority',priority),button('Set active context',()=>command('input.state.context.set',{state:chosenState,context:c.value,priority:Number(priority.value)})),button('Remove active context',()=>command('input.state.context.set',{state:chosenState,context:c.value,priority:Number(priority.value),remove:true})));host.append(edit);}
   if(chosenState){const s=doc.states.find(s=>s.id===chosenState),resolved=read('input.resolve',{state:chosenState,device});host.append(details(s),table(['Context','Priority'],resolved.contexts.map(c=>[c.context,c.priority])),table(['Key','Device','Effective action','Status'],resolved.keys.map(k=>[k.key,k.device,k.winner,k.status])));}
  }
  if(sub==='Actions'){
   const edit=node('details','ux-card');edit.append(node('summary','','Propose action metadata'));const a=select(doc.actions.map(a=>a.id),doc.actions[0]?.id),label=input(''),remap=input('');edit.append(field('Action',a),field('Display label',label),field('Remap name',remap),button('Apply metadata proposal',()=>command('input.action.patch',{action:a.value,fields:{label:label.value,display:{...(doc.actions.find(v=>v.id===a.value).display??{}),remapName:remap.value||null,metadataStatus:'unknown'}}})));host.append(edit);

   const filter=select([['','All actions'],['actionsWithoutRemapName','Missing remap name'],['actionsMetadataNotOk','Metadata needs review'],['actionsInNoState','In no state'],['actionsDeviceOnly','Only selected device'],['decisionsPending','Pending human review']],selection);filter.onchange=()=>{selection=filter.value;render();};host.append(field('Query',filter));const actions=selection?read('input.query',{query:selection,args:{device,topic:'remappable'}}):doc.actions;host.append(table(['Action','Group','Metadata','Consume','Triggers / evidence'],actions.filter(match).map(a=>[a.id,a.group,a.display?.metadataStatus,a.consumesInput,details(a)])));
  }
  if(sub==='Devices'){const key=input(query);host.append(table(['Device','Kind','Profile'],doc.devices.map(d=>[d.label??d.id,d.kind,details(d)])),field('Exact key usage',key),button('Find key',()=>{query=key.value;const rows=read('input.query',{query:'keyUsage',args:{key:query}});host.append(table(['State','Key','Status'],rows.map(r=>[r.state,r.key,r.status])));}));}
  if(sub==='Conflicts'){const conflicts=read('input.conflicts',{device});host.append(node('p','',conflicts.length+' findings. Multiple kinds can describe one key. Trigger overlap does not establish runtime firing.'),table(['State','Key','Kind','Trace'],conflicts.filter(match).map(c=>[c.state,c.key,c.kind,details(c)])));}
  if(sub==='Screen links'){
   for(const screen of raw.screens){const card=node('section','ux-card'),s=select(doc.states.map(s=>[s.id,s.label??s.id]),doc.screens?.find(v=>v.id===screen.id)?.states[0]?.state),role=select(['base','overlay'],'base'),intent=select(['back','activate','pause','secondary','tertiary','view','up','down','left','right','previous-tab','next-tab'],'back'),action=select(doc.actions.map(a=>[a.id,a.label??a.id]),doc.actions[0]?.id);
    const resolved=screenInputs(doc,screen.id,device);card.append(node('h2','',screen.title),field('Input state',s),field('Role',role),button('Link state',()=>command('input.screen.link',{screen:screen.id,state:s.value,role:role.value})),field('Intent',intent),field('Input action',action),button('Bind intent',()=>command('input.intent.set',{screen:screen.id,intent:intent.value,action:action.value})),node('p','',resolved.warnings.join(' · ')),details(resolved),button('Show on Canvas',()=>{switchTo('Canvas');flow.select(screen.id);}));host.append(card);
   }
   const unlinked=doc.states.filter(s=>!doc.screens?.some(v=>v.states.some(x=>x.state===s.id)));host.append(node('h2','','States without screen links'),node('p','',unlinked.map(s=>s.id).join(' · ')));
  }
  if(sub==='Review'){
   const subject=select([...doc.actions.map(a=>['action:'+a.id,a.id]),...read('input.conflicts',{}).map(c=>['conflict:'+c.id,c.kind+' · '+c.state+' · '+c.key])],'action:'+doc.actions[0]?.id),topic=select(['remappable','linkedGroup','note','conflictVerdict','other'],'remappable'),value=input('');host.append(field('Action',subject),field('Topic',topic),field('Decision value',value),button('Record human decision',()=>command('input.decision.set',{subject:subject.value,topic:topic.value,value:value.value})),table(['Subject','Topic','Value','Origin'],(doc.decisions??[]).filter(match).map(d=>[d.subject,d.topic,d.value,d.origin??'import'])),details(raw.authoring?.inputImportReport??{}),button('Export review CSV',()=>{const quote=v=>'"'+String(v??'').replaceAll('"','""')+'"';download(['subject,topic,value,origin',...(doc.decisions??[]).map(d=>[d.subject,d.topic,d.value,d.origin].map(quote).join(','))].join('\n'),'input-review.csv');}));
  }
  if(sub==='Proposals'){
   const box=node('textarea');box.rows=16;box.value=JSON.stringify({type:'input.decision.set',expectedRevision:editor.snapshot().revision,origin:'assistant',summary:'Propose a remap review note',payload:{subject:'action:'+doc.actions[0]?.id,topic:'note',value:'Review this mapping with the UX owner.'}},null,2);const preview=node('pre');let proposed;
   host.append(node('p','','Paste an assistant command from your connected agent or author a local proposal. Preview does not apply it or imply a live AI connection.'),box,button('Preview proposal',()=>{proposed=JSON.parse(box.value);proposed.origin='assistant';const next=executeProjectCommand(editor.snapshot(),proposed);preview.textContent=JSON.stringify({revision:next.revision,result:next.result,changes:next.working.inputs.decisions},null,2);}),preview,button('Apply reviewed proposal',()=>{if(!proposed)throw Error('Preview the proposal first.');command(proposed.type,proposed.payload,'assistant',proposed.expectedRevision);}));
  }
  host.append(node('p','ux-limits','Static simulation. Native paths and metadata are read-only evidence. Complex triggers, modifiers and analog behavior are unknown; no engine writes.'));
 }
 function styles(){
  const raw=editor.snapshot().working,styles=raw.authoring?.styles??[],layout=node('div','ux-two-column'),list=node('div'),form=node('form','ux-card');let chosen=styles.find(s=>s.id===styleSelection)??styles[0];
  const name=input(chosen?.name??'New style'),fill=input(chosen?.fill??'#303030','color'),ink=input(chosen?.ink??'#ededed','color'),font=input(chosen?.fontSize??20,'number'),radius=input(chosen?.radius??4,'number'),spacing=input(chosen?.spacing??16,'number'),hover=input(chosen?.hover??'#505050','color');
  const preview=node('div','ux-style-preview');function draw(){preview.replaceChildren(buildControlPreview({id:'style-preview',type:'button',label:name.value,appearance:{fill:fill.value,ink:ink.value,fontSize:Number(font.value),radius:Number(radius.value)}},{settings:[]},'styled'));}form.oninput=draw;
  for(const s of styles)list.append(button(s.name,()=>{chosen=s;styleSelection=s.id;for(const [i,k]of [[name,'name'],[fill,'fill'],[ink,'ink'],[font,'fontSize'],[radius,'radius'],[spacing,'spacing'],[hover,'hover']])i.value=s[k]??'';draw();}));
  form.append(field('Style name',name),field('Fill',fill),field('Text color',ink),field('Typography size',font),field('Corner radius',radius),field('Spacing token',spacing),field('Hover color',hover),preview,button('Save style',()=>{const style={id:name.value.toLowerCase().replace(/[^a-z0-9]+/g,'-'),name:name.value,fill:fill.value,ink:ink.value,fontSize:Number(font.value),radius:Number(radius.value),spacing:Number(spacing.value),hover:hover.value};if(!style.id||style.fontSize<8||style.fontSize>160)throw Error('Use a name and font size between 8 and 160.');styleSelection=style.id;editor.change(r=>{r.authoring??={};r.authoring.styles=[...(r.authoring.styles??[]).filter(s=>s.id!==style.id),style];for(const screen of r.screens)for(const c of allLayerControls(screen))if(r.authoring.styleBindings?.[c.id]===style.id)c.appearance={...c.appearance,fill:style.fill,ink:style.ink,fontSize:style.fontSize,radius:style.radius,padding:style.spacing,hoverFill:style.hover};});}),button('Apply to selected elements',()=>{const context=flow.selectionContext();if(!context?.controls.length)throw Error('Select elements in Canvas Edit first.');editor.change(r=>{for(const c of allLayerControls(r.screens.find(s=>s.id===context.screen)))if(context.controls.includes(c.id)){c.appearance={...c.appearance,fill:fill.value,ink:ink.value,fontSize:Number(font.value),radius:Number(radius.value),padding:Number(spacing.value),hoverFill:hover.value};r.authoring??={};r.authoring.styleBindings??={};r.authoring.styleBindings[c.id]=name.value.toLowerCase().replace(/[^a-z0-9]+/g,'-');}});statusText='Shared style applied to selected elements; saving that style updates its bound elements.';}));layout.append(list,form);host.append(layout);draw();
 }
 function skills(){
  const raw=editor.snapshot().working,skills=raw.authoring?.skills??[],layout=node('div','ux-two-column'),list=node('div'),form=node('section','ux-card');const selectedSkill=skills.find(s=>s.id===skillSelection);const title=input(selectedSkill?.title??'New UX guidance'),text=node('textarea');text.rows=18;text.value=selectedSkill?.markdown??'# UX guidance\n\n- Check focus order and a visible Back route.\n- Propose changes before applying.\n';
  for(const s of skills)list.append(button(s.title,()=>{skillSelection=s.id;title.value=s.title;text.value=s.markdown;}));
  form.append(field('Title',title),field('Guidance Markdown',text),button('Save reusable skill',()=>{const id=title.value.toLowerCase().replace(/[^a-z0-9]+/g,'-');if(!id||text.value.length>30000)throw Error('Provide a title and up to 30,000 characters.');skillSelection=id;editor.change(r=>{r.authoring??={};r.authoring.skills=[...(r.authoring.skills??[]).filter(s=>s.id!==id),{id,title:title.value,markdown:text.value,resources:{}}];});}),button('Apply guidance to selected screen',()=>{const context=flow.selectionContext();if(!context?.screen)throw Error('Select a screen on Canvas first.');editor.change(r=>{r.authoring??={};r.authoring.guidance??={};r.authoring.guidance[context.screen]={title:title.value,markdown:text.value};});statusText='Guidance attached to the screen for human or assistant review. No script or automatic edits executed.';}),button('Open shared skill library',()=>document.getElementById('skill-library-open')?.click()),node('p','','Project skills travel with this project. The shared library retains its own revisioned source; applying guidance creates an explicit project snapshot.'));layout.append(list,form);host.append(layout);
 }
 switchTo('Canvas');return {switchTo};
}
