import {get,readJSON} from "/shared/app/api.js";

export async function listTraces(signal) {
  const response = await readJSON(await get("/api/traces?limit=50", {signal}));
  if (!Array.isArray(response.traces)) throw new Error("Trace list unavailable");
  return response.traces;
}
export async function readTrace(id, signal) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid trace ID");
  const response = await readJSON(await get("/api/traces/" + id, {signal}));
  if (response.trace?.id !== id || !Array.isArray(response.trace.steps)) throw new Error("Trace unavailable");
  return response.trace;
}
