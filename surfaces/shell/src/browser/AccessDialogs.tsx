import {
  Button,
  ConfirmationDialog,
  Dialog,
  Field,
  InlineNotice,
  SelectMenu,
  TextInput,
} from "@ekklesia/ui";
import { type FormEvent, Fragment, type ReactElement, useId, useMemo, useState } from "react";
import {
  type AccessFailure,
  assignRole,
  changeGrantExpiry,
  changeRoleAssignmentExpiry,
  GRANTS_MANAGE_PERMISSION,
  giveGrant,
  type HostCatalogPermission,
  type HostGrant,
  type HostRole,
  type HostRoleAssignment,
  loadScopeChoices,
  type ManagementPermission,
  ROLES_ASSIGN_PERMISSION,
  revokeGrant,
  revokeRoleAssignment,
} from "../access-protocol.js";
import { isolate, type RefusalSubject } from "./access-copy.js";
import {
  FailureNotice,
  ReviewLink,
  type ReviewTarget,
  useAccessEnvironment,
  useAction,
  useLoad,
} from "./access-shared.js";
import {
  EXPIRY_PRESET_LABEL,
  EXPIRY_PRESETS,
  type ExpiryPreset,
  endDateTime,
  presetEnd,
  wallInputs,
} from "./access-time.js";
import { moduleOf } from "./access-view.js";
import { opensPermissionReview } from "./settings-catalog.js";

/**
 * The dialogs that give, change, and remove access (ADR 0097 design §3.9–§3.11).
 *
 * **Nothing here silently broadens authorization** (ADR 0097 §8, design §3.9, the maintainer's
 * requirement):
 * - nothing in "Where" is preselected;
 * - Everywhere is offered only when the scope-choice route answers `everywhere: true`, for **this**
 *   operation's management permission (`roles.assign` for roles, `grants.manage` for grants), and
 *   choosing it is deliberate: its label states its effect, the button names it, and for something
 *   that can apply in one area a warning repeats it;
 * - no failure, omission, or undiscoverable area ever selects or suggests Everywhere;
 * - the four limits on "Where" are told apart.
 *
 * Every change is still decided by the server (ADR 0091, ADR 0095 §4); a refusal keeps the dialog
 * open with its message. Nothing retries by itself.
 */

// ----- Where (design §3.9) -------------------------------------------------------------------------

export type WhereChoice =
  | { readonly kind: "everywhere" }
  | { readonly kind: "scope"; readonly scope: string; readonly label: string };

type WhereRadio = "one" | "everywhere" | undefined;

const NO_AREA = "";

/**
 * "Where": one area of a kind the role or permission can apply in, or deliberately everywhere.
 * `scopeTypes` is the role's one scope type, or the permission's **accepted** scope types (never its
 * approved ones, design §7.5), or none. Its caller keys it by `subject`, so a new role or permission
 * starts again with nothing chosen, and an answer for an earlier one is dropped.
 */
