function updateWebsiteCount(row, counts) {
  const valid = Number.isSafeInteger(counts?.active) && Number.isSafeInteger(counts?.total)
    && counts.active >= 0 && counts.total >= counts.active;
  const value = valid ? `${counts.active} / ${counts.total}` : "—";
  const hint = valid ? `${counts.active} active out of ${counts.total} websites` : "Website tracking isn’t configured yet.";
  const trigger = row.querySelector(".device-website-trigger");
  const description = row.querySelector(".device-website-hint");
  trigger.toggleAttribute("data-unknown", !valid);
  if (trigger.textContent !== value) trigger.textContent = value;
  if (description.textContent !== hint) description.textContent = hint;
}

function bindWebsiteHint(row, deviceId) {
  const group = row.querySelector(".device-website-count");
  const trigger = group.querySelector("button");
  const description = group.querySelector(".device-website-hint");
  description.id = "device-website-hint-" + deviceId;
  trigger.setAttribute("aria-describedby", description.id);
  trigger.addEventListener("click", () => {
    const open = trigger.getAttribute("aria-expanded") !== "true";
    trigger.setAttribute("aria-expanded", String(open));
    group.toggleAttribute("data-dismissed", !open);
  });
  trigger.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    trigger.setAttribute("aria-expanded", "false");
    group.setAttribute("data-dismissed", "");
  });
  trigger.addEventListener("blur", () => {
    trigger.setAttribute("aria-expanded", "false");
    group.removeAttribute("data-dismissed");
  });
  group.addEventListener("pointerleave", () => {
    if (document.activeElement !== trigger) group.removeAttribute("data-dismissed");
  });
}

export function updateDeviceStatuses(list, devices){
  const current=new Map(devices.map(device=>[String(device.id),device]));
  for(const row of list.querySelectorAll("article.device-row")){
    const badge=row.querySelector(".device-status");
    const device=current.get(row.dataset.id);
    const connected=device?.online===true;
    const label=badge.querySelector(".device-status-label");
    const ping=badge.querySelector(".device-ping");
    badge.dataset.status=connected?"online":"offline";
    const status=connected?"Online":"Offline";
    if(label.textContent!==status)label.textContent=status;
    const sampled=connected && Number.isInteger(device.ping_ms) && device.ping_ms>=0 && Number.isFinite(device.ping_at);
    if(sampled){
      const value=device.ping_ms===0?"<1 ms":device.ping_ms+" ms";
      if(ping.textContent!==value)ping.textContent=value;
      ping.title="Last ping: "+new Date(device.ping_at*1000).toLocaleTimeString();
    }else{
      ping.textContent="";
      ping.removeAttribute("title");
    }
    ping.hidden=!sampled;
    updateWebsiteCount(row, device?.website_counts);
    const entry=row.querySelector('.device-model');
    const model=device?.published_model;
    const available=connected&&typeof model?.name==='string'&&typeof model.origin==='string';
    entry.hidden=!available;
    const value=available?model.name+' · '+model.origin:'';
    const display=entry.querySelector('bdi');
    if(display.textContent!==value)display.textContent=value;
  }
}

export function renderDeviceList(list,devices){
  list.querySelectorAll("article.device-row").forEach(row=>row.remove());
  for(const device of devices){
    const row=document.createElement("article");
    row.className="device-row"; row.tabIndex=0; row.dataset.id=device.id;
    row.setAttribute("role","button"); row.setAttribute("aria-expanded","false");
    row.innerHTML='<div class="device-heading"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 4h18v13H3z M8 21h8 M12 17v4" stroke="currentColor" stroke-width="1.5"/></svg><div class="device-info"><strong></strong></div><span class="device-status" data-status="offline"><span class="device-status-label">Offline</span><span class="device-ping" hidden></span></span></div><div class="device-details spoon-action-layout" data-stack-actions hidden><dl class="device-metadata"><div><dt>Device ID</dt><dd><bdi></bdi></dd></div><div class="device-website-count"><dt>Websites</dt><dd><button type="button" class="device-website-trigger" aria-label="Website count" aria-expanded="false">—</button><span class="device-website-hint" role="tooltip"></span></dd></div><div class="device-model" hidden><dt>Published model</dt><dd><bdi></bdi></dd></div></dl></div>';
    const name=row.querySelector("strong");
    name.textContent=device.name;
    name.title=device.name;
    row.setAttribute("aria-label",device.name);
    const status=row.querySelector(".device-status");
    status.id="device-status-"+device.id;
    row.setAttribute("aria-describedby",status.id);
    row.querySelector("dd bdi").textContent=device.id;
    bindWebsiteHint(row, device.id);
    const action=document.createElement("div");
    action.className="device-actions spoon-card-actions spoon-action-end";
    const download=document.createElement("spoon-button");
    download.setAttribute("variant","panel");
    download.setAttribute("href","/download/devices/"+device.id+"/extension.zip");
    download.setAttribute("download","");
    download.textContent="Download";
    download.className="device-download";
    const remove=document.createElement("spoon-button");
    remove.setAttribute("variant","panel");
    remove.className="device-delete";
    remove.textContent="Delete";
    action.append(download,remove);
    row.querySelector(".device-details").append(action);
    list.append(row);
    download.querySelector("a")?.setAttribute("aria-label","Download extension");
    remove.querySelector("button")?.setAttribute("aria-label","Delete device");
  }
  updateDeviceStatuses(list,devices);
}
