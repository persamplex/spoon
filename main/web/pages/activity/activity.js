import {untilUnmount} from "/shared/app/mount-lifetime.js";
import {revealView,swapViews} from "/shared/motion/swap.js";
import {spring} from "/shared/motion/spring.js";
import {createOptionPicker} from "/shared/components/option-picker/option-picker.js";
import {listTraces,readTrace} from "./trace-api.js";

const pageSize = 10;
const traceDate = new Intl.DateTimeFormat(undefined,{dateStyle:"short",timeStyle:"medium"});
const timeLabel = value => {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? traceDate.format(date) : "—";
};
const ms = value => Number.isFinite(value) ? Math.max(0, Math.round(value)) + " ms" : "—";
const traceStatus = value => Number.isInteger(value) ? String(value) : "In progress";
const phaseLabel = value => String(value ?? "Step").replace(/[._-]/g," ").replace(/^./, c=>c.toUpperCase());
const node = (tag, text, cls) => {
  const el=document.createElement(tag);
  if(text!==undefined)el.textContent=text;
  if(cls)el.className=cls;
  return el;
};

function traceRow(trace) {
  const row=node("tr");
  const operation=node("td",(trace.method ?? "")+" "+(trace.route ?? ""), "trace-operation");
  const status=node("td",undefined,"trace-status");
  const badge=node("span",traceStatus(trace.status),"trace-badge");
  badge.dataset.kind=Number.isInteger(trace.status) ? (trace.status>=400?"failed":"ok") : "pending";
  status.append(badge,node("small",ms(trace.duration_ms)));
  const time=node("td",timeLabel(trace.started_at),"trace-time-column");
  const id=node("td");
  const open=node("button",trace.id.slice(0,8),"trace-link");
  open.type="button";open.dataset.traceId=trace.id;open.title=trace.id;
  open.setAttribute("aria-label","Open trace "+trace.id);
  id.append(open);
  row.append(operation,status,time,id);
  return row;
}

const phaseTitles={
  "playground.target":"Check target","playground.locate":"Find chat controls",
  "playground.insert":"Write message","playground.dispatch":"Send message",
  "playground.echo":"Confirm sent message","playground.reply":"Read reply",
  "playground.result":"Playground result"
};
const outcomeSummary={
  found:"Target found.",answered:"Reply received.",
  "answer-timeout":"No reply was confirmed before the timeout.",
  "sent-no-reply":"Message confirmed; no reply appeared before the timeout.",
  "sent-but-reply-unavailable":"Message confirmed; the reply could not be read.",
  "send-unconfirmed":"The send could not be confirmed.",
  "draft-present":"An existing draft prevented the send.",
  "dialog-blocked":"A dialog blocked the interaction.",
  "reply-not-visible":"Reply not visible."
};

const errorStates=new Set([
  "error","failed","rejected","exception","blocked","stale","unsupported",
  "draft-present","draft-protected","draft-unsupported","draft-not-written",
  "input-mismatch","send-disabled","send-unconfirmed","sent-no-reply","sent-but-reply-unavailable",
  "timeout","validation-timeout","answer-timeout","answer-mismatch","answer-unconfirmed",
  "interaction-blocked","dialog-blocked","missing","hidden","covered","ambiguous","unsafe",
  "expired","disconnected","client-disconnected"
]);

function stepFailed(step) {
  const {detail,outcome,state,status,output}=step;
  return [detail,outcome,state,status,output?.detail,output?.outcome,output?.state,output?.status,output?.result]
    .some(value=>Number.isInteger(value) ? value>=400&&value<=599 :
      typeof value==="string"&&errorStates.has(value.toLowerCase().replaceAll("_","-")));
}

function stepSummary(step) {
  if(typeof step.message==="string"&&step.message.trim())return step.message;
  const {phase,outcome,input,send,answer,state,cause}=step.output??{};
  if(phase==="target"&&outcome==="passed")return "Target checks passed.";
  if(phase==="locate"&&input==="passed"&&send==="passed")return "Message input and Send button found.";
  if(phase==="locate"&&input==="missing")return "Message input not found.";
  if(phase==="dispatch"&&outcome==="attempted")return "Send click attempted.";
  if(phase==="echo"&&outcome==="matched")return "Sent message confirmed.";
  if(phase==="reply"&&outcome==="matched")return "Reply received.";
  if(phase==="reply"&&answer==="not-visible")return outcomeSummary["reply-not-visible"];
  if(phase==="reply"&&answer==="visible")return "Reply visible.";
  const candidate=[cause,outcome,state,step.detail].find(code=>
    typeof code==="string"&&Object.hasOwn(outcomeSummary,code));
  return candidate?outcomeSummary[candidate]:null;
}

