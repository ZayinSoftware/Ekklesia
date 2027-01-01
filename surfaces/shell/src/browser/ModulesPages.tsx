import { designToken } from "@ekklesia/design-tokens";
import {
  Badge,
  Button,
  type EkklesiaStatusTone,
  EmptyState,
  ErrorState,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
} from "@ekklesia/ui";
import { type ReactElement, type ReactNode, useEffect, useRef } from "react";
import {
  type DashboardDestination,
  type DiscoverView,
  dashboardPath,
} from "../dashboard-routes.js";
import type { DashboardSettings, EkklesiaHostConfig } from "../host-protocol.js";
import type {
  FoundModule,
  InstalledModule,
  LeftModule,
  ModuleInstaller,
} from "../module-installer-protocol.js";
import { ActionMenu, type ActionMenuItem } from "./ActionMenu.js";
import type { HostHistory } from "./host-history.js";
import { ModuleChangeDialog } from "./ModuleChangeDialog.js";
import { ModuleIcon } from "./module-icon.js";
import {
  ACTION_COPY,
  GO_BACK,
  installedBadge,
  leftState,
  lookLine,
  UPDATE_READY,
  waitsFor,
} from "./module-installer-copy.js";
import {
  type ModuleInstallerControls,
  type ModuleInstallerTiming,
  useModuleInstaller,
} from "./module-installer-state.js";
import { DISCOVER_VIEW_TITLE, opensPermissionReview } from "./settings-catalog.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * Discover and Installed (ADR 0143, ADR 0127): the modules there are to add, and the ones that are
 * there. The server finds the modules, does each change and says how it went; these pages show it and
 * ask.
 */

export interface ModulesPageProps {
  readonly back: PageHeaderBack;
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  readonly view: DiscoverView;
  readonly settings: DashboardSettings;
  /** Whether the Dashboard has a page for a module, which is when it runs. */
  readonly hasPage: (moduleId: string) => boolean;
  /** Reads the Dashboard's navigation and settings again. Must be a stable reference. */
  readonly onModulesChanged: () => Promise<void>;
  /** Changes when the server was away and is back. */
  readonly revision: number;
  /** For tests. */
  readonly timing?: ModuleInstallerTiming;
  readonly now?: () => Date;
}

function ModuleTile(props: { readonly icon: string | undefined }): ReactElement {
  return (
    <span className="ek-shell-module-tile">
      <ModuleIcon icon={props.icon} size={24} />
    </span>
  );
}

/** A state in words, with the sign that goes with it. */
function ModuleState(props: {
  readonly icon?: "busy" | "saved";
  readonly children: ReactNode;
}): ReactElement {
  return (
    <span
      className="ek-shell-module-state"
      data-state={props.icon}
      role={props.icon === "busy" ? "status" : undefined}
    >
      {props.icon === undefined ? undefined : <ShellIcon name={props.icon} size={18} />}
      {props.children}
    </span>
  );
}

function ModuleCard(props: {
  readonly module: FoundModule | InstalledModule | LeftModule;
  readonly children: ReactNode;
}): ReactElement {
  const { description, icon, id, name } = props.module;
  return (
    <li className="ek-shell-module-card" data-testid={`discover-module-${id}`}>
      <ModuleTile icon={icon} />
      <div className="ek-shell-module-card__copy">
        <h2>
          <bdi dir="auto">{name}</bdi>
        </h2>
        {description === undefined ? undefined : (
          <p>
            <bdi dir="auto">{description}</bdi>
          </p>
        )}
      </div>
      <div className="ek-shell-module-card__end">{props.children}</div>
    </li>
  );
}

