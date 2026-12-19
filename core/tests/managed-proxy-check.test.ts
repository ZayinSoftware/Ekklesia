import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  type InstallationReportReading,
  MANAGED_PROXY_MAX_SITES,
  PUBLIC_CERTIFICATE_FAILURES,
  PUBLIC_CERTIFICATE_PROBLEMS,
  parseInstallationReport,
} from "../src/diagnostics/installation-report.js";
import {
  managedProxyCheck,
  publicCertificatesCheck,
  TRIAL_WORDS,
  unreadableManagedProxyChecks,
} from "../src/diagnostics/managed-proxy-check.js";

/**
 * The managed proxy (`PROXY=caddy`) in the installation report and in Doctor (ADR 0112 §2, §6; slice
 * S3b-2): the installer's last reading of each site's publicly trusted certificate, and of the
 * listener. The report names no host, Doctor fails only a certificate that is about to fail or has, and
 * never passes the listener while client addresses are unverified.
 */

type Entry = Record<string, unknown>;

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-15T12:00:00Z");

function at(days: number): string {
  return `${new Date(NOW + days * DAY).toISOString().slice(0, 19)}Z`;
}

function site(state: string, untilDays: number, extra: Entry = {}): Entry {
  return { state, notBefore: at(untilDays - 90), notAfter: at(untilDays), ...extra };
}

function section(sites: Entry[], extra: Entry = {}): Entry {
  return {
    inspectedAt: at(0),
    phase: "published",
    clientAddresses: "unverified",
    sites,
    ...extra,
  };
}

function report(managedProxy: unknown): Entry {
  return { format: "ekklesia-installation-report", version: 1, managedProxy };
}

function reading(managedProxy: unknown): InstallationReportReading {
  const result = parseInstallationReport(report(managedProxy));
  expect(result.kind).toBe("read");
  return result;
}

function rule(managedProxy: unknown): string | undefined {
  const result = parseInstallationReport(report(managedProxy));
  expect(result.kind).toBe("unreadable");
  return result.kind === "unreadable" ? result.rule : undefined;
}

describe("the managed proxy's section of the installation report", () => {
  it("reads each site by its place, with its dates or the reason it could not be judged, and its last failure", () => {
    const value = section([
      site("valid", 80),
      { state: "unavailable", reason: "missing", lastFailure: { reason: "dns", at: at(0) } },
      site("warning", 20, { lastFailure: { reason: "ca-unreachable", at: at(-1) } }),
    ]);
    const result = reading(value);
    expect(result.kind === "read" && result.report.managedProxy).toEqual(value);
  });

  it("accepts every state, problem and failure reason, and nothing else", () => {
    for (const state of ["valid", "warning", "error", "expired"])
      reading(section([site(state, 1)]));
    for (const reason of PUBLIC_CERTIFICATE_PROBLEMS) {
      reading(section([{ state: "unavailable", reason }]));
    }
    for (const reason of PUBLIC_CERTIFICATE_FAILURES) {
      reading(section([site("valid", 60, { lastFailure: { reason, at: at(0) } })]));
    }
    expect(rule(section([site("renewing", 60)]))).toBe("managed-proxy");
    expect(rule(section([{ state: "unavailable", reason: "lost" }]))).toBe("managed-proxy");
    expect(
      rule(section([site("valid", 60, { lastFailure: { reason: "CA said no", at: at(0) } })])),
    ).toBe("managed-proxy");
    expect(rule(section([], { phase: "open" }))).toBe("managed-proxy");
    expect(rule(section([site("valid", 60)], { phase: "open" }))).toBe("managed-proxy");
    expect(rule(section([site("valid", 60)], { clientAddresses: "verified" }))).toBe(
      "managed-proxy",
    );
  });

  it("holds no host name or address: an extra key anywhere makes it unusable", () => {
    expect(rule(section([site("valid", 60, { host: "www.example.org" })]))).toBe("structure");
    expect(rule(section([site("valid", 60)], { listenAddress: "192.0.2.10" }))).toBe("structure");
    expect(rule(section([{ state: "unavailable", reason: "missing", notAfter: at(10) }]))).toBe(
      "structure",
    );
    expect(
      rule(
        section([site("valid", 60, { lastFailure: { reason: "dns", at: at(0), detail: "x" } })]),
      ),
    ).toBe("structure");
  });

  it("needs at least one site and at most its bound, dates in order, and real times", () => {
    expect(rule(section([]))).toBe("managed-proxy");
    expect(
      rule(section(Array.from({ length: MANAGED_PROXY_MAX_SITES + 1 }, () => site("valid", 60)))),
    ).toBe("managed-proxy");
    reading(section(Array.from({ length: MANAGED_PROXY_MAX_SITES }, () => site("valid", 60))));
    expect(rule(section([{ state: "valid", notBefore: at(10), notAfter: at(5) }]))).toBe(
      "managed-proxy",
    );
    expect(rule(section([site("valid", 60)], { inspectedAt: "2026-12-15 12:00" }))).toBe(
      "timestamp",
    );
    expect(rule(section([{ state: "valid", notBefore: at(-1) }]))).toBe("structure");
  });
});

