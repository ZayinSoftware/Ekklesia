// Real-browser assertions for scripts/smoke-deploy.sh in the split topology (ADR 0045). Runs inside a
// disposable container on the deployment's `edge` network and drives a headless Chromium, itself a
// disposable container on the same network, over the Chrome DevTools Protocol, with Node.js's own
// fetch and WebSocket and no other dependency.
//
//   node deploy-smoke-browser.mjs
//
// What only a browser can prove: that a person signing in on the Dashboard's hostname gets a session
// cookie on the API's hostname alone, that the Dashboard then imports a module's UI from the API's
// origin and the module's credentialed requests succeed under CORS, that the module's display page
// mounts on the API's origin with that same session, and that sign-out ends it. Output is one line
// per check; nothing printed carries a credential, cookie value, or response body.

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required.`);
  }
  return value;
}

const apiOrigin = `https://${required("SMOKE_HOSTNAME")}`;
const dashboardOrigin = `https://${required("SMOKE_DASHBOARD_HOSTNAME")}`;
const apiHostname = new URL(apiOrigin).hostname;
const devtools = required("SMOKE_CDP_ADDRESS");
const timeoutMs = 30_000;

let failures = 0;
function check(condition, description) {
  console.log(`${condition ? "ok  " : "FAIL"} ${description}`);
  if (!condition) {
    failures += 1;
  }
}

/** The smallest Chrome DevTools Protocol client: numbered commands, flat sessions, and events. */
async function connect() {
  // The browser container was started moments ago; give it time to listen.
  // One overall deadline, with every attempt bounded, so a browser that never comes up fails the
  // run in seconds rather than waiting out TCP timeouts.
  const deadline = Date.now() + 30_000;
  let version;
  while (version === undefined) {
    try {
      const response = await fetch(`http://${devtools}/json/version`, {
        signal: AbortSignal.timeout(2_000),
      });
      version = await response.json();
    } catch {
      if (Date.now() > deadline) {
        throw new Error("The headless browser never answered.");
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  // Chromium names its WebSocket after the Host it was asked on; ask on the same address.
  const socketUrl = version.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/u, `ws://${devtools}`);
  const socket = new WebSocket(socketUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("DevTools connection failed.")), {
      once: true,
    });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        waiter?.reject(new Error(`DevTools ${waiter.method} failed.`));
      } else {
        waiter?.resolve(message.result);
      }
      return;
    }
    for (const listener of listeners) {
      listener(message);
    }
  });
  return {
    close: () => socket.close(),
    on: (listener) => listeners.push(listener),
    send(method, params = {}, sessionId = undefined) {
      const id = nextId;
      nextId += 1;
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      return new Promise((resolve, reject) => pending.set(id, { method, reject, resolve }));
    },
  };
}

const cdp = await connect();
const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await cdp.send("Target.attachToTarget", { flatten: true, targetId });
const send = (method, params) => cdp.send(method, params, sessionId);

/** Every response and failure the page sees, for the API's origin. A CORS refusal is a
 * `loadingFailed` here, never a response. */
const responses = [];
const failed = [];
/** Requests the page has started and not finished, by id: what a timed-out wait was stuck behind.
 * Only paths are ever printed, never a query, header, or body. */
const inflight = new Map();
/** Every request's URL by id, so a failure can be named after the request it ended. */
const inflightUrls = new Map();
cdp.on((message) => {
  if (message.sessionId !== sessionId) {
    return;
  }
  if (message.method === "Network.requestWillBeSent") {
    inflightUrls.set(message.params.requestId, message.params.request.url);
    inflight.set(message.params.requestId, {
      type: message.params.type,
      url: message.params.request.url,
    });
  } else if (
    message.method === "Network.loadingFinished" ||
    message.method === "Network.loadingFailed"
  ) {
    inflight.delete(message.params.requestId);
  }
  if (message.method === "Network.responseReceived") {
    const { response, type } = message.params;
    responses.push({ status: response.status, type, url: response.url });
  } else if (message.method === "Network.loadingFailed") {
    failed.push(message.params);
  }
});
await send("Network.enable");
await send("Page.enable");
await send("Runtime.enable");
// A desktop-sized window: a module may reasonably decline to render its management UI on a small one.
await send("Emulation.setDeviceMetricsOverride", {
  deviceScaleFactor: 1,
  height: 1080,
  mobile: false,
  width: 1920,
});

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    awaitPromise: true,
    expression,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error("A page expression threw.");
  }
  return result.result.value;
}

async function waitFor(expression, description) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`).catch(() => false)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.log(`FAIL timed out waiting for ${description}`);
  const page = await evaluate(
    `({ path: location.pathname, ready: document.readyState, shell: Boolean(document.querySelector('[data-testid="host-shell"]')), loading: Boolean(document.querySelector('[data-testid="host-loading"]')), error: Boolean(document.querySelector('[data-testid="host-error"], [data-testid="module-error"]')) })`,
  ).catch(() => "unavailable");
  const pending = [...inflight.values()].map((request) => {
    try {
      const url = new URL(request.url);
      return `${request.type} ${url.origin === apiOrigin ? "api" : url.origin === dashboardOrigin ? "dashboard" : "other"}${url.pathname}`;
    } catch {
      return request.type;
    }
  });
  const shortPath = (value) => {
    try {
      const url = new URL(value);
      return `${url.origin === apiOrigin ? "api" : url.origin === dashboardOrigin ? "dashboard" : "other"}${url.pathname}`;
    } catch {
      return "unparseable";
    }
  };
  // The last few refused or failed requests: which one broke the page, and how.
  const refusedRecently = responses
    .filter((response) => response.status >= 400)
    .slice(-6)
    .map((response) => `${response.status} ${shortPath(response.url)}`);
  const failedRecently = failed
    .slice(-6)
    .map(
      (failure) =>
        `${failure.errorText}${failure.corsErrorStatus ? ` cors:${failure.corsErrorStatus.corsError}` : ""} ${shortPath(inflightUrls.get(failure.requestId) ?? "")}`,
    );
  console.log(`info ${JSON.stringify({ failedRecently, page, pending, refusedRecently })}`);
  failures += 1;
  return false;
}

async function navigate(url) {
  await send("Page.navigate", { url });
}

/**
 * Moves one entry through the tab's session history: `step` is -1 for Back and 1 for Forward,
 * reaching the same entry `history.back()` and `history.forward()` would.
 *
 * The browser does it, not a page script (#133). A script that starts a cross-document navigation
 * races its own DevTools reply against the document replacing it, and when the new document wins,
 * the command fails ("Inspected target navigated or closed") and aborts the whole smoke. The browser
 * answers `Page.navigateToHistoryEntry` itself as the navigation starts, with no page involved.
 * Where the page lands is still for the caller's `waitFor` to prove.
 */
async function goThroughHistory(step) {
  // The page records a same-document entry (pushState) before the browser hears of it, so wait
  // until the browser's current entry is the page's own address: the step starts from there.
  const here = await evaluate("location.href");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { currentIndex, entries } = await send("Page.getNavigationHistory");
    if (entries[currentIndex]?.url === here) {
      const entry = entries[currentIndex + step];
      if (entry === undefined) {
        throw new Error(
          `No session history entry is ${step < 0 ? "behind" : "ahead of"} the page.`,
        );
      }
      await send("Page.navigateToHistoryEntry", { entryId: entry.id });
      return;
    }
    if (Date.now() > deadline) {
      throw new Error("The browser's session history never reached the page's address.");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const selector = (testId) => `document.querySelector('[data-testid="${testId}"]')`;

async function cookiesFor(origin) {
  const { cookies } = await send("Network.getCookies", { urls: [`${origin}/`] });
  return cookies;
}

// --- Sign in on the Dashboard's hostname -------------------------------------------------------
await navigate(`${dashboardOrigin}/`);
await waitFor(selector("login-email"), "the sign-in form on the Dashboard hostname");
await evaluate(`(() => {
  // React tracks input values through the native setter; assigning .value alone is invisible to it.
  const setValue = (element, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  setValue(${selector("login-email")}, ${JSON.stringify(required("SMOKE_OWNER_EMAIL"))});
  setValue(${selector("login-password")}, ${JSON.stringify(required("SMOKE_OWNER_PASSWORD"))});
  ${selector("login-email")}.form.requestSubmit();
})()`);
check(
  await waitFor(selector("host-shell"), "the signed-in Dashboard"),
  "a person signs in through the real form on the Dashboard hostname",
);

const apiCookies = await cookiesFor(apiOrigin);
const dashboardCookies = await cookiesFor(dashboardOrigin);
check(
  apiCookies.some((cookie) => cookie.httpOnly && cookie.secure && cookie.domain === apiHostname) &&
    dashboardCookies.length === 0,
  "the session cookie is host-only on the API hostname, and the Dashboard hostname holds none",
);

// --- The published modules, and nothing else (EKKLESIA_SMOKE_SCENARIO=released, ADR 0175) ---------
// SMOKE_RELEASED_MODULES is a directory: the list, each module's own manifest as `<module id>.json`, and
// released-modules.mjs, which says what has to be there. This is only its hands in the browser.
if (process.env.SMOKE_RELEASED_MODULES) {
  const { readFile } = await import("node:fs/promises");
  const directory = process.env.SMOKE_RELEASED_MODULES;
  const readText = (file) => readFile(`${directory}/${file}`, "utf8");
  const released = await import(`${directory}/released-modules.mjs`);
  const modules = released.parseReleasedModules(await readText("released-modules.json"));
  const manifests = {};
  for (const { module: moduleId } of modules) {
    manifests[moduleId] = JSON.parse(await readText(`${moduleId}.json`));
  }
  /** What the page threw and nobody caught. Only the first line, which names what was missing. */
  const thrown = [];
  cdp.on((message) => {
    if (message.sessionId === sessionId && message.method === "Runtime.exceptionThrown") {
      const { exception, text } = message.params.exceptionDetails;
      thrown.push(
        String(exception?.description ?? text)
          .split("\n")[0]
          .slice(0, 200),
      );
    }
  });
  const request = (url, init = {}) =>
    evaluate(`fetch(${JSON.stringify(url)}, ${JSON.stringify({ ...init, credentials: "include" })})
      .then(async (response) => ({
        body: await response.json().catch(() => null),
        status: response.status,
      }))`);
  /** Opens one address, and says whether the module is there and works as far as a page can show it. */
  const open = async (moduleId, { id, kind, path }) => {
    responses.length = 0;
    failed.length = 0;
    thrown.length = 0;
    await navigate(`${kind === "display" ? apiOrigin : dashboardOrigin}${path}`);
    const shown = await waitFor(
      kind === "display"
        ? `${selector("display-module-container")}?.childElementCount > 0 && !${selector("display-error")}`
        : `${selector("module-container")}?.childElementCount > 0 && !${selector("module-loading")} && !${selector("module-error")} && ${selector(`select-${moduleId}${id === null ? "" : `-${id}`}`)}?.getAttribute("aria-current") === "page"`,
      `${moduleId} at ${path}`,
    );
    // The module's first requests come after it is on the page.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const refused = responses.filter(
      ({ status, url: address }) =>
        status >= 400 &&
        (address.includes(`/modules/${moduleId}/`) || address.includes(`/module-ui/${moduleId}/`)),
    );
    for (const { status, url: address } of refused) {
      console.log(`info ${status} ${new URL(address).pathname}`);
    }
    for (const line of thrown) {
      console.log(`info ${line}`);
    }
    // A request the page itself gave up on, as when it moves on, is not a failure.
    const broken = failed.filter((failure) => !failure.canceled);
    return shown && refused.length === 0 && broken.length === 0 && thrown.length === 0;
  };
  await released.checkReleasedModules({
    ask: (moduleId, method, path, body) =>
      request(`${apiOrigin}/api/v1/modules/${moduleId}${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      }),
    check,
    manifests,
    modules,
    navigation: (await request(`${apiOrigin}/api/v1/dashboard/navigation`)).body,
    open,
    store: Boolean(process.env.SMOKE_RELEASED_STORE),
  });
  await cdp.send("Target.closeTarget", { targetId });
  cdp.close();
  process.exit(failures > 0 ? 1 : 0);
}

