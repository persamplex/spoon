const name = 'spoon-session-vault';
const dataStore = 'vault';

function openDatabase() {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open(name,1);
    request.onupgradeneeded = () => request.result.createObjectStore(dataStore);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function operation(mode,fn) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve,reject) => {
      const transaction = db.transaction(dataStore,mode,mode==='readwrite' ? {durability:'strict'} : undefined);
      const request = fn(transaction.objectStore(dataStore));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

const read = id => operation('readonly',store=>store.get(id));
const save = (id,value) => operation('readwrite',store=>store.put(value,id));
const cryptoOptions = (iv,origin) => ({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(origin)});
const vaultScope = origin => new URL(origin).hostname;

async function keyForVault() {
  return await navigator.locks.request(name+':key',async()=>{
    const stored = await read('key');
    if(stored) return stored;
    const key = await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    await save('key',key);
    return key;
  });
}

export async function readVault(origin) {
  const scope = vaultScope(origin);
  const stored = await read('site:'+scope);
  if(!stored) return null;
  const key = await keyForVault();
  const data = await crypto.subtle.decrypt(cryptoOptions(stored.iv,scope),key,stored.data);
  return JSON.parse(new TextDecoder().decode(data));
}

export async function saveVault(origin,value) {
  const scope = vaultScope(origin);
  const key = await keyForVault();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(cryptoOptions(iv,scope),key,new TextEncoder().encode(JSON.stringify(value)));
  await save('site:'+scope,{iv,data});
}
