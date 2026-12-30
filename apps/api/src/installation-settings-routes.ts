import type { EkklesiaUserId } from "@ekklesia/contracts";
import type { SecurityAuditActor } from "@ekklesia/core/audit";
import type { AuthorizationPlatformOwnerPort } from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  type InstallationSettings,
  type InstallationStore,
  InstallationStoreError,
  type InstallationTimeZone,
  isInstallationLogoMediaType,
} from "@ekklesia/core/installation";
import { type Context, Hono } from "hono";
import { getAuthorizedPrincipal, requireTrustedOrigin } from "./authorization-middleware.js";
import {
  CORE_MUTATION_MAX_BODY_BYTES,
  INSTALLATION_LOGO_MAX_BODY_BYTES,
  platformBodyLimit,
} from "./body-limits.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import {
  type InstallationPresentationResponse,
  installationLogoView,
} from "./installation-routes.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * Settings → General and Settings → Branding's API (ADR 0102 §9): the platform owner reads and
 * changes the church's name, its logo, and the sidebar's choice, without a restart. Beside it, under
 * the same rules, the church's time zone for Settings → System (ADR 0142), a resource of its own:
 * read and changed as `{ revision, timeZone }`, and never part of the other settings' answer.
 *
 * - Every route is the platform owner's alone (`requirePlatformOwner`, the one owner gate), behind
 *   the cross-site refusal. A change also needs a trusted `Origin` and fits its body limit: the
 *   platform's 16 KiB for JSON, and 256 KiB for the logo, counted as it is read: only the handler,
 *   which runs after the owner gate, reads the file. A refused upload goes no further than the one
 *   piece the platform's limiter may hold (#111).
 * - Each field changes on its own, against the revision the owner read: the name and the sidebar's
 *   choice with `{ revision, ... }` in a JSON body, the logo with `?revision=N` and the file itself as
 *   the body, typed `image/png` or `image/svg+xml`. A stale revision is `409
 *   INSTALLATION_CHANGED`, and a change to one field never refuses or overwrites another.
 * - Core's store checks every value, commits the change and its `settings.identity.update` audit
 *   record together, and records nothing when the value is already stored. Every success answers
 *   with the settings as they now are.
 *
 * What an answer tells the Dashboard about the outcome:
 * - `400`, `409`, `413` and `415` are refusals made before anything was written: nothing changed.
 *   A refused value carries the store's fixed `refusal` code, never the value.
 * - A `503` or a `500` doesn't say whether the change was saved, since a commit can fail after
 *   PostgreSQL applied it. The Dashboard reads the settings again before offering another change.
 */

export const INSTALLATION_SETTINGS_PATH = "/api/v1/installation/settings";
export const INSTALLATION_SETTINGS_NAME_PATH = `${INSTALLATION_SETTINGS_PATH}/name`;
export const INSTALLATION_SETTINGS_LOGO_PATH = `${INSTALLATION_SETTINGS_PATH}/logo`;
export const INSTALLATION_SETTINGS_SIDEBAR_PATH = `${INSTALLATION_SETTINGS_PATH}/sidebar`;

export const INSTALLATION_SETTINGS_TIME_ZONE_PATH = `${INSTALLATION_SETTINGS_PATH}/time-zone`;

/** What Settings → System shows and changes of the church's time zone (ADR 0142). */
export interface InstallationTimeZoneSettingsResponse {
  readonly timeZone: string | null;
  readonly revision: number;
}

/** What Settings → General and Branding show: the presentation with each field's revision. */
export interface InstallationSettingsResponse extends InstallationPresentationResponse {
  readonly nameRevision: number;
  readonly logoRevision: number;
  readonly sidebarRevision: number;
}

export interface CreateInstallationSettingsRoutesOptions {
  readonly store: InstallationStore;
  readonly runtime: EkklesiaIdentityRuntime;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  readonly trustedOrigins: ReadonlySet<string>;
}

type Failure = { readonly status: 400 | 409 | 415 | 500 | 503; readonly body: object };

