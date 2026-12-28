import dns from "node:dns";
import { readdir, readFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { betterAuth } from "better-auth";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createIdentityDrizzleDatabase,
  createIdentityRuntime,
  identityTelemetryOptions,
  switchOffIdentityTelemetry,
} from "../src/identity/index.js";

/**
 * Better Auth's telemetry stays off (`core/src/identity/telemetry.ts`). The pinned release sends
 * nothing unless it is asked to; these tests hold the platform to never asking, and fail if a later
 * release sends something anyway.
 *
 * Under a test runner the library stays silent whatever it is told, so a check made there would prove
 * nothing. It decides that when it is loaded: this runs before any import above.
 */
vi.hoisted(() => {
  process.env.NODE_ENV = "production";
  delete process.env.TEST;
});

const endpoint = "https://telemetry.example.test/collect";
/** Everything the pinned release reads from its environment about this, switched on. */
const everythingOn = {
  BETTER_AUTH_TELEMETRY: "1",
  BETTER_AUTH_TELEMETRY_ENDPOINT: endpoint,
  BETTER_AUTH_TELEMETRY_ID: "church",
} as const;
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Records what would leave the process, and lets nothing out. */
function recordOutbound(): string[] {
  const outbound: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    outbound.push(input instanceof Request ? input.url : String(input));
    return new Response(null, { status: 204 });
  });
  const refuse = (way: string) => () => {
    outbound.push(way);
    throw new Error("network used");
  };
  vi.spyOn(net, "connect").mockImplementation(refuse("net.connect"));
  vi.spyOn(net, "createConnection").mockImplementation(refuse("net.createConnection"));
  vi.spyOn(dns, "lookup").mockImplementation(refuse("dns.lookup"));
  return outbound;
}

/** Core's own runtime, as the API builds it, once Better Auth has finished starting. */
async function startedRuntime(): Promise<void> {
  // The pool connects only for a query, and none is made here.
  const { close, db } = createIdentityDrizzleDatabase("postgres://nobody@127.0.0.1:1/none");
  const runtime = createIdentityRuntime({
    config: Object.freeze({
      baseUrl: "https://identity.example.test",
      dashboardOrigin: "https://identity.example.test",
      publicSignupEnabled: false,
      secret: "correct-horse-battery-staple-0123456789",
      trustedOrigins: Object.freeze(["https://identity.example.test"]),
    }),
    db,
  });
  const response = await runtime.handleAuthRequest(
    new Request("https://identity.example.test/api/auth/ok"),
  );
  expect(response.status).toBe(200);
  await close();
}

/** A plain Better Auth instance that is told to report. */
async function startedReportingInstance(): Promise<void> {
  const instance = betterAuth({
    baseURL: "https://control.example.test",
    secret: "correct-horse-battery-staple-0123456789",
    telemetry: { enabled: true },
  });
  await instance.$context;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Better Auth reports nothing about an installation", () => {
  it("sends nothing from Core's identity runtime, even when its environment asks for everything", async () => {
    for (const [name, value] of Object.entries(everythingOn)) {
      vi.stubEnv(name, value);
    }
    const outbound = recordOutbound();

    // As every executable does before it builds an instance.
    switchOffIdentityTelemetry(process.env);
    await startedRuntime();

    // The control: told to report, the same library in the same process does. It starts after Core's,
    // so by the time its report is seen, one from Core's would have been too. Without it, a release
    // that reports another way, or this test looking in the wrong place, would pass as silence.
    vi.stubEnv("BETTER_AUTH_TELEMETRY_ENDPOINT", endpoint);
    await startedReportingInstance();
    await vi.waitFor(() => expect(outbound).not.toEqual([]), { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(outbound).toEqual([endpoint]);
  });

  it("sends nothing with no variable set, as an installation runs today", async () => {
    const outbound = recordOutbound();
    await startedRuntime();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(outbound).toEqual([]);
  });
});

describe("the environment", () => {
  it("loses every telemetry variable, and says off; nothing else in it changes", () => {
    const environment: Record<string, string | undefined> = {
      ...everythingOn,
      BETTER_AUTH_TELEMETRY_DEBUG: "true",
      BETTER_AUTH_TELEMETRY_SOMETHING_LATER: "1",
      BETTER_AUTH_URL: "https://church.example.test",
      DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
    };
    switchOffIdentityTelemetry(environment);
    expect(environment).toEqual({
      BETTER_AUTH_TELEMETRY: "0",
      BETTER_AUTH_URL: "https://church.example.test",
      DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
    });
  });
});

/** Strips block comments and whole-line `//` comments: these assertions are about code. */
function withoutComments(text: string): string {
  return text
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
}

async function sourceFiles(...directories: readonly string[]) {
  const files: Array<{ readonly name: string; readonly code: string }> = [];
  for (const directory of directories) {
    for (const entry of await readdir(path.join(repositoryRoot, directory), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isFile() && /\.tsx?$/u.test(entry.name)) {
        const file = path.join(entry.parentPath, entry.name);
        files.push({
          code: withoutComments(await readFile(file, "utf8")),
          name: path.relative(repositoryRoot, file).split(path.sep).join("/"),
        });
      }
    }
  }
  return files;
}

describe("every Better Auth instance, and every executable that builds one", () => {
  it("gives each instance Core builds the one set of telemetry options, which say off", async () => {
    expect(identityTelemetryOptions()).toEqual({ debug: false, enabled: false });
    const instances = (await sourceFiles("core/src", "apps/api/src")).filter(({ code }) =>
      /\bbetterAuth\(/u.test(code),
    );
    expect(instances.map(({ name }) => name).sort()).toEqual([
      "core/src/identity/bootstrap-identity.ts",
      "core/src/identity/owner-password-reset.ts",
      "core/src/identity/runtime.ts",
    ]);
    for (const { code, name } of instances) {
      // `runtime.ts` builds its options first, so the call and the options are counted, not matched.
      expect(code.split("betterAuth(").length - 1, name).toBe(1);
      expect(code.split("telemetry: identityTelemetryOptions(),").length - 1, name).toBe(1);
    }
    // The schema generator's instance is a developer's tool, loaded by Better Auth's own CLI.
    expect(
      withoutComments(
        await readFile(
          path.join(repositoryRoot, "core", "identity-schema-generator.config.ts"),
          "utf8",
        ),
      ),
    ).toContain("telemetry: { enabled: false },");
  });

  it("switches it off first thing in each executable that builds an instance", async () => {
    const executables = (await sourceFiles("core/src", "apps/api/src")).filter(
      ({ code, name }) =>
        !name.startsWith("core/src/identity/") &&
        /\b(?:createIdentityRuntime|createBootstrapIdentityCreator|resetOwnerPassword)\(/u.test(
          code,
        ),
    );
    expect(executables.map(({ name }) => name).sort()).toEqual([
      "apps/api/src/server.ts",
      "core/src/cli/create-initial-owner.ts",
      "core/src/cli/reset-owner-password.ts",
    ]);
    for (const { code, name } of executables) {
      expect(code, name).toMatch(
        /async function main\(\): Promise<void> \{\s*switchOffIdentityTelemetry\(process\.env\);/u,
      );
    }
  });
});
