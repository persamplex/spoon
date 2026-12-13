import {readOverview} from "./overview-api.js";
import {untilUnmount} from "/shared/app/mount-lifetime.js";

const make = (tag,text,className) => {
  const item = document.createElement(tag);
  if(text !== undefined) item.textContent = text;
  if(className) item.className = className;
  return item;
};
const online = device => device.online === true;
const hasPing = device => online(device) && Number.isInteger(device.ping_ms) && device.ping_ms >= 0
  && Number.isFinite(device.ping_at) && Number.isFinite(new Date(device.ping_at * 1000).getTime());
const formatMs = n => new Intl.NumberFormat("en",{maximumFractionDigits:1}).format(n) + " ms";
const outcome = trace => {
  const status = trace.status;
  if(!Number.isInteger(status)) return "pending";
  if(status >= 400 && status < 600) return "error";
  if(status >= 200 && status < 400) return "ok";
  return "pending";
};
const legends = {ok:"Completed",error:"Failed",pending:"Other / pending"};

function section(title,chart) {
  const host = make("section",undefined,"overview-surface spoon-card-stack overview-" + chart);
  host.append(make("h3",title));
  return host;
}

function noData(host,items,unavailable,empty) {
  if(items?.length) return false;
  host.append(make("p",items ? empty : unavailable,"overview-message"));
  return true;
}

function keys(host,series) {
  const list = make("dl",undefined,"overview-keys");
  for(const [kind,label,value] of series) {
    const item = make("div");
    item.dataset.kind = kind;
    item.append(make("dt",label),make("dd",value));
    list.append(item);
  }
  host.append(list);
}

function presence(devices) {
  const host = section("Device availability","presence");
  if(noData(host,devices,"Devices unavailable.","No registered devices.")) return host;
  const connected = devices.filter(online).length;
  const bar = make("div",undefined,"overview-mix");
  bar.setAttribute("aria-hidden","true");
  bar.style.setProperty("--online-share",100 * connected / devices.length + "%");
  host.append(bar);
  keys(host,[["ok","Online",connected],["muted","Offline",devices.length - connected]]);
  return host;
}

function ping(devices) {
  const host = section("Device comparison","devices");
  if(noData(host,devices,"Devices unavailable.","No registered devices.")) return host;
  const heading = make("div",undefined,"overview-comparison-heading spoon-action-layout");
  heading.append(host.firstElementChild,make("span","Last ping","overview-note spoon-action-end"));
  host.append(heading);
  const max = devices.reduce((largest,device) => hasPing(device) ? Math.max(device.ping_ms,largest) : largest, 1);
  const list = make("ul",undefined,"overview-comparison");
  list.setAttribute("aria-label","Devices by connection and last measured ping");
  for(const device of devices) {
    const row = make("li",undefined,"overview-probe spoon-action-layout");
    row.dataset.kind = online(device) ? "ok" : "muted";
    const name = make("span",device.name || "Unnamed device","overview-probe-name");
    if(online(device))name.prepend(make("span","Online: ","overview-sr"));
    const measured = hasPing(device);
    const value = make("span",measured ? (device.ping_ms === 0 ? "<1 ms" : formatMs(device.ping_ms)) : (online(device) ? "No ping yet" : "Offline"),"overview-value spoon-action-end");
    if(measured) value.title = "Measured " + new Date(device.ping_at * 1000).toLocaleString("en");
    else value.title = online(device) ? "No ping sample" : "Offline";
    const bar = make("span",undefined,"overview-latency");
    bar.setAttribute("aria-hidden","true");
    bar.style.setProperty("--ping-share",measured ? 100 * device.ping_ms / max + "%" : "0%");
    bar.hidden = !measured;
    row.append(name,value,bar);
    list.append(row);
  }
  const legend = make("div",undefined,"overview-comparison-legend overview-note");
  legend.setAttribute("aria-label","Connection key");
  legend.append(make("span","Online"),make("span","Offline"));
  host.append(list,legend);
  return host;
}

function outcomes(traces) {
  const host = section("Request outcomes","outcomes");
  if(noData(host,traces,"Requests unavailable.","No recorded requests.")) return host;
  const counts = {ok:0,error:0,pending:0};
  for(const trace of traces) counts[outcome(trace)]++;
  const ring = make("div",undefined,"overview-ring");
  ring.setAttribute("aria-hidden","true");
  ring.style.setProperty("--completed",counts.ok / traces.length * 100 + "%");
  ring.style.setProperty("--finished",(counts.ok + counts.error) / traces.length * 100 + "%");
  const center = make("div",undefined,"overview-ring-center");
  center.append(make("strong",traces.length),make("small","traces"));
  ring.append(center);
  host.append(ring);
  keys(host,Object.entries(legends).map(([kind,label]) => [kind,label,counts[kind]]));
  return host;
}

function displayDevices(devices) {
  return devices.map(({name,online,ping_ms,ping_at})=>({name,online,ping_ms,ping_at}));
}

export function mount(root,context={}) {
  const view = root.querySelector(".spoon-overview");
  if(!view) return;
  const signal=untilUnmount(view,context.signal);
  const grid = view.querySelector("[data-overview-grid]");
  let loading=context.loading;
  let snapshot=context.cached;
  let timer;

  function paint({devices,traces}) {
    grid.replaceChildren(ping(devices),presence(devices),outcomes(traces));
    grid.removeAttribute("aria-busy");
    loading?.finish();
    loading=null;
  }

  async function refresh() {
    if(signal.aborted)return;
    const [devices,traces]=await readOverview(signal);
    if(loading)await loading.wait();
    if(signal.aborted)return;
    // A failed endpoint must not replace its last successful display data.
    const next={
      devices:devices===null?snapshot?.devices??null:displayDevices(devices),
      traces:traces===null?snapshot?.traces??null:traces.map(({status})=>({status}))
    };
    if(!snapshot||JSON.stringify(next)!==JSON.stringify(snapshot))paint(next);
    if(devices!==null||traces!==null) {
      snapshot=next;
      context.remember?.(next);
    }
    timer=setTimeout(refresh,5000);
  }

  if(snapshot)paint(snapshot);
  signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  void Promise.resolve(context.whenEntered).then(refresh);
}
