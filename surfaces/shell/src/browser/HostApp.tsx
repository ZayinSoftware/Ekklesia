import { designToken } from "@ekklesia/design-tokens";
import type { ModuleUiImporter } from "@ekklesia/module-ui-host";
import { Button, type PageHeaderBack } from "@ekklesia/ui";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  HostAuthError,
  type HostAuthLanding,
  type HostSignInCredentials,
  requestPasswordReset,
  resendVerificationEmail,
  resetPassword,
  signInWithEmail,
  signOutHost,
} from "../auth-protocol.js";
import {
  accountStatusFromSearch,
  accountsPath,
  type DashboardRoute,
  dashboardPath,
  dashboardRouteKey,
  parseDashboardPath,
  returnTargetFromSearch,
} from "../dashboard-routes.js";
import {
  bootstrapHost,
  type DashboardNavigation,
  type DashboardNavigationEntry,
  type DashboardSettings,
  type EkklesiaHostConfig,
  type HostAccountPreferences,
  type HostBootstrap,
  HostProtocolError,
  loadDashboardNavigation,
  loadDashboardSettings,
  loadHostPrincipal,
  NO_SETTINGS_ACCESS,
} from "../host-protocol.js";
import { type InstallationSettings, NEUTRAL_PRESENTATION } from "../installation-protocol.js";
import { resolveModuleRoute } from "../module-navigation.js";
import { parseReturnTarget } from "../return-target.js";
import { retryDelayMs, type ServerPresence } from "../server-presence.js";
import { AccountAccessPage } from "./AccountAccessPage.js";
import { AccountLinkPage } from "./AccountLinkPage.js";
import { AccountHomePage, AccountLoadFailedPage, AppearancePage } from "./AccountPages.js";
import { AccountDetailsPage, AccountsPage } from "./AccountsPages.js";
import type { AuthIdentity } from "./AuthCard.js";
import {
  type AccessEnvironment,
  AccessEnvironmentProvider,
  type FoundAccounts,
  useFoundAccounts,
  viewerTimeZone,
} from "./access-shared.js";
import { createMemoryAppearanceCache } from "./appearance-cache.js";
import {
  type AppearancePreference,
  createDetachedAppearancePreference,
} from "./appearance-preference.js";
import { BrandingSettingsPage } from "./BrandingSettingsPage.js";
import {
  reconcileIdentity,
  type ShellIdentity,
  shellIdentity,
  startPresentationRead,
  titleWithName,
} from "./branding.js";
import { DevicesSettingsPage } from "./DevicesSettingsPage.js";
import { dashboardBack } from "./dashboard-back.js";
import { EmailSettingsPage } from "./EmailSettingsPage.js";
import { ForgotPasswordForm } from "./ForgotPasswordForm.js";
import { ModuleUnavailablePage, NotFoundPage } from "./HostPages.js";
import type { HostHistory } from "./host-history.js";
import { createBrowserHostViewport, type HostViewport } from "./host-viewport.js";
import { type SharedIdentity, useSharedIdentity } from "./identity-settings.js";
import { LoginForm } from "./LoginForm.js";
import { ModulesPage } from "./ModulesPages.js";
import { ModuleUiFrame } from "./ModuleUiFrame.js";
import { createModuleUiNavigation } from "./module-ui-navigation.js";
import { NavigationSettingsPage } from "./NavigationSettingsPage.js";
import {
  createMemoryNavigationExpansion,
  type NavigationExpansionPreference,
} from "./navigation-expansion.js";
import { OverviewPage } from "./OverviewPage.js";
import { PermissionReviewItemPage, PermissionReviewPage } from "./PermissionReviewPages.js";
import { ResetPasswordForm } from "./ResetPasswordForm.js";
import { RolesAccessPage } from "./RolesAccessPage.js";
import { NewRolePage, RolePage, RolesPage } from "./RolesPages.js";
import { ServerAwayStrip } from "./ServerAwayStrip.js";
import { createServerReturn, ServerReturnContext } from "./server-return.js";
import { type ServerNoticeTiming, useServerNotice } from "./server-notice-state.js";
import { SystemReviewCard } from "./review-count.js";
import {
  ModuleSettingsPage,
  SettingsHomePage,
  SettingsLoadFailedPage,
  type SettingsReturn,
  SettingsUnavailablePage,
  settingsBack,
} from "./SettingsPages.js";
import { ShellLayout } from "./ShellLayout.js";
import { SystemSettingsPage } from "./SystemSettingsPage.js";
import {
  isAccessRoute,
  resolveSettingsPage,
  type SettingsPage,
  settingsPageTitle,
  showsSystemReviewCard,
} from "./settings-catalog.js";
import { createMemorySidebarPreference, type SidebarPreference } from "./sidebar-preference.js";
import { ResetLinkInvalid, VerificationNotice, VerificationResult } from "./VerificationScreens.js";
import { YourAccessPage } from "./YourAccessPage.js";

type AuthenticatedPrincipal = Extract<
  HostBootstrap["principal"],
  { readonly kind: "authenticated" }
>;

type BootstrapState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly bootstrap: HostBootstrap }
  | { readonly status: "anonymous" }
  | { readonly status: "access-denied"; readonly principal: AuthenticatedPrincipal }
  | { readonly status: "failed" }
  | { readonly status: "signing-out" }
  | { readonly status: "sign-out-failed" };

type ResolvedBootstrapState = Extract<
  BootstrapState,
  { readonly status: "ready" | "anonymous" | "access-denied" | "failed" }
>;

/**
 * Which host-owned screen an unauthenticated visitor sees.
 *
 * A small explicit union rather than a client-side router: these four screens are the entirety of
 * the platform's anonymous surface, and a routing library would be a dependency and an extra URL
 * authority for a state machine that fits on a page. Only `reset-password` carries anything, and
 * what it carries came from an emailed link the shell has already stripped from the address bar.
 *
 * None of these states is authenticated, and none can become authenticated: the shell renders the
 * Dashboard only after `/api/v1/principal` says so, exactly as before.
 */
type AuthView =
  | { readonly kind: "sign-in" }
  | { readonly kind: "forgot-password" }
  | { readonly kind: "verification-required"; readonly email: string }
  | { readonly kind: "verification-result"; readonly outcome: VerificationOutcome }
  | { readonly kind: "reset-password"; readonly token: string }
  | { readonly kind: "reset-link-invalid" };

type VerificationOutcome =
  | { readonly kind: "verified" }
  | { readonly kind: "failed"; readonly expired: boolean };