function FoundModuleEnd(props: {
  readonly module: FoundModule;
  readonly owner: boolean;
  readonly controls: ModuleInstallerControls;
}): ReactElement {
  const { controls, module } = props;
  if (controls.change?.kind === "install" && controls.change.module.id === module.id) {
    return <ModuleState icon="busy">{ACTION_COPY.install.doing}</ModuleState>;
  }
  if (module.state !== "ready") {
    return <ModuleState>{waitsFor(module)}</ModuleState>;
  }
  return props.owner ? (
    <Button
      aria-label={`Install ${module.name}`}
      data-testid={`install-${module.id}`}
      disabled={controls.change !== undefined}
      onClick={() => controls.ask({ kind: "install", module })}
      variant="primary"
    >
      {ACTION_COPY.install.button}
    </Button>
  ) : (
    <ModuleState>An owner can install it</ModuleState>
  );
}

const byName = (
  left: { readonly id: string; readonly name: string },
  right: { readonly id: string; readonly name: string },
): number => left.name.localeCompare(right.name) || left.id.localeCompare(right.id);

/** What is said of the search for releases, and asking for it now. */
function LookLine(props: {
  readonly controls: ModuleInstallerControls;
  readonly children?: ReactNode;
}): ReactElement {
  const { controls } = props;
  return (
    <p className="ek-shell-module-look" data-testid="discover-look-line">
      {props.children}
      <LookAgain controls={controls} />
    </p>
  );
}

function LookAgain(props: { readonly controls: ModuleInstallerControls }): ReactElement {
  const { controls } = props;
  return (
    <Button
      data-testid="discover-look"
      disabled={controls.change !== undefined || controls.look === "looking"}
      onClick={controls.lookAgain}
      size="sm"
      variant="quiet"
    >
      {controls.look === "looking" ? "Checking…" : "Check again"}
    </Button>
  );
}

function DiscoverModules(props: {
  readonly controls: ModuleInstallerControls;
  readonly now: Date;
  readonly view: ModuleInstaller;
}): ReactElement {
  const { controls, view } = props;
  const modules = [...view.found, ...view.installed, ...view.left].sort(byName);
  const line = lookLine("browse", view, controls.look === "failed", props.now);
  return (
    <>
      {view.available ? undefined : (
        <InlineNotice tone="info">
          <span data-testid="discover-unavailable">Modules can’t be added on this server.</span>
        </InlineNotice>
      )}
      {modules.length > 0 ? (
        <ul className="ek-shell-module-grid" data-testid="discover-modules">
          {modules.map((module) => (
            <ModuleCard key={module.id} module={module}>
              {"on" in module ? (
                <ModuleState icon="saved">Installed</ModuleState>
              ) : "found" in module ? (
                <ModuleState>{leftState(module)}</ModuleState>
              ) : (
                <FoundModuleEnd controls={controls} module={module} owner={view.owner} />
              )}
            </ModuleCard>
          ))}
        </ul>
      ) : view.available ? (
        <EmptyState action={<LookAgain controls={controls} />} title="No modules to add yet" />
      ) : undefined}
      {view.available && modules.length > 0 && line !== undefined ? (
        <LookLine controls={controls}>{line}</LookLine>
      ) : undefined}
    </>
  );
}

const removeItem = (
  controls: ModuleInstallerControls,
  module: InstalledModule | LeftModule,
): ActionMenuItem => ({
  danger: true,
  icon: "remove",
  id: "remove",
  label: ACTION_COPY.remove.button,
  onSelect: () => controls.ask({ kind: "remove", module }),
  testId: `remove-${module.id}`,
});

