const curves=new Map();
export function springFrames(from, to, {stiffness=190, damping=17, mass=1, duration=720}={}) {
  const count=9;
  const key=[stiffness,damping,mass,duration].join(":");
  if(!curves.has(key)) {
    const w=Math.sqrt(stiffness/mass), z=damping/(2*Math.sqrt(stiffness*mass));
    const wd=w*Math.sqrt(1-z*z);
    curves.set(key,Array.from({length:count},(_,i)=>{
      const t=i/(count-1)*duration/1000;
      return i===count-1?1:1-Math.exp(-z*w*t)*(Math.cos(wd*t)+z*w/wd*Math.sin(wd*t));
    }));
  }
  return curves.get(key).map(progress=>{
    const value=k=>(from[k]??0)+((to[k]??0)-(from[k]??0))*progress;
    return {transform:`translate(${value("x")}px, ${value("y")}px) scale(${value("scale")})`,opacity:Math.max(0,Math.min(1,value("opacity")))};
  });
}
export function spring(element, from, to, options={}) {
  const frames=springFrames(from,to,options);
  if(element.matches("spoon-navbar:not([orientation=vertical])")) frames.forEach(frame=>frame.transform="translateX(-50%) "+frame.transform);
  return element.animate(frames,{duration:options.duration??720,delay:options.delay??0,fill:"both",easing:"linear"});
}