function settingsView(settings: InstallationSettings): InstallationSettingsResponse {
  return {
    logo: installationLogoView(settings.logo),
    logoRevision: settings.logoRevision,
    name: settings.name,
    nameRevision: settings.nameRevision,
    sidebar: settings.sidebar,
    sidebarRevision: settings.sidebarRevision,
  };
}

/** Maps the store's own sanitized codes onto HTTP. Never a value, a cause, or the store's message. */
function storeFailure(error: unknown): Failure {
  if (!(error instanceof InstallationStoreError)) {
    return { body: { code: "INTERNAL_ERROR" }, status: 500 };
  }
  const refusal = error.refusal === undefined ? {} : { refusal: error.refusal };
  switch (error.code) {
    case "INSTALLATION_CHANGED":
      return { body: { code: error.code }, status: 409 };
    case "INSTALLATION_LOGO_INVALID":
      return {
        body: { code: error.code, ...refusal },
        status: error.refusal === "INSTALLATION_LOGO_UNSUPPORTED_TYPE" ? 415 : 400,
      };
    case "INSTALLATION_NAME_INVALID":
    case "INSTALLATION_REVISION_INVALID":
    case "INSTALLATION_SIDEBAR_INVALID":
    case "INSTALLATION_TIME_ZONE_INVALID":
      return { body: { code: error.code, ...refusal }, status: 400 };
    case "INSTALLATION_READ_FAILED":
    case "INSTALLATION_WRITE_FAILED":
      return { body: { code: error.code }, status: 503 };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A JSON object with exactly these keys, or `undefined` for anything else. */
async function readExactObject(
  c: Context,
  keys: readonly string[],
): Promise<Record<string, unknown> | undefined> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return undefined;
  }
  if (!isRecord(body)) return undefined;
  const present = Object.keys(body);
  return present.length === keys.length && present.every((key) => keys.includes(key))
    ? body
    : undefined;
}

/** A revision as the store issues one: a non-negative safe integer. */
function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** `?revision=N` and nothing else, in canonical decimal. */
function queryRevision(c: Context): number | undefined {
  const query = c.req.queries();
  const values = query.revision;
  if (Object.keys(query).length !== 1 || values?.length !== 1) return undefined;
  const [text] = values;
  if (text === undefined || !/^(?:0|[1-9][0-9]{0,15})$/u.test(text)) return undefined;
  const value = Number(text);
  return isRevision(value) ? value : undefined;
}

/** The declared type's essence, lowercased, without parameters; `undefined` when there is none. */
function mediaTypeOf(c: Context): string | undefined {
  const header = c.req.header("content-type");
  if (header === undefined) return undefined;
  const essence = header.split(";", 1)[0]?.trim().toLowerCase();
  return essence === undefined || essence === "" ? undefined : essence;
}

