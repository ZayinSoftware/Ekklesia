import { type EkklesiaHostConfig, resolveApiUrl } from "./host-protocol.js";

/**
 * How the shell reads the church's name and logo, how Settings → Branding changes them
 * (ADR 0102 §9, ADR 0046; the routes are slice S4b's, `apps/api/src/installation-routes.ts` and
 * `apps/api/src/installation-settings-routes.ts`), and what Settings → System shows (ADR 0130).
 *
 * Part of the shell's protocol boundary, beside `host-protocol.ts` and `mail-protocol.ts`: framework
 * free, touching no browser global, every URL resolved through {@link resolveApiUrl}, and every
 * answer parsed strictly before a page sees it. A failure carries the HTTP status, the server's code
 * and, for a refused name or logo, the server's refusal code. Never a body, a URL, or a caught cause.
 *
 * - **The presentation** is public: sign-in shows the name before anyone signs in. It is asked for
 *   with `cache: "no-cache"`, so the browser revalidates it with its `ETag` on every load and a
 *   change in Settings is seen on the next one. Its logo URL is resolved here, so a page only ever
 *   puts it in an image's `src`.
 * - **The settings** are the platform owner's alone. Each change names the revision of its own field
 *   that the page read, and every other request is `no-store`. Every request carries credentials and
 *   follows no redirect, as the host protocol's do.
 */

export const INSTALLATION_PRESENTATION_PATH = "/api/v1/installation/presentation";
export const INSTALLATION_SETTINGS_PATHS = Object.freeze({
  logo: "/api/v1/installation/settings/logo",
  name: "/api/v1/installation/settings/name",
  settings: "/api/v1/installation/settings",
  sidebar: "/api/v1/installation/settings/sidebar",
  timeZone: "/api/v1/installation/settings/time-zone",
});

/** What the sidebar shows (ADR 0102 §9, DESIGN.md §4.2): `hidden` is a sidebar preference only. */
export type SidebarChoice = "name" | "logo" | "both" | "hidden";
export const SIDEBAR_CHOICES: readonly SidebarChoice[] = Object.freeze([
  "name",
  "logo",
  "both",
  "hidden",
]);

/** The logo types the server accepts. */
export type InstallationLogoMediaType = "image/png" | "image/svg+xml";
export const INSTALLATION_LOGO_MEDIA_TYPES: readonly InstallationLogoMediaType[] = Object.freeze([
  "image/png",
  "image/svg+xml",
]);

/** The largest logo file the server takes: 256 KiB. */
export const INSTALLATION_LOGO_MAX_BYTES = 256 * 1024;

export interface InstallationLogo {
  /** Absolute: the logo's own address on the API, by its content digest. Only ever an image's `src`. */
  readonly url: string;
  readonly mediaType: InstallationLogoMediaType;
}

/** How the installation presents itself. `name` and `logo` are `null` when none is set. */
export interface InstallationPresentation {
  readonly name: string | null;
  readonly sidebar: SidebarChoice;
  readonly logo: InstallationLogo | null;
}

/** Nothing configured: neutral wording, no logo, and the default sidebar choice. */
export const NEUTRAL_PRESENTATION: InstallationPresentation = Object.freeze({
  logo: null,
  name: null,
  sidebar: "name",
});

/** Settings → Branding's view: the presentation, with each field's revision. */
export interface InstallationSettings extends InstallationPresentation {
  readonly nameRevision: number;
  readonly logoRevision: number;
  readonly sidebarRevision: number;
}

/** What a refused or failed request tells the page, and nothing more. */
export interface InstallationFailure {
  /** The HTTP status, or 0 when the API could not be reached at all. */
  readonly status: number;
  /** The server's code, or `HOST_REQUEST_FAILED` / `HOST_RESPONSE_INVALID`. */
  readonly code: string;
  /** Why the server refused a name or a logo, such as `INSTALLATION_LOGO_UNSAFE`. */
  readonly refusal?: string;
}

/**
 * A refused or failed request. Its message is fixed; the page phrases the failure itself. It carries
 * the sanitized failure and nothing else: no cause, so a network error's own message, the URL it
 * names, or anything a proxy said never travels past this boundary.
 */