// --- A module UI, imported from the API's origin -------------------------------------------------
// The first module link — never the Overview, which is the Dashboard's own landing page (ADR 0057).
const moduleButton =
  'document.querySelector(\'[data-testid^="select-"]:not([data-testid="select-overview"])\')';
const hasModule = await waitFor(moduleButton, "a module in the Dashboard navigation");
let openedModuleId;
if (hasModule) {
  const moduleId = await evaluate(`${moduleButton}.dataset.testid.slice("select-".length)`);
  openedModuleId = moduleId;
  await evaluate(`${moduleButton}.click()`);
  const mounted = await waitFor(
    `${selector("module-container")}?.childElementCount > 0 && !${selector("module-loading")} && !${selector("module-error")}`,
    "the module UI to mount",
  );
  check(
    mounted && !(await evaluate(`Boolean(${selector("module-error")})`)),
    `the ${moduleId} module UI mounts`,
  );
  // Give the module's first requests a moment to settle before judging them.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  check(
    responses.some(
      (response) =>
        response.url.startsWith(`${apiOrigin}/api/v1/module-ui/${moduleId}/`) &&
        response.status === 200,
    ),
    "its UI artifact was imported from the API's origin",
  );
  check(
    responses.some(
      (response) =>
        response.url.startsWith(`${apiOrigin}/api/v1/modules/${moduleId}`) &&
        response.status >= 200 &&
        response.status < 300,
    ),
    "its own credentialed API request to the API's origin succeeded under CORS",
  );
  const streams = responses.filter((response) => response.type === "EventSource");
  check(
    streams.every((response) => response.status === 200),
    `every realtime stream it opened was accepted (${streams.length} opened)`,
  );

  // A refresh stays on the module's own page: the proxy forwards the deep link, the API serves the
  // Dashboard page there, and the shell mounts the same module again (ADR 0057).
  const moduleUrl = await evaluate("location.href");
  check(
    moduleUrl === `${dashboardOrigin}/${moduleId}`,
    "opening the module put its own address in the address bar",
  );
  await navigate(moduleUrl);
  const remounted = await waitFor(
    `location.href === ${JSON.stringify(moduleUrl)} && ${selector(`select-${moduleId}`)}?.getAttribute("aria-current") === "page" && ${selector("module-container")}?.childElementCount > 0 && !${selector("module-loading")} && !${selector("module-error")}`,
    "the module UI to mount again after a refresh",
  );
  check(remounted, `refreshing ${moduleUrl} reopens the ${moduleId} module`);
}
// A CORS refusal or a blocked request is always a failure. A request the page itself cancelled (a
// module unmounting, a navigation) is not.
const refused = failed.filter(
  (failure) =>
    failure.corsErrorStatus !== undefined ||
    failure.blockedReason !== undefined ||
    !(failure.canceled || failure.errorText === "net::ERR_ABORTED"),
);
check(
  refused.length === 0,
  `no request from the Dashboard failed or was refused by CORS (${refused.length} refused)`,
);

// --- The display host, on the API's origin, with the same session --------------------------------
const displayPath =
  await evaluate(`fetch(${JSON.stringify(`${apiOrigin}/api/v1/dashboard/navigation`)}, {
  credentials: "include",
}).then((response) => response.json()).then((navigation) => {
  const entries = [...navigation.ungrouped, ...navigation.groups.flatMap((group) => group.modules)];
  return entries.find((entry) => entry.module.display !== null)?.module.display.url ?? null;
})`);
if (displayPath === null) {
  console.log("skip no installed module publishes a display");
} else {
  await navigate(`${apiOrigin}${displayPath}`);
  check(
    await waitFor(
      `${selector("display-module-container")}?.childElementCount > 0 && !${selector("display-error")}`,
      "the display to mount",
    ),
    "the module's display page mounts on the API hostname with the same session",
  );
  check(
    await waitFor(
      "navigator.serviceWorker.getRegistrations().then((registrations) => registrations.length > 0)",
      "the display's service worker",
    ),
    "the display's offline service worker registers on the API's origin",
  );
}

// --- The phone layout: the same navigation, in a drawer (ADR 0058) ------------------------------
await send("Emulation.setDeviceMetricsOverride", {
  deviceScaleFactor: 2,
  height: 844,
  mobile: true,
  width: 390,
});
await navigate(`${dashboardOrigin}/`);
check(
  await waitFor(
    `${selector("mobile-navigation-trigger")} && !${selector("host-sidebar")}`,
    "the phone navigation trigger",
  ),
  "a phone-sized window shows the navigation trigger instead of the sidebar",
);
await evaluate(`${selector("mobile-navigation-trigger")}.click()`);
check(
  await waitFor(
    `document.activeElement === ${selector("navigation-drawer-close")} && ${selector("host-main-region")}.inert`,
    "focus inside the opened drawer",
  ),
  "the drawer opens as a modal, with focus inside it and the page inert",
);
await evaluate(
  `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }))`,
);
check(
  await waitFor(
    `!${selector("navigation-drawer")} && document.activeElement === ${selector("mobile-navigation-trigger")}`,
    "the drawer to close on Escape",
  ),
  "Escape closes the drawer and returns focus to its trigger",
);
if (openedModuleId) {
  await evaluate(`${selector("mobile-navigation-trigger")}.click()`);
  await waitFor(selector(`select-${openedModuleId}`), "the module in the drawer");
  await evaluate(`${selector(`select-${openedModuleId}`)}.click()`);
  check(
    await waitFor(
      `location.pathname === ${JSON.stringify(`/${openedModuleId}`)} && !${selector("navigation-drawer")} && ${selector("module-container")}?.childElementCount > 0 && !${selector("module-error")}`,
      "the module chosen from the drawer to open",
    ),
    `choosing ${openedModuleId} in the drawer closes it and opens the module at its own address`,
  );
}
await send("Emulation.setDeviceMetricsOverride", {
  deviceScaleFactor: 1,
  height: 1080,
  mobile: false,
  width: 1920,
});
check(
  await waitFor(
    `${selector("host-sidebar")} && !${selector("mobile-navigation-trigger")}${
      openedModuleId
        ? ` && ${selector(`select-${openedModuleId}`)}?.getAttribute("aria-current") === "page"`
        : ""
    }`,
    "the sidebar after widening the window",
  ),
  "widening the window brings the sidebar back on the same page",
);

