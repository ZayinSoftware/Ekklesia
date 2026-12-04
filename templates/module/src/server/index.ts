import type { ModuleDatabaseExecutor, ModuleDatabaseTransaction } from "@ekklesia/module-database";
import { moduleDrizzle } from "@ekklesia/module-database/drizzle";
import {
  ACCOUNT_LOOKUP_MAX_IDENTIFIERS,
  AccountLookupError,
  type AccountReconciler,
  type AccountStatusResult,
  defineModuleRuntime,
  type EkklesiaUserId,
  isEkklesiaUserId,
  MODULE_AUTHORIZATION_FILTER_MAX_ITEMS,
  type ModuleAccountStatusLookup,
  type ModuleRelationshipGrantResult,
  type ModuleRelationshipGrants,
  type ModuleRelationshipRevokeResult,
} from "@ekklesia/module-sdk";
import { records } from "../schema/tables.js";

export const recordsCapability = Object.freeze({
  kind: "example-records",
});

export default defineModuleRuntime({
  database: { abi: 1 },
  id: "example",
  version: "0.1.0",
  register({ accounts, capabilities, http, scopes }) {
    capabilities.provide("example.records", recordsCapability);

    // Account events (ADR 0075 §3; ADR 0085 §6), declared in `ekklesia.module.json`. The registrar
    // is present on a Core that delivers them; on an earlier 0.2.x Core the declaration is inert, and
    // this module simply receives nothing (raise `compatibility.platform` to the first release that
    // delivers them once one is published). Delivery is at least once and in order per Account, and
    // a handler's database effects commit together with the delivery's acknowledgement.
    accounts?.handle("core.account.created", async (event, transaction, context) => {
      await handleOnce(transaction, event.id, async () => {
        // An event is a prompt, not the current state: link only an Account that is still active.
        const [status] = await context.accounts.status([event.payload.accountId]);
        if (status?.status === "active") {
          await transaction.query({
            text: "INSERT INTO example_account_links (account_id) VALUES ($1) ON CONFLICT DO NOTHING",
            values: [event.payload.accountId],
          });
        }
      });
    });
    // A deactivated Account may be reactivated (ADR 0085 §6.2): only a reversible action is ever
    // right for it. This module keeps the link while the Account exists, deactivated or not, so it
    // has nothing to do here, and it does not subscribe to `core.account.deactivated`.
    accounts?.handle("core.account.deleted", async (event, transaction, context) => {
      await handleOnce(transaction, event.id, async () => {
        // Remove nothing until Core confirms the Account is absent. Identifiers are never reused,
        // so `absent` is final; a stale or replayed event can never remove a live Account's link.
        const [status] = await context.accounts.status([event.payload.accountId]);
        if (status?.status === "absent") {
          await transaction.query({
            text: "DELETE FROM example_account_links WHERE account_id = $1",
            values: [event.payload.accountId],
          });
          // Core deleted the Account's grants with it, relationship grants included; the module
          // removes its own side of each relationship.
          await transaction.query({
            text: "DELETE FROM example_board_members WHERE account_id = $1",
            values: [event.payload.accountId],
          });
        }
      });
    });
    accounts?.reconcile(reconcileAccountLinks);

    // The accepted module database boundary: `context.services.database` — provided only to an
    // authorized handler, never to `register` — is this module's ABI-v1 SQL executor. The adapter
    // keeps this module's own Drizzle query builder and table types entirely module-side; Core sees
    // only SQL text and bound values, never Drizzle objects, a raw `pg` client, or a connection
    // string. `example.records.read` is declared in `ekklesia.module.json`, exactly like every
    // other permission a module route enforces.
    http.route({
      method: "GET",
      path: "/records",
      permission: "example.records.read",
      // This route accepts no request body at all — a GET route never should. Every route must
      // make this choice consciously: 0 means "no body accepted" (a non-empty declared or streamed
      // body is rejected before this handler ever runs); a route that does accept a body declares
      // its own explicit byte maximum instead, up to the platform's ceiling
      // (`MODULE_ROUTE_MAX_BODY_BYTES_CEILING`, `@ekklesia/module-sdk`).
      maxBodyBytes: 0,
      async handler(_request, context) {
        const database = moduleDrizzle(context.services.database);
        const rows = await database.select({ id: records.id, value: records.value }).from(records);
        // The accepted module configuration boundary: `context.config` is a frozen, already
        // validated snapshot of exactly this module's own declared keys (ADR 0029). It reaches
        // `register`, `start`, `stop`, and every handler as the same object. This module never
        // reads `process.env`, never queries a platform table for a setting, and has no way to see
        // another module's configuration — which is what keeps it runnable under a future
        // standalone host that stores configuration somewhere else entirely.
        //
        // `greeting` is declared with a default in `ekklesia.module.json`, so it is always present;
        // the `??` is only here because accessors are typed `T | undefined` for undeclared keys.
        const greeting = context.config.getString("greeting") ?? "Hello";
        return Response.json(rows.map((row) => ({ ...row, value: `${greeting}, ${row.value}` })));
      },
    });

    // Display names (ADR 0075 §2; ADR 0088 §8), declared by `account.displayNames` in
    // `ekklesia.module.json`. `context.accounts` is present only because of that declaration, and is
    // bound to this request's viewer: a name is returned only when the viewer holds
    // `core.accounts.display-names.read`. A refusal returns nothing at all, so this route shows the
    // identifiers it holds and no names. The module never stores a name: it asks for it when it
    // renders, for the person looking.
    http.route({
      method: "GET",
      path: "/account-links",
      permission: "example.records.read",
      maxBodyBytes: 0,
      async handler(_request, context) {
        const links = await context.services.database.query({
          text: "SELECT account_id FROM example_account_links ORDER BY account_id LIMIT $1",
          values: [ACCOUNT_LOOKUP_MAX_IDENTIFIERS],
        });
        const ids = links.rows.map((row) =>
          String((row as { account_id: unknown }).account_id),
        ) as EkklesiaUserId[];
        const withoutNames = () =>
          Response.json({
            links: ids.map((accountId) => ({ accountId, displayName: null })),
            names: false,
          });
        if (context.accounts === undefined) {
          return withoutNames();
        }
        try {
          return Response.json({ links: await context.accounts.displayNames(ids), names: true });
        } catch (error) {
          if (
            error instanceof AccountLookupError &&
            error.code === "ACCOUNT_DISPLAY_NAMES_DENIED"
          ) {
            return withoutNames();
          }
          throw error;
        }
      },
    });

    // Scoped authorization (ADR 0076 §7; ADR 0094), declared in `ekklesia.module.json`. It needs a
    // Core with route scopes and `context.authorization` (the first release with Stage 2 task 18a):
    // Core 0.2.10 refuses a route's `scope`, and with it this whole module. `compatibility.platform`
    // still admits 0.2.10 until that release exists; raise it, and `moduleSdk`, then (issue #225).
    //
    // `example.notes.read` accepts the scope type `example.board`, so an administrator can let someone
    // read one board's notes and not the others. Three ways a route narrows access:
    //
    // 1. The path identifies the resource. The gate checks the scope `example.board:<boardId>` built
    //    from the path (unscoped holders pass too), and the handler selects by that same parameter,
    //    so the scope checked is the scope served.
    http.route({
      method: "GET",
      path: "/boards/:boardId/notes",
      permission: "example.notes.read",
      scope: { param: "boardId", type: "example.board" },
      maxBodyBytes: 0,
      async handler(_request, context) {
        // Present on every request this route matches: the gate checked the scope it names.
        const boardId = context.params.boardId ?? "";
        const notes = await context.services.database.query({
          text: "SELECT id, body FROM example_board_notes WHERE board_id = $1 ORDER BY id LIMIT $2",
          values: [boardId, MODULE_AUTHORIZATION_FILTER_MAX_ITEMS],
        });
        return Response.json(notes.rows);
      },
    });

    // 2. A list across boards. `in-handler` lets in anyone who holds the permission at some board,
    //    and the handler must narrow it before answering: Core answers with a 500 if it does not.
    //    `filter` decides every row from one evaluation, and each row's scope comes from the row, the
    //    module's own record, never from the request. A real list pages; this reads one page.
    http.route({
      method: "GET",
      path: "/notes",
      permission: "example.notes.read",
      scope: "in-handler",
      maxBodyBytes: 0,
      async handler(_request, context) {
        const notes = await context.services.database.query({
          text: "SELECT id, board_id, body FROM example_board_notes ORDER BY id LIMIT $1",
          values: [MODULE_AUTHORIZATION_FILTER_MAX_ITEMS],
        });
        const visible = await context.authorization.filter(
          "example.notes.read",
          notes.rows as unknown as readonly NoteRow[],
          (note) => [boardScope(note.board_id)],
        );
        return Response.json(visible.map(noteResponse));
      },
    });

    // 3. One note, by its own id: its board comes from the stored row. A note that does not exist and
    //    one the viewer may not read answer the same `404`, so a denial reveals nothing.
    http.route({
      method: "GET",
      path: "/notes/:noteId",
      permission: "example.notes.read",
      scope: "in-handler",
      maxBodyBytes: 0,
      async handler(_request, context) {
        const found = await context.services.database.query({
          text: "SELECT id, board_id, body FROM example_board_notes WHERE id::text = $1",
          values: [context.params.noteId ?? ""],
        });
        const note = found.rows[0] as unknown as NoteRow | undefined;
        const readable =
          note !== undefined &&
          (await context.authorization.check("example.notes.read", {
            scopes: [boardScope(note.board_id)],
          }));
        if (!readable) {
          return Response.json({ code: "NOT_FOUND" }, { status: 404 });
        }
        return Response.json(noteResponse(note));
      },
    });

    // Relationship grants (ADR 0076 §4, ADR 0096): a board's members may read its notes. Membership
    // is this module's relationship; the access it implies is Core's grant of `example.notes.read`
    // at the board, which this module writes in the same transaction as the membership, through
    // `context.services.relationshipGrants`. Present on a Core that provides it (the first release
    // with Stage 2 task 18c), so a Core without it answers 501 and changes nothing. The grant takes
    // effect once an administrator has accepted that `example.notes.read` allows relationship grants.
    //
    // Adding: the membership and its grant commit together. Unless Core granted it, the membership
    // is rolled back too, so there is never a member without the access, or the reverse.
    http.route({
      method: "PUT",
      path: "/boards/:boardId/members/:accountId",
      permission: "example.boards.members.manage",
      scope: { param: "boardId", type: "example.board" },
      maxBodyBytes: 0,
      async handler(_request, context) {
        const grants = context.services.relationshipGrants;
        const member = memberOf(context.params);
        if (grants === undefined) return relationshipGrantsMissing();
        if (member === undefined)
          return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
        try {
          const granted = await context.services.database.transaction(async (tx) => {
            const row = await tx.query({
              text: `INSERT INTO example_board_members (board_id, account_id) VALUES ($1, $2)
                     ON CONFLICT (board_id, account_id) DO UPDATE SET board_id = EXCLUDED.board_id
                     RETURNING id`,
              values: [member.boardId, member.accountId],
            });
            const result = await grants.grant(tx, {
              account: member.accountId,
              permission: "example.notes.read",
              scope: boardScope(member.boardId),
              sourceRef: memberSourceRef(row.rows[0]),
            });
            if (result.outcome !== "granted") throw new MembershipNotChanged(result);
            return result;
          });
          return Response.json(
            { created: granted.created },
            { status: granted.created ? 201 : 200 },
          );
        } catch (error) {
          if (error instanceof MembershipNotChanged) return error.response();
          throw error;
        }
      },
    });

    // Removing: the membership is deleted and its grant revoked together. A revocation never fails
    // on a rule (it works whatever the permission's state or declaration now is); if Core could not
    // complete it in time, the removal is rolled back, so the access never outlives the membership.
    http.route({
      method: "DELETE",
      path: "/boards/:boardId/members/:accountId",
      permission: "example.boards.members.manage",
      scope: { param: "boardId", type: "example.board" },
      maxBodyBytes: 0,
      async handler(_request, context) {
        const grants = context.services.relationshipGrants;
        const member = memberOf(context.params);
        if (grants === undefined) return relationshipGrantsMissing();
        if (member === undefined)
          return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
        try {
          const removed = await context.services.database.transaction((tx) =>
            removeMember(tx, grants, member),
          );
          return removed
            ? new Response(null, { status: 204 })
            : Response.json({ code: "NOT_FOUND" }, { status: 404 });
        } catch (error) {
          if (error instanceof MembershipNotChanged) return error.response();
          throw error;
        }
      },
    });

    // The scope directory (ADR 0095), for the scope type this module declares. Core stores no
    // hierarchy and no name: it asks this module what a board is called, for a viewer, when it
    // explains someone's access, and whether one board lies within another when an administrator
    // has made someone a manager of a board (`core.authorization.roles.assign` or `grants.manage`
    // held at `example.board:<id>`). Every call is bounded and fails closed: an error, a timeout, or
    // anything malformed hides a name or confirms nothing. Present on a Core that asks directories
    // (the first release with Stage 2 task 18b), so `scopes?.`.
    scopes?.directory("example.board", {
      // A board's name, for a viewer who may read its notes there or at a board above it. One
      // evaluation for every board asked (`filter`), from this module's own rows.
      async labels({ authorization, scopes: asked, services }) {
        const ids = asked.map(boardIdOf);
        const chains = await boardChains(services.database, ids);
        const known = ids.filter((id) => id !== "" && chains.has(id));
        const readable = new Set(
          await authorization.filter("example.notes.read", known, (id) =>
            (chains.get(id)?.ancestry ?? [id]).map(boardScope),
          ),
        );
        return ids.map((id) => {
          const name = chains.get(id)?.name;
          return name !== undefined && readable.has(id) ? { label: name } : { hidden: true };
        });
      },
      // Every board strictly within `parent`, page by page: exactly the boards `contains` confirms
      // for it, never `parent` itself (even in a cycle) and never one twice, so Core can list what a
      // manager of `parent` covers from the manager's boards alone. Both read the same parent
      // links, to the same depth: a module whose two answers disagreed would list what it refuses.
      async within({ after, limit, parent, services }) {
        if (!parent.startsWith("example.board:")) {
          return { more: false, scopes: [] };
        }
        const found = await services.database.query({
          text: `WITH RECURSIVE below (id, depth) AS (
                   SELECT id, 1 FROM example_boards WHERE parent_id = $1
                   UNION ALL
                   SELECT board.id, below.depth + 1
                     FROM below JOIN example_boards board ON board.parent_id = below.id
                    WHERE below.depth < $2
                 )
                 SELECT DISTINCT id COLLATE "C" AS id FROM below
                  WHERE id <> $1 AND ($3::text IS NULL OR id COLLATE "C" > $3::text COLLATE "C")
                  ORDER BY 1 LIMIT $4`,
          values: [
            boardIdOf(parent),
            BOARD_CHAIN_MAX - 1,
            after === undefined ? null : boardIdOf(after),
            limit + 1,
          ],
        });
        const ids = (found.rows as unknown as readonly { readonly id: string }[]).map(
          (row) => row.id,
        );
        return { more: ids.length > limit, scopes: ids.slice(0, limit).map(boardScope) };
      },
      // Whether `child` lies within `parent`: `parent` is a board above it, at most 16 levels up.
      async contains({ child, parent, services }) {
        if (!parent.startsWith("example.board:")) {
          return false;
        }
        const chain = (await boardChains(services.database, [boardIdOf(child)])).get(
          boardIdOf(child),
        );
        return chain?.ancestry.slice(1).includes(boardIdOf(parent)) === true;
      },
    });
  },
});