describe("certificates.public", () => {
  it("passes when every site's certificate is valid, saying when it was read and from where", () => {
    const check = publicCertificatesCheck(
      reading(section([site("valid", 80), site("valid", 60)])),
      NOW,
    );
    expect(check.status).toBe("pass");
    expect(check.summary).toBe("Public certificates valid");
    expect(check.details[0]).toContain(`at ${at(0)}, through the listener`);
    expect(check.details).toContain(`Site 2 of PUBLIC_HOSTNAMES: valid until ${at(60)}.`);
  });

  it("warns at once of a failed attempt, even with a valid certificate (ADR 0112 §6)", () => {
    const check = publicCertificatesCheck(
      reading(section([site("valid", 80, { lastFailure: { reason: "unauthorized", at: at(0) } })])),
      NOW,
    );
    expect(check.status).toBe("warning");
    expect(check.details[1]).toBe(
      `Site 1 of PUBLIC_HOSTNAMES: valid until ${at(80)}. Its last attempt, at ${at(0)}, failed: the CA did not find the expected challenge answer.`,
    );
  });

  it("warns with a third of the lifetime left, and fails under 7 days or once expired, still served", () => {
    expect(publicCertificatesCheck(reading(section([site("warning", 20)])), NOW).status).toBe(
      "warning",
    );
    const soon = publicCertificatesCheck(reading(section([site("error", 3)])), NOW);
    expect(soon.status).toBe("failure");
    expect(soon.details[1]).toContain("under 7 days left (3 days");
    const expired = publicCertificatesCheck(reading(section([site("expired", -2)])), NOW);
    expect(expired.status).toBe("failure");
    expect(expired.summary).toBe("Public certificates failing");
    expect(expired.details[1]).toContain("EXPIRED");
    expect(expired.details[1]).toContain("never replaced by plain HTTP");
  });

  it("before publish, waits for a certificate not obtained yet with a warning, never a failure", () => {
    const check = publicCertificatesCheck(
      reading(
        section(
          [
            site("valid", 90),
            {
              state: "unavailable",
              reason: "missing",
              lastFailure: { reason: "connection", at: at(0) },
            },
          ],
          { phase: "challenge-only" },
        ),
      ),
      NOW,
    );
    expect(check.status).toBe("warning");
    expect(check.details[0]).toContain("from the routing service's storage (before `publish`)");
    expect(check.details[2]).toBe(
      `Site 2 of PUBLIC_HOSTNAMES: none has been obtained yet; \`publish\` waits for it. Its last attempt, at ${at(0)}, failed: the CA could not connect to this host on port 80.`,
    );
  });

  it("fails, once published, a certificate that does not hold, and none answering through the listener", () => {
    for (const reason of PUBLIC_CERTIFICATE_PROBLEMS) {
      expect(
        publicCertificatesCheck(reading(section([{ state: "unavailable", reason }])), NOW).status,
      ).toBe("failure");
    }
  });

  it("never fails before publish, when nothing is served: what would fail is a warning, and publish is the gate", () => {
    const unpublished = (sites: Entry[]) =>
      publicCertificatesCheck(reading(section(sites, { phase: "challenge-only" })), NOW);
    for (const reason of PUBLIC_CERTIFICATE_PROBLEMS) {
      expect(unpublished([{ state: "unavailable", reason }]).status).toBe("warning");
    }
    expect(unpublished([site("error", 3)]).status).toBe("warning");
    expect(unpublished([site("expired", -1)]).status).toBe("warning");
    expect(unpublished([site("valid", 80)]).status).toBe("pass");
  });

  it("prints nothing but fixed words, dates and places", () => {
    const check = publicCertificatesCheck(
      reading(section([site("valid", 80), { state: "unavailable", reason: "chain" }])),
      NOW,
    );
    expect(check.details.join("\n")).not.toMatch(/example|\d+\.\d+\.\d+\.\d+/u);
    expect(check.details.at(-1)).toBe("`ekklesia-install status` names each site.");
  });
});

