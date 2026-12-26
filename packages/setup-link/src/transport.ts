/**
 * How a browser reaches a server that has no name and no certificate (ADR 0135 §4): a WebRTC data
 * channel straight to its address, on one UDP port, with no signalling and no third server. It
 * follows libp2p's WebRTC Direct. The browser makes up both sides' ICE credentials, and the server
 * reads the browser's from the first packet it sends.
 *
 * WebRTC encrypts with DTLS, and a browser only accepts the certificate it was told to expect. The
 * server's is one fixed certificate whose key is in this repository (`apps/setup/transport/`), so
 * **DTLS proves nothing here and hides nothing from an attacker in between**. It is not meant to: who
 * is at the other end, and the secrecy of everything said, come from the pairing code (`pairing.ts`,
 * `secure-channel.ts`), which run inside it.
 */
export const TRANSPORT_FINGERPRINT =
  "AE:70:15:2F:2C:73:70:37:F3:CB:3E:74:35:8A:48:2D:7B:29:6B:E9:B0:76:7E:E4:9E:0A:88:94:4C:70:C0:CB";

/** Starts every user fragment, so a server tells a setup page from anything else on its port. */
const UFRAG_PREFIX = "ekklesiasetup1/";

/** The largest message either side sends or takes. Every browser's WebRTC carries it in one piece. */
export const MAX_TRANSPORT_MESSAGE = 16_384;

/** The name of the one data channel. */
export const SETUP_CHANNEL = "setup";

/** The characters ICE allows in a user fragment and a password (RFC 8839 §5.4). */
const ICE_CHARACTERS = "[A-Za-z0-9+/]";

const sdp = (lines: readonly string[]): string => `${lines.join("\r\n")}\r\n`;

const SESSION = ["v=0", "o=- 0 0 IN IP4 0.0.0.0", "s=-", "t=0 0"] as const;
const MEDIA = [
  "a=group:BUNDLE 0",
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
  "c=IN IP4 0.0.0.0",
  "a=mid:0",
] as const;
const CHANNEL = ["a=sctp-port:5000", `a=max-message-size:${MAX_TRANSPORT_MESSAGE}`] as const;

/**
 * The answer a setup server would give to a browser's offer. Nothing is sent to get it: the browser
 * writes it itself, from the server's address and its own offer.
 */
export function serverAnswer(
  offer: string,
  server: { readonly address: string; readonly port: number },
): string {
  const password = /^a=ice-pwd:(\S+)\s*$/m.exec(offer)?.[1];
  if (password === undefined || !new RegExp(`^${ICE_CHARACTERS}{22,200}$`).test(password)) {
    throw new Error("This browser's offer has no usable ICE password.");
  }
  const credential = `${UFRAG_PREFIX}${password}`;
  return sdp([
    ...SESSION,
    "a=ice-lite",
    ...MEDIA,
    "a=setup:passive",
    `a=ice-ufrag:${credential}`,
    `a=ice-pwd:${credential}`,
    `a=fingerprint:sha-256 ${TRANSPORT_FINGERPRINT}`,
    ...CHANNEL,
    `a=candidate:1 1 UDP 1 ${server.address} ${server.port} typ host`,
    "a=end-of-candidates",
  ]);
}

/** What a server needs to answer the first packet of a browser it has not heard of. */
export interface BrowserOffer {
  /** The browser's side, as the offer it never sent. */
  readonly sdp: string;
  /** The server's own user fragment and password, which the browser chose. */
  readonly credential: string;
}

/**
 * Reads the two user fragments of a STUN binding request into the offer behind it, or `undefined`
 * when it does not come from a setup page. Both are untrusted: anyone on the network can send one.
 */
export function browserOffer(own: string, theirs: string): BrowserOffer | undefined {
  const password = own.startsWith(UFRAG_PREFIX) ? own.slice(UFRAG_PREFIX.length) : "";
  if (
    !new RegExp(`^${ICE_CHARACTERS}{22,200}$`).test(password) ||
    !new RegExp(`^${ICE_CHARACTERS}{4,64}$`).test(theirs)
  ) {
    return undefined;
  }
  return {
    credential: own,
    sdp: sdp([
      ...SESSION,
      ...MEDIA,
      "a=setup:active",
      `a=ice-ufrag:${theirs}`,
      `a=ice-pwd:${password}`,
      // The browser's certificate is a new one each time, and nobody told the server which. It is not
      // compared: the pairing code says who this is.
      `a=fingerprint:sha-256 ${Array<string>(32).fill("00").join(":")}`,
      ...CHANNEL,
    ]),
  };
}
