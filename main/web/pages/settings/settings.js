import {createBreadcrumb} from "/shared/components/breadcrumb/breadcrumb.js";
import {createBrightnessSlider} from "/shared/components/brightness-slider/brightness-slider.js";
import {applyAppearance,defaults,palettes,readAppearance,renderAppearance} from "/shared/theme/appearance.js";

function paletteOption(id,{name,colors}) {
  const item=document.createElement("label");
  const input=document.createElement("input");
  input.type="radio";input.name="theme-palette";input.value=id;
  const title=document.createElement("span");
  title.className="theme-palette-name";
  title.textContent=name;
  const swatch=document.createElement("span");
  swatch.className="theme-swatches";
  swatch.setAttribute("aria-hidden","true");
  const step=100/colors.length;
  swatch.style.backgroundImage="linear-gradient(90deg,"+colors.map((color,i)=>color+" "+(i*step)+"% "+((i+1)*step)+"%").join(",")+")";
  item.append(input,title,swatch);
  return item;
}

export function mount(root) {
  const panel=root.querySelector("#settings-panel");
  createBreadcrumb(panel.querySelector(".spoon-section-heading"),"Theme");
  const editor=panel.querySelector(".theme-editor");
  const preview=editor.querySelector(".theme-preview");
  const paletteName=preview.querySelector("[data-preview-palette]");
  const brightness=editor.querySelector("[data-brightness]");
  let draft=readAppearance();

  editor.querySelector("[data-palette-options]").append(...Object.entries(palettes).map(([id,palette])=>paletteOption(id,palette)));
  function paint() {
    for(const item of editor.querySelectorAll('input[name="theme-palette"]'))item.checked=item.value===draft.palette;
    paletteName.textContent=palettes[draft.palette].name;
    renderAppearance(preview,draft,{isolated:true});
  }
  function mountBrightness() {
    brightness.replaceChildren(createBrightnessSlider({value:draft.brightness,onInput(value){
      draft.brightness=value;
      renderAppearance(preview,draft,{isolated:true});
    }}));
  }

  editor.addEventListener("change",event=>{
    const {name,value}=event.target;
    if(name!=="theme-palette"||!Object.hasOwn(palettes,value))return;
    draft.palette=value;
    paint();
  });
  editor.addEventListener("click",event=>{
    const action=event.target.closest("[data-theme-action]")?.dataset.themeAction;
    if(!action)return;
    if(action==="reset") {
      draft={...defaults};
      mountBrightness();
      paint();
    }
    const saved=applyAppearance(draft);
    const message=saved
      ?action==="reset"?"Ocean defaults restored.":"Saved in this browser."
      :"Applied for this visit only.";
    window.notify?.(message,saved?"success":"warning",2800);
  });
  mountBrightness();
  paint();
}
