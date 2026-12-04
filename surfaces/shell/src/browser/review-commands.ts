import type { HostReviewAction } from "../access-protocol.js";
import { isPermissionId } from "../namespaced-identifier.js";

/**
 * The host operator's permission-record commands a review item offers (ADR 0093 §2, ADR 0097 design
 * §3.14, §3.17, §9), as copyable text. Nothing here runs anything, asks anything, or reaches the
 * network: the Dashboard never reactivates a permission, starts one fresh, or accepts an expansion,
 * and a host operator runs these on the server, where each checks the current facts again.
 *
 * **Built from fixed templates and one validated identifier** (design §3.17). A permission id is used
 * only when it parses under the contract's grammar (`namespaced-identifier.ts`): it begins with a
 * lowercase letter, so it can never be read as an option, and holds only `a-z`, `0-9`, `.` and `-`,
 * so it needs no quoting. Anything else gets **no command at all**, never a quoted or escaped form.
 * The id always follows `--permission`. A description, a module's name, or any other text is never
 * part of a command.
 *
 * The templates are the reference deployment's (`deploy/README.md`, "Recovering suspended permission
 * records" and "Starting a permission fresh, and accepting an expansion") and the source checkout's
 * (`package.json`'s `permissions:*` scripts). A test holds them to both files and to the command's
 * own argument parser.
 */

/** The operator guide's section for each command, named by its title: the Dashboard does not host
 * the guide (design §3.17). */
export const REVIEW_GUIDE_SECTION: Readonly<Record<HostReviewAction, string>> = Object.freeze({
  "accept-expansion": "Starting a permission fresh, and accepting an expansion",
  reactivate: "Recovering suspended permission records",
  "start-fresh": "Starting a permission fresh, and accepting an expansion",
});

/** Each command's mode flag and its `pnpm` script. */
const TEMPLATE: Readonly<
  Record<HostReviewAction, { readonly mode: string; readonly script: string }>
> = Object.freeze({
  "accept-expansion": { mode: "--accept-expansion", script: "permissions:accept-expansion" },
  reactivate: { mode: "--reactivate", script: "permissions:reactivate" },
  "start-fresh": { mode: "--start-fresh", script: "permissions:start-fresh" },
});

export interface ReviewCommandForms {
  /** The reference deployment's form, shown first. */
  readonly deployment: string;
  /** A source checkout's form, under a disclosure. */
  readonly sourceCheckout: string;
}

export interface ReviewCommands {
  /** The dry run: what it would change, changing nothing. Shown first. */
  readonly dryRun: ReviewCommandForms;
  /** The command that makes the change. */
  readonly run: ReviewCommandForms;
}

/**
 * The dry run and the command for `action` on `permission`, each in both forms, or `undefined` when
 * the id is not a permission id: then there is no command, and no quoted form of one.
 */
export function reviewCommands(
  permission: unknown,
  action: HostReviewAction,
): ReviewCommands | undefined {
  const template = TEMPLATE[action];
  if (template === undefined || !isPermissionId(permission)) {
    return undefined;
  }
  const deployment = `docker compose run --rm migrations node core/dist/cli/permission-records.js ${template.mode} --permission ${permission}`;
  const sourceCheckout = `pnpm ${template.script} -- --permission ${permission}`;
  return Object.freeze({
    dryRun: Object.freeze({
      deployment: `${deployment} --dry-run`,
      sourceCheckout: `${sourceCheckout} --dry-run`,
    }),
    run: Object.freeze({ deployment, sourceCheckout }),
  });
}
