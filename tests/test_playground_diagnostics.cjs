const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const src=fs.readFile(path.join(__dirname,'../main/extension/playground-diagnostics.js'),'utf8');
const use=async()=>import('data:text/javascript;base64,'+Buffer.from(await src).toString('base64'));

test('readiness emits only known, changed decisions and does not report every poll',async()=>{
  const {createPlaygroundReadinessObserver}=await use();
  let time=10000;
  const observe=createPlaygroundReadinessObserver(()=>time);
  const rows=[], deliver=record=>rows.push(record);
  assert.equal(observe(deliver,'binding','eligible'),true);
  for(let i=0;i<100;i++)assert.equal(observe(deliver,'binding','eligible'),false);
  assert.equal(observe(deliver,'binding','session-changed'),false);
  time+=5000;
  assert.equal(observe(deliver,'binding','session-changed'),true);
  assert.equal(observe(deliver,'transport','poll-acknowledged'),true);
  time+=60000;
  assert.equal(observe(deliver,'transport','poll-acknowledged'),false);
  assert.equal(observe(deliver,'transport','https://private.example/password'),false);
  assert.equal(observe(deliver,'secret name','eligible'),false);
  await Promise.resolve();
  assert.deepEqual(rows.map(({operation,state,reason,detail})=>[operation,state,reason,detail.stage]),[
    ['playground:readiness','passed','eligible','binding'],
    ['playground:readiness','blocked','session-changed','binding'],
    ['playground:readiness','passed','poll-acknowledged','transport']
  ]);
});

test('completed dispatch reports only bounded allowlisted phases and opaque correlation',async()=>{
  const {reportPlaygroundJob}=await use();
  const rows=[], deliver=row=>rows.push(row);
  const id='a'.repeat(32);
  assert.equal(reportPlaygroundJob(deliver,'private-job', 'answered'),false);
  assert.equal(reportPlaygroundJob(deliver,id,'private-result'),false);
  assert.equal(reportPlaygroundJob(deliver,id,'answered',{duration:5,
    prompt:'never-store-this',steps:[
      {phase:'locate',elapsedMs:1,input:'passed',send:'private text',answer:'missing',name:'secret'},
      {phase:'not-allowlisted',elapsedMs:2,outcome:'passed'},
      {phase:'reply',elapsedMs:3,outcome:'matched',text:'private response',echoRows:2,echoEligible:1,echoPublic:1,echoExact:1,echoReason:'echo-not-public'},
      ...Array.from({length:30},()=>({phase:'echo',elapsedMs:4,outcome:'matched'}))
    ]}),true);
  await Promise.resolve();
  assert.equal(rows.length,1);
  assert.equal(rows[0].detail.jobId,id);
  assert.equal(rows[0].detail.steps[0].send,undefined);
  assert.equal(rows[0].detail.steps[0].answer,'missing');
  assert.equal(rows[0].detail.steps[1].phase,'reply');
  assert.equal(rows[0].detail.steps[1].echoExact,1);
  assert.equal(rows[0].detail.steps[1].echoReason,'echo-not-public');
  assert.equal(rows[0].detail.steps.length,11);
  assert.doesNotMatch(JSON.stringify(rows),/private|never-store|secret/);
});

test('terminal dispatch carries typed observations and discards private or forged evidence',async()=>{
  const {reportPlaygroundJob}=await use();
  const rows=[];
  const id='b'.repeat(32);
  assert.equal(reportPlaygroundJob(row=>rows.push(row),id,'blocked',{duration:15,steps:[
    {phase:'insert',outcome:'blocked',elapsedMs:15,cause:'send-still-disabled',
     inputMatches:true,sendDisabled:true,destinationAllowed:true,dispatchAttempted:false,
     documentFocused:'private-value',sendSurface:'exposed',inputSurface:'private-selector',
     prompt:'private-prompt',outerHTML:'private-markup'}
  ]}),true);
  await Promise.resolve();
  const [detail]=rows[0].detail.steps;
  assert.equal(detail.cause,'send-still-disabled');
  assert.equal(detail.destinationAllowed,true);
  assert.equal(detail.dispatchAttempted,false);
  assert.equal(detail.sendSurface,'exposed');
  assert.doesNotMatch(JSON.stringify(rows),/private/);
});

test('confirmed dispatch without a publicly rendered reply retains separate outcome and modal evidence',async()=>{
  const {reportPlaygroundJob}=await use();
  const out=[];
  const id='5'.repeat(32);
  assert(reportPlaygroundJob(row=>out.push(row),id,'sent-but-reply-unavailable',{duration:5000,steps:[
    {phase:'echo',outcome:'matched',elapsedMs:30},
    {phase:'reply',outcome:'dialog-observed',elapsedMs:80},
    {phase:'reply',outcome:'sent-but-reply-unavailable',cause:'reply-not-publicly-rendered',
      replyGate:'native-modal',dispatchAttempted:true,elapsedMs:4999,raw:'never log this answer'}
  ]}));
  await Promise.resolve();
  assert.equal(out[0].state,'sent-but-reply-unavailable');
  assert.equal(out[0].detail.steps[1].outcome,'dialog-observed');
  assert.equal(out[0].detail.steps[2].replyGate,'native-modal');
  assert.equal(out[0].detail.steps[2].cause,'reply-not-publicly-rendered');
  assert.doesNotMatch(JSON.stringify(out),/never log/);
});

test('dispatch provenance and only bounded counts are emitted',async()=>{
  const {reportPlaygroundJob}=await use();
  const original=globalThis.chrome;
  globalThis.chrome={runtime:{getManifest:()=>({version:'0.0.65',name:'private label'})}};
  try{
    const rows=[];
    assert(reportPlaygroundJob(row=>rows.push(row),'2'.repeat(32),'input-mismatch',{duration:15,steps:[
      {phase:'insert',outcome:'input-mismatch',elapsedMs:15,requestedLines:2,observedLines:1,
       paragraphCount:0,breakCount:1000,blankLines:1,renderedLines:2,inputKind:'p',layoutChoice:'inline-pre-wrap',shape:'private'}
    ]}));
    await Promise.resolve();
    assert.equal(rows[0].detail.build,'0.0.65');
    const [step]=rows[0].detail.steps;
    assert.equal(step.requestedLines,2);
    assert.equal(step.observedLines,1);
    assert.equal(step.paragraphCount,0);
    assert.equal(step.breakCount,undefined);
    assert.equal(step.blankLines,1);
    assert.equal(step.renderedLines,2);
    assert.equal(step.inputKind,'p');
    assert.equal(step.layoutChoice,'inline-pre-wrap');
    assert.doesNotMatch(JSON.stringify(rows),/private/);
  }finally{if(original===undefined)delete globalThis.chrome;else globalThis.chrome=original;}
});
