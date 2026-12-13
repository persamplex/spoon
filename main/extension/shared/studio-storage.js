// Per-key transactions for Studio configuration, not session credentials.
export async function readLocal(key) {
  return (await chrome.storage.local.get(key))[key];
}

export function updateLocal(key,read,change) {
  return navigator.locks.request(key,async()=>{
    const value=await read();
    const result=change(value);
    await chrome.storage.local.set({[key]:value});
    return result;
  });
}
