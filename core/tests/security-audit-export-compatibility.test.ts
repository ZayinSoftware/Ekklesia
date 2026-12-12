import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalJson,
  SECURITY_AUDIT_CHAIN_VERSION,
  securityAuditCanonicalRecordHash,
  securityAuditGenesisHash,
  securityAuditLinkHash,
} from "../src/audit/canonical.js";
import {
  type SecurityAuditCheckpoint,
  securityAuditRawPublicKey,
  securityAuditSigningKeyId,
  signSecurityAuditCheckpoint,
} from "../src/audit/checkpoint-format.js";
import {
  parseSecurityAuditExportLine,
  SECURITY_AUDIT_EXPORT_FORMAT,
  SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES,
  type SecurityAuditExportLine,
  serializeSecurityAuditExportLine,
} from "../src/audit/export-format.js";
import { verifySecurityAuditExport } from "../src/audit/export-verify.js";
import { loadSuppliedEvidence } from "../src/audit/supplied-evidence.js";
import { main as verifyExportCommand } from "../src/cli/audit-verify-export.js";

/**
 * #274 through both of the export's readers: the standalone verifier (`audit:verify-export`, its
 * `main`) and an export supplied as an anchor (`loadSuppliedEvidence`, which `audit:verify --anchors`
 * uses), with an export written before U+2028 and U+2029 were escaped, kept byte for byte, and with
 * exports this release writes. No database is involved: `audit:verify --anchors` reads its anchors
 * here, and only here, before it reads the chain.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "fixtures", "security-audit-export-586380d");
const historical = path.join(fixture, "export.jsonl");
const historicalKey = path.join(fixture, "signing-key.pub");
const HISTORICAL_SHA256 = "36793c03cb71271c3a4cdb1a87fa5edaedac08fd6c5c0318ff552b55d98a8ffa";

const scratch: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of scratch.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});
async function directory(): Promise<string> {
  const made = await mkdtemp(path.join(tmpdir(), "ekklesia-export-274-"));
  scratch.push(made);
  return made;
}
const sha256 = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

/** `serializeSecurityAuditExportLine` as released before #274, exactly: U+2028 and U+2029 raw. */
function releasedLine(line: SecurityAuditExportLine): string {
  return `${JSON.stringify(
    line.type === "header"
      ? {
          type: "header",
          format: SECURITY_AUDIT_EXPORT_FORMAT,
          chain: SECURITY_AUDIT_CHAIN_VERSION,
          installationId: line.installationId,
          exportedAt: line.exportedAt,
          head: line.head,
        }
      : line,
  )}\n`;
}

/** The verifier as it ran before #274: the stream's UTF-8 decoder, then readline. */
async function verifiedByEarlierReader(file: string, evidence = {}) {
  const stream = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
  try {
    return await verifySecurityAuditExport(lines, evidence);
  } finally {
    lines.close();
    stream.destroy();
  }
}

/** Runs `audit:verify-export` as its command does, capturing what it prints. */
async function verifyExport(...argv: string[]) {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    printed.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    printed.push(String(line));
  });
  const code = await verifyExportCommand(argv);
  vi.restoreAllMocks();
  return { code, text: printed.join("\n") };
}

// A synthetic installation, built as the sealer builds one: canonical record, record hash, link hash.
const installationId = "27400000-0000-4000-8000-000000000274";
interface Key {
  readonly privateKey: KeyObject;
  readonly publicKeyPem: string;
  readonly keyId: string;
  readonly publicKey: string;
}
function newKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = securityAuditRawPublicKey(publicKey);
  return {
    privateKey,
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
    keyId: securityAuditSigningKeyId(raw),
    publicKey: raw.toString("base64"),
  };
}
const key = newKey();

