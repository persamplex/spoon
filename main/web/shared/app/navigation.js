import {loadView} from "./views.js";
import {persistentNavbar,render,selectNavbar} from "./layout.js";
import {enter,exit} from "../motion/transitions.js";
import {readAppearance,renderAppearance} from "../theme/appearance.js";
import {chatMemory} from "./playground-memory.js";
export function createNavigation(root) {
  let current=null,busy=false;
  async function navigate(name) {
    if(busy || current===name){selectNavbar(root,current);return false;}
    busy=true;
    const starting=current===null&&document.documentElement.hasAttribute("data-appearance-starting");
    const crossesLogin=current==="login"||name==="login";
    const sidebar=current!==null&&!crossesLogin;
    try {
      const view=await loadView(name);
      const navbar=persistentNavbar(root,name);
      await exit(root,{sidebar});
      renderAppearance(document.documentElement,readAppearance());
      render(root,view.html,navbar,name);
      current=name;
      if(name==="login")chatMemory.clear();
      document.title=view.title;
      view.module.mount(root,navigate);
      if(crossesLogin)window.scrollTo({top:0,left:0,behavior:"instant"});
      enter(root,{sidebar});
      return true;
    } catch(error) {
      console.error(error);
      selectNavbar(root,current);
      window.notify?.("Unable to load view.","error");
      return false;
    } finally {
      busy=false;
      if(starting) {
        // Paint the mounted view before resuming the ordinary theme transitions.
        requestAnimationFrame(()=>requestAnimationFrame(()=>{
          delete document.documentElement.dataset.appearanceStarting;
        }));
      }
    }
  }
  return {navigate,get current(){return current;},get busy(){return busy;}};
}
