const assert = require('node:assert/strict');
const fs = require('node:fs');
const {test} = require('node:test');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../main/extension/shared/studio-recording.js'), 'utf8');
const load = () => import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));

test('Studio captures trusted gestures for one document, with one active listener set', async () => {
  const {runStudioRecordingPage} = await load();
  const installed = [];
  class Target {
    listeners = new Map();
    addEventListener(type, cb, {signal}) {
      assert(!this.listeners.has(type), 'Duplicate listener: '+type);
      this.listeners.set(type, cb);
      signal.addEventListener('abort', () => this.listeners.delete(type), {once:true});
    }
    emit(type, target, attrs={}) {
      this.listeners.get(type)?.({isTrusted:true,composedPath:()=>[target],...attrs});
    }
  }
  global.document = Object.assign(new Target(), {visibilityState:'visible'});
  global.window = global.top = global.self = new Target();
  global.location = {origin:'https://fixture.test',href:'https://fixture.test/chat'};
  global.Element = class {
    constructor(tag, root=global.document) { this.tag=tag;this.root=root; }
    matches(selector) { return selector.split(',').includes(this.tag); }
    getRootNode() { return this.root; }
  };
  function pageAction() {}
  global.chrome = {scripting:{async executeScript({target,func,args}) {
    installed.push(target);
    return [{frameId:0,documentId:'approved-doc',result:func===pageAction || func(...args)}];
  }}};
  const seen=[];
  let session;
  try {
    assert.deepEqual(await runStudioRecordingPage(9,null,pageAction,['https://other.test'],true),[]);
    assert.equal(global.spoonStudioRecording,undefined);
    await runStudioRecordingPage(9,null,pageAction,[location.origin],true);
    assert.deepEqual(installed.slice(-2),[{tabId:9,frameIds:[0]},{tabId:9,documentIds:['approved-doc']}]);
    const input=new Element('textarea');
    const radio=new Element('input[type="range"]');
    const foreign=new Element('button',{});
    session=spoonStudioRecording.open({point:()=>seen.push('point'),invalid:reason=>seen.push(reason)});
    document.emit('pointermove',input,{isTrusted:false});
    document.emit('pointermove',foreign);
    for(let i=0;i<1000;i++) document.emit('pointermove',input);
    document.emit('focusin',radio);
    document.emit('keydown',input,{key:'Tab'});
    document.emit('focusin',radio);
    assert.deepEqual(seen,['point','point']);
    session=spoonStudioRecording.open({
      activate:(el,kind)=>seen.push(kind),
      value:()=>seen.push('value'),
      invalid:reason=>seen.push(reason)
    });
    document.emit('click',input,{isTrusted:false});
    document.emit('keydown',input,{key:'a'});
    document.emit('keydown',input,{key:'Enter',repeat:true});
    document.emit('keydown',input,{key:'Enter'});
    document.emit('input',input);
    document.emit('input',radio);
    assert.deepEqual(seen,['point','point','stale','keyboard','value']);
    location.href+='#new';
    window.emit('hashchange',window);
    assert.equal(seen.at(-1),'stale');
    assert.equal(session.current(),false);
    assert.equal(document.listeners.size+window.listeners.size,0);
  } finally { session?.close(); }
});

test('Replay issues one action per step, waits for proof and stops on the exact failure',async()=>{
  const {runStudioRecordingPage}=await load();
  const origin='https://studio.test';
  global.document={visibilityState:'visible'};
  global.self=global.top={};
  global.location={origin};
  delete global.spoonStudioRecording;
  global.chrome={scripting:{executeScript:async({func,args})=>
    [{frameId:0,documentId:'test',result:func(...args)}]}};
  await runStudioRecordingPage(1,null,()=>true,[origin],true);
  const {step,replay,manual,nativeGestures}=spoonStudioRecording;
  const calls=[];
  let ready=false;
  const plan=[step('open'),step('toggle'),step('locate')];
  const adapter={
    name:item=>item.kind,
    perform(item){
      calls.push(item.kind);
      return item.kind==='toggle'?'ambiguous':'issued';
    },
    verify(){return ready?'done':{wait:'unverified'};}
  };
  const runner=replay(plan,()=>true,adapter);
  await Promise.all([runner.advance(),runner.advance()]);
  assert.equal((await runner.advance()).index,1);
  ready=true;
  assert.equal((await runner.advance()).index,2);
  const failure=await runner.advance();
  assert.equal(failure.cause,'ambiguous');
  assert.equal(failure.index,2);
  assert.deepEqual(failure.results,['applied']);
  assert.equal((await runner.advance()).state,'failed');
  assert.deepEqual(calls,['open','toggle']);
  assert.equal((await replay([manual('unsupported')],()=>true,adapter).run()).cause,'unsupported');
  const uncertain=replay(plan,()=>true,{...adapter,perform(){calls.push('attempt');throw Error();}});
  assert.equal((await uncertain.run()).cause,'exception');
  await uncertain.advance();
  assert.deepEqual(calls,['open','toggle','attempt']);
  const gestures=nativeGestures(),control={};
  const first=gestures.record(control,'click',()=>step('select'));
  assert.equal(gestures.record(control,'change',()=>step('select')),first);
  const next=gestures.record(control,'click',()=>step('select'));
  assert.notEqual(next,first);
  assert.notEqual(gestures.record(control,'click',()=>step('select')),next);
});

