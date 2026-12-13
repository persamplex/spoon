// Serialized by Chrome. Only identified settings with observable outcomes are replayable.
export async function workflowPage(origin, command, token, studioURL, saved) {
  if (self!==top || location.origin!==origin) return {state:'stale'};
  if(command!=='cancel' && !globalThis.crypto?.subtle)return {state:'blocked',reason:'secure-context'};
  const key='__spoonSettingsWorkflowV1';
  const pageJob=globalThis[key];
  const recorder=globalThis.spoonStudioRecording;
  const href=location.href;
  const expanded=()=>document.visibilityState==='visible' && document.hasFocus() &&
    location.href===href && globalThis.spoonStudioHost?.allowsTestOutline(studioURL)===true;
  const groupSelector='[role="group"][aria-label]';
  const controlSelector='input[type="range"],select:not([multiple])';
  const toggleSelector=':is(button,[role=button],[role=menuitem])[aria-controls][aria-expanded]';
  const switchSelector='input[type=checkbox],input[type=radio],[role=switch][aria-checked],[role=checkbox][aria-checked],[role=menuitemcheckbox][aria-checked],[role=menuitemradio][aria-checked],[role=option][aria-selected],[role=tab][aria-selected],button[aria-pressed],[role=button][aria-pressed]';
  const targetSelector=controlSelector+',details,'+toggleSelector+','+switchSelector;
  const preferences=/^(?:settings|preferences|display|appearance|accessibility|(?:display|appearance|accessibility) (?:settings|preferences))$/iu;
  const identifiers=/^[A-Za-z][A-Za-z0-9_-]{1,39}$/u;
  const credential='input:is([type="password"],[autocomplete~="username"],[autocomplete~="current-password"],[autocomplete~="new-password"],[autocomplete~="one-time-code"])';
  const sensitive=/(?:password|login|sign.?in|account|credential|secret|token|payment|credit|otp|passcode|api.?key|delete|purchase|send|billing|subscribe)/iu;
  const visible=el=>el.isConnected && el.getClientRects().length>0 &&
    !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true});
  const safePage=()=>!Array.from(document.querySelectorAll(credential+',dialog[open],[role=dialog],[role=alertdialog]')).some(visible);
  const guard=()=>expanded() && safePage();
  const sha=recorder?.hash;
  const pageHash=()=>sha('workflow-page\0'+location.pathname);
  const label=el=>(el.getAttribute('aria-label')||'').trim();
  function disclosure(el){
    if(el instanceof HTMLDetailsElement){
      const summaries=el.querySelectorAll(':scope > summary');
      return summaries.length===1 && !sensitive.test(label(summaries[0]))
        ? {surface:summaries[0],region:el,open:el.open}:null;
    }
    if(!el.matches(toggleSelector))return null;
    const id=el.getAttribute('aria-controls'),expanded=el.getAttribute('aria-expanded');
    if(!identifiers.test(id) || !['true','false'].includes(expanded))return null;
    const regions=document.querySelectorAll('#'+CSS.escape(id));
    const region=regions[0];
    if(regions.length!==1 || region===el || region.contains(el) || !region.matches('section,[role="region"],[role=menu],[role=listbox]') ||
       region.closest(groupSelector)!==el.closest(groupSelector) || !label(region))return null;
    return {surface:el,region,open:expanded==='true'};
  }
  function identify(el) {
    if(!el.matches(targetSelector) || el.getRootNode()!==document || el.form ||
       el.closest('form,a,[contenteditable]') || (el.closest('button,[role="button"]') && !el.matches(toggleSelector+','+switchSelector)) ||
       el.matches(':disabled,[readonly],[aria-disabled="true"]') || el.closest('[aria-disabled="true"]')) return null;
    const group=el.closest(groupSelector);
    const groupLabel=group&&label(group).replace(/\s+/gu,' ').toLowerCase();
    const hint=el.getAttribute('data-testid')||el.id;
    if(!preferences.test(groupLabel||'') || !identifiers.test(hint) || sensitive.test(hint) ||
       sensitive.test([label(el),el.name,el.autocomplete].join(' '))) return null;
    if(el.matches(switchSelector)){
      const attr=el.matches('input')?'checked':el.hasAttribute('aria-pressed')?'aria-pressed':
        el.hasAttribute('aria-selected')?'aria-selected':'aria-checked';
      if(attr!=='checked' && !['true','false'].includes(el.getAttribute(attr)))return null;
      const title=label(el)||el.labels?.[0]?.textContent||el.textContent;
      if(!title?.trim() || title.length>100 || sensitive.test(title))return null;
      return {kind:'toggle',anchor:JSON.stringify(['toggle',groupLabel,hint,el.localName,el.type,el.getAttribute('role'),attr,title.trim()]),
        on:attr==='checked'?el.checked:el.getAttribute(attr)==='true'};
    }
    const state=disclosure(el);
    if(!state && (!el.matches(controlSelector) || !(label(el) || el.labels?.length)))return null;
    const kind=state?'disclosure':el instanceof HTMLSelectElement?'select':'range';
    const route=state&&state.surface===el?label(el)+'\0'+state.region.id:'';
    if(route.length>100 || sensitive.test(route))return null;
    return {kind,anchor:'workflow-target\0'+kind+'\0'+groupLabel+'\0'+hint+(state?'\0'+route:''),state};
  }
  const surface=el=>disclosure(el)?.surface??el;
  function exposed(el) {
    const target=surface(el);
    if(!visible(target))return false;
    const r=target.getBoundingClientRect();
    const x=r.left+r.width/2,y=r.top+r.height/2;
    return target.contains(document.elementFromPoint(x,y));
  }
  function viewport(){
    const root=document.scrollingElement,max=(root?.scrollHeight??0)-(root?.clientHeight??0);
    return max>0?{el:root,max,current:Math.round(1000*root.scrollTop/max)}:null;
  }
  function take(el,kind) {
    if(kind==='range'){
      const step=Number(el.step||1),min=Number(el.min||0),max=Number(el.max||100),value=el.valueAsNumber;
      const positions=(max-min)/step, offset=(value-min)/step;
      return [step,min,max,value].every(Number.isFinite) && step>0 && max>min && positions<=256 &&
        Math.abs(min)<=100000 && Math.abs(max)<=100000 && value>=min && value<=max &&
        Math.abs(offset-Math.round(offset))<1e-8 ? {min,max,step,value}:null;
    }
    const position=el.selectedIndex, option=el.options[position];
    return option && !option.disabled && !option.hidden && !option.closest('optgroup[disabled]') &&
      el.options.length<=64 && position>=0 && option.label.length<=80 && !sensitive.test(option.label)
      ? {position,count:el.options.length,marker:option.label.trim().normalize('NFC')}:null;
  }
  function publicStep({kind,min,step,value,position,open,reason,tag}) {
    if(kind==='click')return {kind,tag};
    if(kind==='manual')return {kind,reason};
    if(kind==='scroll')return {kind,position};
    if(kind==='disclosure'||kind==='toggle')return {kind,open};
    return kind==='range'?{kind,position:Math.round((value-min)/step)+1}:{kind,position:position+1};
  }

  if(command==='cancel'){
    if(pageJob?.token===token){pageJob.stop();delete globalThis[key];}
    return {state:'idle'};
  }
  if(command==='record'){
    if(!recorder || !guard())return {state:'blocked'};
    pageJob?.stop();
    const steps=[];
    let invalid=false,limited=false,session,pending=0;
    const initial=new WeakSet(document.querySelectorAll(targetSelector));
    const gestures=recorder.nativeGestures();
    function append(step,force=false) {
      if(limited || !session.current())return;
      const last=steps.at(-1);
      last?.step.seal?.();
      const identity=JSON.stringify(step);
      if(!force && last?.identity===identity)return;
      if(steps.length===8){limited=true;session.close();return;}
      const row={identity,step};
      steps.push(row);
      return row;
    }
    const manual=reason=>({kind:'manual',reason});
    function unique(target){
      return [...document.querySelectorAll(targetSelector)].filter(el=>identify(el)?.anchor===target.anchor).length===1;
    }
    function recordToggle(el,target){
      const row=append(manual('unverified'),true);
      if(!row)return;
      const prior=target.state?.open??target.on;
      pending++;
      setTimeout(()=>{
        pending--;
        if(invalid || !session.current() || !guard())return;
        const now=identify(el);
        if(now?.anchor!==target.anchor){row.step=manual('changed');return;}
        if(!unique(now)){row.step=manual('ambiguous');return;}
        const open=now.state?.open??now.on;
        // Checkbox pre-activation runs before capture-phase click handlers.
        if(open===prior && !el.matches('input'))return;
        if(now.state && !(now.state.region instanceof HTMLDetailsElement) && visible(now.state.region)!==open)return;
        row.step={kind:target.kind,anchor:target.anchor,open,dynamic:!initial.has(el)};
      },140);
    }
    function native(el,target,event){
      const state=take(el,target.kind);
      const data=state?{kind:target.kind,anchor:target.anchor,...state,dynamic:!initial.has(el)}:manual('unsupported');
      const row=gestures.record(el,event,()=>append(data,true));
      if(row)row.step=data;
    }
    session=recorder.open({
      activate(el,kind,raw,pointer){
        if(kind!=='click')return;
        if(!safePage()){append(manual('blocked'),true);return;}
        if(raw.getRootNode()!==document){append(manual('shadow'),true);return;}
        const entry=el.matches('summary')?el.parentElement:el;
        const target=identify(entry);
        if(!target || !exposed(entry)){
          gestures.reset();
          append(target?manual('hidden'):recorder.captureClick(el,pointer),true);
          return;
        }
        if(!unique(target)){append(manual('ambiguous'),true);return;}
        if(target.state || target.kind==='toggle'){
          gestures.reset();
          recordToggle(entry,target);
        }else native(entry,target,'click');
      },
      value(el,eventType){
        if(eventType!=='change')return;
        if(!guard() || !exposed(el)){
          append(manual(guard()?'hidden':'blocked'),true);
          return;
        }
        const target=identify(el);
        if(!target || !unique(target)){append(manual(target?'ambiguous':'unsupported'),true);return;}
        native(el,target,'change');
      },
      viewport(){
        const position=viewport()?.current;
        if(Number.isInteger(position))append({kind:'scroll',position});
      },
      invalid(){invalid=true;}
    });
    const check=()=>!invalid && expanded() && (limited || session.current());
    globalThis[key]={token,check,steps,limit:()=>limited,pending:()=>pending,flush:session.flushViewport,stop:()=>session.close()};
    return {state:'recording',steps:[]};
  }
  if(command==='read' || command==='save'){
    if(pageJob?.token!==token || !pageJob.check?.())return {state:'stale'};
    if(command==='save')pageJob.flush();
    const steps=pageJob.steps.map(row=>row.step);
    if(command==='read')return {state:'recording',steps:steps.map(publicStep),limited:pageJob.limit()};
    if(pageJob.limit())return {state:'limit'};
    if(pageJob.pending())return {state:'settling'};
    if(!steps.length)return {state:'empty'};
    const path=await pageHash();
    const items=await Promise.all(steps.map(async row=>{
      if(row.kind==='click')return row.seal();
      const {anchor,marker,dynamic=false,reason,kind,...proof}=row;
      return recorder.step(kind,anchor?await sha(anchor):null,{...proof,dynamic,
        ...(kind==='select'?{option:await sha('workflow-option\0'+marker)}:{})},reason);
    }));
    if(globalThis[key]!==pageJob || !pageJob.check())return {state:'stale'};
    pageJob.stop();delete globalThis[key];
    return {state:'saved',recipe:{version:2,path,items}};
  }

  if(command!=='test' || !recorder || !guard() || saved.path!==await pageHash() || !guard())return {state:'blocked'};
  const steps=saved.items.map(item=>saved.version===2?item:recorder.step(item.kind,item.target,item));
  const evidence=step=>({...step.proof,kind:step.kind,target:step.target});
  if(saved.items.some(step=>step.kind==='manual'))
    return {state:'blocked',index:saved.items.findIndex(step=>step.kind==='manual'),reason:steps.find(item=>item.kind==='manual').reason||'manual'};
  pageJob?.stop();
  let stopped=false;
  const testJob={token,stop:()=>{stopped=true;}};
  globalThis[key]=testJob;
  const active=()=>!stopped && globalThis[key]===testJob && guard();
  async function resolve(step, layout) {
    if(step.kind==='scroll'){
      const view=viewport();
      return active() && view?{el:view.el}:{reason:'missing'};
    }
    const found=document.querySelectorAll(targetSelector);
    if(found.length>96)return {reason:'ambiguous'};
    const candidates=Array.from(found).map(el=>({el,data:identify(el)})).filter(({data})=>data?.kind===step.kind);
    const pairs=await Promise.all(candidates.map(async({el,data})=>({el,anchor:data.anchor,hash:await sha(data.anchor)})));
    const matches=pairs.filter(({el,anchor,hash})=>hash===step.target && identify(el)?.anchor===anchor);
    if(matches.length!==1)return {reason:matches.length?'ambiguous':'missing'};
    const [{el,anchor}]=matches;
    const view=surface(el),r=view.getBoundingClientRect();
    const offscreen=r.bottom<=0 || r.top>=innerHeight;
    const willReveal=layout?.open.some(region=>region.contains(el));
    const mayExpose=()=>exposed(el) || (layout?.scroll && offscreen && visible(view)) ||
      (willReveal && !el.closest('[inert]'));
    if(!mayExpose())return {reason:'hidden'};
    if(step.kind==='select'){
      const option=el.options[step.position];
      if(el.options.length!==step.count || !option || option.disabled || option.hidden || option.closest('optgroup[disabled]') ||
         option.label.length>80 || await sha('workflow-option\0'+option.label.trim().normalize('NFC'))!==step.option)
        return {reason:'changed'};
    }else if(step.kind==='range'){
      const data=take(el,'range');
      if(!data || ['min','max','step'].some(name=>step[name]!==data[name]))return {reason:'changed'};
    }else if(step.kind==='disclosure'){
      const data=disclosure(el);
      if(!data || !(data.region instanceof HTMLDetailsElement) && visible(data.region)!==data.open)
        return {reason:'changed'};
    }
    if(!active() || identify(el)?.anchor!==anchor || !mayExpose())return {reason:'stale'};
    return {el};
  }
  function read(el,step){
    if(step.kind==='scroll')return viewport()?.current;
    if(step.kind==='toggle')return identify(el)?.on;
    if(step.kind==='disclosure')return disclosure(el)?.open;
    return step.kind==='range'?el.valueAsNumber:el.selectedIndex;
  }
  const expected=step=>['toggle','disclosure'].includes(step.kind)?step.open:step.kind==='range'?step.value:step.position;
  function matches(el,step){
    if(step.kind==='scroll')return Math.abs(read(el,step)-step.position)<=1;
    return read(el,step)===expected(step);
  }
  function apply(el,step){
    if(step.kind==='scroll'){
      const max=viewport()?.max;
      if(max)window.scrollTo({top:Math.round(max*step.position/1000),behavior:'instant'});
      return;
    }
    if(step.kind==='disclosure'||step.kind==='toggle'){
      HTMLElement.prototype.click.call(surface(el));
      return;
    }
    const prop=step.kind==='range'?'valueAsNumber':'selectedIndex';
    const proto=step.kind==='range'?HTMLInputElement.prototype:HTMLSelectElement.prototype;
    recorder.writeControl(el,()=>Object.getOwnPropertyDescriptor(proto,prop).set.call(el,expected(step)),
      active,false,()=>matches(el,step));
  }
  try{
    const planned=[],layout={scroll:false,open:[]};
    for(const [index,item] of steps.entries()){
      if(item.kind==='click')continue;
      const step=evidence(item);
      const match=await resolve(step,layout);
      if(!active())return {state:'blocked',index,reason:'stale'};
      if(!match.el){
        if(index && step.dynamic && match.reason==='missing')continue;
        return {state:'blocked',index,reason:match.reason};
      }
      planned[index]=match.el;
      if(step.kind==='scroll')layout.scroll=true;
      if(step.kind==='disclosure' && step.open)layout.open.push(disclosure(match.el).region);
    }
    const clicks=recorder.clickAdapter();
    const runner=recorder.replay(steps,active,{
      name:item=>item?.kind,
      async perform(item,index,current){
        if(item.kind==='click')return clicks.perform(item,index,current);
        const step=evidence(item);
        const {el,reason}=await resolve(step);
        if(!el)return step.dynamic && ['missing','hidden'].includes(reason)?{wait:reason}:reason;
        if(!current() || planned[index] && planned[index]!==el)return 'stale';
        planned[index]=el;
        if(matches(el,step))return 'unchanged';
        apply(el,step);
        return 'issued';
      },
      async verify(item,index){
        if(item.kind==='click')return clicks.verify(item);
        const step=evidence(item);
        const {el,reason}=await resolve(step);
        if(!el)return reason;
        if(el!==planned[index])return 'stale';
        return matches(el,step)?'done':{wait:'unverified'};
      }
    });
    const result=await runner.run();
    return result.state==='verified'?{state:'passed',total:steps.length,results:result.results}:
      {state:'blocked',index:result.index-1,reason:result.cause,results:result.results};
  }finally{if(globalThis[key]===testJob)delete globalThis[key];}
}
