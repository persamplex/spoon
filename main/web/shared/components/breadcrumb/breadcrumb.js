export function createBreadcrumb(host,title) {
  const heading=document.createElement("h1");
  heading.className="spoon-breadcrumb";
  const trail=document.createElement("span");
  trail.className="spoon-breadcrumb-trail";
  let onBack;
  const entry=(label,onClick,current)=>{
    const node=document.createElement(onClick?"button":"span");
    node.textContent=label;
    if(onClick) {
      node.type="button";
      node.className="spoon-breadcrumb-back";
      node.addEventListener("click",onClick);
    } else if(current)node.setAttribute("aria-current","page");
    return node;
  };
  function setTrail(items) {
    const parts=items.map(({label,onClick},index)=>{
      const part=document.createElement("span");
      part.className="spoon-breadcrumb-part";
      const divider=document.createElement("span");
      divider.textContent="›";
      divider.setAttribute("aria-hidden","true");
      part.append(divider,entry(label,onClick,index===items.length-1));
      return part;
    });
    trail.replaceChildren(...parts);
    trail.hidden=parts.length===0;
    heading.replaceChildren(entry(title,parts.length?onBack:undefined,parts.length===0),trail);
  }
  async function fade(entering) {
    const duration=matchMedia("(prefers-reduced-motion: reduce)").matches?100:entering?280:160;
    const animation=trail.animate({opacity:entering?[0,1]:[1,0]},{duration,fill:"both"});
    try { await animation.finished; } finally { animation.cancel(); }
  }
  setTrail([]);
  host.replaceChildren(heading);
  return {
    setBack(callback) { onBack=callback; },
    setTrail,
    async setChild(label) {
      if(label) {
        setTrail([{label}]);
        await fade(true);
      } else {
        if(!trail.hidden)await fade(false);
        setTrail([]);
      }
    }
  };
}