export function WhereField(props: {
  readonly management: ManagementPermission;
  readonly subject: string;
  readonly what: "role" | "permission";
  readonly scopeTypes: readonly string[];
  readonly onChange: (choice: WhereChoice | undefined) => void;
  readonly disabled?: boolean;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const { management, onChange, subject } = props;
  // One kind of area is that kind; several are chosen first. The caller keys this field by its
  // subject, so a new role or permission starts again with nothing chosen.
  const [type, setType] = useState<string | undefined>(
    props.scopeTypes.length === 1 ? props.scopeTypes[0] : undefined,
  );
  const [radio, setRadio] = useState<WhereRadio>(undefined);
  const [area, setArea] = useState(NO_AREA);
  const fieldsetId = useId();

  const hasTypes = props.scopeTypes.length > 0;
  const loadKey = hasTypes
    ? type === undefined
      ? undefined
      : `${management}|${subject}|${type}`
    : `${management}|${subject}|-`;
  const { reload, state } = useLoad(loadKey, (signal) =>
    loadScopeChoices(config, management, hasTypes ? type : undefined, signal),
  );

  const choose = (next: WhereRadio, nextArea = area) => {
    setRadio(next);
    setArea(nextArea);
    if (next === "everywhere") {
      onChange({ kind: "everywhere" });
      return;
    }
    if (next === "one" && state.kind === "ready") {
      const chosen = state.value.scopes.find((choice) => choice.scope === nextArea);
      onChange(
        chosen === undefined
          ? undefined
          : { kind: "scope", label: chosen.label, scope: chosen.scope },
      );
      return;
    }
    onChange(undefined);
  };

  const typeName = type ?? "area";
  const thing = props.what === "role" ? "role" : "permission";
  return (
    <fieldset
      aria-describedby={`${fieldsetId}-note`}
      className="ek-shell-access-where"
      data-testid="where-field"
      disabled={props.disabled}
    >
      <legend className="ek-shell-access-legend">Where *</legend>
      {hasTypes && props.scopeTypes.length > 1 ? (
        <Field label="Kind of area">
          {(control) => (
            <SelectMenu
              {...control}
              data-testid="where-kind"
              onChange={(value) => {
                setType(value === "" ? undefined : value);
                setRadio(undefined);
                setArea(NO_AREA);
                onChange(undefined);
              }}
              options={[
                { label: "Choose a kind of area", value: "" },
                ...props.scopeTypes.map((scopeType) => ({ label: scopeType, value: scopeType })),
              ]}
              value={type ?? ""}
            />
          )}
        </Field>
      ) : undefined}
      <p className="ek-shell-access-note" id={`${fieldsetId}-note`}>
        {hasTypes
          ? "Only areas you manage access in, and whose names you can see, are listed."
          : `This ${thing} has no areas of its own: it applies everywhere.`}
      </p>
      {loadKey === undefined ? undefined : state.kind === "loading" || state.kind === "idle" ? (
        <p className="ek-shell-access-note" data-testid="where-loading" role="status">
          Checking where you can give this…
        </p>
      ) : state.kind === "failed" ? (
        state.failure.code === "SCOPE_COVERAGE_UNAVAILABLE" ? (
          // Coverage can't be determined: nothing is offered in its place, Everywhere included.
          <InlineNotice tone="warning">
            <span data-testid="where-coverage-unavailable">
              The areas you manage can't be worked out right now, so none can be chosen. Try again
              later.
            </span>{" "}
            <Button
              data-testid="where-retry"
              onClick={reload}
              size="sm"
              type="button"
              variant="secondary"
            >
              Try again
            </Button>
          </InlineNotice>
        ) : (
          <FailureNotice failure={state.failure} testId="where-failure">
            {" "}
            <Button
              data-testid="where-retry"
              onClick={reload}
              size="sm"
              type="button"
              variant="secondary"
            >
              Try again
            </Button>
          </FailureNotice>
        )
      ) : (
        <div className="ek-shell-choice-group__options">
          {hasTypes ? (
            <>
              <label
                className="ek-shell-choice"
                data-checked={radio === "one" ? "true" : undefined}
              >
                <input
                  checked={radio === "one"}
                  className="ek-radio__input ek-shell-choice__input ek-focusable"
                  data-testid="where-one"
                  disabled={state.value.scopes.length === 0}
                  name={`${fieldsetId}-where`}
                  onChange={() => choose("one")}
                  type="radio"
                />
                <span className="ek-shell-choice__copy">
                  <span className="ek-shell-choice__label">In one {typeName}</span>
                  {state.value.scopes.length === 0 ? (
                    <span
                      className="ek-shell-choice__description"
                      data-testid="where-one-unavailable"
                    >
                      {state.value.everywhere
                        ? "The area you want can't be chosen in Settings yet. Settings can only list areas for people who manage access in particular areas."
                        : "There's no area of this kind that you manage access in and whose name you can see."}
                    </span>
                  ) : undefined}
                </span>
              </label>
              {radio === "one" && state.value.scopes.length > 0 ? (
                <Field label={`Which ${typeName}`}>
                  {(control) => (
                    <SelectMenu
                      {...control}
                      data-testid="where-area"
                      onChange={(value) => choose("one", value)}
                      options={[
                        { label: "Choose an area", value: NO_AREA },
                        ...state.value.scopes.map((choice) => ({
                          label: choice.label,
                          value: choice.scope,
                        })),
                      ]}
                      value={area}
                    />
                  )}
                </Field>
              ) : undefined}
            </>
          ) : undefined}
          {state.value.everywhere ? (
            <label
              className="ek-shell-choice"
              data-checked={radio === "everywhere" ? "true" : undefined}
            >
              <input
                checked={radio === "everywhere"}
                className="ek-radio__input ek-shell-choice__input ek-focusable"
                data-testid="where-everywhere"
                name={`${fieldsetId}-where`}
                onChange={() => choose("everywhere")}
                type="radio"
              />
              <span className="ek-shell-choice__copy">
                <span className="ek-shell-choice__label">Everywhere</span>
                <span className="ek-shell-choice__description">
                  {hasTypes
                    ? `In every ${typeName}, not one.`
                    : `Everywhere this ${thing} applies.`}
                </span>
              </span>
            </label>
          ) : hasTypes ? undefined : (
            <p className="ek-shell-access-note" data-testid="where-scoped-only">
              This {thing} applies everywhere, and you manage access only in some areas, so you
              can't {props.what === "role" ? "assign it" : "give it"} here.
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

// ----- Ends (design §3.9, DESIGN.md §10.5) --------------------------------------------------------

export type EndChoice =
  | { readonly kind: "chosen"; readonly end: Date | null }
  | { readonly kind: "invalid"; readonly reason: string }
  | undefined;

/**
 * When access ends: No end, In 24 hours, In 7 days, Through Sunday, or a date and time, in the
 * viewer's time zone, which is shown. The end is computed from the moment it is chosen, to the whole
 * second, and displayed before anything is sent.
 */
export function EndField(props: {
  readonly initial: ExpiryPreset | undefined;
  readonly start?: Date | null;
  readonly onChange: (choice: EndChoice) => void;
  readonly disabled?: boolean;
}): ReactElement {
  const { locale, now, timeZone } = useAccessEnvironment();
  const name = useId();
  const [preset, setPreset] = useState<ExpiryPreset | undefined>(props.initial);
  const [startInputs] = useState(() =>
    wallInputs(props.start ?? new Date(now().getTime() + 24 * 3_600_000), timeZone),
  );
  const [date, setDate] = useState(startInputs.date);
  const [time, setTime] = useState(startInputs.time);
  const { onChange } = props;
  const evaluate = (choice: ExpiryPreset | undefined, day: string, clock: string) => {
    const at = now();
    const end =
      choice === undefined
        ? undefined
        : presetEnd(choice, at, timeZone, { date: day, time: clock });
    const problem =
      choice === "custom" && end === undefined
        ? "Choose a real date and time."
        : end instanceof Date && end.getTime() <= at.getTime()
          ? "Choose a time in the future."
          : undefined;
    return { end, problem };
  };
  // What is shown is exactly what was last reported: both are computed once, at the moment of the
  // change, so the summary can never drift from the end that will be sent.
  const [shown, setShown] = useState(() =>
    evaluate(props.initial, startInputs.date, startInputs.time),
  );
  /** Each change reports the end it now means, computed at the moment it is made. */
  const change = (choice: ExpiryPreset | undefined, day: string, clock: string) => {
    setPreset(choice);
    setDate(day);
    setTime(clock);
    const next = evaluate(choice, day, clock);
    setShown(next);
    onChange(
      choice === undefined
        ? undefined
        : next.problem !== undefined
          ? { kind: "invalid", reason: next.problem }
          : { end: next.end ?? null, kind: "chosen" },
    );
  };
  const { end, problem } = shown;
  return (
    <fieldset className="ek-shell-access-ends" data-testid="end-field" disabled={props.disabled}>
      <legend className="ek-shell-access-legend">Ends</legend>
      <div className="ek-shell-access-ends__options">
        {EXPIRY_PRESETS.map((value) => (
          <label
            className="ek-shell-choice"
            data-checked={preset === value ? "true" : undefined}
            key={value}
          >
            <input
              checked={preset === value}
              className="ek-radio__input ek-shell-choice__input ek-focusable"
              data-testid={`end-${value}`}
              name={name}
              onChange={() => change(value, date, time)}
              type="radio"
            />
            <span className="ek-shell-choice__copy">
              <span className="ek-shell-choice__label">{EXPIRY_PRESET_LABEL[value]}</span>
            </span>
          </label>
        ))}
      </div>
      {preset === "custom" ? (
        <div className="ek-shell-access-ends__custom">
          <Field label="Date">
            {(control) => (
              <TextInput
                {...control}
                data-testid="end-date"
                onChange={(event) => change(preset, event.target.value, time)}
                type="date"
                value={date}
              />
            )}
          </Field>
          <Field label="Time">
            {(control) => (
              <TextInput
                {...control}
                data-testid="end-time"
                onChange={(event) => change(preset, date, event.target.value)}
                type="time"
                value={time}
              />
            )}
          </Field>
        </div>
      ) : undefined}
      <p className="ek-shell-access-note" data-testid="end-summary" role="status">
        {preset === undefined
          ? `Your time zone: ${timeZone}.`
          : (problem ??
            (end === null || end === undefined
              ? "No end date."
              : `Ends ${endDateTime(end, timeZone, locale)} (your time zone: ${timeZone}).`))}
      </p>
    </fieldset>
  );
}

// ----- Choosing permissions (design §3.7, §3.10) ---------------------------------------------------

export interface PermissionChoice {
  readonly entry: HostCatalogPermission;
  /** Why it can't be chosen here, if it can't. */
  readonly unavailable?: string;
}

/** Why a catalog permission can't be given or added at all now: waiting for review, switched off,
 * not installed, or with a wider version waiting for review (design §3.7, §7.5). The catalog's own
 * state, never a guess. Only `pending_review` and `dormant` give nothing; a permission whose wider
 * version waits still gives what was approved, and says so. */
export function catalogUnavailable(entry: HostCatalogPermission): string | undefined {
  if (entry.state === "pending_review") {
    return "Waiting for review: it gives nothing until it is reviewed";
  }
  if (entry.state === "dormant") {
    return "Switched off: its module was removed";
  }
  if (!entry.registered) {
    return "Not installed now";
  }
  if (entry.awaitingReview) {
    // Still in effect as approved: only adding it waits, as the design keeps it (§7.5).
    return "A wider version is waiting for review, so it can't be chosen now. What was approved still applies";
  }
  return undefined;
}

/** The review a catalog entry waits for, if it waits for one (design §9): switched off, waiting
 * for review, or with a wider version waiting. Each is a review item under its own id. */
export function catalogReviewTarget(entry: HostCatalogPermission): ReviewTarget | undefined {
  return entry.state === "pending_review" || entry.state === "dormant" || entry.awaitingReview
    ? { kind: "item", permission: entry.id }
    : undefined;
}

/**
 * A searchable, grouped list of permissions from the catalog: one to choose (radios) or several
 * (checkboxes). The filter text stays in this dialog's memory. Each shows its description, its
 * module, and what it includes; one that can't be chosen says why.
 */
export function PermissionPicker(props: {
  readonly mode: "one" | "several";
  readonly choices: readonly PermissionChoice[];
  readonly catalog: ReadonlyMap<string, HostCatalogPermission>;
  readonly selected: ReadonlySet<string>;
  readonly onToggle: (permissionId: string) => void;
  readonly disabled?: boolean;
}): ReactElement {
  const { moduleName, settings } = useAccessEnvironment();
  const reviewer = opensPermissionReview(settings);
  const [filter, setFilter] = useState("");
  const name = useId();
  const needle = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    const byModule = new Map<string, { name: string; choices: PermissionChoice[] }>();
    for (const choice of props.choices) {
      const haystack = `${choice.entry.description} ${choice.entry.id}`.toLowerCase();
      if (needle !== "" && !haystack.includes(needle)) {
        continue;
      }
      const module = moduleOf(choice.entry.id, { catalog: props.catalog, moduleName });
      const group = byModule.get(module.key) ?? { choices: [], name: module.name };
      group.choices.push(choice);
      byModule.set(module.key, group);
    }
    return [...byModule.entries()]
      .sort(([a, left], [b, right]) =>
        a === "" ? 1 : b === "" ? -1 : left.name.localeCompare(right.name),
      )
      .map(([key, group]) => ({
        ...group,
        choices: group.choices.sort((left, right) =>
          left.entry.description.localeCompare(right.entry.description),
        ),
        key,
      }));
  }, [needle, props.catalog, props.choices, moduleName]);
  return (
    <div className="ek-shell-access-picker" data-testid="permission-picker">
      <Field label="Filter permissions">
        {(control) => (
          <TextInput
            {...control}
            autoComplete="off"
            data-testid="permission-filter"
            onChange={(event) => setFilter(event.target.value)}
            spellCheck={false}
            type="search"
            value={filter}
          />
        )}
      </Field>
      <div className="ek-shell-access-picker__list">
        {groups.length === 0 ? (
          <p className="ek-shell-access-note">Nothing matches “{filter}”.</p>
        ) : (
          groups.map((group) => (
            <fieldset className="ek-shell-access-picker__group" key={group.key}>
              <legend className="ek-shell-access-picker__module">{group.name}</legend>
              {group.choices.map((choice) => {
                const checked = props.selected.has(choice.entry.id);
                const includes = choice.entry.implies
                  .map((id) => props.catalog.get(id)?.description)
                  .filter((description): description is string => description !== undefined);
                const review =
                  !reviewer || choice.unavailable === undefined
                    ? undefined
                    : catalogReviewTarget(choice.entry);
                return (
                  <Fragment key={choice.entry.id}>
                    <label
                      className="ek-shell-choice"
                      data-checked={checked ? "true" : undefined}
                      data-testid={`permission-${choice.entry.id}`}
                    >
                      <input
                        checked={checked}
                        className={`${props.mode === "one" ? "ek-radio__input" : "ek-checkbox__input"} ek-shell-choice__input ek-focusable`}
                        disabled={props.disabled === true || choice.unavailable !== undefined}
                        name={name}
                        onChange={() => props.onToggle(choice.entry.id)}
                        type={props.mode === "one" ? "radio" : "checkbox"}
                      />
                      <span className="ek-shell-choice__copy">
                        <span className="ek-shell-choice__label" dir="auto">
                          {choice.entry.description}
                        </span>
                        {includes.length > 0 ? (
                          <span className="ek-shell-choice__description">
                            Includes: {includes.join(" · ")}
                          </span>
                        ) : undefined}
                        {choice.unavailable === undefined ? undefined : (
                          <span
                            className="ek-shell-choice__description"
                            data-testid="permission-unavailable"
                          >
                            {choice.unavailable}
                          </span>
                        )}
                      </span>
                    </label>
                    {review === undefined ? undefined : (
                      // Beside the entry, never inside its label: a link is not part of a choice.
                      <p className="ek-shell-choice__review">
                        <ReviewLink target={review} testId="permission-review-link" />
                      </p>
                    )}
                  </Fragment>
                );
              })}
            </fieldset>
          ))
        )}
      </div>
    </div>
  );
}

/** What a role or permission can contribute (design §3.9): its permissions by description, with what
 * they include, from the catalog. Never a promise of effective access. */
export function ContributionSummary(props: {
  readonly accountName: string;
  readonly permissions: readonly string[];
  readonly catalog: ReadonlyMap<string, HostCatalogPermission> | undefined;
  readonly what: "role" | "grant";
}): ReactElement | null {
  if (props.permissions.length === 0) {
    return null;
  }
  const describe = (id: string) => props.catalog?.get(id)?.description;
  const direct = new Set(props.permissions);
  const included = new Set<string>();
  const queue = [...props.permissions];
  while (queue.length > 0) {
    const next = queue.shift() as string;
    for (const implied of props.catalog?.get(next)?.implies ?? []) {
      if (!direct.has(implied) && !included.has(implied)) {
        included.add(implied);
        queue.push(implied);
      }
    }
  }
  const named = (ids: Iterable<string>) =>
    [...ids].map((id) => describe(id) ?? "a permission that isn't installed now").join(" · ");
  return (
    <div className="ek-shell-access-summary" data-testid="contribution-summary">
      <p className="ek-shell-access-summary__line">
        This {props.what === "role" ? "role" : "access"} can give <bdi>{props.accountName}</bdi>:{" "}
        {named(props.permissions)}
        {included.size > 0 ? ` (and included: ${named(included)})` : ""}
      </p>
      <p className="ek-shell-access-note">
        What <bdi>{props.accountName}</bdi> can actually do also depends on their Account, on each
        permission's state, and on where it applies.
      </p>
    </div>
  );
}

// ----- Assign a role, and give access directly (design §3.9, §3.10) ---------------------------------

/** The warning before giving anything to an Account known to be deactivated (ADR 0097 §6). */
function DeactivatedWarning(props: {
  readonly accountName: string;
  readonly thing: string;
}): ReactElement {
  return (
    <InlineNotice tone="warning">
      <span data-testid="deactivated-warning">
        <bdi>{props.accountName}</bdi>'s Account is deactivated. {props.thing} does nothing until a
        host operator reactivates it, and then only if it is still valid.
      </span>
    </InlineNotice>
  );
}

export function AssignRoleDialog(props: {
  readonly open: boolean;
  readonly accountId: string;
  readonly accountName: string;
  readonly deactivated: boolean | undefined;
  readonly roles: readonly HostRole[];
  readonly catalog: ReadonlyMap<string, HostCatalogPermission> | undefined;
  readonly onDismiss: () => void;
  readonly onAssigned: (assignment: HostRoleAssignment) => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const [roleId, setRoleId] = useState("");
  const [where, setWhere] = useState<WhereChoice | undefined>(undefined);
  const [end, setEnd] = useState<EndChoice>({ end: null, kind: "chosen" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const assignable = props.roles.filter((role) => role.archivedAt === null);
  const role = assignable.find((candidate) => candidate.id === roleId);
  const everywhere = where?.kind === "everywhere";
  const ready = role !== undefined && where !== undefined && end?.kind === "chosen" && !busy;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    // Checked again here: Enter in a field submits even while the button is disabled.
    if (role === undefined || where === undefined || end?.kind !== "chosen" || busy) {
      return;
    }
    setBusy(true);
    setFailure(undefined);
    const result = await action.run((signal) =>
      assignRole(
        config,
        {
          expiresAt: end.end,
          roleId: role.id,
          scope: where.kind === "scope" ? where.scope : null,
          userId: props.accountId,
        },
        signal,
      ),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) {
      props.onAssigned(result.value);
    } else {
      setFailure(result.failure);
    }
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
            data-testid="assign-submit"
            variant="primary"
            disabled={!ready}
            form="assign-role-form"
            type="submit"
          >
            {everywhere ? "Assign everywhere" : "Assign role"}
          </Button>
        </>
      }
      data-testid="assign-role-dialog"
      dismissible={!busy}
      onDismiss={props.onDismiss}
      open={props.open}
      title={
        <>
          Assign a role to <bdi>{props.accountName}</bdi>
        </>
      }
    >
      <form
        className="ek-shell-access-form"
        id="assign-role-form"
        onSubmit={(event) => void submit(event)}
      >
        <Field label="Role *">
          {(control) => (
            <SelectMenu
              {...control}
              data-testid="assign-role"
              disabled={busy}
              onChange={(value) => {
                setRoleId(value);
                setWhere(undefined);
                setFailure(undefined);
              }}
              options={[
                { label: "Choose a role", value: "" },
                ...assignable.map((candidate) => ({ label: candidate.name, value: candidate.id })),
              ]}
              value={roleId}
            />
          )}
        </Field>
        {role === undefined ? undefined : (
          <WhereField
            disabled={busy}
            key={role.id}
            management={ROLES_ASSIGN_PERMISSION}
            onChange={setWhere}
            scopeTypes={role.scopeType === null ? [] : [role.scopeType]}
            subject={role.id}
            what="role"
          />
        )}
        <EndField disabled={busy} initial="none" onChange={setEnd} />
        {role === undefined ? undefined : (
          <ContributionSummary
            accountName={props.accountName}
            catalog={props.catalog}
            permissions={role.permissions}
            what="role"
          />
        )}
        {everywhere && role?.scopeType !== null && role !== undefined ? (
          <InlineNotice tone="warning">
            <span data-testid="everywhere-warning">
              This gives the role in every {role.scopeType}, not just one.
            </span>
          </InlineNotice>
        ) : undefined}
        {props.deactivated === true ? (
          <DeactivatedWarning accountName={props.accountName} thing="This role" />
        ) : undefined}
        <p className="ek-shell-access-note">
          The server checks that you can give this role here when you assign it.
        </p>
        {failure === undefined ? undefined : (
          <FailureNotice
            failure={failure}
            subject={{
              accountName: props.accountName,
              describe: (id) => props.catalog?.get(id)?.description,
              ...(role?.scopeType ? { scopeType: role.scopeType } : {}),
            }}
            testId="assign-failure"
          />
        )}
      </form>
    </Dialog>
  );
}

export function GiveAccessDialog(props: {
  readonly open: boolean;
  readonly accountId: string;
  readonly accountName: string;
  readonly deactivated: boolean | undefined;
  readonly catalog: ReadonlyMap<string, HostCatalogPermission>;
  readonly onDismiss: () => void;
  readonly onGiven: (grant: HostGrant) => void;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const [permission, setPermission] = useState<string | undefined>(undefined);
  const [where, setWhere] = useState<WhereChoice | undefined>(undefined);
  const [end, setEnd] = useState<EndChoice>({ end: null, kind: "chosen" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const entry = permission === undefined ? undefined : props.catalog.get(permission);
  const choices = useMemo(
    () =>
      [...props.catalog.values()]
        .filter((candidate) => candidate.state !== "dormant" || candidate.registered)
        .map((candidate) => {
          const unavailable = catalogUnavailable(candidate);
          return unavailable === undefined
            ? { entry: candidate }
            : { entry: candidate, unavailable };
        }),
    [props.catalog],
  );
  const everywhere = where?.kind === "everywhere";
  const ready = entry !== undefined && where !== undefined && end?.kind === "chosen" && !busy;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (entry === undefined || where === undefined || end?.kind !== "chosen" || busy) {
      return;
    }
    setBusy(true);
    setFailure(undefined);
    const result = await action.run((signal) =>
      giveGrant(
        config,
        {
          expiresAt: end.end,
          permission: entry.id,
          scope: where.kind === "scope" ? where.scope : null,
          userId: props.accountId,
        },
        signal,
      ),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) {
      props.onGiven(result.value);
    } else {
      setFailure(result.failure);
    }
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
            data-testid="give-submit"
            variant="primary"
            disabled={!ready}
            form="give-access-form"
            type="submit"
          >
            {everywhere ? "Give everywhere" : "Give access"}
          </Button>
        </>
      }
      data-testid="give-access-dialog"
      dismissible={!busy}
      onDismiss={props.onDismiss}
      open={props.open}
      title={
        <>
          Give <bdi>{props.accountName}</bdi> access directly
        </>
      }
    >
      <form
        className="ek-shell-access-form"
        id="give-access-form"
        onSubmit={(event) => void submit(event)}
      >
        <PermissionPicker
          catalog={props.catalog}
          choices={choices}
          disabled={busy}
          mode="one"
          onToggle={(id) => {
            setPermission(id);
            setWhere(undefined);
            setFailure(undefined);
          }}
          selected={new Set(permission === undefined ? [] : [permission])}
        />
        {entry === undefined ? undefined : (
          <WhereField
            disabled={busy}
            key={entry.id}
            management={GRANTS_MANAGE_PERMISSION}
            onChange={setWhere}
            scopeTypes={entry.acceptedScopeTypes}
            subject={entry.id}
            what="permission"
          />
        )}
        <EndField disabled={busy} initial="none" onChange={setEnd} />
        {entry === undefined ? undefined : (
          <ContributionSummary
            accountName={props.accountName}
            catalog={props.catalog}
            permissions={[entry.id]}
            what="grant"
          />
        )}
        {everywhere && entry !== undefined && entry.acceptedScopeTypes.length > 0 ? (
          <InlineNotice tone="warning">
            <span data-testid="everywhere-warning">
              This gives “{entry.description}” everywhere, not just in one area.
            </span>
          </InlineNotice>
        ) : undefined}
        {props.deactivated === true && entry !== undefined ? (
          <DeactivatedWarning
            accountName={props.accountName}
            thing={`“${isolate(entry.description)}”`}
          />
        ) : undefined}
        <p className="ek-shell-access-note">
          The server checks that you can give this here when you give it.
        </p>
        {failure === undefined ? undefined : (
          <FailureNotice
            failure={failure}
            subject={{
              accountName: props.accountName,
              describe: (id) => props.catalog.get(id)?.description,
              ...(entry === undefined ? {} : { permission: entry.id }),
            }}
            testId="give-failure"
          />
        )}
      </form>
    </Dialog>
  );
}

// ----- Change the end, and remove (design §3.11) ---------------------------------------------------

export function ChangeEndDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly current: Date | null;
  readonly target: { readonly kind: "assignment" | "grant"; readonly id: string };
  readonly onDismiss: () => void;
  readonly onChanged: () => void;
  readonly onGone: () => void;
  readonly subject: RefusalSubject;
}): ReactElement {
  const { config, locale, timeZone } = useAccessEnvironment();
  const action = useAction();
  const [end, setEnd] = useState<EndChoice>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const longer =
    end?.kind === "chosen" &&
    (end.end === null
      ? props.current !== null
      : props.current !== null && end.end.getTime() > props.current.getTime());

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (end?.kind !== "chosen" || busy) {
      return;
    }
    setBusy(true);
    setFailure(undefined);
    const result = await action.run<unknown>((signal) =>
      props.target.kind === "assignment"
        ? changeRoleAssignmentExpiry(config, props.target.id, end.end, signal)
        : changeGrantExpiry(config, props.target.id, end.end, signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) {
      props.onChanged();
    } else if (result.failure.status === 404) {
      props.onGone();
    } else {
      setFailure(result.failure);
    }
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
            data-testid="change-end-submit"
            variant="primary"
            disabled={end?.kind !== "chosen" || busy}
            form="change-end-form"
            type="submit"
          >
            Change end
          </Button>
        </>
      }
      data-testid="change-end-dialog"
      dismissible={!busy}
      onDismiss={props.onDismiss}
      open={props.open}
      title={props.title}
    >
      <form
        className="ek-shell-access-form"
        id="change-end-form"
        onSubmit={(event) => void submit(event)}
      >
        <p className="ek-shell-access-note" data-testid="change-end-current">
          {props.current === null
            ? "Now: no end date."
            : `Now: ends ${endDateTime(props.current, timeZone, locale)}.`}
        </p>
        <EndField
          disabled={busy}
          initial={undefined}
          onChange={setEnd}
          {...(props.current === null ? {} : { start: props.current })}
        />
        {longer ? (
          <InlineNotice tone="info">
            <span data-testid="change-end-longer">
              Giving it for longer counts as giving it again, so your own access must last at least
              as long.
            </span>
          </InlineNotice>
        ) : undefined}
        {failure === undefined ? undefined : (
          <FailureNotice failure={failure} subject={props.subject} testId="change-end-failure" />
        )}
      </form>
    </Dialog>
  );
}

/** Whether a role or permission includes managing access (ADR 0091 §1), by the catalog's own
 * classification. `unknown` when the role or the catalog can't be read: it is never treated as less
 * than administrative, and never described as either. */
export type AccessClassification = "administrative" | "ordinary" | "unknown";

export type RemovalTarget =
  | {
      readonly kind: "assignment";
      readonly assignment: HostRoleAssignment;
      readonly roleName: string;
      /** The role's definition was read, so `roleName` is its real name. */
      readonly roleKnown: boolean;
    }
  | {
      readonly kind: "grant";
      readonly grant: HostGrant;
      readonly description: string;
      /** The catalog described the permission, so `description` is its own. */
      readonly described: boolean;
    };

/**
 * What to type to remove something that includes, or may include, managing access. Never empty:
 * - **a role:** its exact name, punctuation and all ("Media team." asks for "Media team.");
 * - **a permission:** its description, which is a sentence, without its final stop;
 * - **unread:** a role whose definition can't be read asks for "Remove this role", and a permission
 *   the catalog can't describe for its identifier.
 */
export function removalPhrase(target: RemovalTarget): string {
  const phrase =
    target.kind === "assignment"
      ? target.roleKnown
        ? target.roleName
        : "Remove this role"
      : target.described
        ? target.description.trim().replace(/\.$/u, "").trim() || target.description
        : target.grant.permission;
  return phrase.trim() === "" ? "Remove" : phrase;
}

/**
 * Removing a role assignment or a direct grant (design §3.11): an in-product confirmation, with a
 * phrase to type when it includes managing access (administrative, ADR 0091 §1), as the catalog
 * classifies it. When the classification can't be read, typing is required too, and the dialog says
 * that it can't be checked rather than calling it either.
 */
export function RemoveAccessDialog(props: {
  readonly open: boolean;
  readonly accountName: string;
  readonly target: RemovalTarget;
  readonly classification: AccessClassification;
  readonly onDismiss: () => void;
  readonly onRemoved: () => void;
  readonly onGone: () => void;
  readonly subject: RefusalSubject;
}): ReactElement {
  const { config } = useAccessEnvironment();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AccessFailure | undefined>(undefined);
  const { target } = props;
  const name = target.kind === "assignment" ? target.roleName : target.description;
  const phrase = removalPhrase(target);
  const typed = props.classification !== "ordinary";
  const why =
    props.classification === "administrative"
      ? target.kind === "assignment"
        ? "This role includes managing access."
        : "This is managing access."
      : target.kind === "assignment"
        ? "Whether this role includes managing access can't be checked right now."
        : "Whether this includes managing access can't be checked right now.";

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    const result = await action.run((signal) =>
      target.kind === "assignment"
        ? revokeRoleAssignment(config, target.assignment.id, signal)
        : revokeGrant(config, target.grant.id, signal),
    );
    setBusy(false);
    if (result === undefined) return;
    if (result.ok) {
      props.onRemoved();
    } else if (result.failure.status === 404) {
      props.onGone();
    } else {
      setFailure(result.failure);
    }
  };

  return (
    <ConfirmationDialog
      busy={busy}
      confirmLabel={target.kind === "assignment" ? "Remove role" : "Remove access"}
      data-testid="remove-access-dialog"
      description={
        target.kind === "assignment"
          ? `Remove ${isolate(name)} from ${isolate(props.accountName)}? They lose what it gives here at once. You can assign it again later.`
          : `Remove “${isolate(name)}” from ${isolate(props.accountName)}? They lose it here at once. You can give it again later.`
      }
      onCancel={props.onDismiss}
      onConfirm={() => void confirm()}
      open={props.open}
      title={target.kind === "assignment" ? "Remove role?" : "Remove access?"}
      tone="destructive"
      {...(typed
        ? {
            requiredPhrase: phrase,
            requiredPhraseLabel: `${why} Type “${isolate(phrase)}” to confirm.`,
          }
        : {})}
    >
      {failure === undefined ? undefined : (
        <FailureNotice failure={failure} subject={props.subject} testId="remove-failure" />
      )}
    </ConfirmationDialog>
  );
}
