import {
  Badge,
  Button,
  CopyField,
  Field,
  InlineNotice,
  PageHeader,
  type PageHeaderBack,
  Panel,
  SelectMenu,
  Skeleton,
  SkeletonGroup,
  TextInput,
} from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ACCOUNT_SEARCH_MAX_LENGTH,
  ACCOUNT_SEARCH_MIN_LENGTH,
  type AccessFailure,
  accountSearchText,
  type HostAccountDetails,
  type HostDirectoryAccount,
  isAbort,
  listAccountDirectory,
  loadAccountDetails,
} from "../access-protocol.js";
import {
  type AccountStatusChoice,
  accountStatusSearch,
  accountsPath,
} from "../dashboard-routes.js";
import { failureDetails, refusalText } from "./access-copy.js";
import { AccountIdField } from "./AccountIdentifier.js";
import { failureOf, useAccessEnvironment } from "./access-shared.js";
import {
  type AccountStatusChange,
  accountStatusCommands,
  OPERATOR_GUIDE_SECTION,
} from "./account-commands.js";
import { DashboardLink } from "./DashboardLink.js";
import { type RetryWait, RetryWaitMessage, useRetryWait } from "./retry-wait.js";
import { opensAccountAccess } from "./settings-catalog.js";

/**
 * Settings → Accounts (ADR 0097 design §3.2, §3.3, Stage 2 task 19c): the administrative Account
 * directory, and one Account's details.
 *
 * **Accounts, not people** (ADR 0074). Each row is a login: its display name, sign-in email,
 * verification, status, and whether it is a platform owner. Never a Person, a membership, a group,
 * or anything about its access, and the words are "Account" and "sign in".
 *
 * **The server decides who sees it.** The pages appear when the Settings response lists `accounts`,
 * and never check for an owner themselves (design §2.3): task 21 may change the directory's gate
 * with no change here. Every read is the server's own, recorded and limited (design §7.3), so nothing
 * here asks by itself: a read follows opening the page, a Search, a filter change, Show more, or a
 * deliberate Try again or Start again, once each.
 *
 * **Privacy** (design §8 P1, P2). A search text lives only in this page's memory: never in the URL,
 * history state, browser storage, a log, or telemetry, and it is forgotten when the page closes. Only
 * the status filter is in the URL (`?status=`). Nothing read is kept after the page closes, and the
 * browser tab's title stays generic.
 *
 * **Account status stays on the host** (ADR 0088 §3, design §8 P19). An Account's details explain
 * what deactivating or reactivating would do, and give the host operator's command to copy. No
 * control here changes a status, and no request does.
 */

const LIMITED = "ACCOUNT_DIRECTORY_RATE_LIMITED";
const NOT_RECORDED = "ACCOUNT_DIRECTORY_NOT_RECORDED";
const READ_FAILED = "ACCOUNT_DIRECTORY_FAILED";

/** A rate limit's lead sentence, the same on both pages: they share one limit (design §7.3). */
const LIMITED_LEAD = "You've viewed a lot of Accounts in a short time.";

/** The name an Account goes by on these pages: its display name, or its sign-in email when that is
 * blank (a display name is stored as given, and may be). */
function accountTitle(account: HostDirectoryAccount): string {
  return account.displayName.trim() === "" ? account.email : account.displayName;
}

function StatusBadge(props: { readonly status: "active" | "deactivated" }): ReactElement {
  return props.status === "active" ? (
    <Badge tone="success">Active</Badge>
  ) : (
    <Badge tone="neutral">Deactivated</Badge>
  );
}

/** What a failure says, and the tone of the notice its area shows it in (see {@link StatusArea}). */
interface Notice {
  readonly tone: "danger" | "warning";
  readonly content: ReactElement;
}

/**
 * Where a page's failures appear: each announced once, and never from inside another live region
 * (#272). The area itself is not a live region.
 *
 * - **A warning** is written into a `role="status"` notice that is always there, visually hidden
 *   while it is empty. Its words are then a change inside a live region that already exists, which
 *   screen readers announce. A status region added together with its words is not announced by all
 *   of them.
 * - **A danger** is a `role="alert"` notice, which screen readers announce as it appears.
 * - Nothing inside either notice is a live region of its own. A rate limit counts down in an
 *   `aria-live="off"` span, so the status is not announced again until the wait ends.
 */
