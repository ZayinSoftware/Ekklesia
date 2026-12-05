import { designToken } from "@ekklesia/design-tokens";
import { Button, EmptyState, ErrorState, PageHeader } from "@ekklesia/ui";
import { type ReactElement, type ReactNode, useCallback, useEffect, useId, useState } from "react";
import type {
  DashboardDestination,
  DiscoverView,
  SettingsPageSection,
  SettingsSection,
} from "../dashboard-routes.js";
import {
  type DashboardSettings,
  type DashboardSettingsModule,
  type EkklesiaHostConfig,
  listHostDevices,
  listHostModuleLifecycle,
  loadNavigationLayout,
} from "../host-protocol.js";
import { type InstallationSettings, readInstallationSettings } from "../installation-protocol.js";
import { type InstallationMail, readInstallationMail } from "../mail-protocol.js";
import { SIDEBAR_CHOICE_LABEL } from "./branding.js";
import { DashboardLink } from "./DashboardLink.js";
import { dashboardBack } from "./dashboard-back.js";
import { lastSeenPhrase } from "./display-time.js";
import type { HostHistory } from "./host-history.js";
import { LandingReviewLine } from "./review-count.js";
import {
  DISCOVER_VIEW_COPY,
  navigableModuleSettings,
  opensPermissionReview,
  SETTINGS_SECTION_COPY,
  settingsSectionDestination,
} from "./settings-catalog.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";

/**
 * The Dashboard's Settings pages (ADR 0061).
 *
 * The landing page is an overview of the installation, and Displays, General, Branding, and Email
 * are real pages of their own. Every other section's controls do not exist yet, so each says so
 * plainly rather than showing fake fields; the work that builds a section replaces its placeholder.
 */

const BACK_TO_SETTINGS: DashboardDestination = { kind: "settings" };

/**
 * Where a Settings page was opened from (ADR 0063): the raw `?return=` value, judged by
 * `parseReturnTarget` inside `dashboardBack`, and the names of the modules a person might be going
 * back to, so Back can say "Back to Signage".
 */
export interface SettingsReturn {
  readonly target: unknown;
  readonly moduleName: (moduleId: string) => string | undefined;
  /** The module's own navigation is showing beside this page (ADR 0068), so the way back to the
   * module is already there and the page's own Back link would only repeat it. */
  readonly moduleNavigation?: boolean;
}

/** Back plus title for a page inside Settings (DESIGN.md §4.8). Back goes to Settings — or, when a
 * module opened this page, to exactly the page it was opened from, if that is a real Dashboard page.
 * Never the browser's own `history.back()`. */
export function settingsBack(history: HostHistory, returnTo?: SettingsReturn) {
  return dashboardBack(history, {
    fallback: BACK_TO_SETTINGS,
    label: (destination) => {
      if (destination.kind === "settings") {
        return "Back to Settings";
      }
      const name =
        destination.kind === "module" ? returnTo?.moduleName(destination.moduleId) : undefined;
      return name === undefined ? "Back" : `Back to ${name}`;
    },
    returnTarget: returnTo?.target,
  });
}

