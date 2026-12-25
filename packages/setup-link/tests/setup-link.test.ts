import { describe, expect, it } from "vitest";
import {
  createPairingCode,
  describeSetupServer,
  formatPairingCode,
  formatSetupLink,
  isLocalServer,
  isPairingCode,
  isServerAddress,
  readPairingCode,
  readSetupLink,
  SETUP_PORT,
} from "../src/index.js";

describe("the pairing code", () => {
  it("is 8 characters that use all 40 random bits", () => {
    expect(createPairingCode((bytes) => bytes.fill(0))).toBe("AAAAAAAA");
    expect(createPairingCode((bytes) => bytes.fill(255))).toBe("77777777");
    expect(createPairingCode(() => Uint8Array.of(0, 0, 0, 0, 1))).toBe("AAAAAAAB");
    expect(createPairingCode(() => Uint8Array.of(8, 0, 0, 0, 0))).toBe("BAAAAAAA");
  });

  it("is a new one each time", () => {
    const codes = new Set(Array.from({ length: 200 }, () => createPairingCode()));
    expect(codes.size).toBe(200);
    expect([...codes].every(isPairingCode)).toBe(true);
  });

  it("is read however a person types it", () => {
    for (const typed of [
      "R3HN-V6EC",
      "r3hnv6ec",
      " r3hn v6ec\n",
      "R3HN–V6EC",
      "R3HN-V6EC-and more",
    ]) {
      expect(readPairingCode(typed)).toBe("R3HNV6EC");
    }
    expect(readPairingCode("0180")).toBe("OIBO");
    expect(readPairingCode("r3h")).toBe("R3H");
    expect(readPairingCode("")).toBe("");
  });

  it("is shown in two groups, also while it is being typed", () => {
    expect(["R3H", "R3HN", "R3HNV", "R3HNV6EC"].map(formatPairingCode)).toEqual([
      "R3H",
      "R3HN",
      "R3HN-V",
      "R3HN-V6EC",
    ]);
  });
});

describe("the setup link", () => {
  it("names the server, and with a QR code the pairing code too", () => {
    const typed = { address: "192.168.1.20", port: SETUP_PORT };
    expect(formatSetupLink(typed)).toBe("192.168.1.20");
    expect(readSetupLink("#192.168.1.20")).toEqual(typed);
    const scanned = { ...typed, code: "R3HNV6EC" };
    expect(formatSetupLink(scanned)).toBe("192.168.1.20/R3HNV6EC");
    expect(readSetupLink("#192.168.1.20/R3HNV6EC")).toEqual(scanned);
    expect(readSetupLink("#192.168.1.20/r3hn-v6ec")).toEqual(scanned);
  });

  it("carries another port and an IPv6 address", () => {
    for (const link of [
      { address: "10.0.0.5", port: 9443 },
      { address: "fd12:3456::20", port: SETUP_PORT },
      { address: "fd12:3456::20", code: "R3HNV6EC", port: 9443 },
    ]) {
      expect(readSetupLink(`#${formatSetupLink(link)}`)).toEqual(link);
    }
    expect(describeSetupServer({ address: "fd12:3456::20", port: 9443 })).toBe(
      "[fd12:3456::20]:9443",
    );
  });

  it("asks for a code that is not exactly one, rather than guessing at it", () => {
    for (const code of ["", "R3HN", "R3HNV6EC2", "R3HNV6E0"]) {
      expect(readSetupLink(`#192.168.1.20/${code}`)).toEqual({
        address: "192.168.1.20",
        port: SETUP_PORT,
      });
    }
  });

  it("refuses everything that is not one server's address", () => {
    for (const fragment of [
      "",
      "#",
      "#church.example",
      "#localhost",
      "#192.168.1",
      "#192.168.1.256",
      "#192.168.01.20",
      "#0.0.0.0",
      "#224.0.0.251",
      "#255.255.255.255",
      "#[::]",
      "#[ff02::fb]",
      "#[fd12::1::2]",
      "#[fd12:1:2:3:4:5:6:7:8]",
      "#[192.168.1.20]",
      "#fd12::20",
      "#192.168.1.20:0",
      "#192.168.1.20:65536",
      "#192.168.1.20/R3HNV6EC/more",
      "#192.168.1.20 a=candidate",
      "#192.168.1.20\r\na=candidate",
    ]) {
      expect(readSetupLink(fragment), fragment).toBeUndefined();
    }
  });

  it("knows a church's own network from the internet", () => {
    for (const address of [
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.1",
      "192.168.1.20",
      "169.254.3.4",
      "100.64.0.1",
      "100.127.0.1",
      "127.0.0.1",
      "fd12::20",
      "fe80::1",
      "::1",
    ]) {
      expect(isServerAddress(address), address).toBe(true);
      expect(isLocalServer(address), address).toBe(true);
    }
    for (const address of [
      "8.8.8.8",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.1.1",
      "100.63.0.1",
      "100.128.0.1",
      "2001:db8::1",
      "::ffff:c0a8:0114",
      "not an address",
    ]) {
      expect(isLocalServer(address), address).toBe(false);
    }
  });
});
