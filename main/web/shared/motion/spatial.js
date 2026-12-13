export const rest={x:0,y:0,scale:1,opacity:1};
export function edgePose(el,scale,travel=42,{fitInline=false}={}) {
  const r=el.getBoundingClientRect();
  const w=document.documentElement.clientWidth,h=document.documentElement.clientHeight;
  const edges=[
    {distance:Math.max(0,r.top),x:0,y:-r.bottom-16},
    {distance:Math.max(0,h-r.bottom),x:0,y:h-r.top+16},
    {distance:Math.max(0,r.left),x:-r.right-16,y:0},
    {distance:Math.max(0,w-r.right),x:w-r.left+16,y:0}
  ];
  const edge=edges.reduce((a,b)=>b.distance<a.distance?b:a);
  const distance=Math.min(travel,fitInline && edge.x ? edge.distance : Infinity,Math.hypot(edge.x,edge.y));
  const length=Math.hypot(edge.x,edge.y)||1;
  return {x:edge.x/length*distance,y:edge.y/length*distance,scale,opacity:0};
}