function StatusArea(props: {
  readonly notice: Notice | undefined;
  readonly testId: string;
  /** Lets the page move focus to the area (the directory, after a later page's denial). */
  readonly areaRef?: RefObject<HTMLDivElement | null>;
  /** While set, the area is a group named by this element, so focus on it says what happened. */
  readonly labelledBy?: string;
}): ReactElement {
  const { notice } = props;
  return (
    <div
      className={
        notice === undefined
          ? "ek-shell-access-stack ek-shell-accounts-live ek-shell-accounts-live--idle"
          : "ek-shell-access-stack ek-shell-accounts-live"
      }
      data-testid={props.testId}
      ref={props.areaRef}
      {...(props.areaRef === undefined ? {} : { tabIndex: -1 })}
      {...(props.labelledBy === undefined
        ? {}
        : { "aria-labelledby": props.labelledBy, role: "group" })}
    >
      <InlineNotice
        tone="warning"
        {...(notice?.tone === "warning" ? {} : { className: "ek-shell-visually-hidden" })}
      >
        {notice?.tone === "warning" ? notice.content : undefined}
      </InlineNotice>
      {notice?.tone === "danger" ? (
        <InlineNotice tone="danger">{notice.content}</InlineNotice>
      ) : undefined}
    </div>
  );
}

/**
 * A directory read's refusal or failure, in plain words (design §3.2), with Details (the code and
 * the request id, design §8 P13), for its page's {@link StatusArea}.
 */
function readFailureNotice(props: {
  readonly failure: AccessFailure;
  readonly wait: RetryWait;
  /** "the Accounts" or "this Account", for the not-recorded and failed messages. */
  readonly what: "directory" | "account";
  readonly onRetry?: () => void;
  readonly retryLabel?: string;
  readonly testId: string;
  /** The `id` of the denial's sentence, so the area holding it can be named by it. */
  readonly deniedId?: string;
}): Notice {
  const { failure, wait } = props;
  const retry =
    props.onRetry === undefined ? undefined : (
      <Button
        data-testid={`${props.testId}-retry`}
        disabled={wait.blocked}
        onClick={props.onRetry}
        size="sm"
        type="button"
        variant="secondary"
      >
        {props.retryLabel ?? "Try again"}
      </Button>
    );
  const known = (
    message: ReactNode,
    tone: "danger" | "warning",
    action: ReactNode,
    hint?: string,
  ): Notice => ({
    content: (
      <>
        <div className="ek-shell-access-stack" data-testid={props.testId}>
          {message}
        </div>
        {action === undefined ? undefined : (
          <div className="ek-shell-accounts-action">{action}</div>
        )}
        <FailureDetails
          failure={failure}
          {...(hint === undefined ? {} : { hint })}
          testId={`${props.testId}-details`}
        />
      </>
    ),
    tone,
  });
  switch (failure.code) {
    case LIMITED:
      return known(
        <RetryWaitMessage
          lead={LIMITED_LEAD}
          resume="You can continue"
          testId={`${props.testId}-limited`}
          wait={wait.state}
        />,
        "warning",
        retry,
      );
    case NOT_RECORDED:
      return known(
        <p className="ek-shell-access-note" data-testid={`${props.testId}-not-recorded`}>
          {props.what === "directory"
            ? "Accounts can't be shown because this view couldn't be recorded."
            : "This Account can't be shown because this view couldn't be recorded."}{" "}
          Try again later.
        </p>,
        "danger",
        retry,
        "If this continues, ask your host operator to check the security audit.",
      );
    case READ_FAILED:
      return known(
        <p className="ek-shell-access-note" data-testid={`${props.testId}-read-failed`}>
          {props.what === "directory" ? "Couldn't load Accounts." : "Couldn't load this Account."}{" "}
          Try again.
        </p>,
        "danger",
        retry,
      );
    case "AUTHORIZATION_DENIED":
      // A stale link, or a gate that changed since Settings was read (design §3.2).
      return known(
        <p
          className="ek-shell-access-note"
          data-testid={`${props.testId}-not-permitted`}
          id={props.deniedId}
        >
          You can't open the Accounts directory.
        </p>,
        "danger",
        undefined,
      );
    default:
      // The generic wording, in the same kind of notice as every other failure, with no live region
      // of its own inside it (#272). A denial is handled above, so no permission is named here.
      return known(
        <p className="ek-shell-access-note" data-testid={`${props.testId}-other`}>
          {refusalText(failure)}
        </p>,
        "danger",
        retry,
      );
  }
}

/** A failure's technical details (design §8 P13): its code and request id, nothing else. */
function FailureDetails(props: {
  readonly failure: AccessFailure;
  /** What to do if it keeps happening, for the few failures someone else must look into. */
  readonly hint?: string;
  readonly testId: string;
}): ReactElement {
  return (
    <details className="ek-shell-access-details" data-testid={props.testId}>
      <summary>Details</summary>
      {props.hint === undefined ? undefined : <p className="ek-shell-access-note">{props.hint}</p>}
      <pre className="ek-shell-access-details__text">{failureDetails(props.failure)}</pre>
    </details>
  );
}

