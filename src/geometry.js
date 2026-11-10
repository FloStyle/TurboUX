// Design-unit operations preserve relative positions and do not touch reference pixels.
export function moveBoxes(boxes, dx, dy, viewport) {
  if (!boxes.length) return [];
  dx = Math.max(-Math.min(...boxes.map(b=>b.x)), Math.min(dx, viewport.width-Math.max(...boxes.map(b=>b.x+b.width))));
  dy = Math.max(-Math.min(...boxes.map(b=>b.y)), Math.min(dy, viewport.height-Math.max(...boxes.map(b=>b.y+b.height))));
  return boxes.map(box=>({...box,x:box.x+dx,y:box.y+dy}));
}

export function alignBoxes(boxes, alignment) {
  if (!boxes.length) return [];
  const left=Math.min(...boxes.map(b=>b.x)),top=Math.min(...boxes.map(b=>b.y));
  const right=Math.max(...boxes.map(b=>b.x+b.width)),bottom=Math.max(...boxes.map(b=>b.y+b.height));
  return boxes.map(box=>({...box,...({left:{x:left},center:{x:(left+right-box.width)/2},right:{x:right-box.width},top:{y:top},middle:{y:(top+bottom-box.height)/2},bottom:{y:bottom-box.height}}[alignment]??{})}));
}

export function snapMove(boxes,dx,dy,targets,viewport,tolerance=6){
 if(!boxes.length)return {dx,dy};
 const minX=Math.min(...boxes.map(b=>b.x)),maxX=Math.max(...boxes.map(b=>b.x+b.width)),minY=Math.min(...boxes.map(b=>b.y)),maxY=Math.max(...boxes.map(b=>b.y+b.height));
 const axes={x:[minX+dx,(minX+maxX)/2+dx,maxX+dx],y:[minY+dy,(minY+maxY)/2+dy,maxY+dy]};
 const lines={x:[0,viewport.width/2,viewport.width],y:[0,viewport.height/2,viewport.height]};
 for(const box of targets){lines.x.push(box.x,box.x+box.width/2,box.x+box.width);lines.y.push(box.y,box.y+box.height/2,box.y+box.height);}
 const result={dx,dy};
 for(const axis of ['x','y']){let distance=tolerance+1,correction=0;for(const target of lines[axis])for(const point of axes[axis])if(Math.abs(target-point)<distance){distance=Math.abs(target-point);correction=target-point;result[axis]=target;}if(distance<=tolerance)result[axis==='x'?'dx':'dy']+=correction;else delete result[axis];}
 return result;
}
