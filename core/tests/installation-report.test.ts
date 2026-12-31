import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONFIRMATION_BY_MAX_LENGTH,
  CONFIRMATION_HOW_MAX_LENGTH,
  INSTALLATION_REPORT_MAX_BYTES,
  type InstallationReportReading,
  parseInstallationReport,
  readInstallationReportFile,
  STORAGE_ENCRYPTION_LOCATIONS,
  type StorageEncryptionLocation,
} from "../src/diagnostics/installation-report.js";

/**
 * The installation report's reader (ADR 0102 §3, §16; slice S10b): one strict, versioned format that
 * the installer writes and Doctor reads. Every rule that makes a report unusable is proved here, and
 * so is every way the file itself can be wrong, so `storage.encryption` can never pass on a report
 * that broke one.
 */

const DETECTED_AT = "2026-12-04T03:00:00Z";

type Entry = Record<string, unknown>;

/** A report whose every local location is confirmed: four detected, and the data directory
 * independently verified by its operator. */
function report(locations: Entry[] = baseLocations(), extra: Entry = {}): Entry {
  return {
    format: "ekklesia-installation-report",
    version: 1,
    storageEncryption: {
      detectedAt: DETECTED_AT,
      summary: "confirmed",
      locations,
      ...extra,
    },
  };
}

function baseLocations(): Entry[] {
  return [
    { id: "docker", result: "detected", detail: "dm-crypt" },
    { id: "configuration", result: "detected", detail: "dm-crypt" },
    {
      id: "data",
      result: "independently-verified",
      detail: "virtual-machine",
      confirmation: {
        by: "A. Operator",
        how: "Encryption at rest shown on in the hypervisor's console",
        confirmedAt: "2026-12-03T22:15:00Z",
      },
    },
    { id: "audit-key", result: "detected", detail: "several" },
    { id: "swap", result: "detected", detail: "swap-off" },
    { id: "backup-share", result: "cannot-be-confirmed", detail: "not-configured" },
  ];
}

/** The base report with one location replaced. */
function withLocation(id: string, entry: Entry, summary?: string): Entry {
  const locations = baseLocations().map((existing) =>
    existing.id === id ? { id, ...entry } : existing,
  );
  return report(locations, summary === undefined ? {} : { summary });
}

function unreadable(reading: InstallationReportReading) {
  expect(reading.kind).toBe("unreadable");
  return reading as Extract<InstallationReportReading, { kind: "unreadable" }>;
}

