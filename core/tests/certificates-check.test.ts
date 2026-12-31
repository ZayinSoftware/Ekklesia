import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CERTIFICATE_AUTHORITY_FAILURE_DAYS,
  CERTIFICATE_AUTHORITY_WARNING_DAYS,
  certificatesCheck,
  SERVER_CERTIFICATE_FAILURE_DAYS,
  unreadableCertificatesCheck,
} from "../src/diagnostics/certificates-check.js";
import {
  type InstallationReportReading,
  parseInstallationReport,
} from "../src/diagnostics/installation-report.js";

/**
 * The installation report's `certificates` section and Doctor's `certificates.internal` (ADR 0112 §6,
 * §8; slice S3b-1). The installer writes the section (`certificates_section` in
 * `deploy/ekklesia-install`) from `deploy/scripts/server-certificate.sh`'s readings; Doctor counts
 * the days left from each certificate's own dates against ADR 0112's thresholds.
 */

const NOW = new Date("2027-01-01T00:00:00Z");
const DAY = 86_400_000;

function at(days: number): string {
  return `${new Date(NOW.getTime() + days * DAY).toISOString().slice(0, 19)}Z`;
}

type Entry = Record<string, unknown>;

function section(overrides: Entry = {}): Entry {
  return {
    inspectedAt: at(0),
    authority: { state: "valid", notBefore: at(-30), notAfter: at(3000), rotation: "none" },
    servers: [
      { id: "postgres", state: "valid", notBefore: at(-30), notAfter: at(795) },
      { id: "object-storage", state: "valid", notBefore: at(-30), notAfter: at(795) },
    ],
    ...overrides,
  };
}

function parse(certificates: unknown): InstallationReportReading {
  return parseInstallationReport({
    format: "ekklesia-installation-report",
    version: 1,
    certificates,
  });
}

function rule(reading: InstallationReportReading): string | undefined {
  return reading.kind === "unreadable" ? (reading.rule ?? reading.problem) : undefined;
}

function check(certificates: unknown, now = NOW) {
  const reading = parse(certificates);
  expect(reading.kind).toBe("read");
  return certificatesCheck(reading, now);
}

