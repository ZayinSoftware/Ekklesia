import { type EkklesiaHostConfig, resolveApiUrl } from "./host-protocol.js";

/**
 * How Settings → Email reaches the API (ADR 0107; the routes are slice S5b's,
 * `apps/api/src/installation-mail-routes.ts`).
 *
 * Part of the shell's protocol boundary, beside `host-protocol.ts`, `auth-protocol.ts`, and
 * `access-protocol.ts`: framework free, touching no browser global, every URL resolved through
 * {@link resolveApiUrl}, and every answer parsed strictly before the page sees it. It is a file of
 * its own because these routes answer refusals the page must explain — a stale revision, a change
 * still being finished, the test message's hourly limit — so a failure carries the HTTP status, the
 * server's code, and `Retry-After`. Never a body, a URL, or a caught cause.
 *
 * **The password is write-only.** No answer carries it (the API sends only whether one is set), and
 * an answer that does is refused as malformed. A save names it only to replace it; otherwise it
 * keeps or clears the saved one. Every request is `no-store`, carries credentials, and follows no
 * redirect, as the host protocol's do.
 */

export const INSTALLATION_MAIL_PATHS = Object.freeze({
  discard: "/api/v1/installation/mail/discard",
  settings: "/api/v1/installation/mail",
  test: "/api/v1/installation/mail/test",
});

/** Where the installation's mail is set up (ADR 0107 §1): on the server, in Settings, or nowhere. */
export type MailSource = "host" | "dashboard" | "none";

/** The modes Settings can choose. The server's own settings may also be `plaintext`, a development
 * mode Settings never offers (ADR 0107 §2). */
export type MailSecurityChoice = "starttls" | "implicit-tls";
export type MailSecurity = MailSecurityChoice | "plaintext";

/** `ready`, `unavailable` (no source at all), or why Dashboard mail can't send right now. */
export type MailStatus =
  | "ready"
  | "unavailable"
  | "not-set-up"
  | "fault"
  | "not-configured"
  | "pending"
  | "invalid"
  | "unconfirmed"
  | "database-unavailable";

/** Where an unfinished change is (ADR 0107 §3). Only `unresolved` and `unreadable` need the owner. */
export type MailPendingState =
  | "in-progress"
  | "waiting"
  | "unresolved"
  | "unexamined"
  | "unreadable";

/** The saved settings, as shown: never the password, only whether one is saved. */
export interface InstallationMailSettings {
  readonly host: string;
  readonly port: number;
  readonly security: MailSecurity;
  readonly username?: string;
  readonly passwordSet: boolean;
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly heloName?: string;
}

export interface InstallationMail {
  readonly source: MailSource;
  /** Whether Settings may save or remove the settings: Dashboard mail only. */
  readonly editable: boolean;
  readonly status: MailStatus;
  /** The revision a save or removal names: `null` when nothing is saved. */
  readonly revision: string | null;
  readonly settings: InstallationMailSettings | null;
  /** Whether the server's mail folder has a fault. The page says so, never which. */
  readonly fault: boolean;
  readonly pending?: {
    readonly changeId: string | null;
    readonly state: MailPendingState;
  };
}

/**
 * What the mail server did with the test message. `accepted` means the server took it, never that it
 * reached the inbox (ADR 0107 §5).
 */
export type MailTestResult = "accepted" | "rejected" | "not-sent" | "unknown";

export interface MailTestOutcome {
  readonly result: MailTestResult;
  /** The mail error's code, for anything but `accepted`. */
  readonly code?: string;
}

/** A save's password: keep the saved one, clear it, or replace it. */
export type MailPasswordChange =
  | { readonly kind: "keep" }
  | { readonly kind: "clear" }
  | { readonly kind: "set"; readonly value: string };

export interface MailSettingsInput {
  readonly host: string;
  readonly port: number;
  readonly security: MailSecurityChoice;
  readonly username?: string;
  readonly password: MailPasswordChange;
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly heloName?: string;
}

/** What a refused or failed request tells the page, and nothing more. */
export interface MailFailure {
  /** The HTTP status, or 0 when the API could not be reached at all. */
  readonly status: number;
  /** The server's code, or `HOST_REQUEST_FAILED` / `HOST_RESPONSE_INVALID`. */
  readonly code: string;
  /** Whole seconds from `Retry-After` (the test message's limit); absent when missing or malformed. */
  readonly retryAfterSeconds?: number;
}

/**
 * A refused or failed mail request. Its message is fixed; the page phrases the failure itself. It
 * carries the sanitized failure and nothing else: no cause, so a network error's own message, the
 * URL it names, or anything a proxy said never travels past this boundary.
 */
