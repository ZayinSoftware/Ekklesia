import { eq, sql } from "drizzle-orm";
import {
  appendSecurityAuditRecord,
  type SecurityAuditActor,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import type { InstallationDrizzleDatabase } from "./database.js";
import { checkInstallationLogo, installationLogoDigest, isInstallationLogoDigest } from "./logo.js";
import {
  INSTALLATION_LOGO_REFUSAL_MESSAGES,
  type InstallationLogoMediaType,
  type InstallationLogoRefusal,
  isInstallationLogoMediaType,
} from "./logo-checks.js";
import {
  INSTALLATION_NAME_REFUSAL_MESSAGES,
  type InstallationNameRefusal,
  parseInstallationName,
} from "./name.js";
import { ekklesiaCoreInstallationBranding, ekklesiaCoreInstallationIdentity } from "./schema.js";

/**
 * How the sidebar shows the church (ADR 0102 §9, ADR 0133): its name (the default), its compact logo
 * alone (`compact-logo`), its full logo alone (`logo`, the value an installation chose as "the logo"
 * before it had two), the name with a logo (`both`), or `hidden`, which leaves the sidebar with no
 * branding card and no space for one, and never the product's branding in its place. It is the
 * sidebar's choice only: a hidden name and logos stay stored and are still shown everywhere else
 * they are used. In the order Settings → Branding offers them.
 */
export const INSTALLATION_SIDEBAR_CHOICES = Object.freeze([
  "name",
  "compact-logo",
  "logo",
  "both",
  "hidden",
] as const);
export type InstallationSidebar = (typeof INSTALLATION_SIDEBAR_CHOICES)[number];

export function isInstallationSidebar(value: unknown): value is InstallationSidebar {
  return (INSTALLATION_SIDEBAR_CHOICES as readonly unknown[]).includes(value);
}

/**
 * The church's two logos (ADR 0133), each optional and neither ranked above the other: `logo`, the
 * full logo or wordmark (the one logo every installation had before ADR 0133, kept as it was), and
 * `compactLogo`, a smaller emblem or icon for constrained places such as the collapsed sidebar. Each
 * has its own bytes, digest, and revision, and the same rules.
 */
export type InstallationLogoSlot = "logo" | "compactLogo";

/** A logo as the presentation names it: by digest, never by its bytes. */
export interface InstallationLogoReference {
  readonly digest: string;
  readonly mediaType: InstallationLogoMediaType;
}

/**
 * What every person-facing screen and email may show about the installation (ADR 0102 §9). Public:
 * it is served before sign-in. `name` is `null` when none is set, and the shell then uses neutral
 * wording (ADR 0046). `logo` (the full logo) and `compactLogo` (ADR 0133) are each present only
 * when that stored logo passed its check. `sidebar` is the owner's stored choice, as chosen: which
 * logo a choice shows, and what stands in for a missing one, is the shell's (ADR 0133 §3). `hidden`
 * hides them in the sidebar only, so the name and both logos are still given here.
 */
export interface InstallationPresentation {
  readonly name: string | null;
  readonly logo: InstallationLogoReference | null;
  readonly compactLogo: InstallationLogoReference | null;
  readonly sidebar: InstallationSidebar;
}

/**
 * The presentation with each field's revision, for the owner's settings. A change sends the revision
 * it read, so a change made since in another tab or by another session is refused rather than
 * overwritten. Each field has its own revision, so saving one never refuses or overwrites another.
 */
export interface InstallationSettings extends InstallationPresentation {
  readonly nameRevision: number;
  readonly logoRevision: number;
  readonly compactLogoRevision: number;
  readonly sidebarRevision: number;
}

/** A logo to deliver: its bytes, checked again for this delivery. */
export interface InstallationLogo extends InstallationLogoReference {
  readonly bytes: Buffer;
}

export type InstallationStoreErrorCode =
  | "INSTALLATION_CHANGED"
  | "INSTALLATION_LOGO_INVALID"
  | "INSTALLATION_NAME_INVALID"
  | "INSTALLATION_READ_FAILED"
  | "INSTALLATION_REVISION_INVALID"
  | "INSTALLATION_SIDEBAR_INVALID"
  | "INSTALLATION_WRITE_FAILED";

const installationStoreMessages: Readonly<Record<InstallationStoreErrorCode, string>> =
  Object.freeze({
    INSTALLATION_CHANGED:
      "This setting was changed somewhere else since it was opened. Review the current value and try again.",
    INSTALLATION_LOGO_INVALID: "The logo can't be used.",
    INSTALLATION_NAME_INVALID: "The name can't be used.",
    INSTALLATION_READ_FAILED: "The church's settings could not be read.",
    INSTALLATION_REVISION_INVALID:
      "The change could not be matched to the settings it was made from.",
    INSTALLATION_SIDEBAR_INVALID:
      "Choose name only, compact logo only, full logo only, name and logo, or hidden.",
    INSTALLATION_WRITE_FAILED: "The church's settings could not be saved.",
  });

/**
 * Never carries the underlying database error, SQL text, host, or stack, and never the name or any
 * of a logo's content: matching `AccountStoreError`. A refused name or logo carries its refusal
 * code, a fixed identifier, and that refusal's plain-language message.
 */
export class InstallationStoreError extends Error {
  readonly code: InstallationStoreErrorCode;
  readonly refusal: InstallationNameRefusal | InstallationLogoRefusal | undefined;

  constructor(
    code: InstallationStoreErrorCode,
    refusal?: InstallationNameRefusal | InstallationLogoRefusal,
  ) {
    super(
      refusal === undefined
        ? installationStoreMessages[code]
        : refusal.startsWith("INSTALLATION_NAME_")
          ? INSTALLATION_NAME_REFUSAL_MESSAGES[refusal as InstallationNameRefusal]
          : INSTALLATION_LOGO_REFUSAL_MESSAGES[refusal as InstallationLogoRefusal],
    );
    this.name = "InstallationStoreError";
    this.code = code;
    this.refusal = refusal;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

function rethrowAsStoreError(error: unknown, code: InstallationStoreErrorCode): never {
  if (error instanceof InstallationStoreError) {
    throw error;
  }
  throw new InstallationStoreError(code);
}

interface ChangeInput {
  /** The field's revision the change was made from, as {@link InstallationSettings} reported it. */
  readonly expectedRevision: number;
  /** Who changed it: the platform owner's Account (ADR 0080 §2). */
  readonly actor: SecurityAuditActor;
  readonly audit?: SecurityAuditRequestContext;
}

export interface SetInstallationNameInput extends ChangeInput {
  /** The new name, or `null` to show no name. An empty string is refused, not taken as `null`. */
  readonly name: string | null;
}

export interface SetInstallationLogoInput extends ChangeInput {
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export type RemoveInstallationLogoInput = ChangeInput;

export interface SetInstallationSidebarInput extends ChangeInput {
  readonly sidebar: string;
}

export interface InstallationStore {
  /** What any screen may show; public. A stored logo that fails its check is left out. */
  readPresentation(): Promise<InstallationPresentation>;
  /** The presentation with its revisions, for the owner's settings. */
  readSettings(): Promise<InstallationSettings>;
  /**
   * A current logo, the full or the compact one, if `digest` names it and it passes its check
   * now. A digest that is neither current logo's is `undefined`: an old logo's URL stops working
   * when that logo changes.
   */
  readLogo(digest: string): Promise<InstallationLogo | undefined>;
  setName(input: SetInstallationNameInput): Promise<InstallationSettings>;
  /** The full logo, against `logoRevision`. */
  setLogo(input: SetInstallationLogoInput): Promise<InstallationSettings>;
  removeLogo(input: RemoveInstallationLogoInput): Promise<InstallationSettings>;
  /** The compact logo (ADR 0133), against `compactLogoRevision`. */
  setCompactLogo(input: SetInstallationLogoInput): Promise<InstallationSettings>;
  removeCompactLogo(input: RemoveInstallationLogoInput): Promise<InstallationSettings>;
  setSidebar(input: SetInstallationSidebarInput): Promise<InstallationSettings>;
}

/** The checks' verdicts this process has reached, by the logo's type and digest. A digest is the
 * SHA-256 of the bytes it was reached for, so a verdict never outlives the bytes it describes. */
const LOGO_VERDICTS_KEPT = 16;

/** One logo as its row holds it: the media type and digest, never the bytes. */
interface StoredLogo {
  readonly mediaType: string | null;
  readonly digest: string | null;
  readonly revision: number;
}

interface StoredState {
  readonly name: string | null;
  readonly nameRevision: number;
  readonly logo: StoredLogo;
  readonly compactLogo: StoredLogo;
  readonly sidebar: string;
  readonly sidebarRevision: number;
}

/** A logo's bytes as its row holds them, all present or all absent. */
interface StoredLogoBytes {
  readonly mediaType: string | null;
  readonly digest: string | null;
  readonly bytes: Buffer | null;
}

/** Each logo's columns, and the name its changes are audited by (`settings.identity.update`). */
const LOGO_COLUMNS = Object.freeze({
  compactLogo: Object.freeze({
    audit: "compact-logo",
    bytes: ekklesiaCoreInstallationBranding.compactLogoBytes,
    digest: ekklesiaCoreInstallationBranding.compactLogoDigest,
    mediaType: ekklesiaCoreInstallationBranding.compactLogoMediaType,
    revision: ekklesiaCoreInstallationBranding.compactLogoRevision,
  }),
  logo: Object.freeze({
    audit: "logo",
    bytes: ekklesiaCoreInstallationBranding.logoBytes,
    digest: ekklesiaCoreInstallationBranding.logoDigest,
    mediaType: ekklesiaCoreInstallationBranding.logoMediaType,
    revision: ekklesiaCoreInstallationBranding.logoRevision,
  }),
} as const);

const LOGO_SLOTS: readonly InstallationLogoSlot[] = Object.freeze(["logo", "compactLogo"]);

/** A stored name as it may be shown: one the parser accepts as it is, or none. A name written
 * outside the API that the parser would refuse or change is never shown. */
function shownName(stored: string | null): string | null {
  if (stored === null) {
    return null;
  }
  const parsed = parseInstallationName(stored);
  return parsed.ok && parsed.value === stored ? stored : null;
}

function assertRevision(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new InstallationStoreError("INSTALLATION_REVISION_INVALID");
  }
}

/**
 * Core's persistence for the church's name and branding (ADR 0102 §9).
 *
 * Each change is field-specific: the name, each logo, and the sidebar's choice are each changed by
 * their own method, against their own revision, so one Settings tab never overwrites a change
 * another made to a different field, and a change made from a stale view of the same field is
 * refused (`INSTALLATION_CHANGED`). The temporary platform-owner model does not mean only one
 * session edits at a time. A change and its audit record commit together; saving what is already
 * stored changes nothing and records nothing.
 *
 * A logo, either one, is checked when it is set and again before it is shown or delivered, so a row
 * written outside this store is never served unchecked (the S4 approval).
 */
export function createInstallationStore(db: InstallationDrizzleDatabase): InstallationStore {
  const verdicts = new Map<string, boolean>();

  /** Whether these bytes, declared as this type, are the logo `digest` names and pass its check. */
  function accepted(mediaType: string, digest: string, bytes: Buffer): boolean {
    if (installationLogoDigest(bytes) !== digest) {
      return false;
    }
    const key = `${mediaType} ${digest}`;
    const known = verdicts.get(key);
    if (known !== undefined) {
      return known;
    }
    const verdict = checkInstallationLogo(mediaType, bytes).ok;
    remember(key, verdict);
    return verdict;
  }

  function remember(key: string, verdict: boolean): void {
    if (verdicts.size >= LOGO_VERDICTS_KEPT) {
      verdicts.clear();
    }
    verdicts.set(key, verdict);
  }

  async function readState(executor: Pick<InstallationDrizzleDatabase, "execute">, lock: boolean) {
    const result = await executor.execute(
      sql`SELECT i.name, i.name_revision::text AS name_revision,
                 b.logo_media_type, b.logo_digest, b.logo_revision::text AS logo_revision,
                 b.compact_logo_media_type, b.compact_logo_digest,
                 b.compact_logo_revision::text AS compact_logo_revision,
                 b.sidebar, b.sidebar_revision::text AS sidebar_revision
            FROM "ekklesia_core_installation_identity" AS i, "ekklesia_core_installation_branding" AS b
           WHERE i.id = 'singleton' AND b.id = 'singleton'
           ${lock ? sql`FOR UPDATE` : sql``}`,
    );
    const row = result.rows[0];
    if (row === undefined || result.rows.length !== 1) {
      // The migration seeds both rows; without them the database is not one this release made.
      throw new InstallationStoreError("INSTALLATION_READ_FAILED");
    }
    const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
    const state: StoredState = {
      compactLogo: {
        digest: text(row.compact_logo_digest),
        mediaType: text(row.compact_logo_media_type),
        revision: Number(row.compact_logo_revision),
      },
      logo: {
        digest: text(row.logo_digest),
        mediaType: text(row.logo_media_type),
        revision: Number(row.logo_revision),
      },
      name: text(row.name),
      nameRevision: Number(row.name_revision),
      sidebar: String(row.sidebar),
      sidebarRevision: Number(row.sidebar_revision),
    };
    return state;
  }

  async function readLogoBytes(slot: InstallationLogoSlot): Promise<StoredLogoBytes> {
    const columns = LOGO_COLUMNS[slot];
    const rows = await db
      .select({ bytes: columns.bytes, digest: columns.digest, mediaType: columns.mediaType })
      .from(ekklesiaCoreInstallationBranding)
      .where(eq(ekklesiaCoreInstallationBranding.id, "singleton"));
    const row = rows[0];
    if (row === undefined) {
      throw new InstallationStoreError("INSTALLATION_READ_FAILED");
    }
    return row;
  }

  /** A stored logo, if it passes its check. Reads its bytes only when no verdict is known. */
  async function shownLogo(
    state: StoredState,
    slot: InstallationLogoSlot,
  ): Promise<InstallationLogoReference | null> {
    const { digest, mediaType } = state[slot];
    if (digest === null || mediaType === null || !isInstallationLogoMediaType(mediaType)) {
      return null;
    }
    const known = verdicts.get(`${mediaType} ${digest}`);
    if (known === undefined) {
      const stored = await readLogoBytes(slot);
      if (
        stored.bytes === null ||
        stored.digest !== digest ||
        stored.mediaType !== mediaType ||
        !accepted(mediaType, digest, stored.bytes)
      ) {
        return null;
      }
    } else if (!known) {
      return null;
    }
    return Object.freeze({ digest, mediaType });
  }

  async function settingsOf(state: StoredState): Promise<InstallationSettings> {
    return Object.freeze({
      compactLogo: await shownLogo(state, "compactLogo"),
      compactLogoRevision: state.compactLogo.revision,
      logo: await shownLogo(state, "logo"),
      logoRevision: state.logo.revision,
      name: shownName(state.name),
      nameRevision: state.nameRevision,
      sidebar: isInstallationSidebar(state.sidebar) ? state.sidebar : "name",
      sidebarRevision: state.sidebarRevision,
    });
  }

  /**
   * One field's change: locks both rows, compares the field's revision, writes, and records, all in
   * one transaction. `unchanged` decides, from the locked state, whether there is nothing to do;
   * that is checked before the revision, since saving what is already stored overwrites nothing.
   */
  async function change(
    input: ChangeInput,
    field: "name" | "logo" | "compact-logo" | "sidebar",
    revisionOf: (state: StoredState) => number,
    unchanged: (state: StoredState) => boolean,
    write: (tx: Pick<InstallationDrizzleDatabase, "update">) => Promise<unknown>,
    changeKind: "set" | "cleared",
  ): Promise<InstallationSettings> {
    assertRevision(input.expectedRevision);
    try {
      const state = await db.transaction(async (tx) => {
        const current = await readState(tx, true);
        if (unchanged(current)) {
          return current;
        }
        if (revisionOf(current) !== input.expectedRevision) {
          throw new InstallationStoreError("INSTALLATION_CHANGED");
        }
        await write(tx);
        await appendSecurityAuditRecord(tx, {
          action: "settings.identity.update",
          actor: input.actor,
          ...securityAuditContextFields(input.audit),
          metadata: { change: changeKind, field },
        });
        return readState(tx, false);
      });
      return await settingsOf(state);
    } catch (error) {
      rethrowAsStoreError(error, "INSTALLATION_WRITE_FAILED");
    }
  }

  /** Sets one logo, against that logo's own revision: the other logo is never touched. */
  async function setLogoIn(
    slot: InstallationLogoSlot,
    input: SetInstallationLogoInput,
  ): Promise<InstallationSettings> {
    const check = checkInstallationLogo(input.mediaType, input.bytes);
    if (!check.ok) {
      throw new InstallationStoreError("INSTALLATION_LOGO_INVALID", check.code);
    }
    const bytes = Buffer.from(input.bytes);
    const digest = installationLogoDigest(bytes);
    const mediaType = input.mediaType;
    const columns = LOGO_COLUMNS[slot];
    // Checked as these bytes; delivery reaches the same verdict without checking them again.
    remember(`${mediaType} ${digest}`, true);
    return change(
      input,
      columns.audit,
      (state) => state[slot].revision,
      (state) => state[slot].digest === digest && state[slot].mediaType === mediaType,
      (tx) =>
        tx
          .update(ekklesiaCoreInstallationBranding)
          .set(
            slot === "logo"
              ? {
                  logoBytes: bytes,
                  logoDigest: digest,
                  logoMediaType: mediaType,
                  logoRevision: sql`${columns.revision} + 1`,
                  updatedAt: sql`now()`,
                }
              : {
                  compactLogoBytes: bytes,
                  compactLogoDigest: digest,
                  compactLogoMediaType: mediaType,
                  compactLogoRevision: sql`${columns.revision} + 1`,
                  updatedAt: sql`now()`,
                },
          )
          .where(eq(ekklesiaCoreInstallationBranding.id, "singleton")),
      "set",
    );
  }

  /** Removes one logo, against that logo's own revision: the other logo is never touched. */
  async function removeLogoFrom(
    slot: InstallationLogoSlot,
    input: RemoveInstallationLogoInput,
  ): Promise<InstallationSettings> {
    const columns = LOGO_COLUMNS[slot];
    return change(
      input,
      columns.audit,
      (state) => state[slot].revision,
      (state) => state[slot].digest === null,
      (tx) =>
        tx
          .update(ekklesiaCoreInstallationBranding)
          .set(
            slot === "logo"
              ? {
                  logoBytes: null,
                  logoDigest: null,
                  logoMediaType: null,
                  logoRevision: sql`${columns.revision} + 1`,
                  updatedAt: sql`now()`,
                }
              : {
                  compactLogoBytes: null,
                  compactLogoDigest: null,
                  compactLogoMediaType: null,
                  compactLogoRevision: sql`${columns.revision} + 1`,
                  updatedAt: sql`now()`,
                },
          )
          .where(eq(ekklesiaCoreInstallationBranding.id, "singleton")),
      "cleared",
    );
  }

  return Object.freeze({
    async readPresentation(): Promise<InstallationPresentation> {
      try {
        const settings = await settingsOf(await readState(db, false));
        return Object.freeze({
          compactLogo: settings.compactLogo,
          logo: settings.logo,
          name: settings.name,
          sidebar: settings.sidebar,
        });
      } catch (error) {
        rethrowAsStoreError(error, "INSTALLATION_READ_FAILED");
      }
    },

    async readSettings(): Promise<InstallationSettings> {
      try {
        return await settingsOf(await readState(db, false));
      } catch (error) {
        rethrowAsStoreError(error, "INSTALLATION_READ_FAILED");
      }
    },

    async readLogo(digest: string): Promise<InstallationLogo | undefined> {
      if (!isInstallationLogoDigest(digest)) {
        return undefined;
      }
      try {
        // The two logos share one address space: a digest names its bytes, whichever logo holds
        // them, and both may hold the same bytes. Only a logo the digest names is read whole. Each
        // is tried in turn, so one that is refused, or was removed or replaced since the state was
        // read, never hides the other while it holds them as they may be shown.
        const state = await readState(db, false);
        for (const slot of LOGO_SLOTS) {
          if (state[slot].digest !== digest) {
            continue;
          }
          const stored = await readLogoBytes(slot);
          if (
            stored.bytes !== null &&
            stored.digest === digest &&
            stored.mediaType !== null &&
            isInstallationLogoMediaType(stored.mediaType) &&
            accepted(stored.mediaType, digest, stored.bytes)
          ) {
            return Object.freeze({ bytes: stored.bytes, digest, mediaType: stored.mediaType });
          }
        }
        return undefined;
      } catch (error) {
        rethrowAsStoreError(error, "INSTALLATION_READ_FAILED");
      }
    },

    async setName(input: SetInstallationNameInput): Promise<InstallationSettings> {
      let name: string | null = null;
      if (input.name !== null) {
        const parsed = parseInstallationName(input.name);
        if (!parsed.ok) {
          throw new InstallationStoreError("INSTALLATION_NAME_INVALID", parsed.code);
        }
        name = parsed.value;
      }
      return change(
        input,
        "name",
        (state) => state.nameRevision,
        (state) => state.name === name,
        (tx) =>
          tx
            .update(ekklesiaCoreInstallationIdentity)
            .set({
              name,
              nameRevision: sql`${ekklesiaCoreInstallationIdentity.nameRevision} + 1`,
              updatedAt: sql`now()`,
            })
            .where(eq(ekklesiaCoreInstallationIdentity.id, "singleton")),
        name === null ? "cleared" : "set",
      );
    },

    setLogo: (input: SetInstallationLogoInput) => setLogoIn("logo", input),
    removeLogo: (input: RemoveInstallationLogoInput) => removeLogoFrom("logo", input),
    setCompactLogo: (input: SetInstallationLogoInput) => setLogoIn("compactLogo", input),
    removeCompactLogo: (input: RemoveInstallationLogoInput) => removeLogoFrom("compactLogo", input),

    async setSidebar(input: SetInstallationSidebarInput): Promise<InstallationSettings> {
      const sidebar = input.sidebar;
      if (!isInstallationSidebar(sidebar)) {
        throw new InstallationStoreError("INSTALLATION_SIDEBAR_INVALID");
      }
      return change(
        input,
        "sidebar",
        (state) => state.sidebarRevision,
        (state) => state.sidebar === sidebar,
        (tx) =>
          tx
            .update(ekklesiaCoreInstallationBranding)
            .set({
              sidebar,
              sidebarRevision: sql`${ekklesiaCoreInstallationBranding.sidebarRevision} + 1`,
              updatedAt: sql`now()`,
            })
            .where(eq(ekklesiaCoreInstallationBranding.id, "singleton")),
        "set",
      );
    },
  });
}

/** The church's name for the password policy and outgoing mail (ADR 0101 §10, ADR 0102 §9). */
export type InstallationNameSource =
  | { readonly state: "present"; readonly value: string }
  | { readonly state: "not-configured" };

/**
 * Reads the church's name, as shown: present, or not configured (none set, or a stored name the
 * parser would not accept as it is). Throws a sanitized `INSTALLATION_READ_FAILED` when it cannot
 * tell, including when the row or the table is missing, so a caller that must fail closed can
 * (ADR 0101 §10).
 */
export async function readInstallationName(
  db: Pick<InstallationDrizzleDatabase, "select">,
): Promise<InstallationNameSource> {
  try {
    const rows = await db
      .select({ name: ekklesiaCoreInstallationIdentity.name })
      .from(ekklesiaCoreInstallationIdentity)
      .where(eq(ekklesiaCoreInstallationIdentity.id, "singleton"));
    if (rows.length !== 1) {
      throw new InstallationStoreError("INSTALLATION_READ_FAILED");
    }
    const name = shownName(rows[0]?.name ?? null);
    return name === null
      ? Object.freeze({ state: "not-configured" })
      : Object.freeze({ state: "present", value: name });
  } catch (error) {
    rethrowAsStoreError(error, "INSTALLATION_READ_FAILED");
  }
}