interface BoardMember {
  readonly boardId: string;
  readonly accountId: EkklesiaUserId;
}

/** The path's board and Account, or undefined when either is not one this module stores. */
function memberOf(params: Readonly<Record<string, string | undefined>>): BoardMember | undefined {
  const boardId = params.boardId ?? "";
  const accountId = params.accountId;
  // A board id is this module's own, by its own rule. An Account identifier is Core's: validate it
  // with the contract's predicate and use it exactly as given, never trimmed or normalized
  // (ADR 0100). Compare Account identifiers with `===`.
  const plainBoard = boardId.length > 0 && boardId.length <= 128 && boardId.trim() === boardId;
  return plainBoard && isEkklesiaUserId(accountId) ? { accountId, boardId } : undefined;
}

/** A membership's grant is keyed by its row: removing that row revokes exactly that grant. */
function memberSourceRef(row: unknown): string {
  return `member:${String((row as { readonly id: unknown }).id)}`;
}

/**
 * Removes one membership and revokes its grant, in `tx`. Throws unless Core revoked it, so the
 * caller's transaction rolls the removal back: never commit a removal while its access stays.
 */
export async function removeMember(
  tx: ModuleDatabaseTransaction,
  grants: ModuleRelationshipGrants,
  member: BoardMember,
): Promise<boolean> {
  const deleted = await tx.query({
    text: "DELETE FROM example_board_members WHERE board_id = $1 AND account_id = $2 RETURNING id",
    values: [member.boardId, member.accountId],
  });
  const [row] = deleted.rows;
  if (row === undefined) return false;
  const result = await grants.revoke(tx, { sourceRef: memberSourceRef(row) });
  if (result.outcome !== "revoked") throw new MembershipNotChanged(result);
  return true;
}

