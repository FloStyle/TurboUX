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
