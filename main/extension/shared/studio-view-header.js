export function mountStudioViewHeader(header,{onCollapse}) {
  const trail=header.querySelector('ol');
  let path=[],signature='',locked=false;
  header.querySelector('.studio-collapse').addEventListener('click',event=>{
    if(event.isTrusted)onCollapse();
  });

  function render(entries,disableParents=false) {
    path=entries;
    const next=JSON.stringify(path.map(({label})=>label));
    if(next===signature) {
      if(locked!==disableParents) {
        for(const button of trail.querySelectorAll('button'))button.disabled=disableParents;
      }
      locked=disableParents;
      return;
    }
    locked=disableParents;
    signature=next;
    trail.replaceChildren(...path.map(({label},index)=>{
      const row=document.createElement('li');
      const current=index===path.length-1;
      const crumb=document.createElement(current?'h2':'button');
      if(index) {
        const separator=document.createElement('span');
        separator.textContent='›';
        separator.setAttribute('aria-hidden','true');
        row.append(separator);
      }
      crumb.textContent=label;
      crumb.title=label;
      if(current) {
        crumb.setAttribute('aria-current','page');
        crumb.tabIndex=-1;
      } else {
        crumb.type='button';
        crumb.disabled=locked;
        crumb.addEventListener('click',event=>{
          if(event.isTrusted && !locked)path[index]?.open?.();
        });
      }
      row.append(crumb);
      return row;
    }));
  }
  return {render,focus:()=>trail.querySelector('[aria-current="page"]')?.focus()};
}
