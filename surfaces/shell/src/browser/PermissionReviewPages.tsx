import {
  Badge,
  Button,
  ConfirmationDialog,
  CopyField,
  type EkklesiaStatusTone,
  InlineNotice,
  PageHeader,
  type PageHeaderBack,
  Panel,
  Skeleton,
  SkeletonGroup,
} from "@ekklesia/ui";
import { type ReactElement, type ReactNode, useState } from "react";
import {
  type AccessFailure,
  type HostCatalogPermission,
  type HostPermissionBaseline,
  type HostPermissionReview,
  type HostReviewAction,
  type HostReviewDeclaration,
  type HostReviewHolderCounts,
  type HostReviewKind,
  keepPermissionDormant,
  listPermissionReviews,
  loadPermissionCatalog,
  loadPermissionReview,
} from "../access-protocol.js";
import { isolate } from "./access-copy.js";
import { FailureNotice, useAccessEnvironment, useAction, useLoad } from "./access-shared.js";
import { DashboardLink } from "./DashboardLink.js";
import { REVIEW_GUIDE_SECTION, reviewCommands } from "./review-commands.js";

/**
 * Permission review (ADR 0093, ADR 0097 design §3.14, §9; task 19d): what waits for a decision, and
 * one permission's facts, for holders of `roles.manage` (`access.review`). It reads the review routes
 * and the catalog, and it changes nothing but one recorded decision: Keep switched off, which changes
 * nobody's access. Reactivating, starting fresh, and accepting an expansion are the host operator's,
 * offered only as copyable commands for the actions the item lists (`hostActions`).
 *
 * **Counts only** (ADR 0093 §1): nothing here names, lists, or links to an Account, and no scope is
 * ever shown. A permission's own module text (its description) is text, never markup, and isolated
 * for bidirectional text.
 *
 * **Concise by default** (DESIGN.md §2.9): each page leads with what the permission is, what kind of
 * change waits, and what can be done. The full comparison, what is kept but not in effect, and the
 * commands are behind disclosures; a looser baseline and a newly automatic grant, which widen who
 * holds it, are always visible, in the warning tone.
 */

// ----- Copy ---------------------------------------------------------------------------------------

const KIND_BADGE: Readonly<Record<HostReviewKind, { label: string; tone: EkklesiaStatusTone }>> =
  Object.freeze({
    // An intended removal is not a fault (task 17c): neutral, never warning or danger.
    dormant: { label: "Switched off", tone: "neutral" },
    expansion: { label: "Asks for more", tone: "info" },
    returned: { label: "Came back", tone: "info" },
  });

/**
 * One item's explanation of its kind (design §3.14), on the item's own page. Accurate whichever event
 * made it so: a permission is switched off when the installed software no longer declares it,
 * because its module was removed or because an installed version stopped declaring it, and the
 * review can't tell those apart. Core's own permissions read the same way.
 */
export function kindSentence(item: Pick<HostPermissionReview, "kind">): string {
  switch (item.kind) {
    case "dormant":
      return "The installed software no longer declares it. Access given before is kept on record, and gives nothing. If that was intended, nothing needs doing.";
    case "returned":
      return "It's declared again, and waits for recovery. Access given before is kept, and stays off until your host operator turns it back on.";
    case "expansion":
      return "An update would let it include more, apply in more places, apply to more people, or be given automatically by its module. What was approved before stays in force until the wider version is accepted.";
  }
}

/** The list's one explanation of each kind (DESIGN.md §2.9: said once, never per card). Each says
 * what holds now: nothing for a switched-off permission, the approved version for an expansion. */
const KIND_LEGEND: Readonly<Record<HostReviewKind, string>> = Object.freeze({
  dormant:
    "No longer declared by the installed software. Access given before is kept, and gives nothing.",
  expansion:
    "An update declares more. What was approved stays in force, and the wider version waits.",
  returned:
    "Declared again. Access given before stays off until your host operator turns it back on.",
});

/** The kinds present in the list, each once, explained in one line. */
function KindLegend(props: { readonly kinds: ReadonlySet<HostReviewKind> }): ReactElement {
  return (
    <dl className="ek-shell-review-legend" data-testid="review-legend">
      {(["dormant", "returned", "expansion"] as const)
        .filter((kind) => props.kinds.has(kind))
        .map((kind) => (
          <div
            className="ek-shell-review-legend__row"
            data-testid={`review-legend-${kind}`}
            key={kind}
          >
            <dt>
              <Badge tone={KIND_BADGE[kind].tone}>{KIND_BADGE[kind].label}</Badge>
            </dt>
            <dd>{KIND_LEGEND[kind]}</dd>
          </div>
        ))}
    </dl>
  );
}

const BASELINE_TEXT: Readonly<Record<HostPermissionBaseline, string>> = Object.freeze({
  authenticated: "Everyone who is signed in",
  public: "Everyone",
  restricted: "Only people given it",
});

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function suspended(item: HostPermissionReview): boolean {
  return item.kind === "dormant" || item.kind === "returned";
}