export function createInstallationSettingsRoutes(
  options: CreateInstallationSettingsRoutesOptions,
): Hono {
  const routes = new Hono();
  const { store } = options;
  const requireOwner = requirePlatformOwner({
    platformOwners: options.platformOwners,
    runtime: options.runtime,
  });
  const requireOrigin = requireTrustedOrigin(options.trustedOrigins);
  const jsonLimit = platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES);
  // Streamed: the file is read only by the handler, which runs after the owner gate.
  const logoLimit = platformBodyLimit(INSTALLATION_LOGO_MAX_BODY_BYTES, "streamed");

  const noStore = (c: Context) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
  };

  const invalidRequest = (c: Context) => c.json({ code: "INVALID_REQUEST" }, 400);

  /** The owner, as the gate authorized them, and the request's audit context. */
  const changeContext = async (c: Context) => {
    // The owner gate admits only an authenticated Account.
    const { userId } = getAuthorizedPrincipal(c) as { readonly userId: EkklesiaUserId };
    const actor: SecurityAuditActor = { id: userId, kind: "account" };
    return { actor, audit: await serviceAuditContext(c, options.runtime, userId) };
  };

  const answer = async (c: Context, work: () => Promise<InstallationSettings>) => {
    try {
      return c.json(settingsView(await work()), 200);
    } catch (error) {
      const failure = storeFailure(error);
      return c.json(failure.body, failure.status);
    }
  };

  const answerTimeZone = async (c: Context, work: () => Promise<InstallationTimeZone>) => {
    try {
      const { revision, timeZone } = await work();
      return c.json({ revision, timeZone } satisfies InstallationTimeZoneSettingsResponse, 200);
    } catch (error) {
      const failure = storeFailure(error);
      return c.json(failure.body, failure.status);
    }
  };

  routes.get(INSTALLATION_SETTINGS_PATH, refuseCrossSite, requireOwner, async (c) => {
    noStore(c);
    return answer(c, () => store.readSettings());
  });

  routes.put(
    INSTALLATION_SETTINGS_NAME_PATH,
    refuseCrossSite,
    requireOrigin,
    jsonLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const body = await readExactObject(c, ["revision", "name"]);
      const expectedRevision = body?.revision;
      const name = body?.name;
      if (!isRevision(expectedRevision) || !(name === null || typeof name === "string")) {
        return invalidRequest(c);
      }
      const context = await changeContext(c);
      return answer(c, () => store.setName({ ...context, expectedRevision, name }));
    },
  );

  routes.put(
    INSTALLATION_SETTINGS_SIDEBAR_PATH,
    refuseCrossSite,
    requireOrigin,
    jsonLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const body = await readExactObject(c, ["revision", "sidebar"]);
      const expectedRevision = body?.revision;
      const sidebar = body?.sidebar;
      if (!isRevision(expectedRevision) || typeof sidebar !== "string") {
        return invalidRequest(c);
      }
      // The store refuses anything but the four choices: `INSTALLATION_SIDEBAR_INVALID`.
      const context = await changeContext(c);
      return answer(c, () => store.setSidebar({ ...context, expectedRevision, sidebar }));
    },
  );

  routes.get(INSTALLATION_SETTINGS_TIME_ZONE_PATH, refuseCrossSite, requireOwner, async (c) => {
    noStore(c);
    return answerTimeZone(c, () => store.readTimeZone());
  });

  routes.put(
    INSTALLATION_SETTINGS_TIME_ZONE_PATH,
    refuseCrossSite,
    requireOrigin,
    jsonLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const body = await readExactObject(c, ["revision", "timeZone"]);
      const expectedRevision = body?.revision;
      const timeZone = body?.timeZone;
      if (!isRevision(expectedRevision) || !(timeZone === null || typeof timeZone === "string")) {
        return invalidRequest(c);
      }
      // The store refuses anything but a place this server knows: `INSTALLATION_TIME_ZONE_INVALID`.
      const context = await changeContext(c);
      return answerTimeZone(c, () => store.setTimeZone({ ...context, expectedRevision, timeZone }));
    },
  );

  routes.put(
    INSTALLATION_SETTINGS_LOGO_PATH,
    refuseCrossSite,
    requireOrigin,
    logoLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const expectedRevision = queryRevision(c);
      if (expectedRevision === undefined) {
        return invalidRequest(c);
      }
      // The declared type decides which check reads the file; anything else is refused unread.
      const mediaType = mediaTypeOf(c);
      if (!isInstallationLogoMediaType(mediaType)) {
        return c.json(
          { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_UNSUPPORTED_TYPE" },
          415,
        );
      }
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await c.req.arrayBuffer());
      } catch {
        // An upload past the limit errors here, and the limiter answers `413` in place of this.
        return invalidRequest(c);
      }
      if (bytes.byteLength === 0) {
        return c.json(
          { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_INVALID" },
          400,
        );
      }
      const context = await changeContext(c);
      return answer(c, () => store.setLogo({ ...context, bytes, expectedRevision, mediaType }));
    },
  );

  routes.delete(
    INSTALLATION_SETTINGS_LOGO_PATH,
    refuseCrossSite,
    requireOrigin,
    jsonLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const expectedRevision = (await readExactObject(c, ["revision"]))?.revision;
      if (!isRevision(expectedRevision)) {
        return invalidRequest(c);
      }
      const context = await changeContext(c);
      return answer(c, () => store.removeLogo({ ...context, expectedRevision }));
    },
  );

  return routes;
}