function RowsLoading(props: { readonly label: string }): ReactElement {
  return (
    <SkeletonGroup label={props.label}>
      {[0, 1, 2, 3, 4].map((row) => (
        <Skeleton height="4rem" key={row} shape="block" />
      ))}
    </SkeletonGroup>
  );
}

// ----- The directory (design §3.2) ---------------------------------------------------------------

/** What one first page was asked for: the submitted search (never the draft) and the status. Show
 * more and Start again send exactly this, never the field's current text or a newer URL. */
interface DirectorySearch {
  readonly text: string | undefined;
  readonly status: AccountStatusChoice | undefined;
}

type MoreState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly failure: AccessFailure }
  /** The server no longer accepts the cursor: the directory changed since the first page. */
  | { readonly kind: "invalidated"; readonly failure: AccessFailure };

type DirectoryState =
  | { readonly kind: "loading"; readonly search: DirectorySearch }
  | { readonly kind: "failed"; readonly search: DirectorySearch; readonly failure: AccessFailure }
  | {
      readonly kind: "ready";
      readonly search: DirectorySearch;
      readonly rows: readonly HostDirectoryAccount[];
      readonly nextCursor: string | null;
      readonly more: MoreState;
    };

const MORE_IDLE: MoreState = Object.freeze({ kind: "idle" });

/** A submitted search: its text, and a count so the same text submitted again asks again. */
interface Submission {
  readonly text: string | undefined;
  readonly count: number;
}

const STATUS_OPTIONS = Object.freeze([
  { label: "All", value: "all" },
  { label: "Active", value: "active" },
  { label: "Deactivated", value: "deactivated" },
] as const);

type StatusOption = (typeof STATUS_OPTIONS)[number]["value"];

const STATUS_LABEL: Readonly<Record<AccountStatusChoice, string>> = Object.freeze({
  active: "Active",
  deactivated: "Deactivated",
});

function showingText(count: number): string {
  return count === 1 ? "Showing 1 Account" : `Showing ${count} Accounts`;
}

/**
 * `/settings/accounts`. `status` is the URL's `?status=`, already read safely (anything but
 * `active` or `deactivated` is no filter); the caller keys this page by the viewer, so another
 * Account signing in never sees this one's results or search.
 */