function record(index: number, target: string): Record<string, unknown> {
  return {
    id: `27400000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    envelopeVersion: 1,
    imported: false,
    source: "core",
    category: "account",
    action: "account.created",
    actionVersion: 1,
    outcome: "succeeded",
    actor: { kind: "database" },
    target: { kind: "account", id: target },
    subjectAccountId: target,
    metadata: { how: "database" },
    retentionClass: "administrative",
    occurredAt: `2026-11-28T10:00:${String(index % 60).padStart(2, "0")}.000000Z`,
  };
}

/** An export of records naming these identifiers, the first one first, with one signed checkpoint
 * at the head, written by `serialize` with `ending` after every line but the last's `finalEnding`. */
function exportText(
  targets: readonly string[],
  serialize: (line: SecurityAuditExportLine) => string,
  ending = "\n",
  finalEnding = ending,
): string {
  let previous = securityAuditGenesisHash(installationId);
  const links = targets.map((target, index) => {
    const entry = record(index + 1, target);
    const seq = BigInt(index + 1);
    const recordHash = securityAuditCanonicalRecordHash(JSON.parse(canonicalJson(entry)));
    const linkHash = securityAuditLinkHash(previous, seq, recordHash);
    const link = { entry, seq, recordHash, prevLinkHash: previous, linkHash };
    previous = linkHash;
    return link;
  });
  const head = links.at(-1);
  const checkpoint: SecurityAuditCheckpoint = signSecurityAuditCheckpoint(
    installationId,
    {
      at: "2026-11-28T10:30:00.000000Z",
      linkHash: head?.linkHash.toString("hex") ?? "",
      seq: String(links.length),
    },
    key,
  );
  const lines: SecurityAuditExportLine[] = [
    {
      type: "header",
      installationId,
      exportedAt: "2026-11-28T11:00:00.000Z",
      head: String(links.length),
    },
    { type: "checkpoint", ...checkpoint },
    ...links.map(
      (link): SecurityAuditExportLine => ({
        type: "link",
        seq: link.seq.toString(),
        recordId: String(link.entry.id),
        retentionClass: "administrative",
        occurredAt: String(link.entry.occurredAt),
        sealedAt: "2026-11-28T10:20:00.000000Z",
        recordHash: link.recordHash.toString("hex"),
        prevLinkHash: link.prevLinkHash.toString("hex"),
        linkHash: link.linkHash.toString("hex"),
        record: link.entry,
      }),
    ),
    { type: "end", links: links.length, checkpoints: 1, signingKeys: 0 },
  ];
  const texts = lines.map((line) => serialize(line).slice(0, -1));
  return texts
    .map((text, index) => text + (index === texts.length - 1 ? finalEnding : ending))
    .join("");
}

async function written(
  text: string | Uint8Array,
  name = "export.jsonl",
): Promise<{ file: string; pub: string }> {
  const made = await directory();
  const file = path.join(made, name);
  await writeFile(file, text);
  const pub = path.join(made, "signing-key.pub");
  await writeFile(pub, key.publicKeyPem);
  return { file, pub };
}

describe("an export written before #274, kept byte for byte", () => {
  it("is the real export 586380d wrote, unchanged, holding U+2028 and U+2029 raw, its first link included", async () => {
    expect(await sha256(historical)).toBe(HISTORICAL_SHA256);
    const bytes = await readFile(historical);
    expect(bytes.includes(Buffer.from("\\u2028"))).toBe(false);
    expect(bytes.toString("utf8").split("\u2028")).toHaveLength(5);
    expect(bytes.toString("utf8").split("\u2029")).toHaveLength(5);
    const firstLink = bytes
      .toString("utf8")
      .split("\n")
      .find((line) => line.startsWith('{"type":"link"'));
    expect(firstLink).toContain("\u2028");
  });

  it("couldn't be read by the earlier reader, which split it at U+2028 and U+2029", async () => {
    await expect(verifiedByEarlierReader(historical)).rejects.toMatchObject({
      code: "export-line-invalid",
    });
  });

  it("verifies with audit:verify-export, its signature intact, and is accepted as its own anchor", async () => {
    const alone = await verifyExport(historical, "--public-key", historicalKey);
    expect(alone.code).toBe(2);
    expect(alone.text).toMatch(/Chain: 31 links recomputed, through sequence 31\./u);
    expect(alone.text).toMatch(/Result: no problem found/u);
    expect(alone.text).toMatch(/1 signed by a trusted key/u);
    const anchored = await verifyExport(
      historical,
      "--public-key",
      historicalKey,
      "--anchors",
      historical,
    );
    expect(anchored.code).toBe(0);
    expect(anchored.text).toMatch(
      /export.jsonl \(export\): 1 checkpoint\(s\), newest 31 .*matches the chain, verifies through sequence 31/u,
    );
    expect(await sha256(historical)).toBe(HISTORICAL_SHA256);
  });

  it("is accepted as an anchor by the reader audit:verify --anchors uses, though its first link holds U+2028", async () => {
    const supplied = await loadSuppliedEvidence({ anchorPaths: [historical] });
    expect(supplied.problems).toEqual([]);
    expect(supplied.anchors).toHaveLength(1);
    expect(supplied.anchors[0]).toMatchObject({
      kind: "export",
      file: { installationId: "0df1758a-3f5d-4911-b61d-ca06cc28b998", signingKeys: [] },
    });
    expect(supplied.anchors[0]?.file.checkpoints.map((c) => c.seq)).toEqual(["31"]);
  });

  it("rewritten by this release's serializer, has identical records, canonical bytes, hashes, links, and signature, and differs only by the escapes", async () => {
    const original = (await readFile(historical, "utf8")).split("\n").filter((line) => line !== "");
    const rewritten = original.map((line) =>
      serializeSecurityAuditExportLine(parseSecurityAuditExportLine(line)),
    );
    const text = rewritten.join("");
    expect(text).not.toMatch(/[\u2028\u2029]/u);
    expect(text.split("\\u2028")).toHaveLength(5);
    expect(text.split("\\u2029")).toHaveLength(5);
    // Byte for byte the same, but for each escape, which is the character it stands for.
    expect(text.replaceAll("\\u2028", "\u2028").replaceAll("\\u2029", "\u2029")).toBe(
      `${original.join("\n")}\n`,
    );
    for (const [index, line] of original.entries()) {
      const before = parseSecurityAuditExportLine(line);
      const after = parseSecurityAuditExportLine(rewritten[index] as string);
      expect(after, `line ${index + 1}`).toEqual(before);
      if (
        before.type === "link" &&
        before.record !== null &&
        after.type === "link" &&
        after.record !== null
      ) {
        expect(canonicalJson(after.record)).toBe(canonicalJson(before.record));
        expect(securityAuditCanonicalRecordHash(after.record).toString("hex")).toBe(
          before.recordHash,
        );
      }
    }
    const { file } = await written(text);
    const before = await verifyExport(
      historical,
      "--public-key",
      historicalKey,
      "--anchors",
      historical,
    );
    const after = await verifyExport(file, "--public-key", historicalKey, "--anchors", file);
    expect(after.code).toBe(0);
    // The same report, but for the anchor's file name.
    expect(after.text.replaceAll(path.basename(file), "X")).toBe(
      before.text.replaceAll("export.jsonl", "X"),
    );
    // And the earlier reader verifies the rewritten one too: an export written now stays readable by it.
    const earlier = await verifiedByEarlierReader(file, {});
    expect(earlier.linksChecked).toBe(31);
    expect(earlier.findings).toEqual([]);
  });
});

describe("historical and new exports through both readers (#274)", () => {
  const cases: Record<string, readonly string[]> = {
    "raw U+2028": ["a\u2028b", "plain"],
    "raw U+2029": ["a\u2029b", "plain"],
    both: ["a\u2028\u2029b", "c\u2029\u2028d", "plain"],
    "neither (an ordinary export)": ["plain", "other"],
  };
  for (const [name, targets] of Object.entries(cases)) {
    for (const [ending, label] of [
      ["\n", "LF"],
      ["\r\n", "CRLF"],
    ] as const) {
      for (const [finalEnding, final] of [
        [ending, "a final line ending"],
        ["", "no final line ending"],
      ] as const) {
        it(`${name}, ${label}, ${final}: an export written before #274 and one written now both verify, and load as anchors`, async () => {
          for (const [serialize, era] of [
            [releasedLine, "before #274"],
            [serializeSecurityAuditExportLine, "now"],
          ] as const) {
            const { file, pub } = await written(
              exportText(targets, serialize, ending, finalEnding),
            );
            const report = await verifyExport(file, "--public-key", pub, "--anchors", file);
            expect(report.code, `${era}: ${report.text}`).toBe(0);
            expect(report.text).toMatch(
              new RegExp(`Chain: ${targets.length} links recomputed`, "u"),
            );
            const supplied = await loadSuppliedEvidence({ anchorPaths: [file] });
            expect(supplied.problems, era).toEqual([]);
            expect(
              supplied.anchors[0]?.file.checkpoints.map((c) => c.seq),
              era,
            ).toEqual([String(targets.length)]);
          }
        });
      }
    }
  }

  it("writes the escapes only where a separator was, and an ordinary export byte for byte as before", () => {
    const ordinary = exportText(["plain", "other"], serializeSecurityAuditExportLine);
    expect(ordinary).toBe(exportText(["plain", "other"], releasedLine));
    const separated = exportText(["a\u2028b\u2029c"], serializeSecurityAuditExportLine);
    expect(separated).not.toMatch(/[\u2028\u2029]/u);
    expect(separated).toBe(
      exportText(["a\u2028b\u2029c"], releasedLine)
        .replaceAll("\u2028", "\\u2028")
        .replaceAll("\u2029", "\\u2029"),
    );
  });

  it("measures the 1 MiB bound on the escaped text, as it is written", () => {
    const filler = "\u2028".repeat(Math.floor(SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES / 6));
    // Raw, it fits (3 bytes each); escaped, 6 bytes each, with the rest of the line it doesn't.
    expect(Buffer.byteLength(filler, "utf8")).toBeLessThan(SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES);
    expect(() =>
      serializeSecurityAuditExportLine({
        type: "header",
        installationId,
        exportedAt: filler,
        head: null,
      }),
    ).toThrow(/export-line-too-large/u);
  });
});

