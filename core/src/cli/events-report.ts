import { ekklesiaUserIdReference, isEkklesiaUserId } from "@ekklesia/contracts";
import { accountIdentifierForDisplay } from "../identity/index.js";
import type {
  DeferredStreamView,
  EventConsumerView,
  EventDeliveryOverview,
} from "../events/operations.js";

/**
 * `pnpm events:list`'s report: each consumer's state with sanitized codes, its lag estimate, and its
 * deferred streams. Never a payload or an error message. With `--streams`, each deferred stream is
 * listed by name, which carries an Account identifier: the operator needs it to retry or skip, and
 * Doctor never shows it. The name is shown safely, and a stream whose Account isn't plain is also
 * given by `--stream-account-encoded` and its encoded form, which names it exactly (ADR 0100 §8).
 */

function consumerLine(consumer: EventConsumerView): string {
  const state =
    consumer.state === "paused"
      ? `paused (${consumer.pauseReason})`
      : consumer.expired && consumer.state === "delivering"
        ? "expired"
        : consumer.state;
  const parts = [
    `${consumer.moduleId}/${consumer.subscriptionId}: ${state} since ${consumer.since}`,
  ];
  if (consumer.lag !== null) {
    parts.push(`lag ${consumer.lag >= 10_000 ? "10000 or more" : consumer.lag} event(s)`);
  }
  const deferred = consumer.deferred;
  parts.push(
    `deferred ${deferred.retrying} retrying, ${deferred.parked} parked, ${deferred["reconciliation-required"]} awaiting reconciliation`,
  );
  if (consumer.state === "reconciling" && consumer.reconcileAttempts > 0) {
    parts.push(`${consumer.reconcileAttempts} failed reconciliation attempt(s)`);
  }
  if (consumer.lastErrorCode !== null) {
    parts.push(`last error ${consumer.lastErrorCode}`);
  }
  if (consumer.reconcileRequested) {
    parts.push("reconciliation requested");
  }
  return `  ${parts.join(" · ")}`;
}

/** An Account's stream: `account:` and the identifier itself. */
export const ACCOUNT_STREAM_PREFIX = "account:";

/**
 * How an operator names a stream whose Account identifier isn't plain (ADR 0100 §8): by
 * `--stream-account-encoded` and its encoded form, ASCII only, so it can be typed exactly, and so
 * nothing in it can act on the terminal. Shown beside the stream, never in place of it.
 */
function encodedStreamHint(stream: string): string {
  if (!stream.startsWith(ACCOUNT_STREAM_PREFIX)) return "";
  const accountId = stream.slice(ACCOUNT_STREAM_PREFIX.length);
  if (!isEkklesiaUserId(accountId)) return "";
  const reference = ekklesiaUserIdReference(accountId);
  return reference.form === "encoded" ? ` · --stream-account-encoded ${reference.value}` : "";
}

function streamLine(stream: DeferredStreamView): string {
  const versions =
    stream.fromVersion === stream.throughVersion
      ? `version ${stream.fromVersion}`
      : `versions ${stream.fromVersion}–${stream.throughVersion}`;
  const next = stream.nextAttemptAt === null ? "" : ` · next attempt ${stream.nextAttemptAt}`;
  const error = stream.lastErrorCode === null ? "" : ` · last error ${stream.lastErrorCode}`;
  // Shown safely (ADR 0099 decision 7): a hidden character as its code point, never raw on the
  // terminal. The display is never typed back: a stream whose Account isn't plain is named by the
  // encoded option shown beside it.
  return `    ${accountIdentifierForDisplay(stream.stream)}: ${stream.state} since ${stream.since} · ${versions} owed · ${stream.attempts} attempt(s)${next}${error}${encodedStreamHint(stream.stream)}`;
}

export function formatEventDeliveryList(
  overview: EventDeliveryOverview,
  streams: ReadonlyMap<number, readonly DeferredStreamView[]>,
): string[] {
  if (!overview.installed) {
    return ["Event delivery is not installed. Apply migrations."];
  }
  const lines = ["Event delivery"];
  if (overview.restoreDetected) {
    lines.push(
      "  CRITICAL: a restore onto another PostgreSQL cluster was detected. Delivery and pruning are stopped until the log is re-baselined.",
    );
  }
  lines.push(`  Re-baselines so far: ${overview.rebaselines}.`);
  if (overview.consumers.length === 0) {
    lines.push("  No consumer: no running module declares account events.");
  }
  for (const consumer of overview.consumers) {
    lines.push(consumerLine(consumer));
    for (const stream of streams.get(consumer.id) ?? []) {
      lines.push(streamLine(stream));
    }
  }
  return lines;
}