export function AccountsPage(props: {
  readonly back: PageHeaderBack;
  readonly status: AccountStatusChoice | undefined;
}): ReactElement {
  const { status } = props;
  const environment = useAccessEnvironment();
  const { config, history } = environment;
  const wait = useRetryWait(environment.monotonic);
  const startWait = wait.start;

  // The field's text, and the search last submitted: only the second is ever sent (design §3.2).
  const [draft, setDraft] = useState("");
  const [submission, setSubmission] = useState<Submission>({ count: 0, text: undefined });
  const [hint, setHint] = useState<string | undefined>(undefined);
  const [directory, setDirectory] = useState<DirectoryState>({
    kind: "loading",
    search: { status, text: undefined },
  });
  const [announcement, setAnnouncement] = useState("");
  const [focusRow, setFocusRow] = useState<number | undefined>(undefined);
  const listRef = useRef<HTMLUListElement | null>(null);
  const statusAreaRef = useRef<HTMLDivElement | null>(null);
  // Set when a later page's denial withdrew the list, so focus moves from the vanished Show more to
  // the explanation instead of falling to the document.
  const [focusFailure, setFocusFailure] = useState(false);
  const deniedId = useId();

  // One request at a time: a newer one cancels the older, and only the latest may change the page,
  // so a late answer for an older search, filter, or page is never shown or appended.
  const latest = useRef<{ generation: number; controller: AbortController | undefined }>({
    controller: undefined,
    generation: 0,
  });
  const begin = (): { readonly signal: AbortSignal; readonly current: () => boolean } => {
    latest.current.controller?.abort();
    const controller = new AbortController();
    latest.current.generation += 1;
    const generation = latest.current.generation;
    latest.current.controller = controller;
    return {
      current: () => latest.current.generation === generation && !controller.signal.aborted,
      signal: controller.signal,
    };
  };
  const beginRef = useRef(begin);
  beginRef.current = begin;
  useEffect(() => () => latest.current.controller?.abort(), []);

  // The first page: whenever the URL's status or the submitted search changes, and only then. The
  // page opening is the first such change; it alone is not announced.
  const opened = useRef(false);
  useEffect(() => {
    const search: DirectorySearch = { status, text: submission.text };
    const announce = opened.current;
    opened.current = true;
    const request = beginRef.current();
    setFocusRow(undefined);
    setDirectory({ kind: "loading", search });
    setAnnouncement("");
    listAccountDirectory(config, {
      ...(search.text === undefined ? {} : { query: search.text }),
      ...(search.status === undefined ? {} : { status: search.status }),
      signal: request.signal,
    }).then(
      (page) => {
        if (!request.current()) return;
        setDirectory({
          kind: "ready",
          more: MORE_IDLE,
          nextCursor: page.nextCursor,
          rows: page.items,
          search,
        });
        if (announce) {
          setAnnouncement(
            page.items.length === 0 ? "No Accounts to show" : showingText(page.items.length),
          );
        }
      },
      (error: unknown) => {
        if (!request.current() || isAbort(error)) return;
        const failure = failureOf(error);
        if (failure.code === LIMITED) startWait(failure.retryAfterSeconds);
        setDirectory({ failure, kind: "failed", search });
      },
    );
  }, [config, startWait, status, submission]);

  useEffect(() => {
    if (focusFailure && directory.kind === "failed") {
      statusAreaRef.current?.focus();
      setFocusFailure(false);
    }
  }, [directory, focusFailure]);

  // After Show more, focus moves to the first row it added (design §3.2).
  useEffect(() => {
    if (focusRow === undefined || directory.kind !== "ready" || directory.more.kind !== "idle") {
      return;
    }
    const links = listRef.current?.querySelectorAll<HTMLElement>("[data-account-row-link]");
    links?.[Math.min(focusRow, links.length - 1)]?.focus();
    setFocusRow(undefined);
  }, [directory, focusRow]);

  const showMore = () => {
    if (
      directory.kind !== "ready" ||
      directory.nextCursor === null ||
      directory.more.kind === "loading" ||
      wait.blocked
    ) {
      return;
    }
    const { search, nextCursor, rows: before } = directory;
    const request = begin();
    setDirectory({ ...directory, more: { kind: "loading" } });
    setAnnouncement("");
    listAccountDirectory(config, {
      cursor: nextCursor,
      ...(search.text === undefined ? {} : { query: search.text }),
      ...(search.status === undefined ? {} : { status: search.status }),
      signal: request.signal,
    }).then(
      (page) => {
        // Only the latest request may answer, so nothing else changed the list meanwhile.
        if (!request.current()) return;
        const seen = new Set(before.map((row) => row.id));
        const added = page.items.filter((row) => !seen.has(row.id));
        const rows = [...before, ...added];
        setDirectory({ kind: "ready", more: MORE_IDLE, nextCursor: page.nextCursor, rows, search });
        setAnnouncement(showingText(rows.length));
        setFocusRow(added.length > 0 ? before.length : before.length - 1);
      },
      (error: unknown) => {
        if (!request.current() || isAbort(error)) return;
        const failure = failureOf(error);
        if (failure.code === LIMITED) startWait(failure.retryAfterSeconds);
        // An explicit authorization denial withdraws what was shown: the rows are discarded, never
        // left beside "You can't open the Accounts directory". Any other failure keeps the rows the
        // viewer was already authorized to see, with its own state.
        if (failure.code === "AUTHORIZATION_DENIED") {
          setDirectory({ failure, kind: "failed", search });
          setFocusFailure(true);
          return;
        }
        // The same search and status were accepted for the first page, so a 400 now can only be the
        // cursor: the directory changed. Never shown as an empty last page.
        const more: MoreState =
          failure.status === 400 && failure.code === "INVALID_REQUEST"
            ? { failure, kind: "invalidated" }
            : { failure, kind: "failed" };
        setDirectory({ kind: "ready", more, nextCursor, rows: before, search });
      },
    );
  };

  /** Asks for the first page again, for the same search and status: Try again, and Start again
   * after the directory changed. Never by itself. */
  const again = () => {
    if (wait.blocked) return;
    setSubmission((previous) => ({ count: previous.count + 1, text: previous.text }));
  };

  const search = (event: FormEvent) => {
    event.preventDefault();
    if (wait.blocked) return;
    const typed = draft.trim();
    if (typed === "") {
      setHint(undefined);
      // Searching for nothing shows every Account again, if a search was in force.
      if (submission.text !== undefined) {
        setSubmission((previous) => ({ count: previous.count + 1, text: undefined }));
      }
      return;
    }
    const text = accountSearchText(draft);
    if (text === undefined) {
      // Too short or too long for the API: never sent, so never recorded or counted.
      setHint(
        typed.length < ACCOUNT_SEARCH_MIN_LENGTH
          ? `Enter at least ${ACCOUNT_SEARCH_MIN_LENGTH} characters to search.`
          : `Enter at most ${ACCOUNT_SEARCH_MAX_LENGTH} characters to search.`,
      );
      return;
    }
    setHint(undefined);
    // A second press while the same search is still loading asks nothing more.
    if (directory.kind === "loading" && directory.search.text === text) return;
    setSubmission((previous) => ({ count: previous.count + 1, text }));
  };

  const clearSearch = () => {
    if (wait.blocked) return;
    setDraft("");
    setHint(undefined);
    setSubmission((previous) => ({ count: previous.count + 1, text: undefined }));
  };

  const chooseStatus = (value: AccountStatusChoice | undefined) => {
    if (wait.blocked || value === status) return;
    // The filter is the one thing kept in the URL; changing it starts from the first page.
    history.replace(accountsPath(value));
  };

  const shown = directory.search;
  const denied = directory.kind === "failed" && directory.failure.code === "AUTHORIZATION_DENIED";
  return (
    <div className="ek-shell-access-page" data-testid="accounts-page">
      <PageHeader
        back={props.back}
        description="Everyone who can sign in, and whether they can."
        title="Accounts"
      />
      <div className="ek-shell-accounts-toolbar">
        <form className="ek-shell-access-find" data-testid="accounts-search" onSubmit={search}>
          <Field label="Search Accounts" {...(hint === undefined ? {} : { error: hint })}>
            {(control) => (
              <TextInput
                {...control}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                data-testid="accounts-search-text"
                name="accounts-search"
                onChange={(event) => {
                  // Typing asks nothing (design §3.2): only Search, or Enter, does.
                  setDraft(event.target.value);
                  setHint(undefined);
                }}
                placeholder="Name or sign-in email"
                spellCheck={false}
                type="search"
                value={draft}
              />
            )}
          </Field>
          <Button
            data-testid="accounts-search-submit"
            disabled={wait.blocked}
            type="submit"
            variant="primary"
          >
            Search
          </Button>
        </form>
        <Field label="Status">
          {(control) => (
            <SelectMenu<StatusOption>
              {...control}
              data-testid="accounts-status"
              disabled={wait.blocked}
              onChange={(value) => chooseStatus(value === "all" ? undefined : value)}
              options={STATUS_OPTIONS}
              value={status ?? "all"}
            />
          )}
        </Field>
      </div>
      {status !== undefined || shown.text !== undefined ? (
        <div className="ek-shell-accounts-filters" data-testid="accounts-filters">
          {shown.text === undefined ? undefined : (
            <span className="ek-shell-accounts-chip" data-testid="accounts-search-chip">
              <span>
                Matching “<bdi>{shown.text}</bdi>”
              </span>
              <Button
                aria-label="Clear the search"
                data-testid="accounts-search-clear"
                disabled={wait.blocked}
                onClick={clearSearch}
                size="sm"
                type="button"
                variant="quiet"
              >
                ×
              </Button>
            </span>
          )}
          {status === undefined ? undefined : (
            <span className="ek-shell-accounts-chip" data-testid="accounts-status-chip">
              <span>{STATUS_LABEL[status]}</span>
              <Button
                aria-label={`Remove the ${STATUS_LABEL[status]} filter`}
                data-testid="accounts-status-remove"
                disabled={wait.blocked}
                onClick={() => chooseStatus(undefined)}
                size="sm"
                type="button"
                variant="quiet"
              >
                ×
              </Button>
            </span>
          )}
          {status === undefined ? undefined : (
            <Button
              data-testid="accounts-filters-clear"
              disabled={wait.blocked}
              onClick={() => chooseStatus(undefined)}
              size="sm"
              type="button"
              variant="quiet"
            >
              Clear
            </Button>
          )}
        </div>
      ) : undefined}
      {/* Where focus goes when a later page's denial withdraws the list, named by the denial. */}
      <StatusArea
        areaRef={statusAreaRef}
        {...(denied ? { labelledBy: deniedId } : {})}
        notice={
          directory.kind === "failed"
            ? readFailureNotice({
                deniedId,
                failure: directory.failure,
                onRetry: again,
                testId: "accounts-failure",
                wait,
                what: "directory",
              })
            : undefined
        }
        testId="accounts-status-area"
      />
      {directory.kind === "loading" ? (
        <RowsLoading label="Loading Accounts" />
      ) : directory.kind === "ready" ? (
        directory.rows.length === 0 ? (
          <div className="ek-shell-access-empty" data-testid="accounts-empty">
            {directory.search.text !== undefined ? (
              <p data-testid="accounts-no-match">
                No Account matches “<bdi>{directory.search.text}</bdi>”.
              </p>
            ) : directory.search.status !== undefined ? (
              <p data-testid="accounts-none-with-status">No {directory.search.status} Accounts.</p>
            ) : (
              <p data-testid="accounts-none">No Accounts to show.</p>
            )}
          </div>
        ) : (
          <ul className="ek-shell-access-cards" data-testid="accounts-list" ref={listRef}>
            {directory.rows.map((account) => (
              <AccountRow account={account} key={account.id} status={directory.search.status} />
            ))}
          </ul>
        )
      ) : undefined}
      {directory.kind === "ready" ? (
        <StatusArea
          notice={
            directory.more.kind === "invalidated"
              ? {
                  content: (
                    <>
                      <p className="ek-shell-access-note" data-testid="accounts-invalidated">
                        This list changed after it was opened.
                      </p>
                      <div className="ek-shell-accounts-action">
                        <Button
                          data-testid="accounts-restart"
                          disabled={wait.blocked}
                          onClick={again}
                          size="sm"
                          type="button"
                          variant="secondary"
                        >
                          Start again
                        </Button>
                      </div>
                      <FailureDetails
                        failure={directory.more.failure}
                        testId="accounts-invalidated-details"
                      />
                    </>
                  ),
                  tone: "warning",
                }
              : directory.more.kind === "failed"
                ? readFailureNotice({
                    failure: directory.more.failure,
                    onRetry: showMore,
                    testId: "accounts-more-failure",
                    wait,
                    what: "directory",
                  })
                : undefined
          }
          testId="accounts-more-area"
        />
      ) : undefined}
      {directory.kind === "ready" &&
      directory.nextCursor !== null &&
      directory.more.kind !== "invalidated" &&
      directory.more.kind !== "failed" ? (
        <div>
          <Button
            data-testid="accounts-more"
            disabled={directory.more.kind === "loading" || wait.blocked}
            onClick={showMore}
            type="button"
            variant="secondary"
          >
            {directory.more.kind === "loading" ? "Loading…" : "Show more"}
          </Button>
        </div>
      ) : undefined}
      <p aria-live="polite" className="ek-shell-visually-hidden" data-testid="accounts-count">
        {announcement}
      </p>
      <p className="ek-shell-access-note">Viewing Accounts is recorded and limited.</p>
    </div>
  );
}

