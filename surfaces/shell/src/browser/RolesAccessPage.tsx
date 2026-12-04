import {
  Badge,
  Button,
  Field,
  PageHeader,
  type PageHeaderBack,
  Panel,
  TextInput,
} from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useState } from "react";
import {
  type AccessFailure,
  type HostAccountMatch,
  listRoles,
  lookupAccount,
} from "../access-protocol.js";
import { failureDetails, isolate, refusalText } from "./access-copy.js";
import {
  FailureNotice,
  useAccessEnvironment,
  useAccessFlags,
  useAction,
  useLoad,
} from "./access-shared.js";
import { DashboardLink } from "./DashboardLink.js";
import { RetryWaitMessage, useRetryWait } from "./retry-wait.js";
import { OverviewReviewCard } from "./review-count.js";
import { opensPermissionReview } from "./settings-catalog.js";
import { SHIPPED } from "./shipped-destinations.js";

/**
 * `/settings/access`: Roles & Access (ADR 0097 design §3.4). Only the panels the viewer can use, as
 * the Settings response says: Find an Account (`access.findAccount`) and Roles (`access.roles`),
 * the link to Accounts when the response lists it (task 19c), and the Permission review card when
 * it gives `access.review` (task 19d, design §3.4).
 */

type FindState =
  | { readonly kind: "idle" }
  | { readonly kind: "finding" }
  | { readonly kind: "found"; readonly typed: string; readonly match: HostAccountMatch }
  | { readonly kind: "not-found"; readonly typed: string }
  | { readonly kind: "limited"; readonly failure: AccessFailure }
  | { readonly kind: "failed"; readonly failure: AccessFailure };

/**
 * Find an Account (ADR 0097 §3, design §3.4): one exact sign-in email, asked only when Find is pressed
 * or Enter is typed. No suggestions, no recent searches, no autocomplete.
 *
 * **The address stays in this panel's memory** (design §8 P1). It is never put in the URL, history
 * state, browser storage, a log, or telemetry; it is sent only in the lookup's body. When the viewer
 * opens the found Account's access, the address is handed to the Roles & Access session memory to
 * name the Account by (`FoundAccounts`), which forgets it when they leave Roles & Access.
 *
 * A newer Find cancels an older one, and editing the address clears the last result, so a result is
 * never shown for an address other than the one it answered.
 */
/** A lookup failure's technical details (design §3.12): its code and, readable in either topology
 * (ADR 0098), its request id, for a host operator to find it in the logs and the security audit. */
function FindDetails(props: { readonly failure: AccessFailure }): ReactElement {
  return (
    <details className="ek-shell-access-details" data-testid="find-account-details">
      <summary>Details</summary>
      <pre className="ek-shell-access-details__text">{failureDetails(props.failure)}</pre>
    </details>
  );
}

