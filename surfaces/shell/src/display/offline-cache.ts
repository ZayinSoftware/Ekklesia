/**
 * Host-owned offline resilience for the Ekklesia display (ADR 0043).
 *
 * A lobby screen is the one surface in this platform that is expected to survive its network. When a
 * building's uplink drops and a kiosk reboots, the browser today shows *its own* error page: not the
 * display shell, not an Ekklesia message, just a network failure with no Ekklesia in it at all. That
 * is the problem this file exists to solve, and the scope is exactly that — **the shell and the
 * declared code**.
 *
 * ## What is cached, and what is deliberately not
 *
 * Cached: the display page, the fixed display host script, and the versioned browser artifacts the
 * display actually loaded (its module's display artifact, and any contributed renderer it mounted).
 * All of them are code, all of them are already public bytes that confer no authority (ADR 0025,
 * ADR 0041), and all of them are addressed by a URL that carries an exact version.
 *
 * **Never cached, under any condition:** the display descriptor, `/api/v1/principal`, any other
 * platform or module API response, the realtime stream, pairing requests and responses, and every
 * cross-origin request — which is what a signed object-delivery URL is (ADR 0031). Those are live
 * state, permission decisions, or credentials, and a cached copy of one is a stale authorization
 * waiting to be believed.
 *
 * The consequence is stated plainly rather than papered over: **a display cannot render module
 * content while its network is down.** Mounting requires a descriptor, a descriptor is
 * authorization-bearing, and it is never served from a cache — so a revoked device stays revoked and
 * cached code can never manufacture current authorization. What the cache buys is that the screen
 * shows *Ekklesia's* honest offline state instead of a browser error, and that the moment
 * connectivity returns it resolves and mounts with nothing left to download. Module-owned offline
 * content — a module persisting its own state and media — is the module's responsibility and is not
 * part of this foundation.
 *
 * ## Network first, always
 *
 * Every cached kind is fetched from the network first and only falls back to the cache when that
 * fetch fails, or when a proxy answers in place of an API it can't reach (ADR 0152 §12). A kiosk therefore picks up new code the moment the server returns, and can never be
 * trapped on an obsolete build — which is the failure mode a cache-first service worker on an
 * unattended screen produces, and the one that requires physically visiting the screen to fix.
 *
 * ## Pure by construction
 *
 * Nothing here touches a global. Every capability — the cache storage, `fetch`, the clock, the way a
 * status change reaches the page — arrives as {@link DisplayOfflineEnvironment}, so this logic is
 * exercised directly by tests rather than through a service worker that a test runner cannot host.
 * `sw.ts` is the thin wiring that supplies the real globals.
 */

/**
 * Bumped whenever the *caching policy* changes in a way that makes previously stored entries
 * unsafe or meaningless. Old caches are deleted on activation, so a policy change cannot leave a
 * screen serving entries from rules that no longer apply.
 */
export const DISPLAY_CACHE_VERSION = 1;

export const DISPLAY_SHELL_CACHE = `ekklesia-display-shell-v${DISPLAY_CACHE_VERSION}`;
export const DISPLAY_ARTIFACT_CACHE = `ekklesia-display-artifacts-v${DISPLAY_CACHE_VERSION}`;

/** Every cache this file owns. Anything else beginning with the prefix is a superseded generation
 * and is removed on activation. */
export const DISPLAY_CACHE_NAMES: readonly string[] = Object.freeze([
  DISPLAY_SHELL_CACHE,
  DISPLAY_ARTIFACT_CACHE,
]);

const DISPLAY_CACHE_PREFIX = "ekklesia-display-";

/** The display page prefix and the one fixed host script, both platform-owned and both spelled in
 * this package's own `display.html`. Neither is derived from a module or from request input. */
export const DISPLAY_PAGE_PREFIX = "/display/";
export const DISPLAY_HOST_SCRIPT_PATH = "/assets/ekklesia-display/app.js";
export const DISPLAY_SERVICE_WORKER_PATH = "/display/sw.js";

