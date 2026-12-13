class SpoonPage extends HTMLElement {
  connectedCallback() { this.setAttribute("role", "main"); }
}
customElements.define("spoon-page", SpoonPage);