function FindAccount(): ReactElement {
  const environment = useAccessEnvironment();
  const { config, history } = environment;
  const action = useAction();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<FindState>({ kind: "idle" });
  // A Retry-After the browser could read: Find stays disabled until then, the wait counts down, and
  // nothing is asked by itself when it lifts (`retry-wait.tsx`).
  const wait = useRetryWait(environment.monotonic);

  const find = async (event: FormEvent) => {
    event.preventDefault();
    const typed = email.trim();
    if (typed === "" || state.kind === "finding" || wait.blocked) {
      return;
    }
    setState({ kind: "finding" });
    const result = await action.run((signal) => lookupAccount(config, typed, signal));
    if (result === undefined) return;
    if (result.ok) {
      setState(
        result.value === null
          ? { kind: "not-found", typed }
          : { kind: "found", match: result.value, typed },
      );
      return;
    }
    if (result.failure.code === "ACCOUNT_LOOKUP_RATE_LIMITED") {
      wait.start(result.failure.retryAfterSeconds);
      setState({ failure: result.failure, kind: "limited" });
      return;
    }
    setState({ failure: result.failure, kind: "failed" });
  };

  const message = (() => {
    switch (state.kind) {
      case "not-found":
        return `No Account uses ${isolate(state.typed)}. Check the address: it must be exactly the one they sign in with.`;
      default:
        return undefined;
    }
  })();

  return (
    <Panel
      description="Enter the exact email address the Account signs in with."
      title="Find an Account"
    >
      <form
        className="ek-shell-access-find"
        data-testid="find-account"
        onSubmit={(event) => void find(event)}
      >
        <Field label="Sign-in email">
          {(control) => (
            <TextInput
              {...control}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              data-testid="find-account-email"
              inputMode="email"
              name="find-account-email"
              onChange={(event) => {
                // Editing the address abandons a Find in flight and clears the last result, so a
                // result is only ever shown for the address it answered. A known wait is not a
                // result: while it keeps Find disabled, its countdown and Details stay exactly
                // where they are (the same element, so nothing is announced again), and editing
                // asks nothing.
                action.cancel();
                setEmail(event.target.value);
                if (!(state.kind === "limited" && wait.blocked)) {
                  setState({ kind: "idle" });
                }
              }}
              placeholder="name@example.org"
              spellCheck={false}
              type="email"
              value={email}
            />
          )}
        </Field>
        <Button
          data-testid="find-account-submit"
          variant="primary"
          disabled={email.trim() === "" || state.kind === "finding" || wait.blocked}
          type="submit"
        >
          Find
        </Button>
      </form>
      <div className="ek-shell-access-stack">
        <p className="ek-shell-access-note">
          Each search is recorded in the security log, and you can make a limited number. Finding an
          Account doesn't let you change anything you couldn't already.
        </p>
        <div
          aria-live="polite"
          className="ek-shell-access-find__result"
          data-testid="find-account-result"
        >
          {state.kind === "finding" ? (
            <p className="ek-shell-access-note">Finding…</p>
          ) : state.kind === "found" ? (
            <div className="ek-shell-access-card" data-testid="find-account-found">
              <div className="ek-shell-access-card__copy">
                <span className="ek-shell-access-card__title">
                  <bdi data-testid="find-account-name">
                    {state.match.displayName ?? state.typed}
                  </bdi>
                  <Badge tone={state.match.status === "active" ? "success" : "neutral"}>
                    {state.match.status === "active" ? "Active" : "Deactivated"}
                  </Badge>
                </span>
                {state.match.displayName === undefined ? (
                  <span className="ek-shell-access-note">As you typed it.</span>
                ) : undefined}
                {state.match.status === "deactivated" ? (
                  <span className="ek-shell-access-note" data-testid="find-account-deactivated">
                    This Account is deactivated. You can see and remove what you manage of its
                    access. Only a host operator can reactivate it.
                  </span>
                ) : undefined}
              </div>
              <DashboardLink
                data-testid="find-account-open"
                history={history}
                onNavigate={() =>
                  environment.found.remember(state.match.id, {
                    status: state.match.status,
                    typed: state.typed,
                  })
                }
                to={{ accountId: state.match.id, kind: "access-account" }}
                variant="action"
              >
                Open their access
              </DashboardLink>
            </div>
          ) : state.kind === "limited" ? (
            <>
              <RetryWaitMessage
                lead="You've searched for a lot of addresses in a short time."
                resume="You can search again"
                testId="find-account-limited"
                wait={wait.state}
              />
              <FindDetails failure={state.failure} />
            </>
          ) : message !== undefined ? (
            <p className="ek-shell-access-note" data-testid={`find-account-${state.kind}`}>
              {message}
            </p>
          ) : state.kind === "failed" ? (
            state.failure.code === "ACCOUNT_LOOKUP_NOT_RECORDED" ? (
              <>
                <p className="ek-shell-access-note" data-testid="find-account-not-recorded">
                  The search result couldn't be shown because the lookup couldn't be recorded.
                  Lookups are always recorded. Try again later. If it keeps happening, ask your host
                  operator to check the security audit.
                </p>
                <FindDetails failure={state.failure} />
              </>
            ) : state.failure.code === "ACCOUNT_LOOKUP_FAILED" ? (
              <>
                <p className="ek-shell-access-note" data-testid="find-account-failed">
                  Couldn't search just now. Try again.
                </p>
                <FindDetails failure={state.failure} />
              </>
            ) : state.failure.code === "INVALID_REQUEST" ? (
              <p className="ek-shell-access-note" data-testid="find-account-invalid">
                Enter one complete email address, such as name@example.org.
              </p>
            ) : (
              <FailureNotice failure={state.failure} testId="find-account-error" />
            )
          ) : undefined}
        </div>
      </div>
      <BrowseAccounts />
    </Panel>
  );
}