describe("the installation report's certificates section", () => {
  it("reads every state the installer writes", () => {
    const reading = parse(
      section({
        authority: { state: "keyless", reason: "missing-key", rotation: "begun" },
        servers: [
          { id: "routing", state: "damaged", reason: "missing-key" },
          {
            id: "object-storage",
            state: "due",
            reason: "expired",
            notBefore: at(-900),
            notAfter: at(-5),
          },
          { id: "postgres", state: "due", reason: "untrusted" },
        ],
        renewalFailure: { id: "routing", reason: "refused", at: at(-1) },
      }),
    );
    expect(reading).toEqual({
      kind: "read",
      report: {
        version: 1,
        certificates: {
          inspectedAt: at(0),
          authority: { state: "keyless", reason: "missing-key", rotation: "begun" },
          // In the order Doctor lists them, whatever the file's.
          servers: [
            { id: "postgres", state: "due", reason: "untrusted" },
            {
              id: "object-storage",
              state: "due",
              reason: "expired",
              notBefore: at(-900),
              notAfter: at(-5),
            },
            { id: "routing", state: "damaged", reason: "missing-key" },
          ],
          renewalFailure: { id: "routing", reason: "refused", at: at(-1) },
        },
      },
    });
  });

  it.each([
    ["an unknown authority state", { authority: { state: "expired", rotation: "none" } }],
    ["a valid CA without its dates", { authority: { state: "valid", rotation: "none" } }],
    [
      "a reason on a valid CA",
      {
        authority: {
          state: "valid",
          reason: "ok",
          notBefore: at(-1),
          notAfter: at(1),
          rotation: "none",
        },
      },
    ],
    [
      "a damaged CA with dates",
      {
        authority: {
          state: "damaged",
          reason: "key-mismatch",
          notBefore: at(-1),
          notAfter: at(1),
          rotation: "none",
        },
      },
    ],
    [
      "an unknown CA damage",
      { authority: { state: "damaged", reason: "/etc/ekklesia/x/tls/ca.key", rotation: "none" } },
    ],
    [
      "an unknown rotation phase",
      {
        authority: { state: "valid", notBefore: at(-1), notAfter: at(1), rotation: "halfway" },
      },
    ],
    ["only one date", { authority: { state: "valid", notAfter: at(1), rotation: "none" } }],
    [
      "a start after the end",
      { authority: { state: "valid", notBefore: at(2), notAfter: at(1), rotation: "none" } },
    ],
    [
      "a date that is not UTC to the second",
      {
        authority: {
          state: "valid",
          notBefore: "2026-12-01T00:00:00+01:00",
          notAfter: at(1),
          rotation: "none",
        },
      },
    ],
    [
      "no database certificate",
      {
        servers: [{ id: "object-storage", state: "valid", notBefore: at(-1), notAfter: at(1) }],
      },
    ],
    [
      "a server certificate twice",
      {
        servers: [
          { id: "postgres", state: "valid", notBefore: at(-1), notAfter: at(1) },
          { id: "postgres", state: "valid", notBefore: at(-1), notAfter: at(1) },
          { id: "object-storage", state: "valid", notBefore: at(-1), notAfter: at(1) },
        ],
      },
    ],
    [
      "an unknown server certificate",
      {
        servers: [
          { id: "postgres", state: "valid", notBefore: at(-1), notAfter: at(1) },
          { id: "object-storage", state: "valid", notBefore: at(-1), notAfter: at(1) },
          { id: "mail", state: "valid", notBefore: at(-1), notAfter: at(1) },
        ],
      },
    ],
    [
      "an unknown due reason",
      {
        servers: [
          { id: "postgres", state: "due", reason: "soon" },
          { id: "object-storage", state: "valid", notBefore: at(-1), notAfter: at(1) },
        ],
      },
    ],
    [
      "a damage given as a due reason",
      {
        servers: [
          { id: "postgres", state: "due", reason: "missing-key" },
          { id: "object-storage", state: "valid", notBefore: at(-1), notAfter: at(1) },
        ],
      },
    ],
    [
      "a renewal failure of a certificate the installation doesn't have",
      { renewalFailure: { id: "routing", reason: "refused", at: at(-1) } },
    ],
    [
      "an unknown renewal failure",
      { renewalFailure: { id: "postgres", reason: "disk full", at: at(-1) } },
    ],
    ["an unknown key", { hostnames: ["example.org"] }],
  ])("refuses the whole report for %s", (_name, overrides) => {
    const reading = parse(section(overrides as Entry));
    expect(reading).toMatchObject({ kind: "unreadable", problem: "invalid" });
    expect(["structure", "certificates"]).toContain(rule(reading));
  });
});