test('Direct steps bind the actual click without a picker role or a page-text payload',async()=>{
  const {runStudioRecordingPage}=await load();
  const origin='https://studio.test';
  global.self=global.top={};
  global.location={origin};
  const nodes=[];
  global.document={visibilityState:'visible',querySelector:()=>null,getElementsByTagName:()=>nodes};
  delete global.spoonStudioRecording;
  global.chrome={scripting:{executeScript:async({func,args})=>
    [{frameId:0,documentId:'test',result:func(...args)}]}};
  await runStudioRecordingPage(1,null,()=>true,[origin],true);
  const el={
    localName:'span',isConnected:true,textContent:'Local chooser text',
    getRootNode:()=>document,closest:()=>null,matches:()=>false,getAttribute:()=>null,
    getClientRects:()=>[{}],checkVisibility:()=>true,querySelector:()=>null
  };
  nodes.push(el);
  const row=spoonStudioRecording.captureClick(el,true);
  const saved=await row.seal();
  assert.equal(saved.kind,'click');
  assert.equal(saved.proof.pointer,true);
  assert.equal(saved.target.tag,'span');
  assert.match(saved.target.hash,/^[a-f0-9]{64}$/);
  assert(!JSON.stringify(saved).includes(el.textContent));
  nodes.push({...el});
  const adapter=spoonStudioRecording.clickAdapter();
  assert.equal(await adapter.perform(saved,0,()=>true),'ambiguous');
  nodes.length=0;
  assert.deepEqual(await adapter.perform(saved,0,()=>true),{wait:'missing'});
});

test('Repeated controls use combined row and label evidence, independent of order',async()=>{
  const {runStudioRecordingPage}=await load();
  const origin='https://studio.test';
  global.self=global.top={};
  global.location={origin};
  let scans=0;
  const nodes=[];
  global.document={visibilityState:'visible',querySelector:()=>null,getElementsByTagName:()=>{scans++;return nodes;}};
  delete global.spoonStudioRecording;
  global.chrome={scripting:{executeScript:async({func,args})=>
    [{frameId:0,documentId:'test',result:func(...args)}]}};
  await runStudioRecordingPage(1,null,()=>true,[origin],true);
  const control=(name,label)=>({
    localName:'button',isConnected:true,textContent:label,
    parentElement:{localName:'div',textContent:'Actions',getAttribute:()=>null,
      parentElement:{localName:'section',textContent:name,getAttribute:()=>null}},
    getRootNode:()=>document,closest:()=>null,matches:()=>false,getAttribute:()=>null,
    getClientRects:()=>[{}],checkVisibility:()=>true,querySelector:()=>null
  });
  for(const name of ['Alpha','Beta'])for(const label of ['Pick','More'])nodes.push(control(name,label));
  const recorder=spoonStudioRecording;
  const saved=await recorder.captureClick(nodes[2]).seal();
  assert.equal(scans,1);
  assert.equal(saved.target.key,'text+2:text');
  assert.doesNotMatch(JSON.stringify(saved),/Beta|Pick/);
  nodes.reverse();
  const copy=control('Beta','Pick');
  // Insert a duplicate while the asynchronous digest is pending.
  const pending=recorder.clickAdapter().perform(saved,0,()=>true);
  nodes.push(copy);
  assert.equal(await pending,'ambiguous');
  assert.equal(recorder.captureClick(copy).reason,'ambiguous');
  assert.equal(await recorder.clickAdapter().perform(saved,0,()=>true),'ambiguous');
  nodes.pop();
  nodes.splice(1,1);
  const adapter=recorder.clickAdapter();
  assert.deepEqual(await adapter.perform(saved,0,()=>true),{wait:'missing'});
  assert.deepEqual(adapter.diagnostics(),{
    hints:['text','2:text'],candidates:3,comparable:3,exact:0,visible:0,reason:'signature-not-found'
  });
  const result=await recorder.replay([saved],()=>true,{name:()=> 'Click button',...adapter}).run();
  assert.equal(result.cause,'missing');
  assert.equal(result.diagnostic.steps[0].dispatched,false);
  assert.ok(result.diagnostic.steps[0].locateAttempts>0);
  assert.equal(result.diagnostic.steps[0].lastLookup.reason,'signature-not-found');
  assert.equal(result.diagnostic.steps[0].lastLookup.scope,'same-tag-only');
  assert.equal(result.diagnostic.steps[0].lastLookup.controls.length,2);
  assert.equal(result.diagnostic.steps[0].lastLookup.controls[0].target.tag,'button');
  const hidden=control('Beta','Pick');
  const neighbor=control('Beta','Secret label');
  hidden.closest=selector=>selector.includes('[aria-hidden=true]')?hidden.parentElement:null;
  hidden.parentElement.children=[hidden,neighbor];
  neighbor.matches=selector=>selector.startsWith('button,');
  nodes.push(hidden);
  assert.deepEqual(await adapter.perform(saved,0,()=>true),{wait:'hidden'});
  const report=adapter.diagnostics(true);
  assert.equal(report.scope,'exact');
  assert.deepEqual(report.controls[0].target.reasons,['aria-hidden']);
  assert.equal(report.controls[0].nearby[0].state,'visible');
  assert.doesNotMatch(JSON.stringify(report),/Secret|Pick|Beta/);
  assert.doesNotMatch(JSON.stringify(result.diagnostic),/Beta|Pick|[a-f0-9]{64}/);
});

