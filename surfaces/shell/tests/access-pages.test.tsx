import { describe, expect, it } from "vitest";
import {
  button,
  choose,
  click,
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
  permissionAccess,
  role,
  VIEWER,
} from "./support/access-server.js";

/**
 * The access pages' states, one by one (task 19b, ADR 0097 design §3.4–3.13): what each flag of the
 * Settings response opens, every Find an Account answer, coverage that can't be worked out, typed
 * confirmations, ends in the viewer's time zone, scope types from the catalog, and Your access.
 */

const dom = setupAccessDom();

const SAM = "u_sam";
const SAM_EMAIL = "sam@example.org";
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
  catalogEntry("example.rota.edit", {
    accepted: ["example.board", "example.site"],
    administrative: false,
    description: "Edit the rota",
    module: { id: "example", name: "Boards" },
  }),
];
const DISPLAY_TEAM = role({ name: "Display team", permissions: ["core.devices.manage"] });
const ADMINS = role({
  name: "Access administrators",
  permissions: ["core.authorization.roles.manage"],
});
const accountPath = (tab?: string) =>
  `/settings/access/accounts/${SAM}${tab === undefined ? "" : `?tab=${tab}`}`;
const NOT_AVAILABLE = "These settings aren't available";

async function find(email: string): Promise<void> {
  await type(dom.required("find-account-email"), email);
  await submit(dom.required("find-account"));
}

