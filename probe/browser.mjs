import * as opaque from "@serenity-kit/opaque";import {FP,WHO,STRETCH,sealed} from "./common.mjs";
async function pair(ip,port,code){const t0=performance.now();await opaque.ready;
  const pc=new RTCPeerConnection();const dc=pc.createDataChannel("setup");dc.binaryType="arraybuffer";
  await pc.setLocalDescription(await pc.createOffer());
  const cp=/a=ice-pwd:(\S+)/.exec(pc.localDescription.sdp)[1];const u="ek1/"+cp;
  await pc.setRemoteDescription({type:"answer",sdp:["v=0","o=- 0 0 IN IP4 0.0.0.0","s=-","t=0 0","a=ice-lite","a=group:BUNDLE 0","m=application 9 UDP/DTLS/SCTP webrtc-datachannel","c=IN IP4 0.0.0.0","a=mid:0","a=setup:passive","a=ice-ufrag:"+u,"a=ice-pwd:"+u,"a=fingerprint:sha-256 "+FP,"a=sctp-port:5000","a=max-message-size:16384",`a=candidate:1 1 UDP 1 ${ip} ${port} typ host`,"a=end-of-candidates",""].join("\r\n")});
  await new Promise((r,j)=>{dc.onopen=r;setTimeout(()=>j(new Error("no answer: "+pc.connectionState)),15000)});
  const t1=performance.now();const next=()=>new Promise((r,j)=>{dc.onmessage=(e)=>r(e.data);dc.onclose=()=>j(new Error("the server closed"))});
  const c=opaque.client.startLogin({password:code});let n=next();dc.send(c.startLoginRequest);
  const f=opaque.client.finishLogin({clientLoginState:c.clientLoginState,loginResponse:await n,password:code,identifiers:WHO.identifiers,keyStretching:STRETCH});
  if(!f){pc.close();throw new Error("WRONG CODE OR NOT THE SERVER")}
  dc.send(f.finishLoginRequest);const ch=await sealed(f.sessionKey,"browser");n=next();dc.send(await ch.seal("owner password"));const reply=await ch.open(new Uint8Array(await n));
  const r={reply,connectMs:Math.round(t1-t0),pairMs:Math.round(performance.now()-t1)};pc.close();return r}
window.run=async(ip,code)=>{const out={ua:navigator.userAgent,secure:isSecureContext};
  for(const [k,c] of [["right",code],["wrong","AAAABBBB"],["again",code]])out[k]=await pair(ip,8443,c).catch((e)=>"ERR "+e.message);return out};
const h=new URLSearchParams(location.hash.slice(1));if(h.has("ip"))window.run(h.get("ip"),h.get("code")).catch((e)=>({fatal:String(e)})).then((r)=>{document.body.textContent=JSON.stringify(r,null,1);return fetch("/result",{method:"POST",body:JSON.stringify(r)})});
