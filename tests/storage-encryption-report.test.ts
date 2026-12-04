import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The installation report's storage-encryption section, as deploy/scripts/storage-encryption-report.sh
 * builds it from the installer's last inspection and its operator's recorded independent
 * verifications (ADR 0102 §16, slice S10c; ADR 0103 §3). Doctor's own parser accepts what it writes
 * (core/tests/installation-report.test.ts); the installer's use of it is proved by
 * tests/installer-storage-encryption.test.ts and scripts/test-installer.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(repositoryRoot, "deploy", "scripts", "storage-encryption-report.sh");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

const INSPECTED = "2026-12-04T10:00:00Z";
const EARLIER = "2026-12-04T09:30:00Z";
const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const OTHER_INSTALLATION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const HOST = `sha256:${"d".repeat(64)}`;
const OTHER_HOST = `sha256:${"e".repeat(64)}`;
const DISK = `sha256:${"a".repeat(64)}`;
const OTHER_DISK = `sha256:${"b".repeat(64)}`;
const SWAP = `sha256:${"c".repeat(64)}`;
const VOIDS = ["void-storage", "void-host", "void-installation", "void-restore", "void-recovery"];

type Line = readonly string[];

/** storage-encryption.sh's output for a host whose every location is on the given storage. */
function inspection(
  locations: Readonly<Record<string, readonly [string, string, string]>> = {},
  host = "virtualization=vm\tcontainer=no",
): Line[] {
  const all: Record<string, readonly [string, string, string]> = {
    docker: ["cannot-be-confirmed", "virtual-machine", DISK],
    configuration: ["cannot-be-confirmed", "virtual-machine", DISK],
    data: ["cannot-be-confirmed", "virtual-machine", DISK],
    "audit-key": ["cannot-be-confirmed", "virtual-machine", DISK],
    swap: ["detected", "swap-off", SWAP],
    ...locations,
  };
  const lines: Line[] = [
    ["format", "ekklesia-storage-encryption", "1"],
    ["host", ...host.split("\t")],
  ];
  for (const [id, [result, detail, identity]] of Object.entries(all)) {
    lines.push(["evidence", id, "what was found, for a person"]);
    lines.push(["location", id, result, detail, identity]);
  }
  lines.push(["summary", "cannot-be-confirmed"]);
  return lines;
}

interface Header {
  readonly inspected?: string;
  readonly installation?: string;
  readonly host?: string;
  /** `excluded` lines, each LOCATION and DETAIL. */
  readonly excluded?: readonly (readonly [string, string])[];
  /** The whole header, in place of the one the fields above make. */
  readonly raw?: string;
}

interface Output {
  readonly code: number;
  readonly locations: ReadonlyMap<string, { result: string; detail: string; identity: string }>;
  readonly confirmations: readonly Line[];
  /** The verifications file's lines as the installer must now keep them. */
  readonly kept: readonly string[];
  readonly summary: string;
  readonly report: unknown;
  readonly record: unknown;
  /** Everything but the lines the installer keeps: what can reach a person, the report or the record. */
  readonly shown: string;
}

function headerText(header: Header): string {
  if (header.raw !== undefined) return header.raw;
  const excluded = (header.excluded ?? []).map(([id, detail]) => `excluded\t${id}\t${detail}\n`);
  return [
    `inspected ${header.inspected ?? INSPECTED}\n`,
    `installation ${header.installation ?? INSTALLATION}\n`,
    `host ${header.host ?? HOST}\n`,
    ...excluded,
  ].join("");
}

