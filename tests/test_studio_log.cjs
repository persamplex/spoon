const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const source=readFileSync(join(__dirname,'../main/extension/shared/studio-log.js'));
const load=()=>import('data:text/javascript;base64,'+source.toString('base64'));

test('Studio log links asynchronous Model Test results and exports explicit operations only',async()=>{
  const {createStudioLog}=await load();
  const replies=[
    {state:'testing'},
    {state:'testing',message:'private-page-text'},
    {state:'failed',message:'private-page-text',log:'{"operation":"model-replay","cause":"missing"}'},
    {state:'validated',log:'{"completed":1,"attempted":1}'},
    {state:'passed',results:['applied','unchanged']}
  ];
  const log=createStudioLog(async()=>replies.shift(),{version:'fixture'});
  const model={id:'private-model',name:'private-name'};
  await log.request('models:test',model);
  await log.request('models:state',model);
  await log.request('models:state',model);
  await log.request('elements:validate',{nonce:'private-nonce'});
  await log.request('workflow:test');
  const raw=log.exportLog(), data=JSON.parse(raw);
  assert.doesNotMatch(raw,/private/);
  assert.equal(data.events.length,6);
  assert.equal(data.events[0].run,data.events[1].run);
  assert.equal(data.events[1].detail.cause,'missing');
  assert.equal(data.events[3].detail.completed,1);
  assert.deepEqual(data.events[5].results,['applied','unchanged']);
});
test('Studio log caps history and does not include raw errors',async()=>{
  const {createStudioLog}=await load();
  const log=createStudioLog(async()=>{throw Error('private-error');},{version:'fixture'});
  for(let i=0;i<60;i++)await assert.rejects(log.request('elements:validate'));
  const raw=log.exportLog(), data=JSON.parse(raw);
  assert.equal(data.events.length,100);
  assert.equal(data.dropped,20);
  assert.equal(data.events.at(-1).event,'request-error');
  assert.doesNotMatch(raw,/private-error/);
});
