import { node } from './view.js';
// Host-only composition; domain state remains in editor/flow modules.
export function mountShell() {
 const $=id=>document.getElementById(id), workspace=$('flow-workspace');
 const native=$('project-selector'),picker=node('details','project-menu'),summary=node('summary','','Project'),menu=node('div'),search=node('input'),results=node('div');search.type='search';search.placeholder='Find a project or action';search.setAttribute('aria-label','Search projects');menu.append(search,results);picker.append(summary,menu);native.hidden=true;native.closest('label').append(picker);
 function projects(){summary.textContent='Project';summary.title=native.selectedOptions[0]?.textContent??'Project';results.replaceChildren();for(const option of native.options){if(!option.textContent.toLowerCase().includes(search.value.toLowerCase()))continue;const button=node('button','',option.textContent);button.type='button';button.onclick=()=>{native.value=option.value;native.dispatchEvent(new Event('change'));picker.open=false;};results.append(button);}}
 search.oninput=projects;new MutationObserver(projects).observe(native,{childList:true,subtree:true});projects();
 const tabs=node('nav','project-tabs');tabs.id='project-tabs';tabs.setAttribute('aria-label','Open projects');tabs.setAttribute('role','tablist');document.querySelector('.workbar').after(tabs);
 const rail=node('nav','shell-rail');rail.setAttribute('aria-label','Editor panels');
 const left=node('aside','shell-left');left.id='shell-left';left.setAttribute('aria-label','Screens and elements');
 const right=node('aside','shell-right');right.id='shell-right';right.setAttribute('aria-label','Context inspector');
 const toggle=node('button','','Collapse');toggle.type='button';toggle.title='Collapse left panel';toggle.setAttribute('aria-expanded','true');function syncCollapse(){const collapsed=workspace.classList.contains('left-collapsed');toggle.textContent=collapsed?'Open':'Hide';toggle.title=collapsed?'Open left panel':'Hide left panel';toggle.setAttribute('aria-label',toggle.title);toggle.setAttribute('aria-expanded',String(!collapsed));}toggle.onclick=()=>{workspace.classList.toggle('left-collapsed');syncCollapse();};new MutationObserver(syncCollapse).observe(workspace,{attributes:true,attributeFilter:['class']});syncCollapse();
 const screens=node('button','','Screens');screens.type='button';screens.onclick=()=>{$('canvas-palette').hidden=true;workspace.classList.remove('left-collapsed');};
 const skills=node('button','','Library');skills.type='button';skills.onclick=()=>document.getElementById('skill-library-open')?.click();
 const references=node('button','','References');references.type='button';references.onclick=()=>document.querySelector('[data-workspace="guide"]').click();
 rail.append(toggle,screens,$('canvas-components'),skills,$('canvas-inputs'));
 const mcp=node('button','','MCP');mcp.id='mcp-rail';mcp.type='button';mcp.onclick=()=>document.dispatchEvent(new CustomEvent('turboui-panel',{detail:'mcp'}));rail.append(mcp);
 document.addEventListener('turboui-panel',event=>{workspace.classList.remove('left-collapsed');const grid=$('grid-panel');if(grid)grid.hidden=event.detail!=='grid';const panel=$('mcp-panel');if(panel)panel.hidden=event.detail!=='mcp';if(event.detail==='elements')$('canvas-palette').hidden=false;if(['mcp','grid'].includes(event.detail))$('canvas-palette').hidden=true;});
 screens.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('turboui-panel',{detail:'screens'})));
 $('canvas-components').addEventListener('click',()=>document.dispatchEvent(new CustomEvent('turboui-panel',{detail:'elements'})));
 const popovers='.export-menu,.project-menu,.canvas-link-options,.app-menu';document.addEventListener('pointerdown',event=>{for(const pop of document.querySelectorAll(popovers))if(pop.open&&!pop.contains(event.target))pop.open=false;});document.addEventListener('click',event=>{if(event.target.closest('button'))for(const pop of document.querySelectorAll(popovers))if(pop.contains(event.target))pop.open=false;});document.addEventListener('keydown',event=>{if(event.key==='Escape'){let closed=false;for(const pop of document.querySelectorAll(popovers))if(pop.open){pop.open=false;pop.querySelector('summary')?.focus();closed=true;}if(closed){event.preventDefault();event.stopImmediatePropagation();}}},{capture:true});
 const screenPicker=$('screen-picker');screenPicker.open=true;left.append(screenPicker,$('canvas-palette'));const mcpPanel=node('section');mcpPanel.id='mcp-panel';mcpPanel.hidden=true;mcpPanel.append(node('h2','','MCP connection'),node('p','','Start TurboUI.exe or its web service to connect agents and save shared projects.'));left.append(mcpPanel);
 right.append($('layer-panel'),$('canvas-properties-host'),$('canvas-input-host'));
 workspace.prepend(rail,left);workspace.append(right);
 const add=$('flow-add-screen');left.prepend(add);
 $('canvas-components').addEventListener('click',()=>workspace.classList.remove('left-collapsed'));
 // Input selection belongs with the input diagrams, not global project chrome.
 $('inspector-pane').prepend($('device-select'));
 document.querySelector('label[for="device-select"]').hidden=true;
 function compactCommands(){
 const bar=document.querySelector('.workbar'),quick=$('quick-tools'),nav=node('nav','application-menus');nav.setAttribute('aria-label','Application commands');bar.querySelector('.identity').after(nav);nav.append(picker);native.closest('label').hidden=true;
 function menu(label){const details=node('details','app-menu'),title=node('summary','',label),body=node('div','app-menu-body');title.setAttribute('aria-label',label+' menu');details.append(title,body);nav.append(details);return body;}
 const edit=menu('Edit');edit.append($('undo-command'),$('redo-command'));$('undo-command').textContent='Undo';$('redo-command').textContent='Redo';
 const view=menu('View');view.append($('canvas-properties'),$('canvas-connections'));const tools=menu('Tools');for(const [label,action]of [['Elements',()=>$('canvas-components').click()],['Grid factory',()=>document.querySelector('.shell-rail button[title="Named artboard grids and layout guides"]')?.click()],['Inputs',()=>$('canvas-inputs').click()],['MCP',()=>mcp.click()],['Skill library',()=>skills.click()],['Documentation',()=>references.click()]]){const button=node('button','',label);button.type='button';button.onclick=action;tools.append(button);}
 const modes=document.querySelector('.editor-modes');bar.insertBefore(modes,quick);const representation=$('active-view-tools');view.append(representation);view.append($('arrange-frames'),$('canvas-reset-zoom'));const cable=document.querySelector('.canvas-link-options:not(:has(.canvas-link-options))');if(cable)view.append(cable);document.querySelector('.canvas-float-tools > .canvas-link-options')?.remove();
 const fit=node('details','app-menu fit-menu');fit.append(node('summary','','Fit'),node('div','app-menu-body'));fit.lastChild.append($('flow-fit'),$('fit-selection'));document.querySelector('.canvas-float-tools').append(fit);$('canvas-exit').hidden=true;$('canvas-exit').classList.add('redundant-exit');document.querySelector('.canvas-topline').hidden=true;
 nav.addEventListener('toggle',event=>{if(event.target.open)for(const other of nav.querySelectorAll(':scope > details'))if(other!==event.target)other.open=false;},true);
 document.addEventListener('keydown',event=>{const details=event.target.closest('.app-menu,.project-menu,.export-menu');if(!details)return;if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)&&!['INPUT','SELECT'].includes(event.target.tagName)){event.preventDefault();event.stopImmediatePropagation();details.open=true;const visible=[...details.querySelectorAll('button:not(:disabled),input:not([hidden]),select')].filter(item=>item.getClientRects().length);if(!visible.length)return;const index=visible.indexOf(document.activeElement);visible[event.key==='Home'?0:event.key==='End'?visible.length-1:(index+(event.key==='ArrowDown'?1:-1)+visible.length)%visible.length].focus();}},true);
 }
 return {tabs,compactCommands};
}
