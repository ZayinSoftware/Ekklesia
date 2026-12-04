import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type InstallationReportProblem,
  type InstallationReportReading,
  parseInstallationReport,
  readInstallationReportFile,
  type StorageEncryptionLocation,
  type StorageEncryptionSection,
  storageEncryptionSummary,
} from "../src/diagnostics/installation-report.js";
import {
  storageEncryptionCheck,
  unreadableStorageEncryptionCheck,
} from "../src/diagnostics/storage-encryption-check.js";

/**
 * Doctor's `storage.encryption` (ADR 0102 §16, slice S10b; decision D1): the installer's last recorded
 * inspection, in ADR 0103 §3's terms. A pass only when every local location is confirmed, a warning
 * otherwise or when the report can't be used, skipped without one, and never a failure.
 */

const DETECTED_AT = "2026-12-04T03:00:00Z";

const CONFIRMED: readonly StorageEncryptionLocation[] = [
  { id: "docker", result: "detected", detail: "dm-crypt" },
  { id: "configuration", result: "detected", detail: "zfs-native" },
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
  { id: "backup-share", result: "cannot-be-confirmed", detail: "not-local" },
];

function reading(
  locations: readonly StorageEncryptionLocation[] = CONFIRMED,
): InstallationReportReading {
  const section: StorageEncryptionSection = {
    detectedAt: DETECTED_AT,
    locations,
    summary: storageEncryptionSummary(locations),
  };
  return { kind: "read", report: { storageEncryption: section, version: 1 } };
}

function replace(
  id: StorageEncryptionLocation["id"],
  entry: Omit<StorageEncryptionLocation, "id">,
): StorageEncryptionLocation[] {
  return CONFIRMED.map((existing) => (existing.id === id ? { id, ...entry } : existing));
}