/** A module's group: its running name and id, or the id alone once it is removed; Platform for
 * Core's own. */
function moduleGroup(
  moduleId: string | null,
  moduleName: (moduleId: string) => string | undefined,
): { readonly key: string; readonly name: string } {
  if (moduleId === null) {
    return { key: "", name: "Platform" };
  }
  const name = moduleName(moduleId);
  return {
    key: moduleId,
    name: name === undefined || name === moduleId ? moduleId : `${name} (${moduleId})`,
  };
}

/** The permission catalog, for permissions' descriptions and running modules' names. Read once per
 * page; a page works without it, falling back to technical names. */
function useCatalog() {
  const { config } = useAccessEnvironment();
  return useLoad("catalog", async (signal) => {
    const entries = await loadPermissionCatalog(config, signal);
    return new Map(entries.map((entry) => [entry.id, entry]));
  });
}

/** A module's name: from the navigation for a module with Dashboard pages, else from the catalog
 * for a running one, else none (a removed module has no name to show). */
function moduleNamer(
  navigation: (moduleId: string) => string | undefined,
  catalog: ReadonlyMap<string, HostCatalogPermission> | undefined,
): (moduleId: string) => string | undefined {
  const names = new Map<string, string>();
  for (const entry of catalog?.values() ?? []) {
    if (entry.module !== null && entry.module.name !== null) {
      names.set(entry.module.id, entry.module.name);
    }
  }
  return (moduleId) => navigation(moduleId) ?? names.get(moduleId);
}

function Loading(props: { readonly label: string }): ReactElement {
  return (
    <SkeletonGroup label={props.label}>
      <Skeleton height="4rem" shape="block" />
      <Skeleton height="4rem" shape="block" />
    </SkeletonGroup>
  );
}

// ----- The list -----------------------------------------------------------------------------------

/**
 * The counts a card shows: Accounts, roles, and direct grants, each as counted, never a sum. They are
 * what the decision would bring about (the waiting version, for an expansion), never what holds now,
 * so they read "Would affect".
 */
function cardCounts(item: HostPermissionReview): string {
  const { affects } = item;
  return `Would affect ${[
    plural(affects.accounts, "Account", "Accounts"),
    plural(affects.roles.direct, "role", "roles"),
    plural(affects.direct.grants, "direct grant", "direct grants"),
  ].join(" · ")}`;
}

function ReviewCard(props: { readonly item: HostPermissionReview }): ReactElement {
  const { history } = useAccessEnvironment();
  const { item } = props;
  const badge = KIND_BADGE[item.kind];
  return (
    <li className="ek-shell-access-card" data-testid="review-card">
      <div className="ek-shell-access-card__copy">
        <span className="ek-shell-access-card__title">
          <DashboardLink
            className="ek-shell-access-card__link"
            data-testid="review-card-link"
            history={history}
            to={{ kind: "access-review-item", permissionId: item.permission }}
            variant="text"
          >
            <bdi dir="auto">{item.approved.description}</bdi>
          </DashboardLink>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </span>
        <span className="ek-shell-access-card__detail" data-testid="review-card-counts">
          {cardCounts(item)}
        </span>
      </div>
    </li>
  );
}

/** `/settings/access/review`: every permission that waits, grouped by module, Platform last. */
export function PermissionReviewPage(props: { readonly back: PageHeaderBack }): ReactElement {
  const { config, moduleName } = useAccessEnvironment();
  const reviews = useLoad("reviews", (signal) => listPermissionReviews(config, signal));
  const catalog = useCatalog();
  const names = moduleNamer(
    moduleName,
    catalog.state.kind === "ready" ? catalog.state.value : undefined,
  );
  return (
    <div className="ek-shell-access-page" data-testid="permission-review">
      <PageHeader
        back={props.back}
        description="Permissions that changed with the installed software, and wait for a decision."
        title="Permission review"
      />
      {reviews.state.kind === "loading" || reviews.state.kind === "idle" ? (
        <Loading label="Loading permission review" />
      ) : reviews.state.kind === "failed" ? (
        <FailureNotice failure={reviews.state.failure} testId="review-failure">
          {" "}
          <Button onClick={reviews.reload} size="sm" type="button" variant="secondary">
            Try again
          </Button>
        </FailureNotice>
      ) : reviews.state.value.length === 0 ? (
        <div className="ek-shell-access-empty" data-testid="review-empty">
          <p>
            Nothing to review. When the installed software stops declaring a permission, declares it
            again, or asks for more, it appears here.
          </p>
        </div>
      ) : (
        <>
          <KindLegend kinds={new Set(reviews.state.value.map((item) => item.kind))} />
          <ReviewGroups items={reviews.state.value} moduleName={names} />
        </>
      )}
    </div>
  );
}

/** Platform's group key: never a module id, which holds no `:`. */
const PLATFORM_KEY = ":platform";

