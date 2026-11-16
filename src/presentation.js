import { referenceAsset } from './package-data.js';
export const passiveTypes=['text','image','container','list','prompt','scene'];
export function paintPresentation(host,control){
 const a=control.appearance??{};
 if(a.padding!==undefined)host.style.padding='calc('+a.padding+' * var(--design-unit, 1px))';if(a.hoverFill){host.style.setProperty('--control-hover',a.hoverFill);host.dataset.hoverFill='true';}
 for(const [key,property]of [['fill','backgroundColor'],['ink','color'],['border','borderColor']])if(a[key])host.style[property]=a[key];
 if(a.fontSize!==undefined)host.style.fontSize='calc('+a.fontSize+' * var(--design-unit, 1px))';if(a.radius!==undefined)host.style.borderRadius='calc('+a.radius+' * var(--design-unit, 1px))';
 if(a.fontFamily)host.style.fontFamily=a.fontFamily;if(a.icon){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox',a.icon.viewBox);svg.setAttribute('aria-hidden','true');svg.classList.add('authored-icon');for(const d of a.icon.paths){const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',d);svg.append(path);}(host.querySelector(':scope > .control-body')??host).prepend(svg);}if(a.align)host.style.textAlign=a.align;
 if(a.image){if(control.type==='image'){const img=document.createElement('img');img.src=referenceAsset(a.image);img.alt=control.label;img.className='element-image';host.prepend(img);}else{host.style.backgroundImage='url('+JSON.stringify(referenceAsset(a.image))+')';host.style.backgroundSize='cover';host.style.backgroundPosition='center';}}
 if(control.type==='list'){host.textContent='';const list=document.createElement('ul');for(const text of a.items??['Sample item 1','Sample item 2','Sample item 3']){const item=document.createElement('li');item.textContent=text;list.append(item);}host.append(list);host.classList.add('element-list');}
 if(control.type==='scene'){host.textContent='3D scene placeholder';host.classList.add('element-scene');}
 host.dataset.elementKind=control.type;
}
