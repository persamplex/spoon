import {renderDevices} from "./devices/devices.js";
import {hasDeferredSection,prepareLocalSection} from "./section-loader.js";
import {animateDashboardPanel} from "/shared/motion/swap.js";
import {createBreadcrumb} from "/shared/components/breadcrumb/breadcrumb.js";
import {startPanelLoading} from "/shared/app/loading.js";
import {untilUnmount} from "/shared/app/mount-lifetime.js";

const liveSections=new Set(["Overview","Devices","Activity"]);

function showFailure(content,retry) {
  const message=document.createElement("p");
  message.className="home-section-state";
  const status=document.createElement("span");
  status.setAttribute("role","status");
  status.textContent="Unable to load this panel.";
  const button=document.createElement("button");
  button.type="button";button.textContent="Retry";
  button.addEventListener("click",retry,{once:true});
  message.append(status,button);
  content.replaceChildren(message);
}

export function mount(root) {
  const sidebar=root.querySelector('spoon-navbar[orientation="vertical"]');
  const panel=root.querySelector("#home-panel");
  const heading=panel.querySelector(".spoon-section-heading");
  const content=panel.querySelector(".spoon-section-content");
  const body=content.querySelector("[data-section-body]");
  const lifetime=untilUnmount(sidebar);
  let busy=false,pending,active,visibleLoading;
  const prepared=new Map();
  const sectionState=new Map();

  function begin(button) {
    active?.controller.abort();
    const name=button.dataset.localView;
    const controller=new AbortController();
    let entered;
    const whenEntered=new Promise(resolve=>{entered=resolve;});
    const load={name,button,controller,entered,whenEntered,render:prepared.get(name)};
    if(!load.render&&hasDeferredSection(name)) {
      load.ready=prepareLocalSection(name,controller.signal).then(
        render=>{
          if(controller.signal.aborted||lifetime.aborted)return;
          prepared.set(name,render);
          load.render=render;
        },
        ()=>{load.failed=true;}
      );
    }
    active=load;
    return load;
  }

  function sectionContext(load) {
    return {
      breadcrumb:load.breadcrumb,
      loading:load.loading,
      cached:sectionState.get(load.name),
      whenEntered:load.whenEntered,
      signal:load.controller.signal,
      remember:state=>{
        if(load===active&&!load.controller.signal.aborted&&!lifetime.aborted)sectionState.set(load.name,state);
      }
    };
  }

  function showResult(load) {
    if(load!==active||load.controller.signal.aborted||lifetime.aborted)return;
    const fail=()=>{
      load.loading?.finish();
      showFailure(body,()=>void navigateLocal(load.button,true));
    };
    if(load.failed){ fail(); return; }
    try {
      load.render(body,sectionContext(load));
      if(!liveSections.has(load.name))load.loading?.finish();
    }
    catch { prepared.delete(load.name); fail(); }
  }

  async function revealLoaded(load) {
    await load.ready;
    if(load.failed||!liveSections.has(load.name))await load.loading?.wait();
    if(pending||load!==active||load.controller.signal.aborted||lifetime.aborted)return;
    showResult(load);
  }

  function paint(load,renderNow) {
    for(const item of sidebar.querySelectorAll("button"))item.setAttribute("aria-pressed",String(item===load.button));
    load.breadcrumb=createBreadcrumb(heading,load.button.getAttribute("aria-label")||load.name);
    panel.scrollTop=0;
    visibleLoading?.dispose();
    visibleLoading=null;
    if((!renderNow&&load.ready)||(liveSections.has(load.name)&&!sectionState.has(load.name))) {
      body.replaceChildren();
      visibleLoading=load.loading=startPanelLoading(content,body,load.controller.signal);
    }
    if(renderNow)showResult(load);
    else if(load.ready)body.replaceChildren();
    else if(load.name==="Devices")renderDevices(body,sectionContext(load));
    else body.replaceChildren();
  }

  async function navigateLocal(button,initial=false) {
    if(!button||lifetime.aborted)return;
    if(busy){pending=button;return;}
    if(!initial&&button===active?.button)return;
    busy=true;
    const load=begin(button);
    let animation;
    let mountedAtHandoff=false;
    try {
      if(!initial) {
        animation=animateDashboardPanel(panel,false);
        await animation.finished;
      }
      if(lifetime.aborted)return;
      // Do not wait for HTML, CSS or module downloads before painting the destination.
      mountedAtHandoff=Boolean(load.render);
      paint(load,mountedAtHandoff);
      if(!initial) {
        animation.cancel();
        animation=animateDashboardPanel(panel,true);
        await animation.finished;
      }
    } catch {
      if(!lifetime.aborted) {
        visibleLoading?.dispose();
        showFailure(body,()=>void navigateLocal(button,true));
      }
    } finally {
      animation?.cancel();
      load.entered();
      busy=false;
      const next=pending;
      pending=undefined;
      if(next&&next!==button&&!lifetime.aborted)void navigateLocal(next);
      else if(load.ready&&!mountedAtHandoff)void revealLoaded(load);
    }
  }

  sidebar.addEventListener("click",event=>{
    void navigateLocal(event.target.closest("[data-local-view]"));
  },{signal:lifetime});
  lifetime.addEventListener("abort",()=>{
    active?.controller.abort();
    prepared.clear();
    sectionState.clear();
  },{once:true});
  void navigateLocal(sidebar.querySelector('[data-local-view="Overview"]'),true);
}
