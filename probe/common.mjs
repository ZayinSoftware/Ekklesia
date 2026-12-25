import {FP} from "./fp.mjs";export {FP};
export const WHO={userIdentifier:"setup",identifiers:{client:"ekklesia-setup-browser",server:"ekklesia-setup-server"}};
export const STRETCH="memory-constrained";
const utf=(s)=>new TextEncoder().encode(s);
const b64=(s)=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")),(c)=>c.charCodeAt(0));
export async function sealed(sessionKey,side){
  const root=await crypto.subtle.importKey("raw",b64(sessionKey),"HKDF",false,["deriveKey"]);
  const key=(l,u)=>crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:new Uint8Array(),info:utf("ekklesia-setup "+l)},root,{name:"AES-GCM",length:256},false,[u]);
  const [tx,rx]=side==="browser"?[await key("to-server","encrypt"),await key("to-browser","decrypt")]:[await key("to-browser","encrypt"),await key("to-server","decrypt")];
  let i=0n,o=0n;const iv=(n)=>{const b=new Uint8Array(12);new DataView(b.buffer).setBigUint64(4,n);return b};
  return{seal:async(s)=>new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:iv(o++)},tx,utf(s))),open:async(b)=>new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:iv(i++)},rx,b))};
}