/** One row. Its link carries the status filter (never the search) to the details, so their Back
 * returns to the same filtered list. */
function AccountRow(props: {
  readonly account: HostDirectoryAccount;
  readonly status: AccountStatusChoice | undefined;
}): ReactElement {
  const { history } = useAccessEnvironment();
  const { account } = props;
  const named = account.displayName.trim() !== "";
  const facts = [
    account.platformOwner ? "Platform owner" : undefined,
    account.emailVerified ? undefined : "Email not verified",
  ].filter((fact) => fact !== undefined);
  return (
    <li className="ek-shell-access-card" data-testid="account-row">
      <div className="ek-shell-access-card__copy">
        <span className="ek-shell-access-card__title">
          <DashboardLink
            className="ek-shell-access-card__link"
            data-testid="account-row-link"
            dataAttributes={{ "data-account-row-link": "" }}
            history={history}
            search={accountStatusSearch(props.status)}
            to={{ accountId: account.id, kind: "account-details" }}
            variant="text"
          >
            <bdi>{accountTitle(account)}</bdi>
          </DashboardLink>
        </span>
        <span className="ek-shell-access-card__detail" data-testid="account-row-detail">
          {named ? <bdi>{account.email}</bdi> : "No display name"}
          {facts.map((fact) => ` · ${fact}`).join("")}
        </span>
      </div>
      <StatusBadge status={account.status} />
    </li>
  );
}

