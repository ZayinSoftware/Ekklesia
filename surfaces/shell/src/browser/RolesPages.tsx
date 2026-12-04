import {
  Badge,
  Button,
  Checkbox,
  ConfirmationDialog,
  Dialog,
  ErrorState,
  Field,
  InlineNotice,
  PageHeader,
  type PageHeaderBack,
  Panel,
  Skeleton,
  SkeletonGroup,
  TextInput,
} from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import {
  type AccessFailure,
  addRolePermission,
  changeRoleScopeType,
  createRole,
  type HostCatalogPermission,
  type HostRole,
  listRoles,
  loadPermissionCatalog,
  loadRole,
  removeRolePermission,
  setRoleArchived,
  updateRole,
} from "../access-protocol.js";
import { dashboardPath, showArchivedFromSearch } from "../dashboard-routes.js";
import { catalogReviewTarget, catalogUnavailable, PermissionPicker } from "./AccessDialogs.js";
import { isolate, refusalText } from "./access-copy.js";
import {
  FailureNotice,
  ReviewLink,
  suspendedRefusal,
  useAccessEnvironment,
  useAccessFlags,
  useAction,
  useLoad,
} from "./access-shared.js";
import { moduleOf } from "./access-view.js";
import { DashboardLink } from "./DashboardLink.js";

/**
 * Roles, one role, and a new role (ADR 0097 design §3.6–§3.8). Every role is visible to whoever may
 * read roles (ADR 0095 §5), with no holder, assignment, or count of either. Changing a role needs
 * `access.editRoles` (`roles.manage`); everyone else sees it read-only. Every change is still decided
 * by the server's expanding and narrowing rules (ADR 0091 §2).
 */

function whereText(role: Pick<HostRole, "scopeType">): string {
  return role.scopeType === null ? "Everywhere" : `In one ${role.scopeType} at a time`;
}

function useCatalog() {
  const { config } = useAccessEnvironment();
  return useLoad("catalog", async (signal) => {
    const entries = await loadPermissionCatalog(config, signal);
    return new Map(entries.map((entry) => [entry.id, entry]));
  });
}

function Loading(props: { readonly label: string }): ReactElement {
  return (
    <SkeletonGroup label={props.label}>
      <Skeleton height="4rem" shape="block" />
      <Skeleton height="4rem" shape="block" />
    </SkeletonGroup>
  );
}

// ----- Roles (design §3.6) -----------------------------------------------------------------------

