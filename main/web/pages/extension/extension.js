import {get,readJSON} from "/shared/app/api.js";
export async function mount(root) {
  const label=root.querySelector("#extension-version");
  try {
    label.textContent=(await readJSON(await get("/api/extension"))).version;
  } catch {label.textContent="Unavailable";}
}
