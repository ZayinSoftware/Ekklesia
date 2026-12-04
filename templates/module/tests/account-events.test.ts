import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import type {
  AccountEvent,
  AccountEventHandler,
  AccountEventType,
  AccountReconciler,
  AccountStatus,
  EkklesiaUserId,
  ModuleAccountStatusLookup,
  ModuleRegistrationContext,
} from "@ekklesia/module-sdk";
import { describe, expect, it } from "vitest";
import moduleRuntime from "../src/server/index.js";

/**
 * The template's account events worked example (ADR 0075 §3; ADR 0085 §6), without a database: the
 * handlers follow the standard pattern (return if the event is already recorded, look the Account up,
 * act on its status, record the event), and the reconciler only ever removes references Core reports
 * `absent`. Delivery through Core's dispatcher, against PostgreSQL, is
 * `core/tests/event-template.integration.ts`.
 */

interface Captured {
  readonly handlers: Map<AccountEventType, AccountEventHandler<AccountEventType>>;
  reconciler: AccountReconciler | undefined;
}

async function register(): Promise<Captured> {
  const captured: Captured = { handlers: new Map(), reconciler: undefined };
  await moduleRuntime.register?.({
    accounts: {
      handle: (type: AccountEventType, handler: unknown) => {
        captured.handlers.set(type, handler as AccountEventHandler<AccountEventType>);
      },
      reconcile: (reconciler: AccountReconciler) => {
        captured.reconciler = reconciler;
      },
    },
    capabilities: { provide: () => undefined, resolve: () => undefined },
    config: { getBoolean: () => undefined, getNumber: () => undefined, getString: () => undefined },
    http: { route: () => undefined },
    moduleId: "example",
    realtime: { channel: () => undefined },
  } as unknown as ModuleRegistrationContext<ModuleDatabaseExecutor>);
  return captured;
}

/** A fake transaction over two in-memory tables: the handled events and the Account links. */
function store(links: string[] = []) {
  const handled = new Set<string>();
  const linked = new Set(links);
  const statements: string[] = [];
  const executor = {
    abiVersion: 1,
    async query(request: { text: string; values?: readonly unknown[] }) {
      statements.push(request.text);
      const values = request.values ?? [];
      if (request.text.startsWith("INSERT INTO example_handled_account_events")) {
        const fresh = !handled.has(values[0] as string);
        handled.add(values[0] as string);
        return { command: "INSERT", fields: [], rowCount: fresh ? 1 : 0, rows: [] };
      }
      if (request.text.startsWith("INSERT INTO example_account_links")) {
        linked.add(values[0] as string);
      } else if (
        request.text.startsWith("DELETE FROM example_account_links WHERE account_id = $1")
      ) {
        linked.delete(values[0] as string);
      } else if (
        request.text.startsWith("DELETE FROM example_account_links WHERE account_id = ANY")
      ) {
        for (const id of values[0] as string[]) {
          linked.delete(id);
        }
      } else if (request.text.startsWith("SELECT account_id FROM example_account_links")) {
        const after = values[0] as string;
        const rows = [...linked]
          .sort()
          .filter((id) => id > after)
          .slice(0, Number(values[1]))
          .map((id) => ({ account_id: id }));
        return { command: "SELECT", fields: [], rowCount: rows.length, rows };
      }
      return { command: "OK", fields: [], rowCount: 1, rows: [] };
    },
    transaction: async () => {
      throw new Error("The handlers run in the delivery's transaction.");
    },
  } as unknown as ModuleDatabaseExecutor;
  return { executor, linked, statements };
}

function lookup(statuses: Record<string, AccountStatus>): ModuleAccountStatusLookup {
  return {
    status: async (ids) =>
      ids.map((accountId) => ({ accountId, status: statuses[accountId] ?? "absent" })),
  };
}

function event(type: AccountEventType, accountId: string, id: string): AccountEvent {
  return {
    id,
    occurredAt: "2031-01-01T00:00:00.000Z",
    payload: { accountId: accountId as EkklesiaUserId },
    stream: `account:${accountId}`,
    streamVersion: 1,
    type,
    version: 1,
  } as AccountEvent;
}

describe("the template's account events worked example", () => {
  it("binds a handler for each declared type and a reconciler", async () => {
    const captured = await register();
    expect([...captured.handlers.keys()].sort()).toEqual([
      "core.account.created",
      "core.account.deleted",
    ]);
    expect(captured.reconciler).toBeTypeOf("function");
  });

  it("removes nothing on deleted until Core reports the Account absent", async () => {
    const { handlers } = await register();
    const deleted = handlers.get("core.account.deleted");
    const live = store(["ada"]);
    // A stale or forged `deleted` for an Account that is active removes nothing.
    await deleted?.(event("core.account.deleted", "ada", "e1"), live.executor, {
      accounts: lookup({ ada: "active" }),
    });
    expect([...live.linked]).toEqual(["ada"]);
    // Once it is absent, which is final, the link goes.
    await deleted?.(event("core.account.deleted", "ada", "e2"), live.executor, {
      accounts: lookup({}),
    });
    expect([...live.linked]).toEqual([]);
  });

  it("acts once when the same event is delivered twice", async () => {
    const { handlers } = await register();
    const created = handlers.get("core.account.created");
    const state = store();
    const once = event("core.account.created", "grace", "same-id");
    await created?.(once, state.executor, { accounts: lookup({ grace: "active" }) });
    state.linked.delete("grace");
    await created?.(once, state.executor, { accounts: lookup({ grace: "active" }) });
    // The second delivery saw the recorded id and changed nothing.
    expect([...state.linked]).toEqual([]);
  });

  it("does no harm when delivered after a reconciliation that saw a newer state", async () => {
    const { handlers } = await register();
    const created = handlers.get("core.account.created");
    const state = store();
    // The Account was created and deleted; reconciliation already saw it absent. Its old `created`
    // arrives afterwards: the status says absent, so nothing is linked.
    await created?.(event("core.account.created", "gone", "late"), state.executor, {
      accounts: lookup({}),
    });
    expect([...state.linked]).toEqual([]);
  });

  it("reconciles only the references it holds, removing those absent, in batches of at most 100", async () => {
    const { reconciler } = await register();
    const held = Array.from({ length: 150 }, (_, index) => `a-${String(index).padStart(3, "0")}`);
    const state = store(held);
    const asked: number[] = [];
    const accounts: ModuleAccountStatusLookup = {
      status: async (ids) => {
        asked.push(ids.length);
        return ids.map((accountId) => ({
          accountId,
          status: Number(accountId.slice(2)) % 2 === 0 ? "active" : "absent",
        }));
      },
    };
    await reconciler?.({ kind: "all" }, { accounts, database: state.executor });
    expect(asked).toEqual([100, 50]);
    expect(state.linked.size).toBe(75);
    await reconciler?.(
      { kind: "account", accountId: "a-000" as EkklesiaUserId },
      { accounts: lookup({}), database: state.executor },
    );
    expect(state.linked.has("a-000")).toBe(false);
  });
});
