import {get,post,readJSON} from "./api.js";
export async function session() {
  return (await readJSON(await get("/api/session"))).authenticated;
}
export function login(password) {return post("/api/login",{password});}
export function logout() {return post("/api/logout",{});}
