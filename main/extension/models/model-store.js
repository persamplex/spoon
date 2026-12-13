import {readLocal,updateLocal} from '../shared/studio-storage.js';

const key=origin=>'spoon.models:'+origin;

export function modelName(input) {
  if(typeof input!=='string' || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(input)) throw Error('Enter a model name.');
  const name=input.trim().replace(/\s+/gu,' ').normalize('NFC');
  if(!name || name.length>60) throw Error('Use a name of 60 characters or fewer.');
  return name;
}

export async function readModels(origin) {
  const name=key(origin);
  const items=await readLocal(name);
  return Array.isArray(items)?items:[];
}

export async function changeModels(origin,change) {
  const name=key(origin);
  return updateLocal(name,()=>readModels(origin),change);
}

export function publicModel({id,name,mode,recipe}) {
  const steps=recipe?.steps?.map(row=>row.kind==='click'?'Click · '+row.target.tag:row.kind==='open'?'Open picker':'Apply recorded choice')??[];
  return {id,name,mode,hasRecipe:Boolean(recipe),steps};
}
