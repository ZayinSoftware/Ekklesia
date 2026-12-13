import { describe, expect, it } from "vitest";
import {
  type InstallationReportReading,
  parseInstallationReport,
  type RemoteProxyHold,
  type RemoteProxySection,
  type RemoteProxyVerification,
} from "../src/diagnostics/installation-report.js";
import { remoteProxyCheck } from "../src/diagnostics/remote-proxy-check.js";

/**
 * A proxy on another machine in the installation report and in Doctor (ADR 0104 §13; ADR 0114 §3,
 * the maintainer's decision V1): the installer's last comparison of the attended source-address check
 * with the configuration as it now is. The report can never say the listener is open without a check
 * that holds, Doctor passes only a verified, open listener, and never fails an installation for it.
 */

type Entry = Record<string, unknown>;

const CHECKED_AT = "2026-12-07T10:00:00Z";
const VERIFIED_AT = "2026-12-07T09:30:00Z";

function section(extra: Entry = {}): Entry {
  return {
    checkedAt: CHECKED_AT,
    hold: null,
    listener: "open",
    verification: "verified",
    verifiedAt: VERIFIED_AT,
    ...extra,
  };
}

function report(remoteProxy: unknown): Entry {
  return { format: "ekklesia-installation-report", version: 1, remoteProxy };
}

function read(value: unknown): RemoteProxySection | undefined {
  const reading = parseInstallationReport(value);
  expect(reading.kind).toBe("read");
  return (reading as Extract<InstallationReportReading, { kind: "read" }>).report.remoteProxy;
}

function refused(value: unknown) {
  const reading = parseInstallationReport(value);
  expect(reading.kind).toBe("unreadable");
  return (reading as Extract<InstallationReportReading, { kind: "unreadable" }>).rule;
}

function reading(extra: Entry = {}): InstallationReportReading {
  return {
    kind: "read",
    report: { remoteProxy: section(extra) as unknown as RemoteProxySection, version: 1 },
  };
}

describe("the installation report's remoteProxy section", () => {
  it("reads a verified, open listener exactly", () => {
    expect(read(report(section()))).toEqual({
      checkedAt: CHECKED_AT,
      hold: null,
      listener: "open",
      verification: "verified",
      verifiedAt: VERIFIED_AT,
    });
  });

  it("reads the installer's own section, byte for byte as it writes it", () => {
    // The two reports tests/installer-remote.test.ts has the installer write ("writes exactly the section
    // Core reads"), with their time fixed: a Docker version change, then an invalidating change.
    const written = [
      '{"format":"ekklesia-installation-report","version":1,"remoteProxy":{"verification":"revalidate","listener":"open","hold":null,"checkedAt":"2026-12-07T14:29:44Z","verifiedAt":"2026-12-07T09:30:00Z"}}',
      '{"format":"ekklesia-installation-report","version":1,"remoteProxy":{"verification":"invalidated","listener":"closed","hold":"invalidated","checkedAt":"2026-12-07T14:29:44Z","verifiedAt":"2026-12-07T09:30:00Z"}}',
    ];
    expect(written.map((line) => read(JSON.parse(line)))).toEqual([
      {
        verification: "revalidate",
        listener: "open",
        hold: null,
        checkedAt: "2026-12-07T14:29:44Z",
        verifiedAt: VERIFIED_AT,
      },
      {
        verification: "invalidated",
        listener: "closed",
        hold: "invalidated",
        checkedAt: "2026-12-07T14:29:44Z",
        verifiedAt: VERIFIED_AT,
      },
    ]);
  });

  it("reads every state the installer writes", () => {
    const states: Entry[] = [
      { verification: "unverified", listener: "closed", verifiedAt: null },
      { verification: "invalidated", listener: "closed", hold: "invalidated" },
      { verification: "revalidate", listener: "open" },
      { verification: "revalidate", listener: "closed", hold: "revocation" },
      { verification: "verified", listener: "closed", hold: "restore" },
      { verification: "verified", listener: "closed", hold: "verification" },
      { verification: "verified", listener: "closed", hold: "enforcement" },
      { verification: "unknown", listener: "closed", verifiedAt: null },
      { verification: "verified", listener: "open", verifiedAt: CHECKED_AT },
    ];
    for (const state of states) {
      expect(read(report(section(state)))).toMatchObject(state);
    }
  });

  it("refuses a report that says the listener is open without a check that holds", () => {
    const opens: Entry[] = [
      { verification: "unverified", verifiedAt: null },
      { verification: "invalidated" },
      { verification: "unknown" },
      ...(["revocation", "restore", "verification", "invalidated", "enforcement"] as const).map(
        (hold) => ({ hold }),
      ),
    ];
    for (const state of opens) {
      expect(refused(report(section(state))), JSON.stringify(state)).toBe("remote-proxy");
    }
  });

  it("refuses a check that counts as verified with no recorded attended check", () => {
    for (const verification of ["verified", "revalidate"] as const) {
      expect(refused(report(section({ verification, listener: "closed", verifiedAt: null })))).toBe(
        "remote-proxy",
      );
    }
    // The host's clock may have been set back since: that is no reason to lose the whole report.
    expect(read(report(section({ verifiedAt: "2026-12-07T10:00:01Z" })))?.verification).toBe(
      "verified",
    );
  });

  it("refuses an unknown value, key or timestamp, and a missing key", () => {
    expect(refused(report(section({ verification: "trusted" })))).toBe("remote-proxy");
    expect(refused(report(section({ listener: "half" })))).toBe("remote-proxy");
    expect(refused(report(section({ hold: "maintenance", listener: "closed" })))).toBe(
      "remote-proxy",
    );
    expect(refused(report(section({ address: "198.51.100.7" })))).toBe("structure");
    const missing = section();
    delete missing.hold;
    expect(refused(report(missing))).toBe("structure");
    expect(refused(report(section({ checkedAt: "2026-12-07 10:00:00" })))).toBe("timestamp");
    expect(refused(report(section({ verifiedAt: 1 })))).toBe("timestamp");
    expect(refused(report("open"))).toBe("structure");
  });

  it("is optional, and reads beside the storage-encryption section", () => {
    const value = report(section());
    delete value.remoteProxy;
    expect(read(value)).toBeUndefined();
  });
});

