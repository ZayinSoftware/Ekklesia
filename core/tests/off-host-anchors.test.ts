import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  BACKUP_PROTECTIONS,
  type InstallationReportReading,
  parseInstallationReport,
} from "../src/diagnostics/installation-report.js";
import {
  SECURITY_AUDIT_ANCHOR_BEHIND_SECONDS,
  securityAuditChecks,
  securityAuditOffHostAnchors,
} from "../src/diagnostics/security-audit-checks.js";
import { HEALTHY_SECURITY_AUDIT_DIAGNOSIS } from "./fixtures/security-audit-results.js";

/**
 * The off-host anchors in the installation report, and Doctor's `audit.anchors` on them (ADR 0102
 * §14; slice S7). The reader takes the uploader's record only whole and consistent; the check says
 * *reported*, never *verified*, passes only for a current copy whose independence of this server the
 * operator confirmed (the storage's deletion protection, §13), and otherwise warns, never fails. The
 * installer's own writer is run at the end, so the two can't drift apart.
 */

type Entry = Record<string, unknown>;

const COPIED = "2027-06-03T10:05:12Z";
const FAILED_AT = "2027-06-03T10:20:00Z";

function report(anchors: unknown, confirmed = false): Entry {
  return {
    format: "ekklesia-installation-report",
    version: 1,
    backups: {
      destination: "share",
      ...(anchors === undefined ? {} : { anchors }),
      protections: BACKUP_PROTECTIONS.map((id) =>
        confirmed && id === "deletion-protection"
          ? {
              id,
              state: "operator-confirmed",
              recordedAt: "2027-06-01T09:00:00Z",
              by: "the operator",
              note: "Share snapshots daily, kept 30 days; the share's account cannot delete them.",
            }
          : { id, state: "unverified" },
      ),
    },
  };
}

const copied = (through = "3"): Entry => ({
  lastAttempt: { result: "succeeded", at: COPIED },
  lastCopy: { at: COPIED, through },
});

function anchorsCheck(reading: InstallationReportReading, diagnosis: unknown = HEALTHY) {
  return securityAuditChecks(
    diagnosis as never,
    undefined,
    securityAuditOffHostAnchors(reading),
  ).find((check) => check.id === "audit.anchors");
}

const HEALTHY = HEALTHY_SECURITY_AUDIT_DIAGNOSIS;
/** The newest checkpoint, sequence 5, made long enough ago that the uploader should have copied it. */
const NEWER_AND_OLD = {
  ...HEALTHY,
  checkpoints: {
    ...HEALTHY.checkpoints,
    newest: { ...HEALTHY.checkpoints.newest, seq: "5" },
    newestAgeSeconds: SECURITY_AUDIT_ANCHOR_BEHIND_SECONDS + 60,
  },
};

describe("the report's off-host anchors", () => {
  it("reads the last attempt and the last copy, with the newest checkpoint's sequence number", () => {
    const reading = parseInstallationReport(report(copied()));
    expect(reading).toMatchObject({
      kind: "read",
      report: {
        backups: { anchors: { lastAttempt: { result: "succeeded" }, lastCopy: { through: "3" } } },
      },
    });
    // A failed attempt after a copy carries the copy forward; one before any copy has none.
    expect(
      parseInstallationReport(
        report({ lastAttempt: { result: "failed", at: FAILED_AT }, lastCopy: { at: COPIED } }),
      ).kind,
    ).toBe("read");
    expect(
      parseInstallationReport(report({ lastAttempt: { result: "failed", at: FAILED_AT } })).kind,
    ).toBe("read");
  });

  it("refuses anchors that are not whole and consistent", () => {
    for (const anchors of [
      {},
      { lastCopy: { at: COPIED } },
      { lastAttempt: { result: "succeeded", at: COPIED } },
      { lastAttempt: { result: "succeeded", at: FAILED_AT }, lastCopy: { at: COPIED } },
      { lastAttempt: { result: "copied", at: COPIED }, lastCopy: { at: COPIED } },
      { lastAttempt: { result: "succeeded", at: "2027-06-03 10:05" }, lastCopy: { at: COPIED } },
      { ...copied(), extra: true },
      { lastAttempt: { result: "succeeded", at: COPIED }, lastCopy: { at: COPIED, through: 3 } },
      { lastAttempt: { result: "succeeded", at: COPIED }, lastCopy: { at: COPIED, through: "03" } },
      { lastAttempt: { result: "succeeded", at: COPIED }, lastCopy: { at: COPIED, through: "-1" } },
      { lastAttempt: { result: "succeeded", at: COPIED }, lastCopy: { at: COPIED, snapshot: "a" } },
    ]) {
      const reading = parseInstallationReport(report(anchors));
      expect(reading, JSON.stringify(anchors)).toMatchObject({
        kind: "unreadable",
        problem: "invalid",
      });
      expect(["backups", "structure"]).toContain(reading.kind === "unreadable" ? reading.rule : "");
    }
  });
});