describe("the installation report's format", () => {
  it("reads a valid report, in the locations' own order", () => {
    const shuffled = baseLocations().reverse();
    const reading = parseInstallationReport(report(shuffled));
    expect(reading.kind).toBe("read");
    const section = (reading as Extract<InstallationReportReading, { kind: "read" }>).report
      .storageEncryption;
    expect(section?.detectedAt).toBe(DETECTED_AT);
    expect(section?.summary).toBe("confirmed");
    expect(section?.locations.map((entry) => entry.id)).toEqual([...STORAGE_ENCRYPTION_LOCATIONS]);
    const data = section?.locations.find(
      (entry) => entry.id === "data",
    ) as StorageEncryptionLocation;
    expect(data.confirmation).toEqual({
      by: "A. Operator",
      confirmedAt: "2026-12-03T22:15:00Z",
      how: "Encryption at rest shown on in the hypervisor's console",
    });
  });

  it("reads a report with no storage-encryption section as one without it", () => {
    const reading = parseInstallationReport({ format: "ekklesia-installation-report", version: 1 });
    expect(reading).toEqual({ kind: "read", report: { version: 1 } });
  });

  it("reads every section side by side, in the order the installer writes them", () => {
    // deploy/ekklesia-install's report_content: storage encryption, backups, certificates, the managed
    // proxy's, and the remote proxy's last. Each section's own rules are proved beside its Doctor check.
    const certificates = {
      inspectedAt: DETECTED_AT,
      authority: {
        state: "valid",
        notBefore: "2026-12-01T00:00:00Z",
        notAfter: "2036-11-29T00:00:00Z",
        rotation: "none",
      },
      servers: [
        {
          id: "postgres",
          state: "valid",
          notBefore: DETECTED_AT,
          notAfter: "2029-03-09T03:00:00Z",
        },
        {
          id: "object-storage",
          state: "valid",
          notBefore: DETECTED_AT,
          notAfter: "2029-03-09T03:00:00Z",
        },
      ],
    };
    const remoteProxy = {
      verification: "unverified",
      listener: "closed",
      hold: null,
      checkedAt: DETECTED_AT,
      verifiedAt: null,
    };
    const managedProxy = {
      inspectedAt: DETECTED_AT,
      phase: "published",
      clientAddresses: "unverified",
      sites: [{ state: "valid", notBefore: DETECTED_AT, notAfter: "2027-03-04T03:00:00Z" }],
    };
    const reading = parseInstallationReport({
      ...report(),
      backups: { destination: "not-configured" },
      certificates,
      managedProxy,
      remoteProxy,
    });
    expect(reading.kind).toBe("read");
    const read = (reading as Extract<InstallationReportReading, { kind: "read" }>).report;
    expect(Object.keys(read)).toEqual([
      "version",
      "storageEncryption",
      "backups",
      "remoteProxy",
      "certificates",
      "managedProxy",
    ]);
    expect(read.backups).toEqual({ destination: "not-configured" });
    expect(read.certificates).toEqual(certificates);
    expect(read.managedProxy).toEqual(managedProxy);
    expect(read.remoteProxy).toEqual(remoteProxy);
  });

  it("refuses another file, and a version it does not read", () => {
    expect(unreadable(parseInstallationReport([])).problem).toBe("wrong-format");
    expect(unreadable(parseInstallationReport({ version: 1 })).problem).toBe("wrong-format");
    expect(
      unreadable(parseInstallationReport({ ...report(), format: "ekklesia-storage-encryption" }))
        .problem,
    ).toBe("wrong-format");
    for (const version of [2, 0, "1", 1.5, null]) {
      expect(unreadable(parseInstallationReport({ ...report(), version })).problem).toBe(
        "unsupported-version",
      );
    }
  });

  it("refuses an unknown key anywhere, and a missing one", () => {
    const cases: Entry[] = [
      { ...report(), extra: true },
      report(baseLocations(), { identity: "sha256:00" }),
      withLocation("docker", { result: "detected", detail: "dm-crypt", path: "/var/lib/docker" }),
      withLocation("docker", { result: "detected" }),
      report("not an array" as unknown as Entry[]),
      withLocation("data", {
        result: "independently-verified",
        detail: "virtual-machine",
        confirmation: {
          by: "A. Operator",
          how: "Console",
          confirmedAt: "2026-12-03T22:15:00Z",
          device: "sdb",
        },
      }),
    ];
    for (const value of cases) {
      const reading = unreadable(parseInstallationReport(value));
      expect([reading.problem, reading.rule]).toEqual(["invalid", "structure"]);
    }
    const noDate = report();
    delete (noDate.storageEncryption as Entry).detectedAt;
    expect(unreadable(parseInstallationReport(noDate)).rule).toBe("structure");
  });

  it("requires every location exactly once, and no other", () => {
    expect(unreadable(parseInstallationReport(report(baseLocations().slice(1)))).rule).toBe(
      "location-missing",
    );
    const repeated = [...baseLocations(), { id: "swap", result: "detected", detail: "swap-off" }];
    expect(unreadable(parseInstallationReport(report(repeated))).rule).toBe("location-repeated");
    const unknown = [...baseLocations(), { id: "root", result: "detected", detail: "dm-crypt" }];
    expect(unreadable(parseInstallationReport(report(unknown))).rule).toBe("location-unknown");
  });

  it("refuses a result that contradicts what the inspection found", () => {
    const contradictions: [string, Entry][] = [
      ["docker", { result: "detected", detail: "no-encryption-layer" }],
      ["docker", { result: "detected", detail: "virtual-machine" }],
      ["docker", { result: "not-encrypted", detail: "virtual-machine" }],
      ["docker", { result: "not-encrypted", detail: "dm-crypt" }],
      ["docker", { result: "cannot-be-confirmed", detail: "dm-crypt" }],
      ["docker", { result: "cannot-be-confirmed", detail: "no-encryption-layer" }],
      ["docker", { result: "cannot-be-confirmed", detail: "not-local" }],
      ["docker", { result: "encrypted", detail: "dm-crypt" }],
      ["docker", { result: "detected", detail: "luks" }],
      // Only swap can be off.
      ["data", { result: "detected", detail: "swap-off" }],
      // The backup share is never inspected from this host, so it is never confirmed or counted.
      ["backup-share", { result: "detected", detail: "dm-crypt" }],
      ["backup-share", { result: "cannot-be-confirmed", detail: "network-filesystem" }],
    ];
    for (const [id, entry] of contradictions) {
      expect(unreadable(parseInstallationReport(withLocation(id, entry))).rule, id).toBe("result");
    }
  });

  it("accepts each result with the details its inspection can give", () => {
    const accepted: [string, Entry, string][] = [
      ["docker", { result: "detected", detail: "zfs-native" }, "confirmed"],
      ["data", { result: "detected", detail: "memory-only" }, "confirmed"],
      ["docker", { result: "not-encrypted", detail: "no-encryption-layer" }, "not-encrypted"],
      [
        "docker",
        { result: "cannot-be-confirmed", detail: "network-filesystem" },
        "cannot-be-confirmed",
      ],
      [
        "docker",
        { result: "cannot-be-confirmed", detail: "detection-failed" },
        "cannot-be-confirmed",
      ],
      ["swap", { result: "cannot-be-confirmed", detail: "unreadable" }, "cannot-be-confirmed"],
      ["backup-share", { result: "cannot-be-confirmed", detail: "not-local" }, "confirmed"],
    ];
    for (const [id, entry, summary] of accepted) {
      expect(
        parseInstallationReport(withLocation(id, entry, summary)).kind,
        `${id} ${entry.detail}`,
      ).toBe("read");
    }
  });

  it("holds an independent verification only with its record, and only over storage that was judged", () => {
    const record = { by: "A. Operator", how: "Checked", confirmedAt: "2026-12-03T22:15:00Z" };
    // A self-encrypting drive: the host sees a plain local disk, and the operator verified it.
    expect(
      parseInstallationReport(
        withLocation("docker", {
          result: "independently-verified",
          detail: "no-encryption-layer",
          confirmation: record,
        }),
      ).kind,
    ).toBe("read");
    const refused: Entry[] = [
      { result: "independently-verified", detail: "virtual-machine" },
      { result: "detected", detail: "dm-crypt", confirmation: record },
      { result: "cannot-be-confirmed", detail: "virtual-machine", confirmation: record },
      { result: "not-encrypted", detail: "no-encryption-layer", confirmation: record },
    ];
    for (const entry of refused) {
      expect(unreadable(parseInstallationReport(withLocation("docker", entry))).rule).toBe(
        "confirmation",
      );
    }
    // A failed inspection never keeps an earlier confirmation: there is nothing to bind it to.
    for (const detail of ["unreadable", "missing", "inside-container", "detection-failed"]) {
      expect(
        unreadable(
          parseInstallationReport(
            withLocation("docker", {
              result: "independently-verified",
              detail,
              confirmation: record,
            }),
          ),
        ).rule,
        detail,
      ).toBe("result");
    }
  });

  it("keeps the confirmation's date apart from the inspection's, and never after it", () => {
    const at = (confirmedAt: string) =>
      withLocation("data", {
        result: "independently-verified",
        detail: "virtual-machine",
        confirmation: { by: "A. Operator", how: "Checked", confirmedAt },
      });
    expect(parseInstallationReport(at(DETECTED_AT)).kind).toBe("read");
    expect(unreadable(parseInstallationReport(at("2026-12-04T03:00:01Z"))).rule).toBe(
      "confirmation",
    );
    expect(unreadable(parseInstallationReport(at("2026-12-04 03:00:00"))).rule).toBe(
      "confirmation",
    );
  });

  it("accepts an operator's words only as one printable line within its length", () => {
    const by = (value: unknown, how: unknown = "Checked") =>
      withLocation("data", {
        result: "independently-verified",
        detail: "virtual-machine",
        confirmation: { by: value, how, confirmedAt: "2026-12-03T22:15:00Z" },
      });
    expect(parseInstallationReport(by("Ünïcode Operatör")).kind).toBe("read");
    expect(parseInstallationReport(by("x".repeat(120), "y".repeat(500))).kind).toBe("read");
    for (const [value, how] of [
      ["", "Checked"],
      [" A. Operator", "Checked"],
      ["A. Operator\n", "Checked"],
      ["A.\u001b[2JOperator", "Checked"],
      ["A. ‮Operator", "Checked"],
      ["A.​Operator", "Checked"],
      ["A. Operator", "line one line two"],
      ["A. Operator", "tab\there"],
      ["x".repeat(121), "Checked"],
      ["A. Operator", "y".repeat(501)],
      [42, "Checked"],
    ] as const) {
      expect(unreadable(parseInstallationReport(by(value, how))).rule, JSON.stringify(value)).toBe(
        "confirmation",
      );
    }
  });

  it("accepts only a real UTC time to the second as the inspection's date", () => {
    for (const detectedAt of [
      "2026-12-04T03:00:00+00:00",
      "2026-12-04T03:00:00.123Z",
      "2026-02-30T03:00:00Z",
      "2026-12-04T24:00:00Z",
      "2026-12-04",
      "",
      1_764_817_200,
    ]) {
      expect(
        unreadable(parseInstallationReport(report(baseLocations(), { detectedAt }))).rule,
        String(detectedAt),
      ).toBe("timestamp");
    }
  });

  it("recomputes the summary from the locations, and refuses one that disagrees", () => {
    const vm = { result: "cannot-be-confirmed", detail: "virtual-machine" };
    expect(unreadable(parseInstallationReport(withLocation("docker", vm))).rule).toBe("summary");
    expect(parseInstallationReport(withLocation("docker", vm, "cannot-be-confirmed")).kind).toBe(
      "read",
    );
    // Not encrypted is weaker than cannot be confirmed.
    const mixed = baseLocations().map((entry) =>
      entry.id === "docker"
        ? { id: "docker", ...vm }
        : entry.id === "swap"
          ? { id: "swap", result: "not-encrypted", detail: "no-encryption-layer" }
          : entry,
    );
    expect(
      unreadable(parseInstallationReport(report(mixed, { summary: "cannot-be-confirmed" }))).rule,
    ).toBe("summary");
    expect(parseInstallationReport(report(mixed, { summary: "not-encrypted" })).kind).toBe("read");
    // The backup share never counts.
    expect(
      parseInstallationReport(
        withLocation(
          "backup-share",
          { result: "cannot-be-confirmed", detail: "not-local" },
          "confirmed",
        ),
      ).kind,
    ).toBe("read");
  });
});

