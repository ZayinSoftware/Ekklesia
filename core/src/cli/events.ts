import { userInfo } from "node:os";
import { decodeEkklesiaUserId } from "@ekklesia/contracts";
import { pathToFileURL } from "node:url";
import { createValidatedPostgresPool } from "../database/index.js";
import { isEventDeliveryError } from "../events/delivery.js";
import {
  type EventOperatorContext,
  type OperatorRebaselineReason,
  pauseEventConsumer,
  readDeferredStreams,
  readEventDeliveryOverview,
  rebaselineEventLog,
  requestEventConsumerReconciliation,
  resumeEventConsumer,
  retryParkedStream,
  skipParkedEvent,
} from "../events/operations.js";
import { withSnapshotTransaction } from "../events/session.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import { ACCOUNT_STREAM_PREFIX, formatEventDeliveryList } from "./events-report.js";
import { argumentExactness, argumentRefusal } from "./exact-arguments.js";

/**
 * `pnpm events:*`: the event log's operator commands (ADR 0075 §3, *Operator inspection*; ADR 0085
 * §4.6; plan task 11). Run on the host, explicitly, against `DATABASE_URL`; never over HTTP.
 *
 * - `list [--streams]`: consumers and their states; with `--streams`, each deferred stream, which
 *   names its Account by identifier (never a payload).
 * - `pause|resume|reconcile --module <id> [--subscription <id>] --operator <label>`
 * - `retry --module <id> --stream <stream> --operator <label>`
 * - `skip --module <id> --stream <stream> --version <n> --operator <label>`: skips exactly that one
 *   parked version, which must still be the stream's head.
 *
 *   An Account's stream is `account:<identifier>`. `--stream` takes it literally, exactly as given,
 *   never decoded. Instead of it, `--stream-account-encoded <encoded>` names the stream
 *   `account:<identifier>` by the identifier's encoded form (ADR 0100 §8: canonical unpadded
 *   base64url of its UTF-8 bytes), decoded strictly; `events:list -- --streams` shows it for every
 *   stream whose identifier isn't plain. Exactly one of the two, once, or nothing is changed.
 * - `rebaseline --reason restore|repair|other --operator <label>`
 *
 * **What authorizes these.** Shell access to the host and its runtime credential, nothing more:
 * Stage 2 has no authenticated operator identity for host commands (ADR 0085 §4.6). So every change
 * is explicit (the consumer, the stream, the version, the reason are named, never inferred), needs an
 * operator label, and writes its audit record in the same transaction, through the transition itself.
 * The label and the operating-system user are recorded as given, unverified (ADR 0080 §2).
 */

export type EventCommandName =
  | "list"
  | "pause"
  | "resume"
  | "reconcile"
  | "retry"
  | "skip"
  | "rebaseline";

export interface EventCommand {
  readonly name: EventCommandName;
  readonly moduleId?: string;
  readonly subscriptionId: string;
  readonly stream?: string;
  readonly version?: number;
  readonly reason?: OperatorRebaselineReason;
  readonly operatorLabel?: string;
  readonly streams: boolean;
}

export class EventCommandUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventCommandUsageError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

const commands: ReadonlySet<string> = new Set([
  "list",
  "pause",
  "resume",
  "reconcile",
  "retry",
  "skip",
  "rebaseline",
]);
const valueFlags: ReadonlySet<string> = new Set([
  "--module",
  "--subscription",
  "--stream",
  "--stream-account-encoded",
  "--version",
  "--reason",
  "--operator",
]);

/** Parses one command line. Refuses anything it does not recognize, rather than guessing. */
export function parseEventCommand(argv: readonly string[]): EventCommand {
  // pnpm may pass the `--` that separates its own options from the command's: it is never a value.
  const args = argv.filter((arg) => arg !== "--");
  const name = args.shift();
  if (name === undefined || !commands.has(name)) {
    throw new EventCommandUsageError(
      "Usage: events <list|pause|resume|reconcile|retry|skip|rebaseline> [options].",
    );
  }
  const values = new Map<string, string>();
  let streams = false;
  while (args.length > 0) {
    const flag = args.shift() as string;
    if (flag === "--streams") {
      streams = true;
      continue;
    }
    if (!valueFlags.has(flag)) {
      throw new EventCommandUsageError("Unknown option.");
    }
    const value = args.shift();
    if (value === undefined || value.startsWith("--") || values.has(flag)) {
      throw new EventCommandUsageError(`${flag} needs exactly one value.`);
    }
    values.set(flag, value);
  }
  const command = name as EventCommandName;
  const moduleId = values.get("--module");
  const literalStream = values.get("--stream");
  const encodedAccount = values.get("--stream-account-encoded");
  const versionText = values.get("--version");
  const reason = values.get("--reason");
  const operatorLabel = values.get("--operator");
  const needs = (condition: boolean, message: string) => {
    if (!condition) {
      throw new EventCommandUsageError(message);
    }
  };
  if (command !== "list") {
    needs(
      operatorLabel !== undefined && operatorLabel.trim().length > 0 && operatorLabel.length <= 200,
      "--operator <label> is required: who is acting (recorded as given, not verified).",
    );
  }
  if (["pause", "resume", "reconcile", "retry", "skip"].includes(command)) {
    needs(moduleId !== undefined, "--module <id> is required.");
  }
  // A stream is named once, by one option: literally, or by its Account's encoded form, never both.
  needs(
    literalStream === undefined || encodedAccount === undefined,
    "Name the stream once: --stream <stream> or --stream-account-encoded <encoded>, not both.",
  );
  let stream = literalStream;
  if (encodedAccount !== undefined) {
    needs(
      command === "retry" || command === "skip",
      "--stream-account-encoded names a stream for retry or skip only.",
    );
    const accountId = decodeEkklesiaUserId(encodedAccount);
    needs(
      accountId !== undefined,
      "--stream-account-encoded isn't an Account identifier's encoded form, so no stream was chosen.",
    );
    stream = `${ACCOUNT_STREAM_PREFIX}${accountId as string}`;
  }
  if (command === "retry" || command === "skip") {
    needs(
      stream !== undefined,
      "--stream <stream> or --stream-account-encoded <encoded> is required (see events:list -- --streams).",
    );
  }
  let version: number | undefined;
  if (command === "skip") {
    needs(
      versionText !== undefined && /^[1-9][0-9]{0,15}$/u.test(versionText),
      "--version <n> is required: the parked head version being skipped, as events:list shows it.",
    );
    version = Number(versionText);
  }
  if (command === "rebaseline") {
    needs(
      reason === "restore" || reason === "repair" || reason === "other",
      "--reason restore|repair|other is required.",
    );
  }
  return Object.freeze({
    name: command,
    subscriptionId: values.get("--subscription") ?? "account-events",
    streams,
    ...(moduleId === undefined ? {} : { moduleId }),
    ...(stream === undefined ? {} : { stream }),
    ...(version === undefined ? {} : { version }),
    ...(reason === undefined ? {} : { reason: reason as OperatorRebaselineReason }),
    ...(operatorLabel === undefined ? {} : { operatorLabel }),
  });
}