function authViewFromLanding(landing: HostAuthLanding | undefined): AuthView {
  if (!landing) {
    return { kind: "sign-in" };
  }
  if (landing.kind === "verified") {
    return { kind: "verification-result", outcome: { kind: "verified" } };
  }
  if (landing.kind === "verification-failed") {
    return {
      kind: "verification-result",
      outcome: { expired: landing.expired, kind: "failed" },
    };
  }
  if (landing.kind === "reset-password") {
    return { kind: "reset-password", token: landing.token };
  }
  return { kind: "reset-link-invalid" };
}

export interface HostAppProps {
  /** Must be a stable reference: bootstrap re-runs whenever it changes, so a fresh object literal
   * built during render would re-fetch forever. The browser entry point builds it once at module
   * scope. */
  readonly config: EkklesiaHostConfig;
  /**
   * What an emailed verification or reset link asked this browser to show, already parsed.
   *
   * Supplied by the entry point rather than read here, so this component still touches no browser
   * global. It only ever selects among the host's own anonymous screens: it can name no destination,
   * so there is nothing an open redirect could use.
   */
  readonly authLanding?: HostAuthLanding;
  /**
   * The address bar (ADR 0057). The current path decides which page is open, so a refresh, a
   * bookmark, and Back and Forward all land where the person was. The entry point passes the
   * browser's; tests pass an in-memory one. Must be a stable reference.
   */
  readonly history: HostHistory;
  /** Names the browser tab after the open page. Supplied by the entry point, which owns `document`;
   * left unset, the shell names nothing. */
  readonly setDocumentTitle?: (title: string) => void;
  /**
   * Whether the page is laid out for a phone (ADR 0058). The entry point passes the browser's media
   * query; left unset, the wide layout. Must be a stable reference.
   */
  readonly viewport?: HostViewport;
  /**
   * Where the desktop sidebar's expanded or collapsed mode is remembered (ADR 0058). The entry point
   * passes this browser's storage; left unset, the mode lasts only as long as this component.
   */
  readonly sidebarPreference?: SidebarPreference;
  /**
   * Which navigation groups this browser keeps folded shut (ADR 0067). The entry point passes this
   * browser's storage; left unset, the choice lasts only as long as this component.
   */
  readonly navigationExpansion?: NavigationExpansionPreference;
  /**
   * The signed-in person's appearance and motion as this page applies them (ADR 0062). The entry
   * point passes one over the document's theme controller and this browser's pre-paint cache; left
   * unset, choices apply to nothing and last only as long as this component. Must be a stable
   * reference.
   */
  readonly appearance?: AppearancePreference;
  /**
   * Whether the server is answering, watched through {@link config}'s own requests. While it starts
   * again or is updated the Dashboard says so, and then shows the modules there are. The entry point passes
   * it; left unset, nothing is watched. Must be a stable reference.
   */
  readonly presence?: ServerPresence;
  /** Loads this page again, when the person asks for it because the server has a newer Dashboard. */
  readonly reload?: () => void;
  /** For tests: how often the server is asked what everyone has to know. Must be a stable reference. */
  readonly noticeTiming?: ServerNoticeTiming;
  /** Test-only seam, forwarded to {@link ModuleUiFrame}. Production composition leaves it unset. */
  readonly importModule?: ModuleUiImporter;
  /**
   * Test-only seam: the clock, time zone, and locale the access pages read ends in. Production
   * composition leaves it unset, and they are the browser's own.
   */
  readonly accessClock?: {
    readonly now: () => Date;
    /** A rate limit's monotonic clock, in milliseconds; `performance.now()` when unset. */
    readonly monotonic?: () => number;
    readonly timeZone: string;
    readonly locale?: string;
  };
}

/**
 * The host's full-page messages (loading, failure, sign-out), in the platform's semantic tokens
 * (ADR 0039). The signed-in Dashboard's own frame is `ShellLayout` (ADR 0058).
 */
const NO_SECTIONS: DashboardSettings["sections"] = [];
const shellStyles = {
  actions: { display: "flex", gap: designToken("spacing.sm"), justifyContent: "center" },
  message: {
    color: designToken("text.secondary"),
    display: "grid",
    fontFamily: designToken("typography.family-sans"),
    gap: designToken("spacing.md"),
    justifyItems: "center",
    margin: 0,
    padding: designToken("spacing.lg"),
    textAlign: "center",
  },
} as const;

/** Identity, not placement: moving a module between groups does not reset what is open. */
function moduleKey(entry: DashboardNavigationEntry): string {
  return `${entry.descriptor.id}@${entry.descriptor.version}`;
}

function allEntries(bootstrap: HostBootstrap): readonly DashboardNavigationEntry[] {
  return [
    ...bootstrap.navigation.groups.flatMap((group) => group.modules),
    ...bootstrap.navigation.ungrouped,
  ];
}

