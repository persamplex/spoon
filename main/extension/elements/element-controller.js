import {readLocal,updateLocal} from '../shared/studio-storage.js';
import {elementPage} from './element-page.js';
import {runStudioPage} from '../shared/studio-recording.js';
import {activeCaptureTab,captureAdapter} from '../shared/studio-capture.js';

const kinds=['input','send','answer'];
const key=origin=>'spoon.elements.v1:'+origin;

const sessions=captureAdapter('elements',job=>run(job,'cancel'));
const flashes=new Map();
const idle={state:'idle',message:''};
const messages={
  shadow:'Target is inside a shadow root.',
  missing:'Element not found. Show it on the page and try again.',
  hidden:'Element found, but it is hidden.',
  offscreen:'Element found outside the visible page. Scroll to it and test again.',
  obscured:'Element found, but it is clipped or covered. Reveal it and test again.',
  'studio-hidden':'Expand Studio to test this element.',
  'dialog-blocked':'A dialog on the page blocks this action.',
  'interaction-blocked':'The site is not accepting interaction with this control.',
  ambiguous:'More than one element matches. Choose a unique element.',
  'wrong-kind':'This element does not match the selected type.',
  'latest-answer':'Point to the latest assistant reply, then capture it again.',
  disabled:'Element found, but it is currently disabled. Nothing was clicked.',
  stale:'The page changed. Start again from Studio.',
  'not-configured':'Capture this element first.',
  'validation-timeout':'Validation ran out of time before another send.',
  'validation-incomplete':'Capture all three chat elements first.',
  timeout:'Capture expired. Start a new capture.',
  unstable:'This element has no stable identifier. Try another part of the control.',
  'unsupported-draft':'This draft contains items Validation cannot safely replace.',
  'draft-not-written':'Could not place the test message in the message box.',
  'different-form':'The captured Send button belongs to another form.',
  'different-destination':'The captured Send button targets another site or tab.',
  'answer-timeout':'No new answer was confirmed.',
  'answer-mismatch':'The new answer did not match the test number.',
  'answer-unconfirmed':'Could not verify the test answer.',
  busy:'Stop the other capture or test first.'
};
const failed=reason=>({state:'failed',message:messages[reason]??messages.stale,reason:Object.hasOwn(messages,reason)?reason:'stale'});
const capturing=({ready,locked,canParent,canChild,steps=[]}={})=>({
  steps:steps.map(item=>item.reason?messages[item.reason]??messages['wrong-kind']:'Target selected'),
  state:'capturing',
  ready:ready===true,locked:locked===true,canParent:canParent===true,canChild:canChild===true});
const captureActions=new Set(['state','pick','lock','parent','child']);
const saved={state:'saved',message:'Element saved for this site.'};
const passed={state:'passed',message:'One visible matching element found. Nothing was changed.'};
const local=async origin=>(await readLocal(key(origin)))??{};
function store(origin,change) {
  return updateLocal(key(origin),()=>local(origin),maps=>{change(maps);});
}
function run(job,command,map=null) {
  return runStudioPage(job,elementPage,frame=>[job.origin,command,job.kind,job.token??null,map,frame],
    command==='start'||command==='test');
}
async function stopFlash(id,nonce) {
  const flash=flashes.get(id);
  if(!flash || (nonce && flash.nonce!==nonce))return;
  flashes.delete(id);
  clearTimeout(flash.timer);
  await run(flash,'cancel').catch(()=>{});
}
export const stopElementFlash=stopFlash;
export function stopOtherElementFlashes(activeTab) {
  return Promise.all([...flashes.keys()].filter(id=>id!==activeTab).map(id=>stopFlash(id)));
}
async function stopElementCapture(id,nonce) {
  await stopFlash(id,nonce);
  await sessions.stop(id,nonce);
}
function secure(origin) {
  const url=new URL(origin);
  return url.origin===origin && (url.protocol==='https:' ||
    (url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)));
}
export async function playgroundSend(context,prompt){
  const maps=await local(context.origin);
  if(!secure(context.origin)||kinds.some(role=>!maps[role])||
      typeof prompt!=='string'||!prompt.trim()||prompt.length>1200)return {state:'unsupported'};
  const job={...context,token:crypto.randomUUID(),kind:null};
  const target=await run(job,'playground-target').catch(()=>null);
  if(!target?.documentId||target.result?.state!=='ready')return {state:'stale'};
  job.documentId=target.documentId;
  const response=await run(job,'playground-send',{maps,prompt}).catch(()=>null);
  // A missing result might follow an actual click. Do not retry.
  return response?.result??{state:'send-unconfirmed'};
}

