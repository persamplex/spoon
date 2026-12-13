const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
(async()=>{
 const dir=process.argv[2]||'main/extension';
 const fixture='<main style="width:700px"><article data-message-author-role="assistant" data-message-id="old">Previous answer</article><form><textarea id="test-prompt"></textarea><button id="test-send" disabled>Send</button></form></main>';
 const server=http.createServer((_,res)=>{
  res.setHeader('content-type','text/html');
  res.end(fixture);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try {
  browser=await chromium.launch({channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling'],args:['--no-sandbox']});
  const context=await browser.newContext(),page=await context.newPage();
  const address='http://127.0.0.1:'+server.address().port;
  const ecoOrigin='https://ecogpt.com';
  await context.route(ecoOrigin+'/**',route=>route.fulfill({contentType:'text/html',body:fixture}));
  const source=(await fs.readFile(dir+'/elements/element-page.js','utf-8')).replace('export function','function');
  const run=async (mode, inactive=false)=>{
    await page.goto((mode.startsWith('lines-eco-')?ecoOrigin:address)+'/fixture');
    let other;
    if(inactive){
      other=await page.context().newPage();
      await other.goto(address+'/fixture');
      await other.bringToFront();
      const cdp=await page.context().newCDPSession(page);
      await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:false});
      for(let tries=0;tries<20;tries++){
        if(await page.evaluate(()=>!document.hasFocus()))break;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.equal(await page.evaluate(()=>document.hasFocus()),false);
    }
    const result=await page.evaluate(async({source,mode})=>{
      const execute=eval('('+source+')');
      delete globalThis.spoonStudioHost;
      const multiline=mode.startsWith('lines-'), eco=mode.startsWith('lines-eco-');
      const richLines=multiline&&!['lines-native','lines-single-control'].includes(mode);
      if(mode==='lines-single-control'){
        const textarea=document.querySelector('textarea');
        const field=document.createElement('input');field.id=textarea.id;
        textarea.replaceWith(field);
      }
      const rich=richLines||['editable','multi','placeholder','widget','rich-draft','event-draft','validation','padded','mismatch','rich-plain','formatted','unsent-draft','echo-unconfirmed'].includes(mode);
      if(rich){
        const textarea=document.querySelector('textarea');
        const content=document.createElement(mode==='lines-inline-host'?'p':'div');content.id='test-prompt';
        content.contentEditable='true';content.style.minHeight='28px';textarea.replaceWith(content);
        if(['multi','placeholder','widget','rich-draft','event-draft','validation'].includes(mode))
          content.innerHTML='<div><p><br></p><p><br></p></div><div><span></span></div>';
        if(mode.startsWith('lines-provider-')){
          content.innerHTML='<div class="provider-wrapper"><p class="provider-line"><br></p></div>';
          window.originalLine=content.querySelector('p');
          window.originalWrapper=content.firstElementChild;
        }
        if(eco){
          content.className='ProseMirror';
          content.dataset.testid='composer-input';
          content.innerHTML='<p><br class="ProseMirror-trailingBreak"></p>';
        }
        if(mode==='lines-attachment')content.innerHTML='<div data-attachment></div>';
        if(mode==='placeholder')content.insertAdjacentHTML('afterbegin','<span aria-hidden="true" data-placeholder="Say hello"></span>');
        if(mode==='rich-plain')content.innerHTML='<div><p>متن خودم</p></div>';
        if(mode==='formatted')content.innerHTML='<p><strong>formatted draft</strong></p>';
        if(mode==='unsent-draft'||mode==='echo-unconfirmed')content.textContent='keep me';
        if(mode==='widget')content.insertAdjacentHTML('beforeend','<button aria-label="Attachment"></button>');
        if(mode==='rich-draft')content.querySelector('p').textContent='My draft';
        if(mode==='validation')content.querySelector('p').textContent='The original draft';
        if(mode==='event-draft')content.addEventListener('beforeinput',()=>{content.querySelector('p').textContent='New draft';},{once:true});
      }
      const editor=document.querySelector('#test-prompt'), send=document.querySelector('button');
      const ecoDraft=mode==='lines-eco-draft'||mode==='lines-eco-draft-replaced';
      let committed=ecoDraft?'Previous plain draft':'';
      const draftParagraph=ecoDraft?editor.firstElementChild:null;
      if(draftParagraph){draftParagraph.textContent=committed;send.disabled=false;}
      const read=()=>eco?committed:rich?(multiline?editor.innerText:editor.textContent):editor.value;
      const clear=()=>{committed='';if(rich)editor.textContent='';else editor.value='';};
      const body=document.querySelector('main');
      let clicks=0,sent;
      const prompt=multiline?(mode==='lines-provider-edge'?'سلام\n':mode==='lines-provider-leading'?'\nسلام':mode.startsWith('lines-provider-')||['lines-inline-host','lines-css-blocks','lines-soft-wrap'].includes(mode)?'سلام\nشش':mode==='lines-eco-tail'?'تست\n':mode==='lines-blank'||eco?'تست\n\nپ':'تست\nپ'):['padded','mismatch'].includes(mode)?'سلام به شما':'Blue fixture prompt';
      if(eco)editor.addEventListener('paste',event=>{
        if(mode==='lines-eco-unhandled')return;
        if(committed)throw Error('The previous draft is still committed');
        const text=event.clipboardData.getData('text/plain');
        if(event.clipboardData.types.join(',')!=='text/plain')throw Error('Non-text paste');
        event.preventDefault();
        committed=mode==='lines-eco-changed'?text.replaceAll('\n',' '):text;
        const paragraph=document.createElement('p');
        for(const [index,line] of committed.split('\n').entries()){
          if(index){
            if(paragraph.lastElementChild?.matches('br')&&paragraph.lastChild===paragraph.lastElementChild){
              const separator=document.createElement('img');separator.className='ProseMirror-separator';separator.alt='';
              paragraph.append(separator);
            }
            paragraph.append(document.createElement('br'));
          }
          if(line)paragraph.append(line);
        }
        if(committed.endsWith('\n')){
          const filler=document.createElement('br');
          filler.className='ProseMirror-trailingBreak';
          paragraph.append(filler);
        }
        editor.replaceChildren(paragraph);
        send.disabled=false;
      });
      editor.addEventListener('input',()=>{
        if(ecoDraft&&draftParagraph===editor.firstElementChild&&editor.textContent===''){
          setTimeout(()=>{
            committed=mode==='lines-eco-draft-replaced'?'New draft':'';
            const paragraph=document.createElement('p');
            paragraph.textContent=committed;
            if(!committed){const filler=document.createElement('br');filler.className='ProseMirror-trailingBreak';paragraph.append(filler);}
            editor.replaceChildren(paragraph);
            send.disabled=committed==='';
          },80);
          return;
        }
        if(eco&&editor.textContent){
          committed=editor.textContent;
          editor.innerHTML='<p></p>';
          editor.firstElementChild.textContent=committed;
        }
        if(mode==='padded'&&read()===prompt)editor.textContent=' \u00a0'+prompt+'\n ';
        if(mode==='mismatch'&&read()===prompt)editor.textContent='سلام  به شما';
        send.disabled=!read()||mode==='unsent-draft';
        if(mode.startsWith('lines-provider-')&&read()){
          const original=read();
          send.disabled=mode!=='lines-provider-single';
          setTimeout(()=>{
            const wrapper=editor.querySelector(':scope > .provider-wrapper');
            const paragraphs=wrapper?.querySelectorAll(':scope > p');
            if(mode==='lines-provider-single' || !paragraphs || paragraphs.length!==2 ||
               wrapper!==window.originalWrapper || paragraphs[0]!==window.originalLine){
              const single=document.createElement('p');single.textContent=original.replaceAll('\n',' ').trim();
              editor.replaceChildren(single);
            }else{
              // The provider adopts the DOM into its own structure before
              // enabling Send. Bare BR is flattened, real paragraphs survive.
              wrapper.replaceChildren(...Array.from(paragraphs,paragraph=>{
                const next=document.createElement('p');next.textContent=paragraph.textContent;return next;
              }));
            }
            send.disabled=false;
          },80);
        }
        if(mode==='lines-inline-host'&&read()){
          const literal=editor.textContent;
          send.disabled=true;
          queueMicrotask(()=>{
            const leaf=document.createElement('span');
            leaf.style.whiteSpace='pre-wrap';
            leaf.textContent=literal.includes('\n')?literal:prompt.replaceAll('\n',' ');
            editor.replaceChildren(leaf);
            send.disabled=false;
          });
        }
        if(['lines-css-blocks','lines-soft-wrap'].includes(mode)&&read()){
          const parts=read().split('\n');
          send.disabled=true;
          queueMicrotask(()=>{
            const row=document.createElement('p');
            for(const [index,line] of parts.entries()){
              const span=document.createElement('span');
              span.style.display=mode==='lines-css-blocks'?'block':'inline';
              span.textContent=(mode==='lines-soft-wrap'&&index?' ':'')+line;
              row.append(span);
            }
            editor.replaceChildren(row);
            send.disabled=false;
          });
        }
        if(richLines&&['lines-reconstruct','lines-flatten','lines-bidi'].includes(mode)&&read()){
          const original=read();
          send.disabled=true;
          queueMicrotask(()=>{
            if(mode==='lines-flatten'){editor.textContent=original.replaceAll('\n',' ');}
            else if(mode==='lines-bidi'){editor.textContent=original.replace('پ','\u200fپ');}
            else editor.replaceChildren(...original.split('\n').map(line=>{
              const block=document.createElement('div');
              if(line)block.textContent=line;
              else block.append(document.createElement('br'));
              return block;
            }));
            send.disabled=false;
          });
        }
      });
      editor.closest('form').addEventListener('submit',event=>{
        event.preventDefault();clicks++;
        const provider=['lines-provider-paragraph','lines-provider-edge','lines-provider-leading'].includes(mode)&&editor.querySelector(':scope > .provider-wrapper');
        sent=provider?Array.from(provider.querySelectorAll(':scope > p'),row=>row.textContent).join('\n'):read();
        if(!['prior','echo-unconfirmed'].includes(mode)){
          const echo=document.createElement('article');
          echo.setAttribute('data-message-author-role','user');echo.setAttribute('data-message-id','new-user'+clicks);
          if(mode==='lines-echo-flatten'){
            echo.textContent=sent.replaceAll('\n',' ');
            setTimeout(()=>document.dispatchEvent(new Event('playground-timeout')),40);
          }else if(multiline){
            for(const line of sent.split('\n')){
              const block=document.createElement(mode==='lines-css-blocks'?'span':'div');
              if(mode==='lines-css-blocks')block.style.display='block';
              if(line)block.textContent=line;else block.append(document.createElement('br'));
              echo.append(block);
            }
          }else echo.textContent=sent;
          body.insertBefore(echo,editor.closest('form'));
          const answer=document.createElement('article');
          answer.setAttribute('data-message-author-role','assistant');answer.setAttribute('data-message-id','new-answer'+clicks);
          answer.textContent=mode==='validation'?read().slice(-5):'Verified fixture response';body.insertBefore(answer,editor.closest('form'));
        }else setTimeout(()=>document.dispatchEvent(new Event('playground-timeout')),40);
        clear();send.disabled=true;
      });
      if(['blocked','aria','lines-modal'].includes(mode)){
        const dialog=document.createElement('dialog');dialog.textContent='Fixture modal';
        document.body.append(dialog);
        if(mode!=='aria')dialog.showModal();
        else {dialog.setAttribute('open','');dialog.setAttribute('aria-modal','true');}

      }
      if(mode==='draft'){editor.value='unsent draft';}
      if(['prior','echo-unconfirmed','lines-echo-flatten'].includes(mode)){
        const actual=performance.now.bind(performance);
        let advance=false;
        document.addEventListener('playground-timeout',()=>{advance=true;});
        performance.now=()=>actual()+(advance?40000:0);
      }
      const id='fixture-id';
      if(mode==='validation')globalThis.spoonStudioHost={allowsTestOutline:()=>true};
      const target=await execute(location.origin,mode==='validation'?'validation-target':'playground-target',null,id,null,'fixture');
      if(target.state!=='ready')throw Error('Target '+target.state);
      const digest=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(location.origin+'\0'+value)))]
        .map(n=>n.toString(16).padStart(2,'0')).join('');
      const maps={
        input:{tag:editor.localName,attr:'id',hash:await digest('test-prompt')},
        send:{tag:'button',attr:'id',hash:await digest('test-send')},
        answer:{tag:'article',attr:'data-message-author-role',hash:await digest('assistant')}
      };
      const result=await execute(location.origin,mode==='validation'?'validate':'playground-send',
        null,id,mode==='validation'?maps:{maps,prompt},'fixture');
      const {diagnostics,...outcome}=result;
      return {result:outcome,clicks,value:read(),...(multiline?{sent,cause:diagnostics?.steps.at(-1)?.cause}:{})};
    },{source,mode});
    if(other){
      assert.equal(await page.evaluate(()=>document.hasFocus()),false);
      assert.equal(await other.evaluate(()=>document.hasFocus()),true);
      await other.close();
    }
    return result;
  };
  assert.deepEqual(await run('editable'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('normal'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('blocked'),{result:{state:'blocked'},clicks:0,value:''});
  assert.deepEqual(await run('draft'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('prior'),{result:{state:'send-unconfirmed'},clicks:1,value:''});

  assert.deepEqual(await run('multi'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('placeholder'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('rich-draft'),{result:{state:'draft-unsupported'},clicks:0,value:'My draft'});
  assert.deepEqual(await run('widget'),{result:{state:'unsupported'},clicks:0,value:''});
  assert.deepEqual(await run('event-draft'),{result:{state:'input-mismatch'},clicks:0,value:'New draft'});
  assert.deepEqual(await run('padded'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('mismatch'),{result:{state:'input-mismatch'},clicks:0,value:'سلام  به شما'});
  assert.deepEqual(await run('rich-plain'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('formatted'),{result:{state:'draft-unsupported'},clicks:0,value:'formatted draft'});
  assert.deepEqual(await run('unsent-draft'),{result:{state:'send-disabled'},clicks:0,value:''});
  assert.deepEqual(await run('echo-unconfirmed'),{result:{state:'send-unconfirmed'},clicks:1,value:''});
  assert.deepEqual(await run('normal',true),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('multi',true),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('blocked',true),{result:{state:'blocked'},clicks:0,value:''});
  assert.deepEqual(await run('aria',true),{result:{state:'blocked'},clicks:0,value:''});
  for(const [mode,inactive,expected] of [
    ['lines-eco-draft',true,'تست\n\nپ'],['lines-eco-lines',false,'تست\n\nپ'],['lines-eco-lines',true,'تست\n\nپ'],['lines-eco-tail',true,'تست\n'],
    ['lines-native',false,'تست\nپ'],['lines-native',true,'تست\nپ'],
    ['lines-rich',false,'تست\nپ'],['lines-rich',true,'تست\nپ'],
    ['lines-reconstruct',true,'تست\nپ'],['lines-blank',true,'تست\n\nپ'],
    ['lines-provider-paragraph',false,'سلام\nشش'],['lines-provider-paragraph',true,'سلام\nشش'],
    ['lines-provider-edge',true,'سلام\n'],['lines-provider-leading',true,'\nسلام'],['lines-inline-host',true,'سلام\nشش'],['lines-css-blocks',true,'سلام\nشش']
  ]){
    const line=await run(mode,inactive);
    assert.deepEqual(line.result,{state:'answered',answer:'Verified fixture response'},mode);
    assert.equal(line.clicks,1,mode);
    assert.equal(line.sent,expected,mode);
  }
  for(const mode of ['lines-flatten','lines-bidi','lines-single-control','lines-provider-single','lines-soft-wrap','lines-eco-changed','lines-eco-unhandled']){
    const bad=await run(mode,true);
    assert.equal(bad.result.state,'input-mismatch',mode);
    assert.equal(bad.clicks,0,mode);
    if(mode==='lines-single-control'){assert.equal(bad.cause,'single-line-input');assert.equal(bad.value,'');}
  }
  const replaced=await run('lines-eco-draft-replaced',true);
  assert.equal(replaced.result.state,'input-mismatch');
  assert.equal(replaced.clicks,0);
  assert.equal(replaced.value,'New draft');
  const attachment=await run('lines-attachment',true);
  assert.equal(attachment.result.state,'unsupported');
  assert.equal(attachment.clicks,0);
  assert.equal(attachment.value,'');
  const modal=await run('lines-modal',true);
  assert.equal(modal.result.state,'blocked');
  assert.equal(modal.clicks,0);
  assert.equal(modal.value,'');
  const lostEcho=await run('lines-echo-flatten',true);
  assert.equal(lostEcho.result.state,'send-unconfirmed');
  assert.equal(lostEcho.clicks,1);
  const validation=await run('validation');
  assert.equal(validation.clicks,2);
  assert.equal(validation.result.completed,2);
  assert.equal(validation.result.delivery,'verified');
  assert.equal(validation.value.trim(),'The original draft');
  console.log('PASS provider edge P shape, inline captured host and visible CSS block reconstruction, exact Persian multiline and blank-line, native/rich regressions, single-line and soft-wrap safety, mismatch/flattened echo/inactive modal negatives, and two-turn Validation.');
 }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