// --- Module navigation (ADR 0063): pages in the sidebar, real routes, module → Settings → back ---
if (openedModuleId) {
  const moduleId = openedModuleId;
  const declared =
    await evaluate(`fetch(${JSON.stringify(`${apiOrigin}/api/v1/dashboard/navigation`)}, {
    credentials: "include",
  }).then((response) => response.json()).then((navigation) => {
    const entries = [...navigation.ungrouped, ...navigation.groups.flatMap((group) => group.modules)];
    const entry = entries.find((candidate) => candidate.module.id === ${JSON.stringify(moduleId)});
    return entry ? { ...entry.navigation, name: entry.name } : null;
  })`);
  const inModule = (inner) =>
    `document.querySelector("[data-ekklesia-module-ui]")?.shadowRoot?.querySelector(${JSON.stringify(inner)})`;
  const moduleMounted = `${selector("module-container")}?.childElementCount > 0 && !${selector("module-error")}`;
  const isCurrent = (testId) => `${selector(testId)}?.getAttribute("aria-current") === "page"`;
  if (declared === null) {
    check(false, "the navigation view describes the opened module");
  } else if (declared.pages.length === 0) {
    // A manifest v8 module (or a v9 one with no pages): exactly as before.
    await navigate(`${dashboardOrigin}/${moduleId}`);
    // ADR 0069: one page, so the global navigation stays — no back arrow, no header, no list of one.
    check(
      await waitFor(
        `${moduleMounted} && ${isCurrent(`select-${moduleId}`)} && !${selector(`module-subnavigation-${moduleId}`)} && !${selector("navigation-all-modules")} && !${selector("module-navigation-header")} && ${selector("select-overview")}`,
        "the single-page module in the global navigation",
      ),
      `${moduleId} declares no pages: mounted at its root, selected in the global navigation`,
    );
    await navigate(`${dashboardOrigin}/${moduleId}/definitely-not-a-page`);
    check(
      await waitFor(
        `${selector("host-not-found")} && !(${selector("module-container")}?.childElementCount > 0)`,
        "not-found beneath a single-page module",
      ),
      `an address beneath ${moduleId}'s root is not found, and mounts nothing`,
    );
  } else {
    const [first, second] = declared.pages;
    const pagePath = (page) => `/${moduleId}/${page.path}`;
    await navigate(`${dashboardOrigin}/${moduleId}`);
    // ADR 0069: the landing view is the first selectable entry (selected at the root), then the
    // declared pages in manifest order; the module's name is plain text, never a link or selected.
    const entries = selector(`module-subnavigation-${moduleId}`);
    check(
      await waitFor(
        `${moduleMounted} && ${isCurrent(`select-${moduleId}`)} && ${entries}?.querySelectorAll("a").length === ${declared.pages.length + 1}`,
        "the module's landing view and pages in the sidebar",
      ),
      `${moduleId}'s landing view and ${declared.pages.length} declared pages appear in its own navigation while it is open`,
    );
    check(
      await evaluate(
        `(() => { const links = [...${entries}.querySelectorAll("a")]; return links[0].dataset.testid === ${JSON.stringify(`select-${moduleId}`)} && links[0].getAttribute("href") === ${JSON.stringify(`/${moduleId}`)} && links[0].textContent.trim() === ${JSON.stringify(declared.landingLabel)} && JSON.stringify(links.slice(1).map((link) => link.getAttribute("href"))) === ${JSON.stringify(JSON.stringify(declared.pages.map((page) => pagePath(page))))}; })()`,
      ),
      `the landing entry "${declared.landingLabel}" is first at /${moduleId}, then the pages in manifest order`,
    );
    check(
      await evaluate(
        `(() => { const title = ${selector("module-navigation-title")}; return title !== null && title.textContent.trim() === ${JSON.stringify(declared.name)} && title.closest("a") === null && !title.hasAttribute("aria-current") && !title.hasAttribute("tabindex") && ${selector("module-navigation-header")}.querySelectorAll("a").length === 0; })()`,
      ),
      "the module's name is non-interactive: no link, no aria-current, not focusable",
    );
    await evaluate(
      `window.__ekklesiaModuleRoot = document.querySelector("[data-ekklesia-module-ui]")`,
    );
    await evaluate(`${selector(`select-${moduleId}-${first.id}`)}.click()`);
    check(
      await waitFor(
        `location.pathname === ${JSON.stringify(pagePath(first))} && ${isCurrent(`select-${moduleId}-${first.id}`)} && document.querySelector("[data-ekklesia-module-ui]") === window.__ekklesiaModuleRoot`,
        "the first page, without remounting the module",
      ),
      `choosing ${first.label} opens ${pagePath(first)} in place, marks it, and keeps the module mounted`,
    );
    if (second) {
      await navigate(`${dashboardOrigin}${pagePath(second)}`);
      check(
        await waitFor(
          `location.pathname === ${JSON.stringify(pagePath(second))} && ${moduleMounted} && ${isCurrent(`select-${moduleId}-${second.id}`)}`,
          "a declared page from its deep link",
        ),
        `a deep link to ${pagePath(second)} opens that page (what a refresh or bookmark does)`,
      );
      await goThroughHistory(-1);
      check(
        await waitFor(
          `location.pathname === ${JSON.stringify(pagePath(first))} && ${isCurrent(`select-${moduleId}-${first.id}`)} && ${moduleMounted}`,
          "Back to the previous page",
        ),
        "Back returns to the previously open page",
      );
      await goThroughHistory(1);
      check(
        await waitFor(
          `location.pathname === ${JSON.stringify(pagePath(second))} && ${isCurrent(`select-${moduleId}-${second.id}`)}`,
          "Forward to the next page",
        ),
        "Forward returns to it again",
      );
    }
    await navigate(`${dashboardOrigin}/${moduleId}/definitely-not-a-page`);
    check(
      await waitFor(
        `${selector("host-not-found")} && !(${selector("module-container")}?.childElementCount > 0)`,
        "not-found for an undeclared page",
      ),
      `an undeclared page under ${moduleId} is not found, and mounts nothing`,
    );
    if (moduleId === "example") {
      // The template's own pages: a detail route beneath Records, and its Settings link.
      await navigate(`${dashboardOrigin}/example/records`);
      await waitFor(
        inModule('[data-testid^="example-record-link-"]'),
        "a record link inside the module",
      );
      await evaluate(`${inModule('[data-testid^="example-record-link-"]')}.click()`);
      check(
        await waitFor(
          `location.pathname.startsWith("/example/records/") && ${isCurrent("select-example-records")} && ${inModule('[data-testid="example-record-value"]')}`,
          "the record's detail route",
        ),
        "a detail route beneath a declared page opens inside the module, its page marked",
      );
      await navigate(`${dashboardOrigin}/example`);
      await waitFor(
        inModule('[data-testid="example-open-settings"]'),
        "the module's Settings button",
      );
      await evaluate(`${inModule('[data-testid="example-open-settings"]')}.click()`);
      check(
        await waitFor(
          `location.pathname === "/settings/example" && location.search === "?return=%2Fexample" && ${selector("module-settings")}`,
          "the module's Settings page, carrying where it came from",
        ),
        "the module opens its centralized Settings page through its navigation capability",
      );
    }
    // Settings → Back to exactly the module page that sent the person there, across a refresh.
    await navigate(
      `${dashboardOrigin}/settings/${moduleId}?return=${encodeURIComponent(pagePath(first))}`,
    );
    // Beside the module's own navigation the page has no Back link of its own (ADR 0068); the back
    // arrow shows the global navigation, where the page's Back is the way back to the exact page.
    check(
      await waitFor(
        `${selector("module-settings")} && !${selector("module-settings")}.querySelector(".ek-page-header__back") && ${selector("navigation-all-modules")}`,
        "module Settings beside the module's own navigation",
      ),
      "module Settings opened from a module keeps the module's navigation and repeats no Back link",
    );
    await evaluate(`${selector("navigation-all-modules")}.click()`);
    check(
      await waitFor(
        `${selector("module-settings")}?.querySelector(".ek-page-header__back")?.getAttribute("href") === ${JSON.stringify(pagePath(first))}`,
        "Back to the originating module page",
      ),
      "after a refresh, Settings' Back still names the exact module page it was opened from",
    );
    await evaluate(`${selector("module-settings")}.querySelector(".ek-page-header__back").click()`);
    check(
      await waitFor(
        `location.pathname === ${JSON.stringify(pagePath(first))} && ${moduleMounted} && ${isCurrent(`select-${moduleId}-${first.id}`)}`,
        "the originating module page",
      ),
      `Back from Settings returns to exactly ${pagePath(first)}`,
    );
    await navigate(
      `${dashboardOrigin}/settings/${moduleId}?return=${encodeURIComponent("https://evil.example.test/")}`,
    );
    check(
      await waitFor(
        `${selector("module-settings")}?.querySelector(".ek-page-header__back")?.getAttribute("href") === "/settings"`,
        "an unsafe return target ignored",
      ),
      "an off-site return target is ignored: Back goes to Settings",
    );
    // The phone drawer: the identical hierarchy, closing once a page is chosen.
    await send("Emulation.setDeviceMetricsOverride", {
      deviceScaleFactor: 2,
      height: 844,
      mobile: true,
      width: 390,
    });
    await navigate(`${dashboardOrigin}/${moduleId}`);
    await waitFor(selector("mobile-navigation-trigger"), "the phone navigation trigger");
    await evaluate(`${selector("mobile-navigation-trigger")}.click()`);
    await waitFor(
      `${selector("navigation-drawer")}?.querySelector('[data-testid="module-subnavigation-${moduleId}"]')`,
      "the module's pages in the drawer",
    );
    await evaluate(`${selector(`select-${moduleId}-${first.id}`)}.click()`);
    check(
      await waitFor(
        `location.pathname === ${JSON.stringify(pagePath(first))} && !${selector("navigation-drawer")} && ${moduleMounted}`,
        "a page chosen from the drawer",
      ),
      "the phone drawer shows the module's pages, and closes once one is chosen",
    );
    await send("Emulation.setDeviceMetricsOverride", {
      deviceScaleFactor: 1,
      height: 1080,
      mobile: false,
      width: 1920,
    });
  }

  if (declared !== null && declared.pages.length === 0) {
    // A module with no declared pages never leaves the global navigation (ADR 0069): the Overview
    // and the administrator's arrangement stay, with the module selected where it sits, and a
    // refresh or Back and Forward keep it so. One click opens it from anywhere.
    await navigate(`${dashboardOrigin}/${moduleId}`);
    check(
      await waitFor(
        `${moduleMounted} && ${selector("select-overview")} && ${isCurrent(`select-${moduleId}`)} && !${selector("navigation-all-modules")}`,
        "the global navigation around a single-page module",
      ),
      `${moduleId} keeps the global navigation, selected, after a refresh`,
    );
    await evaluate(`${selector("select-overview")}.click()`);
    await waitFor(`location.pathname === "/" && ${selector("host-overview")}`, "the Overview");
    await evaluate(`${selector(`select-${moduleId}`)}.click()`);
    check(
      await waitFor(
        `location.pathname === ${JSON.stringify(`/${moduleId}`)} && ${moduleMounted} && ${selector("select-overview")} && !${selector("navigation-all-modules")}`,
        "the single-page module after one click",
      ),
      `choosing ${moduleId} opens it with one click and keeps the global navigation`,
    );
    await goThroughHistory(-1);
    await waitFor(
      `location.pathname === "/" && ${selector("host-overview")}`,
      "Back to the Overview",
    );
    await goThroughHistory(1);
    check(
      await waitFor(
        `location.pathname === ${JSON.stringify(`/${moduleId}`)} && ${moduleMounted} && !${selector("navigation-all-modules")} && ${isCurrent(`select-${moduleId}`)}`,
        "Forward to the single-page module",
      ),
      `Back and Forward keep ${moduleId} in the global navigation`,
    );
  } else if (declared !== null) {
    // Module-focused navigation (ADR 0068, ADR 0069): inside a module with pages the sidebar is
    // that module's own, and the back arrow shows the administrator's arrangement again at the same
    // address, without remounting.
    const here = `/${moduleId}/${declared.pages[0].path}`;
    await navigate(`${dashboardOrigin}${here}`);
    check(
      await waitFor(
        `${moduleMounted} && ${selector("navigation-all-modules")} && !${selector("select-overview")} && !${selector("module-navigation")}`,
        "the module's own navigation",
      ),
      `inside ${moduleId} the sidebar is its own navigation, with a back arrow and no sibling modules`,
    );
    await evaluate(
      `window.__ekklesiaModuleRoot = document.querySelector("[data-ekklesia-module-ui]")`,
    );
    await evaluate(`${selector("navigation-all-modules")}.click()`);
    check(
      await waitFor(
        `location.pathname === ${JSON.stringify(here)} && ${selector("select-overview")} && ${selector(`select-${moduleId}`)} && !${selector("navigation-all-modules")} && ${selector(`select-${moduleId}`)}?.querySelector("svg")?.dataset.icon === ${JSON.stringify(declared.icon == null ? "module" : `module:${declared.icon}`)} && document.querySelector("[data-ekklesia-module-ui]") === window.__ekklesiaModuleRoot`,
        "the global navigation at the same address",
      ),
      "The back arrow shows every module again at the same address, without remounting the module",
    );
    await evaluate(`${selector("select-overview")}.click()`);
    check(
      await waitFor(
        `location.pathname === "/" && ${selector("select-overview")} && !${selector("navigation-all-modules")}`,
        "the Overview in the global navigation",
      ),
      "the Overview opens in the global navigation",
    );
    await evaluate(`${selector(`select-${moduleId}`)}.click()`);
    check(
      await waitFor(
        `location.pathname === ${JSON.stringify(`/${moduleId}`)} && ${selector("navigation-all-modules")} && ${isCurrent(`select-${moduleId}`)}`,
        "the module's navigation again",
      ),
      `choosing ${moduleId} from the global navigation opens it, with its landing entry selected`,
    );
  }
}

