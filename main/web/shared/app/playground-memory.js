const storageKey="spoon-playground-chat-v1";
const maxTurns=12,maxThreads=5,maxText=12000;
export const validId=value=>typeof value==="string"&&/^[a-f0-9]{32}$/.test(value);
export const terminalStates=["answered","blocked","stale","unsupported","draft-present",
  "draft-unsupported","input-mismatch","send-disabled","rejected","send-unconfirmed","answer-timeout","sent-no-reply","sent-but-reply-unavailable","cancelled","expired","disconnected","unconfirmed"];
function bounded(value){
  return typeof value!=="string"?"":value.length>maxText?value.slice(0,maxText)+"…":value;
}
export function createChatMemory(storage){
  let threads,active;
  try{
    const parsed=JSON.parse(storage?.getItem(storageKey));
    if(Array.isArray(parsed?.threads))threads=new Map(parsed.threads);
    if(typeof parsed?.active?.key==="string"&&Array.isArray(threads?.get(parsed.active.key))&&
      Number.isFinite(parsed.active.deadline))active=parsed.active;
  }catch{}
  threads??=new Map();
  function save(){
    try{storage?.setItem(storageKey,JSON.stringify({threads:[...threads],active}));}catch{}
  }
  function put(key,turns){
    threads.delete(key);
    threads.set(key,turns.slice(-maxTurns));
    while(threads.size>maxThreads)threads.delete(threads.keys().next().value);
    save();
  }
  const read=key=>threads.get(key)??[];
  return {
    read,
    clear(){
      threads.clear();
      active=undefined;
      try{storage?.removeItem(storageKey);}catch{}
    },
    active:()=>active,
    begin(key,prompt,deadline){
      if(active)return false;
      active={key,deadline};
      put(key,[...read(key),{prompt:bounded(prompt),state:"pending"}]);
      return true;
    },
    track(id){
      if(!active||!validId(id))return;
      active.id=id;
      save();
    },
    finish(state,answer,trace){
      if(!active)return;
      const {key}=active;
      const turns=read(key);
      active=undefined;
      if(turns.length)put(key,[...turns.slice(0,-1),{
        ...turns.at(-1),state:terminalStates.includes(state)?state:"unconfirmed",
        answer:state==="answered"?bounded(answer):"",trace:validId(trace)?trace:""
      }]);
      else save();
    },
    reset(key){
      if(active)return false;
      threads.delete(key);
      save();
      return true;
    }
  };
}

function sessionStore(){
  try{return sessionStorage;}catch{return undefined;}
}
export const chatMemory=createChatMemory(sessionStore());
