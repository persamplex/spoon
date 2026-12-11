import { execute } from './executor.js';
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(sender.id!==chrome.runtime.id || message.type!=='spoon.command') return;
 execute(message.command).then(result=>reply({ok:true,result}),error=>reply({ok:false,error:error.message}));
 return true;
});
chrome.runtime.onMessage.addListener((m,s,reply)=>{if(s.id!==chrome.runtime.id||m.type!=='spoon.pick')return;execute({action:'dom.pick',tabId:m.tabId}).then(async result=>{await chrome.storage.local.set({lastPick:{tabId:m.tabId,selector:result.selector}});reply({ok:true})},e=>reply({ok:false,error:e.message}));return true;});