export class HostInstallationError extends Error {
  readonly failure: InstallationFailure;

  constructor(failure: InstallationFailure) {
    super("The request could not be completed.");
    this.name = "HostInstallationError";
    this.failure = Object.freeze({ ...failure });
    this.stack = `${this.name}: ${this.message}`;
  }
}

function isAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

const SERVER_CODE = /^[A-Z][A-Z0-9_]{1,63}$/u;
/** The logo's root-relative address, exactly as the server builds it: a lowercase SHA-256 digest. */
const LOGO_PATH = /^\/api\/v1\/installation\/logo\/[0-9a-f]{64}$/u;

function serverCode(value: unknown): string | undefined {
  return typeof value === "string" && SERVER_CODE.test(value) ? value : undefined;
}

function failureFrom(response: Response, body: unknown): InstallationFailure {
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as { code?: unknown; refusal?: unknown })
      : {};
  const code = serverCode(record.code) ?? "HOST_REQUEST_FAILED";
  const refusal = code === "HOST_REQUEST_FAILED" ? undefined : serverCode(record.refusal);
  return { code, status: response.status, ...(refusal === undefined ? {} : { refusal }) };
}

type RequestBody =
  | { readonly kind: "none" }
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "file"; readonly value: Blob; readonly mediaType: InstallationLogoMediaType };

/** One request. A `2xx` answers its JSON; anything else throws a {@link HostInstallationError}. Also
 * for the module installer's requests (`module-installer-protocol.ts`). */
export async function request(
  config: EkklesiaHostConfig,
  method: "GET" | "POST" | "PUT" | "DELETE",
  rootRelativePath: string,
  body: RequestBody,
  cache: RequestCache,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const performRequest = config.fetch ?? fetch;
  let response: Response;
  try {
    response = await performRequest(resolveApiUrl(config, rootRelativePath), {
      cache,
      credentials: "include",
      headers:
        body.kind === "none"
          ? { accept: "application/json" }
          : {
              accept: "application/json",
              "content-type": body.kind === "json" ? "application/json" : body.mediaType,
            },
      method,
      redirect: "error",
      ...(body.kind === "none"
        ? {}
        : { body: body.kind === "json" ? JSON.stringify(body.value) : body.value }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (isAbort(error)) {
      throw error;
    }
    // The caught error is dropped, not attached: the boundary promises status and codes only.
    throw new HostInstallationError({ code: "HOST_REQUEST_FAILED", status: 0 });
  }
  let payload: unknown;
  try {
    const text = await response.text();
    payload = text === "" ? undefined : (JSON.parse(text) as unknown);
  } catch (error) {
    if (isAbort(error)) {
      throw error;
    }
    if (response.ok) {
      throw new HostInstallationError({ code: "HOST_RESPONSE_INVALID", status: response.status });
    }
    payload = undefined;
  }
  if (!response.ok) {
    throw new HostInstallationError(failureFrom(response, payload));
  }
  return payload;
}

/** Whom a change is from. The owner gate (`apps/api/src/platform-owner-gate.ts`) refuses it in anyone else's session. */
export const FROM_ACCOUNT_HEADER = "ekklesia-account";

/** The same connection, whose changes are the server's to take from this account alone, whoever is signed in by the time
 * they arrive. */
export function changesFrom(config: EkklesiaHostConfig, userId: string): EkklesiaHostConfig {
  const send: typeof fetch = config.fetch ?? ((input, init) => fetch(input, init));
  return {
    ...config,
    fetch: async (input, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return send(input, init);
      }
      const headers = new Headers(init?.headers);
      headers.set(FROM_ACCOUNT_HEADER, userId);
      return send(input, { ...init, headers });
    },
  };
}

export function invalid(): HostInstallationError {
  return new HostInstallationError({ code: "HOST_RESPONSE_INVALID", status: 200 });
}

/** A plain object with exactly these keys. */
export function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid();
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record);
  if (actual.length !== keys.length || !keys.every((key) => Object.hasOwn(record, key))) {
    throw invalid();
  }
  return record;
}

