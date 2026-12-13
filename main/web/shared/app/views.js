import {loadStylesheet} from "./stylesheet.js";

const views={
  home:{title:"spoon",load:()=>import("/pages/home/home.js")},
  login:{title:"Sign in · spoon",styles:["/pages/login/login.css"],load:()=>import("/pages/login/login.js")},
  extension:{title:"Extension · spoon",load:()=>import("/pages/extension/extension.js")},
  settings:{title:"Settings · spoon",styles:["/pages/settings/theme.css","/shared/components/brightness-slider/brightness-slider.css"],load:()=>import("/pages/settings/settings.js")}
};
export const hasView=name=>Object.hasOwn(views,name);
export async function loadView(name) {
  if(!hasView(name))throw Error("Unknown view");
  const view=views[name];
  // Measure the styled view before entry. A failed sign-in stylesheet is not fatal.
  const styles=(view.styles??[]).map(path=>{
    const ready=loadStylesheet(path);
    return name==="login"?ready.catch(()=>{}):ready;
  });
  const [response,module]=await Promise.all([fetch("/pages/"+name+"/view.html"),view.load(),...styles]);
  if(!response.ok || response.redirected)throw Error("View unavailable");
  return {html:await response.text(),module,title:view.title};
}
