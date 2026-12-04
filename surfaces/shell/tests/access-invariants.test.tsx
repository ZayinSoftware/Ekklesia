import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { type FoundAccounts, useFoundAccounts } from "../src/browser/access-shared.js";
import {
  button,
  choose,
  click,
  expectNoBrokenLinks,
  plain,
  settle,
  setupAccessDom,
  submit,
  type,
} from "./support/access-dom.js";
import {
  assignment,
  CORE_CATALOG,
  catalogEntry,
  createAccessServer,
  grant,
  permissionAccess,
  reviewItem,
  role,
  type WireAccess,
} from "./support/access-server.js";
import { act } from "./support/react-steps.js";

/**
 * The guarantees the access pages (task 19b, ADR 0097) must never lose, each proven at the request
 * level against a fake of the real API:
 *
 * - nothing is inspected unless the viewer asks (design §3.5, §8 P3);
 * - everywhere is never chosen, offered, or substituted for anyone but a deliberate, unscoped
 *   choice (design §3.9, §7.5);
 * - a protected scope's raw id never reaches another Account's page (design §8 P8);
 * - a looked-up address never leaves component memory (design §8 P1);
 * - every link leads somewhere that exists (design §2.5);
 * - a denial is described at most once per permission per visit, and never recursively (§3.16);
 * - no change is ever retried by itself (design §3.12).
 */

const dom = setupAccessDom();

const SAM = "u_sam";
const SAM_EMAIL = "sam.secret@example.org";
const MANAGER = {
  assignRoles: true,
  findAccount: true,
  inspect: true,
  manageGrants: true,
  roles: true,
} as const;
const CATALOG = [
  ...CORE_CATALOG,
  catalogEntry("example.notes.read", {
    accepted: ["example.board"],
    administrative: false,
    description: "Read board notes",
    module: { id: "example", name: "Boards" },
  }),
];
const DISPLAY_TEAM = role({
  description: "Looks after the screens.",
  name: "Display team",
  permissions: ["core.devices.manage"],
});
const BOARD_HELPERS = role({
  name: "Board helpers",
  permissions: ["example.notes.read"],
  scopeType: "example.board",
});

const accountPath = (tab?: string) =>
  `/settings/access/accounts/${SAM}${tab === undefined ? "" : `?tab=${tab}`}`;
const inspections = (server: ReturnType<typeof createAccessServer>) =>
  server.to(/^\/api\/v1\/accounts\/[^/]+\/access(\/explain)?$/u);

async function openTab(label: string): Promise<void> {
  const tab = [...dom.container().querySelectorAll('[role="tab"]')].find(
    (candidate) => candidate.textContent === label,
  );
  await click(tab ?? null);
}

async function openAssign(roleName: string): Promise<void> {
  await click(dom.required("assign-open"));
  await choose(dom.container(), dom.required("assign-role"), roleName);
}

