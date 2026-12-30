/**
 * A stateful stand-in for the church identity routes (ADR 0102 §9; slice S4b's
 * `apps/api/src/installation-routes.ts` and `installation-settings-routes.ts`), for shell tests that
 * drive the real `HostApp`: the public presentation, and the owner's settings with one revision per
 * field, each of the two logos (ADR 0133) a field of its own.
 *
 * It reproduces only the rules the shell depends on — a stale revision is `409 INSTALLATION_CHANGED`
 * and changes nothing, a change to one field leaves the others' revisions alone, the logo's address
 * is its content digest, and anyone but the owner is refused — and nothing else. The real rules are
 * proven against the real API and PostgreSQL (`apps/api/tests/installation-http.integration.ts`).
 */

export type FakeSidebar = "name" | "compact-logo" | "logo" | "both" | "hidden";

export interface FakeIdentity {
  readonly name?: string | null;
  /** The full logo. */
  readonly logo?: boolean;
  /** The compact logo (ADR 0133). */
  readonly compactLogo?: boolean;
  readonly sidebar?: FakeSidebar;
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
    readonly compactLogoDigest: string | null;
    readonly compactLogoType: string | null;
    readonly nameRevision: number;
    readonly logoRevision: number;
    readonly compactLogoRevision: number;
    readonly sidebarRevision: number;
  };
  /** The full logo's root-relative address, as the server builds it, or `null`. */
  logoPath(): string | null;
  /** The compact logo's root-relative address, or `null`. */
  compactLogoPath(): string | null;
}

/** One logo's state: its content digest, its type and its own revision. */
interface FakeLogo {
  digest: string | null;
  type: string | null;
  revision: number;
}

function digestOf(count: number): string {
  return count.toString(16).padStart(64, "0");
}

export function createInstallationPlatform(initial: FakeIdentity = {}): InstallationPlatform {
  let digests = 0;
  let name: string | null = initial.name ?? null;
  let sidebar: FakeSidebar = initial.sidebar ?? "name";
  const logoAt = (present: boolean | undefined): FakeLogo => ({
    digest: present ? digestOf(++digests) : null,
    revision: present ? 1 : 0,
    type: present ? "image/png" : null,
  });
  const logos: Record<"logo" | "compactLogo", FakeLogo> = {
    compactLogo: logoAt(initial.compactLogo),
    logo: logoAt(initial.logo),
  };
  let nameRevision = 0;
  let sidebarRevision = 0;
  const calls: IdentityCall[] = [];
  const canned = new Map<string, CannedAnswer>();

  const pathOf = (logo: FakeLogo) =>
    logo.digest === null ? null : `/api/v1/installation/logo/${logo.digest}`;
  const logoView = (logo: FakeLogo) =>
    logo.digest === null ? null : { mediaType: logo.type, url: pathOf(logo) };
  const presentation = () => ({
    compactLogo: logoView(logos.compactLogo),
    logo: logoView(logos.logo),
    name,
    sidebar,
  });
  const settings = () => ({
    compactLogo: logoView(logos.compactLogo),
    compactLogoRevision: logos.compactLogo.revision,
    logo: logoView(logos.logo),
    logoRevision: logos.logo.revision,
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
      for (const slot of ["logo", "compactLogo"] as const) {
        const next = change[slot];
        if (next !== undefined) {
          logos[slot] = {
            digest: next ? digestOf(++digests) : null,
            revision: logos[slot].revision + 1,
            type: next ? "image/png" : null,
          };
        }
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
    compactLogoPath: () => pathOf(logos.compactLogo),
    logoPath: () => pathOf(logos.logo),
    owner: true,
    state: () => ({
      compactLogoDigest: logos.compactLogo.digest,
      compactLogoRevision: logos.compactLogo.revision,
      compactLogoType: logos.compactLogo.type,
      logoDigest: logos.logo.digest,
      logoRevision: logos.logo.revision,
      logoType: logos.logo.type,
      name,
      nameRevision,
      sidebar,
      sidebarRevision,
    }),
  };

  function respond(method: string, url: URL, body: unknown, contentType: string | null): Response {
    if (method === "GET" && url.pathname === "/api/v1/installation/presentation") {
      return Response.json(presentation());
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
    for (const [slot, path] of [
      ["logo", "/api/v1/installation/settings/logo"],
      ["compactLogo", "/api/v1/installation/settings/compact-logo"],
    ] as const) {
      if (url.pathname !== path) {
        continue;
      }
      const logo = logos[slot];
      if (method === "PUT") {
        if (url.searchParams.get("revision") !== String(logo.revision)) {
          return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
        }
        logos[slot] = {
          digest: digestOf(++digests),
          revision: logo.revision + 1,
          type: contentType,
        };
        return Response.json(settings());
      }
      if (method === "DELETE") {
        if (record.revision !== logo.revision) {
          return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
        }
        if (logo.digest !== null) {
          logos[slot] = { digest: null, revision: logo.revision + 1, type: null };
        }
        return Response.json(settings());
      }
    }
    return Response.json({ code: "NOT_FOUND" }, { status: 404 });
  }

  return platform;
}