// --- Settings (ADR 0061, ADR 0064, ADR 0138): a deep link, a refresh, Devices, Discover, a module's settings,
// the drawer ----------------------------------------------------------------------------------------
await navigate(`${dashboardOrigin}/settings`);
check(
  await waitFor(
    `${selector("settings-home")} && ${selector("select-settings")}?.getAttribute("aria-current") === "page"`,
    "the Settings landing page from its own address",
  ),
  "a deep link to /settings opens the Settings landing page",
);
await evaluate(`${selector("select-settings-devices")}.click()`);
await waitFor(selector("settings-section-devices"), "Settings → Devices");
// ADR 0138 §1: the page this one replaces still opens it, and the address bar says where it is now.
await navigate(`${dashboardOrigin}/settings/displays`);
check(
  await waitFor(
    `location.pathname === "/settings/devices" && ${selector("settings-section-devices")} && ${selector("select-settings-devices")}?.getAttribute("aria-current") === "page"`,
    "the earlier Displays address respelled",
  ),
  "the earlier /settings/displays opens Settings → Devices, marked in the navigation",
);
await navigate(`${dashboardOrigin}/settings/devices`);
check(
  await waitFor(
    `location.pathname === "/settings/devices" && ${selector("settings-section-devices")} && ${selector("add-device")}`,
    "Settings → Devices after a refresh",
  ),
  "refreshing a Settings page stays on it",
);
check(
  await evaluate(
    `!${selector("host-sidebar")}.querySelector("input, form") && document.activeElement?.tagName !== "INPUT"`,
  ),
  "the sidebar is navigation only, and arriving at Devices focuses no field",
);
// ADR 0065: how to set up a new screen, in one place: the platform's own /display/setup on the API
// origin, whatever is installed, beside the code it then shows.
await evaluate(`${selector("add-device")}.click()`);
check(
  await waitFor(
    `${selector("add-device-dialog")}?.contains(${selector("display-setup-url")}) && ${selector("display-setup-url")}?.textContent === ${JSON.stringify(`${apiOrigin}/display/setup`)}`,
    "the screen's setup address in the Add device dialog",
  ),
  "Add device names the platform's own /display/setup as the page to open on a new screen",
);
check(
  await waitFor(
    `document.activeElement === ${selector("device-pairing-code-input")}`,
    "the pairing code field focused",
  ),
  "Add device focuses the pairing code once asked, never before",
);
await evaluate(`${selector("add-device-cancel")}.click()`);
await waitFor(`!${selector("add-device-dialog")}`, "the Add device dialog closing");

// --- Settings → Email (ADR 0107 §1, slice S5c): the owner's, listed right after Branding. Dashboard
// mail's directory is still as Compose created it here (smoke-deploy.sh prepares it only later), so
// the page reads that state through the API, in this topology, and offers no form ---------------
check(
  await evaluate(
    `[...document.querySelectorAll('[data-testid^="select-settings-"]')].map((item) => item.dataset.testid).filter((id) => id !== "select-settings-disclosure").slice(0, 2).join() === "select-settings-branding,select-settings-email"`,
  ),
  "the owner's Settings lists Email right after Branding",
);
await evaluate(`${selector("select-settings-email")}.click()`);
check(
  await waitFor(
    `location.pathname === "/settings/email" && ${selector("mail-status-not-set-up")} && !${selector("mail-form")}`,
    "Settings → Email with Dashboard mail's directory not prepared",
  ),
  "Settings → Email says email can't be set up until the server's mail folder is prepared",
);

// --- Settings → Branding (ADR 0102 §9, slice S4c; ADR 0129): the owner sets the church's name and
// logo through the page, across origins in this topology, and the sidebar and the tab show them at
// once, the logo an image from the API's origin. What the sidebar shows is picked at the top of
// Settings → Navigation (ADR 0134), and is the sidebar's alone: with it Hidden, sign-in in a browser
// with no session still names the church and shows its logo. Everything is put back as it was, so
// the rest of the run sees an installation with no name and no logo -------------------------------
{
  const churchName = "Smoke Church";
  // A 64×64 PNG: small enough to carry here, and real enough for the server's own check.
  const logoPng =
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAwklEQVR42u3byQ3CUAxAwXRER7RA/yeoAJGEv3gZSxTw5hQS+ziMWTaP1/N95tcuuBTIqOh0GLPDw0KsDg8FsTt+G0KU8C0QUeOXIESPn4qQJX4KQrb4oQhZ44chtAbIHv8XQpX42witAarFX0ZoDVA1/jQCgM4A1eN/IgAA0BigS/xXBAAAAAAAAAAAAE+D/gsAAOCtkHeCAPoC+DIEwMdRABYkrMgAsCZnUdKqrGVp6/IOJpzMOJpyNudw0umsKT0f8BbiAPExwjgAAAAASUVORK5CYII=";
  const brand = selector("shell-brand");
  const loaded = (image) =>
    `(() => { const image = ${image}; return Boolean(image?.complete && image.naturalWidth > 0); })()`;
  // Types the name and leaves the field, which saves it: there is no Save button (ADR 0129).
  const setName = (value) =>
    evaluate(`(() => {
      const input = ${selector("branding-name")};
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.blur();
    })()`);
  // Picking a choice saves it: there is no Save button (issue #296).
  const chooseSidebar = async (choice, shown, description) => {
    await waitFor(`${selector("sidebar-choice")}?.disabled === false`, `the sidebar choice`);
    await evaluate(
      `document.querySelector('[data-testid="sidebar-choice-${choice}"] input').click()`,
    );
    return waitFor(
      `${selector("sidebar-choice-saved")} && document.querySelector('[data-testid="sidebar-choice-${choice}"] input')?.checked && ${shown}`,
      description,
    );
  };

  await evaluate(`${selector("select-settings-branding")}.click()`);
  await waitFor(
    `location.pathname === "/settings/branding" && ${selector("branding-name")}?.disabled === false`,
    "Settings → Branding",
  );
  // While the name is typed, its field keeps one width and shows the words from their start: it
  // never grows key by key, which left a browser scrolling the first letters out of view.
  const typed = await evaluate(`(async () => {
    const input = ${selector("branding-name")};
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    const name = ${JSON.stringify(churchName)};
    const seen = [];
    for (let end = 1; end <= name.length; end += 1) {
      setter.call(input, name.slice(0, end));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
      seen.push(Math.round(input.getBoundingClientRect().width) + ":" + input.scrollLeft);
    }
    return seen;
  })()`);
  check(
    typed.length === churchName.length && new Set(typed).size === 1 && typed[0].endsWith(":0"),
    "while the church's name is typed, its field keeps one width and shows the name from its start",
  );
  await setName(churchName);
  check(
    await waitFor(
      `${selector("branding-name-saved")} && ${selector("shell-brand-name")}?.textContent === ${JSON.stringify(churchName)} && document.title.endsWith(${JSON.stringify(` · ${churchName}`)})`,
      "the saved name in the sidebar and the tab",
    ),
    "Settings → Branding saves the church's name once its field is left, and the sidebar and the tab show it at once",
  );

  await waitFor(`${selector("branding-logo-file")}?.disabled === false`, "the logo box");
  await evaluate(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(logoPng)}), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "logo.png", { type: "image/png" }));
    const input = ${selector("branding-logo-file")};
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  check(
    await waitFor(
      `${selector("branding-logo-saved")} && ${loaded(selector("branding-logo-preview"))}`,
      "the uploaded logo's preview",
    ),
    "Settings → Branding uploads a PNG across origins, and shows it as an image",
  );
  await evaluate(`${selector("select-settings-navigation")}.click()`);
  check(
    await waitFor(
      `location.pathname === "/settings/navigation" && ${selector("sidebar-choice")} && ${selector("group-new")}`,
      "Settings → Navigation with the sidebar choice",
    ),
    "the owner picks what the sidebar shows at the top of Settings → Navigation, above the groups",
  );
  check(
    await chooseSidebar(
      "both",
      `${brand}?.dataset.brand === "both" && ${loaded(selector("shell-brand-logo"))} && ${selector("shell-brand-name")}?.textContent === ${JSON.stringify(churchName)}`,
      "the name and the logo in the sidebar",
    ),
    "with Name and logo, the sidebar shows both at once",
  );
  check(
    responses.some(
      (response) =>
        response.status === 200 &&
        response.type === "Image" &&
        response.url.startsWith(`${apiOrigin}/api/v1/installation/logo/`),
    ),
    "the logo is loaded as an image from the API's origin",
  );
  // Collapsing and expanding change the sidebar's width at once: a sliding width laid the card out
  // again at every step, so the name and logo seemed to redraw themselves.
  const widths = await evaluate(`(async () => {
    const sidebar = ${selector("host-sidebar")};
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const seen = [];
    for (let toggle = 0; toggle < 2; toggle += 1) {
      ${selector("sidebar-toggle")}.click();
      await frame();
      const first = sidebar.getBoundingClientRect().width;
      await new Promise((resolve) => setTimeout(resolve, 600));
      seen.push([Math.round(first), Math.round(sidebar.getBoundingClientRect().width)]);
    }
    return seen;
  })()`);
  check(
    widths.length === 2 &&
      widths.every(([first, settled]) => first === settled) &&
      widths[0][1] < widths[1][1],
    "collapsing and expanding the sidebar take its new width at once, with no slide",
  );
  check(
    await chooseSidebar(
      "hidden",
      `!${brand} && !${selector("sidebar-top")} && ${selector("sidebar-toggle-row")}?.contains(${selector("sidebar-toggle")})`,
      "no identity card or row in the sidebar",
    ),
    "with Hidden, the sidebar keeps no row for the identity card: its collapse button sits above the account area",
  );

  // Sign-in, in a second browser context that holds no session, while the sidebar is Hidden.
  const { browserContextId } = await cdp.send("Target.createBrowserContext");
  const guest = await cdp.send("Target.createTarget", { browserContextId, url: "about:blank" });
  const { sessionId: guestSession } = await cdp.send("Target.attachToTarget", {
    flatten: true,
    targetId: guest.targetId,
  });
  await cdp.send("Page.navigate", { url: `${dashboardOrigin}/` }, guestSession);
  const signIn = `${selector("login-email")} && document.querySelector("h1")?.textContent === ${JSON.stringify(`Sign in to ${churchName}`)} && ${loaded(selector("auth-identity-logo"))} && document.title === ${JSON.stringify(`Sign in · ${churchName}`)}`;
  let signInShown = false;
  for (const deadline = Date.now() + timeoutMs; !signInShown && Date.now() < deadline; ) {
    const result = await cdp
      .send(
        "Runtime.evaluate",
        { expression: `Boolean(${signIn})`, returnByValue: true },
        guestSession,
      )
      .catch(() => undefined);
    signInShown = result?.result?.value === true;
    if (!signInShown) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  check(
    signInShown,
    'with the sidebar Hidden, sign-in still says "Sign in to" the church, with its logo, and the tab names it',
  );
  await cdp.send("Target.closeTarget", { targetId: guest.targetId });
  await cdp.send("Target.disposeBrowserContext", { browserContextId });

  // Back as it was: the sidebar's first choice, no logo, and no name.
  check(
    await chooseSidebar(
      "name",
      `${brand}?.dataset.brand === "name" && !${selector("shell-brand-logo")}`,
      "the name alone in the sidebar",
    ),
    "with Name, the sidebar shows the name and not the logo",
  );
  await evaluate(`${selector("select-settings-branding")}.click()`);
  await waitFor(
    `location.pathname === "/settings/branding" && ${selector("branding-logo-remove")}`,
    "Settings → Branding again",
  );
  await evaluate(`${selector("branding-logo-remove")}.click()`);
  await waitFor(selector("branding-remove-dialog"), "the confirmation to remove the logo");
  await evaluate(
    `[...${selector("branding-remove-dialog")}.querySelectorAll("button")].find((button) => button.textContent.trim() === "Remove logo").click()`,
  );
  check(
    await waitFor(
      `${selector("branding-logo-removed")} && !${selector("branding-logo-preview")}`,
      "the logo removed",
    ),
    "removing the logo asks first, in the page, then removes it",
  );
  await waitFor(`${selector("branding-name")}?.disabled === false`, "the name's field again");
  await setName("");
  check(
    await waitFor(
      `${selector("branding-name-saved")} && ${selector("branding-name")}?.value === "" && !${brand} && !document.title.includes(" · ")`,
      "no name anywhere",
    ),
    "clearing the name leaves the sidebar with no card and the tab with no name",
  );
}

