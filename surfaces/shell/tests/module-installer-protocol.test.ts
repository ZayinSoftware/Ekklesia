import { describe, expect, it, vi } from "vitest";
import {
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
  OFFER,
  PEOPLE,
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

  it("reads what a module says about people, and nothing that it doesn't know", () => {
    const read = (people: unknown) =>
      parseModuleInstaller({ ...VIEW, found: [{ ...OFFER, people }] }).found[0];
    expect(read(PEOPLE)).toMatchObject({ people: PEOPLE });
    expect(read(null)).toMatchObject({ people: null });
    const marked = { ...PEOPLE.kinds[0], recordedLike: "sensitive" };
    expect(read({ ...PEOPLE, kinds: [marked] })).toMatchObject({ people: { kinds: [marked] } });
    const [kind] = PEOPLE.kinds;
    const [mail] = PEOPLE.services;
    const unknown = { ...PEOPLE, services: [{ ...mail, countries: "unknown" }] };
    expect(read(unknown)).toMatchObject({ people: { services: [{ countries: null }] } });
    const gone = {
      changes: ["ended"],
      id: "people:name",
      module: "People",
      name: "Name",
      part: "passesOn",
    };
    expect(read({ ...PEOPLE, ended: [gone] })).toMatchObject({ people: { ended: [gone] } });

    const { children: _children, ...silent } = PEOPLE;
    for (const people of [
      undefined,
      {},
      silent,
      { ...PEOPLE, more: [] },
      { ...PEOPLE, noticeChanges: "yes" },
      { ...PEOPLE, ended: undefined },
      { ...PEOPLE, ended: [{ ...gone, part: "purposes" }] },
      { ...PEOPLE, kinds: [{ ...kind, dataClass: "harmless" }] },
      { ...PEOPLE, kinds: [{ ...kind, days: -1 }] },
      { ...PEOPLE, kinds: [{ ...kind, recordedLike: "personal" }] },
      { ...PEOPLE, kinds: [{ ...kind, recordedLike: undefined }] },
      { ...PEOPLE, kinds: [{ ...kind, permission: "teams.view" }] },
      { ...PEOPLE, kinds: [{ ...kind, readBy: { everyone: false } }] },
      { ...PEOPLE, services: [{ ...mail, countries: ["Switzerland"] }] },
      { ...PEOPLE, services: [{ ...mail, receives: ["team"] }] },
    ]) {
      expect(() => read(people), JSON.stringify(people)).toThrow(
        "The request could not be completed.",
      );
    }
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
  it("names the module, and for an install or an update exactly what was approved", async () => {
    const { config, send } = answering({ id: REQUEST.id }, 202);
    expect(await askToInstall(config, "announcements", OFFER.digest)).toBe(REQUEST.id);
    expect(await askToUpdate(config, "countdown", UPDATE.digest)).toBe(REQUEST.id);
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
