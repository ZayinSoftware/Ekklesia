import { Badge, Button, Dialog, IconButton, InlineNotice } from "@ekklesia/ui";
import { type ReactElement, type ReactNode, useRef } from "react";
import type {
  InstalledModule,
  ModuleInstaller,
  ModuleUpdate,
} from "../module-installer-protocol.js";
import { ModuleIcon } from "./module-icon.js";
import {
  ACCESS_RETURNS,
  ACCESS_WAITS,
  ACTION_COPY,
  AFTER_RESTART,
  accessLine,
  awayLine,
  changeProgress,
  failureCopy,
  goesBackTo,
  NO_WAY_BACK,
  REMOVE_KEEPS,
  removeFirst,
  SLOW_LINE,
  stopsToo,
  whoCanUse,
} from "./module-installer-copy.js";
import type {
  ModuleAction,
  ModuleChange,
  ModuleChangeFailure,
  ModuleDialog,
  ModuleInstallerControls,
} from "./module-installer-state.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";

/**
 * The one window a change to a module goes through (ADR 0143 §9): what it is and what it can do, where
 * it stands, and how it went. Each step is a window of its own to a keyboard or a screen reader, so its
 * title is read and focus starts in it.
 */

export function Details(props: {
  readonly rows: readonly (readonly [label: string, value: string])[];
  readonly testId: string;
}): ReactElement {
  return (
    <details className="ek-shell-module-details" data-testid={props.testId}>
      <summary className="ek-focusable">
        <ShellIcon name="disclosure" size={18} />
        Details
      </summary>
      <dl>
        {props.rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function Note(props: {
  readonly children: ReactNode;
  readonly icon: ShellIconName;
  readonly testId?: string;
}): ReactElement {
  return (
    <p className="ek-shell-module-note" data-testid={props.testId}>
      <ShellIcon name={props.icon} size={18} />
      <span>{props.children}</span>
    </p>
  );
}

type AskedAccess = ModuleUpdate["access"][number];
type AskedService = Extract<AskedAccess, { readonly kind: "service" }>;

const isService = (access: AskedAccess): access is AskedService => access.kind === "service";

const isNewBadge = <Badge tone="warning">New</Badge>;

/** What the version someone is asked about can do, and the services outside it says it talks to. */
function Access(props: {
  readonly access: readonly AskedAccess[];
  readonly iconOf: (moduleId: string) => string | undefined;
}): ReactElement {
  const services = props.access.filter(isService);
  const can = props.access.flatMap((access) => (isService(access) ? [] : [access]));
  return (
    <>
      {can.length === 0 ? undefined : (
        <div className="ek-shell-module-can">
          <h3>It can</h3>
          <ul data-testid="module-change-access">
            {can.map((access) => {
              const line = accessLine(access);
              return (
                <li key={line.text}>
                  {line.icon === undefined ? (
                    <ModuleIcon
                      icon={access.kind === "module" ? props.iconOf(access.id) : undefined}
                    />
                  ) : (
                    <ShellIcon name={line.icon} />
                  )}
                  <span>{line.text}</span>
                  {access.isNew ? isNewBadge : undefined}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {services.length === 0 ? undefined : (
        <div className="ek-shell-module-can">
          <h3>It connects to</h3>
          <ul data-testid="module-change-services">
            {services.map(({ id, isNew, name, purpose }) => (
              <li key={id}>
                <ShellIcon name="accessService" />
                <span>
                  {name}
                  <small>{purpose}</small>
                </span>
                {isNew ? isNewBadge : undefined}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** Its release's own page, which says what changed. */
export function WhatsNew(props: {
  readonly update: Pick<ModuleUpdate, "repository" | "version">;
}): ReactElement {
  const { repository, version } = props.update;
  return (
    <a
      className="ek-shell-module-news ek-focusable"
      data-testid="module-change-news"
      href={`${repository}/releases/tag/v${encodeURIComponent(version)}`}
      rel="noreferrer"
      target="_blank"
    >
      What’s new
      <ShellIcon name="opensElsewhere" size={16} />
      <span className="ek-shell-visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

function AskDialog(props: {
  readonly action: ModuleAction;
  readonly changed: boolean;
  readonly now: Date;
  readonly view: ModuleInstaller;
  readonly onBegin: (action: ModuleAction) => void;
  readonly onDismiss: () => void;
}): ReactElement {
  const { action, view } = props;
  const { kind, module } = action;
  const copy = ACTION_COPY[kind];
  // `undefined` too for one that an update of the system left behind: it isn't there.
  const installed = "on" in action.module ? action.module : undefined;
  // Asked of the server, a module others need would only be refused.
  if (kind === "remove" && installed !== undefined && installed.neededBy.length > 0) {
    return (
      <Dialog
        actions={
          <Button data-testid="module-change-close" onClick={props.onDismiss}>
            Close
          </Button>
        }
        className="ek-shell-module-dialog"
        data-testid="module-change-blocked"
        description={removeFirst(installed.neededBy)}
        onDismiss={props.onDismiss}
        open
        title={`${module.name} can’t be removed yet`}
      />
    );
  }
  const iconOf = (id: string): string | undefined =>
    [...view.installed, ...view.left, ...view.found].find((other) => other.id === id)?.icon;
  // Undoing a decision that never took effect leaves the server as it runs.
  const undoes = installed?.restartRequired === true && (kind === "on") !== installed.on;
  const switches = kind === "on" || kind === "off";
  const nothingRuns = kind === "remove" && installed === undefined;
  const restarts = !nothingRuns && (!switches || (view.available && !undoes));
  const offer = action.kind === "install" || action.kind === "return" ? action.module : undefined;
  const approved =
    offer !== undefined ? offer : action.kind === "update" ? action.module.update : undefined;
  const back = action.kind === "back" ? action.module.back : undefined;
  const source = approved ?? back;
  const returning = offer ?? back;
  const stopping =
    kind === "off"
      ? (installed?.neededBy ?? []).filter(({ id }) =>
          view.installed.some((other) => other.id === id && other.on),
        )
      : [];
  const description =
    kind === "remove"
      ? REMOVE_KEEPS
      : back !== undefined
        ? goesBackTo(module.name, back.until, props.now)
        : stopping.length > 0
          ? stopsToo(stopping)
          : undefined;
  return (
    <Dialog
      actions={
        <>
          <Button data-testid="module-change-cancel" onClick={props.onDismiss}>
            Cancel
          </Button>
          <Button
            data-testid="module-change-confirm"
            onClick={() => props.onBegin(action)}
            variant={kind === "remove" ? "danger" : "primary"}
          >
            {copy.button}
          </Button>
        </>
      }
      className="ek-shell-module-dialog"
      data-testid={`module-change-${kind}`}
      {...(description === undefined ? {} : { description })}
      onDismiss={props.onDismiss}
      open
      title={copy.ask(module.name)}
    >
      {props.changed ? (
        <InlineNotice tone="info">
          <span data-testid="module-change-changed">
            {kind === "back" ? "This changed meanwhile." : "There’s a newer one now."} Look again.
          </span>
        </InlineNotice>
      ) : undefined}
      {approved === undefined || kind === "install" ? undefined : <WhatsNew update={approved} />}
      {approved === undefined ? undefined : (
        <Access
          access={approved.access.map((access) => ({ isNew: false, ...access }))}
          iconOf={iconOf}
        />
      )}
      {action.kind === "update" && !action.module.update.back ? (
        <Note icon="noWayBack" testId="module-change-no-way-back">
          {NO_WAY_BACK}
        </Note>
      ) : undefined}
      {returning !== undefined && returning.accessReturns !== "none" ? (
        <Note icon="accessNames" testId="module-change-returns">
          {ACCESS_RETURNS[returning.accessReturns]}
        </Note>
      ) : undefined}
      {returning?.accessWaits === true ? (
        <Note icon="accessAccounts" testId="module-change-waits">
          {ACCESS_WAITS}
        </Note>
      ) : undefined}
      {restarts ? (
        <Note icon="briefly" testId="module-change-away">
          {awayLine(kind, { screens: installed?.on === true && installed.screens })}
        </Note>
      ) : undoes || nothingRuns ? undefined : (
        <Note icon="briefly" testId="module-change-later">
          {AFTER_RESTART}
        </Note>
      )}
      {source === undefined ? undefined : (
        <Details
          rows={[
            ["Version", source.version],
            ["From", source.repository],
            ["Checksum", source.sha256],
            ...(approved === undefined
              ? []
              : [["Database changes", String(approved.migrations)] as const]),
          ]}
          testId="module-change-details"
        />
      )}
    </Dialog>
  );
}

function ChangingDialog(props: {
  readonly change: ModuleChange;
  readonly onDismiss: () => void;
}): ReactElement {
  const { away, kind, module, slow, step } = props.change;
  const progress = changeProgress(kind, step, away);
  const label = slow === undefined ? progress.label : SLOW_LINE[slow];
  return (
    <Dialog
      {...(slow === undefined
        ? {}
        : {
            actions: (
              <Button data-testid="module-change-close" onClick={props.onDismiss}>
                Close
              </Button>
            ),
          })}
      className="ek-shell-module-dialog"
      data-testid="module-changing"
      dismissible={slow !== undefined}
      onDismiss={props.onDismiss}
      open
      title={ACTION_COPY[kind].busy(module.name)}
    >
      <div
        aria-label={ACTION_COPY[kind].doing}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={progress.part}
        aria-valuetext={label}
        className="ek-shell-module-progress"
        data-testid="module-changing-bar"
        role="progressbar"
      >
        <span style={{ transform: `scaleX(${progress.part / 100})` }} />
      </div>
      <p aria-live="polite" className="ek-shell-module-step" data-testid="module-changing-step">
        {label}
      </p>
    </Dialog>
  );
}

function ReadyDialog(props: {
  readonly name: string;
  /** As the server has it now; `undefined` when that couldn't be read. */
  readonly module: InstalledModule | undefined;
  readonly onDismiss: () => void;
  readonly onOpen?: (() => void) | undefined;
  readonly onReview?: (() => void) | undefined;
  readonly onWhoCanUse?: (() => void) | undefined;
}): ReactElement {
  const { module } = props;
  const primary = useRef<HTMLButtonElement>(null);
  const review = module?.accessWaits === true ? props.onReview : undefined;
  // Nothing is left to do only when everyone who should can use it.
  const who =
    review ?? (module?.accessGiven === true && !module.accessWaits ? undefined : props.onWhoCanUse);
  const description = whoCanUse(module);
  return (
    <Dialog
      actions={
        who === undefined && props.onOpen === undefined ? (
          <Button data-testid="module-ready-done" onClick={props.onDismiss} variant="primary">
            Done
          </Button>
        ) : (
          <>
            {who === undefined ? undefined : (
              <Button data-testid="module-ready-who" onClick={who}>
                {review === undefined ? "Choose who can use it" : "Review access"}
              </Button>
            )}
            {props.onOpen === undefined ? undefined : (
              <Button
                data-testid="module-ready-open"
                onClick={props.onOpen}
                ref={primary}
                variant="primary"
              >
                Open
              </Button>
            )}
          </>
        )
      }
      className="ek-shell-module-dialog"
      data-testid="module-ready"
      {...(description === undefined ? {} : { description })}
      onDismiss={props.onDismiss}
      open
      title={`${props.name} is ready`}
    >
      <IconButton
        className="ek-shell-module-dialog__close"
        data-testid="module-ready-close"
        label="Close"
        onClick={props.onDismiss}
        variant="quiet"
      >
        <ShellIcon name="closeNavigation" />
      </IconButton>
    </Dialog>
  );
}

function FailedDialog(props: {
  readonly failure: ModuleChangeFailure;
  readonly onAgain: (action: ModuleAction) => void;
  readonly onDismiss: () => void;
}): ReactElement {
  const { action, at, blockedBy, kind, module, reason } = props.failure;
  const copy = failureCopy(kind, reason, blockedBy, module.name);
  return (
    <Dialog
      actions={
        <>
          <Button data-testid="module-change-close" onClick={props.onDismiss}>
            Close
          </Button>
          {copy.again && action !== undefined ? (
            <Button
              data-testid="module-change-again"
              onClick={() => props.onAgain(action)}
              variant="primary"
            >
              Try again
            </Button>
          ) : undefined}
        </>
      }
      className="ek-shell-module-dialog"
      data-testid="module-change-failed"
      description={copy.text}
      onDismiss={props.onDismiss}
      open
      title={copy.title ?? ACTION_COPY[kind].failed(module.name)}
    >
      <Details
        rows={[
          ["Reason", reason],
          [
            "Time",
            new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
              at,
            ),
          ],
        ]}
        testId="module-change-details"
      />
    </Dialog>
  );
}

export function ModuleChangeDialog(props: {
  readonly controls: ModuleInstallerControls;
  readonly dialog: ModuleDialog;
  readonly now: Date;
  readonly view: ModuleInstaller;
  /** Opens the module, when the Dashboard has a page for it. */
  readonly onOpen: (moduleId: string) => (() => void) | undefined;
  /** Opens Permission review, when this person may. */
  readonly onReview: (() => void) | undefined;
  /** Opens Roles & Access, when this person may. */
  readonly onWhoCanUse: (() => void) | undefined;
}): ReactElement | undefined {
  const { controls, dialog, view } = props;
  switch (dialog.kind) {
    case "ask":
      return (
        <AskDialog
          action={dialog.action}
          changed={dialog.changed === true}
          key="ask"
          now={props.now}
          onBegin={controls.begin}
          onDismiss={controls.closeDialog}
          view={view}
        />
      );
    case "changing":
      return controls.change === undefined ? undefined : (
        <ChangingDialog change={controls.change} key="changing" onDismiss={controls.closeDialog} />
      );
    case "ready":
      return (
        <ReadyDialog
          key="ready"
          module={view.installed.find(({ id }) => id === dialog.module.id)}
          name={dialog.module.name}
          onDismiss={controls.closeDialog}
          onOpen={props.onOpen(dialog.module.id)}
          onReview={props.onReview}
          onWhoCanUse={props.onWhoCanUse}
        />
      );
    case "failed":
      return (
        <FailedDialog
          failure={dialog.failure}
          key="failed"
          onAgain={controls.begin}
          onDismiss={controls.closeDialog}
        />
      );
  }
}
