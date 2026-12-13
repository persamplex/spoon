import {readAppearance,renderAppearance} from "./appearance.js";

// This is a cosmetic first-paint preference, never authentication state.
const root=document.documentElement;
root.dataset.appearanceStarting="";
renderAppearance(root,readAppearance());