describe("reading the installation report's file", () => {
  let directory: string | undefined;
  afterEach(async () => {
    if (directory !== undefined) await rm(directory, { force: true, recursive: true });
    directory = undefined;
  });
  async function file(name: string, content: string | Buffer): Promise<string> {
    directory ??= await mkdtemp(path.join(tmpdir(), "installation-report-"));
    const target = path.join(directory, name);
    await writeFile(target, content);
    return target;
  }

  it("is not configured when the variable is unset or blank", async () => {
    expect(await readInstallationReportFile(undefined)).toEqual({ kind: "not-configured" });
    expect(await readInstallationReportFile("")).toEqual({ kind: "not-configured" });
    expect(await readInstallationReportFile("  ")).toEqual({ kind: "not-configured" });
  });

  it("reads a valid file", async () => {
    const reading = await readInstallationReportFile(
      await file("report.json", JSON.stringify(report())),
    );
    expect(reading.kind).toBe("read");
  });

  it("refuses a relative path, a missing file, a directory and a named pipe, without blocking", async () => {
    expect(unreadable(await readInstallationReportFile("report.json")).problem).toBe(
      "not-absolute",
    );
    directory = await mkdtemp(path.join(tmpdir(), "installation-report-"));
    expect(
      unreadable(await readInstallationReportFile(path.join(directory, "absent.json"))).problem,
    ).toBe("missing");
    expect(
      unreadable(await readInstallationReportFile(path.join(directory, "absent", "report.json")))
        .problem,
    ).toBe("missing");
    await mkdir(path.join(directory, "folder"));
    expect(
      unreadable(await readInstallationReportFile(path.join(directory, "folder"))).problem,
    ).toBe("not-a-file");
    const pipe = path.join(directory, "pipe");
    execFileSync("mkfifo", [pipe]);
    expect(unreadable(await readInstallationReportFile(pipe)).problem).toBe("not-a-file");
  });

  it("refuses a file over its limit unread", async () => {
    const padded = JSON.stringify(report()).padEnd(INSTALLATION_REPORT_MAX_BYTES + 1, " ");
    expect(
      unreadable(await readInstallationReportFile(await file("big.json", padded))).problem,
    ).toBe("too-large");
    const exactly = JSON.stringify(report()).padEnd(INSTALLATION_REPORT_MAX_BYTES, " ");
    expect((await readInstallationReportFile(await file("limit.json", exactly))).kind).toBe("read");
  });

  it("refuses anything that is not UTF-8 JSON", async () => {
    for (const [name, content] of [
      ["empty.json", ""],
      ["text.json", "storage: encrypted"],
      ["truncated.json", JSON.stringify(report()).slice(0, -10)],
      ["latin1.json", Buffer.from([0x7b, 0x22, 0xe9, 0x22, 0x3a, 0x31, 0x7d])],
    ] as const) {
      expect(
        unreadable(await readInstallationReportFile(await file(name, content))).problem,
        name,
      ).toBe("not-json");
    }
  });
});

