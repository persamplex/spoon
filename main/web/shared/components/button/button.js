class SpoonButton extends HTMLElement {
  connectedCallback() {
    if (this.firstElementChild) return;
    const href = this.getAttribute("href");
    const control = document.createElement(href ? "a" : "button");
    if (href) {
      control.href = href;
      if (this.hasAttribute("download")) control.setAttribute("download", "");
    } else control.type = "button";
    control.textContent = this.textContent.trim();
    this.replaceChildren(control);
  }
}
customElements.define("spoon-button", SpoonButton);