function SettingsPageView(props: {
  readonly config: EkklesiaHostConfig;
  readonly page: SettingsPage;
  readonly history: HostHistory;
  readonly onRetry: () => void;
  readonly onNavigationChanged: () => void;
  /** Modules were installed, removed, turned on or off: resolves once the Dashboard shows them. */
  readonly onModulesChanged: () => Promise<void>;
  readonly hasModulePage: (moduleId: string) => boolean;
  /** How often the server was away and came back. */
  readonly serverReturns: number;
  readonly serverAway: boolean;
  /** What Branding shares with the shell: what it reads or saves, and the shell's own read after a
   * change whose outcome isn't known. */
  readonly identity: SharedIdentity;
  /** Told the church's time zone whenever Settings → System reads or saves it (ADR 0142). */
  readonly onTimeZone: (timeZone: string | null) => void;
  /** The church's time zone as it was last read. */
  readonly timeZone: string | null | undefined;
  readonly returnTo: SettingsReturn;
  readonly access: (settings: DashboardSettings) => AccessEnvironment;
  readonly settings: DashboardSettings | undefined;
}): ReactElement {
  const { config, page, history, returnTo } = props;
  const toRolesAccess = () =>
    dashboardBack(history, {
      fallback: { kind: "settings-section", section: "access" },
      label: () => "Back to Roles & Access",
    });
  /** An Account's details go back to Accounts with the status filter they were opened with
   * (`?status=`, read safely; never a search text), so the list is as the viewer left it. */
  const toAccounts = (): PageHeaderBack => {
    const href = accountsPath(accountStatusFromSearch(history.search()));
    return { href, label: "Back to Accounts", onBack: () => history.push(href) };
  };
  /** An Account's access opened from that Account's details goes back to them (design §2.4), and
   * only to them: the one approved return target, with the same opaque id, while Accounts is listed.
   * Anything else is Roles & Access, its parent. */
  const toAccountAccessParent = (accountId: string, settings: DashboardSettings) => {
    const target = parseReturnTarget(returnTargetFromSearch(history.search()));
    return target?.kind === "account-details" &&
      target.accountId === accountId &&
      settings.sections.includes("accounts")
      ? dashboardBack(history, {
          fallback: target,
          label: () => "Back to Account",
        })
      : toRolesAccess();
  };
  const toRoles = () =>
    dashboardBack(history, { fallback: { kind: "access-roles" }, label: () => "Back to Roles" });
  const toReview = () =>
    dashboardBack(history, {
      fallback: { kind: "access-review" },
      label: () => "Back to Permission review",
    });
  /** The devices, or one of them: one element for both, so that moving between them keeps what was
   * read. */
  const devices = (deviceId: string | undefined): ReactElement => (
    <DevicesSettingsPage
      back={settingsBack(history, returnTo)}
      config={config}
      deviceId={deviceId}
      history={history}
      key="devices"
      moduleName={returnTo.moduleName}
    />
  );
  switch (page.kind) {
    case "home":
      return (
        <SettingsHomePage
          config={config}
          history={history}
          settings={page.settings}
          viewerId={props.access(page.settings).viewerId}
        />
      );
    case "account-details": {
      const environment = props.access(page.settings);
      return (
        // Keyed by the exact viewer and Account, unambiguously, so two Accounts that look alike
        // never share a page's state (ADR 0100).
        <AccessEnvironmentProvider
          key={JSON.stringify(["account-details", environment.viewerId, page.accountId])}
          value={environment}
        >
          <AccountDetailsPage accountId={page.accountId} back={toAccounts()} />
        </AccessEnvironmentProvider>
      );
    }
    case "device":
      return devices(page.deviceId);
    case "account-link":
      return <AccountLinkPage history={history} page={page} />;
    case "access-account":
      return (
        <AccessEnvironmentProvider
          key={JSON.stringify(["access-account", page.accountId])}
          value={props.access(page.settings)}
        >
          <AccountAccessPage
            accountId={page.accountId}
            back={toAccountAccessParent(page.accountId, page.settings)}
          />
        </AccessEnvironmentProvider>
      );
    case "access-roles":
      return (
        <AccessEnvironmentProvider key="roles" value={props.access(page.settings)}>
          <RolesPage back={toRolesAccess()} />
        </AccessEnvironmentProvider>
      );
    case "access-role":
      return (
        <AccessEnvironmentProvider key={`role|${page.roleId}`} value={props.access(page.settings)}>
          <RolePage back={toRoles()} roleId={page.roleId} />
        </AccessEnvironmentProvider>
      );
    case "access-role-new":
      return (
        <AccessEnvironmentProvider key="new-role" value={props.access(page.settings)}>
          <NewRolePage back={toRoles()} />
        </AccessEnvironmentProvider>
      );
    // Permission review (task 19d). Keyed by the viewer, and an item by its permission too, so a
    // review read for one viewer or one permission is never shown for another.
    case "access-review": {
      const environment = props.access(page.settings);
      return (
        <AccessEnvironmentProvider
          key={JSON.stringify(["access-review", environment.viewerId])}
          value={environment}
        >
          <PermissionReviewPage back={toRolesAccess()} />
        </AccessEnvironmentProvider>
      );
    }
    case "access-review-item": {
      const environment = props.access(page.settings);
      return (
        <AccessEnvironmentProvider
          key={JSON.stringify(["access-review-item", environment.viewerId, page.permissionId])}
          value={environment}
        >
          <PermissionReviewItemPage back={toReview()} permissionId={page.permissionId} />
        </AccessEnvironmentProvider>
      );
    }
    case "section":
      return page.section === "accounts" && props.settings !== undefined ? (
        // Keyed by the viewer only, never by the filter: changing `?status=` keeps the submitted
        // search, and another Account signing in starts a fresh page (design §8 P1).
        <AccessEnvironmentProvider
          key={`accounts|${props.access(props.settings).viewerId}`}
          value={props.access(props.settings)}
        >
          <AccountsPage
            back={settingsBack(history, returnTo)}
            status={accountStatusFromSearch(history.search())}
          />
        </AccessEnvironmentProvider>
      ) : page.section === "access" && props.settings !== undefined ? (
        <AccessEnvironmentProvider key="overview" value={props.access(props.settings)}>
          <RolesAccessPage back={settingsBack(history, returnTo)} />
        </AccessEnvironmentProvider>
      ) : page.section === "devices" ? (
        devices(undefined)
      ) : page.section === "email" ? (
        <EmailSettingsPage back={settingsBack(history, returnTo)} config={config} />
      ) : page.section === "branding" ? (
        <BrandingSettingsPage
          back={settingsBack(history, returnTo)}
          config={config}
          identity={props.identity}
        />
      ) : page.section === "navigation" ? (
        <NavigationSettingsPage
          back={settingsBack(history, returnTo)}
          config={config}
          onNavigationChanged={props.onNavigationChanged}
          serverReturns={props.serverReturns}
          // What the top of the sidebar shows is the platform owner's (ADR 0134), whom Settings
          // offers Branding.
          sidebarChoice={
            props.settings?.sections.includes("branding") === true ? props.identity : undefined
          }
        />
      ) : page.section === "access" || page.section === "accounts" ? (
        <NotFoundPage history={history} />
      ) : page.section === "system" ? (
        // What the installation runs (ADR 0130), under Permission review's card (design §3.15).
        <SystemSettingsPage
          away={props.serverAway}
          back={settingsBack(history, returnTo)}
          config={config}
          onOpenModules={() => history.push(dashboardPath({ kind: "discover", view: "installed" }))}
          onTimeZone={props.onTimeZone}
          onUpdatesChanged={props.onModulesChanged}
          revision={props.serverReturns}
          timeZone={props.timeZone}
        >
          {props.settings !== undefined && showsSystemReviewCard(props.settings) ? (
            <SystemReviewCard
              config={config}
              history={history}
              key={props.access(props.settings).viewerId}
            />
          ) : undefined}
        </SystemSettingsPage>
      ) : (
        <NotFoundPage history={history} />
      );
    case "discover":
      return (
        <ModulesPage
          back={settingsBack(history, returnTo)}
          config={config}
          hasPage={props.hasModulePage}
          history={history}
          onModulesChanged={props.onModulesChanged}
          revision={props.serverReturns}
          settings={page.settings}
          view={page.view}
        />
      );
    case "module":
      return <ModuleSettingsPage history={history} module={page.module} returnTo={returnTo} />;
    case "unavailable":
      return <SettingsUnavailablePage history={history} reason={page.reason} returnTo={returnTo} />;
    case "load-failed":
      return <SettingsLoadFailedPage onRetry={props.onRetry} />;
    case "not-found":
      return <NotFoundPage history={history} />;
  }
}

/** A stable identity for "which page is showing", so a non-canonical spelling of the same page is
 * not a page change. */
function routeKey(route: DashboardRoute): string {
  return dashboardRouteKey(route);
}

