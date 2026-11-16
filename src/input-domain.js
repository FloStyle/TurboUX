import { inputSchema } from './input-schema.js';

// The connector schema is data. This bounded validator implements its vocabulary,
// including closed objects; it never evaluates device regexes or native metadata.
export function validateInput(doc) {
  if (JSON.stringify(doc).length > 750000) throw Error('Input document exceeds 750 KB.');
  function visit(value, schema, path) {
    if(schema.$ref) return visit(value,inputSchema.$defs[schema.$ref.split('/').pop()],path);
    const types=Array.isArray(schema.type)?schema.type:[schema.type];
    const kind=value===null?'null':Array.isArray(value)?'array':typeof value;
    if(schema.type&&!types.includes(kind))throw Error(path+': expected '+types.join('/'));
    if(schema.const!==undefined&&value!==schema.const)throw Error(path+': invalid version or format');
    if(schema.enum&&!schema.enum.includes(value))throw Error(path+': unsupported value');
    if(kind==='string'&&((schema.minLength&&value.length<schema.minLength)||(schema.maxLength&&value.length>schema.maxLength)||value.length>20000))throw Error(path+': invalid length');
    if(kind==='number'&&!Number.isFinite(value))throw Error(path+': non-finite number');
    if(kind==='array'){if(value.length>5000)throw Error(path+': too many items');value.forEach((v,i)=>visit(v,schema.items??{},path+'['+i+']'));}
    if(kind==='object'){
      for(const key of schema.required??[])if(!Object.hasOwn(value,key))throw Error(path+': missing '+key);
      for(const [key,v]of Object.entries(value)){
        if(['__proto__','constructor','prototype'].includes(key))throw Error(path+': unsafe property');
        const child=schema.properties?.[key];
        if(child)visit(v,child,path+'.'+key);
        else if(schema.additionalProperties===false)throw Error(path+': unknown field '+key);
        else if(typeof schema.additionalProperties==='object')visit(v,schema.additionalProperties,path+'.'+key);
      }
    }
  }
  visit(doc,inputSchema,'inputs');
  const ids={};for(const kind of ['devices','actions','contexts','states','screens']){ids[kind]=new Set();for(const item of doc[kind]??[]){if(ids[kind].has(item.id))throw Error('Duplicate '+kind+' ID: '+item.id);ids[kind].add(item.id);}}
  const ref=(kind,id)=>{if(!ids[kind].has(id))throw Error('Dangling '+kind+' reference: '+id);};
  for(const context of doc.contexts)for(const m of context.mappings){ref('actions',m.action);if(m.device)ref('devices',m.device);}
  for(const state of doc.states)for(const c of state.contexts)ref('contexts',c.context);
  for(const screen of doc.screens??[]){for(const s of screen.states)ref('states',s.state);for(const action of Object.values(screen.intents??{}))ref('actions',action);}
  return doc;
}

export function resolveInputs(doc, stateIds, device='all') {
  const states=(Array.isArray(stateIds)?stateIds:[stateIds]).map(id=>doc.states.find(s=>s.id===id));
  if(states.some(s=>!s))throw Error('Unknown input state.');
  const contextMap=new Map();for(const state of states)for(const ref of state.contexts){const old=contextMap.get(ref.context);if(!old||ref.priority>old.priority)contextMap.set(ref.context,{...ref});}
  const contexts=[...contextMap.values()].sort((a,b)=>b.priority-a.priority||a.context.localeCompare(b.context));
  const byKey=new Map();
  for(const ref of contexts)for(const mapping of doc.contexts.find(c=>c.id===ref.context).mappings){
    if(device!=='all'&&mapping.device!==device)continue;
    const action=doc.actions.find(a=>a.id===mapping.action),triggers=[...(action.triggers??[]),...(mapping.triggers??[])],modifiers=[...(action.modifiers??[]),...(mapping.modifiers??[])];
    const unknown=modifiers.length>0||triggers.some(t=>!['pressed','released','down'].includes(t.type))||action.valueType&&action.valueType!=='digital';
    const entry={context:ref.context,priority:ref.priority,action:action.id,key:mapping.key,device:mapping.device??'unknown',consumes:action.consumesInput??null,triggers,unknown};
    const token=entry.device+'\u0000'+entry.key;if(!byKey.has(token))byKey.set(token,[]);byKey.get(token).push(entry);
  }
  const keys=[],conflicts=[];
  for(const entries of byKey.values()){
    const top=entries.filter(e=>e.priority===entries[0].priority),unique=[...new Set(top.map(e=>e.action))];
    const ambiguous=unique.length>1,unknown=entries.some(e=>e.unknown),winner=ambiguous||unknown?null:top[0].action;
    const row={key:entries[0].key,device:entries[0].device,winner,status:unknown?'unknown':ambiguous?'ambiguous':'resolved',entries};keys.push(row);
    if(new Set(entries.map(e=>e.action)).size<2)continue;
    const kinds=[];
    if(ambiguous)kinds.push('same-priority');
    if(entries.some(e=>e.priority<entries[0].priority))kinds.push(top.every(e=>e.consumes===true)?'priority-shadowed':top.every(e=>e.consumes===false)?'both-fire':'consume-unknown');
    if(new Set(entries.map(e=>JSON.stringify(e.triggers))).size>1)kinds.push('trigger-overlap');
    if(unknown)kinds.push('semantics-unknown');
    for(const kind of kinds)conflicts.push({id:[...states.map(s=>s.id),row.device,row.key,kind].join('|'),state:states.map(s=>s.id).join('+'),key:row.key,device:row.device,kind,entries});
  }
  return {contexts,keys,conflicts,limits:'Static mapping simulation; complex triggers, modifiers and axes are unknown. No engine runtime equivalence.'};
}

