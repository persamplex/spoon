const {readFileSync,mkdtempSync,writeFileSync,mkdirSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const src=join(__dirname,'../main/extension');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('Studio trace outbox survives an offline period and dequeues matching acknowledgments only',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'spoon-trace-'));
  const storage=new Map();
  const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:(_key,fn)=>fn()}}});
  global.chrome={storage:{local:{
    get:async key=>({[key]:structuredClone(storage.get(key))}),
    set:async changes=>{for(const [k,v] of Object.entries(changes))storage.set(k,structuredClone(v));}
  }}};
  const socket={sent:[],send(wire){this.sent.push(JSON.parse(wire));}};
  try{
    mkdirSync(join(dir,'shared'));writeFileSync(join(dir,'package.json'),'{"type":"module"}');
    for(const f of ['studio-trace-client.js','shared/studio-storage.js'])writeFileSync(join(dir,f),readFileSync(join(src,f)));
    await import(pathToFileURL(join(dir,'studio-trace-client.js')).href);
    const client=global.spoonTraceTransport;
    for(let i=0;i<35;i++)await client.queue({operation:'models:test',duration:i});
    assert.equal(storage.get('spoon.trace-outbox.v1').length,32);
    assert.equal(await client.queue({operation:'models:test',detail:'x'.repeat(8200)}),false);
    assert.equal(socket.sent.length,0);
    client.connect(socket);
    for(let i=0;i<30 && !socket.sent.length;i++)await pause(10);
    assert.equal(socket.sent.length,1);
    const first=socket.sent[0].trace;
    assert.equal(first.duration,3);
    await client.reply(socket,{id:'wrong'});
    assert.equal(storage.get('spoon.trace-outbox.v1').length,32);
    await client.reply(socket,{id:first.id,trace_id:'stored'});
    assert.equal(storage.get('spoon.trace-outbox.v1').length,31);
    client.disconnect(socket);
  }finally{
    global.spoonTraceTransport?.disconnect(socket);
    delete global.spoonTraceTransport;delete global.chrome;
    if(navigatorDescriptor)Object.defineProperty(globalThis,'navigator',navigatorDescriptor);
    else delete global.navigator;
    rmSync(dir,{recursive:true,force:true});
  }
});