describe("certificates.internal", () => {
  it("passes when the CA and every server certificate are valid and far from their end", () => {
    const result = check(section());
    expect(result).toMatchObject({
      id: "certificates.internal",
      status: "pass",
      summary: "Internal certificates valid (last recorded inspection)",
    });
    expect(result.details).toEqual([
      `As the installer last read them, at ${at(0)}; days left are counted from now. Doctor does not read the certificates itself. The installer reads them on every run, in ekklesia-install status, and in ekklesia-install maintenance certificates, which renews what is due.`,
      `Installation CA: valid until ${at(3000).slice(0, 10)}, 3000 days left.`,
      `Database server certificate: valid until ${at(795).slice(0, 10)}, 795 days left.`,
      `Object storage's certificate: valid until ${at(795).slice(0, 10)}, 795 days left.`,
    ]);
  });

  it("warns from 12 months before the CA's end and fails from 3 months before it, or after", () => {
    const authority = (days: number) => ({
      authority: { state: "valid", notBefore: at(-3000), notAfter: at(days), rotation: "none" },
    });
    expect(check(section(authority(CERTIFICATE_AUTHORITY_WARNING_DAYS))).status).toBe("pass");
    expect(check(section(authority(CERTIFICATE_AUTHORITY_WARNING_DAYS - 1))).status).toBe(
      "warning",
    );
    expect(check(section(authority(CERTIFICATE_AUTHORITY_FAILURE_DAYS))).status).toBe("warning");
    const soon = check(section(authority(CERTIFICATE_AUTHORITY_FAILURE_DAYS - 1)));
    expect(soon.status).toBe("failure");
    expect(soon.details.join("\n")).toContain("Rotate it now: ekklesia-install ca-rotate");
    const ended = check(section(authority(-1)));
    expect(ended.status).toBe("failure");
    expect(ended.details.join("\n")).toContain(`Installation CA: ended on ${at(-1).slice(0, 10)}.`);
  });

  it("warns while the CA's key is off the server or a rotation is under way, and fails on a damaged CA", () => {
    const keyless = check(
      section({ authority: { state: "keyless", reason: "missing-key", rotation: "none" } }),
    );
    expect(keyless.status).toBe("warning");
    expect(keyless.details.join("\n")).toContain("its key is not on this server");

    const rotating = check(
      section({
        authority: { state: "valid", notBefore: at(-1), notAfter: at(3650), rotation: "reissued" },
      }),
    );
    expect(rotating.status).toBe("warning");
    expect(rotating.details.join("\n")).toContain("A CA rotation is under way");

    const damaged = check(
      section({ authority: { state: "damaged", reason: "key-mismatch", rotation: "none" } }),
    );
    expect(damaged.status).toBe("failure");
    expect(damaged.details.join("\n")).toContain(
      "Installation CA: damaged, its key does not match its certificate.",
    );
  });

  it("warns in a server certificate's last third, by its own lifetime, and fails under 7 days or once expired", () => {
    const servers = (notBefore: number, notAfter: number, state = "valid", reason?: string) => ({
      servers: [
        {
          id: "postgres",
          state,
          ...(reason === undefined ? {} : { reason }),
          notBefore: at(notBefore),
          notAfter: at(notAfter),
        },
        { id: "object-storage", state: "valid", notBefore: at(-30), notAfter: at(795) },
      ],
    });
    // 90 days long: a third is 30 days.
    expect(check(section(servers(-59, 31))).status).toBe("pass");
    const third = check(section(servers(-61, 29)));
    expect(third.status).toBe("warning");
    expect(third.details.join("\n")).toContain(
      "due for renewal: less than a third of its lifetime is left",
    );
    // An 825-day certificate is due with 274 days left, before any fixed threshold would say so.
    expect(check(section(servers(-551, 274))).status).toBe("warning");
    expect(check(section(servers(-80, SERVER_CERTIFICATE_FAILURE_DAYS))).status).toBe("warning");
    expect(check(section(servers(-80, SERVER_CERTIFICATE_FAILURE_DAYS - 1))).status).toBe(
      "failure",
    );
    const expired = check(section(servers(-91, -1, "due", "expired")));
    expect(expired.status).toBe("failure");
    expect(expired.details.join("\n")).toContain(
      `Database server certificate: expired on ${at(-1).slice(0, 10)}.`,
    );
    // The installer's own reason stands, even with time left.
    const untrusted = check(section(servers(-1, 700, "due", "untrusted")));
    expect(untrusted.status).toBe("warning");
    expect(untrusted.details.join("\n")).toContain("the installation CA does not verify it");
  });

  it("fails on a damaged server certificate, and points at the installer for what to do", () => {
    const result = check(
      section({
        servers: [
          { id: "postgres", state: "valid", notBefore: at(-30), notAfter: at(795) },
          { id: "object-storage", state: "damaged", reason: "unreadable-key" },
        ],
      }),
    );
    expect(result.status).toBe("failure");
    expect(result.summary).toBe("Internal certificates need action now (last recorded inspection)");
    expect(result.details).toContain(
      "Object storage's certificate: damaged, its key can't be read. Run the installer on the host, which says how to restore it or have it reissued.",
    );
  });

  it("reports a failed renewal at once, before any threshold", () => {
    const result = check(
      section({ renewalFailure: { id: "postgres", reason: "refused", at: at(-1) } }),
    );
    expect(result.status).toBe("warning");
    expect(result.details).toContain(
      `The last renewal of the database server certificate failed, at ${at(-1)}: the service did not accept the new certificate, so the one before it was put back. The certificate in use was kept. This is reported until a renewal succeeds.`,
    );
  });

  it("reports a renewal not yet verified everywhere it is served, until it is, never as finished", () => {
    const result = check(
      section({ renewalFailure: { id: "object-storage", reason: "unverified", at: at(-1) } }),
    );
    expect(result.status).toBe("warning");
    expect(result.details).toContain(
      `The renewal of the object storage's certificate, at ${at(-1)}, is not finished: the new certificate is in place, but not yet verified everywhere it is served; the one before it is kept to put back. The installer verifies it again on its next run, or ekklesia-install maintenance certificates now. This is reported until it is verified.`,
    );
  });

  it("is skipped without a report, and never passes on one it can't use", () => {
    expect(certificatesCheck({ kind: "not-configured" }, NOW)).toMatchObject({
      status: "skipped",
      summary: "Internal certificates not recorded",
    });
    const broken = certificatesCheck(parse(section({ servers: [] })), NOW);
    expect(broken.status).toBe("warning");
    expect(broken.details).toContain("Its certificates section does not follow its format.");
    const none = certificatesCheck(
      parseInstallationReport({ format: "ekklesia-installation-report", version: 1 }),
      NOW,
    );
    expect(none).toMatchObject({
      status: "warning",
      summary: "Internal certificates: no usable recorded inspection",
    });
    expect(unreadableCertificatesCheck().status).toBe("warning");
  });

  it("prints nothing from the report but its dates, states and fixed words", () => {
    const reading = parse(
      section({
        authority: { state: "damaged", reason: "/srv/secret/ca.key", rotation: "none" },
      }),
    );
    const result = certificatesCheck(reading, NOW);
    expect(JSON.stringify(result)).not.toContain("/srv/secret");
  });
});

