// @vitest-environment happy-dom
import type { OwnName, OwnSide, PublicNames } from "@ekklesia/setup-link";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alerts,
  asked,
  button,
  choose,
  container,
  goBack,
  heading,
  input,
  labels,
  press,
  server,
  show,
  startNew,
  steps,
  text,
  type,
} from "./screens.js";

/** What the church already has: names on its network, a web server, or a tunnel (ADR 0135 §6). */
const ADDRESS = "app.gracechurch.example";
const FILES = "app-files.gracechurch.example";
const TOKEN = `eyJhIjoiVEVTVC1PTkxZIiwidCI6${"a1B2".repeat(12)}`;
const COMMAND = `sudo cloudflared service install ${TOKEN}`;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const choices = () =>
  [...container.querySelectorAll(".setup-choice__title")].map(({ textContent }) => textContent);

async function ownAtChurch(): Promise<void> {
  await startNew();
  await choose("church");
  await press("Continue");
  await press("We already have something for this");
}
async function ownAnywhere(): Promise<void> {
  await startNew({ anywhere: true });
  await choose("cloudflare");
  await press("Continue");
  await press("I don't use Cloudflare");
  await choose("anywhere-own");
  await press("Continue");
}

describe("what the church already has", () => {
  it("offers only what keeps to who can open it", async () => {
    await ownAtChurch();
    expect(heading()).toBe("What do you have?");
    expect(text()).toContain("We never change yours.");
    expect(choices()).toEqual(["A web server", "Names on our network or VPN"]);
  });

  it("offers a tunnel to one that is opened from anywhere", async () => {
    await ownAnywhere();
    expect(choices()).toEqual(["A web server", "A Cloudflare tunnel"]);
  });
});

describe("names on the church's own network", () => {
  const names = (state: "missing" | "ready"): PublicNames => ({
    names: [
      { name: "app.grace.lan", state },
      { name: "files.app.grace.lan", state },
    ],
    server: "192.168.1.20",
  });

  it("shows the two to add, and goes on once both lead here", async () => {
    await ownAtChurch();
    await choose("network");
    await press("Continue");
    server.answers.network = { names: names("missing"), ok: true };
    await type("Address", "App.Grace.lan");
    await wait(700);
    expect(asked.at(-1)).toEqual({ address: "app.grace.lan", ask: "network" });
    expect(text()).toContain("Add on your network");
    expect(text()).toContain("files.app.grace.lan");
    expect(text()).toContain("192.168.1.20");
    // Nothing is asked of a router that has no part in it.
    expect(text()).not.toContain("443");
    expect(button("Continue")?.disabled).toBe(true);
    server.answers.network = { names: names("ready"), ok: true };
    await wait(5000);
    expect(text()).toContain("Both work");
    const looks = asked.length;
    await wait(20_000);
    expect(asked).toHaveLength(looks);
    await press("Continue");
    expect(asked.at(-1)).toEqual({ address: "app.grace.lan", ask: "reach", reach: "network" });
  });

  it("ends with the certificate each device trusts", async () => {
    server.answers.certificate = { certificate: "TEST", ok: true };
    await show({ address: "https://app.grace.lan", reach: "network", stage: "ready" });
    expect(heading()).toMatch(/^Trust it on this /);
  });
});

/** What is found at the page's name, and at the files'. */
const found = (page: OwnName["state"], files = page): OwnName[] => [
  { name: ADDRESS, state: page },
  { name: FILES, state: files },
];