/** Thrown inside the transaction so the membership change rolls back with it. */
class MembershipNotChanged extends Error {
  constructor(
    readonly result: Exclude<
      ModuleRelationshipGrantResult | ModuleRelationshipRevokeResult,
      { readonly outcome: "granted" | "revoked" }
    >,
  ) {
    super("The membership was not changed.");
    this.name = "MembershipNotChanged";
  }

  response(): Response {
    if (this.result.outcome === "unavailable") {
      return Response.json({ code: "TRY_AGAIN" }, { status: 503 });
    }
    if (this.result.reason === "account-not-found") {
      return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
    }
    // Not allowed now, for a reason an administrator can see and change: the permission is waiting
    // for review, or its relationship grants have not been accepted.
    return Response.json(
      { code: "MEMBER_ACCESS_REFUSED", reason: this.result.reason },
      { status: 409 },
    );
  }
}

function relationshipGrantsMissing(): Response {
  return Response.json({ code: "RELATIONSHIP_GRANTS_UNSUPPORTED" }, { status: 501 });
}

/** At most this many boards in a chain, the board itself included: Core checks at most 16 scopes. */
const BOARD_CHAIN_MAX = 16;

/** A board's id from its scope, `example.board:<id>`. */
function boardIdOf(scope: string): string {
  return scope.slice("example.board:".length);
}

