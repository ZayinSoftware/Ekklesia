import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  anchorsLines,
  keysLines,
  BackupRunsError,
  describeLines,
  filesLines,
  judgeLines,
  judgeManifest,
  keyListLines,
  newestLines,
  readListing,
  snapshotLines,
} from "../deploy/scripts/backup-runs.mjs";
import { INSTALLATION, Installation, removeScratch } from "./backup-test-support.js";

/**
 * backup-runs.mjs, which decides for the attended prune, the weekly restore check and the restore's
 * plan which runs are complete (ADR 0102 §11, §15): the listing and each manifest decoded and checked
 * whole, never matched as text. The prune's own use of it is in installer-backup-prune.test.ts, the
 * check's in installer-backup-check.test.ts, the restore's in installer-restore.test.ts; here, its
 * input and output, and that it accepts exactly what the backup's own backup_manifest writes.
 */

afterAll(removeScratch);

const HEX = (character: string) => character.repeat(64);
const RUN = "20261207T083000Z-0a1b2c3d";
const OTHER_RUN = "20261206T083000Z-0a1b2c3d";
const PARTS = { database: [HEX("1")], files: [HEX("2")], manifest: [HEX("3")] };

function snapshot(id: string, tags?: string[], hostname = "church-server") {
  return {
    time: "2026-12-07T02:30:05.123456789-06:00",
    tree: HEX("8"),
    paths: ["/staging"],
    hostname,
    username: "root",
    ...(tags === undefined ? {} : { tags }),
    program_version: "restic 0.20.0",
    id,
    short_id: id.slice(0, 8),
  };
}

const tags = (run: string, part: string, kind = "online") => [
  `ekklesia-run=${run}`,
  `ekklesia-kind=${kind}`,
  `ekklesia-part=${part}`,
];

const LISTING = [
  snapshot(HEX("1"), tags(RUN, "database")),
  snapshot(HEX("2"), tags(RUN, "files")),
  snapshot(HEX("3"), tags(RUN, "manifest")),
  snapshot(HEX("4"), tags(OTHER_RUN, "database")),
  snapshot(HEX("5"), ["holiday-photos"]),
  snapshot(HEX("6")),
];

const encode = (text: string) => Buffer.from(text, "utf8").toString("base64");
const input = (listing: unknown, manifests: Record<string, string> = {}) =>
  [
    `listing ${encode(JSON.stringify(listing))}`,
    ...Object.entries(manifests).map(([run, bytes]) => `manifest ${run} ${encode(bytes)}`),
  ].join("\n");

/** What backup_manifest writes, from the installer itself, for the composition and kind given. */
async function written(composition: string, settings: string): Promise<string> {
  const installation = await Installation.create();
  await writeFile(path.join(installation.work, "etc", "composition"), composition);
  const result = await installation.run(
    `${settings}; backup_manifest ${RUN} 2026-12-07T08:30:00Z ${HEX("1")} 12 ${HEX("2")} 3 none >"$WORK/manifest.json"`,
  );
  expect(result.code, result.output).toBe(0);
  return (await installation.read("manifest.json")) ?? "";
}

/** A backup made before #143 tagged its run and part alone; its manifest said `online`. */
const legacyTags = (run: string, part: string) => [`ekklesia-run=${run}`, `ekklesia-part=${part}`];

/** A whole online manifest of RUN naming these snapshots, as backup_manifest writes it. */
const onlineManifest = (run = RUN, database = HEX("1"), files = HEX("2"), kind = "online") =>
  `${JSON.stringify({
    format: 1,
    run,
    kind,
    installation: INSTALLATION,
    instance: "main",
    ...(kind === "online" ? {} : { auditCheckpoints: null }),
    composition: { kind: "development", version: "", revision: HEX("a").slice(0, 40) },
    startedAt: "2026-12-07T08:30:00Z",
    completedAt: "2026-12-07T08:31:00Z",
    parts: [
      {
        part: "database",
        snapshot: database,
        holds: ["database.dump"],
        checks: [{ check: "pg_restore --list", entries: 12 }],
      },
      {
        part: "files",
        snapshot: files,
        holds: ["objects", "configuration", "modules"],
        checks: [{ check: "files staged and backed up", files: 3 }],
        mail: "none",
      },
    ],
  })}\n`;

