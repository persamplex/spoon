import {mountStudioViewHeader} from '../shared/studio-view-header.js';

const elements=[
  ['input','Input','the message box'],
  ['send','Send button','the send button'],
  ['answer','Answer region','the latest assistant reply'],
];
const validStates=new Set(['idle','capturing','saved','passed','failed']);

export function mountElements(panel,request) {
  const find=id=>panel.querySelector('#element-'+id);
  const summary=panel.querySelector('summary');
  const list=find('list'),detail=find('detail'),status=find('status'),instruction=find('instruction');
  const buttons=Object.fromEntries(['capture','test','pick','stop','repeat','parent','child','lock'].map(id=>[id,find(id)]));
  const validation=find('validation'),validate=find('validate'),badge=find('validation-result'),checks=find('checks');
  const configured=new Map();
  let parents=[],locked=false,canParent=false,canChild=false;
  let selected=null,capturing=false,ready=false,busy=false,disposed=false,timer,generation=0,pending=null,interrupting=false;
  const header=mountStudioViewHeader(panel.querySelector('header'),{onCollapse:()=>{
    if(!interrupt())collapse();
    else void pending?.then(()=>{if(!capturing)collapse();});
  }});
  function collapse(){panel.open=false;summary.focus();}

  function say(message,quiet=false) {
    status.classList.toggle('visually-hidden',quiet);
    if(status.textContent!==message)status.textContent=message;
  }

  function show(next) {
    find('trace').replaceChildren();
    selected=next;
    checks.replaceChildren();
    checks.hidden=true;
    badge.hidden=true;
    delete validate.dataset.verified;
    say('');
    render();
    header.focus();
  }

  const rows=new Map(elements.map(item=>{
    const [kind,label]=item,row=document.createElement('li'),button=document.createElement('button');
    const name=document.createElement('span'),state=document.createElement('small');
    button.type='button';
    name.textContent=label;
    button.append(name,state);
    row.append(button);
    button.addEventListener('click',event=>{if(event.isTrusted&&!busy&&configured.has(kind))show(item);});
    list.append(row);
    return [kind,{button,state}];
  }));

  function render() {
    const [kind,label,target]=selected??[];
    const saved=configured.get(kind);
    list.hidden=Boolean(selected);
    detail.hidden=!selected;
    validation.hidden=Boolean(selected);
    validate.disabled=busy||!elements.every(([key])=>configured.get(key)===true);
    validate.textContent=busy&&!checks.hidden?'Checking…':'Validation';
    for(const [key,{state,button}] of rows) {
      state.textContent=configured.has(key)?configured.get(key)?'Saved':'Not captured':'—';
      button.disabled=busy||!configured.has(key);
    }
    find('current').textContent=saved?'Saved for this site':'Not captured';
    const guidance=capturing
      ? locked ? 'Selection locked. Save it or choose Follow pointer.'
        : 'Point or Tab to '+target+'. Click to lock without activating it, then choose Save element.'
      : saved?'Test only locates this element. It doesn’t click, send, or read chat text.':'Capture a location once for every session and model on this site.';
    if(instruction.textContent!==guidance)instruction.textContent=guidance;
    buttons.capture.hidden=capturing||saved;
    buttons.test.hidden=capturing||!saved;
    buttons.repeat.hidden=capturing||!saved;
    buttons.pick.hidden=buttons.stop.hidden=!capturing;
    for(const button of Object.values(buttons))button.disabled=busy;
    buttons.pick.disabled=busy||!ready;
    find('picker-tools').hidden=!capturing;
    buttons.parent.disabled=busy||!canParent;
    buttons.child.disabled=busy||!canChild;
    buttons.lock.disabled=busy||!ready;
    buttons.lock.textContent=locked?'Follow pointer':'Lock';
    panel.setAttribute('aria-busy',String(busy));
    header.render([...parents,{label:'Chat elements',open:()=>show(null)},...(selected?[{label}]:[])],busy||capturing);
  }

  function accept(result) {
    if(!validStates.has(result?.state))throw Error('Could not confirm the element status.');
    if(result.steps)find('trace').replaceChildren(...result.steps.map(text=>{
      const row=document.createElement('li');
      row.textContent=text;
      return row;
    }));
    capturing=result.state==='capturing';
    ready=capturing&&result.ready===true;
    locked=capturing&&result.locked===true;
    canParent=capturing&&result.canParent===true;
    canChild=capturing&&result.canChild===true;
    if(result.state==='saved')configured.set(selected[0],true);
    say(capturing&&!result.reason?'':result.message||'',result.state==='passed');
    render();
    clearTimeout(timer);
    if(capturing)timer=setTimeout(()=>void checkCapture(),500);
  }

  async function checkCapture() {
    if(disposed||!capturing||!panel.isConnected)return;
    const kind=selected[0],revision=generation;
    try {
      const result=await request('elements:state',{kind});
      if(!disposed&&!busy&&capturing&&generation===revision) {
        const hadFocus=detail.contains(document.activeElement);
        accept(result);
        if(hadFocus&&!capturing)header.focus();
      }
    } catch {
      if(!disposed&&!busy&&capturing&&generation===revision) {
        ready=false;
        say('Could not check capture. Try Stop.');
        render();
        timer=setTimeout(()=>void checkCapture(),1000);
      }
    }
  }

  async function run(task) {
    if(disposed||busy)return;
    busy=true;
    render();
    try {await task();}
    catch(error) {if(!disposed)say(error?.message||'Could not update the chat element.');}
    finally {busy=false;if(!disposed)render();}
  }

  function act(action) {
    generation++;
    clearTimeout(timer);
    say('');
    const operation=run(async()=>{
      const result=await request('elements:'+action,{kind:selected[0]});
      if(!disposed)accept(result);
    });
    pending=operation;
    return operation.finally(()=>{
      if(pending===operation)pending=null;
      if(disposed||interrupting)return;
      if(capturing) {
        clearTimeout(timer);
        timer=setTimeout(()=>void checkCapture(),500);
        if(action==='capture')instruction.focus();
      } else header.focus();
    });
  }

  function interrupt() {
    if(interrupting)return true;
    if(!capturing&&!pending)return false;
    interrupting=true;
    const completion=Promise.resolve(pending).then(async()=>{
      if(!disposed&&capturing)await act('stop');
    }).finally(()=>{
      if(pending===completion)pending=null;
      interrupting=false;
      if(!disposed&&capturing) {
        clearTimeout(timer);
        timer=setTimeout(()=>void checkCapture(),500);
      }
    });
    pending=completion;
    return true;
  }

  for(const [id,action] of Object.entries({capture:'capture',repeat:'capture',test:'test',pick:'pick',stop:'stop',parent:'parent',child:'child',lock:'lock'})) {
    buttons[id].addEventListener('click',event=>{
      if(!event.isTrusted||busy||interrupting||!selected||buttons[id].hidden||buttons[id].disabled)return;
      void act(action);
    });
  }

  validate.addEventListener('click',event=>{
    if(!event.isTrusted||busy||interrupting||selected||validate.disabled)return;
    badge.hidden=true;
    delete validate.dataset.verified;
    checks.replaceChildren();
    checks.hidden=false;
    say('Checking two test messages…');
    const operation=run(async()=>{
      const result=await request('elements:validate');
      if(disposed||interrupting)return;
      if(result?.state!=='validated' || !Array.isArray(result.checks) ||
         result.checks.length!==elements.length || elements.some(([key],index)=>key!==result.checks[index]?.kind)) {
        throw Error(result?.message||'Could not validate the chat elements.');
      }
      if(result.delivery==='verified'){
        checks.hidden=true;
        say('');
        badge.textContent='OK';
        badge.hidden=false;
        validate.dataset.verified='true';
        return;
      }
      checks.replaceChildren(...result.checks.map(({state,message},index)=>{
        const row=document.createElement('li');
        row.textContent=elements[index][1]+': '+message;
        row.dataset.state=state;
        return row;
      }));
      say(result.delivery==='none'?'No message was sent.':'Check the conversation before trying again.');
    });
    pending=operation;
    void operation.finally(()=>{
      if(pending===operation)pending=null;
      if(!disposed&&!interrupting&&panel.open&&document.activeElement===document.body)validate.focus();
    });
  });

  panel.addEventListener('toggle',()=>{
    if(!panel.open||disposed)return;
    header.focus();
    if(configured.size)return;
    void run(async()=>{
      const result=await request('elements:list');
      if(!Array.isArray(result?.elements)||elements.some(([kind])=>!result.elements.some(item=>item?.kind===kind&&typeof item.configured==='boolean'))) {
        throw Error('Could not load the chat elements. Close and reopen this section to retry.');
      }
      for(const [kind] of elements)configured.set(kind,result.elements.find(item=>item.kind===kind).configured);
      say('');
    });
  });

  render();
  function openList(ancestors) {
    parents=ancestors;
    show(null);
  }

  return {openList,interrupt,dispose(){disposed=true;generation++;clearTimeout(timer);}};
}
