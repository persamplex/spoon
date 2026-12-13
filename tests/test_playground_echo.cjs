const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const fs=require("node:fs/promises"),http=require("node:http"),assert=require("node:assert/strict");
(async()=>{
  const source=(await fs.readFile((process.argv[2]||"main/extension")+"/elements/element-page.js","utf8"))
    .replace("export function","function");
  const fixture=`<!doctype html><style>
      main {width:380px}
      dialog {position:fixed;left:540px;top:130px;margin:0}
      dialog::backdrop {background:rgba(0,0,0,.2)}
      dialog.opaque::backdrop {background:black}
    </style>
    <main>
      <section role="log" id="conversation">
        <article data-message-author-role="user" data-message-id="old-user">Old user message</article>
        <article data-message-author-role="assistant" data-message-id="old-reply">Old reply</article>
      </section>
      <form><textarea id="test-input"></textarea><button id="test-send" disabled>Send</button></form>
    </main>`;
  const server=http.createServer((_,res)=>{
    res.setHeader("Content-Type","text/html");
    res.end(fixture);
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  let browser;
  try {
    browser=await chromium.launch({channel:"chromium",headless:true,args:["--no-sandbox"]});
    const context=await browser.newContext(),page=await context.newPage();
    const origin="http://127.0.0.1:"+server.address().port;
    const ecoOrigin="https://ecogpt.com";
    await context.route(ecoOrigin+"/**",route=>route.fulfill({contentType:"text/html",body:fixture}));
    async function run(mode){
      await page.goto(mode.startsWith("ecogpt-")?ecoOrigin:origin);
      return page.evaluate(async({source,mode})=>{
        const exec=eval("("+source+")"), eco=mode.startsWith("ecogpt-");
        const prompt=mode==="edge-modal"?"\nسلام":mode==="ecogpt-multiline"?"سلام\n\nدوباره":"سلام";
        const box=document.querySelector("textarea"),button=document.querySelector("button");
        const old=document.querySelector("[data-message-id=old-user]"),thread=document.querySelector("#conversation");
        let clicks=0,reply,dialog,deadline=false,hiddenReads=0;
        if(mode==="historic-clone")old.textContent=prompt;
        if(mode.startsWith("first-")){
          thread.replaceChildren();
          if(mode==="first-unscoped")thread.removeAttribute("role");
        }
        if(mode==="echo-scrolled")thread.style.cssText="height:75px;overflow:auto;";
        const now=performance.now.bind(performance);
        performance.now=()=>now()+(deadline?39000:0);
        const author=(role,id,text)=>{
          const row=document.createElement("article");
          row.setAttribute(role==="user"&&["one-line-modal","one-line-fast"].includes(mode)?"data-message-role":"data-message-author-role",role);
          row.dataset.messageId=id;
          for(const line of text.split("\n")){
            const p=document.createElement("p");
            if(line)p.textContent=line;
            else p.append(document.createElement("br"));
            row.append(p);
          }
          return row;
        };
        function ecoEcho(row,sent){
          row.setAttribute("data-role","user");
          row.dataset.testid="message-user";
          row.removeAttribute("data-message-author-role");
          const body=document.createElement("div"),fold=document.createElement("div");
          body.dataset.part="text";
          fold.dataset.fold=mode==="ecogpt-folded"?"folded":"fits";
          function forbidRead(node){
            const value=node.nodeValue;
            Object.defineProperty(node,"nodeValue",{get:()=>{hiddenReads++;return value;}});
          }
          if(mode==="ecogpt-folded")fold.append(sent);
          else if(mode==="ecogpt-multiline"){
            for(const [index,text] of sent.split("\n").entries()){
              const line=document.createElement("div");
              line.className="user-message-line";
              line.style.minHeight="1em";
              if(text)line.append(text);
              else line.append(document.createElement("br"));
              if(index<sent.split("\n").length-1){
                const separator=document.createElement("span");
                separator.hidden=true;
                separator.append("\n");
                forbidRead(separator.firstChild);
                line.append(separator);
              }
              fold.append(line);
            }
          }else fold.append(mode==="ecogpt-mismatch"?"Different text":sent);
          if(mode==="ecogpt-folded")forbidRead(fold.firstChild);
          const actions=document.createElement("div"),copy=document.createElement("button");
          copy.textContent="Copy";
          actions.append(copy);
          body.append(fold);
          row.replaceChildren(body,actions);
          if(mode==="ecogpt-ambiguous")row.append(body.cloneNode(true));
        }
        box.addEventListener("input",()=>button.disabled=!box.value);
        box.closest("form").addEventListener("submit",event=>{
          event.preventDefault();
          clicks++;
          const sent=box.value;
          box.value="";
          button.disabled=true;
          if(mode.includes("modal")||mode==="opaque-close"||mode==="opaque-deny"){
            dialog=document.createElement("dialog");
            dialog.textContent="A blocking prompt";
            if(mode.startsWith("opaque"))dialog.className="opaque";
            document.body.append(dialog);
            dialog.showModal();
            if(mode==="opaque-close")setTimeout(()=>dialog.close(),600); // fixture's user, not Spoon
          }
          setTimeout(()=>{
            if(mode==="historic-clone"){
              const clone=old.cloneNode(true);
              old.remove();thread.append(clone);
            }else if(mode!=="missing-marker"){
              const row=author("user","fresh-user",sent);
              if(eco)ecoEcho(row,sent);
              if(mode==="ecogpt-pending")row.dataset.pendingMessage="";
              if(mode==="opaque-deny"){
                const text=row.querySelector("p").firstChild;
                const actual=text.nodeValue;
                Object.defineProperty(text,"nodeValue",{get:()=>{hiddenReads++;return actual;}});
              }
              thread.append(row);
              if(mode==="echo-scrolled"){row.style.height="70px";thread.scrollTop=thread.scrollHeight;}
                if(mode==="rerender")setTimeout(()=>row.replaceWith(row.cloneNode(true)),600);
              if(mode.startsWith("ecogpt-rekey")){
                setTimeout(()=>row.dataset.messageId=mode==="ecogpt-rekey-historical"?"old-user":"confirmed-user",500);
              }
              if(mode==="ecogpt-pending"){
                setTimeout(()=>{
                  const confirmed=row.cloneNode(true);
                  delete confirmed.dataset.pendingMessage;
                  confirmed.dataset.messageId="confirmed-user";
                  row.replaceWith(confirmed);
                },500);
              }
            }else{
              const row=document.createElement("p");
              row.textContent=sent;
              thread.append(row);
            }
          },100);
          setTimeout(()=>{
            reply=author("assistant","fresh-reply","Fresh reply");
            if(mode==="protected-reply"){
              thread.dataset.accessBlocked="true";
              Object.defineProperty(reply,"innerText",{get:()=>{hiddenReads++;return "must not read";}});
              thread.append(reply);
            }else thread.append(reply);
            if(mode==="echo-scrolled"){reply.style.height="75px";thread.scrollTop=thread.scrollHeight;}
          },mode==="rerender"||mode.startsWith("ecogpt-rekey")||mode==="ecogpt-pending"?1100:mode==="echo-scrolled"?750:350);
          if(["historic-clone","missing-marker","opaque-deny","first-unscoped","protected-reply","ecogpt-folded","ecogpt-mismatch","ecogpt-ambiguous","ecogpt-rekey-historical"].includes(mode))
            setTimeout(()=>deadline=true,1000);
        });
        const digest=async value=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(location.origin+"\0"+value)))]
          .map(n=>n.toString(16).padStart(2,"0")).join("");
        const maps={input:{tag:"textarea",attr:"id",hash:await digest("test-input")},
          send:{tag:"button",attr:"id",hash:await digest("test-send")},
          answer:{tag:"article",attr:"data-message-author-role",hash:await digest("assistant")}};
        await exec(location.origin,"playground-target",null,"local",null,null);
        const result=await exec(location.origin,"playground-send",null,"local",{maps,prompt},null);
        const last=result.diagnostics?.steps.at(-1);
        return {state:result.state,answer:result.answer,clicks,hiddenReads,reason:last?.echoReason,
          stats:last?["echoRows","echoEligible","echoPublic","echoExact"].map(key=>last[key]):null,
          modalOpen:dialog?.open??false};
      },{source,mode});
    }
    for(const mode of ["ecogpt-rekeyed","ecogpt-pending","ecogpt-fast","ecogpt-modal","ecogpt-multiline","one-line-fast","one-line-modal",
      "edge-modal","opaque-close","rerender","echo-scrolled","first-scope"]){
      const result=await run(mode);
      assert.equal(result.state,"answered",JSON.stringify({mode,result}));
      assert.equal(result.answer,"Fresh reply");
      assert.equal(result.clicks,1);
      assert.equal(result.hiddenReads,0);
      if(mode.includes("modal"))assert.equal(result.modalOpen,true);
    }
    for(const [mode,reason] of [["historic-clone","echo-not-fresh"],["missing-marker","echo-not-fresh"],["opaque-deny","echo-not-public"],["first-unscoped","echo-not-fresh"],["ecogpt-folded","echo-not-public"],["ecogpt-mismatch","echo-text-mismatch"],["ecogpt-ambiguous","echo-not-public"]]){
      const result=await run(mode);
      assert.equal(result.state,"send-unconfirmed",JSON.stringify({mode,result}));
      assert.equal(result.clicks,1);
      assert.equal(result.reason,reason);
      assert.equal(result.hiddenReads,0);
      if(mode==="opaque-deny")assert.equal(result.modalOpen,true);
    }
    const reusedId=await run("ecogpt-rekey-historical");
    assert.equal(reusedId.state,"sent-no-reply");
    assert.equal(reusedId.clicks,1);
    const restricted=await run("protected-reply");
    assert.equal(restricted.state,"sent-but-reply-unavailable");
    assert.equal(restricted.clicks,1);
    assert.equal(restricted.hiddenReads,0);
    console.log("PASS EcoGPT text bubbles, exact fresh modal echo, same-ID re-render, and rejection of stale, hidden or ambiguous messages.");
  }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