export async function elementRequest(context,message) {
  const {tabId,origin}=context, {action,kind}=message;
  if(!secure(origin))throw Error('Element capture requires HTTPS or a local test site.');
  if(action==='elements:list'){
    const maps=await local(origin);
    return {elements:kinds.map(kind=>({kind,configured:!!maps[kind]}))};
  }
  if(action==='elements:validate'){
    if(sessions.live(sessions.get(tabId)))return failed('busy');
    const maps=await local(origin);
    if(kinds.some(role=>!maps[role]))return failed('validation-incomplete');
    if(!await activeCaptureTab(tabId,origin))return failed('stale');
    const validation={tabId,origin,kind:null,nonce:context.nonce,token:crypto.randomUUID()};
    // Bind this invocation to the document that owns this Studio before any write.
    const target=await run(validation,'validation-target').catch(()=>null);
    if(!target?.documentId || target.result?.state!=='ready')return failed('stale');
    validation.documentId=target.documentId;
    const response=await run(validation,'validate',maps).catch(()=>null);
    const {state,checks,delivery,attempted,completed,log}=response?.result??{};
    if(state!=='validated' || !Array.isArray(checks) || checks.length!==kinds.length ||
       !Number.isInteger(attempted) || !Number.isInteger(completed) || completed<0 || attempted<completed || attempted>2 ||
       delivery!==(completed===2?'verified':attempted?'attempted':'none')){
      return {state:'failed',message:'Send status is unknown. Check the conversation before trying again.'};
    }
    return {state:'validated',delivery,attempted,completed,log:typeof log==='string'&&log.length<=16000?log:undefined,checks:kinds.map((kind,index)=>({
      kind,...(checks[index]==='matched'?{state:'passed',message:'Both new answers matched their test numbers'}:
        checks[index]==='clicked'?{state:'passed',message:attempted===2?'Clicked once per test message':'Clicked once'}:
        checks[index]==='passed'?{state:'passed',message:'Ready'}:
        checks[index]==='skipped'?kind==='answer' && completed===1 && attempted===1
          ?{state:'passed',message:'First reply matched. Second message was not sent.'}
          :{state:'skipped',message:'Not checked'}:
        failed(checks[index]))
    }))};
  }
  if(!kinds.includes(kind))throw Error('Choose an element type.');
  let job=sessions.get(tabId);
  if(job && (!sessions.owns(job,context)||job.until<Date.now())) {
    const expired=sessions.owns(job,context) && job.kind===kind;
    await stopElementCapture(tabId);
    if(expired && captureActions.has(action.slice(9)))return failed('timeout');
    job=null;
  }
  if(action==='elements:stop'){
    if(job?.kind===kind)await stopElementCapture(tabId);
    return idle;
  }
  if(job && (job.kind!==kind || action==='elements:test'))return failed('busy');
  if(action==='elements:test'){
    await stopFlash(tabId);
    const map=(await local(origin))[kind];
    if(!map)return failed('not-configured');
    if(!await activeCaptureTab(tabId,origin))return failed('stale');
    const flash={tabId,origin,kind,nonce:context.nonce,token:crypto.randomUUID()};
    flashes.set(tabId,flash);
    const tested=await run(flash,'test',map).catch(()=>null);
    flash.documentId=tested?.documentId;
    if(flashes.get(tabId)!==flash || !await activeCaptureTab(tabId,origin) || flashes.get(tabId)!==flash){
      if(flashes.get(tabId)===flash)flashes.delete(tabId);
      await run(flash,'cancel').catch(()=>{});
      return failed('stale');
    }
    flash.timer=setTimeout(()=>{
      if(flashes.get(tabId)===flash)flashes.delete(tabId);
    },1000);
    const status=tested?.result?.state;
    if(status==='passed')return passed;
    const failure=failed(status);
    return {...failure,message:'Step 1 · '+failure.message};
  }
  if(action==='elements:capture'){
    await stopFlash(tabId);
    if(job)return capturing();
    const started=await sessions.start(context,{kind},job=>run(job,'start'),
      answer=>answer.result?.state==='capturing');
    if(!started.job)return failed('stale');
    return capturing();
  }
  const command=action.slice(9);
  if(!captureActions.has(command))throw Error('Unknown element request.');
  if(!job)return command==='state'?idle:failed('stale');
  const {result:status}=(await run(job,command).catch(()=>null))??{};
  if(!sessions.current(job))return failed('stale');
  if(status?.state==='capturing')return capturing(status);
  if(status?.state==='saved' && status.map){
    let persisted=false;
    await store(origin,maps=>{
      if(!sessions.current(job))return;
      maps[kind]=status.map;
      persisted=true;
      sessions.clear(job);
    });
    return persisted?saved:failed('stale');
  }
  if(action==='elements:pick' || ['timeout','stale'].includes(status?.state) || !status)await stopElementCapture(tabId);
  return failed(status?.state);
}