describe("storage.encryption", () => {
  it("passes when every local location is confirmed, detected or independently verified", () => {
    const check = storageEncryptionCheck(reading());
    expect(check).toMatchObject({
      id: "storage.encryption",
      status: "pass",
      summary: "Storage encryption confirmed at every local location (last recorded inspection)",
    });
    expect(check.details).toEqual([
      "As the installer last recorded it, at 2026-12-04T03:00:00Z. Doctor does not examine the host's storage itself. Run the installer again on the host for a fresh inspection.",
      "Docker's data root and the database and object-storage volumes: verified, detected (dm-crypt).",
      "Configuration directory: verified, detected (ZFS native encryption).",
      `Data directory: operator-confirmed, independently verified by A. Operator, recorded 2026-12-03T22:15:00Z, how: "Encryption at rest shown on in the hypervisor's console". The host saw a disk inside a virtual machine. This is the operator's attestation; Ekklesia has not checked it.`,
      "Audit signing key's directory: verified, detected (more than one encryption layer).",
      "Swap: verified, detected (swap is off).",
      "Backup share: not counted (not on this host, so it is never confirmed from here; it holds only encrypted backups).",
      "Summary, the weakest local result: confirmed.",
    ]);
  });

  it("warns, never fails, on each weaker result, in ADR 0103's terms", () => {
    const vm = storageEncryptionCheck(
      reading(replace("docker", { result: "cannot-be-confirmed", detail: "virtual-machine" })),
    );
    expect(vm.status).toBe("warning");
    expect(vm.summary).toBe(
      "Storage encryption: 1 of 5 local locations not confirmed (last recorded inspection)",
    );
    expect(vm.details).toContain(
      "Docker's data root and the database and object-storage volumes: unverified, cannot be confirmed (a disk inside a virtual machine).",
    );
    expect(vm.details).toContain("Summary, the weakest local result: cannot be confirmed.");
    expect(vm.details.at(-1)).toMatch(
      /^A warning for the installation's operator, never a failure/u,
    );

    const plain = storageEncryptionCheck(
      reading(replace("swap", { result: "not-encrypted", detail: "no-encryption-layer" })),
    );
    expect(plain.status).toBe("warning");
    expect(plain.details).toContain("Swap: not encrypted (a local disk with no encryption layer).");
    expect(plain.details).toContain("Summary, the weakest local result: not encrypted.");
  });

  it("reports a mixed layout location by location, with the weakest as its summary", () => {
    const locations = CONFIRMED.map((entry): StorageEncryptionLocation => {
      if (entry.id === "docker")
        return { id: "docker", result: "not-encrypted", detail: "no-encryption-layer" };
      if (entry.id === "data")
        return { id: "data", result: "cannot-be-confirmed", detail: "network-filesystem" };
      return entry;
    });
    const check = storageEncryptionCheck(reading(locations));
    expect(check.status).toBe("warning");
    expect(check.summary).toBe(
      "Storage encryption: 2 of 5 local locations not confirmed (last recorded inspection)",
    );
    expect(check.details).toContain(
      "Configuration directory: verified, detected (ZFS native encryption).",
    );
    expect(check.details).toContain(
      "Data directory: unverified, cannot be confirmed (a network file system).",
    );
    expect(check.details).toContain("Summary, the weakest local result: not encrypted.");
  });

  it("never counts the backup share, which is not on this host", () => {
    for (const detail of ["not-local", "not-configured"] as const) {
      const check = storageEncryptionCheck(
        reading(replace("backup-share", { result: "cannot-be-confirmed", detail })),
      );
      expect(check.status).toBe("pass");
    }
  });

  it("is skipped when no report is configured", () => {
    expect(storageEncryptionCheck({ kind: "not-configured" })).toEqual({
      details: [
        "No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer writes one when it inspects the host; a manual deployment has none.",
        "Doctor does not examine the host's storage itself.",
      ],
      id: "storage.encryption",
      status: "skipped",
      summary: "Storage encryption not recorded",
    });
  });

  it("warns, never passes, on a report it can't use, and shows nothing from it", () => {
    const problems: InstallationReportProblem[] = [
      "not-absolute",
      "missing",
      "not-a-file",
      "too-large",
      "unreadable",
      "not-json",
      "wrong-format",
      "unsupported-version",
      "invalid",
    ];
    for (const problem of problems) {
      const check = storageEncryptionCheck({ kind: "unreadable", problem });
      expect(check.status, problem).toBe("warning");
      expect(check.summary).toBe("Storage encryption: no usable recorded inspection");
      expect(check.details).toContain("Nothing in it is shown or relied on.");
    }
    expect(
      storageEncryptionCheck({ kind: "unreadable", problem: "invalid", rule: "summary" }).details,
    ).toContain("Its summary is not the weakest of its locations' results.");
    expect(storageEncryptionCheck({ kind: "read", report: { version: 1 } })).toMatchObject({
      details: [
        "The installation report holds no storage-encryption inspection.",
        "Doctor does not examine the host's storage itself. Run the installer again on the host for a fresh inspection.",
      ],
      status: "warning",
    });
    expect(unreadableStorageEncryptionCheck().status).toBe("warning");
  });

  it("never reports a malformed report's confirmations, even one that claims everything is confirmed", () => {
    // A report claiming a confirmation over a failed inspection: its own summary says confirmed.
    const value = {
      format: "ekklesia-installation-report",
      version: 1,
      storageEncryption: {
        detectedAt: DETECTED_AT,
        summary: "confirmed",
        locations: CONFIRMED.map((entry) =>
          entry.id === "docker"
            ? {
                id: "docker",
                result: "independently-verified",
                detail: "detection-failed",
                confirmation: { by: "Someone", how: "Before", confirmedAt: "2026-11-01T00:00:00Z" },
              }
            : entry,
        ),
      },
    };
    const check = storageEncryptionCheck(parseInstallationReport(value));
    expect(check.status).toBe("warning");
    expect(JSON.stringify(check)).not.toContain("Someone");
  });
});

describe("storage.encryption, read from a file", () => {
  let directory: string | undefined;
  afterEach(async () => {
    if (directory !== undefined) await rm(directory, { force: true, recursive: true });
    directory = undefined;
  });

  it("never prints the report's path or any of a broken report's contents", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "private-mount-7c1e-"));
    const leaks = [
      // A path and a device name where a detail belongs.
      { id: "docker", result: "detected", detail: "/dev/mapper/secret-volume-7c1e" },
      // A credential where a location belongs.
      { id: "postgres://owner:hunter2@db/ekklesia", result: "detected", detail: "dm-crypt" },
    ];
    for (const [index, leak] of leaks.entries()) {
      const file = path.join(directory, `report-${index}.json`);
      await writeFile(
        file,
        JSON.stringify({
          format: "ekklesia-installation-report",
          version: 1,
          storageEncryption: {
            detectedAt: DETECTED_AT,
            summary: "confirmed",
            locations: [leak, ...CONFIRMED.slice(1)],
          },
        }),
      );
      const check = storageEncryptionCheck(await readInstallationReportFile(file));
      expect(check.status).toBe("warning");
      const printed = JSON.stringify(check);
      expect(printed).not.toContain("7c1e");
      expect(printed).not.toContain("hunter2");
      expect(printed).not.toContain(directory);
    }
    const missing = storageEncryptionCheck(
      await readInstallationReportFile(path.join(directory, "absent.json")),
    );
    expect(missing.status).toBe("warning");
    expect(JSON.stringify(missing)).not.toContain("7c1e");
  });
});
