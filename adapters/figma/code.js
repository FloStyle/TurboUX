// Development adapter. Requires focused validation inside Figma before production use.
figma.showUI(__html__,{width:480,height:500});
figma.ui.onmessage=async message=>{try{
 if(message.type==='import'){
 const scene=message.scene;if(scene.format!=='turboui-scene'||scene.version!==1||!Array.isArray(scene.nodes)||scene.nodes.length>100)throw new Error('Unsupported scene');
 await figma.loadFontAsync({family:'Inter',style:'Regular'});let index=0;
 for(const source of scene.nodes){const root=figma.createFrame();root.name=source.name;root.x=index++*(scene.viewport.width+100);root.resize(scene.viewport.width,scene.viewport.height);root.setPluginData('turboui',JSON.stringify({id:source.id,projectId:scene.projectId,baseRevision:scene.baseRevision,viewport:scene.viewport,type:'frame'}));
 for(const item of source.children??[]){if(!item.box)continue;const b=item.box;if(![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<8||b.height<8)continue;const node=figma.createFrame();root.appendChild(node);node.name=item.name;node.x=b.x;node.y=b.y;node.resize(b.width,b.height);node.visible=!b.hidden;node.locked=!!b.locked;node.setPluginData('turboui',JSON.stringify({id:item.id,type:item.type,material:item.material,motion:item.motion,order:b.order}));const text=figma.createText();node.appendChild(text);text.fontName={family:'Inter',style:'Regular'};text.characters=item.name;text.fontSize=16;text.x=8;text.y=8;}
 }figma.ui.postMessage({message:'Imported editable frames/text. Images, native material rendering and interactions are not reproduced.'});
 }else if(message.type==='export'){
 const roots=figma.currentPage.selection.filter(n=>n.type==='FRAME'&&n.getPluginData('turboui'));if(!roots.length)throw new Error('Select imported screen frames');const head=JSON.parse(roots[0].getPluginData('turboui'));
 const nodes=roots.map(root=>{const meta=JSON.parse(root.getPluginData('turboui'));if(meta.projectId!==head.projectId||meta.baseRevision!==head.baseRevision)throw new Error('Mixed source revisions');return{id:meta.id,type:'frame',name:root.name,children:root.children.filter(n=>n.getPluginData('turboui')).map((node,index)=>{const data=JSON.parse(node.getPluginData('turboui'));return{...data,name:node.name,box:{x:node.x,y:node.y,width:node.width,height:node.height,hidden:!node.visible,locked:node.locked,order:index}};})};});
 figma.ui.postMessage({scene:{format:'turboui-scene',version:1,projectId:head.projectId,baseRevision:head.baseRevision,viewport:head.viewport,nodes,losses:['Figma subset imports geometry, visibility, lock, stacking and node names only.','Figma fill/font/effects/auto-layout changes are not imported; original TurboUI materials/motion are carried unchanged.','Nested structures, assets and navigation are not roundtripped.']}});
 }
 }catch(error){figma.ui.postMessage({message:error.message});}};
