import { type ReactElement, useId } from "react";
import { listPermissionReviews } from "../access-protocol.js";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { type Loadable, useLoad } from "./access-shared.js";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * How many permissions wait for review (ADR 0097 design §3.1, §3.4, §3.15; task 19d): the review
 * list's length, read once when the card appears, never again by itself, and never polled.
 *
 * **Only for a viewer who may review.** Each card here is rendered only when the caller's own rule
 * (`opensPermissionReview`, `showsSystemReviewCard`) holds, so no other viewer's page ever asks for
 * the list, and each caller keys its card by the signed-in Account, so a count read for one viewer
 * is never shown to another. **A failed count is never zero:** it says the count couldn't be
 * checked.
 */
function useWaiting(config: EkklesiaHostConfig): Loadable<number> {
  return useLoad(
    "review-count",
    async (signal) => (await listPermissionReviews(config, signal)).length,
  ).state;
}

function waitPhrase(count: number): string {
  return count === 1 ? "1 permission waits for review" : `${count} permissions wait for review`;
}

/** The Settings landing page's Roles & Access line (design §3.1): "«2» permissions wait for
 * review" when something waits, and nothing when nothing does or until the count is known. The
 * card's own link, Open Roles & Access, is the way in, as for every other card. */
export function LandingReviewLine(props: {
  readonly config: EkklesiaHostConfig;
}): ReactElement | null {
  const waiting = useWaiting(props.config);
  if (waiting.kind === "failed") {
    return (
      <span data-testid="settings-home-review-failed">
        Couldn't check whether any permissions wait for review.
      </span>
    );
  }
  if (waiting.kind !== "ready" || waiting.value === 0) {
    return null;
  }
  return <span data-testid="settings-home-review-count">{waitPhrase(waiting.value)}.</span>;
}

/** Roles & Access's Permission review card (design §3.4): the count, and the way in. */
export function OverviewReviewCard(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
}): ReactElement {
  const waiting = useWaiting(props.config);
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="ek-shell-summary"
      data-testid="access-review-card"
    >
      <h2 className="ek-shell-summary__heading" id={headingId}>
        Permission review
      </h2>
      <p className="ek-shell-summary__status" data-testid="access-review-count">
        {waiting.kind === "failed"
          ? "Couldn't check what waits for a decision."
          : waiting.kind !== "ready"
            ? "Checking…"
            : waiting.value === 0
              ? "Nothing waits for a decision"
              : `${waiting.value} ${waiting.value === 1 ? "waits" : "wait"} for a decision`}
      </p>
      <ul className="ek-shell-summary__links">
        <li>
          <DashboardLink
            className="ek-shell-summary__link"
            data-testid="access-open-review"
            history={props.history}
            to={{ kind: "access-review" }}
            variant="text"
          >
            Open the review
          </DashboardLink>
        </li>
      </ul>
    </section>
  );
}

/** Settings → System's one card (design §3.15): shown when something waits, with the way in. A
 * removed module is not unhealthy, so the card is information, never a warning. A failed count
 * says so; it is never shown as nothing waiting. */
export function SystemReviewCard(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
}): ReactElement | null {
  const waiting = useWaiting(props.config);
  const headingId = useId();
  if (waiting.kind !== "failed" && (waiting.kind !== "ready" || waiting.value === 0)) {
    return null;
  }
  return (
    <section
      aria-labelledby={headingId}
      className="ek-shell-summary"
      data-testid="system-review-card"
    >
      <h2 className="ek-shell-summary__heading" id={headingId}>
        <ShellIcon name="settingsAccess" />
        Permission review
      </h2>
      <p className="ek-shell-summary__status" data-testid="system-review-count">
        {waiting.kind === "failed"
          ? "Couldn't check whether any permissions wait for review."
          : waitPhrase(waiting.value)}
      </p>
      <ul className="ek-shell-summary__links">
        <li>
          <DashboardLink
            className="ek-shell-summary__link"
            data-testid="system-open-review"
            history={props.history}
            to={{ kind: "access-review" }}
            variant="text"
          >
            Open Permission review
          </DashboardLink>
        </li>
      </ul>
    </section>
  );
}
