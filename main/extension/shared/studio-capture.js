const lifetime=45_000;
const captures=new Map();
const live=job=>!!job && !job.done && job.until>Date.now();

export const captureOwner=tabId=>{
  const job=captures.get(tabId);
  return live(job)?job.owner:null;
};

export async function activeCaptureTab(tabId,origin) {
  try {
    const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
    return tab?.id===tabId && !tab.incognito && new URL(tab.url).origin===origin &&
      (await chrome.windows.get(tab.windowId)).focused===true;
  } catch { return false; }
}

export async function stopStudioCapture(tabId,nonce) {
  const job=captures.get(tabId);
  if(!job || (nonce && job.nonce!==nonce))return;
  captures.delete(tabId);
  if(!job.done)await job.cancel(job).catch(()=>{});
}

export function stopOtherStudioCaptures(activeTab) {
  return Promise.all([...captures.keys()].filter(id=>id!==activeTab).map(id=>stopStudioCapture(id)));
}

export function captureAdapter(owner,cancel) {
  const get=tabId=>{
    const job=captures.get(tabId);
    return job?.owner===owner?job:undefined;
  };
  const owns=(job,ctx)=>job?.nonce===ctx.nonce && job.origin===ctx.origin && job.sessionId===ctx.sessionId;
  const current=job=>!!job && get(job.tabId)===job;
  const clear=job=>current(job) && captures.delete(job.tabId);
  const stop=(tabId,nonce)=>get(tabId)?stopStudioCapture(tabId,nonce):Promise.resolve();

  // An owner reserves its tab before injection, not after. All page adapters
  // consume the same lifecycle and keep only their domain-specific evidence.
  async function start(context,data,launch,retain) {
    const {tabId,origin,nonce,sessionId}=context;
    const previous=captures.get(tabId);
    if(live(previous))return {};
    if(previous)await stopStudioCapture(tabId);
    if(captures.has(tabId) || !await activeCaptureTab(tabId,origin) || captures.has(tabId))return {};
    const job={...data,owner,cancel,tabId,origin,nonce,sessionId,token:crypto.randomUUID(),until:Date.now()+lifetime};
    captures.set(tabId,job);
    const response=await launch(job).catch(()=>null);
    if(response?.documentId)job.documentId=response.documentId;
    if(!current(job) || !job.documentId || !await activeCaptureTab(tabId,origin) || !current(job)){
      clear(job);
      await cancel(job).catch(()=>{});
      return {};
    }
    if(!retain(response)){
      clear(job);
      await cancel(job).catch(()=>{});
      return {response};
    }
    return {job,response};
  }
  return {get,owns,current,clear,stop,start,live};
}
