import { X509Certificate } from "node:crypto";
import { accessSync, constants, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  browserOffer,
  MAX_TRANSPORT_MESSAGE,
  SETUP_CHANNEL,
  TRANSPORT_FINGERPRINT,
} from "@ekklesia/setup-link";
import {
  type DataChannel,
  IceUdpMuxListener,
  type IceUdpMuxRequest,
  PeerConnection,
} from "node-datachannel";
import type { SetupDoor } from "./door.js";
import type { PairingDesk } from "./pairing-desk.js";
import { Visit } from "./visit.js";

/** The most connections that have not paired yet, in all and from one address. */
export const MAX_WAITING = 8;
export const MAX_WAITING_PER_HOST = 3;
/** How long the end of a connection is remembered, so its last packets don't open it again. */
const REMEMBER_MS = 60_000;
const MAX_REMEMBERED = 1024;

/**
 * Every listener, for as long as this process runs, and none is ever stopped. In node-datachannel
 * 0.33.7 a packet that arrives while a connection outlives its stopped listener is handed to memory the
 * library has freed, which ends the process. A closed listener answers nothing, and the port is free
 * when the process ends, which it does right after closing.
 */
const listeners = new Set<IceUdpMuxListener>();

/** The fixed transport certificate and its key. They are published, and prove nothing (`transport.ts`). */
const transportFile = (name: string): string =>
  fileURLToPath(new URL(`../transport/${name}`, import.meta.url));

/**
 * Checked before listening: the library reads both files only when a browser arrives, and a connection
 * that can't be opened looks to that browser as if there were no server.
 */
function checkTransport(): void {
  const certificate = new X509Certificate(readFileSync(transportFile("transport.crt")));
  accessSync(transportFile("transport.key"), constants.R_OK);
  if (certificate.fingerprint256 !== TRANSPORT_FINGERPRINT) {
    throw new Error("The transport certificate is not the one the setup page expects.");
  }
}

export interface SetupListenerOptions {
  readonly desk: PairingDesk;
  readonly door: SetupDoor;
  readonly page: string;
  /** The one address to listen on. */
  readonly address: string;
  readonly port: number;
  /** Called each time a browser has paired, or come back. */
  readonly paired?: () => void;
}

export interface SetupListener {
  readonly port: number;
  /** Ends every connection, and answers nothing from then on. */
  close(): void;
}

interface Connection {
  readonly host: string;
  readonly peer: PeerConnection;
  visit?: Visit;
}

/**
 * Listens on one UDP port for setup pages. Nothing is answered but a STUN request with a setup page's
 * credentials, and each of those opens one connection that has 15 seconds to pair.
 *
 * Every native object is referenced from here until it has ended: the library's are freed when nothing
 * in JavaScript refers to them, and their connections with them.
 */
export function listenForSetup(options: SetupListenerOptions): SetupListener {
  checkTransport();
  const { address, port } = options;
  const connections = new Map<string, Connection>();
  const ended = new Map<string, number>();
  const channels = new Map<string, DataChannel>();
  let current: Visit | undefined;
  let closed = false;

  function forget(credential: string): void {
    const connection = connections.get(credential);
    if (!connection) {
      return;
    }
    connections.delete(credential);
    ended.set(credential, performance.now());
    connection.visit?.close();
    // Not from inside one of the library's own callbacks.
    setImmediate(() => {
      try {
        channels.get(credential)?.close();
        connection.peer.close();
      } finally {
        channels.delete(credential);
      }
    });
  }

  function mayOpen(credential: string, host: string): boolean {
    const now = performance.now();
    for (const [old, at] of ended) {
      if (now - at > REMEMBER_MS || ended.size > MAX_REMEMBERED) {
        ended.delete(old);
      }
    }
    if (closed || connections.has(credential) || ended.has(credential)) {
      return false;
    }
    const waiting = [...connections.values()].filter(({ visit }) => !visit?.paired);
    return (
      waiting.length < MAX_WAITING &&
      waiting.filter((connection) => connection.host === host).length < MAX_WAITING_PER_HOST
    );
  }

  function open(request: IceUdpMuxRequest): void {
    const offer = browserOffer(request.localUfrag, request.ufrag);
    if (!offer || !mayOpen(offer.credential, request.host)) {
      return;
    }
    const { credential } = offer;
    const peer = new PeerConnection("setup", {
      bindAddress: address,
      certificatePemFile: transportFile("transport.crt"),
      disableAutoNegotiation: true,
      disableFingerprintVerification: true,
      enableIceUdpMux: true,
      iceServers: [],
      keyPemFile: transportFile("transport.key"),
      maxMessageSize: MAX_TRANSPORT_MESSAGE,
      portRangeBegin: port,
      portRangeEnd: port,
    });
    const connection: Connection = { host: request.host, peer };
    connections.set(credential, connection);
    // One deadline from the first packet, whether or not a channel ever opens; `Visit` has its own.
    const unopened = setTimeout(() => {
      if (!connection.visit) {
        forget(credential);
      }
    }, 15_000);
    peer.onStateChange((state) => {
      if (state === "closed" || state === "failed") {
        clearTimeout(unopened);
        forget(credential);
      }
    });
    peer.onDataChannel((channel) => {
      if (connection.visit || channel.getLabel() !== SETUP_CHANNEL) {
        forget(credential);
        return;
      }
      clearTimeout(unopened);
      channels.set(credential, channel);
      const visit = new Visit({
        desk: options.desk,
        door: options.door,
        page: options.page,
        paired: (paired) => {
          // One browser does the setup. When it comes back, its old connection ends.
          const previous = current;
          current = paired;
          previous?.replace();
          options.paired?.();
        },
        wire: {
          close: () => forget(credential),
          sendPiece: (piece) => channel.sendMessageBinary(piece),
          sendText: (text) => channel.sendMessage(text),
        },
      });
      connection.visit = visit;
      channel.onClosed(() => forget(credential));
      channel.onError(() => forget(credential));
      channel.onMessage((message) => {
        if (typeof message === "string") {
          visit.text(message);
        } else {
          visit.piece(new Uint8Array(message as ArrayBuffer));
        }
      });
    });
    peer.setRemoteDescription(offer.sdp, "offer");
    peer.setLocalDescription("answer", { icePwd: credential, iceUfrag: credential });
  }

  const listener = new IceUdpMuxListener(port, address);
  listeners.add(listener);
  listener.onUnhandledStunRequest((request) => {
    try {
      open(request);
    } catch {
      // A packet the library could not use. Nothing is said about it: anyone can send one.
    }
  });

  return {
    close() {
      closed = true;
      for (const credential of [...connections.keys()]) {
        forget(credential);
      }
    },
    port: listener.port(),
  };
}
