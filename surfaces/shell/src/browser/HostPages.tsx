import { EmptyState, PageHeader } from "@ekklesia/ui";
import type { ReactElement } from "react";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import { ShellPage } from "./settings-layout.js";

/**
 * The Dashboard's landing page (DESIGN.md §5, ADR 0057).
 *
 * The Overview is where the Dashboard opens. Its cards will come from modules through a contract
 * that does not exist yet, so for now it honestly says it is empty rather than inventing content.
 *
 * When the sidebar lists no module pages, someone who may open Discover is offered it here; the
 * sidebar itself stays navigation only. The words don't say why the list is empty: modules may be
 * installed without pages of their own, or this person may not be allowed to see them.
 */
export function OverviewPage(props: {
  readonly history: HostHistory;
  /** Offer Discover: the sidebar lists no module pages, and this person may open Discover. */
  readonly offerDiscover: boolean;
}): ReactElement {
  return (
    <ShellPage testId="host-overview" width="full">
      <PageHeader title="Overview" />
      <EmptyState
        action={
          props.offerDiscover ? (
            <DashboardLink
              data-testid="host-overview-discover"
              history={props.history}
              to={{ kind: "discover", view: "browse" }}
              variant="action"
            >
              Open Discover
            </DashboardLink>
          ) : undefined
        }
        description="Module summaries will show here."
        title="Nothing to show yet"
      />
    </ShellPage>
  );
}

/**
 * A module page whose module is not available to this Dashboard: it was disabled or removed, it
 * provides no user interface, or the address was mistyped. The server's navigation is the only
 * authority on what exists, and it does not say which of these applies, so neither does this page.
 * It never echoes the address back.
 */
export function ModuleUnavailablePage(props: { readonly history: HostHistory }): ReactElement {
  return (
    <div data-testid="host-module-unavailable">
      <PageHeader
        actions={<OverviewAction history={props.history} />}
        description="Its module may be turned off or removed."
        title="This page isn’t available"
      />
    </div>
  );
}

/** Any other address inside the Dashboard. */
export function NotFoundPage(props: { readonly history: HostHistory }): ReactElement {
  return (
    <div data-testid="host-not-found">
      <PageHeader
        actions={<OverviewAction history={props.history} />}
        description="Check the address."
        title="Page not found"
      />
    </div>
  );
}

function OverviewAction(props: { readonly history: HostHistory }): ReactElement {
  return (
    <DashboardLink
      data-testid="host-go-to-overview"
      history={props.history}
      to={{ kind: "overview" }}
      variant="action"
    >
      Go to Overview
    </DashboardLink>
  );
}
