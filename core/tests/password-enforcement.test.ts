import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APIError } from "better-auth/api";
import { verifyPassword } from "better-auth/crypto";
import { describe, expect, it, vi } from "vitest";
import {
  PASSWORD_SETTING_PATHS,
  type PasswordCheckDegradedEvent,
  type PasswordRefusalEvent,
  passwordPolicyEmailAndPasswordOptions,
  TIMING_ONLY_HASH_PATHS,
} from "../src/identity/password-enforcement.js";
import {
  evaluateNewPasswordForHandoff,
  type PasswordInstallationContext,
} from "../src/identity/password-policy.js";
import {
  type PasswordBreachChecker,
  type PasswordBreachOutcome,
  type PasswordHandoff,
  runWithPasswordHandoff,
} from "../src/password-breach/index.js";
import { BUNDLED_PASSWORD_LIST_LOCATION } from "../src/password-list/index.js";

/**
 * The seam (ADR 0101 §2) and its context resolution (§2a), with Better Auth's endpoint context
 * stubbed. The same seam against real Better Auth and PostgreSQL is proved in
 * `apps/api/tests/password-policy.integration.ts`.
 */

const INSTALLATION: PasswordInstallationContext = {
  churchName: { state: "not-configured" },
  domains: { state: "present", value: ["church.example.org"] },
};

const STRONG = "tangerine bicycle lantern";
/** A password on the bundled list that §5's rules accept (chosen independently of the measurement). */
const LISTED = "manchesterunited";
const PAT = { email: "pat.smith@example.org", id: "acct-pat", name: "Pat Smith" };

interface Stub {
  readonly path?: string;
  readonly body?: unknown;
  readonly query?: unknown;
  readonly headers?: Record<string, string>;
  readonly session?: {
    readonly user?: { readonly id?: unknown };
    readonly session?: { readonly id?: unknown };
  };
  readonly findVerificationValue?: (identifier: string) => Promise<unknown>;
  readonly findUserById?: (id: string) => Promise<unknown>;
}

function endpoint(stub: Stub | undefined): () => unknown {
  if (stub === undefined) {
    return () => undefined;
  }
  return () => ({
    body: stub.body,
    context: {
      internalAdapter: {
        findUserById: stub.findUserById ?? (async (id: string) => (id === PAT.id ? PAT : null)),
        findVerificationValue:
          stub.findVerificationValue ??
          (async (identifier: string) =>
            identifier === "reset-password:good-token" ? { value: PAT.id } : null),
      },
      session: stub.session ?? null,
    },
    path: stub.path,
    query: stub.query,
    request: new Request("https://church.example.org/api/auth/x", { headers: stub.headers ?? {} }),
  });
}

function seam(
  stub: Stub | undefined,
  options: {
    readonly reports?: PasswordRefusalEvent[];
    readonly degraded?: PasswordCheckDegradedEvent[];
    readonly passwordListLocation?: URL;
    readonly breachChecker?: PasswordBreachChecker;
  } = {},
) {
  return passwordPolicyEmailAndPasswordOptions({
    endpointContext: endpoint(stub),
    installation: INSTALLATION,
    reportDegraded: (event) => options.degraded?.push(event),
    reportRefusal: (event) => options.reports?.push(event),
    requestContext: () => ({ correlationId: "request-1" }),
    ...(options.passwordListLocation === undefined
      ? {}
      : { passwordListLocation: options.passwordListLocation }),
    ...(options.breachChecker === undefined ? {} : { breachChecker: options.breachChecker }),
  }).password.hash;
}

async function failure(promise: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(APIError);
    const apiError = error as APIError;
    return {
      code: (apiError.body as { code?: unknown } | undefined)?.code,
      status: apiError.statusCode,
    };
  }
  throw new Error("expected a refusal");
}

describe("the options builder (ADR 0101 §2, §3)", () => {
  it("sets Better Auth's outer bounds, 15 and 512 code units, and the seam", () => {
    const options = passwordPolicyEmailAndPasswordOptions({ installation: INSTALLATION });
    expect(options.minPasswordLength).toBe(15);
    expect(options.maxPasswordLength).toBe(512);
    expect(typeof options.password.hash).toBe("function");
  });
});