async function render(
  inspectionText: string | undefined,
  confirmations?: string,
  header: Header = {},
): Promise<Output> {
  const directory = await mkdtemp(path.join(tmpdir(), "storage-encryption-report-"));
  scratch.push(directory);
  const inspectionFile = path.join(directory, "inspection");
  await writeFile(inspectionFile, `${headerText(header)}${inspectionText ?? ""}`);
  const args = [script, inspectionFile];
  if (confirmations !== undefined) {
    const file = path.join(directory, "verifications");
    await writeFile(file, confirmations);
    args.push(file);
  }
  let stdout = "";
  let code = 0;
  try {
    ({ stdout } = await execFileAsync("bash", args, {
      env: { PATH: process.env.PATH ?? "" },
    }));
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    code = failure.code ?? 1;
    stdout = failure.stdout ?? "";
  }
  const locations = new Map<string, { result: string; detail: string; identity: string }>();
  const confirmationLines: Line[] = [];
  const kept: string[] = [];
  const shown: string[] = [];
  let summary = "";
  let report: unknown;
  let record: unknown;
  for (const line of stdout.split("\n").filter((entry) => entry !== "")) {
    const [kind, ...fields] = line.split("\t");
    if (kind === "verification") {
      kept.push(fields.join("\t"));
      continue;
    }
    shown.push(line);
    if (kind === "location") {
      expect(fields).toHaveLength(4);
      const [id = "", result = "", detail = "", identity = ""] = fields;
      locations.set(id, { detail, identity, result });
    } else if (kind === "confirmation") {
      expect(fields).toHaveLength(5);
      confirmationLines.push(fields);
    } else if (kind === "summary") {
      summary = fields[0] ?? "";
    } else if (kind === "report") {
      expect(fields).toHaveLength(1);
      report = JSON.parse(fields[0] ?? "");
    } else if (kind === "record") {
      expect(fields).toHaveLength(1);
      record = JSON.parse(fields[0] ?? "");
    } else {
      throw new Error(`unexpected line: ${line}`);
    }
  }
  return {
    code,
    confirmations: confirmationLines,
    kept,
    locations,
    record,
    report,
    shown: shown.join("\n"),
    summary,
  };
}

const text = (lines: readonly Line[]): string =>
  lines.map((line) => `${line.join("\t")}\n`).join("");

interface Recorded {
  readonly state?: string;
  readonly installation?: string;
  readonly host?: string;
  readonly at?: string;
  readonly by?: string;
  readonly how?: string;
}

/** One line of the verifications file, without its newline. */
function recorded(id: string, identity = DISK, options: Recorded = {}): string {
  return [
    id,
    options.state ?? "recorded",
    options.installation ?? INSTALLATION,
    options.host ?? HOST,
    identity,
    options.at ?? EARLIER,
    options.by ?? "A. Operator",
    options.how ?? "Encryption at rest is on in the hypervisor's console",
  ].join("\t");
}

const verification = (id: string, identity = DISK, options: Recorded = {}): string =>
  `${recorded(id, identity, options)}\n`;

function locationsOf(report: unknown): readonly Record<string, unknown>[] {
  return (report as { storageEncryption: { locations: Record<string, unknown>[] } })
    .storageEncryption.locations;
}

const UNJUDGED = { result: "cannot-be-confirmed", detail: "detection-failed", identity: "-" };

