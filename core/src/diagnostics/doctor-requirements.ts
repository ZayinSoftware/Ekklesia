import type { DoctorCheckId, DoctorReport } from "./doctor.js";
import { RENDERED_DOCTOR_CHECK_IDS } from "./doctor-report.js";

/**
 * Doctor's options, each for a caller that has to know more than whether the installation is ready.
 *
 * `--require` is for one that must know that named checks passed (ADR 0102 §6: the installer reports success only when `database.roles`,
 * `database.privileges`, `database.owner-rights`, `audit.privileges` and `audit.worker` pass).
 *
 * A report can be `READY WITH WARNINGS` while one of those checks is skipped or a warning, and a
 * check that was never computed prints nothing, so neither the exit code nor the text alone says
 * so. `--require` names the checks; each must be present and `pass`. The report itself is
 * unchanged: the requirement adds lines after it and decides the exit code.
 *
 *   node core/dist/cli/doctor.js --require database.roles,audit.worker
 *
 * `--failures` is for one that compares two reports (ADR 0143 §5: a module change is done when Doctor
 * finds nothing new): it adds one last line that names each failed check by its id, or says `none`.
 */

export const DOCTOR_USAGE =
  "Usage: doctor.js [--require <check id>[,<check id>...]] [--failures]. Each id is one Doctor reports, such as database.roles.";

export type DoctorArguments =
  | {
      readonly kind: "ok";
      readonly required: readonly DoctorCheckId[];
      readonly failures?: true;
    }
  | { readonly kind: "usage"; readonly message: string };

const KNOWN_CHECK_IDS: ReadonlySet<string> = new Set(RENDERED_DOCTOR_CHECK_IDS);

function isDoctorCheckId(value: string): value is DoctorCheckId {
  return KNOWN_CHECK_IDS.has(value);
}

/**
 * Doctor's own arguments: none, `--failures`, or `--require` with a comma-separated list of check ids,
 * given as the next argument or after `=`, and repeatable. Anything else, an empty list, or an id Doctor does
 * not report is a usage error, so a misspelt requirement can never pass by matching nothing.
 */
export function parseDoctorArguments(args: readonly string[]): DoctorArguments {
  const required: DoctorCheckId[] = [];
  let failures = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    let list: string | undefined;
    if (argument === "--failures") {
      failures = true;
      continue;
    }
    if (argument === "--require") {
      list = args[index + 1];
      index += 1;
    } else if (argument.startsWith("--require=")) {
      list = argument.slice("--require=".length);
    } else {
      return { kind: "usage", message: "Unknown argument." };
    }
    if (list === undefined || list.length === 0) {
      return { kind: "usage", message: "--require needs at least one check id." };
    }
    for (const id of list.split(",")) {
      if (!isDoctorCheckId(id)) {
        return { kind: "usage", message: "--require names a check Doctor does not report." };
      }
      if (!required.includes(id)) required.push(id);
    }
  }
  return {
    kind: "ok",
    required: Object.freeze(required),
    ...(failures ? { failures: true as const } : {}),
  };
}

/** `--failures`' line: the id of every check that failed, in the report's order. */
export function doctorFailuresLine(report: DoctorReport): string {
  const failed = report.checks.filter((check) => check.status === "failure");
  return `Failed checks: ${failed.map((check) => check.id).join(" ") || "none"}`;
}

export interface DoctorRequirementOutcome {
  readonly lines: readonly string[];
  readonly satisfied: boolean;
}

/** Whether every required check is in the report and passed, with the lines that say so. */
export function doctorRequirementOutcome(
  report: DoctorReport,
  required: readonly DoctorCheckId[],
): DoctorRequirementOutcome {
  if (required.length === 0) return { lines: Object.freeze([]), satisfied: true };
  const statuses = new Map(report.checks.map((check) => [check.id, check.status]));
  const lines: string[] = [];
  for (const id of required) {
    const status = statuses.get(id);
    if (status !== "pass") {
      lines.push(`Required check not passed: ${id} (${status ?? "not reported"})`);
    }
  }
  const satisfied = lines.length === 0;
  if (satisfied) lines.push(`Required checks passed: ${required.join(", ")}`);
  return { lines: Object.freeze(lines), satisfied };
}
