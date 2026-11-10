import { allLayerControls } from './hierarchy.js';
export function validateSelection(working,value){
 if(value==null)return null;
 if(typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['screen','controls'].includes(k)))throw new Error('Selection requires screen and optional control IDs.');
 const screen=working.screens.find(s=>s.id===value.screen);if(!screen)throw new Error('Unknown selected screen.');
 const controls=value.controls??[];if(!Array.isArray(controls)||controls.length>40||new Set(controls).size!==controls.length||controls.some(id=>!allLayerControls(screen).some(c=>c.id===id)))throw new Error('Selected controls must belong to the selected screen (maximum 40).');
 return {screen:screen.id,controls:[...controls]};
}
export function validateBuilderRequest(working,input){
 if(!input||Object.keys(input).some(k=>!['projectId','screen','expectedRevision','description','referenceScreens','componentIds'].includes(k)))throw new Error('Unsupported builder request fields.');
 const selected=validateSelection(working,{screen:input.screen,controls:input.componentIds??[]});
 if(input.projectId!==working.id||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||typeof input.description!=='string'||!input.description.trim()||input.description.length>2000)throw new Error('Choose a saved project and description up to 2000 characters.');
 const references=input.referenceScreens??[];if(!Array.isArray(references)||references.length>8||new Set(references).size!==references.length||references.some(id=>!working.screens.some(s=>s.id===id&&s.reference)))throw new Error('Choose up to 8 existing screen references.');
 return {projectId:working.id,screen:selected.screen,expectedRevision:input.expectedRevision,description:input.description,referenceScreens:[...references],componentIds:selected.controls};
}
