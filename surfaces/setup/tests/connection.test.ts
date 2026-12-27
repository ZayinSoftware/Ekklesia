// @vitest-environment happy-dom

import { PairingError } from "@ekklesia/setup-link";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectToServer, createPeer } from "../src/connection.js";

/**
 * Where the page's connection is made from (ADR 0135 §4). That it reaches a server is
 * `scripts/browser-proof.mjs`'s to prove, in real browsers.
 */
const FIREFOX = "Mozilla/5.0 (Android 16; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0";
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1";

class Peer {}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("the page's connection", () => {
  it("is made from an empty frame in Firefox, which goes when the connection does", async () => {
    vi.stubGlobal("RTCPeerConnection", Peer);
    vi.stubGlobal("navigator", { userAgent: FIREFOX });
    const { discard, peer } = await createPeer();
    expect(peer).toBeInstanceOf(Peer);
    const [frame, ...more] = document.querySelectorAll("iframe");
    expect(more).toEqual([]);
    expect(frame?.hidden).toBe(true);
    // Nothing is loaded into it: that is the point of it.
    expect(frame?.getAttributeNames()).toEqual(["hidden"]);
    discard();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("needs no frame in another browser", async () => {
    vi.stubGlobal("RTCPeerConnection", Peer);
    vi.stubGlobal("navigator", { userAgent: SAFARI });
    const { discard, peer } = await createPeer();
    expect(peer).toBeInstanceOf(Peer);
    expect(document.querySelector("iframe")).toBeNull();
    discard();
  });

  it("ends at once when the person has gone on before it was made", async () => {
    const closed: string[] = [];
    const channel = { close: () => closed.push("channel") };
    vi.stubGlobal(
      "RTCPeerConnection",
      class {
        localDescription = { sdp: `a=ice-pwd:${"A".repeat(24)}\r\n` };
        close = () => closed.push("peer");
        createDataChannel = () => channel;
        createOffer = async () => ({});
        setLocalDescription = async () => undefined;
        setRemoteDescription = async () => undefined;
      },
    );
    vi.stubGlobal("navigator", { userAgent: SAFARI });
    const server = { address: "192.168.1.20", port: 8443 };
    await expect(connectToServer(server, "code", "R3HNV6EC", AbortSignal.abort())).rejects.toEqual(
      new PairingError("lost"),
    );
    expect(closed).toEqual(["channel", "peer"]);
  });
});
