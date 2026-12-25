import { describe, expect, it } from "vitest";
import { backupRecentCheck } from "../src/diagnostics/backup-recent-check.js";
import { certificatesCheck } from "../src/diagnostics/certificates-check.js";
import {
  BACKUP_PROTECTIONS,
  type InstallationReportReading,
  parseInstallationReport,
} from "../src/diagnostics/installation-report.js";
import { publicCertificatesCheck } from "../src/diagnostics/managed-proxy-check.js";
import { installationSystemSummary } from "../src/diagnostics/system-summary.js";

/**
 * Settings → System's view of the installation report (ADR 0130): Doctor's own checks reduced to a
 * state and one date. Each case is checked against Doctor's verdict on the same reading, so the two
 * can't drift apart.
 */

type Entry = Record<string, unknown>;

const NOW = new Date("2027-06-03T12:00:00Z");
const DAY = 86_400_000;

function at(days: number): string {
  return `${new Date(NOW.getTime() + days * DAY).toISOString().slice(0, 19)}Z`;
}

function read(sections: Entry): InstallationReportReading {
  const reading = parseInstallationReport({
    format: "ekklesia-installation-report",
    version: 1,
    ...sections,
  });
  expect(reading.kind).toBe("read");
  return reading;
}

function backups(runs?: Entry): Entry {
  return {
    backups: {
      destination: "share",
      transport: { state: "encrypted", checkedAt: at(-1) },
      ...(runs === undefined ? {} : { runs }),
      protections: BACKUP_PROTECTIONS.map((id) => ({ id, state: "unverified" })),
    },
  };
}

/** The last run, and the last that succeeded: the same run when the last succeeded. */
function runs(last: "succeeded" | "failed", successDays: number): Entry {
  const success = { run: "20270601T020000Z-0000000b", completedAt: at(successDays) };
  return {
    warnAfterHours: 26,
    last:
      last === "succeeded"
        ? { ...success, result: last }
        : { run: "20270603T020000Z-0000000a", result: last, completedAt: at(-0.4) },
    lastSuccess: success,
    stagingLeft: false,
    checkSchedule: "sun 04:30",
    checkScheduledAt: at(-2),
  };
}

function certificates(serverDays = 80): Entry {
  return {
    certificates: {
      inspectedAt: at(0),
      authority: { state: "valid", notBefore: at(-30), notAfter: at(3000), rotation: "none" },
      servers: [
        { id: "postgres", state: "valid", notBefore: at(-30), notAfter: at(serverDays) },
        { id: "object-storage", state: "valid", notBefore: at(-30), notAfter: at(795) },
      ],
    },
  };
}

function managedProxy(siteDays: number, state = "valid"): Entry {
  return {
    managedProxy: {
      inspectedAt: at(0),
      phase: "published",
      clientAddresses: "verified",
      clientAddressesCheckedAt: at(-1),
      sites: [{ state, notBefore: at(siteDays - 90), notAfter: at(siteDays) }],
    },
  };
}