export function screenInputs(doc,screenId,device='all'){
  const screen=doc.screens?.find(s=>s.id===screenId),table=resolveInputs(doc,(screen?.states??[]).map(s=>s.state),device),warnings=[];
  if(!screen?.intents?.back)warnings.push('No Back intent binding');
  for(const [intent,action]of Object.entries(screen?.intents??{})){const rows=table.keys.filter(k=>k.entries.some(e=>e.action===action));if(!rows.length)warnings.push(intent+': no key on active device');else if(!rows.some(k=>k.winner===action))warnings.push(intent+': shadowed, ambiguous or unknown');}
  return {...table,screen:screenId,intents:screen?.intents??{},warnings};
}

export function queryInputs(doc,query,args={}){
  const used=new Set(doc.states.flatMap(s=>s.contexts.flatMap(c=>doc.contexts.find(v=>v.id===c.context).mappings.map(m=>m.action))));
  if(query==='actionsWithoutRemapName')return doc.actions.filter(a=>!a.display?.remapName);
  if(query==='actionsMetadataNotOk')return doc.actions.filter(a=>a.display?.metadataStatus!=='ok');
  if(query==='actionsInNoState')return doc.actions.filter(a=>!used.has(a.id));
  if(query==='actionsDeviceOnly')return doc.actions.filter(a=>{const m=doc.contexts.flatMap(c=>c.mappings).filter(m=>m.action===a.id);return m.length&&m.every(m=>m.device===args.device);});
  if(query==='statesWithEmptyContext')return doc.states.filter(s=>s.contexts.some(c=>!doc.contexts.find(v=>v.id===c.context).mappings.length));
  if(query==='keyUsage')return doc.states.flatMap(s=>resolveInputs(doc,s.id).keys.filter(k=>k.key===args.key).map(k=>({state:s.id,...k})));
  if(query==='decisionsPending')return doc.actions.filter(a=>!doc.decisions?.some(d=>d.subject==='action:'+a.id&&d.topic===args.topic&&d.origin==='human'));
  throw Error('Unknown input query.');
}

export function resolveScreenKey(working,screen,key,device='keyboard'){
 if(!working.inputs)return null;const table=screenInputs(working.inputs,screen,device),row=table.keys.find(r=>r.key===key);
 if(!row)return table.contexts.length&&(['Enter','Backspace',' '].includes(key)||working.authoring?.deviceProfile?.keyboard?.[key])?{handled:true,status:'unmapped'}:null;
 return {handled:true,intent:Object.entries(table.intents).find(([,action])=>action===row.winner)?.[0],status:row.status};
}

