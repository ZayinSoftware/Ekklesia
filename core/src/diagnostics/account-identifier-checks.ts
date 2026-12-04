import type { AccountIdentifierDiagnosis } from "../account/identifier-diagnosis.js";

/**
 * `pnpm doctor`'s Account identifier checks (ADR 0100 §7, steps 273a, 273b, and 273d). Read-only, and
 * counts only: never an identifier, a name, an address, or anything derived from one.
 *
 * `postgresql.encoding`: an **installation fault** when the database isn't UTF-8.
 * - **Failure:** the encoding isn't UTF-8. Core's identifier and text handling assume UTF-8. Core
 *   never converts an encoding; moving the data into a UTF-8 database is the operator's reviewed
 *   decision.
 * - **Pass:** UTF-8.
 *
 * `accounts.identifiers`: one line per finding that holds, its count, and nothing for a count of
 * zero. The status is the most serious finding's, and every finding stays listed beside it. The
 * findings overlap (one Account can be in several), so no line is a share of another and nothing is
 * added up.
 * - **Failure, a fault:** identifiers outside the Account identifier contract (empty, or over 128 code
 *   points; only a row inserted directly before migration 0013 can be one). Core can't address them,
 *   and their recovery needs a reviewed procedure. Nothing is repaired automatically.
 * - **Warning, a compatibility finding with an effect:**
 *   - valid identifiers that this database's capture checks refuse (migrations 0013 and 0019 as
 *     released): their Account changes stay refused until migration 0024 replaces those checks;
 *   - valid identifiers that modules built before 273b trim or refuse. Core handles them exactly, but a
 *     module's own parsing is its bundled contract's until it is rebuilt. This persists after the
 *     upgrade: Core can't tell which contract each installed module bundled;
 *   - a finding that couldn't be established (a capture function Core didn't release, or more
 *     Accounts than confusable grouping is bounded to), said as such, never as a zero.
 * - **Pass, informational lines:** valid identifiers outside the creation rule (they stay valid, need
 *   no change, and are audited exactly, #267), and groups of confusable identifiers (distinct Accounts
 *   connected through the approved comparisons, whose access may be worth reviewing).
 * - **Skipped:** the database isn't UTF-8, so the result can't be established reliably and no
 *   identifier was read (the encoding failure says what to do); or Core's Account table isn't
 *   installed yet.
 */
export type AccountIdentifierCheckId = "postgresql.encoding" | "accounts.identifiers";
export type AccountIdentifierCheckStatus = "failure" | "pass" | "skipped" | "warning";

export interface AccountIdentifierCheck {
  readonly id: AccountIdentifierCheckId;
  readonly status: AccountIdentifierCheckStatus;
  readonly summary: string;
  readonly details: readonly string[];
}

function check(
  id: AccountIdentifierCheckId,
  status: AccountIdentifierCheckStatus,
  summary: string,
  details: readonly string[] = [],
): AccountIdentifierCheck {
  return Object.freeze({ details: Object.freeze([...details]), id, status, summary });
}

const accountsOf = (count: number) => `${count} Account${count === 1 ? "" : "s"}`;

/** What the compatibility finding says, or nothing for a count of zero. */
function olderModulesDetail(count: number): readonly string[] {
  return count === 0
    ? []
    : [
        `${accountsOf(count)} ${count === 1 ? "has an identifier" : "have identifiers"} that a module built before 273b trims or refuses. Core handles ${count === 1 ? "it" : "them"} exactly; a module's own parsing is the contract it bundled until it is rebuilt.`,
        "Keep every module not yet rebuilt against the current package train, or not verified against it, turned off, and turn each back on once it is (ADR 0100, decision 9).",
      ];
}

export function skippedAccountIdentifierChecks(detail: string): readonly AccountIdentifierCheck[] {
  return Object.freeze([
    check("postgresql.encoding", "skipped", "Database encoding skipped", [detail]),
    check("accounts.identifiers", "skipped", "Account identifiers skipped", [detail]),
  ]);
}

export function unavailableAccountIdentifierChecks(): readonly AccountIdentifierCheck[] {
  const detail = "The database's encoding and Account identifiers could not be read safely.";
  return Object.freeze([
    check("postgresql.encoding", "failure", "Database encoding unavailable", [detail]),
    check("accounts.identifiers", "skipped", "Account identifiers skipped", [detail]),
  ]);
}

type CompleteDiagnosis = Extract<AccountIdentifierDiagnosis, { readonly scan: "complete" }>;

const operationsRefused = (functions: readonly ("account" | "status")[]): string => {
  const account = functions.includes("account");
  const status = functions.includes("status");
  return account && status
    ? "their name and email changes, deletion, and deactivation or reactivation"
    : account
      ? "their name and email changes, and deletion"
      : "their deactivation and reactivation";
};

/** The `accounts.identifiers` check for a complete scan: the most serious status, one line per
 * finding that holds, faults first, then warnings, then information, then how many were read. */
