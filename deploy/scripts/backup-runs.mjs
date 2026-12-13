// Which backup runs are complete, for the attended prune (ADR 0102 §11 "Retention and pruning"), the
// weekly restore check (§11, decision B4) and the restore's step 0 (§15), and which keys a repository
// has, for `maintenance keys` (§15). It runs with no network, in the installation's own image from
// `ekklesia-install maintenance prune`, `maintenance keys` and `backup --check`, in the
// Node image deploy/Dockerfile pins from `ekklesia-install restore` (where no installation's image may
// be built yet), and reads only what it is given on standard input: it never touches a repository.
//
// The input, one line each:
//   listing <restic's `snapshots --json --host <computer>`, in base64>
//   manifest <run> <the run's /manifest.json, in base64>      (judge and describe: one for each run
//                                                              read; newest: the newest run's alone)
//   unreadable <run>                                          (describe: a run whose manifest restic
//                                                              could not read, in place of its manifest)
//
// `snapshots <computer>`: the listing, decoded and checked whole, as `<id> <run> <kind> <part>` lines
// (`-` for the kind of a snapshot tagged before #143, which tagged none), `<id> - - -` for a snapshot
// that belongs to no run; then, newest first, `read <run> <snapshot>` for
// each run whose manifest is to be read: one with a database, a files and exactly one manifest snapshot.
//
// `judge <computer>`: every run in the listing, newest first, as `complete <run> <kind>` or
// `incomplete <run> <why>`. A run is complete only when its manifest reads back exactly as the backup
// writes one (backup_manifest): one JSON document, written as JSON.stringify writes it, format 1, with
// every field the backup writes and no other, each as the backup writes it. It must name this run, and
// for its database and its files, snapshots that are the run's own snapshots of those parts; and its
// parts must be tagged alike, a run tagged before #143 being an online one. Anything less is an
// incomplete run, never a restore source: it never takes a complete run's place.
//
// `newest <computer>`: the newest run that has a manifest, judged as above from that manifest alone
// (the input's one manifest line, which must be that run's): `incomplete <run> <why>`, or `complete
// <run> <kind>` followed by what its manifest says, as `name=value` words (installation, instance,
// composition, version, revision, started, completed, database, entries, files, files-count, mail,
// anchors-through, anchors-snapshot; a value is empty where the manifest has none). Each value is one
// the manifest's check allows, so none holds a space. An older run is never judged in its place.
//
// `describe <computer>`: as judge, each complete run's line followed by what its manifest says, as
// newest says it, for the restore's plan.
//
// `anchors <computer>`: the anchors repository's listing (`snapshots --json --host <computer> --tag
// ekklesia-anchor`), checked whole as above, each copy tagged ekklesia-anchor, as `copy <id> <time>`
// lines, newest first, the time in UTC to the second.
//
// `keys <computer>`: the keys repository's listing of the audit signing key's copies (`snapshots --json
// --host <computer> --tag signing-key`), read as `anchors` reads its listing, each copy tagged
// signing-key.
//
// `key-list` (no argument): a repository's `key list --json`, as the listing line, read whole for
// `maintenance keys`, before it removes a key and when it reads the repository back: one JSON array of
// keys, each with exactly the fields restic writes (current, id, userName, hostName, created), its
// whole identifier once, and exactly one of them current (the key restic was opened with). As
// `<id>\tcurrent` first, then `<id>\t<created>` for each other key, in restic's order.
//
// `files <snapshot>`: restic's `ls --json <snapshot>` itself (not base64), read whole, line by line: the
// snapshot first, then its nodes. Its output is how many of the nodes are files, which the backup
// counted as it staged them ("files staged and backed up").
//
// Anything else not as expected fails, with exit status 65 and nothing on standard output, so the
// prune removes nothing, the check passes nothing and the restore plans nothing: input that does not
// decode, a listing that is not one JSON array of whole snapshots of this computer, a snapshot whose
// run tags are not as a backup writes them, a manifest missing, given twice, or given for a run that is
// not read, a key list that is not restic's whole list of a repository's keys, or a file listing that
// is not restic's for that snapshot.

import { pathToFileURL } from "node:url";

