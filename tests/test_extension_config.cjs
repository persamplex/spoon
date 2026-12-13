const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const root = path.join(__dirname, "../main/extension");

const device = { id: 1, name: "Fixture", secret: "fixture", wss_url: "wss://example.invalid/ws/devices" };

function fixture(fetch, popupState=false) {
  const events = {};
  const frame = [];
  const name = { textContent: "Checking…" };
  const badge = {dataset:{state:"checking"}};
  const sockets = [];
  const context = vm.createContext({
    fetch,
    chrome: { runtime: {
      id: "fixture-extension",
      sendMessage: async () => ({connected:popupState}),
      onMessage: { addListener: fn => { events.message=fn; } },
      getURL: name => "chrome-extension://fixture/" + name,
      onStartup: { addListener: fn => { events.startup = fn; } },
      onInstalled: { addListener: fn => { events.installed = fn; } }
    }},
    document: { querySelector: selector => selector===".connection-badge" ? badge : name },
    WebSocket: class {
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      constructor(url) { this.url = url; this.readyState = 0; sockets.push(this); }
      send(value) { frame.push(JSON.parse(value)); }
    },
    setTimeout: () => 1,
    setInterval: () => 2,
    clearTimeout() {},
    clearInterval() {},
    importScripts: run
  });
  function run(file) {
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
  }
  return { context, events, frame, name, sockets, run };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("popup displays status only; background retains authenticated socket behavior", async () => {
  const getDevice = async url => {
    assert.equal(url, "chrome-extension://fixture/device-config.json");
    return { ok: true, json: async () => device };
  };
  const popup = fixture(getDevice,true);
  const html = fs.readFileSync(path.join(root, "popup.html"), "utf8");
  const scripts = Array.from(html.matchAll(/<script src="([^"]+)"><\/script>/g), m => m[1]);
  scripts.forEach(popup.run);
  await flush();
  assert.equal(popup.name.textContent, "Connected");

  const worker = fixture(getDevice);
  worker.run("connection.js");
  worker.events.startup();
  worker.events.installed();
  await flush();
  assert.equal(worker.sockets.length, 1);
  assert.equal(worker.sockets[0].url, device.wss_url);
  worker.sockets[0].onopen();
  assert.deepEqual(worker.frame[0], { type: "auth", id: 1, secret: "fixture" });
  worker.sockets[0].readyState=1;
  let connected;
  const status=()=>worker.events.message({type:"connection-status"},{id:"fixture-extension"},value=>{connected=value.connected;});
  status();
  assert.equal(connected,false);
  worker.sockets[0].onmessage({data:'{"type":"ready"}'});
  status();
  assert.equal(connected,true);
  worker.sockets[0].onclose();
  status();
  assert.equal(connected,false);
});

test("missing and malformed bundles are safely ignored in both contexts", async () => {
  for (const fetch of [
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw Error("invalid JSON"); } }),
    async () => { throw Error("unavailable"); },
  ]) {
    const popup = fixture(fetch);
    popup.run("popup.js");
    const worker = fixture(fetch);
    worker.run("connection.js");
    await flush();
    assert.equal(popup.name.textContent, "Offline");
    assert.equal(worker.sockets.length, 0);
  }
});

test("model publication is authenticated, bounded, and acknowledged by matching request",async()=>{
  const worker=fixture(async()=>({ok:true,json:async()=>device}));
  worker.context.TextEncoder=TextEncoder;
  worker.context.crypto={randomUUID:()=> '3ddb35bd-d15c-41d9-bddb-ada1ee8c7378'};
  worker.run("connection.js");
  await flush();
  const socket=worker.sockets[0];
  const publish=worker.context.spoonPublishModel;
  await assert.rejects(publish("https://fixture.test","Test model"),/Connect/);
  socket.readyState=1;
  socket.onmessage({data:'{"type":"ready"}'});
  await assert.rejects(publish("https://fixture.test","x".repeat(512)),/too long/);
  const pending=publish("https://fixture.test","Test model");
  const frame=worker.frame.at(-1);
  assert.deepEqual(frame,{type:"publish-model",request:"3ddb35bd-d15c-41d9-bddb-ada1ee8c7378",
    origin:"https://fixture.test",name:"Test model"});
  socket.onmessage({data:'{"type":"model-published","request":"old-ack"}'});
  await assert.rejects(publish("https://fixture.test","Other model"),/already/);
  socket.onmessage({data:JSON.stringify({type:"model-published",request:frame.request})});
  await pending;
});
