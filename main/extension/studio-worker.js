import {normalizeSiteOrigin, addSite, hasSite} from './site-registry.js';
import {sessionTarget,sessionFamilyAccess,hasSessionAccess,SessionError} from './sessions/session-site.js';
import {sessionState,sessionNeutralTab,saveCurrent,switchSession,deleteSavedSession} from './sessions/site-sessions.js';
import {focusStudioFrame,showStudioFrame} from './studio-frame-host.js';
import {modelRequest} from './models/model-controller.js';
import {modelName,readModels} from './models/model-store.js';

import {elementRequest,playgroundSend,stopElementFlash,stopOtherElementFlashes} from './elements/element-controller.js';
import {workflowRequest} from './workflows/workflow-controller.js';

import {captureOwner,stopStudioCapture,stopOtherStudioCaptures} from './shared/studio-capture.js';
import {runStudioPage} from './shared/studio-recording.js';
import {createPublicationLease} from './playground-lease.js';
import {observePlaygroundReadiness,reportPlaygroundJob} from './playground-diagnostics.js';

const deliverPlaygroundTrace=record=>globalThis.spoonTraceTransport?.queue(record);
const playgroundDiagnostic=(stage,reason)=>observePlaygroundReadiness(deliverPlaygroundTrace,stage,reason);


const playgroundConnection=()=>globalThis.spoonPlaygroundConnection?.();
const playgroundLease=createPublicationLease({
  connected:playgroundConnection,trace:playgroundDiagnostic,
  lock:(id,fn)=>locked(id,fn),check:checkPlayground,exchange:playgroundRequest,dispatch:dispatchPlayground
});
globalThis.spoonPlaygroundDisconnected=connection=>{
  const owner=playgroundLease.checkCurrent();
  if(owner?.connection===connection)playgroundLease.stop(owner);
};

// Read-only check of the original top document; never activate or focus its tab.
function playgroundDocument(origin){
  return self===top&&location.origin===origin&&!document.prerendering;
}
const publishedDocument=context=>
  runStudioPage(context,playgroundDocument,()=>[context.origin]).catch(()=>null);
async function playgroundRequest(owner,type,data){
  if(owner.connection!==playgroundConnection())return null;
  const result=await globalThis.spoonPlaygroundRequest(type,owner.publication,data);
  if(type==='playground-pull'||type==='playground-standby'){
    playgroundDiagnostic('transport',result?(type==='playground-standby'?'standby':'poll-acknowledged'):'poll-unacknowledged');
  }
  return result;
}
function unarmPlayground(id){
  const owner=playgroundLease.checkCurrent();
  return owner?.tabId===id&&playgroundLease.stop(owner);
}
async function checkPlayground(owner){
  const {tabId:id,origin,family,sessionId,modelId,modelRevision}=owner;
  const revoke=reason=>({revoke:true,reason});
  if(operations.has(id))return revoke('operation-busy');
  const tab=await chrome.tabs.get(id).catch(()=>null);
  if(!tab||tab.incognito||tab.status==='loading'||normalizeSiteOrigin(tab.url)!==origin)return revoke('origin-changed');
  if(tab.discarded)return revoke('binding-stale');
  if(tab.frozen)return {reason:'document-frozen'};
  const target=sessionTarget(origin,id,family);
  if(!await hasSessionAccess(target))return revoke('permission-revoked');
  const {active,profiles}=await sessionState(target);
  if(active!==sessionId||!profiles.some(profile=>profile.id===active))return revoke('session-changed');
  const model=(await readModels(origin)).find(item=>item.id===modelId);
  if(!model||JSON.stringify(model)!==modelRevision)return revoke('model-changed');
  if(captureOwner(id))return {reason:'operation-busy'};
  const document=await publishedDocument(owner);
  return document?.result===true&&document.documentId===owner.documentId
    ?{eligible:true}:revoke('binding-stale');
}
async function dispatchPlayground(owner,job){
  let result={state:'stale'};
  try{
    if((await checkPlayground(owner)).eligible&&playgroundLease.valid(owner))
      result=await playgroundSend(owner,job.prompt);
  }catch{/* No retry; Click may already have run. */}
  const {diagnostics,...outcome}=result;
  reportPlaygroundJob(deliverPlaygroundTrace,job.id,outcome.state,diagnostics);
  return outcome;
}

