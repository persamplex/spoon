import {createNavigation} from "./navigation.js";
import {hasView} from "./views.js";
import {selectNavbar} from "./layout.js";
import {session,logout} from "./auth.js";
const root=document.querySelector("#app-view");
const navigation=createNavigation(root);
root.addEventListener("change",event=>{
  const input=event.target;
  if(!input.matches("spoon-navbar input"))return;
  if(hasView(input.value)&&input.value!=="login")navigation.navigate(input.value);
  else selectNavbar(root,navigation.current);
});
root.addEventListener("click",async event=>{
  const button=event.target.closest("#logout");
  if(!button || navigation.busy || button.disabled)return;
  button.disabled=true;
  try {
    const response=await logout();
    if(response.ok)await navigation.navigate("login");
    else window.notify?.("Sign out failed.","error");
  } catch {window.notify?.("Connection failed.","error");}
  finally {button.disabled=false;}
});
session().then(valid=>navigation.navigate(valid?"home":"login")).catch(()=>navigation.navigate("login"));