// --- Settings → Navigation (ADR 0067): the Move menu at the very bottom of the page opens over it,
// inside the window, and never makes the page any larger ------------------------------------------
{
  const groupsPath = `${apiOrigin}/api/v1/dashboard/navigation/groups`;
  // Enough empty groups that the bottom-most module's menu — a "Move to" for each — is taller than
  // the room beneath it, and in a short window taller than the room on either side. Removed again
  // at the end, which returns the arrangement to how it was.
  const groupIds = await evaluate(`(async () => {
    const ids = [];
    for (let index = 1; index <= 6; index += 1) {
      const response = await fetch(${JSON.stringify(groupsPath)}, {
        body: JSON.stringify({ label: "Smoke group " + index }),
        credentials: "include",
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      ids.push(response.status === 201 ? (await response.json()).id : null);
    }
    return ids;
  })()`);
  check(
    groupIds.every((id) => typeof id === "string"),
    "six navigation groups are created for the Move menu checks",
  );

  const lastTrigger = `[...document.querySelectorAll('[data-testid="arrange-ungrouped"] [aria-haspopup="menu"]')].at(-1)`;
  const openMenu = `document.getElementById(${lastTrigger}?.getAttribute("aria-controls") ?? "")`;
  const geometry = `(() => {
    const root = document.documentElement;
    const trigger = ${lastTrigger}.getBoundingClientRect();
    const element = ${openMenu};
    const menu = element?.getBoundingClientRect();
    return {
      menu: element ? {
        background: getComputedStyle(element).backgroundColor, bottom: menu.bottom,
        clientHeight: element.clientHeight, color: getComputedStyle(element).color,
        constrained: "constrained" in element.dataset, left: menu.left,
        overflowY: getComputedStyle(element).overflowY, placement: element.dataset.placement ?? null,
        right: menu.right, scrollHeight: element.scrollHeight, top: menu.top,
      } : null,
      scrollHeight: root.scrollHeight, scrollWidth: root.scrollWidth, scrollY: window.scrollY,
      trigger: { bottom: trigger.bottom, left: trigger.left, right: trigger.right, top: trigger.top },
      viewHeight: root.clientHeight, viewWidth: root.clientWidth,
    };
  })()`;
  const press = async (key, code, keyCode) => {
    for (const type of ["keyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", { code, key, type, windowsVirtualKeyCode: keyCode });
    }
  };

  const bottomMenu = async (
    metrics,
    description,
    expectConstrained,
    input = "mouse",
    colorScheme = "light",
  ) => {
    await send("Emulation.setDeviceMetricsOverride", {
      deviceScaleFactor: input === "touch" ? 2 : 1,
      mobile: input === "touch",
      ...metrics,
    });
    await send(
      "Emulation.setTouchEmulationEnabled",
      input === "touch" ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
    );
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: colorScheme }],
    });
    await navigate(`${dashboardOrigin}/settings/navigation`);
    if (
      !(await waitFor(
        `${selector("navigation-arrangement")} && ${lastTrigger} && !${lastTrigger}.hasAttribute("aria-disabled")`,
        "Settings → Navigation with the groups and an Ungrouped module",
      ))
    ) {
      return;
    }
    await evaluate("window.scrollTo(0, document.documentElement.scrollHeight)");
    const before = await evaluate(geometry);
    // A real mouse or finger press on the trigger, as a person's would be.
    const x = (before.trigger.left + before.trigger.right) / 2;
    const y = (before.trigger.top + before.trigger.bottom) / 2;
    if (input === "touch") {
      await send("Input.dispatchTouchEvent", {
        touchPoints: [{ id: 1, x, y }],
        type: "touchStart",
      });
      await send("Input.dispatchTouchEvent", { touchPoints: [], type: "touchEnd" });
    } else {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { button: "left", clickCount: 1, type, x, y });
      }
    }
    if (!(await waitFor(openMenu, `the bottom-most Move menu (${description})`))) {
      return;
    }
    const after = await evaluate(geometry);
    const { menu } = after;
    check(
      menu.scrollHeight > after.viewHeight - before.trigger.bottom,
      `${description}: the bottom-most module's menu is taller than the room beneath its trigger`,
    );
    check(
      after.scrollHeight === before.scrollHeight &&
        after.scrollWidth === before.scrollWidth &&
        after.scrollY === before.scrollY &&
        after.trigger.top === before.trigger.top,
      `${description}: opening it leaves the page's size, its scroll position, and the rows beneath it as they were`,
    );
    check(
      menu.top >= 0 &&
        menu.bottom <= after.viewHeight &&
        menu.left >= 0 &&
        menu.right <= after.viewWidth,
      `${description}: the whole menu is inside the window`,
    );
    check(
      expectConstrained
        ? menu.constrained && menu.scrollHeight > menu.clientHeight && menu.overflowY === "auto"
        : menu.placement === "above" && !menu.constrained && menu.bottom <= after.trigger.top,
      expectConstrained
        ? `${description}: with too little room on either side, the menu is held to the window and scrolls itself`
        : `${description}: the menu flips above its trigger, whole`,
    );
    await press("End", "End", 35);
    const end = await evaluate(`(() => {
      const menu = ${openMenu};
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const item = items.at(-1).getBoundingClientRect();
      const box = menu.getBoundingClientRect();
      return {
        focused: document.activeElement === items.at(-1),
        inside: item.top >= box.top - 1 && item.bottom <= box.bottom + 1,
        scrollHeight: document.documentElement.scrollHeight,
        scrollY: window.scrollY,
      };
    })()`);
    check(
      end.focused &&
        end.inside &&
        end.scrollY === before.scrollY &&
        end.scrollHeight === before.scrollHeight,
      `${description}: End reaches the menu's last action, in view, without scrolling the page`,
    );
    await press("Escape", "Escape", 27);
    check(
      await waitFor(
        `!${openMenu} && document.activeElement === ${lastTrigger}`,
        "the Move menu to close on Escape",
      ),
      `${description}: Escape closes the menu and returns focus to its trigger`,
    );
    return { background: menu.background, color: menu.color };
  };

  const lightMenu = await bottomMenu({ height: 800, width: 1280 }, "desktop window", false);
  await bottomMenu({ height: 360, width: 1280 }, "short window", true);
  const darkMenu = await bottomMenu(
    { height: 640, width: 390 },
    "phone window with a touch press",
    false,
    "touch",
    "dark",
  );
  check(
    lightMenu?.background !== darkMenu?.background && lightMenu?.color !== darkMenu?.color,
    "the Move menu uses the Light and Dark theme colours",
  );

  const removed =
    await evaluate(`Promise.all(${JSON.stringify(groupIds.filter((id) => typeof id === "string"))}.map((id) =>
    fetch(${JSON.stringify(`${groupsPath}/`)} + id, { credentials: "include", method: "DELETE" }).then((response) => response.status),
  ))`);
  check(
    removed.every((status) => status === 204),
    "the groups made for the Move menu checks are removed",
  );
  await send("Emulation.setDeviceMetricsOverride", {
    deviceScaleFactor: 1,
    height: 1080,
    mobile: false,
    width: 1920,
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await navigate(`${dashboardOrigin}/settings/devices`);
  await waitFor(selector("add-device"), "Settings → Devices after the Move menu checks");
}

// ADR 0065, end to end: a new screen — its own browser context, holding no session, as a real
// screen would — opens the platform's /display/setup, shows a code, and is added through the real
// Settings form. It needs no module: chosen, it opens that module's display by itself; not chosen,
// it shows its name and waits. It is added into a room made here (ADR 0138 §2), then renamed, set to
// show nothing, and removed on its own page (§1, §3).
{
  /** Puts text in a field as typing does. */
  const typeInto = (testId, text) => `(() => {
    const input = ${selector(testId)};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`;
  /** Opens a themed select and presses the first option `matches` takes; its value, or "". */
  const pick = (testId, matches) => `(() => {
    const menu = ${selector(testId)};
    if (!menu) {
      return "";
    }
    menu.click();
    const list = document.getElementById(menu.getAttribute("aria-controls"));
    const option = [...list.querySelectorAll('[role="option"]')].find((candidate) => ${matches});
    if (!option) {
      return "";
    }
    option.click();
    return option.dataset.value;
  })()`;
  const roomRow = `[...(${selector("room-list")}?.querySelectorAll("li") ?? [])].find((row) => row.textContent.includes("Smoke foyer"))`;
  await evaluate(`${selector("open-rooms")}.click()`);
  await waitFor(selector("room-add"), "the Rooms dialog");
  await evaluate(`${selector("room-add")}.click()`);
  await waitFor(selector("room-name"), "the new room's name field");
  await evaluate(`(() => {
    ${typeInto("room-name", "Smoke foyer")};
    ${selector("room-name")}.form.requestSubmit();
  })()`);
  check(await waitFor(roomRow, "the new room in the list"), "a room is added by its name");
  await evaluate(`${selector("rooms-done")}.click()`);
  await waitFor(`!${selector("rooms-dialog")}`, "the Rooms dialog closing");

  const { browserContextId } = await cdp.send("Target.createBrowserContext", {});
  const kiosk = await cdp.send("Target.createTarget", { browserContextId, url: "about:blank" });
  const { sessionId: kioskSession } = await cdp.send("Target.attachToTarget", {
    flatten: true,
    targetId: kiosk.targetId,
  });
  const kioskEvaluate = async (expression) => {
    const result = await cdp.send(
      "Runtime.evaluate",
      { awaitPromise: true, expression, returnByValue: true },
      kioskSession,
    );
    return result.exceptionDetails ? undefined : result.result.value;
  };
  const kioskWaitFor = async (expression, within = timeoutMs) => {
    const deadline = Date.now() + within;
    while (Date.now() < deadline) {
      if (await kioskEvaluate(`Boolean(${expression})`).catch(() => false)) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    // What the screen was doing instead: its page, which display state it shows, and what the
    // platform says it may show. Paths and test ids only, never a cookie or a body beyond that.
    const state = await kioskEvaluate(`(async () => {
      const shown = [...document.querySelectorAll("[data-testid]")].map((element) => element.dataset.testid).filter((id) => id.startsWith("display-")).slice(0, 8);
      const self = await fetch("/api/v1/device-pairing/self", { credentials: "include" }).then(async (response) => response.status + " " + JSON.stringify((await response.json()).displays ?? null)).catch(() => "unreachable");
      return { path: location.pathname, shown, self, visibility: document.visibilityState };
    })()`).catch(() => "unavailable");
    console.log(`info kiosk ${JSON.stringify(state)}`);
    return false;
  };
  await cdp.send("Page.navigate", { url: `${apiOrigin}/display/setup` }, kioskSession);
  const shown = (await kioskWaitFor(
    `/^[0-9]{6}$/.test(${selector("display-pairing-code")}?.textContent ?? "")`,
  ))
    ? await kioskEvaluate(`${selector("display-pairing-code")}.textContent`)
    : undefined;
  check(shown !== undefined, "a new screen at /display/setup shows a six-digit pairing code");
  if (shown !== undefined) {
    await evaluate(`${selector("add-device")}.click()`);
    await waitFor(selector("device-pairing-code-input"), "the Add device code field");
    await evaluate(`(() => {
      ${typeInto("device-pairing-code-input", shown)};
      ${selector("device-pairing-code-input")}.form.requestSubmit();
    })()`);
    check(
      await waitFor(
        `${selector("device-pairing-found")}?.textContent === "The screen is ready to add."`,
        "the platform screen found by its code",
      ),
      "Add device finds the screen from /display/setup as a new platform display, with no module",
    );
    // Its room and what it shows are Ekklesia's own select (a combobox and listbox), never a native
    // one: each is opened, and an option pressed, as a person would.
    check(
      !(await evaluate(`Boolean(${selector("add-device-dialog")}.querySelector("select"))`)),
      "Add device uses the themed select, not the browser's native one",
    );
    await evaluate(typeInto("device-pairing-name", "Smoke platform display"));
    const placed = await evaluate(
      pick("device-pairing-room", `candidate.textContent.includes("Smoke foyer")`),
    );
    check(placed !== "", "Add device offers the room made a moment ago");
    const chosen = await evaluate(pick("device-pairing-shows", `candidate.dataset.value !== ""`));
    await waitFor(`!${selector("device-pairing-approve")}?.disabled`, "Add device enabled");
    await evaluate(`${selector("device-pairing-approve")}.click()`);
    // The screen's own row, keyed by its device id, inside its room: not the "waiting for the screen"
    // placeholder, which carries its name before the device exists.
    const newestRow = `[...(${selector(`devices-in-${placed}`)}?.querySelectorAll('li[data-testid^="device-"]') ?? [])].filter((row) => /^device-[0-9a-f-]{36}$/.test(row.dataset.testid) && row.textContent.includes("Smoke platform display")).at(-1)`;
    check(
      await waitFor(
        `!${selector("add-device-dialog")} && ${newestRow}`,
        "the new screen in the list",
      ),
      "the added screen appears in its room without a reload",
    );
    check(
      await kioskWaitFor(
        chosen === ""
          ? `${selector("display-setup-waiting-headline")}?.textContent === "Smoke platform display"`
          : `location.pathname === ${JSON.stringify(`/display/${chosen}`)}`,
      ),
      chosen === ""
        ? "with no module to show, the added screen shows its name and waits"
        : "the added screen opens the module display it was set to show, by itself",
    );

    // The screen's own page (ADR 0138 §1), opened from its row: what it is called and what it shows
    // change there, each kept as it is chosen, on the same paired screen.
    const rowId = await evaluate(`${newestRow}?.dataset.testid ?? ""`);
    check(rowId !== "", "the added screen's own row is listed, to open");
    if (rowId !== "") {
      const deviceId = rowId.replace("device-", "");
      await evaluate(`${selector(`open-device-${deviceId}`)}.click()`);
      check(
        await waitFor(
          `location.pathname === ${JSON.stringify(`/settings/devices/${deviceId}`)} && ${selector("settings-device")}?.querySelector("h1")?.textContent === "Smoke platform display"`,
          "the screen's own page",
        ),
        "a device's row opens its own page, at its own address",
      );
      await evaluate(`(() => {
        ${typeInto("device-name", "Smoke lobby display")};
        ${selector("device-name")}.form.requestSubmit();
      })()`);
      check(
        await waitFor(
          `${selector("device-name-saved")} && ${selector("settings-device")}?.querySelector("h1")?.textContent === "Smoke lobby display"`,
          "the screen's new name saved",
        ),
        "a paired screen can be renamed, and says it saved",
      );
      if (chosen !== "") {
        await evaluate(pick("device-shows", `candidate.dataset.value === ""`));
        check(
          await waitFor(selector("device-shows-saved"), "the screen showing nothing"),
          "what a screen shows changes on its page, and says it saved",
        );
      }
      check(
        await kioskWaitFor(
          `location.pathname === "/display/setup" && ${selector("display-setup-waiting-headline")}?.textContent === "Smoke lobby display"`,
          75_000,
        ),
        chosen === ""
          ? "the screen takes up its new name on its own, still paired"
          : "the screen notices both changes on its own and leaves the module, still paired",
      );

      // Removed (its credential revoked), it leaves the list at once, and its screen returns to a
      // pairing code. The interface says "remove" throughout; only the platform says "revoke".
      await evaluate(`${selector("device-remove")}.click()`);
      await waitFor(selector("device-remove-dialog"), "the remove confirmation");
      check(
        await evaluate(
          `${selector("device-remove-dialog")}.textContent.includes("Remove Smoke lobby display?") && !/revok/i.test(${selector("device-remove-dialog")}.textContent)`,
        ),
        "the confirmation names the screen it removes, and never says Revoke",
      );
      await evaluate(
        `${selector("device-remove-dialog")}.querySelector('button[type="submit"]').click()`,
      );
      check(
        await waitFor(
          `location.pathname === "/settings/devices" && ${selector("settings-section-devices")} && !${selector(rowId)} && ${selector("devices-announcement")}?.textContent === "Smoke lobby display was removed." && !/revok/i.test(document.querySelector("main")?.textContent ?? document.body.textContent)`,
          "the removed screen gone from the list",
        ),
        "a removed screen leaves Devices at once, without a reload, and says so",
      );
      check(
        await kioskWaitFor(
          `/^[0-9]{6}$/.test(${selector("display-pairing-code")}?.textContent ?? "")`,
          75_000,
        ),
        "the removed screen returns to a pairing code on its own",
      );
    }
  }
  await cdp.send("Target.closeTarget", { targetId: kiosk.targetId });
  await cdp.send("Target.disposeBrowserContext", { browserContextId });

  await evaluate(`${selector("open-rooms")}.click()`);
  await waitFor(roomRow, "the room in the Rooms dialog");
  const roomTestId = await evaluate(`${roomRow}.dataset.testid`);
  await evaluate(`${selector(`${roomTestId}-actions`)}.click()`);
  await waitFor(selector(`${roomTestId}-remove`), "the room's menu");
  await evaluate(`${selector(`${roomTestId}-remove`)}.click()`);
  await waitFor(selector("room-remove-dialog"), "the remove room confirmation");
  await evaluate(
    `${selector("room-remove-dialog")}.querySelector('button[type="submit"]').click()`,
  );
  check(
    await waitFor(
      `!${selector("room-remove-dialog")} && !${roomRow} && ${selector("rooms-dialog")}`,
      "the removed room gone",
    ),
    "a room is removed once confirmed, and the Rooms dialog stays open",
  );
  await evaluate(`${selector("rooms-done")}.click()`);
  await waitFor(`!${selector("rooms-dialog")}`, "the Rooms dialog closing at the end");
}
await navigate(`${dashboardOrigin}/settings/discover`);
check(
  await waitFor(
    `location.pathname === "/settings/discover" && ${selector("settings-discover-browse")} && ${selector("select-settings-discover")}?.getAttribute("aria-current") === "page"`,
    "Discover's own page",
  ),
  "Discover is its own page at /settings/discover",
);
await navigate(`${dashboardOrigin}/settings/discover/browse`);
check(
  await waitFor(
    `location.pathname === "/settings/discover" && ${selector("settings-discover-browse")}`,
    "the earlier Browse address respelled",
  ),
  "the earlier /settings/discover/browse respells to /settings/discover",
);
if (openedModuleId) {
  await navigate(`${dashboardOrigin}/settings/${openedModuleId}`);
  check(
    await waitFor(
      `${selector("module-settings")} && ${selector(`select-module-settings-${openedModuleId}`)}?.getAttribute("aria-current") === "page"`,
      "the module's settings page",
    ),
    `/settings/${openedModuleId} opens the module's settings`,
  );
}
await send("Emulation.setDeviceMetricsOverride", {
  deviceScaleFactor: 2,
  height: 844,
  mobile: true,
  width: 390,
});
await navigate(`${dashboardOrigin}/settings`);
await waitFor(selector("mobile-navigation-trigger"), "the phone navigation trigger in Settings");
await evaluate("window.scrollTo(0, document.documentElement.scrollHeight)");
check(
  await waitFor(
    `${selector("mobile-header")} && ${selector("mobile-navigation-trigger")}.getBoundingClientRect().top >= 0 && document.documentElement.scrollWidth <= innerWidth`,
    "the phone header after scrolling",
  ),
  "the phone header keeps the menu in reach after scrolling, with no horizontal overflow",
);
// ADR 0065: the page behind the open drawer is locked where it was, and only the drawer scrolls. Read
// in the same moment as the click that opens it: while the page is still being told what to show, a
// line that arrives above moves the scroll position, so that what is on the screen stays where it is,
// and that is not the lock's doing (#61).
const lock = await evaluate(`(async () => {
  const before = scrollY;
  ${selector("mobile-navigation-trigger")}.click();
  // The page draws a click at once, before anything else it is waiting for.
  await Promise.resolve();
  const root = getComputedStyle(document.documentElement);
  return {
    drawer: Boolean(${selector("navigation-drawer")}),
    moved: scrollY - before,
    overflow: root.overflowY,
    overscroll: root.overscrollBehaviorY,
  };
})()`);
const locked =
  lock.drawer && lock.moved === 0 && lock.overflow === "hidden" && lock.overscroll === "none";
check(
  locked,
  `opening the phone drawer locks the page behind it in place${locked ? "" : `: ${JSON.stringify(lock)}`}`,
);
await waitFor(
  `${selector("navigation-drawer")}?.querySelector('[data-testid="select-settings-system"]')`,
  "Settings in the phone drawer",
);
await evaluate(`${selector("select-settings-system")}.click()`);
check(
  await waitFor(
    `location.pathname === "/settings/system" && !${selector("navigation-drawer")} && ${selector("settings-section-system")}`,
    "Settings → System chosen from the drawer",
  ),
  "the phone drawer offers the same Settings hierarchy and closes once a page is chosen",
);
check(
  await evaluate(
    `getComputedStyle(document.documentElement).overflowY !== "hidden" && document.documentElement.style.getPropertyValue("overscroll-behavior") === ""`,
  ),
  "choosing a page from the drawer releases the page lock",
);
// ADR 0065: on a phone the pairing code is typed at 16px or more, so iOS Safari does not zoom.
await navigate(`${dashboardOrigin}/settings/devices`);
await waitFor(selector("add-device"), "Settings → Devices on a phone");
await evaluate(`${selector("add-device")}.click()`);
check(
  await waitFor(
    `${selector("device-pairing-code-input")} && parseFloat(getComputedStyle(${selector("device-pairing-code-input")}).fontSize) >= 16`,
    "the pairing code field's size on a phone",
  ),
  "the pairing code field is at least 16px on a phone, so iOS does not zoom into it",
);
await evaluate(`${selector("add-device-cancel")}.click()`);
await waitFor(`!${selector("add-device-dialog")}`, "the Add device dialog closing on a phone");
await send("Emulation.setDeviceMetricsOverride", {
  deviceScaleFactor: 1,
  height: 1080,
  mobile: false,
  width: 1920,
});
await waitFor(selector("select-overview"), "the sidebar after widening the window");
await evaluate(`${selector("select-overview")}.click()`);
check(
  await waitFor(
    `location.pathname === "/" && ${selector("host-overview")} && !${selector("settings-subnavigation")}`,
    "the Overview from Settings",
  ),
  "leaving Settings returns to the normal Dashboard navigation",
);

// --- Settings → Roles & Access (ADR 0097, ADR 0098): the two response headers a split-origin Dashboard
// reads, from a real browser on the Dashboard's own origin -------------------------------------------
await navigate(`${dashboardOrigin}/settings/access`);
check(
  await waitFor(selector("find-account"), "Settings → Roles & Access"),
  "Settings → Roles & Access opens on the Dashboard's own origin",
);
const readable = await evaluate(`fetch(${JSON.stringify(`${apiOrigin}/api/v1/principal`)}, {
  credentials: "include",
}).then((response) => ({ requestId: response.headers.get("x-request-id") }))`);
check(
  /^[0-9a-f-]{36}$/u.test(readable?.requestId ?? ""),
  "a script on the Dashboard's origin reads the API's X-Request-Id under CORS (ADR 0098)",
);
const failedBeforeFinds = failed.length;
let limitedAfter = 0;
for (let attempt = 1; attempt <= 25 && limitedAfter === 0; attempt += 1) {
  await evaluate(`(() => {
    const input = ${selector("find-account-email")};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(`nobody-${attempt}@smoke.example.test`)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.form.requestSubmit();
  })()`);
  await waitFor(
    `${selector("find-account-not-found")} || ${selector("find-account-limited")}`,
    "Find an Account's answer",
  );
  if (await evaluate(`Boolean(${selector("find-account-limited")})`)) {
    limitedAfter = attempt;
  }
}
check(limitedAfter > 1, `Find an Account is rate-limited after ${limitedAfter - 1} searches`);
check(
  await evaluate(
    `/You can search again in [0-9]+ minutes?./u.test(${selector("find-account-limited")}?.textContent ?? "") && ${selector("find-account-submit")}?.disabled === true`,
  ),
  "a rate-limited Find counts down from the API's Retry-After, read across origins, and stays disabled (ADR 0098)",
);
check(
  await evaluate(
    `/Request: [0-9a-f-]{36}/u.test(${selector("find-account-details")}?.textContent ?? "")`,
  ),
  "its Details show the request id from the API's X-Request-Id, read across origins (ADR 0098)",
);
check(
  failed.slice(failedBeforeFinds).every((failure) => failure.corsErrorStatus === undefined),
  "no lookup was refused by CORS",
);

// --- Settings → Accounts (ADR 0097 design §3.2, §3.3, task 19c): the directory and an Account's
// details, read with credentials from the Dashboard's own origin; the search only in a body ---------
const failedBeforeAccounts = failed.length;
// Answered reads only: a split-origin JSON POST is preceded by its CORS preflight to the same URL.
const directoryReads = () =>
  responses.filter(
    (response) =>
      response.url === `${apiOrigin}/api/v1/accounts/directory` &&
      response.type !== "Preflight" &&
      response.status === 200,
  ).length;
const readsBeforeAccounts = directoryReads();
await navigate(`${dashboardOrigin}/settings/accounts`);
check(
  await waitFor(
    `${selector("accounts-list")} && ${selector("account-row-link")}`,
    "Settings → Accounts listing Accounts",
  ),
  "Settings → Accounts lists the Accounts on the Dashboard's own origin",
);
check(directoryReads() === readsBeforeAccounts + 1, "opening Accounts reads the directory once");
const ownerEmail = required("SMOKE_OWNER_EMAIL");
await evaluate(`(() => {
  const input = ${selector("accounts-search-text")};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(ownerEmail.toUpperCase())});
  input.dispatchEvent(new Event("input", { bubbles: true }));
})()`);
check(
  directoryReads() === readsBeforeAccounts + 1,
  "typing a search sends nothing until Search is pressed",
);
await evaluate(`${selector("accounts-search")}.requestSubmit()`);
check(
  await waitFor(
    `${selector("accounts-search-chip")} && document.querySelectorAll('[data-testid="account-row"]').length === 1 && ${selector("account-row")}.textContent.includes(${JSON.stringify(ownerEmail)})`,
    "the owner found by a search",
  ),
  "an explicit search finds the owner by sign-in email, ignoring case",
);
check(
  !(
    await evaluate(
      `location.href + JSON.stringify(history.state) + JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage })`,
    )
  )
    .toLowerCase()
    .includes(ownerEmail.toLowerCase()),
  "the search is in neither the address, history state, nor browser storage",
);
await evaluate(`${selector("account-row-link")}.click()`);
check(
  await waitFor(
    `location.pathname.startsWith("/settings/accounts/") && ${selector("account-facts")} && ${selector("account-command")}`,
    "an Account's details",
  ),
  "an Account's details open, with the host command to copy and no control that changes a status",
);
check(
  await evaluate(
    `!document.title.toLowerCase().includes(${JSON.stringify(ownerEmail.toLowerCase())}) && [...${selector("account-status-panel")}.querySelectorAll("button")].every((control) => control.textContent.trim() === "Copy command")`,
  ),
  "the browser title names no Account, and the Status panel's only controls copy text",
);
check(
  failed.slice(failedBeforeAccounts).every((failure) => failure.corsErrorStatus === undefined),
  "no Accounts read was refused by CORS",
);

// --- Account and Appearance (ADR 0062): identity, live switching, persistence, first paint ------
const emulate = (colorScheme, reducedMotion) =>
  send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: colorScheme },
      { name: "prefers-reduced-motion", value: reducedMotion },
    ],
  });
