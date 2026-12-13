const badge=document.querySelector(".connection-badge");
const label=document.querySelector("#connection-label");

async function showStatus(){
  let connected=false;
  try { connected=(await chrome.runtime.sendMessage({type:"connection-status"}))?.connected===true; }
  catch {}
  const state=connected?"connected":"offline";
  if(badge.dataset.state!==state){
    badge.dataset.state=state;
    label.textContent=connected?"Connected":"Offline";
  }
  setTimeout(showStatus,1000);
}
void showStatus();
