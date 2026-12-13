export class SessionError extends Error {
  constructor(message,code='OPERATION_FAILED') { super(message); this.name = 'SessionError'; this.code = code; }
}
const fail = (message,code) => { throw new SessionError(message,code); };
const now = () => Date.now()/1000;

const loopbackHosts = new Set(['127.0.0.1','localhost']);

function within(host,family) {
  return typeof host==='string' && typeof family==='string' &&
    (host===family || host.endsWith('.'+family));
}
function grantsFor(host,family) {
  const pattern = family && !loopbackHosts.has(host) ? '*.'+family : host;
  return {permissions:['cookies','scripting'],origins:[`https://${pattern}/*`,`http://${pattern}/*`]};
}

export function sessionTarget(origin,tabId,family) {
  const url = new URL(origin);
  const local = loopbackHosts.has(url.hostname);
  if((url.protocol!=='https:' && !(local && url.protocol==='http:')) ||
      url.hostname.includes('*') || url.hostname.startsWith('[')) {
    fail('Session switching needs an HTTPS site or a local test site.');
  }
  if(family && (!within(url.hostname,family) || (local&&family!==url.hostname))) {
    fail('Chrome could not establish this site’s cookie family.','FAMILY_UNPROVEN');
  }
  return {origin,url,hostname:url.hostname,local,tabId,family,grants:grantsFor(url.hostname,family)};
}

export const hasSessionAccess = target => chrome.permissions.contains(grantsFor(target.hostname,target.family));

function parseFamily(raw,target) {
  let site;
  try { site = new URL(raw); }
  catch { fail('Chrome could not establish this site’s cookie family.','FAMILY_UNPROVEN'); }
  const dns = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
  if(site.protocol!==target.url.protocol || !within(target.hostname,site.hostname) ||
      ![site.origin,site.origin+'/'].includes(raw) || site.port ||
      (!target.local && (!dns.test(site.hostname) || /^(?:\d+\.){3}\d+$/.test(site.hostname))) ||
      (target.local && site.hostname!==target.hostname)) {
    fail('Chrome could not establish this site’s cookie family.','FAMILY_UNPROVEN');
  }
  return site.hostname;
}

async function chromeFamily(target,tabId,allowProposal=false) {
  if(!chrome.cookies?.getPartitionKey) fail('Update Chrome before using cookie sessions.','BROWSER_UNSUPPORTED');
  let top;
  try { top = await chrome.cookies.getPartitionKey({tabId,frameId:0}); }
  catch(error) {
    // Chromium computes the site before testing its host permission. This fixed
    // browser error can propose one scope for consent, not authorize mutation.
    const proposedURL = /^No host permissions for cookies at url: "(https?:\/\/[a-z0-9.-]+\/)"\.$/u
      .exec(error?.message??'')?.[1];
    if(allowProposal && proposedURL) return parseFamily(proposedURL,target);
    fail('Chrome could not verify this site family. Recheck its access in Studio.','FAMILY_UNPROVEN');
  }
  if(top?.partitionKey?.hasCrossSiteAncestor!==false) {
    fail('Chrome could not establish this site’s cookie family.','FAMILY_UNPROVEN');
  }
  return parseFamily(top.partitionKey.topLevelSite,target);
}

// Read-only scope discovery. The trusted toolbar may ask for a Chrome scope proposal
// before granting this host if the optional cookies API is already available.
export async function sessionFamilyFor(target,tabId=target.tabId,proposalOnly=false) {
  if(!Number.isInteger(tabId) || (target.tabId!==undefined && target.tabId!==tabId)) {
    fail('Select this website’s tab before managing sessions.','SITE_CHANGED');
  }
  const exact = sessionTarget(target.origin,tabId);
  if(!proposalOnly && !await hasSessionAccess(exact)) fail('Allow access to this site first.','ACCESS_NOT_GRANTED');
  const tab = await primaryTab(exact);
  const family = await chromeFamily(exact,tab.id,true);
  if((await primaryTab(exact)).id!==tab.id) fail('The site tab changed before permission verification.','SITE_CHANGED');
  return family;
}

