import type { DashboardMailState, MailAddressRefusal } from "../mail/index.js";

/**
 * What Doctor says about Dashboard mail (ADR 0107), as one `outbound-email.configuration` check.
 * Nothing here prints a password, a username, a path, or a raw error: only fixed text, the state's
 * own codes, and the provider description Doctor already prints for host-configured mail.
 */

export type MailCheckStatus = "pass" | "warning" | "failure" | "skipped";

export interface MailCheckResult {
  readonly status: MailCheckStatus;
  readonly summary: string;
  readonly details: readonly string[];
}

/** How recent a `.mail.json.next` counts as a write in progress rather than a leftover. */
export const MAIL_TEMPORARY_FILE_IN_PROGRESS_MS = 60_000;

const refusalWords: Readonly<Record<MailAddressRefusal, string>> = Object.freeze({
  "internal-network":
    "one of this installation's own internal networks (the database or object storage)",
  "ipv4-compatible": "a deprecated IPv4-compatible IPv6 address",
  "link-local": "a link-local address",
  loopback: "a loopback address",
  multicast: "a multicast address",
  reserved: "a reserved address",
  unspecified: "an unspecified address",
});

export function mailRefusalWords(refusal: MailAddressRefusal): string {
  return refusalWords[refusal];
}

function temporaryFileLine(state: DashboardMailState, now: number): readonly string[] {
  if (state.temporaryFileModifiedAtMs === undefined) {
    return [];
  }
  return now - state.temporaryFileModifiedAtMs < MAIL_TEMPORARY_FILE_IN_PROGRESS_MS
    ? ["A settings file is being written right now."]
    : [
        "A temporary settings file was left behind by an interrupted write. The API removes it, after checking it, at its next start.",
      ];
}

/**
 * Dashboard mail's state, before any probe: the result when the state alone decides, or `undefined`
 * when the settings are usable and Doctor should probe them.
 */
export function dashboardMailStateCheck(
  state: DashboardMailState,
  now: number,
): MailCheckResult | undefined {
  const temporary = temporaryFileLine(state, now);
  switch (state.status) {
    case "fault":
      return {
        details: [
          `Dashboard mail's directory failed a safety check: ${state.fault ?? "MAIL_DIRECTORY_UNREADABLE"}.`,
          "The API will not start until it is fixed. Nothing in the directory was changed or shown. See deploy/README.md for the directory's owner and mode.",
        ],
        status: "failure",
        summary: "Dashboard mail directory unsafe",
      };
    case "not-set-up":
      return {
        details: [
          "Dashboard mail's directory exists but has not been prepared yet, so Dashboard mail is unavailable.",
          "The API still starts and host-configured mail is unaffected. Run the installer's directories step (or prepare the directory as deploy/README.md describes) to offer Settings → Email.",
        ],
        status: "warning",
        summary: "Dashboard mail not set up",
      };
    case "not-configured":
      return {
        details: [
          "No EKKLESIA_SMTP_HOST is set and no mail settings are saved in Settings → Email. The platform runs and the bootstrap owner can sign in, but email verification and account recovery cannot deliver.",
          ...temporary,
        ],
        status: "skipped",
        summary: "Outbound email not configured",
      };
    case "pending": {
      const pending = state.pending?.state;
      const why =
        pending === "unreadable"
          ? "A pending mail settings change can't be read."
          : pending === "unresolved"
            ? "A mail settings change could not be confirmed."
            : pending === "unexamined"
              ? "A mail settings change is pending."
              : "A mail settings change has not finished yet.";
      return {
        details: [
          `${why} Dashboard mail is off until it settles.`,
          pending === "unresolved" || pending === "unreadable"
            ? "The owner can discard it in Settings → Email and save the settings again."
            : pending === "unexamined"
              ? "The API settles it from the security audit's records. If it stays, Settings → Email shows whether it needs the owner, who can discard it there."
              : "The API keeps retrying. If this persists, check that the database is reachable.",
          ...temporary,
        ],
        status: "warning",
        summary: "Dashboard mail change pending",
      };
    }
    case "invalid":
      return {
        details: [
          "The saved Dashboard mail settings can't be read, so Dashboard mail is off.",
          "The owner can save the settings again, or remove them, in Settings → Email.",
          ...temporary,
        ],
        status: "warning",
        summary: "Dashboard mail settings unreadable",
      };
    case "unconfirmed":
      return {
        details: [
          "The saved Dashboard mail settings are not confirmed by this database's records (for example after a restore), so Dashboard mail is off.",
          "The owner can review and save them again in Settings → Email to confirm them.",
          ...temporary,
        ],
        status: "warning",
        summary: "Dashboard mail settings unconfirmed",
      };
    case "database-unavailable":
      return {
        details: [
          "The database could not be asked whether the saved Dashboard mail settings are confirmed, so Doctor can't say whether Dashboard mail is on.",
          ...temporary,
        ],
        status: "warning",
        summary: "Dashboard mail settings unchecked",
      };
    case "ready":
      return undefined;
  }
}
