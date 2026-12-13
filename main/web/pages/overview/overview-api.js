import {get,readJSON} from "/shared/app/api.js";
import {listDevices} from "/pages/home/devices/device-api.js";

export const traceLimit = 20;

async function listRecentTraces(signal) {
  return (await readJSON(await get("/api/traces?limit=" + traceLimit, {signal}))).traces;
}

async function safeList(read, signal) {
  try {
    const data = await read(signal);
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

export function readOverview(signal) {
  return Promise.all([safeList(listDevices, signal), safeList(listRecentTraces, signal)]);
}
