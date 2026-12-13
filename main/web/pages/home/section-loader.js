import {get} from "/shared/app/api.js";
import {loadStylesheet} from "/shared/app/stylesheet.js";

const sections = {
  Overview: () => import("/pages/overview/overview.js"),
  Websites: () => import("/pages/websites/websites.js"),
  Activity: () => import("/pages/activity/activity.js"),
  API: () => import("/pages/api/api.js"),
  Playground: () => import("/pages/playground/playground.js"),
};
const componentStyles = {
  Activity: ["/shared/components/option-picker/option-picker.css"],
  Playground: ["/shared/components/option-picker/option-picker.css"],
};
export const hasDeferredSection = name => Object.hasOwn(sections, name);

export async function prepareLocalSection(name, signal) {
  if (!hasDeferredSection(name)) return null;
  const slug = name.toLowerCase();
  const path = "/pages/" + slug;
  const styles = [path + "/" + slug + ".css", ...(componentStyles[name] ?? [])];
  const [response, module] = await Promise.all([
    get(path + "/view.html", {signal}),
    sections[name](),
    ...styles.map(loadStylesheet),
  ]);
  if (!response.ok || response.redirected) throw new Error("Section unavailable");
  const template = document.createElement("template");
  template.innerHTML = await response.text();
  return (panel,context) => {
    panel.replaceChildren(template.content.cloneNode(true));
    module.mount(panel,context);
  };
}
