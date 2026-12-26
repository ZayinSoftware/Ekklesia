import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Client, createClient, LIMITS } from "../deploy/scripts/cloudflare-api.mjs";
import { API_PATH } from "../deploy/scripts/cloudflare-endpoint.mjs";
import { takenNames, usableZones } from "../deploy/scripts/cloudflare-key.mjs";
import { type CloudflareFake, createCloudflareFake } from "../scripts/lib/cloudflare-fake.mjs";
import { repositoryRoot } from "./release-test-support.ts";

// What a key from Cloudflare opens (ADR 0135 §6), against the TEST-ONLY fake of its API.

const KEY = "TEST-ONLY-key-0123456789abcdef";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const OTHER_ACCOUNT = "fedcba9876543210fedcba9876543210";
const ZONE = "00112233445566778899aabbccddeeff";
const OTHER_ZONE = "ffeeddccbbaa99887766554433221100";
const PENDING_ZONE = "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f";

const world = (): CloudflareFake =>
  createCloudflareFake({
    accounts: [
      {
        id: ACCOUNT,
        zones: [
          { id: ZONE, name: "gracechurch.example" },
          { id: PENDING_ZONE, name: "not-yet.example", status: "pending" },
        ],
      },
      { id: OTHER_ACCOUNT, zones: [{ id: OTHER_ZONE, name: "elsewhere.example" }] },
    ],
    token: KEY,
  });

const client = (cloudflare: CloudflareFake, token = KEY): Client =>
  createClient({
    apiPath: API_PATH,
    limits: { ...LIMITS, backoffMs: 1 },
    origin: "https://api.cloudflare.test",
    token,
    transport: cloudflare.transport,
    trust: [],
  });

describe("the web addresses a key can set up", () => {
  it("lists the active ones, and changes nothing", async () => {
    const cloudflare = world();
    expect(await usableZones(client(cloudflare))).toEqual({
      zones: [
        { account: ACCOUNT, id: ZONE, name: "gracechurch.example" },
        { account: OTHER_ACCOUNT, id: OTHER_ZONE, name: "elsewhere.example" },
      ],
    });
    expect(cloudflare.requests.every(({ method }) => method === "GET")).toBe(true);
  });

  it("leaves out an account whose tunnels the key may not use", async () => {
    const cloudflare = world();
    const tunnels = new RegExp(`^/accounts/${ACCOUNT}/cfd_tunnel$`, "u");
    cloudflare.inject({ codes: [10_000], status: 403 }, { path: tunnels });
    expect(await usableZones(client(cloudflare))).toEqual({
      zones: [{ account: OTHER_ACCOUNT, id: OTHER_ZONE, name: "elsewhere.example" }],
    });
    cloudflare.inject({ codes: [10_000], status: 403 }, { path: /cfd_tunnel$/u, times: 2 });
    expect(await usableZones(client(cloudflare))).toEqual({ problem: "permission" });
  });

  it("says when the key is not one, and when it opens no web address", async () => {
    expect(await usableZones(client(world(), `${KEY}-not`))).toEqual({ problem: "key" });
    const pending = createCloudflareFake({
      accounts: [
        {
          id: ACCOUNT,
          zones: [{ id: PENDING_ZONE, name: "not-yet.example", status: "pending" }],
        },
      ],
      token: KEY,
    });
    expect(await usableZones(client(pending))).toEqual({ problem: "zones" });
  });

  it("does not blame the key when Cloudflare can't be asked", async () => {
    const cloudflare = world();
    cloudflare.inject("reset-before", { path: "/zones", times: 9 });
    await expect(usableZones(client(cloudflare))).rejects.toThrow(
      "Cloudflare could not be reached",
    );
  });
});

describe("names that are taken", () => {
  it("finds a record of any type, and no other's", async () => {
    const cloudflare = world();
    cloudflare.addRecord(ZONE, {
      content: "something else",
      name: "app.gracechurch.example",
      type: "TXT",
    });
    const names = ["app.gracechurch.example", "app-files.gracechurch.example"];
    expect(await takenNames(client(cloudflare), ZONE, names)).toEqual({ taken: [names[0]] });
    expect(await takenNames(client(cloudflare), ZONE, [names[1] ?? ""])).toEqual({ taken: [] });
    cloudflare.inject({ codes: [10_000], status: 403 }, { path: /dns_records$/u });
    expect(await takenNames(client(cloudflare), ZONE, names)).toEqual({ problem: "permission" });
  });
});

describe("the program", () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
  });
  const scripts = path.join(repositoryRoot, "deploy", "scripts");
  const run = (directory: string, args: string[], input: string, env = {}) =>
    spawnSync(process.execPath, [path.join(directory, "cloudflare-key.mjs"), ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
      input,
      timeout: 20_000,
    });

  it("reads the key from its input alone, and never says it", async () => {
    const wrong = run(scripts, ["zones"], "two words\n");
    expect(wrong).toMatchObject({ status: 0, stdout: "problem key\n" });
    for (const args of [["zones", ZONE], ["taken", "church"], ["taken", ZONE], ["other"], []]) {
      expect(run(scripts, args, KEY)).toMatchObject({ status: 2, stdout: "" });
    }
    const steered = run(scripts, ["zones"], KEY, { HTTPS_PROXY: "http://127.0.0.1:9" });
    expect(steered).toMatchObject({ status: 2, stdout: "" });
    expect(steered.stderr).not.toContain(KEY);
  });

  it("says that Cloudflare can't be asked, without a word of why", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cloudflare-key-"));
    cleanups.push(() => rm(directory, { force: true, recursive: true }));
    await cp(scripts, directory, { recursive: true });
    // A port nothing listens on, in the place of Cloudflare's address.
    const { createServer } = await import("node:net");
    const closed = createServer();
    const port = await new Promise<number>((resolve) =>
      closed.listen(0, "127.0.0.1", () => resolve((closed.address() as AddressInfo).port)),
    );
    await new Promise((resolve) => closed.close(resolve));
    const endpoint = path.join(directory, "cloudflare-endpoint.mjs");
    const source = await readFile(endpoint, "utf8");
    await writeFile(
      endpoint,
      source.replace("https://api.cloudflare.com", `https://127.0.0.1:${port}`),
    );
    expect(run(directory, ["zones"], KEY)).toMatchObject({
      status: 0,
      stderr: "",
      stdout: "problem cloudflare\n",
    });
  });
});