function parseName(value: unknown): string | null {
  if (value === null) {
    return null;
  }
  // The server keeps names to 120 characters; this bound only refuses an answer that can't be one.
  if (typeof value !== "string" || value.trim() === "" || value.length > 1024) {
    throw invalid();
  }
  return value;
}

function parseSidebar(value: unknown): SidebarChoice {
  if (typeof value !== "string" || !(SIDEBAR_CHOICES as readonly string[]).includes(value)) {
    throw invalid();
  }
  return value as SidebarChoice;
}

function parseLogo(config: EkklesiaHostConfig, value: unknown): InstallationLogo | null {
  if (value === null) {
    return null;
  }
  const logo = exact(value, ["mediaType", "url"]);
  const { mediaType, url } = logo;
  if (
    typeof mediaType !== "string" ||
    !(INSTALLATION_LOGO_MEDIA_TYPES as readonly string[]).includes(mediaType) ||
    typeof url !== "string" ||
    !LOGO_PATH.test(url)
  ) {
    throw invalid();
  }
  return Object.freeze({
    mediaType: mediaType as InstallationLogoMediaType,
    url: resolveApiUrl(config, url),
  });
}

function parseRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalid();
  }
  return value;
}

/** Strict, total validation of the public presentation: exact keys, and a logo on the API's own path. */
export function parseInstallationPresentation(
  config: EkklesiaHostConfig,
  value: unknown,
): InstallationPresentation {
  const presentation = exact(value, ["logo", "name", "sidebar"]);
  return Object.freeze({
    logo: parseLogo(config, presentation.logo),
    name: parseName(presentation.name),
    sidebar: parseSidebar(presentation.sidebar),
  });
}

/** Strict, total validation of Settings → Branding's view. */
export function parseInstallationSettings(
  config: EkklesiaHostConfig,
  value: unknown,
): InstallationSettings {
  const settings = exact(value, [
    "logo",
    "logoRevision",
    "name",
    "nameRevision",
    "sidebar",
    "sidebarRevision",
  ]);
  return Object.freeze({
    logo: parseLogo(config, settings.logo),
    logoRevision: parseRevision(settings.logoRevision),
    name: parseName(settings.name),
    nameRevision: parseRevision(settings.nameRevision),
    sidebar: parseSidebar(settings.sidebar),
    sidebarRevision: parseRevision(settings.sidebarRevision),
  });
}

/** The presentation part of the settings, for the shell to show at once after a change. */
export function presentationOf(settings: InstallationSettings): InstallationPresentation {
  return Object.freeze({ logo: settings.logo, name: settings.name, sidebar: settings.sidebar });
}

/**
 * `GET`, public: the name, the sidebar choice, and the logo. Revalidated with its `ETag` on every
 * load, so an unchanged presentation costs a `304`.
 */