describe("network.remote-proxy", () => {
  it("passes only a verified, open listener, saying it is the installer's comparison", () => {
    const check = remoteProxyCheck(reading());
    expect(check).toMatchObject({
      id: "network.remote-proxy",
      status: "pass",
      summary: "Proxy on another machine: listener open, client address verified",
    });
    expect(check.details[0]).toContain(`As the installer last compared it, at ${CHECKED_AT}.`);
    expect(check.details[1]).toBe(
      `The attended check from another machine was recorded at ${VERIFIED_AT}.`,
    );
  });

  it("warns, never fails, for every other state, and says what reopens the listener", () => {
    const cases: [Entry, string][] = [
      [
        { verification: "unverified", listener: "closed", verifiedAt: null },
        "Proxy on another machine: client address unverified; the listener stays closed",
      ],
      [
        { verification: "invalidated", listener: "closed", hold: "invalidated" },
        "Proxy on another machine: client address no longer verified; listener closed",
      ],
      [
        { verification: "revalidate", listener: "open" },
        "Proxy on another machine: Docker changed since the attended check",
      ],
      [
        { verification: "unknown", listener: "closed", verifiedAt: null },
        "Proxy on another machine: client address could not be compared; listener closed",
      ],
      [
        { verification: "verified", listener: "closed", hold: "revocation" },
        "Proxy on another machine: listener closed",
      ],
    ];
    for (const [state, summary] of cases) {
      const check = remoteProxyCheck(reading(state));
      expect(check.status, summary).toBe("warning");
      expect(check.summary).toBe(summary);
    }
  });

  it("recommends the attended check again after a Docker version change, never counting it verified", () => {
    const check = remoteProxyCheck(reading({ verification: "revalidate" }));
    expect(check.details.join("\n")).toContain(
      "Docker's version changed after the attended check.",
    );
    expect(check.details.join("\n")).toContain("ekklesia-install proxy-client verify-source");
    expect(check.status).not.toBe("pass");
  });

  it("names each hold's way out", () => {
    const ways: Record<RemoteProxyHold, string> = {
      enforcement: "proxy-client reopen",
      invalidated: "proxy-client verify-source",
      restore: "proxy-client confirm",
      revocation: "proxy-client revoke",
      verification: "under way, or was interrupted",
    };
    for (const [hold, way] of Object.entries(ways)) {
      const check = remoteProxyCheck(reading({ hold, listener: "closed" }));
      expect(check.details.at(-1), hold).toContain(way);
    }
  });

  it("is skipped without a report, with an unusable one, and without a listener", () => {
    expect(remoteProxyCheck({ kind: "not-configured" }).status).toBe("skipped");
    expect(remoteProxyCheck({ kind: "unreadable", problem: "unreadable" }).status).toBe("skipped");
    expect(remoteProxyCheck({ kind: "read", report: { version: 1 } })).toMatchObject({
      status: "skipped",
      summary: "No proxy on another machine",
    });
  });

  it("covers every verification state", () => {
    const all: RemoteProxyVerification[] = [
      "unverified",
      "invalidated",
      "revalidate",
      "verified",
      "unknown",
    ];
    for (const verification of all) {
      const listener =
        verification === "verified" || verification === "revalidate" ? "open" : "closed";
      expect(remoteProxyCheck(reading({ verification, listener })).summary).not.toBe("");
    }
  });
});