describe("audit.anchors with off-host anchors (ADR 0102 §14)", () => {
  it("passes for a current copy whose independence of this server the operator confirmed, and says reported", () => {
    const check = anchorsCheck(parseInstallationReport(report(copied(), true)));
    expect(check?.status).toBe("pass");
    expect(check?.summary).toBe("Off-host anchors reported through sequence 3");
    const details = check?.details.join("\n") ?? "";
    expect(details).toContain(`Copied through checkpoint sequence 3, ${COPIED}`);
    expect(details).toContain(
      "confirmed by the operator 2027-06-01T09:00:00Z: reported, never verified",
    );
    expect(details).toContain("Doctor does not read the anchors repository");
    expect(details).toContain("pnpm audit:verify -- --anchors");
    expect(details).not.toMatch(/\bverified through\b/iu);
  });

  it("warns while the storage's deletion protection is unconfirmed: root here could delete the copies", () => {
    const check = anchorsCheck(parseInstallationReport(report(copied())));
    expect(check?.status).toBe("warning");
    expect(check?.summary).toBe(
      "Off-host anchors reported; their independence of this server is unconfirmed",
    );
    expect(check?.details.join(" ")).toContain("--protection deletion-protection");
  });

  it("warns when a checkpoint older than the limit is not in the last copy, or nothing was copied yet", () => {
    const behind = anchorsCheck(parseInstallationReport(report(copied(), true)), NEWER_AND_OLD);
    expect(behind?.status).toBe("warning");
    expect(behind?.summary).toBe("Off-host anchors are behind");
    expect(behind?.details.join(" ")).toContain("sequence 5");
    // A newer checkpoint made a moment ago is not behind yet: the uploader runs every 5 minutes.
    const fresh = {
      ...NEWER_AND_OLD,
      checkpoints: { ...NEWER_AND_OLD.checkpoints, newestAgeSeconds: 120 },
    };
    expect(anchorsCheck(parseInstallationReport(report(copied(), true)), fresh)?.status).toBe(
      "pass",
    );
    const none = anchorsCheck(
      parseInstallationReport(report({ lastAttempt: { result: "failed", at: FAILED_AT } }, true)),
    );
    expect(none?.status).toBe("warning");
    expect(none?.summary).toBe("No off-host anchor copied yet");
    expect(none?.details.join(" ")).toContain("says why the last copy failed");
  });

  it("says a failed last attempt, and never why, which may name a path on the host", () => {
    const check = anchorsCheck(
      parseInstallationReport(
        report(
          {
            lastAttempt: { result: "failed", at: FAILED_AT },
            lastCopy: { at: COPIED, through: "3" },
          },
          true,
        ),
      ),
    );
    expect(check?.status).toBe("pass");
    expect(check?.details.join(" ")).toContain(`The last copy, tried ${FAILED_AT}, failed.`);
  });

  it("is as before without a report, with an unusable one, or before any copy was tried", () => {
    const before = securityAuditChecks(HEALTHY as never).find(
      (check) => check.id === "audit.anchors",
    );
    for (const reading of [
      undefined,
      { kind: "not-configured" } as const,
      parseInstallationReport({ format: "ekklesia-installation-report", version: 99 }),
      parseInstallationReport(report(undefined, true)),
    ]) {
      expect(securityAuditOffHostAnchors(reading)).toBeUndefined();
      expect(
        securityAuditChecks(HEALTHY as never, undefined, securityAuditOffHostAnchors(reading)).find(
          (check) => check.id === "audit.anchors",
        ),
      ).toEqual(before);
    }
    expect(before?.status).toBe("warning");
  });
});

describe("the installer's own writer", () => {
  const installer = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../deploy/ekklesia-install",
  );
  const scratch: string[] = [];
  afterAll(async () => {
    await Promise.all(scratch.map((directory) => rm(directory, { force: true, recursive: true })));
  });

  async function written(status: string | undefined): Promise<InstallationReportReading> {
    const work = await mkdtemp(path.join(tmpdir(), "anchors-report-"));
    scratch.push(work);
    const lines = (await readFile(installer, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    await mkdir(path.join(work, "etc", "backup"), { recursive: true });
    await mkdir(path.join(work, "state"), { recursive: true });
    await writeFile(
      path.join(work, "etc/backup/destination"),
      "share=//nas.example.org/backups\nunit=x.mount\n",
    );
    if (status !== undefined) await writeFile(path.join(work, "state/anchors-status"), status);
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

  it("writes nothing of the anchors before the first attempt", async () => {
    const reading = await written(undefined);
    expect(reading.kind).toBe("read");
    expect(securityAuditOffHostAnchors(reading)).toBeUndefined();
  });

  it("writes a copy, and a failure after it, as Doctor reads them, and never the reason or the snapshot", async () => {
    const copy = [
      `attempted=${COPIED}`,
      "result=succeeded",
      `digest=sha256:${"e".repeat(64)}`,
      `snapshot=${"5".repeat(64)}`,
      "through=3",
      "checkpoint-at=2027-06-03T10:00:00.123000Z",
      `last-success=${COPIED} 3 2027-06-03T10:00:00.123000Z`,
      "",
    ].join("\n");
    expect(securityAuditOffHostAnchors(await written(copy))?.anchors).toEqual({
      lastAttempt: { result: "succeeded", at: COPIED },
      lastCopy: { at: COPIED, through: "3" },
    });
    const failure = [
      `attempted=${FAILED_AT}`,
      "result=failed",
      "reason=the backup service did not take the copy (/srv/x); the next tick tries again.",
      `snapshot=${"5".repeat(64)}`,
      "through=3",
      `last-success=${COPIED} 3 2027-06-03T10:00:00.123000Z`,
      "",
    ].join("\n");
    const reading = await written(failure);
    expect(securityAuditOffHostAnchors(reading)?.anchors).toEqual({
      lastAttempt: { result: "failed", at: FAILED_AT },
      lastCopy: { at: COPIED, through: "3" },
    });
    expect(JSON.stringify(reading)).not.toContain("/srv/x");
    expect(JSON.stringify(reading)).not.toContain("5555");
    // A copy of a file with no checkpoint yet names none.
    const empty = `attempted=${COPIED}\nresult=succeeded\nthrough=-\nlast-success=${COPIED} - -\n`;
    expect(securityAuditOffHostAnchors(await written(empty))?.anchors.lastCopy).toEqual({
      at: COPIED,
    });
  });
});