export async function readInstallationPresentation(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<InstallationPresentation> {
  return parseInstallationPresentation(
    config,
    await request(
      config,
      "GET",
      INSTALLATION_PRESENTATION_PATH,
      { kind: "none" },
      "no-cache",
      signal,
    ),
  );
}

/** `GET`: what Settings → Branding shows. The platform owner's alone (`403` otherwise). */
export async function readInstallationSettings(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<InstallationSettings> {
  return parseInstallationSettings(
    config,
    await request(
      config,
      "GET",
      INSTALLATION_SETTINGS_PATHS.settings,
      { kind: "none" },
      "no-store",
      signal,
    ),
  );
}

/**
 * `PUT`: sets the church's name, or clears it with `null`, against the name's revision the page
 * read. A stale revision is refused (`409 INSTALLATION_CHANGED`) and changes nothing.
 */
export async function saveInstallationName(
  config: EkklesiaHostConfig,
  revision: number,
  name: string | null,
  signal?: AbortSignal,
): Promise<InstallationSettings> {
  return parseInstallationSettings(
    config,
    await request(
      config,
      "PUT",
      INSTALLATION_SETTINGS_PATHS.name,
      { kind: "json", value: { name, revision } },
      "no-store",
      signal,
    ),
  );
}

/** `PUT`: what the sidebar shows, against the sidebar choice's revision the page read. */
export async function saveInstallationSidebar(
  config: EkklesiaHostConfig,
  revision: number,
  sidebar: SidebarChoice,
  signal?: AbortSignal,
): Promise<InstallationSettings> {
  return parseInstallationSettings(
    config,
    await request(
      config,
      "PUT",
      INSTALLATION_SETTINGS_PATHS.sidebar,
      { kind: "json", value: { revision, sidebar } },
      "no-store",
      signal,
    ),
  );
}

/**
 * `PUT`: the logo file itself is the body, typed as the file is. It replaces any logo already set,
 * whose address then stops working. The server checks the file again, whatever its type says.
 */
export async function uploadInstallationLogo(
  config: EkklesiaHostConfig,
  revision: number,
  file: Blob,
  mediaType: InstallationLogoMediaType,
  signal?: AbortSignal,
): Promise<InstallationSettings> {
  return parseInstallationSettings(
    config,
    await request(
      config,
      "PUT",
      `${INSTALLATION_SETTINGS_PATHS.logo}?revision=${encodeURIComponent(String(revision))}`,
      { kind: "file", mediaType, value: file },
      "no-store",
      signal,
    ),
  );
}

/** `DELETE`: removes the logo, against the logo's revision the page read. */
export async function removeInstallationLogo(
  config: EkklesiaHostConfig,
  revision: number,
  signal?: AbortSignal,
): Promise<InstallationSettings> {
  return parseInstallationSettings(
    config,
    await request(
      config,
      "DELETE",
      INSTALLATION_SETTINGS_PATHS.logo,
      { kind: "json", value: { revision } },
      "no-store",
      signal,
    ),
  );
}

/**
 * The church's time zone, as Settings → System reads and changes it (ADR 0142): an IANA name, or
 * `null` while none is set, with its own revision. A resource of its own, apart from the settings
 * above, so neither answer carries the other.
 */
export interface TimeZoneSettings {
  readonly timeZone: string | null;
  readonly revision: number;
}

export function parseTimeZoneSettings(value: unknown): TimeZoneSettings {
  const settings = exact(value, ["revision", "timeZone"]);
  return Object.freeze({
    revision: parseRevision(settings.revision),
    timeZone: settings.timeZone === null ? null : shortText(settings.timeZone, 64),
  });
}

/** `GET`: the time zone with its revision. The platform owner's alone (`403` otherwise). */
export async function readTimeZoneSettings(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<TimeZoneSettings> {
  return parseTimeZoneSettings(
    await request(
      config,
      "GET",
      INSTALLATION_SETTINGS_PATHS.timeZone,
      { kind: "none" },
      "no-store",
      signal,
    ),
  );
}

/** `PUT`: sets the time zone, or clears it with `null`, against the revision the page read. */
export async function saveTimeZone(
  config: EkklesiaHostConfig,
  revision: number,
  timeZone: string | null,
  signal?: AbortSignal,
): Promise<TimeZoneSettings> {
  return parseTimeZoneSettings(
    await request(
      config,
      "PUT",
      INSTALLATION_SETTINGS_PATHS.timeZone,
      { kind: "json", value: { revision, timeZone } },
      "no-store",
      signal,
    ),
  );
}

/** Settings → System (ADR 0130, `apps/api/src/installation-system-routes.ts`). */
export const INSTALLATION_SYSTEM_PATH = "/api/v1/installation/system";

/** What this process did with a module: started it, left it off, or could not start it. */
export type SystemModuleState = "running" | "disabled" | "blocked";
const SYSTEM_MODULE_STATES: readonly SystemModuleState[] = ["running", "disabled", "blocked"];

export interface SystemModule {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly state: SystemModuleState;
  /** A change waits for the server to restart. */
  readonly restartRequired: boolean;
}

/** How well backups protect the installation (ADR 0135 §9), and two that say nothing about them. */
const SYSTEM_BACKUPS_STATES = [
  "not-set-up",
  "place-set",
  "first-running",
  "backed-up",
  "failed",
  "overdue",
  "not-reported",
  "unreadable",
] as const;
export type SystemBackupsState = (typeof SYSTEM_BACKUPS_STATES)[number];

export interface SystemBackups {
  readonly state: SystemBackupsState;
  /** With `failed` and `overdue`, and only then: the backup itself, or the check of one. */
  readonly problem?: "backup" | "check";
  readonly lastSuccessAt?: string;
  /** Since when a backup has been under way, whatever started it. It protects nothing before it is done. */
  readonly runningSince?: string;
}

const BACKUP_REFUSALS = ["elsewhere", "unfinished", "no-kit"] as const;

/** "Back up now" (ADR 0167 §13). */
export interface SystemBackupNow {
  /** Whether this server makes a backup when it is asked. */
  readonly offered: boolean;
  /** Since when one that was asked for has not begun. */
  readonly waitingSince?: string;
  /** Why the last one that was asked for never began. */
  readonly refused?: (typeof BACKUP_REFUSALS)[number];
}
export type SystemCertificatesState = "ok" | "attention" | "not-reported";
const SYSTEM_CERTIFICATES_STATES: readonly SystemCertificatesState[] = [
  "ok",
  "attention",
  "not-reported",
];

export interface InstallationSystem {
  /** The build, as one line: a release's version, or a development build's with its revision. */
  readonly version: string;
  readonly channel: "release" | "development";
  readonly modules: readonly SystemModule[];
  readonly backups: SystemBackups;
  readonly backupNow: SystemBackupNow;
  readonly certificates: { readonly state: SystemCertificatesState; readonly validUntil?: string };
  /** Whether this server can open the guided setup from here (ADR 0135 §8). */
  readonly setup: boolean;
}

/** A plain object holding every required key, and no key outside required and optional. */
function within(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid();
  }
  const record = value as Record<string, unknown>;
  if (
    !required.every((key) => Object.hasOwn(record, key)) ||
    !Object.keys(record).every((key) => required.includes(key) || optional.includes(key))
  ) {
    throw invalid();
  }
  return record;
}

/** Short text: a module's id, name or version, or the build's version. */
function shortText(value: unknown, maximum: number): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > maximum) {
    throw invalid();
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw invalid();
  }
  return value as T;
}

