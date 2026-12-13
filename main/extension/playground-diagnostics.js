// Readiness is transition-only; routine heartbeat and job polls are not trace rows.
const stages=new Set(['publication','binding','transport','frame']);
const reasons=new Set([
  'publication-acknowledged','publication-missing','binding-stale','permission-revoked','origin-changed',
  'session-changed','session-missing','operation-busy','model-changed','tab-inactive','window-unfocused',
  'frame-unfocused','frame-active','document-hidden','document-frozen','studio-minimized','studio-closed','socket-unavailable',
  'poll-unacknowledged','poll-acknowledged','eligible','standby','unarmed','unsupported'
]);
const ready=new Set(['publication-acknowledged','frame-active','poll-acknowledged','eligible']);
const jobStates=new Set(['answered','blocked','stale','unsupported','draft-present','draft-unsupported','input-mismatch','send-disabled','answer-timeout','sent-no-reply','sent-but-reply-unavailable','send-unconfirmed']);
const jobPhases=new Set(['target','locate','insert','dispatch','echo','reply']);
const outcomes=new Set(['passed','attempted','matched','blocked','stale','unsupported','answer-timeout',
  'send-unconfirmed','sent-no-reply','sent-but-reply-unavailable','dialog-observed','draft-present','draft-unsupported','input-mismatch','send-disabled','missing','hidden','disabled','ambiguous','wrong-kind','not-configured']);
const safeCode=value=>outcomes.has(value)?value:undefined;
const causes=new Set([
  'blocked','exception','reply-observation-stopped','echo-ambiguous','answer-too-large','reply-not-publicly-rendered','no-fresh-reply','echo-marker-missing','echo-not-fresh','echo-not-public','echo-text-mismatch','echo-replaced','mapping-unavailable','different-destination','unsupported-editor','single-line-input','editor-unsettled','answer-busy',
  'element-blocked','native-modal','aria-modal','modal-has-focus','modal-covers-target','target-inside-dialog','page-declared-block',
  'location-changed','document-hidden','document-frozen','window-unfocused','studio-unavailable','human-edit','input-replaced','send-replaced',
  'input-binding-changed','send-binding-changed',
  'write-normalized','write-changed','draft-not-written','send-still-disabled','input-disabled','input-covered',
  'send-covered','input-not-interactive','send-not-interactive','insert-check-failed','interaction-blocked'
]);
const shapeKeys=['requestedLines','observedLines','paragraphCount','breakCount','renderedLines','blankLines','echoRows','echoEligible','echoPublic','echoExact'];
const inputKinds=new Set(['input','textarea','div','p','span']);
const layouts=new Set(['native-layout','plain-text','paragraph-layout','line-break-layout','inline-pre-wrap','unsupported-layout']);
const surfaces=new Set(['exposed','offscreen','obscured']);
const flags=['documentVisible','documentFocused','studioAvailable','inputConnected','inputFocused','sendConnected',
  'sendDisabled','inputHasText','inputMatches','inputEverMatched','inputNormalized','destinationAllowed','dispatchAttempted'];

function submit(deliver,record){
  if(typeof deliver!=='function')return;
  void Promise.resolve().then(()=>deliver(record)).catch(()=>{});
}

export function createPlaygroundReadinessObserver(now=Date.now){
  const reported=new Map();
  return (deliver,stage,reason)=>{
    if(!stages.has(stage)||!reasons.has(reason)||typeof deliver!=='function')return false;
    const timestamp=now(), previous=reported.get(stage);
    if(previous&&(previous.reason===reason||timestamp-previous.timestamp<5000))return false;
    reported.set(stage,{reason,timestamp});
    submit(deliver,{operation:'playground:readiness',state:ready.has(reason)?'passed':'blocked',
      reason,started:timestamp,duration:0,detail:{stage}});
    return true;
  };
}

export const observePlaygroundReadiness=createPlaygroundReadinessObserver();

export function reportPlaygroundJob(deliver,jobId,state,diagnostics={}){
  if(typeof jobId!=='string'||!/^[a-f0-9]{32}$/.test(jobId)||!jobStates.has(state))return false;
  const raw=diagnostics?.steps, duration=diagnostics?.duration;
  const steps=Array.isArray(raw)?raw.slice(0,12).flatMap(step=>{
    if(!step||!jobPhases.has(step.phase)||!Number.isInteger(step.elapsedMs)||step.elapsedMs<0||step.elapsedMs>60000)return [];
    return [{phase:step.phase,elapsedMs:step.elapsedMs,outcome:safeCode(step.outcome),
      input:safeCode(step.input),send:safeCode(step.send),answer:safeCode(step.answer),
      cause:causes.has(step.cause)?step.cause:undefined,
      inputKind:inputKinds.has(step.inputKind)?step.inputKind:undefined,
      layoutChoice:layouts.has(step.layoutChoice)?step.layoutChoice:undefined,
      echoReason:causes.has(step.echoReason)?step.echoReason:undefined,
      replyGate:causes.has(step.replyGate)?step.replyGate:undefined,
      inputSurface:surfaces.has(step.inputSurface)?step.inputSurface:undefined,
      sendSurface:surfaces.has(step.sendSurface)?step.sendSurface:undefined,
      ...Object.fromEntries(shapeKeys.filter(key=>Number.isInteger(step[key])&&step[key]>=0&&step[key]<=128).map(key=>[key,step[key]])),
      ...Object.fromEntries(flags.filter(key=>typeof step[key]==='boolean').map(key=>[key,step[key]]))}];
  }):[];
  const elapsed=Number.isInteger(duration)&&duration>=0&&duration<=60000?duration:0;
  const version=globalThis.chrome?.runtime?.getManifest?.().version;
  const build=typeof version==='string'&&/^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(version)?version:undefined;
  submit(deliver,{operation:'playground:dispatch',state,reason:state,started:Date.now()-elapsed,duration:elapsed,
    detail:{jobId,steps,build}});
  return true;
}