export const RUN = /^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/u;
export const KINDS = Object.freeze(["online", "quiesced", "upgrade"]);
export const PARTS = Object.freeze(["database", "files", "manifest"]);

const SNAPSHOT_ID = /^[0-9a-f]{64}$/u;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;
const INSTALLATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INSTANCE = /^[a-z][a-z0-9-]*$/u;
const MOMENT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/u;
const REVISION = /^([0-9a-f]{40}|[0-9a-f]{64})$/u;
const CHECKPOINTS = /^sha256:[0-9a-f]{64}$/u;
const THROUGH = /^[0-9]{1,19}$/u;
const VERSION = /^[0-9A-Za-z.+-]{0,100}$/u;
const MAIL = Object.freeze(["none", "included", "unsettled"]);

export class BackupRunsError extends Error {}

function fail(message) {
  throw new BackupRunsError(message);
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object's own keys, exactly these, in this order (as the backup writes them). */
function hasKeys(value, keys) {
  if (!isObject(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && own.every((key, index) => key === keys[index]);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/**
 * A snapshot's run, kind and part, from its tags: all three as a backup writes them, or none (a
 * snapshot that belongs to no run). A backup made before #143 tagged its run and part alone, its kind
 * (always online) only in its manifest: that shape, exactly, is read too, with no kind. Anything else
 * fails: a run tag repeated, missing or not valid.
 */
function runTags(tags, id) {
  const found = { run: [], kind: [], part: [] };
  for (const tag of tags) {
    for (const name of Object.keys(found)) {
      if (tag.startsWith(`ekklesia-${name}=`)) found[name].push(tag.slice(name.length + 10));
    }
  }
  if (found.run.length + found.kind.length + found.part.length === 0) return undefined;
  const [run] = found.run;
  const [kind] = found.kind;
  const [part] = found.part;
  if (
    found.run.length !== 1 ||
    found.kind.length > 1 ||
    found.part.length !== 1 ||
    !RUN.test(run) ||
    (kind !== undefined && !KINDS.includes(kind)) ||
    !PARTS.includes(part)
  ) {
    fail(`snapshot ${id}'s run tags are not as a backup writes them`);
  }
  return kind === undefined ? { run, part } : { run, kind, part };
}

/**
 * restic's `snapshots --json` for one computer, decoded and checked whole: one JSON array, each entry
 * a whole snapshot of that computer with its full identifier (once), and its run tags as a backup
 * writes them or none. Returns each snapshot's identifier and run.
 */
export function readListing(text, computer) {
  return readSnapshots(text, computer).map(({ id, tags }) => ({
    id,
    ...(runTags(tags, id) ?? {}),
  }));
}

/** The listing's snapshots, checked whole as readListing describes, with each one's time and tags. */
function readSnapshots(text, computer) {
  let listing;
  try {
    listing = JSON.parse(text);
  } catch {
    fail("the listing is not JSON");
  }
  if (!Array.isArray(listing)) fail("the listing is not an array");
  const seen = new Set();
  return listing.map((snapshot, index) => {
    if (!isObject(snapshot)) fail(`entry ${index} is not a snapshot`);
    const { id, short_id: shortId, time, tree, paths, hostname, tags } = snapshot;
    if (typeof id !== "string" || !SNAPSHOT_ID.test(id))
      fail(`entry ${index} has no whole identifier`);
    if (seen.has(id)) fail(`snapshot ${id} is listed twice`);
    seen.add(id);
    if (shortId !== undefined && shortId !== id.slice(0, 8))
      fail(`snapshot ${id}'s short id differs`);
    if (typeof time !== "string" || !Number.isFinite(Date.parse(time)))
      fail(`snapshot ${id} has no time`);
    if (typeof tree !== "string" || !SNAPSHOT_ID.test(tree)) fail(`snapshot ${id} has no tree`);
    if (!isStringArray(paths) || paths.length === 0) fail(`snapshot ${id} has no paths`);
    if (hostname !== computer) fail(`snapshot ${id} is not this computer's`);
    if (tags !== undefined && !isStringArray(tags)) fail(`snapshot ${id}'s tags are not a list`);
    return { id, time, tags: tags ?? [] };
  });
}

/** Each run's snapshots of each part, from readListing's result. */
export function runsOf(snapshots) {
  const runs = new Map();
  for (const { id, run, kind, part } of snapshots) {
    if (run === undefined) continue;
    if (!runs.has(run)) runs.set(run, { database: [], files: [], manifest: [], kinds: new Set() });
    runs.get(run)[part].push(id);
    // `-`: tagged before #143, with no kind.
    runs.get(run).kinds.add(kind ?? "-");
  }
  return new Map([...runs].sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0)));
}

/** Why a run's manifest is not read, or undefined when it is. */
export function unreadReason(parts) {
  if (parts.database.length === 0 || parts.files.length === 0 || parts.manifest.length === 0) {
    return "a part is missing";
  }
  if (parts.manifest.length > 1) return "it has more than one manifest";
  // One backup tags all its parts alike: before #143 with no kind, since then with the run's kind.
  if (parts.kinds !== undefined && parts.kinds.size !== 1) return "its parts' tags disagree";
  return undefined;
}

/**
 * The run's kind when the manifest's bytes are a whole manifest of this run as the backup writes it,
 * naming the run's own database and files snapshots; otherwise why it is not.
 */
export function judgeManifest(bytes, run, parts) {
  const { kind, why } = judgeRun(bytes, run, parts);
  return kind === undefined ? { why } : { kind };
}

/** judgeManifest's answer, with the manifest itself when the run is complete. */
function judgeRun(bytes, run, parts) {
  let manifest;
  try {
    manifest = JSON.parse(bytes);
  } catch {
    return { why: "its manifest is damaged" };
  }
  // As the backup writes it, byte for byte: a duplicated key, another order, or other spacing is not.
  if (!isObject(manifest) || `${JSON.stringify(manifest)}\n` !== bytes) {
    return { why: "its manifest is damaged" };
  }
  if (!validManifest(manifest)) return { why: "its manifest is damaged" };
  if (manifest.run !== run) return { why: "its manifest names another run" };
  // A run tagged before #143 was an online backup: nothing else then wrote one.
  if (parts.kinds?.has("-") && manifest.kind !== "online") {
    return { why: "its tags are an online backup's, and its manifest is not" };
  }
  const [database, files] = manifest.parts;
  if (!parts.database.includes(database.snapshot) || !parts.files.includes(files.snapshot)) {
    return { why: "its manifest does not name this run's own snapshots" };
  }
  return { kind: manifest.kind, manifest };
}

/** Format 1, every field the backup writes and no other, each as it writes it. */
function validManifest(manifest) {
  const head = ["format", "run", "kind", "installation", "instance"];
  // A quiesced run's manifest names its anchors since S7; one written before (#143) does not.
  const anchored = manifest.kind !== "online" && Object.hasOwn(manifest, "anchors");
  const audit =
    manifest.kind === "online"
      ? []
      : anchored
        ? ["auditCheckpoints", "anchors"]
        : ["auditCheckpoints"];
  const tail = ["composition", "startedAt", "completedAt", "parts"];
  if (!hasKeys(manifest, [...head, ...audit, ...tail])) return false;
  const { composition, parts } = manifest;
  if (
    manifest.format !== 1 ||
    typeof manifest.run !== "string" ||
    !RUN.test(manifest.run) ||
    !KINDS.includes(manifest.kind) ||
    typeof manifest.installation !== "string" ||
    !INSTALLATION.test(manifest.installation) ||
    typeof manifest.instance !== "string" ||
    !INSTANCE.test(manifest.instance)
  ) {
    return false;
  }
  if (
    audit.length > 0 &&
    manifest.auditCheckpoints !== null &&
    !(typeof manifest.auditCheckpoints === "string" && CHECKPOINTS.test(manifest.auditCheckpoints))
  ) {
    return false;
  }
  // The anchors' snapshot that holds that checkpoint file, and its newest checkpoint (S7).
  if (
    anchored &&
    manifest.anchors !== null &&
    !(
      hasKeys(manifest.anchors, ["through", "snapshot"]) &&
      typeof manifest.anchors.through === "string" &&
      THROUGH.test(manifest.anchors.through) &&
      typeof manifest.anchors.snapshot === "string" &&
      SNAPSHOT_ID.test(manifest.anchors.snapshot)
    )
  ) {
    return false;
  }
  if (
    !hasKeys(composition, ["kind", "version", "revision"]) ||
    !["development", "release"].includes(composition.kind) ||
    typeof composition.version !== "string" ||
    !VERSION.test(composition.version) ||
    (composition.kind === "release" && composition.version === "") ||
    typeof composition.revision !== "string" ||
    !REVISION.test(composition.revision)
  ) {
    return false;
  }
  if (
    typeof manifest.startedAt !== "string" ||
    !MOMENT.test(manifest.startedAt) ||
    typeof manifest.completedAt !== "string" ||
    !MOMENT.test(manifest.completedAt) ||
    !Number.isFinite(Date.parse(manifest.startedAt)) ||
    !Number.isFinite(Date.parse(manifest.completedAt)) ||
    manifest.completedAt < manifest.startedAt
  ) {
    return false;
  }
  if (!Array.isArray(parts) || parts.length !== 2) return false;
  const [database, files] = parts;
  return (
    hasKeys(database, ["part", "snapshot", "holds", "checks"]) &&
    database.part === "database" &&
    typeof database.snapshot === "string" &&
    SNAPSHOT_ID.test(database.snapshot) &&
    sameStrings(database.holds, ["database.dump"]) &&
    Array.isArray(database.checks) &&
    database.checks.length === 1 &&
    hasKeys(database.checks[0], ["check", "entries"]) &&
    database.checks[0].check === "pg_restore --list" &&
    Number.isSafeInteger(database.checks[0].entries) &&
    database.checks[0].entries > 0 &&
    hasKeys(files, ["part", "snapshot", "holds", "checks", "mail"]) &&
    files.part === "files" &&
    typeof files.snapshot === "string" &&
    SNAPSHOT_ID.test(files.snapshot) &&
    sameStrings(files.holds, ["objects", "configuration", "modules"]) &&
    Array.isArray(files.checks) &&
    files.checks.length === 1 &&
    hasKeys(files.checks[0], ["check", "files"]) &&
    files.checks[0].check === "files staged and backed up" &&
    Number.isSafeInteger(files.checks[0].files) &&
    files.checks[0].files >= 0 &&
    MAIL.includes(files.mail)
  );
}

function sameStrings(value, expected) {
  return (
    Array.isArray(value) &&
    value.length === expected.length &&
    value.every((entry, index) => entry === expected[index])
  );
}

/** The input's lines: the listing's text, and each manifest's bytes by run. */
export function readInput(text) {
  let listing;
  const manifests = new Map();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const fields = line.split(" ");
    if (fields[0] === "listing" && fields.length === 2 && listing === undefined) {
      listing = decode(fields[1]);
    } else if (fields[0] === "manifest" && fields.length === 3 && RUN.test(fields[1])) {
      if (manifests.has(fields[1])) fail(`run ${fields[1]}'s manifest is given twice`);
      manifests.set(fields[1], decode(fields[2]));
    } else if (fields[0] === "unreadable" && fields.length === 2 && RUN.test(fields[1])) {
      if (manifests.has(fields[1])) fail(`run ${fields[1]}'s manifest is given twice`);
      // null: restic could not read it.
      manifests.set(fields[1], null);
    } else {
      fail("the input is not as the prune writes it");
    }
  }
  if (listing === undefined) fail("the input has no listing");
  return { listing, manifests };
}

function decode(field) {
  if (!BASE64.test(field) || field.length % 4 !== 0) fail("the input is not base64");
  const bytes = Buffer.from(field, "base64");
  if (bytes.toString("base64") !== field) fail("the input is not base64");
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) fail("the input is not UTF-8");
  return text;
}

