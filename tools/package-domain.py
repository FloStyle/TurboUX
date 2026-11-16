"""Bundle fixed shared domain code for the Rust host. No project code is evaluated."""
import re,json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
names=['assets','hierarchy','grid','google-assets','showcase','input-schema','input-domain','spec','package-data','material','preset','registry','layout','context','commands','skill']
parts=["'use strict'; const modules=Object.create(null); globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));"]
for name in names:
 source=(ROOT/'src'/f'{name}.js').read_text(encoding='utf-8')
 exports=re.findall(r'^export (?:async )?(?:function|const) ([A-Za-z_]\w*)',source,re.M)
 source=re.sub(r"^import \{([^}]+)\} from '\./([a-z-]+)\.js';[ \t]*$",lambda m:'const {'+m[1]+'}=modules['+json.dumps(m[2])+'];',source,flags=re.M)
 source=re.sub(r'^export (?=(?:async )?(?:function|const) )','',source,flags=re.M)
 parts.append('modules['+json.dumps(name)+']=(()=>{'+source+';return {'+','.join(exports)+'};})();')
parts.append("globalThis.TextEncoder=class {encode(text){const bytes=[];for(const character of String(text)){let c=character.codePointAt(0);if(c>=0xd800&&c<=0xdfff)c=0xfffd;if(c<128)bytes.push(c);else if(c<2048)bytes.push(192|(c>>6),128|(c&63));else if(c<65536)bytes.push(224|(c>>12),128|((c>>6)&63),128|(c&63));else bytes.push(240|(c>>18),128|((c>>12)&63),128|((c>>6)&63),128|(c&63));}return new Uint8Array(bytes);}};")
parts.append("globalThis.turbouiDomain=(operation,text)=>{try{const input=JSON.parse(text);let value;if(operation==='selection'){value=modules.context.validateSelection(input.working,input.selection);}else if(operation==='builder.request'){value=modules.context.validateBuilderRequest(input.working,input.request);}else if(operation==='validate'){modules.spec.parseSpec(JSON.stringify(input));value=input;}else if(operation==='preset'){value=modules.preset.validatePreset(input);}else if(operation==='skill'){value=modules.skill.validateSkill(input);}else if(operation==='command'){value=modules.commands.executeProjectCommand(input.current,input.command);}else throw new Error('Unsupported domain operation');return JSON.stringify({ok:true,value});}catch(error){return JSON.stringify({ok:false,error:String(error.message).slice(0,2000)});}};")
output=ROOT/'rust-host/src/domain.js';output.parent.mkdir(parents=True,exist_ok=True);output.write_text('\n'.join(parts),encoding='utf-8')
print(output)
