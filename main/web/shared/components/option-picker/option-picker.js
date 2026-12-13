/* A short single-choice list, using native popover dismissal and buttons. */
const make=(tag,classes,text)=>{
  const el=document.createElement(tag);
  el.className=classes;
  if(text!==undefined)el.textContent=text;
  return el;
};

function placePopover(trigger,popover,matchTriggerWidth) {
  const box=trigger.getBoundingClientRect();
  const viewport=window.visualViewport;
  const edge=8, gap=4;
  const left=viewport?.offsetLeft??0, top=viewport?.offsetTop??0;
  const width=viewport?.width??document.documentElement.clientWidth;
  const height=viewport?.height??document.documentElement.clientHeight;
  const availableWidth=Math.max(0,width-2*edge);
  const preferredWidth=matchTriggerWidth?box.width:Math.min(Math.max(box.width,160),220);
  const inlineSize=Math.min(preferredWidth,availableWidth);
  const above=box.top-top-edge-gap, below=top+height-box.bottom-edge-gap;
  const openAbove=below<190&&above>below;
  const rtl=getComputedStyle(trigger).direction==="rtl";
  const alignStart=matchTriggerWidth!==rtl;
  const anchor=alignStart?box.left:box.right-inlineSize;
  const x=Math.max(left+edge,Math.min(anchor,left+width-edge-inlineSize));
  popover.style.inlineSize=inlineSize+"px";
  popover.style.left=x+"px";
  popover.style.maxBlockSize=Math.max(0,openAbove?above:below)+"px";
  popover.style.top=openAbove?"auto":box.bottom+gap+"px";
  popover.style.bottom=openAbove?document.documentElement.clientHeight-box.top+gap+"px":"auto";
}

let pickerId=0;

export function createOptionPicker({label,choices,value=choices[0]?.value,placeholder=label,showCaption=true,matchTriggerWidth=false,onChange,signal}){
  let items=[];
  const element=make("div","spoon-option-picker");
  if(matchTriggerWidth)element.dataset.matchTriggerWidth="";
  const caption=make("span","spoon-option-picker-caption",label);
  const trigger=make("button","spoon-option-picker-trigger");
  trigger.type="button";
  caption.hidden=!showCaption;
  const selectedLabel=make("span","spoon-option-picker-value");
  trigger.append(selectedLabel);
  const popover=make("div","spoon-option-picker-popover");
  popover.id="spoon-option-picker-"+(++pickerId);
  trigger.setAttribute("aria-controls",popover.id);
  const native=typeof popover.showPopover==="function";
  if(native){
    popover.setAttribute("popover","auto");
    trigger.popoverTargetElement=popover;
  }else{
    popover.dataset.inline="";
    popover.hidden=true;
    trigger.addEventListener("click",()=>isOpen()?close():open());
  }
  popover.setAttribute("role","group");
  popover.setAttribute("aria-label",label+" options");
  element.append(caption,trigger,popover);

  const selected=()=>items.find(item=>item.choice.value===value);
  function sync(){
    selectedLabel.textContent=selected()?.choice.label??placeholder;
    trigger.setAttribute("aria-label",label?(selectedLabel.textContent===label?label:label+": "+selectedLabel.textContent):selectedLabel.textContent);
    for(const {choice,button} of items)button.setAttribute("aria-pressed",String(choice.value===value));
  }
  function setOptions(next,{value:nextValue=value,placeholder:nextPlaceholder=placeholder}={}){
    const wasOpen=isOpen();
    const focused=items.find(item=>item.button===document.activeElement)?.choice.value;
    if(wasOpen&&!next.length)dismiss();
    value=nextValue;
    placeholder=nextPlaceholder;
    items=next.map(choice=>{
      const button=make("button","spoon-option-picker-choice",choice.label);
      button.type="button";
      button.addEventListener("click",()=>{
        if(trigger.disabled)return;
        const changed=value!==choice.value;
        value=choice.value;
        sync();
        dismiss();
        if(changed)onChange?.(value);
      });
      return {choice,button};
    });
    popover.replaceChildren(...items.map(item=>item.button));
    sync();
    if(wasOpen&&next.length){
      if(focused!==undefined)(items.find(item=>item.choice.value===focused)??selected()??items[0]).button.focus();
    }
  }
  function setDisabled(disabled){
    if(disabled)close();
    trigger.disabled=disabled;
  }
  let tracking;
  const isOpen=()=>native?popover.matches(":popover-open"):!popover.hidden;
  function open(){
    if(trigger.disabled||!items.length)return;
    if(native)popover.showPopover({source:trigger});
    else{
      popover.hidden=false;
      tracking=new AbortController();
      document.addEventListener("pointerdown",event=>{
        if(!element.contains(event.target))close();
      },{signal:tracking.signal,capture:true});
      trigger.setAttribute("aria-expanded","true");
      focusChoice();
    }
  }
  function close(){
    if(!isOpen())return;
    if(native)popover.hidePopover();
    else{
      tracking?.abort();
      popover.hidden=true;
      trigger.setAttribute("aria-expanded","false");
    }
  }
  function dismiss(){
    close();
    trigger.focus({preventScroll:true});
  }
  function focusChoice(){ (selected()??items[0])?.button.focus(); }
  setOptions(choices);
  trigger.setAttribute("aria-expanded","false");
  popover.addEventListener("beforetoggle",event=>{
    trigger.setAttribute("aria-expanded",String(event.newState==="open"));
    tracking?.abort();
    if(event.newState!=="open")return;
    tracking=new AbortController();
    const options={signal:tracking.signal,passive:true};
    const position=()=>placePopover(trigger,popover,matchTriggerWidth);
    position();
    window.addEventListener("resize",position,options);
    window.addEventListener("scroll",position,{...options,capture:true});
    window.visualViewport?.addEventListener("resize",position,options);
    window.visualViewport?.addEventListener("scroll",position,options);
  });
  popover.addEventListener("toggle",event=>{
    if(event.newState==="open")focusChoice();
  });
  trigger.addEventListener("keydown",event=>{
    if(event.key!=="ArrowDown"&&event.key!=="ArrowUp")return;
    if(isOpen())return;
    event.preventDefault();
    open();
  });
  popover.addEventListener("keydown",event=>{
    const active=items.findIndex(item=>item.button===document.activeElement);
    const offsets={ArrowDown:1,ArrowUp:-1,Home:-active,End:items.length-1-active};
    if(event.key==="Escape"){
      event.preventDefault();
      dismiss();
    }else if(Object.hasOwn(offsets,event.key)&&items.length){
      event.preventDefault();
      items[(active+offsets[event.key]+items.length)%items.length].button.focus();
    }
  });
  element.addEventListener("focusout",event=>{
    if(event.relatedTarget&&!element.contains(event.relatedTarget))close();
  });
  signal?.addEventListener("abort",()=>{tracking?.abort();close();},{once:true});
  return {element,close,setOptions,setDisabled,get value(){return value;}};
}
