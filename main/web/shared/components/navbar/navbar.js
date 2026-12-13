/* From Uiverse.io by asgardOP - https://uiverse.io/asgardOP/great-badger-21
MIT License, Copyright (c) asgardOP (asgard) */
const items = [
  ["Extension","M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"],
  ["Home","m4 12 8-8 8 8M6 10.5V19a1 1 0 0 0 1 1h3v-3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v3h3a1 1 0 0 0 1-1v-8.5"],
  ["Settings","M10 19H5a1 1 0 0 1-1-1v-1a3 3 0 0 1 3-3h2m10 1a3 3 0 0 1-3 3m3-3a3 3 0 0 0-3-3m3 3h1m-4 3a3 3 0 0 1-3-3m3 3v1m-3-4a3 3 0 0 1 3-3m-3 3h-1m4-3v-1m-2.121 1.879-.707-.707m5.656 5.656-.707-.707m-4.242 0-.707.707m5.656-5.656-.707.707M12 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"]
];
class SpoonNavbar extends HTMLElement {
  connectedCallback() {
    if (this.firstElementChild) return;
    if (this.hasAttribute("local")) {
      const entries=JSON.parse(this.getAttribute("local"));
      this.innerHTML='<div class="spoon-nav-items" role="group" aria-label="Local navigation"></div>';
      const group=this.firstElementChild;
      for(const [name,path,label=name] of entries) {
        const button=document.createElement("button");
        button.type="button";button.className="spoon-nav-item";
        button.dataset.localView=name;button.dataset.hint=label;
        button.setAttribute("aria-label",label);
        button.setAttribute("aria-pressed",String(group.children.length===0));
        button.innerHTML='<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        button.querySelector("path").setAttribute("d",path);
        group.append(button);
      }
      return;
    }
    this.innerHTML = '<div class="spoon-nav-items" role="radiogroup" aria-label="Navigation">' + items.map(([name,path],i) => `<label class="spoon-nav-item" data-hint="${name}"><input type="radio" name="spoon-navigation" value="${name.toLowerCase()}" aria-label="${name}" ${name.toLowerCase()===(this.getAttribute("active")||"home")?"checked":""}><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="${path}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></label>`).join("") + '</div>';
    if (this.hasAttribute("sign-out")) {
      this.insertAdjacentHTML("beforeend", '<button type="button" class="spoon-nav-item spoon-nav-logout" id="logout" aria-label="Sign out" data-hint="Sign out"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M10 17l5-5-5-5m5 5H3m11-8h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>');
    }
  }
}
customElements.define("spoon-navbar", SpoonNavbar);