function stepJSON(step) {
  const values=Object.fromEntries(["input","output","detail"].filter(key=>step[key]!==undefined)
    .map(key=>[key,step[key]]));
  if(!Object.keys(values).length)return null;
  const formatted=JSON.stringify(values,null,2);
  const section=node("section",undefined,"trace-json");
  const bar=node("div",undefined,"trace-json-heading");
  const label=node("h4","JSON");
  const button=node("button","Copy JSON","trace-json-copy");
  button.type="button";
  button.setAttribute("aria-label","Copy JSON for "+(Object.hasOwn(phaseTitles,step.name)?phaseTitles[step.name]:phaseLabel(step.name)));
  const status=node("span",undefined,"trace-json-status");
  status.setAttribute("role","status");
  button.addEventListener("click",async()=>{
    try {
      await navigator.clipboard.writeText(formatted);
      status.textContent="Copied.";
    } catch { status.textContent="Select the JSON to copy it manually."; }
  });
  const pre=node("pre");pre.dir="ltr";
  pre.append(node("code",formatted));
  bar.append(label,status,button);
  section.append(bar,pre);
  return section;
}

function renderSteps(steps, container, motion) {
  const expanded=new Set([...container.querySelectorAll("details[open]")].map(el=>el.dataset.stepKey));
  container.replaceChildren(...steps.map((step,index)=>{
    const item=node("li"), disclosure=node("details");
    disclosure.dataset.stepKey=index+":"+step.name;

    const header=node("summary",undefined,"trace-step");
    header.append(node("strong",Object.hasOwn(phaseTitles,step.name)?phaseTitles[step.name]:phaseLabel(step.name)));
    if(stepFailed(step)){
      item.dataset.stepError="";
      header.append(node("span","Error","trace-step-error"));
    }
    header.append(node("time","+"+ms(step.elapsed_ms)));
    disclosure.append(header);
    const body=node("div",undefined,"trace-step-body");
    function fillBody() {
      if(body.childElementCount)return;
      const summary=stepSummary(step);
      if(summary)body.append(node("p",summary,"trace-step-summary"));
      if(typeof step.detail==="string"&&step.detail){
        const reason=node("p",phaseLabel(step.detail),"trace-reason");
        reason.title=step.detail;
        body.append(reason);
      }
      const json=stepJSON(step);
      if(json)body.append(json);
      if(!body.childElementCount)body.append(node("p","No additional detail was recorded at this step."));
    }
    disclosure.append(body);
    if(expanded.has(disclosure.dataset.stepKey)) {
      fillBody();
      disclosure.open=true;
    }
    let animation;
    let wasOpen=disclosure.open;
    disclosure.addEventListener("toggle",()=>{
      if(disclosure.open===wasOpen)return;
      wasOpen=disclosure.open;
      animation?.cancel();
      if(!wasOpen)return;
      fillBody();
      if(motion.matches)return;
      animation=spring(body,{x:0,y:-9,scale:1,opacity:0},{x:0,y:0,scale:1,opacity:1},{duration:250});
      const current=animation;
      current.finished.then(()=>current.cancel(),()=>{});
    });
    item.append(disclosure);
    return item;
  }));
}