// ----- One Account (design §3.3) -----------------------------------------------------------------

type DetailsState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly account: HostAccountDetails }
  | { readonly kind: "failed"; readonly failure: AccessFailure };

/**
 * `/settings/accounts/<accountId>`. The caller keys it by the viewer and the Account, so nothing
 * from another Account, or another viewer, is ever shown here, even for a moment.
 */
export function AccountDetailsPage(props: {
  readonly accountId: string;
  readonly back: PageHeaderBack;
}): ReactElement {
  const { accountId } = props;
  const environment = useAccessEnvironment();
  const { config } = environment;
  const wait = useRetryWait(environment.monotonic);
  const startWait = wait.start;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DetailsState>({ kind: "loading" });

  // Read on opening, and on a deliberate Try again or Reload. A status change made on the host
  // shows after a reload; the page never polls (design §3.3).
  useEffect(() => {
    void attempt;
    const controller = new AbortController();
    setState({ kind: "loading" });
    loadAccountDetails(config, accountId, controller.signal).then(
      (account) => {
        if (!controller.signal.aborted && account.id === accountId) {
          setState({ account, kind: "ready" });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error)) return;
        const failure = failureOf(error);
        if (failure.code === LIMITED) startWait(failure.retryAfterSeconds);
        setState({ failure, kind: "failed" });
      },
    );
    return () => controller.abort();
  }, [accountId, attempt, config, startWait]);

  const reload = () => {
    if (!wait.blocked) setAttempt((current) => current + 1);
  };
  const account = state.kind === "ready" ? state.account : undefined;
  const canOpenAccess = opensAccountAccess(environment.settings);

  return (
    <div className="ek-shell-access-page" data-testid="account-details">
      <PageHeader
        back={props.back}
        {...(account === undefined
          ? {}
          : {
              actions: (
                <Button
                  data-testid="account-details-reload"
                  disabled={wait.blocked}
                  onClick={reload}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  Reload
                </Button>
              ),
            })}
        {...(account === undefined
          ? {}
          : {
              description:
                account.displayName.trim() === "" ? (
                  <span data-testid="account-details-email">No display name</span>
                ) : (
                  <bdi data-testid="account-details-email">{account.email}</bdi>
                ),
            })}
        title={
          account === undefined ? (
            "Account"
          ) : (
            <span className="ek-shell-access-heading">
              <bdi data-testid="account-details-name">{accountTitle(account)}</bdi>
              <StatusBadge status={account.status} />
            </span>
          )
        }
      />
      <StatusArea
        notice={
          state.kind !== "failed"
            ? undefined
            : state.failure.code === "ACCOUNT_NOT_FOUND"
              ? {
                  content: (
                    <>
                      <p className="ek-shell-access-note" data-testid="account-details-missing">
                        There's no Account with this ID.
                      </p>
                      <FailureDetails
                        failure={state.failure}
                        testId="account-details-missing-details"
                      />
                    </>
                  ),
                  tone: "warning",
                }
              : readFailureNotice({
                  failure: state.failure,
                  onRetry: reload,
                  testId: "account-details-failure",
                  wait,
                  what: "account",
                })
        }
        testId="account-details-status-area"
      />
      {state.kind === "loading" ? (
        <SkeletonGroup label="Loading this Account">
          <Skeleton height="10rem" shape="block" />
          <Skeleton height="6rem" shape="block" />
        </SkeletonGroup>
      ) : account !== undefined ? (
        <>
          <AboutAccount account={account} />
          {canOpenAccess ? <AccessPanel account={account} /> : undefined}
          <StatusPanel account={account} canOpenAccess={canOpenAccess} />
        </>
      ) : undefined}
    </div>
  );
}