const key=id=>'spoon.overlay:'+id;
const read=async id=>(await chrome.storage.session.get(key(id)))[key(id)];
const write=(id,value)=>chrome.storage.session.set({[key(id)]:value});
const remove=id=>chrome.storage.session.remove(key(id));
const studio=chrome.runtime.getURL('studio.html');
const popup=chrome.runtime.getURL('popup.html');
const ownOrigin=chrome.runtime.getURL('').slice(0,-1);
const actions=new Set(['save','create','switch']);
const operations=new Set();
const failure=message=>{throw Error(message);};
const locked=(id,fn)=>navigator.locks.request(key(id),fn);
const permissionResumeKey='spoon.permission-resume';
let recentGrants=[];
async function verifiedNeutral(row,id,tab) {
  if (!row || !tab) return false;
  return sessionNeutralTab(sessionTarget(row.origin,id,row.family),id);
}
async function openSelectedStudio(id,origin,expectedId) {
  if (!await hasSite(origin) || !await hasSessionAccess(sessionTarget(origin,id))) {
    failure('Allow site access before opening Studio.');
  }
  const access=await familyAccess({origin},id);
  if (!access.granted) failure('Allow site-family access in the Spoon toolbar first.');
  const state=await sessionState(sessionTarget(origin,id,access.family));
  if (!state.active || state.active!==expectedId || !state.profiles.some(profile=>profile.id===state.active)) {
    failure('Choose a saved session before opening Studio.');
  }
  const current=await read(id);
  if (current?.origin===origin && !current.popupOnly && (!current.documentId || await boundFrame(id,current)) &&
      await focusExisting(id,current,true)) return null;
  await mountOverlay(id,{origin,family:access.family},true);
  return null;
}

async function openToolbar(windowId) {
  try {
    const existing=await chrome.runtime.getContexts({contextTypes:['POPUP'],windowIds:[windowId]});
    if (!existing.length) await chrome.action.openPopup({windowId});
    return true;
  } catch { return false; }
}

async function familyAccess(row,id,proposalOnly=false) {
  const access=await sessionFamilyAccess(sessionTarget(row.origin,id),proposalOnly);
  if (!access || typeof access.family!=='string') failure('Chrome could not verify the site family.');
  const host=new URL(row.origin).hostname;
  if (host!==access.family && !host.endsWith('.'+access.family)) failure('Chrome could not verify the site family.');
  // Never send opaque patterns obtained from the page or an arbitrary client.
  const origins=access.needed ? ['https','http'].map(s=>s+'://*.'+access.family+'/*') : [];
  if (access.needed && (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(access.family) ||
      !access.family.includes('.') || !origins.every(pattern=>access.grants.origins.includes(pattern)))) {
    failure('Chrome could not verify the site family.');
  }
  return {family:access.family,needed:access.needed===true,granted:access.granted===true,origins};
}

async function inject(id,row,focus) {
  const target=sessionTarget(row.origin);
  if (!await hasSessionAccess(target)) failure('Access to this site was not granted.');
  const url=studio+'#'+row.nonce;
  const [reply]=await chrome.scripting.executeScript({target:{tabId:id,frameIds:[0]},func:showStudioFrame,args:[url,row.origin,ownOrigin,focus]});
  if (!reply?.result) failure('The active tab changed before Studio could open.');
}

async function boundFrame(id,row) {
  if (!row.documentId) return false;
  const [existing]=await chrome.runtime.getContexts({documentIds:[row.documentId],tabIds:[id]});
  return !!existing;
}

async function focusExisting(id,row,takeFocus) {
  // A nonce is useful only for the existing bound document, not another frame
  // that happens to know the URL. Readiness may still be in-flight after mount.
  const [reply]=await chrome.scripting.executeScript({target:{tabId:id,frameIds:[0]},
    func:focusStudioFrame,args:[studio+'#'+row.nonce,row.origin,takeFocus]});
  return reply?.result === true;
}

async function mountOverlay(id,row,focus) {
  const next={...row,nonce:crypto.randomUUID(),documentId:null,paused:false};
  await write(id,next);
  try { await inject(id,next,focus); }
  catch (error) { await remove(id);throw error; }
}

async function currentTab(id) {
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if (tab?.id!==id || tab.incognito) failure('Open the selected site before continuing.');
  return tab;
}

