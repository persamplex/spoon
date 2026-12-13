// Runs in the extension's isolated world. The website receives no messages.
export function focusStudioFrame(src, origin, takeFocus) {
  if (location.origin !== origin || window !== window.top) return false;
  return globalThis.spoonStudioHost?.focus(src,takeFocus) ?? false;
}

export function showStudioFrame(src, origin, expectedOrigin, focusOnOpen) {
  if (location.origin !== origin || window !== window.top) return false;
  globalThis.spoonStudioHost?.remove();
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:auto!important;margin:0!important;padding:0!important;border:0!important;z-index:2147483647!important';
  const root = host.attachShadow({mode:'closed'});
  const frame = document.createElement('iframe');
  frame.title = 'Spoon Studio';
  frame.src = src;
  frame.style.cssText = 'display:block;border:0;border-radius:12px;box-shadow:0 12px 36px #07122080';
  root.append(frame);
  let left = Infinity, top = 14, small = false, studioHeight = 220, focusRequested = false;
  const place = () => {
    const w = Math.max(1, Math.min(360,innerWidth-16));
    const h = Math.max(1, Math.min(small?52:studioHeight,innerHeight-16));
    left = Math.max(8,Math.min(left,innerWidth-w-8));
    top = Math.max(8,Math.min(top,innerHeight-h-8));
    host.style.setProperty('left',left+'px','important');
    host.style.setProperty('top',top+'px','important');
    frame.style.width=w+'px'; frame.style.height=h+'px';
  };
  // Extension frame may request only visual changes; this channel never authorizes session work.
  function receive(event) {
    if (event.source !== frame.contentWindow || event.origin !== expectedOrigin) return;
    if (event.data?.type === 'spoon-frame-move') {
      const {x,y} = event.data;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      left += Math.max(-1000,Math.min(1000,x)); top += Math.max(-1000,Math.min(1000,y)); place();
    } else if (event.data?.type === 'spoon-frame-minimize') {
      small = event.data.value === true; place();
    } else if (event.data?.type === 'spoon-studio-height') {
      if(!Number.isFinite(event.data.value))return;
      studioHeight=Math.max(52,Math.min(375,event.data.value)); place();
    } else if (event.data?.type === 'spoon-frame-close') {
      remove();
    }
  }
  function remove() {
    window.removeEventListener('message',receive);
    window.removeEventListener('resize',place);
    host.remove();
  }
  function focus(expected,takeFocus) {
    if (expected !== src || !host.isConnected || !frame.isConnected) return false;
    if (takeFocus) frame.focus();
    return true;
  }
  globalThis.spoonStudioHost={remove,focus,allowsTestOutline:expectedSrc=>!small&&focus(expectedSrc,false)};
  window.addEventListener('message',receive);
  window.addEventListener('resize',place);
  host.id = 'spoon-studio-overlay';
  document.documentElement.append(host);
  place();
  if (focusOnOpen) frame.addEventListener('load',()=>{ if (!focusRequested) { focusRequested=true;frame.focus(); } });
  return true;
}
