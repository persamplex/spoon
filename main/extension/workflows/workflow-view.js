import {mountStudioViewHeader} from '../shared/studio-view-header.js';

const descriptions={
  'secure-context':'Workflow needs HTTPS or a local test page.',
  unsafe:'This target is protected from replay.',
  unstable:'No unique target could be recorded.',
  covered:'The control is covered or off-screen.',
  unconfirmed:'The target did not receive the click.',
  blocked:'A dialog or protected control blocks this action.',
  unsupported:'No supported settings action or stable target.',
  shadow:'Target is inside a shadow root.',
  exception:'The control raised an error during Test.',
  timeout:'The step timed out.',
  manual:'This interaction needs you to perform it manually.',
  ambiguous:'More than one control matches the recorded target.',
  missing:'The recorded control is not available here.',
  hidden:'The recorded control is not visible or is covered.',
  changed:'The available settings no longer match the recording.',
  stale:'The page changed while testing.',
  unverified:'The page did not keep the recorded setting.'
};
export function mountWorkflow(panel,request,back){
  const find=name=>panel.querySelector('#workflow-'+name);
  const list=find('steps'),status=find('status'),record=find('record'),save=find('save'),stop=find('stop'),test=find('test');
  const header=mountStudioViewHeader(panel.querySelector('header'),{onCollapse:goBack});
  let timer=0,mode='idle',busy=false,revision=0,items=[],outcomes=[],failure=-1,limited=false;
  const say=value=>{status.textContent=value;};
  function render(){
    const observing=mode==='recording';
    record.hidden=test.hidden=observing;
    save.hidden=stop.hidden=!observing;
    record.disabled=stop.disabled=busy;
    save.disabled=busy||!items.length||limited;
    test.disabled=busy||!items.length;
    header.render([{label:'Studio',open:goBack},{label:'Workflow'}],busy);
    list.replaceChildren(...items.map((step,index)=>{
      const row=document.createElement('li');
      const name=document.createElement('strong');
      const mark=document.createElement('span');
      const ref=step.ref?' · '+step.ref.toUpperCase():'';
      if(step.kind==='click')name.textContent='Click · '+step.tag;
      else if(step.kind==='manual')name.textContent='Page interaction';
      else if(step.kind==='toggle')name.textContent='Toggle'+ref+' · '+(step.open?'On':'Off');
      else if(step.kind==='scroll')name.textContent='Scroll · '+(step.position/10)+'%';
      else if(step.kind==='disclosure')name.textContent='Disclosure'+ref+' · '+(step.open?'Open':'Close');
      else name.textContent=(step.kind==='range'?'Slider'+ref+' · Position ':'Selector'+ref+' · Option ')+step.position;
      mark.textContent=step.kind==='manual'?'Manual only · '+(descriptions[step.reason]??descriptions.manual):
        outcomes[index]==='applied'?(step.kind==='click'?'Click delivered':'Applied and verified'):outcomes[index]==='unchanged'?'Already matched':
          index===failure?'Blocked':failure>=0?'Not run':observing?'Observed':'Recorded';
      row.append(name,mark);
      return row;
    }));
  }
  async function refresh(){
    const ticket=++revision;
    const result=await request('workflow:list');
    if(ticket!==revision)return;
    mode='idle';items=result.steps??[];outcomes=[];failure=-1;limited=false;
    say(items.length?'':'No workflow saved on this site.');
    render();
  }
  async function interrupt(){
    clearTimeout(timer);
    ++revision;
    if(mode==='recording') {
      mode='idle';
      await request('workflow:stop').catch(()=>{});
      render();
    }
  }
  function goBack(){if(!busy)void interrupt().then(back);}
  function schedule(){
    clearTimeout(timer);
    timer=setTimeout(async()=>{
      if(mode!=='recording'||busy||!panel.isConnected||panel.hidden)return;
      const ticket=revision;
      try{
        const result=await request('workflow:state');
        if(ticket!==revision||busy)return;
        if(result.state!=='recording'){
          await refresh();
          say('Recording stopped because the page changed or time ran out.');
          return;
        }
        items=result.steps;limited=result.limited===true;
        if(limited)say('Step 9 reached the limit. Recording stopped. Cancel and record up to eight steps.');
      }catch{if(ticket===revision){await refresh().catch(()=>{});say('Could not check the recording.');}}
      finally{if(mode==='recording'&&!busy){render();schedule();}}
    },450);
  }
  function bind(button,task){
    button.addEventListener('click',event=>{
      if(!event.isTrusted||busy||button.disabled||button.hidden)return;
      busy=true;render();
      void task().catch(error=>say(error?.message||'Workflow is unavailable.'))
        .finally(()=>{busy=false;render();if(mode==='recording')schedule();});
    });
  }
  bind(record,async()=>{
    const result=await request('workflow:record');
    if(result.state!=='recording'){say(descriptions[result.reason]??'Could not record. Keep the approved settings page visible.');return;}
    ++revision;mode='recording';items=[];outcomes=[];failure=-1;limited=false;
    say('Click or change controls in order, then Save workflow.');
  });
  bind(save,async()=>{
    const result=await request('workflow:save');
    if(result.state==='saved'){
      clearTimeout(timer);++revision;mode='idle';items=result.steps;
      say('Workflow saved on this site.');
    }else if(result.state==='settling')say('Waiting for the last control to settle. Try Save again in a moment.');
    else if(result.state==='empty'||result.state==='limit')say('Record between one and eight steps before saving.');
    else {await refresh();say('Recording ended without replacing the saved workflow.');}
  });
  bind(stop,async()=>{await interrupt();await refresh();say('Recording discarded.');});
  bind(test,async()=>{
    outcomes=[];failure=-1;
    say('Testing the recorded settings…');render();
    const result=await request('workflow:test');
    outcomes=result.results??[];
    failure=result.index??-1;
    if(result.state==='passed'){say(items.some(item=>item.kind==='click')?'Replayed '+result.total+' steps.':'All '+result.total+' steps verified.');return;}
    say(failure>=0?'Stopped at step '+(failure+1)+'. '+(descriptions[result.reason]??'This step cannot be tested.'):
      descriptions[result.reason]??'Test blocked. Return to the recorded page and dismiss any page dialog.');
  });
  render();
  return {
    open(){panel.open=true;void refresh().catch(()=>say('Could not load the saved workflow.'));header.focus();},
    interrupt,dispose(){clearTimeout(timer);++revision;}
  };
}
