let revision,timer,running=false;
function schedule() {
  clearTimeout(timer);
  if(!document.hidden)timer=setTimeout(check,1500);
}
async function check() {
  if(running || document.hidden)return;
  running=true;
  try {
    const response=await fetch("/__live_reload",{cache:"no-store"});
    if(!response.ok)return;
    const next=(await response.json()).revision;
    if(revision && revision!==next)location.reload();
    revision=next;
  } catch {
    // Backend may be reloading.
  } finally {running=false;schedule();}
}
document.addEventListener("visibilitychange",()=>{
  clearTimeout(timer);
  if(!document.hidden)check();
});
check();
