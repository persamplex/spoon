const styles=new Map();

export function loadStylesheet(path) {
  if(!styles.has(path)) {
    const link=document.createElement("link");
    link.rel="stylesheet";
    link.href=path;
    const ready=new Promise((resolve,reject)=>{
      link.addEventListener("load",()=>resolve(),{once:true});
      link.addEventListener("error",()=>{
        styles.delete(path);
        link.remove();
        reject(new Error("Stylesheet unavailable"));
      },{once:true});
    });
    styles.set(path,ready);
    document.head.append(link);
  }
  return styles.get(path);
}