export async function sessionFamilyAccess(target,proposalOnly=false) {
  const family = await sessionFamilyFor(target,target.tabId,proposalOnly);
  const bound = sessionTarget(target.origin,target.tabId,family);
  return {family,grants:bound.grants,needed:!bound.local,granted:await hasSessionAccess(bound)};
}

export async function requireFamilyAccess(target) {
  if(!target.family) fail('Allow the verified site family before managing sessions.','FAMILY_PERMISSION_REQUIRED');
  if(!await hasSessionAccess(target)) fail('Allow this site family before managing its cookies.','FAMILY_PERMISSION_REQUIRED');
}

function webHost(url) {
  try {
    const u = new URL(url);
    return ['https:','http:'].includes(u.protocol) ? u.hostname : null;
  } catch { return null; }
}

export async function scopedTabs(target) {
  return (await chrome.tabs.query({})).filter(tab=> [tab.url,tab.pendingUrl].some(url=>
    within(webHost(url),target.family??target.hostname)));
}

async function primaryTab(target) {
  const found = await scopedTabs(target);
  if(found.length!==1 || new URL(found[0].url??'about:blank').origin!==target.origin || found[0].pendingUrl ||
      found[0].status!=='complete' || found[0].incognito || found[0].pinned || found[0].discarded ||
      (target.tabId!==undefined && target.tabId!==found[0].id)) {
    fail('Keep one unpinned tab open for this exact site and let it finish loading before switching.','TAB_CONFLICT');
  }
  return found[0];
}

const storageErrors = {
  scope:['The website changed before Spoon could check its storage.','SITE_CHANGED'],
  cache:['This site uses Cache Storage. Spoon left the site state unchanged.','UNSUPPORTED_CACHE'],
  worker:['This site uses a service worker. Spoon left the site state unchanged.','UNSUPPORTED_SERVICE_WORKER'],
  embedded:['This site has a cross-origin frame. Spoon will not switch embedded sign-in state.','UNSUPPORTED_CROSS_ORIGIN'],
  limit:['This site’s web storage exceeds the session snapshot limit.','STORAGE_LIMIT'],
  access:['Chrome could not safely read this site’s web storage.','UNSUPPORTED_STORAGE'],
  write:['Chrome could not verify the site storage update.','STORAGE_VERIFY_FAILED']
};