describe("inspection is only ever a deliberate action", () => {
  it("is not run on opening the page, on opening its tab, from the address, or on a remount", async () => {
    const server = createAccessServer({ access: MANAGER, catalog: CATALOG, roles: [DISPLAY_TEAM] });
    await dom.render(accountPath("effective"), server, { strict: true });
    expect(dom.required("tab-effective")).toBeTruthy();
    expect(dom.required("inspect-show").textContent).toBe("Show what they can do");
    expect(dom.text()).toContain("is recorded in the security log");
    await openTab("Roles");
    await openTab("What they can do");
    await dom.rerender();
    await settle(20);
    expect(inspections(server)).toEqual([]);

    await click(dom.required("inspect-show"));
    expect(inspections(server).map((call) => call.path)).toEqual([
      `/api/v1/accounts/${SAM}/access`,
    ]);
  });

  it("is not run after finding an Account, after a change, by another panel's retry, or by Check something specific", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      inspected: {
        [SAM]: {
          deactivated: false,
          permissions: [
            permissionAccess("core.devices.manage", {
              description: "Manage displays",
              sources: [{ expiresAt: null, kind: "grant", scope: null }],
            }),
          ],
          userId: SAM,
        },
      },
      lookup: { [SAM_EMAIL]: { id: SAM, status: "active" } },
      roles: [DISPLAY_TEAM],
    });
    await dom.render("/settings/access", server);
    await type(dom.required("find-account-email"), SAM_EMAIL);
    await submit(dom.required("find-account"));
    await click(dom.required("find-account-open"));
    expect(dom.required("account-access")).toBeTruthy();
    // A change on another tab.
    await openTab("Roles");
    await openAssign("Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    expect(server.to("/api/v1/role-assignments", "POST")).toHaveLength(1);
    // The listing's own retry, after a failure.
    server.respond = (call) =>
      call.path === "/api/v1/grants" && call.method === "GET"
        ? Response.json({ code: "GRANTS_LIST_FAILED" }, { status: 503 })
        : undefined;
    await openTab("Direct access");
    server.respond = undefined;
    const retry = dom.query("listing-retry");
    if (retry) await click(retry);
    await openTab("What they can do");
    await settle(20);
    expect(inspections(server)).toEqual([]);

    await click(dom.required("inspect-show"));
    expect(inspections(server)).toHaveLength(1);
    // Opening Check something specific asks nothing; only its own Check does.
    await click(dom.required("inspect-check-open"));
    expect(dom.required("check-something-dialog")).toBeTruthy();
    expect(inspections(server)).toHaveLength(1);
    // A change after showing marks the listing stale, and asks nothing again.
    await openTab("Roles");
    await openAssign("Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    await openTab("What they can do");
    expect(dom.required("inspect-stale")).toBeTruthy();
    expect(inspections(server)).toHaveLength(1);
  });
});

