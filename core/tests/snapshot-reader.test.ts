import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  assertSnapshotFeatureFloor,
  BEGINNING_OF_HISTORY,
  checkSnapshotFeatureFloor,
  claimSnapshotReader,
  defineSnapshotCursor,
  defineSnapshotSource,
  isVisibleInSnapshot,
  parsePgSnapshot,
  SNAPSHOT_READER_LOCK_NAMESPACES,
  SNAPSHOT_READER_POSTGRES_FLOOR,
  SnapshotReaderError,
  type SnapshotSession,
} from "../src/events/index.js";
import * as coreRoot from "../src/index.js";

const source = {
  table: { schema: "public", name: "fixture_log" },
  xidColumn: "xid",
  keyColumns: [
    { name: "stream", type: "text" as const },
    { name: "stream_version", type: "bigint" as const },
  ],
  columns: ["payload"],
};

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof SnapshotReaderError ? error.code : "not a SnapshotReaderError";
  }
  return undefined;
}

describe("pg_snapshot values", () => {
  it("parses PostgreSQL's text form and refuses anything else", () => {
    expect(parsePgSnapshot("10:20:12,15")).toEqual({ xmin: 10n, xmax: 20n, xip: [12n, 15n] });
    expect(parsePgSnapshot(BEGINNING_OF_HISTORY)).toEqual({ xmin: 1n, xmax: 1n, xip: [] });
    for (const value of [
      "",
      "0:0:",
      "20:10:",
      "10:20:15,12",
      "10:20:25",
      "10:20:5",
      "10:20",
      "1:1:'; DROP TABLE x; --",
      " 1:1:",
      42,
      null,
    ]) {
      expect(code(() => parsePgSnapshot(value))).toBe("SNAPSHOT_READER_DEFINITION_INVALID");
    }
  });

  it("decides visibility as pg_visible_in_snapshot does", () => {
    const snapshot = parsePgSnapshot("10:20:12,15") && ("10:20:12,15" as never);
    expect(isVisibleInSnapshot(9n, snapshot)).toBe(true);
    expect(isVisibleInSnapshot(12n, snapshot)).toBe(false);
    expect(isVisibleInSnapshot(13n, snapshot)).toBe(true);
    expect(isVisibleInSnapshot(20n, snapshot)).toBe(false);
    // The frozen transaction id the re-baseline writes is not yet dealt with at the beginning.
    expect(isVisibleInSnapshot(2n, BEGINNING_OF_HISTORY)).toBe(false);
  });
});

describe("definitions carry only Core's own identifiers", () => {
  it("accepts the event log's and the audit sealer's shapes", () => {
    expect(defineSnapshotSource(source).keyColumns).toHaveLength(2);
    expect(
      defineSnapshotSource({ ...source, keyColumns: [{ name: "position", type: "bigint" }] })
        .keyColumns,
    ).toHaveLength(1);
    expect(
      defineSnapshotCursor({
        table: { schema: "public", name: "consumer" },
        identityColumns: ["module_id", "subscription_id"],
      }).identityColumns,
    ).toEqual(["module_id", "subscription_id"]);
  });

  it("refuses anything that could carry SQL, or an unusable shape", () => {
    const invalid = [
      { ...source, table: { schema: "public", name: 'log"; DROP TABLE x; --' } },
      { ...source, table: { schema: "Public", name: "log" } },
      { ...source, xidColumn: "xid; --" },
      { ...source, keyColumns: [] },
      { ...source, keyColumns: [{ name: "stream", type: "uuid" }] },
      { ...source, keyColumns: [{ name: "xid", type: "bigint" }] },
      { ...source, columns: ["payload", "payload"] },
      { ...source, columns: ["a b"] },
    ];
    for (const definition of invalid) {
      expect(code(() => defineSnapshotSource(definition as never))).toBe(
        "SNAPSHOT_READER_DEFINITION_INVALID",
      );
    }
    for (const identityColumns of [[], ["generation"], ["done_snapshot"], ["a", "a"], ["A"]]) {
      expect(
        code(() =>
          defineSnapshotCursor({ table: { schema: "public", name: "c" }, identityColumns }),
        ),
      ).toBe("SNAPSHOT_READER_DEFINITION_INVALID");
    }
  });

  it("refuses an invalid claim before opening any connection", async () => {
    const cursor = defineSnapshotCursor({
      table: { schema: "public", name: "c" },
      identityColumns: ["reader"],
    });
    let opened = 0;
    const connect = async () => {
      opened += 1;
      throw new Error("never");
    };
    for (const options of [
      { kind: "event-consumer", key: 2 ** 31, identity: ["a"] },
      { kind: "event-consumer", key: 1.5, identity: ["a"] },
      { kind: "anything", key: 1, identity: ["a"] },
      { kind: "audit-sealer", key: 1, identity: [] },
      { kind: "audit-sealer", key: 1, identity: [""] },
    ]) {
      await expect(
        claimSnapshotReader({ ...options, connect, cursor } as unknown as Parameters<
          typeof claimSnapshotReader
        >[0]),
      ).rejects.toMatchObject({ code: "SNAPSHOT_READER_DEFINITION_INVALID" });
    }
    expect(opened).toBe(0);
  });

  it("keeps its lock namespaces apart from every other Core advisory lock", async () => {
    const sources = await Promise.all(
      [
        "../src/migrations/postgres-database.ts",
        "../src/authorization/bootstrap.ts",
        "../src/authorization/initial-owner.ts",
      ].map((file) => readFile(new URL(file, import.meta.url), "utf8")),
    );
    const others = sources.flatMap((text) =>
      [...text.matchAll(/(?:Namespace|Key) = ([0-9_]+);/gu)].map((match) =>
        Number((match[1] as string).replaceAll("_", "")),
      ),
    );
    expect(others.length).toBeGreaterThanOrEqual(6);
    for (const namespace of Object.values(SNAPSHOT_READER_LOCK_NAMESPACES)) {
      expect(others).not.toContain(namespace);
    }
    expect(new Set(Object.values(SNAPSHOT_READER_LOCK_NAMESPACES)).size).toBe(2);
  });
});

