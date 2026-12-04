import { createModuleTable } from "@ekklesia/module-database/drizzle";
import { index, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const moduleTable = createModuleTable("example");

export const records = moduleTable("records", {
  id: uuid("id").primaryKey(),
  value: text("value").notNull(),
});

/**
 * The account events worked example (ADR 0075 §3, ADR 0085 §6): the Accounts this module holds a
 * reference to. Only the identifier, never a name or an address: a module resolves a name when it
 * renders a response, for the person looking (ADR 0075 §2).
 */
export const accountLinks = moduleTable("account_links", {
  accountId: text("account_id").primaryKey(),
  linkedAt: timestamp("linked_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Every account event this module has handled, by its `id`: delivery is at least once, so a handler
 * records the id in the same transaction as its effects and returns early when it is already there.
 */
export const handledAccountEvents = moduleTable("handled_account_events", {
  eventId: uuid("event_id").primaryKey(),
  handledAt: timestamp("handled_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * The scoped-authorization worked example (ADR 0076 §7, ADR 0094): notes kept on boards. A board is
 * this module's scope type, `example.board`, so an administrator can let someone read the notes of
 * one board (`example.board:<board_id>`) without the others. The scope of each note is read from
 * this row, the module's own record, never from a request.
 */
export const boardNotes = moduleTable(
  "board_notes",
  {
    id: uuid("id").primaryKey(),
    boardId: text("board_id").notNull(),
    body: text("body").notNull(),
  },
  (table) => [index("example_board_notes_board_id_idx").on(table.boardId)],
);

/**
 * The scope directory worked example (ADR 0095 §8): boards may sit within other boards, so someone
 * who may read the notes of a board may also be made a manager of what lies within it. A board's
 * name is its label; its parent is this module's own data, which Core never stores. No foreign key:
 * a missing parent simply ends the walk up.
 */
export const boards = moduleTable(
  "boards",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    parentId: text("parent_id"),
  },
  (table) => [index("example_boards_parent_id_idx").on(table.parentId)],
);

/**
 * The relationship-grant worked example (ADR 0076 §4, ADR 0096): a board's members. Being a member
 * is this module's relationship, and Core's grant of `example.notes.read` at the board is the access
 * it implies, written in the same transaction, so the two commit together or not at all. The row's
 * id is the grant's source reference, so removing the member revokes exactly that grant.
 */
export const boardMembers = moduleTable(
  "board_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    boardId: text("board_id").notNull(),
    accountId: text("account_id").notNull(),
  },
  (table) => [
    uniqueIndex("example_board_members_board_account_idx").on(table.boardId, table.accountId),
    index("example_board_members_account_id_idx").on(table.accountId),
  ],
);
