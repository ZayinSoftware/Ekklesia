import { describe, expect, it, vi } from "vitest";
import {
  discardInstallationMailChange,
  HostMailError,
  INSTALLATION_MAIL_PATHS,
  parseInstallationMail,
  parseMailTestOutcome,
  readInstallationMail,
  removeInstallationMail,
  saveInstallationMail,
  sendInstallationMailTest,
} from "../src/mail-protocol.js";

/**
 * Settings → Email's transport (ADR 0107, slice S5c): every request's shape, the strict answers it
 * accepts, a write-only password, and the few fields a failure carries.
 */

const apiBaseUrl = "https://ekklesia.example.test";
const REVISION = "5f0c6c8e-3c1d-4b7a-9e2f-1a2b3c4d5e6f";
const CHANGE = "0b7c3a1e-8d2f-4e6a-a1b2-c3d4e5f60718";

function fake(response: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ init: init ?? {}, url: String(input) });
    return response();
  }) as unknown as typeof fetch;
  return { calls, config: { apiBaseUrl, fetch: fetchImplementation } };
}

const SETTINGS = {
  fromAddress: "office@example.org",
  host: "smtp.example.org",
  passwordSet: true,
  port: 587,
  security: "starttls",
  username: "office",
};

const DASHBOARD = {
  editable: true,
  revision: REVISION,
  settings: SETTINGS,
  source: "dashboard",
  status: "ready",
};

function refused(value: unknown): unknown {
  try {
    parseInstallationMail(value);
  } catch (error) {
    return error instanceof HostMailError ? error.failure.code : error;
  }
  return "accepted";
}

describe("the view", () => {
  it("accepts each source's view, and keeps only whether the mail folder has a fault", () => {
    expect(parseInstallationMail(DASHBOARD)).toEqual({ ...DASHBOARD, fault: false });
    expect(
      parseInstallationMail({
        editable: false,
        revision: null,
        settings: {
          fromAddress: "office@example.org",
          fromName: "Grace Fellowship",
          heloName: "mail.example.org",
          host: "relay.example.org",
          passwordSet: false,
          port: 25,
          security: "plaintext",
        },
        source: "host",
        status: "ready",
      }).settings?.security,
    ).toBe("plaintext");
    expect(
      parseInstallationMail({
        editable: false,
        revision: null,
        settings: null,
        source: "none",
        status: "unavailable",
      }),
    ).toEqual({
      editable: false,
      fault: false,
      revision: null,
      settings: null,
      source: "none",
      status: "unavailable",
    });
    const pending = parseInstallationMail({
      ...DASHBOARD,
      fault: "MAIL_FILE_MODE",
      pending: { changeId: CHANGE, state: "unresolved" },
      status: "pending",
    });
    expect(pending.fault).toBe(true);
    expect(pending.pending).toEqual({ changeId: CHANGE, state: "unresolved" });
    expect(
      parseInstallationMail({
        ...DASHBOARD,
        pending: { changeId: null, state: "unreadable" },
        status: "pending",
      }).pending,
    ).toEqual({ changeId: null, state: "unreadable" });
  });

  it("refuses any answer that carries a password, whatever its name", () => {
    expect(refused({ ...DASHBOARD, settings: { ...SETTINGS, password: "hunter2" } })).toBe(
      "HOST_RESPONSE_INVALID",
    );
    expect(refused({ ...DASHBOARD, password: "hunter2" })).toBe("HOST_RESPONSE_INVALID");
  });

  it("refuses anything outside the closed sets, the revision's form, or the settings' types", () => {
    for (const malformed of [
      null,
      [],
      { ...DASHBOARD, source: "file" },
      { ...DASHBOARD, status: "delivered" },
      { ...DASHBOARD, revision: "1" },
      { ...DASHBOARD, revision: REVISION.toUpperCase() },
      { ...DASHBOARD, editable: "yes" },
      { ...DASHBOARD, fault: "a path /var/lib" },
      { ...DASHBOARD, pending: { changeId: CHANGE, state: "done" } },
      { ...DASHBOARD, pending: { changeId: "x", state: "waiting" } },
      { ...DASHBOARD, pending: { state: "waiting" } },
      { ...DASHBOARD, settings: { ...SETTINGS, port: 0 } },
      { ...DASHBOARD, settings: { ...SETTINGS, port: 65536 } },
      { ...DASHBOARD, settings: { ...SETTINGS, port: 587.5 } },
      { ...DASHBOARD, settings: { ...SETTINGS, security: "ssl" } },
      { ...DASHBOARD, settings: { ...SETTINGS, passwordSet: "true" } },
      { ...DASHBOARD, settings: { ...SETTINGS, host: "" } },
      { ...DASHBOARD, settings: { ...SETTINGS, username: 7 } },
      { editable: true, revision: REVISION, settings: SETTINGS, status: "ready" },
    ]) {
      expect(refused(malformed), JSON.stringify(malformed)).toBe("HOST_RESPONSE_INVALID");
    }
  });
});

