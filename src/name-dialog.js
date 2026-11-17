import { node } from './view.js';
// Local text entry only; callers retain their existing validation and mutation boundary.
export function openNameDialog({title,label,value,maxLength,submit,onSubmit}) {
 const prior=document.activeElement,dialog=node('dialog','scene-review name-dialog'),form=node('form'),heading=node('h2','',title),field=node('label','layer-field'),input=node('input'),status=node('output'),actions=node('div','layer-options'),cancel=node('button','','Cancel'),save=node('button','',submit);
 let busy=false;
 dialog.setAttribute('aria-label',title);input.type='text';input.value=value;input.maxLength=maxLength;input.required=true;field.append(node('span','',label),input);status.setAttribute('role','status');cancel.type='button';save.type='submit';cancel.onclick=()=>dialog.close();
 form.onsubmit=async event=>{event.preventDefault();if(busy)return;const name=input.value.trim();if(!name){status.textContent='Enter a name.';input.focus();return;}busy=true;save.disabled=true;cancel.disabled=true;input.disabled=true;status.textContent='Saving…';try{await onSubmit(name);dialog.close();}catch(error){status.textContent=error.message;}finally{busy=false;save.disabled=false;cancel.disabled=false;input.disabled=false;}};
 dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});dialog.addEventListener('close',()=>{dialog.remove();if(prior?.isConnected)prior.focus();},{once:true});actions.append(cancel,save);form.append(heading,field,status,actions);dialog.append(form);document.body.append(dialog);dialog.showModal();input.focus();input.select();return dialog;
}
