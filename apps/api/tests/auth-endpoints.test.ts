import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it } from "vitest";
import {
  AUTH_BASE_PATH,
  isSupportedAuthRequest,
  SUPPORTED_AUTH_ENDPOINTS,
} from "../src/auth-endpoints.js";

/**
 * The allow list against the Better Auth release actually installed (#193).
 *
 * Every route that release publishes must be either on the allow list or reviewed below as
 * unsupported, and nothing else. A Better Auth upgrade that adds, renames, or removes a route fails
 * here, so someone decides about it instead of inheriting it. (Until then the new route is closed
 * anyway: the gate refuses whatever is not on the list.)
 */
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Every route of the pinned release that Ekklesia deliberately does not expose, and why. */
const REVIEWED_UNSUPPORTED: Readonly<Record<string, string>> = Object.freeze({
  "GET /account-info": "OAuth provider account details; no social provider is configured",
  "GET /callback/:id": "OAuth callback; no social provider is configured",
  "POST /callback/:id": "OAuth callback; no social provider is configured",
  "GET /delete-user/callback": "Self-service deletion; account deletion is Core's (Stage 2)",
  "GET /error": "Better Auth's own error page; every Ekklesia link carries a Dashboard callback",
  "GET /get-session": "Returns the session token; the browser reads /api/v1/principal",
  "POST /get-session": "Returns the session token; the browser reads /api/v1/principal",
  "GET /list-accounts": "Lists linked accounts; no client",
  "GET /list-sessions": "Returns session tokens; no client",
  "GET /ok": "Better Auth's liveness probe; the API has its own health routes",
  "POST /change-email": "Email change is later work (ADR 0038)",
  "POST /change-password": "Can return a new session token; no client",
  "POST /delete-user": "Self-service deletion; account deletion is Core's (Stage 2)",
  "POST /get-access-token": "OAuth tokens; no social provider is configured",
  "POST /link-social": "No social provider is configured",
  "POST /refresh-token": "OAuth tokens; no social provider is configured",
  "POST /sign-in/social": "No social provider is configured",
  "POST /unlink-account": "No social provider is configured",
  "POST /update-session": "Returns the session; no client",
  "POST /update-user": "Unvalidated name and image changes; profile changes go through Core",
  "POST /verify-password":
    "A password oracle for any session holder (#193); step-up will be Core's own route (task 28)",
});

/** The routes the installed Better Auth publishes over HTTP with Ekklesia's configuration: email and
 * password on, no plugin. The adapter does not affect which routes exist. */
function pinnedRoutes(): string[] {
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    database: memoryAdapter({ account: [], session: [], user: [], verification: [] }),
    emailAndPassword: { enabled: true, requireEmailVerification: true },
    emailVerification: {},
    logger: { disabled: true },
    secret: "inventory-only-secret-0123456789abcdefgh",
  });
  const routes: string[] = [];
  for (const endpoint of Object.values(auth.api) as unknown[]) {
    const candidate = endpoint as {
      readonly path?: unknown;
      readonly options?: { readonly method?: unknown };
    };
    if (typeof candidate.path !== "string") {
      continue; // server-only, with no HTTP route (`setPassword`)
    }
    const method = candidate.options?.method;
    for (const one of Array.isArray(method) ? method : [method]) {
      routes.push(`${String(one)} ${candidate.path}`);
    }
  }
  return routes.sort();
}

const supported = SUPPORTED_AUTH_ENDPOINTS.map((endpoint) => `${endpoint.method} ${endpoint.path}`);

