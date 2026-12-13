class SpoonCard extends HTMLElement {
  connectedCallback() { this.setAttribute("role", "group"); }
}
customElements.define("spoon-card", SpoonCard);