/** A time the server wrote: RFC 3339 in UTC, as the installer records it. */
function instant(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw invalid();
  }
  return value;
}

function parseSystemModule(value: unknown): SystemModule {
  const record = exact(value, ["id", "name", "version", "state", "restartRequired"]);
  if (typeof record.restartRequired !== "boolean") {
    throw invalid();
  }
  return Object.freeze({
    id: shortText(record.id, 64),
    name: shortText(record.name, 200),
    restartRequired: record.restartRequired,
    state: oneOf(record.state, SYSTEM_MODULE_STATES),
    version: shortText(record.version, 128),
  });
}

function parseSystemBackups(value: unknown): SystemBackups {
  const backups = within(value, ["state"], ["problem", "lastSuccessAt", "runningSince"]);
  const state = oneOf(backups.state, SYSTEM_BACKUPS_STATES);
  if ((backups.problem !== undefined) !== (state === "failed" || state === "overdue")) {
    throw invalid();
  }
  return Object.freeze({
    ...(backups.lastSuccessAt === undefined
      ? {}
      : { lastSuccessAt: instant(backups.lastSuccessAt) }),
    ...(backups.problem === undefined
      ? {}
      : { problem: oneOf(backups.problem, ["backup", "check"] as const) }),
    ...(backups.runningSince === undefined ? {} : { runningSince: instant(backups.runningSince) }),
    state,
  });
}

function parseSystemBackupNow(value: unknown): SystemBackupNow {
  const { offered, refused, waitingSince } = within(
    value,
    ["offered"],
    ["waitingSince", "refused"],
  );
  if (typeof offered !== "boolean" || (waitingSince !== undefined && refused !== undefined)) {
    throw invalid();
  }
  return Object.freeze({
    offered,
    ...(refused === undefined ? {} : { refused: oneOf(refused, BACKUP_REFUSALS) }),
    ...(waitingSince === undefined ? {} : { waitingSince: instant(waitingSince) }),
  });
}

