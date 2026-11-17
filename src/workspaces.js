import { node, buildControlPreview } from './view.js';
import { executeProjectCommand } from './commands.js';
import { screenInputs } from './input-domain.js';
import { allLayerControls } from './hierarchy.js';

export function mountWorkspaces(editor,flow){
 const $=id=>document.getElementById(id),nav=node('nav','ux-workspaces'),host=node('section','ux-workspace');
 nav.setAttribute('aria-label','Workspaces');host.hidden=true;document.querySelector('.workbar').insertBefore(nav,$('quick-tools'));$('flow-workspace').after(host);
 let current='Canvas',sub='Contexts',device='all',query='',chosenState='',selection='',statusText='',styleSelection='',skillSelection='',skillContext='Local guidance',libraryTab='Assets';
 const buttons=new Map(),panels=new Map(),screenLinkDrafts=new Map(),disclosureStates=new Map(),inputDevices=new Map();
 function button(label,action){const b=node('button','',label);b.type='button';b.onclick=()=>{try{action();}catch(e){statusText=e.message;status.textContent=statusText;}};return b;}
 const status=node('output','ux-status');status.setAttribute('role','status');
 function command(type,payload,origin='human',expectedRevision=editor.snapshot().revision){const c={type,payload,origin,expectedRevision,summary:type};document.dispatchEvent(new CustomEvent('turboux-command',{detail:c}));const result=editor.dispatch(c);statusText='Changes applied. Save to keep them in the local project library.';return result;}
 function read(type,payload){const s=editor.snapshot();return executeProjectCommand(s,{type,payload,origin:'human',expectedRevision:s.revision,summary:type}).result;}
 function download(value,name,type='application/json'){const a=node('a'),url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)],{type}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 function field(label,control){const l=node('label','',label);control.setAttribute('aria-label',label);l.append(control);return l;}
 function input(value='',type='text'){const i=node('input');i.type=type;i.value=value;return i;}
 function select(items,value){const s=node('select');for(const item of items){const [v,label]=Array.isArray(item)?item:[item,item];const o=node('option','',label);o.value=v;s.append(o);}s.value=value;return s;}
 function table(headers,rows){const t=node('table','ux-table'),head=node('thead'),tr=node('tr');for(const h of headers)tr.append(node('th','',h));head.append(tr);t.append(head);const body=node('tbody');for(const row of rows){const line=node('tr');for(const value of row){const cell=node('td');if(value instanceof Node)cell.append(value);else cell.textContent=String(value??'—');line.append(cell);}body.append(line);}t.append(body);return t;}
 function rememberDisclosure(element,id){const key=JSON.stringify([editor.snapshot().working.id,sub,id]);element.dataset.workspaceDisclosure=id;element.open=disclosureStates.get(key)??false;element.addEventListener('toggle',()=>{if(element.isConnected)disclosureStates.set(key,element.open);});return element;}
 function details(value,id){const d=rememberDisclosure(node('details'),id),summary=node('summary','','Inspect metadata / evidence'),pre=node('pre','',JSON.stringify(value,null,2));d.append(summary,pre);return d;}
 function disclosures(){if(current!=='Inputs'||host.hidden||document.body.hasAttribute('data-empty'))return [];return [...host.querySelectorAll('[data-workspace-disclosure]')].map(element=>({id:element.dataset.workspaceDisclosure,label:element.querySelector('summary').textContent,expanded:element.open}));}
 function setDisclosures(name,changes){if(current!=='Inputs'||name!==sub||host.hidden||document.body.hasAttribute('data-empty'))throw Error('Open the requested Inputs tab before changing its disclosures.');const entries=[...host.querySelectorAll('[data-workspace-disclosure]')],targets=changes.map(change=>{const element=entries.find(item=>item.dataset.workspaceDisclosure===change.id);if(!element||typeof change.expanded!=='boolean')throw Error('Unknown visible Inputs disclosure: '+change.id);return {element,change};});for(const {element,change}of targets){element.open=change.expanded;disclosureStates.set(JSON.stringify([editor.snapshot().working.id,sub,change.id]),change.expanded);}return disclosures();}
 function inputDeviceState(){if(current!=='Inputs'||host.hidden||document.body.hasAttribute('data-empty')||['Review','Proposals'].includes(sub))return null;const doc=editor.snapshot().working.inputs;if(!doc)return null;return {selected:device,available:['all',...doc.devices.map(d=>d.id)],tab:sub};}
 function setInputDevice(name,value){const state=inputDeviceState();if(!state||name!==sub)throw Error('Open the requested Inputs tab with a Device filter first.');if(!state.available.includes(value))throw Error('Choose a device from the current input document.');device=value;inputDevices.set(editor.snapshot().working.id,value);render();return inputDeviceState();}
 function switchTo(name){current=name;for(const [n,b]of buttons)b.setAttribute('aria-current',n===name?'page':'false');document.body.dataset.uxWorkspace=name;
  $('guide').hidden=name!=='Documentation';$('workbench').hidden=true;$('quick-tools').hidden=false;$('flow-workspace').hidden=name!=='Canvas';host.hidden=name==='Canvas'||name==='Documentation';
  for(const p of panels.values())p.hidden=true;
  if($('react-asset-library-root'))$('react-asset-library-root').hidden=true;
  if(name==='Documentation'){document.dispatchEvent(new Event('turboux-documentation'));return;}if(name==='Canvas'&&!document.body.hasAttribute('data-empty')){flow.show();return;}render();
 }
 for(const name of ['Canvas','Element Factory','Styles','Skills','Inputs','Library']){const b=button(name,()=>switchTo(name));buttons.set(name,b);nav.append(b);}
 document.addEventListener('turboux-workspace',e=>switchTo(e.detail));
 function sharedSkills(){const panel=document.getElementById('shared-skill-editor');if(panel&&!panels.has('Shared packages')){panel.classList.add('ux-docked');panel.hidden=true;host.append(panel);panels.set('Shared packages',panel);}return panel;}
 document.addEventListener('turboux-shared-skills-ready',()=>{sharedSkills();if(current==='Skills')render();});
 document.addEventListener('turboux-skill-context',event=>{if(!['Local guidance','Shared packages'].includes(event.detail))return;skillContext=event.detail;sharedSkills();switchTo('Skills');});
 sharedSkills();
 document.addEventListener('turboui-project',()=>{if(current!=='Canvas')render();});
 document.addEventListener('turboui-presets',()=>{const p=document.querySelector('.element-browser');if(current==='Element Factory'&&p)p.hidden=false;});
 function dock(selector,name){const panel=document.querySelector(selector);if(!panel)return null;if(!panels.has(name)){panel.classList.add('ux-docked');panel.hidden=true;panel.showModal=()=>{panel.open=true;if(current!==name)switchTo(name);};panel.close=()=>switchTo('Canvas');host.append(panel);panels.set(name,panel);}return panel;}
 dock('.element-browser','Element Factory');dock('.asset-library','Library');
 function render(){
  if(document.body.hasAttribute('data-empty')&&current!=='Library'&&current!=='Skills'){
   $('flow-workspace').hidden=true;host.hidden=false;for(const p of panels.values())p.hidden=true;
   for(const child of [...host.children])if(!child.classList.contains('ux-docked')&&child.id!=='react-asset-library-root')child.remove();
   const empty=document.querySelector('.empty-workspace');if(empty)empty.hidden=true;
   const card=node('section','ux-card');card.append(node('h1','',current),node('p','','Open a project to author '+current.toLowerCase()+'. Your saved projects and shared assets stay in the local library.'));
   for(const [label,value]of [['New project','new'],['Import project','import']])card.append(button(label,()=>{const picker=$('project-selector');picker.value=value;picker.dispatchEvent(new Event('change'));}));host.append(card);return;
  }
  if(current==='Skills'){const empty=document.querySelector('.empty-workspace');if(empty)empty.hidden=true;}
  $('flow-workspace').hidden=current!=='Canvas';
  for(const child of [...host.children])if(!child.classList.contains('ux-docked')&&child.id!=='react-asset-library-root')child.remove();
  const title=node('header','ux-heading');title.append(node('h1','',current),node('span','',current==='Library'||(current==='Skills'&&skillContext==='Shared packages')?'Shared library · all projects':document.body.hasAttribute('data-empty')?'Open a project':editor.snapshot()?.working.title??'Open a project'));host.prepend(title);host.append(status);status.textContent=statusText;
  if(current==='Element Factory'){const tools=node('div','ux-tools');tools.append(button('Build with agent',()=>document.getElementById('builder-open')?.click()),button('Refresh shared presets',()=>document.getElementById('refresh-presets')?.click()));host.append(tools);const p=panels.get(current);if(p){host.append(p);p.hidden=false;p.open=true;p.querySelector('[data-close]').hidden=true;document.querySelector('#canvas-palette button[data-factory-launch]')?.click();}return;}
  if(current==='Library'){
   const tabs=node('nav','ux-subviews');tabs.setAttribute('aria-label','Asset types');for(const name of ['Assets','Fonts','Icons']){const b=button(name,()=>{libraryTab=name;render();});b.setAttribute('aria-pressed',String(libraryTab===name));tabs.append(b);}host.append(tabs);
   const p=panels.get(current),binary=$('react-asset-library-root');if(p){host.append(p);p.hidden=libraryTab==='Assets';p.open=true;p.querySelector('nav').hidden=true;p.querySelector('[data-close]').hidden=true;}
   if(binary){host.append(binary);binary.hidden=libraryTab!=='Assets';}
   if(libraryTab==='Assets'){if(binary)document.dispatchEvent(new Event('turboui-binary-library'));else host.append(node('p','','The shared asset service is starting. Reopen this workspace when Save is available.'));}
   else p?.querySelector(libraryTab==='Fonts'?'[data-fonts]':'[data-icons]').click();return;
  }
  if(current==='Skills'){skills();return;}
  if(!editor.snapshot())return;
  if(current==='Inputs')inputs();if(current==='Styles')styles();
 }
 new MutationObserver(()=>switchTo(current)).observe(document.body,{attributes:true,attributeFilter:['data-empty']});
 function inputs(){
  const raw=editor.snapshot().working,doc=raw.inputs,tools=node('div','ux-tools'),file=input('','file');file.accept='.json';file.hidden=true;
  file.onchange=async()=>{try{if(!file.files[0])return;if(file.files[0].size>750000)throw Error('Input file exceeds 750 KB');command('input.import',{doc:JSON.parse(await file.files[0].text())},'import');statusText='Imported evidence. Cached conflicts discarded; all views recomputed.';render();}catch(e){status.textContent=e.message;}};
  tools.append(button('Import input JSON',()=>file.click()),file,button('Export input JSON',()=>download(read('input.export',{}),'inputs.turboux.json')));host.append(tools);
  if(!doc){tools.querySelectorAll('button')[1].disabled=true;host.append(node('p','','Create an input document or import evidence to author states, mapping contexts, actions and review decisions.'),button('Create input document',()=>command('input.import',{doc:{format:'turboux-input',version:1,source:{adapter:'generic',readAt:new Date().toISOString(),method:'manual',note:'Authored input document; no engine evidence imported.'},devices:[{id:'keyboard',kind:'keyboard',label:'Keyboard'}],actions:[],contexts:[],states:[],screens:[],decisions:[]}})));return;}
  host.append(node('p','ux-summary',doc.actions.length+' actions · '+doc.contexts.length+' contexts · '+doc.states.length+' states · '+(doc.decisions?.length??0)+' decisions'));
  const adapter=raw.authoring?.inputAdapter;if(adapter)host.append(node('p','ux-limits',Object.values(adapter.labels??{}).join(' · ')+' · '+(adapter.activation??'')));
  const tabs=node('nav','ux-subviews');for(const name of ['Contexts','States','Actions','Devices','Conflicts','Screen links','Review','Proposals']){const b=button(name,()=>{sub=name;query='';render();});b.setAttribute('aria-pressed',String(name===sub));tabs.append(b);}host.append(tabs);
  device=inputDevices.get(raw.id)??'all';if(device!=='all'&&!doc.devices.some(d=>d.id===device))device='all';
  const filters=node('div','ux-tools'),search=input(query,'search'),devices=select([['all','All devices'],...doc.devices.map(d=>[d.id,d.label??d.id])],device);search.placeholder='Filter '+sub.toLowerCase();search.onchange=()=>{query=search.value;render();};devices.onchange=()=>setInputDevice(sub,devices.value);if(sub!=='Proposals')filters.append(field('Search',search));if(!['Review','Proposals'].includes(sub))filters.append(field('Device',devices));if(filters.childElementCount)host.append(filters);
  const match=x=>JSON.stringify(x).toLowerCase().includes(query.toLowerCase());
  const kind={Contexts:'contexts',States:'states',Actions:'actions',Devices:'devices'}[sub];
  if(kind){const manage=rememberDisclosure(node('details','ux-card'),'records:'+kind);manage.append(node('summary','','Create, edit or delete '+kind));const picker=select([['','New record'],...doc[kind].map(v=>[v.id,v.label??v.id])],''),id=input(''),label=input(''),deviceKind=select(['keyboard','mouse','gamepad','touch','other'],'keyboard');let original=null;
   picker.onchange=()=>{original=doc[kind].find(v=>v.id===picker.value);id.value=original?.id??'';id.disabled=!!original;label.value=original?.label??'';deviceKind.value=original?.kind??'keyboard';};
   manage.append(field('Record',picker),field('Stable ID',id),field('Record label',label));if(kind==='devices')manage.append(field('Device kind',deviceKind));
   manage.append(button('Save record',()=>{const value={...(original??{}),id:id.value,label:label.value};if(kind==='devices')value.kind=deviceKind.value;if(kind==='contexts')value.mappings??=[];if(kind==='states')value.contexts??=[];command('input.entity.save',{kind,value});}),button('Delete record',()=>command('input.entity.remove',{kind,id:id.value})),node('p','ux-limits','Referenced records cannot be deleted until their mappings, state links and review decisions are removed. Changes stay in the proposed document.'));host.append(manage);
  }
  if(sub==='Contexts'){
   const form=rememberDisclosure(node('details','ux-card'),'mapping');form.append(node('summary','','Propose a mapping change'));const context=select(doc.contexts.map(c=>c.id),doc.contexts[0]?.id),action=select(doc.actions.map(a=>a.id),doc.actions[0]?.id),key=input(''),dev=select(doc.devices.map(d=>d.id),'keyboard'),index=input('','number');form.append(field('Context',context),field('Action',action),field('Key',key),field('Device mapping',dev),field('Existing mapping index · blank appends',index),button('Apply mapping proposal',()=>command('input.mapping.set',{context:context.value,action:action.value,key:key.value,device:dev.value,...(index.value!==''?{index:Number(index.value)}:{})})),button('Remove mapping',()=>command('input.mapping.remove',{context:context.value,index:Number(index.value)})));host.append(form);
  }
  if(sub==='Contexts')host.append(table(['Context','Mappings','Used by states','Evidence'],doc.contexts.filter(match).map(c=>[c.label??c.id,c.mappings.filter(m=>device==='all'||m.device===device).map(m=>m.key+' → '+m.action).join('\n'),doc.states.filter(s=>s.contexts.some(v=>v.context===c.id)).map(s=>s.id).join('\n'),details(c,'context:'+c.id)])));
  if(sub==='States'){
   const states=doc.states.filter(match);chosenState=states.some(s=>s.id===chosenState)?chosenState:states[0]?.id;const picker=select(states.map(s=>[s.id,s.label??s.id]),chosenState);picker.onchange=()=>{chosenState=picker.value;render();};host.append(field('State',picker));
   if(chosenState){const edit=rememberDisclosure(node('details','ux-card'),'activation:'+chosenState);edit.append(node('summary','','Propose context activation'));const c=select(doc.contexts.map(c=>c.id),doc.contexts[0]?.id),priority=input('0','number');edit.append(field('Mapping context',c),field('Context priority',priority),button('Set active context',()=>command('input.state.context.set',{state:chosenState,context:c.value,priority:Number(priority.value)})),button('Remove active context',()=>command('input.state.context.set',{state:chosenState,context:c.value,priority:Number(priority.value),remove:true})));host.append(edit);}
   if(chosenState){const s=doc.states.find(s=>s.id===chosenState),resolved=read('input.resolve',{state:chosenState,device});host.append(details(s,'state:'+s.id),table(['Context','Priority'],resolved.contexts.map(c=>[c.context,c.priority])),table(['Key','Device','Effective action','Status'],resolved.keys.map(k=>[k.key,k.device,k.winner,k.status])));}
  }
  if(sub==='Actions'){
   const edit=rememberDisclosure(node('details','ux-card'),'action-metadata');edit.append(node('summary','','Propose action metadata'));const a=select(doc.actions.map(a=>a.id),doc.actions[0]?.id),label=input(''),remap=input('');const loadAction=()=>{const current=doc.actions.find(v=>v.id===a.value);label.value=current?.label??'';remap.value=current?.display?.remapName??'';};a.onchange=loadAction;loadAction();edit.append(field('Action',a),field('Display label',label),field('Remap name',remap),button('Apply metadata proposal',()=>command('input.action.patch',{action:a.value,fields:{label:label.value,display:{...(doc.actions.find(v=>v.id===a.value).display??{}),remapName:remap.value||null,metadataStatus:'unknown'}}})));host.append(edit);

   const filter=select([['','All actions'],['actionsWithoutRemapName','Missing remap name'],['actionsMetadataNotOk','Metadata needs review'],['actionsInNoState','In no state'],['actionsDeviceOnly','Only selected device'],['decisionsPending','Pending human review']],selection);filter.onchange=()=>{selection=filter.value;render();};host.append(field('Query',filter));const actions=selection?read('input.query',{query:selection,args:{device,topic:'remappable'}}):doc.actions;host.append(table(['Action','Group','Metadata','Consume','Triggers / evidence'],actions.filter(a=>match(a)&&(device==='all'||doc.contexts.some(c=>c.mappings.some(m=>m.action===a.id&&m.device===device)))).map(a=>[a.id,a.group,a.display?.metadataStatus,a.consumesInput,details(a,'action:'+a.id)])));
  }
  if(sub==='Devices'){const key=input(''),results=node('div','ux-key-results');host.append(table(['Device','Kind','Profile'],doc.devices.filter(d=>match(d)&&(device==='all'||d.id===device)).map(d=>[d.label??d.id,d.kind,details(d,'device:'+d.id)])),field('Exact key usage',key),button('Find key',()=>{const rows=read('input.query',{query:'keyUsage',args:{key:key.value}});results.replaceChildren(table(['State','Key','Status'],rows.map(r=>[r.state,r.key,r.status])));}),results);}
  if(sub==='Conflicts'){const conflicts=read('input.conflicts',{device});host.append(node('p','',conflicts.length+' findings. Multiple kinds can describe one key. Trigger overlap does not establish runtime firing.'),table(['State','Key','Kind','Trace'],conflicts.filter(match).map(c=>[c.state,c.key,c.kind,details(c,'conflict:'+c.id)])));}
  if(sub==='Screen links'){
   for(const screen of raw.screens.filter(match)){const draftKey=raw.id+':'+screen.id,draft=screenLinkDrafts.get(draftKey)??{},card=node('section','ux-card'),s=select(doc.states.map(s=>[s.id,s.label??s.id]),draft.state??doc.screens?.find(v=>v.id===screen.id)?.states[0]?.state??doc.states[0]?.id),role=select(['base','overlay'],draft.role??'base'),intent=select(['back','activate','pause','secondary','tertiary','view','up','down','left','right','previous-tab','next-tab'],draft.intent??'back'),action=select(doc.actions.map(a=>[a.id,a.label??a.id]),draft.action??doc.actions[0]?.id);
    for(const control of [s,role,intent,action])control.onchange=()=>screenLinkDrafts.set(draftKey,{state:s.value,role:role.value,intent:intent.value,action:action.value});
    const resolved=screenInputs(doc,screen.id,device);card.append(node('h2','',screen.title),field('Input state',s),field('Role',role),button('Link state',()=>command('input.screen.link',{screen:screen.id,state:s.value,role:role.value})),button('Unlink state',()=>command('input.screen.link',{screen:screen.id,state:s.value,remove:true})),field('Intent',intent),field('Input action',action),button('Bind intent',()=>command('input.intent.set',{screen:screen.id,intent:intent.value,action:action.value})),button('Unbind intent',()=>command('input.intent.remove',{screen:screen.id,intent:intent.value})),node('p','',resolved.warnings.join(' · ')),details(resolved,'screen:'+screen.id),button('Show on Canvas',()=>{switchTo('Canvas');flow.select(screen.id);}));host.append(card);
   }
   const unlinked=doc.states.filter(s=>!doc.screens?.some(v=>v.states.some(x=>x.state===s.id)));host.append(node('h2','','States without screen links'),node('p','',unlinked.map(s=>s.id).join(' · ')));
  }
  if(sub==='Review'){
   const subject=select([...doc.actions.map(a=>['action:'+a.id,a.id]),...read('input.conflicts',{}).map(c=>['conflict:'+c.id,c.kind+' · '+c.state+' · '+c.key])],'action:'+doc.actions[0]?.id),topic=select(['remappable','linkedGroup','note','conflictVerdict','other'],'remappable'),value=input('');host.append(field('Action',subject),field('Topic',topic),field('Decision value',value),button('Record human decision',()=>command('input.decision.set',{subject:subject.value,topic:topic.value,value:value.value})),table(['Subject','Topic','Value','Origin','Review'],(doc.decisions??[]).filter(match).map(d=>[d.subject,d.topic,d.value,d.origin??'import',button('Remove decision',()=>command('input.decision.remove',{subject:d.subject,topic:d.topic,origin:d.origin??'import'}))])),details(raw.authoring?.inputImportReport??{},'import-report'),button('Export review CSV',()=>download(read('input.export',{format:'review-csv'}),'input-review.csv','text/csv')));
  }
  if(sub==='Proposals'){
   const box=node('textarea');box.rows=16;box.value=JSON.stringify({type:'input.decision.set',expectedRevision:editor.snapshot().revision,origin:'assistant',summary:'Propose a remap review note',payload:{subject:'action:'+doc.actions[0]?.id,topic:'note',value:'Review this mapping with the UX owner.'}},null,2);const preview=node('pre');let proposed;box.oninput=()=>{proposed=null;preview.textContent='Proposal changed. Preview again before applying.';};
   host.append(node('p','','Paste an assistant command from your connected agent or author a local proposal. Preview does not apply it or imply a live AI connection.'),box,button('Preview proposal',()=>{proposed=null;const candidate=JSON.parse(box.value);candidate.origin='assistant';const next=executeProjectCommand(editor.snapshot(),candidate);proposed=candidate;preview.textContent=JSON.stringify({revision:next.revision,result:next.result,changes:next.working.inputs.decisions},null,2);}),preview,button('Apply reviewed proposal',()=>{if(!proposed)throw Error('Preview the proposal first.');command(proposed.type,proposed.payload,'assistant',proposed.expectedRevision);}));
  }
  host.append(node('p','ux-limits','Static simulation. Native paths and metadata are read-only evidence. Complex triggers, modifiers and analog behavior are unknown; no engine writes.'));
 }
 const drafts=new Map();
 function draftKey(kind){return editor.snapshot().working.id+':'+kind;}
 function selectionNote(){const c=flow.selectionContext();const raw=editor.snapshot().working;return c?.screen?(raw.screens.find(s=>s.id===c.screen)?.title??c.screen)+' · '+(c.controls?.length??0)+' selected elements':'Select a screen or elements in Canvas to apply.';}
 function styles(){
  const raw=editor.snapshot().working,items=raw.authoring?.styles??[],layout=node('div','ux-two-column'),list=node('aside','ux-resource-list'),form=node('section','ux-card');
  const chosen=items.find(s=>s.id===styleSelection),draft=drafts.get(draftKey('style'))??chosen??{name:'New style',fill:'#303030',ink:'#ededed',fontSize:20,radius:4,spacing:16,hover:'#505050'};
  const fields={};for(const [key,label,type]of [['name','Style name','text'],['fill','Fill','color'],['ink','Text color','color'],['fontSize','Typography size','number'],['radius','Corner radius','number'],['spacing','Spacing token','number'],['hover','Hover color','color']]){const control=input(draft[key],type);fields[key]=control;form.append(field(label,control));}
  function value(){return Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.type==='number'?Number(v.value):v.value]));}
  function reset(id=''){styleSelection=id;drafts.delete(draftKey('style'));render();}
  list.append(button('New style',()=>reset()));for(const item of items){const b=button(item.name,()=>reset(item.id));b.setAttribute('aria-pressed',String(item.id===styleSelection));list.append(b);}if(!items.length)list.append(node('p','','No styles yet. Create one to reuse colors and spacing.'));
  const preview=node('div','ux-style-preview');function draw(){const v=value();preview.replaceChildren(buildControlPreview({id:'style-preview',type:'button',label:v.name,appearance:{fill:v.fill,ink:v.ink,fontSize:v.fontSize,radius:v.radius,padding:v.spacing,hoverFill:v.hover}},{settings:[]},'styled'));}form.oninput=()=>{drafts.set(draftKey('style'),value());draw();};
  const save=button('Save style',()=>{const v=value(),id=styleSelection||v.name.toLowerCase().replace(/[^a-z0-9]+/g,'-');styleSelection=id;command('style.save',{style:{id,...v}});drafts.delete(draftKey('style'));render();});
  const apply=button('Apply to selected elements',()=>{const c=flow.selectionContext();command('style.apply',{id:styleSelection,screen:c?.screen,controls:c?.controls??[]});});apply.disabled=!chosen||!flow.selectionContext()?.controls?.length;
  const remove=button('Delete style',()=>{command('style.remove',{id:styleSelection});reset();});remove.disabled=!chosen;
  form.append(preview,node('p','ux-context',selectionNote()),save,apply,remove,node('p','ux-limits','Editing a saved style updates bound elements. Deleting it detaches the style and retains their current appearance. Undo restores the project change.'));layout.append(list,form);host.append(layout);draw();
 }
 function skills(){
  const tabs=node('nav','ux-subviews');tabs.setAttribute('aria-label','Skill contexts');for(const name of ['Local guidance','Shared packages']){const b=button(name,()=>{skillContext=name;if(name==='Shared packages'){render();$('skill-library-open')?.click();}else render();});b.setAttribute('aria-pressed',String(name===skillContext));tabs.append(b);}host.append(tabs);
  const shared=sharedSkills();if(shared)shared.hidden=skillContext!=='Shared packages';
  if(skillContext==='Shared packages'){host.append(node('p','ux-context','Shared packages are saved across projects. Switching workspaces or contexts keeps unsaved fields; Save revision writes them to the shared library.'));if(shared){host.append(shared);shared.hidden=false;}else host.append(node('p','','The shared skill service is starting. Reopen this context when Save is available.'));return;}
  host.append(node('p','ux-context','Local guidance belongs to the current project. Applying it attaches a snapshot to the selected screen.'));
  if(document.body.hasAttribute('data-empty')||!editor.snapshot()){host.append(node('p','','Open a project to write local guidance. Shared packages remain available without a project.'));return;}
  const raw=editor.snapshot().working,items=raw.authoring?.skills??[],layout=node('div','ux-two-column'),list=node('aside','ux-resource-list'),form=node('section','ux-card'),chosen=items.find(s=>s.id===skillSelection),draft=drafts.get(draftKey('skill'))??chosen??{title:'New UX guidance',markdown:'# UX guidance\n\n- Check focus order and a visible Back route.\n- Propose changes before applying.\n'};
  const title=input(draft.title),text=node('textarea');text.rows=14;text.value=draft.markdown;
  function reset(id=''){skillSelection=id;drafts.delete(draftKey('skill'));render();}
  list.append(button('New guidance',()=>reset()));for(const item of items){const b=button(item.title,()=>reset(item.id));b.setAttribute('aria-pressed',String(item.id===skillSelection));list.append(b);}if(!items.length)list.append(node('p','','No project guidance yet. Create reusable notes, then attach a snapshot to a screen.'));
  form.oninput=()=>drafts.set(draftKey('skill'),{title:title.value,markdown:text.value});
  const save=button('Save reusable skill',()=>{const id=skillSelection||title.value.toLowerCase().replace(/[^a-z0-9]+/g,'-');skillSelection=id;command('guidance.save',{skill:{id,title:title.value,markdown:text.value,resources:{}}});drafts.delete(draftKey('skill'));render();});
  const apply=button('Apply guidance to selected screen',()=>command('guidance.apply',{id:skillSelection,screen:flow.selectionContext()?.screen}));apply.disabled=!chosen||!flow.selectionContext()?.screen;
  const remove=button('Delete guidance',()=>{command('guidance.remove',{id:skillSelection});reset();});remove.disabled=!chosen;
  const detach=button('Detach screen guidance',()=>command('guidance.detach',{screen:flow.selectionContext()?.screen}));detach.disabled=!raw.authoring?.guidance?.[flow.selectionContext()?.screen];
  form.append(field('Title',title),field('Guidance Markdown',text),node('p','ux-context',selectionNote()),save,apply,detach,remove,node('p','ux-limits','Applying attaches a screen snapshot. Editing or deleting reusable guidance preserves attached snapshots. No script or agent runs automatically.'));
  layout.append(list,form);host.append(layout);
 }
 switchTo('Canvas');return {switchTo,disclosures,setDisclosures,inputDeviceState,setInputDevice};
}
