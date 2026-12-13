export function untilUnmount(element,parent) {
  const controller = new AbortController();
  if (!element.isConnected) {
    controller.abort();
    return controller.signal;
  }

  const signal=parent?AbortSignal.any([controller.signal,parent]):controller.signal;
  if(signal.aborted)return signal;
  const observer = new MutationObserver(() => {
    if (element.isConnected) return;
    controller.abort();
  });
  observer.observe(element.ownerDocument.body, {childList:true, subtree:true});
  signal.addEventListener("abort",()=>observer.disconnect(),{once:true});
  return signal;
}
