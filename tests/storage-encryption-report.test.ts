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
 * scripts/test-installer.sh.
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
const DISK = `sha256:${"a".repeat(64)}`;
const OTHER_DISK = `sha256:${"b".repeat(64)}`;
const SWAP = `sha256:${"c".repeat(64)}`;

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

interface Output {
  readonly code: number;
  readonly locations: ReadonlyMap<string, { result: string; detail: string; identity: string }>;
  readonly confirmations: readonly Line[];
  readonly summary: string;
  readonly report: unknown;
  readonly record: unknown;
  readonly raw: string;
}

async function render(
  inspectionText: string | undefined,
  confirmations?: string,
  inspected = INSPECTED,
): Promise<Output> {
  const directory = await mkdtemp(path.join(tmpdir(), "storage-encryption-report-"));
  scratch.push(directory);
  const inspectionFile = path.join(directory, "inspection");
  await writeFile(
    inspectionFile,
    `inspected ${inspected}\n${inspectionText === undefined ? "" : inspectionText}`,
  );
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
  let summary = "";
  let report: unknown;
  let record: unknown;
  for (const line of stdout.split("\n").filter((entry) => entry !== "")) {
    const [kind, ...fields] = line.split("\t");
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
    locations,
    raw: stdout,
    record,
    report,
    summary,
  };
}

const text = (lines: readonly Line[]): string =>
  lines.map((line) => `${line.join("\t")}\n`).join("");

function verification(
  id: string,
  identity = DISK,
  options: { at?: string; by?: string; how?: string } = {},
): string {
  return `${[id, identity, options.at ?? EARLIER, options.by ?? "A. Operator", options.how ?? "Encryption at rest is on in the hypervisor's console"].join("\t")}\n`;
}

function locationsOf(report: unknown): readonly Record<string, unknown>[] {
  return (report as { storageEncryption: { locations: Record<string, unknown>[] } })
    .storageEncryption.locations;
}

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
    expect(output.locations.get("backup-share")?.identity).toBe("unstable");
    // Identities bind verifications; they are never in the report.
    expect(JSON.stringify(output.report)).not.toContain("sha256");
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
        expect(output.locations.get(id), id).toEqual({
          result: "cannot-be-confirmed",
          detail: "detection-failed",
          identity: "unstable",
        });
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
    };
    for (const [name, lines] of Object.entries(broken)) {
      const output = await render(text(lines));
      expect(output.code, name).toBe(0);
      expect(output.locations.get("docker")?.detail, name).toBe("detection-failed");
      expect(output.locations.get("swap")?.detail, name).toBe("detection-failed");
    }
  });

  it("reports a location the inspection did not name as unjudged, and the rest as found", async () => {
    const lines = inspection().filter((line) => line[1] !== "docker");
    const output = await render(text(lines));
    expect(output.locations.get("docker")).toEqual({
      result: "cannot-be-confirmed",
      detail: "detection-failed",
      identity: "unstable",
    });
    expect(output.locations.get("data")?.detail).toBe("virtual-machine");
  });

  it("refuses an inspection without the time it was made, and a wrong call", async () => {
    expect((await render(text(inspection()), undefined, "yesterday")).code).toBe(65);
    expect((await render(text(inspection()), undefined, "2026-02-30T10:00:00Z")).code).toBe(65);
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
          state: "changed",
          confirmedAt: EARLIER,
          by: "A. Operator",
          how: "Encryption at rest is on in the hypervisor's console",
        },
        { location: null, state: "invalid" },
      ],
    });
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
  });

  it("is void once the storage has changed, and never applied over an unstable identity", async () => {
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
      ["data", "changed"],
      ["audit-key", "unstable"],
    ]);
    expect(JSON.stringify(output.report)).not.toContain("A. Operator");
  });

  it("is never kept over a failed inspection, or one older than itself", async () => {
    const failed = await render(undefined, verification("data"));
    expect(failed.locations.get("data")?.result).toBe("cannot-be-confirmed");
    expect(failed.confirmations[0]?.slice(0, 2)).toEqual(["data", "inspection-failed"]);

    for (const unjudged of ["unreadable", "missing", "inside-container"]) {
      const output = await render(
        text(inspection({ data: ["cannot-be-confirmed", unjudged, DISK] })),
        verification("data"),
      );
      expect(output.locations.get("data")?.result, unjudged).toBe("cannot-be-confirmed");
      expect(output.confirmations[0]?.[1], unjudged).toBe("inspection-failed");
    }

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
  });

  it("never shows or applies a line it does not accept", async () => {
    const lines = [
      verification("backup-share"),
      verification("mail"),
      verification("data", "sha256:abc"),
      verification("data", DISK, { at: "2026-12-04 09:30" }),
      verification("data", DISK, { by: "" }),
      verification("data", DISK, { by: " padded" }),
      verification("data", DISK, { by: "x".repeat(121) }),
      verification("data", DISK, { how: "y".repeat(501) }),
      verification("data", DISK, { by: "Bell\u0007" }),
      verification("data", DISK, { how: "Right-to-left \u202e override" }),
      verification("data", DISK, { by: "José" }),
      `data\t${DISK}\t${EARLIER}\tA. Operator\n`,
      `data\t\t${DISK}\t${EARLIER}\tA. Operator\thow\n`,
    ];
    for (const line of lines) {
      const output = await render(text(inspection()), line);
      expect(output.confirmations, line).toEqual([["-", "invalid", "-", "-", "-"]]);
      expect(output.locations.get("data")?.result, line).toBe("cannot-be-confirmed");
      expect(output.raw, line).not.toContain("Operator");
    }
    const maximal = await render(
      text(inspection()),
      verification("data", DISK, { by: "x".repeat(120), how: "y".repeat(500) }),
    );
    expect(maximal.confirmations[0]?.[1]).toBe("applies");
  });

  it("applies neither of two verifications for one location", async () => {
    const output = await render(text(inspection()), verification("data") + verification("data"));
    expect(output.locations.get("data")?.result).toBe("cannot-be-confirmed");
    expect(output.confirmations).toEqual([
      ["-", "invalid", "-", "-", "-"],
      ["-", "invalid", "-", "-", "-"],
    ]);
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
