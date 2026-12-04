import {
  Badge,
  Button,
  Dialog,
  Field,
  InlineNotice,
  PageHeader,
  type PageHeaderBack,
  SelectMenu,
  Skeleton,
  SkeletonGroup,
  Tabs,
} from "@ekklesia/ui";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AccessFailure,
  explainInspectedAccess,
  GRANTS_MANAGE_PERMISSION,
  type HostCatalogPermission,
  type HostEffectiveAccess,
  type HostGrant,
  type HostPage,
  type HostPermissionAccess,
  type HostRole,
  type HostRoleAssignment,
  inspectAccess,
  isAbort,
  listGrants,
  listRoleAssignments,
  listRoles,
  loadDisplayNames,
  loadOwnAccess,
  loadPermissionCatalog,
  ROLES_ASSIGN_PERMISSION,
} from "../access-protocol.js";
import {
  ACCESS_TAB_PARAMETER,
  type AccessTab,
  accessTabFromSearch,
  dashboardPath,
  RETURN_TARGET_PARAMETER,
  returnTargetFromSearch,
} from "../dashboard-routes.js";
import { parseReturnTarget } from "../return-target.js";
import {
  type AccessClassification,
  AssignRoleDialog,
  ChangeEndDialog,
  GiveAccessDialog,
  RemoveAccessDialog,
} from "./AccessDialogs.js";
import { AccessListing, copyContext, explanationText, FilterChoice } from "./AccessListing.js";
import { AccountIdField } from "./AccountIdentifier.js";
import { ActionMenu } from "./ActionMenu.js";
import {
  GONE_OR_OUTSIDE,
  isolate,
  managedScopePhrase,
  neutralAccountLabel,
  refusalText,
} from "./access-copy.js";
import {
  FailureNotice,
  failureOf,
  ReviewLink,
  reviewTargetOf,
  useAccessEnvironment,
  useAccessFlags,
  useAction,
  useLatestRequest,
  useLoad,
} from "./access-shared.js";
import { endDateTime } from "./access-time.js";
import { type AccessFilter, managedAreas } from "./access-view.js";

/**
 * `/settings/access/accounts/<id>`: an Account's access (ADR 0097 design §3.5). Three tabs, each by
 * the Settings response's own flag: Roles (`access.assignRoles`), Direct access
 * (`access.manageGrants`), and What they can do (`access.inspect`). With one, there is no tab bar.
 *
 * **Who the Account is** (ADR 0097 §4): its display name for a viewer who holds
 * `core.accounts.display-names.read` (asked once, silently refused otherwise); else the address the
 * viewer typed in Find an Account while Roles & Access stays open; else "An Account · «first 8»", with
 * the whole identifier under Technical details. The management and inspection answers carry no
 * Account data, and nothing is added to them.
 *
 * **Its status** only when an authorized answer gave it: the lookup's, or an inspection's
 * `deactivated`. Nothing else asks, and an unknown status is never shown as active.
 */

type ListingState<T> =
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly items: readonly T[];
      readonly nextCursor: string | null;
      readonly more: boolean;
    }
  | { readonly kind: "failed"; readonly failure: AccessFailure };

/** A management listing, page by page (ADR 0095 §5): the server's covered rows and cursor, no
 * totals. "Show more" appends the next page; `reload()` starts again from the first. */
function useListing<T>(
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<HostPage<T>>,
) {
  const [state, setState] = useState<ListingState<T>>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const stateRef = useRef(state);
  stateRef.current = state;
  const more = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    void attempt;
    more.current?.abort();
    const controller = new AbortController();
    setState({ kind: "loading" });
    loadRef.current(undefined, controller.signal).then(
      (page) => {
        if (!controller.signal.aborted) {
          setState({ items: page.items, kind: "ready", more: false, nextCursor: page.nextCursor });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted && !isAbort(error)) {
          setState({ failure: failureOf(error), kind: "failed" });
        }
      },
    );
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => () => more.current?.abort(), []);
  const reload = useCallback(() => setAttempt((current) => current + 1), []);
  const loadMore = useCallback(() => {
    const current = stateRef.current;
    if (current.kind !== "ready" || current.nextCursor === null || current.more) {
      return;
    }
    const controller = new AbortController();
    more.current = controller;
    setState({ ...current, more: true });
    loadRef.current(current.nextCursor, controller.signal).then(
      (page) => {
        if (!controller.signal.aborted) {
          setState((latest) =>
            latest.kind === "ready"
              ? {
                  items: [...latest.items, ...page.items],
                  kind: "ready",
                  more: false,
                  nextCursor: page.nextCursor,
                }
              : latest,
          );
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted && !isAbort(error)) {
          setState({ failure: failureOf(error), kind: "failed" });
        }
      },
    );
  }, []);
  return { loadMore, reload, state };
}

