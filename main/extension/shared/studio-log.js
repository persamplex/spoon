// An in-memory log for this Studio window. Never copy request bodies or site content.
const operations=new Set([
  'models:record','models:finish','models:test','models:publish','models:unpublish','models:stop','models:save','models:remove',
  'elements:capture','elements:pick','elements:lock','elements:parent','elements:child','elements:test','elements:cancel','elements:save','elements:remove','elements:validate',
  'workflow:record','workflow:test','workflow:save','workflow:stop','workflow:remove'
]);
const polls=new Map([['models:state','models'],['elements:state','elements'],['workflow:state','workflow']]);
const pending=new Set(['testing','recording','capturing','waiting']);
const code=value=>typeof value==='string' && /^[a-z][a-z-]{0,40}$/.test(value)?value:undefined;

export function createStudioLog(send,{version,report}){
  let sequence=0;
  let dropped=0;
  let bytes=0;
  const history=[], active=new Map();
  function append(record){
    const row={...record,at:new Date().toISOString()};
    const size=JSON.stringify(row).length;
    history.push({row,size});bytes+=size;
    while(history.length>100 || bytes>96000){bytes-=history.shift().size;dropped++;}
  }
  function transmit(row,run){
    if(!report)return;
    const {operation,state,reason,index,results,detail}=row;
    const record={operation,state:state??'failed',reason,index,results,detail,
      duration:row.elapsedMs,started:run.started};
    void Promise.resolve().then(()=>report(record)).catch(()=>{});
  }
  async function request(action,data){
    const poll=polls.get(action);
    if(!poll && !operations.has(action))return send(action,data);
    const group=action.split(':')[0];
    const reference=group==='models'?data?.id:group==='elements'?data?.kind:'workflow';
    const key=group+':'+(reference??'');
    const start=performance.now();
    const run=poll?active.get(key):{id:++sequence,action,start,started:Date.now()};
    if(!poll)append({run:run.id,operation:action,event:'started',kind:group==='elements'?code(data?.kind):undefined});
    try{
      const result=await send(action,data);
      if(!run)return result;
      const state=code(result?.state);
      if(pending.has(state)){
        if(!poll)active.set(key,run);
        return result;
      }
      active.delete(key);
      const detail=typeof result?.log==='string' && result.log.length<=24000 && ['models:test','elements:validate'].includes(run.action)
        ?parseDetail(result.log):undefined;
      const row={run:run.id,operation:run.action,event:'finished',elapsedMs:Math.round(performance.now()-run.start),
        state:state??(result===true?'done':'no-status'),reason:code(result?.reason),
        index:Number.isInteger(result?.index)?result.index:undefined,
        results:Array.isArray(result?.results)?result.results.slice(0,8).map(code):undefined,detail};
      append(row);transmit(row,run);
      return result;
    }catch(error){
      if(run){
        active.delete(key);
        const row={run:run.id,operation:run.action,event:'request-error',state:'failed',reason:'exception',elapsedMs:Math.round(performance.now()-run.start)};
        append(row);transmit(row,run);
      }
      throw error;
    }
  }
  return {request,exportLog:()=>JSON.stringify({schema:1,version,scope:'current-studio-window',dropped,
    events:history.map(({row})=>row)},null,2)};
}
function parseDetail(log){
  try{return JSON.parse(log);}catch{return undefined;}
}

export function mountCopyStudioLog(button,read){
  button.addEventListener('click',event=>{
    if(!event.isTrusted)return;
    const field=document.createElement('textarea');
    field.value=read();
    field.readOnly=true;
    field.style.cssText='position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    button.parentElement.append(field);
    let status;
    try{
      field.select();
      status=document.execCommand('copy')?'Log copied':'Could not copy log';
    }catch{status='Could not copy log';}
    finally{field.remove();button.focus();}
    button.title=status;
    button.setAttribute('aria-label',status);
  });
  button.addEventListener('blur',()=>{
    button.title='Copy log';
    button.setAttribute('aria-label','Copy log');
  });
}
