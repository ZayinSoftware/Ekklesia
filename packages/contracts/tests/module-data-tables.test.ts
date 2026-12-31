import { describe, expect, it } from "vitest";
import {
  checkModuleData,
  type ModuleDataMap,
  moduleDataMap,
  readMigratedTables,
} from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: each test breaks a map or a snapshot in one place.
type Draft = any;

const column = (name: string, type = "text", primaryKey = false) => ({
  name,
  type,
  primaryKey,
  notNull: true,
});
const table = (name: string, columns: ReturnType<typeof column>[], more: object = {}) => ({
  [`public.${name}`]: {
    name,
    schema: "",
    columns: Object.fromEntries(columns.map((one) => [one.name, one])),
    indexes: {},
    foreignKeys: {},
    compositePrimaryKeys: {},
    uniqueConstraints: {},
    ...more,
  },
});

/** What drizzle-kit writes beside a migration, for the map below. */
const snapshot = (): Draft => ({
  id: "10000000-0000-4000-8000-000000000001",
  prevId: "00000000-0000-0000-0000-000000000000",
  version: "7",
  dialect: "postgresql",
  tables: {
    ...table("people_person", [
      column("id", "uuid", true),
      column("language"),
      column("phone"),
      column("phone_token"),
      column("created_at", "timestamp with time zone"),
    ]),
    ...table("people_address", [
      column("id", "uuid", true),
      column("person_id", "uuid"),
      column("street"),
    ]),
    ...table("people_setting", [column("key", "text", true)]),
  },
});

const map = (): Draft => ({
  kinds: [{ id: "contact-details" }],
  recordClasses: [
    {
      tables: [
        {
          table: "people_person",
          recordIdColumn: "id",
          about: [{ column: "id" }],
          columns: [{ column: "language" }],
          files: [],
        },
        {
          table: "people_address",
          recordIdColumn: "id",
          partOf: { table: "people_person", column: "person_id" },
          columns: [],
          files: [],
        },
      ],
    },
  ],
  aboutNobody: ["people_setting"],
  fields: [
    { storedIn: [{ table: "people_person", column: "phone", tokenColumn: "phone_token" }] },
    { storedIn: [{ table: "people_address", column: "street" }] },
  ],
});

function migrated(change: (draft: Draft) => void = () => undefined): Draft {
  const draft = snapshot();
  change(draft);
  return draft;
}

function mapped(change: (draft: Draft) => void = () => undefined): ModuleDataMap {
  const draft = map();
  change(draft);
  return draft;
}

/** Of a version by itself. */
const checkTables = (declared: ModuleDataMap, newest: Draft) =>
  checkModuleData({ declared }, () => newest) ?? [];
/** Of a version whose own map is right, as the update of another. */
const checkUpdate = (replaced: ModuleDataMap, declared: ModuleDataMap, newest: Draft) =>
  (checkModuleData({ declared, replaced }, () => newest) ?? []).filter(
    ({ code }) => code === "MODULE_DATA_MAP_LEAVES_OUT",
  );

const found = (issues: readonly { code: string; table: string }[]) =>
  issues.map(({ code, table }) => `${code} ${table}`);

describe("the tables a module's migrations make", () => {
  it("are read with their columns' types and what names one row each", () => {
    const newest = migrated((draft) => {
      const person = draft.tables["public.people_person"];
      const index = (columns: string[], more: object = {}) => ({
        columns: columns.map((expression) => ({ expression, isExpression: false })),
        isUnique: true,
        ...more,
      });
      person.uniqueConstraints = {
        phone: { columns: ["phone"] },
        two: { columns: ["phone_token", "created_at"] },
      };
      person.indexes = {
        whole: index(["language"]),
        part: index(["phone_token"], { where: "phone_token is not null" }),
        pair: index(["created_at", "phone_token"]),
        written: {
          columns: [{ expression: "lower(phone_token)", isExpression: true }],
          isUnique: true,
        },
        ordinary: index(["created_at"], { isUnique: false }),
      };
    });
    const tables = readMigratedTables(newest) ?? new Map();
    expect([...tables.keys()]).toEqual(["people_person", "people_address", "people_setting"]);
    expect(tables.get("people_address")?.columns.get("person_id")).toBe("uuid");
    expect([...(tables.get("people_person")?.identifying ?? [])]).toEqual([
      "id",
      "language",
      "phone",
    ]);
  });

  it.each([
    null,
    "text",
    {},
    { tables: { a: {} } },
    { tables: [] },
  ])("are unknown where the snapshot is %j", (input) => {
    expect(readMigratedTables(input)).toBeUndefined();
  });
});