/** Whether a row is still in force: not revoked, and not past its end. */
function isCurrent(
  row: { readonly revokedAt: Date | null; readonly expiresAt: Date | null },
  now: Date,
): boolean {
  return (
    row.revokedAt === null && (row.expiresAt === null || row.expiresAt.getTime() > now.getTime())
  );
}

/** Whether a set of permissions yields managing access, by the catalog's own classification and its
 * `implies` (ADR 0091 §1), never a model of the shell's own. `unknown` when the permissions or the
 * catalog can't be read: a removal still asks for typing, and says it can't be checked. */
function classifyAccess(
  permissions: readonly string[] | undefined,
  catalog: ReadonlyMap<string, HostCatalogPermission> | undefined,
): AccessClassification {
  if (permissions === undefined || catalog === undefined) {
    return "unknown";
  }
  const seen = new Set<string>();
  const queue = [...permissions];
  let unknown = false;
  while (queue.length > 0) {
    const next = queue.shift() as string;
    if (seen.has(next)) continue;
    seen.add(next);
    const entry = catalog.get(next);
    if (entry === undefined) {
      // An entry the catalog doesn't know can't be classified.
      unknown = true;
      continue;
    }
    if (entry.administrative) {
      return "administrative";
    }
    queue.push(...entry.implies);
  }
  return unknown ? "unknown" : "ordinary";
}

// ----- Coverage unavailable (design §3.12) -----------------------------------------------------------

/**
 * `503 SCOPE_COVERAGE_UNAVAILABLE` in a listing (ADR 0095 §5): its own state, never an empty list,
 * and the same whoever is listed. Retrying is manual, never on a timer. After a second failure this
 * visit, it explains that it can last.
 */