export function parseInstallationSystem(value: unknown): InstallationSystem {
  const record = exact(value, [
    "version",
    "channel",
    "modules",
    "backups",
    "backupNow",
    "certificates",
    "setup",
  ]);
  if (
    !Array.isArray(record.modules) ||
    record.modules.length > 500 ||
    typeof record.setup !== "boolean"
  ) {
    throw invalid();
  }
  const certificates = within(record.certificates, ["state"], ["validUntil"]);
  return Object.freeze({
    backupNow: parseSystemBackupNow(record.backupNow),
    backups: parseSystemBackups(record.backups),
    certificates: Object.freeze({
      state: oneOf(certificates.state, SYSTEM_CERTIFICATES_STATES),
      ...(certificates.validUntil === undefined
        ? {}
        : { validUntil: instant(certificates.validUntil) }),
    }),
    channel: oneOf(record.channel, ["release", "development"] as const),
    modules: Object.freeze(record.modules.map(parseSystemModule)),
    setup: record.setup,
    version: shortText(record.version, 200),
  });
}

/** `GET`: what Settings → System shows. The platform owner's alone (`403` otherwise). */
export async function readInstallationSystem(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<InstallationSystem> {
  return parseInstallationSystem(
    await request(config, "GET", INSTALLATION_SYSTEM_PATH, { kind: "none" }, "no-store", signal),
  );
}

export const INSTALLATION_BACKUP_PATH = "/api/v1/installation/backup";

/**
 * `POST`: asks the server for a backup now (ADR 0167 §13). What becomes of it is in what
 * {@link readInstallationSystem} reads next. While one waits or is under way, that is the one asked for.
 */
export async function requestBackup(config: EkklesiaHostConfig): Promise<void> {
  const { state } = exact(
    await request(
      config,
      "POST",
      INSTALLATION_BACKUP_PATH,
      { kind: "none" },
      "no-store",
      undefined,
    ),
    ["state"],
  );
  oneOf(state, ["waiting", "running"] as const);
}

export const INSTALLATION_SETUP_PATH = "/api/v1/installation/setup";

export type SetupRequestState =
  | { readonly state: "waiting" }
  | { readonly state: "failed" }
  /** `link` opens the guided setup, for whoever has it: it holds the pairing code. */
  | { readonly state: "opened"; readonly link: string };

/**
 * `POST`: asks the server to open the guided setup (ADR 0135 §8), with the owner's password again. The
 * answer is the request's id; a wrong password is `PASSWORD_WRONG`, and too many are `TOO_MANY_TRIES`.
 */
export async function requestSetup(
  config: EkklesiaHostConfig,
  password: string,
  signal?: AbortSignal,
): Promise<string> {
  const { id } = exact(
    await request(
      config,
      "POST",
      INSTALLATION_SETUP_PATH,
      { kind: "json", value: { password } },
      "no-store",
      signal,
    ),
    ["id"],
  );
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/u.test(id)) {
    throw invalid();
  }
  return id;
}

/** `GET`: how far that is. */
export async function readSetupRequest(
  config: EkklesiaHostConfig,
  id: string,
  signal?: AbortSignal,
): Promise<SetupRequestState> {
  const record = within(
    await request(
      config,
      "GET",
      `${INSTALLATION_SETUP_PATH}/${id}`,
      { kind: "none" },
      "no-store",
      signal,
    ),
    ["state"],
    ["link", "code"],
  );
  const state = oneOf(record.state, ["waiting", "failed", "opened"] as const);
  if (state !== "opened") {
    return Object.freeze({ state });
  }
  // It becomes a link, so nothing but an address of the web's.
  if (typeof record.link !== "string" || !/^https:\/\/[!-~]{1,600}$/u.test(record.link)) {
    throw invalid();
  }
  return Object.freeze({ link: record.link, state });
}