describe("the report the installer builds (deploy/scripts/storage-encryption-report.sh)", () => {
  const renderer = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../deploy/scripts/storage-encryption-report.sh",
  );
  const inspected = "2026-12-04T10:00:00Z";
  const installation = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
  const host = `sha256:${"d".repeat(64)}`;
  const disk = `sha256:${"a".repeat(64)}`;
  let directory: string | undefined;
  afterEach(async () => {
    if (directory !== undefined) await rm(directory, { force: true, recursive: true });
    directory = undefined;
  });

  /** Builds the report from an inspection of `locations` (each `result`, `detail`; all on one disk),
   * the locations the installer excluded from it, and the recorded verifications, and reads it back
   * as Doctor does. */
  async function built(
    locations: Readonly<Record<string, readonly [string, string]>> | undefined,
    verifications = "",
    excluded: readonly (readonly [string, string])[] = [],
  ): Promise<{ reading: InstallationReportReading; summary: string }> {
    directory ??= await mkdtemp(path.join(tmpdir(), "installation-report-built-"));
    const lines = [`inspected ${inspected}`, `installation ${installation}`, `host ${host}`];
    for (const [id, detail] of excluded) lines.push(`excluded\t${id}\t${detail}`);
    if (locations !== undefined) {
      lines.push("format\tekklesia-storage-encryption\t1", "host\tvirtualization=vm\tcontainer=no");
      for (const [id, [result, detail]] of Object.entries(locations)) {
        lines.push(`evidence\t${id}\tfound`, `location\t${id}\t${result}\t${detail}\t${disk}`);
      }
      lines.push("summary\tcannot-be-confirmed");
    }
    await writeFile(path.join(directory, "inspection"), `${lines.join("\n")}\n`);
    await writeFile(path.join(directory, "verifications"), verifications);
    const output = execFileSync(
      "bash",
      [renderer, path.join(directory, "inspection"), path.join(directory, "verifications")],
      { encoding: "utf8" },
    ).split("\n");
    const json = output.find((line) => line.startsWith("report\t"))?.slice("report\t".length);
    const summary = output.find((line) => line.startsWith("summary\t"))?.slice("summary\t".length);
    return {
      reading: parseInstallationReport(JSON.parse(json ?? "")),
      summary: summary ?? "",
    };
  }

  function read(reading: InstallationReportReading) {
    expect(reading).toMatchObject({ kind: "read" });
    return (reading as Extract<InstallationReportReading, { kind: "read" }>).report;
  }

  const local = (result: string, detail: string) => ({
    docker: [result, detail] as const,
    configuration: [result, detail] as const,
    data: [result, detail] as const,
    "audit-key": [result, detail] as const,
    swap: ["detected", "swap-off"] as const,
  });

  it("is read, with the summary the installer showed, for every result an inspection gives", async () => {
    for (const [result, detail, summary] of [
      ["detected", "dm-crypt", "confirmed"],
      ["detected", "zfs-native", "confirmed"],
      ["not-encrypted", "no-encryption-layer", "not-encrypted"],
      ["cannot-be-confirmed", "virtual-disk", "cannot-be-confirmed"],
      ["cannot-be-confirmed", "inside-container", "cannot-be-confirmed"],
    ] as const) {
      const { reading, summary: shown } = await built(local(result, detail));
      expect(read(reading).storageEncryption?.summary, detail).toBe(summary);
      expect(shown, detail).toBe(summary);
    }
    // Locations the installer could not prove are this host's, or could not look into.
    const { reading } = await built(local("detected", "dm-crypt"), "", [
      ["docker", "unsupported"],
      ["data", "detection-failed"],
    ]);
    expect(read(reading).storageEncryption?.locations.slice(0, 3)).toEqual([
      { id: "docker", result: "cannot-be-confirmed", detail: "unsupported" },
      { id: "configuration", result: "detected", detail: "dm-crypt" },
      { id: "data", result: "cannot-be-confirmed", detail: "detection-failed" },
    ]);
  });

  it("is read when the inspection failed, with every location unjudged", async () => {
    const report = read((await built(undefined)).reading);
    expect(report.storageEncryption?.detectedAt).toBe(inspected);
    expect(report.storageEncryption?.locations.map((entry) => entry.detail)).toEqual([
      "detection-failed",
      "detection-failed",
      "detection-failed",
      "detection-failed",
      "detection-failed",
      "not-configured",
    ]);
  });

  it("is read with an operator's verification applied, at its limits and with quotes", async () => {
    const by = "x".repeat(CONFIRMATION_BY_MAX_LENGTH);
    const how = String.raw`The "Encryption" page shows C:\ as encrypted`.padEnd(
      CONFIRMATION_HOW_MAX_LENGTH,
      ".",
    );
    const { reading, summary } = await built(
      {
        ...local("detected", "dm-crypt"),
        data: ["cannot-be-confirmed", "virtual-machine"],
      },
      `data\trecorded\t${installation}\t${host}\t${disk}\t2026-12-04T09:00:00Z\t${by}\t${how}\n`,
    );
    const report = read(reading);
    expect(report.storageEncryption?.locations).toContainEqual({
      id: "data",
      result: "independently-verified",
      detail: "virtual-machine",
      confirmation: { by, how, confirmedAt: "2026-12-04T09:00:00Z" },
    });
    expect(report.storageEncryption?.summary).toBe("confirmed");
    expect(summary).toBe("confirmed");
  });
});