describe("the report it builds from an inspection", () => {
  it("reports every location as inspected, in order, with the backup share not yet configured", async () => {
    const output = await render(
      text(
        inspection({
          configuration: ["not-encrypted", "no-encryption-layer", DISK],
          data: ["detected", "dm-crypt", OTHER_DISK],
        }),
      ),
    );
    expect(output.code).toBe(0);
    expect(output.report).toEqual({
      format: "ekklesia-installation-report",
      version: 1,
      storageEncryption: {
        detectedAt: INSPECTED,
        locations: [
          {
            id: "docker",
            result: "cannot-be-confirmed",
            detail: "virtual-machine",
          },
          {
            id: "configuration",
            result: "not-encrypted",
            detail: "no-encryption-layer",
          },
          { id: "data", result: "detected", detail: "dm-crypt" },
          {
            id: "audit-key",
            result: "cannot-be-confirmed",
            detail: "virtual-machine",
          },
          { id: "swap", result: "detected", detail: "swap-off" },
          {
            id: "backup-share",
            result: "cannot-be-confirmed",
            detail: "not-configured",
          },
        ],
        summary: "not-encrypted",
      },
    });
    expect(output.summary).toBe("not-encrypted");
    expect(output.locations.get("data")).toEqual({
      result: "detected",
      detail: "dm-crypt",
      identity: OTHER_DISK,
    });
    expect(output.locations.get("backup-share")?.identity).toBe("-");
    // Identities, the host's and the installation's bind verifications; they are never in the report.
    expect(JSON.stringify(output.report)).not.toContain("sha256");
    expect(JSON.stringify(output.report)).not.toContain(INSTALLATION);
    expect(output.kept).toEqual([]);
  });

  it("summarizes by the weakest local result, never the backup share", async () => {
    const all = (result: string, detail: string) =>
      Object.fromEntries(
        ["docker", "configuration", "data", "audit-key"].map((id) => [
          id,
          [result, detail, DISK] as const,
        ]),
      );
    expect((await render(text(inspection(all("detected", "dm-crypt"))))).summary).toBe("confirmed");
    expect(
      (
        await render(
          text(
            inspection({
              ...all("detected", "dm-crypt"),
              swap: ["cannot-be-confirmed", "virtual-machine", SWAP],
            }),
          ),
        )
      ).summary,
    ).toBe("cannot-be-confirmed");
  });

  it("counts a failed inspection as every location unjudged, never as an old result", async () => {
    for (const failed of [undefined, ""]) {
      const output = await render(failed);
      expect(output.code).toBe(0);
      for (const id of ["docker", "configuration", "data", "audit-key", "swap"]) {
        expect(output.locations.get(id), id).toEqual(UNJUDGED);
      }
      expect(output.summary).toBe("cannot-be-confirmed");
    }
  });

  it("counts the whole inspection failed over any line out of place", async () => {
    const good = inspection();
    const broken: Record<string, Line[]> = {
      "another format": [["format", "ekklesia-storage-encryption", "2"], ...good.slice(1)],
      "no summary": good.slice(0, -1),
      "a line after the summary": [...good, ["evidence", "data", "late"]],
      "an unknown location": [
        ...good.slice(0, -1),
        ["location", "mail", "detected", "dm-crypt", DISK],
        ["summary", "detected"],
      ],
      "a location twice": [
        ...good.slice(0, -1),
        ["location", "data", "detected", "dm-crypt", DISK],
        ["summary", "detected"],
      ],
      "an unknown detail": good.map((line) =>
        line[1] === "docker" && line[0] === "location"
          ? ["location", "docker", "detected", "luks", DISK]
          : line,
      ),
      "a result and detail that disagree": good.map((line) =>
        line[1] === "docker" && line[0] === "location"
          ? ["location", "docker", "detected", "virtual-machine", DISK]
          : line,
      ),
      "swap off anywhere but swap": good.map((line) =>
        line[1] === "data" && line[0] === "location"
          ? ["location", "data", "detected", "swap-off", DISK]
          : line,
      ),
      "an identity that is not a digest": good.map((line) =>
        line[1] === "docker" && line[0] === "location"
          ? ["location", "docker", "cannot-be-confirmed", "virtual-machine", "disk:naa.5000"]
          : line,
      ),
      "an extra field": good.map((line) =>
        line[1] === "docker" && line[0] === "location" ? [...line, "more"] : line,
      ),
      "an empty field": good.map((line) =>
        line[1] === "docker" && line[0] === "location"
          ? ["location", "docker", "", "cannot-be-confirmed", "virtual-machine", DISK]
          : line,
      ),
      "an unknown line": [...good.slice(0, 2), ["note", "anything"], ...good.slice(2)],
      "no host line": good.filter((line) => line[0] !== "host"),
      "a header line among the check's": [
        ...good.slice(0, 2),
        ["excluded", "docker", "unsupported"],
        ...good.slice(2),
      ],
    };
    for (const [name, lines] of Object.entries(broken)) {
      const output = await render(text(lines));
      expect(output.code, name).toBe(0);
      expect(output.locations.get("docker"), name).toEqual(UNJUDGED);
      expect(output.locations.get("swap"), name).toEqual(UNJUDGED);
    }
  });

  it("reports a location the inspection did not name as unjudged, and the rest as found", async () => {
    const lines = inspection().filter((line) => line[1] !== "docker");
    const output = await render(text(lines));
    expect(output.locations.get("docker")).toEqual(UNJUDGED);
    expect(output.locations.get("data")?.detail).toBe("virtual-machine");
  });

  it("reports a location the inspection found but could not judge without an identity", async () => {
    for (const unjudged of ["unreadable", "missing", "inside-container"]) {
      const output = await render(
        text(inspection({ data: ["cannot-be-confirmed", unjudged, DISK] })),
      );
      expect(output.locations.get("data"), unjudged).toEqual({
        result: "cannot-be-confirmed",
        detail: unjudged,
        identity: "-",
      });
    }
    const unstable = await render(
      text(inspection({ data: ["cannot-be-confirmed", "virtual-machine", "unstable"] })),
    );
    expect(unstable.locations.get("data")?.identity).toBe("unstable");
  });

  it("reports a location the installer did not inspect as excluded, whatever the check said of it", async () => {
    const output = await render(text(inspection({ docker: ["detected", "dm-crypt", DISK] })), "", {
      excluded: [
        ["docker", "unsupported"],
        ["data", "detection-failed"],
      ],
    });
    expect(output.code).toBe(0);
    expect(output.locations.get("docker")).toEqual({
      result: "cannot-be-confirmed",
      detail: "unsupported",
      identity: "-",
    });
    expect(output.locations.get("data")).toEqual({
      result: "cannot-be-confirmed",
      detail: "detection-failed",
      identity: "-",
    });
    expect(output.locations.get("configuration")?.identity).toBe(DISK);

    // Every location excluded, and no check run: Docker's daemon is another host's.
    const remote = await render(undefined, undefined, {
      excluded: ["docker", "configuration", "data", "audit-key", "swap"].map(
        (id) => [id, "unsupported"] as const,
      ),
    });
    for (const id of ["docker", "configuration", "data", "audit-key", "swap"]) {
      expect(remote.locations.get(id)?.detail, id).toBe("unsupported");
    }

    // From inside a container nothing is judged, and that is the reason given.
    const contained = await render(
      text(inspection({}, "virtualization=none\tcontainer=yes")),
      undefined,
      { excluded: [["docker", "unsupported"]] },
    );
    expect(contained.locations.get("docker")?.detail).toBe("inside-container");
  });

  it("refuses an inspection whose header is not valid, and a wrong call", async () => {
    const header = (fields: Header) => render(text(inspection()), undefined, fields);
    const invalid: Record<string, Header> = {
      "a time that is not one": { inspected: "yesterday" },
      "a day that does not exist": { inspected: "2026-02-30T10:00:00Z" },
      "an installation that is not one": { installation: "instance-a" },
      "an installation in capitals": { installation: INSTALLATION.toUpperCase() },
      "a host that is not a digest": { host: "machine-id:0123" },
      "excluded backup share": { excluded: [["backup-share", "unsupported"]] },
      "excluded unknown location": { excluded: [["mail", "unsupported"]] },
      "excluded for another reason": { excluded: [["docker", "virtual-machine"]] },
      "excluded twice": {
        excluded: [
          ["docker", "unsupported"],
          ["docker", "detection-failed"],
        ],
      },
      "no installation line": { raw: `inspected ${INSPECTED}\nhost ${HOST}\n` },
      "no host line": { raw: `inspected ${INSPECTED}\ninstallation ${INSTALLATION}\n` },
      "lines out of order": {
        raw: `installation ${INSTALLATION}\ninspected ${INSPECTED}\nhost ${HOST}\n`,
      },
      "an excluded line with more": {
        raw: `inspected ${INSPECTED}\ninstallation ${INSTALLATION}\nhost ${HOST}\nexcluded\tdocker\tunsupported\tmore\n`,
      },
    };
    for (const [name, fields] of Object.entries(invalid)) {
      expect((await header(fields)).code, name).toBe(65);
    }
    expect((await header({ host: "unstable" })).code).toBe(0);
    await expect(execFileAsync("bash", [script])).rejects.toMatchObject({
      code: 64,
    });
  });
});

