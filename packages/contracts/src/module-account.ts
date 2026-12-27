import { z } from "zod";
import { isErrorOf } from "./error-identity.js";
import { postRegistrationStepIdSchema } from "./identifiers.js";
import type { EkklesiaUserId } from "./identity.js";
import { ekklesiaUserIdSchema } from "./identity.js";
import type { ModuleDatabaseExecutor } from "./module-database-abi.js";

/**
 * Account contracts for modules (ADR 0075): the account lifecycle events, the account information a
 * module may read, and the manifest declaration of what a module uses.
 *
 * **What a Core provides, by release.** The event dispatcher and the status lookup arrive with Stage 2
 * task 11 (ADR 0075 slice 3, as amended by ADR 0085): a module whose manifest declares account events
 * receives `accounts` on its registration context (to bind handlers and its reconciler) and on its
 * runtime context (the status lookup). Display names and post-registration steps arrive with later
 * tasks (15, 35); until then Core keeps those declarations but provides nothing for them. A
 * declaration is a **request** an administrator sees before activation. It never authorizes anything
 * by itself: display names still need the request principal's `core.accounts.display-names.read`,
 * evaluated by Core on every call.
 */

/** A value or a promise of one, as `module-runtime`'s `Awaitable` (which imports this file). */
type Awaitable<Value> = Value | PromiseLike<Value>;

/**
 * The account lifecycle event types of ADR 0075 §4, with the payload schema versions this contract
 * defines for each. `core.account.deactivated` and `core.account.reactivated` are emitted when an
 * Account's status changes (ADR 0088 §5).
 */
export const ACCOUNT_EVENT_VERSIONS = Object.freeze({
  "core.account.created": Object.freeze([1] as const),
  "core.account.identity-changed": Object.freeze([1] as const),
  "core.account.deactivated": Object.freeze([1] as const),
  "core.account.reactivated": Object.freeze([1] as const),
  "core.account.deleted": Object.freeze([1] as const),
});

export type AccountEventType = keyof typeof ACCOUNT_EVENT_VERSIONS;

export const ACCOUNT_EVENT_TYPES = Object.freeze(
  Object.keys(ACCOUNT_EVENT_VERSIONS) as AccountEventType[],
);

export function isAccountEventType(value: unknown): value is AccountEventType {
  return typeof value === "string" && Object.hasOwn(ACCOUNT_EVENT_VERSIONS, value);
}

/** What `core.account.identity-changed` says changed. The new values are never included. */
export const ACCOUNT_IDENTITY_CHANGES = Object.freeze([
  "display-name",
  "sign-in-email",
  "email-verification",
] as const);

export type AccountIdentityChange = (typeof ACCOUNT_IDENTITY_CHANGES)[number];

/**
 * Version 1 payloads. Strict: identifiers and change facts only, never a name, an email address, a
 * token, or free text (ADR 0075 §3, *Privacy*).
 */
export const accountEventPayloadSchemas = Object.freeze({
  "core.account.created": z.object({ accountId: ekklesiaUserIdSchema }).strict(),
  "core.account.identity-changed": z
    .object({
      accountId: ekklesiaUserIdSchema,
      changed: z
        .array(z.enum(ACCOUNT_IDENTITY_CHANGES))
        .min(1)
        .refine((changes) => new Set(changes).size === changes.length, {
          message: "Each change is listed once.",
        }),
    })
    .strict(),
  "core.account.deactivated": z.object({ accountId: ekklesiaUserIdSchema }).strict(),
  "core.account.reactivated": z.object({ accountId: ekklesiaUserIdSchema }).strict(),
  "core.account.deleted": z.object({ accountId: ekklesiaUserIdSchema }).strict(),
});

export interface AccountEventPayloads {
  readonly "core.account.created": { readonly accountId: EkklesiaUserId };
  readonly "core.account.identity-changed": {
    readonly accountId: EkklesiaUserId;
    readonly changed: readonly AccountIdentityChange[];
  };
  readonly "core.account.deactivated": { readonly accountId: EkklesiaUserId };
  readonly "core.account.reactivated": { readonly accountId: EkklesiaUserId };
  readonly "core.account.deleted": { readonly accountId: EkklesiaUserId };
}

