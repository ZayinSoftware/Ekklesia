import fs from "node:fs";
const d=JSON.parse(fs.readFileSync(0)).devices,v=(k)=>k.match(/iOS-(\d+)-(\d+)/)?.slice(1).map(Number);
const l=Object.entries(d).filter(([k,x])=>v(k)&&x.some((y)=>y.name.startsWith("iPhone"))).sort(([a],[b])=>v(a)[0]-v(b)[0]||v(a)[1]-v(b)[1]);
for(const [k,x] of new Set([l[0],l.at(-1)]))console.log(x.find((y)=>y.name.startsWith("iPhone")).udid,k);
