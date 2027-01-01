import {
  createEkklesiaThemeController,
  installEkklesiaDesignTokens,
} from "@ekklesia/design-tokens";
import { EkklesiaUiStyles } from "@ekklesia/ui";
import { createRoot } from "react-dom/client";
import { consumeAuthLanding } from "../auth-protocol.js";
import { resolveApiOrigin } from "../host-protocol.js";
import { createServerPresence, type ServerPresence } from "../server-presence.js";
import { APPEARANCE_CACHE_KEY, createLocalAppearanceCache } from "./appearance-cache.js";
import { createAppearancePreference } from "./appearance-preference.js";
import { HostApp } from "./HostApp.js";
import { createBrowserHostHistory } from "./host-history.js";
import { createBrowserHostViewport } from "./host-viewport.js";
import { createLocalNavigationExpansion } from "./navigation-expansion.js";
import { createLocalSidebarPreference } from "./sidebar-preference.js";

/**
 * The one place the shell touches a browser global.
 *
 * The API that served this page wrote its own origin into `<meta name="ekklesia-api-origin">`
 * (ADR 0045): empty in the same-origin topology, the API's hostname when the Dashboard and the API
 * live on separate origins. Read at run time, so one built shell serves either topology. Everything
 * downstream receives the resolved origin as a plain argument, so no other file in this package
 * reads `window`.
 */
const apiBaseUrl = resolveApiOrigin(
  document.querySelector<HTMLMetaElement>('meta[name="ekklesia-api-origin"]')?.content,
  window.location.origin,
);

/** Read once, before anything renders, and stripped from the address bar in the same step. See
 * `consumeAuthLanding` for why the token must not stay in the URL. */
const authLanding = consumeAuthLanding(window.location, window.history);

/** The address bar, handed to the shell once so no other file reads `window.location` (ADR 0057). */
const history = createBrowserHostHistory(window);

/** Only ever because the person pressed Reload (ADR 0152 §10). */
const reload = (): void => window.location.reload();

const setDocumentTitle = (title: string): void => {
  document.title = title;
};

/**
 * This browser's storage, read once. It holds exactly two things: the desktop sidebar's mode
 * (ADR 0058) and the pre-paint copy of the person's appearance (ADR 0062), which is a cache of what
 * their account holds and never the source of truth. Merely reading `localStorage` throws where site
 * data is blocked; the shell then remembers both for this page only.
 */
const browserStorage = (() => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
})();

/** The phone-layout media query and this browser's storage, for the sidebar (ADR 0058). */
const viewport = createBrowserHostViewport(
  typeof window.matchMedia === "function" ? (query) => window.matchMedia(query) : undefined,
);
const sidebarPreference = createLocalSidebarPreference(browserStorage);
/** Which navigation groups this browser keeps folded shut (ADR 0067), in the same storage. */
const navigationExpansion = createLocalNavigationExpansion(browserStorage);

const container = document.getElementById("ekklesia-host");
if (!container) {
  throw new Error("The Ekklesia shell requires a #ekklesia-host element.");
}

/**
 * The host root installs the platform's default theme once, at the document (ADR 0039).
 *
 * This is what makes the tokens available to *everything* on the page, including each module UI
 * artifact mounted inside its own isolated root: CSS custom properties inherit through a shadow
 * boundary, so a module reads `var(--ekklesia-…)` without the host reaching into the artifact or the
 * artifact importing the host. Only the values live here — the platform ships no theme editor, and
 * an installation that wants different values overrides these declarations at its own root.
 */
installEkklesiaDesignTokens(document);

/**
 * The Dashboard's appearance and motion (ADR 0060, ADR 0062), applied to the document root before
 * React renders anything.
 *
 * The page's pre-paint script (`appearance-boot.ts`) has already put this browser's cached choice
 * on the root, before the body was parsed; the controller starts from that same cache, so the two
 * agree and nothing changes here. Without a cache both are `system`, and the token stylesheet
 * follows the operating system's light/dark and reduced-motion settings live, by CSS alone, into
 * every module root. Once the account answers, the shell applies what it holds (`HostApp`).
 */
const appearanceCache = createLocalAppearanceCache(browserStorage);
const cachedAppearance = appearanceCache.read();
const appearance = createAppearancePreference({
  cache: appearanceCache,
  ...(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    return meta ? { colorSchemeMeta: meta } : {};
  })(),
  theme: createEkklesiaThemeController({
    appearance: cachedAppearance?.appearance ?? "system",
    ...(typeof window.matchMedia === "function"
      ? { matchMedia: (query: string) => window.matchMedia(query) }
      : {}),
    motion: cachedAppearance?.motion ?? "system",
    target: document.documentElement,
  }),
});

/**
 * Another tab of this Dashboard changed the choice, or signed out: the browser tells every other
 * tab when this origin's storage changes, so they follow along with no reload and no request. The
 * account is still the source of truth — each tab reconciles with it on its next load.
 */
window.addEventListener("storage", (event) => {
  if (event.key === APPEARANCE_CACHE_KEY || event.key === null) {
    appearance.syncFromCache();
  }
});

/**
 * A page whose API origin is not a canonical origin fails closed: it makes no request at all, because
 * every request it would make carries credentials to an address it cannot vouch for. The message is
 * fixed and names no address.
 */
function renderHost(presence: ServerPresence | undefined) {
  if (!presence) {
    return (
      <main data-testid="host-configuration-invalid" role="alert">
        This page cannot start: the server address it was given is not valid.
      </main>
    );
  }
  return authLanding ? (
    <HostApp
      appearance={appearance}
      authLanding={authLanding}
      config={presence.config}
      history={history}
      navigationExpansion={navigationExpansion}
      presence={presence}
      reload={reload}
      setDocumentTitle={setDocumentTitle}
      sidebarPreference={sidebarPreference}
      viewport={viewport}
    />
  ) : (
    <HostApp
      appearance={appearance}
      config={presence.config}
      history={history}
      navigationExpansion={navigationExpansion}
      presence={presence}
      reload={reload}
      setDocumentTitle={setDocumentTitle}
      sidebarPreference={sidebarPreference}
      viewport={viewport}
    />
  );
}

createRoot(container).render(
  <>
    <EkklesiaUiStyles />
    {renderHost(apiBaseUrl === undefined ? undefined : createServerPresence({ apiBaseUrl }))}
  </>,
);