/** One card of the Settings overview: an area, its state in a line or two, and where to change it. */
function SummaryCard(props: {
  readonly testId: string;
  readonly icon: ShellIconName;
  readonly title: string;
  readonly status: ReactNode;
  readonly detail?: ReactNode;
  readonly links: readonly {
    readonly key: string;
    readonly label: string;
    readonly to: DashboardDestination;
    readonly testId: string;
  }[];
  readonly history: HostHistory;
  readonly compact?: boolean;
}): ReactElement {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={props.compact ? "ek-shell-summary ek-shell-summary--compact" : "ek-shell-summary"}
      data-testid={props.testId}
    >
      <h2 className="ek-shell-summary__heading" id={headingId}>
        <ShellIcon name={props.icon} />
        {props.title}
      </h2>
      <div style={{ display: "grid", gap: designToken("spacing.2xs") }}>
        <p className="ek-shell-summary__status" data-testid={`${props.testId}-status`}>
          {props.status}
        </p>
        {props.detail === undefined ? undefined : (
          <p className="ek-shell-summary__detail">{props.detail}</p>
        )}
      </div>
      {props.links.length === 0 ? undefined : (
        <ul className="ek-shell-summary__links">
          {props.links.map((link) => (
            <li key={link.key}>
              <DashboardLink
                className="ek-shell-summary__link"
                data-testid={link.testId}
                history={props.history}
                to={link.to}
                variant="text"
              >
                {link.label}
              </DashboardLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Loaded<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: T }
  | { readonly kind: "failed" };

/** Reads one summary's data once, only when `enabled`; a refusal or failure is just "failed". */
function useSummary<T>(enabled: boolean, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ kind: "loading" });
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const controller = new AbortController();
    load(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) {
          setState({ kind: "ready", value });
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setState({ kind: "failed" });
        }
      },
    );
    return () => controller.abort();
  }, [enabled, load]);
  return state;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function DisplaysSummary(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  readonly now: Date;
}): ReactElement {
  const { config } = props;
  const load = useCallback((signal: AbortSignal) => listHostDevices(config, signal), [config]);
  const devices = useSummary(true, load);
  const active =
    devices.kind === "ready" ? devices.value.filter((device) => !device.revoked) : undefined;
  const latest = active
    ?.filter((device) => device.lastSeenAt !== undefined)
    .sort((a, b) => (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0))[0];
  return (
    <SummaryCard
      detail={
        latest?.lastSeenAt === undefined
          ? active !== undefined && active.length === 0
            ? "Pair a screen with the code it shows."
            : undefined
          : `${latest.name} was last seen ${lastSeenPhrase(latest.lastSeenAt, props.now)}.`
      }
      history={props.history}
      icon="settingsDisplays"
      links={[
        {
          key: "displays",
          label: active !== undefined && active.length === 0 ? "Add a display" : "Manage displays",
          testId: "settings-home-displays",
          to: settingsSectionDestination("displays"),
        },
      ]}
      status={
        devices.kind === "loading"
          ? "Checking…"
          : devices.kind === "failed"
            ? "Couldn't check displays"
            : active?.length === 0
              ? "No displays paired yet"
              : `${plural(active?.length ?? 0, "display", "displays")} paired`
      }
      testId="settings-summary-displays"
      title={SETTINGS_SECTION_COPY.displays.label}
    />
  );
}

function ModulesSummary(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  readonly lifecycle: boolean;
  readonly modules: readonly DashboardSettingsModule[];
}): ReactElement {
  const { config } = props;
  const load = useCallback(
    (signal: AbortSignal) => listHostModuleLifecycle(config, signal),
    [config],
  );
  const lifecycle = useSummary(props.lifecycle, load);
  const installed = lifecycle.kind === "ready" ? lifecycle.value : undefined;
  const off = installed?.filter((module) => module.state === "disabled").length ?? 0;
  const blocked = installed?.filter((module) => module.state === "blocked").length ?? 0;
  const links = [
    ...(props.lifecycle
      ? [
          {
            key: "installed",
            label: "Manage modules",
            testId: "settings-home-discover",
            to: { kind: "discover", view: "installed" } as const,
          },
        ]
      : []),
    ...props.modules.map((module) => ({
      key: `module-${module.id}`,
      label: `${module.name} settings`,
      testId: `settings-home-module-${module.id}`,
      to: { kind: "module-settings", moduleId: module.id } as const,
    })),
  ];
  return (
    <SummaryCard
      detail={
        installed === undefined || installed.length === 0
          ? undefined
          : off === 0 && blocked === 0
            ? "All of them are running."
            : [
                off === 0 ? undefined : `${off} turned off`,
                blocked === 0 ? undefined : `${blocked} can't start`,
              ]
                .filter((part) => part !== undefined)
                .join(" · ")
      }
      history={props.history}
      icon="module"
      links={links}
      status={
        !props.lifecycle
          ? "Module settings"
          : lifecycle.kind === "loading"
            ? "Checking…"
            : lifecycle.kind === "failed"
              ? "Couldn't check modules"
              : installed?.length === 0
                ? "No modules installed"
                : `${plural(installed?.length ?? 0, "module", "modules")} installed`
      }
      testId="settings-summary-modules"
      title="Modules"
    />
  );
}

/**
 * How the Dashboard's navigation is organized (ADR 0067): how many groups there are, and how many
 * modules are in one or on their own, with the one link that changes it. Read from the editor's own
 * view, only for someone who may organize it.
 */
