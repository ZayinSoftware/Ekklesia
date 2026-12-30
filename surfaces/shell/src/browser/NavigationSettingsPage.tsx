import { designToken } from "@ekklesia/design-tokens";
import {
  Badge,
  Button,
  ConfirmationDialog,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
  TextInput,
} from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  createNavigationGroup,
  deleteNavigationGroup,
  type EkklesiaHostConfig,
  HostProtocolError,
  loadNavigationLayout,
  type NavigationLayout,
  type NavigationLayoutGroup,
  type NavigationLayoutModule,
  saveNavigationLayout,
  updateNavigationGroup,
} from "../host-protocol.js";
import { DASHBOARD_MODULE_ICON_NAMES } from "../module-icons.js";
import { ActionMenu, type ActionMenuItem } from "./ActionMenu.js";
import type { SharedIdentity } from "./identity-settings.js";
import { GroupIcon, iconDisplayName, ModuleIcon } from "./module-icon.js";
import {
  type ArrangementContainer,
  containerKey,
  describeGroupPlace,
  describeModulePlace,
  locateModule,
  moveGroup,
  moveModule,
  sameContainer,
} from "./navigation-arrangement.js";
import { SidebarChoiceSection } from "./SidebarChoiceSection.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * Settings → Navigation (ADR 0067): where an administrator organizes how the installed modules
 * appear in everyone's Dashboard — named groups, each with an optional icon, holding modules in an
 * order, and the modules in no group. For the platform owner, what the top of the sidebar shows
 * comes first, above the groups (ADR 0134, `SidebarChoiceSection`).
 *
 * What it arranges is **presentation only**. A group is not a permission, a dependency, an address,
 * or a module: moving Signage from Presentation to Media changes where it is drawn and nothing else —
 * not `/signage`, not who can open it, not when it starts. A module's own pages (Channels, Timelines)
 * are part of it and move with it; they are never placed on their own.
 *
 * Every way of moving something ends in the same small set of moves: the **Move** menu on each module
 * and group (keyboard, screen reader, and touch alike), and a **drag handle** for a mouse or a finger.
 * A move is saved once, when it is finished — never while the pointer is still moving — and the
 * sidebar follows as soon as it is saved.
 */

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly layout: NavigationLayout }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

type GroupDialogState =
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly group: NavigationLayoutGroup };

type GroupSubmitResult = "saved" | "taken" | "limit" | "invalid" | "failed";

const GROUP_NAME_MAX = 60;

export interface NavigationSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  /** Back to Settings, or to where a validated return target says (ADR 0063). */
  readonly back: PageHeaderBack;
  /** The navigation changed: the shell reads it again so the sidebar shows it at once. */
  readonly onNavigationChanged: () => void;
  /** How often the server has come back since the Dashboard was opened. */
  readonly serverReturns?: number;
  /** The shell's identity, for what the top of the sidebar shows, when this person is the platform
   * owner (Settings offers them Branding); otherwise the page shows only the groups. */
  readonly sidebarChoice: SharedIdentity | undefined;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The modules a group or Ungrouped holds, by where they are. */
function modulesOf(
  layout: NavigationLayout,
  container: ArrangementContainer,
): readonly NavigationLayoutModule[] {
  return container === "ungrouped"
    ? layout.ungrouped
    : (layout.groups.find((group) => group.id === container.groupId)?.modules ?? []);
}

/** Every container, by the key the page marks its lists with. */
function containersByKey(layout: NavigationLayout): ReadonlyMap<string, ArrangementContainer> {
  const containers: ArrangementContainer[] = [
    ...layout.groups.map((group) => ({ groupId: group.id })),
    "ungrouped",
  ];
  return new Map(containers.map((container) => [containerKey(container), container]));
}

// ---------------------------------------------------------------------------------------------
// Dragging, with a mouse or a finger
// ---------------------------------------------------------------------------------------------

/** Where a dragged module would land: a container, and the gap before position `slot` in it as it
 * is now (so `slot` may equal its length: after the last). */
interface DropTarget {
  readonly container: ArrangementContainer;
  readonly slot: number;
}

interface DragState {
  readonly moduleId: string;
  readonly pointerId: number;
  readonly target: DropTarget | undefined;
}

