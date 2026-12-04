import { randomUUID } from "node:crypto";
import { appendSecurityAuditRecordWith, securityAuditContextFields } from "../audit/writer.js";
import { MailError, type MailErrorCode, validateMailMessage } from "./message.js";
import { MailTransportError } from "./outbound.js";
import type { MailProvider } from "./provider.js";
import type { MailSource } from "./source.js";
import {
  type MailChangeActor,
  DashboardMailStoreError,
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
 * What happened to the one attempt:
 * - `delivered`: the relay accepted it;
 * - `rejected`: the relay refused it;
 * - `not-sent`: no connection was made, so it certainly wasn't sent;
 * - `unknown`: a connection was made and then failed or timed out, so the relay may have accepted it.
 */
export type MailTestResult = "delivered" | "rejected" | "not-sent" | "unknown";

export const MAIL_TEST_RESULTS: readonly MailTestResult[] = Object.freeze([
  "delivered",
  "rejected",
  "not-sent",
  "unknown",
]);

export interface MailTestOutcome {
  /** The random id that links the attempt's record to its result's. */
  readonly attemptId: string;
  readonly result: MailTestResult;
  /** The mail error's closed code, for anything but `delivered`. */
  readonly code?: MailErrorCode;
}

export interface SendMailTestMessageInput {
  /** The pool the records are appended through: the same one Dashboard mail's transitions use. */
  readonly pool: MailTransitionPool;
  /** The installation's resolved provider, host-configured or Dashboard mail. */
  readonly provider: MailProvider;
  readonly source: Exclude<MailSource, "none">;
  /** Dashboard mail's revision the gate last authorized, or `null` for host-configured mail. */
  readonly revision: string | null;
  /** The owner's own verified address, read from the identity store. */
  readonly to: string;
  readonly actor: MailChangeActor;
}

const ATTEMPT = "settings.mail.test";
const RESULT = "settings.mail.test.result";

/** Appends one record in its own transaction, with a durable commit, as the transitions' records are. */
async function appendDurably(
  pool: MailTransitionPool,
  input: Parameters<typeof appendSecurityAuditRecordWith>[1],
): Promise<void> {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL synchronous_commit TO on");
    await appendSecurityAuditRecordWith(client, input);
    await client.query("COMMIT");
  } catch (error) {
    destroy = true;
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release(destroy);
  }
}

/** How a failed attempt is recorded. Only a reply from the relay, or no connection at all, is
 * certain; anything after a connection opened may have been accepted. */
export function classifyMailTestFailure(error: unknown): {
  readonly result: Exclude<MailTestResult, "delivered">;
  readonly code: MailErrorCode;
} {
  const code: MailErrorCode = error instanceof MailError ? error.code : "MAIL_SEND_FAILED";
  if (code === "MAIL_REJECTED" || code === "MAIL_RECIPIENT_INVALID") {
    return { code, result: "rejected" };
  }
  if (code === "MAIL_NOT_CONFIGURED" || code === "MAIL_MESSAGE_INVALID") {
    // Refused before any connection: the gate or the message validator.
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
 * Throws `DashboardMailStoreError("MAIL_AUDIT_UNAVAILABLE")`, with nothing sent, when the attempt
 * can't be recorded. A result that can't be recorded leaves the attempt without one, which reads as
 * an unknown outcome; the outcome is still returned. Nothing retries (ADR 0037).
 */
export async function sendMailTestMessage(
  input: SendMailTestMessageInput,
): Promise<MailTestOutcome> {
  const attemptId = randomUUID();
  const actor = { id: input.actor.accountId, kind: "account" as const };
  const context = securityAuditContextFields(input.actor.context);
  const message = validateMailMessage({ ...MAIL_TEST_MESSAGE, to: input.to });

  try {
    await appendDurably(input.pool, {
      action: ATTEMPT,
      actor,
      idempotencyKey: `${ATTEMPT}:${attemptId}`,
      metadata: {
        attemptId,
        revision: input.revision ?? "none",
        source: input.source,
      },
      ...context,
    });
  } catch {
    throw new DashboardMailStoreError("MAIL_AUDIT_UNAVAILABLE");
  }

  let outcome: MailTestOutcome;
  try {
    await input.provider.send(message);
    outcome = Object.freeze({ attemptId, result: "delivered" });
  } catch (error) {
    const failure = classifyMailTestFailure(error);
    outcome = Object.freeze({ attemptId, code: failure.code, result: failure.result });
  }

  try {
    await appendDurably(input.pool, {
      action: RESULT,
      actor,
      idempotencyKey: `${RESULT}:${attemptId}`,
      metadata: {
        attemptId,
        code: outcome.code ?? "none",
        result: outcome.result,
      },
      ...(outcome.result === "delivered"
        ? {}
        : { outcome: "failed" as const, reasonCode: outcome.result }),
      ...context,
    });
  } catch {
    // The attempt stands without a result: an unknown outcome in the record, never invented.
  }
  return outcome;
}