function NavigationSummary(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
}): ReactElement {
  const { config } = props;
  const load = useCallback((signal: AbortSignal) => loadNavigationLayout(config, signal), [config]);
  const layout = useSummary(true, load);
  const ready = layout.kind === "ready" ? layout.value : undefined;
  const grouped = ready?.groups.reduce((sum, group) => sum + group.modules.length, 0) ?? 0;
  const loose = ready?.ungrouped.length ?? 0;
  return (
    <SummaryCard
      detail={
        ready === undefined || grouped + loose === 0
          ? undefined
          : ready.groups.length === 0
            ? loose === 1
              ? "1 module appears on its own in the sidebar."
              : `${loose} modules appear on their own in the sidebar.`
            : [
                `${plural(grouped, "module", "modules")} in groups`,
                loose === 0 ? undefined : `${loose} on ${loose === 1 ? "its" : "their"} own`,
              ]
                .filter((part) => part !== undefined)
                .join(" · ")
      }
      history={props.history}
      icon="settingsNavigation"
      links={[
        {
          key: "navigation",
          label: "Organize navigation",
          testId: "settings-home-navigation",
          to: settingsSectionDestination("navigation"),
        },
      ]}
      status={
        layout.kind === "loading"
          ? "Checking…"
          : layout.kind === "failed"
            ? "Couldn't check navigation"
            : ready?.groups.length === 0
              ? "No groups yet"
              : plural(ready?.groups.length ?? 0, "group", "groups")
      }
      testId="settings-summary-navigation"
      title={SETTINGS_SECTION_COPY.navigation.label}
    />
  );
}

/** Email's line: whether this installation sends email, and if not, that it needs a look. Never the
 * relay or the sender: the page shows those. */
function emailLine(mail: InstallationMail): string {
  if (mail.source === "none") {
    return "Not available on this server";
  }
  if (mail.status === "ready") {
    return mail.source === "host" ? "Sending email, set up on the server" : "Sending email";
  }
  return mail.status === "not-configured" ? "Not set up yet" : "Off: needs a look";
}

function EmailSummary(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
}): ReactElement {
  const { config } = props;
  const load = useCallback((signal: AbortSignal) => readInstallationMail(config, signal), [config]);
  const mail = useSummary(true, load);
  return (
    <SummaryCard
      compact
      history={props.history}
      icon={SETTINGS_SECTION_COPY.email.icon}
      links={[
        {
          key: "email",
          label: `Open ${SETTINGS_SECTION_COPY.email.label}`,
          testId: "settings-home-email",
          to: settingsSectionDestination("email"),
        },
      ]}
      status={
        mail.kind === "loading"
          ? "Checking…"
          : mail.kind === "failed"
            ? "Couldn't check email"
            : emailLine(mail.value)
      }
      testId="settings-summary-email"
      title={SETTINGS_SECTION_COPY.email.label}
    />
  );
}

/** What System can honestly say today: it is not built yet, so its card is one restrained line
 * rather than a "Not available yet" box (ADR 0064). */
const SYSTEM_STATE = "Details aren't shown here yet";

/** General's line: the church's name, or that there is none yet. */
function generalLine(settings: InstallationSettings): string {
  return settings.name === null ? "No church name yet" : `Church name: ${settings.name}`;
}

/** Branding's line: whether there is a logo, and what the sidebar shows. */
function brandingLine(settings: InstallationSettings): string {
  return `${settings.logo === null ? "No logo yet" : "Logo added"} · Sidebar: ${SIDEBAR_CHOICE_LABEL[
    settings.sidebar
  ].toLowerCase()}`;
}

/** General's or Branding's card. Both read the one settings view the landing page asked for. */
function IdentitySummary(props: {
  readonly section: "general" | "branding";
  readonly settings: Loaded<InstallationSettings>;
  readonly history: HostHistory;
}): ReactElement {
  const { section, settings } = props;
  return (
    <SummaryCard
      compact
      history={props.history}
      icon={SETTINGS_SECTION_COPY[section].icon}
      links={[
        {
          key: section,
          label: `Open ${SETTINGS_SECTION_COPY[section].label}`,
          testId: `settings-home-${section}`,
          to: settingsSectionDestination(section),
        },
      ]}
      status={
        settings.kind === "loading"
          ? "Checking…"
          : settings.kind === "failed"
            ? section === "general"
              ? "Couldn't check the name"
              : "Couldn't check branding"
            : section === "general"
              ? generalLine(settings.value)
              : brandingLine(settings.value)
      }
      testId={`settings-summary-${section}`}
      title={SETTINGS_SECTION_COPY[section].label}
    />
  );
}

/**
 * `/settings`: a real landing page, never a redirect to the first section (ADR 0061) — and, since
 * the sidebar already lists every section, not a second copy of that list either (ADR 0064). It
 * answers "what state is this installation in?": how many displays are paired, which modules are
 * installed and running, whether email is being sent, the church's name and branding, and a line for
 * each other area this person may open, each with the one link that changes it. It reads only what
 * already exists — the device list, module lifecycle, the email settings' state, and the church's
 * identity — and only when this person may see that area.
 */