/** How close to the top or bottom of the window a drag scrolls the page, and how fast. */
const AUTOSCROLL_EDGE_PX = 56;
const AUTOSCROLL_STEP_PX = 12;

/**
 * Pointer dragging for the drag handles — mouse, pen, and touch alike, through Pointer Events
 * rather than HTML5 drag and drop, which phones do not support. The handle captures the pointer, so
 * the drag follows the finger anywhere on the page; where it would land is read from what is under
 * the pointer, and shown as a line; the page scrolls when the pointer nears the top or bottom.
 * Nothing is saved until the pointer is released over a place it can go. Escape, or a cancelled
 * touch, puts everything back.
 *
 * The handle is for pointers only and is hidden from assistive technology: the Move menu beside it
 * does everything a drag can, from the keyboard and a screen reader.
 */
function useArrangeDrag(options: {
  readonly layout: NavigationLayout | undefined;
  readonly disabled: boolean;
  readonly onDrop: (moduleId: string, container: ArrangementContainer, index: number) => void;
}) {
  const [drag, setDrag] = useState<DragState | undefined>(undefined);
  const dragRef = useRef<DragState | undefined>(undefined);
  const point = useRef<{ x: number; y: number } | undefined>(undefined);
  const ownerRef = useRef<Document | undefined>(undefined);
  const layoutRef = useRef(options.layout);
  layoutRef.current = options.layout;
  const onDropRef = useRef(options.onDrop);
  onDropRef.current = options.onDrop;

  const update = useCallback((next: DragState | undefined) => {
    dragRef.current = next;
    setDrag(next);
  }, []);

  const resolve = useCallback((x: number, y: number): DropTarget | undefined => {
    const layout = layoutRef.current;
    const owner = ownerRef.current;
    if (!layout || !owner || typeof owner.elementFromPoint !== "function") {
      return undefined;
    }
    const containers = containersByKey(layout);
    const element = owner.elementFromPoint(x, y);
    const row = element?.closest<HTMLElement>("[data-arrange-row]");
    if (row) {
      const container = containers.get(row.dataset.arrangeContainer ?? "");
      const index = Number(row.dataset.arrangeIndex);
      if (container !== undefined && Number.isInteger(index)) {
        const rect = row.getBoundingClientRect();
        return { container, slot: y < rect.top + rect.height / 2 ? index : index + 1 };
      }
    }
    const list = element?.closest<HTMLElement>("[data-arrange-list]");
    const container = containers.get(list?.dataset.arrangeList ?? "");
    return container === undefined
      ? undefined
      : { container, slot: modulesOf(layout, container).length };
  }, []);

  const retarget = useCallback(() => {
    const current = dragRef.current;
    if (!current || !point.current) {
      return;
    }
    const target = resolve(point.current.x, point.current.y);
    const same =
      target === current.target ||
      (target !== undefined &&
        current.target !== undefined &&
        target.slot === current.target.slot &&
        sameContainer(target.container, current.target.container));
    if (!same) {
      update({ ...current, target });
    }
  }, [resolve, update]);

  const finish = useCallback(
    (commit: boolean) => {
      const current = dragRef.current;
      const layout = layoutRef.current;
      update(undefined);
      point.current = undefined;
      if (!commit || !current?.target || !layout) {
        return;
      }
      const from = locateModule(layout, current.moduleId);
      if (!from) {
        return;
      }
      // The slot is a gap in the list as it is now; once the module has left its own place, every
      // gap after it is one earlier.
      const { container, slot } = current.target;
      const index = sameContainer(from.container, container) && slot > from.index ? slot - 1 : slot;
      onDropRef.current(current.moduleId, container, index);
    },
    [update],
  );

  // While dragging: scroll near the window's edges, and let Escape put everything back.
  const dragging = drag !== undefined;
  useEffect(() => {
    const owner = ownerRef.current;
    const view = owner?.defaultView;
    if (!dragging || !owner || !view) {
      return;
    }
    let frame = 0;
    const step = (): void => {
      const y = point.current?.y;
      if (y !== undefined) {
        if (y < AUTOSCROLL_EDGE_PX) {
          view.scrollBy?.(0, -AUTOSCROLL_STEP_PX);
          retarget();
        } else if (y > view.innerHeight - AUTOSCROLL_EDGE_PX) {
          view.scrollBy?.(0, AUTOSCROLL_STEP_PX);
          retarget();
        }
      }
      frame = view.requestAnimationFrame?.(step) ?? 0;
    };
    frame = view.requestAnimationFrame?.(step) ?? 0;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };
    owner.addEventListener("keydown", onKey);
    return () => {
      view.cancelAnimationFrame?.(frame);
      owner.removeEventListener("keydown", onKey);
    };
  }, [dragging, finish, retarget]);

  const handleProps = (moduleId: string) => ({
    onLostPointerCapture: () => {
      if (dragRef.current) {
        finish(false);
      }
    },
    onPointerCancel: () => finish(false),
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (
        options.disabled ||
        dragRef.current ||
        (event.pointerType === "mouse" && event.button !== 0)
      ) {
        return;
      }
      event.preventDefault();
      ownerRef.current = event.currentTarget.ownerDocument;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      point.current = { x: event.clientX, y: event.clientY };
      update({ moduleId, pointerId: event.pointerId, target: undefined });
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (dragRef.current?.pointerId !== event.pointerId) {
        return;
      }
      point.current = { x: event.clientX, y: event.clientY };
      retarget();
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      if (dragRef.current?.pointerId !== event.pointerId) {
        return;
      }
      point.current = { x: event.clientX, y: event.clientY };
      retarget();
      finish(true);
    },
  });

  return { drag, handleProps };
}

