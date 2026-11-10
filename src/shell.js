import { node } from './view.js';
// Host-only composition; domain state remains in editor/flow modules.
export function mountShell() {
 const $=id=>document.getElementById(id), workspace=$('flow-workspace');
 const native=$('project-selector'),picker=node('details','project-menu'),summary=node('summary','','Project'),menu=node('div'),search=node('input'),results=node('div');search.type='search';search.placeholder='Find a project or action';search.setAttribute('aria-label','Search projects');menu.append(search,results);picker.append(summary,menu);native.hidden=true;native.closest('label').append(picker);
 function projects(){summary.textContent=native.selectedOptions[0]?.textContent??'Project';results.replaceChildren();for(const option of native.options){if(!option.textContent.toLowerCase().includes(search.value.toLowerCase()))continue;const button=node('button','',option.textContent);button.type='button';button.onclick=()=>{native.value=option.value;native.dispatchEvent(new Event('change'));picker.open=false;};results.append(button);}}
 search.oninput=projects;new MutationObserver(projects).observe(native,{childList:true,subtree:true});projects();
 const tabs=node('nav','project-tabs');tabs.id='project-tabs';tabs.setAttribute('aria-label','Open projects');tabs.setAttribute('role','tablist');document.querySelector('.workbar').after(tabs);
 const rail=node('nav','shell-rail');rail.setAttribute('aria-label','Editor panels');
 const left=node('aside','shell-left');left.id='shell-left';left.setAttribute('aria-label','Screens and elements');
 const right=node('aside','shell-right');right.id='shell-right';right.setAttribute('aria-label','Context inspector');
 const toggle=node('button','','Collapse');toggle.type='button';toggle.title='Collapse left panel';toggle.setAttribute('aria-expanded','true');toggle.onclick=()=>{const collapsed=workspace.classList.toggle('left-collapsed');toggle.setAttribute('aria-expanded',String(!collapsed));};
 const screens=node('button','','Screens');screens.type='button';screens.onclick=()=>{$('canvas-palette').hidden=true;workspace.classList.remove('left-collapsed');};
 const skills=node('button','','Skills');skills.type='button';skills.onclick=()=>document.getElementById('skill-library-open')?.click();
 const references=node('button','','References');references.type='button';references.onclick=()=>document.querySelector('[data-workspace="guide"]').click();
 rail.append(toggle,screens,$('canvas-components'),skills,references,$('canvas-inputs'));
 const screenPicker=$('screen-picker');screenPicker.open=true;left.append(screenPicker,$('canvas-palette'));
 right.append($('layer-panel'),$('canvas-properties-host'),$('canvas-input-host'));
 workspace.prepend(rail,left);workspace.append(right);
 const add=$('flow-add-screen');left.prepend(add);
 $('canvas-components').addEventListener('click',()=>workspace.classList.remove('left-collapsed'));
 // Input selection belongs with the input diagrams, not global project chrome.
 $('inspector-pane').prepend($('device-select'));
 document.querySelector('label[for="device-select"]').hidden=true;
 return {tabs};
}