/**
 * One account event as a module's handler receives it (ADR 0075 §3). `id` is the idempotency key:
 * every delivery and replay of an event carries the same one. `occurredAt` is informational and is
 * never used for ordering; order is guaranteed within a stream only, by `streamVersion`.
 */
export interface AccountEvent<Type extends AccountEventType = AccountEventType> {
  readonly id: string;
  readonly stream: `account:${string}`;
  readonly streamVersion: number;
  readonly type: Type;
  readonly version: number;
  readonly occurredAt: string;
  readonly payload: AccountEventPayloads[Type];
}

/** The most identifiers one account lookup takes (ADR 0075 §2). */
export const ACCOUNT_LOOKUP_MAX_IDENTIFIERS = 100;

/** An account's status as the status lookup reports it. `absent` never says whether an unknown
 * identifier was ever valid. */
export const ACCOUNT_STATUSES = Object.freeze(["active", "deactivated", "absent"] as const);

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export interface AccountStatusResult {
  readonly accountId: EkklesiaUserId;
  readonly status: AccountStatus;
}

export interface AccountDisplayNameResult {
  readonly accountId: EkklesiaUserId;
  /** `null` for an identifier Core does not know, without saying whether it ever existed. */
  readonly displayName: string | null;
}

/**
 * The stable failures of the account lookups. A denial returns nothing at all, never a partial
 * result, and never reveals which identifiers exist.
 */
export const ACCOUNT_LOOKUP_ERROR_CODES = Object.freeze([
  "ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS",
  "ACCOUNT_DISPLAY_NAMES_DENIED",
] as const);

export type AccountLookupErrorCode = (typeof ACCOUNT_LOOKUP_ERROR_CODES)[number];

/** A refused account lookup: one stable code, no partial result, nothing about which identifiers
 * exist. `instanceof` holds across copies of this package. */
export class AccountLookupError extends Error {
  readonly code: AccountLookupErrorCode;

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isErrorOf(value, "AccountLookupError", ACCOUNT_LOOKUP_ERROR_CODES);
  }

  constructor(code: AccountLookupErrorCode) {
    super(
      code === "ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS"
        ? `An account lookup takes at most ${ACCOUNT_LOOKUP_MAX_IDENTIFIERS} identifiers.`
        : "The account lookup was refused.",
    );
    this.name = "AccountLookupError";
    this.code = code;
  }
}

/**
 * The status lookup (ADR 0075 §2): system level, with no principal, for a module that declares
 * account events. It exists so a module can reconcile the references it already holds. It is not a
 * directory: there is no listing and no search.
 */
export interface ModuleAccountStatusLookup {
  status(accountIds: readonly EkklesiaUserId[]): Promise<readonly AccountStatusResult[]>;
}

/**
 * The display-name resolver (ADR 0075 §2). It exists only on a handler context of a module that
 * declares display names, is bound to that request's principal, and accepts identifiers only.
 * Core evaluates `core.accounts.display-names.read` for the principal on every call, deny by
 * default. Anonymous and device principals are always denied.
 */
export interface ModuleAccountDisplayNames {
  displayNames(accountIds: readonly EkklesiaUserId[]): Promise<readonly AccountDisplayNameResult[]>;
}

/** Which accounts a reconciler must bring into line: every one the module holds a reference to,
 * or one account whose stream needed reconciliation. */
export type AccountReconciliationScope =
  | { readonly kind: "all" }
  | { readonly kind: "account"; readonly accountId: EkklesiaUserId };

/**
 * What a handler receives beside the event and its transaction (ADR 0085 §6). `accounts` is the status
 * lookup, run **in the handler's own transaction**: a handler that deletes, unlinks, or otherwise acts
 * on an Account reference looks the Account up here and acts on its current status, never on the
 * event's type alone. Core always passes it; a handler that takes only the event and its transaction
 * still type-checks, so handlers written against the earlier two-argument contract keep working.
 */
export interface AccountEventHandlerContext {
  readonly accounts: ModuleAccountStatusLookup;
}

/**
 * A handler for one account event type. Its second argument is the delivery's transaction, shaped as
 * the module's ABI executor: every `query` runs in that transaction, and `transaction(…)` runs its
 * callback as a savepoint inside it, never as a transaction of its own. The handler's database
 * effects commit together with the delivery's acknowledgement, or not at all (ADR 0075 §3).
 */