describe("a module with kinds accounts for every table it has (ADR 0156 §3)", () => {
  it("passes when each is on the map or about nobody", () => {
    expect(checkTables(mapped(), migrated())).toEqual([]);
  });

  it("refuses a table that is in neither list, and says where it belongs", () => {
    const issues = checkTables(
      mapped(),
      migrated((draft) => Object.assign(draft.tables, table("people_note", [column("body")]))),
    );
    expect(found(issues)).toEqual(["MODULE_DATA_TABLE_UNACCOUNTED people_note"]);
    expect(issues[0]?.message).toContain("data.aboutNobody");
  });

  it("doesn't even read the migrations of a module that knows nothing about people", () => {
    const silent = moduleDataMap({ manifestVersion: 11 });
    const read = () => {
      throw new Error("Not to be read.");
    };
    expect(checkModuleData({ declared: silent, replaced: moduleDataMap(undefined) }, read)).toEqual(
      [],
    );
  });

  it("can't say anything about migrations it can't read, and takes null for having none", () => {
    expect(checkModuleData({ declared: mapped() }, () => undefined)).toBeUndefined();
    expect(checkModuleData({ declared: mapped() }, () => ({}))).toBeUndefined();
    expect(found(checkModuleData({ declared: mapped() }, () => null) ?? [])).toEqual([
      "MODULE_DATA_TABLE_MISSING people_person",
      "MODULE_DATA_TABLE_MISSING people_address",
      "MODULE_DATA_TABLE_MISSING people_setting",
    ]);
  });

  it("asks nothing of a module that names no kind", () => {
    expect(
      checkTables(
        mapped((draft) => {
          draft.kinds = [];
          draft.recordClasses = [];
          draft.fields = [];
        }),
        migrated(),
      ),
    ).toEqual([]);
  });

  it("refuses a table that no migration makes, on the map or about nobody", () => {
    expect(
      found(
        checkTables(
          mapped((draft) => draft.aboutNobody.push("people_gone")),
          migrated((draft) => delete draft.tables["public.people_address"]),
        ),
      ),
    ).toEqual([
      "MODULE_DATA_TABLE_MISSING people_address",
      "MODULE_DATA_TABLE_MISSING people_gone",
    ]);
  });

  it.each([
    ["people_person", "id"],
    ["people_person", "language"],
    ["people_person", "phone"],
    ["people_person", "phone_token"],
    ["people_address", "person_id"],
  ])("refuses the column %s.%s when no migration makes it", (name, missing) => {
    const issues = checkTables(
      mapped(),
      migrated((draft) => delete draft.tables[`public.${name}`].columns[missing]),
    );
    expect(found(issues)).toEqual([`MODULE_DATA_COLUMN_MISSING ${name}`]);
    expect(issues[0]?.message).toContain(`${name}.${missing}`);
  });

  it.each(["phone", "phone_token"])("wants text for the encrypted column %s", (name) => {
    expect(
      found(
        checkTables(
          mapped(),
          migrated((draft) => {
            draft.tables["public.people_person"].columns[name].type = "varchar(40)";
          }),
        ),
      ),
    ).toEqual(["MODULE_DATA_COLUMN_NOT_TEXT people_person"]);
  });

  it("wants a record's own id to name one record", () => {
    expect(
      found(
        checkTables(
          mapped(),
          migrated((draft) => {
            draft.tables["public.people_address"].columns.id.primaryKey = false;
          }),
        ),
      ),
    ).toEqual(["MODULE_DATA_RECORD_ID_NOT_UNIQUE people_address"]);
  });

  it.each([
    ["a constraint", { uniqueConstraints: { one: { columns: ["id"] } } }],
    [
      "an index",
      {
        indexes: {
          one: { columns: [{ expression: "id", isExpression: false }], isUnique: true },
        },
      },
    ],
  ])("refuses an id that is unique by %s and can be empty, in any number of rows", (_how, unique) => {
    const checked = (notNull: boolean) =>
      found(
        checkTables(
          mapped(),
          migrated((draft) => {
            const address = draft.tables["public.people_address"];
            Object.assign(address, unique);
            Object.assign(address.columns.id, { notNull, primaryKey: false });
          }),
        ),
      );
    expect(checked(false)).toEqual(["MODULE_DATA_RECORD_ID_NOT_UNIQUE people_address"]);
    expect(checked(true)).toEqual([]);
  });
});

describe("an update leaves nothing out of the map that is still there (ADR 0156 §3)", () => {
  it("passes when the map grows, or when what left it left the database too", () => {
    const smaller = mapped((draft) => {
      draft.recordClasses[0].tables.pop();
      draft.fields.pop();
    });
    expect(checkUpdate(smaller, mapped(), migrated())).toEqual([]);
    expect(
      checkUpdate(
        mapped(),
        smaller,
        migrated((draft) => delete draft.tables["public.people_address"]),
      ),
    ).toEqual([]);
    expect(
      checkUpdate(
        mapped(),
        mapped((draft) => draft.fields.shift()),
        migrated((draft) => {
          delete draft.tables["public.people_person"].columns.phone;
          delete draft.tables["public.people_person"].columns.phone_token;
        }),
      ),
    ).toEqual([]);
  });

  it("refuses a table that is still there, also when it is now said to be about nobody", () => {
    const without = (draft: Draft) => {
      draft.recordClasses[0].tables.pop();
      draft.fields.pop();
    };
    const left = ["MODULE_DATA_MAP_LEAVES_OUT people_address"];
    expect(found(checkUpdate(mapped(), mapped(without), migrated()))).toEqual(left);
    const declared = mapped((draft) => {
      without(draft);
      draft.aboutNobody.push("people_address");
    });
    expect(checkTables(declared, migrated())).toEqual([]);
    expect(found(checkUpdate(mapped(), declared, migrated()))).toEqual(left);
  });

  it("refuses to drop every kind while the tables stay", () => {
    const silent = mapped((draft) => {
      draft.kinds = [];
      draft.recordClasses = [];
      draft.fields = [];
      draft.aboutNobody = [];
    });
    expect(found(checkUpdate(mapped(), silent, migrated()))).toEqual([
      "MODULE_DATA_MAP_LEAVES_OUT people_person",
      "MODULE_DATA_MAP_LEAVES_OUT people_address",
    ]);
  });

  it("refuses a column that is still there, a readable one as well as a field's", () => {
    const issues = checkUpdate(
      mapped(),
      mapped((draft) => {
        draft.recordClasses[0].tables[0].columns = [];
        draft.fields.shift();
      }),
      migrated(),
    );
    expect(issues.map(({ message }) => /people_person\.\w+/u.exec(message)?.[0])).toEqual([
      "people_person.language",
      "people_person.phone",
      "people_person.phone_token",
    ]);
  });
});
