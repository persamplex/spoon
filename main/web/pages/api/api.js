import {get, post, remove} from "/shared/app/api.js";

const endpoint="/api/openai/keys";

async function payload(response, fallback) {
  const data=await response.json().catch(()=>({}));
  if(!response.ok||response.redirected) throw Error(data.error?.message||fallback);
  return data;
}

export function mount(panel,{signal}) {
  const select=key=>panel.querySelector("[data-api-"+key+"]");
  const rows=select("keys"), empty=select("empty"), status=select("status");
  const form=select("form"), keyName=form.elements.namedItem("label");
  const secret=select("secret"), token=select("token"), retry=select("retry"), keyError=select("key-error");
  const dialog=panel.querySelector(".api-revoke");
  const confirm=select("revoke-confirm");
  let keys=[], revoking=null, saving=false, loadingKeys=false, keysLoaded=false;
  const base=location.origin+"/v1";
  select("base").textContent=base;
  select("base").title=base;
  function example() {
    select("example").textContent=[
      "curl "+base+"/chat/completions",
      '  -H "Authorization: Bearer $SPOON_API_KEY"',
      '  -H "Content-Type: application/json"',
      "  -d '"+JSON.stringify({model:"<MODEL_ID>",messages:[{role:"user",content:"Hello"}]})+"'"
    ].join(" "+String.fromCharCode(92)+"\n");
  }
  example();
  function clearSecret() {
    token.textContent="";
    secret.hidden=true;
  }
  function feedback(text) { if(!signal.aborted)status.textContent=text; }
  function notifySuccess(message) {
    feedback("");
    window.notify?.(message,"success",2800);
  }
  function render() {
    const children=keys.map(key=>{
      const li=document.createElement("li"), group=document.createElement("div");
      const title=document.createElement("strong"), info=document.createElement("small");
      li.className="api-row";group.className="api-row-main";info.className="api-secondary";
      title.textContent=key.label;
      info.textContent=key.prefix+"… · "+new Date(key.created_at*1000).toLocaleDateString();
      const action=document.createElement("spoon-button");
      action.setAttribute("variant","panel");
      action.dataset.apiRevoke=key.id;
      action.textContent="Revoke";
      group.append(title,info);li.append(group,action);
      return li;
    });
    rows.replaceChildren(...children);
    empty.hidden=!keysLoaded||!keyError.hidden||keys.length>0;
  }
  async function load() {
    if(loadingKeys)return;
    const retryButton=retry.querySelector("button");
    loadingKeys=true;
    if(retryButton)retryButton.disabled=true;
    try {
      const data=await payload(await get(endpoint,{signal}),"Could not load API keys.");
      if(signal.aborted)return;
      keys=data.keys;
      keysLoaded=true;
      keyError.hidden=true;
      render();
    } catch(error) {
      if(signal.aborted)return;
      keyError.hidden=false;
      empty.hidden=true;
    } finally {
      loadingKeys=false;
      if(retryButton)retryButton.disabled=false;
    }
  }
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(saving||signal.aborted)return;
    saving=true;
    const label=keyName.value.trim();
    const submit=form.querySelector("button");
    submit.disabled=true;
    try {
      const data=await payload(await post(endpoint,{label}),"Could not create the key.");
      if(signal.aborted)return;
      token.textContent=data.key;
      secret.hidden=false;
      keyName.value="";
      keys=[data.metadata,...keys];
      render();
      notifySuccess("API key created.");
    } catch(error) { feedback(error.message); }
    finally { saving=false;submit.disabled=false; }
  },{signal});
  async function copyText(value,message) {
    if(!value)return;
    try {
      await navigator.clipboard.writeText(value);
      feedback(message);
    } catch { feedback("Clipboard unavailable. Select and copy the value instead."); }
  }
  select("copy").addEventListener("click",()=>void copyText(token.textContent,"Key copied."),{signal});
  select("copy-base").addEventListener("click",()=>void copyText(base,"Base URL copied."),{signal});
  select("dismiss").addEventListener("click",clearSecret,{signal});
  retry.addEventListener("click",()=>void load(),{signal});
  rows.addEventListener("click",event=>{
    const action=event.target.closest("[data-api-revoke]");
    revoking=keys.find(key=>key.id===action?.dataset.apiRevoke);
    if(!revoking)return;
    select("revoke-name").textContent=revoking.label;
    select("revoke-status").textContent="";
    dialog.showModal();
  },{signal});
  select("cancel").addEventListener("click",()=>dialog.close(),{signal});
  confirm.addEventListener("click",async()=>{
    const confirmButton=confirm.querySelector("button");
    if(!revoking||confirmButton.disabled)return;
    const {id,prefix}=revoking;
    select("revoke-status").textContent="";
    confirmButton.disabled=true;
    try {
      await payload(await remove(endpoint+"/"+id,{signal}),"Could not revoke the key.");
      if(signal.aborted)return;
      if(token.textContent.startsWith(prefix))clearSecret();
      keys=keys.filter(key=>key.id!==id);
      render();
      if(dialog.open)dialog.close();
      notifySuccess("Key revoked.");
    } catch(error) {
      if(!signal.aborted)select("revoke-status").textContent=error.message;
    } finally { confirmButton.disabled=false; }
  },{signal});
  signal.addEventListener("abort",clearSecret,{once:true});
  void load();
}
