import { moduleIdSchema, permissionIdSchema } from "@ekklesia/contracts";
import type { PermissionHostAction, PermissionReviewItem } from "../authorization/index.js";
import { type CreateIdentityConfigOptions, createIdentityConfig } from "../identity/config.js";

/**
 * `pnpm doctor`'s `permissions.review` (ADR 0097 §11, design §10, D5; task 19d): what waits for an
 * administrator's review, read from the permission records as the runtime role, and classified by
 * the review itself (`createPermissionReview`), so Doctor and Settings can never disagree.
 *
 * - **`pass`, information only,** whenever the records are read: nothing waiting, or one line per
 *   permission that waits. A removed module's switched-off permissions never make an installation
 *   unhealthy (task 17c), so nothing here is a warning, and readiness is unchanged.
 * - **`skipped`, sanitized,** when the records can't be read reliably: never a `pass` that would claim
 *   nothing waits, and never a count of zero.
 *
 * **Each line** gives the kind, the permission id, its module id (or Platform), the host operator's
 * first command for it, named by its script as `deploy/README.md`'s prose does, since Doctor can't
 * know whether it runs in the reference deployment or a source checkout, and the Settings review
 * link. **Nothing else:** never a description, a scope type, an `implies` target, an Account, a
 * count of holders, or SQL (ADR 0093 §2).
 *
 * **Only valid ids are printed.** The permission records are written by the runtime role, which
 * the API runs as, and nothing in the database holds their ids to the contract's grammar. A record
 * whose permission or module id doesn't parse is counted, with no line, no command, and no link, so
 * nothing from it reaches a terminal or a command an operator pastes.
 *
 * **The link** is absolute only on an explicitly configured Dashboard origin that the API itself
 * would accept (`EKKLESIA_DASHBOARD_ORIGIN`, ADR 0045); otherwise it is the relative path. Doctor
 * never infers the Dashboard from the API's or identity's origin.
 */

export type PermissionReviewCheckId = "permissions.review";
export const PERMISSION_REVIEW_CHECK_ID: PermissionReviewCheckId = "permissions.review";

export interface PermissionReviewCheck {
  readonly id: PermissionReviewCheckId;
  readonly status: "pass" | "skipped";
  readonly summary: string;
  readonly details: readonly string[];
}

/** What Doctor prints of one item: never more than this. */
export type PermissionReviewLine = Pick<
  PermissionReviewItem,
  "kind" | "permission" | "moduleId" | "hostActions"
>;

/** The relative Settings path of one permission's review. The id is a contract permission id, so it
 * is the same text in a URL. */
export function permissionReviewPath(permission: string): string {
  return `/settings/access/review/${permission}`;
}

/**
 * The Dashboard origin Doctor may link to: the explicitly configured `EKKLESIA_DASHBOARD_ORIGIN`, when
 * the identity configuration the API would start with accepts it (`createIdentityConfig`, the same
 * validation `identity.configuration` reports). Otherwise none: a missing, invalid, or unverifiable
 * origin gives relative links, and the API's own base URL is never used in its place.
 */
export function permissionReviewLinkOrigin(
  identity:
    | {
        readonly baseUrl?: string | undefined;
        readonly dashboardOrigin?: string | undefined;
        readonly environment?: CreateIdentityConfigOptions["environment"];
        readonly publicSignupEnabled?: string | undefined;
        readonly secret?: string | undefined;
        readonly trustedOrigins?: readonly string[] | undefined;
      }
    | undefined,
): string | undefined {
  const configured = identity?.dashboardOrigin;
  if (configured === undefined || configured.trim() === "") {
    return undefined;
  }
  try {
    const config = createIdentityConfig(
      {
        baseUrl: identity?.baseUrl,
        dashboardOrigin: configured,
        publicSignupEnabled: identity?.publicSignupEnabled,
        secret: identity?.secret,
        trustedOrigins: identity?.trustedOrigins,
      },
      { environment: identity?.environment ?? "production" },
    );
    return config.dashboardOrigin;
  } catch {
    return undefined;
  }
}

/** A host command named by its script (design §10). Its id is a contract permission id. */
function hostCommand(action: PermissionHostAction, permission: string): string {
  return `permission-records.js --${action} --permission ${permission}`;
}

/**
 * What happened, accurate whichever event caused it: a permission is dormant when the installed
 * software no longer declares it, because its module was removed or because an installed version
 * stopped declaring it, and the review can't tell those apart.
 */
function what(line: PermissionReviewLine): string {
  const owner = line.moduleId === null ? "platform" : `module ${line.moduleId}`;
  switch (line.kind) {
    case "dormant":
      return `${owner}: no longer declared`;
    case "returned":
      return `${owner}: declared again, waiting for recovery`;
    case "expansion":
      return `${owner}: wider declaration pending`;
  }
}

/** Whether a line's ids are the contract's, so they can be printed and put in a command. */
function printable(line: PermissionReviewLine): boolean {
  return (
    permissionIdSchema.safeParse(line.permission).success &&
    (line.moduleId === null || moduleIdSchema.safeParse(line.moduleId).success)
  );
}

/** The check, from the review's own items, computed against what the installed software declares. */
export function permissionReviewCheck(
  items: readonly PermissionReviewLine[],
  options: { readonly origin: string | undefined },
): PermissionReviewCheck {
  const link = (permission: string) => `${options.origin ?? ""}${permissionReviewPath(permission)}`;
  if (items.length === 0) {
    return Object.freeze({
      details: Object.freeze(["Nothing waits for review."]),
      id: PERMISSION_REVIEW_CHECK_ID,
      status: "pass",
      summary: "Permission review: nothing waiting",
    });
  }
  const counts = (["dormant", "returned", "expansion"] as const)
    .map((kind) => [kind, items.filter((item) => item.kind === kind).length] as const)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} ${kind}`);
  const shown = items.filter(printable);
  const withheld = items.length - shown.length;
  const lines = shown.map((item) => {
    const [first] = item.hostActions;
    const host = first === undefined ? "" : ` — host: ${hostCommand(first, item.permission)}`;
    return `${item.kind} ${item.permission}: ${what(item)}${host} — ${link(item.permission)}`;
  });
  return Object.freeze({
    details: Object.freeze([
      `${counts.join(", ")}. Information only: none of these affects readiness.`,
      ...lines,
      ...(withheld === 0
        ? []
        : [
            `${withheld} more waiting ${withheld === 1 ? "permission has a record" : "permissions have records"} whose identifier isn't valid, so ${withheld === 1 ? "it is" : "they are"} not shown here.`,
          ]),
      ...(options.origin === undefined
        ? [
            "Links are relative to the Dashboard: EKKLESIA_DASHBOARD_ORIGIN is not set to an origin the API accepts.",
          ]
        : []),
    ]),
    id: PERMISSION_REVIEW_CHECK_ID,
    status: "pass",
    summary: `Permission review: ${items.length} waiting (information only)`,
  });
}

/** The check when it can't be run or read: sanitized, and never a count. */
export function skippedPermissionReviewCheck(detail: string): PermissionReviewCheck {
  return Object.freeze({
    details: Object.freeze([detail]),
    id: PERMISSION_REVIEW_CHECK_ID,
    status: "skipped",
    summary: "Permission review skipped",
  });
}

export function unreadablePermissionReviewCheck(): PermissionReviewCheck {
  return skippedPermissionReviewCheck(
    "The permission records could not be read safely, so what waits for review is unknown.",
  );
}
