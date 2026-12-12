import { describeSecurityAuditIntegrityProblem } from "../audit/integrity.js";
import type { EventLogDiagnosis } from "../events/log.js";
import { type EventConsumerView, reconcilerPastBudget } from "../events/operations.js";
import {
  CLEAN_RECHECK_LIMIT,
  databaseBehindRelease,
  databaseBehindReleaseLine,
  EXPECTED_UPGRADE_DIFFERENCE_LINE,
  type ReleaseMigrationState,
} from "./release-migrations.js";

/**
 * `pnpm doctor`'s event log check (ADR 0075 §3, *Operator inspection*, and ADR 0085 §2.6 and §5;
 * Stage 2 implementation plan, task 10). Counts and Core's own protection names only: never an event,
 * a payload, a stream, or an Account identifier.
 *
 * - **Failure:** an event protection is missing, disabled, or changed; the one delivery row is
 *   missing, so restore check A cannot run and the capture trigger refuses Account changes; or
 *   restore check A set its marker. Each is a failure of the platform (ADR 0085 §5).
 * - **Warning:** the event log is not installed yet.
 * - **Pass:** capture and its refusals are in place. The pass states ADR 0085 §2.7's limit as a fact,
 *   never as a warning every installation would carry: an event proves that a change to an Account
 *   committed, not that Core authorized it.
 *
 * `events.delivery` (ADR 0085 §5; plan task 11) reports the dispatcher's states, with sanitized
 * codes and since when, never an event, a payload, a stream, or an Account identifier:
 * - **Failure:** a detected restore, while delivery and pruning are stopped.
 * - **Warning:** a parked stream, a paused consumer, an expired consumer, or a reconciler past its
 *   retry budget. A failing module never makes the platform not ready: these are warnings, and they
 *   last as long as the state does, with no way to dismiss them.
 * - **Pass:** every consumer delivering or reconciling within budget.
 */

export type EventLogCheckId = "events.log" | "events.delivery";
export type EventLogCheckStatus = "failure" | "pass" | "skipped" | "warning";

export interface EventLogCheck {
  readonly id: EventLogCheckId;
  readonly status: EventLogCheckStatus;
  readonly summary: string;
  readonly details: readonly string[];
}

function check(
  status: EventLogCheckStatus,
  summary: string,
  details: readonly string[] = [],
  id: EventLogCheckId = "events.log",
): EventLogCheck {
  return Object.freeze({ details: Object.freeze([...details]), id, status, summary });
}