/**
 * "Or browse every Account" (design §3.4): a link to Settings → Accounts, only when the Settings
 * response lists Accounts and this build has it (`SHIPPED.accountsDirectory`). Never an owner check:
 * the directory's gate is the server's.
 */
function BrowseAccounts(): ReactElement | null {
  const { history, settings } = useAccessEnvironment();
  if (!SHIPPED.accountsDirectory || !settings.sections.includes("accounts")) {
    return null;
  }
  return (
    <p className="ek-shell-access-note" data-testid="browse-accounts">
      Or browse every Account in{" "}
      <DashboardLink
        className="ek-shell-access-link"
        data-testid="browse-accounts-link"
        history={history}
        style={{ textDecoration: "underline" }}
        to={{ kind: "settings-section", section: "accounts" }}
        variant="text"
      >
        Settings → Accounts
      </DashboardLink>
      .
    </p>
  );
}

function RolesCard(): ReactElement {
  const { config, history } = useAccessEnvironment();
  const roles = useLoad("roles", (signal) => listRoles(config, { includeArchived: false, signal }));
  const count = roles.state.kind === "ready" ? roles.state.value.length : undefined;
  return (
    <section
      aria-labelledby="ek-access-roles-card"
      className="ek-shell-summary"
      data-testid="access-roles-card"
    >
      <h2 className="ek-shell-summary__heading" id="ek-access-roles-card">
        Roles
      </h2>
      <p className="ek-shell-summary__status" data-testid="access-roles-count">
        {roles.state.kind === "failed"
          ? refusalText(roles.state.failure)
          : count === undefined
            ? "Checking…"
            : count === 0
              ? "No roles yet"
              : `${count} ${count === 1 ? "role" : "roles"}`}
      </p>
      <ul className="ek-shell-summary__links">
        <li>
          <DashboardLink
            className="ek-shell-summary__link"
            data-testid="access-open-roles"
            history={history}
            to={{ kind: "access-roles" }}
            variant="text"
          >
            Open roles
          </DashboardLink>
        </li>
      </ul>
    </section>
  );
}

export function RolesAccessPage(props: { readonly back: PageHeaderBack }): ReactElement {
  const flags = useAccessFlags();
  const { config, history, settings, viewerId } = useAccessEnvironment();
  const review = opensPermissionReview(settings);
  const panels = flags.findAccount || flags.roles || review;
  return (
    <div className="ek-shell-access-page" data-testid="roles-access">
      <PageHeader
        back={props.back}
        description="Roles, and who can do what."
        title="Roles & Access"
      />
      {flags.findAccount ? <FindAccount /> : undefined}
      {flags.roles || review ? (
        <div className="ek-shell-overview">
          {flags.roles ? <RolesCard /> : undefined}
          {review ? (
            <OverviewReviewCard config={config} history={history} key={viewerId} />
          ) : undefined}
        </div>
      ) : undefined}
      {panels ? undefined : (
        <p className="ek-shell-access-note" data-testid="roles-access-link-only">
          To open an Account's access, use a link to it, or ask an administrator.
        </p>
      )}
      {flags.findAccount ? undefined : <BrowseAccounts />}
    </div>
  );
}
