const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const http=require("node:http");
const path=require("node:path");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const root=process.argv[2]||process.cwd();
const devices=["One","Two"].map((name,index)=>({id:String(index+1),name,online:true,
  playground_ready:true,published_model:{origin:"https://provider.test",name:"Chat"}}));
let submissions=[],state={},hold=false;
let server=http.createServer(async(req,res)=>{
  try{
    if(req.url==="/api/devices")return res.end(JSON.stringify({devices}));
    if(req.url==="/api/playground"&&req.method==="POST"){
      let body="";
      for await(const part of req)body+=part;
      const {prompt,...rest}=JSON.parse(body);
      submissions.push({prompt,...rest});
      if(prompt==="reject-409"){res.writeHead(409);return res.end(JSON.stringify({error:"Not queued"}));}
      const specific=["input-mismatch","send-disabled","draft-unsupported","draft-present","send-unconfirmed"].includes(prompt);
      const id=submissions.length.toString(16).padStart(32,"0");
      state[id]=hold?{state:"waiting"}:specific||prompt==="blocked"?{state:prompt,trace_id:id}:
        {state:"answered",answer:"<img src=x> answer "+submissions.length,trace_id:id};
      res.writeHead(201);return res.end(JSON.stringify({id}));
    }
    if(req.url.startsWith("/api/playground/"))return res.end(JSON.stringify(state[req.url.split("/").pop()]));
    if(req.url==="/"){
      const html=await fs.readFile(path.join(root,"main/web/pages/playground/view.html"),"utf8");
      res.setHeader("Content-Type","text/html");
      return res.end(html+`<script type="module">import {mount} from "/pages/playground/playground.js";
        const el=document.body,controller=new AbortController();mount(el,{signal:controller.signal});
        window.remount=()=>{ controller.abort(); const next=new AbortController(); mount(el,{signal:next.signal}); };
      </script>`);
    }
    const script=await fs.readFile(path.join(root,"main/web",req.url));
    res.setHeader("Content-Type","text/javascript");res.end(script);
  }catch{res.writeHead(404);res.end();}
});
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const browser=await chromium.launch({args:["--no-sandbox"]});
  try{
    const page=await browser.newPage();
    const browserErrors=[];
    page.on("pageerror",error=>browserErrors.push(error.message));
    const at="http://127.0.0.1:"+server.address().port;
    const prompt=page.locator("[name=prompt]"),model=page.locator("[name=model]");
    const rows=page.locator(".playground-message"),send=page.locator('button[type="submit"]');
    const reset=page.locator("[data-reset]");
    const choose=label=>model.selectOption({label});
    async function checkRows(count){await page.waitForFunction(count=>document.querySelectorAll(".playground-message").length===count,count);}
    async function submit(text){await prompt.fill(text);await send.click();}
    await page.goto(at);
    await choose("Chat · One");
    await submit("hello");
    await checkRows(2);
    assert.equal(await rows.nth(1).locator(".playground-message-body").textContent(),"<img src=x> answer 1");
    assert.equal(await rows.locator("img").count(),0);
    hold=true;
    await submit("follow up");
    await page.waitForFunction(()=>document.querySelector("[data-status]").textContent.includes("Waiting for the published"));
    assert.equal(await reset.isDisabled(),true);
    await page.reload();
    await page.waitForFunction(()=>document.querySelector("[data-status]").textContent.includes("Waiting for the published"));
    const id=(2).toString().padStart(32,"0");
    assert.equal(submissions.length,2);
    state[id]={state:"answered",answer:"fresh result",trace_id:id};
    await checkRows(4);
    assert.equal(await rows.nth(3).locator(".playground-message-body").textContent(),"fresh result");
    assert.equal(submissions[1].prompt,"follow up");
    hold=false;
    await choose("Chat · Two");
    await checkRows(0);
    await submit("other model");
    await checkRows(2);
    assert.equal(submissions[2].device,"2");
    await choose("Chat · One");
    await checkRows(4);
    await submit("blocked");
    await checkRows(6);
    assert.match(await rows.nth(5).textContent(),/could not complete the action/);
    await reset.click();
    await checkRows(0);
    await choose("Chat · Two");
    await checkRows(2);
    assert.equal(submissions.length,4);
    const cases={
      "input-mismatch":/did not keep the exact message.*Nothing was sent/,
      "send-disabled":/Send button stayed disabled.*Nothing was sent/,
      "draft-unsupported":/draft Spoon cannot safely replace.*Nothing was sent/,
      "draft-present":/already had a draft.*Nothing was sent/,
      "send-unconfirmed":/could not confirm delivery.*before sending again/,
      "reject-409":/not queued/
    };
    for(const [request,expected] of Object.entries(cases)){
      await submit(request);
      await page.waitForFunction(()=>document.querySelector(".playground-message:last-child")?.dataset.state);
      assert.match(await rows.last().textContent(),expected);
    }
    await page.reload();
    await choose("Chat · Two");
    await checkRows(14);
    assert.match(await rows.nth(3).textContent(),cases["input-mismatch"]);
    assert.equal(await page.locator("[data-trace]").isVisible(),false);
    const traces=await rows.locator(".playground-turn-trace code").allTextContents();
    assert.deepEqual(traces,[5,6,7,8,9].map(n=>n.toString(16).padStart(32,"0")));
    assert.equal(await rows.nth(3).locator("code").textContent(),"5".padStart(32,"0"));
    assert.equal(await rows.last().locator("code").count(),0);
    assert.equal(await page.locator("[data-trace] code").textContent(),"");
    assert.equal(submissions.length,10);
    assert.deepEqual(browserErrors,[]);
    const memoryChecks=await page.evaluate(async()=>{
      const {chatMemory,createChatMemory}=await import("/shared/app/playground-memory.js");
      sessionStorage.setItem("theme-test", "kept");
      chatMemory.clear();
      const test=createChatMemory(sessionStorage);
      for(let i=0;i<20;i++){
        test.begin("bounded","x".repeat(20000),Date.now()+1000);
        test.finish("answered","x".repeat(20000),"bad-trace");
      }
      const turns=test.read("bounded");
      test.begin("inflight","user",Date.now()+1000);
      const rejectedReset=!test.reset("bounded");
      test.clear();
      return {turns:turns.length,max:turns[0].answer.length,empty:test.read("bounded").length,
        stale:!!test.active(),badTrace:turns[0].trace, theme:sessionStorage.getItem("theme-test"),
        rejectedReset, persisted:sessionStorage.getItem("spoon-playground-chat-v1")};
    });
    assert.deepEqual(memoryChecks,{turns:12,max:12001,empty:0,stale:false,badTrace:"",
      theme:"kept",rejectedReset:true,persisted:null});
    console.log("PASS multi-turn, pending GET on reload/no retry, distinct devices, safe text, error and scoped Reset");
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>server.close());
