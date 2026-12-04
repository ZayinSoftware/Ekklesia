/**
 * The host commands that change an Account's status (ADR 0088 §3, ADR 0097 §5, design §3.3, §3.17),
 * as copyable text. Nothing here runs anything, asks anything, or reaches the network: the Dashboard
 * never changes an Account's status (design §8 P19), and a host operator runs these on the server.
 *
 * **Built from fixed templates and one validated identifier** (design §8 P11). An Account id is used
 * only when it matches {@link HOST_COMMAND_ACCOUNT_ID}: it begins with a letter or a digit, so it can
 * never be read as an option, and holds no shell metacharacter, so it needs no quoting. Anything else
 * gets **no command at all**, never a quoted or escaped form, and the page tells the reader to have
 * the host operator find the Account by its sign-in email. The id always follows `--account`, and a
 * name or an email is never part of a command.
 *
 * The templates are the reference deployment's (`deploy/README.md`, "Changing an Account's status")
 * and the source checkout's (`package.json`'s `accounts:deactivate` and `accounts:reactivate`). A
 * test holds them to both files and to the command's own argument parser.
 */

/** An Account id that is safe in a command (design §3.17). */
export const HOST_COMMAND_ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

/** The operator guide's section for these commands, named by its title: the Dashboard does not host
 * the guide (design §3.17). */
export const OPERATOR_GUIDE_SECTION = "Changing an Account's status";

export type AccountStatusChange = "deactivate" | "reactivate";

export interface AccountStatusCommands {
  /** The reference deployment's form, shown first. */
  readonly deployment: string;
  /** A source checkout's form, under a disclosure. */
  readonly sourceCheckout: string;
}

/** Whether `accountId` may appear in a host command. */
export function isCommandSafeAccountId(accountId: unknown): accountId is string {
  return typeof accountId === "string" && HOST_COMMAND_ACCOUNT_ID.test(accountId);
}

/**
 * The two forms of the command that makes `change` to `accountId`, or `undefined` when the id is not
 * safe in a command: then there is no command, and no quoted form of one.
 */
export function accountStatusCommands(
  accountId: string,
  change: AccountStatusChange,
): AccountStatusCommands | undefined {
  if (!isCommandSafeAccountId(accountId)) {
    return undefined;
  }
  const mode = change === "deactivate" ? "--deactivate" : "--reactivate";
  const script = change === "deactivate" ? "accounts:deactivate" : "accounts:reactivate";
  return Object.freeze({
    deployment: `docker compose run --rm migrations node core/dist/cli/account-status.js ${mode} --account ${accountId}`,
    sourceCheckout: `pnpm ${script} -- --account ${accountId}`,
  });
}