describe("classification by endpoint (ADR 0101 §2)", () => {
  it("passes sign-in's timing hash through unevaluated, whatever the password", async () => {
    const hash = await seam({ path: "/sign-in/email" })("short");
    expect(await verifyPassword({ hash, password: "short" })).toBe(true);
  });

  it("refuses a call with no endpoint context, with the generic 503", async () => {
    expect(await failure(seam(undefined)(STRONG))).toEqual({
      code: "PASSWORD_CHECK_FAILED",
      status: 503,
    });
  });

  it("refuses a call outside any endpoint, read through Better Auth's own context, not a stub", async () => {
    // No `endpointContext` override: the seam reads Better Auth's real endpoint context, which is
    // empty outside an endpoint, so nothing is hashed.
    const hash = passwordPolicyEmailAndPasswordOptions({ installation: INSTALLATION }).password
      .hash;
    expect(await failure(hash(STRONG))).toEqual({ code: "PASSWORD_CHECK_FAILED", status: 503 });
  });

  it.each([
    "/admin/set-user-password",
    "/email-otp/reset-password",
    "/update-user",
  ])("refuses an unclassified path %s, never hashing unchecked", async (pathName) => {
    expect(await failure(seam({ path: pathName })(STRONG))).toEqual({
      code: "PASSWORD_CHECK_FAILED",
      status: 503,
    });
  });

  it("refuses a path-less call, as the server-only setPassword makes", async () => {
    expect(await failure(seam({ body: {} })(STRONG))).toEqual({
      code: "PASSWORD_CHECK_FAILED",
      status: 503,
    });
  });

  it("evaluates exactly the setting paths, and passes through exactly the timing path", () => {
    expect([...PASSWORD_SETTING_PATHS]).toEqual([
      "/sign-up/email",
      "/reset-password",
      "/change-password",
    ]);
    expect([...TIMING_ONLY_HASH_PATHS]).toEqual(["/sign-in/email"]);
  });
});

describe("authoritative Account context (ADR 0101 §2a)", () => {
  it("sign-up: the body's email and name; a refusal is a 400 with the policy's code", async () => {
    const reports: PasswordRefusalEvent[] = [];
    const hash = seam(
      { body: { email: "Pat.Smith@Example.org", name: "Pat Smith" }, path: "/sign-up/email" },
      { reports },
    );
    expect(await failure(hash("PatSmith2015!!!"))).toEqual({
      code: "PASSWORD_PREDICTABLE",
      status: 400,
    });
    expect(reports).toEqual([
      {
        actor: { kind: "anonymous" },
        correlationId: "request-1",
        path: "/sign-up/email",
        reason: "predictable",
      },
    ]);
    expect(await verifyPassword({ hash: await hash(STRONG), password: STRONG })).toBe(true);
  });

  it("sign-up: a body without a string email fails closed", async () => {
    expect(
      await failure(seam({ body: { name: "No Email" }, path: "/sign-up/email" })(STRONG)),
    ).toEqual({
      code: "PASSWORD_CHECK_FAILED",
      status: 503,
    });
  });

  it("reset: the Account the token names, through the adapter, from the body or the query", async () => {
    const reports: PasswordRefusalEvent[] = [];
    const fromBody = seam({ body: { token: "good-token" }, path: "/reset-password" }, { reports });
    expect(await failure(fromBody("pat.smith.2015!!"))).toEqual({
      code: "PASSWORD_PREDICTABLE",
      status: 400,
    });
    expect(reports[0]?.subjectAccountId).toBe(PAT.id);
    const fromQuery = seam({ body: {}, path: "/reset-password", query: { token: "good-token" } });
    expect(await failure(fromQuery("pat.smith.2015!!"))).toEqual({
      code: "PASSWORD_PREDICTABLE",
      status: 400,
    });
    expect(await verifyPassword({ hash: await fromQuery(STRONG), password: STRONG })).toBe(true);
  });

  it.each([
    ["a token that no longer resolves", { body: { token: "spent-token" } }],
    ["no token at all", { body: {} }],
    [
      "a verification lookup that throws",
      {
        body: { token: "good-token" },
        findVerificationValue: async () => {
          throw new Error("connection refused at db.internal:5432");
        },
      },
    ],
    [
      "an Account row that can't be read",
      { body: { token: "good-token" }, findUserById: async () => null },
    ],
    [
      "an Account row for a different Account",
      { body: { token: "good-token" }, findUserById: async () => ({ ...PAT, id: "acct-other" }) },
    ],
  ])("reset: %s fails closed, and reports nothing", async (_label, stub) => {
    const reports: PasswordRefusalEvent[] = [];
    const result = await failure(seam({ path: "/reset-password", ...stub }, { reports })(STRONG));
    expect(result).toEqual({ code: "PASSWORD_CHECK_FAILED", status: 503 });
    expect(reports).toEqual([]);
  });

  it("change: the session's Account, re-read from its row, and the session as actor", async () => {
    const reports: PasswordRefusalEvent[] = [];
    const findUserById = vi.fn(async (id: string) => (id === PAT.id ? PAT : null));
    const hash = seam(
      {
        findUserById,
        path: "/change-password",
        session: { session: { id: "session-9" }, user: { id: PAT.id } },
      },
      { reports },
    );
    expect(await failure(hash("Smith Pat Smith 2015"))).toEqual({
      code: "PASSWORD_PREDICTABLE",
      status: 400,
    });
    expect(findUserById).toHaveBeenCalledWith(PAT.id);
    expect(reports[0]).toMatchObject({
      actor: { id: PAT.id, kind: "account", sessionId: "session-9" },
      subjectAccountId: PAT.id,
    });
  });

  it("change: no session fails closed", async () => {
    expect(await failure(seam({ path: "/change-password" })(STRONG))).toEqual({
      code: "PASSWORD_CHECK_FAILED",
      status: 503,
    });
  });
});

