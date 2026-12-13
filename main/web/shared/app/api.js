// Shared HTTP transport. Domain clients own endpoint semantics.
export function get(path,{signal}={}) {
  return fetch(path,{credentials:"same-origin",signal});
}
export function post(path,data) {
  return fetch(path,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
}
export function remove(path,{signal}={}) {
  return fetch(path,{method:"DELETE",credentials:"same-origin",signal});
}
export async function readJSON(response) {
  if(!response.ok || response.redirected)throw Error("API request failed: "+response.status);
  return response.json();
}