export function RolesPage(props: { readonly back: PageHeaderBack }): ReactElement {
  const { config, history } = useAccessEnvironment();
  const flags = useAccessFlags();
  const archived = showArchivedFromSearch(history.search());
  const [filter, setFilter] = useState("");
  const roles = useLoad(archived ? "archived" : "active", (signal) =>
    listRoles(config, { includeArchived: archived, signal }),
  );
  const needle = filter.trim().toLowerCase();
  const shown =
    roles.state.kind === "ready"
      ? roles.state.value
          .filter(
            (role) =>
              needle === "" || `${role.name} ${role.description}`.toLowerCase().includes(needle),
          )
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];
  return (
    <div className="ek-shell-access-page" data-testid="roles-page">
      <PageHeader
        actions={
          flags.editRoles ? (
            <DashboardLink
              data-testid="roles-new"
              history={history}
              to={{ kind: "access-role-new" }}
              variant="action"
            >
              New role
            </DashboardLink>
          ) : undefined
        }
        back={props.back}
        description="Sets of permissions you give people together."
        title="Roles"
      />
      {flags.editRoles ? undefined : (
        <p className="ek-shell-access-note" data-testid="roles-read-only">
          To give someone a role, open their access from Roles & Access.
        </p>
      )}
      <div className="ek-shell-access-toolbar">
        <Field label="Filter roles">
          {(control) => (
            <TextInput
              {...control}
              autoComplete="off"
              data-testid="roles-filter"
              onChange={(event) => setFilter(event.target.value)}
              type="search"
              value={filter}
            />
          )}
        </Field>
        <div className="ek-shell-access-toolbar__option">
          <Checkbox
            checked={archived}
            data-testid="roles-show-archived"
            label="Show archived"
            onChange={(event) =>
              history.replace(
                `${dashboardPath({ kind: "access-roles" })}${event.target.checked ? "?archived=1" : ""}`,
              )
            }
          />
        </div>
      </div>
      {roles.state.kind === "loading" || roles.state.kind === "idle" ? (
        <Loading label="Loading roles" />
      ) : roles.state.kind === "failed" ? (
        <FailureNotice failure={roles.state.failure} testId="roles-failure">
          {" "}
          <Button onClick={roles.reload} size="sm" type="button" variant="secondary">
            Try again
          </Button>
        </FailureNotice>
      ) : roles.state.value.length === 0 ? (
        <div className="ek-shell-access-empty" data-testid="roles-empty">
          <p>
            No roles yet. Create a role to give several permissions at once, such as Media team or
            Nursery worker.
          </p>
          {flags.editRoles ? (
            <DashboardLink history={history} to={{ kind: "access-role-new" }} variant="action">
              New role
            </DashboardLink>
          ) : undefined}
        </div>
      ) : shown.length === 0 ? (
        <p className="ek-shell-access-note">No role matches “{filter}”.</p>
      ) : (
        <ul className="ek-shell-access-cards" data-testid="roles-list">
          {shown.map((role) => (
            <li className="ek-shell-access-card" data-testid="role-card" key={role.id}>
              <div className="ek-shell-access-card__copy">
                <span className="ek-shell-access-card__title">
                  <DashboardLink
                    className="ek-shell-access-card__link"
                    history={history}
                    to={{ kind: "access-role", roleId: role.id }}
                    variant="text"
                  >
                    <bdi>{role.name}</bdi>
                  </DashboardLink>
                  {role.archivedAt === null ? undefined : <Badge tone="neutral">Archived</Badge>}
                </span>
                {role.description === "" ? undefined : (
                  <span className="ek-shell-access-card__detail" dir="auto">
                    {role.description}
                  </span>
                )}
                <span className="ek-shell-access-card__detail">
                  {role.permissions.length}{" "}
                  {role.permissions.length === 1 ? "permission" : "permissions"} · {whereText(role)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ----- A role (design §3.7) ------------------------------------------------------------------------

/** The scope types every permission in a role accepts **now** (design §7.5): the intersection of
 * their `acceptedScopeTypes`, never their approved ones. With no permissions, any type a catalog
 * permission accepts. */
export function roleScopeTypeChoices(
  permissions: readonly string[],
  catalog: ReadonlyMap<string, HostCatalogPermission>,
): readonly string[] {
  if (permissions.length === 0) {
    return [...new Set([...catalog.values()].flatMap((entry) => entry.acceptedScopeTypes))].sort();
  }
  let choices: readonly string[] | undefined;
  for (const id of permissions) {
    const accepted = catalog.get(id)?.acceptedScopeTypes ?? [];
    choices = choices === undefined ? accepted : choices.filter((type) => accepted.includes(type));
  }
  return [...(choices ?? [])].sort();
}

type RoleDialog =
  | "edit"
  | "where"
  | "add"
  | "archive"
  | "unarchive"
  | { readonly remove: string }
  | undefined;

export function RolePage(props: {
  readonly roleId: string;
  readonly back: PageHeaderBack;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const flags = useAccessFlags();
  const [version, setVersion] = useState(0);
  const role = useLoad(`${props.roleId}|${version}`, (signal) =>
    loadRole(config, props.roleId, signal),
  );
  const catalog = useCatalog();
  const [dialog, setDialog] = useState<RoleDialog>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const refresh = (message?: string) => {
    setDialog(undefined);
    setNotice(message);
    setVersion((current) => current + 1);
  };
  if (role.state.kind === "loading" || role.state.kind === "idle") {
    return (
      <div className="ek-shell-access-page" data-testid="role-page">
        <PageHeader back={props.back} title="Role" />
        <Loading label="Loading the role" />
      </div>
    );
  }
  if (role.state.kind === "failed") {
    return (
      <div className="ek-shell-access-page" data-testid="role-page">
        <PageHeader back={props.back} title="Role" />
        {role.state.failure.status === 404 ? (
          <ErrorState
            announce={false}
            description="It may have been deleted, or the link is wrong."
            title="This role doesn't exist"
          />
        ) : (
          <FailureNotice failure={role.state.failure} testId="role-failure">
            {" "}
            <Button onClick={role.reload} size="sm" type="button" variant="secondary">
              Try again
            </Button>
          </FailureNotice>
        )}
      </div>
    );
  }
  const value = role.state.value;
  const entries = catalog.state.kind === "ready" ? catalog.state.value : undefined;
  const editable = flags.editRoles;
  const archived = value.archivedAt !== null;
  const groups = new Map<string, { name: string; ids: string[] }>();
  for (const id of value.permissions) {
    const module = moduleOf(id, { ...(entries === undefined ? {} : { catalog: entries }) });
    const group = groups.get(module.key) ?? { ids: [], name: module.name };
    group.ids.push(id);
    groups.set(module.key, group);
  }
  const included = new Map<string, string>();
  for (const id of value.permissions) {
    for (const implied of entries?.get(id)?.implies ?? []) {
      if (!value.permissions.includes(implied) && !included.has(implied)) included.set(implied, id);
    }
  }
  const describe = (id: string) =>
    entries?.get(id)?.description ?? "A permission that isn't installed now";
  return (
    <div className="ek-shell-access-page" data-testid="role-page">
      <PageHeader
        actions={
          editable ? (
            <Button
              data-testid="role-edit"
              onClick={() => setDialog("edit")}
              type="button"
              variant="secondary"
            >
              Edit name and description
            </Button>
          ) : undefined
        }
        back={props.back}
        description={
          value.description === "" ? undefined : <span dir="auto">{value.description}</span>
        }
        title={
          <span className="ek-shell-access-heading">
            <bdi data-testid="role-name">{value.name}</bdi>
            {archived ? <Badge tone="neutral">Archived</Badge> : undefined}
          </span>
        }
      />
      {notice === undefined ? undefined : (
        <InlineNotice tone="info">
          <span data-testid="role-notice" role="status">
            {notice}
          </span>
        </InlineNotice>
      )}
      {catalog.state.kind === "failed" ? (
        <FailureNotice failure={catalog.state.failure} testId="catalog-failure" tone="warning" />
      ) : undefined}
      <div className="ek-shell-access-role">
        <div className="ek-shell-access-role__main">
          <Panel
            actions={
              editable && !archived ? (
                <Button
                  data-testid="role-add"
                  disabled={entries === undefined}
                  onClick={() => setDialog("add")}
                  type="button"
                >
                  Add permissions
                </Button>
              ) : undefined
            }
            title={`Permissions (${value.permissions.length})`}
          >
            {value.permissions.length === 0 ? (
              <p className="ek-shell-access-note">This role has no permissions yet.</p>
            ) : (
              [...groups.entries()]
                .sort(([a, left], [b, right]) =>
                  a === "" ? 1 : b === "" ? -1 : left.name.localeCompare(right.name),
                )
                .map(([key, group]) => (
                  <section className="ek-shell-access-group" key={key || "platform"}>
                    <h3 className="ek-shell-access-group__name">
                      <bdi>{group.name}</bdi>
                    </h3>
                    <ul className="ek-shell-access-cards">
                      {group.ids.map((id) => {
                        const entry = entries?.get(id);
                        // Only a permission that gives nothing now is badged; one whose wider
                        // version waits still gives what was approved, and says so below.
                        const wider =
                          entry !== undefined &&
                          entry.state === "active" &&
                          entry.registered &&
                          entry.awaitingReview;
                        const unavailable =
                          entry === undefined || wider
                            ? undefined
                            : entry.state === "pending_review"
                              ? "Waiting for review"
                              : entry.state === "dormant"
                                ? "Switched off"
                                : entry.registered
                                  ? undefined
                                  : "Not installed now";
                        return (
                          <li
                            className="ek-shell-access-card"
                            data-testid="role-permission"
                            key={id}
                          >
                            <div className="ek-shell-access-card__copy">
                              <span className="ek-shell-access-card__title">
                                <bdi>{describe(id)}</bdi>
                                {unavailable === undefined ? undefined : (
                                  <Badge tone="neutral">{unavailable}</Badge>
                                )}
                              </span>
                              {wider ? (
                                <span
                                  className="ek-shell-access-card__detail"
                                  data-testid="role-permission-wider"
                                >
                                  In effect as approved. A wider version is waiting for review.
                                </span>
                              ) : entry?.state === "pending_review" ? (
                                <span
                                  className="ek-shell-access-card__detail"
                                  data-testid="role-permission-suspended"
                                >
                                  Suspended: it gives nothing until it is reviewed.
                                </span>
                              ) : entry?.state === "dormant" ? (
                                <span
                                  className="ek-shell-access-card__detail"
                                  data-testid="role-permission-suspended"
                                >
                                  Switched off: it gives nothing while its module is removed.
                                </span>
                              ) : undefined}
                              {entry === undefined ? undefined : (
                                <ReviewLink
                                  target={catalogReviewTarget(entry)}
                                  testId="role-permission-review"
                                />
                              )}
                            </div>
                            {editable ? (
                              <div className="ek-shell-access-card__actions">
                                <Button
                                  aria-label={`Remove ${isolate(describe(id))} from ${isolate(value.name)}`}
                                  data-testid="role-permission-remove"
                                  onClick={() => setDialog({ remove: id })}
                                  size="sm"
                                  type="button"
                                  variant="secondary"
                                >
                                  Remove
                                </Button>
                              </div>
                            ) : undefined}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))
            )}
            {included.size > 0 ? (
              <p className="ek-shell-access-note" data-testid="role-included">
                Also included:{" "}
                {[...included.entries()]
                  .map(([id, by]) => `${describe(id)}, because of ${describe(by)}`)
                  .join("; ")}
              </p>
            ) : undefined}
          </Panel>
        </div>
        <div className="ek-shell-access-role__side">
          <Panel
            actions={
              editable ? (
                <Button
                  data-testid="role-where-change"
                  disabled={entries === undefined}
                  onClick={() => setDialog("where")}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  Change
                </Button>
              ) : undefined
            }
            title="Where it applies"
          >
            <p data-testid="role-where">{whereText(value)}</p>
            {editable ? (
              <p className="ek-shell-access-note">It can change only while nobody has this role.</p>
            ) : undefined}
          </Panel>
          {editable ? (
            <Panel title={archived ? "Archived" : "Archive"}>
              <p>
                {archived
                  ? "This role gives nothing to anyone who has it. Unarchiving makes the assignments still valid count again."
                  : "Archiving stops this role giving anything to anyone who has it. Assignments are kept. Unarchiving makes the ones still valid count again."}
              </p>
              <Button
                data-testid={archived ? "role-unarchive" : "role-archive"}
                onClick={() => setDialog(archived ? "unarchive" : "archive")}
                type="button"
                variant={archived ? "secondary" : "danger"}
              >
                {archived ? "Unarchive role" : "Archive role"}
              </Button>
            </Panel>
          ) : undefined}
        </div>
      </div>
      {dialog === "edit" ? (
        <EditRoleDialog
          onDone={() => refresh()}
          onDismiss={() => setDialog(undefined)}
          role={value}
        />
      ) : undefined}
      {dialog === "where" && entries !== undefined ? (
        <RoleWhereDialog
          catalog={entries}
          onDone={() => refresh()}
          onDismiss={() => setDialog(undefined)}
          role={value}
        />
      ) : undefined}
      {dialog === "add" && entries !== undefined ? (
        <AddPermissionsDialog
          catalog={entries}
          onDismiss={() => setDialog(undefined)}
          onDone={(message) => refresh(message)}
          role={value}
        />
      ) : undefined}
      {typeof dialog === "object" ? (
        <RoleConfirmDialog
          kind="remove"
          onDismiss={() => setDialog(undefined)}
          onDone={() => refresh()}
          permission={dialog.remove}
          permissionName={describe(dialog.remove)}
          role={value}
        />
      ) : undefined}
      {dialog === "archive" || dialog === "unarchive" ? (
        <RoleConfirmDialog
          kind={dialog}
          onDismiss={() => setDialog(undefined)}
          onDone={() => refresh()}
          role={value}
        />
      ) : undefined}
    </div>
  );
}

function EditRoleDialog(props: {
  readonly role: HostRole;
  readonly onDismiss: () => void;
  readonly onDone: () => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const [name, setName] = useState(props.role.name);
  const [description, setDescription] = useState(props.role.description);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const nameProblem = nameIssue(name);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (nameProblem !== undefined || description.length > 500 || busy) return;
    setBusy(true);
    const result = await action.run((signal) =>
      updateRole(config, props.role.id, { description, name }, signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) props.onDone();
    else setFailure(result.failure);
  };
  return (
    <Dialog
      className="ek-shell-access-dialog"
      actions={
        <>
          <Button disabled={busy} onClick={props.onDismiss} type="button" variant="secondary">
            Cancel
          </Button>
          <Button
            data-testid="role-edit-save"
            variant="primary"
            disabled={busy || nameProblem !== undefined || description.length > 500}
            form="role-edit-form"
            type="submit"
          >
            Save
          </Button>
        </>
      }
      data-testid="role-edit-dialog"
      dismissible={!busy}
      onDismiss={props.onDismiss}
      open
      title="Edit name and description"
    >
      <form
        className="ek-shell-access-form"
        id="role-edit-form"
        onSubmit={(event) => void submit(event)}
      >
        <RoleFields
          description={description}
          name={name}
          onDescription={setDescription}
          onName={setName}
        />
        <p className="ek-shell-access-note">This changes no one's access.</p>
        {failure === undefined ? undefined : (
          <FailureNotice failure={failure} testId="role-edit-failure" />
        )}
      </form>
    </Dialog>
  );
}

function nameIssue(name: string): string | undefined {
  if (name.length === 0) return "Enter a name.";
  if (name.length > 80) return "A name can be at most 80 characters.";
  if (name.trim() !== name) return "Remove the spaces at the start or end.";
  return undefined;
}

function RoleFields(props: {
  readonly name: string;
  readonly description: string;
  readonly onName: (name: string) => void;
  readonly onDescription: (description: string) => void;
}): ReactElement {
  const problem = props.name === "" ? undefined : nameIssue(props.name);
  return (
    <>
      <Field label="Name *" {...(problem === undefined ? {} : { error: problem })}>
        {(control) => (
          <TextInput
            {...control}
            data-testid="role-name-input"
            maxLength={80}
            onChange={(event) => props.onName(event.target.value)}
            value={props.name}
          />
        )}
      </Field>
      <Field
        label="Description"
        {...(props.description.length > 500
          ? { error: "The description can be at most 500 characters." }
          : { hint: "Optional. What the role is for." })}
      >
        {(control) => (
          <TextInput
            {...control}
            data-testid="role-description-input"
            onChange={(event) => props.onDescription(event.target.value)}
            value={props.description}
          />
        )}
      </Field>
    </>
  );
}

/** Where it applies: Everywhere, or one of the kinds of area every permission accepts now. Nothing is
 * preselected beyond the role's current choice, which is not offered again. */
function RoleWhereDialog(props: {
  readonly role: HostRole;
  readonly catalog: ReadonlyMap<string, HostCatalogPermission>;
  readonly onDismiss: () => void;
  readonly onDone: () => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const name = useId();
  const choices = roleScopeTypeChoices(props.role.permissions, props.catalog);
  const options = [null, ...choices].filter((type) => type !== props.role.scopeType);
  const [choice, setChoice] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (choice === undefined || busy) return;
    setBusy(true);
    const result = await action.run((signal) =>
      changeRoleScopeType(config, props.role.id, choice, signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) props.onDone();
    else setFailure(result.failure);
  };
  return (
    <Dialog
      className="ek-shell-access-dialog"
      actions={
        <>
          <Button disabled={busy} onClick={props.onDismiss} type="button" variant="secondary">
            Cancel
          </Button>
          <Button
            data-testid="role-where-save"
            variant="primary"
            disabled={busy || choice === undefined}
            form="role-where-form"
            type="submit"
          >
            Change where it applies
          </Button>
        </>
      }
      data-testid="role-where-dialog"
      dismissible={!busy}
      onDismiss={props.onDismiss}
      open
      title="Where it applies"
    >
      <form
        className="ek-shell-access-form"
        id="role-where-form"
        onSubmit={(event) => void submit(event)}
      >
        <p className="ek-shell-access-note">Now: {whereText(props.role)}.</p>
        <fieldset className="ek-shell-choice-group">
          <legend className="ek-shell-access-legend">Change to *</legend>
          <div className="ek-shell-choice-group__options">
            {options.map((type) => (
              <label
                className="ek-shell-choice"
                data-checked={choice === type ? "true" : undefined}
                key={type ?? "everywhere"}
              >
                <input
                  checked={choice === type}
                  className="ek-radio__input ek-shell-choice__input ek-focusable"
                  data-testid={`role-where-${type ?? "everywhere"}`}
                  name={name}
                  onChange={() => setChoice(type)}
                  type="radio"
                />
                <span className="ek-shell-choice__copy">
                  <span className="ek-shell-choice__label">
                    {type === null ? "Everywhere" : `In one ${type} at a time`}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <p className="ek-shell-access-note">
          Only kinds of area every permission in this role accepts now are listed. The server checks
          again when you change it.
        </p>
        {failure === undefined ? undefined : (
          <FailureNotice
            failure={failure}
            subject={{
              describe: (id) => props.catalog.get(id)?.description,
              ...(choice ? { scopeType: choice } : {}),
            }}
            testId="role-where-failure"
          />
        )}
      </form>
    </Dialog>
  );
}

/**
 * Add permissions (design §3.7): a searchable, grouped list. Each permission is its own request, one
 * record each, sent in turn; a partial failure says exactly which were added and why the others were
 * refused, and never implies one change.
 */
function AddPermissionsDialog(props: {
  readonly role: HostRole;
  readonly catalog: ReadonlyMap<string, HostCatalogPermission>;
  readonly onDismiss: () => void;
  readonly onDone: (message?: string) => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<
    | {
        readonly added: number;
        readonly refused: readonly { id: string; failure: AccessFailure }[];
      }
    | undefined
  >(undefined);
  const choices = useMemo(
    () =>
      [...props.catalog.values()]
        .filter((entry) => !props.role.permissions.includes(entry.id))
        .map((entry) => {
          const unavailable =
            catalogUnavailable(entry) ??
            (props.role.scopeType !== null &&
            !entry.acceptedScopeTypes.includes(props.role.scopeType)
              ? `Can't apply in one ${props.role.scopeType}`
              : undefined);
          return unavailable === undefined ? { entry } : { entry, unavailable };
        }),
    [props.catalog, props.role],
  );
  const add = async () => {
    if (selected.size === 0 || busy) return;
    setBusy(true);
    let added = 0;
    const refused: { id: string; failure: AccessFailure }[] = [];
    for (const id of selected) {
      const result = await action.run((signal) =>
        addRolePermission(config, props.role.id, id, signal),
      );
      if (result === undefined) {
        setBusy(false);
        return;
      }
      if (result.ok) added += 1;
      else refused.push({ failure: result.failure, id });
    }
    setBusy(false);
    if (refused.length === 0) {
      props.onDone(added === 1 ? "Added 1 permission." : `Added ${added} permissions.`);
      return;
    }
    setSelected(new Set(refused.map((entry) => entry.id)));
    setOutcome({ added, refused });
  };
  return (
    <Dialog
      className="ek-shell-access-dialog"
      actions={
        <>
          <Button
            disabled={busy}
            onClick={() =>
              outcome !== undefined && outcome.added > 0 ? props.onDone() : props.onDismiss()
            }
            type="button"
            variant="secondary"
          >
            {outcome !== undefined && outcome.added > 0 ? "Done" : "Cancel"}
          </Button>
          <Button
            data-testid="role-add-submit"
            variant="primary"
            disabled={busy || selected.size === 0}
            onClick={() => void add()}
            type="button"
          >
            {selected.size <= 1 ? "Add permission" : `Add ${selected.size} permissions`}
          </Button>
        </>
      }
      data-testid="add-permissions-dialog"
      dismissible={!busy}
      onDismiss={props.onDismiss}
      open
      title={
        <>
          Add permissions to <bdi>{props.role.name}</bdi>
        </>
      }
    >
      <p className="ek-shell-access-note">
        You can add a permission only if you have it everywhere, with no end date. The server checks
        when you add it.
      </p>
      <PermissionPicker
        catalog={props.catalog}
        choices={choices}
        disabled={busy}
        mode="several"
        onToggle={(id) =>
          setSelected((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })
        }
        selected={selected}
      />
      {outcome === undefined ? undefined : (
        <InlineNotice tone="warning">
          <span data-testid="role-add-partial" role="status">
            Added {outcome.added} of {outcome.added + outcome.refused.length}.
          </span>
          <ul className="ek-shell-access-entry__lines" data-testid="role-add-refused">
            {outcome.refused.map((entry) => (
              <li key={entry.id}>
                <bdi>
                  {(props.catalog.get(entry.id)?.description ?? entry.id).replace(/\.$/u, "")}
                </bdi>
                :{" "}
                {refusalText(entry.failure, {
                  describe: (id) => props.catalog.get(id)?.description,
                  permission: entry.id,
                  ...(props.role.scopeType === null ? {} : { scopeType: props.role.scopeType }),
                })}
                {/* A permission waiting for review keeps its message, and a reviewer gets its
                    review (design §3.12, §9), as every other refusal of it does. */}
                {suspendedRefusal(entry.failure) ? (
                  <>
                    {" "}
                    <ReviewLink
                      target={{
                        kind: "item",
                        permission: entry.failure.permission ?? entry.id,
                      }}
                      testId="role-add-refused-review"
                    />
                  </>
                ) : undefined}
              </li>
            ))}
          </ul>
        </InlineNotice>
      )}
    </Dialog>
  );
}

/** Remove a permission (plain confirmation), archive (typing the role's name), or unarchive (plain,
 * because it is the expanding edit, ADR 0091 §2). */
function RoleConfirmDialog(props: {
  readonly kind: "remove" | "archive" | "unarchive";
  readonly role: HostRole;
  readonly permission?: string;
  readonly permissionName?: string;
  readonly onDismiss: () => void;
  readonly onDone: () => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    const result = await action.run<unknown>((signal) =>
      props.kind === "remove"
        ? removeRolePermission(config, props.role.id, props.permission as string, signal)
        : setRoleArchived(config, props.role.id, props.kind === "archive", signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) props.onDone();
    else setFailure(result.failure);
  };
  const copy =
    props.kind === "remove"
      ? {
          confirm: "Remove permission",
          description: `Remove “${isolate(props.permissionName ?? "")}” from ${isolate(props.role.name)}? Everyone with this role loses it at once, unless something else gives it to them.`,
          title: "Remove permission?",
        }
      : props.kind === "archive"
        ? {
            confirm: "Archive role",
            description: `Archive ${isolate(props.role.name)}? Everyone who has it stops getting its permissions at once. Their assignments are kept. Unarchiving makes the ones still valid count again.`,
            title: "Archive role?",
          }
        : {
            confirm: "Unarchive role",
            description: `Unarchive ${isolate(props.role.name)}? Assignments of it that are still valid give its permissions again at once. Expired or removed assignments, and permissions waiting for review, stay off.`,
            title: "Unarchive role?",
          };
  return (
    <ConfirmationDialog
      busy={busy}
      confirmLabel={copy.confirm}
      data-testid={`role-${props.kind}-dialog`}
      description={copy.description}
      onCancel={props.onDismiss}
      onConfirm={() => void confirm()}
      open
      title={copy.title}
      tone={props.kind === "unarchive" ? "default" : "destructive"}
      {...(props.kind === "archive"
        ? {
            requiredPhrase: props.role.name,
            requiredPhraseLabel: `Type “${isolate(props.role.name)}” to confirm.`,
          }
        : {})}
    >
      {failure === undefined ? undefined : (
        <FailureNotice
          failure={failure}
          subject={props.permission === undefined ? {} : { permission: props.permission }}
          testId="role-confirm-failure"
        />
      )}
    </ConfirmationDialog>
  );
}

// ----- A new role (design §3.8) ----------------------------------------------------------------------

export function NewRolePage(props: { readonly back: PageHeaderBack }): ReactElement {
  const { config, history } = useAccessEnvironment();
  const action = useAction();
  const catalog = useCatalog();
  const radios = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [where, setWhere] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const types = catalog.state.kind === "ready" ? roleScopeTypeChoices([], catalog.state.value) : [];
  const ready =
    nameIssue(name) === undefined && description.length <= 500 && where !== undefined && !busy;
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || where === undefined) return;
    setBusy(true);
    const result = await action.run((signal) =>
      createRole(config, { description, name, scopeType: where }, signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) {
      history.push(dashboardPath({ kind: "access-role", roleId: result.value.id }));
    } else {
      setFailure(result.failure);
    }
  };
  return (
    <div className="ek-shell-access-page" data-testid="new-role-page">
      <PageHeader
        back={props.back}
        description="Name the role, and say where it applies. You add its permissions next."
        title="New role"
      />
      <form
        className="ek-shell-access-form ek-shell-access-form--page"
        onSubmit={(event) => void create(event)}
      >
        <RoleFields
          description={description}
          name={name}
          onDescription={setDescription}
          onName={setName}
        />
        <fieldset className="ek-shell-choice-group" data-testid="new-role-where">
          <legend className="ek-shell-access-legend">Where it applies *</legend>
          <div className="ek-shell-choice-group__options">
            {[null, ...types].map((type) => (
              <label
                className="ek-shell-choice"
                data-checked={where === type ? "true" : undefined}
                key={type ?? "everywhere"}
              >
                <input
                  checked={where === type}
                  className="ek-radio__input ek-shell-choice__input ek-focusable"
                  data-testid={`new-role-where-${type ?? "everywhere"}`}
                  name={radios}
                  onChange={() => setWhere(type)}
                  type="radio"
                />
                <span className="ek-shell-choice__copy">
                  <span className="ek-shell-choice__label">
                    {type === null ? "Everywhere" : `In one ${type} at a time`}
                  </span>
                  <span className="ek-shell-choice__description">
                    {type === null
                      ? "Whoever has it gets its permissions everywhere."
                      : `Each assignment is in one ${type}, chosen when it is assigned.`}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {catalog.state.kind === "failed" ? (
          <FailureNotice failure={catalog.state.failure} testId="catalog-failure" tone="warning" />
        ) : undefined}
        {failure === undefined ? undefined : (
          <FailureNotice failure={failure} testId="new-role-failure" />
        )}
        <div>
          <Button data-testid="new-role-create" variant="primary" disabled={!ready} type="submit">
            Create role
          </Button>
        </div>
      </form>
    </div>
  );
}
