import {normalizeSiteOrigin,hasSite} from './site-registry.js';
import {enableCookieScope,requestStudioAccess,studioRequest} from './studio-navigation.js';

const site=document.querySelector('#site-origin');
const status=document.querySelector('#site-status');
const action=document.querySelector('#studio-action');
const familyPrompt=document.querySelector('#studio-family');
const allowFamily=document.querySelector('#studio-family-allow');
const laterFamily=document.querySelector('#studio-family-later');
const popup=document.querySelector('.popup');
const sessions=document.querySelector('#studio-sessions');
const list=document.querySelector('#studio-session-list');
const add=document.querySelector('#studio-add');
const form=document.querySelector('#studio-add-form');
const nameInput=document.querySelector('#studio-session-name');
const deleteConfirm=document.querySelector('#studio-delete-confirm');

function showFamily(offer) {
  familyPrompt.hidden=false;
  action.hidden=true;
  site.textContent=offer.origin;
  status.textContent='';
  const label=document.querySelector('#studio-family-text');
  label.textContent='To manage login cookies for this site, allow only '+offer.family+' and its subdomains.';
  laterFamily.onclick=event=>{
    if (!event.isTrusted) return;
    familyPrompt.hidden=true;
    status.textContent='Site-group access was not granted; sessions unchanged.';
  };
  allowFamily.onclick=async event=>{
    if (!event.isTrusted) return;
    allowFamily.disabled=true;
    try {
      const granted=await requestAccess('family',offer.origins);
      familyPrompt.hidden=granted;
      status.textContent=granted?'Access granted. Choose a session.':'Access was not granted; sessions unchanged.';
      if (granted) await refresh();
    } catch { status.textContent='Chrome could not grant this site-group access.'; }
    finally { allowFamily.disabled=false; }
  };
}

let tabId,origin,actionMode,selectedId=null,profileCount=0,deleteId=null,busy=false,scopeFallback=false;
const request=(type,data={})=>studioRequest(type,{tabId,...data});
async function requestAccess(scope,origins) {
  const requestId=crypto.randomUUID();
  const data={origin,scope,requestId,started:Date.now()};
  // The actual Chrome permission request must stay in the current gesture.
  const arm=request('arm-permission',data).catch(()=>{});
  let granted=false;
  try {
    granted=await requestStudioAccess(origin,origins);
    return granted;
  } finally {
    if (!granted) void arm.then(()=>request('cancel-permission',data)).catch(()=>{});
  }
}

async function refresh() {
  sessions.hidden=true;
  list.replaceChildren();
  form.hidden=deleteConfirm.hidden=true;
  add.setAttribute('aria-expanded','false');
  selectedId=deleteId=null;
  action.disabled=false;
  familyPrompt.hidden=true;
  action.hidden=true;
  actionMode=null;
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  tabId=tab?.id;
  origin=normalizeSiteOrigin(tab?.url);
  if (await renderRecovery()) return;
  if (origin && Number.isInteger(tabId)) {
    const offer=await request('family');
    if (offer) {showFamily(offer);return;}
  }
  if (!origin) {
    site.textContent='No eligible website';
    status.textContent='Open an HTTP(S) tab and click Spoon in the toolbar.';
    return;
  }
  site.textContent=origin;
  const saved=await hasSite(origin);
  status.textContent='';
  const accounts=saved ? await request('accounts') : null;
  if (accounts?.needsAccess) {
    const prepare=!scopeFallback && !chrome.cookies;
    actionMode=prepare?'prepare-access':'allow';
    action.textContent=prepare?'Enable site access':'Allow site access';
    if (prepare) status.textContent='Enable Chrome’s cookie API to check the site group. No website access is granted yet.';
    action.hidden=false;
    return;
  }
  if (!saved) {
    actionMode='register';
    action.textContent='Add site';
    if (!chrome.cookies) status.textContent='Adding enables Chrome’s cookie API to check the site group. No website access is granted yet.';
    action.hidden=false;
    return;
  }
  renderAccounts(accounts,'switch-direct');
}

async function renderRecovery() {
  if (!Number.isInteger(tabId)) return false;
  const item=await request('recovery').catch(()=>null);
  if (!item) return false;
  origin=item.origin;
  site.textContent=origin;
  status.textContent=item.message || 'Choose a saved session.';
  renderAccounts(item,'retry');
  return true;
}

