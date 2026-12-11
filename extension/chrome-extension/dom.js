(()=>{
 if(globalThis.spoonDOM)return;
 const watches=new Map();
 const safe=e=>e instanceof Element&&!e.closest('input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete*=cc-]');
 const visible=e=>safe(e)&&e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
 const find=s=>{if(typeof s!=='string'||!s||s.length>2000)throw Error('INVALID_SELECTOR');return [...document.querySelectorAll(s)].filter(visible)};
 const one=s=>{const a=find(s);if(a.length!==1)throw Error(a.length?'AMBIGUOUS_ELEMENT':'ELEMENT_NOT_FOUND');return a[0]};
 const selector=e=>{if(e.id){const s='#'+CSS.escape(e.id);if(document.querySelectorAll(s).length===1)return s}const parts=[];while(e&&e!==document.documentElement){let s=e.localName;const siblings=[...e.parentElement.children].filter(x=>x.localName===e.localName);if(siblings.length>1)s+=':nth-of-type('+(siblings.indexOf(e)+1)+')';parts.unshift(s);e=e.parentElement}return 'html > '+parts.join(' > ')};
 const describe=e=>({selector:selector(e),tag:e.localName,role:e.getAttribute('role'),label:e.getAttribute('aria-label'),text:(e.innerText||'').trim().slice(0,200)});
 const read=e=>e.innerText??e.textContent??'';
 function pick(){return new Promise((resolve,reject)=>{
  const box=document.createElement('div');box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #14b8a6;background:#14b8a622;';document.documentElement.append(box);
  const cleanup=()=>{clearTimeout(timer);box.remove();document.removeEventListener('pointermove',move,true);document.removeEventListener('click',click,true);document.removeEventListener('keydown',key,true)};
  const move=e=>{if(!visible(e.target))return;const r=e.target.getBoundingClientRect();Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'})};
  const click=e=>{if(!visible(e.target))return;e.preventDefault();e.stopImmediatePropagation();const value=describe(e.target);cleanup();resolve(value)};
  const key=e=>{if(e.key==='Escape'){cleanup();reject(Error('CANCELLED'))}};
  const timer=setTimeout(()=>{cleanup();reject(Error('TIMEOUT'))},30000);
  document.addEventListener('pointermove',move,true);document.addEventListener('click',click,true);document.addEventListener('keydown',key,true);
 })}
 globalThis.spoonDOM=async(a,p)=>{try{let value;
 switch(a){
 case 'dom.snapshot':value=[...document.querySelectorAll('button,a,input,textarea,select,[role=button],[contenteditable=true],main,article')].filter(visible).slice(0,150).map(describe);break;
 case 'dom.find':value=find(p.selector).slice(0,100).map(describe);break;
 case 'dom.read':value=read(one(p.selector)).slice(0,200000);break;
 case 'dom.click':{const e=one(p.selector);if(e.disabled||e.getAttribute('aria-disabled')==='true')throw Error('DISABLED');e.click();value=true;break}
 case 'dom.input':{const e=one(p.selector);if(typeof p.text!=='string'||p.text.length>200000)throw Error('INVALID_TEXT');e.focus();if(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement){if(e.readOnly||e.disabled)throw Error('NOT_EDITABLE');Object.getOwnPropertyDescriptor(e instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype,'value').set.call(e,p.text)}else if(e.isContentEditable){const r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r);if(!document.execCommand('insertText',false,p.text))throw Error('INSERT_FAILED')}else throw Error('NOT_EDITABLE');e.dispatchEvent(new Event('input',{bubbles:true}));if((e.value??e.innerText)!==p.text)throw Error('INPUT_MISMATCH');value={length:p.text.length};break}
 case 'dom.wait':{const end=Date.now()+Math.min(30000,Math.max(100,Number(p.timeout)||5000));while(!find(p.selector).length){if(Date.now()>=end)throw Error('TIMEOUT');await new Promise(r=>setTimeout(r,100))}value=describe(one(p.selector));break}
 case 'dom.pick':value=await pick();break;
 case 'dom.watch':{const e=one(p.selector),id=crypto.randomUUID();let last=read(e);const observer=new MutationObserver(()=>{const next=read(e);if(next!==last){last=next;chrome.runtime.sendMessage({type:'spoon.delta',id,text:next.slice(0,200000)}).catch(()=>{})}});observer.observe(e,{childList:true,subtree:true,characterData:true});const timer=setTimeout(()=>{observer.disconnect();watches.delete(id)},60000);watches.set(id,{observer,timer});value={id,text:last.slice(0,200000)};break}
 case 'dom.unwatch':{const w=watches.get(p.id);if(w){w.observer.disconnect();clearTimeout(w.timer);watches.delete(p.id)}value=!!w;break}
 default:throw Error('UNKNOWN_ACTION');
 }return {ok:true,value}}catch(e){return {ok:false,error:e.message}}};
})();