function cleanIntent(message) {
  const {kind,id,name}=message;
  if (!actions.has(kind)) failure('Unknown Studio operation.');
  if (kind==='switch' && (typeof id!=='string' || !/^[a-f0-9-]{36}$/i.test(id))) failure('Invalid session selection.');
  if (kind!=='switch' && (typeof name!=='string' || !name.trim() || name.length>40)) failure('Invalid session name.');
  return {kind,id,name};
}

async function frameBinding(sender, message) {
  const id=sender.tab?.id;
  if (!Number.isInteger(id) || sender.frameId<=0 || !sender.documentId ||
      sender.origin!==ownOrigin || sender.url!==studio+'#'+message.nonce) failure('This Studio frame is not authorized.');
  const row=await read(id);
  if (!row || row.nonce!==message.nonce || (row.documentId && row.documentId!==sender.documentId)) failure('This Studio frame is not authorized.');
  const [ctx]=await chrome.runtime.getContexts({documentIds:[sender.documentId],tabIds:[id],frameIds:[sender.frameId]});
  if (!ctx || ctx.documentUrl!==sender.url) failure('This Studio frame is no longer active.');
  const top=normalizeSiteOrigin((await chrome.tabs.get(id)).url);
  if (top!==row.origin) failure('The site origin changed.');
  if (!row.documentId) { row.documentId=sender.documentId; await write(id,row); }
  return row;
}

async function frameRequest(message,sender) {
  const id=sender.tab?.id;
  if (!Number.isInteger(id)) failure('This Studio frame is not authorized.');
  return locked(id,async()=>{
    const row=await frameBinding(sender,message);
    if (message.action==='close') {
      await stopStudioCapture(id,row.nonce);
      await stopElementFlash(id,row.nonce);
      await remove(id);
      return true;
    }
    if(message.action==='studio:trace')return globalThis.spoonTraceTransport?.queue(message.trace)??false;
    const modelAction=typeof message.action==='string' && message.action.startsWith('models:');
    const elementAction=typeof message.action==='string' && message.action.startsWith('elements:');
    const workflowAction=typeof message.action==='string' && message.action.startsWith('workflow:');
    if (message.action!=='bind' && !modelAction && !elementAction && !workflowAction) failure('Unknown Studio request.');
    const bootstrap=sessionTarget(row.origin,id);
    if (!await hasSessionAccess(bootstrap)) {
      if(playgroundLease.checkCurrent()?.tabId===id)playgroundDiagnostic('binding','permission-revoked');
      unarmPlayground(id);failure('Access to this site was revoked.');
    }
    const access=await familyAccess(row,id);
    if (!access.granted) {
      if(playgroundLease.checkCurrent()?.tabId===id)playgroundDiagnostic('binding','permission-revoked');
      unarmPlayground(id);failure('Allow site access in the Spoon toolbar first.');
    }
    const {active,profiles}=await sessionState(sessionTarget(row.origin,id,access.family));
    if(modelAction || elementAction || workflowAction) {
      await currentTab(id);
      if(operations.has(id) || !profiles.some(profile=>profile.id===active)) {
        failure('Select an active saved session in the Spoon toolbar.');
      }
      const context={tabId:id,origin:row.origin,nonce:row.nonce,sessionId:active};
      const movesModel=['models:record','models:test'].includes(message.action);
      const usesElements=['elements:capture','elements:test','elements:pick','elements:lock','elements:parent','elements:child','elements:validate'].includes(message.action);
      const owner=captureOwner(id);
      if (movesModel && owner==='elements')failure('Stop element capture first.');
      if (usesElements && owner==='model')return {state:'failed',message:'Stop model observation first.',reason:'busy'};
      if((movesModel||usesElements) && owner==='workflow')failure('Stop Workflow first.');
      if(['workflow:record','workflow:test'].includes(message.action) && (owner==='model'||owner==='elements'))
        failure('Stop the other Studio recording before using Workflow.');
      if(message.action==='models:unpublish'){
        const published=playgroundLease.checkCurrent();
        if(published?.tabId!==id||published.modelId!==message.id)return {state:'unpublished',message:'This model is not serving requests.'};
        unarmPlayground(id);
        return {state:'unpublished',message:'This model no longer accepts requests.'};
      }
      if(message.action==='models:publish')return navigator.locks.request('spoon.playground.publication',async()=>{
        if(owner)failure('Stop the active Studio operation first.');
        const model=(await readModels(row.origin)).find(item=>item.id===message.id);
        if(!model || (model.mode!=='none' && !model.recipe))failure('Configure this model before publishing.');
        const {elements}=await elementRequest(context,{action:'elements:list'});
        if(elements?.length!==3 || !elements.every(element=>element.configured))failure('Capture Input, Send and Answer before publishing.');
        if(normalizeSiteOrigin((await currentTab(id)).url)!==row.origin)failure('The site origin changed.');
        const tabDocument=await publishedDocument(context);
        const connection=playgroundConnection();
        if(!connection)failure('Connect this device to Spoon first.');
        if(tabDocument?.result!==true)failure('The original site tab is not available.');
        playgroundLease.stop();
        const publication=await globalThis.spoonPublishModel(row.origin,modelName(model.name));
        const serving={tabId:id,origin:row.origin,family:access.family,sessionId:active,modelId:model.id,
          modelRevision:JSON.stringify(model),documentId:tabDocument.documentId,publication,connection};
        const verified=await checkPlayground(serving);
        if(verified.revoke||playgroundConnection()!==connection)failure('The published site changed. Publish again.');
        playgroundDiagnostic('publication','publication-acknowledged');
        playgroundLease.arm(serving);
        return {state:'published',message:'Model published. You can close Studio and keep the site tab open.'};
      });
      if(workflowAction)return workflowRequest(context,message);
      return elementAction?elementRequest(context,message):modelRequest(context,message);
    }
    return {origin:row.origin,sessionName:profiles.find(profile=>profile.id===active)?.name??null};
  });
}

