import { referenceAsset, paletteEvidence } from './package-data.js';
export function glassPreset() {
  const p=paletteEvidence?.glass.params;
  const vector=(name,fallback)=>p?.[name]?.value ? ['r','g','b'].map(channel=>p[name].value[channel]) : fallback;
  const variant=paletteEvidence?.glass.variants?.[0];
  return { ...(variant?{image:variant.image}:{}), recipe:'rounded-tile-v1', opacity:1, overlayText:'', radius:p?.OuterCornersizes.value??.12, pixelLocked:true, strokePixels:3, strokeRelative:.06, safety:1, textureScale:1, fitWidth:true, backgroundFitWidth:true, colorTile:!variant, background:false, gradient:true, hoverBrightness:2, selected:false, showLabel:!variant, badgeNew:false, badgeLock:false, badgeOwned:false, color:[.12,.12,.12], stroke:vector('StrokeColor',[.75,.75,.75]) };
}
export function linearHex(rgb) { return '#'+rgb.map(value=>Math.round(255*(value<=.0031308?12.92*value:1.055*Math.pow(value,1/2.4)-.055)).toString(16).padStart(2,'0')).join(''); }
export function hexLinear(hex) {return [1,3,5].map(index=>{const value=parseInt(hex.slice(index,index+2),16)/255;return value<=.04045?value/12.92:Math.pow((value+.055)/1.055,2.4);});}
export function paintMaterial(host,control) {
  const m=control.material;if(!m)return;
  host.classList.add('material-tile');host.classList.toggle('material-selected',Boolean(m.selected));
  const box=control.box??{width:133,height:176}, radius=m.radius*Math.min(box.width,box.height), stroke=m.pixelLocked?m.strokePixels:m.strokeRelative*Math.min(box.width,box.height);
  host.style.borderRadius=(radius/box.width*100)+'% / '+(radius/box.height*100)+'%';host.style.setProperty('--tile-stroke',Math.min(stroke,radius*m.safety)+'px');host.style.setProperty('--tile-stroke-color',linearHex(m.stroke));host.style.setProperty('--tile-color',m.colorTile?linearHex(m.color):'#e5e5e5');host.style.setProperty('--tile-brightness',m.hoverBrightness);
  const art=document.createElement('span');art.className='material-art';art.style.opacity=String(m.opacity??1);
  if(m.background&&m.backgroundImage){const image=document.createElement('img');image.src=referenceAsset(m.backgroundImage);image.alt='';image.className='material-background';image.style.objectFit='cover';art.append(image);}
  if(!m.colorTile&&m.image){const image=document.createElement('img');image.src=referenceAsset(m.image);image.alt='';image.style.objectFit='cover';image.style.transform='scale('+m.textureScale+')';art.append(image);}
  if(m.background&&m.gradient){const fade=document.createElement('span');fade.className='material-gradient';art.append(fade);}host.prepend(art);
  for(const [key,label] of [['badgeNew','◆'],['badgeLock','▣'],['badgeOwned','✓']])if(m[key]){const badge=document.createElement('span');badge.className='tile-badge '+key;badge.textContent=label;badge.setAttribute('aria-label',key.slice(5));host.append(badge);}
  if(m.overlayText){const slot=document.createElement('span');slot.className='material-overlay-slot';slot.textContent=m.overlayText;host.append(slot);}
  const ns='http://www.w3.org/2000/svg',outline=document.createElementNS(ns,'svg');outline.setAttribute('viewBox','0 0 '+box.width+' '+box.height);outline.setAttribute('preserveAspectRatio','none');outline.classList.add('material-outline');outline.style.opacity=String(m.opacity??1);
  const rect=document.createElementNS(ns,'rect'),thickness=Math.min(stroke,radius*m.safety);for(const [key,value] of Object.entries({x:thickness/2,y:thickness/2,width:Math.max(0,box.width-thickness),height:Math.max(0,box.height-thickness),rx:Math.max(0,radius-thickness/2),fill:'none',stroke:linearHex(m.stroke),'stroke-width':thickness}))rect.setAttribute(key,value);outline.append(rect);host.append(outline);
  host.classList.toggle('tile-no-label',!m.showLabel);
}