export function mount(root,context={}) {
  const panel=root.querySelector(".activity-preview");
  if(!panel)return;
  const $=sel=>panel.querySelector(sel);
  const rows=$("[data-trace-rows]"), list=$("[data-trace-list]"), detail=$("[data-trace-detail]");
  const message=$("[data-trace-message]"), heading=$("[data-detail-title]");
  const detailStatus=$("[data-detail-summary]");
  const table=$(".trace-table"), reload=$("[data-trace-refresh]");
  const filter=$("[data-trace-filter]");
  const pager=$("[data-trace-pager]"), previousPage=$("[data-trace-prev]"), nextPage=$("[data-trace-next]");
  const position=$("[data-trace-page]");
  let page=0, lastPage=0;
  const signal=untilUnmount(panel,context.signal);
  const sort=createOptionPicker({
    label:"Sort",choices:[
      {label:"Newest first",value:"newest"},{label:"Oldest first",value:"oldest"},
      {label:"Longest first",value:"longest"},{label:"Shortest first",value:"shortest"}
    ],
    signal,onChange:()=>{
      page=0;
      visibleTraces();
    }
  });
  $("[data-trace-sort]").replaceWith(sort.element);
  let selected=null, timer, paint, loading=false, firstLoad=context.cached===undefined;
  let initialLoading=context.loading;
  let signature="", snapshot=context.cached??[], detailVersion=0;
  const motion=window.matchMedia("(prefers-reduced-motion: reduce)");
  let pending, navigating=false;
  let lookupVersion=0, lookupTimer, exact=null, lookupMessage="";
  const {breadcrumb}=context;
  breadcrumb.setBack(back);

  function back() {
    void navigate(null);
  }

  async function navigate(id) {
    sort.close();
    pending=id;
    if(navigating)return;
    navigating=true;
    try {
      while(pending!==undefined&&!signal.aborted) {
        const target=pending;
        pending=undefined;
        if(target===selected)continue;
        const previous=selected;
        selected=target;
        detailVersion++;
        if(target===null) {
          await swapViews(detail,list,()=>{
            breadcrumb.setTrail([]);
            visibleTraces(previous);
          });
          if(pending===undefined&&!signal.aborted){
            const row=[...rows.querySelectorAll("button[data-trace-id]")].find(button=>button.dataset.traceId===previous);
            if(!sort.element.contains(document.activeElement))(row??filter).focus({preventScroll:true});
            if(!loading)void refresh();
          }
        } else {
          const showLoading=()=>{
            breadcrumb.setTrail([{label:"Trace "+target.slice(0,8)}]);
            $("[data-detail-id]").textContent=target;
            detailStatus.textContent="Loading trace…";
            detailStatus.setAttribute("data-loading","");
            $("[data-detail-steps]").replaceChildren();
            heading.textContent="Request trace";
          };
          await swapViews(previous===null?list:detail,detail,showLoading);
          if((pending===undefined||pending===target)&&!signal.aborted) {
            heading.focus({preventScroll:true});
            void open(target,true);
          }
        }
      }
    } finally {
      navigating=false;
    }
  }

  async function open(id,reveal=false) {
    const version=++detailVersion;
    try {
      const trace=await readTrace(id,signal);
      if(version!==detailVersion||signal.aborted)return;
      heading.textContent=trace.method+" "+trace.route;
      detailStatus.textContent=traceStatus(trace.status)+" · "+ms(trace.duration_ms)+" · "+timeLabel(trace.started_at);
      const steps=$("[data-detail-steps]");
      renderSteps(trace.steps,steps,motion);
      if(reveal)revealView(steps);
    } catch {
      if(version===detailVersion&&!signal.aborted)detailStatus.textContent="Unable to load this trace.";
    } finally {
      if(version===detailVersion&&!signal.aborted)detailStatus.removeAttribute("data-loading");
    }
  }

  function show(items,total,query) {
    const next=JSON.stringify(items);
    const focus=document.activeElement?.dataset?.traceId;
    if(next!==signature) {
      signature=next;
      rows.replaceChildren(...items.map(traceRow));
    }
    table.hidden=items.length===0;
    pager.hidden=total<=pageSize;
    previousPage.setAttribute("aria-disabled",String(page===0));
    nextPage.setAttribute("aria-disabled",String(page===lastPage));
    const pageLabel="Page "+(page+1)+" of "+(lastPage+1);
    if(position.textContent!==pageLabel)position.textContent=pageLabel;
    if(focus&&!document.activeElement?.dataset?.traceId) {
      const row=[...rows.querySelectorAll("button")].find(button=>button.dataset.traceId===focus);
      (row??(pager.hidden?filter:nextPage)).focus({preventScroll:true});
    }
    const label=total
      ? (query ? total+" matching "+(total===1?"trace":"traces") : total+" recent requests")
      : query ? lookupMessage||"No matching traces." : "No recorded requests yet.";
    if(message.textContent!==label)message.textContent=label;
  }

  function visibleTraces(anchor) {
    if(firstLoad&&!exact)return;
    const query=filter.value.trim().toLowerCase();
    const matches=snapshot.filter(row=>row.id.startsWith(query));
    if(exact&&exact.id===query&&!matches.some(row=>row.id===exact.id))matches.push(exact);
    const order=sort.value;
    if(order==="oldest"||order==="newest"){
      const sign=order==="oldest"?1:-1;
      matches.sort((a,b)=>sign*(Date.parse(a.started_at)-Date.parse(b.started_at)));
    }else{
      const sign=order==="shortest"?1:-1;
      matches.sort((a,b)=>{
        const x=Number.isFinite(a.duration_ms), y=Number.isFinite(b.duration_ms);
        if(x!==y)return x?-1:1;
        return x?sign*(a.duration_ms-b.duration_ms):0;
      });
    }
    if(anchor) {
      const index=matches.findIndex(trace=>trace.id===anchor);
      if(index!==-1)page=Math.floor(index/pageSize);
    }
    lastPage=Math.max(0,Math.ceil(matches.length/pageSize)-1);
    page=Math.min(page,lastPage);
    show(matches.slice(page*pageSize,(page+1)*pageSize),matches.length,query);
  }

  function search(){
    page=0;
    const query=filter.value.trim().toLowerCase(), version=++lookupVersion;
    clearTimeout(lookupTimer);exact=null;lookupMessage="";
    if(query&&!/^[a-f0-9]{1,32}$/.test(query)){
      lookupMessage="Use the hexadecimal Trace ID.";
    }else if(query.length===32&&!snapshot.some(row=>row.id===query)){
      lookupMessage="Looking up Trace ID…";
      lookupTimer=setTimeout(async()=>{
        try {
          const trace=await readTrace(query,signal);
          if(version!==lookupVersion||signal.aborted)return;
          exact=trace;lookupMessage="";
        }catch(error){
          if(version!==lookupVersion||signal.aborted)return;
          lookupMessage=error.message.endsWith("404")?"Trace ID not found.":"Unable to look up this Trace ID.";
        }
        visibleTraces();
      },250);
    }
    visibleTraces();
  }

  async function refresh(manual=false) {
    if(loading||signal.aborted)return;
    clearTimeout(timer);
    loading=true;
    reload.disabled=true;
    const label=reload.querySelector(".trace-refresh-label");
    const dismiss=manual?window.notify?.("Refreshing logs…","info",1600):undefined;
    if(manual) {
      reload.dataset.manualRefresh="";
      reload.setAttribute("aria-busy","true");
      label.textContent="Refreshing…";
    }
    try {
      const latest=await listTraces(signal);
      if(initialLoading)await initialLoading.wait();
      if(signal.aborted)return;
      const before=snapshot.find(x=>x.id===selected);
      snapshot=latest.slice(0,50).map(({id,method,route,status,duration_ms,started_at,steps_count})=>
        ({id,method,route,status,duration_ms,started_at,steps_count}));
      firstLoad=false;
      context.remember?.(snapshot);
      visibleTraces();
      const after=snapshot.find(x=>x.id===selected);
      if(selected&&!navigating&&after&&JSON.stringify(before)!==JSON.stringify(after))void open(selected);
    } catch {
      if(initialLoading)await initialLoading.wait();
      if(!signal.aborted) {
        message.textContent=firstLoad?"Unable to load operations.":"Unable to refresh operations.";
        if(manual) {
          dismiss?.();
          window.notify?.("Could not refresh logs.","error",2200);
        }
      }
    } finally {
      if(manual) {
        delete reload.dataset.manualRefresh;
        reload.removeAttribute("aria-busy");
        label.textContent="Refresh";
        if(signal.aborted)dismiss?.();
      }
      loading=false;reload.disabled=false;
      initialLoading?.finish();
      initialLoading=null;
      if(!signal.aborted)timer=setTimeout(refresh,5000);
    }
  }

  rows.addEventListener("click",event=>{
    const trigger=event.target.closest("[data-trace-id]");
    if(trigger)void navigate(trigger.dataset.traceId);
  });
  reload.addEventListener("click",()=>void refresh(true));
  filter.addEventListener("input",search);
  function movePage(offset) {
    const target=page+offset;
    if(target<0||target>lastPage)return;
    page=target;
    visibleTraces();
  }
  previousPage.addEventListener("click",()=>movePage(-1));
  nextPage.addEventListener("click",()=>movePage(1));
  signal.addEventListener("abort",()=>{
    cancelAnimationFrame(paint);
    clearTimeout(timer);
    clearTimeout(lookupTimer);
  },{once:true});
  if(!firstLoad)visibleTraces();
  // Draw cached rows immediately; reconcile only after the panel has entered.
  void Promise.resolve(context.whenEntered).then(()=>{
    if(signal.aborted)return;
    paint=requestAnimationFrame(()=>{paint=requestAnimationFrame(()=>void refresh());});
  });
}