export class HostMailError extends Error {
  readonly failure: MailFailure;

  constructor(failure: MailFailure) {
    super("The request could not be completed.");
    this.name = "HostMailError";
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
const REVISION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function failureFrom(response: Response, body: unknown): MailFailure {
  const code =
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    typeof (body as { code?: unknown }).code === "string" &&
    SERVER_CODE.test((body as { code: string }).code)
      ? (body as { code: string }).code
      : "HOST_REQUEST_FAILED";
  const retryAfter = response.headers.get("retry-after");
  const seconds = retryAfter !== null && /^\d{1,6}$/u.test(retryAfter) ? Number(retryAfter) : 0;
  return {
    code,
    status: response.status,
    ...(seconds > 0 ? { retryAfterSeconds: seconds } : {}),
  };
}

/**
 * One request. A `2xx` answers its JSON; anything else throws a {@link HostMailError}. `body`
 * `undefined` sends no body at all, as the test message requires.
 */
async function request(
  config: EkklesiaHostConfig,
  method: "GET" | "PUT" | "DELETE" | "POST",
  rootRelativePath: string,
  body: unknown,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const performRequest = config.fetch ?? fetch;
  let response: Response;
  try {
    response = await performRequest(resolveApiUrl(config, rootRelativePath), {
      cache: "no-store",
      credentials: "include",
      headers:
        body === undefined
          ? { accept: "application/json" }
          : { accept: "application/json", "content-type": "application/json" },
      method,
      redirect: "error",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (isAbort(error)) {
      throw error;
    }
    // The caught error is dropped, not attached: the boundary promises status and code only.
    throw new HostMailError({ code: "HOST_REQUEST_FAILED", status: 0 });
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
      throw new HostMailError({ code: "HOST_RESPONSE_INVALID", status: response.status });
    }
    payload = undefined;
  }
  if (!response.ok) {
    throw new HostMailError(failureFrom(response, payload));
  }
  return payload;
}

function invalid(): HostMailError {
  return new HostMailError({ code: "HOST_RESPONSE_INVALID", status: 200 });
}

/** A plain object whose keys are all `required`, plus any of `optional`, and nothing else. */
function object(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid();
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  if (
    !required.every((key) => Object.hasOwn(record, key)) ||
    !Object.keys(record).every((key) => allowed.has(key))
  ) {
    throw invalid();
  }
  return record;
}

function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== "string" || !(choices as readonly string[]).includes(value)) {
    throw invalid();
  }
  return value as T;
}

/** A bounded, non-empty string: what every shown setting is. */
function text(value: unknown): string {
  if (typeof value !== "string" || value === "" || value.length > 1024) {
    throw invalid();
  }
  return value;
}

function optionalText(value: unknown): string | undefined {
  return value === undefined ? undefined : text(value);
}

const SOURCES = ["host", "dashboard", "none"] as const;
const SECURITIES = ["starttls", "implicit-tls", "plaintext"] as const;
const STATUSES = [
  "ready",
  "unavailable",
  "not-set-up",
  "fault",
  "not-configured",
  "pending",
  "invalid",
  "unconfirmed",
  "database-unavailable",
] as const;
const PENDING_STATES = [
  "in-progress",
  "waiting",
  "unresolved",
  "unexamined",
  "unreadable",
] as const;
const TEST_RESULTS = ["accepted", "rejected", "not-sent", "unknown"] as const;

function parseSettings(value: unknown): InstallationMailSettings {
  const settings = object(
    value,
    ["host", "port", "security", "passwordSet", "fromAddress"],
    ["username", "fromName", "heloName"],
  );
  const { port, passwordSet } = settings;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw invalid();
  }
  if (typeof passwordSet !== "boolean") {
    throw invalid();
  }
  const username = optionalText(settings.username);
  const fromName = optionalText(settings.fromName);
  const heloName = optionalText(settings.heloName);
  return Object.freeze({
    fromAddress: text(settings.fromAddress),
    host: text(settings.host),
    passwordSet,
    port,
    security: oneOf(settings.security, SECURITIES),
    ...(username === undefined ? {} : { username }),
    ...(fromName === undefined ? {} : { fromName }),
    ...(heloName === undefined ? {} : { heloName }),
  });
}

/**
 * Strict, total validation of Settings → Email's view: exact keys, closed sets for the source, the
 * status, and a pending change's state, a revision in the server's own form, and never a password.
 */
