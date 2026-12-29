import { describe, expect, it } from "vitest";
import {
  readAsked,
  readInstallerRequest,
  readServerMessage,
  readSetupAnswer,
  readSetupRequest,
  readSetupState,
  type SetupState,
} from "../src/index.js";

/** How far setup is, as the page gets it: read by the connector, sent, and read once more. */
function arrives(written: unknown): SetupState | undefined {
  const state = readSetupState(written);
  const sent = readServerMessage(JSON.parse(JSON.stringify({ kind: "state", state })));
  expect(sent).toEqual(state && { kind: "state", state });
  return state;
}

const BACKUPS = {
  ask: "backups",
  folder: "backups",
  label: "Büro NAS",
  password: "maple orbit tin",
  server: "192.168.1.40",
  username: "CHURCH\\backups",
};
const CODE = "ABCADEFDGHI3JKL2MNOGPQR7STUJVWXH";
const RUN = "20261225T083000Z-4d4d4d4d";
const ACCOUNT = { ask: "account", email: "pat@example.org", password: "seven quiet lanterns" };

const KEY = "TEST-ONLY-key-0123456789abcdef";
const TOKEN = `eyJhIjoiVEVTVC1PTkxZIiwidCI6${"a1B2".repeat(12)}`;

describe("what the page may ask", () => {
  it("is one of a fixed list, with exactly its own fields", () => {
    for (const request of [
      ACCOUNT,
      { ask: "again" },
      BACKUPS,
      { ...BACKUPS, folder: "shares/church_backups/ekklesia-1", server: "nas.example.org" },
      { ask: "certificate" },
      { ask: "code", code: CODE },
      { ask: "kept", last: "MN23" },
      { ask: "kit" },
      { ask: "no-backups" },
      { ask: "storage" },
      { ask: "reach", name: "church", reach: "church" },
      { ask: "reach", name: "grace-church-2", reach: "church" },
      { ask: "reach", name: "x".repeat(57), reach: "church" },
      { ask: "reach", reach: "trial" },
      { ask: "reach", name: "app", reach: "cloudflare", zone: "gracechurch.example" },
      { address: "app.gracechurch.example", ask: "reach", reach: "router" },
      { ask: "cloudflare", key: KEY },
      { address: "gracechurch.example", ask: "router" },
      { address: "app.xn--gracekirche-abc.xn--p1ai", ask: "ports" },
      { ask: "leave" },
      { ...BACKUPS, ask: "find", code: CODE },
      { ask: "older" },
      { ask: "run", run: RUN },
      { ask: "old" },
      { ask: "switched-off" },
      { ask: "place-gone" },
      { ask: "anyway" },
      { ask: "restore" },
      { ask: "address", name: "hope", reach: "church" },
      { ask: "address", name: "app", reach: "cloudflare", zone: "gracechurch.example" },
      { address: "app.gracechurch.example", ask: "address", reach: "tunnel", token: TOKEN },
      { ask: "same-address" },
      { address: "app.grace.lan", ask: "network" },
      { address: "app.grace.lan", ask: "reach", reach: "network" },
      { address: "app.grace.lan", ask: "reach", open: "church", reach: "server" },
      { address: "app.gracechurch.example", ask: "reach", open: "anywhere", reach: "server" },
      { address: "app.gracechurch.example", ask: "reach", reach: "tunnel", token: TOKEN },
      { ask: "own" },
      { ask: "token", token: TOKEN },
      { ...ACCOUNT, ask: "owner", what: "move" },
      { ask: "owner-kit", code: CODE, what: "cancel" },
      { ask: "move" },
      { ask: "home" },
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
      { ask: "reach" },
      { ask: "reach", reach: "everywhere" },
      { ask: "reach", reach: ["trial"] },
      { ask: "reach", reach: "toString" },
      { ask: "reach", reach: "church" },
      // A trial's address is the server's own.
      { ask: "address", reach: "trial" },
      { ask: "address", reach: "church" },
      { ask: "address", name: "church", reach: "church", run: RUN },
      { ask: "same-address", name: "church" },
      { ask: "reach", name: "church", reach: "trial" },
      { ask: "again", name: "church" },
      { ask: "reach", name: "app", reach: "cloudflare" },
      { ask: "reach", name: "app.church", reach: "cloudflare", zone: "gracechurch.example" },
      { address: "app.gracechurch.example", ask: "reach", name: "app", reach: "router" },
      { address: "app.grace.lan", ask: "reach", open: "everybody", reach: "server" },
      { address: "app.grace.lan", ask: "reach", reach: "server" },
      { address: "app.grace.lan", ask: "reach", reach: "tunnel", token: `sudo ${TOKEN}` },
      { address: "192.168.1.20", ask: "network" },
      ...[
        "",
        "church",
        "192.168.1.20",
        "https://a.example",
        "a.example/",
        "a..example",
        "A.example",
      ]
        .concat([
          ".example",
          "a.example.",
          "a b.example",
          "-a.example",
          `${"a.".repeat(120)}example`,
        ])
        .map((address) => ({ address, ask: "router" })),
      ...["", "short", "x".repeat(257), `${KEY}\nother`, `${KEY} `, `$(id)${KEY}`].map((key) => ({
        ask: "cloudflare",
        key,
      })),
      ...["", "Church", "church.local", "grace church", "-church", "church-", "église"].map(
        (name) => ({ ask: "reach", name, reach: "church" }),
      ),
      { ask: "reach", name: "x".repeat(58), reach: "church" },
      { ask: "reach", name: ["church"], reach: "church" },
      { ask: "account", email: "pat@example.org" },
      { ...ACCOUNT, password: "" },
      { ...ACCOUNT, password: "x".repeat(1025) },
      { ...ACCOUNT, password: 123456789012345 },
      { ...ACCOUNT, name: "Pat" },
      ...["", "/backups", "backups/", "a//b", "../etc", "a/./b", "a b", "a,uid=0", "ä"].map(
        (folder) => ({ ...BACKUPS, folder }),
      ),
      ...["", "NAS", "//nas", "nas/backups", "nas -o", "nas,ip=1.2.3.4", "-nas"].map((server) => ({
        ...BACKUPS,
        server,
      })),
      { ...BACKUPS, password: "x".repeat(257) },
      { ...BACKUPS, label: undefined },
      { ask: "kept", last: "mn23" },
      { ask: "kept", last: "MN231" },
      { ask: "code", code: "A".repeat(32) },
      { ask: "code", code: "MN23" },
      { ...BACKUPS, ask: "find" },
      { ...BACKUPS, ask: "find", code: "A".repeat(32) },
      { ...BACKUPS, code: CODE },
      { ask: "find", code: CODE },
      ...["", "latest", `${RUN}\n`, `${RUN} --force`, "../20261225T083000Z-4d4d4d4d"].map(
        (run) => ({
          ask: "run",
          run,
        }),
      ),
      { ask: "restore", run: RUN },
      { ...ACCOUNT, ask: "owner" },
      { ...ACCOUNT, ask: "owner", what: "discard" },
      { ask: "owner-kit", code: "A".repeat(32), what: "move" },
      { ask: "move", what: "move" },
    ]) {
      expect(readSetupRequest(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it("is not what only the connector may: how the paired browser comes back", () => {
    const paired = { ask: "paired", registration: "a-B_9", setup: "Zz0" };
    expect(readInstallerRequest(paired)).toEqual(paired);
    expect(readSetupRequest(paired)).toBeUndefined();
    expect(readAsked({ kind: "ask", number: 1, request: paired })).toBeUndefined();
    for (const value of [
      { ask: "paired" },
      { ask: "paired", registration: "a-B_9" },
      { ...paired, code: "R3HNV6EC" },
      { ...paired, setup: 'Zz0","code":"R3HNV6EC' },
      { ...paired, setup: "" },
      { ...paired, registration: ["a-B_9"] },
      undefined,
    ]) {
      expect(readInstallerRequest(value), JSON.stringify(value)).toBeUndefined();
    }
    // Everything a page may ask is read as it always was.
    expect(readInstallerRequest(ACCOUNT)).toEqual(ACCOUNT);
    expect(readInstallerRequest({ ask: "again", name: "church" })).toBeUndefined();
  });

  it("never ends a line or a field of what it is handed on in", () => {
    for (const end of ["\n", "\r", "\0", "\u0085", "\u2028", "\u001b[2J", "\ud800"]) {
      expect(readSetupRequest({ ...ACCOUNT, password: `quiet${end}lanterns` })).toBeUndefined();
      expect(readSetupRequest({ ...ACCOUNT, email: `pat@example.org${end}` })).toBeUndefined();
      expect(readSetupRequest({ ...BACKUPS, username: `backups${end}x` })).toBeUndefined();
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
  it("is where names lead, and what gets here, in words the page knows", () => {
    const names = {
      names: [
        { name: "app.gracechurch.example", state: "ready" },
        { at: "2001:db8::1", name: "files.app.gracechurch.example", state: "elsewhere" },
      ],
      public: "203.0.113.7",
      server: "192.168.1.20",
      zone: "gracechurch.example",
    };
    const ports = { "443": "waiting", "80": "ready" };
    expect(readSetupAnswer({ names, ok: true, ports })).toEqual({ names, ok: true, ports });
    expect(readSetupAnswer({ ok: true, zones: ["gracechurch.example", "<b>", 1] })).toEqual({
      ok: true,
      zones: ["gracechurch.example"],
    });
    expect(
      readSetupAnswer({
        names: {
          names: [{ at: "<b>", name: "app.example", state: "missing" }, { name: "x" }, null],
          public: "here",
          server: "192.168.1.20",
        },
        ok: true,
        ports: { "443": "open", "80": "ready" },
      }),
    ).toEqual({
      names: { names: [{ name: "app.example", state: "missing" }], server: "192.168.1.20" },
      ok: true,
    });
  });

  it("is whether each of the church's own names leads here, and nothing when one can't be read", () => {
    const names = [
      { name: "app.gracechurch.example", state: "certificate" },
      { name: "files.app.gracechurch.example", state: "unseen" },
    ];
    const own = { add: [{ lines: ["app.gracechurch.example"], what: "name" }], names };
    expect(readSetupAnswer({ ok: true, own })).toEqual({ ok: true, own });
    for (const wrong of [
      undefined,
      [],
      [names[1]],
      [names[1], { name: "files.app.gracechurch.example", state: "open" }],
      [names[1], names[1], null],
    ]) {
      expect(readSetupAnswer({ ok: true, own: { ...own, names: wrong } })).toEqual({ ok: true });
    }
  });

  it("is how far setup is, without anything that is not known", () => {
    expect(
      arrives({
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
    expect(arrives({ job: "x", problem: "x", reach: "x", stage: "start", step: "<b>" })).toEqual({
      stage: "start",
    });
    for (const value of [undefined, "start", [], {}, { stage: "over" }]) {
      expect(arrives(value)).toBeUndefined();
    }
  });

  it("is the address a backup had, where it gets another", () => {
    const found = { address: "https://hope.local", stage: "found" };
    expect(arrives({ ...found, was: "https://grace.local" })).toEqual({
      ...found,
      was: "https://grace.local",
    });
    expect(arrives({ ...found, was: "javascript:alert(1)" })).toEqual(found);
  });

  it("is what a server with its installation is, and how long a move of it takes", () => {
    const since = "2026-12-26T16:10:00Z";
    expect(arrives({ minutes: "20", since, stage: "plan" })).toEqual({
      minutes: 20,
      since,
      stage: "plan",
    });
    expect(arrives({ minutes: "0x20", since: "today", stage: "moved" })).toEqual({
      stage: "moved",
    });
    expect(arrives({ backups: "yes", dashboard: "yes", stage: "server" })).toEqual({
      backups: true,
      dashboard: true,
      stage: "server",
    });
    expect(arrives({ dashboard: "no", stage: "server" })).toEqual({ stage: "server" });
    expect(arrives({ stage: "working", waits: "yes" })).toEqual({
      stage: "working",
      waits: true,
    });
  });

  it("is what is new about its backup place, and what opens the places before it", () => {
    const until = "2026-12-26T08:00:00Z";
    const earlier = `2 ${until} disk.example.org/church,records ${until} 192.168.1.40/backups`;
    expect(arrives({ change: "left", earlier, home: "yes", stage: "stopped" })).toEqual({
      change: "another",
      earlier: [
        { kit: 2, place: "disk.example.org/church", until },
        { place: "192.168.1.40/backups", until },
      ],
      home: true,
      stage: "stopped",
    });
    expect(arrives({ change: "same", newer: "//disk/church", stage: "found" })).toEqual({
      change: "same",
      newer: "//disk/church",
      stage: "found",
    });
    for (const wrong of ["", "1", `1 today disk/church`, `1 ${until}`, `1 ${until} a b`]) {
      expect(arrives({ earlier: wrong, stage: "server" })).toEqual({ stage: "server" });
    }
  });

  it("names the backup place, when there is one", () => {
    expect(arrives({ place: "church-nas", stage: "kit" })).toEqual({
      place: "church-nas",
      stage: "kit",
    });
    expect(arrives({ place: "", stage: "ready" })).toEqual({ stage: "ready" });
    // Only a plain yes is one.
    expect(arrives({ anywhere: true, stage: "start" })).toEqual({
      anywhere: true,
      stage: "start",
    });
    for (const anywhere of [false, "true", 1, null]) {
      expect(arrives({ anywhere, stage: "start" })).toEqual({ stage: "start" });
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
      expect(arrives({ address, stage: "ready" })).toEqual({ stage: "ready" });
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
    const space = { free: "300 MB", needed: "1 GB", ok: false, problem: "space" };
    expect(readSetupAnswer(space)).toEqual(space);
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

  it("lists storage, and leaves out what can't be one", () => {
    const nas = { address: "192.168.1.40", name: "Büro NAS" };
    expect(
      readSetupAnswer({
        ok: true,
        storage: [nas, { address: "x y", name: "x" }, { address: "192.168.1.41", name: "" }, 1],
      }),
    ).toEqual({ ok: true, storage: [nas] });
    expect(readSetupAnswer({ ok: true, storage: [] })).toEqual({ ok: true, storage: [] });
  });

  it("brings the recovery kit as a file, and what its page can't show", () => {
    const kit = { byHand: ["password", "x"], number: 1, pdf: "JVBERi0=" };
    expect(readSetupAnswer({ kit, ok: true })).toEqual({
      kit: { ...kit, byHand: ["password"] },
      ok: true,
    });
    for (const other of [{ ...kit, pdf: "<b>" }, { ...kit, number: "1" }, "JVBERi0="]) {
      expect(readSetupAnswer({ kit: other, ok: true })).toEqual({ ok: true });
    }
  });
});
