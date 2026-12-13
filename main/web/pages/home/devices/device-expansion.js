export function bindDeviceRows(list) {
  function toggle(row) {
    const opening=row.getAttribute("aria-expanded")!=="true";
    const rows=[...list.querySelectorAll(".device-row")];
    const before=new Map(rows.map(el=>[el,el.getBoundingClientRect()]));
    for(const el of rows) {
      el.getAnimations().forEach(a=>a.cancel());
      const active=opening && el===row;
      el.setAttribute("aria-expanded",String(active));
      const details=el.querySelector(".device-details");
      if(details)details.hidden=!active;
    }
    for(const el of rows) {
      const a=before.get(el),b=el.getBoundingClientRect();
      if(b.width && b.height)el.animate([{transformOrigin:"top left",transform:`translate(${a.left-b.left}px,${a.top-b.top}px) scale(${a.width/b.width},${a.height/b.height})`},{transformOrigin:"top left",transform:"none"}],{duration:320,easing:"cubic-bezier(.2,.8,.2,1)"});
    }
  }
  list.addEventListener("click",event=>{if(event.target.closest("spoon-button,a,button"))return;const row=event.target.closest(".device-row");if(row)toggle(row);});
  list.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){if(event.target.closest("spoon-button,a,button"))return;const row=event.target.closest(".device-row");if(row){event.preventDefault();toggle(row);}}});
}