describe("the church's own web server", () => {
  const SIDE: OwnSide = {
    add: [
      { lines: ["sudo usermod -aG ekklesia-web caddy"], what: "allow" },
      {
        lines: [`${ADDRESS}, ${FILES} {`, "  reverse_proxy unix//run/x.sock", "}"],
        what: "caddyfile",
      },
      { lines: ["sudo systemctl restart caddy"], what: "restart" },
    ],
    names: found("missing"),
  };

  it("takes the address, for the church's network or for everybody", async () => {
    await ownAtChurch();
    await choose("church-server");
    await press("Continue");
    expect(labels()).toEqual(["Address"]);
    await press("Continue");
    expect(text()).toContain("A web address, such as");
    await type("Address", `https://${ADDRESS}/`);
    await press("Continue");
    const request = { address: ADDRESS, ask: "reach", open: "church", reach: "server" };
    expect(asked.at(-1)).toEqual(request);

    await goBack();
    await ownAnywhere();
    await choose("anywhere-server");
    await press("Continue");
    await type("Address", ADDRESS);
    await press("Continue");
    expect(asked.at(-1)).toEqual({ ...request, open: "anywhere" });
  });

  it("points to the guide for one it can't write for, and says when it is open to everybody", async () => {
    await ownAtChurch();
    await choose("church-server");
    await press("Continue");
    await type("Address", ADDRESS);
    server.answers.reach = { ok: false, problem: "web" };
    await press("Continue");
    expect(alerts()).toContain("Neither Caddy nor nginx was found on this server.");
    expect(container.querySelector("[role=alert] a")?.getAttribute("href")).toContain(
      "deploy/README.md#",
    );
    server.answers.reach = { ok: false, problem: "public" };
    await press("Continue");
    expect(alerts()).toContain("open to the internet");
  });

  it("shows what to add at the end, and goes on by itself once that works", async () => {
    server.answers.own = { ok: true, own: SIDE };
    const ready = { address: `https://${ADDRESS}`, reach: "server", stage: "ready" } as const;
    await show(ready);
    expect(heading()).toBe("Add this to your web server");
    expect([...container.querySelectorAll("h2")].map(({ textContent }) => textContent)).toEqual([
      "Let your web server in",
      "Add to your Caddyfile",
      "Restart it",
    ]);
    expect(container.querySelectorAll("pre")[1]?.textContent).toBe(SIDE.add[1]?.lines.join("\n"));
    expect(text()).toContain(`Waiting for ${ADDRESS}`);
    const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await press("Copy");
    expect(copied).toHaveBeenCalledWith("sudo usermod -aG ekklesia-web caddy");
    expect(button("Copied")).toBeDefined();
    server.answers.own = { ok: true, own: { ...SIDE, names: found("ready") } };
    await wait(5000);
    expect(heading()).toBe("It's ready");
    const looks = asked.length;
    await wait(20_000);
    expect(asked).toHaveLength(looks);
  });

  it("can be left for later", async () => {
    server.answers.own = { ok: true, own: SIDE };
    await show({ address: `https://${ADDRESS}`, reach: "server", stage: "ready" });
    await press("Skip");
    expect(heading()).toBe("It's installed");
    expect(text()).toContain(`${ADDRESS} doesn't lead here yet.`);
    server.answers.own = { ok: true, own: { ...SIDE, names: found("ready") } };
    await press("Look again");
    expect(heading()).toBe("It's ready");
    expect(text()).not.toContain("lead here");
  });

  it("goes on only once both names lead to this very server, with certificates that devices trust", async () => {
    const ready = { address: `https://${ADDRESS}`, reach: "server", stage: "ready" } as const;
    server.answers.own = { ok: true, own: SIDE };
    await show(ready);
    for (const [names, waits] of [
      [found("elsewhere"), `Something else answers at ${ADDRESS}`],
      [found("ready", "elsewhere"), `Something else answers at ${FILES}`],
      [found("certificate", "ready"), `Devices don't trust the certificate of ${ADDRESS} yet`],
      [found("ready", "certificate"), `Devices don't trust the certificate of ${FILES} yet`],
      [found("unknown", "missing"), `Waiting for ${FILES}`],
    ] as const) {
      server.answers.own = { ok: true, own: { ...SIDE, names } };
      await wait(5000);
      expect(heading()).toBe("Add this to your web server");
      expect(text()).toContain(waits);
    }
  });

  it("doesn't call it ready with a certificate that only the church's devices can judge", async () => {
    const ready = { address: `https://${ADDRESS}`, reach: "server", stage: "ready" } as const;
    server.answers.own = { ok: true, own: { ...SIDE, names: found("ready", "unknown") } };
    await show(ready);
    expect(heading()).toBe("Try it now");
    expect(text()).toContain(`This server can't check the certificate of ${ADDRESS}.`);
    await show({ ...ready, backup: "2026-12-25T08:31:00Z" });
    expect(heading()).toBe("Everything is back");
    expect(text()).toContain(`This server can't check the certificate of ${ADDRESS}.`);
  });

  it("says when it can't tell whether the internet leads here", async () => {
    const ready = { address: `https://${ADDRESS}`, reach: "server", stage: "ready" } as const;
    server.answers.own = { ok: true, own: { ...SIDE, names: found("ready", "unseen") } };
    await show({ ...ready, backup: "2026-12-25T08:31:00Z" });
    expect(heading()).toBe("Everything is back");
    expect(text()).toContain(
      `This server can't check ${ADDRESS} from the internet. Open it on a phone with Wi-Fi off.`,
    );
  });

  it("comes before the end of a restore too, which asks nothing for its address", async () => {
    await show({
      address: `https://${ADDRESS}`,
      backup: "2026-12-25T08:31:00Z",
      old: "off",
      reach: "server",
      stage: "found",
    });
    expect(steps()).toEqual(["Recovery kit", "Backup", "Restoring"]);
    await press("Restore");
    expect(asked.at(-1)).toEqual({ ask: "restore" });
    server.answers.own = { ok: true, own: { ...SIDE, names: found("ready") } };
    await show({
      address: `https://${ADDRESS}`,
      backup: "2026-12-25T08:31:00Z",
      reach: "server",
      stage: "ready",
    });
    expect(heading()).toBe("Everything is back");
    expect(text()).not.toContain("Trust it");
  });
});