describe("network.managed-proxy", () => {
  it("warns while client addresses are unverified, before and after publish (ADR 0112 §2)", () => {
    const closed = managedProxyCheck(
      reading(section([site("valid", 80)], { phase: "challenge-only" })),
    );
    expect(closed).toMatchObject({
      status: "warning",
      summary: "Managed proxy closed until publish; client addresses unverified",
    });
    expect(closed.details).toContain(
      "Closed until `publish`: nothing answers on 443, and port 80 answers only certificate challenges (with DNS-01 or private-ca, nothing).",
    );
    const after = managedProxyCheck(reading(section([site("valid", 80)])));
    expect(after.summary).toBe("Managed proxy published; client addresses unverified");
    expect(after.details.join("\n")).toContain(
      "Client addresses unverified: audit attribution reduced.",
    );
  });
});

describe("an installation reached by its address alone (ADR 0125 §6)", () => {
  it("is read as a trial only when the section says `trial: true`, and is unusable with any other value", () => {
    const trial = reading(section([site("valid", 80)], { trial: true }));
    expect(trial.kind === "read" && trial.report.managedProxy?.trial).toBe(true);
    const other = reading(section([site("valid", 80)]));
    expect(other.kind === "read" && other.report.managedProxy?.trial).toBeUndefined();
    for (const value of [false, "yes", 1, null, {}]) {
      expect(rule(section([site("valid", 80)], { trial: value }))).toBe("managed-proxy");
    }
  });

  it("is said to be a trial first by network.managed-proxy, with nothing else judged differently", () => {
    const value = section([site("valid", 80), site("valid", 80)], { trial: true });
    const check = managedProxyCheck(reading(value));
    expect(TRIAL_WORDS).toBe(
      "Trial installation, reached by its address only: for trying Ekklesia, not for a church's real data.",
    );
    expect(check.status).toBe("warning");
    expect(check.summary).toBe(
      "Trial installation. Managed proxy published; client addresses unverified",
    );
    expect(check.details[0]).toBe(TRIAL_WORDS);
    expect(check.details).toContain(
      "Published: the sites are open on LISTEN_ADDRESS, TCP ports 80 and 443, and object storage on its own port, STORAGE_PORT.",
    );
    // The certificates are judged exactly as any installation's.
    const { trial: _trial, ...plain } = value;
    expect(publicCertificatesCheck(reading(value), NOW)).toEqual(
      publicCertificatesCheck(reading(plain), NOW),
    );
    // An installation that is not a trial never says so.
    const ordinary = managedProxyCheck(reading(plain));
    expect(ordinary.details.join("\n")).not.toContain("Trial");
    expect(ordinary.summary).not.toContain("Trial");
  });
});

describe("both checks without the managed proxy", () => {
  it("are skipped with no report, an unusable one, or an installation without PROXY=caddy", () => {
    const none: InstallationReportReading = { kind: "not-configured" };
    expect(publicCertificatesCheck(none, NOW)).toMatchObject({
      status: "skipped",
      summary: "Public certificates not recorded",
    });
    expect(managedProxyCheck(none).summary).toBe("Managed proxy not recorded");
    const without = parseInstallationReport({ format: "ekklesia-installation-report", version: 1 });
    expect(publicCertificatesCheck(without, NOW).summary).toBe("No public certificates");
    expect(managedProxyCheck(without).summary).toBe("No managed proxy");
    const [certificates, proxy] = unreadableManagedProxyChecks();
    expect(certificates.status).toBe("skipped");
    expect(proxy.status).toBe("skipped");
    expect(certificates.summary).toBe("Public certificates: no usable installation report");
  });
});

const execFileAsync = promisify(execFile);
const installerFile = fileURLToPath(new URL("../../deploy/ekklesia-install", import.meta.url));