function CoverageUnavailable(props: {
  readonly management: string;
  readonly failures: number;
  readonly onRetry: () => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const own = useLoad("own-areas", (signal) => loadOwnAccess(config, signal));
  // Only this listing's own management permission: assigning roles says nothing about giving access
  // directly, and the other way round.
  const areas = own.state.kind === "ready" ? managedAreas(own.state.value, [props.management]) : [];
  const operation =
    props.management === ROLES_ASSIGN_PERMISSION
      ? { gerund: "assigning a role", verb: "assign roles" }
      : { gerund: "giving access", verb: "give access directly" };
  return (
    <section className="ek-shell-access-coverage" data-testid="coverage-unavailable">
      <h3 className="ek-shell-access-coverage__title">We can't show this list right now</h3>
      <p>
        The areas you manage can't all be confirmed at the moment, so this shows nothing rather than
        an incomplete list.
      </p>
      {areas.length > 0 ? (
        <>
          <p data-testid="coverage-areas">
            You can {operation.verb} in: <bdi>{areas.join(" · ")}</bdi>
          </p>
          <p data-testid="coverage-meaning">
            That access hasn't changed, and the server still checks each change. But while these
            areas can't be confirmed, Settings may not be able to offer them, so {operation.gerund}{" "}
            here may not be possible until this is fixed.
          </p>
        </>
      ) : undefined}
      {props.failures >= 2 ? (
        <p data-testid="coverage-persistent">
          This can last until the module that organizes these areas is updated, or your access
          changes. Ask someone who manages access everywhere, or your host operator, if you need the
          list now.
        </p>
      ) : undefined}
      <div>
        <Button
          data-testid="coverage-retry"
          onClick={props.onRetry}
          size="sm"
          type="button"
          variant={props.failures >= 2 ? "quiet" : "secondary"}
        >
          Try again
        </Button>
      </div>
    </section>
  );
}

// ----- One row of roles or direct access ---------------------------------------------------------

function AccessRow(props: {
  readonly title: ReactNode;
  readonly detail: string;
  readonly actions?: ReactNode;
  readonly ended?: boolean;
  readonly testId: string;
  readonly rowRef?: (element: HTMLLIElement | null) => void;
}): ReactElement {
  return (
    <li
      className={
        props.ended ? "ek-shell-access-card ek-shell-access-card--ended" : "ek-shell-access-card"
      }
      data-testid={props.testId}
      ref={props.rowRef}
      tabIndex={-1}
    >
      <div className="ek-shell-access-card__copy">
        <span className="ek-shell-access-card__title">{props.title}</span>
        <span className="ek-shell-access-card__detail">{props.detail}</span>
      </div>
      {props.actions === undefined ? undefined : (
        <div className="ek-shell-access-card__actions">{props.actions}</div>
      )}
    </li>
  );
}

function endPhrase(
  row: { readonly expiresAt: Date | null; readonly revokedAt: Date | null },
  now: Date,
  timeZone: string,
  locale?: string,
) {
  if (row.revokedAt !== null) {
    return `Removed ${endDateTime(row.revokedAt, timeZone, locale)}`;
  }
  if (row.expiresAt === null) {
    return "No end date";
  }
  return row.expiresAt.getTime() > now.getTime()
    ? `Ends ${endDateTime(row.expiresAt, timeZone, locale)}`
    : `Ended ${endDateTime(row.expiresAt, timeZone, locale)}`;
}

type RowDialog<T> =
  | { readonly kind: "end"; readonly row: T }
  | { readonly kind: "remove"; readonly row: T }
  | undefined;

/** The list shared by both management tabs: current rows, "Ended recently" collapsed, Show more,
 * coverage, refusals, and the one message for a change by id that found nothing. */
function ManagementList<
  T extends {
    readonly id: string;
    readonly revokedAt: Date | null;
    readonly expiresAt: Date | null;
  },
>(props: {
  readonly listing: ReturnType<typeof useListing<T>>;
  readonly management: string;
  readonly noun: { readonly one: string; readonly many: string };
  readonly empty: ReactNode;
  readonly row: (
    row: T,
    ended: boolean,
    ref?: (element: HTMLLIElement | null) => void,
  ) => ReactElement;
  readonly notice?: ReactNode;
}): ReactElement {
  const { now } = useAccessEnvironment();
  const { listing } = props;
  const [failures, setFailures] = useState(0);
  const firstNew = useRef<HTMLLIElement | null>(null);
  const [focusIndex, setFocusIndex] = useState<number | undefined>(undefined);
  const state = listing.state;
  useEffect(() => {
    if (state.kind === "failed" && state.failure.code === "SCOPE_COVERAGE_UNAVAILABLE") {
      setFailures((current) => current + 1);
    }
  }, [state]);
  useEffect(() => {
    if (focusIndex !== undefined && state.kind === "ready" && !state.more) {
      firstNew.current?.focus({ preventScroll: false });
      setFocusIndex(undefined);
    }
  }, [focusIndex, state]);
  if (state.kind === "loading") {
    return (
      <SkeletonGroup label={`Loading ${props.noun.many}`}>
        <Skeleton shape="block" height="4rem" />
        <Skeleton shape="block" height="4rem" />
      </SkeletonGroup>
    );
  }
  if (state.kind === "failed") {
    return state.failure.code === "SCOPE_COVERAGE_UNAVAILABLE" ? (
      <CoverageUnavailable
        failures={failures}
        management={props.management}
        onRetry={listing.reload}
      />
    ) : (
      <FailureNotice failure={state.failure} testId="listing-failure">
        {" "}
        <Button
          data-testid="listing-retry"
          onClick={listing.reload}
          size="sm"
          type="button"
          variant="secondary"
        >
          Try again
        </Button>
      </FailureNotice>
    );
  }
  const at = now();
  const current = state.items.filter((row) => isCurrent(row, at));
  const ended = state.items.filter((row) => !isCurrent(row, at));
  return (
    <div className="ek-shell-access-list" data-testid="management-list">
      {props.notice}
      {current.length === 0 ? (
        <div data-testid="management-empty">{props.empty}</div>
      ) : (
        <ul className="ek-shell-access-cards">
          {current.map((row, index) =>
            props.row(
              row,
              false,
              focusIndex !== undefined && index === focusIndex
                ? (element) => {
                    firstNew.current = element;
                  }
                : undefined,
            ),
          )}
        </ul>
      )}
      {ended.length > 0 ? (
        <details className="ek-shell-access-ended" data-testid="management-ended">
          <summary>Ended recently ({ended.length})</summary>
          <ul className="ek-shell-access-cards">{ended.map((row) => props.row(row, true))}</ul>
        </details>
      ) : undefined}
      {state.nextCursor !== null ? (
        <div>
          <Button
            data-testid="management-more"
            disabled={state.more}
            onClick={() => {
              setFocusIndex(current.length);
              listing.loadMore();
            }}
            type="button"
            variant="secondary"
          >
            Show more
          </Button>
        </div>
      ) : undefined}
      <p aria-live="polite" className="ek-shell-visually-hidden" data-testid="management-count">
        Showing {state.items.length} {state.items.length === 1 ? props.noun.one : props.noun.many}
      </p>
    </div>
  );
}

// ----- Roles (design §3.5) -----------------------------------------------------------------------

function RolesTab(props: {
  readonly accountId: string;
  readonly accountName: string;
  readonly deactivated: boolean | undefined;
  readonly catalog: ReadonlyMap<string, HostCatalogPermission> | undefined;
  readonly onChanged: () => void;
}): ReactElement {
  const environment = useAccessEnvironment();
  const { config, locale, now, timeZone } = environment;
  const roles = useLoad("roles-all", (signal) =>
    listRoles(config, { includeArchived: true, signal }),
  );
  const listing = useListing((cursor, signal) =>
    listRoleAssignments(config, props.accountId, {
      signal,
      ...(cursor === undefined ? {} : { cursor }),
    }),
  );
  const [assigning, setAssigning] = useState(false);
  const [dialog, setDialog] = useState<RowDialog<HostRoleAssignment>>(undefined);
  const [gone, setGone] = useState(false);
  const roleOf = (id: string): HostRole | undefined =>
    roles.state.kind === "ready" ? roles.state.value.find((role) => role.id === id) : undefined;
  // A role is named by its definition; without one, the page says only what it knows.
  const nameOf = (id: string) =>
    roleOf(id)?.name ??
    (roles.state.kind === "ready"
      ? "A role that can't be found"
      : roles.state.kind === "failed"
        ? "A role whose name can't be read right now"
        : "A role");
  const changed = () => {
    setDialog(undefined);
    setAssigning(false);
    setGone(false);
    listing.reload();
    props.onChanged();
  };
  const wentAway = () => {
    setDialog(undefined);
    setGone(true);
    listing.reload();
  };
  const subject = {
    accountName: props.accountName,
    describe: (id: string) => props.catalog?.get(id)?.description,
  };
  return (
    <div className="ek-shell-access-tab" data-testid="tab-roles">
      <div className="ek-shell-access-tab__actions">
        <Button
          data-testid="assign-open"
          variant="primary"
          disabled={roles.state.kind !== "ready"}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            setAssigning(true);
          }}
          type="button"
        >
          Assign a role
        </Button>
      </div>
      <ManagementList
        empty={
          <p className="ek-shell-access-note">
            <bdi>{props.accountName}</bdi> has no roles you manage. Assign one to give them a set of
            permissions together.
          </p>
        }
        listing={listing}
        management={ROLES_ASSIGN_PERMISSION}
        noun={{ many: "roles", one: "role" }}
        notice={
          gone ? (
            <InlineNotice tone="info">
              <span data-testid="gone-or-outside">{GONE_OR_OUTSIDE}</span>
            </InlineNotice>
          ) : undefined
        }
        row={(assignment, ended, ref) => (
          <AccessRow
            actions={
              ended ? undefined : (
                <>
                  <Button
                    data-testid="assignment-change-end"
                    onClick={() => setDialog({ kind: "end", row: assignment })}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    Change end
                  </Button>
                  <ActionMenu
                    items={[
                      {
                        id: "remove",
                        label: "Remove",
                        onSelect: () => setDialog({ kind: "remove", row: assignment }),
                        testId: "assignment-remove",
                      },
                    ]}
                    label={`More actions for ${isolate(nameOf(assignment.roleId))}`}
                    testId="assignment-menu"
                  />
                </>
              )
            }
            detail={`${managedScopePhrase(assignment)} · ${endPhrase(assignment, now(), timeZone, locale)}`}
            ended={ended}
            key={assignment.id}
            testId="assignment-row"
            title={<bdi>{nameOf(assignment.roleId)}</bdi>}
            {...(ref === undefined ? {} : { rowRef: ref })}
          />
        )}
      />
      {assigning && roles.state.kind === "ready" ? (
        <AssignRoleDialog
          accountId={props.accountId}
          accountName={props.accountName}
          catalog={props.catalog}
          deactivated={props.deactivated}
          onAssigned={changed}
          onDismiss={() => setAssigning(false)}
          open
          roles={roles.state.value}
        />
      ) : undefined}
      {dialog?.kind === "end" ? (
        <ChangeEndDialog
          current={dialog.row.expiresAt}
          onChanged={changed}
          onDismiss={() => setDialog(undefined)}
          onGone={wentAway}
          open
          subject={subject}
          target={{ id: dialog.row.id, kind: "assignment" }}
          title={`Change when ${isolate(nameOf(dialog.row.roleId))} ends`}
        />
      ) : undefined}
      {dialog?.kind === "remove" ? (
        <RemoveAccessDialog
          accountName={props.accountName}
          classification={classifyAccess(roleOf(dialog.row.roleId)?.permissions, props.catalog)}
          onDismiss={() => setDialog(undefined)}
          onGone={wentAway}
          onRemoved={changed}
          open
          subject={subject}
          target={{
            assignment: dialog.row,
            kind: "assignment",
            roleKnown: roleOf(dialog.row.roleId) !== undefined,
            roleName: nameOf(dialog.row.roleId),
          }}
        />
      ) : undefined}
    </div>
  );
}