/**
 * Each board's name and its chain upward (itself first, then each board above it), from this
 * module's own rows, in one statement. A board that does not exist is absent. A cycle or a deeper
 * nesting simply ends the chain at {@link BOARD_CHAIN_MAX}.
 */
async function boardChains(
  database: ModuleDatabaseExecutor,
  ids: readonly string[],
): Promise<Map<string, { readonly name: string; readonly ancestry: readonly string[] }>> {
  const result = await database.query({
    text: `WITH RECURSIVE chain (start_id, id, parent_id, depth) AS (
             SELECT id, id, parent_id, 1 FROM example_boards WHERE id = ANY($1::text[])
             UNION ALL
             SELECT chain.start_id, board.id, board.parent_id, chain.depth + 1
               FROM chain JOIN example_boards board ON board.id = chain.parent_id
              WHERE chain.depth < $2
           )
           SELECT chain.start_id, chain.id, chain.depth, start.name
             FROM chain JOIN example_boards start ON start.id = chain.start_id
            ORDER BY chain.start_id, chain.depth`,
    values: [ids, BOARD_CHAIN_MAX],
  });
  const chains = new Map<string, { name: string; ancestry: string[] }>();
  for (const row of result.rows as unknown as readonly {
    readonly start_id: string;
    readonly id: string;
    readonly name: string;
  }[]) {
    const chain = chains.get(row.start_id) ?? { ancestry: [], name: row.name };
    chain.ancestry.push(row.id);
    chains.set(row.start_id, chain);
  }
  return chains;
}

