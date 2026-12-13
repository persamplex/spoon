import {edgePose,rest} from "./spatial.js";
import {spring} from "./spring.js";

const fadeOptions = {easing:"ease-in-out",fill:"both"};
const compactMotion = () => matchMedia("(max-width:620px), (max-height:480px) and (pointer:coarse)").matches;
const prefersStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const compactProfiles = {
  exit:{duration:82,stiffness:1360,damping:48},
  enter:{duration:168,stiffness:460,damping:32},
  detail:{duration:135,stiffness:690,damping:37}
};
const reveals=new WeakMap();

function animateView(element, entering, still, detail = false) {
  const compact = compactMotion();
  const mutedOpacity = detail ? .3 : .5;
  if(still) {
    const opacity = entering ? [mutedOpacity,1] : [1,mutedOpacity];
    const duration=compact?(entering?120:75):(entering?160:120);
    return element.animate({opacity},{...fadeOptions,duration});
  }
  const travel = compact ? (detail ? 9 : entering ? 16 : 12) : (detail ? 24 : entering ? 84 : 70);
  const edge = {...edgePose(element, compact ? 1 : entering ? .96 : .98, travel,{fitInline:compact}),opacity:mutedOpacity};
  const profile=compact
    ? compactProfiles[detail?"detail":entering?"enter":"exit"]
    : {duration:detail?290:entering?350:220,stiffness:105,damping:15};
  return spring(element,entering?edge:rest,entering?rest:edge,profile);
}

export function animateDashboardPanel(element, entering) {
  if(compactMotion() || prefersStill()) return animateView(element,entering,prefersStill());
  const hidden={x:16,y:0,scale:.98,opacity:0};
  return spring(element,entering?hidden:rest,entering?rest:hidden,{
    duration:entering?420:180,stiffness:entering?250:280,damping:entering?15:24
  });
}

export async function swapViews(outgoing,incoming,between) {
  const still=prefersStill();
  const exit=animateView(outgoing,false,still);
  try {
    await exit.finished;
    outgoing.hidden=true;
  } finally { exit.cancel(); }
  if(!outgoing.isConnected)return;
  await between();
  incoming.hidden=false;
  const entry=animateView(incoming,true,still);
  try { await entry.finished; } finally { entry.cancel(); }
}

export function revealView(element) {
  if(!element.isConnected)return;
  reveals.get(element)?.cancel();
  const entry=animateView(element,true,prefersStill(),true);
  reveals.set(element,entry);
  const clear=()=>{
    if(reveals.get(element)===entry)reveals.delete(element);
  };
  void entry.finished.then(()=>{
    clear();
    entry.cancel();
  },clear);
}
