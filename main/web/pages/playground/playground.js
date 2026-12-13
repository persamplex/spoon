import {get,post,readJSON} from "/shared/app/api.js";
import {listDevices} from "/pages/home/devices/device-api.js";
import {createOptionPicker} from "/shared/components/option-picker/option-picker.js";
import {trackPlaygroundViewport} from "./playground-viewport.js";
import {chatMemory as memory,terminalStates,validId} from "/shared/app/playground-memory.js";

const messages={
  waiting:"Waiting for the published site tab…",
  running:"Processing your message…",
  answered:"",
  blocked:"Spoon could not complete the action on the site. See the trace for details.",
  stale:"The original site tab or its publication changed.",
  unsupported:"Spoon could not verify the saved chat elements. Check Input, Send and Answer in Studio.",
  "draft-present":"This extension version stopped because the message box already had a draft. Nothing was sent.",
  "draft-unsupported":"The message box contains a draft Spoon cannot safely replace. Nothing was sent.",
  "input-mismatch":"The site did not keep the exact message in the input. Nothing was sent.",
  "send-disabled":"The Send button stayed disabled after the message was entered. Nothing was sent.",
  "rejected":"The request was not queued. Check that the published model is available and the device is not busy.",
  "send-unconfirmed":"Spoon could not confirm delivery. Check the site conversation before sending again.",
  "answer-timeout":"No fresh reply arrived in time.",
  "sent-no-reply":"Message sent. No fresh reply arrived in time. Check the site before sending again.",
  "sent-but-reply-unavailable":"Message sent, but Spoon could not read its reply. Check the site before sending again.",
  cancelled:"Cancelled before sending.",
  expired:"The request expired. Check Studio before retrying.",
  disconnected:"Device disconnected. Check the conversation before retrying.",
  unconfirmed:"The request status is unavailable. Check the site before sending again."
};

function modelOptions(data){
  const rows=Array.isArray(data)?data.filter(item=>item.playground_ready===true&&item.online===true&&
    item.published_model?.name&&item.published_model?.origin):[];
  return rows.map(({id,name:device,published_model:{origin,name}})=>{
    const matches=rows.filter(row=>row.published_model.name===name);
    const sameDevice=matches.filter(row=>row.name===device);
    const label=name+(matches.length>1?" · "+device:"")+(sameDevice.length>1?" · "+origin:"");
    return {key:JSON.stringify([id,origin,name]),label};
  });
}
function message(role,text,state,traceId){
  const row=document.createElement("li"),label=document.createElement("p"),body=document.createElement("p");
  row.className="playground-message";
  row.dataset.role=role;
  if(state)row.dataset.state=state;
  label.className="playground-message-label";
  body.className="playground-message-body";
  label.textContent=role==="user"?"You":state?"Status":"Model";
  body.textContent=text;
  body.dir="auto";
  row.append(label,body);
  if(state&&validId(traceId)){
    const trace=document.createElement("p"), code=document.createElement("code");
    trace.className="playground-turn-trace";
    code.textContent=traceId;
    code.dir="ltr";
    trace.append("Trace ID: ",code);
    row.append(trace);
  }
  return row;
}

