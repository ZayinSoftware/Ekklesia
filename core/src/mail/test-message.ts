import { randomUUID } from "node:crypto";
import { securityAuditContextFields } from "../audit/writer.js";
import { MailError, type MailErrorCode, validateMailMessage } from "./message.js";
import { MailTransportError } from "./outbound.js";
import type { MailProvider } from "./provider.js";
import type { DashboardMailProvider } from "./source.js";
import {
  appendMailRecordDurably,
  DashboardMailStoreError,
  type MailChangeActor,
  type MailTransitionPool,
} from "./transitions.js";

/**
 * The owner's test message (ADR 0107 §5, D6): one fixed message to the owner's own verified address,
 * recorded as an attempt before anything connects and as a result once the one attempt is over.
 *
 * The subject and body are fixed and name no product (ADR 0046). The recipient comes from the
 * identity store, never from a request, so the route can't be used to send anything to anyone else.
 * The limit of 3 an hour is the caller's, checked before this runs.
 */
export const MAIL_TEST_MESSAGE = Object.freeze({
  subject: "Test message",
  text: [
    "This is a test message, sent from Settings → Email to check that email can be sent.",
    "",
    "It arrived, so email is working. There is nothing you need to do.",
    "",
  ].join("\n"),
});

/**
 * What happened to the one attempt. None of these says the message reached an inbox: only the owner
 * finding it there does.
 * - `accepted`: the relay accepted it, taking responsibility for passing it on. Not a delivery.
 * - `rejected`: the relay refused it;
 * - `not-sent`: nothing was handed to a relay: no connection was made, or the settings changed;
 * - `unknown`: a connection was made and then failed or timed out, so the relay may have accepted it.
 */
export type MailTestResult = "accepted" | "rejected" | "not-sent" | "unknown";

export const MAIL_TEST_RESULTS: readonly MailTestResult[] = Object.freeze([
  "accepted",
  "rejected",
  "not-sent",
  "unknown",
]);

export interface MailTestOutcome {
  /** The random id that links the attempt's record to its result's. */
  readonly attemptId: string;
  readonly result: MailTestResult;
  /** The mail error's closed code, for anything but `accepted`. */
  readonly code?: MailErrorCode;
}

/**
 * Where the test message goes, and with which settings.
 * - Host mail: the server's settings, which can't change while the process runs.
 * - Dashboard mail: exactly the revision the gate authorized before the attempt was recorded. The
 *   attempt names it, and the send uses it or nothing (`sendAtRevision`).
 */
export type MailTestSender =
  | { readonly source: "host"; readonly provider: Pick<MailProvider, "send"> }
  | {
      readonly source: "dashboard";
      readonly provider: Pick<DashboardMailProvider, "sendAtRevision">;
      readonly revision: string;
    };

export interface SendMailTestMessageInput {
  /** The pool the records are appended through: the same one Dashboard mail's transitions use. */
  readonly pool: MailTransitionPool;
  readonly sender: MailTestSender;
  /** The owner's own verified address, read from the identity store. */
  readonly to: string;
  readonly actor: MailChangeActor;
}

const ATTEMPT = "settings.mail.test";
const RESULT = "settings.mail.test.result";

/** How a failed attempt is recorded. Only a reply from the relay, or no connection at all, is
 * certain; anything after a connection opened may have been accepted. */
export function classifyMailTestFailure(error: unknown): {
  readonly result: Exclude<MailTestResult, "accepted">;
  readonly code: MailErrorCode;
} {
  const code: MailErrorCode = error instanceof MailError ? error.code : "MAIL_SEND_FAILED";
  if (code === "MAIL_REJECTED" || code === "MAIL_RECIPIENT_INVALID") {
    return { code, result: "rejected" };
  }
  if (
    code === "MAIL_NOT_CONFIGURED" ||
    code === "MAIL_SETTINGS_CHANGED" ||
    code === "MAIL_MESSAGE_INVALID"
  ) {
    // Refused before any connection: the gate, the pinned revision, or the message validator.
    return { code, result: "not-sent" };
  }
  if (error instanceof MailTransportError && !error.connected) {
    return { code, result: "not-sent" };
  }
  return { code, result: "unknown" };
}

/**
 * Records the attempt, makes the one attempt, records its result, and returns it.
 *
 * Both records go through `appendMailRecordDurably`, the settings' own durable append. The attempt
 * names the settings revision it is for, and a Dashboard send uses exactly that revision or nothing.
 *
 * Throws, with nothing sent, when the attempt can't be recorded: `MAIL_AUDIT_NOT_DURABLE` when
 * PostgreSQL runs with `fsync` off, otherwise `MAIL_AUDIT_UNAVAILABLE`. A result that can't be
 * recorded leaves the attempt without one, which reads as an unknown outcome; the outcome is still
 * returned. Nothing retries (ADR 0037).
 */
export async function sendMailTestMessage(
  input: SendMailTestMessageInput,
): Promise<MailTestOutcome> {
  const attemptId = randomUUID();
  const actor = { id: input.actor.accountId, kind: "account" as const };
  const context = securityAuditContextFields(input.actor.context);
  const message = validateMailMessage({ ...MAIL_TEST_MESSAGE, to: input.to });

  const { sender } = input;
  try {
    await appendMailRecordDurably(input.pool, {
      action: ATTEMPT,
      actor,
      idempotencyKey: `${ATTEMPT}:${attemptId}`,
      metadata: {
        attemptId,
        revision: sender.source === "dashboard" ? sender.revision : "none",
        source: sender.source,
      },
      ...context,
    });
  } catch (error) {
    if (error instanceof DashboardMailStoreError && error.code === "MAIL_AUDIT_NOT_DURABLE") {
      throw error;
    }
    throw new DashboardMailStoreError("MAIL_AUDIT_UNAVAILABLE");
  }

  let outcome: MailTestOutcome;
  try {
    if (sender.source === "dashboard") {
      await sender.provider.sendAtRevision(message, sender.revision);
    } else {
      await sender.provider.send(message);
    }
    outcome = Object.freeze({ attemptId, result: "accepted" });
  } catch (error) {
    const failure = classifyMailTestFailure(error);
    outcome = Object.freeze({ attemptId, code: failure.code, result: failure.result });
  }

  try {
    await appendMailRecordDurably(input.pool, {
      action: RESULT,
      actor,
      idempotencyKey: `${RESULT}:${attemptId}`,
      metadata: {
        attemptId,
        code: outcome.code ?? "none",
        result: outcome.result,
      },
      ...(outcome.result === "accepted"
        ? {}
        : { outcome: "failed" as const, reasonCode: outcome.result }),
      ...context,
    });
  } catch {
    // The attempt stands without a result: an unknown outcome in the record, never invented.
  }
  return outcome;
}
