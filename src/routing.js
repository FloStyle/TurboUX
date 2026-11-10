function intersects(a,b,rect){
 if(a.x===b.x)return a.x>rect.x&&a.x<rect.x+rect.width&&Math.max(a.y,b.y)>rect.y&&Math.min(a.y,b.y)<rect.y+rect.height;
 return a.y>rect.y&&a.y<rect.y+rect.height&&Math.max(a.x,b.x)>rect.x&&Math.min(a.x,b.x)<rect.x+rect.width;
}
export function routeCable(a,b,rectangles,back=false){
 const direction=back?-1:1,sx=a.x+direction*20,tx=b.x-direction*20;
 const lanes=[a.y,b.y,(a.y+b.y)/2,...rectangles.flatMap(r=>[r.y-18,r.y+r.height+18])];
 const candidates=[...new Set(lanes)].sort((y,z)=>(Math.abs(y-a.y)+Math.abs(y-b.y))-(Math.abs(z-a.y)+Math.abs(z-b.y))).slice(0,28);
 let best=null,cost=Infinity;
 for(const y of candidates){const points=[a,{x:sx,y:a.y},{x:sx,y},{x:tx,y},{x:tx,y:b.y},b].filter((p,i,all)=>!i||p.x!==all[i-1].x||p.y!==all[i-1].y);
  if(points.some((p,i)=>i&&rectangles.some(r=>intersects(points[i-1],p,r))))continue;
  const length=points.reduce((sum,p,i)=>sum+(i?Math.abs(p.x-points[i-1].x)+Math.abs(p.y-points[i-1].y):0),0);
  if(length<cost){best=points;cost=length;}
 }
 // Do not turn a crowded local relation into a huge perimeter loop.
 if(!best||cost>2*(Math.abs(a.x-b.x)+Math.abs(a.y-b.y))+800)return null;
 return best;
}
export function cablePath(points){
 if(!points?.length)return '';
 let path=`M${points[0].x} ${points[0].y}`;
 for(let i=1;i<points.length-1;i++){const a=points[i-1],b=points[i],c=points[i+1],before=Math.hypot(b.x-a.x,b.y-a.y),after=Math.hypot(c.x-b.x,c.y-b.y),r=Math.min(10,before/2,after/2);if(!before||!after)continue;const p={x:b.x+(a.x-b.x)*r/before,y:b.y+(a.y-b.y)*r/before},q={x:b.x+(c.x-b.x)*r/after,y:b.y+(c.y-b.y)*r/after};path+=` L${p.x} ${p.y} Q${b.x} ${b.y} ${q.x} ${q.y}`;}
 const end=points.at(-1);return path+` L${end.x} ${end.y}`;
}