// ----- Direct access (design §3.5) ------------------------------------------------------------------

function DirectTab(props: {
  readonly accountId: string;
  readonly accountName: string;
  readonly deactivated: boolean | undefined;
  readonly catalog: ReadonlyMap<string, HostCatalogPermission> | undefined;
  readonly catalogFailure: AccessFailure | undefined;
  readonly onChanged: () => void;
}): ReactElement {
  const environment = useAccessEnvironment();
  const { config, locale, now, timeZone } = environment;
  const listing = useListing((cursor, signal) =>
    listGrants(config, props.accountId, { signal, ...(cursor === undefined ? {} : { cursor }) }),
  );
  const [giving, setGiving] = useState(false);
  const [dialog, setDialog] = useState<RowDialog<HostGrant>>(undefined);
  const [gone, setGone] = useState(false);
  // Without the catalog, a permission is named by its identifier: whether it is installed is unknown.
  const describe = (id: string) =>
    props.catalog?.get(id)?.description ??
    (props.catalog === undefined ? id : "A permission that isn't installed now");
  const moduleOf = (id: string) => {
    const entry = props.catalog?.get(id);
    return entry === undefined
      ? undefined
      : entry.module === null
        ? "Platform"
        : (entry.module.name ?? environment.moduleName(entry.module.id) ?? entry.module.id);
  };
  const changed = () => {
    setDialog(undefined);
    setGiving(false);
    setGone(false);
    listing.reload();
    props.onChanged();
  };
  const wentAway = () => {
    setDialog(undefined);
    setGone(true);
    listing.reload();
  };
  const subject = {
    accountName: props.accountName,
    describe: (id: string) => props.catalog?.get(id)?.description,
  };
  return (
    <div className="ek-shell-access-tab" data-testid="tab-direct">
      <p className="ek-shell-access-note">
        Access given directly, on top of roles. This is normal.
      </p>
      <div className="ek-shell-access-tab__actions">
        <Button
          data-testid="give-open"
          variant="primary"
          disabled={props.catalog === undefined}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            setGiving(true);
          }}
          type="button"
        >
          Give access directly
        </Button>
      </div>
      {props.catalogFailure === undefined ? undefined : (
        <FailureNotice failure={props.catalogFailure} testId="catalog-failure" tone="warning" />
      )}
      <ManagementList
        empty={
          <p className="ek-shell-access-note">
            <bdi>{props.accountName}</bdi> has no direct access you manage.
          </p>
        }
        listing={listing}
        management={GRANTS_MANAGE_PERMISSION}
        noun={{ many: "permissions", one: "permission" }}
        notice={
          gone ? (
            <InlineNotice tone="info">
              <span data-testid="gone-or-outside">{GONE_OR_OUTSIDE}</span>
            </InlineNotice>
          ) : undefined
        }
        row={(grant, ended, ref) => {
          const module = moduleOf(grant.permission);
          return (
            <AccessRow
              actions={
                ended ? undefined : (
                  <>
                    <Button
                      data-testid="grant-change-end"
                      onClick={() => setDialog({ kind: "end", row: grant })}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      Change end
                    </Button>
                    <ActionMenu
                      items={[
                        {
                          id: "remove",
                          label: "Remove",
                          onSelect: () => setDialog({ kind: "remove", row: grant }),
                          testId: "grant-remove",
                        },
                      ]}
                      label={`More actions for ${describe(grant.permission)}`}
                      testId="grant-menu"
                    />
                  </>
                )
              }
              detail={[module, managedScopePhrase(grant), endPhrase(grant, now(), timeZone, locale)]
                .filter((part) => part !== undefined)
                .join(" · ")}
              ended={ended}
              key={grant.id}
              testId="grant-row"
              title={<bdi>{describe(grant.permission)}</bdi>}
              {...(ref === undefined ? {} : { rowRef: ref })}
            />
          );
        }}
      />
      {giving && props.catalog !== undefined ? (
        <GiveAccessDialog
          accountId={props.accountId}
          accountName={props.accountName}
          catalog={props.catalog}
          deactivated={props.deactivated}
          onDismiss={() => setGiving(false)}
          onGiven={changed}
          open
        />
      ) : undefined}
      {dialog?.kind === "end" ? (
        <ChangeEndDialog
          current={dialog.row.expiresAt}
          onChanged={changed}
          onDismiss={() => setDialog(undefined)}
          onGone={wentAway}
          open
          subject={subject}
          target={{ id: dialog.row.id, kind: "grant" }}
          title={`Change when “${describe(dialog.row.permission)}” ends`}
        />
      ) : undefined}
      {dialog?.kind === "remove" ? (
        <RemoveAccessDialog
          accountName={props.accountName}
          classification={classifyAccess([dialog.row.permission], props.catalog)}
          onDismiss={() => setDialog(undefined)}
          onGone={wentAway}
          onRemoved={changed}
          open
          subject={subject}
          target={{
            described: props.catalog?.get(dialog.row.permission) !== undefined,
            description: describe(dialog.row.permission),
            grant: dialog.row,
            kind: "grant",
          }}
        />
      ) : undefined}
    </div>
  );
}

