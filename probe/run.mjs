// Scratch probe: does this browser reach a server on the local address over WebRTC, without a
// certificate or signaling, and pair with a code? node run.mjs <playwright browser|safari|ios:UDID>
import http from "node:http";import fs from "node:fs";import os from "node:os";import {spawn,execFileSync} from "node:child_process";
const which=process.argv[2],code="R3HNV6EC";
const ip=Object.values(os.networkInterfaces()).flat().find((a)=>a.family==="IPv4"&&!a.internal).address;
const srv=process.env.NO_SERVER?{kill(){}}:spawn(process.execPath,["server.mjs",ip,code],{stdio:"inherit"});
process.on("exit",()=>srv.kill());process.on("uncaughtException",(e)=>{console.log("FATAL",e.message);process.exit(1)});for(const s of ["SIGTERM","SIGINT"])process.on(s,()=>process.exit(1));
let done;const result=new Promise((r)=>{done=r});
http.createServer((q,r)=>{console.log("http",q.method,q.url);if(q.method==="POST"){let b="";q.on("data",(d)=>{b+=d});q.on("end",()=>{r.end();done(JSON.parse(b))});return}
  const f=q.url.startsWith("/app.js")?"web/app.js":"index.html";r.setHeader("content-type",f.endsWith("js")?"text/javascript":"text/html");r.end(fs.readFileSync(f))}).listen(4300);
await new Promise((r)=>setTimeout(r,2000));
const url=`http://localhost:4300/#ip=${ip}&code=${code}`;let stop=()=>{};
if(which==="safari"){spawn("safaridriver",["-p","4444"],{stdio:"inherit"});await new Promise((r)=>setTimeout(r,2000));
  const call=async(m,p,b)=>(await fetch("http://localhost:4444"+p,{method:m,headers:{"content-type":"application/json"},body:b&&JSON.stringify(b)})).json();
  const s=await call("POST","/session",{capabilities:{alwaysMatch:{browserName:"safari"}}});const id=s.value.sessionId;console.log(JSON.stringify(s.value).slice(0,300));
  await call("POST",`/session/${id}/url`,{url});stop=()=>call("DELETE",`/session/${id}`);
}else if(which.startsWith("ios:")){for(let n=1;;n++){try{execFileSync("xcrun",["simctl","openurl",which.slice(4),url],{stdio:"inherit"});break}catch(e){console.log("openurl failed, try",n);if(n===8)throw e;await new Promise((r)=>setTimeout(r,20000))}}}
else{const pw=await import("playwright");const b=await pw[which].launch({executablePath:process.env.BROWSER_PATH});console.log(which,b.version());const p=await b.newPage();p.on("console",(m)=>console.log("page:",m.text()));p.on("pageerror",(e)=>console.log("page error:",e.message));await p.goto(url);stop=()=>b.close();}
const r=await Promise.race([result,new Promise((r)=>setTimeout(()=>r({fatal:"no result in 6 minutes"}),360000))]);
console.log("RESULT",which,JSON.stringify(r,null,1));await stop();srv.kill();
process.exit(r.right?.reply&&r.again?.reply&&String(r.wrong).includes("WRONG CODE")?0:1);