describe("Find an Account", () => {
  const lookupAnswering = (answer: Response | (() => Response)) =>
    createAccessServer({
      access: MANAGER,
      respond: (call) =>
        call.path === "/api/v1/accounts/lookup"
          ? typeof answer === "function"
            ? answer()
            : answer.clone()
          : undefined,
    });

  it("starts empty, asks nothing until Find, and offers no suggestions", async () => {
    const server = createAccessServer({ access: MANAGER });
    await dom.render("/settings/access", server);
    const input = dom.required("find-account-email") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("list")).toBeNull();
    expect((dom.required("find-account-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(dom.text()).toContain("Each search is recorded in the security log");
    await type(input, "sam@");
    await type(input, SAM_EMAIL);
    expect(server.to("/api/v1/accounts/lookup")).toEqual([]);
  });

  it("shows finding, then no match, with the address in the page only", async () => {
    const server = createAccessServer({ access: MANAGER });
    const held = server.hold("/api/v1/accounts/lookup");
    await dom.render("/settings/access", server);
    await find("nobody@example.org");
    expect(dom.required("find-account-result").textContent).toBe("Finding…");
    held.release();
    await settle();
    expect(plain(dom.required("find-account-not-found").textContent)).toContain(
      "No Account uses nobody@example.org.",
    );
    expect(server.to("/api/v1/accounts/lookup")[0]?.body).toEqual({ email: "nobody@example.org" });
  });

  it("says when the search is limited, with the time only when the browser can read it, and never searches by itself", async () => {
    const timed = lookupAnswering(
      new Response(JSON.stringify({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" }), {
        headers: { "content-type": "application/json", "retry-after": "120" },
        status: 429,
      }),
    );
    await dom.render("/settings/access", timed);
    await find(SAM_EMAIL);
    expect(dom.required("find-account-limited").textContent).toContain(
      "You can search again in 2 minutes.",
    );
    expect((dom.required("find-account-submit") as HTMLButtonElement).disabled).toBe(true);
    await settle(20);
    expect(timed.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });

  it("says try again later when the limit's time isn't readable (a split-origin Dashboard)", async () => {
    const server = lookupAnswering(
      Response.json({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" }, { status: 429 }),
    );
    await dom.render("/settings/access", server);
    await find(SAM_EMAIL);
    expect(dom.required("find-account-limited").textContent).toBe(
      "You've searched for a lot of addresses in a short time. Try again later.",
    );
    await settle(20);
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });

  it.each([
    ["ACCOUNT_LOOKUP_NOT_RECORDED", 503, "find-account-not-recorded", "couldn't be recorded"],
    ["ACCOUNT_LOOKUP_FAILED", 503, "find-account-failed", "Couldn't search just now."],
    ["INVALID_REQUEST", 400, "find-account-invalid", "Enter one complete email address"],
  ])("answers %s in its own words, once", async (code, status, testId, words) => {
    const server = lookupAnswering(Response.json({ code }, { status }));
    await dom.render("/settings/access", server);
    await find(SAM_EMAIL);
    expect(dom.required(testId).textContent).toContain(words);
    await settle(20);
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });

  it("drops an answer for an address the viewer has since changed", async () => {
    const server = createAccessServer({
      access: MANAGER,
      lookup: { [SAM_EMAIL]: { id: SAM, status: "active" } },
    });
    const held = server.hold("/api/v1/accounts/lookup");
    await dom.render("/settings/access", server);
    await find(SAM_EMAIL);
    await type(dom.required("find-account-email"), "other@example.org");
    held.release();
    await settle();
    expect(dom.query("find-account-found")).toBeNull();
    expect(dom.required("find-account-result").textContent).toBe("");
  });

  it("finds a deactivated Account, and says what can still be done", async () => {
    const server = createAccessServer({
      access: MANAGER,
      lookup: { [SAM_EMAIL]: { id: SAM, status: "deactivated" } },
    });
    await dom.render("/settings/access", server);
    await find(SAM_EMAIL);
    expect(dom.required("find-account-found").textContent).toContain("Deactivated");
    expect(dom.required("find-account-deactivated").textContent).toContain(
      "Only a host operator can reactivate it.",
    );
  });
});

describe("what each flag opens", () => {
  it("shows only Find an Account to a viewer who may find but not list roles", async () => {
    await dom.render(
      "/settings/access",
      createAccessServer({ access: { findAccount: true, inspect: true } }),
    );
    expect(dom.query("find-account")).toBeTruthy();
    expect(dom.query("access-roles-card")).toBeNull();
    expect(dom.query("select-access-roles")).toBeNull();
  });

  it("shows only the Roles card to a viewer who may list roles but not find", async () => {
    await dom.render("/settings/access", createAccessServer({ access: { roles: true } }));
    expect(dom.query("find-account")).toBeNull();
    expect(dom.required("access-roles-count").textContent).toBe("No roles yet");
    expect(dom.query("select-access-roles")).toBeTruthy();
  });

  it("gives one heading and no tab strip to a viewer with one tab, and ignores a tab they can't use", async () => {
    await dom.render(
      accountPath("effective"),
      createAccessServer({ access: { assignRoles: true, findAccount: true, roles: true } }),
    );
    expect(dom.container().querySelector('[role="tablist"]')).toBeNull();
    expect(dom.container().querySelector(".ek-shell-access-single__title")?.textContent).toBe(
      "Roles",
    );
    expect(dom.query("tab-effective")).toBeNull();
  });

  it("offers the tabs the flags allow, in order", async () => {
    await dom.render(
      accountPath(),
      createAccessServer({ access: { inspect: true, manageGrants: true } }),
    );
    expect(
      [...dom.container().querySelectorAll('[role="tab"]')].map((tab) => tab.textContent),
    ).toEqual(["Direct access", "What they can do"]);
  });

  it("refuses an Account's page to a viewer who may only find, and a new role to one who may not edit", async () => {
    const { history } = await dom.render(
      accountPath(),
      createAccessServer({ access: { findAccount: true } }),
    );
    expect(dom.text()).toContain(NOT_AVAILABLE);
    history.push("/settings/access/roles/new");
    await settle();
    expect(dom.text()).toContain(NOT_AVAILABLE);
  });

  it("shows roles read-only to an assigner, and New role only to an editor", async () => {
    const readOnly = createAccessServer({
      access: { assignRoles: true, roles: true },
      roles: [DISPLAY_TEAM],
    });
    await dom.render("/settings/access/roles", readOnly);
    expect(dom.required("roles-read-only")).toBeTruthy();
    expect(dom.query("roles-new")).toBeNull();
    await dom.unmount();
    await dom.render(
      `/settings/access/roles/${DISPLAY_TEAM.id}`,
      createAccessServer({ access: { roles: true }, catalog: CATALOG, roles: [DISPLAY_TEAM] }),
    );
    expect(dom.query("role-add")).toBeNull();
    expect(dom.query("role-edit")).toBeNull();
    expect(dom.query("role-permission-remove")).toBeNull();
    expect(dom.text()).not.toMatch(/holders?|people have this/iu);
  });
});

describe("coverage that can't be worked out", () => {
  it("is its own state, never an empty list, and is asked again only when the viewer asks", async () => {
    const server = createAccessServer({
      access: { manageGrants: true },
      ownAccess: {
        deactivated: false,
        permissions: [
          permissionAccess("core.authorization.grants.manage", {
            sources: [
              {
                expiresAt: null,
                kind: "grant",
                scope: { id: "example.board:youth", label: "Youth" },
              },
            ],
          }),
        ],
        userId: VIEWER,
      },
      respond: (call) =>
        call.path === "/api/v1/grants" && call.method === "GET"
          ? Response.json({ code: "SCOPE_COVERAGE_UNAVAILABLE" }, { status: 503 })
          : undefined,
    });
    await dom.render(accountPath(), server);
    expect(dom.required("coverage-unavailable")).toBeTruthy();
    expect(dom.query("management-list")).toBeNull();
    expect(dom.query("management-empty")).toBeNull();
    expect(dom.query("coverage-persistent")).toBeNull();
    await settle(20);
    expect(server.to("/api/v1/grants", "GET")).toHaveLength(1);
    await click(dom.required("coverage-retry"));
    expect(server.to("/api/v1/grants", "GET")).toHaveLength(2);
    expect(dom.required("coverage-persistent")).toBeTruthy();
  });
});

describe("typed confirmations", () => {
  it("asks for the role's name before removing one that manages access, and not otherwise", async () => {
    const server = createAccessServer({
      access: MANAGER,
      assignments: { [SAM]: [assignment(SAM, ADMINS.id), assignment(SAM, DISPLAY_TEAM.id)] },
      catalog: CATALOG,
      roles: [ADMINS, DISPLAY_TEAM],
    });
    await dom.render(accountPath("roles"), server);
    const [adminMenu, displayMenu] = dom.all("assignment-menu");
    await click(adminMenu ?? null);
    await click(dom.required("assignment-remove"));
    const dialog = dom.required("remove-access-dialog");
    const confirm = button(dialog, "Remove role");
    expect(plain(dialog.textContent)).toContain(
      "This role includes managing access. Type “Access administrators” to confirm.",
    );
    expect(confirm?.disabled).toBe(true);
    await type(dialog.querySelector("input"), "Access administrators");
    expect(confirm?.disabled).toBe(false);
    await click(button(dialog, "Cancel"));
    await click(displayMenu ?? null);
    await click(dom.required("assignment-remove"));
    expect(dom.required("remove-access-dialog").querySelector("input")).toBeNull();
    expect(server.mutations()).toEqual([]);
  });

  it("asks for the name to archive a role, and only a plain confirmation to unarchive it", async () => {
    const server = createAccessServer({
      access: { ...MANAGER, editRoles: true },
      catalog: CATALOG,
      roles: [DISPLAY_TEAM],
    });
    await dom.render(`/settings/access/roles/${DISPLAY_TEAM.id}`, server);
    await click(button(dom.container(), "Archive role"));
    const archive = dom.required("role-archive-dialog");
    expect(archive.querySelector("input")).toBeTruthy();
    expect(button(archive, "Archive role")?.disabled).toBe(true);
    await type(archive.querySelector("input"), "Display team");
    await click(button(archive, "Archive role"));
    expect(server.to(`/api/v1/roles/${DISPLAY_TEAM.id}/archive`, "POST")).toHaveLength(1);
    await click(button(dom.container(), "Unarchive role"));
    expect(dom.required("role-unarchive-dialog").querySelector("input")).toBeNull();
  });
});

describe("ends, in the viewer's time zone", () => {
  async function assignWithEnd(preset: string, now: string, timeZone: string) {
    const server = createAccessServer({ access: MANAGER, catalog: CATALOG, roles: [DISPLAY_TEAM] });
    await dom.render(accountPath("roles"), server, { now: () => new Date(now), timeZone });
    await click(dom.required("assign-open"));
    await choose(dom.container(), dom.required("assign-role"), "Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required(`end-${preset}`));
    const summary = dom.required("end-summary").textContent;
    await click(dom.required("assign-submit"));
    return {
      body: server.to("/api/v1/role-assignments", "POST")[0]?.body as Record<string, unknown>,
      summary,
    };
  }

  it("ends in 7 days at the same local time, across a change of clocks", async () => {
    // 13:00 in London on Friday 23 October 2026 (BST); clocks go back on Sunday 25 October.
    const { body, summary } = await assignWithEnd(
      "7d",
      "2026-10-23T12:00:00.000Z",
      "Europe/London",
    );
    expect(body.expiresAt).toBe("2026-10-30T13:00:00.000Z");
    expect(summary).toContain("your time zone: Europe/London");
  });

  it("ends through Sunday at the end of the viewer's Sunday", async () => {
    const { body, summary } = await assignWithEnd(
      "sunday",
      "2026-11-20T12:00:00.000Z",
      "America/New_York",
    );
    expect(body.expiresAt).toBe("2026-11-23T04:59:59.000Z");
    expect(summary).toContain("America/New_York");
  });

  it("sends exactly the end it shows, and nothing for no end", async () => {
    const { body } = await assignWithEnd("none", "2026-11-20T12:00:00.000Z", "Europe/London");
    expect(body).not.toHaveProperty("expiresAt");
  });

  it("refuses a custom end in the past before anything is sent", async () => {
    const server = createAccessServer({ access: MANAGER, catalog: CATALOG, roles: [DISPLAY_TEAM] });
    await dom.render(accountPath("roles"), server, {
      now: () => new Date("2026-11-20T12:00:00.000Z"),
    });
    await click(dom.required("assign-open"));
    await choose(dom.container(), dom.required("assign-role"), "Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("end-custom"));
    await type(dom.required("end-date"), "2026-11-19");
    expect(dom.required("end-summary").textContent).toBe("Choose a time in the future.");
    expect((dom.required("assign-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(server.mutations()).toEqual([]);
  });
});

describe("scope types, from the catalog's accepted types", () => {
  it("asks the kind of area first when a permission accepts several, and asks for areas only then", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      scopeChoices: (_management, type) => ({
        everywhere: false,
        scopes:
          type === "example.site" ? [{ label: "Main campus", scope: "example.site:main" }] : [],
      }),
    });
    await dom.render(accountPath("direct"), server);
    await click(dom.required("give-open"));
    await click(dom.required("permission-example.rota.edit"));
    expect(dom.required("where-kind")).toBeTruthy();
    expect(server.to("/api/v1/scope-choices")).toEqual([]);
    await choose(dom.container(), dom.required("where-kind"), "example.site");
    expect(server.to("/api/v1/scope-choices")[0]?.search.get("type")).toBe("example.site");
    await click(dom.required("where-one"));
    await choose(dom.container(), dom.required("where-area"), "Main campus");
    await click(dom.required("give-submit"));
    expect(server.to("/api/v1/grants", "POST")[0]?.body).toEqual({
      permission: "example.rota.edit",
      scope: "example.site:main",
      subjectUserId: SAM,
    });
  });

  it("offers a new role only the kinds of area the catalog accepts, and none preselected", async () => {
    await dom.render(
      "/settings/access/roles/new",
      createAccessServer({ access: { ...MANAGER, editRoles: true }, catalog: CATALOG }),
    );
    const choices = [...dom.required("new-role-where").querySelectorAll<HTMLInputElement>("input")];
    expect(choices.map((input) => input.dataset.testid).sort()).toEqual([
      "new-role-where-everywhere",
      "new-role-where-example.board",
      "new-role-where-example.site",
    ]);
    expect(choices.every((input) => !input.checked)).toBe(true);
    await type(dom.required("role-name-input"), "Rota team");
    expect((dom.required("new-role-create") as HTMLButtonElement).disabled).toBe(true);
  });

  it("changes a role's kind of area only to another that every permission in it accepts", async () => {
    const helpers = role({
      name: "Helpers",
      permissions: ["example.notes.read", "example.rota.edit"],
    });
    await dom.render(
      `/settings/access/roles/${helpers.id}`,
      createAccessServer({
        access: { ...MANAGER, editRoles: true },
        catalog: CATALOG,
        roles: [helpers],
      }),
    );
    await click(dom.required("role-where-change"));
    const dialog = dom.required("role-where-dialog");
    expect(
      [...dialog.querySelectorAll<HTMLInputElement>("input")].map((input) => input.dataset.testid),
    ).toEqual(["role-where-example.board"]);
  });
});

describe("inspection", () => {
  it("fails closed when viewing can't be recorded, and is not retried by itself", async () => {
    const server = createAccessServer({
      access: MANAGER,
      respond: (call) =>
        call.path === `/api/v1/accounts/${SAM}/access`
          ? Response.json({ code: "ACCESS_INSPECTION_NOT_RECORDED" }, { status: 503 })
          : undefined,
    });
    await dom.render(accountPath("effective"), server);
    await click(dom.required("inspect-show"));
    expect(dom.required("inspect-not-recorded").textContent).toContain(
      "Viewing someone's access is always recorded.",
    );
    expect(dom.query("access-listing")).toBeNull();
    await settle(20);
    expect(server.to(`/api/v1/accounts/${SAM}/access`)).toHaveLength(1);
  });
});

describe("an Account's page never shows another Account's answer", () => {
  it("drops a listing that answers after the viewer moved to another Account", async () => {
    const server = createAccessServer({
      access: MANAGER,
      assignments: { u_ann: [assignment("u_ann", ADMINS.id)], [SAM]: [] },
      catalog: CATALOG,
      roles: [ADMINS],
    });
    const held = server.hold("/api/v1/role-assignments", "GET");
    const { history } = await dom.render("/settings/access/accounts/u_ann?tab=roles", server);
    history.push(accountPath("roles"));
    await settle();
    held.release();
    await settle();
    expect(dom.required("account-access-name").textContent).toBe("An Account · u_sam");
    expect(dom.query("assignment-row")).toBeNull();
    expect(dom.text()).not.toContain("Access administrators");
  });
});

describe("Your access", () => {
  it("lists the viewer's own access, asks explanations only on Check, and changes nothing", async () => {
    const server = createAccessServer({
      ownAccess: {
        deactivated: false,
        permissions: [
          permissionAccess("example.notes.read", {
            description: "Read board notes",
            sources: [
              {
                expiresAt: null,
                kind: "role",
                roleId: DISPLAY_TEAM.id,
                roleName: "Board readers",
                scope: { id: "example.board:youth", label: "Youth" },
              },
            ],
          }),
        ],
        userId: VIEWER,
      },
    });
    await dom.render("/account/access", server);
    expect(plain(dom.required("access-listing").textContent)).toContain(
      "Only in Youth · from your role Board readers",
    );
    expect(server.to("/api/v1/account/access/explain")).toEqual([]);
    expect(server.to(/^\/api\/v1\/accounts\//u)).toEqual([]);
    expect(
      dom.container().querySelector('[data-testid$="-open"], [data-testid$="-remove"]'),
    ).toBeNull();
    await choose(dom.container(), dom.required("can-i-permission"), "Read board notes");
    await choose(dom.container(), dom.required("can-i-where"), "Youth");
    await submit(dom.required("can-i"));
    const [asked] = server.to("/api/v1/account/access/explain");
    expect(asked?.search.get("permission")).toBe("example.notes.read");
    expect(asked?.search.get("scope")).toBe("example.board:youth");
    expect(dom.required("can-i-answer").textContent).toContain("Yes.");
    expect(server.mutations()).toEqual([]);
  });

  it("says once that a platform owner can do everything", async () => {
    await dom.render(
      "/account/access",
      createAccessServer({
        ownAccess: {
          deactivated: false,
          permissions: [
            permissionAccess("core.devices.manage", {
              sources: [{ expiresAt: null, kind: "platform-owner", scope: null }],
            }),
          ],
          userId: VIEWER,
        },
      }),
    );
    expect(dom.required("access-owner").textContent).toBe(
      "You're a platform owner, so you can do everything.",
    );
  });

  it("answers only in some areas when asked about anywhere", async () => {
    const server = createAccessServer({
      ownAccess: {
        deactivated: false,
        permissions: [
          permissionAccess("example.notes.read", {
            allowed: false,
            description: "Read board notes",
            nearMisses: [
              {
                expiresAt: null,
                kind: "grant",
                scope: { id: "example.board:choir", label: "Choir" },
                why: "other-scope",
              },
            ],
            outcome: "no-source",
          }),
        ],
        userId: VIEWER,
      },
    });
    await dom.render("/account/access", server);
    await choose(dom.container(), dom.required("can-i-permission"), "Read board notes");
    await submit(dom.required("can-i"));
    const answer = plain(dom.required("can-i-answer").textContent);
    expect(answer).toContain("Only in some areas.");
    expect(answer).toContain("Only in Choir · given to you directly");
    expect(answer).not.toContain("Nothing gives you this");
  });
});