/** `snapshots`: the lines described above. */
export function snapshotLines(input, computer) {
  const { listing, manifests } = readInput(input);
  if (manifests.size > 0) fail("the listing alone is read");
  const snapshots = readListing(listing, computer);
  const lines = snapshots.map(({ id, run, kind, part }) =>
    run === undefined ? `${id} - - -` : `${id} ${run} ${kind ?? "-"} ${part}`,
  );
  for (const [run, parts] of runsOf(snapshots)) {
    if (unreadReason(parts) === undefined) lines.push(`read ${run} ${parts.manifest[0]}`);
  }
  return lines;
}

/** Every run in the listing, newest first: its kind and manifest when complete, otherwise why not. */
function judgedRuns(input, computer, unreadable) {
  const { listing, manifests } = readInput(input);
  const runs = [];
  const read = new Set();
  for (const [run, parts] of runsOf(readListing(listing, computer))) {
    const unread = unreadReason(parts);
    if (unread !== undefined) {
      runs.push({ run, why: unread });
      continue;
    }
    const bytes = manifests.get(run);
    if (bytes === undefined || (bytes === null && !unreadable)) {
      fail(`run ${run}'s manifest is not given`);
    }
    read.add(run);
    runs.push(
      bytes === null
        ? { run, why: "its manifest could not be read" }
        : { run, ...judgeRun(bytes, run, parts) },
    );
  }
  for (const run of manifests.keys()) {
    if (!read.has(run)) fail(`run ${run}'s manifest is given, and it is not read`);
  }
  return runs;
}