export function parseInstallationMail(value: unknown): InstallationMail {
  const view = object(
    value,
    ["source", "editable", "status", "revision", "settings"],
    ["fault", "pending"],
  );
  const { editable, revision } = view;
  if (typeof editable !== "boolean") {
    throw invalid();
  }
  if (!(revision === null || (typeof revision === "string" && REVISION.test(revision)))) {
    throw invalid();
  }
  if (
    view.fault !== undefined &&
    !(typeof view.fault === "string" && SERVER_CODE.test(view.fault))
  ) {
    throw invalid();
  }
  let pending: InstallationMail["pending"];
  if (view.pending !== undefined) {
    const change = object(view.pending, ["changeId", "state"]);
    const { changeId } = change;
    if (!(changeId === null || (typeof changeId === "string" && REVISION.test(changeId)))) {
      throw invalid();
    }
    pending = Object.freeze({ changeId, state: oneOf(change.state, PENDING_STATES) });
  }
  return Object.freeze({
    editable,
    fault: view.fault !== undefined,
    revision,
    settings: view.settings === null ? null : parseSettings(view.settings),
    source: oneOf(view.source, SOURCES),
    status: oneOf(view.status, STATUSES),
    ...(pending === undefined ? {} : { pending }),
  });
}

/** The test message's answer: a result from the closed set and, for anything else, a code. */
export function parseMailTestOutcome(value: unknown): MailTestOutcome {
  const outcome = object(value, ["attempt", "result"], ["code"]);
  if (typeof outcome.attempt !== "string" || !REVISION.test(outcome.attempt)) {
    throw invalid();
  }
  const result = oneOf(outcome.result, TEST_RESULTS);
  const { code } = outcome;
  if (code !== undefined && !(typeof code === "string" && SERVER_CODE.test(code))) {
    throw invalid();
  }
  if ((result === "accepted") !== (code === undefined)) {
    throw invalid();
  }
  return Object.freeze({ result, ...(code === undefined ? {} : { code }) });
}

/** `GET`: what Settings → Email shows. Owner only; anyone else is refused (`403`). */
export async function readInstallationMail(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<InstallationMail> {
  return parseInstallationMail(
    await request(config, "GET", INSTALLATION_MAIL_PATHS.settings, undefined, signal),
  );
}

/**
 * `PUT`: saves the settings against the revision the page read (`null` when nothing was saved). A
 * stale revision is refused (`409 MAIL_REVISION_STALE`) and changes nothing. Answers the new view.
 */
export async function saveInstallationMail(
  config: EkklesiaHostConfig,
  revision: string | null,
  input: MailSettingsInput,
  signal?: AbortSignal,
): Promise<InstallationMail> {
  const body = {
    fromAddress: input.fromAddress,
    host: input.host,
    port: input.port,
    revision,
    security: input.security,
    ...(input.username === undefined ? {} : { username: input.username }),
    ...(input.fromName === undefined ? {} : { fromName: input.fromName }),
    ...(input.heloName === undefined ? {} : { heloName: input.heloName }),
    // Kept by leaving it out, cleared with `null`, replaced with the new value.
    ...(input.password.kind === "keep"
      ? {}
      : { password: input.password.kind === "clear" ? null : input.password.value }),
  };
  return parseInstallationMail(
    await request(config, "PUT", INSTALLATION_MAIL_PATHS.settings, body, signal),
  );
}

/** `DELETE`: removes the saved settings, password included, against the revision the page read. */
export async function removeInstallationMail(
  config: EkklesiaHostConfig,
  revision: string,
  signal?: AbortSignal,
): Promise<InstallationMail> {
  return parseInstallationMail(
    await request(config, "DELETE", INSTALLATION_MAIL_PATHS.settings, { revision }, signal),
  );
}

/**
 * The owner's recovery control for a change that could not be finished (ADR 0107 §3): records it
 * discarded, which can never make it usable, and answers the view.
 */
export async function discardInstallationMailChange(
  config: EkklesiaHostConfig,
  changeId: string | null,
  signal?: AbortSignal,
): Promise<InstallationMail> {
  return parseInstallationMail(
    await request(config, "POST", INSTALLATION_MAIL_PATHS.discard, { changeId }, signal),
  );
}

/**
 * Sends the fixed test message to the owner's own verified address. Nothing about it comes from the
 * page, so the request has no body. At most 3 an hour: beyond that, `429` with `Retry-After`.
 */
export async function sendInstallationMailTest(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<MailTestOutcome> {
  return parseMailTestOutcome(
    await request(config, "POST", INSTALLATION_MAIL_PATHS.test, undefined, signal),
  );
}