function ModuleRow(props: {
  readonly module: InstalledModule | LeftModule;
  readonly controls: ModuleInstallerControls;
  /** How it stands, unless it is being changed. */
  readonly badges: readonly { readonly label: string; readonly tone: EkklesiaStatusTone }[];
  readonly items: ActionMenuItem[];
  readonly onUpdate?: () => void;
}): ReactElement {
  const { badges, controls, items, module, onUpdate } = props;
  const change = controls.change?.module.id === module.id ? controls.change : undefined;
  return (
    <li className="ek-shell-module-row" data-testid={`installed-module-${module.id}`}>
      <ModuleTile icon={module.icon} />
      <div className="ek-shell-module-row__copy">
        <h2>
          <bdi dir="auto">{module.name}</bdi>
        </h2>
        {(change === undefined ? badges : []).map(({ label, tone }) => (
          <Badge key={label} tone={tone}>
            {label}
          </Badge>
        ))}
      </div>
      {change !== undefined ? (
        <ModuleState icon="busy">{ACTION_COPY[change.kind].doing}</ModuleState>
      ) : onUpdate === undefined ? undefined : (
        <Button
          aria-label={`Update ${module.name}`}
          data-testid={`update-${module.id}`}
          disabled={controls.change !== undefined}
          onClick={onUpdate}
          variant="primary"
        >
          {ACTION_COPY.update.button}
        </Button>
      )}
      {items.length === 0 ? undefined : (
        <ActionMenu
          disabled={controls.change !== undefined}
          items={items}
          label={`${module.name} actions`}
          testId={`installed-actions-${module.id}`}
        />
      )}
    </li>
  );
}

function InstalledRow(props: {
  readonly module: InstalledModule;
  readonly controls: ModuleInstallerControls;
  readonly history: HostHistory;
  readonly settings: DashboardSettings;
  readonly view: ModuleInstaller;
}): ReactElement {
  const { controls, history, module, settings, view } = props;
  const badge = installedBadge(module, view.installed);
  const go = (destination: DashboardDestination) => () => history.push(dashboardPath(destination));
  const changeable = view.owner && view.available;
  const { back, update } = module;
  const items: ActionMenuItem[] = [
    ...(settings.modules.some(({ available, id }) => id === module.id && available)
      ? [
          {
            icon: "settings",
            id: "settings",
            label: "Settings",
            onSelect: go({ kind: "module-settings", moduleId: module.id }),
          } as const,
        ]
      : []),
    ...(settings.sections.includes("access")
      ? [
          {
            icon: "settingsAccounts",
            id: "access",
            label: "Who can use it",
            onSelect: go({ kind: "settings-section", section: "access" }),
          } as const,
        ]
      : []),
    // What was decided still waits for a restart, which the server was too busy for.
    ...(module.restartRequired && view.available
      ? [
          {
            icon: "restart",
            id: "restart",
            label: "Restart now",
            onSelect: () => controls.ask({ kind: module.on ? "on" : "off", module }),
            testId: `restart-${module.id}`,
          } as const,
        ]
      : []),
    ...(back === null || !changeable
      ? []
      : [
          {
            icon: "goBack",
            id: "back",
            label: GO_BACK,
            onSelect: () => controls.ask({ kind: "back", module: { ...module, back } }),
            testId: `back-${module.id}`,
          } as const,
        ]),
    {
      icon: "power",
      id: "switch",
      label: ACTION_COPY[module.on ? "off" : "on"].button,
      onSelect: () => controls.ask({ kind: module.on ? "off" : "on", module }),
      testId: `switch-${module.id}`,
    },
    ...(changeable ? [removeItem(controls, module)] : []),
  ];
  return (
    <ModuleRow
      badges={[
        ...(badge === undefined ? [] : [badge]),
        ...(update === null ? [] : [{ label: UPDATE_READY, tone: "info" } as const]),
      ]}
      controls={controls}
      items={items}
      module={module}
      {...(update === null || !changeable
        ? {}
        : { onUpdate: () => controls.ask({ kind: "update", module: { ...module, update } }) })}
    />
  );
}

/** One that an update of the system left behind: it isn't there, but what was written with it is. */
function LeftRow(props: {
  readonly module: LeftModule;
  readonly controls: ModuleInstallerControls;
  readonly view: ModuleInstaller;
}): ReactElement {
  const { controls, module, view } = props;
  const offer = module.found?.state === "ready" ? module.found : undefined;
  const changeable = view.owner && view.available;
  return (
    <ModuleRow
      badges={[{ label: leftState(module), tone: offer === undefined ? "neutral" : "info" }]}
      controls={controls}
      items={changeable ? [removeItem(controls, module)] : []}
      module={module}
      {...(offer === undefined || !changeable
        ? {}
        : { onUpdate: () => controls.ask({ kind: "return", module: offer }) })}
    />
  );
}

