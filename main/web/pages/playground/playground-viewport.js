export function trackPlaygroundViewport(element,signal) {
  const viewport=window.visualViewport;
  const grid=element.closest('spoon-grid[layout="sidebar"]');
  if(!viewport||!grid||signal?.aborted)return;
  const height="--playground-visible-height";
  const sync=()=>{
    if(viewport.scale===1)grid.style.setProperty(height,`${viewport.height}px`);
    else grid.style.removeProperty(height);
  };
  sync();
  viewport.addEventListener("resize",sync,{signal});
  signal?.addEventListener("abort",()=>grid.style.removeProperty(height),{once:true});
}