function completeAccountIdentifierCheck(diagnosis: CompleteDiagnosis): AccountIdentifierCheck {
  const faults: string[] = [];
  const warnings: { readonly summary: string; readonly lines: readonly string[] }[] = [];
  const information: string[] = [];

  if (diagnosis.outsideContract > 0) {
    faults.push(
      "An installation fault: these identifiers are empty or longer than 128 code points, which only a row inserted directly before migration 0013 can be. Core can't address them. Their recovery needs a reviewed procedure; nothing is repaired automatically.",
    );
  }

  const { capture } = diagnosis;
  if (capture.state === "counted" && capture.refused > 0) {
    warnings.push({
      lines: [
        `${accountsOf(capture.refused)} ${capture.refused === 1 ? "has a valid identifier" : "have valid identifiers"} that this database's capture checks refuse, because the database counts a character at an end as whitespace: ${operationsRefused(capture.functions)} are refused while ${capture.functions.length === 1 ? "that check is the released one. Migration 0024 replaces it." : "those checks are the released ones. Migration 0024 replaces them."}`,
      ],
      summary: `${accountsOf(capture.refused)} whose changes this database refuses`,
    });
  } else if (capture.state === "not-established") {
    warnings.push({
      lines: [
        "Which identifiers this database's capture checks refuse couldn't be established: a capture function isn't one Core released. Doctor's integrity checks say what changed.",
      ],
      summary: "Account capture restriction not established",
    });
  }

  if (diagnosis.olderModulesMishandle > 0) {
    warnings.push({
      lines: olderModulesDetail(diagnosis.olderModulesMishandle),
      summary: `${accountsOf(diagnosis.olderModulesMishandle)} that modules built before 273b mishandle`,
    });
  }

  const { confusable } = diagnosis;
  if (!confusable.counted) {
    warnings.push({
      lines: [
        `Confusable identifiers weren't counted: there are more than ${confusable.limit} Accounts, past Doctor's bound for that comparison. The other counts are complete.`,
      ],
      summary: "Confusable Account identifiers not counted",
    });
  } else if (confusable.groups > 0) {
    information.push(
      `${confusable.groups} ${confusable.groups === 1 ? "group" : "groups"} of distinct Accounts (${accountsOf(confusable.accounts)}), each connected through the approved comparisons: identifiers equal after trimming whitespace, NFC normalization, or lowercasing, directly or through another in the group. They are separate Accounts. Before 273a, a request naming one could have reached another, so their access may be worth reviewing in Settings → Accounts.`,
    );
  }

  if (diagnosis.outsideCreationRule > 0) {
    information.push(
      `${accountsOf(diagnosis.outsideCreationRule)} ${diagnosis.outsideCreationRule === 1 ? "has a valid identifier" : "have valid identifiers"} outside the rule for new identifiers. They remain valid. No identifier changes are required. One with a character other than a letter, digit, \`_\`, or \`-\` is named by its encoded form in URLs and host commands.`,
    );
  }

  const checked = `${accountsOf(diagnosis.accounts)} checked.`;
  const details = [
    ...faults,
    ...warnings.flatMap((warning) => warning.lines),
    ...information,
    checked,
  ];
  if (faults.length > 0) {
    return check(
      "accounts.identifiers",
      "failure",
      `${accountsOf(diagnosis.outsideContract)} outside the Account identifier contract`,
      details,
    );
  }
  if (warnings.length > 0) {
    return check(
      "accounts.identifiers",
      "warning",
      warnings.length === 1
        ? (warnings[0] as { readonly summary: string }).summary
        : `${warnings.length} Account identifier warnings`,
      details,
    );
  }
  return check("accounts.identifiers", "pass", "Account identifiers handled exactly", details);
}

export function accountIdentifierChecks(
  diagnosis: AccountIdentifierDiagnosis,
): readonly AccountIdentifierCheck[] {
  const encoding =
    diagnosis.encoding === "UTF8"
      ? check("postgresql.encoding", "pass", "Database encoding UTF-8")
      : check("postgresql.encoding", "failure", "Database encoding is not UTF-8", [
          `This database's encoding is ${diagnosis.encoding}. Core's Account identifiers and text need UTF-8, and Core never converts an encoding.`,
          "Move the data into a new database created as UTF-8, with a reviewed backup and restore.",
        ]);
  let accounts: AccountIdentifierCheck;
  if (diagnosis.scan === "not-utf8") {
    accounts = check("accounts.identifiers", "skipped", "Account identifiers skipped", [
      "The database isn't UTF-8, so which Account identifiers Core handles exactly can't be established reliably. None was read; correct the encoding first.",
    ]);
  } else if (diagnosis.scan === "not-installed") {
    accounts = check("accounts.identifiers", "skipped", "Account identifiers skipped", [
      "Core's Account table isn't installed yet.",
    ]);
  } else {
    accounts = completeAccountIdentifierCheck(diagnosis);
  }
  return Object.freeze([encoding, accounts]);
}
