import {studioRequest} from './studio-navigation.js';
import {mountElements} from './elements/element-view.js';
import {mountModels} from './models/model-view.js';
import {mountWorkflow} from './workflows/workflow-view.js';
import {createStudioLog,mountCopyStudioLog} from './shared/studio-log.js';

const site=document.querySelector('#studio-site');
const status=document.querySelector('#studio-status');
const session=document.querySelector('#studio-session');
const nonce=location.hash.slice(1);
const {request,exportLog}=createStudioLog((action,data={})=>studioRequest(action,{nonce,...data}),
  {version:chrome.runtime.getManifest().version,
    report:trace=>studioRequest('studio:trace',{nonce,trace})});
const parentView=type=>data=>window.parent.postMessage({type,...data},'*');

try {
  if (window===parent || !/^[a-f0-9-]{36}$/i.test(nonce)) throw Error('Open Studio from the Spoon toolbar while on your website.');
  let revision=0;
  const models=document.querySelector('#studio-models');
  const elements=document.querySelector('#studio-elements');
  const workflow=document.querySelector('#studio-workflow');
  const workflowOpen=document.querySelector('#workflow-open');
  const panels=[models,elements,workflow];
  let modelView,elementView,workflowView,step=models,beforeWorkflow=models;

  function showSetup(visible) {
    workflowOpen.hidden=!visible||step===workflow;
    for(const panel of panels) {
      panel.hidden=!visible||panel!==step;
      if(panel.hidden)panel.open=false;
    }
  }
  function advance(panel,prepare) {
    step=panel;
    showSetup(true);
    prepare?.();
    panel.open=true;
  }
  function openElements({id,name}) {
    const backToModels=()=>advance(models,modelView.openList);
    const parents=[
      {label:'Studio',open:backToModels},
      {label:'Models',open:backToModels},
      {label:name,open:()=>advance(models,()=>modelView.openModel(id))}
    ];
    advance(elements,()=>elementView.openList(parents));
  }
  async function renderIdentity() {
    const current=++revision;
    try {
      const result=await request('bind');
      if (current!==revision) return;
      const name=result.sessionName??'None selected';
      if(session.textContent!==name){
        elementView?.interrupt();
        void workflowView?.interrupt();
        step=models;
      }
      site.textContent=result.origin;
      session.textContent=name;
      status.textContent='';
      if(result.sessionName && !modelView){
        modelView=mountModels(models,request,{onContinue:openElements});
        elementView=mountElements(elements,request);
        workflowView=mountWorkflow(workflow,request,()=>{advance(beforeWorkflow);workflowOpen.focus();});
      }
      showSetup(Boolean(result.sessionName));
    } catch (error) {
      if (current!==revision) return;
      if (site.textContent==='Checking site…') site.textContent='Unavailable';
      session.textContent='Unavailable';
      elementView?.interrupt();
      void workflowView?.interrupt();
      step=models;
      showSetup(false);
      status.textContent=error.message;
    }
  }
  workflowOpen.addEventListener('click',event=>{
    if(!event.isTrusted||!workflowView||workflowOpen.hidden||step===workflow)return;
    beforeWorkflow=step;
    elementView?.interrupt();
    advance(workflow,workflowView.open);
  });
  const header=document.querySelector('.studio-header');
  const minimize=document.querySelector('#studio-minimize');
  mountCopyStudioLog(document.querySelector('#studio-copy-log'),exportLog);
  const body=document.querySelector('#studio-body');
  const sendMove=parentView('spoon-frame-move');
  const sendMinimize=parentView('spoon-frame-minimize');
  const sendStudioHeight=parentView('spoon-studio-height');
  let previousHeight;
  function fitStudio() {
    if(body.hidden)return;
    const visible=[...body.children].filter(section=>!section.hidden);
    const style=getComputedStyle(body);
    const content=visible.at(-1).getBoundingClientRect().bottom-visible[0].getBoundingClientRect().top;
    const value=panels.some(panel=>panel.open&&!panel.hidden)?375:
      Math.ceil(header.getBoundingClientRect().height+content+
        parseFloat(style.paddingBlockStart)+parseFloat(style.paddingBlockEnd));
    if(value===previousHeight)return;
    previousHeight=value;
    sendStudioHeight({value});
  }
  const fitObserver=new ResizeObserver(fitStudio);
  for(const element of [header,body,...body.children])fitObserver.observe(element);
  for(const panel of panels)panel.addEventListener('toggle',fitStudio);
  let drag=null;
  header.addEventListener('pointerdown',event=>{
    if (!event.isTrusted || !event.isPrimary || event.button!==0 || event.target.closest('button')) return;
    drag={id:event.pointerId,x:event.screenX,y:event.screenY};
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener('pointermove',event=>{
    if (!drag || drag.id!==event.pointerId) return;
    sendMove({x:event.screenX-drag.x,y:event.screenY-drag.y});
    drag={id:event.pointerId,x:event.screenX,y:event.screenY};
  });
  header.addEventListener('lostpointercapture',()=>{drag=null;});
  header.addEventListener('keydown',event=>{
    if (!event.isTrusted || event.target!==header || !['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const d=event.shiftKey?32:8;
    sendMove({x:event.key==='ArrowLeft'?-d:event.key==='ArrowRight'?d:0,
              y:event.key==='ArrowUp'?-d:event.key==='ArrowDown'?d:0});
  });
  minimize.addEventListener('click',event=>{
    if(!event.isTrusted)return;
    const value=minimize.getAttribute('aria-pressed')!=='true';
    if(value){elementView?.interrupt();void workflowView?.interrupt();}
    minimize.setAttribute('aria-pressed',String(value));
    minimize.setAttribute('aria-label',value?'Expand Studio':'Minimize Studio');
    minimize.textContent=value?'+':'−';
    body.hidden=value;
    sendMinimize({value});
  });
  const dispose=()=>{fitObserver.disconnect();modelView?.dispose();elementView?.dispose();workflowView?.dispose();};
  const close=event=>{
    if (!event.isTrusted) return;
    // Disable page-side validation immediately, even while the worker is
    // finishing the earlier request on this Studio frame.
    sendMinimize({value:true});
    dispose();
    void request('close').finally(()=>parentView('spoon-frame-close')({}));
  };
  document.querySelector('#studio-close').addEventListener('click',close);
  document.addEventListener('keydown',event=>{
    if(!event.isTrusted||event.key!=='Escape')return;
    if(elementView?.interrupt())event.preventDefault();
    else close(event);
  });
  window.addEventListener('focus',renderIdentity);
  window.addEventListener('pagehide',dispose,{once:true});
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area==='session' && Object.keys(changes).some(key=>key.startsWith('spoon.overlay:'))) void renderIdentity();
  });
  chrome.permissions.onRemoved.addListener(renderIdentity);
  void renderIdentity();
} catch(error) {site.textContent=session.textContent='Unavailable';status.textContent=error.message;}