/** Whether a drop target would leave the module exactly where it is (so no line is drawn there). */
function isNoOpTarget(layout: NavigationLayout, drag: DragState): boolean {
  const from = locateModule(layout, drag.moduleId);
  return (
    drag.target === undefined ||
    (from !== undefined &&
      sameContainer(from.container, drag.target.container) &&
      (drag.target.slot === from.index || drag.target.slot === from.index + 1))
  );
}

// ---------------------------------------------------------------------------------------------
// Creating and editing a group
// ---------------------------------------------------------------------------------------------

/** The platform's icon set, with the generic folder first as "no icon". */
const ICON_CHOICES: readonly (string | undefined)[] = [undefined, ...DASHBOARD_MODULE_ICON_NAMES];

/**
 * Choosing a group's icon from the platform's curated set (ADR 0067) — never an upload, a URL, or
 * markup. A radio group, so the arrow keys move between icons and a screen reader announces each by
 * name; every icon is named, because an icon on its own carries no meaning.
 */
function IconPicker(props: {
  readonly value: string | undefined;
  readonly onChange: (icon: string | undefined) => void;
  readonly disabled: boolean;
}): ReactElement {
  const name = useId();
  const legendId = useId();
  return (
    <fieldset aria-labelledby={legendId} className="ek-shell-icon-picker">
      <legend className="ek-field__label" id={legendId}>
        Icon
      </legend>
      <div className="ek-shell-icon-picker__grid" data-testid="group-icon-picker">
        {ICON_CHOICES.map((icon) => {
          const checked = icon === props.value;
          const label = icon === undefined ? "Folder (default)" : iconDisplayName(icon);
          return (
            <label
              className="ek-shell-icon-choice"
              data-checked={checked ? "true" : "false"}
              key={icon ?? "default"}
              title={label}
            >
              <input
                checked={checked}
                className="ek-shell-visually-hidden"
                data-testid={`group-icon-${icon ?? "default"}`}
                disabled={props.disabled}
                name={name}
                onChange={() => props.onChange(icon)}
                type="radio"
                value={icon ?? ""}
              />
              <GroupIcon icon={icon} />
              <span className="ek-shell-visually-hidden">{label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function GroupDialog(props: {
  readonly state: GroupDialogState | undefined;
  readonly onDismiss: () => void;
  readonly onSubmit: (label: string, icon: string | undefined) => Promise<GroupSubmitResult>;
}): ReactElement {
  const { state } = props;
  const nameRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const editing = state?.kind === "edit" ? state.group : undefined;

  // A fresh form every time it opens: empty to create, the group's own values to edit.
  useEffect(() => {
    if (state !== undefined) {
      setName(editing?.label ?? "");
      setIcon(editing?.icon);
      setError(undefined);
      setBusy(false);
    }
  }, [editing, state]);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const label = name.trim();
    if (label.length === 0) {
      setError("Give the group a name.");
      nameRef.current?.focus();
      return;
    }
    if ([...label].length > GROUP_NAME_MAX) {
      setError(`Use ${GROUP_NAME_MAX} characters or fewer.`);
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    const result = await props.onSubmit(label, icon);
    setBusy(false);
    if (result === "saved") {
      return;
    }
    setError(
      result === "taken"
        ? "Another group already has that name."
        : result === "limit"
          ? "No more groups can be created."
          : result === "invalid"
            ? "That name can't be used. Use letters, numbers, spaces, and punctuation."
            : "The group couldn't be saved. Try again.",
    );
    nameRef.current?.focus();
  };

  return (
    <Dialog
      actions={
        <>
          <Button disabled={busy} onClick={props.onDismiss} variant="secondary">
            Cancel
          </Button>
          <Button
            data-testid="group-dialog-save"
            disabled={busy}
            form={formId}
            type="submit"
            variant="primary"
          >
            {busy ? "Saving…" : editing ? "Save group" : "Create group"}
          </Button>
        </>
      }
      data-testid="group-dialog"
      description={
        editing
          ? "Changing a group's name or icon changes how it appears for everyone. Its modules stay in it."
          : "Groups organize modules in everyone's sidebar. They don't change what anyone can open."
      }
      dismissible={!busy}
      initialFocusRef={nameRef}
      onDismiss={props.onDismiss}
      open={state !== undefined}
      title={editing ? `Edit ${editing.label}` : "New group"}
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => void submit(event)}
        style={{ display: "grid", gap: designToken("spacing.lg") }}
      >
        <Field error={error} hint="For example, Presentation or People & Ministry." label="Name">
          {(control) => (
            <TextInput
              {...control}
              autoComplete="off"
              data-testid="group-name"
              disabled={busy}
              maxLength={GROUP_NAME_MAX * 2}
              onChange={(event) => {
                setName(event.target.value);
                setError(undefined);
              }}
              ref={nameRef}
              value={name}
            />
          )}
        </Field>
        <IconPicker disabled={busy} onChange={setIcon} value={icon} />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// The arrangement
// ---------------------------------------------------------------------------------------------

function ModuleState(props: { readonly module: NavigationLayoutModule }): ReactElement | null {
  if (props.module.state === "running") {
    return null;
  }
  return (
    <Badge tone={props.module.state === "blocked" ? "warning" : "neutral"}>
      {props.module.state === "blocked" ? "Can't start" : "Turned off"}
    </Badge>
  );
}

function DropIndicator(): ReactElement {
  return (
    <li aria-hidden="true" className="ek-shell-arrange__indicator" data-testid="drop-indicator" />
  );
}

function ModuleRow(props: {
  readonly module: NavigationLayoutModule;
  readonly container: ArrangementContainer;
  readonly index: number;
  readonly count: number;
  readonly layout: NavigationLayout;
  readonly dragging: boolean;
  readonly busy: boolean;
  readonly handleProps: ReturnType<ReturnType<typeof useArrangeDrag>["handleProps"]> | undefined;
  readonly onMove: (container: ArrangementContainer, index: number) => void;
}): ReactElement {
  const { module, container, index, count, layout } = props;
  const items: ActionMenuItem[] = [
    {
      disabled: index === 0,
      icon: "moveUp",
      id: "up",
      label: "Move up",
      movesItem: true,
      onSelect: () => props.onMove(container, index - 1),
      testId: `move-${module.id}-up`,
    },
    {
      disabled: index === count - 1,
      icon: "moveDown",
      id: "down",
      label: "Move down",
      movesItem: true,
      onSelect: () => props.onMove(container, index + 1),
      testId: `move-${module.id}-down`,
    },
    ...layout.groups
      .filter((group) => !sameContainer(container, { groupId: group.id }))
      .map(
        (group, position): ActionMenuItem => ({
          icon: "moveIntoGroup",
          id: `to-${group.id}`,
          label: `Move to ${group.label}`,
          movesItem: true,
          onSelect: () => props.onMove({ groupId: group.id }, group.modules.length),
          separatorBefore: position === 0,
          testId: `move-${module.id}-to-${group.id}`,
        }),
      ),
    ...(container === "ungrouped"
      ? []
      : [
          {
            icon: "moveOutOfGroup",
            id: "to-ungrouped",
            label: "Move to Ungrouped",
            movesItem: true,
            onSelect: () => props.onMove("ungrouped", layout.ungrouped.length),
            separatorBefore: layout.groups.length <= 1,
            testId: `move-${module.id}-to-ungrouped`,
          } satisfies ActionMenuItem,
        ]),
  ];
  return (
    <li
      className="ek-shell-arrange__row"
      data-arrange-container={containerKey(container)}
      data-arrange-index={index}
      data-arrange-row=""
      data-dragging={props.dragging ? "true" : undefined}
      data-testid={`arrange-module-${module.id}`}
    >
      <span
        aria-hidden="true"
        className="ek-shell-arrange__handle"
        data-disabled={props.busy ? "true" : undefined}
        data-testid={`drag-${module.id}`}
        title="Drag to move"
        {...props.handleProps}
      >
        <ShellIcon name="dragHandle" />
      </span>
      <span className="ek-shell-arrange__icon">
        <ModuleIcon icon={module.icon} />
      </span>
      <span className="ek-shell-arrange__copy">
        <span className="ek-shell-arrange__title">
          <span className="ek-shell-arrange__name">{module.name}</span>
          <ModuleState module={module} />
        </span>
        {module.pages.length > 0 ? (
          <span className="ek-shell-arrange__pages" data-testid={`arrange-pages-${module.id}`}>
            <span className="ek-shell-visually-hidden">Its pages, which move with it: </span>
            {module.pages.join(" · ")}
          </span>
        ) : undefined}
      </span>
      <ActionMenu
        disabled={props.busy}
        items={items}
        label={`Move ${module.name}`}
        testId={`move-${module.id}`}
      />
    </li>
  );
}

function ModuleList(props: {
  readonly container: ArrangementContainer;
  readonly label: string;
  readonly layout: NavigationLayout;
  readonly modules: readonly NavigationLayoutModule[];
  readonly drag: DragState | undefined;
  readonly busy: boolean;
  readonly handleProps: (
    moduleId: string,
  ) => ReturnType<ReturnType<typeof useArrangeDrag>["handleProps"]>;
  readonly onMove: (moduleId: string, container: ArrangementContainer, index: number) => void;
  readonly empty: string;
}): ReactElement {
  const { container, drag, layout, modules } = props;
  const showAt =
    drag !== undefined &&
    drag.target !== undefined &&
    sameContainer(drag.target.container, container) &&
    !isNoOpTarget(layout, drag)
      ? drag.target.slot
      : undefined;
  return (
    <ul
      aria-label={props.label}
      className="ek-shell-arrange__list"
      data-testid={`arrange-list-${containerKey(container)}`}
    >
      {modules.length === 0 ? (
        <>
          {showAt === undefined ? undefined : <DropIndicator />}
          <li className="ek-shell-arrange__empty">{props.empty}</li>
        </>
      ) : (
        modules.map((module, index) => (
          <ArrangeSlot
            before={showAt === index}
            key={module.id}
            last={index === modules.length - 1 && showAt === modules.length}
          >
            <ModuleRow
              busy={props.busy}
              container={container}
              count={modules.length}
              dragging={drag?.moduleId === module.id}
              handleProps={props.busy ? undefined : props.handleProps(module.id)}
              index={index}
              layout={layout}
              module={module}
              onMove={(to, at) => props.onMove(module.id, to, at)}
            />
          </ArrangeSlot>
        ))
      )}
    </ul>
  );
}

function ArrangeSlot(props: {
  readonly before: boolean;
  readonly last: boolean;
  readonly children: ReactElement;
}): ReactElement {
  return (
    <>
      {props.before ? <DropIndicator /> : undefined}
      {props.children}
      {props.last ? <DropIndicator /> : undefined}
    </>
  );
}

function GroupCard(props: {
  readonly group: NavigationLayoutGroup;
  readonly index: number;
  readonly layout: NavigationLayout;
  readonly drag: DragState | undefined;
  readonly busy: boolean;
  readonly handleProps: (
    moduleId: string,
  ) => ReturnType<ReturnType<typeof useArrangeDrag>["handleProps"]>;
  readonly onMoveModule: (moduleId: string, container: ArrangementContainer, index: number) => void;
  readonly onMoveGroup: (delta: number) => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
}): ReactElement {
  const { group, index, layout } = props;
  const headingId = useId();
  const container: ArrangementContainer = { groupId: group.id };
  return (
    <section
      aria-labelledby={headingId}
      className="ek-shell-arrange-group"
      data-arrange-list={containerKey(container)}
      data-testid={`arrange-group-${group.id}`}
    >
      <div className="ek-shell-arrange-group__header">
        <span className="ek-shell-arrange__icon ek-shell-arrange__icon--group">
          <GroupIcon icon={group.icon} />
        </span>
        <h2 className="ek-shell-arrange-group__name" id={headingId}>
          {group.label}
        </h2>
        <span className="ek-shell-arrange-group__count">
          {plural(group.modules.length, "module", "modules")}
        </span>
        <ActionMenu
          disabled={props.busy}
          items={[
            {
              icon: "groupEdit",
              id: "edit",
              label: "Rename or change icon",
              onSelect: props.onEdit,
              testId: `group-${group.id}-edit`,
            },
            {
              disabled: index === 0,
              icon: "moveUp",
              id: "up",
              label: "Move group up",
              movesItem: true,
              onSelect: () => props.onMoveGroup(-1),
              separatorBefore: true,
              testId: `group-${group.id}-up`,
            },
            {
              disabled: index === layout.groups.length - 1,
              icon: "moveDown",
              id: "down",
              label: "Move group down",
              movesItem: true,
              onSelect: () => props.onMoveGroup(1),
              testId: `group-${group.id}-down`,
            },
            {
              icon: "groupDelete",
              id: "delete",
              label: "Delete group",
              onSelect: props.onDelete,
              separatorBefore: true,
              testId: `group-${group.id}-delete`,
            },
          ]}
          label={`${group.label} group actions`}
          testId={`group-${group.id}-actions`}
        />
      </div>
      <ModuleList
        busy={props.busy}
        container={container}
        drag={props.drag}
        empty="No modules yet. Use a module's Move menu, or drag one here."
        handleProps={props.handleProps}
        label={`Modules in ${group.label}`}
        layout={layout}
        modules={group.modules}
        onMove={props.onMoveModule}
      />
    </section>
  );
}

function failureCode(error: unknown): string | undefined {
  return error instanceof HostProtocolError ? error.code : undefined;
}

export function NavigationSettingsPage(props: NavigationSettingsPageProps): ReactElement {
  const { config, onNavigationChanged, serverReturns = 0 } = props;
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [notice, setNotice] = useState<
    { readonly tone: "danger" | "warning"; readonly text: string } | undefined
  >(undefined);
  const [saved, setSaved] = useState(false);
  const [dialog, setDialog] = useState<GroupDialogState | undefined>(undefined);
  const [deleting, setDeleting] = useState<NavigationLayoutGroup | undefined>(undefined);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const mounted = useRef(true);
  const looseHeadingId = useId();
  const layout = state.kind === "ready" ? state.layout : undefined;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal, again = false): Promise<void> => {
      try {
        const next = await loadNavigationLayout(config, signal);
        if (mounted.current && !signal?.aborted) {
          setState({ kind: "ready", layout: next });
          if (again) {
            setNotice(undefined);
          }
        }
      } catch (error) {
        if (!mounted.current || signal?.aborted) {
          return;
        }
        const code = failureCode(error);
        const denied = code === "HOST_ACCESS_DENIED" || code === "HOST_UNAUTHENTICATED";
        // What is on the page stays there when only reading it again fails.
        setState((shown) =>
          again && !denied && shown.kind === "ready"
            ? shown
            : { kind: denied ? "denied" : "failed" },
        );
      }
    },
    [config],
  );

  // Read again once the server was away: a move it didn't answer may have been kept after all (ADR 0152 §10).
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal, serverReturns > 0);
    return () => controller.abort();
  }, [load, serverReturns]);

  /** The arrangement changed elsewhere: show the latest, and say so. */
  const recoverFromStale = useCallback(async () => {
    await load();
    setNotice({
      text: "The navigation was changed somewhere else, so this page now shows the latest arrangement. Make your change again.",
      tone: "warning",
    });
  }, [load]);

  /** Saves one finished move. The page shows it at once, and puts it back if it cannot be saved. */
  const commit = useCallback(
    async (next: NavigationLayout, describe: (saved: NavigationLayout) => string) => {
      const previous = layout;
      if (!previous || next === previous) {
        return;
      }
      setState({ kind: "ready", layout: next });
      setBusy(true);
      setSaved(false);
      setNotice(undefined);
      try {
        const answer = await saveNavigationLayout(config, next);
        if (!mounted.current) {
          return;
        }
        setState({ kind: "ready", layout: answer });
        setAnnouncement(describe(answer));
        setSaved(true);
        onNavigationChanged();
      } catch (error) {
        if (!mounted.current) {
          return;
        }
        if (failureCode(error) === "NAVIGATION_LAYOUT_STALE") {
          await recoverFromStale();
        } else {
          setState({ kind: "ready", layout: previous });
          setNotice({
            text: "That change couldn't be saved, so it was undone. Try again.",
            tone: "danger",
          });
        }
      } finally {
        if (mounted.current) {
          setBusy(false);
        }
      }
    },
    [config, layout, onNavigationChanged, recoverFromStale],
  );

  const onMoveModule = useCallback(
    (moduleId: string, container: ArrangementContainer, index: number) => {
      if (!layout) {
        return;
      }
      void commit(moveModule(layout, moduleId, container, index), (answer) =>
        describeModulePlace(answer, moduleId),
      );
    },
    [commit, layout],
  );

  const { drag, handleProps } = useArrangeDrag({ disabled: busy, layout, onDrop: onMoveModule });

  const submitGroup = async (
    label: string,
    icon: string | undefined,
  ): Promise<GroupSubmitResult> => {
    const editing = dialog?.kind === "edit" ? dialog.group : undefined;
    try {
      const group = editing
        ? await updateNavigationGroup(config, editing.id, { icon, label })
        : await createNavigationGroup(config, { icon, label });
      if (!mounted.current) {
        return "saved";
      }
      setDialog(undefined);
      setNotice(undefined);
      await load();
      setAnnouncement(
        editing
          ? `${group.label} saved.`
          : `${group.label} created. It's empty until you move modules into it.`,
      );
      setSaved(true);
      onNavigationChanged();
      return "saved";
    } catch (error) {
      const code = failureCode(error);
      if (code === "NAVIGATION_GROUP_NAME_TAKEN") {
        return "taken";
      }
      if (code === "NAVIGATION_GROUP_LIMIT_REACHED") {
        return "limit";
      }
      if (code === "NAVIGATION_LAYOUT_STALE") {
        setDialog(undefined);
        await recoverFromStale();
        return "saved";
      }
      return code === "HOST_REQUEST_FAILED" ? "invalid" : "failed";
    }
  };

  const confirmDelete = async (): Promise<void> => {
    if (!deleting) {
      return;
    }
    setDeleteBusy(true);
    try {
      await deleteNavigationGroup(config, deleting.id);
      if (!mounted.current) {
        return;
      }
      setAnnouncement(
        deleting.modules.length === 0
          ? `${deleting.label} deleted.`
          : `${deleting.label} deleted. Its modules are now in Ungrouped.`,
      );
      setSaved(true);
      setNotice(undefined);
      await load();
      onNavigationChanged();
    } catch (error) {
      if (failureCode(error) === "NAVIGATION_LAYOUT_STALE") {
        await recoverFromStale();
      } else {
        setNotice({ text: `${deleting.label} couldn't be deleted. Try again.`, tone: "danger" });
      }
    } finally {
      if (mounted.current) {
        setDeleteBusy(false);
        setDeleting(undefined);
      }
    }
  };

  const moduleCount = layout
    ? layout.ungrouped.length + layout.groups.reduce((sum, group) => sum + group.modules.length, 0)
    : 0;

  return (
    <div className="ek-shell-arrange-page" data-testid="settings-navigation-page">
      <PageHeader back={props.back} description="The sidebar, for everyone." title="Navigation" />
      {props.sidebarChoice === undefined ? undefined : (
        <SidebarChoiceSection
          config={props.config}
          identity={props.sidebarChoice}
          modules={
            layout
              ? [...layout.groups.flatMap((group) => group.modules), ...layout.ungrouped].filter(
                  (module) => module.state === "running",
                )
              : []
          }
        />
      )}
      <div className="ek-shell-arrange-heading">
        <h2 className="ek-shell-arrange-heading__title">Groups</h2>
        {layout ? (
          <span className="ek-shell-arrange__toolbar">
            <span
              aria-hidden="true"
              className="ek-shell-arrange__status"
              data-testid="navigation-save-status"
            >
              {busy ? "Saving…" : saved ? "All changes saved" : ""}
            </span>
            <Button
              data-testid="group-new"
              disabled={busy}
              onClick={() => setDialog({ kind: "create" })}
              variant="primary"
            >
              <ShellIcon name="groupNew" />
              New group
            </Button>
          </span>
        ) : undefined}
      </div>
      <p
        aria-live="polite"
        className="ek-shell-visually-hidden"
        data-testid="navigation-announcement"
        role="status"
      >
        {announcement}
      </p>
      {state.kind === "loading" ? <LoadingState label="Loading navigation" /> : undefined}
      {state.kind === "denied" ? (
        <EmptyState
          description="Ask an administrator if you need access."
          title="You can't organize the navigation"
        />
      ) : undefined}
      {state.kind === "failed" ? (
        <ErrorState
          actions={<Button onClick={() => void load()}>Retry</Button>}
          description="The rest of the Dashboard still works. Try again in a moment."
          title="Navigation couldn't be loaded"
        />
      ) : undefined}
      {notice ? <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice> : undefined}
      {layout ? (
        <div
          aria-busy={busy ? true : undefined}
          className="ek-shell-arrange"
          data-dragging={drag ? "true" : undefined}
          data-testid="navigation-arrangement"
        >
          {moduleCount === 0 ? (
            <EmptyState
              description="No module has a page in the Dashboard yet."
              title="No modules to organize"
            />
          ) : undefined}
          {layout.groups.length === 0 && moduleCount > 0 ? (
            <InlineNotice tone="info">
              Create a group, such as “Presentation”, then move modules into it.
            </InlineNotice>
          ) : undefined}
          {layout.groups.map((group, index) => (
            <GroupCard
              busy={busy}
              drag={drag}
              group={group}
              handleProps={handleProps}
              index={index}
              key={group.id}
              layout={layout}
              onDelete={() => setDeleting(group)}
              onEdit={() => setDialog({ group, kind: "edit" })}
              onMoveGroup={(delta) =>
                void commit(moveGroup(layout, group.id, delta), (answer) =>
                  describeGroupPlace(answer, group.id),
                )
              }
              onMoveModule={onMoveModule}
            />
          ))}
          {moduleCount > 0 || layout.groups.length > 0 ? (
            <section
              aria-labelledby={looseHeadingId}
              className="ek-shell-arrange-group ek-shell-arrange-group--ungrouped"
              data-arrange-list="ungrouped"
              data-testid="arrange-ungrouped"
            >
              <div className="ek-shell-arrange-group__header">
                <h2 className="ek-shell-arrange-group__name" id={looseHeadingId}>
                  Ungrouped
                </h2>
                <span className="ek-shell-arrange-group__count">
                  {plural(layout.ungrouped.length, "module", "modules")}
                </span>
              </div>
              <p className="ek-shell-arrange-group__hint">
                Shown after the groups. New modules start here.
              </p>
              <ModuleList
                busy={busy}
                container="ungrouped"
                drag={drag}
                empty="Every module is in a group."
                handleProps={handleProps}
                label="Ungrouped modules"
                layout={layout}
                modules={layout.ungrouped}
                onMove={onMoveModule}
              />
            </section>
          ) : undefined}
        </div>
      ) : undefined}
      <GroupDialog onDismiss={() => setDialog(undefined)} onSubmit={submitGroup} state={dialog} />
      <ConfirmationDialog
        busy={deleteBusy}
        confirmLabel="Delete group"
        data-testid="group-delete-dialog"
        description={
          deleting === undefined
            ? undefined
            : deleting.modules.length === 0
              ? "The group is empty. Nothing else changes."
              : `${plural(deleting.modules.length, "module moves", "modules move")} to Ungrouped. No module is removed or turned off, and no address changes.`
        }
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => void confirmDelete()}
        open={deleting !== undefined}
        title={deleting === undefined ? "" : `Delete ${deleting.label}?`}
      />
    </div>
  );
}