/** `judge`: the lines described above. */
export function judgeLines(input, computer) {
  return judgedRuns(input, computer, false).map(({ run, kind, why }) =>
    kind === undefined ? `incomplete ${run} ${why}` : `complete ${run} ${kind}`,
  );
}

/** `newest`: the line described above. */
export function newestLines(input, computer) {
  const { listing, manifests } = readInput(input);
  // runsOf: newest first.
  const newest = [...runsOf(readListing(listing, computer))].find(
    ([, parts]) => parts.manifest.length > 0,
  );
  if (newest === undefined) fail("no run has a manifest");
  const [run, parts] = newest;
  if (manifests.size !== 1 || !manifests.has(run)) {
    fail(`the newest run with a manifest, ${run}, is not the one given`);
  }
  const unread = unreadReason(parts);
  if (unread !== undefined) return [`incomplete ${run} ${unread}`];
  const { kind, why, manifest } = judgeRun(manifests.get(run), run, parts);
  return [
    kind === undefined
      ? `incomplete ${run} ${why}`
      : `complete ${run} ${kind} ${described(manifest).join(" ")}`,
  ];
}

/** `describe`: the lines described above. */
export function describeLines(input, computer) {
  return judgedRuns(input, computer, true).map(({ run, kind, why, manifest }) =>
    kind === undefined
      ? `incomplete ${run} ${why}`
      : `complete ${run} ${kind} ${described(manifest).join(" ")}`,
  );
}