function AboutAccount(props: { readonly account: HostAccountDetails }): ReactElement {
  const { locale, timeZone } = useAccessEnvironment();
  const { account } = props;
  const created = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone }).format(
    account.createdAt,
  );
  // The heading already names the Account, its email, and its status: these are the rest.
  return (
    <Panel title="About this Account">
      <dl className="ek-shell-account-facts" data-testid="account-facts">
        <div>
          <dt>Sign-in email</dt>
          <dd data-testid="account-fact-email">
            {account.emailVerified ? "Verified" : "Not verified"}
          </dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd data-testid="account-fact-created">{created}</dd>
        </div>
        <div>
          <dt>Platform owner</dt>
          <dd data-testid="account-fact-owner">{account.platformOwner ? "Yes" : "No"}</dd>
        </div>
      </dl>
      <AccountIdField data-testid="account-fact-id" label="Account ID" value={account.id} />
    </Panel>
  );
}

/** The one link to this Account's access under Roles & Access, carrying these details as the place
 * to come back to (ADR 0063). It opens the access page only: nothing is inspected until its own
 * button is pressed there (design §8 P5), and nothing read here is handed to it. */
function AccessPanel(props: { readonly account: HostAccountDetails }): ReactElement {
  const { history } = useAccessEnvironment();
  const { account } = props;
  return (
    <div data-testid="account-access-panel">
      <Panel
        actions={
          <DashboardLink
            data-testid="account-open-access"
            history={history}
            returnTo={{ accountId: account.id, kind: "account-details" }}
            to={{ accountId: account.id, kind: "access-account" }}
            variant="action"
          >
            Open in Roles & Access
          </DashboardLink>
        }
        description="Roles and access given to this Account."
        title="Access"
      />
    </div>
  );
}

