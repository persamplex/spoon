// The installer is serialized by Chrome, so it must have no module dependencies.
function installStudioRecording(origin) {
  if (self !== top || location.origin !== origin || document.visibilityState !== 'visible') return false;
  if (globalThis.spoonStudioRecording) return true;
  let active;
  const foreign = target => target instanceof Element && target.matches('iframe,frame,embed,object');
  // The trace contains semantic evidence only. DOM nodes stay in the adapters.
  const step=(kind,target=null,proof=null,reason=null)=>({kind,target,proof,reason});
  const manual=reason=>step('manual',null,null,reason);
  const controls='button,summary,input,textarea,select,a,[contenteditable],[role=button],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=switch],[role=checkbox],[role=tab],[aria-haspopup],[aria-pressed],[aria-expanded]';
  function actionTarget(el) {
    return el.closest?.(controls) || el.closest?.('label')?.control || el;
  }
  // Keep the user's actual target. No model vocabulary or CSS selector is stored.
  const hash=async value=>{
    const data=new TextEncoder().encode(origin+'\0'+value);
    const bytes=await crypto.subtle.digest('SHA-256',data);
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  };
  const hints=['data-testid','data-test','data-cy','id','aria-label','title','name'];
  const compact=value=>(value||'').trim().normalize('NFC').replace(/\s+/gu,' ').slice(0,160);
  function contextMarker(el){
    const path=[];
    for(let depth=0;depth<5 && el.parentElement && el.parentElement!==document.body;depth++){
      const parent=el.parentElement;
      path.push(el.localName);
      const key=hints.find(name=>compact(parent.getAttribute(name)));
      const text=compact(parent.textContent);
      if(key || text || parent.getAttribute('class'))
        return JSON.stringify([path,parent.localName,key,key?parent.getAttribute(key):text||parent.getAttribute('class')]);
      el=parent;
    }
    return '';
  }
  const marker=(el,key)=>key==='context'?contextMarker(el):key==='text'?compact(el.textContent):key==='shape'?
    compact(el.querySelector('path')?.getAttribute('d')||el.getAttribute('d')||el.getAttribute('class')):
    compact(el.getAttribute(key));
  const rendered=(el,checkOpacity)=>el.isConnected && el.getClientRects().length && !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    el.checkVisibility({opacityProperty:checkOpacity,visibilityProperty:true});
  const shown=el=>rendered(el,true);
  // A native value control can be transparent and still be the element receiving the input.
  // This is not a fallback for arbitrary clicks or for controls behind another element.
  const valueControl=(el,item)=>{
    const value=item.proof?.value;
    return value && (el.matches('input[type=range]') && Number.isFinite(value.number) ||
      el.matches('select:not([multiple])') && Number.isInteger(value.index) && typeof value.label==='string');
  };
  const replayRendered=(el,item)=>rendered(el,!valueControl(el,item));
  function hitControl(el){
    const r=el.getBoundingClientRect();
    const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return Boolean(hit && el.contains(hit));
  }
  const eligible=el=>{
    if(el.getRootNode()!==document || el.closest('#spoon-studio-overlay,form,a[href],iframe,[contenteditable],textarea,[role=textbox],dialog:modal,[aria-modal=true]') ||
       el.matches('body,html,input:not([type=checkbox],[type=radio],[type=range]),:disabled,[readonly]') ||
       el.closest('[aria-disabled=true]') || el.form || document.querySelector('dialog:modal'))return false;
    const metadata=[el.closest('label')?.textContent,el.id,el.getAttribute('aria-label'),el.getAttribute('data-testid'),el.getAttribute('title'),compact(el.textContent)].join(' ');
    return !/(?:\b(?:send|submit|delete|purchase|pay|password|log[ -]?in|sign[ -]?(?:in|up|out)|checkout|subscribe)\b|ارسال|پرداخت|حذف|ورود)/iu.test(metadata);
  };
  const stateOf=el=>{
    if(!shown(el))return 'gone';
    if(el.matches('input[type=checkbox],input[type=radio]'))return 'checked:'+el.checked;
    return ['aria-expanded','aria-pressed','aria-selected','aria-checked','data-state'].map(name=>
      el.getAttribute(name)??'').join('|');
  };
  // The key describes only which evidence to recompute. Keep values inside
  // the origin-bound digest, including row labels and icon geometry.
  const signals=['data-testid','data-test','data-cy','data-value','data-key','aria-label','title','name','id','text','icon','shape'];
  const scopes=['data-testid','data-test','data-cy','data-value','data-key','aria-label','title','id','text','class'];
  function evidence(el,part){
    const [level,field]=part.split(':');
    if(field){
      if(!/^[1-6]$/.test(level) || !scopes.includes(field))return '';
      for(let i=0;i<Number(level);i++){
        el=el.parentElement;
        if(!el || el===document.body)return '';
      }
      const value=marker(el,field);
      return value?JSON.stringify([el.localName,value]):'';
    }
    if(part==='icon'){
      const svg=el.closest('svg')||el.querySelector('svg');
      if(!svg)return '';
      return Array.from(svg.querySelectorAll('use,path,polygon,polyline')).slice(0,8)
        .map(n=>n.getAttribute('href')||n.getAttribute('d')||n.getAttribute('points')||'')
        .join('').slice(0,2048);
    }
    return signals.includes(part)||part==='context'?marker(el,part):'';
  }
  function signature(el,key){
    const parts=key.split('+');
    if(parts.length>6)return '';
    const values=parts.map(part=>evidence(el,part));
    if(values.some(value=>!value))return '';
    // A single hint keeps the digest format of existing recordings.
    return JSON.stringify([el.localName,el.getAttribute('role'),el.getAttribute('type'),key,
      values.length===1?values[0]:values]);
  }
  function candidates(tag){
    return /^[a-zA-Z][\w-]*$/.test(tag)?Array.from(document.getElementsByTagName(tag)):[];
  }
  function* clues(){
    yield* signals;
    for(let depth=1;depth<=6;depth++)for(const field of scopes)yield depth+':'+field;
  }
  function captureClick(el,pointer=false){
    if(!eligible(el))return manual('unsafe');
    const tag=el.localName;
    let pool=candidates(tag),key='';
    for(const part of clues()){
      const value=evidence(el,part);
      if(!value)continue;
      // Only check layout for plausible matches, then narrow that same
      // snapshot. Never break ties by sibling position or screen coordinates.
      const matches=pool.filter(node=>node===el || (
        node.getAttribute('role')===el.getAttribute('role') && node.getAttribute('type')===el.getAttribute('type') &&
        evidence(node,part)===value && (key || shown(node))));
      if(key && matches.length===pool.length)continue;
      if(!matches.includes(el))return manual('unstable');
      pool=matches;
      key=key?key+'+'+part:part;
      if(pool.length>1){
        if(key.split('+').length===6)break;
        continue;
      }
      const stamp=signature(el,key);
      const before=stateOf(el);
      const digest=hash(stamp);
      let sealed;
      return {kind:'click',tag,seal(){
        return sealed??=snapshot();
      }};
      async function snapshot(){
        const after=stateOf(el);
        const change=el.matches('select,input[type=range]') || (after===before && !el.matches('input[type=checkbox],input[type=radio]'))
          ?null:await hash(after);
        return step('click',{tag,key,hash:await digest},{change,pointer});
      }
    }
    return manual(key?'ambiguous':'unstable');
  }
  // Redacted, bounded snapshot. Collect only after a failed lookup, never on every poll.
  function describeLookupNode(el){
    const tag=['button','input','select','option','textarea','label','div','span','a','svg','summary','details'].includes(el.localName)
      ?el.localName:'other';
    const role=el.getAttribute('role');
    const type=el.getAttribute('type');
    const reasons=[];
    if(!el.isConnected)reasons.push('detached');
    if(!el.getClientRects().length)reasons.push('no-layout-box');
    if(el.closest('[hidden]'))reasons.push('hidden-attribute');
    if(el.closest('[inert]'))reasons.push('inert-ancestor');
    if(el.closest('[aria-hidden=true]'))reasons.push('aria-hidden');
    if(el.isConnected && typeof getComputedStyle==='function'){
      if(!el.checkVisibility())reasons.push('css-display-or-content-visibility');
      if(['hidden','collapse'].includes(getComputedStyle(el).visibility))reasons.push('css-visibility-hidden');
      if(el.checkVisibility() && !el.checkVisibility({opacityProperty:true}))reasons.push('css-opacity-zero');
      if(!reasons.length && !shown(el))reasons.push('not-rendered');
    }
    return {
      tag,
      ...(['button','slider','switch','checkbox','radio','menuitem','option','tab','combobox'].includes(role)?{role}:{}),
      ...(tag==='input'&&['range','checkbox','radio','button','text'].includes(type)?{type}:{}),
      state:shown(el)?'visible':'not-visible',reasons
    };
  }
  function lookupNeighborhood(anchor){
    const controls=[];
    const queue=[];
    const seen=new Set([anchor]);
    let branch=anchor;
    for(let depth=0;depth<2;depth++){
      const parent=branch.parentElement;
      if(!parent || parent===document.body || parent===document.documentElement ||
         parent.closest?.('#spoon-studio-overlay,dialog:modal,[aria-modal=true]'))break;
      for(const sibling of Array.prototype.slice.call(parent.children??[],0,12)){
        if(sibling!==branch)queue.push(sibling);
      }
      branch=parent;
    }
    for(let i=0;i<queue.length && i<36 && controls.length<6;i++){
      const node=queue[i];
      if(seen.has(node) || node.closest?.('#spoon-studio-overlay,dialog:modal,[aria-modal=true]'))continue;
      seen.add(node);
      if(node.matches('button,input[type=range],input[type=checkbox],input[type=radio],select,summary,[role=slider],[role=button],[role=menuitem],[role=option]'))
        controls.push(describeLookupNode(node));
      for(const child of Array.prototype.slice.call(node.children??[],0,8))queue.push(child);
    }
    return controls;
  }
  async function resolveClick(item,note){
    const {tag,key,hash:digest}=item.target;
    const nodes=candidates(tag);
    const stamps=new Set();
    for(const node of nodes){
      const stamp=signature(node,key);
      if(stamp)stamps.add(stamp);
    }
    const found=await Promise.all(Array.from(stamps,async stamp=>await hash(stamp)===digest?stamp:null));
    const expected=found.find(Boolean);
    const hints=key.split('+').filter(part=>signals.includes(part) || part==='context' ||
      (/^[1-6]:/.test(part) && scopes.includes(part.slice(2))));
    if(!expected){note({hints,candidates:nodes.length,comparable:stamps.size,exact:0,visible:0,reason:'signature-not-found'},nodes.slice(0,2),'same-tag-only');return {reason:'missing'};}
    // The menu can re-render during Web Crypto. Recheck uniqueness in the
    // current DOM before dispatch, including duplicates added in the meantime.
    const exact=candidates(tag).filter(node=>signature(node,key)===expected);
    const matches=exact.filter(node=>replayRendered(node,item));
    const visible=matches.filter(shown).length;
    const publish=reason=>note({hints,candidates:nodes.length,comparable:stamps.size,exact:exact.length,
      visible,renderedMatches:matches.length,reason},exact.slice(0,2),'exact');
    if(matches.length!==1){
      publish(matches.length>1?'multiple-rendered-matches':exact.length?'exact-match-not-rendered':'target-replaced');
      return {reason:matches.length?'ambiguous':exact.length?'hidden':'missing'};
    }
    const [el]=matches;
    if(!eligible(el)){publish('target-not-eligible');return {reason:'unsafe'};}
    if(!hitControl(el)){publish('target-not-at-hit-point');return {reason:'covered'};}
    publish(visible?'unique-visible-match':'transparent-native-value-control');
    return {el};
  }
  // Keep the original write and event policy explicit for each replay adapter.
  function writeControl(el,write,current,composed=false,verify=()=>true){
    write();
    el.dispatchEvent(new Event('input',{bubbles:true,composed}));
    if(current() && el.isConnected && verify())el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function clickAdapter(){
    let issued=null,details=null,anchors=[],scope=null;
    return {
      diagnostics:(includeNeighborhood=false)=>{
        if(!includeNeighborhood || !details || !anchors.length)return details;
        return {...details,scope,controls:anchors.map(node=>({
          target:describeLookupNode(node),nearby:lookupNeighborhood(node)
        }))};
      },
      async perform(item,index,current){
        details=null;anchors=[];scope=null;
        const {el,reason}=await resolveClick(item,(value,nodes,kind)=>{details=value;anchors=nodes;scope=kind;});
        if(!el)return ['missing','hidden'].includes(reason)?{wait:reason}:reason;
        if(!current())return 'stale';
        const value=item.proof.value;
        issued=el;
        if(value){
          const select=el.matches('select:not([multiple])');
          if(!select && !el.matches('input[type=range]'))return 'changed';
          if(select){
            const option=el.options[value.index];
            if(!option || option.disabled || await hash(option.label)!==value.label)return 'changed';
            if(!current() || !replayRendered(el,item) || !eligible(el) || !hitControl(el) || el.options[value.index]!==option)return 'stale';
          }else{
            if([el.min,el.max,el.step].join('|')!==value.bounds)return 'changed';
          }
          writeControl(el,()=>{el[select?'selectedIndex':'valueAsNumber']=select?value.index:value.number;},current);
        }else{
          // Some menus open on pointerdown. Never resolve a replacement or
          // issue a second gesture if the original target changes mid-press.
          if(item.proof.pointer){
            const r=el.getBoundingClientRect();
            const init={view:window,clientX:r.left+r.width/2,clientY:r.top+r.height/2,
              bubbles:true,cancelable:true,composed:true,pointerId:1,pointerType:'mouse',isPrimary:true,button:0};
            const dispatch=(type,buttons)=>el.dispatchEvent(new (type.startsWith('pointer')?PointerEvent:MouseEvent)(
              type,{...init,buttons}));
            const mouse=dispatch('pointerdown',1);
            if(!current() || !shown(el) || !eligible(el))return 'unconfirmed';
            if(mouse)dispatch('mousedown',1);
            if(!current() || !el.isConnected)return 'unconfirmed';
            dispatch('pointerup',0);
            if(mouse && current() && el.isConnected)dispatch('mouseup',0);
            if(!current() || !shown(el) || !eligible(el))return 'unconfirmed';
          }
          let received=false;
          const witness=()=>{received=true;};
          el.addEventListener('click',witness,{capture:true,once:true});
          try{
            if(el instanceof HTMLElement)HTMLElement.prototype.click.call(el);
            else el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:window}));
          }finally{el.removeEventListener('click',witness,true);}
          if(!received)return 'unconfirmed';
        }
        return 'issued';
      },
      async verify(item){
        const {change,value}=item.proof;
        if(value && (!issued.isConnected || (value.label?issued.selectedIndex!==value.index:issued.valueAsNumber!==value.number)))
          return {wait:'unverified'};
        if(change && await hash(stateOf(issued))!==change)return {wait:'unverified'};
        return 'done';
      }
    };
  }
  // Native choosers emit both a click and a change, in browser-specific order.
  // Pair complementary events only. Consecutive clicks are always distinct.
  function nativeGestures(){
    let last=null;
    return {
      reset(){last=null;},
      record(el,event,create){
        const now=performance.now();
        if(last?.el===el && last.event!==event && now-last.at<(last.event==='click'?30000:750)){
          const {row}=last;
          last=null;
          return row;
        }
        const row=create();
        last={el,event,row,at:now};
        return row;
      }
    };
  }
  function open({point,leave,activate,value,beforeValue,redraw,viewport,pick,invalid}) {
    active?.end('stale');
    const href=location.href;
    const controller=new AbortController();
    const options={capture:true,passive:true,signal:controller.signal};
    const listen=(target,type,fn)=>target.addEventListener(type,fn,options);
    const stale=()=>end('stale');
    let hover=null, nextFocus=false, scrollUntil=0, scrollTimer=0;
    function flushViewport(){
      // One observed scroll gesture yields one settled position. Later focus
      // or layout scrolling must not reuse a completed gesture's window.
      scrollUntil=0;
      if(!scrollTimer)return;
      clearTimeout(scrollTimer);
      scrollTimer=0;
      if(current())viewport();
    }
    function wantScroll(){scrollUntil=performance.now()+800;}

    const deadline=setTimeout(()=>end('timeout'),45000);
    function close(){
      if (controller.signal.aborted) return;
      controller.abort();
      clearTimeout(deadline);
      clearTimeout(scrollTimer);
      if (active===session) active=null;
    }
    function end(reason){
      if (controller.signal.aborted) return;
      close();
      invalid(reason);
    }
    function current(){
      if (controller.signal.aborted) return false;
      if (location.href!==href || document.visibilityState!=='visible') { stale();return false; }
      return true;
    }
    function trusted(fn,click=false){
      return event=>{
        if (!event.isTrusted || !current()) return;
        const el=event.composedPath()[0];
        if(!(el instanceof Element) || el.closest?.('#spoon-studio-overlay'))return;
        if(el.getRootNode()===document || click)fn(el,event);
      };
    }
    if (point) {
      const hoverTarget=trusted(el=>{ if (el!==hover) { hover=el;point(el); } });
      listen(document,'pointermove',hoverTarget);
      listen(document,'pointerover',hoverTarget);
      listen(document,'pointerout',trusted((el,event)=>{
        if (!event.relatedTarget || foreign(event.relatedTarget)) { hover=null;leave?.(event.relatedTarget); }
      }));
      listen(document,'focusin',trusted(el=>{ if (nextFocus) { nextFocus=false;point(el); } }));
    }
    const range=el=>el.matches('input[type="range"]');
    if (point || activate || beforeValue || viewport) listen(document,'keydown',trusted((el,event)=>{
      nextFocus=Boolean(point && event.key==='Tab' && !event.altKey && !event.ctrlKey && !event.metaKey);
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if(viewport && !el.closest('input,textarea,select,button,a,[role=button],[contenteditable]') &&
         ['PageUp','PageDown','ArrowUp','ArrowDown','Home','End',' '].includes(event.key))wantScroll();
      if (beforeValue && range(el) && !event.repeat &&
          ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)) beforeValue(el);
      if (activate && !event.repeat && (event.key==='Enter'||event.key===' ')) activate(el,'keyboard');
    }));
    if (point) listen(document,'keyup',()=>{nextFocus=false;});
    if (point || beforeValue) listen(document,'pointerdown',trusted((el,event)=>{
      nextFocus=false;
      if(event.button!==0)return;
      if(point)point(el);
      if(beforeValue && range(el))beforeValue(el);
    }));
    // Selection suppresses early handlers as well as native click defaults.
    if(pick){
      const suppress=trusted((el,event)=>{
        if(event.button!==0)return;
        if(event.type==='pointerdown')point?.(el);
        if(event.type==='click')pick(el);
        event.preventDefault();
        event.stopImmediatePropagation();
      },true);
      const blockActivation=trusted((el,event)=>{
        if(event.key!=='Enter' && event.key!==' ')return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if(event.type==='keydown' && !event.repeat)pick(el);
      },true);
      for(const type of ['keydown','keyup'])
        window.addEventListener(type,blockActivation,{capture:true,signal:controller.signal});
      for(const type of ['pointerdown','mousedown','pointerup','mouseup','click'])
        window.addEventListener(type,suppress,{capture:true,signal:controller.signal});
    }
    let forwarded=null;
    if (activate) listen(window,'click',trusted((el,event)=>{
      flushViewport();
      const target=actionTarget(el);
      if(forwarded===target && !event.detail){forwarded=null;return;}
      if(el.closest?.('label')?.control===target && el!==target){
        forwarded=target;
        setTimeout(()=>{forwarded=null;},0);
      }
      activate(target,'click',el,event.detail>0);
    },true));
    if (viewport) {
      listen(document,'wheel',trusted((el,event)=>{if(!event.ctrlKey && event.deltaY!==0)wantScroll();}));
      listen(document,'scroll',event=>{
        if(!event.isTrusted || event.target!==document || !current() || performance.now()>scrollUntil)return;
        clearTimeout(scrollTimer);
        scrollTimer=setTimeout(flushViewport,120);
      });
    }
    if (value) {
      const onValue=trusted((el,event)=>{if(el.matches('select,input[type="range"]')){flushViewport();value(el,event.type);}});
      listen(document,'change',onValue);
      listen(document,'input',onValue);
    }
    if (redraw) {
      listen(document,'scroll',redraw);
      listen(window,'resize',redraw);
    }
    listen(window,'pagehide',stale);
    listen(window,'popstate',current);
    listen(window,'hashchange',current);
    listen(document,'visibilitychange',current);
    const session={close,current,end,flushViewport};
    active=session;
    return session;
  }
  // The only runner. An adapter may wait for a target or for evidence.
  // Once an action is issued, further polls can only inspect its result.
  function replay(steps,guard,adapter) {
    let index=0,entered=performance.now(),state='waiting',cause=null,issued=false;
    let pending='timeout',inFlight=null;
    const captureLog=typeof adapter.diagnostics==='function';
    const started=entered,results=[],log=[];
    const stepLog=()=>captureLog?(log[index]??={step:index+1,locateAttempts:0,verifyAttempts:0,dispatched:false}):null;
    const stop=reason=>{if(state==='waiting'){
      state='failed';cause=reason;
      const entry=stepLog();
      if(entry){
        Object.assign(entry,{result:reason,elapsedMs:Math.round(performance.now()-entered)});
        if(entry.lastLookup && ['missing','hidden','ambiguous','covered','unsafe'].includes(reason)){
          try{entry.lastLookup=adapter.diagnostics(true);}catch{/* Diagnostics cannot block reporting. */}
        }
      }
    }};
    const current=()=>state==='waiting' && guard();
    const snapshot=()=>({state,step:steps[index] && adapter.name(steps[index]),index:Math.min(index+1,steps.length),total:steps.length,cause,results,...(captureLog?{diagnostic:{elapsedMs:Math.round(performance.now()-started),steps:log}}:{})});
    async function tick(){
      if(!current())stop('stale');
      if(state!=='waiting')return snapshot();
      const item=steps[index];
      try{
        if(item.reason)stop(item.reason);
        else if(performance.now()-entered>3800)stop(pending);
        else {
          const entry=stepLog();
          if(entry)entry[issued?'verifyAttempts':'locateAttempts']++;
          const outcome=issued?await adapter.verify(item,index):
            await adapter.perform(item,index,current);
          if(entry){
            if(!issued)entry.lastLookup=adapter.diagnostics();
            entry.dispatched ||= outcome==='issued';
          }
          if(!current())stop('stale');
          else if(outcome==='issued'){issued=true;pending='unverified';}
          else if(outcome==='done'||outcome==='unchanged'){
            results.push(outcome==='done'?'applied':'unchanged');
            if(entry)Object.assign(entry,{result:results.at(-1),elapsedMs:Math.round(performance.now()-entered)});
            index++;
            issued=false;pending='timeout';entered=performance.now();
            if(index===steps.length)state='verified';
          }else if(outcome?.wait)pending=outcome.wait;
          else stop(outcome||'unverified');
        }
      }catch{stop('exception');}
      return snapshot();
    }
    const advance=()=>inFlight??(inFlight=tick().finally(()=>{inFlight=null;}));
    async function run(){
      while((await advance()).state==='waiting')await new Promise(resolve=>setTimeout(resolve,100));
      return snapshot();
    }
    return {advance,stop,run};
  }
  globalThis.spoonStudioRecording=Object.freeze({open,replay,step,manual,actionTarget,nativeGestures,captureClick,clickAdapter,hash,writeControl});
  return true;
}

export async function runStudioRecordingPage(tabId, documentId, func, args, starting) {
  if (starting) {
    const [setup]=await chrome.scripting.executeScript({
      target:{tabId,frameIds:[0]},func:installStudioRecording,args:[args[0]]
    });
    if (setup?.frameId!==0 || !setup.documentId || setup.result!==true) return [];
    documentId=setup.documentId;
  }
  return chrome.scripting.executeScript({
    target:documentId?{tabId,documentIds:[documentId]}:{tabId,frameIds:[0]},func,args
  });
}

// All Studio adapters use the same document-bound injection and response contract.
export async function runStudioPage(job,func,args,starting=false) {
  const frame=job.nonce?chrome.runtime.getURL('studio.html')+'#'+job.nonce:null;
  const [response]=await runStudioRecordingPage(job.tabId,job.documentId,func,args(frame),starting);
  return response?.frameId===0 && response.documentId?response:null;
}
