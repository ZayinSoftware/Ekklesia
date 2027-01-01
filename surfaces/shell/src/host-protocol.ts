import {
  EKKLESIA_APPEARANCES,
  EKKLESIA_MOTION_PREFERENCES,
  type EkklesiaAppearance,
  type EkklesiaMotionPreference,
} from "@ekklesia/design-tokens";
import type { ModuleUiPrincipal } from "@ekklesia/module-ui-sdk";
import {
  SETTINGS_SECTION_NAMES,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "./dashboard-routes.js";
import {
  type DashboardModulePage,
  type DashboardModulePageWire,
  isDashboardModulePage,
  isDashboardNavigationLabel,
  isModuleIconName,
} from "./module-navigation.js";

/**
 * How this shell reaches the Ekklesia API.
 *
 * `apiBaseUrl` is an absolute **origin** (`https://ekklesia.example.test`, `http://127.0.0.1:3000`)
 * rather than something read from a global. The browser entry point supplies it — from the API
 * origin the serving API wrote into the Dashboard page (ADR 0045, {@link resolveApiOrigin}), and from
 * `window.location.origin` for the display host, which is always served from the API's own origin —
 * so every function below is a pure function of its arguments and can be exercised without a DOM, a
 * `window`, or a page. Nothing here reads a global.
 */
export interface EkklesiaHostConfig {
  readonly apiBaseUrl: string;
  /** Injected so tests can drive the real protocol against a real in-process app without a socket.
   * Production composition leaves this unset and the platform `fetch` is used. */
  readonly fetch?: typeof fetch;
  /** Test/composition seam for the browser's native live-event client. Production leaves this
   * unset and the platform `EventSource` constructor is used. This never enters module UI. */
  readonly eventSourceFactory?: HostEventSourceFactory;
}

export interface HostEventSourceOptions {
  readonly withCredentials: true;
}

export type HostEventSourceFactory = (url: string, options: HostEventSourceOptions) => EventSource;

/** Root-relative platform paths. The shell never builds a module UI artifact URL or a module API
 * URL — the server produces both and hands them over in the navigation view — so these two are the
 * only URLs it knows, and they describe the platform itself rather than any module.
 *
 * `/api/v1/module-ui` is deliberately absent: that host-neutral inventory (ADR 0026) remains the
 * endpoint a standalone host would consume, but Ekklesia's own shell needs the arrangement too, so
 * it reads the navigation view instead. Keeping an unused client for it here would be speculative
 * code for a consumer that does not exist. */
export const PRINCIPAL_PATH = "/api/v1/principal";
const DASHBOARD_NAVIGATION_PATH = "/api/v1/dashboard/navigation";
const DASHBOARD_SETTINGS_PATH = "/api/v1/dashboard/settings";
const MODULE_DISPLAYS_PATH = "/api/v1/module-displays";
const INSTALLATION_TIME_ZONE_PATH = "/api/v1/installation/time-zone";
const ACCOUNT_PATH = "/api/v1/account";
const ACCOUNT_PREFERENCES_PATH = "/api/v1/account/preferences";

const MODULE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const MODULE_ID_MAX_LENGTH = 64;
const SEMANTIC_VERSION_PATTERN =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:(?:0|[1-9][0-9]*|[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/u;

export type HostProtocolErrorCode =
  /** The caller is not signed in. */
  | "HOST_UNAUTHENTICATED"
  /** The caller is signed in but may not read the Dashboard resource. */
  | "HOST_ACCESS_DENIED"
  /** The API answered, but not with something this shell understands. */
  | "HOST_RESPONSE_INVALID"
  /** The API could not be reached, or failed. */
  | "HOST_REQUEST_FAILED"
  /** A module UI asked for something outside its own API root. */
  | "MODULE_API_PATH_INVALID"
  /** A module UI asked for a live channel outside the public local-channel grammar. */
  | "MODULE_REALTIME_CHANNEL_INVALID"
  /** The browser was not opened at one exact, valid display route. */
  | "DISPLAY_ROUTE_INVALID"
  /** The requested module does not currently publish a display. */
  | "DISPLAY_NOT_AVAILABLE"
  /** Another navigation group already has that name, as the sidebar would show it (ADR 0067). */
  | "NAVIGATION_GROUP_NAME_TAKEN"
  /** No more navigation groups can be created. */
  | "NAVIGATION_GROUP_LIMIT_REACHED"
  /** The navigation changed elsewhere since this page read it: a group was added or removed. */
  | "NAVIGATION_LAYOUT_STALE"
  /** The signed-in principal may not mount the requested display. */
  | "DISPLAY_ACCESS_DENIED"
  /** Another device already has that name (ADR 0138 §3). */
  | "DEVICE_NAME_TAKEN"
  /** The device was removed somewhere else, or never existed. */
  | "DEVICE_NOT_FOUND"
  /** Another room already has that name (ADR 0138 §2). */
  | "ROOM_NAME_TAKEN"
  /** No more rooms can be added. */
  | "ROOM_LIMIT_REACHED"
  /** The rooms changed elsewhere since this page read them: one was added, removed, or is gone. */
  | "ROOMS_CHANGED";

const errorMessages: Readonly<Record<HostProtocolErrorCode, string>> = Object.freeze({
  HOST_ACCESS_DENIED: "You do not have access to this Dashboard.",
  HOST_REQUEST_FAILED: "The server could not be reached.",
  HOST_RESPONSE_INVALID: "The server returned a response this page does not understand.",
  HOST_UNAUTHENTICATED: "You need to sign in to use this page.",
  MODULE_API_PATH_INVALID: "A module asked for a path outside its own API.",
  MODULE_REALTIME_CHANNEL_INVALID: "A module asked for an invalid live channel.",
  DISPLAY_ACCESS_DENIED: "You do not have access to this display.",
  DISPLAY_NOT_AVAILABLE: "This display is not available.",
  DISPLAY_ROUTE_INVALID: "This is not a valid display address.",
  DEVICE_NAME_TAKEN: "Another device already has that name.",
  DEVICE_NOT_FOUND: "That device was removed.",
  NAVIGATION_GROUP_LIMIT_REACHED: "No more groups can be created.",
  NAVIGATION_GROUP_NAME_TAKEN: "Another group already has that name.",
  NAVIGATION_LAYOUT_STALE: "The navigation was changed somewhere else.",
  ROOM_LIMIT_REACHED: "No more rooms can be added.",
  ROOM_NAME_TAKEN: "Another room already has that name.",
  ROOMS_CHANGED: "The rooms were changed somewhere else.",
});

/**
 * Carries a stable code and a fixed, user-safe message — never a URL, a response body, a server
 * path, or a caught cause — matching every other Ekklesia error boundary. The originating error is
 * attached as `cause` for browser-console diagnostics and is never rendered.
 */
export class HostProtocolError extends Error {
  readonly code: HostProtocolErrorCode;

  constructor(code: HostProtocolErrorCode, options?: { readonly cause?: unknown }) {
    super(errorMessages[code], options);
    this.name = "HostProtocolError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * One module UI this host may mount, exactly as the server described it.
 *
 * This mirrors the server's `HostModuleUiDescriptor` (`apps/api/src/module-ui-inventory.ts`) rather
 * than importing it: a surface may not depend on an app, and the type on either side of an HTTP
 * boundary should be validated on arrival rather than assumed. `parseHostModuleUiInventory` below is
 * that validation, and the end-to-end test feeds a real server response through it so the two
 * declarations are proven to agree instead of merely looking similar.
 */
export interface HostModuleUiDescriptor {
  readonly id: string;
  readonly version: string;
  /** Server-produced. The shell resolves it against `apiBaseUrl` and hands it to the generic loader
   * unchanged; it never constructs, parses, or pattern-matches this URL. */
  readonly uiUrl: string;
  /** Server-produced page for this module's display, when it publishes one. */
  readonly displayPageUrl: string | undefined;
  /** Server-produced root of this module's own HTTP API. */
  readonly apiBaseUrl: string;
  /** Server-produced root for this module's own live channels. */
  readonly realtimeBaseUrl: string;
  /** Granted ids only, already evaluated server-side. Presentation hints, never authority. Held
   * unscoped: what `permissions.has` answers. */
  readonly permissions: readonly string[];
  /** Permissions held only at scopes, with those scopes (ADR 0094 §6): what `permissions.scopes`
   * answers. Empty for a display, whose device holds nothing at a scope. */
  readonly permissionScopes: Readonly<Record<string, readonly string[]>>;
  /** Renderers other modules contributed to capabilities this one provides (ADR 0041). The shell
   * hands identity to the module and resolves the URL itself; the module never sees this URL. */
  readonly contributions: readonly HostModuleContributionDescriptor[];
}

/** One contributed renderer this module may mount, exactly as the server described it. Mirrors the
 * server's `HostModuleContributionDescriptor` rather than importing it, for the same reason the
 * module descriptor does. */
export interface HostModuleContributionDescriptor {
  readonly id: string;
  readonly version: string;
  readonly capability: string;
  /** Server-produced. The shell resolves it against `apiBaseUrl` and hands it to the generic
   * contribution loader unchanged. */
  readonly url: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false;
  }
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isModuleId(value: string): boolean {
  return value.length <= MODULE_ID_MAX_LENGTH && MODULE_ID_PATTERN.test(value);
}

function isSemanticVersion(value: string): boolean {
  return SEMANTIC_VERSION_PATTERN.test(value);
}

function nestedString(value: unknown, key: string): string | undefined {
  return isRecord(value) ? nonEmptyString(value[key]) : undefined;
}

/**
 * Every URL in a descriptor must be a **root-relative** path, exactly as the server produces it.
 *
 * Enforced rather than assumed. The shell resolves each against the configured API origin, so an
 * absolute or protocol-relative value arriving here would silently redirect a module's script import
 * or its API calls to another origin. This does not defend against a compromised server — one could
 * serve anything at the real URL — but it does pin the wire contract, so a proxy rewrite, a
 * misconfiguration, or a future server-side bug fails loudly here instead of quietly changing where
 * browser code is fetched from.
 */
function rootRelativePath(value: unknown, key: string): string | undefined {
  const candidate = nestedString(value, key);
  if (
    candidate === undefined ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\") ||
    candidate.includes("?") ||
    candidate.includes("#")
  ) {
    return undefined;
  }
  const segments = candidate.slice(1).split("/");
  if (segments.some((segment) => segment.length === 0)) {
    return undefined;
  }
  try {
    for (const segment of segments) {
      const decoded = decodeURIComponent(segment);
      if (
        decoded === "." ||
        decoded === ".." ||
        decoded.includes("/") ||
        decoded.includes("\\") ||
        decoded.includes("\0")
      ) {
        return undefined;
      }
    }
  } catch {
    return undefined;
  }
  return candidate;
}

/**
 * Strict, total validation of the inventory document. Anything unexpected — a missing field, a
 * non-array `modules`, a permission entry that is not a string — fails the whole parse rather than
 * yielding a half-built descriptor, because a descriptor with a missing URL would surface much later
 * as an inexplicable mount failure.
 */
/** At most this many scopes per permission, as the server sends them (ADR 0094 §6). */
const PERMISSION_SCOPES_MAX = 100;

/** `{ [permission]: [scope, ...] }`: each list non-empty, at most 100 unique non-empty strings. */
function parsePermissionScopes(
  value: unknown,
): Readonly<Record<string, readonly string[]>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const parsed: Record<string, readonly string[]> = {};
  for (const [permission, scopes] of Object.entries(value)) {
    if (
      permission.length === 0 ||
      !Array.isArray(scopes) ||
      scopes.length === 0 ||
      scopes.length > PERMISSION_SCOPES_MAX ||
      scopes.some((scope) => typeof scope !== "string" || scope.length === 0) ||
      new Set(scopes).size !== scopes.length
    ) {
      return undefined;
    }
    parsed[permission] = Object.freeze([...(scopes as string[])]);
  }
  return Object.freeze(parsed);
}

function parseDescriptor(entry: unknown): HostModuleUiDescriptor {
  const id = nestedString(entry, "id");
  const version = nestedString(entry, "version");
  const uiUrl = isRecord(entry) ? rootRelativePath(entry.ui, "url") : undefined;
  const apiBaseUrl = isRecord(entry) ? rootRelativePath(entry.api, "baseUrl") : undefined;
  const realtimeBaseUrl = isRecord(entry) ? rootRelativePath(entry.realtime, "baseUrl") : undefined;
  const displayPageUrl =
    isRecord(entry) && entry.display !== null ? rootRelativePath(entry.display, "url") : undefined;
  const permissions = isRecord(entry) ? entry.permissions : undefined;
  // Optional on the wire: a server before ADR 0094 sends none, and none means no scoped holdings.
  const scoped = isRecord(entry) && Object.hasOwn(entry, "permissionScopes");
  const permissionScopes = !isRecord(entry)
    ? undefined
    : scoped
      ? parsePermissionScopes(entry.permissionScopes)
      : Object.freeze({});
  if (
    !hasExactKeys(entry, [
      "api",
      "contributions",
      "display",
      "id",
      ...(scoped ? ["permissionScopes"] : []),
      "permissions",
      "realtime",
      "ui",
      "version",
    ]) ||
    !hasExactKeys(entry.api, ["baseUrl"]) ||
    !hasExactKeys(entry.realtime, ["baseUrl"]) ||
    !hasExactKeys(entry.ui, ["url"]) ||
    (entry.display !== null && !hasExactKeys(entry.display, ["url"])) ||
    id === undefined ||
    version === undefined ||
    uiUrl === undefined ||
    apiBaseUrl === undefined ||
    realtimeBaseUrl === undefined ||
    !Array.isArray(permissions) ||
    permissions.some((permission) => typeof permission !== "string") ||
    permissionScopes === undefined
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    apiBaseUrl,
    contributions: parseContributions(isRecord(entry) ? entry.contributions : undefined),
    displayPageUrl,
    id,
    permissionScopes,
    permissions: Object.freeze([...(permissions as string[])]),
    realtimeBaseUrl,
    uiUrl,
    version,
  });
}

/**
 * Strict, total validation of the contribution list.
 *
 * Every entry must carry an exact key set, a well-formed identity, and a root-relative URL that
 * passes the same containment checks every other server-produced URL does — a contribution URL is a
 * thing the browser will `import()`, so it gets no weaker treatment than the module artifact URL.
 * Anything unexpected fails the whole parse rather than yielding a half-built list, because a
 * descriptor with a missing URL surfaces much later as an inexplicable mount failure.
 */
function parseContributions(value: unknown): readonly HostModuleContributionDescriptor[] {
  if (!Array.isArray(value)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const descriptors = value.map((entry) => {
    if (!hasExactKeys(entry, ["capability", "id", "url", "version"])) {
      throw new HostProtocolError("HOST_RESPONSE_INVALID");
    }
    const id = nonEmptyString(entry.id);
    const version = nonEmptyString(entry.version);
    const capability = nonEmptyString(entry.capability);
    const url = rootRelativePath({ url: entry.url }, "url");
    if (
      id === undefined ||
      version === undefined ||
      !isSemanticVersion(version) ||
      capability === undefined ||
      url === undefined
    ) {
      throw new HostProtocolError("HOST_RESPONSE_INVALID");
    }
    return Object.freeze({ capability, id, url, version });
  });
  if (new Set(descriptors.map((descriptor) => descriptor.id)).size !== descriptors.length) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze(descriptors);
}

/**
 * The display host's one-module response.
 *
 * The wire names the artifact `display`, not `ui`, so a server cannot accidentally hand the
 * Dashboard artifact to the full-viewport host and still pass validation. Once validated, the
 * result deliberately narrows to the same generic mount descriptor every host adapter already
 * consumes: the generic loader neither knows nor needs to know which outer shell selected it.
 */
export interface HostModuleDisplayResponse {
  readonly module: HostModuleUiDescriptor;
  /** Who the host resolved as the viewer. Read from the response that already authorized this
   * display rather than from `/api/v1/principal`, which answers only about people. */
  readonly viewer: ModuleUiPrincipal;
}

/** Strictly validates the host's statement of who is viewing. Only the two principal kinds a
 * `restricted` display permission can admit are accepted — an anonymous viewer here would mean the
 * server authorized a display for nobody, which is a protocol violation rather than a state to
 * render. */
function parseDisplayViewer(payload: unknown): ModuleUiPrincipal {
  if (hasExactKeys(payload, ["kind", "userId"]) && payload.kind === "authenticated") {
    const userId = nonEmptyString(payload.userId);
    if (userId !== undefined) {
      return Object.freeze({ kind: "authenticated" as const, userId });
    }
  }
  if (hasExactKeys(payload, ["deviceId", "kind"]) && payload.kind === "device") {
    const deviceId = nonEmptyString(payload.deviceId);
    if (deviceId !== undefined) {
      return Object.freeze({ deviceId, kind: "device" as const });
    }
  }
  throw new HostProtocolError("HOST_RESPONSE_INVALID");
}

/** Strictly validates the display descriptor response, including every nested URL container. */
export function parseHostModuleDisplay(payload: unknown): HostModuleDisplayResponse {
  if (!hasExactKeys(payload, ["module", "viewer"])) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const viewer = parseDisplayViewer(payload.viewer);
  const entry = payload.module;
  if (
    !hasExactKeys(entry, [
      "api",
      "contributions",
      "display",
      "id",
      "page",
      "permissions",
      "realtime",
      "version",
    ]) ||
    !hasExactKeys(entry.api, ["baseUrl"]) ||
    !hasExactKeys(entry.display, ["url"]) ||
    !hasExactKeys(entry.page, ["url"]) ||
    !hasExactKeys(entry.realtime, ["baseUrl"])
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }

  const id = nonEmptyString(entry.id);
  const version = nonEmptyString(entry.version);
  const apiBaseUrl = rootRelativePath(entry.api, "baseUrl");
  const uiUrl = rootRelativePath(entry.display, "url");
  const displayPageUrl = rootRelativePath(entry.page, "url");
  const realtimeBaseUrl = rootRelativePath(entry.realtime, "baseUrl");
  const permissions = entry.permissions;
  if (
    id === undefined ||
    !isModuleId(id) ||
    version === undefined ||
    !isSemanticVersion(version) ||
    apiBaseUrl === undefined ||
    uiUrl === undefined ||
    displayPageUrl === undefined ||
    realtimeBaseUrl === undefined ||
    !Array.isArray(permissions) ||
    permissions.some((permission) => typeof permission !== "string" || permission.length === 0) ||
    new Set(permissions).size !== permissions.length
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }

  return Object.freeze({
    module: Object.freeze({
      apiBaseUrl,
      contributions: parseContributions(entry.contributions),
      displayPageUrl,
      id,
      // A display's device holds nothing at a scope (ADR 0090 §4, ADR 0094 §6).
      permissionScopes: Object.freeze({}),
      permissions: Object.freeze([...(permissions as string[])]),
      realtimeBaseUrl,
      uiUrl,
      version,
    }),
    viewer,
  });
}

/** A same-origin, credential-carrying platform mutation. Mirrors `auth-protocol.ts`'s `postJson`:
 * `redirect: "error"` so a misconfigured deployment cannot silently follow a redirect with the
 * device's cookies attached, and no thrown value ever carries the request body. */
async function requestPlatformMutation(
  config: EkklesiaHostConfig,
  rootRelativePath: string,
  body: unknown,
  signal?: AbortSignal,
  method: "PATCH" | "POST" | "PUT" = "POST",
): Promise<unknown> {
  const performRequest = config.fetch ?? fetch;
  let response: Response;
  try {
    response = await performRequest(resolveApiUrl(config, rootRelativePath), {
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "include",
      headers: { accept: "application/json", "content-type": "application/json" },
      method,
      redirect: "error",
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new HostProtocolError("HOST_REQUEST_FAILED", { cause: error });
  }
  if (response.status === 401 || response.status === 403) {
    throw new HostProtocolError("HOST_UNAUTHENTICATED");
  }
  if (!response.ok) {
    throw new HostProtocolError("HOST_REQUEST_FAILED");
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
}

type ChangeMethod = "POST" | "PATCH" | "PUT" | "DELETE";

/** What the server's refusals of one kind of change mean to the page that asked for it. */
interface ChangeRefusals {
  /** The code of a `409`, each with this shell's own. */
  readonly conflicts: Readonly<Record<string, HostProtocolErrorCode>>;
  /** What a `404` means: the thing being changed is gone. */
  readonly missing: HostProtocolErrorCode;
}

/**
 * One administrator's change to something the platform keeps (the navigation, a device, a room),
 * same-origin and credentialed like every platform mutation, with `redirect: "error"`. A conflict the
 * server names (a name already taken, the list changed elsewhere, a thing that is gone) becomes its
 * own error code so the page can say what happened; everything else is a plain request failure. No
 * thrown value carries the request body or the response.
 */
async function requestChange(
  config: EkklesiaHostConfig,
  rootRelativePath: string,
  method: ChangeMethod,
  refusals: ChangeRefusals,
  body?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const performRequest = config.fetch ?? fetch;
  let response: Response;
  try {
    response = await performRequest(resolveApiUrl(config, rootRelativePath), {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
      credentials: "include",
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      method,
      redirect: "error",
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new HostProtocolError("HOST_REQUEST_FAILED", { cause: error });
  }
  if (response.status === 401) {
    throw new HostProtocolError("HOST_UNAUTHENTICATED");
  }
  if (response.status === 403) {
    throw new HostProtocolError("HOST_ACCESS_DENIED");
  }
  if (response.status === 404) {
    throw new HostProtocolError(refusals.missing);
  }
  if (response.status === 409) {
    let code: unknown;
    try {
      code = ((await response.json()) as { code?: unknown }).code;
    } catch {
      code = undefined;
    }
    throw new HostProtocolError(
      typeof code === "string" && Object.hasOwn(refusals.conflicts, code)
        ? (refusals.conflicts[code] ?? "HOST_REQUEST_FAILED")
        : "HOST_REQUEST_FAILED",
    );
  }
  if (!response.ok) {
    throw new HostProtocolError("HOST_REQUEST_FAILED");
  }
  if (response.status === 204) {
    return undefined;
  }
  try {
    return (await response.json()) as unknown;
  } catch (error) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID", { cause: error });
  }
}

/**
 * Asks the host to start pairing this screen, and returns the code to put on it.
 *
 * The response deliberately carries no secret. The value that proves this browser is the one that
 * asked travels in an HttpOnly cookie the host sets, so nothing here — and nothing anyone reads off
 * the screen — can be used to collect the device's credential (ADR 0036).
 */
export async function requestDevicePairing(
  config: EkklesiaHostConfig,
  /** The module display this screen is on, or `undefined` on the platform's own `/display/setup`,
   * which pairs a platform display with no module yet (ADR 0065). */
  moduleId: string | undefined,
  signal?: AbortSignal,
): Promise<{ readonly code: string; readonly pollIntervalMs: number }> {
  const payload = await requestPlatformMutation(
    config,
    "/api/v1/device-pairing/requests",
    moduleId === undefined ? {} : { moduleId },
    signal,
  );
  if (!hasExactKeys(payload, ["code", "expiresAt", "pollIntervalMs"])) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const code = nonEmptyString(payload.code);
  const pollIntervalMs = payload.pollIntervalMs;
  if (
    code === undefined ||
    typeof pollIntervalMs !== "number" ||
    !Number.isFinite(pollIntervalMs)
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({ code, pollIntervalMs: Math.max(1000, Math.trunc(pollIntervalMs)) });
}

/** Asks whether this screen has been approved yet. When it has, the host issues the device session
 * in a `Set-Cookie` the browser stores and this code never sees. */
export async function pollDevicePairing(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<string> {
  const payload = await requestPlatformMutation(
    config,
    "/api/v1/device-pairing/claims",
    {},
    signal,
  );
  if (!hasExactKeys(payload, ["status"])) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const status = nonEmptyString(payload.status);
  if (status === undefined) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return status;
}

/** What a device is (ADR 0138 §1): a screen showing a page of this installation, or a computer. */
export type HostDeviceKind = "screen" | "computer";

/** One paired device, as Settings → Devices shows it. Deliberately no credential, no hash, and no
 * pairing history — none of that is anything an operator can act on. `lastSeenAt` is coarse by
 * design (the server records it at most every few minutes), so it says when a screen was last in
 * touch, never that it is online right now. */
export interface HostDeviceSummary {
  readonly id: string;
  readonly kind: HostDeviceKind;
  readonly name: string;
  /** Another device had this name first, before names were unique (ADR 0138 §3): it needs one of its
   * own. */
  readonly needsNewName: boolean;
  /** The room it is in, one of the list's `rooms`; none when it is in no room, or its room is gone. */
  readonly roomId: string | undefined;
  readonly permissions: readonly string[];
  readonly revoked: boolean;
  readonly pairedAt: Date | undefined;
  readonly lastSeenAt: Date | undefined;
}

/** A room devices are in (ADR 0138 §2). */
export interface HostRoom {
  readonly id: string;
  readonly name: string;
}

/** Every device, and the rooms in the order the church put them in. */
export interface HostDeviceList {
  readonly devices: readonly HostDeviceSummary[];
  readonly rooms: readonly HostRoom[];
}

/** An optional ISO timestamp from the server: a `Date`, or `undefined` when absent or unreadable. */
function optionalTimestamp(value: unknown): Date | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** A null-or-string field from the server: the string, `undefined` for `null`, or an error. */
function nullableString(value: unknown): string | undefined {
  if (value === null) {
    return undefined;
  }
  const text = nonEmptyString(value);
  if (text === undefined) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return text;
}

/**
 * Looks up a screen waiting to be paired by the code it shows. `moduleId` is the module display it
 * asked from, or `undefined` for a platform display from `/display/setup` (ADR 0065), for which the
 * administrator may choose a module.
 */
export async function lookupDevicePairing(
  config: EkklesiaHostConfig,
  code: string,
  signal?: AbortSignal,
): Promise<{ readonly moduleId: string | undefined; readonly permissionId: string | undefined }> {
  const payload = await requestPlatformMutation(
    config,
    "/api/v1/device-pairing/lookups",
    { code },
    signal,
  );
  if (!hasExactKeys(payload, ["expiresAt", "moduleId", "permissionId", "requestedAt"])) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const moduleId = nullableString(payload.moduleId);
  const permissionId = nullableString(payload.permissionId);
  if ((moduleId === undefined) !== (permissionId === undefined)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({ moduleId, permissionId });
}

const DEVICE_REFUSALS: ChangeRefusals = Object.freeze({
  conflicts: Object.freeze({
    DEVICE_NAME_TAKEN: "DEVICE_NAME_TAKEN",
    ROOM_LIMIT_REACHED: "ROOM_LIMIT_REACHED",
    ROOM_NAME_TAKEN: "ROOM_NAME_TAKEN",
    ROOM_NOT_FOUND: "ROOMS_CHANGED",
    ROOM_ORDER_STALE: "ROOMS_CHANGED",
  }),
  missing: "DEVICE_NOT_FOUND",
} as const);

const ROOM_REFUSALS: ChangeRefusals = Object.freeze({
  conflicts: DEVICE_REFUSALS.conflicts,
  missing: "ROOMS_CHANGED",
} as const);

const DEVICES_PATH = "/api/v1/devices";
const ROOMS_PATH = "/api/v1/rooms";

/**
 * Approves a waiting screen, names it, and puts it in a room. `moduleId`, for a platform display, is
 * the installed display module the administrator chose for it to show (ADR 0065); omitted, it shows
 * nothing yet. `DEVICE_NAME_TAKEN` and `ROOMS_CHANGED` leave the screen waiting, so another choice
 * can be made with the same code.
 */
export async function approveDevicePairing(
  config: EkklesiaHostConfig,
  approval: {
    readonly code: string;
    readonly deviceName: string;
    readonly moduleId?: string | undefined;
    readonly roomId?: string | undefined;
  },
  signal?: AbortSignal,
): Promise<void> {
  await requestChange(
    config,
    "/api/v1/device-pairing/approvals",
    "POST",
    DEVICE_REFUSALS,
    {
      code: approval.code,
      deviceName: approval.deviceName,
      ...(approval.moduleId === undefined ? {} : { moduleId: approval.moduleId }),
      ...(approval.roomId === undefined ? {} : { roomId: approval.roomId }),
    },
    signal,
  );
}

function parseHostRoom(value: unknown): HostRoom {
  const id = nonEmptyString((value as { id?: unknown } | null)?.id);
  const name = nonEmptyString((value as { name?: unknown } | null)?.name);
  if (id === undefined || name === undefined) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({ id, name });
}

/** Every device, removed ones included, and the rooms in order. Requires `core.devices.manage`; anyone
 * else is refused (`HOST_ACCESS_DENIED`). */
export async function listHostDevices(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<HostDeviceList> {
  const payload = await requestPlatformJson(config, DEVICES_PATH, signal, {
    forbidden: "HOST_ACCESS_DENIED",
  });
  if (
    !hasExactKeys(payload, ["devices", "rooms"]) ||
    !Array.isArray(payload.devices) ||
    !Array.isArray(payload.rooms)
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const rooms = Object.freeze(payload.rooms.map(parseHostRoom));
  const devices = payload.devices.map((entry: unknown) => {
    const device = (entry ?? {}) as Readonly<Record<string, unknown>>;
    const id = nonEmptyString(device.id);
    const name = nonEmptyString(device.name);
    const { kind, permissions } = device;
    if (
      id === undefined ||
      name === undefined ||
      !Array.isArray(permissions) ||
      (kind !== "screen" && kind !== "computer")
    ) {
      throw new HostProtocolError("HOST_RESPONSE_INVALID");
    }
    const roomId = nullableString(device.roomId);
    return Object.freeze({
      id,
      kind,
      lastSeenAt: optionalTimestamp(device.lastSeenAt),
      name,
      needsNewName: device.needsNewName === true,
      pairedAt: optionalTimestamp(device.createdAt),
      permissions: Object.freeze(permissions.map((permission) => String(permission))),
      revoked: device.revoked === true,
      // A room removed between the server's two reads left its devices in none.
      roomId: rooms.some((room) => room.id === roomId) ? roomId : undefined,
    });
  });
  return Object.freeze({ devices: Object.freeze(devices), rooms });
}

/** Gives a device another name (ADR 0138 §3), and returns it as the server keeps it. */
export async function renameHostDevice(
  config: EkklesiaHostConfig,
  deviceId: string,
  name: string,
  signal?: AbortSignal,
): Promise<string> {
  const payload = await requestChange(
    config,
    `${DEVICES_PATH}/${encodeURIComponent(deviceId)}/name`,
    "PUT",
    DEVICE_REFUSALS,
    { name },
    signal,
  );
  return storedName(payload);
}

function storedName(payload: unknown): string {
  const name = hasExactKeys(payload, ["name"]) ? nonEmptyString(payload.name) : undefined;
  if (name === undefined) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return name;
}

/** Puts a device in a room (ADR 0138 §2), or in none. */
export async function moveHostDevice(
  config: EkklesiaHostConfig,
  deviceId: string,
  roomId: string | undefined,
  signal?: AbortSignal,
): Promise<void> {
  await requestChange(
    config,
    `${DEVICES_PATH}/${encodeURIComponent(deviceId)}/room`,
    "PUT",
    DEVICE_REFUSALS,
    { roomId: roomId ?? null },
    signal,
  );
}

/** Adds a room after the others. */
export async function createHostRoom(
  config: EkklesiaHostConfig,
  name: string,
  signal?: AbortSignal,
): Promise<HostRoom> {
  const payload = await requestChange(config, ROOMS_PATH, "POST", ROOM_REFUSALS, { name }, signal);
  if (!hasExactKeys(payload, ["room"])) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return parseHostRoom(payload.room);
}

export async function renameHostRoom(
  config: EkklesiaHostConfig,
  roomId: string,
  name: string,
  signal?: AbortSignal,
): Promise<string> {
  const payload = await requestChange(
    config,
    `${ROOMS_PATH}/${encodeURIComponent(roomId)}/name`,
    "PUT",
    ROOM_REFUSALS,
    { name },
    signal,
  );
  return storedName(payload);
}

/** Puts the rooms in this order. `roomIds` is every room, once each. */
export async function orderHostRooms(
  config: EkklesiaHostConfig,
  roomIds: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  await requestChange(config, `${ROOMS_PATH}/order`, "PUT", ROOM_REFUSALS, { roomIds }, signal);
}

/** Takes a room off the list for good. Its devices are in no room from then on (ADR 0138 §2). */
export async function archiveHostRoom(
  config: EkklesiaHostConfig,
  roomId: string,
  signal?: AbortSignal,
): Promise<void> {
  await requestChange(
    config,
    `${ROOMS_PATH}/${encodeURIComponent(roomId)}/archive`,
    "POST",
    ROOM_REFUSALS,
    {},
    signal,
  );
}

export async function revokeHostDevice(
  config: EkklesiaHostConfig,
  deviceId: string,
  signal?: AbortSignal,
): Promise<void> {
  const performRequest = config.fetch ?? fetch;
  let response: Response;
  try {
    response = await performRequest(
      resolveApiUrl(config, `/api/v1/devices/${encodeURIComponent(deviceId)}/revoke`),
      {
        body: "{}",
        cache: "no-store",
        credentials: "include",
        headers: { accept: "application/json", "content-type": "application/json" },
        method: "POST",
        redirect: "error",
        ...(signal ? { signal } : {}),
      },
    );
  } catch (error) {
    throw new HostProtocolError("HOST_REQUEST_FAILED", { cause: error });
  }
  if (!response.ok) {
    throw new HostProtocolError("HOST_REQUEST_FAILED");
  }
}

/** The root-relative address of the platform's own display setup page (ADR 0065). */
export const DISPLAY_SETUP_PATH = "/display/setup";

/**
 * The absolute address a new screen opens to start pairing, whatever is installed: the platform's
 * `/display/setup` on the API origin, which is where the display host lives in both topologies
 * (ADR 0045).
 */
export function displaySetupUrl(config: EkklesiaHostConfig): string {
  return resolveApiUrl(config, DISPLAY_SETUP_PATH);
}

/** One installed module that shows content on screens: what a display can be set to show. */
export interface HostDisplayModule {
  readonly moduleId: string;
  readonly name: string;
  /** The display permission a device needs to show it; a paired display holding it shows it. */
  readonly permissionId: string;
}

/**
 * The modules a display can be set to show (`GET /api/v1/devices/display-modules`, ADR 0065), for
 * the Add device choice and for naming what each paired display shows. Requires
 * `core.devices.manage`. An empty list means no installed module uses displays yet.
 */
export async function listHostDisplayModules(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<readonly HostDisplayModule[]> {
  const payload = await requestPlatformJson(config, "/api/v1/devices/display-modules", signal, {
    forbidden: "HOST_ACCESS_DENIED",
  });
  if (!hasExactKeys(payload, ["modules"]) || !Array.isArray(payload.modules)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze(
    payload.modules.map((entry) => {
      const moduleId = nonEmptyString((entry as { moduleId?: unknown }).moduleId);
      const name = nonEmptyString((entry as { name?: unknown }).name);
      const permissionId = nonEmptyString((entry as { permissionId?: unknown }).permissionId);
      if (
        !hasExactKeys(entry, ["moduleId", "name", "permissionId"]) ||
        !moduleId ||
        !name ||
        !permissionId
      ) {
        throw new HostProtocolError("HOST_RESPONSE_INVALID");
      }
      return Object.freeze({ moduleId, name, permissionId });
    }),
  );
}

/** A paired display as it sees itself (ADR 0065): its name, and the module displays it may show. */
export interface HostDisplaySelf {
  readonly name: string;
  readonly displays: readonly { readonly moduleId: string; readonly url: string }[];
}

/**
 * Asks the platform who this paired display is (`GET /api/v1/device-pairing/self`). Answered only
 * for a device; anyone else — an unpaired or revoked screen, or a person — is `HOST_ACCESS_DENIED`.
 * Each display's `url` is the root-relative module display page, on this same origin.
 */
export async function loadDisplaySelf(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<HostDisplaySelf> {
  const payload = await requestPlatformJson(config, "/api/v1/device-pairing/self", signal, {
    forbidden: "HOST_ACCESS_DENIED",
  });
  if (!hasExactKeys(payload, ["displays", "name"]) || !Array.isArray(payload.displays)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const name = nonEmptyString(payload.name);
  if (name === undefined) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    displays: Object.freeze(
      payload.displays.map((entry) => {
        const moduleId = nonEmptyString((entry as { moduleId?: unknown }).moduleId);
        const url = rootRelativePath(entry, "url");
        if (!hasExactKeys(entry, ["moduleId", "url"]) || !moduleId || !url) {
          throw new HostProtocolError("HOST_RESPONSE_INVALID");
        }
        return Object.freeze({ moduleId, url });
      }),
    ),
    name,
  });
}

/**
 * Changes what a paired display shows (`PUT /api/v1/devices/<id>/display`, ADR 0065): an installed
 * display module, or `undefined` for nothing. The same display — same identity, name, and
 * credential — before and after; the screen picks the change up on its own.
 */
export async function setHostDisplayTarget(
  config: EkklesiaHostConfig,
  deviceId: string,
  moduleId: string | undefined,
  signal?: AbortSignal,
): Promise<void> {
  await requestPlatformMutation(
    config,
    `/api/v1/devices/${encodeURIComponent(deviceId)}/display`,
    { moduleId: moduleId ?? null },
    signal,
    "PUT",
  );
}

/** One installed module as module lifecycle reports it (ADR 0028): what it is and whether it runs. */
export interface HostModuleLifecycleSummary {
  readonly id: string;
  readonly version: string;
  readonly state: "running" | "disabled" | "blocked";
}

const MODULE_RUNTIME_STATES = new Set(["running", "disabled", "blocked"]);

/**
 * The installed modules and whether each is running, from the existing lifecycle resource
 * (`GET /api/v1/module-lifecycle`). It requires `core.modules.lifecycle.manage` — the same permission
 * that shows Discover — so a person who may not see Discover is refused, never shown a partial list.
 */
export async function listHostModuleLifecycle(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<readonly HostModuleLifecycleSummary[]> {
  const payload = await requestPlatformJson(config, "/api/v1/module-lifecycle", signal, {
    forbidden: "HOST_ACCESS_DENIED",
  });
  const modules =
    typeof payload === "object" && payload !== null && "modules" in payload
      ? (payload as { modules: unknown }).modules
      : undefined;
  if (!Array.isArray(modules)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze(
    modules.map((module) => {
      const id = nonEmptyString((module as { id?: unknown }).id);
      const version = nonEmptyString((module as { version?: unknown }).version);
      const state = (module as { runtime?: { state?: unknown } }).runtime?.state;
      if (
        id === undefined ||
        version === undefined ||
        typeof state !== "string" ||
        !MODULE_RUNTIME_STATES.has(state)
      ) {
        throw new HostProtocolError("HOST_RESPONSE_INVALID");
      }
      return Object.freeze({ id, state: state as HostModuleLifecycleSummary["state"], version });
    }),
  );
}

/** Reads one exact `/display/<module-id>` pathname without accepting a trailing path or traversal. */
export function parseDisplayRoute(pathname: string): string {
  const match = /^\/display\/([^/]+)$/u.exec(pathname);
  if (!match?.[1]) {
    throw new HostProtocolError("DISPLAY_ROUTE_INVALID");
  }
  let moduleId: string;
  try {
    moduleId = decodeURIComponent(match[1]);
  } catch {
    throw new HostProtocolError("DISPLAY_ROUTE_INVALID");
  }
  if (!isModuleId(moduleId)) {
    throw new HostProtocolError("DISPLAY_ROUTE_INVALID");
  }
  return moduleId;
}

/** The only platform path a display browser builds, from a module id already validated above. */
export function moduleDisplayDescriptorPath(moduleId: string): string {
  if (!isModuleId(moduleId)) {
    throw new HostProtocolError("DISPLAY_ROUTE_INVALID");
  }
  return `${MODULE_DISPLAYS_PATH}/${encodeURIComponent(moduleId)}`;
}

/**
 * One module as the Dashboard presents it.
 *
 * The mount descriptor is nested exactly as the server sends it, not flattened into this object.
 * That keeps the two concerns visibly separate in the browser as well as on the wire: `descriptor`
 * is the host-neutral "what and how to mount", and `name` is Ekklesia's presentation of it. Nothing
 * about a group is stored on the module — a module does not know, and must not know, where it has
 * been placed.
 */
export interface DashboardNavigationEntry {
  readonly name: string;
  readonly descriptor: HostModuleUiDescriptor;
  /** The Lucide name the module declared (manifest v9, ADR 0063), or `undefined` for the generic
   * module icon. */
  readonly icon: string | undefined;
  /** What its own navigation calls its landing view (ADR 0069): the module's `landingLabel`, or its
   * own display name, already resolved by the server. */
  readonly landingLabel: string;
  /** The Lucide name beside the landing entry, or `undefined` for a text-only entry. */
  readonly landingIcon: string | undefined;
  /** Its primary pages, in its declared order; empty for a single-page module — which has no module
   * navigation of its own (ADR 0069). */
  readonly pages: readonly DashboardModulePage[];
}

export interface DashboardNavigationGroup {
  /** Opaque and stable; the shell uses it as a React key and never displays it. */
  readonly id: string;
  readonly label: string;
  /** The platform icon an administrator chose for it, or `undefined` for the generic folder
   * (ADR 0067). */
  readonly icon: string | undefined;
  readonly modules: readonly DashboardNavigationEntry[];
}

/**
 * The whole navigation the shell renders, already resolved and ordered by the server.
 *
 * The browser performs no grouping, no sorting, and no joining of its own: it does not read
 * manifests, does not know which module belongs where, and could not compute this view if it wanted
 * to. Ordering arrives as array order, so a change to the server's ordering rules needs no shell
 * change at all.
 */
export interface DashboardNavigation {
  readonly groups: readonly DashboardNavigationGroup[];
  readonly ungrouped: readonly DashboardNavigationEntry[];
}

/** Strict: the module's declared icon (`null` for none), its resolved landing label and landing icon
 * (`null` for none), and pages, each in the manifest's grammar, with no repeated page id or path. */
function parseModuleNavigation(value: unknown): {
  readonly icon: string | undefined;
  readonly landingLabel: string;
  readonly landingIcon: string | undefined;
  readonly pages: readonly DashboardModulePage[];
} {
  if (
    !hasExactKeys(value, ["icon", "landingIcon", "landingLabel", "pages"]) ||
    (value.icon !== null && !isModuleIconName(value.icon)) ||
    (value.landingIcon !== null && !isModuleIconName(value.landingIcon)) ||
    !isDashboardNavigationLabel(value.landingLabel, 120) ||
    !Array.isArray(value.pages) ||
    value.pages.length > 12 ||
    !value.pages.every(isDashboardModulePage)
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const pages = value.pages as readonly DashboardModulePageWire[];
  if (
    new Set(pages.map((page) => page.id)).size !== pages.length ||
    new Set(pages.map((page) => page.path)).size !== pages.length
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    icon: value.icon === null ? undefined : (value.icon as string),
    landingLabel: value.landingLabel,
    landingIcon: value.landingIcon === null ? undefined : (value.landingIcon as string),
    pages: Object.freeze(
      pages.map((page) =>
        Object.freeze({
          id: page.id,
          label: page.label,
          icon: page.icon === null ? undefined : page.icon,
          path: page.path,
        }),
      ),
    ),
  });
}

function parseNavigationEntry(entry: unknown): DashboardNavigationEntry {
  const name = nestedString(entry, "name");
  if (name === undefined || !hasExactKeys(entry, ["module", "name", "navigation"])) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const navigation = parseModuleNavigation(entry.navigation);
  return Object.freeze({
    descriptor: parseDescriptor(entry.module),
    icon: navigation.icon,
    landingIcon: navigation.landingIcon,
    landingLabel: navigation.landingLabel,
    name,
    pages: navigation.pages,
  });
}

/** Strict, total validation, exactly like the inventory parser: a malformed group or entry fails
 * the whole document rather than rendering a half-built navigation. */
export function parseDashboardNavigation(payload: unknown): DashboardNavigation {
  const groups = isRecord(payload) ? payload.groups : undefined;
  const ungrouped = isRecord(payload) ? payload.ungrouped : undefined;
  if (!Array.isArray(groups) || !Array.isArray(ungrouped)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    groups: Object.freeze(
      groups.map((group): DashboardNavigationGroup => {
        const id = nestedString(group, "id");
        const label = nestedString(group, "label");
        const modules = isRecord(group) ? group.modules : undefined;
        const icon = isRecord(group) ? group.icon : undefined;
        if (
          id === undefined ||
          label === undefined ||
          !Array.isArray(modules) ||
          (icon !== undefined && icon !== null && !isModuleIconName(icon))
        ) {
          throw new HostProtocolError("HOST_RESPONSE_INVALID");
        }
        return Object.freeze({
          icon: typeof icon === "string" ? icon : undefined,
          id,
          label,
          modules: Object.freeze(modules.map((entry) => parseNavigationEntry(entry))),
        });
      }),
    ),
    ungrouped: Object.freeze(ungrouped.map((entry) => parseNavigationEntry(entry))),
  });
}

/**
 * One installed module with a Dashboard UI, as Settings → Navigation arranges it (ADR 0067): its
 * name, its own icon, its own pages' labels (which travel with it), and whether it is running.
 * Everything here is the server's, resolved from the installed module — never something this page
 * sent.
 */
export interface NavigationLayoutModule {
  readonly id: string;
  readonly name: string;
  readonly icon: string | undefined;
  readonly pages: readonly string[];
  readonly state: "running" | "disabled" | "blocked";
}

export interface NavigationLayoutGroup {
  readonly id: string;
  readonly label: string;
  readonly icon: string | undefined;
  readonly modules: readonly NavigationLayoutModule[];
}

/** The arrangement an administrator edits: every group, empty or not, and every installed module
 * with a Dashboard UI exactly once — in a group, or ungrouped. */
export interface NavigationLayout {
  readonly groups: readonly NavigationLayoutGroup[];
  readonly ungrouped: readonly NavigationLayoutModule[];
}

// Plain literals, not templates over `DASHBOARD_NAVIGATION_PATH`, so a bundle that never edits the
// navigation (the display host) drops them entirely.
const NAVIGATION_LAYOUT_PATH = "/api/v1/dashboard/navigation/layout";
const NAVIGATION_GROUPS_PATH = "/api/v1/dashboard/navigation/groups";
const LAYOUT_MODULE_STATES: ReadonlySet<string> = new Set(["running", "disabled", "blocked"]);

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && [...value].length <= max;
}

function parseLayoutModule(value: unknown): NavigationLayoutModule {
  if (
    !hasExactKeys(value, ["icon", "id", "name", "pages", "state"]) ||
    typeof value.id !== "string" ||
    !isModuleId(value.id) ||
    !boundedText(value.name, 120) ||
    (value.icon !== null && !isModuleIconName(value.icon)) ||
    !Array.isArray(value.pages) ||
    value.pages.length > 12 ||
    !value.pages.every((page) => boundedText(page, 60)) ||
    typeof value.state !== "string" ||
    !LAYOUT_MODULE_STATES.has(value.state)
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    icon: value.icon === null ? undefined : (value.icon as string),
    id: value.id,
    name: value.name,
    pages: Object.freeze([...(value.pages as string[])]),
    state: value.state as NavigationLayoutModule["state"],
  });
}

/** Strict, total validation of the editor's view: exact keys at every level, known icons, and every
 * module and group exactly once. */
export function parseNavigationLayout(value: unknown): NavigationLayout {
  if (
    !hasExactKeys(value, ["groups", "ungrouped"]) ||
    !Array.isArray(value.groups) ||
    !Array.isArray(value.ungrouped)
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const groups = value.groups.map((group): NavigationLayoutGroup => {
    if (
      !hasExactKeys(group, ["icon", "id", "label", "modules"]) ||
      typeof group.id !== "string" ||
      !isModuleId(group.id) ||
      // 120, not 60: a group named under ADR 0027's longer limit still displays (ADR 0067).
      !boundedText(group.label, 120) ||
      (group.icon !== null && !isModuleIconName(group.icon)) ||
      !Array.isArray(group.modules)
    ) {
      throw new HostProtocolError("HOST_RESPONSE_INVALID");
    }
    return Object.freeze({
      icon: group.icon === null ? undefined : (group.icon as string),
      id: group.id,
      label: group.label,
      modules: Object.freeze(group.modules.map(parseLayoutModule)),
    });
  });
  const ungrouped = value.ungrouped.map(parseLayoutModule);
  const moduleIds = [...groups.flatMap((group) => group.modules), ...ungrouped].map(
    (module) => module.id,
  );
  if (
    new Set(groups.map((group) => group.id)).size !== groups.length ||
    new Set(moduleIds).size !== moduleIds.length
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({ groups: Object.freeze(groups), ungrouped: Object.freeze(ungrouped) });
}

/** A navigation group as the server answers a create or a change. */
export interface NavigationGroupSummary {
  readonly id: string;
  readonly label: string;
  readonly icon: string | undefined;
}

function parseNavigationGroupSummary(value: unknown): NavigationGroupSummary {
  if (
    !hasExactKeys(value, ["icon", "id", "label", "order"]) ||
    typeof value.id !== "string" ||
    !isModuleId(value.id) ||
    !boundedText(value.label, 120) ||
    (value.icon !== null && !isModuleIconName(value.icon))
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    icon: value.icon === null ? undefined : (value.icon as string),
    id: value.id,
    label: value.label,
  });
}

const NAVIGATION_REFUSALS: ChangeRefusals = Object.freeze({
  conflicts: Object.freeze({
    DASHBOARD_GROUP_LABEL_TAKEN: "NAVIGATION_GROUP_NAME_TAKEN",
    DASHBOARD_GROUP_LIMIT_REACHED: "NAVIGATION_GROUP_LIMIT_REACHED",
    DASHBOARD_LAYOUT_STALE: "NAVIGATION_LAYOUT_STALE",
  }),
  // The group was deleted somewhere else: the arrangement this page holds is out of date.
  missing: "NAVIGATION_LAYOUT_STALE",
} as const);

/** One change to the Dashboard's navigation (ADR 0067). */
function requestNavigationChange(
  config: EkklesiaHostConfig,
  rootRelativePath: string,
  method: ChangeMethod,
  body?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  return requestChange(config, rootRelativePath, method, NAVIGATION_REFUSALS, body, signal);
}

/** The arrangement Settings → Navigation edits. Requires `core.dashboard.navigation.manage`; anyone
 * else is refused (`HOST_ACCESS_DENIED`), never shown a partial view. */
export async function loadNavigationLayout(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<NavigationLayout> {
  return parseNavigationLayout(
    await requestPlatformJson(config, NAVIGATION_LAYOUT_PATH, signal, {
      forbidden: "HOST_ACCESS_DENIED",
    }),
  );
}

/** Saves one whole arrangement, once a move is finished, and returns it as the server now has it.
 * Only identifiers travel: every name, icon, and state comes back from the server. */
export async function saveNavigationLayout(
  config: EkklesiaHostConfig,
  layout: NavigationLayout,
  signal?: AbortSignal,
): Promise<NavigationLayout> {
  return parseNavigationLayout(
    await requestNavigationChange(
      config,
      NAVIGATION_LAYOUT_PATH,
      "PUT",
      {
        groups: layout.groups.map((group) => ({
          id: group.id,
          modules: group.modules.map((module) => module.id),
        })),
        ungrouped: layout.ungrouped.map((module) => module.id),
      },
      signal,
    ),
  );
}

export async function createNavigationGroup(
  config: EkklesiaHostConfig,
  group: { readonly label: string; readonly icon: string | undefined },
  signal?: AbortSignal,
): Promise<NavigationGroupSummary> {
  return parseNavigationGroupSummary(
    await requestNavigationChange(
      config,
      NAVIGATION_GROUPS_PATH,
      "POST",
      { icon: group.icon ?? null, label: group.label },
      signal,
    ),
  );
}

export async function updateNavigationGroup(
  config: EkklesiaHostConfig,
  groupId: string,
  change: { readonly label: string; readonly icon: string | undefined },
  signal?: AbortSignal,
): Promise<NavigationGroupSummary> {
  if (!isModuleId(groupId)) {
    throw new HostProtocolError("HOST_REQUEST_FAILED");
  }
  return parseNavigationGroupSummary(
    await requestNavigationChange(
      config,
      `${NAVIGATION_GROUPS_PATH}/${encodeURIComponent(groupId)}`,
      "PATCH",
      { icon: change.icon ?? null, label: change.label },
      signal,
    ),
  );
}

/** Deletes a group. Its modules return to Ungrouped; none is removed, turned off, or uninstalled. */
export async function deleteNavigationGroup(
  config: EkklesiaHostConfig,
  groupId: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!isModuleId(groupId)) {
    throw new HostProtocolError("HOST_REQUEST_FAILED");
  }
  await requestNavigationChange(
    config,
    `${NAVIGATION_GROUPS_PATH}/${encodeURIComponent(groupId)}`,
    "DELETE",
    undefined,
    signal,
  );
}

/** `/api/v1/principal`'s two documented shapes, narrowed to the browser-owned `ModuleUiPrincipal`
 * the UI SDK defines. Nothing else the endpoint might ever return is carried into module UI. */
export function parseHostPrincipal(payload: unknown): ModuleUiPrincipal {
  if (!isRecord(payload)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  if (payload.kind === "anonymous") {
    return { kind: "anonymous" };
  }
  const userId = nonEmptyString(payload.userId);
  if (payload.kind === "authenticated" && userId !== undefined) {
    return { kind: "authenticated", userId };
  }
  throw new HostProtocolError("HOST_RESPONSE_INVALID");
}

/**
 * The API origin a Dashboard page was served with (ADR 0045).
 *
 * `declared` is the `content` of the page's `<meta name="ekklesia-api-origin">`, which the serving API
 * fills in at startup. Absent or empty means the API shares this page's origin, the same-origin
 * topology. Anything else must be exactly a canonical `http(s)` origin — no path, no trailing slash,
 * no credentials, no query — or the result is `undefined` and the page must fail closed rather than
 * send credentialed requests to an address it cannot vouch for.
 */
export function resolveApiOrigin(
  declared: string | null | undefined,
  pageOrigin: string,
): string | undefined {
  if (declared === null || declared === undefined || declared === "") {
    return pageOrigin;
  }
  let url: URL;
  try {
    url = new URL(declared);
  } catch {
    return undefined;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.origin !== declared) {
    return undefined;
  }
  return url.origin;
}

/** Resolves a root-relative platform path against the configured API origin. The one place the
 * shell turns a server-produced path into an absolute URL. */
export function resolveApiUrl(config: EkklesiaHostConfig, rootRelativePath: string): string {
  return new URL(rootRelativePath, config.apiBaseUrl).href;
}

/**
 * Every request this shell makes to Ekklesia carries credentials.
 *
 * Same-origin that is simply the session cookie. Split-origin — the development shape the platform's
 * trusted-origin configuration already supports — it is what makes the cookie travel at all, and it
 * works only because the API reflects an exact trusted origin with
 * `Access-Control-Allow-Credentials: true` and never a wildcard. This does not weaken that policy;
 * it is the client half of it.
 */
async function requestPlatformJson(
  config: EkklesiaHostConfig,
  rootRelativePath: string,
  signal?: AbortSignal,
  statusCodes: {
    readonly forbidden?: HostProtocolErrorCode;
    readonly notFound?: HostProtocolErrorCode;
  } = {},
): Promise<unknown> {
  const performRequest = config.fetch ?? fetch;
  let response: Response;
  try {
    response = await performRequest(resolveApiUrl(config, rootRelativePath), {
      credentials: "include",
      headers: { accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new HostProtocolError("HOST_REQUEST_FAILED", { cause: error });
  }
  if (response.status === 401) {
    throw new HostProtocolError("HOST_UNAUTHENTICATED");
  }
  if (response.status === 403) {
    throw new HostProtocolError(statusCodes.forbidden ?? "HOST_UNAUTHENTICATED");
  }
  if (response.status === 404 && statusCodes.notFound) {
    throw new HostProtocolError(statusCodes.notFound);
  }
  if (!response.ok) {
    throw new HostProtocolError("HOST_REQUEST_FAILED");
  }
  try {
    return (await response.json()) as unknown;
  } catch (error) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID", { cause: error });
  }
}

/** Who is viewing. Anonymous is a normal answer, not a failure: the shell renders a sign-in prompt
 * rather than an error, and never asks for the inventory it would be refused. */
export async function loadHostPrincipal(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<ModuleUiPrincipal> {
  return parseHostPrincipal(await requestPlatformJson(config, PRINCIPAL_PATH, signal));
}

/** Strict validation of the church's time zone: exactly one key, holding a name or `null`. Whether
 * the name is a time zone was the server's to decide, when it was set and when it answered. */
export function parseInstallationTimeZone(payload: unknown): string | null {
  if (!hasExactKeys(payload, ["timeZone"])) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const { timeZone } = payload;
  if (timeZone === null) {
    return null;
  }
  const name = nonEmptyString(timeZone);
  if (name === undefined || name.length > 64) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return name;
}

/**
 * The church's time zone for module UI (ADR 0142), or `undefined` when it couldn't be read. It never
 * stops a host from starting: a module is then told nothing, which it can tell from "not set".
 */
export async function loadInstallationTimeZone(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<string | null | undefined> {
  try {
    return parseInstallationTimeZone(
      await requestPlatformJson(config, INSTALLATION_TIME_ZONE_PATH, signal),
    );
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    console.error("[ekklesia] the time zone is unavailable", error);
    return undefined;
  }
}

/** The resolved Dashboard navigation: the same mountable modules, arranged as this installation has
 * configured them (ADR 0027). */
export async function loadDashboardNavigation(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<DashboardNavigation> {
  return parseDashboardNavigation(
    await requestPlatformJson(config, DASHBOARD_NAVIGATION_PATH, signal, {
      forbidden: "HOST_ACCESS_DENIED",
    }),
  );
}

/**
 * Resolves the one display the outer host route named.
 *
 * The module id chooses only this host-owned descriptor resource. It never chooses a file: the
 * response supplies the validated display artifact URL, API root, and realtime root, and the
 * strict parser above rejects anything absolute, protocol-relative, or structurally ambiguous.
 */
export async function loadModuleDisplay(
  config: EkklesiaHostConfig,
  moduleId: string,
  signal?: AbortSignal,
): Promise<HostModuleDisplayResponse> {
  const payload = await requestPlatformJson(config, moduleDisplayDescriptorPath(moduleId), signal, {
    forbidden: "DISPLAY_ACCESS_DENIED",
    notFound: "DISPLAY_NOT_AVAILABLE",
  });
  const response = parseHostModuleDisplay(payload);
  if (response.module.id !== moduleId) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return response;
}

export type DisplayHostBootstrap = {
  readonly status: "ready";
  readonly descriptor: HostModuleUiDescriptor;
  readonly principal: ModuleUiPrincipal;
  /** The church's time zone, `null` while none is set, or `undefined` when it couldn't be read. */
  readonly timeZone: string | null | undefined;
};

/**
 * Descriptor first, deliberately — the opposite of the Dashboard's principal-first bootstrap.
 *
 * The Dashboard asks who you are before asking what you may mount, because it is asking about a
 * person and `/api/v1/principal` answers that plainly. A display cannot: a paired device is
 * anonymous to that endpoint by design (ADR 0036), so a principal-first display would conclude that
 * every device in the building was signed out. The descriptor is the actual authorization boundary
 * for a display, and it reports the viewer it authorized, so one request settles both questions for
 * a person and a device alike.
 *
 * A denied descriptor throws `DISPLAY_ACCESS_DENIED`, which is what the host turns into pairing.
 */
export async function bootstrapDisplayHost(
  config: EkklesiaHostConfig,
  moduleId: string,
  signal?: AbortSignal,
): Promise<DisplayHostBootstrap> {
  const response = await loadModuleDisplay(config, moduleId, signal);
  // Asked for on its own rather than added to the descriptor: a display keeps its host script for as
  // long as its page stays open, and one from before this would refuse a descriptor with more in it.
  const timeZone = await loadInstallationTimeZone(config, signal);
  return Object.freeze({
    descriptor: response.module,
    principal: response.viewer,
    status: "ready" as const,
    timeZone,
  });
}

/** One module's settings destination, as the server evaluated it for this viewer (ADR 0061). */
export interface DashboardSettingsModule {
  readonly id: string;
  readonly name: string;
  /** `false` for a disabled or blocked module: its address says so, and navigation omits it. */
  readonly available: boolean;
}

/**
 * The Roles & Access views the server authorizes for this viewer (ADR 0097 §9), each decided by the
 * same check as its route. Presentation hints, never authority: every route still decides.
 */
export interface DashboardSettingsAccess {
  readonly findAccount: boolean;
  readonly roles: boolean;
  readonly editRoles: boolean;
  readonly assignRoles: boolean;
  readonly manageGrants: boolean;
  readonly inspect: boolean;
  readonly review: boolean;
}

const SETTINGS_ACCESS_KEYS = [
  "assignRoles",
  "editRoles",
  "findAccount",
  "inspect",
  "manageGrants",
  "review",
  "roles",
] as const;

/** No view authorized: what a response without the `access` object means. */
export const NO_SETTINGS_ACCESS: DashboardSettingsAccess = Object.freeze({
  assignRoles: false,
  editRoles: false,
  findAccount: false,
  inspect: false,
  manageGrants: false,
  review: false,
  roles: false,
});

/** Which Settings destinations this viewer may see. Presentation hints, never authority. */
export interface DashboardSettings {
  /**
   * The sections this viewer may see **and** this build has pages for, in navigation order. The
   * server may authorize a section whose page has not shipped (ADR 0097 §15); it is left out here,
   * so nothing links to it.
   */
  readonly sections: readonly SettingsSection[];
  readonly modules: readonly DashboardSettingsModule[];
  /** The Roles & Access views the server authorizes. No page consumes them until task 19b. */
  readonly access: DashboardSettingsAccess;
  /** How many modules wait for this viewer to update them (ADR 0143). */
  readonly updates: number;
  /** Whether a newer version of the platform itself does (ADR 0152). */
  readonly systemUpdate: boolean;
}

const settingsSectionNames: ReadonlySet<string> = new Set(SETTINGS_SECTION_NAMES);
const shippedSettingsSections: ReadonlySet<string> = new Set(SETTINGS_SECTIONS);

function parseSettingsAccess(value: unknown): DashboardSettingsAccess {
  if (
    !hasExactKeys(value, SETTINGS_ACCESS_KEYS) ||
    !SETTINGS_ACCESS_KEYS.every((key) => typeof value[key] === "boolean")
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    assignRoles: value.assignRoles as boolean,
    editRoles: value.editRoles as boolean,
    findAccount: value.findAccount as boolean,
    inspect: value.inspect as boolean,
    manageGrants: value.manageGrants as boolean,
    review: value.review as boolean,
    roles: value.roles as boolean,
  });
}

/**
 * Strict, total validation of the Settings view: exact keys, known section names only and each at
 * most once, the `access` views as exactly seven booleans, and module ids and names as bounded
 * strings. Anything else is a malformed response.
 *
 * A response without `access`, as an API from before ADR 0097 sends, is read as authorizing no view,
 * and one without `updates` or `systemUpdate`, from before ADR 0143 and 0152, as having none.
 * Every known section name is accepted, but only the sections this build has pages for are kept.
 */
export function parseDashboardSettings(value: unknown): DashboardSettings {
  if (
    !hasExactKeys(value, ["modules", "sections"]) &&
    !hasExactKeys(value, ["access", "modules", "sections"]) &&
    !hasExactKeys(value, ["access", "modules", "sections", "updates"]) &&
    !hasExactKeys(value, ["access", "modules", "sections", "systemUpdate", "updates"])
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const { modules, sections } = value;
  const updates = "updates" in value ? value.updates : 0;
  const systemUpdate = "systemUpdate" in value ? value.systemUpdate : false;
  if (
    typeof systemUpdate !== "boolean" ||
    typeof updates !== "number" ||
    !Number.isSafeInteger(updates) ||
    updates < 0
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  if (!Array.isArray(sections) || !Array.isArray(modules)) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  if (
    !sections.every(
      (section): section is string =>
        typeof section === "string" && settingsSectionNames.has(section),
    ) ||
    new Set(sections).size !== sections.length
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  const access = "access" in value ? parseSettingsAccess(value.access) : NO_SETTINGS_ACCESS;
  const parsedModules = modules.map((module): DashboardSettingsModule => {
    if (
      !hasExactKeys(module, ["available", "id", "name"]) ||
      typeof module.id !== "string" ||
      module.id.length === 0 ||
      module.id.length > 64 ||
      typeof module.name !== "string" ||
      module.name.trim().length === 0 ||
      module.name.length > 120 ||
      typeof module.available !== "boolean"
    ) {
      throw new HostProtocolError("HOST_RESPONSE_INVALID");
    }
    return Object.freeze({ available: module.available, id: module.id, name: module.name });
  });
  if (new Set(parsedModules.map((module) => module.id)).size !== parsedModules.length) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    access,
    modules: Object.freeze(parsedModules),
    sections: Object.freeze(
      sections.filter((section): section is SettingsSection =>
        shippedSettingsSections.has(section),
      ),
    ),
    systemUpdate,
    updates,
  });
}

export async function loadDashboardSettings(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<DashboardSettings> {
  return parseDashboardSettings(
    await requestPlatformJson(config, DASHBOARD_SETTINGS_PATH, signal, {
      forbidden: "HOST_ACCESS_DENIED",
    }),
  );
}

/**
 * A signed-in person's own appearance and motion preferences, as their account stores them
 * (ADR 0062). The value sets are the design tokens' own, so what the account stores is exactly what
 * the theme controller applies.
 */
export interface HostAccountPreferences {
  readonly appearance: EkklesiaAppearance;
  readonly motion: EkklesiaMotionPreference;
}

/** Who is signed in, as the account area shows them: their name and email, and their preferences.
 * Nothing else about the account reaches the browser. */
export interface HostAccount {
  readonly name: string;
  readonly email: string;
  readonly preferences: HostAccountPreferences;
}

/** Strict: exactly the two preferences, each one of its known values. */
export function parseHostAccountPreferences(value: unknown): HostAccountPreferences {
  if (
    !hasExactKeys(value, ["appearance", "motion"]) ||
    !EKKLESIA_APPEARANCES.includes(value.appearance as EkklesiaAppearance) ||
    !EKKLESIA_MOTION_PREFERENCES.includes(value.motion as EkklesiaMotionPreference)
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    appearance: value.appearance as EkklesiaAppearance,
    motion: value.motion as EkklesiaMotionPreference,
  });
}

/** Strict: exactly name, email, and preferences. A name or email is rendered as text, never as
 * markup or a URL, so the only requirement is that each is a string with something in it. */
export function parseHostAccount(value: unknown): HostAccount {
  if (
    !hasExactKeys(value, ["email", "name", "preferences"]) ||
    typeof value.name !== "string" ||
    typeof value.email !== "string" ||
    value.email.trim().length === 0
  ) {
    throw new HostProtocolError("HOST_RESPONSE_INVALID");
  }
  return Object.freeze({
    email: value.email,
    name: value.name,
    preferences: parseHostAccountPreferences(value.preferences),
  });
}

/** The signed-in person's own account. There is no way to ask for anyone else's. */
export async function loadHostAccount(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<HostAccount> {
  return parseHostAccount(
    await requestPlatformJson(config, ACCOUNT_PATH, signal, { forbidden: "HOST_ACCESS_DENIED" }),
  );
}

/** Changes some of the signed-in person's own preferences and returns everything now in effect —
 * the server's answer, which the shell applies, rather than what it asked for. */
export async function saveHostAccountPreferences(
  config: EkklesiaHostConfig,
  update: Partial<HostAccountPreferences>,
  signal?: AbortSignal,
): Promise<HostAccountPreferences> {
  return parseHostAccountPreferences(
    await requestPlatformMutation(config, ACCOUNT_PREFERENCES_PATH, update, signal, "PATCH"),
  );
}

export interface HostBootstrap {
  readonly principal: ModuleUiPrincipal;
  readonly navigation: DashboardNavigation;
  /**
   * The Settings destinations this viewer may see, or `"unavailable"` when they could not be
   * loaded. Settings failing never stops the rest of the Dashboard from working: the Settings link
   * is withheld and its pages say they could not be loaded.
   */
  readonly settings: DashboardSettings | "unavailable";
  /**
   * The signed-in person's own account, or `"unavailable"` when it could not be loaded (and for an
   * anonymous viewer, who has none). Like Settings, an account that cannot be loaded never stops the
   * Dashboard: the account control shows no name, the theme stays as this browser last knew it, and
   * the account pages say they could not be loaded.
   */
  readonly account: HostAccount | "unavailable";
  /** The church's time zone for module UI (ADR 0142): `null` while none is set, or `undefined` when
   * it couldn't be read (and for an anonymous viewer, who is shown no module). */
  readonly timeZone: string | null | undefined;
}

const EMPTY_SETTINGS: DashboardSettings = Object.freeze({
  access: NO_SETTINGS_ACCESS,
  modules: Object.freeze([]),
  sections: Object.freeze([]),
  systemUpdate: false,
  updates: 0,
});

const EMPTY_NAVIGATION: DashboardNavigation = Object.freeze({
  groups: Object.freeze([]),
  ungrouped: Object.freeze([]),
});

/**
 * The shell's whole startup sequence, in one explicit function: resolve who is viewing, then ask
 * what they may mount. Sequential rather than parallel on purpose — an anonymous viewer is told to
 * sign in and the inventory is never requested, so the shell does not depend on a `403` to discover
 * something `/api/v1/principal` already said plainly.
 */
export async function bootstrapHost(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<HostBootstrap> {
  const principal = await loadHostPrincipal(config, signal);
  if (principal.kind === "anonymous") {
    return {
      account: "unavailable",
      navigation: EMPTY_NAVIGATION,
      principal,
      settings: EMPTY_SETTINGS,
      timeZone: undefined,
    };
  }
  const [navigation, settings, account, timeZone] = await Promise.all([
    loadDashboardNavigation(config, signal),
    loadDashboardSettings(config, signal).catch((error: unknown) => {
      if (signal?.aborted) {
        throw error;
      }
      console.error("[ekklesia] settings navigation unavailable", error);
      return "unavailable" as const;
    }),
    loadHostAccount(config, signal).catch((error: unknown) => {
      if (signal?.aborted) {
        throw error;
      }
      console.error("[ekklesia] account unavailable", error);
      return "unavailable" as const;
    }),
    loadInstallationTimeZone(config, signal),
  ]);
  return { account, navigation, principal, settings, timeZone };
}
