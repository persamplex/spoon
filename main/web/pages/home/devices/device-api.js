import {get,post,remove,readJSON} from "/shared/app/api.js";
export async function listDevices(signal){return (await readJSON(await get("/api/devices",{signal}))).devices;}
export async function createDevice(name){
  const response=await post("/api/devices",{name});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||"Unable to create device.");
  return data;
}
export async function deleteDevice(id,signal){
  const response=await remove("/api/devices/"+encodeURIComponent(id),{signal});
  if(response.status===204&&!response.redirected)return;
  if(response.status===404)throw new Error("This device is no longer registered.");
  if(response.status===401||response.redirected)throw new Error("Sign in again before deleting a device.");
  throw new Error("Unable to confirm deletion. Refresh Devices before trying again.");
}