/**
 * A `?return=` value the Settings pages may use (ADR 0063), or `undefined`. `parseReturnTarget`
 * accepts only a canonical same-origin Dashboard address; a module's address is additionally checked
 * against the modules actually running here and the routes each declares, so Back never points at a
 * module that is not running or at a page it does not have.
 */
function usableReturnTarget(
  raw: string | undefined,
  entries: readonly DashboardNavigationEntry[],
): string | undefined {
  const destination = parseReturnTarget(raw);
  if (destination === undefined) {
    return undefined;
  }
  if (destination.kind !== "module") {
    return raw;
  }
  const entry = entries.find((candidate) => candidate.descriptor.id === destination.moduleId);
  return entry !== undefined && resolveModuleRoute(entry.pages, destination.path) !== undefined
    ? raw
    : undefined;
}

/**
 * One mounted module UI and the navigation capability it is handed (ADR 0063). The capability is
 * created once per mount and reads the address bar live, so it is the same object for the module's
 * whole life however often it moves between its pages, and the frame never remounts because of it.
 */
function MountedModule(props: {
  readonly bootstrap: HostBootstrap;
  readonly config: EkklesiaHostConfig;
  readonly entry: DashboardNavigationEntry;
  readonly history: HostHistory;
  readonly importModule?: ModuleUiImporter;
  readonly onAuthorizationResponse: (status: 401 | 403) => void;
  /** Told of each address this module puts in place of its current one; stable for the shell's life. */
  readonly onReplace: (path: string) => void;
}): ReactElement {
  const { bootstrap, entry, history, onReplace } = props;
  const settingsRef = useRef(bootstrap.settings);
  settingsRef.current = bootstrap.settings;
  const moduleId = entry.descriptor.id;
  const navigation = useMemo(
    () =>
      createModuleUiNavigation({
        hasSettings: () => {
          const settings = settingsRef.current;
          return (
            settings !== "unavailable" &&
            settings.modules.some((module) => module.id === moduleId && module.available)
          );
        },
        history,
        moduleId,
        onReplace,
        pages: entry.pages,
      }),
    [entry.pages, history, moduleId, onReplace],
  );
  return (
    <ModuleUiFrame
      config={props.config}
      descriptor={entry.descriptor}
      {...(props.importModule ? { importModule: props.importModule } : {})}
      navigation={navigation}
      onAuthorizationResponse={props.onAuthorizationResponse}
      principal={bootstrap.principal}
      timeZone={bootstrap.timeZone}
    />
  );
}

function HostMessage(props: {
  readonly children: string;
  readonly testId: string;
  readonly actions?: ReactElement;
}): ReactElement {
  return (
    <main aria-live="polite" data-testid={props.testId} style={shellStyles.message}>
      <p style={{ margin: 0 }}>{props.children}</p>
      {props.actions}
    </main>
  );
}

/** An answer that hasn't come by then isn't coming: what the Dashboard opens with is asked for again. */
const OPENING_LIMIT_MS = 30_000;

/**
 * Principal first, navigation second. A 403 after an authenticated principal is authorization, not
 * evidence that the session vanished. Re-read the principal once only to close the narrow race where
 * a session expires between those two sequential requests.
 */
async function resolveBootstrapState(
  config: EkklesiaHostConfig,
  signal: AbortSignal,
): Promise<ResolvedBootstrapState> {
  try {
    const bootstrap = await bootstrapHost(config, signal);
    // Only a person signs into the Dashboard. The test is `=== "authenticated"` and never "not
    // anonymous", so a principal class added later cannot quietly become a Dashboard login — which
    // is precisely how a paired display device would otherwise have walked in (ADR 0036). In
    // practice `/api/v1/principal` never reports a device at all; this is the second lock.
    return bootstrap.principal.kind === "authenticated"
      ? { bootstrap: { ...bootstrap, principal: bootstrap.principal }, status: "ready" }
      : { status: "anonymous" };
  } catch (error) {
    if (error instanceof HostProtocolError && error.code === "HOST_UNAUTHENTICATED") {
      return { status: "anonymous" };
    }
    if (error instanceof HostProtocolError && error.code === "HOST_ACCESS_DENIED") {
      try {
        const principal = await loadHostPrincipal(config, signal);
        return principal.kind === "authenticated"
          ? { principal, status: "access-denied" }
          : { status: "anonymous" };
      } catch {
        return { status: "failed" };
      }
    }
    return { status: "failed" };
  }
}

/**
 * The Ekklesia Dashboard shell and its host-owned authentication boundary.
 *
 * The login form replaces the protected application in place. There is no redirect parameter,
 * return value, or location assignment in this shell, so the current internal Dashboard URL simply
 * remains the current URL through sign-in — a deep link opens on its own page once the person has
 * signed in — and no external/protocol-relative value can become a navigation sink. The shell only
 * ever moves between its own paths (ADR 0057). Modules receive the same context after
 * authentication; they neither render platform login nor receive sign-in/sign-out controls.
 */
