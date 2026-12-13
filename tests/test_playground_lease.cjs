const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
(async()=>{
 const dir=process.argv[2]||'main/extension';
 const server=http.createServer((_,res)=>{
  res.setHeader('content-type','text/html');
  res.end('<main style="width:700px"><article data-message-author-role="assistant" data-message-id="old">Previous answer</article><form><textarea id="test-prompt"></textarea><button id="test-send" disabled>Send</button></form></main>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try {
  browser=await chromium.launch({channel:'chromium',headless:true,args:['--no-sandbox']});
  const page=await browser.newPage();
  const address='http://127.0.0.1:'+server.address().port;
  const source=(await fs.readFile(dir+'/elements/element-page.js','utf-8')).replace('export function','function');
  const run=async mode=>{
    await page.goto(address+'/fixture');
    return page.evaluate(async({source,mode})=>{
      const execute=eval('('+source+')');
      delete globalThis.spoonStudioHost;
      if(mode==='editable'){
        const textarea=document.querySelector('textarea');
        const content=document.createElement('div');content.id='test-prompt';
        content.contentEditable='true';content.style.minHeight='28px';textarea.replaceWith(content);
      }
      const editor=document.querySelector('#test-prompt'), send=document.querySelector('button');
      const read=()=>mode==='editable'?editor.textContent:editor.value;
      const clear=()=>{if(mode==='editable')editor.textContent='';else editor.value='';};
      const body=document.querySelector('main');
      let clicks=0;
      const prompt='Blue fixture prompt';
      editor.addEventListener('input',()=>{send.disabled=!read();});
      editor.closest('form').addEventListener('submit',event=>{
        event.preventDefault();clicks++;
        if(mode!=='prior'){
          const echo=document.createElement('article');
          echo.setAttribute('data-message-author-role','user');echo.setAttribute('data-message-id','new-user');
          echo.textContent=read();body.insertBefore(echo,editor.closest('form'));
          const answer=document.createElement('article');
          answer.setAttribute('data-message-author-role','assistant');answer.setAttribute('data-message-id','new-answer');
          answer.textContent='Verified fixture response';body.insertBefore(answer,editor.closest('form'));
        }else setTimeout(()=>document.dispatchEvent(new Event('playground-timeout')),40);
        clear();send.disabled=true;
      });
      if(mode==='blocked'){
        const dialog=document.createElement('dialog');dialog.textContent='Fixture modal';
        document.body.append(dialog);dialog.showModal();
      }
      if(mode==='draft'){editor.value='unsent draft';}
      if(mode==='prior'){
        const actual=performance.now.bind(performance);
        let advance=false;
        document.addEventListener('playground-timeout',()=>{advance=true;});
        performance.now=()=>actual()+(advance?40000:0);
      }
      const id='fixture-id';
      const target=await execute(location.origin,'playground-target',null,id,null,'fixture');
      if(target.state!=='ready')throw Error('Target '+target.state);
      const digest=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(location.origin+'\0'+value)))]
        .map(n=>n.toString(16).padStart(2,'0')).join('');
      const maps={
        input:{tag:editor.localName,attr:'id',hash:await digest('test-prompt')},
        send:{tag:'button',attr:'id',hash:await digest('test-send')},
        answer:{tag:'article',attr:'data-message-author-role',hash:await digest('assistant')}
      };
      const result=await execute(location.origin,'playground-send',null,id,{maps,prompt},'fixture');
      const {diagnostics,...outcome}=result;
      return {result:outcome,clicks,value:read()};
    },{source,mode});
  };
  assert.deepEqual(await run('editable'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('normal'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('blocked'),{result:{state:'blocked'},clicks:0,value:''});
  assert.deepEqual(await run('draft'),{result:{state:'answered',answer:'Verified fixture response'},clicks:1,value:''});
  assert.deepEqual(await run('prior'),{result:{state:'send-unconfirmed'},clicks:1,value:''});

 const {createPublicationLease}=await import('data:text/javascript;base64,'+
   Buffer.from(await fs.readFile(dir+'/playground-lease.js')).toString('base64'));
 let socket={},foreground=false,blocked=false,dispatched=0,stopped=false,pending,validConnection=socket;
 let calls=[];
 const tick=()=>new Promise(resolve=>setTimeout(resolve,35));
 const owner={tabId:1,connection:socket};
 let lock=Promise.resolve();
 const poll=createPublicationLease({
   connected:()=>validConnection,
   check:async()=>blocked?{revoke:true,reason:'permission-revoked'}:{eligible:foreground,reason:'tab-inactive'},
   exchange:async(_owner,type,body)=>{
     calls.push([type,body]);
     if(type==='playground-pull')return pending?.()??{};
     return {};
   },
   dispatch:async()=>{
     dispatched++;return {state:'answered',answer:'fixture'};
   },
   trace:()=>{},
   lock:(_id,fn)=>{const scheduled=lock.then(fn);lock=scheduled.catch(()=>{});return scheduled;}
 });
 poll.arm(owner);
 await tick();
 assert.deepEqual(calls.map(x=>x[0]),['playground-standby']);
 poll.stop();
 await tick();
 foreground=true;
 pending=()=>({id:'a'.repeat(32),prompt:'fixture'});
 poll.arm(owner);
 await tick();
 assert.equal(dispatched,1);
 poll.stop();
 await tick();
 assert.equal(calls.at(-1)[0],'playground-unarm');
 let release;
 pending=()=>new Promise(resolve=>{release=resolve;});
 poll.arm(owner);
 await tick();
 assert.ok(release);
 poll.stop();
 release({id:'b'.repeat(32),prompt:'fixture'});
 await tick();
 assert.equal(dispatched,1);
 assert.deepEqual(calls.slice(-2).map(([type,body])=>[type,body?.state]),[
   ['playground-finish','stale'],['playground-unarm',undefined]
 ]);
 blocked=true;
 poll.arm(owner);
 await tick();
 assert.equal(calls.at(-1)[0],'playground-unarm');
 assert.equal(dispatched,1);
 const before=calls.length;
 validConnection={};
 poll.arm(owner);
 await tick();
 assert.equal(poll.checkCurrent(),null);
 assert.ok(calls.slice(before).every(([type])=>type!=='playground-pull'));
 console.log('PASS foreground actual Chromium with Studio absent: native textarea and contenteditable, modal and draft block, old reply rejected. Worker lease one claim, standby, revoke racing claim and socket replacement passed.');

 }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