describe("with CERTIFICATES=private-ca (ADR 0112 §3a; slice S3b-4)", () => {
  const site = (overrides: Entry = {}): Entry =>
    section({
      siteAuthority: { state: "valid", notBefore: at(-30), notAfter: at(3000), rotation: "none" },
      servers: [
        { id: "postgres", state: "valid", notBefore: at(-30), notAfter: at(795) },
        { id: "object-storage", state: "valid", notBefore: at(-30), notAfter: at(795) },
        { id: "site", state: "valid", notBefore: at(-30), notAfter: at(367) },
      ],
      ...overrides,
    });

  it("reads the site CA beside the installation CA, and the site certificate it signs", () => {
    const result = check(site());
    expect(result.status).toBe("pass");
    expect(result.details).toContain(
      `Site CA: valid until ${at(3000).slice(0, 10)}, 3000 days left.`,
    );
    expect(result.details).toContain(
      `Site certificate (what browsers are served, from the site CA): valid until ${at(367).slice(0, 10)}, 367 days left.`,
    );
  });

  it("refuses a site certificate without the site CA, and the site CA without its certificate", () => {
    const servers = (site().servers as Entry[]).filter((entry) => entry.id !== "site");
    expect(rule(parse(site({ servers })))).toBe("certificates");
    const { siteAuthority: _, ...withoutAuthority } = site();
    expect(rule(parse(withoutAuthority))).toBe("certificates");
  });

  it("judges the site CA by the installation CA's thresholds, naming its own rotation and its devices", () => {
    const warned = check(
      site({
        siteAuthority: {
          state: "valid",
          notBefore: at(-3000),
          notAfter: at(200),
          rotation: "none",
        },
      }),
    );
    expect(warned.status).toBe("warning");
    expect(warned.details.join("\n")).toContain(
      "The site certificate is issued only up to its end; plan its rotation (ekklesia-install ca-rotate --site).",
    );
    const soon = check(
      site({
        siteAuthority: {
          state: "valid",
          notBefore: at(-3000),
          notAfter: at(CERTIFICATE_AUTHORITY_FAILURE_DAYS - 1),
          rotation: "none",
        },
      }),
    );
    expect(soon.status).toBe("failure");
    expect(soon.details.join("\n")).toContain(
      "until every device that trusts it trusts the new one",
    );
    const damaged = check(
      site({ siteAuthority: { state: "damaged", reason: "key-mismatch", rotation: "none" } }),
    );
    expect(damaged.status).toBe("failure");
    expect(damaged.details.join("\n")).toContain(
      "Site CA: damaged, its key does not match its certificate.",
    );
    expect(damaged.details.join("\n")).toContain(
      "A new one would have to be trusted again by every device.",
    );
    // The installation CA's own lines are as they were.
    expect(damaged.details.join("\n")).toContain(
      `Installation CA: valid until ${at(3000).slice(0, 10)}`,
    );
  });

  it("names the site CA in the site certificate's reasons and failures", () => {
    const untrusted = check(
      site({
        servers: [
          { id: "postgres", state: "valid", notBefore: at(-30), notAfter: at(795) },
          { id: "object-storage", state: "valid", notBefore: at(-30), notAfter: at(795) },
          { id: "site", state: "due", reason: "untrusted" },
        ],
        renewalFailure: { id: "site", reason: "authority-key", at: at(-1) },
      }),
    );
    const text = untrusted.details.join("\n");
    expect(text).toContain("due for renewal, the site CA does not verify it.");
    expect(text).toContain("the site CA's key was not on the server to sign it");
    expect(text).not.toContain("the installation CA does not verify it");
  });
});