// ----- What they can do (ADR 0092, design §3.5) -----------------------------------------------------

/**
 * An inspector's view of the Account's effective access. **Recorded before it is answered**
 * (ADR 0092 §6), so it is asked **only** when Show what they can do is pressed: never when the page
 * or the tab opens, never because the page came from a lookup, and never again after a change on
 * this page. A second view needs the button again.
 */
function EffectiveTab(props: {
  /** Under its own "What they can do" heading (one tab), or straight under the page's (tabs). */
  readonly headingLevel: 2 | 3;
  readonly accountId: string;
  readonly accountName: string;
  readonly catalog: ReadonlyMap<string, HostCatalogPermission> | undefined;
  readonly shown:
    | { readonly access: HostEffectiveAccess; readonly afterChanges: number }
    | undefined;
  readonly changes: number;
  readonly onShown: (access: HostEffectiveAccess) => void;
  /** A repeat inspection failed: what was shown before is no longer presented as theirs. */
  readonly onDiscarded: () => void;
}): ReactElement {
  const environment = useAccessEnvironment();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const [filter, setFilter] = useState<AccessFilter>("can");
  const [checking, setChecking] = useState(false);

  const show = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    const result = await action.run((signal) =>
      inspectAccess(environment.config, props.accountId, signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) {
      props.onShown(result.value);
    } else {
      // A refused or failed inspection shows nothing it didn't just obtain: the earlier listing and
      // its Check go with it, and only another deliberate Show brings a result back.
      setChecking(false);
      props.onDiscarded();
      setFailure(result.failure);
    }
  };

  return (
    <div className="ek-shell-access-tab" data-testid="tab-effective">
      <p className="ek-shell-access-note">
        Viewing what <bdi>{props.accountName}</bdi> can do is recorded in the security log, with
        your name.
      </p>
      <div className="ek-shell-access-tab__actions">
        <Button
          data-testid="inspect-show"
          variant="primary"
          disabled={busy}
          onClick={() => void show()}
          type="button"
        >
          {props.shown === undefined ? "Show what they can do" : "Show again"}
        </Button>
        {props.shown === undefined ? undefined : (
          <Button
            data-testid="inspect-check-open"
            onClick={() => setChecking(true)}
            type="button"
            variant="secondary"
          >
            Check something specific
          </Button>
        )}
      </div>
      {busy ? (
        <p className="ek-shell-access-note" role="status">
          Loading what they can do…
        </p>
      ) : undefined}
      {failure === undefined ? undefined : failure.code === "ACCESS_INSPECTION_NOT_RECORDED" ? (
        <InlineNotice tone="danger">
          <span data-testid="inspect-not-recorded">
            <bdi>{props.accountName}</bdi>'s access couldn't be shown because viewing it couldn't be
            recorded. Viewing someone's access is always recorded. Try again later. If it keeps
            happening, ask your host operator to check the security audit.
          </span>
        </InlineNotice>
      ) : (
        <FailureNotice failure={failure} testId="inspect-failure" />
      )}
      {props.shown === undefined ? undefined : (
        <>
          {props.shown.afterChanges !== props.changes ? (
            <InlineNotice tone="info">
              <span data-testid="inspect-stale">
                This was shown before a change on this page. Show again to see it now.
              </span>
            </InlineNotice>
          ) : undefined}
          <FilterChoice
            filters={["can", "limited", "all"]}
            onChange={setFilter}
            value={filter}
            voice="they"
          />
          <AccessListing
            access={props.shown.access}
            filter={filter}
            headingLevel={props.headingLevel}
            voice="they"
            {...(props.catalog === undefined ? {} : { catalog: props.catalog })}
          />
          {checking ? (
            <CheckSomethingDialog
              access={props.shown.access}
              accountId={props.accountId}
              accountName={props.accountName}
              onDismiss={() => setChecking(false)}
            />
          ) : undefined}
        </>
      )}
    </div>
  );
}

