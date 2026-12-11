const allowed=new Set(['tab.list','tab.open','tab.close','tab.reload','tab.navigate','dom.snapshot','dom.find','dom.click','dom.input','dom.read','dom.wait','dom.pick','dom.watch','dom.unwatch']);
function url(value){const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error('INVALID_URL');return u.href}
export async function execute(command){
 const {action,tabId,params={}}=command;
 if(action==='batch'){
  if(!Array.isArray(params.steps)||params.steps.length>20)throw Error('INVALID_BATCH');
  const results=[];for(const [index,step] of params.steps.entries()){try{if(step.action==='batch')throw Error('NESTED_BATCH');results.push(await execute({...step,tabId:step.tabId??tabId}));}catch(e){return {completed:false,index,error:e.message,results}}}return {completed:true,results};
 }
 if(!allowed.has(action))throw Error('UNKNOWN_ACTION');
 if(action==='tab.list')return (await chrome.tabs.query({})).map(({id,url,title})=>({id,url,title}));
 if(action==='tab.open')return {id:(await chrome.tabs.create({url:url(params.url)})).id};
 if(!Number.isInteger(tabId))throw Error('TAB_REQUIRED');
 const tab=await chrome.tabs.get(tabId);url(tab.url);
 if(action==='tab.close'){await chrome.tabs.remove(tabId);return true}
 if(action==='tab.reload'){await chrome.tabs.reload(tabId);return true}
 if(action==='tab.navigate'){await chrome.tabs.update(tabId,{url:url(params.url)});return true}
 await chrome.scripting.executeScript({target:{tabId},files:['dom.js']});
 const [response]=await chrome.scripting.executeScript({target:{tabId},func:(a,p)=>globalThis.spoonDOM(a,p),args:[action,params]});
 if(!response.result?.ok)throw Error(response.result?.error||'DOM_ERROR');
 return response.result.value;
}