describe("the common-password list at the seam (ADR 0101 §4)", () => {
  const RESET = { body: { token: "good-token" }, path: "/reset-password" };

  it("refuses a listed password with PASSWORD_COMMON, reported as common", async () => {
    const reports: PasswordRefusalEvent[] = [];
    expect(await failure(seam(RESET, { reports })(LISTED))).toEqual({
      code: "PASSWORD_COMMON",
      status: 400,
    });
    expect(reports.map((report) => report.reason)).toEqual(["common"]);
  });

  it("fails closed when the list is damaged: no hash, no report, and sign-in unaffected", async () => {
    const directory = mkdtempSync(join(tmpdir(), "password-list-seam-"));
    try {
      const damaged = join(directory, "common-passwords.bin");
      const bytes = readFileSync(BUNDLED_PASSWORD_LIST_LOCATION);
      bytes[bytes.length - 1] = (bytes[bytes.length - 1] as number) ^ 0xff;
      writeFileSync(damaged, bytes);
      const location = pathToFileURL(damaged);
      const reports: PasswordRefusalEvent[] = [];
      for (const candidate of [STRONG, "short"]) {
        expect(
          await failure(seam(RESET, { passwordListLocation: location, reports })(candidate)),
        ).toEqual({ code: "PASSWORD_CHECK_FAILED", status: 503 });
      }
      expect(reports).toEqual([]);
      // Sign-in's timing hash never reads the list.
      const hash = await seam(
        { path: "/sign-in/email" },
        { passwordListLocation: location },
      )("any existing password");
      expect(await verifyPassword({ hash, password: "any existing password" })).toBe(true);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});

describe("the breach check at the seam (ADR 0101 §6, §7)", () => {
  const RESET = { body: { token: "good-token" }, path: "/reset-password" };
  const checker = (outcome: () => Promise<PasswordBreachOutcome>) => ({ check: vi.fn(outcome) });

  it("reports a degraded check once, as degraded and not refused, and sets the password", async () => {
    const reports: PasswordRefusalEvent[] = [];
    const degraded: PasswordCheckDegradedEvent[] = [];
    const breachChecker = checker(async () => ({ cause: "timeout", kind: "degraded" }));
    const hash = await seam(RESET, { breachChecker, degraded, reports })(STRONG);
    expect(await verifyPassword({ hash, password: STRONG })).toBe(true);
    expect(reports).toEqual([]);
    expect(degraded).toEqual([
      {
        actor: { kind: "anonymous" },
        cause: "timeout",
        correlationId: "request-1",
        path: "/reset-password",
        subjectAccountId: PAT.id,
      },
    ]);
  });

  it("refuses a found password as compromised, recorded as a refusal only", async () => {
    const reports: PasswordRefusalEvent[] = [];
    const degraded: PasswordCheckDegradedEvent[] = [];
    const breachChecker = checker(async () => ({ kind: "found" }));
    expect(await failure(seam(RESET, { breachChecker, degraded, reports })(STRONG))).toEqual({
      code: "PASSWORD_COMPROMISED",
      status: 400,
    });
    expect(reports.map((report) => report.reason)).toEqual(["compromised"]);
    expect(degraded).toEqual([]);
  });

  it("never lets a failing checker stop a reset: it sets the password and reports one degraded check", async () => {
    for (const breachChecker of [
      {
        check: () => {
          throw new Error("a bug in a checker");
        },
      },
      { check: () => Promise.reject(new Error("a rejected check")) },
    ] as PasswordBreachChecker[]) {
      const degraded: PasswordCheckDegradedEvent[] = [];
      const hash = await seam(RESET, { breachChecker, degraded })(STRONG);
      expect(await verifyPassword({ hash, password: STRONG })).toBe(true);
      expect(degraded.map((event) => event.cause)).toEqual(["unavailable"]);
    }
  });

  it("reuses an early check's handoff, asking nothing, and reports its degraded outcome once", async () => {
    const early = checker(async () => ({ cause: "unavailable", kind: "degraded" }));
    const { handoff } = await evaluateNewPasswordForHandoff(
      STRONG,
      { account: PAT, installation: INSTALLATION },
      { breachChecker: early },
    );
    const breachChecker = checker(async () => ({ kind: "found" }));
    const degraded: PasswordCheckDegradedEvent[] = [];
    const hash = await runWithPasswordHandoff(handoff as PasswordHandoff, () =>
      seam(RESET, { breachChecker, degraded })(STRONG),
    );
    expect(await verifyPassword({ hash, password: STRONG })).toBe(true);
    expect(breachChecker.check).not.toHaveBeenCalled();
    expect(degraded.map((event) => event.cause)).toEqual(["unavailable"]);
  });

  it("takes no handoff from a request: its body, query, and headers can't supply one", async () => {
    const breachChecker = checker(async () => ({ kind: "not-found" }));
    await seam(
      {
        body: {
          handoff: "anything",
          passwordHandoff: { outcome: "not-found" },
          token: "good-token",
        },
        headers: { "x-password-handoff": "not-found" },
        path: "/reset-password",
        query: { handoff: "not-found" },
      },
      { breachChecker },
    )(STRONG);
    expect(breachChecker.check).toHaveBeenCalledTimes(1);
  });
});

describe("the refusal hook (ADR 0101 §7)", () => {
  it("reads the client address only from the trusted header, never X-Forwarded-For", async () => {
    const reports: PasswordRefusalEvent[] = [];
    const hash = seam(
      {
        body: { email: "pat@example.org", name: "Pat" },
        headers: {
          "user-agent": "Test Browser",
          "x-ekklesia-client-address": "203.0.113.9",
          "x-forwarded-for": "198.51.100.1",
        },
        path: "/sign-up/email",
      },
      { reports },
    );
    await failure(hash("passwordpassword"));
    expect(reports[0]?.client).toEqual({ address: "203.0.113.9", userAgent: "Test Browser" });
  });

  it("a failing hook never changes the answer", async () => {
    const hash = passwordPolicyEmailAndPasswordOptions({
      endpointContext: endpoint({
        body: { email: "pat@example.org", name: "Pat" },
        path: "/sign-up/email",
      }),
      installation: INSTALLATION,
      reportRefusal: () => {
        throw new Error("recorder down");
      },
    }).password.hash;
    expect(await failure(hash("passwordpassword"))).toEqual({
      code: "PASSWORD_COMMON",
      status: 400,
    });
  });

  it("an event carries an outcome class and who, never the password", async () => {
    const reports: PasswordRefusalEvent[] = [];
    const candidate = "pat.smith.2015!!";
    await failure(
      seam({ body: { token: "good-token" }, path: "/reset-password" }, { reports })(candidate),
    );
    expect(JSON.stringify(reports)).not.toContain(candidate);
    // No client headers on this request, so no client field: only what is known is reported.
    expect(Object.keys(reports[0] ?? {}).sort()).toEqual([
      "actor",
      "correlationId",
      "path",
      "reason",
      "subjectAccountId",
    ]);
  });
});

/**
 * The upgrade guard (ADR 0101 §2): every place the pinned Better Auth calls `password.hash`, by file.
 * The seam classifies those endpoints; a release that adds, moves, or removes one fails here, so it is
 * reviewed rather than silently set unchecked, as `auth-endpoints.test.ts` does for routes.
 */
describe("the pinned Better Auth's password.hash call sites", () => {
  async function callSites(): Promise<Record<string, number>> {
    const entry = fileURLToPath(import.meta.resolve("better-auth"));
    const dist = path.dirname(entry);
    const sites: Record<string, number> = {};
    const walk = async (directory: string): Promise<void> => {
      for (const item of await readdir(directory, { withFileTypes: true })) {
        const full = path.join(directory, item.name);
        if (item.isDirectory()) {
          await walk(full);
        } else if (item.name.endsWith(".mjs")) {
          const count = (await readFile(full, "utf8")).split("password.hash(").length - 1;
          if (count > 0) {
            sites[path.relative(dist, full)] = count;
          }
        }
      }
    };
    await walk(dist);
    return sites;
  }

  it("is the reviewed set for 1.7.19", async () => {
    const packageJson = path.join(
      path.dirname(path.dirname(fileURLToPath(import.meta.resolve("better-auth")))),
      "package.json",
    );
    expect(JSON.parse(await readFile(packageJson, "utf8")).version).toBe("1.7.19");
    expect(await callSites()).toEqual({
      // Timing only (an unknown address, or no credential): passed through.
      "api/routes/sign-in.mjs": 2,
      // One for timing (an existing address, the generic duplicate response) and one for a new
      // Account: both evaluated, so a refusal never depends on whether the address exists.
      "api/routes/sign-up.mjs": 2,
      // `/reset-password`: evaluated.
      "api/routes/password.mjs": 1,
      // `/change-password` (evaluated) and the server-only `setPassword` (no path: refused).
      "api/routes/update-user.mjs": 2,
      // Plugins Core does not configure (`identity-runtime.test.ts` pins that it configures none).
      // Their paths are unclassified, so the seam would refuse them.
      "plugins/admin/routes.mjs": 2,
      "plugins/email-otp/routes.mjs": 1,
      "plugins/phone-number/routes.mjs": 1,
      "plugins/username/index.mjs": 1,
      // `checkPassword`, a timing hash for the two-factor plugin only, which Core does not configure.
      // Its paths are unclassified; enabling two-factor means classifying them deliberately.
      "utils/password.mjs": 1,
    });
  });
});

describe("the church's name, read for each password (ADR 0101 §10, ADR 0102 §9)", () => {
  const SIGN_UP = {
    body: { email: "pat.smith@example.org", name: "Pat Smith" },
    path: "/sign-up/email",
  };

  function seamReading(installation: () => Promise<PasswordInstallationContext>) {
    return passwordPolicyEmailAndPasswordOptions({
      endpointContext: endpoint(SIGN_UP),
      installation,
    }).password.hash;
  }

  it("reads the name for each password, so a name set since applies at once", async () => {
    let churchName: PasswordInstallationContext["churchName"] = { state: "not-configured" };
    const reads = vi.fn(async () => ({ churchName, domains: INSTALLATION.domains }));
    const hash = seamReading(reads);
    const candidate = "GraceFellowship2015!";
    expect(await verifyPassword({ hash: await hash(candidate), password: candidate })).toBe(true);
    churchName = { state: "present", value: "Grace Fellowship" };
    expect(await failure(hash(candidate))).toEqual({ code: "PASSWORD_PREDICTABLE", status: 400 });
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("fails closed, with the generic 503 and nothing hashed, when the name can't be read", async () => {
    const hash = seamReading(async () => {
      throw new Error("connection refused at 10.0.0.1 with password hunter2");
    });
    expect(await failure(hash(STRONG))).toEqual({ code: "PASSWORD_CHECK_FAILED", status: 503 });
  });
});