/**
 * What changing this Account's status would do, and who does it (ADR 0088 §3, ADR 0097 §5),
 * concise by default (design §3.3): one sentence on the change, that a host operator does it, and
 * any warning that applies now, such as the last active platform owner's. Every consequence, and the
 * command, are in the instructions, opened on demand. Nothing here changes a status.
 */
function StatusPanel(props: {
  readonly account: HostAccountDetails;
  readonly canOpenAccess: boolean;
}): ReactElement {
  const { account } = props;
  const active = account.status === "active";
  const change: AccountStatusChange = active ? "deactivate" : "reactivate";
  return (
    <Panel title="Status">
      <div className="ek-shell-accounts-status" data-testid="account-status-panel">
        <p data-testid="account-status-summary">
          {active
            ? "Deactivating this Account signs them out and prevents sign-in. Their existing access is preserved."
            : "This Account cannot sign in. Reactivating it restores sign-in and any access that is still valid."}
        </p>
        {active && account.onlyActivePlatformOwner ? (
          <InlineNotice tone="warning">
            <span data-testid="account-last-owner">
              This is the only active platform owner. It can't be deactivated until another platform
              owner is active.
            </span>
          </InlineNotice>
        ) : undefined}
        <p className="ek-shell-access-note" data-testid="account-status-operator">
          {active
            ? "Only your host operator can deactivate an Account."
            : "Only your host operator can reactivate an Account."}
        </p>
        <details
          className="ek-shell-access-details ek-shell-accounts-instructions"
          data-testid="account-status-instructions"
        >
          <summary>{active ? "Deactivation instructions" : "Reactivation instructions"}</summary>
          <div className="ek-shell-accounts-instructions__body">
            {active ? (
              <ul className="ek-shell-accounts-status__list" data-testid="account-status-effects">
                <li>Every session ends at once, and sign-in is refused.</li>
                <li>
                  Roles and access are kept on record but give nothing: the Account can do only what
                  everyone can.
                </li>
                <li>Modules are told the Account was deactivated.</li>
                <li>Nothing is deleted.</li>
                <li>The only active platform owner can't be deactivated.</li>
              </ul>
            ) : (
              <ul className="ek-shell-accounts-status__list" data-testid="account-status-effects">
                <li>They sign in again, with a new session.</li>
                <li>
                  Access that is still valid works again, including anything given while the Account
                  was deactivated.
                </li>
                <li>
                  Access that has ended or doesn't count stays off: expired or removed access,
                  archived roles, and permissions that are turned off or waiting for review.
                </li>
                <li>Modules are told the Account was reactivated.</li>
              </ul>
            )}
            {!active && props.canOpenAccess ? (
              <p className="ek-shell-access-note" data-testid="account-review-first">
                Consider reviewing their access first.
              </p>
            ) : undefined}
            <HostCommand account={account} change={change} />
          </div>
        </details>
      </div>
    </Panel>
  );
}

/** The host operator's command (design §3.17): the reference deployment's form, the source
 * checkout's under a disclosure, and the operator guide's section. Copy is the only control. */
function HostCommand(props: {
  readonly account: HostAccountDetails;
  readonly change: AccountStatusChange;
}): ReactElement {
  const { account, change } = props;
  const commands = accountStatusCommands(account.id, change);
  return (
    <div className="ek-shell-accounts-command" data-testid="account-host-command">
      {commands === undefined ? (
        // No command, and no quoted or escaped form of one (design §3.17).
        <p data-testid="account-command-unavailable">
          This Account's ID can't be used safely in a command. Ask your host operator to find this
          Account by its sign-in email.
        </p>
      ) : (
        <>
          <p>Ask your host operator to run:</p>
          <CopyField
            copyLabel="Copy command"
            data-testid="account-command"
            key={commands.deployment}
            label={change === "deactivate" ? "Deactivation command" : "Reactivation command"}
            value={commands.deployment}
          />
          <details className="ek-shell-access-details" data-testid="account-command-source">
            <summary>From a source checkout</summary>
            <CopyField
              copyLabel="Copy command"
              data-testid="account-command-pnpm"
              key={commands.sourceCheckout}
              label="Command in a source checkout"
              value={commands.sourceCheckout}
            />
          </details>
        </>
      )}
      <p className="ek-shell-access-note" data-testid="account-command-guide">
        Operator guide: “{OPERATOR_GUIDE_SECTION}”.
      </p>
    </div>
  );
}
