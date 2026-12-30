import { describe, expect, it, vi } from "vitest";
import {
  HostInstallationError,
  INSTALLATION_PRESENTATION_PATH,
  INSTALLATION_SETTINGS_PATHS,
  INSTALLATION_SYSTEM_PATH,
  NEUTRAL_PRESENTATION,
  parseInstallationPresentation,
  parseInstallationSettings,
  parseInstallationSystem,
  presentationOf,
  readInstallationPresentation,
  readInstallationSettings,
  readInstallationSystem,
  removeInstallationLogo,
  SIDEBAR_CHOICES,
  saveInstallationName,
  saveInstallationSidebar,
  uploadInstallationLogo,
} from "../src/installation-protocol.js";

/**
 * The church identity's transport (ADR 0102 §9, slice S4c over S4b's routes; ADR 0133's second
 * logo): every request's shape, the strict answers it accepts, logo addresses that can only be the
 * API's own, and the few fields a failure carries.
 */

const apiBaseUrl = "https://api.example.test";
const config = { apiBaseUrl };
const DIGEST = "ab".repeat(32);
const LOGO = { mediaType: "image/svg+xml", url: `/api/v1/installation/logo/${DIGEST}` };
const COMPACT_DIGEST = "cd".repeat(32);
const COMPACT_LOGO = { mediaType: "image/png", url: `/api/v1/installation/logo/${COMPACT_DIGEST}` };

function fake(response: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ init: init ?? {}, url: String(input) });
    return response();
  }) as unknown as typeof fetch;
  return { calls, config: { apiBaseUrl, fetch: fetchImplementation } };
}

const SETTINGS = {
  compactLogo: COMPACT_LOGO,
  compactLogoRevision: 4,
  logo: LOGO,
  logoRevision: 3,
  name: "Grace Church",
  nameRevision: 2,
  sidebar: "both",
  sidebarRevision: 1,
};

function refusedPresentation(value: unknown): unknown {
  try {
    parseInstallationPresentation(config, value);
  } catch (error) {
    return error instanceof HostInstallationError ? error.failure.code : error;
  }
  return "accepted";
}

function refusedSettings(value: unknown): unknown {
  try {
    parseInstallationSettings(config, value);
  } catch (error) {
    return error instanceof HostInstallationError ? error.failure.code : error;
  }
  return "accepted";
}