describe("everywhere is only ever a deliberate choice", () => {
  const scoped = (everywhere: boolean, scopes: { scope: string; label: string }[] = []) =>
    createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      roles: [DISPLAY_TEAM, BOARD_HELPERS],
      scopeChoices: () => ({ everywhere, scopes }),
    });

  it("is offered to an unscoped manager, never preselected, and named on the button once chosen", async () => {
    const server = scoped(true);
    await dom.render(accountPath("roles"), server);
    await openAssign("Board helpers");
    const everywhere = dom.required("where-everywhere") as HTMLInputElement;
    expect(everywhere.checked).toBe(false);
    expect((dom.required("where-one") as HTMLInputElement).disabled).toBe(true);
    expect(dom.required("where-one-unavailable").textContent).toContain("can't be chosen");
    expect((dom.required("assign-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(dom.required("assign-submit").textContent).toBe("Assign role");

    await click(everywhere);
    expect(dom.required("assign-submit").textContent).toBe("Assign everywhere");
    expect(dom.required("everywhere-warning")).toBeTruthy();
    await click(dom.required("assign-submit"));
    const [posted] = server.to("/api/v1/role-assignments", "POST");
    expect(posted?.body).toEqual({ roleId: BOARD_HELPERS.id, userId: SAM });
  });

  it("starts again with nothing chosen when the role changes after everywhere was chosen", async () => {
    const server = scoped(true);
    await dom.render(accountPath("roles"), server);
    await openAssign("Board helpers");
    await click(dom.required("where-everywhere"));
    expect(dom.required("assign-submit").textContent).toBe("Assign everywhere");
    await choose(dom.container(), dom.required("assign-role"), "Display team");
    expect((dom.required("where-everywhere") as HTMLInputElement).checked).toBe(false);
    expect((dom.required("assign-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(dom.required("assign-submit").textContent).toBe("Assign role");
    expect(server.mutations()).toEqual([]);
  });

  it("is absent for a scoped manager, who chooses one of their areas", async () => {
    const server = scoped(false, [{ label: "Youth", scope: "example.board:youth" }]);
    await dom.render(accountPath("roles"), server);
    await openAssign("Board helpers");
    expect(dom.query("where-everywhere")).toBeNull();
    await click(dom.required("where-one"));
    await choose(dom.container(), dom.required("where-area"), "Youth");
    expect(dom.required("assign-submit").textContent).toBe("Assign role");
    await click(dom.required("assign-submit"));
    expect(server.to("/api/v1/role-assignments", "POST")[0]?.body).toEqual({
      roleId: BOARD_HELPERS.id,
      scope: "example.board:youth",
      userId: SAM,
    });
  });

  it("refuses an unscoped role to a scoped manager instead of offering everywhere", async () => {
    const server = scoped(false, [{ label: "Youth", scope: "example.board:youth" }]);
    await dom.render(accountPath("roles"), server);
    await openAssign("Display team");
    expect(dom.query("where-everywhere")).toBeNull();
    expect(dom.required("where-scoped-only")).toBeTruthy();
    expect((dom.required("assign-submit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers nothing at all, everywhere included, when coverage can't be worked out", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      roles: [BOARD_HELPERS],
      scopeChoices: () => Response.json({ code: "SCOPE_COVERAGE_UNAVAILABLE" }, { status: 503 }),
    });
    await dom.render(accountPath("roles"), server);
    await openAssign("Board helpers");
    expect(dom.required("where-coverage-unavailable")).toBeTruthy();
    expect(dom.query("where-everywhere")).toBeNull();
    expect(dom.query("where-one")).toBeNull();
    expect((dom.required("assign-submit") as HTMLButtonElement).disabled).toBe(true);
    const asked = server.to("/api/v1/scope-choices").length;
    await settle(30);
    expect(server.to("/api/v1/scope-choices")).toHaveLength(asked);
  });

  it("gives nothing until Where is chosen, and gives everywhere only when it was chosen", async () => {
    const server = scoped(true);
    await dom.render(accountPath("direct"), server);
    await click(dom.required("give-open"));
    await click(dom.required("permission-core.devices.manage"));
    const everywhere = dom.required("where-everywhere") as HTMLInputElement;
    expect(everywhere.checked).toBe(false);
    expect((dom.required("give-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(dom.required("give-submit").textContent).toBe("Give access");
    await submit(dom.required("give-access-dialog").querySelector("form"));
    expect(server.mutations()).toEqual([]);
    await click(everywhere);
    expect(dom.required("give-submit").textContent).toBe("Give everywhere");
    await click(dom.required("give-submit"));
    expect(server.to("/api/v1/grants", "POST")[0]?.body).toEqual({
      permission: "core.devices.manage",
      subjectUserId: SAM,
    });
  });

  it("asks the accepted scope types of a direct permission, and the grant's own management permission", async () => {
    const server = scoped(true);
    await dom.render(accountPath("direct"), server);
    await click(dom.required("give-open"));
    await click(dom.required("permission-example.notes.read"));
    const asked = server.to("/api/v1/scope-choices").at(-1);
    expect(asked?.search.get("management")).toBe("core.authorization.grants.manage");
    expect(asked?.search.get("type")).toBe("example.board");
    expect((dom.required("where-everywhere") as HTMLInputElement).checked).toBe(false);
    await click(dom.required("where-everywhere"));
    expect(dom.required("give-submit").textContent).toBe("Give everywhere");
  });
});

describe("a protected scope's raw id never reaches another Account's page", () => {
  const SENTINEL = "example.board:SENTINEL-7f3a";
  const OWN = "example.board:OWN-SENTINEL-91";
  const inspected: WireAccess = {
    deactivated: false,
    permissions: [
      permissionAccess("example.notes.read", {
        description: "Read board notes",
        nearMisses: [
          { expiresAt: null, kind: "grant", scope: { hidden: true }, why: "other-scope" },
        ],
        sources: [
          {
            expiresAt: null,
            kind: "role",
            roleId: BOARD_HELPERS.id,
            roleName: "Board helpers",
            scope: { label: "Youth" },
          },
        ],
      }),
    ],
    userId: SAM,
  };

  it("shows labels or nothing, in every tab, dialog, and detail", async () => {
    const server = createAccessServer({
      access: MANAGER,
      assignments: {
        [SAM]: [assignment(SAM, BOARD_HELPERS.id, { scope: SENTINEL, scopeLabel: "Youth" })],
      },
      catalog: CATALOG,
      grants: { [SAM]: [grant(SAM, "example.notes.read", { scope: SENTINEL })] },
      inspected: { [SAM]: inspected },
      roles: [BOARD_HELPERS],
    });
    await dom.render(accountPath("roles"), server);
    expect(dom.text()).toContain("Youth");
    const leaks = () => expect(dom.container().innerHTML).not.toContain("SENTINEL-7f3a");
    leaks();
    await click(dom.required("assignment-change-end"));
    leaks();
    await click(dom.query("change-end-dialog")?.querySelector("button") ?? null);
    await openTab("Direct access");
    leaks();
    await openTab("What they can do");
    await click(dom.required("inspect-show"));
    await click(dom.required("access-filter-all"));
    for (const details of dom.container().querySelectorAll("details")) details.open = true;
    expect(dom.text()).toContain("Youth");
    leaks();
  });

  it("shows the Account its own scope id only under Technical details", async () => {
    const server = createAccessServer({
      ownAccess: {
        deactivated: false,
        permissions: [
          permissionAccess("example.notes.read", {
            description: "Read board notes",
            sources: [{ expiresAt: null, kind: "grant", scope: { id: OWN } }],
          }),
        ],
        userId: "u_viewer",
      },
    });
    await dom.render("/account/access", server);
    expect(dom.required("your-access")).toBeTruthy();
    const outside = dom.container().cloneNode(true) as HTMLElement;
    for (const details of outside.querySelectorAll("details")) details.remove();
    expect(outside.textContent).not.toContain("OWN-SENTINEL-91");
    // No label, so it is not offered as a "Where" either.
    expect(dom.container().querySelector('[data-testid="can-i-where"]')?.textContent).not.toContain(
      "OWN-SENTINEL",
    );
  });
});

describe("a looked-up address stays in memory", () => {
  it("is never in a URL, the history, the title, or storage, and is forgotten on leaving Roles & Access", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      lookup: { [SAM_EMAIL]: { id: SAM, status: "deactivated" } },
      roles: [DISPLAY_TEAM],
    });
    const { history, titles } = await dom.render("/settings/access", server);
    await type(dom.required("find-account-email"), SAM_EMAIL);
    // Nothing is asked while typing.
    expect(server.to("/api/v1/accounts/lookup")).toEqual([]);
    await submit(dom.required("find-account"));
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
    expect(dom.required("find-account-deactivated")).toBeTruthy();
    await click(dom.required("find-account-open"));
    // Named as typed, since this viewer may not read names.
    expect(dom.required("account-access-name").textContent).toBe(SAM_EMAIL);
    expect(dom.required("account-deactivated")).toBeTruthy();

    const everywhere = [
      ...server.calls.map((call) => call.url),
      ...history.entries,
      ...titles,
      JSON.stringify({ ...localStorage }),
      JSON.stringify({ ...sessionStorage }),
    ];
    for (const value of everywhere) {
      expect(value).not.toContain("@");
      expect(value.toLowerCase()).not.toContain("%40");
      expect(value).not.toContain("sam.secret");
    }
    // The only request that carries it is the lookup, in its body.
    expect(
      server.calls.filter((call) => JSON.stringify(call.body ?? "").includes(SAM_EMAIL)),
    ).toEqual(server.to("/api/v1/accounts/lookup"));

    // Leaving Roles & Access forgets it: back on the page, the Account is named neutrally.
    history.push("/settings");
    await settle();
    history.push(accountPath());
    await settle();
    expect(dom.required("account-access-name").textContent).toBe("An Account · u_sam");
  });

  it("is not restored by a reload", async () => {
    const server = createAccessServer({ access: MANAGER, catalog: CATALOG });
    await dom.render(accountPath(), server);
    expect(dom.required("account-access-name").textContent).toBe("An Account · u_sam");
    expect(dom.text()).not.toContain(SAM_EMAIL);
  });

  it("names the Account by its name when the viewer may read names", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      lookup: { [SAM_EMAIL]: { displayName: "Sam Rivers", id: SAM, status: "active" } },
      names: { [SAM]: "Sam Rivers" },
    });
    await dom.render("/settings/access", server);
    await type(dom.required("find-account-email"), SAM_EMAIL);
    await submit(dom.required("find-account"));
    expect(dom.required("find-account-name").textContent).toBe("Sam Rivers");
    await click(dom.required("find-account-open"));
    expect(dom.required("account-access-name").textContent).toBe("Sam Rivers");
    expect(dom.text()).not.toContain(SAM_EMAIL);
  });
});

describe("the found-Account memory belongs to one viewer", () => {
  it("is empty in the very render that sees another viewer, or the viewer leaving Roles & Access", async () => {
    const seen: (string | undefined)[] = [];
    let memory: FoundAccounts | undefined;
    function Probe(props: { readonly viewer: string; readonly inside: boolean }) {
      memory = useFoundAccounts(props.inside, props.viewer);
      seen.push(memory.get(SAM)?.typed);
      return null;
    }
    const host = document.createElement("div");
    dom.container().append(host);
    const root = createRoot(host);
    await act(async () => root.render(<Probe inside viewer="u_ada" />));
    memory?.remember(SAM, { status: "active", typed: SAM_EMAIL });
    await act(async () => root.render(<Probe inside viewer="u_ada" />));
    expect(seen.at(-1)).toBe(SAM_EMAIL);
    seen.length = 0;
    await act(async () => root.render(<Probe inside viewer="u_bea" />));
    expect(seen).not.toContain(SAM_EMAIL);
    memory?.remember(SAM, { status: "active", typed: SAM_EMAIL });
    seen.length = 0;
    await act(async () => root.render(<Probe inside={false} viewer="u_bea" />));
    expect(seen).not.toContain(SAM_EMAIL);
    seen.length = 0;
    await act(async () => root.render(<Probe inside viewer="u_bea" />));
    expect(seen).not.toContain(SAM_EMAIL);
    await act(async () => root.unmount());
  });
});

describe("every link leads somewhere that exists", () => {
  it("links only to pages that exist, the review included, however much the viewer may do, and names no product", async () => {
    const server = createAccessServer({
      access: { ...MANAGER, editRoles: true, review: true },
      reviews: [
        reviewItem("example.boards.dormant", { kind: "dormant" }),
        reviewItem("example.boards.archive", { kind: "returned" }),
      ],
      assignments: { [SAM]: [assignment(SAM, DISPLAY_TEAM.id)] },
      catalog: [
        ...CATALOG,
        catalogEntry("example.boards.archive", { awaitingReview: true, state: "pending_review" }),
        catalogEntry("example.boards.dormant", { state: "dormant" }),
      ],
      grants: { [SAM]: [grant(SAM, "core.devices.manage")] },
      inspected: {
        [SAM]: {
          deactivated: false,
          permissions: [
            permissionAccess("example.boards.dormant", { allowed: false, outcome: "dormant" }),
            permissionAccess("example.boards.archive", {
              allowed: false,
              outcome: "pending-review",
            }),
            permissionAccess("core.devices.manage", {
              nearMisses: [
                {
                  expiresAt: null,
                  kind: "role",
                  roleId: DISPLAY_TEAM.id,
                  roleName: "Display team",
                  scope: null,
                  why: "permission-suspended",
                },
              ],
            }),
          ],
          userId: SAM,
        },
      },
      roles: [DISPLAY_TEAM, { ...BOARD_HELPERS, archivedAt: "2026-11-01T00:00:00.000Z" }],
    });
    const { history } = await dom.render("/settings", server);
    const visit = async (path: string) => {
      history.push(path);
      await settle();
      expectNoBrokenLinks(dom.container());
      // The pages name no product; the shell's own frame still does (known Stage 1 debt).
      expect(dom.container().querySelector("main")?.textContent).not.toMatch(/ekklesia/iu);
    };
    expectNoBrokenLinks(dom.container());
    for (const path of [
      "/settings/access",
      "/settings/access/roles",
      "/settings/access/roles?archived=1",
      `/settings/access/roles/${DISPLAY_TEAM.id}`,
      `/settings/access/roles/${BOARD_HELPERS.id}`,
      "/settings/access/roles/new",
      "/settings/access/review",
      "/settings/access/review/example.boards.dormant",
      "/settings/access/review/example.boards.archive",
      "/settings/access/review/example.notes.read",
      accountPath("roles"),
      accountPath("direct"),
      accountPath("effective"),
      "/account",
      "/account/access",
    ]) {
      await visit(path);
    }
    history.push(accountPath("effective"));
    await settle();
    await click(dom.required("inspect-show"));
    await click(dom.required("access-filter-all"));
    expectNoBrokenLinks(dom.container());
    // The Settings response doesn't list Accounts for this viewer, so nothing links to it (task
    // 19c). The permission review shipped with task 19d: an inspection's switched-off and waiting
    // permissions link to their own reviews, and one that would apply again links to the list.
    expect(dom.container().querySelector('a[href^="/settings/accounts"]')).toBeNull();
    const reviewLinks = [...dom.container().querySelectorAll('a[href*="review"]')].map((link) =>
      link.getAttribute("href"),
    );
    expect(reviewLinks).toEqual(
      expect.arrayContaining([
        "/settings/access/review/example.boards.dormant",
        "/settings/access/review/example.boards.archive",
        "/settings/access/review",
      ]),
    );
  });

  it("opens the review for a reviewer, calmly denies it to anyone else, and finds no page beneath it", async () => {
    // Without `access.review`, the review's pages are the calm denial, and nothing is asked for.
    const manager = createAccessServer({ access: MANAGER });
    const managed = await dom.render("/settings/access/review", manager);
    expect(dom.query("settings-no-access")).not.toBeNull();
    expect(dom.query("permission-review")).toBeNull();
    managed.history.push("/settings/access/review/example.notes.read");
    await settle();
    expect(dom.query("settings-no-access")).not.toBeNull();
    expect(dom.query("review-item")).toBeNull();
    expect(manager.to(/^\/api\/v1\/permission-reviews/u)).toEqual([]);

    const server = createAccessServer({ access: { ...MANAGER, review: true } });
    const { history } = await dom.render("/settings/access/review", server);
    expect(dom.query("roles-access")).toBeNull();
    expect(dom.query("host-not-found")).toBeNull();
    expect(dom.query("review-empty")).not.toBeNull();
    history.push("/settings/access/review/example.notes.read");
    await settle();
    // A permission nothing waits for is the item page's own state, not a missing page.
    expect(dom.query("review-item-not-found")).not.toBeNull();
    for (const path of [
      "/settings/access/x",
      "/settings/access/review/example.notes.read/extra",
      "/settings/access/review/Example.Notes",
    ]) {
      history.push(path);
      await settle();
      expect(dom.query("host-not-found"), path).not.toBeNull();
      expect(dom.query("roles-access")).toBeNull();
      expect(dom.query("account-access")).toBeNull();
      expect(dom.query("review-item")).toBeNull();
    }
    // Accounts shipped with task 19c; the Settings response doesn't list it for this viewer.
    for (const path of ["/settings/accounts", `/settings/accounts/${SAM}`]) {
      history.push(path);
      await settle();
      expect(dom.query("settings-no-access"), path).not.toBeNull();
      expect(dom.query("accounts-page")).toBeNull();
      expect(dom.query("account-details")).toBeNull();
    }
    expect(server.to(/^\/api\/v1\/accounts\/(directory|u_sam)$/u)).toEqual([]);
  });
});

describe("a named denial is described once per visit", () => {
  it("asks the viewer's own explanation once, however often the denial is shown", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      respond: (call) =>
        call.path === "/api/v1/role-assignments" && call.method === "POST"
          ? Response.json(
              { code: "AUTHORIZATION_DENIED", permission: "core.authorization.roles.assign" },
              { status: 403 },
            )
          : undefined,
      roles: [DISPLAY_TEAM],
    });
    await dom.render(accountPath("roles"), server);
    const explained = () => server.to("/api/v1/account/access/explain");
    await openAssign("Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    expect(plain(dom.required("assign-failure").textContent)).toBe(
      "You don't have permission to assign roles. Ask someone who manages access.",
    );
    expect(dom.required("access-failure-your-access").getAttribute("href")).toBe("/account/access");
    await click(dom.required("assign-submit"));
    await click(dom.query("assign-role-dialog")?.querySelector("button") ?? null);
    await openAssign("Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    expect(server.to("/api/v1/role-assignments", "POST")).toHaveLength(3);
    expect(explained()).toHaveLength(1);
    expect(explained()[0]?.search.get("permission")).toBe("core.authorization.roles.assign");
  });

  it("falls back to the generic copy when the explanation fails, and never asks again", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      respond: (call) => {
        if (call.path === "/api/v1/account/access/explain") {
          return Response.json(
            { code: "AUTHORIZATION_DENIED", permission: "core.authorization.access.inspect" },
            { status: 403 },
          );
        }
        if (call.path === "/api/v1/role-assignments" && call.method === "POST") {
          return Response.json(
            { code: "AUTHORIZATION_DENIED", permission: "core.authorization.roles.assign" },
            { status: 403 },
          );
        }
        return undefined;
      },
      roles: [DISPLAY_TEAM],
    });
    await dom.render(accountPath("roles"), server);
    await openAssign("Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    await click(dom.required("assign-submit"));
    await settle(20);
    expect(dom.required("assign-failure").textContent).toBe(
      "You don't have permission to do this.",
    );
    expect(dom.query("access-failure-your-access")).toBeNull();
    expect(server.to("/api/v1/account/access/explain")).toHaveLength(1);
  });
});