describe("what stays refused, through both readers (#274)", () => {
  const good = () => exportText(["a\u2028b", "plain"], releasedLine);
  const header = (padding: number) =>
    `${JSON.stringify({
      type: "header",
      format: SECURITY_AUDIT_EXPORT_FORMAT,
      chain: SECURITY_AUDIT_CHAIN_VERSION,
      installationId,
      exportedAt: "2026-11-28T11:00:00.000Z",
      head: null,
    }).slice(0, -1)}${" ".repeat(padding)}}`;

  async function both(text: string | Uint8Array) {
    const { file, pub } = await written(text);
    const report = await verifyExport(file, "--public-key", pub, "--anchors", file);
    const supplied = await loadSuppliedEvidence({ anchorPaths: [file] });
    return { anchor: supplied.problems.map((p) => p.code), code: report.code, text: report.text };
  }

  it("refuses malformed JSON and a malformed record, as before", async () => {
    const lines = good().split("\n");
    const broken = await both([lines[0], "{not json", ...lines.slice(1)].join("\n"));
    expect(broken.code).toBe(1);
    expect(broken.text).toMatch(/cannot be verified: .*\(export-line-invalid\)/u);
    expect(broken.anchor).toEqual(["export-line-invalid"]);
    const unknownField = await both(good().replace('{"type":"link",', '{"type":"link","extra":1,'));
    expect(unknownField.code).toBe(1);
    expect(unknownField.anchor).toEqual(["export-line-invalid"]);
  });

  it("finds an altered record, as before, and its anchor stays usable: an anchor holds no records", async () => {
    const altered = await both(good().replace('"how":"database"', '"how":"altered"'));
    expect(altered.code).toBe(1);
    expect(altered.text).toMatch(/altered/iu);
    expect(altered.anchor).toEqual([]);
  });

  it("reports a truncated export as cut short, as before", async () => {
    const lines = good().split("\n");
    const truncated = await both(lines.slice(0, -2).join("\n"));
    expect(truncated.code).toBe(1);
    expect(truncated.text).toMatch(/no end line/u);
  });

  it("accepts a line of exactly 1 MiB and refuses one byte more, in both readers", async () => {
    const base = Buffer.byteLength(header(0), "utf8");
    const exact = `${header(SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES - base)}\n{"type":"end","links":0,"checkpoints":0,"signingKeys":0}\n`;
    expect(Buffer.byteLength(exact.split("\n")[0] as string, "utf8")).toBe(
      SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES,
    );
    const fits = await both(exact);
    expect(fits.text).not.toMatch(/too-large|cannot be verified|cannot be read/u);
    expect(fits.text).toMatch(/Result: no problem found/u);
    expect(fits.anchor).toEqual([]);
    const over = await both(exact.replace("  }", "   }"));
    expect(over.code).toBe(1);
    expect(over.text).toMatch(/\(export-line-too-large\)/u);
    expect(over.anchor).toEqual(["export-line-too-large"]);
  });

  it("reports an unreadable file as unreadable, never as malformed", async () => {
    const made = await directory();
    const folder = path.join(made, "not-a-file");
    await mkdir(folder);
    const report = await verifyExport(folder);
    expect(report).toMatchObject({ code: 1, text: "The export cannot be read." });
    expect((await loadSuppliedEvidence({ anchorPaths: [folder] })).problems).toEqual([
      { code: "cannot-open", label: "not-a-file" },
    ]);
  });

  it("refuses malformed UTF-8, which the earlier reader turned into U+FFFD and could accept", async () => {
    // In the link's retention class, which no hash covers and only its length is checked: the
    // earlier reader's substitution made it acceptable evidence.
    const text = exportText(["plain"], releasedLine);
    const at = Buffer.from(text, "utf8").indexOf(Buffer.from('"retentionClass":"administrative"'));
    const bytes = Buffer.from(text, "utf8");
    bytes[at + '"retentionClass":"'.length] = 0xff;
    const { file, pub } = await written(bytes);
    const earlier = await verifiedByEarlierReader(file, {});
    expect(earlier.findings).toEqual([]);
    expect(earlier.assurance.state).not.toBe("problem-found");
    const now = await both(bytes);
    expect(now.code).toBe(1);
    expect(now.text).toMatch(/\(export-line-invalid\)/u);
    expect(now.anchor).toEqual(["export-line-invalid"]);
    void pub;
  });

  it("refuses a malformed byte inside a hashed record as malformed, where the earlier reader found it altered", async () => {
    // Both refuse it, and neither verifies it; what changes is the report: the whole file is now
    // refused as malformed, rather than one record reported as altered at its sequence number.
    const text = exportText(["plain", "other"], releasedLine);
    const bytes = Buffer.from(text, "utf8");
    const at = bytes.indexOf(Buffer.from('"how":"database"'));
    bytes[at + '"how":"'.length] = 0xff;
    const { file } = await written(bytes);
    const earlier = await verifiedByEarlierReader(file, {});
    expect(earlier.counts.altered).toBe(1);
    expect(earlier.findings.map((finding) => finding.kind)).toEqual(["altered"]);
    const now = await both(bytes);
    expect(now.code).toBe(1);
    expect(now.text).toMatch(/cannot be verified: .*\(export-line-invalid\)/u);
  });

  it("reads no further than an anchor needs: what follows its first link is never decoded", async () => {
    const lines = good().split("\n");
    const tail = Buffer.concat([
      Buffer.from(`${lines.slice(0, 3).join("\n")}\n`),
      Buffer.from([0xff, 0x0a]),
    ]);
    expect(
      (await loadSuppliedEvidence({ anchorPaths: [(await written(tail)).file] })).problems,
    ).toEqual([]);
  });

  it("takes an anchor input's digest only when asked, from the one pass that parsed it: an export's every byte, to its end", async () => {
    // What follows the first link is never decoded. For audit:suspect-key, which records the digest,
    // it is read through the same descriptor (several read chunks here), so the digest is of the
    // very bytes checked; the verifiers ask for no digest, and read no further than the first link.
    const lines = good().split("\n");
    const tail = Buffer.concat([
      Buffer.from(`${lines.slice(0, 3).join("\n")}\n`),
      Buffer.from([0xff, 0x0a]),
      Buffer.alloc(200_000, 0x61),
    ]);
    const anchorPaths = [(await written(tail)).file, historical];
    const recorded = await loadSuppliedEvidence({ anchorPaths, digests: true });
    expect(recorded.problems).toEqual([]);
    expect(recorded.anchorDigests).toEqual([
      createHash("sha256").update(tail).digest("hex"),
      HISTORICAL_SHA256,
    ]);
    const verified = await loadSuppliedEvidence({ anchorPaths });
    expect(verified.problems).toEqual([]);
    expect(verified.anchors).toEqual(recorded.anchors);
    expect(verified.anchorDigests).toBeUndefined();
  });

  it("opens an export given as an anchor without following a link, and never waits on a pipe", async () => {
    const made = await directory();
    const { file } = await written(good());
    await symlink(file, path.join(made, "linked.jsonl"));
    execFileSync("mkfifo", [path.join(made, "pipe.jsonl")]);
    const supplied = await loadSuppliedEvidence({
      anchorPaths: [path.join(made, "linked.jsonl"), path.join(made, "pipe.jsonl")],
      digests: true,
    });
    expect(supplied.anchors).toEqual([]);
    expect(supplied.anchorDigests).toEqual([]);
    expect(supplied.problems).toEqual([
      { code: "symbolic-link", label: "linked.jsonl" },
      { code: "cannot-open", label: "pipe.jsonl" },
    ]);
  });

  it("refuses CR used as a line separator, and U+2028 or U+2029 used as one between objects, which the earlier reader accepted", async () => {
    const text = exportText(["plain"], releasedLine);
    const crSeparated = text.replaceAll("\n", "\r");
    const { file } = await written(crSeparated);
    expect((await verifiedByEarlierReader(file, {})).findings).toEqual([]);
    const cr = await both(crSeparated);
    expect(cr.code).toBe(1);
    expect(cr.text).toMatch(/\(export-line-invalid\)/u);
    expect(cr.anchor).toEqual(["export-line-invalid"]);
    for (const separator of ["\u2028", "\u2029"]) {
      const lines = text.split("\n").filter((line) => line !== "");
      const joined = `${lines.slice(0, 2).join(separator)}\n${lines.slice(2).join("\n")}\n`;
      const earlier = await verifiedByEarlierReader((await written(joined)).file, {});
      expect(earlier.findings).toEqual([]);
      const now = await both(joined);
      expect(now.code).toBe(1);
      expect(now.text).toMatch(/\(export-line-invalid\)/u);
      expect(now.anchor).toEqual(["export-line-invalid"]);
    }
  });
});
