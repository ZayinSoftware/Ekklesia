/**
 * A stateful stand-in for the church identity routes (ADR 0102 §9; slice S4b's
 * `apps/api/src/installation-routes.ts` and `installation-settings-routes.ts`), for shell tests that
 * drive the real `HostApp`: the public presentation and time zone (ADR 0142), and the owner's settings
 * with one revision per field.
 *
 * It reproduces only the rules the shell depends on — a stale revision is `409 INSTALLATION_CHANGED`
 * and changes nothing, a change to one field leaves the others' revisions alone, the logo's address
 * is its content digest, and anyone but the owner is refused — and nothing else. The real rules are
 * proven against the real API and PostgreSQL (`apps/api/tests/installation-http.integration.ts`).
 */

export type FakeSidebar = "name" | "logo" | "both" | "hidden";

export interface FakeIdentity {
  readonly name?: string | null;
  readonly logo?: boolean;
  readonly sidebar?: FakeSidebar;
  readonly timeZone?: string | null;
}

export interface IdentityCall {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly contentType: string | null;
  readonly cache: RequestCache | undefined;
  readonly body: unknown;
}

/** A canned answer for the next request to one route, instead of the fake's own. */
export interface CannedAnswer {
  readonly status: number;
  readonly body?: unknown;
  /** Apply the change first, then answer with this: a commit the client never hears about. */
  readonly afterChange?: boolean;
  /** Never answer: a lost connection, as far as the page can tell. With `afterChange`, the change is
   * made first, and only its answer is lost. */
  readonly reject?: boolean;
  /** Held until the test releases it; with no `body`, then answered as the fake would. */
  readonly hold?: Promise<void>;
  /**
   * Made and answered at once, as the fake would, but the answer reaches the page only once this
   * settles: a reply that is slow on its way back, carrying the settings as they were when it was
   * made, after other changes may have followed.
   */
  readonly deliver?: Promise<void>;
}

export interface InstallationPlatform {
  /** The fake's answer for an identity route, or `undefined` for any other URL. */
  handle(url: string, init: RequestInit | undefined): Promise<Response> | undefined;
  readonly calls: IdentityCall[];
  /** The next request to this route (`METHOD /path`) gets `answer` instead. */
  answerNext(route: string, answer: CannedAnswer): void;
  /** Changes the settings as though the owner had, in another tab. */
  changeElsewhere(change: FakeIdentity): void;
  /** Whether the settings routes admit the caller. */
  owner: boolean;
  state(): {
    readonly name: string | null;
    readonly sidebar: FakeSidebar;
    readonly logoDigest: string | null;
    readonly logoType: string | null;
    readonly nameRevision: number;
    readonly logoRevision: number;
    readonly sidebarRevision: number;
    readonly timeZone: string | null;
    readonly timeZoneRevision: number;
  };
  /** The logo's root-relative address, as the server builds it, or `null`. */
  logoPath(): string | null;
}

function digestOf(count: number): string {
  return count.toString(16).padStart(64, "0");
}