describe("Settings → System's backups (ADR 0130)", () => {
  it("is not reported without a report, as in a manual deployment", () => {
    expect(installationSystemSummary({ kind: "not-configured" }, NOW).backups).toEqual({
      state: "not-reported",
    });
  });

  it("needs attention when the report can't be used, and says no date", () => {
    expect(
      installationSystemSummary({ kind: "unreadable", problem: "not-json" }, NOW).backups,
    ).toEqual({ state: "attention" });
  });

  it("is not set up without a backup destination", () => {
    expect(installationSystemSummary(read({}), NOW).backups).toEqual({ state: "not-set-up" });
    expect(
      installationSystemSummary(read({ backups: { destination: "not-configured" } }), NOW).backups,
    ).toEqual({ state: "not-set-up" });
  });

  it("is fine exactly when Doctor's backup.recent passes, with the last checked backup's time", () => {
    const reading = read(backups(runs("succeeded", -0.4)));
    expect(backupRecentCheck(reading, NOW.getTime()).status).toBe("pass");
    expect(installationSystemSummary(reading, NOW).backups).toEqual({
      lastSuccessAt: at(-0.4),
      state: "ok",
    });
  });

  it("needs attention when the last run failed, keeping the last success's time", () => {
    const reading = read(backups(runs("failed", -1.4)));
    expect(backupRecentCheck(reading, NOW.getTime()).status).toBe("warning");
    expect(installationSystemSummary(reading, NOW).backups).toEqual({
      lastSuccessAt: at(-1.4),
      state: "attention",
    });
  });

  it("needs attention when the last success is too old, or no schedule is set up yet", () => {
    expect(installationSystemSummary(read(backups(runs("succeeded", -3))), NOW).backups.state).toBe(
      "attention",
    );
    const unscheduled = read(backups());
    expect(backupRecentCheck(unscheduled, NOW.getTime()).status).toBe("warning");
    expect(installationSystemSummary(unscheduled, NOW).backups).toEqual({ state: "attention" });
  });
});

describe("Settings → System's certificates (ADR 0130)", () => {
  it("is not reported without a report, or with one that records no certificates", () => {
    expect(installationSystemSummary({ kind: "not-configured" }, NOW).certificates).toEqual({
      state: "not-reported",
    });
    expect(installationSystemSummary(read(backups()), NOW).certificates).toEqual({
      state: "not-reported",
    });
  });

  it("needs attention when the report can't be used", () => {
    expect(
      installationSystemSummary({ kind: "unreadable", problem: "too-large" }, NOW).certificates,
    ).toEqual({ state: "attention" });
  });

  it("is fine when Doctor's internal check passes, valid until the earliest end", () => {
    const reading = read(certificates(80));
    expect(certificatesCheck(reading, NOW).status).toBe("pass");
    expect(installationSystemSummary(reading, NOW).certificates).toEqual({
      state: "ok",
      validUntil: at(80),
    });
  });

  it("counts the public certificates too, whichever ends first", () => {
    const reading = read({ ...certificates(80), ...managedProxy(60) });
    expect(publicCertificatesCheck(reading, NOW.getTime()).status).toBe("pass");
    expect(installationSystemSummary(reading, NOW).certificates).toEqual({
      state: "ok",
      validUntil: at(60),
    });
  });

  it("needs attention when either check warns or fails", () => {
    const internal = read(certificates(5));
    expect(certificatesCheck(internal, NOW).status).toBe("failure");
    expect(installationSystemSummary(internal, NOW).certificates).toEqual({
      state: "attention",
      validUntil: at(5),
    });
    const publicWarning = read({ ...certificates(80), ...managedProxy(20, "warning") });
    expect(publicCertificatesCheck(publicWarning, NOW.getTime()).status).toBe("warning");
    expect(installationSystemSummary(publicWarning, NOW).certificates.state).toBe("attention");
  });

  it("leaves out a certificate without dates, and still needs attention for it", () => {
    const reading = read({
      ...certificates(80),
      managedProxy: {
        inspectedAt: at(0),
        phase: "published",
        clientAddresses: "verified",
        clientAddressesCheckedAt: at(-1),
        sites: [{ state: "unavailable", reason: "missing" }],
      },
    });
    expect(installationSystemSummary(reading, NOW).certificates).toEqual({
      state: "attention",
      validUntil: at(80),
    });
  });

  it("carries only states and dates, never a word of Doctor's", () => {
    const summary = installationSystemSummary(
      read({ ...backups(runs("failed", -1.4)), ...certificates(5) }),
      NOW,
    );
    expect(Object.keys(summary.backups).sort()).toEqual(["lastSuccessAt", "state"]);
    expect(Object.keys(summary.certificates).sort()).toEqual(["state", "validUntil"]);
  });
});
