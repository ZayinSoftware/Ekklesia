import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { backupStorageCheck } from "../src/diagnostics/backup-storage-check.js";
import {
  BACKUP_NOTE_MAX_LENGTH,
  BACKUP_PROTECTIONS,
  CONFIRMATION_BY_MAX_LENGTH,
  type InstallationReportReading,
  parseInstallationReport,
} from "../src/diagnostics/installation-report.js";

/**
 * The installation report's `backups` section and Doctor's `backup.storage` (ADR 0103 §3, §4; slice
 * S6a). The reader accepts the section only whole, as the installer writes it; the check reports
 * Ekklesia's own transport as verified or a failure, and every operator protection as
 * operator-confirmed, known absent or unverified, never verified. The installer's own writer is run
 * at the end, so the two can't drift apart.
 */

type Entry = Record<string, unknown>;

const CHECKED_AT = "2026-12-06T02:00:00Z";
const RECORDED_AT = "2026-12-05T18:00:00Z";

function confirmed(id: string, note = "Snapshots the share's account cannot delete"): Entry {
  return { id, state: "operator-confirmed", recordedAt: RECORDED_AT, by: "A. Operator", note };
}

function protections(states: Readonly<Record<string, Entry>> = {}): Entry[] {
  return BACKUP_PROTECTIONS.map((id) => states[id] ?? confirmed(id));
}

function report(backups: unknown): Entry {
  return { format: "ekklesia-installation-report", version: 1, backups };
}

function share(extra: Entry = {}): Entry {
  return {
    destination: "share",
    transport: { state: "encrypted", checkedAt: CHECKED_AT },
    protections: protections(),
    ...extra,
  };
}

function rule(reading: InstallationReportReading): string | undefined {
  expect(reading.kind).toBe("unreadable");
  return (reading as { rule?: string }).rule;
}

describe("the report's backups section", () => {
  it("reads a configured share, its transport and every protection in order", () => {
    const reading = parseInstallationReport(
      report(
        share({
          protections: protections({
            "deletion-protection": { id: "deletion-protection", state: "unverified" },
            capacity: {
              id: "capacity",
              state: "known-absent",
              recordedAt: RECORDED_AT,
              by: "A. Operator",
              note: 'No quota on the backup\'s shared drive; "free space" is watched',
            },
          }),
        }),
      ),
    );
    expect(reading).toMatchObject({
      kind: "read",
      report: {
        backups: {
          destination: "share",
          transport: { state: "encrypted", checkedAt: CHECKED_AT },
        },
      },
    });
    const backups = (reading as Extract<InstallationReportReading, { kind: "read" }>).report
      .backups as Extract<
      NonNullable<Extract<InstallationReportReading, { kind: "read" }>["report"]["backups"]>,
      { destination: "share" }
    >;
    expect(backups.protections.map((entry) => [entry.id, entry.state])).toEqual([
      ["storage-security", "operator-confirmed"],
      ["deletion-protection", "unverified"],
      ["redundancy", "operator-confirmed"],
      ["offsite-retention", "operator-confirmed"],
      ["capacity", "known-absent"],
      ["monitoring", "operator-confirmed"],
    ]);
    expect(backups.protections[1]?.record).toBeUndefined();
    expect(backups.protections[4]?.record).toEqual({
      recordedAt: RECORDED_AT,
      by: "A. Operator",
      note: 'No quota on the backup\'s shared drive; "free space" is watched',
    });
  });

  it("reads an installation without backups, and a share whose mount was not read yet", () => {
    expect(parseInstallationReport(report({ destination: "not-configured" }))).toMatchObject({
      kind: "read",
      report: { backups: { destination: "not-configured" } },
    });
    const { transport: _, ...unread } = share();
    expect(parseInstallationReport(report(unread))).toMatchObject({
      kind: "read",
      report: { backups: { destination: "share" } },
    });
    expect(parseInstallationReport(report(undefined))).toMatchObject({ kind: "read" });
  });

  it("refuses the section unless every protection is there, once, in order", () => {
    const all = protections();
    for (const list of [
      all.slice(1),
      [...all, confirmed("monitoring")],
      [all[1], all[0], ...all.slice(2)],
      [...all.slice(0, 5), confirmed("anything-else")],
      "everything",
    ]) {
      expect(rule(parseInstallationReport(report(share({ protections: list }))))).toBe("backups");
    }
  });

  it("holds a record exactly when the operator made one, and never a verified protection", () => {
    for (const entry of [
      { id: "redundancy", state: "verified" },
      { id: "redundancy", state: "unverified", by: "A. Operator" },
      { id: "redundancy", state: "operator-confirmed" },
      { ...confirmed("redundancy"), recordedAt: "2026-12-05 18:00" },
      { ...confirmed("redundancy"), extra: true },
    ]) {
      const reading = parseInstallationReport(
        report(share({ protections: protections({ redundancy: entry }) })),
      );
      expect(reading.kind, JSON.stringify(entry)).toBe("unreadable");
    }
  });

  it("accepts an operator's words only as one printable line within its length", () => {
    const words = (by: string, note: string) =>
      parseInstallationReport(
        report(
          share({ protections: protections({ capacity: { ...confirmed("capacity"), by, note } }) }),
        ),
      ).kind;
    expect(words("b".repeat(CONFIRMATION_BY_MAX_LENGTH), "n".repeat(BACKUP_NOTE_MAX_LENGTH))).toBe(
      "read",
    );
    for (const [by, note] of [
      ["b".repeat(CONFIRMATION_BY_MAX_LENGTH + 1), "note"],
      ["A. Operator", "n".repeat(BACKUP_NOTE_MAX_LENGTH + 1)],
      ["", "note"],
      ["A. Operator", " padded"],
      ["A.\nOperator", "note"],
      ["A. Operator", "a‮note"],
    ] as const) {
      expect(words(by, note), JSON.stringify([by, note])).toBe("unreadable");
    }
  });

  it("refuses an unknown destination, transport state or key, and a date that isn't a UTC instant", () => {
    for (const backups of [
      { destination: "nas" },
      { destination: "not-configured", protections: protections() },
      share({ share: "//nas.example.org/backups" }),
      share({ transport: { state: "unknown", checkedAt: CHECKED_AT } }),
      share({ transport: { state: "encrypted", checkedAt: "2026-02-30T00:00:00Z" } }),
      share({ transport: { state: "encrypted" } }),
      "share",
    ]) {
      expect(parseInstallationReport(report(backups)).kind, JSON.stringify(backups)).toBe(
        "unreadable",
      );
    }
  });
});

