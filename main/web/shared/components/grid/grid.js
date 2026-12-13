class SpoonGrid extends HTMLElement {
  connectedCallback() { this.setAttribute("role", "group"); }
}
customElements.define("spoon-grid", SpoonGrid);
