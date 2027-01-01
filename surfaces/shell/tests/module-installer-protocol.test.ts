import { describe, expect, it, vi } from "vitest";
import {
  askToGoBack,
  askToInstall,
  askToLook,
  askToRemove,
  askToRestart,
  askToUpdate,
  parseModuleInstaller,
  parseModuleRequest,
  readModuleInstaller,
  readModuleRequest,
  setModuleEnabled,
} from "../src/module-installer-protocol.js";
import {
  INSTALLED,
  LAST_VERSION,
  OFFER,
  REQUEST,
  SERVICE,
  UPDATE,
  VIEW,
} from "./support/module-installer.js";

/**
 * What Discover and Installed read and ask (ADR 0143). That the API really answers this is proven
 * against its own routes, in `apps/api/tests/module-installer-routes.test.ts`.
 */

const apiBaseUrl = "https://dashboard.example.test";

function answering(body: unknown, status = 200) {
  const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    Response.json(body, { status }),
  );
  return { config: { apiBaseUrl, fetch: send as unknown as typeof fetch }, send };
}

describe("reading", () => {
  it("reads the modules there are, and a request, from the API's own address", async () => {
    const { config, send } = answering(VIEW);
    const view = await readModuleInstaller(config);
    expect(view.installed.map(({ id }) => id)).toEqual(["countdown", "signage"]);
    expect(view.found.map(({ state }) => state)).toEqual([
      "ready",
      "needs-module",
      "needs-platform",
      "needs-release",
    ]);
    expect(send).toHaveBeenCalledWith(
      `${apiBaseUrl}/api/v1/module-installer`,
      expect.objectContaining({ cache: "no-store", credentials: "include", redirect: "error" }),
    );

    const request = answering(REQUEST);
    expect(await readModuleRequest(request.config, REQUEST.id)).toEqual(REQUEST);
    expect(String(request.send.mock.calls[0]?.[0])).toBe(
      `${apiBaseUrl}/api/v1/module-installer/requests/${REQUEST.id}`,
    );
  });

  it("reads an update, and which of what it can do is new", () => {
    const [module] = parseModuleInstaller({
      ...VIEW,
      installed: [{ ...INSTALLED.countdown, update: UPDATE }],
    }).installed;
    expect(module?.update).toEqual({
      ...UPDATE,
      access: [
        { isNew: true, kind: "names" },
        { id: "signage", isNew: false, kind: "module", name: "Signage", required: false },
      ],
    });
  });

  it("reads what a module's last update left to go back to, and whether its next one will", () => {
    const [countdown, signage] = parseModuleInstaller({
      ...VIEW,
      installed: [
        { ...INSTALLED.countdown, back: LAST_VERSION, update: { ...UPDATE, back: true } },
        { ...INSTALLED.signage, update: UPDATE },
      ],
    }).installed;
    expect([countdown?.back, countdown?.update?.back]).toEqual([LAST_VERSION, true]);
    expect([signage?.back, signage?.update?.back]).toEqual([null, false]);
  });

  it("reads a module that an update of the system left behind, and what was found of it since", () => {
    const rota = { id: "rota", name: "Rota", version: "0.4.0" };
    const { left } = parseModuleInstaller({
      ...VIEW,
      left: [
        { ...rota, found: { ...rota, state: "needs-release", version: "0.5.0" } },
        { ...rota, found: null, icon: "calendar", id: "songs" },
        { ...rota, found: { ...OFFER, id: "teams" }, id: "teams" },
      ],
    });
    expect(left.map(({ found, id }) => [id, found?.state])).toEqual([
      ["rota", "needs-release"],
      ["songs", undefined],
      ["teams", "ready"],
    ]);
    expect(left[1]).toEqual({ ...rota, found: null, icon: "calendar", id: "songs" });
  });

  it("reads the services outside that a module says it talks to", () => {
    const [offer] = parseModuleInstaller({
      ...VIEW,
      found: [{ ...OFFER, access: [SERVICE] }],
    }).found;
    expect(offer).toMatchObject({
      access: [
        { id: "video", kind: "service", name: "Example Video", purpose: "Shows your videos." },
      ],
    });
  });

  it("refuses an answer that isn't exactly one", () => {
    const { owner: _owner, ...ownerless } = VIEW;
    const updated = (change: object) => ({
      ...VIEW,
      installed: [{ ...INSTALLED.signage, update: { ...UPDATE, ...change } }],
    });
    const broken: readonly unknown[] = [
      undefined,
      null,
      [],
      ownerless,
      { ...VIEW, more: true },
      { ...VIEW, lookedAt: "yesterday" },
      { ...VIEW, installed: [{ ...INSTALLED.signage, state: "asleep" }] },
      { ...VIEW, installed: [{ ...INSTALLED.signage, neededBy: ["countdown"] }] },
      updated({ access: [{ kind: "names" }] }),
      updated({ access: [null] }),
      updated({ migrations: "none" }),
      updated({ back: undefined }),
      updated({ back: LAST_VERSION }),
      { ...VIEW, installed: [{ ...INSTALLED.signage, back: undefined }] },
      { ...VIEW, installed: [{ ...INSTALLED.signage, back: true }] },
      { ...VIEW, installed: [{ ...INSTALLED.signage, back: { ...LAST_VERSION, until: "once" } }] },
      {
        ...VIEW,
        installed: [{ ...INSTALLED.signage, back: { ...LAST_VERSION, accessReturns: "some" } }],
      },
      {
        ...VIEW,
        installed: [{ ...INSTALLED.signage, back: { ...LAST_VERSION, accessWaits: undefined } }],
      },
      { ...VIEW, installed: [{ ...INSTALLED.signage, back: { ...LAST_VERSION, access: [] } }] },
      // It is a link: nothing but a web address.
      updated({ repository: "javascript:alert(1)" }),
      updated({ repository: "example-org/signage" }),
      { ...VIEW, found: [{ ...OFFER, state: "free" }] },
      { ...VIEW, installed: [{ ...INSTALLED.signage, accessGiven: "everyone" }] },
      { ...VIEW, installed: [{ ...INSTALLED.signage, accessWaits: undefined }] },
      { ...VIEW, found: [{ ...OFFER, accessReturns: true }] },
      { ...VIEW, found: [{ ...OFFER, accessWaits: "some" }] },
      { ...VIEW, found: [{ ...OFFER, digest: undefined }] },
      { ...VIEW, found: [{ ...OFFER, access: [{ kind: "everything" }] }] },
      { ...VIEW, found: [{ ...OFFER, access: [{ kind: "module", module: "signage" }] }] },
      { ...VIEW, found: [{ ...OFFER, access: [{ ...SERVICE, purpose: undefined }] }] },
      { ...VIEW, found: [{ ...OFFER, access: [{ ...SERVICE, address: "video.example.org" }] }] },
      { ...VIEW, found: [{ ...OFFER, migrations: -1 }] },
      { ...VIEW, open: { ...REQUEST, state: "paused" } },
      { ...VIEW, left: undefined },
      { ...VIEW, left: [{ id: "rota", name: "Rota", version: "0.4.0" }] },
      { ...VIEW, left: [{ found: { state: "gone" }, id: "rota", name: "Rota", version: "0.4.0" }] },
    ];
    for (const value of broken) {
      expect(() => parseModuleInstaller(value), JSON.stringify(value)).toThrow(
        "The request could not be completed.",
      );
    }
    for (const value of [null, { ...REQUEST, verb: "explode" }, { ...REQUEST, at: 5 }]) {
      expect(() => parseModuleRequest(value)).toThrow("The request could not be completed.");
    }
  });

  it("takes a step or a reason it doesn't know, which has words of its own", () => {
    expect(parseModuleRequest({ ...REQUEST, reason: "TOO_WARM", step: "pondering" })).toMatchObject(
      { reason: "TOO_WARM", step: "pondering" },
    );
  });
});