function renderAccounts(accounts,switchAction) {
  const state=accounts?.state;
  if (!state || !Array.isArray(state.profiles)) {
    status.textContent='Saved sessions are unavailable.';
    return;
  }
  const candidate=Object.hasOwn(accounts,'selectedId') ? accounts.selectedId : state.active;
  selectedId=state.profiles.find(profile=>profile.id===candidate)?.id ?? null;
  profileCount=state.profiles.length;
  sessions.hidden=false;
  add.hidden=switchAction==='retry' || (profileCount>0 && !selectedId);
  document.querySelector('#studio-sessions-empty').hidden=profileCount>0;
  actionMode='open';
  action.textContent='Open Studio';
  action.disabled=!selectedId || busy;
  action.hidden=false;
  list.replaceChildren(...state.profiles.map(profile=>{
    const row=document.createElement('li');
    const identity=document.createElement('div');
    identity.className='session-identity';
    const controls=document.createElement('div');
    controls.className='session-actions';
    const name=document.createElement('strong');
    name.textContent=profile.name;
    identity.append(name);
    if (profile.id===selectedId) {
      const current=document.createElement('span');
      current.className='session-selected';
      current.textContent='Selected';
      current.title='Selected in Spoon, not a sign-in check';
      identity.append(current);
    } else {
      controls.append(makeButton('Switch','Switch to '+profile.name,event=>{
        if (!event.isTrusted) return;
        void applyChange(switchAction,{id:profile.id});
      }));
    }
    const remove=makeButton('Delete','Delete '+profile.name,event=>{
      if (!event.isTrusted || busy) return;
      closeAdd();
      deleteId=profile.id;
      document.querySelector('#studio-delete-label').textContent='Delete “'+profile.name+'” from Spoon?';
      deleteConfirm.hidden=false;
      document.querySelector('#studio-cancel-delete').focus();
    });
    if (switchAction!=='retry') {
      remove.className='session-delete';
      controls.append(remove);
    }
    row.append(identity,controls);
    return row;
  }));
}

function makeButton(label,accessibleName,handle) {
  const button=document.createElement('button');
  button.type='button';
  button.textContent=label;
  button.setAttribute('aria-label',accessibleName);
  button.addEventListener('click',handle);
  return button;
}

function setBusy(value) {
  busy=value;
  popup.setAttribute('aria-busy',String(value));
  for (const control of sessions.querySelectorAll('button,input')) control.disabled=value;
  action.disabled=value || (actionMode==='open' && !selectedId);
}

async function applyChange(type,data) {
  if (busy) return;
  setBusy(true);
  try {
    const result=await request(type,data);
    if (!result) throw Error('Open the selected site before continuing.');
    await refresh();
    status.textContent=result.message||'';
    if (selectedId) action.focus();
    else (add.hidden?list.querySelector('button'):add)?.focus();
  } catch(error) {
    // Reconcile on failure before enabling Open; a failed change may clear selection.
    try { await refresh(); } catch { selectedId=null; }
    status.textContent=error.message||'Could not update sessions.';
  } finally {setBusy(false);}
}

function closeAdd() {
  form.hidden=true;
  add.setAttribute('aria-expanded','false');
}

add.addEventListener('click',event=>{
  if (!event.isTrusted || busy) return;
  deleteConfirm.hidden=true;
  deleteId=null;
  form.hidden=false;
  add.setAttribute('aria-expanded','true');
  nameInput.value=profileCount ? '' : 'Default';
  document.querySelector('#studio-add-note').hidden=!profileCount;
  document.querySelector('#studio-save-session').textContent=profileCount ? 'Add and switch' : 'Save session';
  nameInput.focus();
  nameInput.select();
});

document.querySelector('#studio-cancel-add').addEventListener('click',event=>{
  if (!event.isTrusted) return;
  closeAdd();
  add.focus();
});
form.addEventListener('submit',event=>{
  event.preventDefault();
  if (!event.isTrusted || busy || form.hidden) return;
  const name=nameInput.value.trim();
  if (!name) return;
  void applyChange('add-session',{name,...(profileCount ? {confirmed:true} : {})});
});

document.querySelector('#studio-cancel-delete').addEventListener('click',event=>{
  if (!event.isTrusted) return;
  deleteConfirm.hidden=true;
  deleteId=null;
  list.querySelector('button')?.focus();
});
document.querySelector('#studio-delete-session').addEventListener('click',event=>{
  if (!event.isTrusted || busy || deleteConfirm.hidden || !deleteId) return;
  void applyChange('delete-session',{id:deleteId,confirmed:true});
});

action.addEventListener('click',async event=>{
  if (!event.isTrusted || busy || !origin || (actionMode==='open' && !selectedId)) return;
  setBusy(true);
  try {
    if (actionMode==='open') {
      await request('open',{origin,id:selectedId});
      window.close();
      return;
    }
    if (actionMode==='register' || actionMode==='prepare-access') {
      const prime=!chrome.cookies && !scopeFallback;
      // The optional API permission request must start during this click.
      const preparation=prime ? enableCookieScope().catch(()=>false) : Promise.resolve(true);
      if (actionMode==='register') await request('register',{origin});
      if (!await preparation || !chrome.cookies?.getPartitionKey) scopeFallback=true;
      await refresh();
      return;
    }
    if (!await requestAccess('site')) {
      status.textContent='Access was not granted; nothing changed.';
      return;
    }
    await refresh();
  } catch(error) { status.textContent=error.message||'Could not continue.'; }
  finally {setBusy(false);}
});
void refresh().catch(error=>{status.textContent=error.message||'Current site is unavailable.';});
