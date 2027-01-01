import type {
  InstalledModule,
  ModuleInstaller,
  ModuleOffer,
  ModuleRequest,
} from "../../src/module-installer-protocol.js";

/**
 * What the module installer's routes answer (ADR 0143), and a small server that does what it is asked,
 * for tests of Discover and Installed.
 */

/** As the API sends it: a module it works with is named by `module`, which the shell reads as `id`. */
export const OFFER = {
  access: [
    { kind: "files" },
    { kind: "module", module: "signage", name: "Signage", required: false },
  ],
  accessReturns: "none",
  accessWaits: false,
  description: "Write announcements and choose when they show.",
  digest: "d".repeat(64),
  icon: "megaphone",
  id: "announcements",
  migrations: 1,
  name: "Announcements",
  repository: "https://github.com/example-org/announcements",
  sha256: "5".repeat(64),
  state: "ready",
  version: "0.1.0",
} as const;

const installed = (
  id: string,
  name: string,
  more: Partial<InstalledModule> = {},
): InstalledModule => ({
  accessGiven: false,
  accessWaits: false,
  back: null,
  id,
  name,
  neededBy: [],
  on: true,
  restartRequired: false,
  screens: false,
  state: "running",
  update: null,
  version: "0.4.0",
  ...more,
});

/** A service outside that a module says it talks to, as the API sends it. */
export const SERVICE = {
  kind: "service",
  name: "Example Video",
  purpose: "Shows your videos.",
  service: "video",
} as const;

/** As the API sends it, like {@link OFFER}. */
export const UPDATE = {
  access: [
    { isNew: true, kind: "names" },
    { isNew: false, kind: "module", module: "signage", name: "Signage", required: false },
  ],
  back: false,
  digest: "c".repeat(64),
  migrations: 0,
  repository: "https://github.com/example-org/countdown",
  sha256: "6".repeat(64),
  version: "0.5.0",
} as const;

/** What the last update of a module left to go back to. */
export const LAST_VERSION = {
  accessReturns: "none",
  accessWaits: false,
  digest: "b".repeat(64),
  repository: "https://github.com/example-org/countdown",
  sha256: "7".repeat(64),
  until: "2026-12-30T17:00:00Z",
  version: "0.3.0",
} as const;

export const INSTALLED = {
  countdown: installed("countdown", "Countdown"),
  signage: installed("signage", "Signage", {
    icon: "monitor-play",
    neededBy: [{ id: "countdown", name: "Countdown" }],
    screens: true,
  }),
} as const;

export const VIEW = {
  available: true,
  completeAt: "2026-12-27T03:10:00Z",
  found: [
    OFFER,
    {
      id: "kiosk",
      name: "Kiosk",
      needs: [{ id: "people", name: "People" }],
      state: "needs-module",
      version: "0.1.0",
    },
    { id: "people", name: "People", state: "needs-platform", version: "0.2.0" },
    { id: "rota", name: "Rota", state: "needs-release", version: "0.4.0" },
  ],
  installed: [INSTALLED.countdown, INSTALLED.signage],
  left: [] as readonly object[],
  lookedAt: "2026-12-27T03:10:00Z",
  open: null as ModuleRequest | null,
  owner: true,
};

export const REQUEST: ModuleRequest = {
  at: "2026-12-27T03:12:00Z",
  blockedBy: null,
  id: "a".repeat(32),
  module: "announcements",
  reason: null,
  state: "working",
  step: "checking",
  verb: "install",
};

type Served = Omit<ModuleInstaller, "found" | "installed" | "left"> & {
  readonly found: readonly (Omit<ModuleOffer, "access"> | object)[];
  readonly installed: readonly (Omit<InstalledModule, "update"> & {
    readonly update: object | null;
  })[];
  readonly left: readonly object[];
};

export interface ModuleServer {
  readonly fetch: typeof fetch;
  /** `METHOD /path body`, without the reads. */
  readonly asked: string[];
  view: Served;
  /** Where the open request stands; or no answer at all, the web server's own; or the API's, which can't
   * read what the server tells just now. */
  request: ModuleRequest | "away" | "unread" | undefined;
  /** What there is can't be read just now, though the request can. */
  viewUnread: boolean;
  /** The next answer to anything asked, instead of doing it. */
  refuse: { readonly status: number; readonly code?: string } | undefined;
  readonly reads: () => number;
}

export function createModuleServer(view: Partial<Served> = {}): ModuleServer {
  let reads = 0;
  const away = () => new Response("Bad gateway", { status: 502 });
  const server: ModuleServer = {
    asked: [],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        server.asked.push([method, pathname, init?.body].join(" "));
        const refusal = server.refuse;
        server.refuse = undefined;
        if (refusal !== undefined) {
          return refusal.code === undefined
            ? away()
            : Response.json({ code: refusal.code }, { status: refusal.status });
        }
        const [, module, verb] =
          /\/module-(?:installer\/modules|lifecycle)\/([^/]+)\/([a-z]+)$/u.exec(pathname) ?? [];
        if (verb === "enabled") {
          const { enabled } = JSON.parse(String(init?.body)) as { enabled: boolean };
          const restartRequired =
            server.view.installed.find(({ id }) => id === module)?.state !==
            (enabled ? "running" : "disabled");
          server.view = {
            ...server.view,
            installed: server.view.installed.map((one) =>
              one.id === module ? { ...one, on: enabled, restartRequired } : one,
            ),
          };
          return Response.json({ id: module, restartRequired });
        }
        if (!server.view.available) {
          return Response.json({ code: "MODULE_INSTALLER_UNAVAILABLE" }, { status: 409 });
        }
        server.request = {
          ...REQUEST,
          module: module ?? null,
          state: "waiting",
          step: null,
          verb: (verb ?? "look") as ModuleRequest["verb"],
        };
        return Response.json({ id: REQUEST.id }, { status: 202 });
      }
      if (server.request === "away") {
        return away();
      }
      if (server.request === "unread") {
        return Response.json({ code: "MODULE_INSTALLER_READ_FAILED" }, { status: 503 });
      }
      if (pathname.includes("/requests/")) {
        return server.request === undefined
          ? Response.json({ code: "NOT_FOUND" }, { status: 404 })
          : Response.json(server.request);
      }
      if (server.viewUnread) {
        return Response.json({ code: "MODULE_INSTALLER_READ_FAILED" }, { status: 503 });
      }
      reads += 1;
      return Response.json(server.view);
    }) as typeof fetch,
    reads: () => reads,
    refuse: undefined,
    request: undefined,
    view: { ...VIEW, ...view } as Served,
    viewUnread: false,
  };
  return server;
}