export function SettingsHomePage(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  readonly settings: DashboardSettings;
  /** The signed-in Account, which keys the review count: one viewer's count is never another's. */
  readonly viewerId?: string;
  /** For tests: the clock "last seen" is measured against. */
  readonly now?: () => Date;
}): ReactElement {
  const { settings } = props;
  const modules = navigableModuleSettings(settings);
  const empty = settings.sections.length === 0 && modules.length === 0;
  const visible = (section: SettingsSection) => settings.sections.includes(section);
  const others = (["general", "branding", "email", "system"] as const).filter(visible);
  const showModules = visible("discover") || modules.length > 0;
  const { config } = props;
  const loadIdentity = useCallback(
    (signal: AbortSignal) => readInstallationSettings(config, signal),
    [config],
  );
  // One read for both General's and Branding's lines, and only for someone who may open them.
  const identity = useSummary(visible("general") || visible("branding"), loadIdentity);
  return (
    <div data-testid="settings-home" style={{ display: "grid", gap: designToken("spacing.xl") }}>
      <PageHeader
        description="The state of this installation, and where to change it."
        title="Settings"
      />
      {empty ? (
        <EmptyState
          description="Ask an administrator if you need to change how something works."
          title="There are no settings for you to change"
        />
      ) : undefined}
      {visible("displays") ||
      showModules ||
      visible("navigation") ||
      visible("accounts") ||
      visible("access") ? (
        <div className="ek-shell-overview">
          {visible("accounts") ? (
            // Accounts (ADR 0097 design §3.1). Its line is the section's own description: reading
            // the directory here would be a recorded read nobody asked for (design §7.3).
            <SummaryCard
              history={props.history}
              icon={SETTINGS_SECTION_COPY.accounts.icon}
              links={[
                {
                  key: "accounts",
                  label: "Open Accounts",
                  testId: "settings-home-accounts",
                  to: settingsSectionDestination("accounts"),
                },
              ]}
              status={SETTINGS_SECTION_COPY.accounts.description}
              testId="settings-summary-accounts"
              title={SETTINGS_SECTION_COPY.accounts.label}
            />
          ) : undefined}
          {visible("access") ? (
            // Roles & Access (ADR 0097 design §3.1), with how many permissions wait for review for a
            // viewer who may review them (task 19d), and nothing asked for anyone else.
            <SummaryCard
              {...(opensPermissionReview(settings)
                ? {
                    detail: <LandingReviewLine config={props.config} key={props.viewerId ?? ""} />,
                  }
                : {})}
              history={props.history}
              icon={SETTINGS_SECTION_COPY.access.icon}
              links={[
                {
                  key: "access",
                  label: "Open Roles & Access",
                  testId: "settings-home-access",
                  to: settingsSectionDestination("access"),
                },
              ]}
              status={SETTINGS_SECTION_COPY.access.description}
              testId="settings-summary-access"
              title={SETTINGS_SECTION_COPY.access.label}
            />
          ) : undefined}
          {visible("displays") ? (
            <DisplaysSummary
              config={props.config}
              history={props.history}
              now={props.now?.() ?? new Date()}
            />
          ) : undefined}
          {visible("navigation") ? (
            <NavigationSummary config={props.config} history={props.history} />
          ) : undefined}
          {showModules ? (
            <ModulesSummary
              config={props.config}
              history={props.history}
              lifecycle={visible("discover")}
              modules={modules}
            />
          ) : undefined}
        </div>
      ) : undefined}
      {others.length > 0 ? (
        <div className="ek-shell-overview ek-shell-overview--compact">
          {others.map((section) =>
            section === "email" ? (
              <EmailSummary config={props.config} history={props.history} key={section} />
            ) : section === "general" || section === "branding" ? (
              <IdentitySummary
                history={props.history}
                key={section}
                section={section}
                settings={identity}
              />
            ) : (
              <SummaryCard
                compact
                history={props.history}
                icon={SETTINGS_SECTION_COPY[section].icon}
                key={section}
                links={[
                  {
                    key: section,
                    label: `Open ${SETTINGS_SECTION_COPY[section].label}`,
                    testId: `settings-home-${section}`,
                    to: settingsSectionDestination(section),
                  },
                ]}
                status={SYSTEM_STATE}
                testId={`settings-summary-${section}`}
                title={SETTINGS_SECTION_COPY[section].label}
              />
            ),
          )}
        </div>
      ) : undefined}
    </div>
  );
}

