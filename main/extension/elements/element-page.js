// Serialized into Chrome’s isolated world. Only the explicit test-send path edits or clicks.
export function elementPage(origin, command, kind, token, mapping, studioURL) {
  const validationCommand=command==='validate' || command==='validation-target';
  const playgroundCommand=command==='playground-target'||command==='playground-send';
  if (self !== top || location.origin !== origin ||
      (!validationCommand&&!playgroundCommand && command!=='cancel' && document.visibilityState === 'hidden')) return {state:'stale'};
  if(command==='playground-target'){
    if(document.prerendering)return {state:'stale'};
    globalThis.__spoonPlaygroundTargetV1={token,href:location.href,expires:performance.now()+4000};
    return {state:'ready'};
  }
  const validationKey='__spoonValidationTargetV1';
  if(command==='validation-target'){
    if(globalThis.spoonStudioHost?.allowsTestOutline(studioURL)!==true)return {state:'stale'};
    globalThis[validationKey]={token,href:location.href,expires:performance.now()+8000};
    return {state:'ready'};
  }
  if(command==='validate'){
    const claim=globalThis[validationKey];
    delete globalThis[validationKey];
    if(!claim || claim.token!==token || claim.href!==location.href || claim.expires<performance.now())return {state:'stale'};
  }
  const key = '__spoonElementObservationV1';
  const hints = ['data-testid','data-test','data-cy','id','name'];
  const stable = /^[a-zA-Z][a-zA-Z0-9_.:-]{1,63}$/;
  const tags = 'input textarea div span p section article aside pre code ul ol li output button';
  const allowed = new Set(tags.split(' '));
  const result = state => ({state});
  const rendered = (el,painted=true) => el.isConnected && el.getClientRects().length > 0 &&
    !el.closest('[hidden]') && el.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:painted});
  const shown = el => rendered(el) && !el.closest('[inert],[aria-hidden="true"]');
  const protectedHint = /password|e-?mail|one-time|otp|passcode|(?:^|[-_])cc[-_]|card[-_]?number|credit|payment|username|(?:^|[-_])pin(?:$|[-_])/i;
  const protectedInput = el => ['type','autocomplete','inputmode','name','id','data-testid'].some(attr=>
    (el.getAttribute(attr)||'').split(/\s+/u).some(value=>protectedHint.test(value)));
  const disabled = el => el.matches(':disabled,[readonly]') || !!el.closest('[aria-disabled="true"]');
  function semantic(el,roleKind=kind) {
    if (!allowed.has(el.localName) || el.getRootNode()!==document) return false;
    const role=el.getAttribute('role');
    if (roleKind==='answer') return el.matches('div,span,p,section,article,aside,pre,code,ul,ol,li,output') &&
      !el.isContentEditable && !el.closest('input,textarea,button,form,a,nav,header,footer,[role="button"],[role="textbox"]') &&
      !el.querySelector('input,textarea,[contenteditable="true"],iframe,form');
    const form=el.closest('form')||el.form;
    if (form && [...form.querySelectorAll('input,textarea')].some(protectedInput)) return false;
    if (roleKind==='send') return el.matches('button,input[type="submit"],input[type="button"]') || role==='button';
    if (protectedInput(el)) return false;
    return el.matches('textarea,input:not([type]),input[type="text"],input[type="search"]') ||
      (el.isContentEditable && (el.getAttribute('contenteditable')==='true' || el.getAttribute('contenteditable')==='plaintext-only' ||
        el.getAttribute('contenteditable')==='' || role==='textbox'));
  }

  const vetted = value => stable.test(value||'') && !/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{24,}/i.test(value);
  const answerRoles=['data-role','data-message-author-role'];
  const replyMarker=(el,attr)=>el.hasAttribute('data-message-id') && !el.hasAttribute('data-streaming-row') && el.getAttribute(attr)==='assistant' &&
    !el.parentElement?.closest('[data-role="assistant"],[data-role="user"],[data-message-author-role="assistant"],[data-message-author-role="user"]');
  function hint(el) {
    const author=kind==='answer' && answerRoles.find(attr=>replyMarker(el,attr));
    if(author)return [author,'assistant'];
    return hints.map(attr=>[attr,el.getAttribute(attr)]).find(([,value])=>vetted(value));
  }
  async function digest(value) {
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(origin+'\0'+value));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  }

  async function verify(map,roleKind=kind,locateOnly=false) {
    if (!map || !allowed.has(map.tag) || !/^[0-9a-f]{64}$/.test(map.hash))return result('unstable');
    if(roleKind==='answer' && answerRoles.includes(map.attr)){
      if(map.hash!==await digest('assistant'))return result('unstable');
      const rows=document.querySelectorAll(map.tag+'['+map.attr+'="assistant"][data-message-id]');
      if(rows.length>512)return result('ambiguous');
      const eligible=[...rows].filter(el=>replyMarker(el,map.attr)&&semantic(el,roleKind));
      const visible=locateOnly?eligible:eligible.filter(shown);
      if(!visible.length)return result(eligible.length?'hidden':'missing');
      const el=visible.at(-1);
      const parent=el.parentElement;
      if(visible.length>1 && parent===document.body)return result('ambiguous');
      if(visible.some(row=>row.parentElement!==parent)){
        const list=parent?.parentElement;
        if(!list || list===document.body || visible.some(row=>row.parentElement?.parentElement!==list) ||
           new Set(visible.map(row=>row.parentElement)).size!==visible.length)return result('ambiguous');
      }
      return {state:'passed',el};
    }
    if(!hints.includes(map.attr))return result('unstable');
    const found=document.querySelectorAll(map.tag+'['+map.attr+']');
    if (found.length>512) return result('ambiguous');
    const candidates=[...found].filter(el=>vetted(el.getAttribute(map.attr)));
    const hashes=new Map();
    const matches=(await Promise.all(candidates.map(async el=>{
      const value=el.getAttribute(map.attr);
      if(!hashes.has(value))hashes.set(value,digest(value));
      const hash=await hashes.get(value);
      return el.isConnected && el.getAttribute(map.attr)===value && hash===map.hash ? el : null;
    }))).filter(Boolean);
    if (!matches.length) return result('missing');
    if (matches.length!==1) return result('ambiguous');
    const [el]=matches;
    if (!semantic(el,roleKind)) return result('wrong-kind');
    if (!locateOnly && !shown(el)) return result('hidden');
    if (disabled(el)) return {state:'disabled',el};
    return {state:'passed',el};
  }

  const flashKey='__spoonElementTestFlashV1';
  function outline() {
    const host=document.createElement('div');
    host.setAttribute('aria-hidden','true');
    host.style.cssText='all:initial!important;pointer-events:none!important;display:block!important;position:fixed!important;z-index:2147483647!important;inset:0!important;contain:strict!important';
    const ring=document.createElement('div');
    ring.style.cssText='position:fixed;pointer-events:none;display:none;box-sizing:border-box;border:3px solid #65d8ff;box-shadow:0 0 0 2px #062e47;border-radius:4px';
    host.attachShadow({mode:'closed'}).append(ring);
    return {host,ring,place(rect){
      Object.assign(ring.style,{display:'block',left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});
    }};
  }

  function uncoveredRect(el){
    const rect=el.getBoundingClientRect();
    const viewport=window.visualViewport;
    const x=viewport?.offsetLeft??0,y=viewport?.offsetTop??0;
    let left=Math.max(rect.left,x),top=Math.max(rect.top,y);
    let right=Math.min(rect.right,x+(viewport?.width??innerWidth));
    let bottom=Math.min(rect.bottom,y+(viewport?.height??innerHeight));
    if(right-left<2 || bottom-top<2)return result('offscreen');

    const clips=value=>['hidden','clip','scroll','auto','overlay'].includes(value);
    for(let ancestor=el.parentElement;ancestor;ancestor=ancestor.parentElement){
      const style=getComputedStyle(ancestor);
      const paint=/(?:^|\s)(?:paint|strict|content)(?:\s|$)/.test(style.contain);
      const clipX=paint||clips(style.overflowX),clipY=paint||clips(style.overflowY);
      if(!clipX&&!clipY)continue;
      const box=ancestor.getBoundingClientRect();
      const scaleX=ancestor.offsetWidth?box.width/ancestor.offsetWidth:1;
      const scaleY=ancestor.offsetHeight?box.height/ancestor.offsetHeight:1;
      const l=box.left+ancestor.clientLeft*scaleX,t=box.top+ancestor.clientTop*scaleY;
      if(clipX){left=Math.max(left,l);right=Math.min(right,l+ancestor.clientWidth*scaleX);}
      if(clipY){top=Math.max(top,t);bottom=Math.min(bottom,t+ancestor.clientHeight*scaleY);}
      if(right-left<2 || bottom-top<2)return result('obscured');
    }
    const width=right-left,height=bottom-top;
    for(const dy of [0.5,0.12,0.88]){
      for(const dx of [0.5,0.12,0.88]){
        const hit=document.elementFromPoint(left+width*dx,top+height*dy);
        if(hit && el.contains(hit))return {rect:{left,top,width,height}};
      }
    }
    return result('obscured');
  }

  function interactionGate(el,report,observeDialogs=false) {
    const hardBlock='[data-page-blocked="true"],[data-interaction-blocked="true"]';
    if(document.documentElement.matches(hardBlock)||document.body?.matches(hardBlock)){
      report?.('page-declared-block');return 'interaction-blocked';
    }
    // Validation ignores dialogs; avoid layout queries when no diagnostic is requested.
    if(observeDialogs && !report)return null;
    const modal=document.querySelector('dialog:modal');
    if(modal){report?.('native-modal',modal);if(!observeDialogs)return 'dialog-blocked';}
    if(!el)return null;
    // A non-modal overlay can cover the screen without disabling the saved DOM
    // controls. Keep the paint check for modal barriers and the passive outline.
    const dialogs=document.querySelectorAll('dialog[open],[role="dialog"],[aria-modal="true"],[role="alertdialog"]');
    for(const dialog of dialogs) {
      if(!rendered(dialog,false) || dialog.closest('[inert],[aria-hidden="true"]'))continue;
      if(dialog.contains(el)){report?.('target-inside-dialog',dialog);if(!observeDialogs)return 'dialog-blocked';}
      if(dialog.matches('[aria-modal="true"],[role="alertdialog"]')){
        if(dialog.contains(document.activeElement)){report?.('modal-has-focus',dialog);if(!observeDialogs)return 'dialog-blocked';}
        if(!uncoveredRect(el).rect){report?.('modal-covers-target',dialog);if(!observeDialogs)return 'dialog-blocked';}
      }
    }
    return null;
  }

  function interactionState(el,report,observeDialogs=false) {
    const gate=interactionGate(el,report,observeDialogs);
    if(gate)return gate;
    if(el.closest('[inert],[aria-hidden="true"],[aria-busy="true"],[data-page-blocked="true"],[data-interaction-blocked="true"]') ||
       getComputedStyle(el).pointerEvents==='none')return 'interaction-blocked';
    return rendered(el,false)?null:'hidden';
  }

  function testPresentation(el) {
    if(!rendered(el))return result('hidden');
    const visible=uncoveredRect(el);
    if(!visible.rect)return visible;
    if(el.closest('[inert]') || interactionGate())return result('obscured');
    return shown(el)?visible:result('hidden');
  }

  function showTestOutline(el,state,href) {
    const visible=testPresentation(el);
    if(!visible.rect)return visible.state;
    const {host,ring,place}=outline();
    host.dataset.spoonElementTest='';
    host.style.setProperty('z-index','2147483646','important');
    if(state==='disabled')ring.style.borderColor='#ffd166';
    place(visible.rect);
    document.documentElement.append(host);
    const viewport=window.visualViewport;
    const lifetime=new AbortController();
    const options={signal:lifetime.signal,passive:true,capture:true};
    let frame,timer;
    const remove=()=>{
      lifetime.abort();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      host.remove();
      if(globalThis[flashKey]?.token===token)delete globalThis[flashKey];
    };
    globalThis[flashKey]={token,remove};
    for(const event of ['scroll','resize','visibilitychange','pagehide','popstate','hashchange'])window.addEventListener(event,remove,options);
    viewport?.addEventListener('scroll',remove,options);
    viewport?.addEventListener('resize',remove,options);
    function maintain() {
      if(!host.isConnected || !shown(el) || location.href!==href ||
         globalThis.spoonStudioHost?.allowsTestOutline(studioURL)!==true)return remove();
      const next=testPresentation(el);
      if(!next.rect)return remove();
      place(next.rect);
      frame=requestAnimationFrame(maintain);
    }
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
      ring.animate([{opacity:1},{opacity:0.25,offset:0.37},{opacity:1,offset:0.64},{opacity:0}],{duration:720,fill:'both'});
    }
    timer=setTimeout(remove,720);
    frame=requestAnimationFrame(maintain);
    return state;
  }


  const nativeComposer=el=>el.matches('input,textarea');
  const composerText=el=>nativeComposer(el)?el.value:el.textContent;
  const normalizeText=value=>value.normalize('NFC').replace(/\r\n?/g,'\n');
  const busyAnswer=el=>!!el.closest('[aria-busy="true"],[data-streaming-row],[data-streaming="true"]');
  const cleanReply=el=>{
    const excluded='[hidden],[inert],[aria-hidden="true"],[data-reasoning],[data-thinking],[data-ad],[data-role="reasoning"],[data-role="thinking"],[role="advertisement"],button,nav';
    if(!el.querySelector(excluded))return el.innerText?.trim()??'';
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{acceptNode:node=>
      node.nodeType===Node.ELEMENT_NODE && (node.matches(excluded)||getComputedStyle(node).display==='none')
        ?NodeFilter.FILTER_REJECT:node.nodeType===Node.TEXT_NODE?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_SKIP
    });
    const chunks=[];
    while(walker.nextNode()){
      if(chunks.length>=512)return '';
      chunks.push(walker.currentNode.nodeValue);
    }
    return chunks.join(' ').trim();
  };
  function destinationState(input,el) {
    const formOf=target=>target.form??target.closest('form');
    const form=formOf(el);
    if(form!==formOf(input))return 'different-form';
    if(form){
      const destination=el.getAttribute('formaction')??form.getAttribute('action')??'';
      const target=el.getAttribute('formtarget')??form.getAttribute('target')??document.querySelector('base[target]')?.target;
      if(new URL(destination||location.href,document.baseURI).origin!==origin ||
         (target && target.toLowerCase()!=='_self'))return 'different-destination';
    }
    return null;
  }

  // The runner supplies its own permission checks; sharing the writer does not
  // share the gate, the send authority, or the reply-success policy.
  function editComposer(el,text,allowed,editContent,{change=false}={}){
    if(!allowed())return false;
    if(!nativeComposer(el))return editContent(el,text);
    const prototype=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype,'value').set.call(el,text);
    reportEdit(el,text);
    if(change&&allowed())el.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  }
  function reportEdit(el,text){
    el.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,
      inputType:text?'insertText':'deleteContentBackward',data:text||null}));
  }
  function testParagraph(el,text){
    const paragraph=el.ownerDocument.createElement('p');
    paragraph.textContent=text;
    el.replaceChildren(paragraph);
    reportEdit(el,text);
    return true;
  }

  // Empty editor chrome may contain several blocks or nested placeholders.
  // Never treat raw text or embedded controls, tokens, widgets or nested editables as empty.
  function plainEditor(el){
    if(!el.isContentEditable)return false;
    const elements=el.querySelectorAll('*');
    const chrome=composerChrome(el);
    return elements.length<=64&&[...elements].every(node=>chrome?.has(node)||(
      node.matches('div,p,span,br') && !node.matches('[contenteditable],[role],[tabindex],[draggable=true],[hidden],[inert],[data-attachment],[data-file],[data-widget],[data-mention],[data-token]') &&
      (!node.matches('[aria-hidden=true]')||node.matches('[data-placeholder]:empty'))));
  }
  // Read only known plain chat markup. Block wrappers introduce a boundary;
  // BR is a hard break except for the single filler in an otherwise empty block.
  // Never rely on textContent (loses markup breaks) or innerText (collapses spaces).
  function chatMarkup(root,echo=false,visual=false,authorized=null,ignored=null){
    const block=echo?'div,p,section,article,pre,blockquote':'div,p';
    const inline=echo?'span,bdi,strong,em,b,i,u,code':'span';
    let remaining=512;
    function lines(parent,permitFiller=false){
      const nodes=Array.from(parent.childNodes).filter(node=>node.nodeType!==Node.COMMENT_NODE&&!ignored?.has(node));
      if(permitFiller&&nodes.length===1&&nodes[0].nodeName==='BR'&&(!authorized||authorized.has(nodes[0])))return '';
      let chunk='',pending=false;
      const segments=[];
      for(const node of nodes){
        if(--remaining<0||(authorized&&!authorized.has(node)))return null;
        if(node.nodeType===Node.TEXT_NODE){chunk+=node.nodeValue;pending=true;continue;}
        if(node.nodeType!==Node.ELEMENT_NODE)return null;
        if(node.matches('[aria-hidden="true"][data-placeholder]:empty'))continue;
        if(node.matches('[hidden],[inert],[aria-hidden="true"]'))return null;
        if(node.matches('br')){chunk+='\n';pending=true;continue;}
        const cssBlock=visual&&node.localName==='span'&&rendered(node,false)&&
          ['block','flow-root'].includes(getComputedStyle(node).display);
        const wraps=node.matches(block)||cssBlock;
        if(!wraps&&!node.matches(inline))return null;
        const text=lines(node,wraps);
        if(text===null)return null;
        if(wraps){
          if(pending){segments.push(chunk);chunk='';pending=false;}
          segments.push(text);
        }else if(text){chunk+=text;pending=true;}
      }
      if(pending)segments.push(chunk);
      return segments.join('\n');
    }
    const value=lines(root);
    return !echo&&value!==null&&root.textContent===''?'':value;
  }
  const singleParagraphComposer=el=>origin==='https://ecogpt.com'&&
    el.matches('div.ProseMirror[data-testid="composer-input"]');
  function composerChrome(el){
    if(!singleParagraphComposer(el))return null;
    const decorations=el.querySelectorAll(':scope > p > br.ProseMirror-trailingBreak:last-child,:scope > p > img.ProseMirror-separator[alt=""]');
    // ProseMirror adds an empty image between hard breaks for browser caret
    // placement, and a filler BR after a final break. Neither is message data.
    return new Set([...decorations].filter(node=>
      [...node.attributes].every(attr=>attr.name==='class'||(node.localName==='img'&&attr.name==='alt'))));
  }
  function readChatComposer(el){
    return nativeComposer(el)?el.value:chatMarkup(el,false,false,null,composerChrome(el));
  }
  function sameChatText(observed,sent,allowPadding){
    if(typeof observed!=='string')return false;
    const value=normalizeText(observed),expected=normalizeText(sent);
    if(value===expected)return true;
    if(!allowPadding)return false;
    // Keep every hard break in a multiline prompt. Existing single-line
    // editors may emit outer empty block chrome around the actual message.
    const padding=expected.includes('\n')?/^[ \t\u00a0]+|[ \t\u00a0]+$/gu:/^[ \t\n\u00a0]+|[ \t\n\u00a0]+$/gu;
    return expected===expected.replace(padding,'')&&value.replace(padding,'')===expected;
  }
  function renderedChatMatches(el,sent,echo=false){
    // No blanket innerText fallback. A second known serializer has to
    // prove the same characters and every line boundary as rendered text.
    if(!normalizeText(sent).includes('\n')||!sameChatText(el.innerText,sent,true))return false;
    return sameChatText(chatMarkup(el,echo,true),sent,true);
  }
  function sameEditorMessage(el,observed,sent){
    if(nativeComposer(el))return sameChatText(observed,sent,false);
    if(!normalizeText(sent).includes('\n'))return sameChatText(observed,sent,true);
    // DIV/P paragraph serialization can differ from innerText's CSS spacing.
    // Inline hosts, in contrast, must visibly retain their literal newlines.
    const semantic=sameChatText(observed,sent,true);
    if(semantic&&el.matches('div'))return true;
    return renderedChatMatches(el,sent);
  }
  function plainDraft(el){
    const text=composerText(el);
    if(!text)return true;
    if(text.length>4000)return false;
    if(nativeComposer(el))return true;
    if(/[\r\n\u2028\u2029]/u.test(text))return false;
    // A single text node down unformatted structural wrappers is ordinary text.
    // Other text runs, line breaks, attributes and placeholders are left alone.
    let node=el;
    while(node.childNodes.length===1){
      node=node.firstChild;
      if(node.nodeType===Node.TEXT_NODE)return node.nodeValue===text;
      if(node.nodeType!==Node.ELEMENT_NODE||!node.matches('div,p,span')||node.attributes.length)return false;
    }
    return false;
  }
  const emptyChatPlaceholder=node=>node.matches('[aria-hidden="true"][data-placeholder]:empty');
  function plainLineLayout(el){
    if(!el.matches('div'))return null;
    const blocks=parent=>Array.from(parent.children).filter(node=>!emptyChatPlaceholder(node));
    // Keep an existing neutral wrapper if it uniquely owns all paragraphs.
    const top=blocks(el);
    const nested=top.length===1&&top[0].matches('div')&&blocks(top[0]).some(node=>node.matches('p'))&&
      blocks(top[0]).every(node=>node.matches('p'))&&
      [...el.childNodes].every(node=>node.nodeType!==Node.TEXT_NODE||!node.nodeValue.trim());
    const container=nested?top[0]:el;
    const existing=blocks(container);
    // A standalone BR is Chrome's empty-root filler, not a paragraph to reuse.
    const reusable=existing.filter(node=>node.matches('div,p'));
    if(existing.some(node=>!node.matches('div,p,br')))return null;
    const tag=reusable[0]?.localName??'div';
    if(reusable.some(node=>node.localName!==tag||!rendered(node,false)))return null;
    return {container,reusable,tag};
  }
  function writeLineBlocks(layout,parts){
    const {container,reusable,tag}=layout;
    const previous=Array.from(container.children);
    const firstLine=previous.findIndex(node=>node.matches('div,p'));
    const leading=previous.filter((node,index)=>emptyChatPlaceholder(node)&&(firstLine<0||index<firstLine));
    const trailing=previous.filter((node,index)=>emptyChatPlaceholder(node)&&firstLine>=0&&index>=firstLine);
    // One real paragraph per line, including an explicit empty paragraph for
    // blank lines. Reuse matching nodes so provider-owned wrappers stay put.
    const lines=parts.map((part,index)=>{
      const row=reusable[index]??container.ownerDocument.createElement(tag);
      row.replaceChildren(part?container.ownerDocument.createTextNode(part):container.ownerDocument.createElement('br'));
      return row;
    });
    container.replaceChildren(...leading,...lines,...trailing);
  }

  function multilinePlan(el,text){
    const parts=normalizeText(text).split('\n');
    if(parts.length<2)return {parts,mode:'plain-text'};
    if(singleParagraphComposer(el))
      return {parts,mode:'line-break-layout',editorPaste:true};
    const layout=plainLineLayout(el);
    if(layout&&(parts.every(Boolean)||layout.reusable.some(node=>node.localName==='p')))
      return {parts,layout,mode:'paragraph-layout'};
    if(el.matches('p,span'))return {parts,mode:'inline-pre-wrap'};
    if(parts.every(Boolean))return {parts,mode:'unsupported-layout'};
    return {parts,mode:'line-break-layout'};
  }

  function editBrowserText(el,text,expected,allowed){
    const safe=()=>allowed()&&plainEditor(el)&&readChatComposer(el)===expected;
    if(!safe())return false;
    const initial=multilinePlan(el,text);
    if(initial.parts.length>64||initial.mode==='unsupported-layout')return false;
    if(initial.editorPaste){
      if(expected!=='')return false;
      // Give the editor one plain-text paste transaction into the verified empty
      // composer. No system clipboard, focus change, or synthetic Send event.
      const clipboardData=new DataTransfer();
      clipboardData.setData('text/plain',normalizeText(text));
      const paste=new ClipboardEvent('paste',{bubbles:true,cancelable:true,composed:true,clipboardData});
      return !el.dispatchEvent(paste);
    }
    const before=new InputEvent('beforeinput',{bubbles:true,composed:true,cancelable:true,
      inputType:text?'insertText':'deleteContentBackward',data:text||null});
    if(!el.dispatchEvent(before)||!safe())return false;
    const {parts,layout,mode}=multilinePlan(el,text);
    if(mode==='unsupported-layout')return false;
    if(layout){
      writeLineBlocks(layout,parts);
      reportEdit(el,text);
      return true;
    }
    // A P/SPAN host cannot validly contain sibling paragraphs. A single
    // plain-text span retains the literal line break for provider readers.
    const range=document.createRange();
    if(mode==='inline-pre-wrap'){
      const leaf=el.ownerDocument.createElement('span');
      leaf.style.whiteSpace='pre-wrap';
      leaf.textContent=normalizeText(text);
      range.selectNodeContents(el);
      range.deleteContents();
      range.insertNode(leaf);
      reportEdit(el,text);
      return true;
    }
    // A private Range is scoped to the composer and does not change focus.
    const insertInPlace=text&&parts.length===1&&!expected;
    const keepParagraph=!text&&singleParagraphComposer(el);
    const block=keepParagraph?el.querySelector(':scope > p'):
      insertInPlace?[...el.querySelectorAll('p,div')].find(node=>!node.closest('[aria-hidden=true]')):null;
    if(keepParagraph&&!block)return false;
    range.selectNodeContents(block||el);
    if(insertInPlace)range.collapse(true);
    else range.deleteContents();
    if(text){
      const fragment=el.ownerDocument.createDocumentFragment();
      for(const [index,part] of parts.entries()){
        if(index)fragment.append(el.ownerDocument.createElement('br'));
        if(part)fragment.append(el.ownerDocument.createTextNode(part));
      }
      range.insertNode(fragment);
    }
    reportEdit(el,text);
    return true;
  }

  async function validate() {
    const href=location.href;
    const lifetime=new AbortController();
    const settings={signal:lifetime.signal};
    const cancel=()=>{interrupted=true;};
    let interrupted=false,attempted=0,completed=0;
    for(const type of ['pagehide','popstate','hashchange'])window.addEventListener(type,cancel,settings);
    document.addEventListener('freeze',cancel,settings);
    const active=()=>!interrupted && location.href===href &&
      globalThis.spoonStudioHost?.allowsTestOutline(studioURL)===true;
    const step=(role,locateOnly)=>verify(mapping?.[role],role,locateOnly);
    const started=performance.now(),events=[];
    let phase='check-input',turnNumber=0,lastBarrier='';
    const mark=(event,detail)=>{if(events.length<40)events.push({event,turn:turnNumber,phase,
      atMs:Math.round(performance.now()-started),...detail});};
    const barrier=(cause,dialog)=>{
      const signal=turnNumber+':'+phase+':'+cause;
      if(lastBarrier===signal)return;
      lastBarrier=signal;
      mark(cause.includes('modal')||cause==='target-inside-dialog'?'dialog-observed':'interaction-blocked',{cause,...(dialog?{
        native:dialog.localName==='dialog',ariaModal:dialog.getAttribute('aria-modal')==='true',
        alertDialog:dialog.getAttribute('role')==='alertdialog',
        hasEmailOrPasswordField:!!dialog.querySelector('input[type=email],input[type=password]')
      }:{})});
    };
    const finish=(...checks)=>({state:'validated',delivery:completed===2?'verified':attempted?'attempted':'none',attempted,completed,checks,
      log:JSON.stringify({operation:'chat-validation',attempted,completed,checks,
        stoppedAt:phase,elapsedMs:Math.round(performance.now()-started),events})});
    const replyWait=40000,stableFor=1800;
    const overallDeadline=performance.now()+2*(replyWait+stableFor+5000);
    const pause=()=>new Promise(resolve=>setTimeout(resolve,200));
    const editableMarkup=el=>nativeComposer(el)||[...el.querySelectorAll('*')].every(node=>
      node.matches('br,p,div,span,strong,em,b,i,u,code,pre,blockquote,ul,ol,li') && !node.hasAttribute('contenteditable'));
    const stillEditing=el=>active() && el.isConnected && semantic(el,'input') && !interactionState(el,undefined,true) && !disabled(el);
    let input=null,draft='',originalValue='',prompt='',editedByUser=false,writing=false,touched=false;
    const siteInput=event=>{if(event.isTrusted&&!writing)editedByUser=true;};
    const safeDraft=()=>input && !editedByUser && stillEditing(input) && editableMarkup(input);
    const gate=()=>interactionGate(input,barrier,true);
    const inputBlock=()=>interactionState(input,barrier,true);
    const stopByGate=block=>({error:['passed',block,'skipped']});
    function write(text) {
      writing=true;
      try {editComposer(input,text,()=>stillEditing(input),testParagraph,{change:true});} finally {writing=false;}
    }

    async function send(expected,prior) {
      phase='before-write';mark('turn-started');
      const confirmed=prior?.node;
      const before=await step('answer',true);
      const stagedBlock=inputBlock();
      if(stagedBlock)return {error:[stagedBlock,'skipped','skipped']};
      if(!['passed','missing','hidden'].includes(before.state))return {error:['skipped','skipped',before.state]};
      const initial=before.el?cleanReply(before.el):null;
      // The first reply must still be the latest in the same conversation before sending again.
      const sameReply=answer=>answer.state==='passed' && answer.el===confirmed &&
        !busyAnswer(confirmed) && cleanReply(confirmed)===prior.text;
      if(confirmed && !sameReply(before))return {error:['passed','skipped','stale']};
      if(!safeDraft() || composerText(input)!==(confirmed?'':originalValue))return {error:['passed','skipped','stale']};
      const identifiedSend=await step('send',true);
      const preWriteBlock=inputBlock();
      if(preWriteBlock)return {error:[preWriteBlock,'skipped','skipped']};
      if(!safeDraft() || composerText(input)!==(confirmed?'':originalValue))return {error:['passed','skipped','stale']};
      if(!['passed','disabled','missing'].includes(identifiedSend.state))return stopByGate(identifiedSend.state);
      if(identifiedSend.el){
        // A hidden or initially disabled Send can be made available by typing the test only; explicit busy guards cannot.
        const existing=interactionState(identifiedSend.el,barrier,true);
        const reason=existing&&existing!=='hidden'?existing:destinationState(input,identifiedSend.el);
        if(reason)return stopByGate(reason);
      }

      prompt='Reply with exactly this number and nothing else: '+expected;
      phase='write-input';
      touched=true;
      write(prompt);
      // Editors can commit a DOM update asynchronously. Check the same saved
      // editor; do not write again if it rejects or replaces the input.
      const writeDeadline=Math.min(overallDeadline,performance.now()+1200);
      do{
        const writeBlock=inputBlock();
        if(writeBlock)return {error:[writeBlock,'skipped','skipped']};
        if(!safeDraft())return {error:['stale','skipped','skipped']};
        if(composerText(input)===prompt)break;
        await pause();
      }while(performance.now()<writeDeadline);
      if(composerText(input)!==prompt)return {error:['draft-not-written','skipped','skipped']};
      mark('input-confirmed');phase='before-send';
      const readyDeadline=Math.min(overallDeadline,performance.now()+3500);
      while(safeDraft() && composerText(input)===prompt){
        const send=await step('send',true);
        const sendBlock=inputBlock();
        if(sendBlock)return stopByGate(sendBlock);
        if(!safeDraft() || composerText(input)!==prompt)break;
        if(performance.now()>=overallDeadline)return {error:['passed','validation-timeout','skipped']};
        if(send.state==='passed'){
          if(confirmed){
            const latest=await step('answer',true);
            const finalBlock=inputBlock();
            if(finalBlock)return stopByGate(finalBlock);
            if(!sameReply(latest))return {error:['passed','skipped','stale']};
          }
          const [currentInput,currentSend]=await Promise.all([step('input',true),step('send',true)]);
          const finalBlock=inputBlock();
          if(finalBlock)return stopByGate(finalBlock);
          if(!safeDraft() || composerText(input)!==prompt || currentInput.el!==input ||
             currentSend.el!==send.el || !semantic(send.el,'send'))break;
          if(performance.now()>=overallDeadline)return {error:['passed','validation-timeout','skipped']};
          const blocked=interactionState(send.el,barrier,true);
          if(blocked && blocked!=='hidden')return stopByGate(blocked);
          if(blocked){
            if(performance.now()>=readyDeadline)return stopByGate(blocked);
            await pause();
            continue;
          }
          const destination=destinationState(input,send.el);
          if(destination)return stopByGate(destination);
          if(disabled(send.el))return {error:['passed','disabled','skipped']};
          attempted++;
          phase='click-send';mark('send-attempted');
          send.el.click();
          break;
        }
        const pendingBlock=send.el?interactionState(send.el,barrier,true):null;
        if(pendingBlock && pendingBlock!=='hidden')return stopByGate(pendingBlock);
        if(!['missing','hidden','disabled'].includes(send.state)||performance.now()>=readyDeadline)
          return {error:['passed',send.state,'skipped']};
        await pause();
      }
      if(attempted===completed){
        const blocked=inputBlock();
        return blocked?stopByGate(blocked):{error:['passed','stale','skipped']};
      }

      // A late exact reply still needs a full stability check. Only the same
      // candidate may finish after the arrival deadline, never a new one.
      phase='wait-for-reply';
      const replyDeadline=Math.min(overallDeadline,performance.now()+replyWait);
      let sawFresh=false,stableSince=null,candidate=null;
      while(active() && performance.now()<overallDeadline && (candidate || performance.now()<replyDeadline)){
        // Dialog presence is diagnostic; only a fresh matching reply proves delivery.
        gate();
        const observedBlock=interactionState(input,undefined,true)==='interaction-blocked';
        const answer=await step('answer',true);
        const now=performance.now();
        if(!active() || now>=overallDeadline)break;
        if(answer.state==='ambiguous')return {error:['passed','clicked','ambiguous']};
        const text=answer.el && rendered(answer.el,false) &&
          (observedBlock || !answer.el.closest('[inert],[aria-hidden="true"]'))?cleanReply(answer.el):null;
        const fresh=answer.state==='passed' && text && (answer.el!==before.el || text!==initial) &&
          !busyAnswer(answer.el);
        if(fresh)sawFresh=true;
        if(fresh && text===expected){
          if(candidate!==answer.el){
            if(now>=replyDeadline)break;
            candidate=answer.el;
            stableSince=now;
          }
          else if(now-stableSince>=stableFor)return {node:answer.el,text:expected};
        } else {candidate=null;stableSince=null;}
        await pause();
      }
      gate();
      return {error:['passed','clicked',!active()?'stale':sawFresh && !candidate?'answer-mismatch':'answer-timeout']};
    }

    try {
      if(!active())return finish('stale','skipped','skipped');
      const field=await step('input',true);
      if(!active())return finish('stale','skipped','skipped');
      input=field.el??null;
      const stopped=input?inputBlock():gate();
      if(stopped)return finish(stopped,'skipped','skipped');
      if(field.state!=='passed')return finish(field.state,'skipped','skipped');
      if(!stillEditing(input))return finish('wrong-kind','skipped','skipped');
      if(!editableMarkup(input))return finish('unsupported-draft','skipped','skipped');
      originalValue=composerText(input);
      draft=nativeComposer(input)?originalValue:input.innerText;
      input.addEventListener('input',siteInput,settings);
      const [entropy,offset]=crypto.getRandomValues(new Uint32Array(2));
      const first=entropy%90000;
      const codes=[10000+first,10000+(first+1+offset%89999)%90000];
      let prior=null;
      for(const code of codes){
        turnNumber++;
        const turn=await send(String(code),prior);
        if(turn.error)return finish(...turn.error);
        prior=turn;
        completed++;mark('reply-matched');
      }
      phase='finished';
      return finish('passed','clicked','matched');
    } catch {
      return attempted>completed?finish('passed','clicked','answer-unconfirmed'):finish('draft-not-written','skipped','skipped');
    } finally {
      try {
        if(touched && attempted===completed && safeDraft() && !inputBlock()){
          const value=composerText(input);
          if((value==='' && draft) || value===prompt)write(draft);
        }
      } catch {/* Leave a changed or unavailable editor alone. */}
      finally {lifetime.abort();}
    }
  }

  if(command==='playground-send'){
    const claim=globalThis.__spoonPlaygroundTargetV1;
    delete globalThis.__spoonPlaygroundTargetV1;
    const {prompt,maps}=mapping??{};
    if(!claim||claim.token!==token||claim.href!==location.href||claim.expires<performance.now()||
       typeof prompt!=='string'||!prompt.trim()||prompt.length>1200)return result('stale');
    return sendPlayground(claim.href,prompt,maps);
  }

  // This separately reviewed send never inherits Validation's dialog policy.
  async function sendPlayground(href,prompt,maps){
    const started=performance.now(), steps=[];
    let phase='target';
    const elapsed=()=>Math.round(performance.now()-started);
    const mark=(name,outcome,states={})=>{
      if(steps.length<12)steps.push({phase:name,outcome,elapsedMs:elapsed(),...states});
    };
    const finish=(state,answer,fallback)=>{
      let evidence={};
      if(state!=='answered'){
        try{evidence=diagnose(fallback);}catch{evidence={cause:fallback||'exception'};}
      }
      mark(phase,state==='answered'?'matched':state,evidence);
      return {state,...(state==='answered'?{answer}:{}),diagnostics:{duration:elapsed(),steps}};
    };
    const life=new AbortController();
    let interrupted=false;
    for(const type of ['pagehide','popstate','hashchange'])window.addEventListener(type,()=>{interrupted=true;},
      {signal:life.signal});
    document.addEventListener('freeze',()=>{interrupted=true;},{signal:life.signal});
    const fresh=()=>!interrupted&&location.href===href&&!document.prerendering;
    function playgroundGate(el,report){
      const gate=interactionGate(el,report);
      if(gate)return gate;
      // Do not infer safety from focus: modal owners still block in hidden tabs.
      const modal=[...document.querySelectorAll('[aria-modal="true"],[role="alertdialog"]')].find(dialog=>
        rendered(dialog,false)&&!dialog.closest('[inert],[aria-hidden="true"]'));
      if(modal){report?.('aria-modal');return 'dialog-blocked';}
      return null;
    }
    const usable=el=>!!el&&fresh()&&!playgroundGate(el)&&!interactionState(el)&&!disabled(el)&&!!uncoveredRect(el).rect;
    const safeDestination=(input,send)=>destinationState(input,send)===null;
    const wait=()=>new Promise(resolve=>setTimeout(resolve,200));
    const text=el=>chatMarkup(el,true);
    const userMarker='[data-message-author-role="user"],[data-role="user"],[data-message-role="user"][data-message-id],[data-author="user"][data-message-id],[data-testid="user-message"][data-message-id]';
    const ecoGPT=origin==='https://ecogpt.com';
    const ecoUserRow='[data-role="user"][data-testid="message-user"][data-message-id]';
    const threadMarker='[role="log"],[data-conversation-id],[data-testid="conversation-turns"]'+
      (ecoGPT?',[data-transcript-scrollport]':'');
    const accessLimited='[data-auth-required],[data-access-blocked]';
    const protectedMessage=accessLimited+',[hidden],[inert],[aria-hidden="true"]';
    const publicMessage=el=>shown(el)&&!el.closest(protectedMessage)&&!el.querySelector(accessLimited);
    function rows(){
      const list=document.querySelectorAll(userMarker);
      return list.length<=512?[...list].filter(el=>!el.parentElement?.closest(userMarker)):null;
    }
    function rowId(el){
      const id=el?.getAttribute('data-message-id');
      return id&&id.length<=128?id:null;
    }
    function sameThread(a,b){
      const first=a?.closest(threadMarker),second=b?.closest(threadMarker);
      if(first||second)return !!first&&first===second;
      if(!a||!b)return false;
      const parents=new Set();
      for(let node=a.parentElement,depth=0;node&&depth<4&&node!==document.body;node=node.parentElement,depth++)parents.add(node);
      for(let node=b.parentElement,depth=0;node&&depth<4&&node!==document.body;node=node.parentElement,depth++)
        if(parents.has(node))return true;
      return false;
    }
    const follows=(a,b)=>a!==b&&Boolean(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
    const ordinaryEcho=el=>{
      const value=text(el);
      return value!==null&&(sameChatText(value,prompt,true)||renderedChatMatches(el,prompt,true));
    };
    function rememberUsers(history,known,anchor){
      for(const row of known){
        history.nodes.add(row);
        const id=rowId(row);
        if(id)history.ids.add(id);
        else if(anchor&&sameThread(row,anchor)&&publicMessage(row)&&uncoveredRect(row).rect&&ordinaryEcho(row))
          history.repeatedAnonymous=true;
      }
    }
    let clicked=false,wrote=false,writing=false,humanEdit=false;
    let input=null,send=null,read=null,write=null;
    let inputEverMatched=false,latestInput,latestSend,initialLayout;
    let echoConfirmed=false,echoStats={},echoFailure;
    const samePrompt=value=>sameEditorMessage(input,value,prompt);
    const lineCount=value=>typeof value==='string'?Math.min(128,normalizeText(value).split('\n').length):undefined;
    const shape=()=>({
      requestedLines:lineCount(prompt),observedLines:read?lineCount(read()):undefined,
      renderedLines:input&&!nativeComposer(input)?lineCount(input.innerText):undefined,
      blankLines:Math.min(128,normalizeText(prompt).split('\n').filter(line=>line==='').length),
      inputKind:input?.localName,layoutChoice:input?initialLayout:undefined,
      paragraphCount:input?Math.min(128,input.querySelectorAll('p,div').length):undefined,
      breakCount:input?Math.min(128,input.querySelectorAll('br').length):undefined
    });
    function diagnose(fallback){
      const documentVisible=document.visibilityState==='visible', documentFocused=document.hasFocus();
      const studioAvailable=globalThis.spoonStudioHost?.allowsTestOutline(studioURL)===true;
      const evidence={cause:fallback||'blocked',documentVisible,documentFocused,studioAvailable,dispatchAttempted:clicked,echoReason:echoConfirmed?undefined:echoFailure,...shape(),...echoStats};
      let gate;
      const observe=reason=>{gate??=reason;};
      playgroundGate(input,observe);
      if(!gate&&send)playgroundGate(send,observe);
      if(input){
        evidence.inputConnected=input.isConnected;
        evidence.inputFocused=document.activeElement===input;
        if(input.isConnected){const surface=uncoveredRect(input);evidence.inputSurface=surface.rect?'exposed':surface.state;}
      }
      if(send){
        evidence.sendConnected=send.isConnected;
        evidence.sendDisabled=disabled(send);
        if(send.isConnected){const surface=uncoveredRect(send);evidence.sendSurface=surface.rect?'exposed':surface.state;}
      }
      if(input?.isConnected&&send?.isConnected){
        try{evidence.destinationAllowed=safeDestination(input,send);}catch{evidence.destinationAllowed=false;}
      }
      if(latestInput)evidence.input=latestInput.state;
      if(latestSend)evidence.send=latestSend.state;
      if(wrote&&read&&input?.isConnected){
        const value=read()??'';
        evidence.inputHasText=value!=='';
        evidence.inputMatches=samePrompt(value);
        evidence.inputEverMatched=inputEverMatched||evidence.inputMatches;
        if(!evidence.inputMatches&&value!=='')evidence.inputNormalized=
          normalizeText(value).replace(/\s+/gu,' ').trim()===normalizeText(prompt).replace(/\s+/gu,' ').trim();
      }
      if(gate&&clicked)evidence.replyGate=gate;
      else if(gate)evidence.cause=gate;
      else if(location.href!==href)evidence.cause='location-changed';
      else if(interrupted||document.prerendering)evidence.cause='document-frozen';
      else if(humanEdit)evidence.cause='human-edit';
      else if(input&&!input.isConnected)evidence.cause='input-replaced';
      else if(send&&!send.isConnected)evidence.cause='send-replaced';
      else if(latestInput&&latestInput.el!==input)evidence.cause=latestInput.el?'input-replaced':'input-binding-changed';
      else if(latestSend&&latestSend.el!==send)evidence.cause=latestSend.el?'send-replaced':'send-binding-changed';
      else if(fallback==='insert-check'){
        if(!evidence.inputMatches){
          evidence.cause=evidence.inputNormalized?'write-normalized':
            evidence.inputHasText||evidence.inputEverMatched?'write-changed':'draft-not-written';
        }else if(evidence.sendDisabled)evidence.cause='send-still-disabled';
        else evidence.cause=interactionCause()||'insert-check-failed';
      }else if(fallback==='element-blocked')evidence.cause=interactionCause()||'interaction-blocked';
      return evidence;
      function interactionCause(){
        if(input&&disabled(input))return 'input-disabled';
        if(evidence.inputSurface&&evidence.inputSurface!=='exposed')return 'input-covered';
        if(evidence.sendSurface&&evidence.sendSurface!=='exposed')return 'send-covered';
        if(input&&interactionState(input))return 'input-not-interactive';
        if(send&&interactionState(send))return 'send-not-interactive';
        if(evidence.destinationAllowed===false)return 'different-destination';
      }
    }
    function modalReadbackSurface(){
      // CSS visibility alone is not enough: a response behind an opaque login
      // overlay or underneath the dialog is not a displayed public response.
      const native=[...document.querySelectorAll('dialog:modal')];
      const other=[...document.querySelectorAll('[aria-modal="true"],[role="alertdialog"]')]
        .some(el=>!native.includes(el)&&!native.some(dialog=>dialog.contains(el))&&shown(el));
      if(native.length!==1||other||!shown(native[0]))return null;
      const backdrop=getComputedStyle(native[0],'::backdrop');
      const alpha=/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(0(?:\.\d+)?|1)\s*\)$/.exec(backdrop.backgroundColor);
      if(backdrop.backgroundImage!=='none'||backdrop.backdropFilter!=='none'||
         (backdrop.backgroundColor!=='transparent'&&(!alpha||Number(alpha[1])>=0.85)))return null;
      return native[0];
    }
    function publicReadbackText(el,modal,echo=false,ignored=null){
      const suppressed='[hidden],[inert],[aria-hidden="true"],[data-auth-required],[data-access-blocked],[data-reasoning],[data-thinking],[data-ad],[data-role="reasoning"],[data-role="thinking"],[role="advertisement"],button,nav,script,style,template';
      if(!shown(el)||modal?.contains(el)||el.closest(suppressed))return null;
      const blocking=modal?.getBoundingClientRect();
      const viewport=window.visualViewport;
      const left=viewport?.offsetLeft??0,top=viewport?.offsetTop??0;
      const right=left+(viewport?.width??innerWidth),bottom=top+(viewport?.height??innerHeight);
      let visits=0,previousBlock=null;
      const verifiedNodes=echo?new Set():null;
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{acceptNode:node=>{
        if(++visits>384)throw Error('observation bound');
        if(node.nodeType!==Node.ELEMENT_NODE)return NodeFilter.FILTER_ACCEPT;
        if(ignored?.has(node)||node.matches(suppressed)||!rendered(node,false))return NodeFilter.FILTER_REJECT;
        verifiedNodes?.add(node);
        return NodeFilter.FILTER_SKIP;
      }});
      const chunks=[];
      const range=document.createRange();
      while(walker.nextNode()){
        if(chunks.length>=128)return null;
        const node=walker.currentNode;
        range.selectNode(node);
        const boxes=[...range.getClientRects()].filter(box=>box.width>0&&box.height>0);
        if(!boxes.length)continue;
        if(boxes.some(box=>box.left<left||box.top<top||box.right>right||box.bottom>bottom||
          (blocking&&box.left<blocking.right&&box.right>blocking.left&&box.top<blocking.bottom&&box.bottom>blocking.top)))return null;
        for(let container=node.parentElement;container;container=container.parentElement){
          const style=getComputedStyle(container);
          const clips=value=>['hidden','clip','scroll','auto','overlay'].includes(value);
          if(style.clipPath!=='none'||style.maskImage!=='none'||style.filter!=='none')return null;
          if(clips(style.overflowX)||clips(style.overflowY)){
            const bounds=container.getBoundingClientRect();
            const x=bounds.left+container.clientLeft,y=bounds.top+container.clientTop;
            if(boxes.some(box=>clips(style.overflowX)&&(box.left<x||box.right>x+container.clientWidth)||
              clips(style.overflowY)&&(box.top<y||box.bottom>y+container.clientHeight)))return null;
          }
        }
        verifiedNodes?.add(node);
        const block=node.parentElement.closest('p,div,section,article,li,blockquote,pre');
        if(previousBlock&&block!==previousBlock)chunks.push('\n');
        previousBlock=block;
        chunks.push(node.nodeValue);
      }
      // Preserve intentional edge newlines using only proven visible echo nodes.
      return verifiedNodes?chatMarkup(el,true,false,verifiedNodes,ignored):chunks.join('').trim();
    }
    function matchPublicEcho(row,gate,modal){
      if(!publicMessage(row)||(gate&&!modal))return null;
      if(ecoGPT&&row.matches(ecoUserRow)){
        // The text bubble is separate from row actions, quoted text and attachments.
        const parts=row.querySelectorAll(':scope > [data-part="text"] > [data-fold]');
        if(parts.length!==1)return null;
        const part=parts[0];
        if(!part.matches('[data-fold="fits"],[data-fold="open"]')||!publicMessage(part)||
          (!gate&&!uncoveredRect(part).rect))return null;
        // The renderer provides line boundaries in visible DIVs. Ignore its
        // hidden separators without reading their content.
        const separators=new Set(part.querySelectorAll(':scope > .user-message-line > span[hidden]:last-child'));
        const value=publicReadbackText(part,modal,true,separators);
        return value===null?null:sameChatText(value,prompt,true);
      }
      if(gate){
        const value=publicReadbackText(row,modal,true);
        return value===null?null:sameChatText(value,prompt,true);
      }
      return uncoveredRect(row).rect?ordinaryEcho(row):null;
    }
    async function observeDispatchedReply(history,oldAnswer,priorAnswers,priorAnswerIds){
      const end=performance.now()+38000;
      let ready=null,lastWake=-Infinity;
      const area=input.closest('main,[role="main"],[data-chat-surface]');
      const nearby=oldAnswer?[]:[...(area?.querySelectorAll(threadMarker)??[])];
      const knownScope=oldAnswer?.closest(threadMarker)??oldAnswer?.parentElement??(nearby.length===1?nearby[0]:null);
      const scope=knownScope&&knownScope!==document.body&&knownScope!==document.documentElement?knownScope:null;
      const observer=scope?new MutationObserver(()=>{
        const at=performance.now();
        if(ready&&at-lastWake>=80){lastWake=at;ready();}
      }):null;
      // Wake on DOM changes only in the known transcript and only during the
      // already-dispatched request. Reading still goes through the same gate.
      if(observer)observer.observe(scope,{childList:true,subtree:true,characterData:true,
        ...(ecoGPT?{attributes:true,attributeFilter:['data-message-id','data-pending-message']}:{})});
      const waitForReply=()=>new Promise(resolve=>{
        const finishWait=()=>{clearTimeout(timer);ready=null;resolve();};
        const timer=setTimeout(finishWait,200);
        ready=finishWait;
      });
      try{
        let candidate=null,value='',changedAt=0,echo=null,echoId=null,unavailable=false,notedDialog=false;
        const stopped=cause=>finish(echoConfirmed?'sent-but-reply-unavailable':'send-unconfirmed',null,cause);
        while(performance.now()<end){
          if(!fresh()||humanEdit)return stopped('reply-observation-stopped');
          const gate=playgroundGate(input);
          if(gate&&gate!=='dialog-blocked')return stopped('interaction-blocked');
          let modal=gate?modalReadbackSurface():null;
          if(gate&&!notedDialog){mark(phase,'dialog-observed');notedDialog=true;}
          if(echo&&(!echo.isConnected||rowId(echo)!==echoId)){
            if(!echoId)return stopped('echo-replaced');
            candidate=null;
            if(ecoGPT&&echo.isConnected&&echo.matches(ecoUserRow)){
              // EcoGPT keeps the rendered row when it replaces an optimistic ID.
              // Require the same node, a fresh unique ID and the same public text.
              const id=rowId(echo),known=rows();
              const anchored=oldAnswer?.isConnected?
                sameThread(echo,oldAnswer)&&follows(oldAnswer,echo):scope?.contains(echo);
              if(!anchored||!id||history.ids.has(id)||!known?.includes(echo)||
                known.some(row=>row!==echo&&rowId(row)===id)||matchPublicEcho(echo,gate,modal)!==true){
                await waitForReply();
                continue;
              }
              echoId=id;
            }else echo=null;
          }
          if(!echo){
            const known=rows();
            let eligible=0,visible=0;
            const matches=known?.filter(el=>{
              const id=rowId(el);
              if(ecoGPT&&el.matches(ecoUserRow+'[data-pending-message]'))return false;
              if(history.nodes.has(el)||(id&&history.ids.has(id))||(echoId&&id!==echoId))return false;
              if(!id&&(history.repeatedAnonymous||oldAnswer&&!oldAnswer.isConnected))return false;
              if(oldAnswer?.isConnected){
                if(!sameThread(el,oldAnswer)||!follows(oldAnswer,el))return false;
              }else if(!scope?.isConnected||!scope.contains(el))return false;
              eligible++;
              const matching=matchPublicEcho(el,gate,modal);
              if(matching===null)return false;
              visible++;
              return matching;
            })??[];
            echoStats={echoRows:Math.min(128,known?.length??0),echoEligible:Math.min(128,eligible),
              echoPublic:Math.min(128,visible),echoExact:Math.min(128,matches.length)};
            echoFailure=!known||!known.length?'echo-marker-missing':!eligible?'echo-not-fresh':
              !visible?'echo-not-public':'echo-text-mismatch';
            if(matches.length>1)return stopped('echo-ambiguous');
            if(matches.length===1){
              echo=matches[0];
              echoId=rowId(echo);
              if(!echoConfirmed){echoConfirmed=true;mark(phase,'matched',echoStats);phase='reply';}
            }
          }
          if(echo){
            const {el,state}=await verify(maps?.answer,'answer',false);
            if(!fresh()||humanEdit)return stopped('reply-observation-stopped');
            if(!echo.isConnected||rowId(echo)!==echoId){await waitForReply();continue;}
            const afterGate=playgroundGate(input);
            if(afterGate&&afterGate!=='dialog-blocked')return stopped('interaction-blocked');
            if(afterGate&&!notedDialog){mark(phase,'dialog-observed');notedDialog=true;}
            modal=afterGate?modalReadbackSurface():null;
            // Once its exact identity is proved, scrolling the echo off
            // screen must not prevent a visible reply from being returned.
            // Recheck its text only when that same echo is publicly readable.
            if(!afterGate&&matchPublicEcho(echo,null,null)===false){
              candidate=null;
              await waitForReply();
              continue;
            }
            const answerId=rowId(el);
            const freshOrder=el&&!priorAnswers.has(el)&&
              (!answerId||!priorAnswerIds.has(answerId))&&
              sameThread(echo,el)&&follows(echo,el);
            unavailable=state==='hidden'||state==='ambiguous'||!!(freshOrder&&!publicMessage(el));
            if(freshOrder&&!busyAnswer(el)&&publicMessage(el)){
              const reply=afterGate?(modal?publicReadbackText(el,modal):null):cleanReply(el);
              unavailable=reply===null;
              if(reply&&reply.length<=2400&&new TextEncoder().encode(reply).length<=6000){
                if(candidate===el&&value===reply&&performance.now()-changedAt>=1800)return finish('answered',reply);
                if(candidate!==el||value!==reply){candidate=el;value=reply;changedAt=performance.now();}
              }else if(reply)return stopped('answer-too-large');
              else candidate=null;
            }else candidate=null;
            if(afterGate&&(!modal||(!freshOrder&&state!=='missing'&&state!=='passed')))unavailable=true;
          }
          await waitForReply();
        }
        if(!echoConfirmed)return finish('send-unconfirmed',null,echoFailure||'no-fresh-reply');
        if(!unavailable&&fresh()&&echo?.isConnected){
          // Inspect only the mapped element's identity/order, never its hidden text.
          const {el}=await verify(maps?.answer,'answer',true);
          unavailable=!!(el&&!priorAnswers.has(el)&&
            (!rowId(el)||!priorAnswerIds.has(rowId(el)))&&sameThread(echo,el)&&follows(echo,el)&&!publicMessage(el));
        }
        return finish(unavailable?'sent-but-reply-unavailable':'sent-no-reply',null,
          unavailable?'reply-not-publicly-rendered':'no-fresh-reply');
      }finally{
        observer?.disconnect();
        ready?.();
      }
    }
    try{
      if(!fresh())return finish('stale');
      if(playgroundGate())return finish('blocked');
      mark(phase,'passed');
      phase='locate';
      const [field,button,before]=await Promise.all([
        verify(maps?.input,'input',true),verify(maps?.send,'send',true),verify(maps?.answer,'answer',false)
      ]);
      if(!fresh())return finish('stale');
      mark(phase,'passed',{input:field.state,send:button.state,answer:before.state});
      input=field.el;
      send=button.el;
      if(!input||!send||!['passed','missing'].includes(before.state)||!safeDestination(input,send))
        return finish('unsupported',null,!input||!send||!['passed','missing'].includes(before.state)?'mapping-unavailable':'different-destination');
      if(!usable(input)||playgroundGate(send)||!shown(send)||!uncoveredRect(send).rect)return finish('blocked',null,'element-blocked');
      read=()=>readChatComposer(input);
      const draft=read();
      const composerPlan=nativeComposer(input)?{mode:'native-layout'}:multilinePlan(input,prompt);
      initialLayout=composerPlan.mode;
      if(input.localName==='input'&&normalizeText(prompt).includes('\n'))
        return finish('input-mismatch',null,'single-line-input');
      if(!nativeComposer(input)&&!plainEditor(input)){
        return composerText(input)?finish('draft-unsupported',null,'draft-protected'):finish('unsupported',null,'unsupported-editor');
      }
      if(draft===null||!plainDraft(input))return finish('draft-unsupported',null,'draft-protected');
      if(before.el&&busyAnswer(before.el))return finish('blocked',null,'answer-busy');
      const previousUsers=rows();
      if(!previousUsers)return finish('unsupported');
      const history={nodes:new Set(),ids:new Set(),repeatedAnonymous:false};
      const priorAnswers=new Set(before.el?[before.el]:[]);
      const priorAnswerIds=new Set(rowId(before.el)?[rowId(before.el)]:[]);
      let oldAnswer=before.el;
      rememberUsers(history,previousUsers,oldAnswer);
      const edit=event=>{if(event.isTrusted&&!writing)humanEdit=true;};
      input.addEventListener('input',edit,{signal:life.signal,capture:true});
      const allowed=()=>!humanEdit&&usable(input)&&!playgroundGate(send);
      write=(value,expected)=>editComposer(input,value,()=>allowed()&&read()===expected,
        (el,text)=>editBrowserText(el,text,expected,allowed));
      if(!usable(input)||playgroundGate(send))return finish('blocked',null,'element-blocked');
      phase='insert';
      mark(phase,'attempted',shape());
      const ready=performance.now()+2400;
      let expected=draft;
      if(composerPlan.editorPaste&&draft!==''){
        const sendWasEnabled=!disabled(send);
        writing=true;
        try{wrote=write('',draft);}finally{writing=false;}
        if(!wrote)return finish('input-mismatch',null,'insert-check');
        // Wait for the site to reconcile the cleared plain draft before it
        // receives the paste. A replaced control or newer edit stops here.
        do{
          await wait();
          if(!allowed()||!send.isConnected||!safeDestination(input,send))
            return finish('blocked',null,'element-blocked');
          const current=read();
          if(current!==''&&current!==draft)return finish('input-mismatch',null,'insert-check');
          if(current===''&&(!sendWasEnabled||disabled(send))){expected='';break;}
        }while(performance.now()<ready);
        if(expected!==''||performance.now()>=ready)return finish('input-mismatch',null,'editor-unsettled');
      }
      let inserted;
      writing=true;
      try{inserted=write(prompt,expected);wrote=wrote||inserted;}finally{writing=false;}
      if(!inserted)return finish('input-mismatch',null,'insert-check');
      const settleFor=!nativeComposer(input)&&normalizeText(prompt).includes('\n')?200:0;
      let readySince=null;
      do{
        if(humanEdit||!usable(input)||playgroundGate(send))return finish('blocked',null,'element-blocked');
        if(!send.isConnected)return finish('stale',null,'send-replaced');
        if(samePrompt(read())){
          if(!inputEverMatched)mark(phase,'matched',{inputMatches:true,sendDisabled:disabled(send),...shape()});
          inputEverMatched=true;
          if(usable(send)){
            const at=performance.now();
            readySince??=at;
            if(at-readySince>=settleFor)break;
          }else readySince=null;
        }else readySince=null;
        await wait();
      }while(performance.now()<ready);
      const [currentInput,currentSend,latestAnswer]=await Promise.all([
        verify(maps?.input,'input',true),verify(maps?.send,'send',true),verify(maps?.answer,'answer',false)
      ]);
      latestInput=currentInput;latestSend=currentSend;
      if(humanEdit||!usable(input)||playgroundGate(send))return finish('blocked',null,'element-blocked');
      if(latestInput.el!==input||latestSend.el!==send||!safeDestination(input,send))return finish('stale',null,'insert-check');
      if(!samePrompt(read())||(!nativeComposer(input)&&!plainEditor(input)))return finish('input-mismatch',null,'insert-check');
      if(disabled(send))return finish('send-disabled',null,'insert-check');
      if(!usable(send))return finish('blocked',null,'element-blocked');
      if(settleFor&&(readySince===null||performance.now()-readySince<settleFor))
        return finish('input-mismatch',null,'editor-unsettled');
      if(!['passed','missing'].includes(latestAnswer.state))return finish('unsupported',null,'mapping-unavailable');
      if(latestAnswer.el){
        if(busyAnswer(latestAnswer.el))return finish('blocked',null,'answer-busy');
        oldAnswer=latestAnswer.el;
        priorAnswers.add(oldAnswer);
        const id=rowId(oldAnswer);
        if(id)priorAnswerIds.add(id);
      }
      const currentUsers=rows();
      if(!currentUsers)return finish('unsupported',null,'mapping-unavailable');
      rememberUsers(history,currentUsers,oldAnswer);
      mark(phase,'passed',shape());
      phase='dispatch';
      clicked=true;
      mark(phase,'attempted');
      send.click();  // One dispatch from the authorized, pinned published document.
      phase='echo';
      return await observeDispatchedReply(history,oldAnswer,priorAnswers,priorAnswerIds);
    }catch{
      return finish(clicked?(echoConfirmed?'sent-but-reply-unavailable':'send-unconfirmed'):'blocked',null,'exception');
    }finally{
      if(wrote&&!clicked&&!humanEdit&&read&&usable(input)){
        try{
          const sameInput=(await verify(maps?.input,'input',true)).el===input;
          const current=read();
          if(sameInput&&!humanEdit&&current!==''&&samePrompt(current)){
            writing=true;
            write('',current);
          }
        }catch{/* Do not clear a changed or inaccessible editor. */}
        finally{writing=false;}
      }
      life.abort();
    }
  }

  if(command==='validate')return validate();

  if(command==='test'){
    globalThis[flashKey]?.remove();
    const href=location.href;
    const recorder=globalThis.spoonStudioRecording;
    const step=recorder.step('locate',mapping,{kind});
    const guard=()=>location.href===href && document.visibilityState==='visible' &&
      globalThis.spoonStudioHost?.allowsTestOutline(studioURL)===true;
    const runner=recorder.replay([step],guard,{
      name:()=>kind,
      async perform(item,index,current){
        const {state,el}=await verify(item.target,item.proof.kind,true);
        if(!current())return 'stale';
        const result=el?showTestOutline(el,state,href):state;
        return result==='passed'?'done':result;
      }
    });
    return runner.run().then(result=>({state:result.state==='verified'?'passed':result.cause}));
  }

  let job=globalThis[key];
  if (command==='cancel') {
    if (job?.token===token) job.dispose('stale');
    if(globalThis[flashKey]?.token===token)globalThis[flashKey].remove();
    return result('idle');
  }
  if (command==='start') {
    job?.dispose('stale');
    globalThis[flashKey]?.remove();
    const recorder=globalThis.spoonStudioRecording;
    if(!recorder)return result('stale');
    const {host,ring,place}=outline();
    document.documentElement.append(host);
    let previous=null,previousHint=null,candidate=null,hovered=null,locked=false,dwell,observation,frame=0;
    let reason='missing',status='capturing';
    const watch=new MutationObserver(()=>{
      if(frame)return;
      frame=requestAnimationFrame(()=>{frame=0;paint();});
    });
    function dispose(next) {
      status=next;
      previous=null;previousHint=null;hovered=null;
      watch.disconnect();
      clearTimeout(dwell);
      observation?.close();
      cancelAnimationFrame(frame);
      host.remove();
    }
    function check() {
      if (status==='capturing' && observation.current() &&
          (!host.isConnected || !globalThis.spoonStudioHost?.focus(studioURL,false))) dispose('stale');
      return status;
    }
    function paint() {
      if (check()!=='capturing') return;
      const rectangle=previous?testPresentation(previous).rect:null;
      if(!rectangle){ring.style.display='none';return;}
      place(rectangle);
    }
    function clearCandidate() {
      locked=false;previous=null;previousHint=null;candidate=null;hovered=null;
      watch.disconnect();
      clearTimeout(dwell);
      ring.style.display='none';
    }
    function foreignFrame(el) {
      return el instanceof Element && el.matches('iframe,frame,embed,object');
    }
    function eligible(el,report=false) {
      const unavailable=state=>{if(report)reason=state;return null;};
      if(!el || !semantic(el))return unavailable('wrong-kind');
      const appearance=testPresentation(el);
      if(!appearance.rect)return unavailable(appearance.state);
      const stamp=hint(el);
      return stamp?{el,stamp}:unavailable('unstable');
    }
    function findCandidate(target) {
      if (!(target instanceof Element) || target.getRootNode()!==document) return null;
      let el=target;
      for(let depth=0;el && depth<7 && el!==document.body;depth++,el=el.parentElement){
        const found=eligible(el,true);
        if(found)return found;
      }
      return null;
    }
    function hold({el,stamp}) {
      clearTimeout(dwell);
      previous=candidate=el;previousHint=stamp;reason=null;
      watch.observe(document.documentElement,{subtree:true,childList:true,attributes:true,
        attributeFilter:['aria-hidden','aria-modal','class','hidden','inert','open','style']});
      paint();
    }
    function track(target) {
      if (check()!=='capturing') return;
      if (foreignFrame(target)) { clearCandidate();reason='wrong-kind';return; }
      if(locked)return;
      const found=findCandidate(target);
      if(!found){clearTimeout(dwell);candidate=previous;return;}
      hovered=target;
      if(candidate===found.el)return;
      candidate=found.el;
      clearTimeout(dwell);
      dwell=setTimeout(()=>{
        if(check()!=='capturing' || locked || candidate!==found.el)return;
        const current=eligible(found.el,true);
        if(current)hold(current);
      },300);
    }
    const steps=[];
    function click(target) {
      if(check()!=='capturing')return;
      const control=recorder.actionTarget(target);
      const found=kind==='answer'?findCandidate(target):findCandidate(control);
      if(!found || foreignFrame(target)){
        clearCandidate();
        steps.push(recorder.manual(target.getRootNode()!==document?'shadow':reason||'wrong-kind'));
        return;
      }
      const [attr,value]=found.stamp;
      if(!answerRoles.includes(attr) && document.querySelectorAll(found.el.localName+'['+attr+'="'+CSS.escape(value)+'"]').length!==1){
        clearCandidate();
        steps.push(recorder.manual('ambiguous'));
        return;
      }
      hovered=target;
      hold(found);
      locked=true;
      steps.push(recorder.step('locate',kind));
    }
    function leave(related) {
      if(foreignFrame(related)){clearCandidate();reason='wrong-kind';}
      else {clearTimeout(dwell);candidate=previous;}
    }
    function alternate(direction) {
      if(!previous)return null;
      if(direction==='parent'){
        let parent=previous.parentElement;
        for(let i=0;parent && parent!==document.body && i<6;i++,parent=parent.parentElement) {
          const next=eligible(parent);
          if(next)return next;
        }
        return null;
      }
      if(hovered && hovered!==previous && previous.contains(hovered)){
        let child=hovered;
        while(child && child!==previous){
          const next=eligible(child);
          if(next)return next;
          child=child.parentElement;
        }
      }
      for(const child of [...previous.children].slice(0,12)){
        const next=eligible(child);
        if(next)return next;
      }
      return null;
    }
    function adjust(action) {
      if(action==='lock'){
        if(!previous)return;
        locked=!locked;
        clearTimeout(dwell);candidate=previous;
        return;
      }
      const found=alternate(action);
      if(found){hold(found);locked=true;}
    }
    function options() {
      return {steps:steps.map(({kind,reason})=>({kind,reason})),locked,canParent:!!alternate('parent'),canChild:!!alternate('child')};
    }
    observation=recorder.open({point:track,pick:click,leave,redraw:paint,invalid:dispose});
    globalThis[key]={token,kind,dispose,check,adjust,options,get pick(){return previous;},get hint(){return previousHint;},get reason(){return reason;}};
    return {state:'capturing',ready:false};
  }
  if (!job || job.token!==token || job.kind!==kind) return result('stale');
  const status=job.check();
  if (status!=='capturing') return result(status);
  if(['lock','parent','child'].includes(command))job.adjust(command);
  const el=job.pick;
  const selected=el?.isConnected&&semantic(el)?hint(el):null;
  const sameHint=!!selected && selected[0]===job.hint?.[0] && selected[1]===job.hint[1];
  if (['state','lock','parent','child'].includes(command)) return {state:status,ready:sameHint,...job.options()};
  if (command!=='pick') return result('stale');
  if (!el?.isConnected) return result(el?'stale':job.reason||'missing');
  if (!sameHint) return result('unstable');
  const [attr,value]=selected;
  return (async()=>{
    const map={tag:el.localName,attr,hash:await digest(value)};
    const check=await verify(map,kind,true);
    if (job.check()!=='capturing' || el!==job.pick) return result('stale');
    if (!['passed','disabled'].includes(check.state)) return result(check.state);
    if(check.el!==el)return result(answerRoles.includes(attr)?'latest-answer':'stale');
    job.dispose('saved');
    return {state:'saved',map};
  })();
}