interface NoteRow {
  readonly id: string;
  readonly board_id: string;
  readonly body: string;
}

/** A note's scope: its board, as this module stores it. */
function boardScope(boardId: string): string {
  return `example.board:${boardId}`;
}

function noteResponse(note: NoteRow) {
  return { boardId: note.board_id, body: note.body, id: note.id };
}

/**
 * ADR 0085 §6.2's standard pattern, step 1 and step 4: an event already handled returns at once, and
 * a newly handled one is recorded by its `id` in the same transaction as the handler's effects, so
 * a redelivery after a crash, a retry, or a replay changes nothing twice.
 */
async function handleOnce(
  transaction: ModuleDatabaseExecutor,
  eventId: string,
  effects: () => Promise<void>,
): Promise<void> {
  const recorded = await transaction.query({
    text: "INSERT INTO example_handled_account_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING",
    values: [eventId],
  });
  if (recorded.rowCount === 0) {
    return;
  }
  await effects();
}

/**
 * Brings this module's Account links into line with Core (ADR 0075 §3): it walks only the references
 * this module already holds, in batches of at most 100, and removes those Core reports `absent`. It
 * never adds one: a new, expired, or re-baselined consumer never receives `created` for Accounts that
 * existed before it began, and there is no listing of every Account (ADR 0085 §6.6). A module that
 * must know every Account needs its own authorized listing contract.
 */
export const reconcileAccountLinks: AccountReconciler = async (scope, { accounts, database }) => {
  if (scope.kind === "account") {
    await removeAbsent(database, accounts, [scope.accountId]);
    return;
  }
  let after = "";
  for (;;) {
    const page = await database.query({
      text: "SELECT account_id FROM example_account_links WHERE account_id > $1 ORDER BY account_id LIMIT $2",
      values: [after, ACCOUNT_LOOKUP_MAX_IDENTIFIERS],
    });
    const ids = page.rows.map((row) => String((row as { account_id: unknown }).account_id));
    if (ids.length === 0) {
      return;
    }
    await removeAbsent(database, accounts, ids as EkklesiaUserId[]);
    after = ids.at(-1) as string;
  }
};

async function removeAbsent(
  database: ModuleDatabaseExecutor,
  accounts: ModuleAccountStatusLookup,
  ids: readonly EkklesiaUserId[],
): Promise<void> {
  const statuses: readonly AccountStatusResult[] = await accounts.status(ids);
  const absent = statuses.filter((result) => result.status === "absent").map((r) => r.accountId);
  if (absent.length > 0) {
    await database.query({
      text: "DELETE FROM example_account_links WHERE account_id = ANY($1)",
      values: [absent],
    });
  }
}