describe("the PostgreSQL feature floor (ADR 0075 §3), at its seam", () => {
  it("refuses a server below 13 with a sanitized error, and accepts 13 and later", async () => {
    for (const version of [90_624, 120_022, 129_999, "120022", "", "18.4", -1, undefined]) {
      const error = (() => {
        try {
          assertSnapshotFeatureFloor(version);
        } catch (caught) {
          return caught as SnapshotReaderError;
        }
        return undefined;
      })();
      expect(error?.code).toBe("SNAPSHOT_READER_POSTGRES_UNSUPPORTED");
      expect(error?.message).toBe(
        "This PostgreSQL server is older than 13, which the snapshot reader requires.",
      );
      expect(error?.stack).toBe(`SnapshotReaderError: ${error?.message}`);
    }
    expect(assertSnapshotFeatureFloor(SNAPSHOT_READER_POSTGRES_FLOOR)).toBe(130_000);
    expect(assertSnapshotFeatureFloor("180004")).toBe(180_004);
    const reporting = (version: string): SnapshotSession => ({
      query: async () => ({ rows: [{ version }] as never[], rowCount: 1 }),
    });
    await expect(checkSnapshotFeatureFloor(reporting("120022"))).rejects.toMatchObject({
      code: "SNAPSHOT_READER_POSTGRES_UNSUPPORTED",
    });
    await expect(checkSnapshotFeatureFloor(reporting("180004"))).resolves.toBe(180_004);
    const failing: SnapshotSession = {
      query: async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.1:5432 password=secret");
      },
    };
    const failure = await checkSnapshotFeatureFloor(failing).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "SNAPSHOT_READER_QUERY_FAILED" });
    expect(JSON.stringify(failure)).not.toMatch(/ECONNREFUSED|secret|10\.0\.0\.1/u);
  });
});

describe("the reader stays Core-internal", () => {
  it("is not exported from @ekklesia/core's root or any package subpath", async () => {
    const exported = Object.keys(coreRoot);
    for (const name of [
      "claimSnapshotReader",
      "beginWindow",
      "readWindowBatch",
      "withSnapshotTransaction",
      "SnapshotReaderError",
    ]) {
      expect(exported).not.toContain(name);
    }
    // The dispatcher's delivery transitions and cursor stay internal too (ADR 0085 §1): the module
    // runtime's facade exports only the dispatcher's start and the status lookup.
    const modules = Object.keys(await import("../src/modules/index.js"));
    for (const name of [
      "claimSnapshotReader",
      "eventDelivery",
      "EVENT_CONSUMER_CURSOR",
      "EVENT_LOG_SOURCE",
      "rebaselineEventLog",
      "skipParkedEvent",
    ]) {
      expect(exported).not.toContain(name);
      expect(modules).not.toContain(name);
    }
    const manifest = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { exports: Record<string, unknown> };
    expect(Object.keys(manifest.exports).filter((key) => key.includes("events"))).toEqual([]);
  });
});