const rootScheme = "getComputedStyle(document.documentElement).colorScheme";
const rootToken = (name) =>
  `getComputedStyle(document.documentElement).getPropertyValue("--ekklesia-${name}").trim()`;
const option = (group, value) =>
  `document.querySelector('[data-testid="appearance-${group}-${value}"] input')`;
const savedPreferences = () =>
  responses.filter(
    (response) =>
      response.url === `${apiOrigin}/api/v1/account/preferences` && response.status === 200,
  ).length;
/**
 * Chooses one option on the Appearance page and waits until the account has saved it. An option
 * already chosen needs no save: a radio that is already checked does not change.
 */
async function choose(group, value) {
  if (await evaluate(`Boolean(${option(group, value)}?.checked)`)) {
    return true;
  }
  const before = savedPreferences();
  await evaluate(`${option(group, value)}.click()`);
  const deadline = Date.now() + timeoutMs;
  while (savedPreferences() <= before && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return (
    savedPreferences() > before &&
    (await waitFor(
      `${option(group, value)}?.checked && ${selector("appearance-status")}?.textContent.includes("Saved")`,
      `${group} ${value} to be saved`,
    ))
  );
}

await emulate("light", "no-preference");
await navigate(`${dashboardOrigin}/`);
await waitFor(selector("host-account-menu"), "the account control");
check(
  await waitFor(
    `${selector("host-account-menu")}.textContent.includes(${JSON.stringify(required("SMOKE_OWNER_EMAIL"))}) && ${selector("host-account-menu")}.querySelector('[data-testid="account-avatar"]')`,
    "the account control to name the signed-in person",
  ),
  "the account control shows who is signed in, with their initials",
);
await evaluate(`${selector("host-account-menu")}.click()`);
await waitFor(selector("host-appearance-link"), "Appearance in the account menu");
await evaluate(`${selector("host-appearance-link")}.click()`);
check(
  await waitFor(
    `location.pathname === "/account/appearance" && ${selector("account-appearance")}`,
    "the Appearance page",
  ),
  "Appearance opens from the account menu at /account/appearance",
);
// Start from System for both, whatever an earlier pass left on this account.
check(
  (await choose("appearance", "system")) && (await choose("motion", "system")),
  "System appearance and System motion save to the account",
);
const lightBackground = await evaluate(`getComputedStyle(document.body).backgroundColor`);
await emulate("dark", "no-preference");
check(
  await waitFor(`${rootScheme} === "dark"`, "System to follow a dark operating system"),
  "with System chosen, an operating system switching to dark restyles the page live",
);
await emulate("light", "no-preference");
check(
  await waitFor(`${rootScheme} === "light"`, "System to follow a light operating system"),
  "and switching back to light restyles it again, with no reload",
);
check(await choose("appearance", "dark"), "choosing Dark saves it to the account");
check(
  await waitFor(
    `${rootScheme} === "dark" && getComputedStyle(document.body).backgroundColor !== ${JSON.stringify(lightBackground)}`,
    "Dark to take effect under a light operating system",
  ),
  "Dark takes effect at once, overriding a light operating system",
);
await navigate(`${dashboardOrigin}/account/appearance`);
check(
  await waitFor(
    `${selector("account-appearance")} && ${option("appearance", "dark")}?.checked && ${rootScheme} === "dark" && localStorage.getItem("ekklesia.dashboard.appearance") === "dark system"`,
    "Dark after a reload",
  ),
  "a reload keeps Dark: the account holds it, and this browser cached two words for first paint",
);
// First paint without the application: only the pre-paint script runs, and it already applies Dark.
await send("Network.setBlockedURLs", { urls: ["*/assets/ekklesia-dashboard/app.js"] });
await navigate(`${dashboardOrigin}/`);
check(
  await waitFor(
    `document.readyState === "complete" && !${selector("host-shell")} && document.documentElement.getAttribute("data-ekklesia-appearance") === "dark" && document.querySelector('meta[name="color-scheme"]').content === "dark"`,
    "the pre-paint script alone to apply Dark",
  ),
  "before the application script runs at all, the pre-paint script has applied Dark",
);
await send("Network.setBlockedURLs", { urls: [] });
if (openedModuleId) {
  const moduleScheme = `(() => {
    const host = document.querySelector("[data-ekklesia-module-ui]");
    const inner = host?.shadowRoot?.querySelector("[data-ekklesia-module-ui-root]");
    if (!inner) return null;
    const style = getComputedStyle(inner);
    return { page: style.getPropertyValue("--ekklesia-background-page").trim(), scheme: style.colorScheme };
  })()`;
  await navigate(`${dashboardOrigin}/${openedModuleId}`);
  await waitFor(
    `${selector("module-container")}?.childElementCount > 0 && (${moduleScheme})?.scheme === "dark"`,
    "the module's isolated root in Dark",
  );
  const darkModule = await evaluate(moduleScheme);
  check(
    darkModule?.scheme === "dark" &&
      darkModule.page === (await evaluate(rootToken("background-page"))),
    `the ${openedModuleId} module's Shadow DOM root follows Dark through the tokens`,
  );
  await navigate(`${dashboardOrigin}/account/appearance`);
  await waitFor(selector("account-appearance"), "the Appearance page");
  await emulate("dark", "no-preference");
  check(await choose("appearance", "light"), "choosing Light saves it to the account");
  check(
    await waitFor(`${rootScheme} === "light"`, "Light under a dark operating system"),
    "Light takes effect at once, overriding a dark operating system",
  );
  await navigate(`${dashboardOrigin}/${openedModuleId}`);
  await waitFor(
    `${selector("module-container")}?.childElementCount > 0 && (${moduleScheme})?.scheme === "light"`,
    "the module's isolated root in Light",
  );
  const lightModule = await evaluate(moduleScheme);
  check(
    lightModule?.scheme === "light" && lightModule.page !== darkModule?.page,
    `the ${openedModuleId} module's Shadow DOM root follows Light too`,
  );
  await navigate(`${dashboardOrigin}/account/appearance`);
  await waitFor(selector("account-appearance"), "the Appearance page");
}
// Reduced motion: System follows the operating system; Allow and Reduce override it.
const shortDuration = rootToken("motion-duration-short");
await emulate("light", "reduce");
check(
  await waitFor(`${shortDuration} === "0ms"`, "System motion to follow a reduce request"),
  "with System motion, an operating system asking for less motion zeroes durations",
);
check(await choose("motion", "allow"), "choosing Allow saves it to the account");
check(
  await waitFor(`${shortDuration} !== "0ms"`, "Allow under a reduce request"),
  "Allow keeps the platform's subtle motion even when the system asks for less",
);
await emulate("light", "no-preference");
check(await choose("motion", "reduce"), "choosing Reduce saves it to the account");
check(
  await waitFor(`${shortDuration} === "0ms"`, "Reduce with no system request"),
  "Reduce zeroes motion even when the system asks for none",
);
if (displayPath !== null) {
  // The display host is a lobby screen, not a person: it stays Light whatever the OS or the account.
  check(await choose("appearance", "dark"), "Dark is chosen again before visiting a display");
  await emulate("dark", "no-preference");
  await navigate(`${apiOrigin}${displayPath}`);
  check(
    await waitFor(
      `${selector("display-module-container")}?.childElementCount > 0 && ${rootScheme} === "light"`,
      "the display to stay Light",
    ),
    "the display page stays Light under a dark operating system and a Dark account choice",
  );
  await emulate("light", "no-preference");
}
await send("Emulation.setDeviceMetricsOverride", {
  deviceScaleFactor: 2,
  height: 844,
  mobile: true,
  width: 390,
});
await navigate(`${dashboardOrigin}/account/appearance`);
check(
  await waitFor(
    `${selector("account-appearance")} && document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll(".ek-shell-choice")].length === 6 && [...document.querySelectorAll(".ek-shell-choice")].every((element) => element.getBoundingClientRect().height >= 44)`,
    "the Appearance page at phone width",
  ),
  "at phone width the Appearance page fits without sideways scrolling, every option a 44px+ target",
);
check(
  (await choose("appearance", "system")) && (await choose("motion", "system")),
  "the account is put back to System for both",
);
await send("Emulation.setDeviceMetricsOverride", {
  deviceScaleFactor: 1,
  height: 1080,
  mobile: false,
  width: 1920,
});
await send("Emulation.setEmulatedMedia", { features: [] });

// --- Sign out on the Dashboard, from the account menu at the bottom of the sidebar ---------------
await navigate(`${dashboardOrigin}/`);
await waitFor(selector("host-account-menu"), "the account control");
await evaluate(`${selector("host-account-menu")}.click()`);
await waitFor(selector("host-logout"), "the sign-out item in the account menu");
await evaluate(`${selector("host-logout")}.click()`);
check(
  await waitFor(selector("login-email"), "the sign-in form after sign-out"),
  "sign-out returns the Dashboard to the sign-in form",
);
const principal = await evaluate(`fetch(${JSON.stringify(`${apiOrigin}/api/v1/principal`)}, {
  credentials: "include",
}).then((response) => response.json()).then((body) => body.kind)`);
check(principal === "anonymous", "after sign-out, the API answers anonymous to the same browser");
check(
  await evaluate(
    `localStorage.getItem("ekklesia.dashboard.appearance") === null && document.documentElement.getAttribute("data-ekklesia-appearance") === "system"`,
  ),
  "sign-out forgets this browser's cached appearance, and the page follows the system",
);

await cdp.send("Target.closeTarget", { targetId });
cdp.close();
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
