if (typeof loadDeviceConfig === "undefined") importScripts("device-config-loader.js");

let socket, authenticatedSocket, pulse, watchdog, retry, delay=1000;
const config=loadDeviceConfig();
let publication=null,playground=null,playgroundSocket=null;

function finishPublication(error){
  if(!publication)return;
  const job=publication;
  publication=null;
  clearTimeout(job.timer);
  if(error)job.reject(Error(error));
  else job.resolve(job.request);
}

// Available only to the same extension service worker, not to website frames.
globalThis.spoonPublishModel=(origin,name)=>{
  const current=authenticatedSocket;
  if(!current || current!==socket || current.readyState!==WebSocket.OPEN)
    return Promise.reject(Error('Connect this device to Spoon first.'));
  if(publication)return Promise.reject(Error('A model is already being published.'));
  const request=crypto.randomUUID();
  const data=JSON.stringify({type:'publish-model',request,origin,name});
  if(new TextEncoder().encode(data).length>512)return Promise.reject(Error('Model or site name is too long to publish.'));
  return new Promise((resolve,reject)=>{
    publication={current,request,resolve,reject,timer:setTimeout(()=>finishPublication('Panel did not confirm the model.'),4500)};
    try{current.send(data);}catch{finishPublication('Spoon connection was interrupted.');}
  });
};

function settlePlayground(value){
  const job=playground;
  if(!job)return;
  playground=null;
  clearTimeout(job.timer);
  job.resolve(value);
}

globalThis.spoonPlaygroundConnection=()=>{
  const current=playgroundSocket;
  return current&&current===authenticatedSocket&&current.readyState===WebSocket.OPEN?current:null;
};

globalThis.spoonPlaygroundRequest=(type,publication,data={})=>{
  const current=playgroundSocket;
  if(!current||current!==authenticatedSocket||current.readyState!==WebSocket.OPEN||playground)
    return Promise.resolve(null);
  const request=crypto.randomUUID().replace(/-/g,'');
  const message=JSON.stringify({type,publication,request,...data});
  if(new TextEncoder().encode(message).length>8192)return Promise.resolve(null);
  return new Promise(resolve=>{
    playground={current,request,resolve,timer:setTimeout(()=>settlePlayground(null),3000)};
    try{current.send(message);}catch{settlePlayground(null);}
  });
};

async function connect(){
  const device=await config;
  if(socket && socket.readyState<WebSocket.CLOSING)return;
  if(!device || !Number.isSafeInteger(device.id) || !device.secret || !device.wss_url?.startsWith("wss://"))return;
  try { socket=new WebSocket(device.wss_url); }
  catch { schedule(); return; }
  const current=socket;
  const expectReply=()=>{
    clearTimeout(watchdog);
    watchdog=setTimeout(()=>current.close(),10000);
  };
  expectReply();
  current.onopen=()=>current.send(JSON.stringify({type:"auth",id:device.id,secret:device.secret}));
  current.onmessage=({data})=>{
    let message;
    try{message=JSON.parse(data);}catch{current.close();return;}
    if(!message || typeof message!=="object" || Array.isArray(message)){current.close();return;}
    const {type}=message;
    if(type==='playground-result'){
      if(playground?.current===current&&playground.request===message.request)settlePlayground(message);
      return;
    }
    if(type==='studio-trace-result'){
      void globalThis.spoonTraceTransport?.reply(current,message).catch(()=>{});
      return;
    }
    if(type==='model-published' && publication?.current===current && publication.request===message.request){
      finishPublication();
      return;
    }
    if(type!=="ready" && type!=="heartbeat")return;
    clearTimeout(watchdog);
    if(type==="ready"){
      authenticatedSocket=current;
      if(message.playground===1)playgroundSocket=current;
      if(message.studio_trace===1)globalThis.spoonTraceTransport?.connect(current);
      delay=1000;
      clearInterval(pulse);
      pulse=setInterval(()=>{
        if(current.readyState!==WebSocket.OPEN)return;
        expectReply();
        current.send('{"type":"heartbeat"}');
      },20000);
    }
  };
  current.onclose=()=>{
    if(playground?.current===current)settlePlayground(null);
    if(playgroundSocket===current){
      playgroundSocket=null;
      globalThis.spoonPlaygroundDisconnected?.(current);
    }
    globalThis.spoonTraceTransport?.disconnect(current);
    if(publication?.current===current)finishPublication('Spoon connection was interrupted.');
    if(authenticatedSocket===current)authenticatedSocket=null;
    clearInterval(pulse);
    clearTimeout(watchdog);
    schedule();
  };
}

function schedule(){
  clearTimeout(retry);
  retry=setTimeout(connect,delay+Math.random()*300);
  delay=Math.min(delay*2,20000);
}

function reconnectIfNeeded(){
  if(!socket || socket.readyState===WebSocket.CLOSED)void connect();
}

chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(sender.id!==chrome.runtime.id || message?.type!=="connection-status")return;
  const connected=!!socket && socket===authenticatedSocket && socket.readyState===WebSocket.OPEN;
  respond({connected});
});

chrome.runtime.onStartup.addListener(reconnectIfNeeded);
chrome.runtime.onInstalled.addListener(reconnectIfNeeded);
void connect();