describe("the section the installer writes (deploy/ekklesia-install)", () => {
  const deploy = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../deploy");
  let directory: string | undefined;
  afterEach(async () => {
    if (directory !== undefined) await rm(directory, { force: true, recursive: true });
    directory = undefined;
  });

  /** A TLS directory made by init-tls.sh, changed by `setup`, then the installer's own
   * `report_content` for it, as Doctor reads it. */
  async function written(setup: string, proxy = "same-origin"): Promise<InstallationReportReading> {
    directory = await mkdtemp(path.join(tmpdir(), "certificates-section-"));
    const lines = (await readFile(path.join(deploy, "ekklesia-install"), "utf8")).split("\n");
    while (lines.at(-1) === "") lines.pop();
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(directory, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    for (const script of ["init-tls.sh", "server-certificate.sh"]) {
      await copyFile(path.join(deploy, "scripts", script), path.join(directory, script));
    }
    const script = `
source "$1/installer.sh"
etc_directory="$1/etc"; state_directory="$1/state"; scripts_directory="$1"; instance=main
exec {operator_input}</dev/null
chown() { :; }
answers[PROXY]=${proxy}; answers[HOSTNAME]=church.example
installation_hostnames() { printf 'church.example\\n'; }
mkdir -p "$state_directory/logs"
sh "$1/init-tls.sh" "$(tls_directory)" >/dev/null 2>&1 || [ $? -eq 77 ]
${setup}
report_content '{"format":"ekklesia-installation-report","version":1}'`;
    const output = execFileSync("bash", ["-c", script, "bash", directory], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    return parseInstallationReport(JSON.parse(output));
  }

  it("is read by Doctor's own parser, and passes on a new installation", async () => {
    const reading = await written(":");
    expect(reading.kind).toBe("read");
    const report = (reading as Extract<InstallationReportReading, { kind: "read" }>).report;
    expect(report.certificates?.authority).toMatchObject({ state: "valid", rotation: "none" });
    expect(report.certificates?.servers.map((entry) => [entry.id, entry.state])).toEqual([
      ["postgres", "valid"],
      ["object-storage", "valid"],
    ]);
    expect(certificatesCheck(reading).status).toBe("pass");
  });

  it("carries a CA kept off the server, damaged material, the routing service's and a failed renewal", async () => {
    const reading = await written(
      `mkdir -p "$(routing_directory)"
       rm "$(tls_directory)/object-storage.crt"
       record_certificate_failure postgres refused
       mv "$(tls_directory)/ca.key" "$1/ca.key.offline"`,
      "other",
    );
    expect(reading.kind).toBe("read");
    const report = (reading as Extract<InstallationReportReading, { kind: "read" }>).report;
    expect(report.certificates).toMatchObject({
      authority: { state: "keyless", reason: "missing-key", rotation: "none" },
      servers: [
        { id: "postgres", state: "valid" },
        { id: "object-storage", state: "damaged", reason: "missing-certificate" },
        { id: "routing", state: "damaged", reason: "missing-key" },
      ],
      renewalFailure: { id: "postgres", reason: "refused" },
    });
    expect(certificatesCheck(reading).status).toBe("failure");
  });

  it("carries the site CA and the site certificate with private-ca, made as the tls step makes them", async () => {
    const reading = await written(
      `answers[CERTIFICATES]=private-ca
       leaf_hostnames() { printf 'church.example\\nstorage.church.example\\n'; }
       ensure_directory() { mkdir -p -- "$3"; chmod "$1" -- "$3"; }
       ensure_site_authority >/dev/null
       renew_due_certificates >/dev/null`,
      "caddy",
    );
    expect(reading.kind).toBe("read");
    const report = (reading as Extract<InstallationReportReading, { kind: "read" }>).report;
    expect(report.certificates?.siteAuthority).toMatchObject({ state: "valid", rotation: "none" });
    expect(report.certificates?.servers.map((entry) => [entry.id, entry.state])).toEqual([
      ["postgres", "valid"],
      ["object-storage", "valid"],
      ["site", "valid"],
    ]);
    const check = certificatesCheck(reading);
    expect(check.status).toBe("pass");
    expect(check.details.join("\n")).toMatch(
      /Site CA: valid until \d{4}-\d{2}-\d{2}, 36\d\d days left\./u,
    );
  });
});