describe("backup-runs.mjs", () => {
  it("lists each snapshot's run, kind and part, and asks for each whole run's one manifest, newest first", () => {
    expect(snapshotLines(input(LISTING), "church-server")).toEqual([
      `${HEX("1")} ${RUN} online database`,
      `${HEX("2")} ${RUN} online files`,
      `${HEX("3")} ${RUN} online manifest`,
      `${HEX("4")} ${OTHER_RUN} online database`,
      `${HEX("5")} - - -`,
      `${HEX("6")} - - -`,
      `read ${RUN} ${HEX("3")}`,
    ]);
    expect(readListing("[]", "church-server")).toEqual([]);
  });

  it("refuses a listing that is not one JSON array of this computer's whole snapshots", () => {
    const refused = [
      "",
      "[",
      "{}",
      JSON.stringify([...LISTING, LISTING[0]]),
      JSON.stringify([snapshot(HEX("1").slice(1))]),
      JSON.stringify([{ ...snapshot(HEX("1")), short_id: "deadbeef" }]),
      JSON.stringify([{ ...snapshot(HEX("1")), time: "yesterday" }]),
      JSON.stringify([{ ...snapshot(HEX("1")), tree: undefined }]),
      JSON.stringify([{ ...snapshot(HEX("1")), paths: [] }]),
      JSON.stringify([snapshot(HEX("1"), undefined, "office")]),
      JSON.stringify([{ ...snapshot(HEX("1")), tags: "ekklesia-run" }]),
      JSON.stringify([snapshot(HEX("1"), [...tags(RUN, "database"), `ekklesia-run=${OTHER_RUN}`])]),
      JSON.stringify([snapshot(HEX("1"), tags(RUN, "database").slice(0, 2))]),
      JSON.stringify([snapshot(HEX("1"), tags(RUN, "staging"))]),
      JSON.stringify([snapshot(HEX("1"), tags(RUN, "database", "weekly"))]),
      JSON.stringify([snapshot(HEX("1"), tags("20261207-0a1b2c3d", "database"))]),
      JSON.stringify(["snapshot"]),
    ];
    for (const listing of refused) {
      expect(() => readListing(listing, "church-server"), listing).toThrow(BackupRunsError);
    }
  });

  it("reads a run tagged before #143 (its run and part, no kind) as an online run, beside today's", () => {
    const listing = [
      ...LISTING.slice(0, 3),
      snapshot(HEX("a"), legacyTags(OTHER_RUN, "database")),
      snapshot(HEX("b"), legacyTags(OTHER_RUN, "files")),
      snapshot(HEX("c"), legacyTags(OTHER_RUN, "manifest")),
    ];
    expect(snapshotLines(input(listing), "church-server")).toEqual([
      `${HEX("1")} ${RUN} online database`,
      `${HEX("2")} ${RUN} online files`,
      `${HEX("3")} ${RUN} online manifest`,
      `${HEX("a")} ${OTHER_RUN} - database`,
      `${HEX("b")} ${OTHER_RUN} - files`,
      `${HEX("c")} ${OTHER_RUN} - manifest`,
      `read ${RUN} ${HEX("3")}`,
      `read ${OTHER_RUN} ${HEX("c")}`,
    ]);
    const judged = (other: string) =>
      judgeLines(input(listing, { [RUN]: onlineManifest(), [OTHER_RUN]: other }), "church-server");
    expect(judged(onlineManifest(OTHER_RUN, HEX("a"), HEX("b")))).toEqual([
      `complete ${RUN} online`,
      `complete ${OTHER_RUN} online`,
    ]);
    // Only its own validated online manifest, naming its own snapshots, makes it complete.
    expect(judged(onlineManifest(OTHER_RUN, HEX("a"), HEX("b"), "quiesced"))).toContain(
      `incomplete ${OTHER_RUN} its tags are an online backup's, and its manifest is not`,
    );
    expect(judged(onlineManifest(OTHER_RUN, HEX("1"), HEX("b")))).toContain(
      `incomplete ${OTHER_RUN} its manifest does not name this run's own snapshots`,
    );
    expect(judged("{}\n")).toContain(`incomplete ${OTHER_RUN} its manifest is damaged`);
    // Only that shape: a run tag alone, or a kind and a part with no run, is not a backup's.
    for (const tags of [
      [`ekklesia-run=${RUN}`],
      ["ekklesia-kind=online", "ekklesia-part=database"],
      [`ekklesia-run=${RUN}`, "ekklesia-kind=online"],
    ]) {
      expect(() =>
        readListing(JSON.stringify([snapshot(HEX("1"), tags)]), "church-server"),
      ).toThrow(BackupRunsError);
    }
  });

  it("counts a run whose parts are tagged unalike incomplete: one backup tags its parts alike", () => {
    for (const files of [legacyTags(RUN, "files"), tags(RUN, "files", "quiesced")]) {
      const listing = [
        snapshot(HEX("1"), tags(RUN, "database")),
        snapshot(HEX("2"), files),
        snapshot(HEX("3"), tags(RUN, "manifest")),
      ];
      expect(snapshotLines(input(listing), "church-server")).not.toContain(
        `read ${RUN} ${HEX("3")}`,
      );
      expect(judgeLines(input(listing), "church-server")).toEqual([
        `incomplete ${RUN} its parts' tags disagree`,
      ]);
    }
  });

  it("judges every run: complete only by a whole manifest of its own; a manifest not asked for, or missing, fails", () => {
    const manifest = `${JSON.stringify({
      format: 1,
      run: RUN,
      kind: "online",
      installation: INSTALLATION,
      instance: "main",
      composition: { kind: "development", version: "", revision: HEX("a").slice(0, 40) },
      startedAt: "2026-12-07T08:30:00Z",
      completedAt: "2026-12-07T08:31:00Z",
      parts: [
        {
          part: "database",
          snapshot: HEX("1"),
          holds: ["database.dump"],
          checks: [{ check: "pg_restore --list", entries: 12 }],
        },
        {
          part: "files",
          snapshot: HEX("2"),
          holds: ["objects", "configuration", "modules"],
          checks: [{ check: "files staged and backed up", files: 3 }],
          mail: "none",
        },
      ],
    })}\n`;
    expect(judgeLines(input(LISTING, { [RUN]: manifest }), "church-server")).toEqual([
      `complete ${RUN} online`,
      `incomplete ${OTHER_RUN} a part is missing`,
    ]);
    expect(judgeManifest(manifest.replace("\n", ""), RUN, PARTS)).toEqual({
      why: "its manifest is damaged",
    });
    expect(() => judgeLines(input(LISTING), "church-server")).toThrow(BackupRunsError);
    expect(() =>
      judgeLines(input(LISTING, { [RUN]: manifest, [OTHER_RUN]: manifest }), "church-server"),
    ).toThrow(BackupRunsError);
    expect(() =>
      judgeLines(
        `${input(LISTING, { [RUN]: manifest })}\nmanifest ${RUN} ${encode(manifest)}`,
        "church-server",
      ),
    ).toThrow(BackupRunsError);
    for (const damaged of [
      "listing",
      "listing !!!!",
      `listing ${encode("[]")} more`,
      "other line",
    ]) {
      expect(() => judgeLines(damaged, "church-server"), damaged).toThrow(BackupRunsError);
    }
  });

  it("accepts exactly what the backup's own backup_manifest writes, for every kind and composition", async () => {
    const development = `kind=development\nrevision=${HEX("a").slice(0, 40)}\n`;
    const release = `kind=release\nrevision=${HEX("b").slice(0, 40)}\nversion=0.2.11\nmanifest-sha256=${HEX("c")}\nrepository=ZayinSoftware/Ekklesia\ninstalled-as-prerelease=false\n`;
    const cases: [string, string, string][] = [
      [development, "backup_kind=online", "online"],
      [release, "backup_kind=online", "online"],
      [
        development,
        `backup_kind=quiesced; quiesced_checkpoints=sha256:${HEX("d")}; quiesced_anchors="42 ${HEX("e")}"`,
        "quiesced",
      ],
      [
        development,
        "backup_kind=quiesced; quiesced_checkpoints=none; quiesced_anchors=",
        "quiesced",
      ],
    ];
    for (const [composition, settings, kind] of cases) {
      const bytes = await written(composition, settings);
      expect(judgeManifest(bytes, RUN, PARTS), `${settings}: ${bytes}`).toEqual({ kind });
      // What #143's backup wrote for a quiesced run, before S7 named its anchors, is complete too.
      if (kind === "quiesced") {
        const before = bytes.replace(/"anchors":(null|\{[^}]*\}),/u, "");
        expect(before).not.toBe(bytes);
        expect(judgeManifest(before, RUN, PARTS)).toEqual({ kind });
      }
      // Another run's, or one naming snapshots that are not this run's, is not complete.
      expect(judgeManifest(bytes, OTHER_RUN, PARTS)).toEqual({
        why: "its manifest names another run",
      });
      expect(judgeManifest(bytes, RUN, { ...PARTS, database: [HEX("9")] })).toEqual({
        why: "its manifest does not name this run's own snapshots",
      });
    }
  });

  it("describes each complete run's manifest for the restore, and an unreadable one as incomplete", async () => {
    const release = `kind=release\nrevision=${HEX("b").slice(0, 40)}\nversion=0.2.11\nmanifest-sha256=${HEX("c")}\nrepository=ZayinSoftware/Ekklesia\ninstalled-as-prerelease=false\n`;
    const quiesced = await written(
      release,
      `backup_kind=quiesced; quiesced_checkpoints=sha256:${HEX("d")}; quiesced_anchors="42 ${HEX("e")}"`,
    );
    const listing = [
      ...LISTING.slice(0, 3).map((entry) => ({
        ...entry,
        tags: entry.tags?.map((tag) => tag.replace("=online", "=quiesced")),
      })),
      snapshot(HEX("4"), tags(OTHER_RUN, "database")),
      snapshot(HEX("6"), tags(OTHER_RUN, "files")),
      snapshot(HEX("7"), tags(OTHER_RUN, "manifest")),
    ];
    expect(
      describeLines(
        input(listing, { [RUN]: quiesced, [OTHER_RUN]: onlineManifest() }),
        "church-server",
      ),
    ).toEqual([
      `complete ${RUN} quiesced installation=${INSTALLATION} instance=main composition=release version=0.2.11 revision=${HEX("b").slice(0, 40)} started=2026-12-07T08:30:00Z completed=${JSON.parse(quiesced).completedAt} database=${HEX("1")} entries=12 files=${HEX("2")} files-count=3 mail=none anchors-through=42 anchors-snapshot=${HEX("e")}`,
      `incomplete ${OTHER_RUN} its manifest names another run`,
    ]);
    // A development build's quiesced run from before S7: no version, no anchors.
    const unreadable = `${input(listing, { [RUN]: onlineManifest(RUN, HEX("1"), HEX("2"), "quiesced") })}\nunreadable ${OTHER_RUN}`;
    expect(describeLines(unreadable, "church-server")).toEqual([
      `complete ${RUN} quiesced installation=${INSTALLATION} instance=main composition=development version= revision=${HEX("a").slice(0, 40)} started=2026-12-07T08:30:00Z completed=2026-12-07T08:31:00Z database=${HEX("1")} entries=12 files=${HEX("2")} files-count=3 mail=none anchors-through= anchors-snapshot=`,
      `incomplete ${OTHER_RUN} its manifest could not be read`,
    ]);
    // The prune never passes over a manifest it could not read: it stops.
    expect(() => judgeLines(unreadable, "church-server")).toThrow(BackupRunsError);
    expect(() =>
      describeLines(
        `${unreadable}\nmanifest ${OTHER_RUN} ${encode(onlineManifest(OTHER_RUN))}`,
        "church-server",
      ),
    ).toThrow(BackupRunsError);
  });

  it("judges the newest run with a manifest from that manifest alone, and says what it names", async () => {
    const release = `kind=release\nrevision=${HEX("b").slice(0, 40)}\nversion=0.2.11\nmanifest-sha256=${HEX("c")}\nrepository=ZayinSoftware/Ekklesia\ninstalled-as-prerelease=false\n`;
    const quiesced = await written(
      release,
      `backup_kind=quiesced; quiesced_checkpoints=sha256:${HEX("d")}; quiesced_anchors="42 ${HEX("e")}"`,
    );
    const listing = [
      ...LISTING.slice(0, 3).map((entry) => ({
        ...entry,
        tags: entry.tags?.map((tag) => tag.replace("=online", "=quiesced")),
      })),
      // Older, whole, and never read.
      snapshot(HEX("4"), tags(OTHER_RUN, "database")),
      snapshot(HEX("6"), tags(OTHER_RUN, "files")),
      snapshot(HEX("7"), tags(OTHER_RUN, "manifest")),
    ];
    expect(newestLines(input(listing, { [RUN]: quiesced }), "church-server")).toEqual([
      `complete ${RUN} quiesced installation=${INSTALLATION} instance=main composition=release version=0.2.11 revision=${HEX("b").slice(0, 40)} started=2026-12-07T08:30:00Z completed=${JSON.parse(quiesced).completedAt} database=${HEX("1")} entries=12 files=${HEX("2")} files-count=3 mail=none anchors-through=42 anchors-snapshot=${HEX("e")}`,
    ]);
    // A development build's quiesced run from before S7: no version, no anchors.
    expect(
      newestLines(
        input(listing, { [RUN]: onlineManifest(RUN, HEX("1"), HEX("2"), "quiesced") }),
        "church-server",
      ),
    ).toEqual([
      `complete ${RUN} quiesced installation=${INSTALLATION} instance=main composition=development version= revision=${HEX("a").slice(0, 40)} started=2026-12-07T08:30:00Z completed=2026-12-07T08:31:00Z database=${HEX("1")} entries=12 files=${HEX("2")} files-count=3 mail=none anchors-through= anchors-snapshot=`,
    ]);
    expect(
      newestLines(input(listing, { [RUN]: onlineManifest(OTHER_RUN) }), "church-server"),
    ).toEqual([`incomplete ${RUN} its manifest names another run`]);
    // The newest run with a manifest is judged, whole or not: never an older one in its place.
    const partial = [...listing.filter((entry) => entry.id !== HEX("2"))];
    expect(newestLines(input(partial, { [RUN]: quiesced }), "church-server")).toEqual([
      `incomplete ${RUN} a part is missing`,
    ]);
    for (const given of [
      input(listing, { [OTHER_RUN]: onlineManifest(OTHER_RUN) }),
      input(listing, { [RUN]: quiesced, [OTHER_RUN]: onlineManifest(OTHER_RUN) }),
      input(listing),
      input([snapshot(HEX("5"), ["holiday-photos"])], { [RUN]: quiesced }),
    ]) {
      expect(() => newestLines(given, "church-server"), given).toThrow(BackupRunsError);
    }
  });

  it("lists the anchors repository's copies newest first, in UTC, and refuses one not tagged as a copy", () => {
    const copy = (id: string, time: string, tagged = ["ekklesia-anchor"]) => ({
      ...snapshot(id, tagged),
      time,
    });
    const listing = [
      copy(HEX("1"), "2026-12-07T02:30:05.123456789-06:00"),
      copy(HEX("2"), "2026-12-07T09:00:00.5Z"),
      copy(HEX("3"), "2026-12-06T23:59:59Z"),
    ];
    expect(anchorsLines(input(listing), "church-server")).toEqual([
      `copy ${HEX("2")} 2026-12-07T09:00:00Z`,
      `copy ${HEX("1")} 2026-12-07T08:30:05Z`,
      `copy ${HEX("3")} 2026-12-06T23:59:59Z`,
    ]);
    expect(anchorsLines(input([]), "church-server")).toEqual([]);
    for (const damaged of [
      input([...listing, copy(HEX("4"), "2026-12-07T09:00:00Z", ["holiday-photos"])]),
      input([...listing, { ...copy(HEX("4"), "2026-12-07T09:00:00Z"), hostname: "office" }]),
      input([...listing, { ...copy(HEX("4"), "2026-12-07T09:00:00Z"), time: "yesterday" }]),
      input(listing, { [RUN]: onlineManifest() }),
      "listing",
    ]) {
      expect(() => anchorsLines(damaged, "church-server"), damaged).toThrow(BackupRunsError);
    }
  });

  it("lists the keys repository's copies of the signing key newest first, and refuses any other snapshot", () => {
    const copy = (id: string, time: string, tagged = ["signing-key"]) => ({
      ...snapshot(id, tagged),
      time,
    });
    const listing = [
      copy(HEX("1"), "2026-12-01T02:30:05Z"),
      copy(HEX("2"), "2026-12-07T09:00:00.5Z"),
    ];
    expect(keysLines(input(listing), "church-server")).toEqual([
      `copy ${HEX("2")} 2026-12-07T09:00:00Z`,
      `copy ${HEX("1")} 2026-12-01T02:30:05Z`,
    ]);
    expect(keysLines(input([]), "church-server")).toEqual([]);
    for (const damaged of [
      input([...listing, copy(HEX("4"), "2026-12-07T09:00:00Z", ["ekklesia-anchor"])]),
      input([...listing, { ...copy(HEX("4"), "2026-12-07T09:00:00Z"), hostname: "office" }]),
      input([...listing, copy(HEX("2"), "2026-12-07T09:00:00Z")]),
      input(listing, { [RUN]: onlineManifest() }),
      "listing",
    ]) {
      expect(() => keysLines(damaged, "church-server"), damaged).toThrow(BackupRunsError);
    }
  });

  it("reads a repository's key list whole, the current key first, and refuses any list restic would not write (review of #173)", () => {
    const key = (id: string, current = false, extra: Record<string, unknown> = {}) => ({
      current,
      id,
      userName: "root",
      hostName: 'odd"{host',
      created: "2026-12-06 10:00:00",
      ...extra,
    });
    const keys = [
      key(HEX("1")),
      key(HEX("2"), true),
      key(HEX("3"), false, { created: "2026-12-07 09:30:00" }),
    ];
    expect(keyListLines(input(keys))).toEqual([
      `${HEX("2")}\tcurrent`,
      `${HEX("1")}\t2026-12-06 10:00:00`,
      `${HEX("3")}\t2026-12-07 09:30:00`,
    ]);
    const { userName: _, ...noUser } = key(HEX("4"));
    const text = JSON.stringify(keys);
    for (const damaged of [
      `listing ${encode(text.slice(0, -30))}`,
      `listing ${encode(`${text}x`)}`,
      input([]),
      input({ keys }),
      input([...keys, "key"]),
      input([...keys, noUser]),
      input([...keys, key(HEX("4"), false, { shortId: "44444444" })]),
      input([...keys, key("abc")]),
      input([...keys, key(HEX("f").toUpperCase())]),
      input([...keys, key(HEX("1"))]),
      input([...keys, key(HEX("4"), true)]),
      input(keys.map((entry) => ({ ...entry, current: false }))),
      input([...keys, key(HEX("4"), false, { current: "false" })]),
      input([...keys, key(HEX("4"), false, { hostName: null })]),
      input([...keys, key(HEX("4"), false, { created: "2026-12-07T09:30:00Z" })]),
      input(keys, { [RUN]: onlineManifest() }),
      "listing",
    ]) {
      expect(() => keyListLines(damaged), damaged).toThrow(BackupRunsError);
    }
  });

  it("counts the files in restic's listing of the snapshot, and refuses another snapshot's or a torn one", () => {
    const id = HEX("2");
    const lines = [
      JSON.stringify({
        time: "2026-12-07T02:30:30Z",
        tree: HEX("8"),
        id,
        short_id: id.slice(0, 8),
        struct_type: "snapshot",
        message_type: "snapshot",
      }),
      JSON.stringify({
        name: "backup",
        type: "dir",
        path: "/backup",
        struct_type: "node",
        message_type: "node",
      }),
      // A file whose name looks like a node of its own.
      JSON.stringify({
        name: 'a","type":"file',
        type: "file",
        path: '/backup/a","type":"file',
        struct_type: "node",
        message_type: "node",
      }),
      JSON.stringify({ name: "b", type: "file", path: "/backup/b", struct_type: "node" }),
      JSON.stringify({
        name: "c",
        type: "symlink",
        path: "/backup/c",
        linktarget: "b",
        struct_type: "node",
        message_type: "node",
      }),
    ];
    expect(filesLines(`${lines.join("\n")}\n`, id)).toEqual(["2"]);
    expect(filesLines(`${lines[0]}\n`, id)).toEqual(["0"]);
    const refused: [string, string][] = [
      [`${lines.join("\n")}\n`, HEX("3")],
      [`${lines.slice(1).join("\n")}\n`, id],
      [`${lines.join("\n")}\n{"name":"d","type":"fi`, id],
      [
        `${lines.join("\n")}\n${JSON.stringify({ name: "d", type: "file", struct_type: "node" })}\n`,
        id,
      ],
      ["", id],
      [`${lines.join("\n")}\n`, "not-an-id"],
    ];
    for (const [listing, snapshotId] of refused) {
      expect(() => filesLines(listing, snapshotId), listing).toThrow(BackupRunsError);
    }
  });
});
