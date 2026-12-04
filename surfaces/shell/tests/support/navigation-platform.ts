import { vi } from "vitest";

/**
 * A stateful stand-in for the platform's navigation API (ADR 0067), for shell tests that drive the
 * real `HostApp`: the everyday navigation, the editor's arrangement, and every change to it, all
 * over one shared state — so a test can arrange something in Settings → Navigation and then see the
 * sidebar the server would send next.
 *
 * It reproduces only the rules the shell depends on — empty groups and modules that are not running
 * are left out of the everyday navigation, a name that would look the same is refused, and an
 * arrangement must name exactly the groups that exist — and nothing else. The real rules are proven
 * against the real API and PostgreSQL.
 */

export interface FakeModule {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  /** What the module calls its landing view; the server resolves its own name when omitted. */
  readonly landingLabel?: string;
  /** The Lucide name beside the landing entry; omitted, the entry is text only (ADR 0069). */
  readonly landingIcon?: string;
  readonly pages?: readonly {
    readonly id: string;
    readonly label: string;
    readonly icon?: string;
    readonly path: string;
  }[];
  readonly state?: "running" | "disabled" | "blocked";
  /** Declares configuration: the module has a Settings page this person may open (ADR 0061). */
  readonly settings?: boolean;
}

export interface FakeGroup {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly modules?: readonly string[];
}

export interface NavigationPlatformOptions {
  readonly modules: readonly FakeModule[];
  readonly groups?: readonly FakeGroup[];
  /** The Settings sections this person may see. Without `navigation`, the editor is refused. */
  readonly sections?: readonly string[];
}