async function popupRequest(message) {
  const id=message.tabId;
  if (!Number.isInteger(id)) failure('No eligible website.');
  const row=await locked(id,async()=>{
    const tab=await currentTab(id);
    const top=normalizeSiteOrigin(tab.url);
    let prior=await read(id);
    const popupSessionAction=['accounts','switch-direct','add-session','delete-session','family','arm-permission','cancel-permission'].includes(message.action);
    if (popupSessionAction && top && prior?.origin!==top && await hasSite(top)) {
      // The toolbar is trusted independently of the on-page Studio. This
      // state does not create or authorize an iframe.
      prior={origin:top,nonce:crypto.randomUUID(),popupOnly:true};
    }
    if (message.action==='register' || message.action==='open') {
      if (operations.has(id)) failure('A session operation is in progress.');
      if (!top || top!==message.origin) failure('The selected site changed.');
      if (message.action==='register') {
        // Registering the current origin never grants access or mounts Studio.
        await addSite(top);
        return null;
      }
      return openSelectedStudio(id,top,message.id);
    }
    const paused=top!==prior?.origin && await verifiedNeutral(prior,id,tab);
    if (!prior || (top!==prior.origin && !paused)) return null;
    const bootstrap=sessionTarget(prior.origin,id);
    if (!paused && ['arm-permission','cancel-permission'].includes(message.action)) {
      if (message.origin!==top || typeof message.requestId!=='string') return null;
      if (message.action==='cancel-permission') {
        await navigator.locks.request(permissionResumeKey,async()=>{
          const row=(await chrome.storage.session.get(permissionResumeKey))[permissionResumeKey];
          if (row?.requestId===message.requestId && row.tabId===id && row.origin===top) {
            await chrome.storage.session.remove(permissionResumeKey);
          }
        });
        return true;
      }
      const started=message.started;
      const now=Date.now();
      if (!Number.isFinite(started) || started>now || now-started>10_000 ||
          !['site','family'].includes(message.scope)) return null;
      const scope=message.scope==='family' ? await familyAccess(prior,id,true) : null;
      if (message.scope==='family' && !scope?.needed) return null;
      const origins=scope?.origins ?? bootstrap.grants.origins;
      const resume={requestId:message.requestId,tabId:id,windowId:tab.windowId,origin:top,origins,started,until:now+60_000};
      await navigator.locks.request(permissionResumeKey,()=>chrome.storage.session.set({[permissionResumeKey]:resume}));
      for (const grant of recentGrants) void resumeToolbarPermission(grant).catch(()=>{});
      return true;
    }
    if (!await hasSessionAccess(bootstrap)) {
      if (message.action==='accounts' && !paused) return {needsAccess:true};
      if (message.action==='family' && !paused) {
        if (!chrome.cookies?.getPartitionKey) return null;
        const proposal=await familyAccess(prior,id,true).catch(()=>null);
        return proposal?.needed && !proposal.granted ? {...proposal,origin:prior.origin} : null;
      }
      failure('Access to this site was revoked.');
    }
    if (message.action==='recovery' && !paused) return null;
    if (message.action==='family' && paused) return null;
    const access=paused ? {family:prior.family,granted:await hasSessionAccess(sessionTarget(prior.origin,id,prior.family))} :
      await familyAccess(prior,id);
    if (message.action==='family') {
      return access.needed && !access.granted ? {...access,origin:prior.origin} : null;
    }
    if (message.action==='accounts' && !access.granted) return null;
    if (!access.granted) failure('Allow site-family access in the Spoon toolbar first.');
    const target=sessionTarget(prior.origin,id,access.family);
    if (message.action==='recovery') return {origin:prior.origin,state:await sessionState(target),message:prior.result};
    if (['accounts','switch-direct','add-session','delete-session'].includes(message.action)) {
      if (paused || top!==prior.origin) return null;
      const state=await sessionState(target);
      if (message.action==='accounts') return {state,selectedId:state.active??null};
      if (operations.has(id)) failure('A session operation is in progress.');
      let intent;
      if (message.action==='add-session') {
        const first=state.profiles.length===0;
        if (!first && message.confirmed!==true) failure('Confirm adding and switching to a clean session.');
        intent=cleanIntent({kind:first?'save':'create',name:message.name});
      } else {
        const id=cleanIntent({kind:'switch',id:message.id}).id;
        if (!state.profiles.some(profile=>profile.id===id)) failure('The selected session is unavailable.');
        if (message.action==='delete-session') {
          if (message.confirmed!==true) failure('Confirm removing this saved session.');
          intent={kind:'delete',id};
        } else {
          if (state.active===id) failure('That session is already selected.');
          intent={kind:'switch',id};
        }
      }
      prior.family=access.family;
      await write(id,prior);
      await stopStudioCapture(id);
      await stopElementFlash(id);
      unarmPlayground(id);
      operations.add(id);
      return {row:prior,intent};
    }
    if (message.action==='retry') {
      if (!paused || operations.has(id)) failure('No incomplete switch is waiting.');
      const intent=cleanIntent({...message,kind:'switch'});
      await stopStudioCapture(id);
      await stopElementFlash(id);
      unarmPlayground(id);
      operations.add(id);
      return {row:prior,intent};
    }
    return null;
  });
  if (!row?.intent) return row;
  const target=sessionTarget(row.row.origin,id,row.row.family);
  const intent=row.intent;
  let result,error;
  try {
    if (intent.kind==='save') result=await saveCurrent(target,intent.name,{tabId:id});
    if (intent.kind==='delete') result=await deleteSavedSession(target,intent.id);
    if (intent.kind==='create') result=await switchSession(target,null,intent.name,{tabId:id});
    if (intent.kind==='switch') result=await switchSession(target,intent.id,undefined,{tabId:id});
  } catch (caught) {
    error=caught instanceof SessionError?caught.message:'Could not complete the session action.';
  } finally {
    try { await locked(id,async()=>{
      const next=await read(id);
      if (!next || next.nonce!==row.row.nonce) return;
      const tab=await chrome.tabs.get(id).catch(()=>null);
      next.paused=await verifiedNeutral(next,id,tab);
      next.result=error||result?.message||null;
      await write(id,next);
    }); } finally { operations.delete(id); }
    const tab=await chrome.tabs.get(id).catch(()=>null);
    if(tab?.status==='complete') void refreshOverlay(id,{},tab).catch(()=>{});
  }
  if (error) failure(error);
  return result;
}

chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (message?.type!=='spoon-studio' || sender.id!==chrome.runtime.id) return;
  const task=(async()=>{
    if (sender.url!==popup || sender.origin!==ownOrigin || sender.tab) return frameRequest(message,sender);
    // Chromium omits sender.documentId for some real action popups. Require
    // a live Chrome POPUP context in addition to the exact sender URL/origin
    // and no sender tab; an extension tab or an embedded frame cannot pass.
    const filter={contextTypes:['POPUP'],documentUrls:[popup]};
    if (sender.documentId) filter.documentIds=[sender.documentId];
    const contexts=await chrome.runtime.getContexts(filter);
    if (!contexts.some(context=>!context.incognito && context.documentOrigin===ownOrigin)) {
      failure('Open the Spoon toolbar to continue.');
    }
    return popupRequest(message);
  })();
  task.then(value=>respond({ok:true,value}),error=>respond({ok:false,error:error instanceof Error?error.message:'Studio is unavailable.'}));
  return true;
});

async function resumeToolbarPermission(added) {
  const match=await navigator.locks.request(permissionResumeKey,async()=>{
    const row=(await chrome.storage.session.get(permissionResumeKey))[permissionResumeKey];
    if (!row) return null;
    if (row.until<Date.now()) {
      await chrome.storage.session.remove(permissionResumeKey);
      return null;
    }
    if (added.at<row.started || !added.origins?.some(value=>row.origins.includes(value)) ||
        !await chrome.permissions.contains({origins:row.origins,permissions:['cookies','scripting']})) return null;
    await chrome.storage.session.remove(permissionResumeKey);
    return row;
  });
  if (!match) return;
  await new Promise(resolve=>setTimeout(resolve,300));
  const window=await chrome.windows.get(match.windowId).catch(()=>null);
  const [tab]=window?.focused ? await chrome.tabs.query({active:true,windowId:match.windowId}) : [];
  if (tab?.id===match.tabId && !tab.incognito && normalizeSiteOrigin(tab.url)===match.origin) {
    await openToolbar(match.windowId);
  }
}