describe("no change is ever retried by itself", () => {
  it("sends a failed change once, and only the viewer sends it again", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      respond: (call) =>
        call.method === "POST" && call.path === "/api/v1/role-assignments"
          ? Response.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, { status: 503 })
          : undefined,
      roles: [DISPLAY_TEAM],
    });
    await dom.render(accountPath("roles"), server);
    await openAssign("Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    await settle(40);
    expect(server.mutations()).toHaveLength(1);
    expect(dom.required("assign-failure")).toBeTruthy();
  });

  it("answers a gone row by reloading the list, without sending the change again", async () => {
    const sams = assignment(SAM, DISPLAY_TEAM.id);
    const server = createAccessServer({
      access: MANAGER,
      assignments: { [SAM]: [sams] },
      catalog: CATALOG,
      respond: (call) =>
        call.method === "POST" && call.path.endsWith("/revoke")
          ? Response.json({ code: "ROLE_ASSIGNMENT_NOT_FOUND" }, { status: 404 })
          : undefined,
      roles: [DISPLAY_TEAM],
    });
    await dom.render(accountPath("roles"), server);
    const listed = server.to("/api/v1/role-assignments", "GET").length;
    await click(dom.required("assignment-menu"));
    await click(dom.required("assignment-remove"));
    await click(button(dom.required("remove-access-dialog"), "Remove role"));
    await settle(20);
    expect(server.mutations()).toHaveLength(1);
    expect(server.to("/api/v1/role-assignments", "GET").length).toBeGreaterThan(listed);
    expect(dom.required("gone-or-outside").textContent).toContain("The list has been reloaded.");
  });
});

