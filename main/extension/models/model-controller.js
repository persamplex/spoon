import {changeModels,modelName,publicModel,readModels} from './model-store.js';
import {modelPage} from './model-page.js';
import {runStudioPage} from '../shared/studio-recording.js';
import {captureAdapter} from '../shared/studio-capture.js';

const jobs=captureAdapter('model',job=>run(job,'cancel'));
const ids=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const reply=(state,message)=>({state,message});
const stopped=reply('idle','Recording canceled. No new selection was saved.');
const unavailable=reply('failed','The page changed. Start again from Studio.');
const unverified=reply('failed','Recording expired. Record the steps again.');

function run(job,command,recipe=null) {
  return runStudioPage(job,modelPage,frame=>[job.origin,command,job.token,recipe,frame],
    command==='start'||command==='replay');
}

const stopModelObservation=jobs.stop;

async function start(context,model,kind) {
  await stopModelObservation(context.tabId);
  if(model.mode==='none')return reply('skipped','No model selection: Spoon did not change the website.');
  if(kind==='testing'&&!model.recipe)return reply('failed','Record the steps first.');
  const testing=kind==='testing';
  const {job,response}=await jobs.start(context,
    {modelId:model.id,name:model.name,kind,proofKind:testing?model.recipe.proof?.kind:null},
    job=>run(job,testing?'replay':'start',testing?model.recipe:null),
    answer=>answer.result?.state==='waiting');
  if(testing&&response?.result?.state==='failed')return replayFailure(response.result);
  if(!job)return unavailable;
  return pending(kind);
}

function pending(kind,value) {
  if(kind==='testing')return reply(kind,value?.step
    ? 'Step '+value.index+' of '+value.total+': '+value.step+'.'
    : 'Starting recorded steps…');
  return {...reply(kind,'Click the page in order, then choose Save steps.'),steps:value?.steps??[]};
}

function replayFailure({cause,index,step}) {
  const hint={
    unstable:'No unique target could be recorded.',
    unconfirmed:'The target did not receive the click.',
    'picker-missing':'The expected picker did not appear after the click.',
    changed:'The recorded choice or picker changed.',
    unverified:'The recorded result was not observed.',
    exception:'The control raised an error during Test.',
    limit:'Recording stopped at the eight-step limit.',
    recapture:'Record the chooser again, starting with it closed.',
    ambiguous:'More than one control matched.',
    missing:'The recorded control was not found.',
    'hidden':'The recorded control exists but is not rendered for interaction.',
    covered:'The control is covered or off-screen. Move Studio if it is in the way.',
    timeout:'The site did not show the expected state.',
    unsafe:'This control is not eligible for replay.',
    stale:'The tab, page or Studio changed.'
  }[cause]||cause||'Test could not continue.';
  return reply('failed',step?'Step '+index+' ('+step+'): '+hint:hint);
}

async function progress(context,model,finish=false) {
  const job=jobs.get(context.tabId);
  if(!jobs.owns(job,context) || job.modelId!==model.id)return reply('idle','');
  if(job.done)return job.done;
  if(!jobs.live(job)){await stopModelObservation(context.tabId,context.nonce);return unverified;}
  let observed;
  if(finish && job.kind!=='recording')return unavailable;
  try { observed=await run(job,finish?'finish':'read'); }
  catch { return job.done=unavailable; }
  if(!jobs.current(job))return unavailable;
  const value=observed?.result;
  if(value?.state==='waiting')return pending(job.kind,value);
  const log=value?.diagnostic && job.kind==='testing'?JSON.stringify({operation:'model-replay',status:value.state,
    total:value.total,cause:value.cause,...value.diagnostic},null,2):null;
  if(value?.state==='failed' && value.cause)return job.done={...replayFailure(value),steps:value.steps,log};
  if(value?.state==='verified'){
    if(job.kind==='testing' && job.proofKind==='clicks')
      return job.done={...reply('passed','Replayed '+value.total+' steps. Check the selection on the site.'),log};
    if(job.kind==='testing')return job.done=reply('passed',job.proofKind==='range'
      ?'Replay passed. The site reports the recorded setting as active.'
      :'Replay passed. The site marks the recorded model as selected.');
    return job.done=await changeModels(context.origin,items=>{
      if(!jobs.current(job))return unavailable;
      const current=items.find(item=>item.id===model.id);
      if(!current || current.name!==job.name || current.mode!=='recorded')return unavailable;
      current.recipe=value.recipe;
      return {...reply('recorded','Steps saved.'),hasRecipe:true,steps:value.steps};
    });
  }
  return job.done=value?.state==='expired'?unverified:unavailable;
}

export async function modelRequest(context,message) {
  const {origin,tabId}=context;
  const {action,id}=message;
  if(action==='models:list')return {models:(await readModels(origin)).map(publicModel)};
  if(action==='models:save'){
    const {mode}=message;
    if(!['none','recorded'].includes(mode) || (id!==undefined&&!ids.test(id)))throw Error('Invalid model.');
    const name=modelName(message.name);
    await stopModelObservation(tabId);
    return changeModels(origin,items=>{
      const previous=id&&items.find(item=>item.id===id);
      if(id&&!previous)throw Error('Model not found.');
      if(!previous&&items.length>=24)throw Error('This site already has 24 models.');
      if(items.some(item=>item.id!==id&&item.name===name))throw Error('This model name already exists.');
      const current={id:id??crypto.randomUUID(),name,mode};
      if(previous?.name===name && previous.mode===mode && previous.recipe)current.recipe=previous.recipe;
      if(previous)items.splice(items.indexOf(previous),1,current);
      else items.push(current);
      return publicModel(current);
    });
  }
  if(typeof id!=='string' || !ids.test(id))throw Error('Choose a model.');
  const model=(await readModels(origin)).find(item=>item.id===id);
  if(!model)throw Error('Model not found.');
  if(action==='models:remove'){
    await stopModelObservation(tabId);
    return changeModels(origin,items=>{
      const index=items.findIndex(item=>item.id===id);
      if(index<0)throw Error('Model not found.');
      items.splice(index,1);
      return true;
    });
  }
  if(action==='models:record')return start(context,model,'recording');
  if(action==='models:test')return start(context,model,'testing');
  if(action==='models:state'||action==='models:finish')return progress(context,model,action==='models:finish');
  if(action==='models:stop'){
    const job=jobs.get(tabId);
    if(jobs.owns(job,context) && job.modelId===id){
      if(job.done)return job.done;
      await stopModelObservation(tabId,context.nonce);
    }
    return stopped;
  }
  throw Error('Unknown model request.');
}
