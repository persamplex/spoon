const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const source=fs.readFileSync(path.join(__dirname,'../main/extension/shared/studio-storage.js'),'utf8');
test('Studio configuration keeps keys, lock scope, mutation results and failure semantics',async()=>{
  const {readLocal,updateLocal}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  const calls=[],data={models:[{id:'one'}],other:42};
  global.chrome={storage:{local:{
    async get(key){calls.push('read:'+key);return {[key]:structuredClone(data[key])};},
    async set(values){calls.push('write:'+Object.keys(values)[0]);Object.assign(data,structuredClone(values));}
  }}};
  const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{async request(key,fn){
    calls.push('lock:'+key);return fn();
  }}}});
  try {
    const result=await updateLocal('models',()=>readLocal('models'),items=>{items.push({id:'two'});return 'saved';});
    assert.equal(result,'saved');
    assert.deepEqual(calls.splice(0),['lock:models','read:models','write:models']);
    assert.deepEqual(data,{models:[{id:'one'},{id:'two'}],other:42});
    await assert.rejects(updateLocal('models',()=>readLocal('models'),()=>{throw Error('invalid');}),/invalid/);
    assert.deepEqual(calls,['lock:models','read:models']);
    assert.equal(await readLocal('missing'),undefined);
  }finally{
    delete global.chrome;
    if(original)Object.defineProperty(globalThis,'navigator',original);
    else delete global.navigator;
  }
});
