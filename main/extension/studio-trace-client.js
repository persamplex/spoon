import {readLocal,updateLocal} from './shared/studio-storage.js';

const key='spoon.trace-outbox.v1';
const read=async()=>{const value=await readLocal(key);return Array.isArray(value)?value:[];};
let socket=null,inFlight=null,loading=false,timer=null;

function pump(delay=0){
  if(!socket || inFlight || loading || timer!==null)return;
  timer=setTimeout(()=>{timer=null;void flush().catch(()=>pump(3000));},delay);
}

async function flush(){
  const target=socket;
  if(!target || inFlight || loading)return;
  loading=true;
  try{
    const [item]=await read();
    if(!item || socket!==target)return;
    target.send(JSON.stringify({type:'studio-trace',trace:item}));
    const timeout=setTimeout(()=>{if(inFlight?.id===item.id){inFlight=null;pump(2500);}},6000);
    inFlight={id:item.id,timeout};
  }finally{loading=false;if(socket && socket!==target)pump();}
}

globalThis.spoonTraceTransport={
  connect(target){socket=target;pump();},
  disconnect(target){
    if(socket!==target)return;
    clearTimeout(inFlight?.timeout);
    clearTimeout(timer);
    timer=null;inFlight=null;socket=null;
  },
  async reply(target,message){
    if(socket!==target || !inFlight || message.id!==inFlight.id)return;
    const job=inFlight;
    clearTimeout(job.timeout);
    try{
      if(!message.retry)await updateLocal(key,read,queue=>{
        const index=queue.findIndex(item=>item.id===job.id);
        if(index!==-1)queue.splice(index,1);
      });
    }finally{
      if(inFlight===job)inFlight=null;
      pump(message.retry?3500:350);
    }
  },
  async queue(record){
    if(!record || typeof record!=='object' || Array.isArray(record) || typeof record.operation!=='string')return false;
    const trace={...record,id:crypto.randomUUID().replaceAll('-','')};
    if(new TextEncoder().encode(JSON.stringify({type:'studio-trace',trace})).length>8192)return false;
    await updateLocal(key,read,queue=>{queue.push(trace);if(queue.length>32)queue.splice(0,queue.length-32);});
    pump();
    return true;
  }
};