function read(backups: unknown): InstallationReportReading {
  const reading = parseInstallationReport(report(backups));
  expect(reading.kind).toBe("read");
  return reading;
}

describe("Doctor's backup.storage", () => {
  it("passes only with the transport verified and every protection operator-confirmed", () => {
    const check = backupStorageCheck(read(share()));
    expect(check).toMatchObject({ id: "backup.storage", status: "pass" });
    expect(check.details.join("\n")).toContain(
      `Transport: verified, SMB 3 with encryption required by the client, as the installer read it from the live mount at ${CHECKED_AT}.`,
    );
    expect(check.details.join("\n")).toContain(
      `operator-confirmed by A. Operator, recorded ${RECORDED_AT}: "Snapshots the share's account cannot delete". Ekklesia has not checked it.`,
    );
    expect(check.details.join("\n")).not.toMatch(/\bverified\b.*Deletion protection/u);
  });

  it("warns, naming which, for a protection known absent or unverified, and never fails for one", () => {
    const check = backupStorageCheck(
      read(
        share({
          protections: protections({
            "deletion-protection": { id: "deletion-protection", state: "unverified" },
            monitoring: { ...confirmed("monitoring", "Not set up"), state: "known-absent" },
          }),
        }),
      ),
    );
    expect(check.status).toBe("warning");
    expect(check.summary).toBe(
      "Backup storage: encrypted transport verified; 2 of 6 operator protections known absent or unverified",
    );
    expect(check.details).toContain(
      "Deletion protection (the backups survive a deletion or rewrite made with anything the Ekklesia host holds): unverified, nothing recorded.",
    );
    expect(check.details).toContain(
      `Infrastructure monitoring (someone is told when the storage or its protections fail): known absent, recorded by A. Operator ${RECORDED_AT}: "Not set up".`,
    );
  });

  it("fails a share found mounted without encryption, whatever the operator recorded", () => {
    const check = backupStorageCheck(
      read(share({ transport: { state: "not-encrypted", checkedAt: CHECKED_AT } })),
    );
    expect(check).toMatchObject({
      status: "failure",
      summary: "Backup share mounted without encryption",
    });
  });

  it("warns when backups are not configured, the share was not mounted, or its mount was not read", () => {
    expect(backupStorageCheck(read({ destination: "not-configured" }))).toMatchObject({
      status: "warning",
      summary: "Backups not configured",
    });
    expect(
      backupStorageCheck(
        read(share({ transport: { state: "not-mounted", checkedAt: CHECKED_AT } })),
      ),
    ).toMatchObject({
      status: "warning",
      summary: "Backup share not mounted (last recorded reading)",
    });
    const { transport: _, ...unread } = share();
    expect(backupStorageCheck(read(unread))).toMatchObject({
      status: "warning",
      summary: "Backup share: transport not read yet",
    });
  });

  it("is skipped without a report, and never passes on an unusable one or one from before backups", () => {
    expect(backupStorageCheck({ kind: "not-configured" }).status).toBe("skipped");
    const unusable = backupStorageCheck(
      parseInstallationReport(report(share({ protections: [] }))),
    );
    expect(unusable.status).toBe("warning");
    expect(unusable.details).toContain("Its backups section does not follow its format.");
    expect(
      backupStorageCheck(
        parseInstallationReport({ format: "ekklesia-installation-report", version: 1 }),
      ),
    ).toMatchObject({ status: "warning", summary: "Backup storage not reported" });
  });

  it("prints nothing of the share, its path or its account", () => {
    const check = backupStorageCheck(read(share()));
    expect(JSON.stringify(check)).not.toMatch(/\/\/|nas\.|username|password|\/var\/|\/etc\//u);
  });
});

describe("the backups section the installer writes (deploy/ekklesia-install)", () => {
  const installer = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../deploy/ekklesia-install",
  );
  const scratch: string[] = [];
  afterAll(async () => {
    await Promise.all(scratch.map((directory) => rm(directory, { force: true, recursive: true })));
  });

  /** The installer's report_content of an empty report, with `files` under its configuration and
   * state directories, read back as Doctor reads it. */
  async function written(
    files: Readonly<Record<string, string>>,
  ): Promise<InstallationReportReading> {
    const work = await mkdtemp(path.join(tmpdir(), "backup-section-"));
    scratch.push(work);
    const lines = (await readFile(installer, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    await mkdir(path.join(work, "etc", "backup"), { recursive: true });
    await mkdir(path.join(work, "state"), { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(work, name), content);
    }
    const output = execFileSync(
      "bash",
      [
        "-c",
        [
          'source "$1/installer.sh"',
          'etc_directory="$1/etc"; state_directory="$1/state"; instance=main',
          'report_content "$EMPTY_REPORT"',
        ].join("\n"),
        "bash",
        work,
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return parseInstallationReport(JSON.parse(output));
  }

  it("says nothing is configured before a share is recorded", async () => {
    expect(await written({})).toMatchObject({
      kind: "read",
      report: { backups: { destination: "not-configured" } },
    });
  });

  it("writes the transport and the operator's records as Doctor reads them, skipping a line that isn't valid", async () => {
    const reading = await written({
      "etc/backup/destination":
        "share=//nas.example.org/backups\nmount-point=/var/lib/ekklesia/.backup/main\nunit=x.mount\n",
      "state/backup-transport": `${CHECKED_AT} encrypted\n`,
      "etc/backup/protections": [
        `redundancy\tconfirmed\t${RECORDED_AT}\tA. Operator\tTwo disks, mirrored`,
        `capacity\tabsent\t${RECORDED_AT}\tA. "Quoted" Operator\tNo quota; a back\\slash`,
        `monitoring\tconfirmed\tyesterday\tA. Operator\tAlarms relayed`,
        `deletion-protection\tverified\t${RECORDED_AT}\tA. Operator\tTested`,
        "",
      ].join("\n"),
    });
    expect(reading.kind).toBe("read");
    const check = backupStorageCheck(reading);
    expect(check.status).toBe("warning");
    expect(check.details).toContain(
      `Redundancy (one failed disk or device does not lose the backups): operator-confirmed by A. Operator, recorded ${RECORDED_AT}: "Two disks, mirrored". Ekklesia has not checked it.`,
    );
    expect(check.details).toContain(
      `Capacity (room for the backups, with headroom for the storage's own protections): known absent, recorded by A. "Quoted" Operator ${RECORDED_AT}: "No quota; a back\\slash".`,
    );
    // A record whose date or state isn't valid is never applied.
    expect(check.details).toContain(
      "Infrastructure monitoring (someone is told when the storage or its protections fail): unverified, nothing recorded.",
    );
    expect(check.details).toContain(
      "Deletion protection (the backups survive a deletion or rewrite made with anything the Ekklesia host holds): unverified, nothing recorded.",
    );
  });

  it("counts a protection recorded twice as unverified", async () => {
    const reading = await written({
      "etc/backup/destination": "share=//nas.example.org/backups\nunit=x.mount\n",
      "etc/backup/protections": [
        `redundancy\tconfirmed\t${RECORDED_AT}\tA. Operator\tMirrored`,
        `redundancy\tabsent\t${RECORDED_AT}\tB. Operator\tNot mirrored`,
        "",
      ].join("\n"),
    });
    const check = backupStorageCheck(reading);
    expect(check.details).toContain(
      "Redundancy (one failed disk or device does not lose the backups): unverified, nothing recorded.",
    );
    expect(check.summary).toBe("Backup share: transport not read yet");
  });
});