describe("asking", () => {
  it("names the module, and exactly what was approved where there is a version to it", async () => {
    const { config, send } = answering({ id: REQUEST.id }, 202);
    expect(await askToInstall(config, "announcements", OFFER.digest)).toBe(REQUEST.id);
    expect(await askToUpdate(config, "countdown", UPDATE.digest)).toBe(REQUEST.id);
    expect(await askToGoBack(config, "countdown", LAST_VERSION.digest)).toBe(REQUEST.id);
    expect(await askToRemove(config, "countdown")).toBe(REQUEST.id);
    expect(await askToRestart(config, "countdown")).toBe(REQUEST.id);
    expect(await askToLook(config)).toBe(REQUEST.id);
    expect(
      send.mock.calls.map(([input, init]) => [
        init?.method,
        new URL(String(input)).pathname,
        init?.body,
      ]),
    ).toEqual([
      [
        "POST",
        "/api/v1/module-installer/modules/announcements/install",
        JSON.stringify({ digest: OFFER.digest }),
      ],
      [
        "POST",
        "/api/v1/module-installer/modules/countdown/update",
        JSON.stringify({ digest: UPDATE.digest }),
      ],
      [
        "POST",
        "/api/v1/module-installer/modules/countdown/back",
        JSON.stringify({ digest: LAST_VERSION.digest }),
      ],
      ["POST", "/api/v1/module-installer/modules/countdown/remove", "{}"],
      ["POST", "/api/v1/module-installer/modules/countdown/restart", "{}"],
      ["POST", "/api/v1/module-installer/look", "{}"],
    ]);
  });

  it("turns a module on or off, and says whether the server must start again", async () => {
    const { config, send } = answering({ id: "countdown", restartRequired: true });
    expect(await setModuleEnabled(config, "countdown", false)).toBe(true);
    expect(send).toHaveBeenCalledWith(
      `${apiBaseUrl}/api/v1/module-lifecycle/countdown/enabled`,
      expect.objectContaining({ body: JSON.stringify({ enabled: false }), method: "PUT" }),
    );
  });

  it("carries a refusal's code and nothing else", async () => {
    const { config } = answering({ code: "OFFER_CHANGED", path: "/var/lib/x" }, 409);
    await expect(askToInstall(config, "announcements", OFFER.digest)).rejects.toMatchObject({
      failure: { code: "OFFER_CHANGED", status: 409 },
    });
  });
});