function InstalledModules(props: {
  readonly controls: ModuleInstallerControls;
  readonly history: HostHistory;
  readonly now: Date;
  readonly settings: DashboardSettings;
  readonly view: ModuleInstaller;
}): ReactElement {
  const { controls, view } = props;
  const modules = [...view.installed, ...view.left].sort(byName);
  return modules.length === 0 ? (
    <EmptyState
      action={
        <Button
          onClick={() => props.history.push(dashboardPath({ kind: "discover", view: "browse" }))}
        >
          Discover
        </Button>
      }
      title="No modules yet"
    />
  ) : (
    <>
      <ul className="ek-shell-module-list" data-testid="installed-modules">
        {modules.map((module) =>
          "on" in module ? (
            <InstalledRow {...props} key={module.id} module={module} />
          ) : (
            <LeftRow controls={controls} key={module.id} module={module} view={view} />
          ),
        )}
      </ul>
      {view.available ? (
        <LookLine controls={controls}>
          {lookLine("installed", view, controls.look === "failed", props.now)}
        </LookLine>
      ) : undefined}
    </>
  );
}

export function ModulesPage(props: ModulesPageProps): ReactElement {
  const { hasPage, history, settings } = props;
  const controls = useModuleInstaller(props);
  const { dialog, state } = controls;
  const now = props.now?.() ?? new Date();
  const page = useRef<HTMLDivElement>(null);
  const shown = useRef(false);

  // What opened the window may be gone when it closes, as Install is once a module is there. Focus
  // then goes on from the page itself, never from nowhere.
  useEffect(() => {
    const owner = page.current?.ownerDocument;
    if (dialog === undefined && shown.current && owner?.activeElement === owner?.body) {
      page.current?.focus({ preventScroll: true });
    }
    shown.current = dialog !== undefined;
  }, [dialog]);

  const go = (destination: DashboardDestination) => () => history.push(dashboardPath(destination));
  return (
    <div
      className="ek-shell-modules"
      data-testid={`settings-discover-${props.view}`}
      ref={page}
      style={{ display: "grid", gap: designToken("spacing.xl") }}
      tabIndex={-1}
    >
      <PageHeader back={props.back} title={DISCOVER_VIEW_TITLE[props.view]} />
      {state.kind === "loading" ? <LoadingState /> : undefined}
      {state.kind === "denied" ? (
        <EmptyState
          description="Ask an owner if you need access."
          title="Modules aren’t available to you"
        />
      ) : undefined}
      {state.kind === "failed" ? (
        <ErrorState
          actions={
            <Button data-testid="modules-retry" onClick={controls.reload}>
              Retry
            </Button>
          }
          title="Modules could not be loaded"
        />
      ) : undefined}
      {state.kind === "ready" ? (
        props.view === "browse" ? (
          <DiscoverModules controls={controls} now={now} view={state.view} />
        ) : (
          <InstalledModules
            controls={controls}
            history={history}
            now={now}
            settings={settings}
            view={state.view}
          />
        )
      ) : undefined}
      {state.kind === "ready" && dialog !== undefined ? (
        <ModuleChangeDialog
          controls={controls}
          dialog={dialog}
          now={now}
          onOpen={(moduleId) =>
            hasPage(moduleId) ? go({ kind: "module", moduleId, path: "" }) : undefined
          }
          onReview={opensPermissionReview(settings) ? go({ kind: "access-review" }) : undefined}
          onWhoCanUse={
            settings.sections.includes("access")
              ? go({ kind: "settings-section", section: "access" })
              : undefined
          }
          view={state.view}
        />
      ) : undefined}
    </div>
  );
}
