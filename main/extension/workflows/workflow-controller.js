import {readLocal} from '../shared/studio-storage.js';
import {runStudioPage} from '../shared/studio-recording.js';
import {workflowPage} from './workflow-page.js';
import {activeCaptureTab,captureAdapter} from '../shared/studio-capture.js';

const jobs=captureAdapter('workflow',job=>query(job,'cancel'));
const key=origin=>'spoon.workflow.v1:'+origin;
const digest=/^[0-9a-f]{64}$/u;
const integer=(n,min,max)=>Number.isInteger(n) && n>=min && n<=max;
const exact=(value,names)=>value && Object.keys(value).length===names.length && names.every(x=>Object.hasOwn(value,x));
function recipe(value) {
  if(!exact(value,['version','path','items']) || ![1,2].includes(value.version) || !digest.test(value.path) ||
     !Array.isArray(value.items) || !integer(value.items.length,1,8))return null;
  const version=value.version;
  return value.items.every(item=>{
    let step=item;
    if(version===2){
      if(!exact(item,['kind','target','proof','reason']))return false;
      if(item.kind==='click')return item.reason===null && exact(item.target,['tag','key','hash']) &&
        /^[a-zA-Z][\w-]*$/.test(item.target.tag) && typeof item.target.key==='string' && digest.test(item.target.hash) &&
        (exact(item.proof,['change']) || (exact(item.proof,['change','pointer']) && typeof item.proof.pointer==='boolean')) && (item.proof.change===null || digest.test(item.proof.change));
      if(typeof item.proof?.dynamic!=='boolean')return false;
      const {dynamic,...proof}=item.proof;
      if(item.kind==='manual')return !item.target && !Object.keys(proof).length && reasons.has(item.reason);
      if(item.reason!==null || Object.hasOwn(proof,'kind') || Object.hasOwn(proof,'target'))return false;
      step={...proof,kind:item.kind};
      if(item.kind!=='scroll')step.target=item.target;
      else if(item.target!==null)return false;
    }
    if(step?.kind==='manual')return exact(step,['kind']);
    if(step?.kind==='scroll')return exact(step,['kind','position']) && integer(step.position,0,1000);
    if(!digest.test(step?.target))return false;
    if(['disclosure','toggle'].includes(step.kind))return exact(step,['kind','target','open']) && typeof step.open==='boolean';
    if(step.kind==='select')return exact(step,['kind','target','count','position','option']) &&
      digest.test(step.option) && integer(step.count,1,64) && integer(step.position,0,step.count-1);
    if(step.kind!=='range' || !exact(step,['kind','target','min','max','step','value']))return false;
    const {min,max,value,step:by}=step;
    const offset=(value-min)/by;
    return [min,max,value,by].every(Number.isFinite) && min>=-100000 && max<=100000 && min<max &&
      by>0 && (max-min)/by<=256 && value>=min && value<=max && Math.abs(offset-Math.round(offset))<1e-8;
  })?value:null;
}
function publicStep(step){
  if(step.kind==='click')return {kind:'click',tag:step.target?.tag??step.tag};
  if(step.proof)step={...step,...step.proof};
  if(step.kind==='manual')return {kind:step.kind,reason:step.reason};
  if(step.kind==='scroll')return {kind:step.kind,position:step.position};
  const ref=step.target?.slice(0,6);
  if(['disclosure','toggle'].includes(step.kind))return {kind:step.kind,ref,open:step.open};
  return {kind:step.kind,ref,position:step.target?
    step.kind==='range'?Math.round((step.value-step.min)/step.step)+1:step.position+1:step.position};
}
const publicSteps=items=>items.map(publicStep);
const publicDraft=items=>Array.isArray(items) && items.length<=8?items.filter(step=>
  step?.kind==='click' || step?.kind==='manual' || (step?.kind==='scroll' && integer(step.position,0,1000)) ||
  (['disclosure','toggle'].includes(step?.kind) && typeof step.open==='boolean') ||
  (['range','select'].includes(step?.kind) && integer(step.position,1,257))).map(({kind,position,open,reason,tag})=>
    publicStep({kind,position,open,reason,tag})):[];
const reasons=new Set(['secure-context','unstable','unsafe','covered','unconfirmed','blocked','unsupported','shadow','exception','timeout','manual','ambiguous','missing','hidden','changed','stale','unverified']);
function query(job,command,saved=null){
  return runStudioPage(job,workflowPage,frame=>[job.origin,command,job.token,frame,saved],
    command==='record'||command==='test');
}
export async function workflowRequest(ctx,{action}){
  const {tabId,origin}=ctx;
  let job=jobs.get(tabId);
  if(job && (!jobs.owns(job,ctx) || !jobs.live(job))){
    await jobs.stop(tabId);
    job=null;
  }
  if(action==='workflow:stop'){
    if(job)await jobs.stop(tabId);
    return {state:'idle'};
  }
  if(!await activeCaptureTab(tabId,origin))return {state:'stale'};
  const storage=key(origin);
  if(action==='workflow:list'){
    const saved=recipe(await readLocal(storage));
    return {state:'idle',steps:saved?publicSteps(saved.items):[]};
  }
  if(action==='workflow:record' || action==='workflow:test'){
    if(job)return {state:'busy'};
    const testing=action==='workflow:test';
    const saved=testing?recipe(await readLocal(storage)):null;
    if(testing && !saved)return {state:'empty'};
    const {job:started,response}=await jobs.start(ctx,{},job=>query(job,testing?'test':'record',saved),
      answer=>!testing && answer.result?.state==='recording');
    const result=response?.result;
    if(started)return {state:'recording',steps:[]};
    if(!response)return {state:'stale'};
    const results=Array.isArray(result?.results) && result.results.length<=8 &&
      result.results.every(state=>state==='applied'||state==='unchanged')?result.results:[];
    if(testing && result?.state==='passed' && results.length===saved.items.length)
      return {state:'passed',total:saved.items.length,results};
    return {state:'blocked',results,...(integer(result?.index,0,7)?{index:result.index}:{}),
      ...(reasons.has(result?.reason)?{reason:result.reason}:{})};
  }
  if(!job)return {state:'stale'};
  if(!['workflow:state','workflow:save'].includes(action))throw Error('Unknown Workflow request.');
  const result=(await query(job,action==='workflow:state'?'read':'save').catch(()=>null))?.result;
  if(!jobs.current(job) || !await activeCaptureTab(tabId,origin))return {state:'stale'};
  if(result?.state==='recording')return {state:'recording',steps:publicDraft(result.steps),limited:result.limited===true};
  if(['empty','limit','settling'].includes(result?.state))return {state:result.state};
  if(result?.state==='saved'){
    const validated=recipe(result.recipe);
    if(validated){
      await navigator.locks.request(storage,()=>{
        if(!jobs.current(job))return;
        return chrome.storage.local.set({[storage]:validated});
      });
      if(jobs.current(job)){
        jobs.clear(job);
        return {state:'saved',steps:publicSteps(validated.items)};
      }
    }
  }
  if(jobs.current(job))await jobs.stop(tabId);
  return {state:'stale'};
}