function delivery(
  status: EventLogCheckStatus,
  summary: string,
  details: readonly string[] = [],
): EventLogCheck {
  return check(status, summary, details, "events.delivery");
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function skippedEventLogChecks(detail: string): readonly EventLogCheck[] {
  return Object.freeze([
    check("skipped", "Event log skipped", [detail]),
    delivery("skipped", "Event delivery skipped", [detail]),
  ]);
}

export function unavailableEventLogChecks(): readonly EventLogCheck[] {
  return Object.freeze([
    check("failure", "Event log unavailable", ["The event log could not be read safely."]),
    delivery("skipped", "Event delivery skipped", ["The event log could not be read safely."]),
  ]);
}

function consumerState(consumer: EventConsumerView): string {
  if (consumer.state === "paused") {
    return `paused (${consumer.pauseReason})`;
  }
  if (consumer.expired) {
    return "expired";
  }
  return consumer.state;
}

function consumerDetail(consumer: EventConsumerView): string {
  const parts = [
    `${consumer.moduleId}/${consumer.subscriptionId}: ${consumerState(consumer)} since ${consumer.since}`,
  ];
  if (consumer.lag !== null) {
    parts.push(`about ${consumer.lag >= 10_000 ? "10000 or more" : consumer.lag} event(s) behind`);
  }
  const deferred = consumer.deferred;
  const owed = deferred.retrying + deferred.parked + deferred["reconciliation-required"];
  if (owed > 0) {
    parts.push(
      `${deferred.retrying} retrying, ${deferred.parked} parked, ${deferred["reconciliation-required"]} reconciliation-required`,
    );
  }
  if (consumer.state === "reconciling" && consumer.reconcileAttempts > 0) {
    parts.push(`${consumer.reconcileAttempts} failed attempt(s)`);
  }
  if (consumer.lastErrorCode !== null) {
    parts.push(`last error ${consumer.lastErrorCode}`);
  }
  return parts.join(" · ");
}

/** `events.delivery` (ADR 0085 §5). */
function deliveryCheck(diagnosis: EventLogDiagnosis): EventLogCheck {
  const overview = diagnosis.delivery;
  if (!diagnosis.installed) {
    return delivery("skipped", "Event delivery skipped", ["The event log is not installed."]);
  }
  if (overview === null) {
    return delivery("warning", "Event delivery not installed", [
      "Apply migrations to install it. Until then, no module receives account events.",
    ]);
  }
  const oldest =
    overview.oldestTransactionSeconds === null
      ? []
      : [
          `Oldest open transaction visible to this role: ${overview.oldestTransactionSeconds} s (it widens each window's scan, never delays delivery).`,
        ];
  if (overview.restoreDetected) {
    return delivery("failure", "Event delivery stopped: restore detected", [
      "Delivery and pruning are stopped for every consumer until the event log is re-baselined. The dispatcher re-baselines automatically; if it has not, run pnpm events:rebaseline -- --reason restore --operator <label>.",
      ...oldest,
    ]);
  }
  if (overview.consumers.length === 0) {
    return delivery("pass", "No event consumers", [
      "No running module declares account events. Events are kept for the retention window and pruned after it.",
      `${overview.rebaselines} re-baseline(s) so far.`,
      ...oldest,
    ]);
  }
  const attention = overview.consumers.filter(
    (consumer) =>
      consumer.state === "paused" ||
      consumer.expired ||
      consumer.deferred.parked > 0 ||
      reconcilerPastBudget(consumer),
  );
  const details = [
    ...overview.consumers.map(consumerDetail),
    `${overview.rebaselines} re-baseline(s) so far.`,
    ...oldest,
    "An acknowledgement is not evidence that a handler ran: SQL running as the shared runtime role can drive another consumer's transitions until per-module roles exist (ADR 0085 §4.4, #206).",
  ];
  if (attention.length > 0) {
    return delivery("warning", "Event delivery needs attention", [
      ...details,
      "A failing module affects only its own delivery. Inspect it with pnpm events:list -- --streams; a parked stream needs pnpm events:retry or events:skip, and a paused consumer pnpm events:resume.",
    ]);
  }
  return delivery("pass", "Account events delivering", details);
}

/**
 * Doctor's event log checks. `release` is what Doctor's own migration plan says about the database
 * against this release (#44); without it, every difference from this release is a changed protection.
 */
export function eventLogChecks(
  diagnosis: EventLogDiagnosis,
  release?: ReleaseMigrationState,
): readonly EventLogCheck[] {
  return Object.freeze([...storageChecks(diagnosis, release), deliveryCheck(diagnosis)]);
}

function storageChecks(
  diagnosis: EventLogDiagnosis,
  release: ReleaseMigrationState | undefined,
): readonly EventLogCheck[] {
  if (!diagnosis.installed) {
    return Object.freeze([
      check("warning", "Event log not installed", [
        "Apply migrations to create it. Until then, Account changes are not recorded as events.",
      ]),
    ]);
  }
  const counts = `${plural(diagnosis.events, "event")} in ${plural(diagnosis.streams, "stream")}`;
  if (
    diagnosis.protectionProblems.length > 0 &&
    release !== undefined &&
    databaseBehindRelease(release)
  ) {
    // A database behind this release differs from it exactly as a changed one would (#44): keep the
    // failure and every object's name, and say which it may be. Applying the migrations first is only
    // for a difference known to be the upgrade's: they replace the evidence of anything else.
    return Object.freeze([
      check("failure", "Event log protections differ from this release: migrations pending", [
        ...diagnosis.protectionProblems.map(describeSecurityAuditIntegrityProblem),
        databaseBehindReleaseLine(release),
        EXPECTED_UPGRADE_DIFFERENCE_LINE,
        `Otherwise, or if you can't tell: Account changes made while capture was changed produced no events, and nothing can tell which. Preserve the database as it is first, before applying anything: the migrations replace these objects, and with them the evidence of what they were. Then restore the objects from the release's migrations, not from this database, and have every consumer reconcile (ADR 0085 §2.6). ${CLEAN_RECHECK_LIMIT}`,
      ]),
    ]);
  }
  if (diagnosis.protectionProblems.length > 0) {
    return Object.freeze([
      check("failure", "Event log protections changed", [
        ...diagnosis.protectionProblems.map(describeSecurityAuditIntegrityProblem),
        "Account changes made while capture was changed produced no events, and nothing can tell which. Preserve the database as it is, and restore the objects from the release's migrations, not from this database.",
        "After the repair, every consumer must reconcile; nothing infers which Accounts were missed (ADR 0085 §2.6).",
      ]),
    ]);
  }
  if (!diagnosis.deliveryStatePresent) {
    return Object.freeze([
      check("failure", "Event log delivery state missing", [
        "The event log's one delivery row is missing, so restore detection cannot run. Every Account change that would record an event is refused until it is restored.",
        "Do not recreate it empty without investigating: that discards whether a restore had been detected, and the re-baseline count. Restore it from a backup of this database taken before it went missing, and find out what removed it.",
      ]),
    ]);
  }
  if (diagnosis.restoreDetected) {
    return Object.freeze([
      check("failure", "Event log: restore detected", [
        "An Account change was recorded in a transaction the log had already seen as finished: the database appears to have been restored onto another PostgreSQL cluster.",
        `Events are still recorded (${counts}). Nothing may deliver or prune them until the log is re-baselined (see events.delivery).`,
      ]),
    ]);
  }
  return Object.freeze([
    check("pass", "Account events recorded", [
      `${counts} · capture, identifier, and TRUNCATE protections as this release installs them`,
      diagnosis.consumers === 0
        ? "No consumer: events are kept for the retention window, then pruned."
        : `${plural(diagnosis.consumers, "consumer")} · ${plural(diagnosis.deferredStreams, "deferred stream")}`,
      "An event proves that a change to an Account committed, not that Core authorized it: the database role the API uses, which modules share, can still change Accounts directly (ADR 0085 §2.7).",
    ]),
  ]);
}