export function HostApp(props: HostAppProps): ReactElement {
  const [state, setState] = useState<BootstrapState>({ status: "loading" });
  // The church's name, logo, and sidebar choice (ADR 0102 §9): read with the principal, and neutral
  // when nothing is set, it can't be read, or it doesn't answer in time. Settings' answers update it,
  // field by field, only ever to something newer.
  const [identityShown, setIdentityShown] = useState<ShellIdentity>(() =>
    shellIdentity(NEUTRAL_PRESENTATION),
  );
  const presentation = identityShown.presentation;
  const seeSettings = useCallback((settings: InstallationSettings): void => {
    setIdentityShown((shown) => reconcileIdentity(shown, settings));
  }, []);
  // After a change whose outcome isn't known, the shell reads the settings itself, so leaving the
  // page that made it can't leave the sidebar, the tab title, or the other page showing older ones.
  const sharedIdentity = useSharedIdentity(props.config, seeSettings);
  const { clear: clearIdentityCheck } = sharedIdentity;
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const activeTransitionRef = useRef<AbortController | undefined>(undefined);
  const revalidationRef = useRef<AbortController | undefined>(undefined);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const mainRef = useRef<HTMLElement>(null);
  const shownRouteRef = useRef<string | undefined>(undefined);
  // The address a module is putting in place of the shown page's while someone is working inside it.
  const respelledRouteRef = useRef<string | undefined>(undefined);
  const { config, history, importModule, setDocumentTitle } = props;
  const onModuleReplace = useCallback(
    (path: string): void => {
      const main = mainRef.current;
      // Focus in a module shows here as the module's container: its content is in a shadow root.
      // Focus on the page's region itself is only where the last move left it.
      const focused = main?.ownerDocument.activeElement ?? null;
      const insideModule = focused !== main && main?.contains(focused) === true;
      // A module that opens another of its pages and corrects that address at once has still moved.
      const from = routeKey(parseDashboardPath(history.pathname()));
      const onShownPage = from === shownRouteRef.current || from === respelledRouteRef.current;
      respelledRouteRef.current = insideModule && onShownPage ? path : undefined;
    },
    [history],
  );
  // Fallbacks for a composition that supplies neither; created once, so they stay stable.
  const [fallbackViewport] = useState(() => createBrowserHostViewport(undefined));
  const [fallbackPreference] = useState(() => createMemorySidebarPreference());
  const [fallbackExpansion] = useState(() => createMemoryNavigationExpansion());
  const [fallbackAppearance] = useState(() =>
    createDetachedAppearancePreference(createMemoryAppearanceCache()),
  );
  const viewport = props.viewport ?? fallbackViewport;
  const sidebarPreference = props.sidebarPreference ?? fallbackPreference;
  const navigationExpansion = props.navigationExpansion ?? fallbackExpansion;
  const appearance = props.appearance ?? fallbackAppearance;
  const subscribe = useCallback((listener: () => void) => history.subscribe(listener), [history]);
  // The whole address, so a change of query alone (a new place to return to) re-renders too.
  const readAddress = useCallback(() => `${history.pathname()}${history.search()}`, [history]);
  const address = useSyncExternalStore(subscribe, readAddress, readAddress);
  const pathname = address.split("?")[0] ?? "/";
  const search = address.slice(pathname.length);
  const route = useMemo(() => parseDashboardPath(pathname), [pathname]);
  // An Account found by Find an Account is named by the address typed only while the viewer stays in
  // Roles & Access, and only for this viewer (ADR 0097 §4, design §8 P1).
  const viewerId =
    state.status === "ready" && state.bootstrap.principal.kind === "authenticated"
      ? state.bootstrap.principal.userId
      : undefined;
  const inRolesAccess =
    viewerId !== undefined &&
    ((route.kind === "settings-section" && route.section === "access") ||
      isAccessRoute(route.kind) ||
      (route.kind === "account-link" && route.page === "access-account"));
  const found: FoundAccounts = useFoundAccounts(inRolesAccess, viewerId);
  // Initialized once from the landing the entry point parsed. A later sign-out or a "back to sign
  // in" action moves it back to the form; nothing re-reads the URL, so a stale emailed parameter
  // cannot resurrect a screen the person has left.
  const [authView, setAuthView] = useState<AuthView>(() => authViewFromLanding(props.authLanding));

  const beginTransition = useCallback(() => {
    activeTransitionRef.current?.abort();
    revalidationRef.current?.abort();
    revalidationRef.current = undefined;
    const controller = new AbortController();
    activeTransitionRef.current = controller;
    generationRef.current += 1;
    return { controller, generation: generationRef.current };
  }, []);

  const isCurrent = useCallback(
    (controller: AbortController, generation: number): boolean =>
      mountedRef.current &&
      !controller.signal.aborted &&
      activeTransitionRef.current === controller &&
      generationRef.current === generation,
    [],
  );

  /**
   * Every resolved bootstrap reconciles the page's appearance with the account (ADR 0062): the
   * account's preferences replace whatever this browser cached, so a choice made on another device
   * is in effect here from this load on. A signed-out page follows the system and keeps no cached
   * choice, so the next person to use this browser does not inherit one. An account that could not
   * be loaded leaves the cached choice alone rather than guessing.
   */
  const commitResolvedState = useCallback(
    (resolved: ResolvedBootstrapState): void => {
      if (resolved.status === "ready" && resolved.bootstrap.account !== "unavailable") {
        appearance.apply(resolved.bootstrap.account.preferences);
      } else if (resolved.status === "anonymous") {
        appearance.forget();
      }
      setState(resolved);
    },
    [appearance],
  );

  /**
   * The navigation was reorganized in Settings → Navigation (ADR 0067): read it again, so the sidebar
   * shows the new arrangement at once. Only the navigation is replaced — the open page, its module,
   * and everything else stay as they are, and a failed read leaves the last good navigation in place.
   */
  const navigationReload = useRef<AbortController | undefined>(undefined);
  const refreshNavigation = useCallback((): void => {
    navigationReload.current?.abort();
    const controller = new AbortController();
    navigationReload.current = controller;
    loadDashboardNavigation(config, controller.signal).then(
      (navigation: DashboardNavigation) => {
        if (controller.signal.aborted || !mountedRef.current) {
          return;
        }
        setState((current) =>
          current.status === "ready"
            ? { ...current, bootstrap: { ...current.bootstrap, navigation } }
            : current,
        );
      },
      () => {
        if (!controller.signal.aborted) {
          console.error("[ekklesia] navigation could not be refreshed");
        }
      },
    );
  }, [config]);
  useEffect(() => () => navigationReload.current?.abort(), []);

  /** The church's time zone as Settings → System last read or saved it (ADR 0142), so a module opened
   * next is given it without another load. */
  const recordTimeZone = useCallback((timeZone: string | null): void => {
    setState((current) =>
      current.status === "ready" && current.bootstrap.timeZone !== timeZone
        ? { ...current, bootstrap: { ...current.bootstrap, timeZone } }
        : current,
    );
  }, []);

  /**
   * There are other modules than before (ADR 0143): the sidebar and the settings are read again, and
   * everything else stays as it is. What can't be read stays as it was.
   */
  const refreshModules = useCallback(async (): Promise<void> => {
    navigationReload.current?.abort();
    const controller = new AbortController();
    navigationReload.current = controller;
    const [navigation, settings] = await Promise.allSettled([
      loadDashboardNavigation(config, controller.signal),
      loadDashboardSettings(config, controller.signal),
    ]);
    if (controller.signal.aborted || !mountedRef.current) {
      return;
    }
    if (navigation.status === "rejected" || settings.status === "rejected") {
      console.error("[ekklesia] navigation could not be refreshed");
    }
    setState((current) =>
      current.status === "ready"
        ? {
            ...current,
            bootstrap: {
              ...current.bootstrap,
              ...(navigation.status === "fulfilled" ? { navigation: navigation.value } : {}),
              ...(settings.status === "fulfilled" ? { settings: settings.value } : {}),
            },
          }
        : current,
    );
  }, [config]);

  const { presence } = props;
  const [serverReturns, setServerReturns] = useState(0);
  const [serverAway, setServerAway] = useState(false);
  useEffect(() => {
    if (presence === undefined) {
      return;
    }
    let was = presence.state();
    return presence.subscribe(() => {
      const now = presence.state();
      setServerAway(now !== "here");
      if (was !== "here" && now === "here") {
        setServerReturns((count) => count + 1);
        void refreshModules();
      }
      was = now;
    });
  }, [presence, refreshModules]);

  const notice = useServerNotice(config, presence, viewerId, props.noticeTiming);
  const serverReturn = useMemo(
    () =>
      presence === undefined || viewerId === undefined
        ? undefined
        : createServerReturn(presence, viewerId),
    [presence, viewerId],
  );
  useEffect(() => presence?.openFor(viewerId), [presence, viewerId]);
  // Someone else signed in in this browser while the server was away: this page isn't theirs to see.
  useEffect(() => {
    if (presence === undefined || viewerId === undefined || serverReturns === 0) {
      return;
    }
    let left = false;
    void presence.signedIn().then((who) => {
      if (!left && typeof who === "string" && who !== viewerId) {
        setBootstrapAttempt((attempt) => attempt + 1);
      }
    });
    return () => {
      left = true;
    };
  }, [presence, serverReturns, viewerId]);
  // What was typed on a page went with it: the next one has no change that isn't saved.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page is what this waits for.
  useEffect(() => presence?.changes.forget(), [pathname, presence, viewerId]);

  /** A saved preference, as the account answered, kept in the bootstrap's copy of the account. */
  const recordSavedPreferences = useCallback((preferences: HostAccountPreferences): void => {
    setState((current) =>
      current.status === "ready" && current.bootstrap.account !== "unavailable"
        ? {
            ...current,
            bootstrap: {
              ...current.bootstrap,
              account: { ...current.bootstrap.account, preferences },
            },
          }
        : current,
    );
  }, []);

  // A non-canonical spelling of a real page (`/example/`) is corrected in place, adding no
  // history entry, so what is bookmarked or shared next is the one canonical address.
  // An Account link that opens nothing (ADR 0100 §8) is never respelled: its address stays as it
  // arrived until the person chooses to open the Account it names.
  useEffect(() => {
    if (
      route.kind !== "not-found" &&
      route.kind !== "account-link" &&
      dashboardPath(route) !== pathname
    ) {
      // The query is kept: it is where to return to (ADR 0063), and respelling the path must not
      // lose it.
      history.replace(`${dashboardPath(route)}${search}`);
    }
  }, [history, pathname, route, search]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeTransitionRef.current?.abort();
      revalidationRef.current?.abort();
    };
  }, []);

  /**
   * Reads what the Dashboard opens with, and shows it. What it returns gives that up.
   *
   * The church's name and logo are asked for beside the principal, so a healthy API adds no wait, and
   * the first screen already shows them. Signing in never depends on them: once the principal is
   * known, they get at most IDENTITY_WAIT_MS more, and a failure or a stall is neutral wording.
   */
  const open = useCallback(
    (onFailed: () => void): (() => void) => {
      const { controller, generation } = beginTransition();
      const reading = new AbortController();
      const giveUp = (): void => reading.abort();
      const limit = setTimeout(giveUp, OPENING_LIMIT_MS);
      controller.signal.addEventListener("abort", giveUp, { once: true });
      const principal = resolveBootstrapState(config, reading.signal);
      const identity = startPresentationRead(config, controller.signal);
      void principal
        .finally(() => clearTimeout(limit))
        .then(async (resolved) => ({ read: await identity.within(), resolved }))
        .then(({ read, resolved }) => {
          if (!isCurrent(controller, generation)) {
            return;
          }
          activeTransitionRef.current = undefined;
          setIdentityShown(shellIdentity(read));
          if (resolved.status === "failed") {
            onFailed();
          } else {
            commitResolvedState(resolved);
          }
        });
      return () => {
        if (activeTransitionRef.current === controller) {
          controller.abort();
          activeTransitionRef.current = undefined;
        }
      };
    },
    [beginTransition, commitResolvedState, config, isCurrent],
  );

  useEffect(() => {
    // The value is an explicit manual-retry generation; reading it is what makes Retry re-run this
    // otherwise config-driven bootstrap effect.
    void bootstrapAttempt;
    setState({ status: "loading" });
    return open(() => {
      console.error("[ekklesia] host bootstrap failed");
      setState({ status: "failed" });
    });
  }, [bootstrapAttempt, open]);

  // A Dashboard that couldn't open goes on trying, and opens once the server is back. Nothing is on the
  // page then, so there is nothing to lose; one that is open is never opened again by itself.
  const failed = state.status === "failed";
  useEffect(() => {
    if (!failed) {
      return;
    }
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let giveUp: (() => void) | undefined;
    const again = (): void => {
      clearTimeout(timer);
      giveUp = open(later);
    };
    function later(): void {
      timer = setTimeout(again, retryDelayMs(tries));
      tries += 1;
    }
    later();
    const stop = presence?.subscribe(() => {
      if (presence.state() === "here") {
        again();
      }
    });
    return () => {
      clearTimeout(timer);
      stop?.();
      giveUp?.();
    };
  }, [failed, open, presence]);

  const authenticate = useCallback(
    async (credentials: HostSignInCredentials, formSignal: AbortSignal): Promise<void> => {
      const { controller, generation } = beginTransition();
      const abortFromForm = (): void => controller.abort();
      formSignal.addEventListener("abort", abortFromForm, { once: true });
      try {
        await signInWithEmail(config, credentials, controller.signal);
        const resolved = await resolveBootstrapState(config, controller.signal);
        if (!isCurrent(controller, generation)) {
          throw new HostAuthError("AUTH_REQUEST_FAILED");
        }
        if (resolved.status === "failed") {
          console.error("[ekklesia] post-sign-in principal resolution failed");
        }
        commitResolvedState(resolved);
        activeTransitionRef.current = undefined;
        if (resolved.status === "anonymous" || resolved.status === "failed") {
          throw new HostAuthError("AUTH_REQUEST_FAILED");
        }
      } finally {
        formSignal.removeEventListener("abort", abortFromForm);
        if (activeTransitionRef.current === controller) {
          activeTransitionRef.current = undefined;
        }
      }
    },
    [beginTransition, commitResolvedState, config, isCurrent],
  );

  const signOut = useCallback(async (): Promise<void> => {
    const { controller, generation } = beginTransition();
    // A read of the church's settings for a change whose outcome wasn't known ends with the session.
    clearIdentityCheck();
    // The authenticated subtree disappears before the request starts. That synchronously schedules
    // ModuleUiFrame cleanup, which invokes the module's unmount and closes its realtime subscriptions.
    setState({ status: "signing-out" });
    try {
      await signOutHost(config, controller.signal);
      const principal = await loadHostPrincipal(config, controller.signal);
      if (!isCurrent(controller, generation)) {
        return;
      }
      // Returning to the anonymous shell always returns to the sign-in form. Without this, signing
      // out while a verification or reset screen was the last anonymous view would show that screen
      // again, describing an emailed link the person has long since finished with.
      setAuthView({ kind: "sign-in" });
      if (principal.kind === "anonymous") {
        appearance.forget();
        setState({ status: "anonymous" });
      } else {
        setState({ status: "sign-out-failed" });
      }
    } catch {
      if (isCurrent(controller, generation)) {
        console.error("[ekklesia] sign out failed");
        setState({ status: "sign-out-failed" });
      }
    } finally {
      if (activeTransitionRef.current === controller) {
        activeTransitionRef.current = undefined;
      }
    }
  }, [appearance, beginTransition, clearIdentityCheck, config, isCurrent]);

  const onAuthorizationResponse = useCallback(
    (status: 401 | 403): void => {
      // Module handlers are not the platform auth authority: one may emit an ordinary local 401,
      // while Ekklesia authorization uses 403 for both anonymous and authenticated denials. Re-read
      // principal once, de-duplicated across a burst of either status. Only an anonymous answer
      // expires the shell; an authenticated answer leaves the module's original response alone. A
      // principal failure is an unavailable platform, never a fabricated logout.
      void status;
      if (revalidationRef.current) {
        return;
      }
      const controller = new AbortController();
      const observedGeneration = generationRef.current;
      revalidationRef.current = controller;
      void loadHostPrincipal(config, controller.signal)
        .then((principal) => {
          if (
            controller.signal.aborted ||
            !mountedRef.current ||
            generationRef.current !== observedGeneration
          ) {
            return;
          }
          if (principal.kind === "anonymous") {
            const transition = beginTransition();
            transition.controller.abort();
            activeTransitionRef.current = undefined;
            setAuthView({ kind: "sign-in" });
            appearance.forget();
            setState({ status: "anonymous" });
          }
        })
        .catch(() => {
          if (
            controller.signal.aborted ||
            !mountedRef.current ||
            generationRef.current !== observedGeneration
          ) {
            return;
          }
          const transition = beginTransition();
          transition.controller.abort();
          activeTransitionRef.current = undefined;
          console.error("[ekklesia] session revalidation failed");
          setState({ status: "failed" });
        })
        .finally(() => {
          if (revalidationRef.current === controller) {
            revalidationRef.current = undefined;
          }
        });
    },
    [appearance, beginTransition, config],
  );

  const openEntry =
    state.status === "ready" && route.kind === "module"
      ? allEntries(state.bootstrap).find((entry) => entry.descriptor.id === route.moduleId)
      : undefined;
  // Which of the open module's own routes this is (ADR 0063): its root, a declared page, or a route
  // beneath one. Anything else is the host's not-found, and the module is not mounted for it.
  const openModuleRoute =
    openEntry !== undefined && route.kind === "module"
      ? resolveModuleRoute(openEntry.pages, route.path)
      : undefined;
  const settingsPage =
    state.status === "ready" &&
    (route.kind === "settings" ||
      route.kind === "settings-section" ||
      route.kind === "discover" ||
      route.kind === "module-settings" ||
      route.kind === "device" ||
      route.kind === "account-details" ||
      route.kind === "access-account" ||
      route.kind === "account-link" ||
      route.kind === "access-roles" ||
      route.kind === "access-role" ||
      route.kind === "access-role-new" ||
      route.kind === "access-review" ||
      route.kind === "access-review-item")
      ? resolveSettingsPage(
          route,
          state.bootstrap.settings,
          new Set(allEntries(state.bootstrap).map((entry) => entry.descriptor.id)),
        )
      : undefined;
  const pageTitle =
    state.status !== "ready"
      ? undefined
      : settingsPage !== undefined
        ? settingsPageTitle(settingsPage)
        : route.kind === "overview"
          ? "Overview"
          : route.kind === "module"
            ? openEntry === undefined
              ? "This page isn’t available"
              : openModuleRoute === undefined
                ? "Page not found"
                : openModuleRoute.page === undefined
                  ? openEntry.name
                  : `${openModuleRoute.page.label} · ${openEntry.name}`
            : route.kind === "account"
              ? "Account"
              : route.kind === "account-section"
                ? route.section === "access"
                  ? "Your access"
                  : "Appearance"
                : "Page not found";
  const shownTitle = state.status === "anonymous" ? "Sign in" : pageTitle;
  const documentTitle =
    shownTitle === undefined ? undefined : titleWithName(shownTitle, presentation);
  // Sign-in and recovery show the name and the logo whenever they are set, whatever the sidebar's
  // choice (ADR 0102 §9; the maintainer's decision, 2026-12-05).
  const identity: AuthIdentity = {
    logoUrl: presentation.logo?.url ?? null,
    name: presentation.name,
  };

  useEffect(() => {
    if (documentTitle !== undefined) {
      setDocumentTitle?.(documentTitle);
    }
  }, [documentTitle, setDocumentTitle]);

  // Moving to another page moves keyboard and screen-reader focus to the new page's content, as a
  // full page load would have. The first page shown after sign-in or a refresh is left alone, and a
  // canonical respelling of the same page is not a move. Neither is a module giving its page another
  // address while someone is typing in it, as when a new record is first saved: moving the focus
  // would lose what they type next.
  const currentRouteKey = routeKey(route);
  useEffect(() => {
    const respelled = respelledRouteRef.current === currentRouteKey;
    respelledRouteRef.current = undefined;
    if (state.status !== "ready") {
      shownRouteRef.current = undefined;
      return;
    }
    if (
      shownRouteRef.current !== undefined &&
      shownRouteRef.current !== currentRouteKey &&
      !respelled
    ) {
      // A new page starts at its top, as a full page load would, and focusing it must not scroll
      // it: focus() alone would scroll the page's top to the very top of the viewport, beneath
      // the phone's sticky header, so every page opened from the drawer started under it.
      const main = mainRef.current;
      main?.focus({ preventScroll: true });
      main?.ownerDocument.scrollingElement?.scrollTo?.({ left: 0, top: 0 });
    }
    shownRouteRef.current = currentRouteKey;
  }, [currentRouteKey, state.status]);

  const retryBootstrap = (): void => setBootstrapAttempt((current) => current + 1);

  if (state.status === "loading") {
    return <HostMessage testId="host-loading">Loading…</HostMessage>;
  }
  if (state.status === "anonymous") {
    const returnToSignIn = (): void => setAuthView({ kind: "sign-in" });
    if (authView.kind === "forgot-password") {
      return (
        <ForgotPasswordForm
          identity={identity}
          onRequestReset={(email, signal) => requestPasswordReset(config, email, signal)}
          onReturnToSignIn={returnToSignIn}
        />
      );
    }
    if (authView.kind === "verification-required") {
      return (
        <VerificationNotice
          email={authView.email}
          identity={identity}
          onResend={(email, signal) => resendVerificationEmail(config, email, signal)}
          onReturnToSignIn={returnToSignIn}
        />
      );
    }
    if (authView.kind === "verification-result") {
      return (
        <VerificationResult
          identity={identity}
          onReturnToSignIn={returnToSignIn}
          outcome={authView.outcome}
        />
      );
    }
    if (authView.kind === "reset-password") {
      return (
        <ResetPasswordForm
          identity={identity}
          onResetPassword={(input, signal) => resetPassword(config, input, signal)}
          onReturnToSignIn={returnToSignIn}
          token={authView.token}
        />
      );
    }
    if (authView.kind === "reset-link-invalid") {
      return <ResetLinkInvalid identity={identity} onReturnToSignIn={returnToSignIn} />;
    }
    return (
      <LoginForm
        identity={identity}
        onAuthenticate={authenticate}
        onEmailNotVerified={(email) => setAuthView({ email, kind: "verification-required" })}
        onForgotPassword={() => setAuthView({ kind: "forgot-password" })}
      />
    );
  }
  if (state.status === "failed") {
    return (
      <HostMessage actions={<Button onClick={retryBootstrap}>Retry</Button>} testId="host-error">
        Can’t reach the server. Still trying.
      </HostMessage>
    );
  }
  if (state.status === "signing-out") {
    return <HostMessage testId="host-signing-out">Signing out…</HostMessage>;
  }
  if (state.status === "sign-out-failed") {
    return (
      <HostMessage
        actions={
          <div style={shellStyles.actions}>
            <Button onClick={() => void signOut()}>Retry sign out</Button>
            <Button onClick={retryBootstrap}>Return to the Dashboard</Button>
          </div>
        }
        testId="host-sign-out-error"
      >
        You could not be signed out. Try again.
      </HostMessage>
    );
  }
  if (state.status === "access-denied") {
    return (
      <HostMessage
        actions={
          <Button data-testid="host-logout" onClick={() => void signOut()}>
            Sign out
          </Button>
        }
        testId="host-access-denied"
      >
        You are signed in, but do not have access to this Dashboard.
      </HostMessage>
    );
  }

  const { bootstrap } = state;
  const moduleName = (moduleId: string) =>
    allEntries(bootstrap).find((entry) => entry.descriptor.id === moduleId)?.name;
  const accessEnvironment = (settings: DashboardSettings): AccessEnvironment => ({
    config,
    found,
    history,
    moduleName,
    monotonic: props.accessClock?.monotonic ?? (() => performance.now()),
    now: props.accessClock?.now ?? (() => new Date()),
    settings,
    timeZone: props.accessClock?.timeZone ?? viewerTimeZone(),
    ...(props.accessClock?.locale === undefined ? {} : { locale: props.accessClock.locale }),
    viewerId: bootstrap.principal.kind === "authenticated" ? bootstrap.principal.userId : "",
  });

  return (
    <ServerReturnContext.Provider value={serverReturn}>
      <ShellLayout
        history={history}
        mainRef={mainRef}
        account={bootstrap.account}
        navigation={bootstrap.navigation}
        navigationExpansion={navigationExpansion}
        onSignOut={() => void signOut()}
        pageTitle={pageTitle}
        presentation={presentation}
        returnTarget={usableReturnTarget(returnTargetFromSearch(search), allEntries(bootstrap))}
        route={route}
        settings={bootstrap.settings}
        sidebarPreference={sidebarPreference}
        viewport={viewport}
      >
        {({ moduleNavigation }) =>
          settingsPage !== undefined ? (
            <SettingsPageView
              access={accessEnvironment}
              config={config}
              history={history}
              settings={bootstrap.settings === "unavailable" ? undefined : bootstrap.settings}
              hasModulePage={(moduleId) =>
                allEntries(bootstrap).some((entry) => entry.descriptor.id === moduleId)
              }
              onModulesChanged={refreshModules}
              onNavigationChanged={refreshNavigation}
              serverAway={serverAway}
              serverReturns={serverReturns}
              identity={sharedIdentity}
              onRetry={retryBootstrap}
              onTimeZone={recordTimeZone}
              timeZone={bootstrap.timeZone}
              page={settingsPage}
              returnTo={{
                moduleName: (moduleId) =>
                  allEntries(bootstrap).find((entry) => entry.descriptor.id === moduleId)?.name,
                target: usableReturnTarget(returnTargetFromSearch(search), allEntries(bootstrap)),
                moduleNavigation,
              }}
            />
          ) : route.kind === "account" || route.kind === "account-section" ? (
            bootstrap.account === "unavailable" ? (
              <AccountLoadFailedPage onRetry={retryBootstrap} />
            ) : route.kind === "account" ? (
              <AccountHomePage
                account={bootstrap.account}
                history={history}
                onSignOut={() => void signOut()}
              />
            ) : route.section === "access" ? (
              <AccessEnvironmentProvider
                value={accessEnvironment(
                  bootstrap.settings === "unavailable"
                    ? {
                        access: NO_SETTINGS_ACCESS,
                        modules: [],
                        sections: [],
                        systemUpdate: false,
                        updates: 0,
                      }
                    : bootstrap.settings,
                )}
              >
                <YourAccessPage />
              </AccessEnvironmentProvider>
            ) : (
              <AppearancePage
                account={bootstrap.account}
                appearance={appearance}
                config={config}
                history={history}
                onSaved={recordSavedPreferences}
                onSessionCheck={() => onAuthorizationResponse(403)}
              />
            )
          ) : route.kind === "overview" ? (
            <OverviewPage
              config={config}
              history={history}
              offerDiscover={
                allEntries(bootstrap).length === 0 &&
                bootstrap.settings !== "unavailable" &&
                bootstrap.settings.sections.includes("discover")
              }
              presentation={presentation}
              sections={
                bootstrap.settings === "unavailable" ? NO_SECTIONS : bootstrap.settings.sections
              }
            />
          ) : route.kind === "module" ? (
            openEntry === undefined ? (
              // Installed but not running, or not known at all: never mounted, whatever the path.
              <ModuleUnavailablePage history={history} />
            ) : openModuleRoute === undefined ? (
              <NotFoundPage history={history} />
            ) : (
              <MountedModule
                bootstrap={bootstrap}
                config={config}
                entry={openEntry}
                history={history}
                {...(importModule ? { importModule } : {})}
                // Keyed by module identity, not path: moving between its own pages never remounts it.
                key={moduleKey(openEntry)}
                onAuthorizationResponse={onAuthorizationResponse}
                onReplace={onModuleReplace}
              />
            )
          ) : (
            <NotFoundPage history={history} />
          )
        }
      </ShellLayout>
      {presence === undefined ? undefined : (
        <ServerAwayStrip
          notice={notice}
          onReload={props.reload}
          plannedHere={settingsPage?.kind === "section" && settingsPage.section === "system"}
          presence={presence}
        />
      )}
    </ServerReturnContext.Provider>
  );
}
