// In-memory only: no worker restart or socket reconnect silently restores authority.
export function createPublicationLease({connected,check,exchange,dispatch,lock,trace}){
  let lease=null,timer;
  const valid=owner=>lease===owner&&owner.connection===connected();
  function arm(owner){
    lease=owner;
    schedule(owner,0);
  }
  function stop(owner=lease){
    if(!owner||lease!==owner)return false;
    lease=null;
    clearTimeout(timer);
    trace('publication','unarmed');
    // Join the same tab lock so an outstanding pull settles before revocation.
    void lock(owner.tabId,()=>exchange(owner,'playground-unarm')).catch(()=>{});
    return true;
  }
  function schedule(owner,delay){
    clearTimeout(timer);
    timer=setTimeout(()=>void poll(owner),delay);
  }
  async function poll(owner){
    let delay=15000;
    try{
      if(!valid(owner))return stop(owner);
      await lock(owner.tabId,async()=>{
        if(!valid(owner))return;
        const state=await check(owner);
        if(!valid(owner))return;
        if(state.revoke){
          trace('binding',state.reason);
          stop(owner);
          return;
        }
        if(!state.eligible){
          trace('frame',state.reason);
          await exchange(owner,'playground-standby');
          delay=3000;
          return;
        }
        delay=1500;
        trace('frame','eligible');
        const job=await exchange(owner,'playground-pull');
        if(typeof job?.id!=='string'||!/^[0-9a-f]{32}$/.test(job.id)||typeof job.prompt!=='string')return;
        const result=valid(owner)?await dispatch(owner,job):{state:'stale'};
        await exchange(owner,'playground-finish',{id:job.id,...result});
      });
    }catch{/* Claim is single-use; no replay after uncertain dispatch. */}
    finally{
      if(valid(owner))schedule(owner,delay);
    }
  }
  return {arm,stop,checkCurrent:()=>lease,valid};
}
