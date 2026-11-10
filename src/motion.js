const frame=value=>({opacity:value.opacity??1,transform:`translate(${value.x??0}px,${value.y??0}px) scale(${value.scale??1})`,filter:`brightness(${value.brightness??1})`});
export function playMotion(element,tracks,trigger,reverse=false){
 if(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return [];
 return (tracks??[]).filter(track=>track.trigger===trigger).map(track=>element.animate(reverse?[frame(track.to),frame(track.from)]:[frame(track.from),frame(track.to)],{duration:track.duration,easing:track.easing,fill:'forwards'}));
}
export function bindMotion(element,control){
 const tracks=control.motion;if(!tracks?.length)return;element.dataset.motion=JSON.stringify(tracks);
 let active=[];const run=(trigger,reverse=false)=>{for(const animation of active)animation.cancel();active=playMotion(element,tracks,trigger,reverse);};
 element.addEventListener('pointerenter',()=>{if(!element.disabled)run('hover');});element.addEventListener('pointerleave',()=>run('hover',true));
 element.addEventListener('focus',()=>run('focus'));element.addEventListener('blur',()=>run('focus',true));element.addEventListener('pointerdown',()=>{if(!element.disabled)run('press');});element.addEventListener('pointerup',()=>run('press',true));
 requestAnimationFrame(()=>{if(element.isConnected)run('enter');});
}
export function retainExit(surface,host){
 if(!surface||globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
 const source=[...surface.querySelectorAll('[data-motion]')];if(!source.some(item=>JSON.parse(item.dataset.motion).some(track=>track.trigger==='exit')))return;
 const ghost=surface.cloneNode(true);ghost.inert=true;ghost.setAttribute('aria-hidden','true');ghost.classList.add('motion-ghost');for(const item of [ghost,...ghost.querySelectorAll('[id]')])item.removeAttribute('id');host.append(ghost);
 const animations=[...ghost.querySelectorAll('[data-motion]')].flatMap(item=>playMotion(item,JSON.parse(item.dataset.motion),'exit'));
 Promise.allSettled(animations.map(animation=>animation.finished)).then(()=>ghost.remove());setTimeout(()=>ghost.remove(),2200);
}
