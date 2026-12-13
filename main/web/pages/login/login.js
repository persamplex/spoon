import {login} from "/shared/app/auth.js";

import {untilUnmount} from "/shared/app/mount-lifetime.js";

function trackVisibleHeight(page) {
  const viewport=window.visualViewport;
  if(!viewport)return;
  const sync=()=>{
    if(viewport.scale===1)page.style.setProperty("--login-viewport-height",viewport.height+"px");
    else page.style.removeProperty("--login-viewport-height");
  };
  sync();
  viewport.addEventListener("resize",sync,{signal:untilUnmount(page)});
}

export function mount(root,navigate) {
  const form = root.querySelector(".login-form");
  trackVisibleHeight(form.closest(".login-page"));
  const password = form.elements.password;
  const button = form.querySelector("button");
  const feedback = form.querySelector(".login-error");

  function clearFeedback() {
    feedback.textContent = "";
    password.removeAttribute("aria-invalid");
  }

  password.addEventListener("input",clearFeedback);
  form.addEventListener("submit",async event => {
    event.preventDefault();
    if(button.disabled) return;
    clearFeedback();
    button.disabled = true;
    button.textContent = "Signing in…";
    form.setAttribute("aria-busy","true");
    let message = "";
    let invalid = false;
    try {
      const response = await login(password.value);
      if(response.ok) {
        if(await navigate("home")) window.notify?.("Signed in.","success",2500);
      } else if(response.status === 401) {
        invalid = true;
      } else if(response.status === 429) {
        message = "Too many attempts. Try again in a minute.";
      } else {
        message = "Login failed. Please try again.";
      }
    } catch {
      message = "Connection failed. Please try again.";
    } finally {
      button.disabled = false;
      button.textContent = "Sign in";
      form.removeAttribute("aria-busy");
      feedback.textContent = message;
      if(invalid && form.isConnected) {
        password.setAttribute("aria-invalid","true");
        window.notify?.("Incorrect password.","error",3000);
      }
      if((invalid || message) && form.isConnected) password.focus();
    }
  });
}
