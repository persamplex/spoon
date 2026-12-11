const $=id=>document.getElementById(id);
const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
$('tab').textContent=tab?.title||'No active tab';
const saved=await chrome.storage.local.get(['address','key','lastPick']);
$('address').value=saved.address||'';$('key').value=saved.key||'';
if(saved.lastPick?.tabId===tab?.id)$('selector').value=saved.lastPick.selector;
$('save').onclick=async()=>{await chrome.storage.local.set({address:$('address').value,key:$('key').value});$('result').textContent='Saved locally. Demo connection only.'};
async function run(action,params={}){try{const r=await chrome.runtime.sendMessage({type:'spoon.command',command:{action,tabId:tab.id,params}});if(!r?.ok)throw Error(r?.error||'No response');$('result').textContent=JSON.stringify(r.result,null,2);return r.result}catch(e){$('result').textContent=e.message}}
$('snapshot').onclick=()=>run('dom.snapshot');
for(const action of ['find','read','input','click'])$(action).onclick=()=>run('dom.'+action,{selector:$('selector').value,text:$('text').value});
$('picker').onclick=()=>{chrome.runtime.sendMessage({type:'spoon.pick',tabId:tab.id});window.close()};