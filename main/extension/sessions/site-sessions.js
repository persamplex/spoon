import {readVault,saveVault} from './session-vault.js';
import {traceSession} from './session-trace.js';
import {SessionError,equalCookies,requireFamilyAccess,inspectPausedTab,inspectTab,liveCookies,parkTab,readCookies,
  replaceCookies,requireEmptySite,resumeTab,returnUnchangedTab,equalWebStorage,prepareNeutralTab,probeWebStorage,
  restoreWebStorage,snapshotWebStorage} from './session-site.js';

const maxSessions = 8;
const emptyStorage = {local:[],session:[]};
const fail = (message,code) => { throw new SessionError(message,code); };
function lock(target,task) {
  if(!target.family) fail('Verify this site’s cookie family first.','FAMILY_PERMISSION_REQUIRED');
  return navigator.locks.request('spoon-cookie-session:'+target.family,task);
}
const familyKey = target => 'spoon.session.owner:'+target.family;

async function familyOwner(target) {
  const key = familyKey(target);
  const known = (await chrome.storage.local.get(key))[key];
  if(known) return known;
  // 0.0.10 could only enroll a hostname equal to Chrome's site family.
  // Never move or replace a legacy encrypted vault when opening another host.
  const legacyApex = await readVault(`https://${target.family}`);
  return legacyApex?.origin ? {origin:legacyApex.origin,storeId:legacyApex.storeId} : null;
}

async function claimFamily(target,storeId) {
  const owner = await familyOwner(target);
  if(owner && (owner.origin!==target.origin || owner.storeId!==storeId)) {
    fail('A different address already owns this site family’s saved sessions.','FAMILY_ALREADY_OWNED');
  }
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  await chrome.storage.local.set({[familyKey(target)]:{origin:target.origin,storeId}});
}
const display = vault => ({
  active:vault?.active,
  profiles:vault?.profiles.map(({id,name})=>({id,name}))??[]
});
async function snapshot(target,storeId,tabId,documentURL,beforeStorage) {
  const cookies = await readCookies(target,storeId);
  if(cookies.length>100) fail('This site exceeds the session cookie limit.','COOKIE_LIMIT');
  beforeStorage?.();
  return {cookies,storage:await snapshotWebStorage(target,tabId,documentURL)};
}
function nameFor(text) {
  const name = text.trim();
  if(!name || name.length>40) fail('Enter a session name (1–40 characters).','INVALID_NAME');
  return name;
}
async function scopedVault(target) {
  if(!target.family) fail('Verify this site’s cookie family first.','FAMILY_PERMISSION_REQUIRED');
  const owner = await familyOwner(target);
  if(owner?.origin && owner.origin!==target.origin) {
    fail('A different address already owns this site family’s saved sessions.','FAMILY_ALREADY_OWNED');
  }
  const vault = await readVault(target.origin);
  if(vault && vault.origin!==target.origin) {
    fail('A different address on this same host already owns the saved sessions.','HOST_ALREADY_OWNED');
  }
  return vault;
}
function cookieStore(vault, storeId) {
  if(vault.storeId!==storeId) fail('The site moved to a different cookie store.','STORE_CHANGED');
}

export const sessionState = target => lock(target,async()=>display(await scopedVault(target)));

// A privileged caller can use this only for an already bound site/tab, never
// to recover authority from an arbitrary Blob URL or a page-supplied nonce.
export async function sessionNeutralTab(target,tabId) {
  try {
    const paused = (await scopedVault(target))?.paused;
    return paused?.tabId===tabId && !!await inspectPausedTab({...target,tabId},paused);
  } catch { return false; }
}

export const saveCurrent = (target,text) => lock(target,async()=>{
  const vault = await scopedVault(target);
  if(vault?.profiles.length) fail('This site already has a saved session.');
  const name = nameFor(text);
  const {storeId,tabId} = await inspectTab(target);
  if(vault) cookieStore(vault,storeId);
  const state = await snapshot(target,storeId,tabId);
  const id = crypto.randomUUID();
  await claimFamily(target,storeId);
  await saveVault(target.origin,{origin:target.origin,active:id,storeId,profiles:[{id,name,...state}],paused:null});
  return {message:'Current session saved. Login is managed by the site.'};
});

export const deleteSavedSession = (target,id) => lock(target,async()=>{
  const vault = await scopedVault(target);
  if(!vault?.profiles.some(profile=>profile.id===id)) fail('Choose a saved session.');
  const {storeId} = await inspectTab(target);
  cookieStore(vault,storeId);
  const profiles = vault.profiles.filter(profile=>profile.id!==id);
  await saveVault(target.origin,{...vault,active:vault.active===id?null:vault.active,profiles});
  return {message:'Saved copy removed. Your login on the website was not changed.'};
});