/** Check something specific: one permission, anywhere (ADR 0092 §5); an inspector's explanation
 * takes no scope. Recorded, like the listing. */
function CheckSomethingDialog(props: {
  readonly access: HostEffectiveAccess;
  readonly accountId: string;
  readonly accountName: string;
  readonly onDismiss: () => void;
}): ReactElement {
  const environment = useAccessEnvironment();
  // The answer belongs to the permission it was asked about: choosing another abandons it.
  const request = useLatestRequest();
  const { busy } = request;
  const [permission, setPermission] = useState("");
  const [answer, setAnswer] = useState<HostPermissionAccess | undefined>(undefined);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const options = useMemo(
    () =>
      props.access.permissions
        .filter((entry) => entry.description !== null)
        .map((entry) => ({ label: entry.description as string, value: entry.permission }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [props.access],
  );
  const check = async () => {
    if (permission === "" || busy) return;
    setFailure(undefined);
    setAnswer(undefined);
    const result = await request.run((signal) =>
      explainInspectedAccess(environment.config, props.accountId, permission, signal),
    );
    if (result === undefined) return;
    if (result.ok) setAnswer(result.value);
    else setFailure(result.failure);
  };
  const context = copyContext("they", undefined, props.access)(environment);
  const explained = answer === undefined ? undefined : explanationText(answer, context, "anywhere");
  return (
    <Dialog
      className="ek-shell-access-dialog"
      actions={
        <>
          <Button onClick={props.onDismiss} type="button" variant="secondary">
            Close
          </Button>
          <Button
            data-testid="inspect-check"
            variant="primary"
            disabled={permission === "" || busy}
            onClick={() => void check()}
            type="button"
          >
            Check
          </Button>
        </>
      }
      data-testid="check-something-dialog"
      onDismiss={props.onDismiss}
      open
      title="Check something specific"
    >
      <Field label="What they might do">
        {(control) => (
          <SelectMenu
            {...control}
            data-testid="inspect-check-permission"
            onChange={(value) => {
              // A new question: the old one's request is abandoned, and nothing is asked until
              // Check is pressed again.
              request.cancel();
              setPermission(value);
              setAnswer(undefined);
              setFailure(undefined);
            }}
            options={[{ label: "Choose a permission", value: "" }, ...options]}
            value={permission}
          />
        )}
      </Field>
      <p className="ek-shell-access-note">
        This checks anywhere. To ask about one area, ask the person to check Your access. Each check
        is recorded.
      </p>
      <div aria-live="polite" data-testid="inspect-check-answer">
        {explained === undefined ? undefined : (
          <>
            <p className="ek-shell-access-answer__verdict">{explained.answer}</p>
            <ul className="ek-shell-access-entry__lines">
              {explained.reasons.map((reason) => (
                <li dir="auto" key={reason}>
                  {reason}
                </li>
              ))}
            </ul>
            {answer === undefined ? undefined : (
              <ReviewLink target={reviewTargetOf(answer)} testId="inspect-check-review" />
            )}
          </>
        )}
        {failure === undefined ? undefined : failure.code === "ACCESS_INSPECTION_NOT_RECORDED" ? (
          <p className="ek-shell-access-note" data-testid="inspect-check-not-recorded">
            {refusalText(failure)}
          </p>
        ) : (
          <FailureNotice failure={failure} testId="inspect-check-failure" />
        )}
      </div>
    </Dialog>
  );
}

// ----- The page -------------------------------------------------------------------------------------

const TAB_LABEL: Readonly<Record<AccessTab, string>> = Object.freeze({
  direct: "Direct access",
  effective: "What they can do",
  roles: "Roles",
});

export function AccountAccessPage(props: {
  readonly accountId: string;
  readonly back: PageHeaderBack;
}): ReactElement {
  const environment = useAccessEnvironment();
  const flags = useAccessFlags();
  const { config, history } = environment;
  const { accountId } = props;
  const found = environment.found.get(accountId);
  // Names only for a viewer who holds `core.accounts.display-names.read`: a refusal is silent, never
  // explained, and nothing else names the Account.
  const names = useLoad(`names|${accountId}`, (signal) =>
    loadDisplayNames(config, [accountId], signal),
  );
  const displayName =
    names.state.kind === "ready" ? (names.state.value.get(accountId) ?? undefined) : undefined;
  const accountName = displayName ?? found?.typed ?? neutralAccountLabel(accountId);
  const named = displayName !== undefined ? "name" : found !== undefined ? "typed" : "neutral";

  const catalogAllowed = flags.roles || flags.assignRoles || flags.manageGrants;
  const catalog = useLoad(catalogAllowed ? "catalog" : undefined, async (signal) => {
    const entries = await loadPermissionCatalog(config, signal);
    return new Map(entries.map((entry) => [entry.id, entry]));
  });
  const catalogMap = catalog.state.kind === "ready" ? catalog.state.value : undefined;

  const [changes, setChanges] = useState(0);
  const [shown, setShown] = useState<
    { access: HostEffectiveAccess; afterChanges: number } | undefined
  >(undefined);
  // The status from the most recent authorized source: a lookup made before this page opened, then
  // each successful inspection here, which supersedes it either way. Nothing is assumed without one,
  // and nothing is asked to find out.
  const [inspectedDeactivated, setInspectedDeactivated] = useState<boolean | undefined>(undefined);
  const deactivated =
    inspectedDeactivated ?? (found === undefined ? undefined : found.status === "deactivated");

  const tabs: AccessTab[] = [
    ...(flags.assignRoles ? (["roles"] as const) : []),
    ...(flags.manageGrants ? (["direct"] as const) : []),
    ...(flags.inspect ? (["effective"] as const) : []),
  ];
  const asked = accessTabFromSearch(history.search());
  const selected = asked !== undefined && tabs.includes(asked) ? asked : tabs[0];
  const select = (tab: string) => {
    // A tab is part of the address; where to come back to (an Account's details, ADR 0063) stays
    // with it, so changing tabs never changes where Back goes.
    const query = new URLSearchParams({ [ACCESS_TAB_PARAMETER]: tab });
    const returnTarget = returnTargetFromSearch(history.search());
    if (returnTarget !== undefined && parseReturnTarget(returnTarget) !== undefined) {
      query.set(RETURN_TARGET_PARAMETER, returnTarget);
    }
    history.replace(`${dashboardPath({ accountId, kind: "access-account" })}?${query.toString()}`);
  };
  const onChanged = useCallback(() => setChanges((current) => current + 1), []);

  const content = (tab: AccessTab): ReactElement => {
    switch (tab) {
      case "roles":
        return (
          <RolesTab
            accountId={accountId}
            accountName={accountName}
            catalog={catalogMap}
            deactivated={deactivated}
            onChanged={onChanged}
          />
        );
      case "direct":
        return (
          <DirectTab
            accountId={accountId}
            accountName={accountName}
            catalog={catalogMap}
            catalogFailure={catalog.state.kind === "failed" ? catalog.state.failure : undefined}
            deactivated={deactivated}
            onChanged={onChanged}
          />
        );
      case "effective":
        return (
          <EffectiveTab
            headingLevel={tabs.length === 1 ? 3 : 2}
            accountId={accountId}
            accountName={accountName}
            catalog={catalogMap}
            changes={changes}
            onDiscarded={() => setShown(undefined)}
            onShown={(access) => {
              setShown({ access, afterChanges: changes });
              setInspectedDeactivated(access.deactivated);
            }}
            shown={shown}
          />
        );
    }
  };

  return (
    <div className="ek-shell-access-page" data-testid="account-access">
      <PageHeader
        back={props.back}
        description={
          named === "typed"
            ? "As you typed it in Find an Account, while this page stays open."
            : "Roles and access given to this Account."
        }
        title={
          <span className="ek-shell-access-heading">
            <bdi data-testid="account-access-name">{accountName}</bdi>
            {deactivated === true ? (
              <Badge tone="neutral">Deactivated</Badge>
            ) : deactivated === false ? (
              <Badge tone="success">Active</Badge>
            ) : undefined}
          </span>
        }
      />
      {deactivated === true ? (
        <InlineNotice tone="warning">
          <span data-testid="account-deactivated">
            This Account is deactivated. It can't sign in, and its roles and access give nothing
            while it is deactivated. You can still remove what you manage. Anything you give now
            does nothing until a host operator reactivates it, and then only if it is still valid.
          </span>
        </InlineNotice>
      ) : undefined}
      {tabs.length === 0 || selected === undefined ? (
        <p className="ek-shell-access-note">
          There's nothing about this Account you can manage here.
        </p>
      ) : tabs.length === 1 ? (
        <section aria-label={TAB_LABEL[selected]} className="ek-shell-access-single">
          <h2 className="ek-shell-access-single__title">{TAB_LABEL[selected]}</h2>
          {content(selected)}
        </section>
      ) : (
        <Tabs
          className="ek-shell-access-tabs"
          label="Access"
          onSelect={select}
          selectedId={selected}
          tabs={tabs.map((tab) => ({ content: content(tab), id: tab, label: TAB_LABEL[tab] }))}
        />
      )}
      <details className="ek-shell-access-details">
        <summary>Technical details</summary>
        <AccountIdField data-testid="account-id" label="Account ID" value={accountId} />
      </details>
    </div>
  );
}
