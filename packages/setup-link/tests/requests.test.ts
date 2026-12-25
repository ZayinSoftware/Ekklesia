import { describe, expect, it } from "vitest";
import {
  readAsked,
  readServerMessage,
  readSetupAnswer,
  readSetupRequest,
  readSetupState,
} from "../src/index.js";

const ACCOUNT = { ask: "account", email: "pat@example.org", password: "seven quiet lanterns" };

describe("what the page may ask", () => {
  it("is one of a fixed list, with exactly its own fields", () => {
    for (const request of [
      ACCOUNT,
      { ask: "again" },
      { ask: "certificate" },
      { ask: "install", name: "church", reach: "church" },
      { ask: "install", name: "grace-church-2", reach: "church" },
      { ask: "install", name: "x".repeat(57), reach: "church" },
      { ask: "install", reach: "trial" },
      { ask: "leave" },
    ]) {
      expect(readSetupRequest(request)).toEqual(request);
    }
  });

  it("is nothing else", () => {
    for (const value of [
      undefined,
      null,
      "install",
      ["install"],
      {},
      { ask: "run", command: "id" },
      { ask: "toString" },
      { ask: "constructor" },
      { ask: "again", instance: "other" },
      { ask: "install" },
      { ask: "install", reach: "everywhere" },
      { ask: "install", reach: ["trial"] },
      { ask: "install", reach: "toString" },
      { ask: "install", reach: "church" },
      { ask: "install", name: "church", reach: "trial" },
      { ask: "again", name: "church" },
      ...["", "Church", "church.local", "grace church", "-church", "church-", "église"].map(
        (name) => ({ ask: "install", name, reach: "church" }),
      ),
      { ask: "install", name: "x".repeat(58), reach: "church" },
      { ask: "install", name: ["church"], reach: "church" },
      { ask: "account", email: "pat@example.org" },
      { ...ACCOUNT, password: "" },
      { ...ACCOUNT, password: "x".repeat(1025) },
      { ...ACCOUNT, password: 123456789012345 },
      { ...ACCOUNT, name: "Pat" },
    ]) {
      expect(readSetupRequest(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it("never ends a line or a field of what it is handed on in", () => {
    for (const end of ["\n", "\r", "\0", "\u0085", "\u2028", "\u001b[2J", "\ud800"]) {
      expect(readSetupRequest({ ...ACCOUNT, password: `quiet${end}lanterns` })).toBeUndefined();
      expect(readSetupRequest({ ...ACCOUNT, email: `pat@example.org${end}` })).toBeUndefined();
    }
    // A password is the person's own: spaces, quotes, signs and joined emoji are all part of it.
    const password = ` " ' $(id) \\ ü 👩‍👧 =`;
    expect(readSetupRequest({ ...ACCOUNT, password })).toEqual({ ...ACCOUNT, password });
  });

  it("has a number the answer comes back with", () => {
    const request = { ask: "again" };
    expect(readAsked({ id: 1, kind: "ask", request })).toEqual({ id: 1, kind: "ask", request });
    for (const message of [
      { id: 0, kind: "ask", request },
      { id: "1", kind: "ask", request },
      { id: 1, kind: "kept", request },
      { id: 1, kind: "ask" },
    ]) {
      expect(readAsked(message)).toBeUndefined();
    }
  });
});

describe("what the server says", () => {
  it("is how far setup is, without anything that is not known", () => {
    expect(
      readSetupState({
        address: "https://192.168.1.20",
        details: "x".repeat(700),
        job: "install",
        more: "than this page knows",
        problem: "health",
        reach: "trial",
        stage: "stopped",
        step: "backup-destination",
      }),
    ).toEqual({
      address: "https://192.168.1.20",
      details: "x".repeat(600),
      job: "install",
      problem: "health",
      reach: "trial",
      stage: "stopped",
      step: "backup-destination",
    });
    expect(
      readSetupState({ job: "x", problem: "x", reach: "x", stage: "start", step: "<b>" }),
    ).toEqual({ stage: "start" });
    for (const value of [undefined, "start", [], {}, { stage: "over" }]) {
      expect(readSetupState(value)).toBeUndefined();
    }
  });

  it("holds no link but to a site", () => {
    for (const address of [
      "javascript:alert(1)",
      "http://192.168.1.20",
      "https://user@example.org",
      "https://example.org/path",
      "https://example.org#x",
    ]) {
      expect(readSetupState({ address, stage: "ready" })).toEqual({ stage: "ready" });
    }
  });

  it("answers a request, or gives a reason the page knows", () => {
    expect(readSetupAnswer({ ok: true })).toEqual({ ok: true });
    expect(readSetupAnswer({ certificate: "PEM", ok: true })).toEqual({
      certificate: "PEM",
      ok: true,
    });
    expect(readSetupAnswer({ ok: false, problem: "busy" })).toEqual({ ok: false, problem: "busy" });
    expect(readSetupAnswer({ ok: false, problem: "?" })).toEqual({ ok: false, problem: "server" });
    expect(readSetupAnswer({ ok: "yes" })).toBeUndefined();
    expect(readServerMessage({ answer: { ok: true }, id: 2, kind: "answer" })).toEqual({
      answer: { ok: true },
      id: 2,
      kind: "answer",
    });
    expect(readServerMessage({ kind: "state", state: { stage: "start" } })).toEqual({
      kind: "state",
      state: { stage: "start" },
    });
    expect(readServerMessage({ kind: "welcome", page: "main" })).toBeUndefined();
    expect(readServerMessage({ kind: "answer", id: 2 })).toBeUndefined();
  });
});
