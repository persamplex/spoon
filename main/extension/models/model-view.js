import {mountStudioViewHeader} from '../shared/studio-view-header.js';

const instructions = {
  recording:'Click the page in order, then choose Save steps.',
  testing:'Running the recorded steps…'
};
const isModel=model=>typeof model?.id==='string' && typeof model.name==='string' &&
  ['recorded','none'].includes(model.mode);
const modelStatus=model=>model.mode==='none' ? 'No model selection' : model.hasRecipe ? 'Recorded' : 'Not recorded';

export function mountModels(panel,request,{onContinue}) {
  const find=id=>panel.querySelector('#model-'+id);
  const list=find('list'), form=find('form'), name=find('name'), status=find('status'), error=find('error');
  const mode=form.elements.namedItem('model-mode');
  const manage=find('manage'), overview=find('overview'), confirmation=find('remove-confirm');
  const record=find('record'), stop=find('stop'), test=find('test'), add=find('add'), next=find('continue');
  let recording=false;
  let models=[],id=null,view='list',active=null,timer=null,busy=false,loaded=false,mutationRevision=0;
  const selected=()=>models.find(model=>model.id===id);
  const trace=find('trace');
  function showSteps(steps){
    trace.replaceChildren(...steps.map(text=>{
      const row=document.createElement('li');
      row.textContent=text;
      return row;
    }));
  }
  const quiet=()=>{trace.replaceChildren();status.textContent='';delete status.dataset.state;error.textContent='';};
  const summary=panel.querySelector(':scope > summary');
  function collapse(){
    panel.open=false;
    summary.focus();
  }
  const header=mountStudioViewHeader(find('nav'),{onCollapse:collapse});
  const ready=model=>model?.mode==='none'||model?.hasRecipe===true;

  function trail(model) {
    const path=[{label:'Studio',open:collapse},{label:'Models',open:showList}];
    if (model) path.push({label:model.name,open:()=>show('detail','heading')});
    if (view==='form') path.push({label:model?'Edit model':'Add model'});
    if (view==='remove') path.push({label:'Remove model'});
    return path;
  }

  function render() {
    const model=selected();
    const recorded=model?.mode==='recorded';
    overview.hidden=view!=='list';
    form.hidden=view!=='form';
    find('detail').hidden=!model || view==='list' || view==='form';
    find('controls').hidden=view==='remove';
    confirmation.hidden=view!=='remove';
    record.hidden=!recorded || model.hasRecipe || active!==null;
    test.hidden=!recorded || !model.hasRecipe || active!==null;
    find('repeat').hidden=!recorded || !model.hasRecipe;
    stop.hidden=active===null;
    find('finish').hidden=!recording;
    next.hidden=view!=='detail'||active!==null||!ready(model);
    manage.hidden=active!==null || view!=='detail';
    find('publish').hidden=find('unpublish').hidden=!ready(model);
    find('current-state').textContent=model ? modelStatus(model) : '';
    panel.setAttribute('aria-busy',String(busy));
    for(const element of panel.querySelectorAll('.model-body :is(button,input,select)'))element.disabled=busy;
    find('finish').disabled=busy||!trace.childElementCount;
    header.render(trail(model),busy||active!==null);
  }

  function show(next,focus) {
    view=next;
    quiet();
    if(next==='detail')showSteps(selected()?.steps??[]);
    render();
    if(focus==='heading')header.focus();
    else if(focus)find(focus).focus();
  }

  function showList() {
    id=null;
    show('list','add');
  }

  function openModel(modelId) {
    id=models.some(model=>model.id===modelId)?modelId:null;
    show(id?'detail':'list','heading');
  }

  function showForm(model) {
    id=model?.id??null;
    name.value=model?.name??'';
    mode.value=model?.mode??'recorded';
    show('form','name');
  }

  function renderList() {
    list.replaceChildren(...models.map(model=>{
      const row=document.createElement('li'), button=document.createElement('button');
      const label=document.createElement('span'), info=document.createElement('small');
      button.type='button';
      label.textContent=model.name;
      info.textContent=modelStatus(model);
      button.append(label,info);
      button.addEventListener('click',event=>{
        if(!event.isTrusted || busy || active)return;
        openModel(model.id);
      });
      row.append(button);
      return row;
    }));
    find('empty').hidden=models.length!==0;
  }

  async function load() {
    const revision=mutationRevision;
    const result=await request('models:list');
    if(revision!==mutationRevision)return;
    if (!Array.isArray(result?.models)) throw Error('Could not read the models.');
    models=result.models.filter(isModel);
    loaded=true;
    renderList();
    render();
  }

  async function run(task,after) {
    if (busy) return;
    busy=true;
    error.textContent='';
    render();
    let done=false;
    try { await task(); done=true; }
    catch(issue) { error.textContent=issue?.message||'Could not update models.'; }
    finally {busy=false;render();}
    if(done)after?.();
  }

  function accept(result,modelId) {
    if(result?.state==='recorded' && result.hasRecipe===true) {
      const model=models.find(item=>item.id===modelId);
      if(model)model.hasRecipe=true;
    }
    if(result?.steps)showSteps(result.steps);
    else if(result?.state==='recording')showSteps([]);
    recording=result?.state==='recording';
    active=Object.hasOwn(instructions,result?.state)?modelId:null;
    const message=result?.state==='testing'?(result.message||instructions.testing):
      (instructions[result?.state]||result?.message||'');
    if(status.textContent!==message)status.textContent=message;
    status.dataset.state=result?.state??'';
    render();
    clearTimeout(timer);
    if(active) {
      timer=setTimeout(async()=>{
        if(!panel.isConnected || active!==modelId)return;
        try {
          const state=await request('models:state',{id:modelId});
          if(!panel.isConnected || active!==modelId || busy)return;
          accept(state,modelId);
          if(!active)await load();
        } catch(issue) {
          active=null;
          error.textContent=issue?.message||'Could not check the model selection.';
          render();
        }
      },recording?220:120);
    }
  }

  function bind(control,task) {
    control.addEventListener('click',event=>{if(event.isTrusted && !busy)task();});
  }

  bind(add,()=>{if(!active)showForm();});
  bind(next,()=>{
    const model=selected();
    if(view==='detail'&&!active&&ready(model))onContinue(model);
  });
  bind(find('edit'),()=>{if(!active&&selected())showForm(selected());});
  bind(find('cancel'),()=>id ? show('detail','heading') : showList());
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if(!event.isTrusted || busy || active || view!=='form')return;
    const value=name.value.trim();
    if (!value) return;
    void run(async()=>{
      const saved=await request('models:save',{...(id?{id}:{}),name:value,mode:mode.value});
      if(!isModel(saved) || typeof saved.hasRecipe!=='boolean' || (id && saved.id!==id)) {
        throw Error('Could not confirm the model was saved.');
      }
      mutationRevision++;
      const index=models.findIndex(model=>model.id===saved.id);
      if(index===-1)models.push(saved);
      else models.splice(index,1,saved);
      id=saved.id;
      renderList();
      show('detail');
    },()=>header.focus());
  });
  bind(find('remove'),()=>{
    if(active||!selected())return;
    find('remove-label').textContent='Remove “'+selected().name+'” from this site?';
    show('remove','remove-no');
  });
  bind(find('remove-no'),()=>show('detail','heading'));
  bind(find('remove-yes'),()=>{
    if(active || view!=='remove' || !selected())return;
    void run(async()=>{
      const removed=await request('models:remove',{id});
      if(removed!==true)throw Error('Could not confirm model removal.');
      mutationRevision++;
      models=models.filter(model=>model.id!==id);
      renderList();
      showList();
    },()=>add.focus());
  });

  for (const [button,action] of [[record,'record'],[find('repeat'),'record'],[test,'test'],[stop,'stop'],[find('finish'),'finish']]) {
    bind(button,()=>{
      const model=selected();
      if (view!=='detail' || model?.mode!=='recorded' ||
          (action==='test'&&!model.hasRecipe) || (['stop','finish'].includes(action)?!active:active)) return;
      const modelId=model.id;
      clearTimeout(timer);
      void run(async()=>{
        const result=await request('models:'+action,{id:modelId});
        accept(result?.state?result:await request('models:state',{id:modelId}),modelId);
        if(!active)await load();
      },()=>header.focus());
    });
  }
  for(const action of ['publish','unpublish'])bind(find(action),()=>{
    const model=selected();
    if(view!=='detail'||active||!ready(model))return;
    void run(async()=>accept(await request('models:'+action,{id:model.id}),model.id),()=>header.focus());
  });
  panel.addEventListener('toggle',()=>{
    if(!panel.open)return;
    header.focus();
    if(!loaded)void run(load);
  });
  render();
  return {openList:()=>openModel(null),openModel,dispose:()=>clearTimeout(timer)};
}
