import {spring} from "./spring.js";
import {rest,edgePose} from "./spatial.js";
// Animate local sidebars, never the persistent dock, between authenticated views.
const localSidebar='spoon-grid[layout="sidebar"] > spoon-navbar[orientation="vertical"][local]';
const sidebarMotions=new WeakMap();

function playSidebar(root,entering,compact) {
  const sidebar=root.querySelector(localSidebar);
  if(!sidebar)return;
  const previous=sidebarMotions.get(sidebar);
  let current=rest;
  if(previous?.playState==="running") {
    const style=getComputedStyle(sidebar);
    const matrix=new DOMMatrixReadOnly(style.transform==="none"?undefined:style.transform);
    current={x:matrix.m41,y:matrix.m42,scale:1,opacity:Number(style.opacity)};
  }
  previous?.cancel();
  const still=matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pose=edgePose(sidebar,1,compact?16:28,{fitInline:compact});
  const animation=still
    ? sidebar.animate({opacity:entering?[0,1]:[current.opacity,0]},
        {duration:entering?140:100,easing:"ease-in-out",fill:"both"})
    : spring(sidebar,entering?pose:current,entering?rest:pose,{
        duration:entering?(compact?230:300):180,
        stiffness:entering?250:280,damping:entering?22:24
      });
  sidebarMotions.set(sidebar,animation);
  const clear=()=>{if(sidebarMotions.get(sidebar)===animation)sidebarMotions.delete(sidebar);};
  void animation.finished.then(clear,clear);
  return animation;
}

function play(root,entering,includeSidebar) {
  const clock=document.timeline.currentTime;
  const compact=matchMedia('(max-width:620px), (max-height:480px) and (pointer:coarse)').matches;
  const animations=[...root.querySelectorAll("spoon-card")].map((el,i)=>{
    const synced=!!el.closest('spoon-grid[motion="sync"]');
    const pose={...edgePose(el,compact?1:entering?.96:.98,42,{fitInline:compact})};
    const animation=spring(el,entering?pose:rest,entering?rest:pose,{
      duration:entering?420:180,stiffness:entering?250:280,
      damping:entering?15:24,delay:synced?0:i*(entering?55:25)
    });
    if(clock!==null)animation.startTime=clock;
    return animation;
  });
  if(includeSidebar) {
    const sidebarMotion=playSidebar(root,entering,compact);
    if(sidebarMotion) {
      if(clock!==null)sidebarMotion.startTime=clock;
      animations.push(sidebarMotion);
    }
  }
  return animations;
}
export async function exit(root,{sidebar=false}={}) {
  await Promise.allSettled(play(root,false,sidebar).map(a=>a.finished));
}
export function enter(root,{sidebar=false}={}) {
  play(root,true,sidebar).forEach(a=>a.finished.then(()=>a.cancel()).catch(()=>{}));
}