export function inputCommand(working,type,payload,origin){
  let doc=working.inputs;
  if(type==='input.import'){
    const next=structuredClone(validateInput(payload.doc)),report={retained:[],dropped:[],importedConflicts:next.derived?.conflicts?.length??0};
    next.screens??=[];next.decisions=(next.decisions??[]).map(d=>({...d,origin:'import'}));
    const subjectExists=subject=>{const [kind,...rest]=subject.split(':');const id=rest.join(':');return kind==='conflict'?next.states.some(s=>resolveInputs(next,s.id).conflicts.some(c=>c.id===id)):({action:next.actions,state:next.states,context:next.contexts}[kind]??[]).some(x=>x.id===id);};
    for(const old of doc?.screens??[]){const linked=structuredClone(old);linked.states=linked.states.filter(s=>{const ok=next.states.some(n=>n.id===s.state);if(!ok)report.dropped.push('screen '+old.id+' / state '+s.state);return ok;});for(const [intent,a]of Object.entries(linked.intents??{}))if(!next.actions.some(n=>n.id===a)){delete linked.intents[intent];report.dropped.push('intent '+old.id+'/'+intent);}if(working.screens.some(s=>s.id===old.id)){next.screens=next.screens.filter(s=>s.id!==old.id);next.screens.push(linked);report.retained.push('screen '+old.id);}else report.dropped.push('screen '+old.id);}
    for(const d of doc?.decisions??[]){if(subjectExists(d.subject)){next.decisions=next.decisions.filter(n=>n.subject!==d.subject||n.topic!==d.topic);next.decisions.push(d);report.retained.push(d.subject+'/'+d.topic);}else report.dropped.push(d.subject+'/'+d.topic);}
    delete next.derived;working.inputs=validateInput(next);working.authoring??={};working.authoring.inputImportReport=report;
    const evidence=structuredClone(payload.doc);delete evidence.derived;working.authoring.inputEvidence=evidence;return report;
  }
  if(!doc)throw Error('Import an input document first.');
  if(type==='input.resolve')return payload.screen?screenInputs(doc,payload.screen,payload.device):resolveInputs(doc,payload.state,payload.device);
  if(type==='input.conflicts')return (payload.state?[payload.state]:doc.states.map(s=>s.id)).flatMap(s=>resolveInputs(doc,s,payload.device).conflicts);
  if(type==='input.query')return queryInputs(doc,payload.query,payload.args);
  if(type==='input.export'){
    if(payload.format===undefined||payload.format==='json')return structuredClone(doc);
    if(payload.format==='review-csv'){const quote=value=>'"'+String(value??'').replaceAll('"','""')+'"';return ['subject,topic,value,origin',...(doc.decisions??[]).map(d=>[d.subject,d.topic,d.value,d.origin].map(quote).join(','))].join('\n');}
    throw Error('Choose json or review-csv input export.');
  }
  if(type==='input.entity.save'||type==='input.entity.remove'){
    if(!['devices','actions','contexts','states'].includes(payload.kind))throw Error('Choose devices, actions, contexts or states.');
    if(type==='input.entity.save'){
      const value=structuredClone(payload.value);if(!value||typeof value.id!=='string'||!value.id.trim())throw Error('Provide a stable record ID.');
      if(payload.kind!=='devices')value.evidence={status:'proposed',method:'manual',note:'Authored proposal; imported evidence retained separately.'};
      const index=doc[payload.kind].findIndex(v=>v.id===value.id);if(index<0)doc[payload.kind].push(value);else doc[payload.kind][index]=value;
    }else{
      if(!doc[payload.kind].some(v=>v.id===payload.id))throw Error('Unknown input record.');
      const subject=payload.kind.slice(0,-1)+':'+payload.id;if(doc.decisions?.some(d=>d.subject===subject))throw Error('Remove or retain the review decisions before deleting their subject.');
      doc[payload.kind]=doc[payload.kind].filter(v=>v.id!==payload.id);
    }
  }else if(type==='input.mapping.remove'){
    const context=doc.contexts.find(c=>c.id===payload.context);if(!context||!Number.isInteger(payload.index)||payload.index<0||payload.index>=context.mappings.length)throw Error('Choose an existing mapping index.');context.mappings.splice(payload.index,1);context.evidence={status:'proposed',method:'manual',note:'Mapping removed from proposal; original evidence retained.'};
  }else if(type==='input.intent.remove'){
    const screen=doc.screens?.find(s=>s.id===payload.screen);if(!screen?.intents||!Object.hasOwn(screen.intents,payload.intent))throw Error('Unknown screen intent.');delete screen.intents[payload.intent];
  }else if(type==='input.decision.remove'){
    const decisions=doc.decisions??[],target=decisions.find(d=>d.subject===payload.subject&&d.topic===payload.topic&&d.origin===payload.origin);if(!target)throw Error('Unknown decision.');if(origin!=='human'&&target.origin!==origin)throw Error('Assistant commands cannot remove human or imported decisions.');doc.decisions=decisions.filter(d=>d!==target);
  }else if(type==='input.mapping.set'){
    const context=doc.contexts.find(c=>c.id===payload.context);if(!context)throw Error('Unknown context');
    if(!doc.actions.some(a=>a.id===payload.action)||!doc.devices.some(d=>d.id===payload.device)||typeof payload.key!=='string'||!payload.key.trim()||payload.key.length>200)throw Error('Choose a valid action, device and key');
    const mapping={action:payload.action,key:payload.key,device:payload.device};
    if(payload.index===undefined)context.mappings.push(mapping);else {if(!Number.isInteger(payload.index)||payload.index<0||payload.index>=context.mappings.length)throw Error('Unknown mapping index');context.mappings[payload.index]=mapping;}
    context.evidence={status:'proposed',method:'manual',note:'Authored mapping proposal; imported snapshot retained separately. No engine write.'};
  }else if(type==='input.state.context.set'){
    const state=doc.states.find(s=>s.id===payload.state);if(!state||!doc.contexts.some(c=>c.id===payload.context)||!Number.isFinite(payload.priority))throw Error('Choose a valid state, context and finite priority');
    state.contexts=state.contexts.filter(c=>c.context!==payload.context);if(!payload.remove)state.contexts.push({context:payload.context,priority:payload.priority});
    state.evidence={status:'proposed',method:'manual',note:'Authored context activation proposal; runtime unverified.'};
  }else if(type==='input.action.patch'){
    const action=doc.actions.find(a=>a.id===payload.action);if(!action)throw Error('Unknown action');
    for(const [key,value]of Object.entries(payload.fields??{})){if(!['label','description','display','consumesInput','triggers','modifiers'].includes(key))throw Error('Unsupported action field');action[key]=structuredClone(value);}
    action.evidence={status:'proposed',method:'manual',note:'Authored action metadata proposal; runtime unverified.'};
  }else if(type==='input.screen.link'||type==='input.intent.set'){
    if(!working.screens.some(s=>s.id===payload.screen))throw Error('Unknown canvas screen');
    doc.screens??=[];let screen=doc.screens.find(s=>s.id===payload.screen);if(!screen){screen={id:payload.screen,states:[]};doc.screens.push(screen);}
    if(type==='input.screen.link'){if(!doc.states.some(s=>s.id===payload.state))throw Error('Unknown state');if(payload.remove)screen.states=screen.states.filter(s=>s.state!==payload.state);else {if(payload.role==='base')screen.states=screen.states.filter(s=>s.role!=='base');screen.states=screen.states.filter(s=>s.state!==payload.state);screen.states.push({state:payload.state,role:payload.role??'base',evidence:{status:'proposed',method:'manual',note:'Authored screen link; activation unverified.'}});}}
    else {if(!doc.actions.some(a=>a.id===payload.action))throw Error('Unknown action');if(!['back','activate','pause','secondary','tertiary','view','up','down','left','right','previous-tab','next-tab'].includes(payload.intent))throw Error('Unsupported intent');screen.intents??={};screen.intents[payload.intent]=payload.action;}
  }else if(type==='input.decision.set'){
    const [kind,...rest]=String(payload.subject).split(':'),id=rest.join(':');const valid=kind==='conflict'?doc.states.some(s=>resolveInputs(doc,s.id).conflicts.some(c=>c.id===id)):({action:doc.actions,state:doc.states,context:doc.contexts}[kind]??[]).some(x=>x.id===id);if(!valid)throw Error('Decision subject does not resolve');
    doc.decisions??=[];const existing=doc.decisions.find(d=>d.subject===payload.subject&&d.topic===payload.topic&&d.origin==='human');
    if(existing&&origin!=='human')throw Error('Assistant proposals cannot overwrite human decisions');
    doc.decisions=doc.decisions.filter(d=>d.subject!==payload.subject||d.topic!==payload.topic||d.origin!==origin);
    doc.decisions.push({subject:payload.subject,topic:payload.topic,value:payload.value,origin,author:origin,at:payload.at??new Date().toISOString()});
  }else throw Error('Unsupported input command');
  validateInput(doc);return null;
}