describe("permissions are added to a role one at a time", () => {
  it("sends each addition after the last has answered, and reports a partial success exactly", async () => {
    const helpers = role({ name: "Helpers" });
    const server = createAccessServer({
      access: { ...MANAGER, editRoles: true },
      catalog: CATALOG,
      roles: [helpers],
    });
    await dom.render(`/settings/access/roles/${helpers.id}`, server);
    await click(dom.required("role-add"));
    await click(dom.required("permission-core.devices.manage"));
    await click(dom.required("permission-core.authorization.access.inspect"));
    const first = server.hold(`/api/v1/roles/${helpers.id}/permissions`, "POST");
    server.respond = (call) =>
      call.method === "POST" && call.body !== undefined
        ? (call.body as { permission?: string }).permission === "core.authorization.access.inspect"
          ? Response.json(
              {
                code: "AUTHORIZATION_DELEGATION_REFUSED",
                permission: "core.authorization.access.inspect",
                reason: "permission-not-held",
              },
              { status: 403 },
            )
          : undefined
        : undefined;
    await click(dom.required("role-add-submit"));
    expect(server.to(`/api/v1/roles/${helpers.id}/permissions`, "POST")).toHaveLength(1);
    first.release();
    await settle(20);
    const posts = server.to(`/api/v1/roles/${helpers.id}/permissions`, "POST");
    expect(posts.map((call) => call.body)).toEqual([
      { permission: "core.devices.manage" },
      { permission: "core.authorization.access.inspect" },
    ]);
    expect(dom.required("role-add-partial").textContent).toBe("Added 1 of 2.");
    expect(dom.required("role-add-refused").textContent).toContain("See what an Account can do");
  });
});
