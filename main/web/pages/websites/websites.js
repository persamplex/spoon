import {listDevices} from "/pages/home/devices/device-api.js";
import {swapViews} from "/shared/motion/swap.js";

const refreshMs=5000;
const start={deviceId:null,origin:null};
const equal=(a,b)=>a.deviceId===b.deviceId&&a.origin===b.origin;
const siteLabels=new Map([["ecogpt.com","EcoGPT"]]);

function originOf(raw){
  if(typeof raw!=="string")return null;
  try {
    const url=new URL(raw);
    return ["https:","http:"].includes(url.protocol)&&url.origin===raw?raw:null;
  }catch{return null;}
}

function siteLabel(origin){
  const hostname=new URL(origin).hostname.replace(/^www\./,"");
  return siteLabels.get(hostname)??hostname;
}

function publishedDevices(rows){
  if(!Array.isArray(rows))throw Error("Invalid device response");
  return rows.filter(row=>Number.isSafeInteger(row?.id)&&row.id>0&&typeof row.name==="string").map(row=>{
    const online=row.online===true;
    const origin=online?originOf(row.published_model?.origin):null;
    const name=typeof row.published_model?.name==="string"?row.published_model.name.trim():"";
    return {id:String(row.id),name:row.name,online,site:origin&&name?{origin,label:siteLabel(origin),model:name}:null};
  });
}

function node(tag,text,className){
  const element=document.createElement(tag);
  if(text!==undefined)element.textContent=text;
  if(className)element.className=className;
  return element;
}

function entry(id,title,description,status){
  const button=node("button",undefined,"websites-entry");
  button.type="button";
  button.dataset.pick=id;
  const label=node("span",undefined,"websites-name");
  label.append(node("strong",title),node("small",description));
  const arrow=node("span","›","websites-arrow");
  arrow.setAttribute("aria-hidden","true");
  button.append(label,node("span",status,"websites-badge"),arrow);
  return button;
}

function listing(title,note,children=[]){
  const heading=node("h3",title);
  heading.tabIndex=-1;
  const entries=node("div",undefined,"websites-entries");
  entries.append(...children);
  return [heading,node("p",note,"websites-note"),entries];
}

function detail(device,site){
  const card=node("article",undefined,"websites-detail");
  const heading=node("h3",site.label);
  heading.tabIndex=-1;
  const fields=node("dl",undefined,"websites-stats");
  for(const [label,value] of [["Website URL",site.origin],["Host device",device.name],["Published model",site.model]]){
    const row=node("div");
    row.append(node("dt",label),node("dd",value));
    fields.append(row);
  }
  card.append(heading,node("p","Published from Spoon Studio. Website availability has not been checked.","websites-note"),fields);
  return [card];
}

export function mount(root,{breadcrumb,signal}){
  const panel=root.querySelector(".websites-panel");
  if(!panel)return;
  const status=panel.querySelector(".websites-status");
  const stages=panel.querySelector(".websites-stages");
  let [active,spare]=stages.querySelectorAll(".websites-stage");
  let data=null,state=start,pending=null,busy=false,repaint=false,timer,lastTrail;
  const live=()=>panel.isConnected&&!signal?.aborted;
  const byId=id=>data?.find(device=>device.id===id);
  function available(next){
    const device=byId(next.deviceId);
    if(!device)return start;
    return device.site?.origin===next.origin?next:{deviceId:device.id,origin:null};
  }

  function paint(stage,next){
    const device=byId(next.deviceId);
    if(!device){
      const note=data===null?"Waiting for registered devices…":data.length?
        "Websites appear when their model is published from Studio on a connected device.":
        "No devices registered. Add a device in Devices to publish a website.";
      stage.replaceChildren(...listing("Devices",note,data?.map(row=>entry(row.id,row.name,
        row.site?"1 published website":"No website published",row.online?"Device online":"Device offline"))));
    }else if(!next.origin){
      const site=device.site;
      const note=!device.online?"This device is offline. Its Studio publication is not available.":
        site?"Choose the published website.":"No website published. Open Studio on this device and choose Publish model.";
      stage.replaceChildren(...listing("Websites on "+device.name,note,site?[entry(site.origin,site.label,"Studio publication","Published")]:[]));
    }else{
      stage.replaceChildren(...detail(device,device.site));
    }
  }

  function setTrail(next){
    const device=byId(next.deviceId);
    const trail=device?[{label:device.name,onClick:next.origin?()=>navigate({deviceId:device.id,origin:null}):undefined}]:[];
    if(next.origin&&device?.site)trail.push({label:device.site.label});
    const key=JSON.stringify(trail.map(({label,onClick})=>[label,Boolean(onClick)]));
    if(key===lastTrail)return;
    lastTrail=key;
    breadcrumb.setTrail(trail);
  }

  function applyRefresh(){
    const focused=document.activeElement;
    const wasInStage=active.contains(focused);
    const pick=wasInStage?focused.dataset.pick:null;
    const next=available(state);
    state=next;
    paint(active,state);
    setTrail(state);
    if(wasInStage){
      const replacement=[...active.querySelectorAll("button[data-pick]")].find(button=>button.dataset.pick===pick);
      (replacement||active.querySelector("h3"))?.focus({preventScroll:true});
    }
  }

  async function navigate(next){
    pending=next;
    if(busy)return;
    busy=true;
    let moved=false;
    try{
      while(pending&&live()){
        const target=available(pending);
        pending=null;
        if(equal(target,state))continue;
        paint(spare,target);
        await swapViews(active,spare,()=>{
          if(!live())return;
          state=available(target);
          if(!equal(state,target))paint(spare,state);
          setTrail(state);
        });
        [active,spare]=[spare,active];
        spare.replaceChildren();
        moved=true;
      }
    }finally{
      busy=false;
      if(repaint&&live()){
        repaint=false;
        applyRefresh();
      }
      if(moved&&live())active.querySelector("h3")?.focus({preventScroll:true});
    }
  }

  async function refresh(){
    if(!live())return;
    try{
      const next=publishedDevices(await listDevices(signal));
      if(!live())return;
      status.hidden=true;
      if(JSON.stringify(next)===JSON.stringify(data))return;
      data=next;
      if(busy)repaint=true;
      else applyRefresh();
    }catch{
      if(!live())return;
      if(data!==null){
        data=null;
        if(busy)repaint=true;
        else applyRefresh();
      }
      status.textContent="Couldn't load published websites. Retrying shortly.";
      status.hidden=false;
    }finally{
      if(live())timer=setTimeout(()=>void refresh(),refreshMs);
    }
  }

  stages.addEventListener("click",event=>{
    const button=event.target.closest("button[data-pick]");
    if(!button||button.closest(".websites-stage")?.hidden)return;
    if(!state.deviceId)void navigate({deviceId:button.dataset.pick,origin:null});
    else if(!state.origin)void navigate({deviceId:state.deviceId,origin:button.dataset.pick});
  },{signal});
  signal?.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  breadcrumb.setBack(()=>void navigate(start));
  paint(active,state);
  setTrail(state);
  void refresh();
}
