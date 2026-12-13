import {untilUnmount} from "/shared/app/mount-lifetime.js";
import {listDevices,createDevice,deleteDevice} from "./device-api.js";
import {renderDeviceList,updateDeviceStatuses} from "./device-list.js";
import {deviceTemplate} from "./device-template.js";
import {swapViews} from "/shared/motion/swap.js";
import {bindDeviceRows} from "./device-expansion.js";
function displayDevices(devices) {
  return devices.map(({id,name,online,ping_ms,ping_at,website_counts})=>({
    id,name,online,ping_ms,ping_at,
    website_counts:website_counts?{active:website_counts.active,total:website_counts.total}:null
  }));
}

const sameRoster=(left,right)=>left?.length===right.length
  && left.every((device,index)=>device.id===right[index].id&&device.name===right[index].name);

export function renderDevices(panel,context={}) {
  panel.innerHTML=deviceTemplate();
  const rosterView=panel.querySelector(".device-roster");
  const list=panel.querySelector(".devices-list");
  const form=panel.querySelector(".device-create");
  const add=panel.querySelector("#add-device button");
  const {breadcrumb}=context;
  breadcrumb.setBack(()=>navigateDeviceView(false));
  const dialog=panel.querySelector(".device-remove-dialog");
  const cancel=dialog.querySelector(".device-remove-cancel button");
  const confirm=dialog.querySelector(".device-remove-confirm button");
  const deleteStatus=dialog.querySelector(".device-remove-status");
  const note=panel.querySelector(".devices-footnote");
  let switching=false;
  async function navigateDeviceView(open) {
    if(switching)return;
    switching=true;
    const outgoing=open?rosterView:form;
    const incoming=open?form:rosterView;
    try {
      await swapViews(outgoing,incoming,async()=>{
        await breadcrumb.setChild(open?"Add device":null);
        note.hidden=open;
      });
      if(open)form.querySelector("input").focus();
    } finally { switching=false; }
  }
  add.addEventListener("click",()=>navigateDeviceView(true));
  let submitting=false;
  let deleting=false;
  let deleteTarget;
  let revision=0;
  let timer;
  const signal=untilUnmount(list,context.signal);
  let renderedRoster=context.cached;
  let loading=context.loading, initialError;
  if(renderedRoster!==undefined)renderDeviceList(list,renderedRoster);

  async function refresh({roster=false}={}) {
    if(signal.aborted)return;
    const request=++revision;
    const devices=displayDevices(await listDevices(signal));
    if(loading)await loading.wait();
    if(signal.aborted||deleting||request!==revision)return;
    if((roster||!renderedRoster)&&!sameRoster(renderedRoster,devices)) {
      const current=list.querySelector('article[aria-expanded="true"]');
      const focused=document.activeElement?.closest('article.device-row');
      renderDeviceList(list,devices);
      const rows=[...list.querySelectorAll('article.device-row')];
      const expanded=rows.find(row=>row.dataset.id===current?.dataset.id);
      if(expanded) {
        expanded.setAttribute("aria-expanded","true");
        expanded.querySelector(".device-details").hidden=false;
      }
      if(focused)rows.find(row=>row.dataset.id===focused.dataset.id)?.focus({preventScroll:true});
      renderedRoster=devices;
    } else updateDeviceStatuses(list,devices);
    initialError?.remove();
    // Passive polling refreshes existing rows' status in place. Keep the full
    // latest roster for the next visit, without replacing expanded cards.
    context.remember?.(devices);
    loading?.finish();
    loading=null;
  }
  async function poll(){
    if(signal.aborted)return;
    try{if(!submitting&&!deleting)await refresh();}
    catch{}
    if(!signal.aborted)timer=setTimeout(poll,2500);
  }
  signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  void Promise.resolve(context.whenEntered).then(async()=>{
    try{await refresh({roster:true});}
    catch {
      if(loading) {
        await loading.wait();
        if(!signal.aborted) {
          const message=document.createElement("p");
          message.className="home-section-state";
          message.setAttribute("role","status");
          message.textContent="Unable to load devices.";
          rosterView.before(message);
          loading.finish();
          loading=null;
          initialError=message;
        }
      }
    }
    if(!signal.aborted)timer=setTimeout(poll,2500);
  });
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(submitting||switching||deleting)return;
    submitting=true;
    const button=form.querySelector("button");
    button.disabled=true;
    try{
      const device=await createDevice(form.elements["device-name"].value);
      form.reset();
      ++revision;
      await refresh({roster:true});
      await navigateDeviceView(false);
      list.querySelector('[data-id="'+device.id+'"]')?.click();
      window.notify("Device created.","success");
    }catch(error){window.notify(error.message,"error");}
    finally{button.disabled=false;submitting=false;}
  });
  list.addEventListener("click",event=>{
    const trigger=event.target.closest(".device-delete button");
    if(!trigger||switching||submitting||deleting||dialog.open)return;
    const row=trigger.closest(".device-row");
    deleteTarget={id:row.dataset.id,row,trigger};
    dialog.querySelector("strong").textContent=row.getAttribute("aria-label");
    deleteStatus.hidden=true;
    dialog.showModal();
    cancel.focus();
  });
  cancel.addEventListener("click",()=>dialog.close());
  dialog.addEventListener("cancel",event=>{if(deleting)event.preventDefault();});
  dialog.addEventListener("close",()=>{
    if(!deleting)deleteTarget?.trigger.focus({preventScroll:true});
  });
  signal.addEventListener("abort",()=>{if(dialog.open)dialog.close();},{once:true});
  confirm.addEventListener("click",async()=>{
    if(deleting||!dialog.open||!deleteTarget)return;
    const {id,row}=deleteTarget;
    deleting=true;
    ++revision;
    confirm.disabled=cancel.disabled=true;
    deleteStatus.textContent="Deleting device…";
    deleteStatus.hidden=false;
    try {
      await deleteDevice(id,signal);
      if(signal.aborted)return;
      const next=row.nextElementSibling??row.previousElementSibling??add;
      dialog.close();
      next.focus({preventScroll:true});
      row.inert=true;
      row.classList.add("device-row-removing");
      await Promise.allSettled(row.getAnimations().map(animation=>animation.finished));
      if(signal.aborted)return;
      row.remove();
      renderedRoster=(renderedRoster??[]).filter(device=>String(device.id)!==id);
      context.remember?.(renderedRoster);
      window.notify("Device deleted.","success");
    } catch(error) {
      if(signal.aborted)return;
      deleteStatus.textContent=error.message;
    } finally {
      deleting=false;
      confirm.disabled=cancel.disabled=false;
      if(dialog.open)confirm.focus({preventScroll:true});
    }
  });
  bindDeviceRows(list);
}