export type AccountEventHandler<
  Type extends AccountEventType,
  Database = ModuleDatabaseExecutor,
> = (
  event: AccountEvent<Type>,
  transaction: Database,
  context: AccountEventHandlerContext,
) => Awaitable<void>;

/**
 * What a reconciler receives beside its scope (ADR 0075 §3, ADR 0085 §6): the status lookup, and the
 * module's own database executor, through which it brings its state into line in transactions of its
 * own, idempotently.
 */
export interface AccountReconcilerContext<Database = ModuleDatabaseExecutor> {
  readonly accounts: ModuleAccountStatusLookup;
  readonly database: Database;
}

/**
 * Brings the module's Account references into line with Core (ADR 0075 §3). It walks the references
 * the module **already holds** and checks them with the status lookup, in batches of at most 100. It
 * never receives a list of Accounts: a new, expired, or re-baselined consumer never receives `created`
 * for Accounts that existed before it began (ADR 0085 §6.6).
 */
export type AccountReconciler<Database = ModuleDatabaseExecutor> = (
  scope: AccountReconciliationScope,
  context: AccountReconcilerContext<Database>,
) => Awaitable<void>;

/**
 * Binds handlers for the account event types the module's manifest declares, during `register`
 * (ADR 0075 §3, §7). Each handler runs inside a Database ABI v1 transaction that commits together
 * with the delivery's acknowledgement, so its database effects happen exactly once per event; any
 * other side effect must be idempotent by event `id`. A module that declares account events must
 * bind a reconciler, and binding a handler for an undeclared type fails registration.
 */
export interface ModuleAccountEventRegistrar<Database = ModuleDatabaseExecutor> {
  handle<Type extends AccountEventType>(
    type: Type,
    handler: AccountEventHandler<Type, Database>,
  ): void;
  reconcile(reconciler: AccountReconciler<Database>): void;
}

/**
 * One post-registration step a module offers a newly created Account (ADR 0075 §6), declared in the
 * manifest so an administrator sees it before activation. Steps are ordered by their position in the
 * declaration. No step is ever mandatory for the Account or the platform.
 *
 * `registrationIdentity` asks for ADR 0079 §5's registration identity assertion for this step: the
 * Account's verified sign-in address, issued once, only to this step, only while the Account
 * completes it. It is shown to an administrator before activation and must be approved there.
 */
export const modulePostRegistrationStepDeclarationSchema = z
  .object({
    id: postRegistrationStepIdSchema,
    description: z.string().trim().min(1).max(240),
    registrationIdentity: z.boolean().default(false),
  })
  .strict();

/** One account event type a module consumes, and the payload version it consumes. */
export const moduleAccountEventDeclarationSchema = z
  .object({
    type: z.string().min(1).max(120),
    version: z.number().int().min(1),
  })
  .strict();

/**
 * What a module **requests** of the account contracts, in manifest version 10 (ADR 0075 §7). Every
 * part is optional and defaults to nothing, so a version 10 manifest that declares none of it means
 * what the same version 9 manifest means.
 *
 * - `displayNames` asks for the per-request display-name resolver. Reading a name still needs the
 *   request principal's `core.accounts.display-names.read`.
 * - `events` names the account event types, and their versions, the module consumes. Declaring any
 *   also gives the module the status lookup, and obliges it to bind a reconciler.
 * - `postRegistrationSteps` lists the module's own onboarding steps, in order.
 *
 * Nothing here exposes a sign-in address, a list of accounts, or any other account data.
 */
export const moduleAccountDeclarationSchema = z
  .object({
    displayNames: z.boolean().default(false),
    events: z.array(moduleAccountEventDeclarationSchema).default(() => []),
    postRegistrationSteps: z.array(modulePostRegistrationStepDeclarationSchema).default(() => []),
  })
  .strict()
  .default(() => ({ displayNames: false, events: [], postRegistrationSteps: [] }));

export type ModuleAccountDeclaration = z.output<typeof moduleAccountDeclarationSchema>;
export type ModuleAccountEventDeclaration = z.output<typeof moduleAccountEventDeclarationSchema>;
export type ModulePostRegistrationStepDeclaration = z.output<
  typeof modulePostRegistrationStepDeclarationSchema
>;