describe("an operator's recorded independent verification", () => {
  it("is kept in the installation record with its state, beside what the report holds", async () => {
    const output = await render(
      text(inspection()),
      verification("data") + verification("docker", OTHER_DISK) + "anything\n",
    );
    const section = (output.report as { storageEncryption: object }).storageEncryption;
    expect(output.record).toEqual({
      ...section,
      verifications: [
        {
          location: "data",
          state: "applies",
          confirmedAt: EARLIER,
          by: "A. Operator",
          how: "Encryption at rest is on in the hypervisor's console",
        },
        {
          location: "docker",
          state: "void-storage",
          confirmedAt: EARLIER,
          by: "A. Operator",
          how: "Encryption at rest is on in the hypervisor's console",
        },
        { location: null, state: "invalid" },
      ],
    });
    // The void is kept for good; the line it cannot read is kept as it is.
    expect(output.kept).toEqual([
      recorded("data"),
      recorded("docker", OTHER_DISK, { state: "void-storage" }),
      "anything",
    ]);
    expect((await render(text(inspection()))).record).toMatchObject({ verifications: [] });
  });

  it("applies over the storage it was recorded against, keeping what the host saw", async () => {
    const output = await render(
      text(
        inspection({
          configuration: ["not-encrypted", "no-encryption-layer", OTHER_DISK],
        }),
      ),
      verification("data") +
        verification("configuration", OTHER_DISK, {
          by: "B. Operator",
          how: "Self-encrypting drive, checked with sedutil",
        }),
    );
    expect(output.locations.get("data")?.result).toBe("independently-verified");
    expect(output.confirmations).toEqual([
      [
        "data",
        "applies",
        EARLIER,
        "A. Operator",
        "Encryption at rest is on in the hypervisor's console",
      ],
      [
        "configuration",
        "applies",
        EARLIER,
        "B. Operator",
        "Self-encrypting drive, checked with sedutil",
      ],
    ]);
    expect(locationsOf(output.report)).toContainEqual({
      id: "data",
      result: "independently-verified",
      detail: "virtual-machine",
      confirmation: {
        by: "A. Operator",
        how: "Encryption at rest is on in the hypervisor's console",
        confirmedAt: EARLIER,
      },
    });
    expect(locationsOf(output.report)).toContainEqual(
      expect.objectContaining({
        id: "configuration",
        result: "independently-verified",
        detail: "no-encryption-layer",
      }),
    );
    // docker, audit-key and the backup share are still not confirmed.
    expect(output.summary).toBe("cannot-be-confirmed");
    expect(output.kept).toEqual([
      recorded("data"),
      recorded("configuration", OTHER_DISK, {
        by: "B. Operator",
        how: "Self-encrypting drive, checked with sedutil",
      }),
    ]);
  });

  it("is void for good once its storage has changed, or cannot be identified", async () => {
    const output = await render(
      text(
        inspection({
          "audit-key": ["cannot-be-confirmed", "virtual-machine", "unstable"],
        }),
      ),
      verification("data", OTHER_DISK) + verification("audit-key"),
    );
    expect(output.locations.get("data")?.result).toBe("cannot-be-confirmed");
    expect(output.locations.get("audit-key")?.result).toBe("cannot-be-confirmed");
    expect(output.confirmations.map((line) => line.slice(0, 2))).toEqual([
      ["data", "void-storage"],
      ["audit-key", "void-storage"],
    ]);
    expect(JSON.stringify(output.report)).not.toContain("A. Operator");
    expect(output.kept).toEqual([
      recorded("data", OTHER_DISK, { state: "void-storage" }),
      recorded("audit-key", DISK, { state: "void-storage" }),
    ]);

    // The earlier storage returns, and the void verification still never applies.
    const returned = await render(text(inspection()), `${output.kept.join("\n")}\n`);
    expect(returned.locations.get("data")?.result).toBe("cannot-be-confirmed");
    expect(returned.locations.get("audit-key")?.result).toBe("cannot-be-confirmed");
    expect(returned.confirmations.map((line) => line.slice(0, 2))).toEqual([
      ["data", "void-storage"],
      ["audit-key", "void-storage"],
    ]);
    expect(returned.kept).toEqual(output.kept);
  });

  it("is bound to its installation and its host, and void for good on another", async () => {
    const elsewhere = await render(
      text(inspection()),
      verification("data", DISK, { installation: OTHER_INSTALLATION }) +
        verification("configuration", DISK, { host: OTHER_HOST }),
    );
    expect(elsewhere.confirmations.map((line) => line.slice(0, 2))).toEqual([
      ["data", "void-installation"],
      ["configuration", "void-host"],
    ]);
    expect(elsewhere.locations.get("data")?.result).toBe("cannot-be-confirmed");
    expect(elsewhere.locations.get("configuration")?.result).toBe("cannot-be-confirmed");
    expect(elsewhere.kept).toEqual([
      recorded("data", DISK, { installation: OTHER_INSTALLATION, state: "void-installation" }),
      recorded("configuration", DISK, { host: OTHER_HOST, state: "void-host" }),
    ]);

    // Inspected again on the host and for the installation it was recorded on: still void.
    const back = await render(text(inspection()), `${elsewhere.kept.join("\n")}\n`, {
      installation: OTHER_INSTALLATION,
      host: OTHER_HOST,
    });
    expect(back.locations.get("data")?.result).toBe("cannot-be-confirmed");
    expect(back.locations.get("configuration")?.result).toBe("cannot-be-confirmed");
    expect(back.kept).toEqual(elsewhere.kept);

    // Another installation is judged before anything else, a host that cannot be identified too.
    const unidentified = await render(
      undefined,
      verification("data", DISK, { installation: OTHER_INSTALLATION }),
      { host: "unstable" },
    );
    expect(unidentified.confirmations[0]?.[1]).toBe("void-installation");
  });

  it("is never applied, and never voided, by an inspection that could not judge it", async () => {
    const line = verification("data");
    const cases: Record<string, Promise<Output>> = {
      "a failed inspection": render(undefined, line),
      "a host that cannot be identified": render(text(inspection()), line, { host: "unstable" }),
      "an excluded location": render(text(inspection()), line, {
        excluded: [["data", "unsupported"]],
      }),
      "an unreadable location": render(
        text(inspection({ data: ["cannot-be-confirmed", "unreadable", OTHER_DISK] })),
        line,
      ),
      "a missing location": render(
        text(inspection({ data: ["cannot-be-confirmed", "missing", OTHER_DISK] })),
        line,
      ),
      "inside a container": render(
        text(
          inspection(
            { data: ["cannot-be-confirmed", "inside-container", OTHER_DISK] },
            "virtualization=none\tcontainer=yes",
          ),
        ),
        line,
      ),
    };
    for (const [name, pending] of Object.entries(cases)) {
      const output = await pending;
      expect(output.locations.get("data")?.result, name).toBe("cannot-be-confirmed");
      expect(output.confirmations[0]?.[1], name).toBe("inspection-failed");
      expect(output.kept, name).toEqual([recorded("data")]);
    }
  });

  it("is never applied over an inspection older than itself", async () => {
    const later = await render(
      text(inspection()),
      verification("data", DISK, { at: "2026-12-04T10:00:01Z" }),
    );
    expect(later.locations.get("data")?.result).toBe("cannot-be-confirmed");
    expect(later.confirmations[0]?.[1]).toBe("inspection-failed");
    const same = await render(text(inspection()), verification("data", DISK, { at: INSPECTED }));
    expect(same.locations.get("data")?.result).toBe("independently-verified");
  });

  it("is not needed where encryption is detected", async () => {
    const output = await render(
      text(inspection({ data: ["detected", "dm-crypt", DISK] })),
      verification("data"),
    );
    expect(output.locations.get("data")?.result).toBe("detected");
    expect(output.confirmations[0]?.[1]).toBe("not-needed");
    expect(output.kept).toEqual([recorded("data")]);
  });

  it("is never applied once void, for any reason, over the very storage it names", async () => {
    for (const state of VOIDS) {
      const output = await render(text(inspection()), verification("data", DISK, { state }));
      expect(output.locations.get("data")?.result, state).toBe("cannot-be-confirmed");
      expect(output.confirmations[0]?.[1], state).toBe(state);
      expect(output.kept, state).toEqual([recorded("data", DISK, { state })]);
      expect(JSON.stringify(output.report), state).not.toContain("A. Operator");
    }
  });

  it("never shows or applies a line it does not accept, and keeps it as it is", async () => {
    const lines = [
      verification("backup-share"),
      verification("mail"),
      verification("data", "sha256:abc"),
      verification("data", "unstable"),
      verification("data", DISK, { state: "applies" }),
      verification("data", DISK, { state: "void" }),
      verification("data", DISK, { installation: "instance-a" }),
      verification("data", DISK, { host: "unstable" }),
      verification("data", DISK, { at: "2026-12-04 09:30" }),
      verification("data", DISK, { by: "" }),
      verification("data", DISK, { by: " padded" }),
      verification("data", DISK, { by: "x".repeat(121) }),
      verification("data", DISK, { how: "y".repeat(501) }),
      verification("data", DISK, { by: "Bell\u0007" }),
      verification("data", DISK, { how: "Right-to-left \u202e override" }),
      verification("data", DISK, { by: "José" }),
      // The format before verifications were bound to their installation and host.
      `data\t${DISK}\t${EARLIER}\tA. Operator\thow\n`,
      `${recorded("data")}\tmore\n`,
      `data\trecorded\t\t${HOST}\t${DISK}\t${EARLIER}\tA. Operator\thow\n`,
    ];
    for (const line of lines) {
      const output = await render(text(inspection()), line);
      expect(output.confirmations, line).toEqual([["-", "invalid", "-", "-", "-"]]);
      expect(output.locations.get("data")?.result, line).toBe("cannot-be-confirmed");
      expect(output.shown, line).not.toContain("Operator");
      expect(output.kept, line).toEqual([line.replace(/\n$/u, "")]);
    }
    const maximal = await render(
      text(inspection()),
      verification("data", DISK, { by: "x".repeat(120), how: "y".repeat(500) }),
    );
    expect(maximal.confirmations[0]?.[1]).toBe("applies");
  });

  it("applies neither of two verifications for one location, a void one among them", async () => {
    for (const second of [
      verification("data"),
      verification("data", DISK, { state: "void-storage" }),
    ]) {
      const output = await render(text(inspection()), verification("data") + second);
      expect(output.locations.get("data")?.result).toBe("cannot-be-confirmed");
      expect(output.confirmations).toEqual([
        ["-", "invalid", "-", "-", "-"],
        ["-", "invalid", "-", "-", "-"],
      ]);
      expect(output.kept).toHaveLength(2);
    }
  });

  it("writes the operator's words as JSON strings, quotes and backslashes too", async () => {
    const how = String.raw`The console's "Encryption" page shows C:\ as encrypted`;
    const output = await render(text(inspection()), verification("data", DISK, { how }));
    expect(locationsOf(output.report)).toContainEqual(
      expect.objectContaining({
        id: "data",
        confirmation: expect.objectContaining({ how }),
      }),
    );
  });
});
