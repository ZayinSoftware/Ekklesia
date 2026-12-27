import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type DoctorCheck,
  type DoctorReport,
  doctorRequirementOutcome,
  doctorFailuresLine,
  parseDoctorArguments,
  RENDERED_DOCTOR_CHECK_IDS,
} from "../src/diagnostics/index.js";

/**
 * `doctor.js --require` (ADR 0102 §6): the installer reports success only when the named checks
 * pass, which neither the overall result nor the exit code alone establishes.
 */

const INSTALLER_GATE = [
  "database.roles",
  "database.privileges",
  "database.owner-rights",
  "audit.privileges",
  "audit.worker",
] as const;

function report(checks: readonly Pick<DoctorCheck, "id" | "status">[]): DoctorReport {
  return {
    checks: checks.map((check) => ({ ...check, details: [], summary: check.id })),
    result: checks.some((check) => check.status === "failure")
      ? "not-ready"
      : checks.some((check) => check.status !== "pass")
        ? "ready-with-warnings"
        : "ready",
  };
}

describe("Doctor's arguments", () => {
  it("accepts none, and every check the installer's gate names", () => {
    expect(parseDoctorArguments([])).toEqual({ kind: "ok", required: [] });
    expect(parseDoctorArguments(["--require", INSTALLER_GATE.join(",")])).toEqual({
      kind: "ok",
      required: [...INSTALLER_GATE],
    });
    for (const id of INSTALLER_GATE) expect(RENDERED_DOCTOR_CHECK_IDS).toContain(id);
  });

  it("accepts exactly the requirement the installer passes (deploy/ekklesia-install)", async () => {
    const installer = await readFile(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../deploy/ekklesia-install"),
      "utf8",
    );
    const gate = /readonly DOCTOR_GATE="([^"]+)"/u.exec(installer)?.[1] ?? "";
    expect(parseDoctorArguments(["--require", gate])).toEqual({
      kind: "ok",
      required: [...INSTALLER_GATE],
    });
  });

  it("accepts the = form and repetition, keeping each id once", () => {
    expect(
      parseDoctorArguments([
        "--require=database.roles",
        "--require",
        "audit.worker,database.roles",
      ]),
    ).toEqual({ kind: "ok", required: ["database.roles", "audit.worker"] });
  });

  it("refuses a misspelt or unknown id, so a requirement can never pass by matching nothing", () => {
    for (const args of [
      ["--require", "database.role"],
      ["--require", "database.roles,"],
      ["--require", "Database.roles"],
      ["--require=,"],
    ]) {
      expect(parseDoctorArguments(args).kind, args.join(" ")).toBe("usage");
    }
  });

  it("names the failed checks for a caller that compares two reports, ADR 0143", () => {
    expect(parseDoctorArguments(["--failures"])).toEqual({
      failures: true,
      kind: "ok",
      required: [],
    });
    expect(parseDoctorArguments(["--failures", "--require", "database.roles"])).toEqual({
      failures: true,
      kind: "ok",
      required: ["database.roles"],
    });
    expect(
      doctorFailuresLine(
        report([
          { id: "database.roles", status: "failure" },
          { id: "platform.build", status: "warning" },
          { id: "audit.worker", status: "failure" },
        ]),
      ),
    ).toBe("Failed checks: database.roles audit.worker");
    expect(doctorFailuresLine(report([{ id: "database.roles", status: "pass" }]))).toBe(
      "Failed checks: none",
    );
  });

  it("refuses an empty list, a missing list, and any other argument", () => {
    for (const args of [
      ["--require"],
      ["--require="],
      ["--json"],
      ["database.roles"],
      ["-r", "x"],
    ]) {
      expect(parseDoctorArguments(args).kind, args.join(" ")).toBe("usage");
    }
  });
});

describe("Doctor's requirement outcome", () => {
  const passing = INSTALLER_GATE.map((id) => ({ id, status: "pass" as const }));

  it("is satisfied when every required check passed, on a report ready with warnings", () => {
    const outcome = doctorRequirementOutcome(
      report([...passing, { id: "platform.build", status: "warning" }]),
      [...INSTALLER_GATE],
    );
    expect(outcome.satisfied).toBe(true);
    expect(outcome.lines).toEqual([`Required checks passed: ${INSTALLER_GATE.join(", ")}`]);
  });

  it("is not satisfied by a warning, a skipped check, or a failure", () => {
    for (const status of ["warning", "skipped", "failure"] as const) {
      const outcome = doctorRequirementOutcome(
        report([...passing.slice(1), { id: "database.roles", status }]),
        [...INSTALLER_GATE],
      );
      expect(outcome.satisfied, status).toBe(false);
      expect(outcome.lines).toEqual([`Required check not passed: database.roles (${status})`]);
    }
  });

  it("is not satisfied by a check the report does not contain", () => {
    const outcome = doctorRequirementOutcome(report(passing.slice(0, 4)), [...INSTALLER_GATE]);
    expect(outcome.satisfied).toBe(false);
    expect(outcome.lines).toEqual(["Required check not passed: audit.worker (not reported)"]);
  });

  it("adds nothing when nothing is required", () => {
    expect(doctorRequirementOutcome(report([]), [])).toEqual({ lines: [], satisfied: true });
  });
});
