import type { PageHeaderBack } from "@ekklesia/ui";
import { type DashboardDestination, dashboardPath } from "../dashboard-routes.js";
import { parseReturnTarget } from "../return-target.js";
import type { HostHistory } from "./host-history.js";

export interface DashboardBackOptions {
  /** Where the person came from, if a link said so. Validated; anything unsafe is ignored. */
  readonly returnTarget?: unknown;
  /** The page's own parent: where Back goes when there is no valid return target. */
  readonly fallback: DashboardDestination;
  /** Names the destination: "Back to Signage". Default "Back". */
  readonly label?: (destination: DashboardDestination) => string;
}

/**
 * A nested Dashboard page's Back action, for `PageHeader` (DESIGN.md §2.7, §4.8; ADR 0059).
 *
 * Back returns to the workflow that sent the person here when a validated return target says where
 * that was; otherwise it goes to the page's declared parent. It never calls the browser's own
 * `history.back()`: after a bookmark or a link from outside, the previous entry is not the
 * Dashboard's, and Back must not take the person off the Dashboard. The action is a real link to the
 * canonical address, so it can also be opened in a new tab.
 */
export function dashboardBack(history: HostHistory, options: DashboardBackOptions): PageHeaderBack {
  const destination = parseReturnTarget(options.returnTarget) ?? options.fallback;
  const href = dashboardPath(destination);
  return {
    href,
    label: options.label?.(destination) ?? "Back",
    onBack: () => history.push(href),
  };
}
