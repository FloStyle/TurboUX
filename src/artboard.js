import { paintPresentation } from './presentation.js';
import { componentRegistry, saveUserPreset } from './registry.js';
import { bindMotion, playMotion } from './motion.js';
import { paintMaterial, linearHex, hexLinear } from './material.js';
import { paletteEvidence } from './package-data.js';
import { node } from './view.js';
import { referenceAsset } from './package-data.js';

// Authored geometry lives in the working model, never in reference image pixels.
export function createArtboard(editor, inspect, message) {
  let selected = null, screenId = null, currentBody = null, cancelGesture = null;
  let grid = true, snap = true, step = 8, reference = true, viewMode = 'styled';
  const panel = document.getElementById('layer-panel');
  const defaults = index => ({ x: 96, y: 120 + index * 88, width: 360, height: 64, order: index });
  function change(id, update) {
    editor.change(raw => { const screen = raw.screens.find(item => item.id === screenId); const control = screen.controls.find(item => item.id === id); update(control, screen, raw); screen.evidence = { status:'proposed', method:'source-review', note:'Authored layer geometry; capture pixels unchanged.' }; }, screenId);
  }
  function position(style, box, viewport) { Object.assign(style, { left: box.x / viewport.width * 100 + '%', top: box.y / viewport.height * 100 + '%', width: box.width / viewport.width * 100 + '%', height: box.height / viewport.height * 100 + '%', zIndex: String((box.order ?? 0) + 10001) }); }
  function render(body, screen, raw) {
    if (screenId !== screen.id) selected = null;
    screenId = screen.id; currentBody = body; body.replaceChildren(); body.classList.add('author-artboard');
    const vp = raw.viewport ?? { width:1920,height:1080,safeArea:.06 };
    if (reference && screen.reference && viewMode !== 'wireframe') { const image = node('img','author-reference'); image.src = referenceAsset(screen.reference.image) ?? ''; image.alt = screen.reference.alt; image.draggable = false; body.append(image); }
    const overlay = node('div','author-grid'); overlay.hidden = !grid; body.append(overlay); refreshGrid();
    screen.controls.filter(control => control.type !== 'tabs' && viewMode !== 'reference' && (!screen.reference || control.box)).forEach((control,index) => {
      const box = control.box ?? defaults(index); if (box.hidden) return;
      const layer = node('div','author-layer' + (selected === control.id ? ' chosen' : '') + (box.locked ? ' locked' : ''), control.label);
      layer.dataset.layer = control.id; layer.tabIndex = 0; layer.setAttribute('role','button'); layer.setAttribute('aria-label',control.label + (box.locked ? ', locked layer' : ', select or drag layer'));
      position(layer.style,box,vp); paintPresentation(layer,control); if(viewMode==='styled')paintMaterial(layer,{...control,box}); bindMotion(layer,control);
      layer.addEventListener('keydown',event => { if(event.key === 'Enter') { selected=control.id; render(body,screen,raw); } });
      layer.addEventListener('pointerdown',event => {
        if(event.button !== 0) return; event.preventDefault(); event.stopPropagation(); selected=control.id;
        for(const item of body.querySelectorAll('.author-layer')) item.classList.toggle('chosen',item === layer);
        drawInspector(screen,raw); if(box.locked) return;
        const expectedRevision=editor.snapshot().revision;
        const resize = event.target.closest('.layer-resize'), start={x:event.clientX,y:event.clientY}, bounds=body.getBoundingClientRect(); let next={...box}, moved=false;
        layer.setPointerCapture(event.pointerId);
        const move=e=>{ let dx=(e.clientX-start.x)*vp.width/bounds.width,dy=(e.clientY-start.y)*vp.height/bounds.height;
          if(Math.abs(dx)+Math.abs(dy)<2&&!moved)return; moved=true;
          if(snap&&!e.altKey){dx=Math.round(dx/step)*step;dy=Math.round(dy/step)*step;}
          next=resize?{...box,width:Math.max(8,Math.min(vp.width-box.x,box.width+dx)),height:Math.max(8,Math.min(vp.height-box.y,box.height+dy))}:{...box,x:Math.max(0,Math.min(vp.width-box.width,box.x+dx)),y:Math.max(0,Math.min(vp.height-box.height,box.y+dy))}; position(layer.style,next,vp);
        };
        const clean=()=>{layer.removeEventListener('pointermove',move);layer.removeEventListener('pointerup',end);layer.removeEventListener('pointercancel',cancel);cancelGesture=null;};
        const cancel=()=>{position(layer.style,box,vp);clean();};
        const end=()=>{clean();if(moved){try{if(editor.snapshot().revision!==expectedRevision)throw new Error('Project changed during gesture; move cancelled.');change(control.id,item=>item.box=next);}catch(error){message(error.message);position(layer.style,box,vp);}}};
        cancelGesture=cancel;layer.addEventListener('pointermove',move);layer.addEventListener('pointerup',end);layer.addEventListener('pointercancel',cancel);
      });
      if(!box.locked){const handle=node('span','layer-resize');handle.title='Resize layer';layer.append(handle);} body.append(layer);
    });
    body.ondragover=event=>{if(event.dataTransfer.types.includes('application/x-turboui-brick')){event.preventDefault();event.stopPropagation();body.classList.add('valid-layer-drop');}};
    body.ondragleave=()=>body.classList.remove('valid-layer-drop');
    body.ondrop=event=>{event.preventDefault();event.stopPropagation();body.classList.remove('valid-layer-drop');const rect=body.getBoundingClientRect();add(event.dataTransfer.getData('application/x-turboui-brick'),{x:(event.clientX-rect.left)/rect.width*vp.width,y:(event.clientY-rect.top)/rect.height*vp.height});};
    drawInspector(screen,raw);
  }
  function refreshGrid(){if(!currentBody)return;const overlay=currentBody.querySelector('.author-grid');if(!overlay)return;const viewport=editor.snapshot().working.viewport??{width:1920,height:1080};const width=currentBody.getBoundingClientRect().width;const scale=width/viewport.width;if(!scale)return;const multiplier=Math.max(1,Math.ceil(12/(step*scale)));const pixels=Math.round(step*multiplier*scale);overlay.style.backgroundSize=(pixels/scale/viewport.width*100)+'% '+(pixels/scale/viewport.height*100)+'%';overlay.style.opacity=scale<.2?'0':'.28';overlay.hidden=!grid||viewMode==='reference';}
  function add(type, point) {
    if(!currentBody||!screenId)return;
    const raw=editor.snapshot().working, vp=raw.viewport??{width:1920,height:1080}, screen=raw.screens.find(item=>item.id===screenId);
    const preset=componentRegistry.find(item=>item.id===type),size=preset?.size??[360,64];
    const box={x:Math.max(0,Math.min(vp.width-360,point?.x??vp.width/2-180)),y:Math.max(0,Math.min(vp.height-64,point?.y??vp.height/2-32)),width:Math.min(size[0],vp.width),height:Math.min(size[1],vp.height),order:Math.max(0,...screen.controls.map(c=>c.box?.order??0))+1};
    if(snap){box.x=Math.max(0,Math.min(vp.width-box.width,Math.round(box.x/step)*step));box.y=Math.max(0,Math.min(vp.height-box.height,Math.round(box.y/step)*step));}
    try{selected=editor.addBrick(screenId,type,box);const next=editor.snapshot().working;render(currentBody,next.screens.find(item=>item.id===screenId),next);}catch(error){message(error.message);}
  }
  function drawInspector(screen,raw) {
    panel.replaceChildren(); panel.hidden=false;
    const heading=node('header');heading.append(node('strong','','Layers'));
    const props=node('button','','Properties');props.type='button';props.onclick=()=>inspect(selected);heading.append(props);panel.append(heading);
    const vp=raw.viewport??{width:1920,height:1080,safeArea:.06};
    function field(label,value,onchange,type='number'){const wrap=node('label','layer-field');wrap.append(node('span','',label));const input=node('input');input.type=type;input.value=value;input.onchange=()=>{try{onchange(type==='number'?Number(input.value):input.value);}catch(error){message(error.message);input.value=value;}};wrap.append(input);panel.append(wrap);}
    field('Width',vp.width,value=>editor.change(candidate=>candidate.viewport={...vp,width:value},screenId));field('Height',vp.height,value=>editor.change(candidate=>candidate.viewport={...vp,height:value},screenId));
    const options=node('div','layer-options');
    for(const [label,on,update] of [['Grid',grid,value=>grid=value],['Snap',snap,value=>snap=value],['Reference',reference,value=>reference=value]]){const wrap=node('label');const input=node('input');input.type='checkbox';input.checked=on;input.onchange=()=>{update(input.checked);render(currentBody,screen,raw);};wrap.append(input,node('span','',label));options.append(wrap);}panel.append(options);
    field('Grid units',step,value=>{if(!Number.isInteger(value)||value<1||value>128)throw new Error('Grid step must be 1–128 artboard units.');step=value;render(currentBody,screen,raw);});
    panel.append(node('small','','Reference image · immutable background'));
    const tree=node('details','layer-tree');tree.open=!selected;tree.append(node('summary','',screen.title));const list=node('div','layer-list');tree.append(list);
    [...screen.controls].filter(c=>c.type!=='tabs').sort((a,b)=>(b.box?.order??0)-(a.box?.order??0)).forEach((control,index)=>{
      const row=node('div','layer-row');const choose=node('button',selected===control.id?'selected':'',control.label + (!control.box ? ' · Unplaced' : ''));choose.type='button';choose.onclick=()=>{selected=control.id;render(currentBody,screen,raw);};row.append(choose);
      const box=control.box??defaults(index);
      for(const [label,key] of [['◉','hidden'],['◇','locked']]){const button=node('button','',box[key]?(key==='hidden'?'○':'◆'):label);button.type='button';button.disabled=!control.box;button.title=(box[key]?'Clear ':'Set ')+key;button.setAttribute('aria-label',button.title+' for '+control.label);button.onclick=()=>change(control.id,c=>c.box={...box,[key]:!box[key]});row.append(button);}list.append(row);
    });panel.append(tree);
    const control=screen.controls.find(c=>c.id===selected);if(!control)return;
    const box=control.box??defaults(screen.controls.indexOf(control));
    const reuse=node('div','layer-options');const save=node('button','','Save preset');save.type='button';save.onclick=()=>{const name=prompt('Reusable preset name',control.label);if(!name)return;try{saveUserPreset(control,name);document.dispatchEvent(new Event('turboui-presets'));message('Preset saved in this browser library.');}catch(error){message(error.message);}};const duplicate=node('button','','Duplicate layer');duplicate.type='button';duplicate.onclick=()=>editor.change(candidate=>{const target=candidate.screens.find(s=>s.id===screenId),copy=structuredClone(control);let serial=1;while(candidate.screens.some(s=>s.controls.some(c=>c.id===control.id+'-copy-'+serial)))serial++;copy.id=control.id+'-copy-'+serial;copy.label+=' copy';if(copy.box){copy.box.x=Math.min(vp.width-copy.box.width,copy.box.x+24);copy.box.y=Math.min(vp.height-copy.box.height,copy.box.y+24);copy.box.order=(copy.box.order??0)+1;}target.controls.push(copy);},screenId);reuse.append(save,duplicate);panel.append(reuse);
    if(!control.box){const place=node('button','','Place proposed layer');place.type='button';place.onclick=()=>change(control.id,c=>c.box={...defaults(0)});panel.append(place,node('small','','No observed rectangle. Place creates authored geometry; it does not locate pixels in the capture.'));return;}
    field('Label',control.label,value=>change(control.id,c=>c.label=value),'text');
    for(const key of ['x','y','width','height','order'])field(key,box[key]??0,value=>{if(box.locked)throw new Error('Unlock this layer first.');change(control.id,c=>c.box={...box,[key]:value});});
    const appearance=node('details','appearance-properties');appearance.append(node('summary','','Appearance'));
    function appearanceField(label,key,type='text'){const wrap=node('label','layer-field'),input=node('input');input.type=type;input.value=control.appearance?.[key]??(type==='color'?'#333333':'');wrap.append(node('span','',label),input);input.onchange=()=>change(control.id,c=>c.appearance={...c.appearance,[key]:type==='number'?Number(input.value):input.value});appearance.append(wrap);}
    for(const [label,key,type]of [['Fill','fill','color'],['Text','ink','color'],['Border','border','color'],['Font size','fontSize','number'],['Radius','radius','number'],['Image path','image','text']])appearanceField(label,key,type);
    if(control.type==='list'){const items=node('textarea');items.rows=4;items.value=(control.appearance?.items??[]).join('\n');items.onchange=()=>change(control.id,c=>c.appearance={...c.appearance,items:items.value.split('\n').filter(Boolean)});appearance.append(items);}panel.append(appearance);
    if(control.material){
      const m=control.material;panel.append(node('strong','','Glass material'));
      if(paletteEvidence?.glass.variants){const variants=node('div','glass-variants');for(const variant of paletteEvidence.glass.variants){const button=node('button');button.type='button';button.title=variant.label;const image=node('img');image.src=referenceAsset(variant.image);image.alt=variant.label;button.append(image);button.onclick=()=>change(control.id,c=>c.material={...m,image:variant.image,colorTile:false,showLabel:false});variants.append(button);}panel.append(variants,node('small','','Reference-based variants use supplied baked card captures, not isolated illustrations or reconstructed native shaders.'));}
      field('Overlay slot text',m.overlayText??'',value=>change(control.id,c=>c.material={...m,overlayText:value}),'text');
      for(const [label,key] of [['Corner radius','radius'],['Stroke px','strokePixels'],['Relative stroke','strokeRelative'],['Corner safety','safety'],['Image scale','textureScale'],['Hover brightness','hoverBrightness']])field(label,m[key],value=>change(control.id,c=>c.material={...m,[key]:value}));
      for(const [label,key] of [['Fill sRGB','color'],['Stroke sRGB','stroke']])field(label,linearHex(m[key]),value=>change(control.id,c=>c.material={...m,[key]:hexLinear(value)}),'color');
      for(const [label,key] of [['Pixel locked','pixelLocked'],['Colour tile','colorTile'],['Background','background'],['Bottom gradient','gradient'],['Selected state','selected'],['Show label','showLabel'],['New badge','badgeNew'],['Lock badge','badgeLock'],['Owned badge','badgeOwned']]){const wrap=node('label','layer-options'),input=node('input');input.type='checkbox';input.checked=m[key];input.onchange=()=>change(control.id,c=>c.material={...m,[key]:input.checked});wrap.append(input,node('span','',label));panel.append(wrap);}
      for(const [label,key] of [['Illustration path','image'],['Background path','backgroundImage']])field(label,m[key]??'',value=>change(control.id,c=>{c.material={...m};if(value.trim())c.material[key]=value.trim();else delete c.material[key];}),'text');
      panel.append(node('small','','Colors are stored as linear RGB; color pickers display sRGB. Browser rounded-tile approximation, not backdrop blur.'));
    }
    const motions=node('details','umg-mapping');motions.append(node('summary','','Animation'));
    for(const [label,trigger,from,to]of [['Fade in','enter',{opacity:0},{opacity:1}],['Lift on hover','hover',{y:0},{y:-8}],['Focus brightness','focus',{brightness:1},{brightness:1.4}],['Pressed scale','press',{scale:1},{scale:.97}],['Fade out','exit',{opacity:1},{opacity:0}]]){const button=node('button','',label);button.type='button';button.onclick=()=>change(control.id,c=>c.motion=[...(c.motion??[]).filter(t=>t.trigger!==trigger),{trigger,duration:160,easing:'ease-out',from,to}]);motions.append(button);}
    for(const track of control.motion??[]){const line=node('label','layer-field');line.append(node('span','',track.trigger+' ms'));const duration=node('input');duration.type='number';duration.min=0;duration.max=2000;duration.value=track.duration;duration.onchange=()=>change(control.id,c=>c.motion=c.motion.map(t=>t.trigger===track.trigger?{...t,duration:Number(duration.value)}:t));line.append(duration);const preview=node('button','','Preview');preview.type='button';preview.onclick=()=>{const layer=[...currentBody.querySelectorAll('[data-layer]')].find(item=>item.dataset.layer===control.id);if(layer)playMotion(layer,control.motion,track.trigger);};line.append(preview);motions.append(line);}
    const clear=node('button','','Clear animation');clear.type='button';clear.onclick=()=>change(control.id,c=>delete c.motion);motions.append(clear,node('small','','Authored timing, not measured UMG timing. Reduced-motion preference disables animation.'));panel.append(motions);
    const mapping=node('details','umg-mapping');mapping.append(node('summary','','UMG mapping'));
    const evidence=paletteEvidence?.glass;
    if(control.material&&evidence){mapping.append(node('p','',evidence.class));mapping.append(node('pre','',evidence.hierarchy.join('\n')));mapping.append(node('small','','CONFIRMED in supplied evidence: '+evidence.confirmed.join('; ')));mapping.append(node('small','','LEAD: '+evidence.lead.join('; ')));const image=node('img','mapping-preview');image.src=referenceAsset(evidence.preview);image.alt='Supplied normal glass-card crop, reference only';mapping.append(image);}
    else {const preset=componentRegistry.find(item=>item.id===control.preset);if(preset?.native)mapping.append(node('p','','Supplied native evidence: '+preset.native),node('small','','Editable browser approximation; native binding and state fidelity unverified.'));mapping.append(node('small','',control.material?'Generic recipe: SizeBox > Overlay > material Image + named overlay slot + optional label/badges. Native mapping unresolved.':'Generic '+control.type+' browser brick. Exact native widget, slots and properties unresolved.'));}
    mapping.append(node('small','','Geometry: SizeBox width/height; canvas offsets require a native parent/slot decision. State bindings are proposals until native readback.'));panel.append(mapping);
    const actions=node('div','layer-options');for(const [label,delta] of [['Back',-1],['Front',1]]){const button=node('button','',label);button.type='button';button.onclick=()=>{if(!box.locked) editor.change(candidate=>{const target=candidate.screens.find(item=>item.id===screenId);const layers=target.controls.filter(c=>c.type!=='tabs').sort((a,b)=>(a.box?.order??0)-(b.box?.order??0));const from=layers.findIndex(c=>c.id===control.id),to=Math.max(0,Math.min(layers.length-1,from+delta));[layers[from],layers[to]]=[layers[to],layers[from]];layers.forEach((c,index)=>c.box={...(c.box??defaults(index)),order:index});},screenId);};actions.append(button);}panel.append(actions);
  }
  document.addEventListener('turboui-view',event=>{viewMode=event.detail;if(currentBody&&screenId){const raw=editor.snapshot().working;render(currentBody,raw.screens.find(screen=>screen.id===screenId),raw);}});
  window.addEventListener('blur',()=>cancelGesture?.());
  return {render,add,refreshGrid,close(){cancelGesture?.();panel.hidden=true;currentBody=null;},cancel(){if(!cancelGesture)return false;cancelGesture();return true;}};
}
