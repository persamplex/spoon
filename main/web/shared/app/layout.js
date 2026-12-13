export function persistentNavbar(root,name) {
  return name==="login"?null:root.querySelector("spoon-navbar:not([orientation=vertical])");
}
export function selectNavbar(root,name) {
  const navbar=root.querySelector("spoon-navbar:not([orientation=vertical])");
  if(!navbar)return;
  navbar.setAttribute("active",name);
  for(const input of navbar.querySelectorAll("input"))input.checked=input.value===name;
}
export function render(root,html,navbar,name) {
  if(navbar) {
    const template=document.createElement("template");
    template.innerHTML=html;
    template.content.querySelector("spoon-navbar:not([orientation=vertical])")?.remove();
    for(const child of [...root.children])if(child!==navbar)child.remove();
    root.insertBefore(template.content,navbar);
  } else root.innerHTML=html;
  selectNavbar(root,name);
}
