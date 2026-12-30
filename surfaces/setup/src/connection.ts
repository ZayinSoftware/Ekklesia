import {
  MAX_TRANSPORT_MESSAGE,
  PairingError,
  type PairingSecretKind,
  pairOver,
  SETUP_CHANNEL,
  type ServerLink,
  type SetupServer,
  serverAnswer,
} from "@ekklesia/setup-link";

/** Nothing answered at the server's address, so there was no one to pair with. */
export class UnreachableError extends Error {
  constructor() {
    super("The server did not answer.");
    this.name = "UnreachableError";
  }
}

/** This browser has WebRTC turned off, or does not have it. */
export class UnsupportedBrowserError extends Error {
  constructor() {
    super("This browser has no WebRTC.");
    this.name = "UnsupportedBrowserError";
  }
}

export const CONNECT_TIMEOUT_MS = 20_000;

export type Connect = (
  server: SetupServer,
  kind: PairingSecretKind,
  secret: string,
  signal: AbortSignal,
) => Promise<ServerLink>;

/**
 * Reaches a server at its address and pairs with it (ADR 0135 §4). The browser asks no third server
 * for anything, and its own addresses are not sent: the server answers the packets it gets.
 */
export const connectToServer: Connect = async (server, kind, secret, signal) => {
  if (typeof RTCPeerConnection !== "function") {
    throw new UnsupportedBrowserError();
  }
  const { discard, peer } = await createPeer();
  const channel = peer.createDataChannel(SETUP_CHANNEL);
  channel.binaryType = "arraybuffer";
  const close = (): void => {
    channel.close();
    peer.close();
    discard();
  };
  try {
    await opened(peer, channel, server, signal);
  } catch (error) {
    close();
    throw error;
  }
  const conversation = pairOver(
    {
      close,
      sendPiece: (piece) => channel.send(piece),
      sendText: (text) => channel.send(text),
    },
    kind,
    secret,
  );
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data === "string") {
      conversation.text(data);
    } else if (isBuffer(data) && data.byteLength <= MAX_TRANSPORT_MESSAGE) {
      conversation.piece(new Uint8Array(data));
    } else {
      conversation.ended();
    }
  };
  channel.onclose = () => conversation.ended();
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === "failed" || peer.connectionState === "closed") {
      conversation.ended();
    }
  };
  const abort = (): void => conversation.ended();
  whenAborted(signal, abort);
  const late = setTimeout(abort, CONNECT_TIMEOUT_MS);
  try {
    return await conversation.paired;
  } finally {
    clearTimeout(late);
  }
};

/** Also when it was aborted before, while something else was awaited. */
function whenAborted(signal: AbortSignal, action: () => void): void {
  if (signal.aborted) {
    action();
  } else {
    signal.addEventListener("abort", action, { once: true });
  }
}

/** An `ArrayBuffer`, also one that belongs to the empty frame of `createPeer`. */
function isBuffer(data: unknown): data is ArrayBuffer {
  return Object.prototype.toString.call(data) === "[object ArrayBuffer]";
}

/**
 * A page that may not ask for the camera sends, in Firefox, only from the kind of address it was
 * loaded over: one that came from GitHub Pages over IPv6 would never reach a server's IPv4 address. A
 * document that was not loaded from anywhere, as an empty frame's is, has no such address, and there
 * Firefox sends from the computer's own of both kinds. Other browsers always do, and need no frame.
 */
export async function createPeer(): Promise<{ discard: () => void; peer: RTCPeerConnection }> {
  if (!/\bGecko\/\d/u.test(navigator.userAgent)) {
    return { discard: () => {}, peer: new RTCPeerConnection() };
  }
  const frame = document.createElement("iframe");
  frame.hidden = true;
  await new Promise<void>((resolve) => {
    frame.addEventListener("load", () => resolve(), { once: true });
    document.body.append(frame);
  });
  const inside = frame.contentWindow as (Window & typeof globalThis) | null;
  return {
    discard: () => frame.remove(),
    peer: new (inside?.RTCPeerConnection ?? RTCPeerConnection)(),
  };
}

async function opened(
  peer: RTCPeerConnection,
  channel: RTCDataChannel,
  server: SetupServer,
  signal: AbortSignal,
): Promise<void> {
  await peer.setLocalDescription(await peer.createOffer());
  await peer.setRemoteDescription({
    sdp: serverAnswer(peer.localDescription?.sdp ?? "", server),
    type: "answer",
  });
  await new Promise<void>((resolve, reject) => {
    const late = setTimeout(() => reject(new UnreachableError()), CONNECT_TIMEOUT_MS);
    const settle = (finish: () => void): void => {
      clearTimeout(late);
      finish();
    };
    channel.onopen = () => settle(resolve);
    channel.onclose = () => settle(() => reject(new UnreachableError()));
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") {
        settle(() => reject(new UnreachableError()));
      }
    };
    whenAborted(signal, () => settle(() => reject(new PairingError("lost"))));
  });
}
