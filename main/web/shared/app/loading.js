const minimumVisibleMs=240;

export function startPanelLoading(host,body,signal) {
  const start=performance.now();
  const status=document.createElement("p");
  status.dataset.loading="panel";
  status.setAttribute("role","status");
  status.textContent="Loading…";
  body.hidden=true;
  body.setAttribute("inert","");
  host.append(status);
  function dispose() {
    if(!status.isConnected)return;
    status.remove();
    body.hidden=false;
    body.removeAttribute("inert");
  }
  return {
    wait:()=>holdLoading(start,signal),
    finish:()=>{if(!signal.aborted)dispose();},
    dispose
  };
}

function holdLoading(start,signal) {
  const wait=Number.isFinite(start)?minimumVisibleMs-(performance.now()-start):0;
  if(wait<=0||signal.aborted)return Promise.resolve();
  return new Promise(resolve=>{
    const timer=setTimeout(done,wait);
    signal.addEventListener("abort",done,{once:true});
    function done(){
      clearTimeout(timer);
      signal.removeEventListener("abort",done);
      resolve();
    }
  });
}
