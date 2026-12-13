class SpoonAmbient extends HTMLElement {
  connectedCallback() { this.setAttribute("aria-hidden", "true"); }
}
customElements.define("spoon-ambient", SpoonAmbient);

function syncVisibility() {
  document.documentElement.toggleAttribute("data-background",document.hidden);
}
document.addEventListener("visibilitychange",syncVisibility);
syncVisibility();