/** The installer's managed_report_section, with its readings stubbed: what it writes is what Doctor
 * reads. */
async function installerSection(lines: string, failures: string, published: boolean, extra = "") {
  const work = await mkdtemp(path.join(tmpdir(), "ekklesia-managed-report-"));
  try {
    const source = (await readFile(installerFile, "utf8")).split("\n");
    while (source.at(-1) === "") source.pop();
    expect(source.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${source.slice(0, -1).join("\n")}\n`);
    await writeFile(path.join(work, "lines"), lines);
    await writeFile(path.join(work, "failures"), failures);
    const { stdout } = await execFileAsync(
      "bash",
      [
        "-c",
        [
          `source ${JSON.stringify(path.join(work, "installer.sh"))}`,
          `WORK=${JSON.stringify(work)}`,
          'state_directory="$WORK/state"; mkdir -p "$state_directory/managed-proxy"',
          'cp "$WORK/failures" "$state_directory/managed-proxy/failures"',
          "leaf_hostnames() { printf '%s\\n' www.example.org storage.example.org media.example.org; }",
          `managed_published() { ${published ? "return 0" : "return 1"}; }`,
          extra,
          'managed_report_section "$(cat "$WORK/lines")"',
        ].join("\n"),
      ],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return stdout;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

describe("the section the installer writes (managed_report_section in deploy/ekklesia-install)", () => {
  it("is read by Doctor as written: each host name by its place, its dates or reason, and its last failure", async () => {
    const written = await installerSection(
      [
        "valid www.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z",
        "failed media.example.org refused",
        "",
      ].join("\n"),
      [
        "media.example.org ca-unreachable 2026-12-15T10:00:00Z",
        "gone.example.org dns 2026-12-14T10:00:00Z",
        "www.example.org bogus 2026-12-15T10:00:00Z",
        "",
      ].join("\n"),
      true,
    );
    expect(written).not.toMatch(/example/u);
    const result = parseInstallationReport({
      format: "ekklesia-installation-report",
      version: 1,
      managedProxy: JSON.parse(written),
    });
    expect(result.kind).toBe("read");
    const section = result.kind === "read" ? result.report.managedProxy : undefined;
    expect(section?.phase).toBe("published");
    expect(section?.clientAddresses).toBe("unverified");
    expect(section?.sites).toEqual([
      { state: "valid", notBefore: "2026-12-01T00:00:00Z", notAfter: "2027-03-01T00:00:00Z" },
      // No reading for the second name: never counted as valid.
      { state: "unavailable", reason: "unchecked" },
      {
        state: "unavailable",
        reason: "refused",
        lastFailure: { reason: "ca-unreachable", at: "2026-12-15T10:00:00Z" },
      },
    ]);
  });

  it("says a trial is one (ADR 0125 §6), and says nothing of it for any other installation", async () => {
    const lines = "valid www.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z\n";
    const trial = await installerSection(lines, "", true, "address_only() { return 0; }");
    const plain = await installerSection(lines, "", true, "address_only() { return 1; }");
    expect(trial).toContain('"clientAddresses":"unverified","trial":true,"sites":[');
    expect(plain).not.toContain("trial");
    for (const written of [trial, plain]) {
      expect(written.endsWith("]}")).toBe(true);
      const result = parseInstallationReport({
        format: "ekklesia-installation-report",
        version: 1,
        managedProxy: JSON.parse(written),
      });
      expect(result.kind).toBe("read");
    }
  });

  it("says challenge-only before publish, and turns any reading it does not know into unchecked", async () => {
    const written = await installerSection(
      [
        "valid www.example.org not-a-date 2027-03-01T00:00:00Z",
        "failed storage.example.org something-new",
        "renewing media.example.org",
        "",
      ].join("\n"),
      "",
      false,
    );
    const result = parseInstallationReport({
      format: "ekklesia-installation-report",
      version: 1,
      managedProxy: JSON.parse(written),
    });
    expect(result.kind).toBe("read");
    const section = result.kind === "read" ? result.report.managedProxy : undefined;
    expect(section?.phase).toBe("challenge-only");
    expect(section?.sites.map((site) => site.state === "unavailable" && site.reason)).toEqual([
      "unchecked",
      "unchecked",
      "unchecked",
    ]);
  });
});