describe("the church's own tunnel", () => {
  const side = (connected: boolean): OwnSide => ({
    add: [
      { lines: [ADDRESS], what: "name" },
      { lines: [FILES], what: "name" },
      { lines: ["https://tunnel-gate:8443"], what: "service" },
      { lines: ["/etc/ekklesia/ca.crt"], what: "ca" },
    ],
    connected,
    names: found("missing"),
  });
  const ready = { address: `https://${ADDRESS}`, reach: "tunnel", stage: "ready" } as const;

  it("takes the token out of Cloudflare's command", async () => {
    await ownAnywhere();
    await choose("tunnel");
    await press("Continue");
    await type("Address", ADDRESS);
    await type("Tunnel token", "not a token");
    await press("Continue");
    expect(text()).toContain("Paste the token of your tunnel.");
    expect(asked).toEqual([]);
    await type("Tunnel token", COMMAND);
    expect(input("Tunnel token")?.value).toBe(TOKEN);
    await press("Continue");
    expect(asked).toEqual([{ address: ADDRESS, ask: "reach", reach: "tunnel", token: TOKEN }]);
  });

  it("shows the settings of each name, and takes another token when it doesn't connect", async () => {
    server.answers.own = { ok: true, own: side(true) };
    await show(ready);
    expect(heading()).toBe("Add this to your tunnel");
    expect([...container.querySelectorAll("h2")].map(({ textContent }) => textContent)).toEqual([
      ADDRESS,
      FILES,
    ]);
    expect(text()).toContain("https://tunnel-gate:8443");
    server.answers.own = { ok: true, own: side(false) };
    await wait(5000);
    expect(alerts()).toBe("");
    await wait(10_000);
    expect(alerts()).toContain("isn't connected yet");
    await press("Use another token");
    await type("Tunnel token", COMMAND);
    await press("Continue");
    expect(asked.at(-1)).toEqual({ ask: "token", token: TOKEN });
    await show({ ...ready, job: "tunnel", stage: "working" });
    expect(heading()).toBe("Connecting your tunnel");
  });

  it("asks for the token before an installation that had one is brought back", async () => {
    await show({ ...ready, backup: "2026-12-25T08:31:00Z", old: "off", stage: "found" });
    await press("Continue");
    expect(heading()).toBe("Your tunnel");
    await type("Tunnel token", COMMAND);
    await press("Restore");
    expect(asked).toEqual([{ ask: "token", token: TOKEN }, { ask: "restore" }]);
  });
});