describe("the presentation", () => {
  it("accepts every sidebar choice, with or without a name and either logo", () => {
    for (const sidebar of SIDEBAR_CHOICES) {
      expect(
        parseInstallationPresentation(config, {
          compactLogo: null,
          logo: null,
          name: null,
          sidebar,
        }),
      ).toEqual({
        compactLogo: null,
        logo: null,
        name: null,
        sidebar,
      });
    }
    expect(
      parseInstallationPresentation(config, {
        compactLogo: COMPACT_LOGO,
        logo: LOGO,
        name: "Grace Church",
        sidebar: "both",
      }),
    ).toEqual({
      compactLogo: { mediaType: "image/png", url: `${apiBaseUrl}${COMPACT_LOGO.url}` },
      logo: { mediaType: "image/svg+xml", url: `${apiBaseUrl}${LOGO.url}` },
      name: "Grace Church",
      sidebar: "both",
    });
    expect(
      parseInstallationPresentation(config, {
        compactLogo: COMPACT_LOGO,
        logo: null,
        name: null,
        sidebar: "logo",
      }).compactLogo?.url,
    ).toBe(`${apiBaseUrl}${COMPACT_LOGO.url}`);
  });

  it("resolves the logo's address against the API, which may be another origin", () => {
    const presentation = parseInstallationPresentation(
      { apiBaseUrl: "https://api.example.test/" },
      { compactLogo: COMPACT_LOGO, logo: LOGO, name: null, sidebar: "logo" },
    );
    expect(presentation.logo?.url).toBe(`https://api.example.test${LOGO.url}`);
    expect(presentation.compactLogo?.url).toBe(`https://api.example.test${COMPACT_LOGO.url}`);
  });

  it("refuses an answer of any other shape", () => {
    const valid = { compactLogo: null, logo: null, name: "Grace", sidebar: "name" };
    for (const value of [
      null,
      [],
      "Grace",
      {},
      { compactLogo: null, logo: null, name: "Grace" },
      // Before ADR 0133's second logo: an answer from an older server is refused, not guessed at.
      { logo: null, name: "Grace", sidebar: "name" },
      { ...valid, extra: true },
      { ...valid, name: "" },
      { ...valid, name: "   " },
      { ...valid, name: 7 },
      { ...valid, name: "x".repeat(1025) },
      { ...valid, sidebar: "brand" },
      { ...valid, sidebar: "Name" },
      { ...valid, sidebar: null },
    ]) {
      expect(refusedPresentation(value), JSON.stringify(value)).toBe("HOST_RESPONSE_INVALID");
    }
  });

  it("only takes either logo at the API's own address, by a lowercase digest, of an image type", () => {
    for (const logo of [
      { mediaType: "image/png", url: `https://elsewhere.example.test/logo/${DIGEST}` },
      {
        mediaType: "image/png",
        url: `//elsewhere.example.test/api/v1/installation/logo/${DIGEST}`,
      },
      { mediaType: "image/png", url: `javascript:alert(1)` },
      { mediaType: "image/png", url: `data:image/svg+xml,<svg/>` },
      { mediaType: "image/png", url: `/api/v1/installation/logo/${DIGEST.toUpperCase()}` },
      { mediaType: "image/png", url: `/api/v1/installation/logo/${DIGEST}?x=1` },
      { mediaType: "image/png", url: `/api/v1/installation/logo/${DIGEST.slice(2)}` },
      { mediaType: "image/png", url: `/api/v1/installation/logo/../../../${DIGEST}` },
      { mediaType: "text/html", url: LOGO.url },
      { mediaType: "image/gif", url: LOGO.url },
      { url: LOGO.url },
      { ...LOGO, digest: DIGEST },
      "/api/v1/installation/logo",
    ]) {
      expect(
        refusedPresentation({ compactLogo: null, logo, name: null, sidebar: "logo" }),
        JSON.stringify(logo),
      ).toBe("HOST_RESPONSE_INVALID");
      expect(
        refusedPresentation({ compactLogo: logo, logo: null, name: null, sidebar: "logo" }),
        JSON.stringify(logo),
      ).toBe("HOST_RESPONSE_INVALID");
    }
  });

  it("is asked for with credentials, no redirect, and revalidated by its ETag on every load", async () => {
    const { calls, config: faked } = fake(() =>
      Response.json({ compactLogo: null, logo: null, name: "Grace", sidebar: "hidden" }),
    );

    expect(await readInstallationPresentation(faked)).toEqual({
      compactLogo: null,
      logo: null,
      name: "Grace",
      sidebar: "hidden",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${apiBaseUrl}${INSTALLATION_PRESENTATION_PATH}`);
    expect(calls[0]?.init).toMatchObject({
      cache: "no-cache",
      credentials: "include",
      method: "GET",
      redirect: "error",
    });
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it("is neutral until the server answers, and says that it isn't known (ADR 0144)", () => {
    expect(NEUTRAL_PRESENTATION).toEqual({
      compactLogo: null,
      logo: null,
      name: null,
      sidebar: "name",
      unknown: true,
    });
    // An answer with nothing set is known: the product may stand in for it.
    expect(
      parseInstallationPresentation(config, {
        compactLogo: null,
        logo: null,
        name: null,
        sidebar: "name",
      }).unknown,
    ).toBeUndefined();
    expect(Object.isFrozen(NEUTRAL_PRESENTATION)).toBe(true);
  });
});

describe("the settings", () => {
  it("accepts the owner's view, with a revision for each field", () => {
    const settings = parseInstallationSettings(config, SETTINGS);
    expect(settings).toEqual({
      ...SETTINGS,
      compactLogo: { mediaType: "image/png", url: `${apiBaseUrl}${COMPACT_LOGO.url}` },
      logo: { mediaType: "image/svg+xml", url: `${apiBaseUrl}${LOGO.url}` },
    });
    expect(presentationOf(settings)).toEqual({
      compactLogo: settings.compactLogo,
      logo: settings.logo,
      name: "Grace Church",
      sidebar: "both",
    });
  });

  it("refuses an answer of any other shape", () => {
    for (const value of [
      { ...SETTINGS, nameRevision: undefined },
      { ...SETTINGS, nameRevision: -1 },
      { ...SETTINGS, logoRevision: 1.5 },
      { ...SETTINGS, compactLogoRevision: undefined },
      { ...SETTINGS, compactLogoRevision: -1 },
      { ...SETTINGS, compactLogo: undefined },
      { ...SETTINGS, sidebarRevision: "1" },
      { ...SETTINGS, sidebarRevision: Number.MAX_SAFE_INTEGER + 1 },
      { ...SETTINGS, revision: 1 },
      { logo: null, name: null, sidebar: "name" },
    ]) {
      expect(refusedSettings(value), JSON.stringify(value)).toBe("HOST_RESPONSE_INVALID");
    }
  });

  it("reads the settings with credentials, no cache and no redirect", async () => {
    const { calls, config: faked } = fake(() => Response.json(SETTINGS));

    await readInstallationSettings(faked);

    expect(calls[0]?.url).toBe(`${apiBaseUrl}${INSTALLATION_SETTINGS_PATHS.settings}`);
    expect(calls[0]?.init).toMatchObject({
      cache: "no-store",
      credentials: "include",
      method: "GET",
      redirect: "error",
    });
  });

  it("saves the name and the sidebar choice as JSON, each against its own revision", async () => {
    const { calls, config: faked } = fake(() => Response.json(SETTINGS));

    await saveInstallationName(faked, 2, "Grace Church");
    await saveInstallationName(faked, 3, null);
    await saveInstallationSidebar(faked, 1, "hidden");

    expect(calls.map((call) => [call.init.method, call.url, call.init.body])).toEqual([
      [
        "PUT",
        `${apiBaseUrl}/api/v1/installation/settings/name`,
        '{"name":"Grace Church","revision":2}',
      ],
      ["PUT", `${apiBaseUrl}/api/v1/installation/settings/name`, '{"name":null,"revision":3}'],
      [
        "PUT",
        `${apiBaseUrl}/api/v1/installation/settings/sidebar`,
        '{"revision":1,"sidebar":"hidden"}',
      ],
    ]);
    for (const call of calls) {
      expect(call.init).toMatchObject({
        cache: "no-store",
        credentials: "include",
        headers: { accept: "application/json", "content-type": "application/json" },
        redirect: "error",
      });
    }
  });

  it("uploads the logo file itself, typed as it is, with the revision in the address", async () => {
    const { calls, config: faked } = fake(() => Response.json(SETTINGS));
    const file = new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], {
      type: "image/svg+xml",
    });

    await uploadInstallationLogo(faked, "logo", 3, file, "image/svg+xml");
    await uploadInstallationLogo(faked, "compactLogo", 4, file, "image/svg+xml");

    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/installation/settings/logo?revision=3`);
    expect(calls[1]?.url).toBe(
      `${apiBaseUrl}/api/v1/installation/settings/compact-logo?revision=4`,
    );
    expect(calls[1]?.init.headers).toEqual(calls[0]?.init.headers);
    expect(calls[0]?.init.method).toBe("PUT");
    expect(calls[0]?.init.body).toBe(file);
    expect(calls[0]?.init.headers).toEqual({
      accept: "application/json",
      "content-type": "image/svg+xml",
    });
  });

  it("removes either logo against its own revision", async () => {
    const { calls, config: faked } = fake(() =>
      Response.json({ ...SETTINGS, compactLogo: null, logo: null }),
    );

    expect((await removeInstallationLogo(faked, "logo", 3)).logo).toBeNull();
    expect([calls[0]?.init.method, calls[0]?.url, calls[0]?.init.body]).toEqual([
      "DELETE",
      `${apiBaseUrl}/api/v1/installation/settings/logo`,
      '{"revision":3}',
    ]);
    expect((await removeInstallationLogo(faked, "compactLogo", 4)).compactLogo).toBeNull();
    expect([calls[1]?.init.method, calls[1]?.url, calls[1]?.init.body]).toEqual([
      "DELETE",
      `${apiBaseUrl}/api/v1/installation/settings/compact-logo`,
      '{"revision":4}',
    ]);
  });
});

describe("a failure", () => {
  async function failure(response: () => Response | Promise<Response>) {
    const { config: faked } = fake(response);
    try {
      await saveInstallationName(faked, 0, "Grace");
    } catch (error) {
      return error;
    }
    throw new Error("expected a failure");
  }

  it("carries the status, the server's code and its refusal code, and nothing else", async () => {
    const error = await failure(() =>
      Response.json(
        {
          code: "INSTALLATION_NAME_INVALID",
          message: "secret detail",
          refusal: "INSTALLATION_NAME_TOO_LONG",
        },
        { status: 400 },
      ),
    );

    expect(error).toBeInstanceOf(HostInstallationError);
    const refused = error as HostInstallationError;
    expect(refused.failure).toEqual({
      code: "INSTALLATION_NAME_INVALID",
      refusal: "INSTALLATION_NAME_TOO_LONG",
      status: 400,
    });
    expect(refused.message).toBe("The request could not be completed.");
    expect(refused.cause).toBeUndefined();
    expect(refused.stack).toBe("HostInstallationError: The request could not be completed.");
    expect(JSON.stringify(refused.failure)).not.toContain("secret");
  });

  it("keeps no code or refusal that isn't the server's own form", async () => {
    const error = (await failure(() =>
      Response.json({ code: "not a code", refusal: "INSTALLATION_LOGO_UNSAFE" }, { status: 400 }),
    )) as HostInstallationError;
    expect(error.failure).toEqual({ code: "HOST_REQUEST_FAILED", status: 400 });

    const odd = (await failure(() =>
      Response.json({ code: "INSTALLATION_LOGO_INVALID", refusal: "<b>x</b>" }, { status: 400 }),
    )) as HostInstallationError;
    expect(odd.failure).toEqual({ code: "INSTALLATION_LOGO_INVALID", status: 400 });
  });

  it("is a proxy's page, a lost connection, or an unreadable success, with no cause attached", async () => {
    const proxy = (await failure(
      () => new Response("<html>Bad gateway</html>", { status: 502 }),
    )) as HostInstallationError;
    expect(proxy.failure).toEqual({ code: "HOST_REQUEST_FAILED", status: 502 });

    const lost = (await failure(() => {
      throw new TypeError("Failed to fetch https://api.example.test/secret");
    })) as HostInstallationError;
    expect(lost.failure).toEqual({ code: "HOST_REQUEST_FAILED", status: 0 });
    expect(lost.cause).toBeUndefined();
    expect(String(lost.stack)).not.toContain("secret");

    const unreadable = (await failure(
      () => new Response("not json", { status: 200 }),
    )) as HostInstallationError;
    expect(unreadable.failure).toEqual({ code: "HOST_RESPONSE_INVALID", status: 200 });

    const malformed = (await failure(() =>
      Response.json({ name: "Grace" }),
    )) as HostInstallationError;
    expect(malformed.failure).toEqual({ code: "HOST_RESPONSE_INVALID", status: 200 });
  });

  it("lets an abort through as itself", async () => {
    const controller = new AbortController();
    const { config: faked } = fake(() => {
      throw new DOMException("aborted", "AbortError");
    });
    controller.abort();

    await expect(readInstallationPresentation(faked, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});

describe("Settings → System (ADR 0130)", () => {
  const SYSTEM = {
    backups: { lastSuccessAt: "2026-12-20T03:15:00Z", state: "backed-up" },
    certificates: { state: "ok", validUntil: "2027-03-01T00:00:00Z" },
    channel: "release",
    modules: [
      {
        id: "signage",
        name: "Signage",
        restartRequired: false,
        state: "running",
        version: "0.3.0",
      },
    ],
    setup: false,
    version: "0.2.11",
  };

  function refusedSystem(value: unknown): unknown {
    try {
      parseInstallationSystem(value);
    } catch (error) {
      return error instanceof HostInstallationError ? error.failure.code : error;
    }
    return "accepted";
  }

  it("accepts the owner's view, and each fact without its date", () => {
    expect(parseInstallationSystem(SYSTEM)).toEqual(SYSTEM);
    for (const [backups, certificates] of [
      [{ state: "not-reported" }, { state: "not-reported" }],
      [{ state: "not-set-up" }, { state: "attention" }],
      [{ state: "place-set" }, { state: "attention", validUntil: "2026-12-21T00:00:00Z" }],
      [{ state: "first-running" }, { state: "ok" }],
      [{ problem: "backup", state: "failed" }, { state: "ok" }],
      [{ problem: "check", state: "overdue" }, { state: "ok" }],
      [{ state: "unreadable" }, { state: "attention" }],
    ] as const) {
      expect(refusedSystem({ ...SYSTEM, backups, certificates })).toBe("accepted");
    }
    expect(refusedSystem({ ...SYSTEM, channel: "development", modules: [] })).toBe("accepted");
  });

  it("refuses an answer of any other shape", () => {
    const module = SYSTEM.modules[0];
    for (const value of [
      null,
      [],
      { ...SYSTEM, extra: true },
      { ...SYSTEM, setup: "yes" },
      { ...SYSTEM, channel: "nightly" },
      { ...SYSTEM, version: "" },
      { ...SYSTEM, version: "x".repeat(201) },
      { ...SYSTEM, modules: {} },
      { ...SYSTEM, modules: [{ ...module, state: "starting" }] },
      { ...SYSTEM, modules: [{ ...module, restartRequired: "no" }] },
      { ...SYSTEM, modules: [{ ...module, path: "/srv/modules/signage" }] },
      { ...SYSTEM, backups: { state: "fine" } },
      { ...SYSTEM, backups: { state: "backed-up", run: "20261220T031500Z" } },
      { ...SYSTEM, backups: { lastSuccessAt: "2026-12-20 03:15", state: "backed-up" } },
      { ...SYSTEM, backups: { state: "failed" } },
      { ...SYSTEM, backups: { problem: "share", state: "failed" } },
      { ...SYSTEM, backups: { problem: "check", state: "backed-up" } },
      { ...SYSTEM, certificates: { state: "not-set-up" } },
      { ...SYSTEM, certificates: { state: "ok", validUntil: "2027-03-01T00:00:00+01:00" } },
    ]) {
      expect(refusedSystem(value), JSON.stringify(value)).toBe("HOST_RESPONSE_INVALID");
    }
  });

  it("is read with credentials, no cache and no redirect", async () => {
    const { calls, config: faked } = fake(() => Response.json(SYSTEM));
    await expect(readInstallationSystem(faked)).resolves.toEqual(SYSTEM);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${apiBaseUrl}${INSTALLATION_SYSTEM_PATH}`);
    expect(calls[0]?.init).toMatchObject({
      cache: "no-store",
      credentials: "include",
      method: "GET",
      redirect: "error",
    });
  });

  it("carries a refusal as its status alone", async () => {
    const { config: faked } = fake(() =>
      Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 }),
    );
    await expect(readInstallationSystem(faked)).rejects.toMatchObject({
      failure: { code: "AUTHORIZATION_DENIED", status: 403 },
    });
  });
});