function systemUser(): string | undefined {
  try {
    const name = userInfo().username;
    return typeof name === "string" && name.length > 0 && name.length <= 200 ? name : undefined;
  } catch {
    return undefined;
  }
}

async function main(argv: readonly string[]): Promise<void> {
  // A stream names an Account (`account:<id>`). An argument whose bytes aren't valid UTF-8 would
  // arrive with U+FFFD in their place, naming another Account's stream (ADR 0100, step 273a).
  const refusal = argumentRefusal(argumentExactness(argv), "a stream");
  if (refusal !== undefined) {
    console.error(refusal);
    process.exitCode = 2;
    return;
  }
  let command: EventCommand;
  try {
    command = parseEventCommand(argv);
  } catch (error) {
    console.error(error instanceof EventCommandUsageError ? error.message : "Invalid command.");
    process.exitCode = 2;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (typeof databaseUrl !== "string" || databaseUrl.trim() === "") {
    console.error("DATABASE_URL is not configured.");
    process.exitCode = 1;
    return;
  }
  const { pool, close } = createValidatedPostgresPool(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 300_000,
    transport: resolveExecutableDatabaseTransport(databaseUrl),
  });
  const context: EventOperatorContext = {
    operatorLabel: command.operatorLabel,
    systemUser: systemUser(),
  };
  const reference = {
    moduleId: command.moduleId as string,
    subscriptionId: command.subscriptionId,
  };
  try {
    switch (command.name) {
      case "list": {
        const lines = await withSnapshotTransaction(pool, async (session) => {
          const overview = await readEventDeliveryOverview(session);
          const streams = new Map<number, Awaited<ReturnType<typeof readDeferredStreams>>>();
          if (command.streams) {
            for (const consumer of overview.consumers) {
              streams.set(consumer.id, await readDeferredStreams(session, consumer.id));
            }
          }
          return formatEventDeliveryList(overview, streams);
        });
        for (const line of lines) {
          console.log(line);
        }
        return;
      }
      case "pause":
        await pauseEventConsumer(pool, reference, context);
        console.log(
          "Paused. Delivery to this consumer stops until it is resumed; nothing is skipped.",
        );
        return;
      case "resume":
        await resumeEventConsumer(pool, reference, context);
        console.log("Resumed. Delivery continues at the event it stopped at.");
        return;
      case "reconcile":
        await requestEventConsumerReconciliation(pool, reference, context);
        console.log(
          "Reconciliation requested. The consumer reconciles before it receives any newer event.",
        );
        return;
      case "retry":
        await retryParkedStream(pool, { ...reference, stream: command.stream as string }, context);
        console.log("The parked stream will be retried now, with a fresh retry budget.");
        return;
      case "skip":
        try {
          await skipParkedEvent(
            pool,
            { ...reference, stream: command.stream as string, version: command.version as number },
            context,
          );
        } catch (error) {
          if (isEventDeliveryError(error, "EVENT_DELIVERY_NOT_NEXT")) {
            console.error(
              `Version ${command.version} is not this parked stream's head, so nothing was skipped. Check it with events:list -- --streams.`,
            );
            process.exitCode = 1;
            return;
          }
          throw error;
        }
        console.log(
          `Skipped version ${command.version} only. This consumer will never handle it; the skip is recorded in the security audit.`,
        );
        return;
      case "rebaseline": {
        const consumers = await rebaselineEventLog(
          pool,
          command.reason as OperatorRebaselineReason,
          context,
        );
        console.log(
          `Re-baselined. ${consumers} consumer(s) will reconcile before receiving any newer event; nothing was marked delivered.`,
        );
        return;
      }
    }
  } finally {
    await close().catch(() => undefined);
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(
      isEventDeliveryError(error)
        ? error.message
        : "The event log could not be reached. Check DATABASE_URL and that migrations are applied.",
    );
    process.exitCode = 1;
  });
}