// Serialized by Chrome into the isolated world. Never call page JS or forward
// storage to the document, messages, the server, or the diagnostic log.
async function webStorageCommand(origin,documentURL,wanted,inspectOther,studioURL,probeOnly) {
  const within = () => window===window.top && location.origin===origin &&
    (!documentURL || location.href===documentURL);
  let entries=0, size=0;
  const read = store => {
    const pairs = [];
    for(let i=0;i<store.length;i++) {
      const key = store.key(i);
      if(key===null) continue;
      const value = store.getItem(key);
      if(value===null) continue;
      entries++; size+=key.length+value.length;
      if(entries>256 || size>524288) throw new RangeError();
      pairs.push([key,value]);
    }
    return pairs.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  };
  if(!within())return {issue:'scope'};
  try {
    if(inspectOther) {
      // IndexedDB is not part of a Spoon snapshot; do not read, export, delete or rewrite it.
      if(!caches?.keys || !navigator.serviceWorker?.getRegistrations)return {issue:'access'};
      const [cache,worker] = await Promise.all([
        caches.keys(),navigator.serviceWorker.getRegistrations()
      ]);
      if(!within())return {issue:'scope'};
      if(cache.length)return {issue:'cache'};
      if(worker.length)return {issue:'worker'};
      for(const frame of document.querySelectorAll('iframe,frame')) {
        // Exclude only the bundled Studio page, never a site-supplied marker.
        if(frame.src?.split(/[?#]/,1)[0]===studioURL)continue;
        try {
          const location = frame.contentWindow?.location;
          if(location && !['about:blank','about:srcdoc'].includes(location.href) &&
              location.origin!==origin)return {issue:'embedded'};
        } catch { return {issue:'embedded'}; }
      }
    }
    if(probeOnly) {
      // Check availability, without sampling a live page for the switch.
      void localStorage.length;
      void sessionStorage.length;
      return {ready:true};
    }
    const before = {local:read(localStorage),session:read(sessionStorage)};
    if(!wanted)return {state:before};
    // A write is allowed only inside the exact known neutral Blob document.
    if(!documentURL?.startsWith('blob:'+origin+'/') || !within())return {issue:'scope'};
    const apply = (store,old,list) => {
      const remaining = new Set(list.map(([key])=>key));
      for(const [key] of old) if(!remaining.has(key))store.removeItem(key);
      for(const [key,value] of list) if(store.getItem(key)!==value)store.setItem(key,value);
    };
    apply(localStorage,before.local,wanted.local);
    apply(sessionStorage,before.session,wanted.session);
    entries=0; size=0;
    const state = {local:read(localStorage),session:read(sessionStorage)};
    return JSON.stringify(state)===JSON.stringify(wanted) ? {state} : {issue:'write'};
  } catch(error) {
    return {issue:error instanceof RangeError ? 'limit' : wanted ? 'write' : 'access'};
  }
}

async function storageOperation(target,tabId,{documentURL=null,wanted=null,inspectOther=false,probeOnly=false}={}) {
  if(target.tabId!==undefined && target.tabId!==tabId) fail(...storageErrors.scope);
  const [probe] = await chrome.scripting.executeScript({target:{tabId,frameIds:[0]},
    world:'ISOLATED',func:webStorageCommand,args:[target.origin,documentURL,wanted,inspectOther,chrome.runtime.getURL('studio.html'),probeOnly]});
  const result = probe?.result;
  if(probeOnly && result?.ready===true) return;
  if(!result?.state) fail(...(storageErrors[result?.issue]??storageErrors.access));
  return result.state;
}

export const probeWebStorage = (target,tabId) => storageOperation(target,tabId,{inspectOther:true,probeOnly:true});
export const snapshotWebStorage = (target,tabId,documentURL) =>
  storageOperation(target,tabId,{documentURL,inspectOther:!documentURL});
export const equalWebStorage = (left,right) => JSON.stringify(left)===JSON.stringify(right);
export async function restoreWebStorage(target,parked,wanted,beginWrite) {
  await requireEmptySite(target);
  if(!await isNeutral(target,parked)) fail('The paused site tab is unavailable.','SITE_CHANGED');
  beginWrite();
  await storageOperation(target,parked.tabId,{documentURL:parked.documentURL,wanted});
}

export async function inspectTab(target) {
  await requireFamilyAccess(target);
  const tab = await primaryTab(target);
  if(await chromeFamily(target,tab.id)!==target.family) {
    fail('The site’s cookie family changed. Reopen Studio to verify it.','FAMILY_UNPROVEN');
  }
  const store = (await chrome.cookies.getAllCookieStores()).find(item=>item.tabIds.includes(tab.id));
  if(!store) fail('Chrome did not identify this tab’s cookie store.','COOKIE_STORE_UNAVAILABLE');
  return {tabId:tab.id,storeId:store.id};
}

export const liveCookies = cookies => cookies.filter(c=>c.session || c.expirationDate>now());

export async function readCookies(target,storeId) {
  await requireFamilyAccess(target);
  // Chrome exposes all partitions with partitionKey:{}, and omits them by default.
  const cookies = await chrome.cookies.getAll({domain:target.family,storeId,partitionKey:{}});
  const relevant = cookies.filter(cookie=>{
    const domain = cookie.domain.replace(/^\./,'');
    if(cookie.hostOnly) return domain===target.hostname;
    // Only Domain cookies visible to this exact selected hostname are managed.
    // Other siblings' own host/domain cookies must never be copied or touched.
    return within(domain,target.family) && within(target.hostname,domain);
  });
  if(relevant.some(cookie=>cookie.partitionKey || cookie.sameSite==='no_restriction')) {
    fail('This site has partitioned or cross-site cookies that Spoon does not switch.','UNSUPPORTED_COOKIES');
  }
  return liveCookies(relevant);
}

function comparable(c) {
  return [c.name,c.value,c.path,c.domain,c.hostOnly,c.secure,c.httpOnly,c.sameSite,c.session,
    c.session ? null : Math.floor(c.expirationDate)];
}
function cookieSnapshot(cookies) {
  return liveCookies(cookies).map(c=>JSON.stringify(comparable(c))).sort().join('\n');
}
export const equalCookies = (left,right) => cookieSnapshot(left)===cookieSnapshot(right);

function cookieOptions(target,storeId,cookie) {
  const domain = cookie.domain.replace(/^\./,'');
  if(cookie.partitionKey || cookie.sameSite==='no_restriction' ||
      (cookie.hostOnly ? domain!==target.hostname : !within(domain,target.family) || !within(target.hostname,domain))) {
    fail('A saved cookie does not belong to this verified site family.','COOKIE_SCOPE_MISMATCH');
  }
  // Chrome's set result uses the supplied URL to read back the cookie. A
  // pathname of '/' cannot read back a correctly written '/nested' cookie.
  const url = new URL(target.origin);
  url.pathname = cookie.path;
  if(url.origin!==target.origin || url.pathname!==cookie.path) {
    fail('Chrome could not represent a saved cookie path safely.','COOKIE_SCOPE_MISMATCH');
  }
  const options = {url:url.href,storeId,name:cookie.name,path:cookie.path,secure:cookie.secure,
    httpOnly:cookie.httpOnly,sameSite:cookie.sameSite};
  if(!cookie.hostOnly) options.domain = cookie.domain;
  return options;
}

export async function replaceCookies(target,storeId,outgoing,wanted,stage,beginWrite) {
  await requireEmptySite(target);
  const before = await readCookies(target,storeId);
  if(!equalCookies(before,outgoing)) {
    fail('Site cookies changed after the page was paused.','SITE_CHANGED');
  }
  if(equalCookies(before,wanted)) {
    stage('verify_cookies');
    return;
  }
  for(const cookie of liveCookies(wanted)) cookieOptions(target,storeId,cookie);
  for(const cookie of before) {
    await requireEmptySite(target);
    const options = cookieOptions(target,storeId,cookie);
    beginWrite();
    await chrome.cookies.set({...options,value:'',expirationDate:1});
  }
  for(const cookie of liveCookies(wanted)) {
    await requireEmptySite(target);
    const options = {...cookieOptions(target,storeId,cookie),value:cookie.value};
    if(!cookie.session) options.expirationDate = cookie.expirationDate;
    beginWrite();
    if(!await chrome.cookies.set(options)) fail('Chrome rejected a saved cookie.','COOKIE_WRITE_REJECTED');
  }
  stage('verify_cookies');
  if(!equalCookies(await readCookies(target,storeId),wanted)) fail('Chrome could not verify the cookie change.','COOKIE_VERIFY_FAILED');
}

function makeNeutral(origin) {
  if(window!==window.top || location.origin!==origin)return null;
  // Static internal surface: no page content, scripts, external styles or requests.
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>Spoon session switch</title>
    <style>
      html{background:#071722;color:#edfaff;font:16px/1.5 system-ui,sans-serif}
      body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:1.5rem;box-sizing:border-box}
      main{width:min(100%,26rem);padding:1.5rem;box-sizing:border-box;border-radius:1rem;background:#102936;box-shadow:0 10px 40px #0005}
      h1{font-size:1.25rem;margin:0 0 .45rem}p{color:#c1d9e3;margin:.35rem 0}
    </style>
    <main role="status"><h1>Switching Spoon session</h1>
    <p>This tab will reopen when the switch finishes. If it stays here, choose a saved session from the Spoon toolbar.</p></main>`;
  return URL.createObjectURL(new Blob([html],{type:'text/html'}));
}

function matchesNeutralDocument(origin,url) {
  // This guard is also used after HTTPS tabs become unreadable to tabs.get().
  return window===window.top && location.origin===origin && location.href===url &&
    document.title==='Spoon session switch';
}

async function isNeutral(target,parked) {
  if(!parked?.documentURL?.startsWith('blob:'+target.origin+'/') ||
      (target.tabId!==undefined && target.tabId!==parked.tabId))return false;
  try {
    const [result] = await chrome.scripting.executeScript({target:{tabId:parked.tabId,frameIds:[0]},
      world:'ISOLATED',func:matchesNeutralDocument,args:[target.origin,parked.documentURL]});
    return result?.result===true;
  } catch { return false; }
}

export async function prepareNeutralTab(target,tabId) {
  if((await primaryTab(target)).id!==tabId) fail('The site tab changed before switching.','SITE_CHANGED');
  const [result] = await chrome.scripting.executeScript({target:{tabId,frameIds:[0]},
    world:'ISOLATED',func:makeNeutral,args:[target.origin]});
  const url = result?.result;
  if(typeof url!=='string' || !url.startsWith('blob:'+target.origin+'/')) {
    fail('Chrome could not prepare a safe document for the site switch.','SITE_PAUSE_TIMEOUT');
  }
  if(typeof result?.documentId!=='string') fail('Chrome could not identify the selected site document.','SITE_CHANGED');
  return {documentURL:url,sourceDocumentId:result.documentId};
}

function startNeutral(origin,url) {
  if(window!==window.top || location.origin!==origin || !url.startsWith('blob:'+origin+'/'))return false;
  // Queue navigation from this exact Chrome document. If it was replaced,
  // the callback cannot run in the replacement document.
  setTimeout(()=>location.replace(url),0);
  return true;
}

export async function parkTab(target,parked) {
  if((await primaryTab(target)).id!==parked.tabId) fail('The site tab changed before switching.','SITE_CHANGED');
  try {
    const [result] = await chrome.scripting.executeScript({target:{tabId:parked.tabId,documentIds:[parked.sourceDocumentId]},
      world:'ISOLATED',func:startNeutral,args:[target.origin,parked.documentURL]});
    if(result?.result!==true) fail('The site document changed before switching.','SITE_CHANGED');
  } catch { fail('The site document changed before switching.','SITE_CHANGED'); }
  for(let i=0;i<100;i++) {
    await new Promise(resolve=>setTimeout(resolve,40));
    const tab = await chrome.tabs.get(parked.tabId);
    if(tab.status==='complete' && await isNeutral(target,parked)) {
      await requireEmptySite(target);
      return;
    }
  }
  fail('Chrome did not safely pause the site tab.','SITE_PAUSE_TIMEOUT');
}

export async function inspectPausedTab(target,paused) {
  if(!await isNeutral(target,paused)) return null;
  await requireFamilyAccess(target);
  await requireEmptySite(target);
  const stores = await chrome.cookies.getAllCookieStores();
  if(!stores.some(store=> store.id===paused.storeId && store.tabIds.includes(paused.tabId))) {
    fail('Chrome could not identify the original cookie store.','COOKIE_STORE_UNAVAILABLE');
  }
  return paused;
}

export async function returnUnchangedTab(target,parked) {
  if(!await isNeutral(target,parked))return false;
  // No cookies or storage have been written. Reopen this site's own home in
  // the same bound tab; never resend an old URL, form, or query.
  await chrome.tabs.update(parked.tabId,{url:target.origin+'/'});
  return true;
}

export async function resumeTab(target,parked,wanted,beforeVerify) {
  if(!await isNeutral(target,parked)) fail('The paused site tab is unavailable. Reopen it and try again.','SITE_CHANGED');
  await requireEmptySite(target);
  await chrome.tabs.update(parked.tabId,{url:target.origin+'/'});
  for(let i=0;i<100;i++) {
    await new Promise(resolve=>setTimeout(resolve,100));
    const tab = await chrome.tabs.get(parked.tabId);
    if(tab.status!=='complete' || tab.pendingUrl) continue;
    if(!tab.url || new URL(tab.url).origin!==target.origin) {
      fail('The site opened a different origin and the session could not be verified.','UNSUPPORTED_CROSS_ORIGIN');
    }
    if((await primaryTab(target)).id!==parked.tabId) fail('The site tab changed before verification.','SITE_CHANGED');
    beforeVerify();
    if(!equalWebStorage(await snapshotWebStorage(target,parked.tabId),wanted)) {
      fail('The site changed the selected session storage on load.','STORAGE_VERIFY_FAILED');
    }
    return;
  }
  fail('Chrome could not verify storage after reopening the site.','STORAGE_VERIFY_FAILED');
}

export async function requireEmptySite(target) {
  await requireFamilyAccess(target);
  if((await scopedTabs(target)).length) fail('Another tab from this site family is open. Close it before switching.','TAB_CONFLICT');
}