function ReviewGroups(props: {
  readonly items: readonly HostPermissionReview[];
  readonly moduleName: (moduleId: string) => string | undefined;
}): ReactElement {
  const groups = new Map<string, { name: string; items: HostPermissionReview[] }>();
  for (const item of props.items) {
    const group = moduleGroup(item.moduleId, props.moduleName);
    const entry = groups.get(group.key) ?? { items: [], name: group.name };
    entry.items.push(item);
    groups.set(group.key, entry);
  }
  // Modules by name, then Platform, as everywhere in Roles & Access.
  const ordered = [...groups.entries()].sort(([left, a], [right, b]) =>
    left === "" ? 1 : right === "" ? -1 : a.name.localeCompare(b.name),
  );
  return (
    <div className="ek-shell-access-stack" data-testid="review-groups">
      {ordered.map(([key, group]) => (
        <section
          aria-label={group.name}
          className="ek-shell-access-group"
          data-testid="review-group"
          key={key === "" ? PLATFORM_KEY : key}
        >
          <h2 className="ek-shell-access-group__name">
            <bdi>{group.name}</bdi>
          </h2>
          <ul className="ek-shell-access-cards">
            {group.items.map((item) => (
              <ReviewCard item={item} key={item.permission} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ----- One permission -----------------------------------------------------------------------------

type Describe = (permission: string) => string;

/** A permission's description from the catalog, or its technical name when the catalog doesn't
 * know it or couldn't be read. */
function describer(catalog: ReadonlyMap<string, HostCatalogPermission> | undefined): Describe {
  return (permission) => catalog?.get(permission)?.description ?? permission;
}

/** The declaration What changed compares with the approved one: the waiting one, or else the one
 * installed now (design §3.14). */
function comparedWith(
  item: HostPermissionReview,
): { readonly declaration: HostReviewDeclaration; readonly label: string } | undefined {
  if (item.pending !== null) return { declaration: item.pending, label: "waiting" };
  if (item.current !== null) return { declaration: item.current, label: "installed now" };
  return undefined;
}

function versionLine(item: HostPermissionReview): string | undefined {
  const approved = item.approved.moduleVersion;
  const other = comparedWith(item)?.declaration.moduleVersion ?? null;
  if (approved === null && other === null) return undefined;
  if (approved !== null && other !== null && approved !== other) return `${approved} → ${other}`;
  return approved ?? other ?? undefined;
}

function Change(props: {
  readonly label: string;
  readonly children: ReactNode;
  readonly warning?: boolean;
  readonly testId: string;
}): ReactElement {
  const row = (
    <div className="ek-shell-review-change" data-testid={props.testId}>
      <dt>{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  );
  return props.warning ? (
    <InlineNotice tone="warning">
      <dl
        className="ek-shell-review-changes ek-shell-review-changes--notice"
        data-testid={`${props.testId}-warning`}
      >
        {row}
      </dl>
    </InlineNotice>
  ) : (
    <dl className="ek-shell-review-changes">{row}</dl>
  );
}

function AddedRemoved(props: {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly name: (value: string) => string;
}): ReactElement {
  return (
    <ul className="ek-shell-review-list">
      {props.added.map((value) => (
        <li key={`+${value}`}>
          <span aria-hidden="true">+ </span>
          <bdi dir="auto">{props.name(value)}</bdi>
          <span className="ek-shell-visually-hidden"> (added)</span>
        </li>
      ))}
      {props.removed.map((value) => (
        <li key={`-${value}`}>
          <span aria-hidden="true">− </span>
          <bdi dir="auto">{props.name(value)}</bdi>
          <span className="ek-shell-visually-hidden"> (removed)</span>
        </li>
      ))}
    </ul>
  );
}

/** What changed (design §3.14): only the differences, each in words; what is unchanged in one line;
 * every declaration, labelled, under Compare. */
function WhatChanged(props: {
  readonly item: HostPermissionReview;
  readonly describe: Describe;
}): ReactElement {
  const { item, describe } = props;
  const other = comparedWith(item);
  const { changes } = item;
  const unchanged: string[] = [];
  const rows: ReactElement[] = [];
  if (changes !== null && other !== undefined) {
    if (changes.baseline === "same") unchanged.push("who has it by default");
    else
      rows.push(
        <Change
          key="baseline"
          label="Who has it by default"
          testId="review-change-baseline"
          warning={changes.baseline === "looser"}
        >
          {BASELINE_TEXT[other.declaration.baseline]}, instead of{" "}
          {BASELINE_TEXT[item.approved.baseline].toLowerCase()}
          {changes.baseline === "looser"
            ? ": more people would have it"
            : ": fewer people would have it"}
        </Change>,
      );
    if (changes.scopeTypesAdded.length === 0 && changes.scopeTypesRemoved.length === 0)
      unchanged.push("where it can apply");
    else
      rows.push(
        <Change key="scopes" label="Where it can apply" testId="review-change-scope-types">
          <AddedRemoved
            added={changes.scopeTypesAdded}
            name={(type) => type}
            removed={changes.scopeTypesRemoved}
          />
        </Change>,
      );
    if (changes.impliesAdded.length === 0 && changes.impliesRemoved.length === 0)
      unchanged.push("what it includes");
    else
      rows.push(
        <Change key="implies" label="What it includes" testId="review-change-implies">
          <AddedRemoved
            added={changes.impliesAdded}
            name={describe}
            removed={changes.impliesRemoved}
          />
        </Change>,
      );
    if (changes.relationshipGrantable === "same")
      unchanged.push("whether it's given automatically");
    else
      rows.push(
        <Change
          key="relationship"
          label="Given automatically"
          testId="review-change-relationship"
          warning={changes.relationshipGrantable === "added"}
        >
          {changes.relationshipGrantable === "added"
            ? "Its module could now give it automatically to people it relates to"
            : "Its module could no longer give it automatically"}
        </Change>,
      );
    if (!changes.descriptionChanged) unchanged.push("its description");
    else
      rows.push(
        <Change key="description" label="Description" testId="review-change-description">
          Changed.{" "}
          <details className="ek-shell-access-details" data-testid="review-description-both">
            <summary>Show both</summary>
            <dl className="ek-shell-review-changes">
              <div className="ek-shell-review-change">
                <dt>Approved</dt>
                <dd>
                  <bdi dir="auto">{item.approved.description}</bdi>
                </dd>
              </div>
              <div className="ek-shell-review-change">
                <dt>{other.label === "waiting" ? "Waiting" : "Installed now"}</dt>
                <dd>
                  <bdi dir="auto">{other.declaration.description}</bdi>
                </dd>
              </div>
            </dl>
          </details>
        </Change>,
      );
  }
  return (
    <Panel title="What changed">
      <div className="ek-shell-access-stack" data-testid="review-what-changed">
        {changes === null || other === undefined ? (
          <p data-testid="review-nothing-to-compare">
            {item.kind === "dormant"
              ? "Nothing to compare it with."
              : "Nothing to compare it with: the installed software doesn't declare it."}
          </p>
        ) : rows.length === 0 ? (
          <p data-testid="review-no-changes">
            The {other.label === "waiting" ? "waiting" : "installed"} version is the same as the
            approved one.
          </p>
        ) : (
          <>
            <p className="ek-shell-access-note" data-testid="review-compared">
              {other.label === "waiting"
                ? "The waiting version, compared with the approved one:"
                : "The installed version, compared with the approved one:"}
            </p>
            {rows}
            {unchanged.length === 0 ? undefined : (
              <p className="ek-shell-access-note" data-testid="review-unchanged">
                Unchanged: {unchanged.join(", ")}.
              </p>
            )}
          </>
        )}
        <details className="ek-shell-access-details" data-testid="review-compare">
          <summary>Compare: approved · waiting · installed now</summary>
          <div className="ek-shell-review-compare">
            <Declaration
              declaration={item.approved}
              describe={describe}
              label={
                item.kind === "expansion" ? "Approved: in force now" : "Approved: switched off now"
              }
              testId="review-declaration-approved"
            />
            <Declaration
              declaration={item.pending}
              describe={describe}
              label="Waiting: not in effect"
              none="Nothing waits to be accepted."
              testId="review-declaration-pending"
            />
            <Declaration
              declaration={item.current}
              describe={describe}
              label="Installed now"
              none="The installed software doesn't declare it."
              testId="review-declaration-current"
            />
          </div>
        </details>
      </div>
    </Panel>
  );
}

function Declaration(props: {
  readonly declaration: HostReviewDeclaration | null;
  readonly label: string;
  readonly none?: string;
  readonly describe: Describe;
  readonly testId: string;
}): ReactElement {
  const { declaration } = props;
  return (
    <section
      aria-label={props.label}
      className="ek-shell-review-declaration"
      data-testid={props.testId}
    >
      <h3 className="ek-shell-access-group__name">{props.label}</h3>
      {declaration === null ? (
        <p className="ek-shell-access-note">{props.none}</p>
      ) : (
        <dl className="ek-shell-review-changes">
          <div className="ek-shell-review-change">
            <dt>Description</dt>
            <dd>
              <bdi dir="auto">{declaration.description}</bdi>
            </dd>
          </div>
          <div className="ek-shell-review-change">
            <dt>Who has it by default</dt>
            <dd>{BASELINE_TEXT[declaration.baseline]}</dd>
          </div>
          <div className="ek-shell-review-change">
            <dt>Where it can apply</dt>
            <dd>
              {declaration.scopeTypes.length === 0
                ? "Everywhere only"
                : `Everywhere, or in one ${declaration.scopeTypes.join(", one ")}`}
            </dd>
          </div>
          <div className="ek-shell-review-change">
            <dt>What it includes</dt>
            <dd>
              {declaration.implies.length === 0 ? (
                "Nothing else"
              ) : (
                <ul className="ek-shell-review-list">
                  {declaration.implies.map((implied) => (
                    <li key={implied}>
                      <bdi dir="auto">{props.describe(implied)}</bdi>
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
          <div className="ek-shell-review-change">
            <dt>Given automatically</dt>
            <dd>
              {declaration.relationshipGrantable
                ? "Its module can give it to people it relates to"
                : "No"}
            </dd>
          </div>
          {declaration.moduleVersion === null ? undefined : (
            <div className="ek-shell-review-change">
              <dt>Version</dt>
              <dd>{declaration.moduleVersion}</dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}

function holders(counts: HostReviewHolderCounts): string {
  return [
    plural(counts.assignments, "role assignment", "role assignments"),
    plural(counts.grants, "direct grant", "direct grants"),
    plural(counts.relationshipGrants, "automatic grant", "automatic grants"),
  ].join(", ");
}

/** Who it affects (design §3.14): every count as the review counts it, none added to another, and
 * never an Account or a scope. */
function WhoItAffects(props: {
  readonly item: HostPermissionReview;
  readonly describe: Describe;
}): ReactElement {
  const { item, describe } = props;
  const { affects } = item;
  const off = suspended(item);
  const ineffective = [
    [
      affects.ineffective.archivedRoleAssignments,
      "assignment of an archived role",
      "assignments of archived roles",
    ],
    [affects.ineffective.deactivatedAccounts, "deactivated Account", "deactivated Accounts"],
    [
      affects.ineffective.scopeTypeNotAccepted,
      "at a kind of area it no longer accepts",
      "at a kind of area it no longer accepts",
    ],
    [
      affects.ineffective.throughSuspended,
      "only through a switched-off permission",
      "only through a switched-off permission",
    ],
    [
      affects.ineffective.relationshipNotApproved,
      "automatic grant not approved",
      "automatic grants not approved",
    ],
  ] as const;
  const shownIneffective = ineffective.filter(([value]) => value > 0);
  const startFreshBlockedByBaseline =
    off && affects.baseline !== "restricted" && !item.hostActions.includes("start-fresh");
  return (
    <Panel title="Who it affects">
      <div className="ek-shell-access-stack" data-testid="review-affects">
        <p data-testid="review-affects-accounts">
          {/* Counted under the declaration the decision would leave approved (`permission-review.ts`):
              the waiting one, for an expansion. So it is always what would be, never what is. */}
          {/* Now: a switched-off permission gives nothing, and an expansion's approved version is in
              force. These counts are after the decision, and say so. */}
          {off
            ? `Its roles and grants give nothing now. ${plural(affects.accounts, "Account", "Accounts")} would have it again if it's turned back on.`
            : `What was approved is in force now. Under the wider version, if it's accepted, ${plural(affects.accounts, "Account", "Accounts")} would have it.`}{" "}
          Counts only: access that ended or was removed isn't counted, and doesn't come back.
        </p>
        <ul className="ek-shell-review-list" data-testid="review-affects-lines">
          <li data-testid="review-affects-direct">
            Directly: {plural(affects.direct.accounts, "Account", "Accounts")}, through{" "}
            {holders(affects.direct)}. Listed in {plural(affects.roles.direct, "role", "roles")}.
          </li>
          <li data-testid="review-affects-indirect">
            Through permissions that include it: {affects.indirect.accounts} more{" "}
            {affects.indirect.accounts === 1 ? "Account" : "Accounts"}, through{" "}
            {holders(affects.indirect)}. In{" "}
            {plural(affects.roles.indirect, "more role", "more roles")}.
          </li>
          <li data-testid="review-affects-baseline">
            {off ? "By default, once it's on: " : "By default, if it's accepted: "}
            {BASELINE_TEXT[affects.baseline].toLowerCase()}
            {startFreshBlockedByBaseline ? " (so it can't start fresh)" : ""}.
          </li>
          {affects.untypedScopes > 0 ? (
            <li data-testid="review-affects-untyped">
              {affects.untypedScopes} at an area with no recognizable kind.
            </li>
          ) : undefined}
          {item.scopeTypesWithoutOwner.length > 0 ? (
            <li data-testid="review-affects-unowned">
              Kinds of area no installed module provides: {item.scopeTypesWithoutOwner.join(", ")}.
            </li>
          ) : undefined}
          {item.impliedBy.length > 0 ? (
            <li data-testid="review-affects-implied-by">
              Included by:{" "}
              {item.impliedBy.map((permission, index) => (
                <span key={permission}>
                  {index === 0 ? "" : ", "}
                  {/* Inline in a sentence: without the description's own full stop. */}
                  <bdi dir="auto">{describe(permission).replace(/\.$/u, "")}</bdi>
                </span>
              ))}
              {off ? " (so it can't start fresh)" : ""}.
            </li>
          ) : undefined}
        </ul>
        {shownIneffective.length === 0 ? undefined : (
          <details className="ek-shell-access-details" data-testid="review-affects-ineffective">
            <summary>Kept but not in effect</summary>
            <ul className="ek-shell-review-list">
              {shownIneffective.map(([value, one, many]) => (
                <li key={one}>{plural(value, one, many)}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  );
}

/** Whether a decision would restore access management (ADR 0095 §3): any count non-zero. */
export function restoresManagement(item: HostPermissionReview): boolean {
  const restored = item.managementRestored;
  return [
    restored.scopeTypes,
    restored.accounts,
    restored.rolesAssign.assignments,
    restored.rolesAssign.grants,
    restored.grantsManage.assignments,
    restored.grantsManage.grants,
    restored.relationshipOnly.accounts,
    restored.relationshipOnly.grants,
    restored.ineffective.archivedRoleAssignments,
    restored.ineffective.deactivatedAccounts,
  ].some((value) => value > 0);
}

/** Access management it would restore (design §3.14), only when any count is non-zero: who could
 * manage and hand it on, apart from who holds it only through automatic grants, which never hand
 * it on (ADR 0091 §4). */
function ManagementRestored(props: { readonly item: HostPermissionReview }): ReactElement | null {
  if (!restoresManagement(props.item)) return null;
  const restored = props.item.managementRestored;
  const kept = [
    restored.ineffective.archivedRoleAssignments > 0
      ? plural(
          restored.ineffective.archivedRoleAssignments,
          "assignment of an archived role",
          "assignments of archived roles",
        )
      : undefined,
    restored.ineffective.deactivatedAccounts > 0
      ? plural(
          restored.ineffective.deactivatedAccounts,
          "deactivated Account",
          "deactivated Accounts",
        )
      : undefined,
  ].filter((line): line is string => line !== undefined);
  return (
    <Panel title="Access management it would restore">
      <div className="ek-shell-access-stack" data-testid="review-management">
        <p data-testid="review-management-summary">
          Deciding this also lets {plural(restored.accounts, "Account", "Accounts")} manage roles or
          access, and give that on to others, in{" "}
          {plural(restored.scopeTypes, "more kind of area", "more kinds of area")}.
        </p>
        <ul className="ek-shell-review-list">
          <li data-testid="review-management-assign">
            Assigning roles:{" "}
            {plural(restored.rolesAssign.assignments, "role assignment", "role assignments")} and{" "}
            {plural(restored.rolesAssign.grants, "direct grant", "direct grants")}.
          </li>
          <li data-testid="review-management-grants">
            Giving access:{" "}
            {plural(restored.grantsManage.assignments, "role assignment", "role assignments")} and{" "}
            {plural(restored.grantsManage.grants, "direct grant", "direct grants")}.
          </li>
          {restored.relationshipOnly.grants > 0 || restored.relationshipOnly.accounts > 0 ? (
            <li data-testid="review-management-relationship">
              {plural(restored.relationshipOnly.accounts, "more Account", "more Accounts")} would
              hold it only through{" "}
              {plural(restored.relationshipOnly.grants, "automatic grant", "automatic grants")}:
              they could manage, but never give it on.
            </li>
          ) : undefined}
          {kept.length === 0 ? undefined : (
            <li data-testid="review-management-kept">Kept but not restored: {kept.join(", ")}.</li>
          )}
        </ul>
      </div>
    </Panel>
  );
}

/** What each host action does, in one sentence (design §3.14). */
function actionSentence(action: HostReviewAction, item: HostPermissionReview): string {
  switch (action) {
    case "reactivate":
      return "Turn it back on: makes the access given before count again, where it is still valid.";
    case "start-fresh": {
      const { references, roles } = item.affects;
      return `Start fresh: turns it back on without the access given before. It is removed from ${plural(roles.direct, "role", "roles")}, so ${plural(references.assignments, "role assignment stops", "role assignments stop")} giving it (the assignments themselves stay), and ${plural(references.grants, "direct grant", "direct grants")} and ${plural(references.relationshipGrants, "automatic grant", "automatic grants")} end.`;
    }
    case "accept-expansion":
      return "Accept the wider version: approves what its module now declares, exactly as it waits.";
  }
}

const ACTION_TITLE: Readonly<Record<HostReviewAction, string>> = Object.freeze({
  "accept-expansion": "Accept the wider version",
  reactivate: "Turn it back on",
  "start-fresh": "Start fresh",
});

/** One host action: its effect, then, opened on demand, its dry run and its command, the reference
 * deployment's form first and the source checkout's under a disclosure (design §3.17). */
function HostAction(props: {
  readonly item: HostPermissionReview;
  readonly action: HostReviewAction;
}): ReactElement {
  const { item, action } = props;
  const commands = reviewCommands(item.permission, action);
  const title = ACTION_TITLE[action];
  return (
    <li className="ek-shell-review-action" data-testid={`review-host-${action}`}>
      <p>{actionSentence(action, item)}</p>
      <details className="ek-shell-access-details" data-testid={`review-host-${action}-commands`}>
        <summary>{title}: commands for your host operator</summary>
        <div className="ek-shell-accounts-command">
          {commands === undefined ? (
            <p data-testid="review-command-unavailable">
              This permission's name can't be used safely in a command. Ask your host operator to
              find it with the permission records listing.
            </p>
          ) : (
            <>
              <CopyField
                copyLabel="Copy command"
                data-testid={`review-command-${action}-dry-run`}
                key={commands.dryRun.deployment}
                label={`${title}: check first, changing nothing`}
                value={commands.dryRun.deployment}
              />
              <CopyField
                copyLabel="Copy command"
                data-testid={`review-command-${action}`}
                key={commands.run.deployment}
                label={`${title}: then run`}
                value={commands.run.deployment}
              />
              <details
                className="ek-shell-access-details"
                data-testid={`review-command-${action}-source`}
              >
                <summary>From a source checkout</summary>
                <CopyField
                  copyLabel="Copy command"
                  data-testid={`review-command-${action}-dry-run-pnpm`}
                  key={commands.dryRun.sourceCheckout}
                  label={`${title}, in a source checkout: check first`}
                  value={commands.dryRun.sourceCheckout}
                />
                <CopyField
                  copyLabel="Copy command"
                  data-testid={`review-command-${action}-pnpm`}
                  key={commands.run.sourceCheckout}
                  label={`${title}, in a source checkout: then run`}
                  value={commands.run.sourceCheckout}
                />
              </details>
            </>
          )}
          {action === "start-fresh" ? (
            // ADR 0093 §4: what starting fresh leaves alone.
            <p className="ek-shell-access-note" data-testid="review-start-fresh-unaffected">
              Assignments are kept: their roles just no longer include it. Platform owners still
              have it through their bypass, and a paired display that holds it as its own permission
              is unaffected.
            </p>
          ) : undefined}
          <p className="ek-shell-access-note">
            The command checks the current facts again when it runs, and changes nothing if they no
            longer allow it.
          </p>
          <p className="ek-shell-access-note" data-testid={`review-command-${action}-guide`}>
            Operator guide: “{REVIEW_GUIDE_SECTION[action]}”.
          </p>
        </div>
      </details>
    </li>
  );
}

/** What can be done (design §3.14, §9): Keep switched off for a suspended permission, and the host
 * operator's actions the item lists, in its order. Nothing else is offered. */
function WhatCanBeDone(props: {
  readonly item: HostPermissionReview;
  readonly onKeep: () => void;
  readonly kept: boolean;
}): ReactElement {
  const { item } = props;
  return (
    <Panel title="What can be done">
      <div className="ek-shell-access-stack" data-testid="review-what-can-be-done">
        {suspended(item) ? (
          <div className="ek-shell-access-card" data-testid="review-keep">
            <div className="ek-shell-access-card__copy">
              <span className="ek-shell-access-card__title">Keep it switched off</span>
              <span className="ek-shell-access-card__detail">
                Records your decision. Changes nobody's access.
              </span>
            </div>
            <div className="ek-shell-access-card__actions">
              <Button
                data-testid="review-keep-open"
                onClick={props.onKeep}
                type="button"
                variant="secondary"
              >
                Keep switched off
              </Button>
            </div>
          </div>
        ) : undefined}
        <div aria-live="polite" data-testid="review-keep-result">
          {props.kept ? (
            <p data-testid="review-kept">
              Your decision is recorded. Nobody's access changed, and it stays here until your host
              operator decides.
            </p>
          ) : undefined}
        </div>
        {item.hostActions.length === 0 ? (
          <p data-testid="review-no-host-actions">
            {item.kind === "expansion"
              ? "There's nothing your host operator can accept for it now. What was approved stays in force."
              : "There's nothing your host operator can run for it now."}
          </p>
        ) : (
          <>
            <p>Your host operator decides the rest on the server:</p>
            <ul className="ek-shell-review-actions" data-testid="review-host-actions">
              {item.hostActions.map((action) => (
                <HostAction action={action} item={item} key={action} />
              ))}
            </ul>
          </>
        )}
      </div>
    </Panel>
  );
}

/** Keep switched off (design §3.14): a plain confirmation, because it changes nobody's access. Sent
 * once, on Confirm; never again by itself. */
function KeepDormantDialog(props: {
  readonly item: HostPermissionReview;
  readonly onCancel: () => void;
  readonly onKept: (item: HostPermissionReview) => void;
  readonly onStale: (failure: AccessFailure) => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    const result = await action.run((signal) =>
      keepPermissionDormant(config, props.item.permission, signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) {
      props.onKept(result.value);
      return;
    }
    // The item no longer waits, is no longer switched off, or the viewer may no longer review: the
    // page reads it again, so nothing read before stays on screen, and says why.
    if (
      result.failure.status === 403 ||
      result.failure.status === 404 ||
      result.failure.status === 409 ||
      result.failure.code === "PERMISSION_REVIEW_NOT_FOUND" ||
      result.failure.code === "PERMISSION_REVIEW_NOT_SUSPENDED"
    ) {
      props.onStale(result.failure);
      return;
    }
    setFailure(result.failure);
  };
  return (
    <ConfirmationDialog
      busy={busy}
      confirmLabel="Keep switched off"
      data-testid="review-keep-dialog"
      description="This records your decision. Nobody's access changes, and your host operator can still turn it back on."
      onCancel={props.onCancel}
      onConfirm={() => void confirm()}
      open
      title={`Keep “${isolate(props.item.approved.description)}” switched off?`}
      tone="default"
    >
      {failure === undefined ? undefined : (
        <FailureNotice failure={failure} testId="review-keep-failure" />
      )}
    </ConfirmationDialog>
  );
}

/** `/settings/access/review/<permission>`: one permission that waits, and what can be done. */
export function PermissionReviewItemPage(props: {
  readonly permissionId: string;
  readonly back: PageHeaderBack;
}): ReactElement {
  const { config, history, moduleName } = useAccessEnvironment();
  const [version, setVersion] = useState(0);
  // Each answer carries the version it was read for. A stale or refused decision moves the page to
  // a new version, and from that render on the older answer is never shown or acted on, even while
  // the shared loader still holds it.
  const loaded = useLoad(`${props.permissionId}|${version}`, async (signal) => ({
    item: await loadPermissionReview(config, props.permissionId, signal),
    version,
  }));
  const catalog = useCatalog();
  // The item a decision answered replaces the one read, until the page reads it again.
  const [answered, setAnswered] = useState<
    { readonly version: number; readonly item: HostPermissionReview } | undefined
  >(undefined);
  const [dialog, setDialog] = useState(false);
  const [notice, setNotice] = useState<AccessFailure | undefined>(undefined);
  const item =
    answered !== undefined && answered.version === version
      ? answered.item
      : loaded.state.kind === "ready" && loaded.state.value.version === version
        ? loaded.state.value.item
        : undefined;
  const describe = describer(catalog.state.kind === "ready" ? catalog.state.value : undefined);
  const header = (title: string, description?: string) => (
    <PageHeader
      back={props.back}
      {...(description === undefined ? {} : { description })}
      title={title}
    />
  );
  if (item === undefined) {
    if (loaded.state.kind === "failed") {
      const { failure } = loaded.state;
      const gone = failure.code === "PERMISSION_REVIEW_NOT_FOUND";
      return (
        <div className="ek-shell-access-page" data-testid="review-item">
          {header("Permission review")}
          {gone ? (
            <div className="ek-shell-access-empty" data-testid="review-item-not-found">
              <p>
                Nothing waits for review under this name. It may already have been decided on the
                server.
              </p>
              <DashboardLink history={history} to={{ kind: "access-review" }} variant="action">
                Open Permission review
              </DashboardLink>
            </div>
          ) : (
            <FailureNotice failure={failure} testId="review-item-failure">
              {" "}
              <Button onClick={loaded.reload} size="sm" type="button" variant="secondary">
                Try again
              </Button>
            </FailureNotice>
          )}
        </div>
      );
    }
    return (
      <div className="ek-shell-access-page" data-testid="review-item">
        {header("Permission review")}
        {notice === undefined ? undefined : (
          <FailureNotice failure={notice} testId="review-item-stale" tone="warning" />
        )}
        <Loading label="Loading the permission" />
      </div>
    );
  }
  const badge = KIND_BADGE[item.kind];
  const group = moduleGroup(
    item.moduleId,
    moduleNamer(moduleName, catalog.state.kind === "ready" ? catalog.state.value : undefined),
  );
  const versions = versionLine(item);
  return (
    <div className="ek-shell-access-page" data-testid="review-item">
      <PageHeader back={props.back} title={<bdi dir="auto">{item.approved.description}</bdi>} />
      <div className="ek-shell-access-stack" data-testid="review-item-summary">
        <p className="ek-shell-access-card__title">
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </p>
        <p data-testid="review-item-sentence">{kindSentence(item)}</p>
        <p className="ek-shell-access-note" data-testid="review-item-technical">
          Technical name: <code>{item.permission}</code> · from <bdi>{group.name}</bdi>
          {versions === undefined ? "" : ` ${versions}`}
        </p>
        {/* A switched-off permission's own sentence already says it isn't declared: said once. */}
        {item.registered || item.kind === "dormant" ? undefined : (
          <p className="ek-shell-access-note" data-testid="review-item-unregistered">
            The installed software no longer declares it.
          </p>
        )}
        {notice === undefined ? undefined : (
          <FailureNotice failure={notice} testId="review-item-stale" tone="warning" />
        )}
      </div>
      <WhatChanged describe={describe} item={item} />
      <WhoItAffects describe={describe} item={item} />
      <ManagementRestored item={item} />
      <WhatCanBeDone
        item={item}
        kept={answered !== undefined && answered.version === version}
        onKeep={() => {
          setNotice(undefined);
          setDialog(true);
        }}
      />
      {dialog ? (
        <KeepDormantDialog
          item={item}
          onCancel={() => setDialog(false)}
          onKept={(kept) => {
            setDialog(false);
            setAnswered({ item: kept, version });
          }}
          onStale={(failure) => {
            setDialog(false);
            setAnswered(undefined);
            setNotice(failure);
            setVersion((current) => current + 1);
          }}
        />
      ) : undefined}
    </div>
  );
}