export function mount(root,{signal}){
  const element=root.querySelector(".spoon-playground");
  trackPlaygroundViewport(element,signal);
  const form=element.querySelector("form");
  const prompt=form.elements.prompt,submit=form.querySelector('button[type="submit"]');
  const status=element.querySelector("[data-status]"),trace=element.querySelector("[data-trace]");
  const thread=element.querySelector("[data-thread]"),empty=element.querySelector("[data-empty]");
  const reset=element.querySelector("[data-reset]");
  let optionSignature,deviceTimer,resultTimer,selected="",ready=new Set();
  const model=createOptionPicker({label:"Model",choices:[],placeholder:"Loading models…",showCaption:false,matchTriggerWidth:true,signal,onChange(value){
    if(memory.active())return;
    selected=value;
    status.textContent="";
    renderThread();
    renderControls();
  }});
  form.querySelector(".playground-model-picker").append(model.element);
  const live=()=>element.isConnected&&!signal?.aborted;
  function renderControls(){
    const busy=Boolean(memory.active());
    submit.disabled=busy||!ready.has(selected)||!prompt.value.trim();
    reset.disabled=busy||!memory.read(selected).length;
    model.setDisabled(busy||ready.size===0);
    form.setAttribute("aria-busy", String(busy));
  }
  function renderThread(){
    const turns=memory.read(selected),rows=[];
    for(const turn of turns){
      rows.push(message("user",turn.prompt));
      if(turn.state==="answered")rows.push(message("assistant",turn.answer));
      else if(turn.state!=="pending")rows.push(message("assistant",messages[turn.state]??messages.unconfirmed,turn.state,turn.trace));
    }
    empty.hidden=rows.length>0;
    thread.replaceChildren(...rows);
    if(rows.length)thread.parentElement.scrollTop=thread.parentElement.scrollHeight;
    const last=turns.at(-1);
    const id=last?.state==="answered"&&validId(last.trace)?last.trace:"";
    trace.hidden=!id;
    trace.querySelector("code").textContent=id??"";
  }
  function showOptions(choices,placeholder){
    ready=new Set(choices.map(({key})=>key));
    const signature=JSON.stringify([choices,placeholder,ready.has(selected)?"":selected]);
    if(signature===optionSignature)return;
    optionSignature=signature;
    const previous=selected;
    const pinned=selected&&!ready.has(selected);
    if(!selected&&choices.length===1)selected=choices[0].key;
    model.setOptions(choices.map(({key,label})=>({label,value:key})),{
      value:selected,placeholder:pinned?JSON.parse(selected)[2]+" · unavailable":placeholder
    });
    if(selected!==previous)renderThread();
  }
  async function refresh(){
    if(!live())return;
    try{
      const data=await listDevices(signal);
      if(!live())return;
      const choices=modelOptions(data);
      showOptions(choices,choices.length?"Choose a model":"No model ready in Studio");
    }catch{
      if(!live())return;
      showOptions([],"Could not load models");
    }finally{
      if(live()){
        renderControls();
        deviceTimer=setTimeout(()=>void refresh(),5000);
      }
    }
  }
  function finish(state,answer,traceId){
    memory.finish(state,answer,traceId);
    if(!live())return;
    status.textContent="";
    renderThread();
    renderControls();
  }
  async function poll(){
    if(!live())return;
    const job=memory.active();
    if(!job)return;
    if(!job.id||Date.now()>job.deadline){finish("unconfirmed");return;}
    try{
      const result=await readJSON(await get("/api/playground/"+encodeURIComponent(job.id),{signal}));
      if(!live()||memory.active()!==job)return;
      if(result.state==="waiting"||result.state==="running"){
        status.textContent=messages[result.state];
        resultTimer=setTimeout(()=>void poll(),1200);
        return;
      }
      const state=terminalStates.includes(result.state)&&
        (result.state!=="answered"||typeof result.answer==="string")?result.state:"unconfirmed";
      finish(state,result.answer,result.trace_id);
    }catch{
      if(live()&&memory.active()===job)finish("unconfirmed");
    }
  }

  reset.addEventListener("click",event=>{
    if(!event.isTrusted||!selected||!memory.reset(selected))return;
    status.textContent="Panel chat cleared. Start a new chat on the site to clear its context.";
    renderThread();
    renderControls();
  },{signal});
  prompt.addEventListener("input",renderControls,{signal});
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(!event.isTrusted||!ready.has(selected)||!prompt.value.trim())return;
    const [device,origin,name]=JSON.parse(selected);
    const sent=prompt.value;
    if(!memory.begin(selected,sent,Date.now()+165000))return;
    const job=memory.active();
    prompt.value="";
    renderControls();
    renderThread();
    status.textContent="Sending…";
    try{
      const reply=await post("/api/playground",{device,model:{origin,name},prompt:sent});
      if(memory.active()!==job)return;
      if(!reply.redirected&&[400,409].includes(reply.status)){finish("rejected");return;}
      const data=await reply.json();
      if(memory.active()!==job)return;
      if(reply.status!==201||!validId(data.id))throw Error();
      memory.track(data.id);
      if(!live())return;
      status.textContent=messages.waiting;
      void poll();
    }catch{
      if(memory.active()===job)finish("unconfirmed");
    }
  },{signal});
  signal?.addEventListener("abort",()=>{clearTimeout(deviceTimer);clearTimeout(resultTimer);},{once:true});
  if(memory.active()){
    selected=memory.active().key;
    if(memory.active().id)void poll();
    else {
      status.textContent="Checking the last request…";
      // A detached mount's POST may still return. Never submit the request again.
      const wait=()=>{
        if(!live())return;
        if(!memory.active()){status.textContent="";renderThread();renderControls();return;}
        if(memory.active().id){void poll();return;}
        if(Date.now()>memory.active().deadline){finish("unconfirmed");return;}
        resultTimer=setTimeout(wait,500);
      };
      wait();
    }
  }
  renderThread();
  renderControls();
  void refresh();
}
