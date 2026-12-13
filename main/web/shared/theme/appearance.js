export const palettes=Object.freeze({
  ocean:{name:"Ocean",colors:["#04111e","#166d9b","#39a9a0","#a4ecff"]},
  dusk:{name:"Dusk",colors:["#160f20","#5f426e","#aa5d83","#f5bff8"]},
  evergreen:{name:"Evergreen",colors:["#0b1814","#286653","#67845a","#b9edc9"]},
  graphite:{name:"Graphite",colors:["#12171e","#485969","#647589","#d7e5f4"]}
});
export const defaults=Object.freeze({palette:"ocean",brightness:50});
const key="spoon.appearance.v1";
let current;
const tokens=["--appearance-bg","--glow","--glow2","--accent"];

function normalize(value) {
  return {
    palette:Object.hasOwn(palettes,value?.palette)?value.palette:defaults.palette,
    brightness:Number.isFinite(value?.brightness)?Math.max(0,Math.min(100,Math.round(value.brightness))):defaults.brightness
  };
}
export function readAppearance() {
  if(current)return {...current};
  try { current=normalize(JSON.parse(localStorage.getItem(key))); }
  catch { current={...defaults}; }
  return {...current};
}
export function renderAppearance(target,value,{isolated=false}={}) {
  const {palette,brightness}=normalize(value);
  palettes[palette].colors.forEach((color,index)=>{
    if(palette===defaults.palette&&!isolated)target.style.removeProperty(tokens[index]);
    else target.style.setProperty(tokens[index],color);
  });
  const shift=brightness-defaults.brightness;
  if(shift===0&&!isolated) {
    target.style.removeProperty("--appearance-shade");
    target.style.removeProperty("--appearance-mix");
  } else {
    target.style.setProperty("--appearance-shade",shift>0?"white":"black");
    target.style.setProperty("--appearance-mix",Math.abs(shift)*(shift>0?.2:.8)+"%");
  }
}
export function applyAppearance(value) {
  const next=current=normalize(value);
  renderAppearance(document.documentElement,next);
  try { localStorage.setItem(key,JSON.stringify(next)); return true; }
  catch { return false; }
}
