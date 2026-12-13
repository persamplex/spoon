const storageKey = 'spoon.session-diagnostics';
const storeLock = 'spoon-session-diagnostics';
const maxTraces = 24;
const maxStages = 18;
const privacy = {accessLevel:'TRUSTED_CONTEXTS'};
const operationNames = new Set(['switch','create_and_switch']);
const stageNames = new Set([
  'request_received','validate_site_and_selection','check_permission','check_tab_and_cookie_scope',
  'read_outgoing_cookies','save_outgoing_profile','pause_site_tab','apply_cookies','verify_cookies',
  'record_verified_selection','reopen_site_tab','prepare_neutral_document','apply_and_verify_storage',
  'read_outgoing_storage','verify_after_site_load','check_outgoing_support','return_unchanged_tab'
]);
const reasons = new Set([
  'ACCESS_NOT_GRANTED','BROWSER_UNSUPPORTED','TAB_CONFLICT','PARENT_DOMAIN','COOKIE_STORE_UNAVAILABLE',
  'UNSUPPORTED_STORAGE','UNSUPPORTED_COOKIES','COOKIE_LIMIT','HOST_ALREADY_OWNED','STORE_CHANGED',
  'NO_SAVED_SESSION','INVALID_SELECTION','INVALID_NAME','SESSION_LIMIT','SITE_CHANGED','SITE_PAUSE_TIMEOUT',
  'COOKIE_WRITE_REJECTED','COOKIE_VERIFY_FAILED','OPERATION_FAILED','UNSUPPORTED_INDEXED_DB',
  'UNSUPPORTED_CACHE','UNSUPPORTED_SERVICE_WORKER','UNSUPPORTED_CROSS_ORIGIN','STORAGE_LIMIT','STORAGE_VERIFY_FAILED',
  'FAMILY_UNPROVEN','FAMILY_PERMISSION_REQUIRED','FAMILY_ALREADY_OWNED','COOKIE_SCOPE_MISMATCH'
]);
const scopeFor = async origin => {
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(origin));
  return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
};

function writeTrace(origin,record) {
  // Corrections and failures must never trigger, retry, or delay a session operation.
  void (async()=>{
    const scope = await scopeFor(origin);
    await navigator.locks.request(storeLock,async()=>{
      await chrome.storage.local.setAccessLevel(privacy);
      const old = (await chrome.storage.local.get(storageKey))[storageKey]??[];
      const current = old.find(entry=>entry.id===record.id);
      if(current && current.sequence>=record.sequence)return;
      const next = [{...record,scope},...old.filter(entry=>entry.id!==record.id)]
        .sort((a,b)=>b.started_at-a.started_at).slice(0,maxTraces);
      await chrome.storage.local.set({[storageKey]:next});
    });
  })().catch(()=>{});
}

export function watchSessionTraces(callback) {
  try {
    chrome.storage.onChanged.addListener((changes,area)=>{
      if(area==='local' && changes[storageKey]) callback();
    });
  } catch {}
}

export async function latestSessionTrace(origin) {
  const scope = await scopeFor(origin);
  const rows = (await chrome.storage.local.get(storageKey))[storageKey]??[];
  const row = rows.find(entry=>entry.scope===scope);
  if(!row)return null;
  const {scope:ignored,...display} = row;
  return display;
}

export async function traceSession(origin,operation,task) {
  let record, started, current;
  try {
    started = performance.now();
    if(operationNames.has(operation)) record = {id:crypto.randomUUID(),operation,started_at:Date.now(),ended_at:null,duration_ms:null,
      result:'pending',reason:null,sequence:0,stages:[]};
  } catch {}
  const elapsed = () => Math.max(0,Math.round(performance.now()-started));
  const persist = () => {
    if(!record)return;
    try {
      record.sequence++;
      writeTrace(origin,structuredClone(record));
    } catch {}
  };
  const step = stage => {
    if(!record || !stageNames.has(stage))return;
    try {
      if(current)current.elapsed_ms = elapsed()-current.offset_ms;
      current = {name:stage,offset_ms:elapsed(),elapsed_ms:null};
      if(record.stages.length<maxStages) record.stages.push(current);
      persist();
    } catch {}
  };
  step('request_received');
  let error, failed=false;
  try {
    return await task(step);
  } catch (failure) {
    failed = true;
    error = failure;
    throw failure;
  } finally {
    if(record) {
      try {
        record.ended_at = Date.now();
        record.duration_ms = elapsed();
        if(current)current.elapsed_ms = record.duration_ms-current.offset_ms;
        record.result = failed ? 'failed' : 'complete';
        record.reason = failed ? (reasons.has(error?.code) ? error.code : 'OPERATION_FAILED') : null;
        persist();
      } catch {}
    }
  }
}