/** Versioned browser artifacts: `/api/v1/module-ui/<module-id>/<version>[/...]`. Every URL under
 * this prefix is compiled code whose identity the loader verifies before mounting (ADR 0025,
 * ADR 0040, ADR 0041). */
const MODULE_ARTIFACT_PREFIX = "/api/v1/module-ui/";

/** What this worker will store, or `undefined` for everything else — which is passed through to the
 * network untouched and never enters a cache. */
export type DisplayCacheKind = "shell" | "artifact";

/** Whether the shell or an artifact was served from the cache because the platform couldn't be reached. */
export interface DisplayOfflineStatus {
  readonly usingFallback: boolean;
  /** Which kind most recently fell back, for an honest indicator rather than a generic one. */
  readonly kind?: DisplayCacheKind;
}

export interface DisplayCacheLike {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
  delete(request: Request | string): Promise<boolean>;
  keys(): Promise<readonly Request[]>;
}

export interface DisplayCacheStorageLike {
  open(cacheName: string): Promise<DisplayCacheLike>;
  keys(): Promise<readonly string[]>;
  delete(cacheName: string): Promise<boolean>;
}

export interface DisplayOfflineEnvironment {
  readonly caches: DisplayCacheStorageLike;
  readonly fetch: (request: Request) => Promise<Response>;
  /** How a fallback reaches the page. The worker posts to its clients; a test records. */
  readonly notify?: (status: DisplayOfflineStatus) => void;
}

/**
 * Classifies a request, and refuses everything it does not explicitly recognize.
 *
 * An allowlist rather than a deny list, deliberately. A deny list has to be updated every time the
 * platform gains an endpoint, and the failure mode of forgetting is a cached permission decision.
 * Here the failure mode of forgetting is that a new kind of code is simply not cached.
 */
export function classifyDisplayRequest(
  request: Request,
  origin: string,
): DisplayCacheKind | undefined {
  if (request.method !== "GET") {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return undefined;
  }
  // Cross-origin is never cached. A signed object-delivery URL is cross-origin and is a bearer
  // capability with an expiry (ADR 0031); storing one would outlive its own lifetime.
  if (url.origin !== origin) {
    return undefined;
  }
  if (url.search !== "") {
    // Nothing this worker caches is ever addressed with a query string, and a query is how live
    // state is usually parameterized. Refusing them keeps the allowlist exact.
    return undefined;
  }
  if (url.pathname === DISPLAY_SERVICE_WORKER_PATH) {
    // The worker script is the browser's own business; caching it would be how a screen gets stuck
    // on an obsolete worker.
    return undefined;
  }
  if (url.pathname === DISPLAY_HOST_SCRIPT_PATH) {
    return "shell";
  }
  if (url.pathname.startsWith(DISPLAY_PAGE_PREFIX) && request.mode === "navigate") {
    return "shell";
  }
  if (url.pathname.startsWith(MODULE_ARTIFACT_PREFIX)) {
    return "artifact";
  }
  return undefined;
}

function cacheNameFor(kind: DisplayCacheKind): string {
  return kind === "shell" ? DISPLAY_SHELL_CACHE : DISPLAY_ARTIFACT_CACHE;
}

/**
 * The module identity a versioned artifact URL carries: `/api/v1/module-ui/<module-id>/<version>`
 * and anything below it. Returns `undefined` for a shape this worker does not recognize, so an
 * unexpected URL is left alone rather than guessed at.
 */
function artifactIdentity(pathname: string): { module: string; version: string } | undefined {
  const segments = pathname.slice(MODULE_ARTIFACT_PREFIX.length).split("/");
  const [moduleSegment, versionSegment] = segments;
  if (!moduleSegment || !versionSegment) {
    return undefined;
  }
  return { module: moduleSegment, version: versionSegment };
}

/**
 * Removes every stored artifact for the same module at a *different* version.
 *
 * Version-keyed URLs mean a new build lands beside the old one rather than replacing it, so without
 * this an unattended screen accumulates every version it has ever run. Pruning is deliberately
 * scoped to the one module whose artifact was just stored and deliberately keeps every entry for the
 * current version — a module's display artifact and each contributed renderer it mounted are
 * separate URLs under one version, and dropping any of them would half-cache a working display.
 */