export function createInstallationPlatform(initial: FakeIdentity = {}): InstallationPlatform {
  let digests = 0;
  let name: string | null = initial.name ?? null;
  let sidebar: FakeSidebar = initial.sidebar ?? "name";
  let logoDigest: string | null = initial.logo ? digestOf(++digests) : null;
  let logoType: string | null = initial.logo ? "image/png" : null;
  let nameRevision = 0;
  let logoRevision = initial.logo ? 1 : 0;
  let sidebarRevision = 0;
  let timeZone: string | null = initial.timeZone ?? null;
  let timeZoneRevision = 0;
  const calls: IdentityCall[] = [];
  const canned = new Map<string, CannedAnswer>();

  const logoView = () =>
    logoDigest === null
      ? null
      : { mediaType: logoType, url: `/api/v1/installation/logo/${logoDigest}` };
  const presentation = () => ({ logo: logoView(), name, sidebar });
  const settings = () => ({
    logo: logoView(),
    logoRevision,
    name,
    nameRevision,
    sidebar,
    sidebarRevision,
  });

  const platform: InstallationPlatform = {
    answerNext(route, answer) {
      canned.set(route, answer);
    },
    calls,
    changeElsewhere(change) {
      if (change.name !== undefined && change.name !== name) {
        name = change.name;
        nameRevision += 1;
      }
      if (change.sidebar !== undefined && change.sidebar !== sidebar) {
        sidebar = change.sidebar;
        sidebarRevision += 1;
      }
      if (change.timeZone !== undefined && change.timeZone !== timeZone) {
        timeZone = change.timeZone;
        timeZoneRevision += 1;
      }
      if (change.logo !== undefined) {
        logoDigest = change.logo ? digestOf(++digests) : null;
        logoType = change.logo ? "image/png" : null;
        logoRevision += 1;
      }
    },
    handle(url, init) {
      const parsed = new URL(url);
      if (!parsed.pathname.startsWith("/api/v1/installation/")) {
        return undefined;
      }
      if (parsed.pathname.startsWith("/api/v1/installation/mail")) {
        return undefined;
      }
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const raw = init?.body;
      const body = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
      calls.push({
        body,
        cache: init?.cache,
        contentType: headers.get("content-type"),
        method,
        path: parsed.pathname,
        search: parsed.search,
      });
      const route = `${method} ${parsed.pathname}`;
      const answer = canned.get(route);
      canned.delete(route);
      if (answer?.deliver !== undefined) {
        const made = respond(method, parsed, body, headers.get("content-type"));
        const delivery = answer.deliver;
        return (async () => {
          await delivery;
          return made;
        })();
      }
      return (async () => {
        if (answer?.hold !== undefined) {
          await answer.hold;
        }
        if (answer?.reject && !answer.afterChange) {
          throw new TypeError("network down");
        }
        // Held with no answer of its own: once released, the fake's own answer.
        const passThrough = answer?.hold !== undefined && answer.body === undefined;
        if (answer !== undefined && !answer.afterChange && !passThrough) {
          return Response.json(answer.body ?? {}, { status: answer.status });
        }
        const result = respond(method, parsed, body, headers.get("content-type"));
        if (answer?.afterChange && answer.reject) {
          throw new TypeError("network down");
        }
        if (answer?.afterChange) {
          return answer.body === undefined
            ? new Response("<html>Bad gateway</html>", { status: answer.status })
            : Response.json(answer.body, { status: answer.status });
        }
        return result;
      })();
    },
    logoPath: () => (logoDigest === null ? null : `/api/v1/installation/logo/${logoDigest}`),
    owner: true,
    state: () => ({
      logoDigest,
      logoRevision,
      logoType,
      name,
      nameRevision,
      sidebar,
      sidebarRevision,
      timeZone,
      timeZoneRevision,
    }),
  };

  function respond(method: string, url: URL, body: unknown, contentType: string | null): Response {
    if (method === "GET" && url.pathname === "/api/v1/installation/presentation") {
      return Response.json(presentation());
    }
    if (method === "GET" && url.pathname === "/api/v1/installation/time-zone") {
      return Response.json({ timeZone });
    }
    if (!platform.owner) {
      return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    const record = (typeof body === "object" && body !== null ? body : {}) as Record<
      string,
      unknown
    >;
    if (method === "GET" && url.pathname === "/api/v1/installation/settings") {
      return Response.json(settings());
    }
    if (url.pathname === "/api/v1/installation/settings/time-zone") {
      if (method === "PUT") {
        if (record.revision !== timeZoneRevision) {
          return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
        }
        const next = record.timeZone as string | null;
        if (next !== timeZone) {
          timeZone = next;
          timeZoneRevision += 1;
        }
      }
      return Response.json({ revision: timeZoneRevision, timeZone });
    }
    if (method === "PUT" && url.pathname === "/api/v1/installation/settings/name") {
      if (record.revision !== nameRevision) {
        return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
      }
      const next = record.name as string | null;
      if (next !== name) {
        name = next;
        nameRevision += 1;
      }
      return Response.json(settings());
    }
    if (method === "PUT" && url.pathname === "/api/v1/installation/settings/sidebar") {
      if (record.revision !== sidebarRevision) {
        return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
      }
      const next = record.sidebar as FakeSidebar;
      if (next !== sidebar) {
        sidebar = next;
        sidebarRevision += 1;
      }
      return Response.json(settings());
    }
    if (method === "PUT" && url.pathname === "/api/v1/installation/settings/logo") {
      if (url.searchParams.get("revision") !== String(logoRevision)) {
        return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
      }
      logoDigest = digestOf(++digests);
      logoType = contentType;
      logoRevision += 1;
      return Response.json(settings());
    }
    if (method === "DELETE" && url.pathname === "/api/v1/installation/settings/logo") {
      if (record.revision !== logoRevision) {
        return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
      }
      if (logoDigest !== null) {
        logoDigest = null;
        logoType = null;
        logoRevision += 1;
      }
      return Response.json(settings());
    }
    return Response.json({ code: "NOT_FOUND" }, { status: 404 });
  }

  return platform;
}