export const switchSession = (target,id,newName) => traceSession(
  target.origin,newName===undefined ? 'switch' : 'create_and_switch',stage=>lock(target,async()=>{
  stage('validate_site_and_selection');
  const vault = await scopedVault(target);
  if(!vault) fail('Save the current session first.','NO_SAVED_SESSION');
  if(newName!==undefined && !vault.active) fail('Choose a saved session before creating another.','NO_SAVED_SESSION');
  if(newName!==undefined && vault.profiles.length>=maxSessions) fail('This site has reached its session limit.','SESSION_LIMIT');
  const next = newName===undefined ? vault.profiles.find(x=>x.id===id) :
    {id:crypto.randomUUID(),name:nameFor(newName),cookies:[],storage:emptyStorage};
  if(!next || next.id===vault.active) fail('Choose a different saved session.','INVALID_SELECTION');
  stage('check_permission');
  await requireFamilyAccess(target);
  stage('check_tab_and_cookie_scope');
  const parked = await inspectPausedTab(target,vault.paused);
  const {tabId,storeId} = parked || await inspectTab(target);
  cookieStore(vault,storeId);
  await claimFamily(target,storeId);
  const previous = vault.active;
  const oldProfile = vault.profiles.find(x=>x.id===previous);
  const destinationStorage = next.storage??emptyStorage;
  // Reject unsupported data while the website is still in view; its values
  // are not the outgoing session until pagehide has finished on the parked tab.
  if(!parked) {
    stage('check_outgoing_support');
    await readCookies(target,storeId);
    await probeWebStorage(target,tabId);
  }
  stage('prepare_neutral_document');
  const neutral = parked??{tabId,storeId,...await prepareNeutralTab(target,tabId)};
  const expired = next.cookies.length>0 && liveCookies(next.cookies).length===0;
  let armed=false, writing=false, reopening=false;
  const beginWrite = () => { writing = true; };
  try {
    stage('pause_site_tab');
    if(!parked) await parkTab(target,neutral);
    if(!await inspectPausedTab(target,neutral)) fail('The site moved before Spoon could save the current session.','SITE_CHANGED');
    stage('read_outgoing_cookies');
    const outgoing = await snapshot(target,storeId,tabId,neutral.documentURL,()=>stage('read_outgoing_storage'));
    if(!await inspectPausedTab(target,neutral)) fail('The site moved before Spoon could save the current session.','SITE_CHANGED');
    // A previous partial/unknown operation never replaces a saved good profile.
    if(oldProfile) Object.assign(oldProfile,outgoing);
    const profiles = newName===undefined ? vault.profiles : [...vault.profiles,next];
    stage('save_outgoing_profile');
    await saveVault(target.origin,{...vault,active:null,paused:neutral,profiles});
    armed = true;
    stage('apply_cookies');
    await replaceCookies(target,storeId,outgoing.cookies,next.cookies,stage,beginWrite);
    stage('apply_and_verify_storage');
    if(!equalWebStorage(outgoing.storage,destinationStorage)) {
      await restoreWebStorage(target,neutral,destinationStorage,beginWrite);
    }
    await requireEmptySite(target);
    stage('reopen_site_tab');
    reopening = true;
    await resumeTab(target,neutral,destinationStorage,()=>stage('verify_after_site_load'));
    stage('record_verified_selection');
    await saveVault(target.origin,{...vault,active:next.id,paused:null,profiles});
  } catch (error) {
    const issue = error instanceof SessionError ? error : null;
    if(!writing && !parked && previous) {
      // Only local selection metadata is retained. The website has not been
      // modified; do not replay the user's old URL or select another account.
      stage('return_unchanged_tab');
      if(!reopening) await returnUnchangedTab(target,neutral).catch(()=>false);
      if(armed) {
        try {
          await saveVault(target.origin,{...vault,active:previous,paused:null});
        } catch { fail('Switch stopped before a site write. Spoon could not confirm the stored selection.','OPERATION_FAILED'); }
      }
      fail('Switch stopped before changing the site. Your original selection was kept. '+
        (issue?.message??''),issue?.code??'OPERATION_FAILED');
    }
    // A write may have happened. Do not retry or select another account.
    fail('Switch failed. '+(issue ? issue.message+' ' : '')+
      'No active session was verified. Choose a saved session to try again.',issue?.code??'OPERATION_FAILED');
  }
  return {message:expired ?
    'Saved cookies expired. Sign in again if the site asks.' :
    'Session data applied. Check the signed-in account on the site.'};
}));