export interface RecordedCall {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export interface NavigationPlatform {
  readonly fetch: typeof fetch;
  readonly calls: RecordedCall[];
  /** Makes the next arrangement save fail: with a server error, or as stale. */
  failNextSave(kind: "error" | "stale"): void;
  /** Adds a group as though another administrator had, elsewhere. */
  addGroupElsewhere(group: FakeGroup): void;
  writes(): RecordedCall[];
}

function descriptor(module: FakeModule) {
  return {
    module: {
      api: { baseUrl: `/api/v1/modules/${module.id}` },
      contributions: [],
      display: null,
      id: module.id,
      permissions: [],
      realtime: { baseUrl: `/api/v1/module-realtime/${module.id}` },
      ui: { url: `/api/v1/module-ui/${module.id}/0.1.0` },
      version: "0.1.0",
    },
    name: module.name,
    navigation: {
      icon: module.icon ?? null,
      landingIcon: module.landingIcon ?? null,
      landingLabel: module.landingLabel ?? module.name,
      pages: (module.pages ?? []).map((page) => ({ ...page, icon: page.icon ?? null })),
    },
  };
}

function key(label: string): string {
  return label.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();
}

export function navigationPlatform(options: NavigationPlatformOptions): NavigationPlatform {
  const modules = new Map(options.modules.map((module) => [module.id, module] as const));
  let groups: { id: string; label: string; icon: string | null; modules: string[] }[] = (
    options.groups ?? []
  ).map((group) => ({
    icon: group.icon ?? null,
    id: group.id,
    label: group.label,
    modules: [...(group.modules ?? [])],
  }));
  const placed = new Set(groups.flatMap((group) => group.modules));
  let ungrouped = options.modules.map((module) => module.id).filter((id) => !placed.has(id));
  const sections = options.sections ?? ["displays", "navigation", "discover"];
  const calls: RecordedCall[] = [];
  let failure: "error" | "stale" | undefined;
  let created = 0;

  const layoutModule = (id: string) => {
    const module = modules.get(id);
    return module === undefined
      ? undefined
      : {
          icon: module.icon ?? null,
          id,
          name: module.name,
          pages: (module.pages ?? []).map((page) => page.label),
          state: module.state ?? "running",
        };
  };
  const layout = () => ({
    groups: groups.map((group) => ({
      icon: group.icon,
      id: group.id,
      label: group.label,
      modules: group.modules.map(layoutModule).filter((module) => module !== undefined),
    })),
    ungrouped: ungrouped.map(layoutModule).filter((module) => module !== undefined),
  });
  const running = (id: string) => {
    const module = modules.get(id);
    return module !== undefined && (module.state ?? "running") === "running";
  };
  const navigation = () => ({
    groups: groups
      .map((group, order) => ({
        icon: group.icon,
        id: group.id,
        label: group.label,
        modules: group.modules
          .filter(running)
          .map((id) => descriptor(modules.get(id) as FakeModule)),
        order,
      }))
      .filter((group) => group.modules.length > 0),
    ungrouped: ungrouped.filter(running).map((id) => descriptor(modules.get(id) as FakeModule)),
  });
  const taken = (label: string, except?: string) =>
    groups.some((group) => group.id !== except && key(group.label) === key(label));

  const implementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ body, method, path: url.pathname });
    const path = url.pathname;
    if (path === "/api/v1/principal") {
      return Response.json({ kind: "authenticated", userId: "user-1" });
    }
    if (path === "/api/v1/dashboard/settings") {
      return Response.json({
        modules: options.modules
          .filter((module) => module.settings === true)
          .map((module) => ({
            available: (module.state ?? "running") === "running",
            id: module.id,
            name: module.name,
          })),
        sections,
      });
    }
    if (path === "/api/v1/dashboard/navigation") {
      return Response.json(navigation());
    }
    const mayOrganize = sections.includes("navigation");
    if (path.startsWith("/api/v1/dashboard/navigation/") && !mayOrganize) {
      return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    if (path === "/api/v1/dashboard/navigation/layout" && method === "GET") {
      return Response.json(layout());
    }
    if (path === "/api/v1/dashboard/navigation/layout" && method === "PUT") {
      const next = body as { groups: { id: string; modules: string[] }[]; ungrouped: string[] };
      if (failure !== undefined) {
        const kind = failure;
        failure = undefined;
        return kind === "stale"
          ? Response.json({ code: "DASHBOARD_LAYOUT_STALE" }, { status: 409 })
          : Response.json({ code: "DASHBOARD_WRITE_FAILED" }, { status: 503 });
      }
      const ids = new Set(next.groups.map((group) => group.id));
      if (ids.size !== groups.length || groups.some((group) => !ids.has(group.id))) {
        return Response.json({ code: "DASHBOARD_LAYOUT_STALE" }, { status: 409 });
      }
      const byId = new Map(groups.map((group) => [group.id, group] as const));
      groups = next.groups.map((group) => ({
        ...(byId.get(group.id) as (typeof groups)[number]),
        modules: [...group.modules],
      }));
      ungrouped = [...next.ungrouped];
      return Response.json(layout());
    }
    if (path === "/api/v1/dashboard/navigation/groups" && method === "POST") {
      const { label, icon } = body as { label: string; icon: string | null };
      if (taken(label)) {
        return Response.json({ code: "DASHBOARD_GROUP_LABEL_TAKEN" }, { status: 409 });
      }
      created += 1;
      const group = { icon, id: `group-new-${created}`, label: label.trim(), modules: [] };
      groups.push(group);
      return Response.json(
        { icon, id: group.id, label: group.label, order: groups.length - 1 },
        {
          status: 201,
        },
      );
    }
    const match = /^\/api\/v1\/dashboard\/navigation\/groups\/([a-z0-9-]+)$/u.exec(path);
    if (match?.[1] !== undefined) {
      const group = groups.find((candidate) => candidate.id === match[1]);
      if (!group) {
        return Response.json({ code: "DASHBOARD_GROUP_NOT_FOUND" }, { status: 404 });
      }
      if (method === "PATCH") {
        const change = body as { label?: string; icon?: string | null };
        if (change.label !== undefined && taken(change.label, group.id)) {
          return Response.json({ code: "DASHBOARD_GROUP_LABEL_TAKEN" }, { status: 409 });
        }
        if (change.label !== undefined) {
          group.label = change.label.trim();
        }
        if (change.icon !== undefined) {
          group.icon = change.icon;
        }
        return Response.json({
          icon: group.icon,
          id: group.id,
          label: group.label,
          order: groups.indexOf(group),
        });
      }
      if (method === "DELETE") {
        groups = groups.filter((candidate) => candidate !== group);
        ungrouped = [...ungrouped, ...group.modules];
        return new Response(null, { status: 204 });
      }
    }
    return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
  }) as unknown as typeof fetch;

  return {
    addGroupElsewhere(group) {
      groups.push({
        icon: group.icon ?? null,
        id: group.id,
        label: group.label,
        modules: [...(group.modules ?? [])],
      });
    },
    calls,
    failNextSave(kind) {
      failure = kind;
    },
    fetch: implementation,
    writes: () => calls.filter((call) => call.method !== "GET"),
  };
}

/** The installation the tests use: Signage with its own pages, three grouped areas, and one module
 * on its own — enough for three levels of hierarchy and a drawer that has to scroll. */
export const CHURCH_MODULES: readonly FakeModule[] = [
  {
    icon: "monitor-play",
    id: "signage",
    name: "Signage",
    pages: [
      { id: "channels", label: "Channels", path: "channels" },
      { id: "timelines", label: "Timelines", path: "timelines" },
      { id: "playback", label: "Playback", path: "playback" },
    ],
  },
  { icon: "megaphone", id: "announcements", name: "Announcements" },
  { icon: "book-open", id: "bible", name: "Bible" },
  { icon: "trophy", id: "games", name: "Games" },
  { icon: "users", id: "people", name: "People" },
  { icon: "calendar-days", id: "scheduling", name: "Scheduling" },
  { icon: "user-check", id: "check-in", name: "Check-In" },
  { icon: "images", id: "media", name: "Media" },
];

export const CHURCH_GROUPS: readonly FakeGroup[] = [
  {
    icon: "presentation",
    id: "presentation",
    label: "Presentation",
    modules: ["signage", "announcements", "bible", "games"],
  },
  {
    id: "people-ministry",
    label: "People & Ministry",
    modules: ["people", "scheduling", "check-in"],
  },
];