/** What a complete run's manifest says, as `name=value` words. */
function described(manifest) {
  const [database, files] = manifest.parts;
  // null, or absent (an online run's, or a quiesced one's from before S7): no anchors copy.
  const anchors = manifest.anchors ?? undefined;
  return [
    `installation=${manifest.installation}`,
    `instance=${manifest.instance}`,
    `composition=${manifest.composition.kind}`,
    `version=${manifest.composition.version}`,
    `revision=${manifest.composition.revision}`,
    `started=${manifest.startedAt}`,
    `completed=${manifest.completedAt}`,
    `database=${database.snapshot}`,
    `entries=${database.checks[0].entries}`,
    `files=${files.snapshot}`,
    `files-count=${files.checks[0].files}`,
    `mail=${files.mail}`,
    `anchors-through=${anchors?.through ?? ""}`,
    `anchors-snapshot=${anchors?.snapshot ?? ""}`,
  ];
}

/** `anchors`: the lines described above. */
export function anchorsLines(input, computer) {
  return copyLines(input, computer, "ekklesia-anchor", "an anchors copy");
}

/** `keys`: the lines described above. */
export function keysLines(input, computer) {
  return copyLines(input, computer, "signing-key", "a copy of the signing key");
}

/** A listing whose every snapshot is tagged <tag>, as `copy <id> <time>` lines, newest first. */
function copyLines(input, computer, tag, what) {
  const { listing, manifests } = readInput(input);
  if (manifests.size > 0) fail("the listing alone is read");
  const copies = readSnapshots(listing, computer).map(({ id, time, tags }) => {
    if (!tags.includes(tag)) fail(`snapshot ${id} is not ${what}`);
    return { id, at: Date.parse(time) };
  });
  copies.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return copies.map(
    ({ id, at }) => `copy ${id} ${new Date(at).toISOString().replace(/\.[0-9]{3}Z$/u, "Z")}`,
  );
}