chrome.permissions.onRemoved.addListener(()=>{
  const owner=playgroundLease.checkCurrent();
  if(owner)void hasSessionAccess(sessionTarget(owner.origin,owner.tabId,owner.family))
    .then(allowed=>{if(!allowed)playgroundLease.stop(owner);}).catch(()=>playgroundLease.stop(owner));
});

chrome.permissions.onAdded.addListener(added=>{
  const grant={origins:added.origins,at:Date.now()};
  recentGrants=[...recentGrants.filter(value=>grant.at-value.at<10_000),grant].slice(-8);
  void resumeToolbarPermission(grant).catch(()=>{});
  void (async()=>{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if (!Number.isInteger(tab?.id)) return;
    // Chrome can discard an embedded extension document as its host grants
    // change. Reconcile the original selected tab after the browser event.
    await new Promise(resolve=>setTimeout(resolve,200));
    const current=await chrome.tabs.get(tab.id).catch(()=>null);
    if (current) await refreshOverlay(tab.id,{},current);
  })().catch(()=>{});
});
chrome.tabs.onRemoved.addListener(id=>{unarmPlayground(id); void stopStudioCapture(id); void stopElementFlash(id); void remove(id); });
chrome.tabs.onActivated.addListener(({tabId})=>{ void stopOtherStudioCaptures(tabId); void stopOtherElementFlashes(tabId); });
chrome.windows.onFocusChanged.addListener(windowId=>{
  void (async()=>{
    const [tab]=windowId===chrome.windows.WINDOW_ID_NONE?[]:await chrome.tabs.query({active:true,windowId});
    await stopOtherStudioCaptures(tab?.id);
    await stopOtherElementFlashes(tab?.id);
  })().catch(()=>{});
});

function refreshOverlay(id,changed,tab) {
  return locked(id,async()=>{
    const row=await read(id);
    if (!row || operations.has(id)) return;
    if ((changed.url || changed.status==='complete') && normalizeSiteOrigin(tab.url)!==row.origin) {
      if (await verifiedNeutral(row,id,tab)) return;
      await remove(id);
      return;
    }
    if (row.popupOnly || tab.status!=='complete' || normalizeSiteOrigin(tab.url)!==row.origin) return;
    if (await boundFrame(id,row) || (!row.documentId && await focusExisting(id,row,false))) return;
    await mountOverlay(id,row,false);
  });
}
chrome.tabs.onUpdated.addListener((id,changed,tab)=>{
  if (changed.url || changed.status==='loading'){
    if(changed.status==='loading'||changed.url)unarmPlayground(id);
    void stopStudioCapture(id);void stopElementFlash(id);
  }
  if (changed.url || changed.status==='complete') void refreshOverlay(id,changed,tab).catch(()=>{});
});
