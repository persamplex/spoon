// Serialized into the isolated, top-frame world by chrome.scripting. This
// Record observes real user gestures. Explicit Test can replay eligible chooser actions.
export function modelPage(origin,command,token,recipe,studioURL) {
  if(window!==window.top || location.origin!==origin) return {state:'failed'};
  const key='__spoonModelObservation';
  const previous=globalThis[key];
  if(previous?.replay && (command==='read'||command==='cancel')) {
    if(previous.token!==token)return {state:'failed'};
    if(command==='cancel')previous.replay.stop('cancelled');
    return previous.replay.advance();
  }
  if(['read','cancel','finish'].includes(command)){
    if(previous?.token!==token)return {state:'failed'};
    if(command==='cancel')previous.close();
    if(command==='finish')return previous.save();
    return previous.read();
  }
  previous?.replay?.stop('cancelled');
  previous?.close?.();
  const recorder=globalThis.spoonStudioRecording;
  if(!recorder)return {state:'failed'};
  const job={token,location:location.href};
  globalThis[key]=job;
  const guard=()=>globalThis[key]===job && location.href===job.location && document.visibilityState==='visible' &&
    globalThis.spoonStudioHost?.allowsTestOutline(studioURL);
  if(command==='start'){
    const rows=[],gestures=recorder.nativeGestures();
    let status='waiting',session;
    const describe=row=>row.reason?'Cannot replay · '+row.reason:'Click · '+row.tag;
    const snapshot=()=>({state:status,steps:rows.map(describe)});
    function add(el,pointer=false){
      if(rows.length>=8){status='limit';session.close();return null;}
      rows.at(-1)?.seal?.();
      const row=el.getRootNode()===document?recorder.captureClick(el,pointer):recorder.manual('shadow root');
      rows.push(row);
      return row;
    }
    function native(el,event){
      const row=gestures.record(el,event,()=>add(el));
      if(!row || row.reason)return;
      if(el.matches('input[type=range]')){
        row.value={number:el.valueAsNumber,bounds:[el.min,el.max,el.step].join('|')};
      }else if(!el.multiple && el.selectedIndex>=0){
        row.value={index:el.selectedIndex,label:recorder.hash(el.options[el.selectedIndex].label)};
      }else row.reason='unsupported selection';
    }
    session=recorder.open({
      activate(el,source,raw,pointer){
        if(source!=='click')return;
        if(raw.getRootNode()!==document){add(raw);return;}
        if(el.matches('select,input[type=range]'))return native(el,source);
        gestures.reset();
        add(el,pointer);
      },
      value(el,type){if(type==='change')native(el,'change');},
      invalid(reason){status=reason;}
    });
    job.close=()=>{session.close();status='cancelled';};
    job.read=()=>{
      if(status==='limit')return {...snapshot(),state:'failed',index:9,step:'Capture',cause:'limit'};
      return guard() && session.current()?snapshot():{state:'failed',cause:status==='timeout'?'timeout':'stale'};
    };
    job.save=async()=>{
      if(job.read().state!=='waiting')return job.read();
      if(!rows.length)return {...snapshot(),empty:true};
      session.close();
      const bad=rows.findIndex(row=>row.reason);
      if(bad!==-1)return {...snapshot(),state:'failed',step:'Click',cause:rows[bad].reason,index:bad+1};
      const steps=await Promise.all(rows.map(async row=>{
        const item=await row.seal();
        if(row.value)item.proof.value=row.value.label?{...row.value,label:await row.value.label}:row.value;
        return item;
      }));
      if(!guard() || status!=='waiting')return {state:'failed',cause:'stale'};
      status='verified';
      return {...snapshot(),recipe:{version:3,steps,proof:{kind:'clicks'}}};
    };
    return snapshot();
  }
  if(command==='replay' && recipe?.version===3){
    if(!Array.isArray(recipe.steps) || !recipe.steps.length || recipe.steps.length>8 ||
       recipe.steps.some(item=>item?.kind!=='click'||!item.target||!item.proof))return {state:'failed',cause:'recapture'};
    job.replay=recorder.replay(recipe.steps,guard,{
      name:item=>'Click '+item.target.tag,...recorder.clickAdapter()
    });
    return {state:'waiting'};
  }
  // Existing chooser recipes retain their original selection checks.
  const chooserRoles='[role="listbox"],[role="menu"],[role="tablist"]';
  const triggers=':is(button,[role=button]):is([aria-controls][aria-expanded],[aria-haspopup=true],[aria-haspopup=menu],[aria-haspopup=listbox],[aria-haspopup=dialog])';
  const visible=node=>node.isConnected&&node.getClientRects().length>0&&!node.closest('[hidden],[aria-hidden="true"],[inert],[disabled],[aria-disabled="true"]')&&getComputedStyle(node).visibility==='visible';
  const clean=text=>{
    if(!text || text.length>120)return '';
    const label=text.trim().replace(/\s+/gu,' ').normalize('NFC');
    return label.length<=60&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(label)?label:'';
  };
  function label(node) {
    if(node.hasAttribute('aria-label')) return clean(node.getAttribute('aria-label'));
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT,{
      acceptNode:text=>text.parentElement?.closest('[hidden],[aria-hidden="true"],script,style,input,textarea,svg') ?
        NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    let text='';
    for(let next; (next=walker.nextNode());) {
      text+=next.data;
      if(text.length>120)return '';
    }
    return clean(text);
  }
  const tag=node=>node instanceof HTMLSelectElement?'select':node.getAttribute('role');
  const expectedGroup=node=>tag(node)+':'+clean(node.getAttribute('aria-label'));
  const allowedGroup=node=>node && visible(node) && !(node instanceof HTMLSelectElement?node.multiple:node.getAttribute('aria-multiselectable')==='true');
  const sliderSelector='input[type="range"][aria-label][aria-valuetext]';
  const choices={option:'listbox',menuitemradio:'menu',menuitem:'menu',tab:'tablist'};
  const accessibleGroup=node=>clean(node.getAttribute('aria-label'));
  function safeButton(node) {
    if(node.closest('a,[contenteditable]'))return false;
    if(node instanceof HTMLButtonElement)return !node.form || node.type==='button';
    return ['div','span','li'].includes(node.localName) && !node.closest('form,a,[contenteditable]');
  }
  function actionable(node) {
    if(!node || !visible(node))return false;
    const rect=node.getBoundingClientRect();
    const x=Math.max(0,rect.left)+Math.min(innerWidth,rect.right);
    const y=Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom);
    const hit=document.elementFromPoint(x/2,y/2);
    return node.contains(hit);
  }
  function associated(trigger,group) {
    if(group.id && trigger.getAttribute('aria-controls')===group.id)return true;
    return (trigger.getAttribute('aria-haspopup')==='true'?'menu':trigger.getAttribute('aria-haspopup'))===group.getAttribute('role') &&
      !!accessibleGroup(group) && label(trigger)===accessibleGroup(group);
  }
  function sliderIdentity(control) {
    if(!control.matches(sliderSelector) || !visible(control) || control.readOnly)return null;
    const group=control.closest('[role="dialog"][aria-label],fieldset[aria-label]');
    // Prefer a named dialog so reopening a rebuilt picker is unambiguous.
    const scope=control.closest('[role="dialog"][aria-label]')??group;
    const scopeName=scope && clean(scope.getAttribute('aria-label'));
    const controlName=clean(control.getAttribute('aria-label'));
    const min=Number(control.min),max=Number(control.max),stride=Number(control.step);
    const value=control.valueAsNumber,units=(max-min)/stride,position=(value-min)/stride;
    if(!scopeName||!controlName||!allowedGroup(scope)||!control.hasAttribute('min')||
       !control.hasAttribute('max')||!control.hasAttribute('step')||
       !Number.isInteger(units)||units<1||units>31||!Number.isInteger(position)||position<0||position>units)return null;
    return {group:scope,descriptor:{kind:'range',group:JSON.stringify([scopeName,controlName,min,max,stride]),},position,label:clean(control.getAttribute('aria-valuetext'))};
  }
  let issue;
  function inspect(descriptor,original) {
    issue='missing';
    if(descriptor.kind==='range'){
      const controls=document.querySelectorAll(sliderSelector);
      if(controls.length>120)return null;
      const matches=[];
      for(const node of controls){
        const info=sliderIdentity(node);
        if(info?.descriptor.group===descriptor.group)matches.push({node,info});
      }
      if(matches.length!==1){if(matches.length>1)issue='ambiguous';return null;}
      const {node,info}=matches[0];
      return {node,group:info.group,label:info.label,position:info.position,active:info.label===descriptor.label &&
        (!Number.isInteger(descriptor.position)||info.position===descriptor.position)};
    }
    const groups=document.querySelectorAll(descriptor.kind==='select'?'select':chooserRoles);
    if(groups.length>120){issue='ambiguous';return null;}
    const matches=Array.from(groups).filter(n=>allowedGroup(n)&&expectedGroup(n)===descriptor.group);
    if(matches.length!==1){if(matches.length>1)issue='ambiguous';return null;}
    const [group]=matches;
    if(original && group!==original && descriptor.group.endsWith(':'))return null;
    let items;
    if(descriptor.kind==='select') {
      if(group.options.length>120)return null;
      items=Array.from(group.options).filter(item=>!item.disabled&&!item.hidden&&!item.closest('optgroup[disabled]'));
    } else {
      if(!Object.hasOwn(choices,descriptor.kind))return null;
      const nodes=group.querySelectorAll('[role="'+descriptor.kind+'"]');
      if(nodes.length>120)return null;
      items=Array.from(nodes).filter(item=>item.closest(chooserRoles)===group && visible(item));
    }
    const matched=items.filter(item=>label(item)===descriptor.label);
    if(matched.length!==1){issue=matched.length?'ambiguous':'changed';return null;}
    const selected=items.filter(item=>descriptor.kind==='select'?item.selected:
      item.getAttribute(item.hasAttribute('aria-checked')?'aria-checked':'aria-selected')==='true');
    return {node:matched[0],group,active:selected.length===1 && selected[0]===matched[0]};
  }
  function replay() {
    const proof=recipe?.proof;
    if(!proof || typeof proof.group!=='string' || typeof proof.label!=='string' || proof.group.endsWith(':') ||
       (proof.kind==='range'&&!Number.isInteger(proof.position)))return {state:'failed',cause:'recapture'};
    const steps=recipe.version===2?recipe.steps:recipe.steps.map(row=>
      row.kind==='open'?recorder.step('open',row):recorder.step('choose',proof));
    if(!steps.length || steps.length>8 || !steps.some(row=>row.kind==='choose'))return {state:'failed',cause:'recapture'};
    const plan=[...steps,recorder.step('verify',proof)];
    function pressOpener(opener) {
      if(!opener)return 'recapture';
      const nodes=document.querySelectorAll(triggers);
      if(nodes.length>120)return 'ambiguous';
      const matches=[...nodes].filter(node=>visible(node)&&safeButton(node)&&label(node)===opener.label&&
        (!opener.popup||node.getAttribute('aria-haspopup')===opener.popup));
      if(matches.length!==1)return matches.length?'ambiguous':'missing';
      const [node]=matches;
      if(!actionable(node))return 'covered';
      if(node.getAttribute('aria-expanded')==='true')return 'changed';
      openedBy=node;
      HTMLElement.prototype.click.call(node);
      return 'clicked';
    }
    function select(found){
      const {node,group}=found;
      const control=proof.kind==='select'?group:node;
      if(!actionable(control))return 'covered';
      if(proof.kind==='range'||proof.kind==='select'){
        const proto=proof.kind==='range'?HTMLInputElement.prototype:HTMLSelectElement.prototype;
        const key=proof.kind==='range'?'value':'selectedIndex';
        const value=proof.kind==='range'?Number(node.min)+proof.position*Number(node.step):node.index;
        if(proof.kind==='range'&&(value<Number(node.min)||value>Number(node.max)))return 'recapture';
        if((control.form||group.closest('form'))?.querySelector('input[type=password]'))return 'unsafe';
        recorder.writeControl(control,()=>Object.getOwnPropertyDescriptor(proto,key).set.call(control,value),guard,true);
      }else{
        if(!safeButton(node))return 'unsafe';
        HTMLElement.prototype.click.call(node);
      }
      return 'done';
    }
    let openedBy=null;
    const inspectChoice=()=>{
      const found=inspect(proof);
      return found || (issue==='ambiguous'?'ambiguous':{wait:issue});
    };
    job.replay=recorder.replay(plan,guard,{
      name:item=>item.kind==='open'?'Open picker':item.kind==='verify'?'Verify selection':'Apply recorded choice',
      perform(item,index){
        const found=inspectChoice();
        if(item.kind==='open'){
          if(found.node)return 'unchanged';
          if(found==='ambiguous'||issue==='changed')return issue;
          const result=pressOpener(item.target);
          return result==='clicked'?'issued':result;
        }
        if(!found.node){
          // Older recordings did not store the explicit reopen for verification.
          if(recipe.version!==2 && item.kind==='verify' && issue==='missing' && steps[0].kind==='open'){
            const result=pressOpener(steps[0].target);
            return result==='clicked'?'issued':result;
          }
          return found;
        }
        if(item.kind==='verify')return found.active?'done':{wait:'unverified'};
        if(item.kind!=='choose' || item.target.kind!==proof.kind || item.target.group!==proof.group ||
           item.target.label!==proof.label)return 'recapture';
        const result=select(found);
        return result==='done'?'issued':result;
      },
      verify(item,index){
        const found=inspectChoice();
        if(!found.node){
          if(item.kind==='open' && issue==='missing')return {wait:'picker-missing'};
          if(item.kind==='choose' && plan[index+1].kind==='open' && issue==='missing')return 'done';
          if(item.kind==='choose' && recipe.version!==2 && issue==='missing')return 'done';
          return found;
        }
        if(item.kind==='open')return associated(openedBy,found.group)?'done':'changed';
        return found.active?'done':{wait:'unverified'};
      }
    });
    return {state:'waiting'};
  }
  if(command==='replay')return replay();
  return {state:'failed'};
}