const KEY_FIELDS = Object.freeze(["created", "current", "hostName", "id", "userName"]);
const KEY_CREATED = /^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/u;

/** `key-list`: the lines described above. */
export function keyListLines(input) {
  const { listing, manifests } = readInput(input);
  if (manifests.size > 0) fail("the key list alone is read");
  let keys;
  try {
    keys = JSON.parse(listing);
  } catch {
    fail("the key list is not JSON");
  }
  if (!Array.isArray(keys) || keys.length === 0) fail("the key list is not a list of keys");
  const seen = new Set();
  const current = [];
  const others = [];
  keys.forEach((key, index) => {
    if (!isObject(key) || !sameStrings(Object.keys(key).sort(), KEY_FIELDS)) {
      fail(`entry ${index} is not a key as restic lists one`);
    }
    const { id, current: isCurrent, userName, hostName, created } = key;
    if (typeof id !== "string" || !SNAPSHOT_ID.test(id))
      fail(`entry ${index} has no whole identifier`);
    if (seen.has(id)) fail(`key ${id} is listed twice`);
    seen.add(id);
    if (typeof isCurrent !== "boolean") fail(`key ${id} is neither current nor not`);
    if (typeof userName !== "string" || typeof hostName !== "string") {
      fail(`key ${id} has no user or host`);
    }
    if (typeof created !== "string" || !KEY_CREATED.test(created)) fail(`key ${id} has no time`);
    if (isCurrent) current.push(`${id}\tcurrent`);
    else others.push(`${id}\t${created}`);
  });
  if (current.length !== 1) fail("the key list does not name exactly one current key");
  return [...current, ...others];
}

/** `files`: the line described above. */
export function filesLines(input, snapshot) {
  if (!SNAPSHOT_ID.test(snapshot)) fail("the snapshot is not a whole identifier");
  const lines = input.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length === 0) fail("the file listing is empty");
  let files = 0;
  lines.forEach((line, index) => {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      fail(`line ${index + 1} of the file listing is not JSON`);
    }
    if (!isObject(entry)) fail(`line ${index + 1} of the file listing is not an object`);
    // message_type since restic 0.17; struct_type before, and still beside it.
    const type = entry.message_type ?? entry.struct_type;
    if (index === 0) {
      if (type !== "snapshot" || entry.id !== snapshot) {
        fail("the file listing is not that snapshot's");
      }
      return;
    }
    if (type !== "node" || typeof entry.type !== "string" || typeof entry.path !== "string") {
      fail(`line ${index + 1} of the file listing is not a node`);
    }
    if (entry.type === "file") files += 1;
  });
  return [String(files)];
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const MODES = Object.freeze({
  snapshots: snapshotLines,
  judge: judgeLines,
  newest: newestLines,
  describe: describeLines,
  anchors: anchorsLines,
  keys: keysLines,
  files: filesLines,
  "key-list": keyListLines,
});
/** The modes that take no argument. */
const ALONE = Object.freeze(["key-list"]);

async function main(argv) {
  const [mode, argument] = argv;
  const alone = ALONE.includes(mode);
  if (!Object.hasOwn(MODES, mode) || argv.length !== (alone ? 1 : 2) || (!alone && !argument)) {
    process.stderr.write(
      "Usage: backup-runs.mjs <snapshots|judge|newest|describe|anchors|keys> <computer>\n" +
        "       backup-runs.mjs files <snapshot>\n" +
        "       backup-runs.mjs key-list\n",
    );
    return 64;
  }
  try {
    const input = await readStdin();
    const lines = MODES[mode](input, argument);
    process.stdout.write(lines.map((line) => `${line}\n`).join(""));
    return 0;
  } catch (error) {
    if (!(error instanceof BackupRunsError)) throw error;
    process.stderr.write(`backup-runs: ${error.message}\n`);
    return 65;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