test('Shared Studio page entrypoint binds frame and rejects invalid injection results', async () => {
  const {runStudioPage}=await load();
  const job={tabId:12,documentId:'doc',nonce:'studio',origin:'https://fixture.test'};
  let response={frameId:0,documentId:'doc',result:{state:'passed'}};
  const calls=[];
  global.chrome={
    runtime:{getURL:path=>'chrome-extension://fixture/'+path},
    scripting:{executeScript:async call=>{calls.push(call);return [response];}}
  };
  try {
    const page=()=>{};
    assert.equal(await runStudioPage(job,page,frame=>[job.origin,frame]),response);
    assert.deepEqual(calls[0].target,{tabId:12,documentIds:['doc']});
    assert.deepEqual(calls[0].args,[job.origin,'chrome-extension://fixture/studio.html#studio']);
    response={frameId:1,documentId:'doc'};
    assert.equal(await runStudioPage(job,page,()=>[]),null);
    response={frameId:0};
    assert.equal(await runStudioPage(job,page,()=>[]),null);
  } finally {delete global.chrome;}
});

test('Shared native write preserves event order, composition and each verification policy',async()=>{
  const {runStudioRecordingPage}=await load();
  const origin='https://native.test';
  global.document={visibilityState:'visible'};
  global.self=global.top={};
  global.location={origin};
  delete global.spoonStudioRecording;
  global.chrome={scripting:{executeScript:async({func,args})=>
    [{frameId:0,documentId:'native',result:func(...args)}]}};
  try {
    await runStudioRecordingPage(1,null,()=>true,[origin],true);
    const {writeControl}=spoonStudioRecording;
    const calls=[];
    const el={isConnected:true,dispatchEvent:event=>calls.push([event.type,event.bubbles,event.composed])};
    const write=()=>calls.push('write');
    writeControl(el,write,()=>true);
    assert.deepEqual(calls.splice(0),['write',['input',true,false],['change',true,false]]);
    writeControl(el,write,()=>true,true);
    assert.deepEqual(calls.splice(0),['write',['input',true,true],['change',true,false]]);
    writeControl(el,write,()=>true,false,()=>false);
    assert.deepEqual(calls.splice(0),['write',['input',true,false]]);
    writeControl(el,write,()=>false,false,()=>{throw Error('must not verify stale control');});
    assert.deepEqual(calls.splice(0),['write',['input',true,false]]);
    el.isConnected=false;
    writeControl(el,write,()=>true,false,()=>{throw Error('must not verify detached control');});
    assert.deepEqual(calls,['write',['input',true,false]]);
  } finally {delete global.spoonStudioRecording;delete global.chrome;}
});
