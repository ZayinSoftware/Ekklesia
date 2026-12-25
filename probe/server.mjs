import nd from "node-datachannel";import * as opaque from "@serenity-kit/opaque";import {FP,WHO,STRETCH,sealed} from "./common.mjs";
const [ip,code]=[process.argv[2]==="container"?Object.values((await import("node:os")).networkInterfaces()).flat().find((a)=>a.family==="IPv4"&&!a.internal).address:process.argv[2],process.argv[3]],port=8443;let tries=5;await opaque.ready;
if(process.env.V)nd.initLogger("Verbose",(l,m)=>console.log("["+l+"]",m));
const record=(password)=>{const serverSetup=opaque.server.createSetup();const c=opaque.client.startRegistration({password});
  const r=opaque.server.createRegistrationResponse({serverSetup,userIdentifier:WHO.userIdentifier,registrationRequest:c.registrationRequest});
  return{serverSetup,registrationRecord:opaque.client.finishRegistration({clientRegistrationState:c.clientRegistrationState,registrationResponse:r.registrationResponse,password,identifiers:WHO.identifiers,keyStretching:STRETCH}).registrationRecord}};
const rec=record(code);const keep=new Set();const l=new nd.IceUdpMuxListener(port,ip);keep.add(l);const seen=new Set();
l.onUnhandledStunRequest((r)=>{try{const own=r.localUfrag,ru=r.ufrag;
  if(!/^ek1\/[A-Za-z0-9+/]{22,200}$/.test(own)||!/^[A-Za-z0-9+/]{4,256}$/.test(ru)||seen.has(own))return;seen.add(own);
  const pc=new nd.PeerConnection("s",{iceServers:[],bindAddress:ip,enableIceUdpMux:true,portRangeBegin:port,portRangeEnd:port,disableAutoNegotiation:true,disableFingerprintVerification:true,certificatePemFile:"transport.crt",keyPemFile:"transport.key",maxMessageSize:16384});
  keep.add(pc);pc.onStateChange((x)=>console.log("state",x));
  pc.onDataChannel((dc)=>{keep.add(dc);let state,ch,q=Promise.resolve();
    dc.onMessage((m)=>{q=q.then(async()=>{
      if(ch){const t=await ch.open(new Uint8Array(m));console.log("server got",t.length,"chars");dc.sendMessageBinary(await ch.seal("hello back, "+t.length));return}
      if(!state){if(tries<=0)return dc.close();tries--;const s=opaque.server.startLogin({...rec,...WHO,startLoginRequest:m});state=s.serverLoginState;dc.sendMessage(s.loginResponse);return}
      const {sessionKey}=opaque.server.finishLogin({serverLoginState:state,finishLoginRequest:m,identifiers:WHO.identifiers});tries++;ch=await sealed(sessionKey,"server");console.log("paired, tries left",tries);
    }).catch((e)=>{console.log("closed:",e.message);dc.close()})});
  });
  pc.setRemoteDescription(["v=0","o=- 0 0 IN IP4 0.0.0.0","s=-","t=0 0","a=group:BUNDLE 0","m=application 9 UDP/DTLS/SCTP webrtc-datachannel","c=IN IP4 0.0.0.0","a=mid:0","a=setup:active","a=ice-ufrag:"+ru,"a=ice-pwd:"+own.slice(4),"a=fingerprint:sha-256 "+Array(32).fill("00").join(":"),"a=sctp-port:5000","a=max-message-size:16384",""].join("\r\n"),"offer");
  pc.setLocalDescription("answer",{iceUfrag:own,icePwd:own});
}catch(e){console.log("refused",e.message)}});
console.log("listening",ip,port);