/** The sections that are still placeholders. Displays (`DisplaysSettingsPage`), General
 * (`GeneralSettingsPage`) and Branding (`BrandingSettingsPage`, ADR 0102 §9), Email
 * (`EmailSettingsPage`, ADR 0107), Navigation (`NavigationSettingsPage`, ADR 0067), Accounts, and
 * Roles & Access (ADR 0097) are real pages. */
export type PlaceholderSettingsSection = Exclude<
  SettingsPageSection,
  "displays" | "email" | "general" | "branding" | "navigation" | "accounts" | "access"
>;

const SECTION_NOT_YET: Readonly<Record<PlaceholderSettingsSection, string>> = Object.freeze({
  system: "Version, health, and diagnostics for this installation will appear here.",
});

/** `/settings/discover/<view>`: one of Discover's views, not built yet. Module lifecycle lives
 * here; configuring a module is its own `/settings/<module-id>`. */
export function DiscoverPage(props: {
  readonly history: HostHistory;
  readonly view: DiscoverView;
  readonly returnTo?: SettingsReturn;
}): ReactElement {
  const copy = DISCOVER_VIEW_COPY[props.view];
  return (
    <div
      data-testid={`settings-discover-${props.view}`}
      style={{ display: "grid", gap: designToken("spacing.xl") }}
    >
      <PageHeader
        back={settingsBack(props.history, props.returnTo)}
        description={copy.description}
        eyebrow="Discover"
        title={copy.title}
      />
      <EmptyState description={copy.notYet} title="Not available yet" />
    </div>
  );
}

/** `/settings/<section>`: a platform section the person may see, not built yet. */
export function SettingsSectionPage(props: {
  readonly history: HostHistory;
  readonly section: PlaceholderSettingsSection;
  readonly returnTo?: SettingsReturn;
  /** What a placeholder already shows above its notice: System's review card (design §3.15). */
  readonly children?: ReactNode;
}): ReactElement {
  const copy = SETTINGS_SECTION_COPY[props.section];
  return (
    <div
      data-testid={`settings-section-${props.section}`}
      style={{ display: "grid", gap: designToken("spacing.xl") }}
    >
      <PageHeader
        back={settingsBack(props.history, props.returnTo)}
        description={copy.description}
        title={copy.label}
      />
      {props.children}
      <EmptyState description={SECTION_NOT_YET[props.section]} title="Not available yet" />
    </div>
  );
}

/** `/settings/<module-id>`: a running module's settings, not built yet. A module opens it through its
 * navigation capability, which carries where it was so Back returns exactly there (ADR 0063). */
export function ModuleSettingsPage(props: {
  readonly history: HostHistory;
  readonly module: DashboardSettingsModule;
  readonly returnTo?: SettingsReturn;
}): ReactElement {
  return (
    <div data-testid="module-settings" style={{ display: "grid", gap: designToken("spacing.xl") }}>
      <PageHeader
        {...(props.returnTo?.moduleNavigation === true
          ? {}
          : { back: settingsBack(props.history, props.returnTo) })}
        description={`How ${props.module.name} works for your church.`}
        eyebrow="Settings"
        title={props.module.name}
      />
      <EmptyState
        description={`${props.module.name}'s settings will be changed here.`}
        title="Not available yet"
      />
    </div>
  );
}

export type SettingsUnavailableReason = "no-access" | "module-disabled";

/**
 * A Settings address that exists but cannot be opened by this person right now. It never says
 * which of "you may not" or "there is nothing here" applies for a module the person cannot
 * configure, and never echoes the address.
 */
export function SettingsUnavailablePage(props: {
  readonly history: HostHistory;
  readonly reason: SettingsUnavailableReason;
  readonly returnTo?: SettingsReturn;
}): ReactElement {
  const disabled = props.reason === "module-disabled";
  return (
    <div data-testid={disabled ? "settings-module-unavailable" : "settings-no-access"}>
      <PageHeader
        back={settingsBack(props.history, props.returnTo)}
        description={
          disabled
            ? "The module these settings belong to is turned off. Its settings come back when it is turned on again."
            : "These settings aren't available to you. If you need to change them, ask an administrator."
        }
        title={disabled ? "This module is turned off" : "These settings aren't available"}
      />
    </div>
  );
}

/** Settings could not be loaded: the rest of the Dashboard still works, and Retry asks again. */
export function SettingsLoadFailedPage(props: { readonly onRetry: () => void }): ReactElement {
  return (
    <div data-testid="settings-load-failed">
      <ErrorState
        actions={<Button onClick={props.onRetry}>Retry</Button>}
        description="The rest of the Dashboard still works. Try again in a moment."
        title="Settings could not be loaded"
      />
    </div>
  );
}