describe("the Better Auth allow list against the installed release", () => {
  it("is checked against the Better Auth version Ekklesia pins", async () => {
    const installed = JSON.parse(
      await readFile(
        path.join(repositoryRoot, "apps", "api", "node_modules", "better-auth", "package.json"),
        "utf8",
      ),
    ) as { version: string };
    const pinned = JSON.parse(
      await readFile(path.join(repositoryRoot, "core", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect(installed.version).toBe(pinned.dependencies["better-auth"]);
    expect(installed.version).toBe("1.7.19");
  });

  it("accounts for every route the release publishes, as supported or reviewed, and no other", () => {
    expect(pinnedRoutes()).toEqual([...supported, ...Object.keys(REVIEWED_UNSUPPORTED)].sort());
  });

  it("supports nothing the release does not publish, and supports no reviewed route", () => {
    const published = new Set(pinnedRoutes());
    for (const route of supported) {
      expect(published.has(route), route).toBe(true);
      expect(Object.keys(REVIEWED_UNSUPPORTED)).not.toContain(route);
    }
  });

  it("gives every supported route the flow that uses it", () => {
    for (const endpoint of SUPPORTED_AUTH_ENDPOINTS) {
      expect(endpoint.usedBy.length, endpoint.path).toBeGreaterThan(10);
    }
  });

  it("covers Core's whole HTTP surface, because Core adds no Better Auth plugin", async () => {
    // A plugin publishes more routes. They would be refused by the allow list until added to it,
    // but the inventory above would no longer be the whole picture, so adding one must revisit it.
    const runtime = await readFile(
      path.join(repositoryRoot, "core", "src", "identity", "runtime.ts"),
      "utf8",
    );
    expect(runtime).not.toMatch(/\bplugins\s*:/u);
  });
});

describe("matching a request against the allow list", () => {
  const request = (method: string, target: string) =>
    new Request(`http://api.example.test${target}`, { method });

  it("accepts each supported route, exactly, with its own method", () => {
    for (const endpoint of SUPPORTED_AUTH_ENDPOINTS) {
      const target = `${AUTH_BASE_PATH}${endpoint.path.replace(":token", "Ab3dEf6hIj9kLm2nOp5qRs8t")}`;
      expect(isSupportedAuthRequest(request(endpoint.method, target)), target).toBe(true);
      expect(isSupportedAuthRequest(request(endpoint.method, `${target}?x=1`)), target).toBe(true);
      const other = endpoint.method === "GET" ? "POST" : "GET";
      for (const method of [other, "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        expect(isSupportedAuthRequest(request(method, target)), `${method} ${target}`).toBe(false);
      }
    }
  });

  it("refuses every spelling that is not byte-for-byte a supported path", () => {
    for (const target of [
      "/api/auth/verify-password",
      "/api/auth/sign-in/email/",
      "/api/auth/sign-in//email",
      "/api/auth//sign-in/email",
      "/api//auth/sign-in/email",
      "/api/auth/Sign-In/email",
      "/API/auth/sign-in/email",
      "/api/auth/%73ign-in/email",
      "/api/auth/sign-in%2Femail",
      "/api/auth%2Fsign-in/email",
      "/api/auth/sign-in/email%00",
      "/api/auth/sign-in/email;x",
      "/api/auth/sign-in/email%20",
      "/api/auth",
      "/api/auth/",
    ]) {
      expect(isSupportedAuthRequest(request("POST", target)), target).toBe(false);
    }
  });

  it("judges the path the URL parser resolves, which is the path Better Auth routes", () => {
    // Dot segments, `%2e` segments, and backslashes are resolved by the URL parser before either the
    // allow list or Better Auth sees the path, so these name verify-password and are refused, and the
    // last one names sign-in and is accepted.
    for (const target of [
      "/api/auth/sign-in/../verify-password",
      "/api/auth/x/%2e%2e/verify-password",
      "/api/auth\\verify-password",
      "/api/auth/reset-password/../verify-password",
    ]) {
      expect(isSupportedAuthRequest(request("POST", target)), target).toBe(false);
    }
    expect(isSupportedAuthRequest(request("POST", "/api/auth/x/../sign-in/email"))).toBe(true);
  });

  it("accepts the emailed reset link with exactly one token segment, as Better Auth routes it", () => {
    // Any single segment reaches only Better Auth's reset-link handler, which refuses a malformed
    // token itself and records it (auth.token.refused). So a mangled token is let through.
    for (const target of [
      "/api/auth/reset-password/Ab3dEf6hIj9k",
      "/api/auth/reset-password/SECRET-TOKEN",
      "/api/auth/reset-password/token.",
      "/api/auth/reset-password/%41bc",
      "/api/auth/reset-password/a%2Fb",
    ]) {
      expect(isSupportedAuthRequest(request("GET", target)), target).toBe(true);
    }
    for (const target of [
      "/api/auth/reset-password/",
      "/api/auth/reset-password/a/b",
      "/api/auth/reset-password/a/",
      "/api/auth/reset-password//a",
      `/api/auth/reset-password/${"a".repeat(513)}`,
    ]) {
      expect(isSupportedAuthRequest(request("GET", target)), target).toBe(false);
    }
    expect(isSupportedAuthRequest(request("POST", "/api/auth/reset-password/abc"))).toBe(false);
  });
});