export async function pruneSupersededArtifacts(
  cache: DisplayCacheLike,
  storedUrl: string,
): Promise<readonly string[]> {
  const stored = new URL(storedUrl);
  const identity = artifactIdentity(stored.pathname);
  if (!identity) {
    return [];
  }
  const removed: string[] = [];
  for (const request of await cache.keys()) {
    const candidate = new URL(request.url);
    if (candidate.origin !== stored.origin) {
      continue;
    }
    const other = artifactIdentity(candidate.pathname);
    if (!other || other.module !== identity.module || other.version === identity.version) {
      continue;
    }
    if (await cache.delete(request)) {
      removed.push(request.url);
    }
  }
  return removed;
}

/** Only a complete, successful, same-origin response is ever stored. A `304`, a `404`, a redirect,
 * an opaque cross-origin response, and a `503` from an API mid-restart are all things a screen must
 * never later replay as though they were the artifact. */
function isStorable(response: Response): boolean {
  return response.ok && response.status === 200 && response.type !== "opaque";
}

/** What a proxy answers for an API that is stopped, starting, or too slow. Every supported
 * installation has a proxy in front, so an API that is away is an answered `502` far more often than a
 * failed connection. No other status counts: a `401`, `403` or `404` is the platform's own answer. */
const UNREACHABLE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/** The stored copy for exactly this request, if there is one. Reports the fallback either way. */
async function storedCopy(
  request: Request,
  kind: DisplayCacheKind,
  cache: DisplayCacheLike,
  environment: DisplayOfflineEnvironment,
): Promise<Response | undefined> {
  const cached = await cache.match(request);
  environment.notify?.({ kind, usingFallback: true });
  return cached;
}

/**
 * Network first, cache as fallback — the one strategy, for both kinds.
 *
 * Returns `undefined` for anything unrecognized, which the worker turns into "let the browser do
 * what it would have done anyway". That is the important default: this worker's *presence* must not
 * change how any other request behaves.
 */
export async function handleDisplayFetch(
  request: Request,
  origin: string,
  environment: DisplayOfflineEnvironment,
): Promise<Response | undefined> {
  const kind = classifyDisplayRequest(request, origin);
  if (!kind) {
    return undefined;
  }

  const cache = await environment.caches.open(cacheNameFor(kind));
  try {
    const response = await environment.fetch(request);
    if (UNREACHABLE_STATUSES.has(response.status)) {
      // With nothing stored, the proxy's own answer is all there is, and it is passed on unchanged.
      return (await storedCopy(request, kind, cache, environment)) ?? response;
    }
    if (isStorable(response)) {
      // Stored as a clone so the live response reaches the page unread — the page must never wait
      // for a cache write to finish rendering.
      await cache.put(request, response.clone());
      if (kind === "artifact") {
        await pruneSupersededArtifacts(cache, request.url);
      }
      environment.notify?.({ usingFallback: false });
    }
    return response;
  } catch {
    const cached = await storedCopy(request, kind, cache, environment);
    if (!cached) {
      // Nothing was ever stored for this exact URL — a first visit during an outage, or a version
      // this screen has never run. There is no honest answer, so the network failure propagates and
      // the page renders its own failure state rather than a fabricated one.
      throw new TypeError("Ekklesia display request failed and nothing is cached for it.");
    }
    return cached;
  }
}

/**
 * Deletes every cache this worker owns from a superseded generation.
 *
 * Run on activation. Only names carrying this worker's own prefix are considered, so a deployment
 * that shares an origin with something else keeps its caches.
 */
export async function pruneSupersededCaches(
  environment: DisplayOfflineEnvironment,
): Promise<readonly string[]> {
  const current = new Set(DISPLAY_CACHE_NAMES);
  const removed: string[] = [];
  for (const name of await environment.caches.keys()) {
    if (name.startsWith(DISPLAY_CACHE_PREFIX) && !current.has(name)) {
      if (await environment.caches.delete(name)) {
        removed.push(name);
      }
    }
  }
  return removed;
}