describe("the test message's answer", () => {
  it("is accepted with no code, and anything else with one", () => {
    expect(parseMailTestOutcome({ attempt: CHANGE, result: "accepted" })).toEqual({
      result: "accepted",
    });
    expect(
      parseMailTestOutcome({ attempt: CHANGE, code: "MAIL_SETTINGS_CHANGED", result: "not-sent" }),
    ).toEqual({ code: "MAIL_SETTINGS_CHANGED", result: "not-sent" });
    for (const malformed of [
      { attempt: CHANGE, code: "MAIL_REJECTED", result: "accepted" },
      { attempt: CHANGE, result: "rejected" },
      { attempt: CHANGE, result: "delivered" },
      { attempt: "1", result: "accepted" },
      { attempt: CHANGE, result: "accepted", to: "owner@example.org" },
    ]) {
      expect(() => parseMailTestOutcome(malformed), JSON.stringify(malformed)).toThrow(
        HostMailError,
      );
    }
  });
});

describe("requests", () => {
  it("send credentials, never cache, and never follow a redirect", async () => {
    const { calls, config } = fake(() => Response.json(DASHBOARD));
    await readInstallationMail(config);
    expect(calls[0]?.url).toBe(`${apiBaseUrl}${INSTALLATION_MAIL_PATHS.settings}`);
    expect(calls[0]?.init).toMatchObject({
      cache: "no-store",
      credentials: "include",
      method: "GET",
      redirect: "error",
    });
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it("saves against the revision read, keeping the password by leaving it out", async () => {
    const { calls, config } = fake(() => Response.json(DASHBOARD));
    const input = {
      fromAddress: "office@example.org",
      host: "smtp.example.org",
      port: 587,
      security: "starttls" as const,
    };
    await saveInstallationMail(config, REVISION, { ...input, password: { kind: "keep" } });
    await saveInstallationMail(config, REVISION, { ...input, password: { kind: "clear" } });
    await saveInstallationMail(config, null, {
      ...input,
      fromName: "Grace Fellowship",
      heloName: "mail.example.org",
      password: { kind: "set", value: "s3cret" },
      username: "office",
    });
    expect(calls.map((call) => call.init.method)).toEqual(["PUT", "PUT", "PUT"]);
    expect(calls[0]?.init.headers).toMatchObject({ "content-type": "application/json" });
    const bodies = calls.map((call) => JSON.parse(String(call.init.body)) as unknown);
    expect(bodies[0]).toEqual({ ...input, revision: REVISION });
    expect(bodies[0]).not.toHaveProperty("password");
    expect(bodies[1]).toEqual({ ...input, password: null, revision: REVISION });
    expect(bodies[2]).toEqual({
      ...input,
      fromName: "Grace Fellowship",
      heloName: "mail.example.org",
      password: "s3cret",
      revision: null,
      username: "office",
    });
  });

  it("removes against the revision read, and discards a change by its id", async () => {
    const { calls, config } = fake(() => Response.json(DASHBOARD));
    await removeInstallationMail(config, REVISION);
    await discardInstallationMailChange(config, CHANGE);
    await discardInstallationMailChange(config, null);
    expect(calls.map((call) => [call.init.method, new URL(call.url).pathname])).toEqual([
      ["DELETE", INSTALLATION_MAIL_PATHS.settings],
      ["POST", INSTALLATION_MAIL_PATHS.discard],
      ["POST", INSTALLATION_MAIL_PATHS.discard],
    ]);
    expect(calls.map((call) => JSON.parse(String(call.init.body)) as unknown)).toEqual([
      { revision: REVISION },
      { changeId: CHANGE },
      { changeId: null },
    ]);
  });

  it("sends the test message with no body at all: nothing about it comes from the page", async () => {
    const { calls, config } = fake(() => Response.json({ attempt: CHANGE, result: "accepted" }));
    expect(await sendInstallationMailTest(config)).toEqual({ result: "accepted" });
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.url).toBe(`${apiBaseUrl}${INSTALLATION_MAIL_PATHS.test}`);
    expect(calls[0]?.init.body).toBeUndefined();
    expect(calls[0]?.init.headers).toEqual({ accept: "application/json" });
  });
});

describe("failures", () => {
  async function failure(response: () => Response): Promise<unknown> {
    const { config } = fake(response);
    try {
      await sendInstallationMailTest(config);
    } catch (error) {
      return error instanceof HostMailError ? error.failure : error;
    }
    return undefined;
  }

  it("carry the status, the server's code, and Retry-After, and nothing else", async () => {
    expect(
      await failure(() =>
        Response.json(
          { code: "MAIL_TEST_RATE_LIMITED", detail: "smtp.example.org" },
          { headers: { "retry-after": "1500" }, status: 429 },
        ),
      ),
    ).toEqual({ code: "MAIL_TEST_RATE_LIMITED", retryAfterSeconds: 1500, status: 429 });
    expect(
      await failure(() =>
        Response.json(
          { code: "MAIL_TEST_RATE_LIMITED" },
          { headers: { "retry-after": "soon" }, status: 429 },
        ),
      ),
    ).toEqual({ code: "MAIL_TEST_RATE_LIMITED", status: 429 });
  });

  it("never take a code that isn't one", async () => {
    expect(
      await failure(() => Response.json({ code: "relay said: 535 bad password" }, { status: 503 })),
    ).toEqual({ code: "HOST_REQUEST_FAILED", status: 503 });
    expect(await failure(() => new Response("<html>", { status: 502 }))).toEqual({
      code: "HOST_REQUEST_FAILED",
      status: 502,
    });
  });

  it("say when the API couldn't be reached, or answered with something that isn't JSON", async () => {
    const unreachable = {
      apiBaseUrl,
      fetch: vi.fn(async () => {
        throw new TypeError("network down at 10.0.0.5");
      }) as unknown as typeof fetch,
    };
    await expect(readInstallationMail(unreachable)).rejects.toMatchObject({
      failure: { code: "HOST_REQUEST_FAILED", status: 0 },
      message: "The request could not be completed.",
    });
    expect(await failure(() => new Response("not json", { status: 200 }))).toEqual({
      code: "HOST_RESPONSE_INVALID",
      status: 200,
    });
  });

  it("carry no caught cause: a network error's message and address stop at the boundary", async () => {
    const leak = new TypeError("connect ECONNREFUSED 10.0.0.5:443 https://api.internal.example");
    const unreachable = {
      apiBaseUrl,
      fetch: vi.fn(async () => {
        throw leak;
      }) as unknown as typeof fetch,
    };
    const calls = [
      () => readInstallationMail(unreachable),
      () =>
        saveInstallationMail(unreachable, REVISION, {
          fromAddress: "office@example.org",
          host: "smtp.example.org",
          password: { kind: "set", value: "hunter2-secret" },
          port: 587,
          security: "starttls",
        }),
      () => removeInstallationMail(unreachable, REVISION),
      () => discardInstallationMailChange(unreachable, CHANGE),
      () => sendInstallationMailTest(unreachable),
    ];
    for (const call of calls) {
      const error = await call().then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(HostMailError);
      const mailError = error as HostMailError;
      expect(mailError.cause).toBeUndefined();
      expect("cause" in mailError).toBe(false);
      expect(mailError.failure).toEqual({ code: "HOST_REQUEST_FAILED", status: 0 });
      // Nothing the caught error said survives anywhere on what the page receives.
      const everything = [
        mailError.message,
        mailError.stack ?? "",
        JSON.stringify(mailError),
        JSON.stringify(mailError.failure),
        String(mailError),
      ].join("\n");
      for (const secret of ["ECONNREFUSED", "10.0.0.5", "api.internal.example", "hunter2"]) {
        expect(everything).not.toContain(secret);
      }
    }
  });
});
