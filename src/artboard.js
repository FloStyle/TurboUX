import { openNameDialog } from './name-dialog.js';
import { editLayerSelection } from './layer-edit.js';
import { mountShowcase } from './showcase-render.js';
import { snapGridPoint } from './grid.js';
import { paintGrid } from './grid-view.js';
import { layerState, groupMembers, allLayerControls } from './hierarchy.js';
import { moveBoxes, alignBoxes, snapMove } from './geometry.js';
import { paintPresentation } from './presentation.js';
import { componentRegistry, saveUserPreset } from './registry.js';
import { playMotion } from './motion.js';
import { paintMaterial, linearHex, hexLinear } from './material.js';
import { paletteEvidence } from './package-data.js';
import { node, buildControlPreview } from './view.js';
import { referenceAsset } from './package-data.js';

// Authored geometry lives in the working model, never in reference image pixels.
export function createArtboard(editor, inspect, message) {
  let selected = null, screenId = null, currentBody = null, cancelGesture = null;
  let selection = new Set(),selectedGroup=null,insertTab=null;const activeTabs=new Map();
  let grid = true, snap = true, guides=true, step = 8, reference = true, viewMode = 'styled';
  const panel = document.getElementById('layer-panel');
  const defaults = index => ({ x: 96, y: 120 + index * 88, width: 360, height: 64, order: index });
  const disclosureState=new Map();let previewAnimations=[];
  function disclosure(element,id,initial=false,scope=selected??''){
    const key=JSON.stringify([editor.snapshot().working.id,screenId,scope,id]);element.dataset.disclosure=id;element.open=disclosureState.get(key)??initial;
    element.addEventListener('toggle',()=>{if(element.isConnected)disclosureState.set(key,element.open);});return element;
  }
  function disclosures(){return [...panel.querySelectorAll('[data-disclosure]')].map(element=>({id:element.dataset.disclosure,label:element.querySelector(':scope>summary')?.textContent??'',expanded:element.open}));}
  function setDisclosures(changes){
    if(!currentBody?.isConnected||panel.hidden)throw Error('Open the Edit inspector before changing disclosures.');
    const targets=changes.map(change=>{const element=[...panel.querySelectorAll('[data-disclosure]')].find(item=>item.dataset.disclosure===change.id);if(!element||typeof change.expanded!=='boolean')throw Error('Unknown disclosure in the current inspector; inspect available IDs.');return {element,expanded:change.expanded};});
    for(const {element,expanded}of targets)element.open=expanded;
  }
  function stopPreview(){for(const animation of previewAnimations)animation.cancel();previewAnimations=[];}
  function previewMotion(index){
    const raw=editor.snapshot().working,control=allLayerControls(raw.screens.find(screen=>screen.id===screenId)??{controls:[]}).find(item=>item.id===selected),track=control?.motion?.[index];
    if(selection.size!==1||!control?.box||!Number.isInteger(index)||index<0||!track)throw Error('Select one placed layer and an existing animation track.');
    const layer=[...(currentBody?.querySelectorAll('[data-layer]')??[])].find(item=>item.dataset.layer===selected);if(!layer)throw Error('Selected authored layer is not visible.');
    stopPreview();const animations=playMotion(layer,[track],track.trigger);previewAnimations=animations;
    Promise.allSettled(animations.map(animation=>animation.finished)).then(()=>{for(const animation of animations)animation.cancel();if(previewAnimations===animations)previewAnimations=[];});
    return {trigger:track.trigger,duration:track.duration,started:animations.length,reducedMotion:globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches};
  }
  function viewPreferences() {
    const screen=editor.snapshot()?.working.screens.find(item=>item.id===screenId);
    return {grid:screen?.grid?.visible??grid,snap:screen?.grid?.snap??snap,guides,reference,gridUnits:step,assignedGrid:screen?.grid?.preset??null};
  }
  function setViewPreferences(values) {
    const raw=editor.snapshot()?.working,screen=raw?.screens.find(item=>item.id===screenId);
    if(!currentBody?.isConnected||!screen)throw Error('Enter a screen in Edit before changing artboard preferences.');
    for(const [key,value]of Object.entries(values)){
      if(!['grid','snap','guides','reference','gridUnits'].includes(key))throw Error('Unknown artboard preference.');
      if(key==='gridUnits'){if(!Number.isInteger(value)||value<1||value>128)throw Error('Grid step must be 1–128 artboard units.');}
      else if(typeof value!=='boolean')throw Error('Artboard flag must be boolean.');
    }
    if(screen.grid&&['grid','snap','gridUnits'].some(key=>Object.hasOwn(values,key)))throw Error('This screen uses an assigned grid. Use grid.edit for its visibility, snapping or units.');
    ({grid,snap,guides,reference,gridUnits:step}={grid,snap,guides,reference,gridUnits:step,...values});
    render(currentBody,screen,raw);
  }
  function change(id, update) {
    editor.change(raw => { const screen = raw.screens.find(item => item.id === screenId); const control = allLayerControls(screen).find(item => item.id === id); update(control, screen, raw); screen.evidence = { status:'proposed', method:'source-review', note:'Authored layer geometry; capture pixels unchanged.' }; }, screenId);
  }
  function changeBoxes(items,boxes){if(!items.length)return;editor.dispatch({type:'layer.boxes.set',expectedRevision:editor.snapshot().revision,origin:'human',summary:'Transform selected element boxes',payload:{screen:screenId,items:items.map((item,i)=>({id:item.id,box:boxes[i]}))}});}
  function movable(screen,ids){const expanded=new Set(ids);for(const control of screen.controls)if(expanded.has(control.id)&&control.type==='tabs')for(const child of control.tabs.flatMap(t=>t.controls))expanded.add(child.id);return allLayerControls(screen).filter(c=>expanded.has(c.id)&&c.box&&!layerState(screen,c).locked&&!layerState(screen,c).hidden);}
  function nudge(event){if(!currentBody||!selection.size||!event.key.startsWith('Arrow'))return false;const raw=editor.snapshot().working,screen=raw.screens.find(s=>s.id===screenId),items=movable(screen,selection),amount=event.shiftKey?10:1;const dx=event.key==='ArrowLeft'?-amount:event.key==='ArrowRight'?amount:0,dy=event.key==='ArrowUp'?-amount:event.key==='ArrowDown'?amount:0;changeBoxes(items,event.altKey?items.map(c=>({...c.box,width:Math.max(8,Math.min(raw.viewport.width-c.box.x,c.box.width+dx)),height:Math.max(8,Math.min(raw.viewport.height-c.box.y,c.box.height+dy))})):moveBoxes(items.map(c=>c.box),dx,dy,raw.viewport));return true;}
  function position(style, box, viewport) { Object.assign(style, { left: box.x / viewport.width * 100 + '%', top: box.y / viewport.height * 100 + '%', width: box.width / viewport.width * 100 + '%', height: box.height / viewport.height * 100 + '%', zIndex: String((box.order ?? 0) + 10001) }); }
  function render(body, screen, raw) {
    stopPreview();
    if (screenId !== screen.id) {const requested=editor.snapshot().editor.selection;selection=new Set(requested?.screen===screen.id?requested.controls:[]);selected=[...selection][0]??null;selectedGroup=null;insertTab=null;for(const tabs of screen.controls.filter(c=>c.type==='tabs')){const page=tabs.tabs.find(t=>t.controls.some(c=>c.id===selected));if(page){activeTabs.set(tabs.id,page.id);insertTab=page.id;}}}
    selection=new Set([...selection].filter(id=>allLayerControls(screen).some(c=>c.id===id)));
    screenId = screen.id; currentBody = body; body.replaceChildren(); body.classList.add('author-artboard');body.dataset.representation=viewMode;
    const vp = raw.viewport ?? { width:1920,height:1080,safeArea:.06 };body.style.setProperty('--design-unit','calc(100cqw / '+vp.width+')');
    if (reference && screen.reference && viewMode !== 'wireframe') { const image = node('img','author-reference'); image.src = referenceAsset(screen.reference.image) ?? ''; image.alt = screen.reference.alt; image.draggable = false; body.append(image); }
    if(screen.backdropScene&&viewMode!=='reference'){const back=node('div','showcase-backdrop');body.append(back);mountShowcase(back,raw.scenes3d?.find(s=>s.id===screen.backdropScene));}
    const overlay = node('div','author-grid'); overlay.hidden = !grid; body.append(overlay); refreshGrid();
    screen.controls.flatMap(c=>c.type==='tabs'?[c,...(c.tabs.find(t=>t.id===(activeTabs.get(c.id)??c.initial))?.controls??[])]:[c]).filter(control => viewMode !== 'reference' && (!screen.reference || control.box)).forEach((control,index) => {
      const originalBox=control.box??defaults(index),inherited=layerState(screen,control);const box={...originalBox,locked:inherited.locked};if(inherited.hidden)return;
      const layer = node('div','author-layer' + (selection.has(control.id) ? ' chosen' : '') + (box.locked ? ' locked' : ''), control.label);
      layer.dataset.layer = control.id; layer.tabIndex = 0; layer.setAttribute('role','button'); layer.setAttribute('aria-label',control.label + (box.locked ? ', locked layer' : ', select or drag layer'));
      position(layer.style,box,vp); if(['button','card','toggle','slider','dropdown','text','image','container','list','prompt'].includes(control.type)){layer.textContent='';layer.classList.add('semantic-layer');layer.append(buildControlPreview({...control,box},raw,viewMode));}else{paintPresentation(layer,control);if(control.type==='scene'&&control.sceneId){layer.textContent='';mountShowcase(layer,raw.scenes3d?.find(s=>s.id===control.sceneId));}if(viewMode==='styled')paintMaterial(layer,{...control,box});}
      if(control.type==='tabs'){layer.replaceChildren();layer.classList.add('author-tabs','semantic-layer');const preview=buildControlPreview({...control,box,initial:activeTabs.get(control.id)??control.initial},raw,viewMode);preview.inert=false;preview.removeAttribute('aria-hidden');preview.style.pointerEvents='auto';for(const button of preview.querySelectorAll('[role=tab]')){const tabId=button.dataset.control;button.onpointerdown=e=>e.stopPropagation();button.onclick=e=>{e.stopPropagation();activeTabs.set(control.id,tabId);insertTab=tabId;selected=control.id;selection=new Set([control.id]);render(body,screen,raw);};}layer.append(preview);}

      layer.addEventListener('keydown',event => { if(event.key === 'Enter') { selected=control.id;selection=new Set([selected]); render(body,screen,raw); } });
      layer.addEventListener('pointerdown',event => {
        if(event.button !== 0) return; event.preventDefault(); event.stopPropagation();
        if(event.shiftKey){selection.has(control.id)?selection.delete(control.id):selection.add(control.id);}else if(!selection.has(control.id))selection=new Set([control.id]);
        selectedGroup=null;selected=selection.has(control.id)?control.id:[...selection].at(-1)??null;
        for(const item of body.querySelectorAll('.author-layer')) item.classList.toggle('chosen',selection.has(item.dataset.layer));
        drawInspector(screen,raw); if(box.locked||!selection.has(control.id)) return;
        const expectedRevision=editor.snapshot().revision;
        const resize = event.target.closest('.layer-resize'), start={x:event.clientX,y:event.clientY}, bounds=body.getBoundingClientRect(); let next={...box}, moved=false;
        const selectedTabs=screen.controls.filter(c=>c.type==='tabs'&&selection.has(c.id)).flatMap(c=>c.tabs.flatMap(t=>t.controls.map(child=>child.id)));
        const moving=allLayerControls(screen).map((c,index)=>({...c,box:c.box??(!screen.reference?defaults(index):null)})).filter(c=>(selection.has(c.id)||selectedTabs.includes(c.id))&&c.box&&!layerState(screen,c).locked&&!layerState(screen,c).hidden);
        let nextBoxes=moving.map(c=>({...c.box}));
        const guideX=node('span','alignment-guide vertical'),guideY=node('span','alignment-guide horizontal');guideX.hidden=guideY.hidden=true;body.append(guideX,guideY);const targets=allLayerControls(screen).filter(c=>c.box&&!moving.some(m=>m.id===c.id)&&!layerState(screen,c).hidden).map(c=>c.box);
        const movingElements=new Map([...body.querySelectorAll('[data-layer]')].map(e=>[e.dataset.layer,e]));
        const paint=boxes=>moving.forEach((c,i)=>{const element=movingElements.get(c.id);if(element)position(element.style,boxes[i],vp);});
        layer.setPointerCapture(event.pointerId);
        const move=e=>{ let dx=(e.clientX-start.x)*vp.width/bounds.width,dy=(e.clientY-start.y)*vp.height/bounds.height;
          if(Math.abs(dx)+Math.abs(dy)<2&&!moved)return; moved=true;
          const preset=raw.grids?.find(p=>p.id===screen.grid?.preset),snapping=screen.grid?.snap??snap;if(snapping&&!e.altKey){if(preset){const anchor={x:box.x+(resize?box.width:0),y:box.y+(resize?box.height:0)},point=snapGridPoint(preset,vp,{x:anchor.x+dx,y:anchor.y+dy},Math.min(24,5*vp.width/bounds.width));dx=point.x-anchor.x;dy=point.y-anchor.y;}else{dx=Math.round(dx/step)*step;dy=Math.round(dy/step)*step;}}
          guideX.hidden=guideY.hidden=true;if(guides&&snapping&&!e.altKey&&!resize){const snapped=snapMove(moving.map(c=>c.box),dx,dy,targets,vp,Math.min(24,5*vp.width/bounds.width));dx=snapped.dx;dy=snapped.dy;if(snapped.x!==undefined){guideX.hidden=false;guideX.style.left=snapped.x/vp.width*100+'%';}if(snapped.y!==undefined){guideY.hidden=false;guideY.style.top=snapped.y/vp.height*100+'%';}}
          next=resize?{...box,width:Math.max(8,Math.min(vp.width-box.x,box.width+dx)),height:Math.max(8,Math.min(vp.height-box.y,box.height+dy))}:{...box,x:Math.max(0,Math.min(vp.width-box.width,box.x+dx)),y:Math.max(0,Math.min(vp.height-box.height,box.y+dy))}; if(resize)position(layer.style,next,vp);else{nextBoxes=moveBoxes(moving.map(c=>c.box),dx,dy,vp);paint(nextBoxes);}
        };
        const clean=()=>{guideX.remove();guideY.remove();layer.removeEventListener('pointermove',move);layer.removeEventListener('pointerup',end);layer.removeEventListener('pointercancel',cancel);cancelGesture=null;};
        const cancel=()=>{position(layer.style,box,vp);paint(moving.map(c=>c.box));clean();};
        const end=()=>{clean();if(moved){try{if(editor.snapshot().revision!==expectedRevision)throw new Error('Project changed during gesture; move cancelled.');if(resize)change(control.id,item=>item.box=next);else changeBoxes(moving,nextBoxes);}catch(error){message(error.message);position(layer.style,box,vp);paint(moving.map(c=>c.box));}}};
        cancelGesture=cancel;layer.addEventListener('pointermove',move);layer.addEventListener('pointerup',end);layer.addEventListener('pointercancel',cancel);
      });
      if(!box.locked){const handle=node('span','layer-resize');handle.title='Resize layer';layer.append(handle);} body.append(layer);
    });
    body.onpointerdown=event=>{
      if(event.button!==0||event.target.closest('.author-layer')||viewMode==='reference')return;
      event.preventDefault();event.stopPropagation();const rect=body.getBoundingClientRect(),prior=new Set(selection),origin={x:(event.clientX-rect.left)/rect.width*vp.width,y:(event.clientY-rect.top)/rect.height*vp.height};
      const marquee=node('div','layer-marquee');body.append(marquee);body.setPointerCapture(event.pointerId);
      const elements=[...body.querySelectorAll('[data-layer]')];let moved=false;
      const move=e=>{const x=Math.max(0,Math.min(vp.width,(e.clientX-rect.left)/rect.width*vp.width)),y=Math.max(0,Math.min(vp.height,(e.clientY-rect.top)/rect.height*vp.height));const area={x:Math.min(x,origin.x),y:Math.min(y,origin.y),width:Math.abs(x-origin.x),height:Math.abs(y-origin.y)};moved=moved||area.width+area.height>3;position(marquee.style,area,vp);marquee.style.zIndex='30000';selection=new Set(event.shiftKey?prior:[]);allLayerControls(screen).forEach(c=>{const b=c.box;if(elements.some(el=>el.dataset.layer===c.id)&&b&&!layerState(screen,c).hidden&&b.x<area.x+area.width&&b.x+b.width>area.x&&b.y<area.y+area.height&&b.y+b.height>area.y)selection.add(c.id);});elements.forEach(el=>el.classList.toggle('chosen',selection.has(el.dataset.layer)));};
      const clean=()=>{marquee.remove();body.removeEventListener('pointermove',move);body.removeEventListener('pointerup',end);body.removeEventListener('pointercancel',cancel);cancelGesture=null;};
      const end=()=>{if(!moved&&!event.shiftKey)selection.clear();selected=[...selection].at(-1)??null;clean();elements.forEach(el=>el.classList.toggle('chosen',selection.has(el.dataset.layer)));drawInspector(screen,raw);};
      const cancel=()=>{selection=prior;selected=[...selection].at(-1)??null;clean();elements.forEach(el=>el.classList.toggle('chosen',selection.has(el.dataset.layer)));drawInspector(screen,raw);};
      cancelGesture=cancel;body.addEventListener('pointermove',move);body.addEventListener('pointerup',end);body.addEventListener('pointercancel',cancel);
    };
    body.ondragover=event=>{if(event.dataTransfer.types.includes('application/x-turboui-brick')){event.preventDefault();event.stopPropagation();body.classList.add('valid-layer-drop');}};
    body.ondragleave=()=>body.classList.remove('valid-layer-drop');
    body.ondrop=event=>{event.preventDefault();event.stopPropagation();body.classList.remove('valid-layer-drop');const rect=body.getBoundingClientRect();add(event.dataTransfer.getData('application/x-turboui-brick'),{x:(event.clientX-rect.left)/rect.width*vp.width,y:(event.clientY-rect.top)/rect.height*vp.height});};
    drawInspector(screen,raw);
  }
  function selectionAction(operation){if(!currentBody||viewMode==='reference'||(!selection.size&&!selectedGroup))return false;let next=[];try{next=editor.dispatch({type:'layer.edit',expectedRevision:editor.snapshot().revision,origin:'human',summary:operation+' selected layers',payload:{screen:screenId,controls:[...selection],operation,group:selectedGroup}}).result;selection=new Set(next);selected=next[0]??null;selectedGroup=null;const raw=editor.snapshot().working;render(currentBody,raw.screens.find(s=>s.id===screenId),raw);}catch(error){message(error.message);}return true;}
  function deselect(){if(!selection.size&&!selectedGroup)return false;selection.clear();selected=null;selectedGroup=null;const raw=editor.snapshot().working;render(currentBody,raw.screens.find(s=>s.id===screenId),raw);return true;}
  function refreshGrid(){if(!currentBody)return;const overlay=currentBody.querySelector('.author-grid');if(!overlay)return;const raw=editor.snapshot().working,screen=raw.screens.find(s=>s.id===screenId),viewport=raw.viewport??{width:1920,height:1080},scale=currentBody.getBoundingClientRect().width/viewport.width;if(!scale)return;const preset=raw.grids?.find(p=>p.id===screen?.grid?.preset);if(preset){overlay.hidden=!screen.grid.visible;paintGrid(overlay,preset,viewport,scale,screen.grid.opacity);return;}overlay.replaceChildren();overlay.style.background='';const multiplier=Math.max(1,Math.ceil(12/(step*scale))),pixels=Math.round(step*multiplier*scale);overlay.style.backgroundSize=(pixels/scale/viewport.width*100)+'% '+(pixels/scale/viewport.height*100)+'%';overlay.style.opacity=scale<.2?'0':'.28';overlay.hidden=!grid||viewMode==='reference';}

  function add(type, point) {
    if(!currentBody||!screenId)return;
    // An intentional palette insertion authors a new layer, even when the user was inspecting the reference.
    // Switch the representation before insertion; the document point was captured from the drop target already.
    if(viewMode==='reference')document.querySelector('[data-view="styled"]').click();
    const raw=editor.snapshot().working, vp=raw.viewport??{width:1920,height:1080}, screen=raw.screens.find(item=>item.id===screenId);
    const preset=componentRegistry.find(item=>item.id===type),size=preset?.size??[360,64];
    const box={x:Math.max(0,Math.min(vp.width-Math.min(size[0],vp.width),point?.x??(vp.width-Math.min(size[0],vp.width))/2)),y:Math.max(0,Math.min(vp.height-Math.min(size[1],vp.height),point?.y??(vp.height-Math.min(size[1],vp.height))/2)),width:Math.min(size[0],vp.width),height:Math.min(size[1],vp.height),order:Math.max(0,...screen.controls.map(c=>c.box?.order??0))+1};
    if(screen.grid?.snap??snap){const gridPreset=raw.grids?.find(p=>p.id===screen.grid?.preset),point=gridPreset?snapGridPoint(gridPreset,vp,box):{x:Math.round(box.x/step)*step,y:Math.round(box.y/step)*step};box.x=Math.max(0,Math.min(vp.width-box.width,point.x));box.y=Math.max(0,Math.min(vp.height-box.height,point.y));}
    try{selected=editor.addBrick(screenId,type,box,preset?.type==='tabs'||type==='tabs'||type==='icon-tabs'?undefined:insertTab);selection=new Set([selected]);const next=editor.snapshot().working;render(currentBody,next.screens.find(item=>item.id===screenId),next);}catch(error){message(error.message);}
  }
  function drawInspector(screen,raw) {
    panel.replaceChildren(); panel.hidden=false;
    const heading=node('header');heading.append(node('strong','','Layers'));
    const props=node('button','','Properties');props.type='button';props.onclick=()=>inspect(selected);heading.append(props);panel.append(heading);const shortcuts=disclosure(node('details','layer-shortcuts'),'shortcuts',false,'');shortcuts.append(node('summary','','Edit shortcuts'),node('small','','Delete / Backspace · delete selection. Ctrl+D · duplicate. Alt+Arrows · resize. Arrows · move 1 unit; Shift+Arrows · 10. Ctrl+Z / Ctrl+Shift+Z · undo / redo. Esc · cancel gesture, deselect, then leave Edit. Text fields keep normal typing.'));panel.append(shortcuts);
    const vp=raw.viewport??{width:1920,height:1080,safeArea:.06};
    function field(label,value,onchange,type='number'){const wrap=node('label','layer-field');wrap.append(node('span','',label));const input=node('input');input.type=type;input.value=value;input.onchange=()=>{try{onchange(type==='number'?Number(input.value):input.value);}catch(error){message(error.message);input.value=value;}};wrap.append(input);panel.append(wrap);}
    field('Width',vp.width,value=>editor.change(candidate=>candidate.viewport={...vp,width:value},screenId));field('Height',vp.height,value=>editor.change(candidate=>candidate.viewport={...vp,height:value},screenId));
    const options=node('div','layer-options');
    for(const [label,on,update] of [['Grid',screen.grid?.visible??grid,value=>{if(screen.grid)editor.dispatch({type:'grid.edit',expectedRevision:editor.snapshot().revision,origin:'human',summary:'Toggle assigned grid visibility',payload:{operation:'assign',screen:screen.id,preset:screen.grid.preset,fields:{visible:value}}});else setViewPreferences({grid:value});}],['Snap',screen.grid?.snap??snap,value=>{if(screen.grid)editor.dispatch({type:'grid.edit',expectedRevision:editor.snapshot().revision,origin:'human',summary:'Toggle assigned grid snapping',payload:{operation:'assign',screen:screen.id,preset:screen.grid.preset,fields:{snap:value}}});else setViewPreferences({snap:value});}],['Guides',guides,value=>setViewPreferences({guides:value})],['Reference',reference,value=>setViewPreferences({reference:value})]]){const wrap=node('label');const input=node('input');input.type='checkbox';input.checked=on;input.onchange=()=>{update(input.checked);const next=editor.snapshot().working;render(currentBody,next.screens.find(s=>s.id===screen.id),next);};wrap.append(input,node('span','',label));options.append(wrap);}panel.append(options);
    if(!screen.grid)field('Grid units',step,value=>setViewPreferences({gridUnits:value}));
    panel.append(node('small','','Reference image · immutable background'));
    const tree=disclosure(node('details','layer-tree'),'layers',true,'');tree.append(node('summary','',screen.title));let list=node('div','layer-list');tree.append(list);
    function groupEdit(payload){try{editor.dispatch({type:'group.edit',expectedRevision:editor.snapshot().revision,origin:'human',summary:'Edit layer hierarchy',payload:{screen:screenId,...payload}});}catch(error){message(error.message);}}
    function parentField(item,onchange){const wrap=node('label','layer-field'),select=node('select');wrap.append(node('span','','Parent group'));for(const group of [{id:'',label:'Artboard'},...(screen.groups??[]).filter(g=>g.id!==item.id)]){const option=node('option','',group.label);option.value=group.id;select.append(option);}select.value=item.parent??'';select.onchange=()=>{try{onchange(select.value);}catch(error){message(error.message);select.value=item.parent??'';}};wrap.append(select);panel.append(wrap);}
    function rows(parent,depth){
      for(const group of (screen.groups??[]).filter(g=>g.parent===parent)){
        const branch=disclosure(node('details','layer-branch'),'group:'+group.id,true,'');const summary=node('summary');const choose=node('button',selectedGroup===group.id?'selected':'',group.label);choose.type='button';choose.onclick=event=>{event.preventDefault();selectedGroup=group.id;selection=new Set(groupMembers(screen,group.id).controls);selected=null;render(currentBody,screen,raw);};summary.append(choose);branch.append(summary);list.append(branch);const previous=list;const nested=node('div');branch.append(nested);const old=list;list=nested;rows(group.id,depth+1);list=old;
      }
      for(const control of screen.controls.filter(c=>c.parent===parent).sort((a,b)=>(b.box?.order??0)-(a.box?.order??0))){
        const row=node('div','layer-row');const state=layerState(screen,control);const choose=node('button',selection.has(control.id)?'selected':'',control.label+(!control.box?' · Unplaced':''));choose.type='button';choose.onclick=event=>{selectedGroup=null;if(event.shiftKey){selection.has(control.id)?selection.delete(control.id):selection.add(control.id);}else selection=new Set([control.id]);selected=selection.has(control.id)?control.id:[...selection].at(-1)??null;render(currentBody,screen,raw);};row.append(choose);
        for(const [label,key]of [['Visible','hidden'],['Lock','locked']]){const button=node('button','',key==='hidden'?(state.hidden?'○':'◉'):(state.locked?'◆':'◇'));button.type='button';button.disabled=!control.box;button.title=label+' · '+control.label;button.setAttribute('aria-label',button.title);button.onclick=()=>change(control.id,c=>c.box={...c.box,[key]:!c.box[key]});row.append(button);}list.append(row);
        if(control.type==='tabs'){const pages=node('div','layer-tab-pages');for(const tab of control.tabs){const choosePage=node('button','',tab.label);choosePage.type='button';choosePage.onclick=()=>{activeTabs.set(control.id,tab.id);insertTab=tab.id;selected=control.id;selection=new Set([control.id]);render(currentBody,screen,raw);};pages.append(choosePage);for(const child of tab.controls){const chooseChild=node('button',selection.has(child.id)?'selected':'',child.label);chooseChild.type='button';chooseChild.onclick=()=>{activeTabs.set(control.id,tab.id);insertTab=tab.id;selectedGroup=null;selected=child.id;selection=new Set([child.id]);render(currentBody,screen,raw);};pages.append(chooseChild);}}list.append(pages);}

      }
    }
    rows(undefined,0);panel.append(tree);
    if(selection.size&&[...selection].every(id=>screen.controls.some(c=>c.id===id))){const group=node('button','','Group selected layers');group.type='button';group.onclick=()=>{const captured=editor.snapshot(),ids=[...selection],target=screen.id;openNameDialog({title:'Group selected layers',label:'Group name',value:'New group',maxLength:100,submit:'Create group',onSubmit:name=>{const latest=editor.snapshot();if(latest.working.id!==captured.working.id||latest.revision!==captured.revision||screenId!==target||JSON.stringify([...selection])!==JSON.stringify(ids))throw Error('Project or selection changed. Cancel and reopen grouping for the current layers.');const used=new Set(latest.working.screens.flatMap(s=>[...allLayerControls(s).map(c=>c.id),...(s.groups??[]).map(g=>g.id)]));let serial=1;while(used.has('group-'+serial))serial++;editor.dispatch({type:'group.edit',expectedRevision:captured.revision,origin:'human',summary:'Group selected layers',payload:{screen:target,operation:'create',id:'group-'+serial,label:name,controls:ids}});}});};panel.append(group);}
    const group=screen.groups?.find(g=>g.id===selectedGroup);
    if(group){field('Group name',group.label,value=>groupEdit({operation:'patch',id:group.id,fields:{label:value}}),'text');parentField(group,value=>groupEdit({operation:'patch',id:group.id,fields:{parent:value}}));for(const key of ['hidden','locked']){const button=node('button','',(group[key]?'Clear ':'Set ')+key);button.type='button';button.onclick=()=>groupEdit({operation:'patch',id:group.id,fields:{[key]:!group[key]}});panel.append(button);}const duplicate=node('button','','Duplicate group');duplicate.type='button';duplicate.onclick=()=>groupEdit({operation:'duplicate',id:group.id});panel.append(duplicate);const remove=node('button','','Ungroup · keep layers');remove.type='button';remove.onclick=()=>{selectedGroup=null;groupEdit({operation:'ungroup',id:group.id});};panel.append(remove,node('small','','Group bounds follow descendants. Geometry remains in artboard units.'));}
    if(selection.size>1){
      panel.append(node('strong','',selection.size+' layers selected'));
      const alignment=node('div','layer-align');
      for(const [label,mode] of [['Left','left'],['Center','center'],['Right','right'],['Top','top'],['Middle','middle'],['Bottom','bottom']]){const button=node('button','',label);button.type='button';button.title='Align selected unlocked layers: '+label.toLowerCase();button.onclick=()=>{const items=allLayerControls(screen).filter(c=>selection.has(c.id)&&c.box&&!layerState(screen,c).locked&&!layerState(screen,c).hidden);changeBoxes(items,alignBoxes(items.map(c=>c.box),mode));};alignment.append(button);}panel.append(alignment,node('small','','Shift-click layers to select. Arrow keys move by 1 unit; Shift+arrow by 10. Locked layers stay fixed.'));
    }
    const tabSet=screen.controls.find(c=>c.type==='tabs');if(tabSet){const wrap=node('label','layer-field'),target=node('select');wrap.append(node('span','','Insert into'));for(const tab of [{id:'',label:'Artboard'},...tabSet.tabs]){const option=node('option','',tab.label);option.value=tab.id;target.append(option);}if(!tabSet.tabs.some(t=>t.id===insertTab))insertTab=null;target.value=insertTab??'';target.onchange=()=>insertTab=target.value||null;wrap.append(target);panel.append(wrap);}
    const control=allLayerControls(screen).find(c=>c.id===selected);if(!control)return;
    const box=control.box??defaults(screen.controls.indexOf(control));
    const reuse=node('div','layer-options');const save=node('button','','Save preset');save.type='button';save.disabled=control.type==='tabs';if(save.disabled)save.title='Reusable preset saving currently supports leaf elements; tab compositions remain editable in the project.';save.onclick=()=>{const captured=editor.snapshot(),target=screen.id,chosen=control.id,copy=structuredClone(control);openNameDialog({title:'Save layer preset',label:'Preset name',value:control.label,maxLength:80,submit:'Save preset',onSubmit:async name=>{const latest=editor.snapshot();if(latest.working.id!==captured.working.id||latest.revision!==captured.revision||screenId!==target||selected!==chosen)throw Error('Project or selection changed. Cancel and reopen preset saving for the current layer.');const saved=await saveUserPreset(copy,name);document.dispatchEvent(new Event('turboui-presets'));message('Preset saved in '+saved.savedTo+'.');}});};const duplicate=node('button','','Duplicate layer');duplicate.type='button';duplicate.disabled=control.type==='tabs';if(duplicate.disabled)duplicate.title='One tab set per screen; duplicate the screen to copy its pages.';duplicate.onclick=()=>selectionAction('duplicate');reuse.append(save,duplicate);panel.append(reuse);
    if(!control.box){const place=node('button','','Place proposed layer');place.type='button';place.onclick=()=>change(control.id,c=>c.box={...defaults(0)});panel.append(place,node('small','','No observed rectangle. Place creates authored geometry; it does not locate pixels in the capture.'));return;}
    field('Label',control.label,value=>change(control.id,c=>c.label=value),'text');if(screen.controls.includes(control))parentField(control,value=>change(control.id,c=>{if(value)c.parent=value;else delete c.parent;}));
    for(const key of ['x','y','width','height','order'])field(key,box[key]??0,value=>{if(layerState(screen,control).locked)throw new Error('Unlock this layer or its parent group first.');if(control.type==='tabs'&&['x','y'].includes(key)){const items=movable(screen,[control.id]);changeBoxes(items,moveBoxes(items.map(c=>c.box),key==='x'?value-box.x:0,key==='y'?value-box.y:0,vp));}else change(control.id,c=>c.box={...box,[key]:value});});
    if(control.type==='tabs'){for(const tab of control.tabs){field('Page name',tab.label,value=>change(control.id,c=>c.tabs.find(t=>t.id===tab.id).label=value),'text');const wrap=node('label','layer-field'),icon=node('select');wrap.append(node('span','','Page icon'));for(const kind of ['', 'grid','circle','diamond','list']){const option=node('option','',kind||'Text only');option.value=kind;icon.append(option);}icon.value=tab.icon??'';icon.onchange=()=>change(control.id,c=>{const page=c.tabs.find(t=>t.id===tab.id);if(icon.value)page.icon=icon.value;else delete page.icon;});wrap.append(icon);panel.append(wrap);}panel.append(node('small','','Choose a page, then insert/edit its layers. Geometry is shared between Edit and Play.'));return;}
    const appearance=disclosure(node('details','appearance-properties'),'appearance');appearance.append(node('summary','','Appearance'));
    function appearanceField(label,key,type='text'){const wrap=node('label','layer-field'),input=node('input');input.type=type;input.value=control.appearance?.[key]??(type==='color'?'#333333':'');wrap.append(node('span','',label),input);input.onchange=()=>change(control.id,c=>c.appearance={...c.appearance,[key]:type==='number'?Number(input.value):input.value});appearance.append(wrap);}
    for(const [label,key,type]of [['Fill','fill','color'],['Text','ink','color'],['Border','border','color'],['Font size','fontSize','number'],['Radius','radius','number'],['Image path','image','text']])appearanceField(label,key,type);
    if(control.type==='dropdown'){const options=node('textarea');options.rows=4;options.value=control.options.join('\n');options.setAttribute('aria-label','Dropdown options, one per line');options.onchange=()=>{try{change(control.id,(c,screen,raw)=>{c.options=options.value.split('\n').map(v=>v.trim()).filter(Boolean);const setting=raw.settings.find(s=>s.id===c.setting);setting.max=c.options.length-1;setting.initial=Math.min(setting.initial,setting.max);});}catch(error){message(error.message);}};appearance.append(options);}
    if(control.type==='list'){const items=node('textarea');items.rows=4;items.value=(control.appearance?.items??[]).join('\n');items.onchange=()=>change(control.id,c=>c.appearance={...c.appearance,items:items.value.split('\n').filter(Boolean)});appearance.append(items);}panel.append(appearance);
    if(control.material){
      const m=control.material;panel.append(node('strong','','Glass material'));
      if(paletteEvidence?.glass.variants){const variants=node('div','glass-variants');for(const variant of paletteEvidence.glass.variants){const button=node('button');button.type='button';button.title=variant.label;const image=node('img');image.src=referenceAsset(variant.image);image.alt=variant.label;button.append(image);button.onclick=()=>change(control.id,c=>c.material={...m,image:variant.image,colorTile:false,showLabel:false});variants.append(button);}panel.append(variants,node('small','','Reference-based variants use supplied baked card captures, not isolated illustrations or reconstructed native shaders.'));}
      field('Preview opacity (unmapped)',m.opacity??1,value=>change(control.id,c=>c.material={...m,opacity:value}));
      field('Overlay slot text',m.overlayText??'',value=>change(control.id,c=>c.material={...m,overlayText:value}),'text');
      for(const [label,key] of [['Corner radius','radius'],['Stroke px','strokePixels'],['Relative stroke','strokeRelative'],['Corner safety','safety'],['Image scale','textureScale'],['Hover brightness','hoverBrightness']])field(label,m[key],value=>change(control.id,c=>c.material={...m,[key]:value}));
      for(const [label,key] of [['Fill sRGB','color'],['Stroke sRGB','stroke']])field(label,linearHex(m[key]),value=>change(control.id,c=>c.material={...m,[key]:hexLinear(value)}),'color');
      for(const [label,key] of [['Pixel locked','pixelLocked'],['Colour tile','colorTile'],['Background','background'],['Bottom gradient','gradient'],['Selected state','selected'],['Show label','showLabel'],['New badge','badgeNew'],['Lock badge','badgeLock'],['Owned badge','badgeOwned']]){const wrap=node('label','layer-options'),input=node('input');input.type='checkbox';input.checked=m[key];input.onchange=()=>change(control.id,c=>c.material={...m,[key]:input.checked});wrap.append(input,node('span','',label));panel.append(wrap);}
      for(const [label,key] of [['Illustration path','image'],['Background path','backgroundImage']])field(label,m[key]??'',value=>change(control.id,c=>{c.material={...m};if(value.trim())c.material[key]=value.trim();else delete c.material[key];}),'text');
      panel.append(node('small','','Colors are stored as linear RGB; color pickers display sRGB. Browser rounded-tile approximation, not backdrop blur.'));
    }
    const motions=disclosure(node('details','umg-mapping'),'animation');motions.append(node('summary','','Animation'));
    for(const [label,trigger,from,to]of [['Fade in','enter',{opacity:0},{opacity:1}],['Lift on hover','hover',{y:0},{y:-8}],['Focus brightness','focus',{brightness:1},{brightness:1.4}],['Pressed scale','press',{scale:1},{scale:.97}],['Fade out','exit',{opacity:1},{opacity:0}]]){const button=node('button','',label);button.type='button';button.onclick=()=>change(control.id,c=>c.motion=[...(c.motion??[]).filter(t=>t.trigger!==trigger),{trigger,duration:160,easing:'ease-out',from,to}]);motions.append(button);}
    for(const [index,track]of(control.motion??[]).entries()){
      const section=disclosure(node('details'),'motion:'+index);section.append(node('summary','',track.trigger+' · '+track.duration+' ms'));const values=node('div','motion-values');section.append(values);
      const update=patch=>change(control.id,c=>c.motion=c.motion.map((t,i)=>i===index?patch(t):t));
      function numeric(label,value,write){const wrap=node('label'),input=node('input');input.type='number';input.step='any';input.value=value??'';wrap.append(node('span','',label),input);input.onchange=()=>{try{write(input.value===''?undefined:Number(input.value));}catch(error){message(error.message);input.value=value??'';}};values.append(wrap);}
      numeric('Duration ms',track.duration,value=>update(t=>({...t,duration:value})));
      const wrap=node('label'),easing=node('select');easing.setAttribute('aria-label','Easing');wrap.append(node('span','','Easing'));for(const name of ['linear','ease-in','ease-out','ease-in-out']){const option=node('option','',name);option.value=name;easing.append(option);}easing.value=track.easing;easing.onchange=()=>update(t=>({...t,easing:easing.value}));wrap.append(easing);values.append(wrap);
      for(const side of ['from','to'])for(const key of ['opacity','x','y','scale','brightness'])numeric(side+' '+key,track[side][key],value=>update(t=>{const frame={...t[side]};if(value===undefined)delete frame[key];else frame[key]=value;return {...t,[side]:frame};}));
      const preview=node('button','','Preview');preview.type='button';preview.onclick=()=>{try{previewMotion(index);}catch(error){message(error.message);}};section.append(preview);motions.append(section);
    }
    const clear=node('button','','Clear animation');clear.type='button';clear.onclick=()=>change(control.id,c=>delete c.motion);motions.append(clear,node('small','','Authored timing, not measured UMG timing. Reduced-motion preference disables animation.'));panel.append(motions);
    const mapping=disclosure(node('details','umg-mapping'),'mapping');mapping.append(node('summary','','UMG mapping'));
    const evidence=paletteEvidence?.glass;
    if(control.material&&evidence){mapping.append(node('p','',evidence.class));mapping.append(node('pre','',evidence.hierarchy.join('\n')));mapping.append(node('small','','CONFIRMED in supplied evidence: '+evidence.confirmed.join('; ')));mapping.append(node('small','','LEAD: '+evidence.lead.join('; ')));const image=node('img','mapping-preview');image.src=referenceAsset(evidence.preview);image.alt='Supplied normal glass-card crop, reference only';mapping.append(image);}
    else {const preset=componentRegistry.find(item=>item.id===control.preset);if(preset?.native)mapping.append(node('p','','Supplied native evidence: '+preset.native),node('small','','Editable browser approximation; native binding and state fidelity unverified.'));mapping.append(node('small','',control.material?'Generic recipe: SizeBox > Overlay > material Image + named overlay slot + optional label/badges. Native mapping unresolved.':'Generic '+control.type+' browser brick. Exact native widget, slots and properties unresolved.'));}
    mapping.append(node('small','','Geometry: SizeBox width/height; canvas offsets require a native parent/slot decision. State bindings are proposals until native readback.'));panel.append(mapping);
    const actions=node('div','layer-options');for(const [label,delta] of [['Back',-1],['Front',1]]){const button=node('button','',label);button.type='button';button.disabled=control.type==='tabs'||!control.box||box.locked;button.title=button.disabled?'Choose a placed, unlocked leaf layer to reorder':'Change layer paint order';button.onclick=()=>{if(!box.locked) editor.change(candidate=>{const target=candidate.screens.find(item=>item.id===screenId);const page=target.controls.find(c=>c.type==='tabs')?.tabs.find(t=>t.controls.some(c=>c.id===control.id));const layers=(page?.controls??target.controls).filter(c=>c.type!=='tabs'&&c.box).sort((a,b)=>(a.box?.order??0)-(b.box?.order??0));const from=layers.findIndex(c=>c.id===control.id),to=Math.max(0,Math.min(layers.length-1,from+delta));[layers[from],layers[to]]=[layers[to],layers[from]];layers.forEach((c,index)=>c.box={...c.box,order:index});},screenId);};actions.append(button);}panel.append(actions);
  }
  document.addEventListener('turboui-view',event=>{viewMode=event.detail;if(currentBody&&screenId){const raw=editor.snapshot().working;render(currentBody,raw.screens.find(screen=>screen.id===screenId),raw);}});
  window.addEventListener('blur',()=>cancelGesture?.());
  return {disclosures,setDisclosures,previewMotion,viewPreferences,setViewPreferences,render,add,refreshGrid,nudge,selectionAction,deselect,select(ids){
    if(!currentBody||!screenId)throw Error('Open Edit before selecting layers');
    selection=new Set(ids);selected=ids.at(-1)??null;selectedGroup=null;
    const raw=editor.snapshot().working,screen=raw.screens.find(s=>s.id===screenId);
    for(const tabs of screen.controls.filter(c=>c.type==='tabs')){
      const child=ids.findLast(id=>tabs.tabs.some(page=>page.controls.some(c=>c.id===id)));
      const page=tabs.tabs.find(page=>page.controls.some(c=>c.id===child));
      if(page){activeTabs.set(tabs.id,page.id);insertTab=page.id;}
    }
    render(currentBody,screen,raw);
  },selection(){return [...selection];},close(){stopPreview();screenId=null;cancelGesture?.();panel.hidden=true;currentBody=null;},cancel(){if(!cancelGesture)return false;cancelGesture();return true;}};
}
