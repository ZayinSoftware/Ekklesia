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
  grant,
  permissionAccess,
  role,
  VIEWER,
  type WireAccess,
} from "./support/access-server.js";

/**
 * The corrections from the independent review of PR #265 (task 19b): answers that arrive after the
 * question changed, a failed repeat inspection, typed confirmations whose classification is unknown,
 * the Account's status from its most recent authorized source, and what coverage failures promise.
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
];
const SAMS_ACCESS: WireAccess = {
  deactivated: false,
  permissions: [
    permissionAccess("core.devices.manage", {
      description: "Manage displays",
      sources: [{ expiresAt: null, kind: "grant", scope: null }],
    }),
    permissionAccess("example.notes.read", {
      allowed: false,
      description: "Read board notes",
      outcome: "no-source",
    }),
  ],
  userId: SAM,
};
const accountPath = (tab?: string) =>
  `/settings/access/accounts/${SAM}${tab === undefined ? "" : `?tab=${tab}`}`;
const EXPLAIN = new RegExp(`^/api/v1/accounts/${SAM}/access/explain$`, "u");
const INSPECT = `/api/v1/accounts/${SAM}/access`;

async function openCheck(server: ReturnType<typeof createAccessServer>): Promise<void> {
  await dom.render(accountPath("effective"), server);
  await click(dom.required("inspect-show"));
  await click(dom.required("inspect-check-open"));
}

const checkButton = () => dom.required("inspect-check") as HTMLButtonElement;
const answerText = () => plain(dom.required("inspect-check-answer").textContent);

describe("an explanation never answers a question that has since changed", () => {
  it("drops an inspector's answer that arrives after the permission changed, and asks nothing by itself", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      inspected: { [SAM]: SAMS_ACCESS },
    });
    await openCheck(server);
    const held = server.hold(EXPLAIN);
    await choose(dom.container(), dom.required("inspect-check-permission"), "Manage displays");
    await click(checkButton());
    await choose(dom.container(), dom.required("inspect-check-permission"), "Read board notes");
    held.release();
    await settle(20);
    expect(answerText()).toBe("");
    expect(checkButton().disabled).toBe(false);
    expect(server.to(EXPLAIN)).toHaveLength(1);
    await click(checkButton());
    expect(server.to(EXPLAIN).at(-1)?.search.get("permission")).toBe("example.notes.read");
    expect(answerText()).toContain("No.");
  });

  it("keeps a newer check busy when an older one settles, and shows only the newer answer", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      inspected: { [SAM]: SAMS_ACCESS },
    });
    await openCheck(server);
    const first = server.hold(EXPLAIN);
    const second = server.hold(EXPLAIN);
    await choose(dom.container(), dom.required("inspect-check-permission"), "Manage displays");
    await click(checkButton());
    await choose(dom.container(), dom.required("inspect-check-permission"), "Read board notes");
    await click(checkButton());
    first.release();
    await settle(20);
    expect(answerText()).toBe("");
    expect(checkButton().disabled).toBe(true);
    second.release();
    await settle(20);
    expect(answerText()).toContain("No.");
    expect(answerText()).not.toContain("Yes.");
    expect(checkButton().disabled).toBe(false);
  });

  it("keeps Can I…? busy for the newer question when an older one settles", async () => {
    const server = createAccessServer({
      ownAccess: {
        deactivated: false,
        permissions: [
          permissionAccess("core.devices.manage", {
            description: "Manage displays",
            sources: [{ expiresAt: null, kind: "grant", scope: null }],
          }),
          permissionAccess("example.notes.read", {
            allowed: false,
            description: "Read board notes",
            outcome: "no-source",
          }),
        ],
        userId: VIEWER,
      },
    });
    await dom.render("/account/access", server);
    const own = /^\/api\/v1\/account\/access\/explain$/u;
    const first = server.hold(own);
    const second = server.hold(own);
    await choose(dom.container(), dom.required("can-i-permission"), "Manage displays");
    await submit(dom.required("can-i"));
    await choose(dom.container(), dom.required("can-i-permission"), "Read board notes");
    await submit(dom.required("can-i"));
    first.release();
    await settle(20);
    expect(plain(dom.required("can-i-answer").textContent)).toBe("");
    expect((dom.required("can-i-check") as HTMLButtonElement).disabled).toBe(true);
    second.release();
    await settle(20);
    expect(plain(dom.required("can-i-answer").textContent)).toContain("No.");
  });
});

describe("a failed repeat inspection shows nothing it didn't just obtain", () => {
  it.each([
    ["an audit-recording failure", 503, "ACCESS_INSPECTION_NOT_RECORDED", "inspect-not-recorded"],
    ["an authorization refusal", 403, "AUTHORIZATION_DENIED", "inspect-failure"],
    ["another failure", 503, "AUTHORIZATION_EVALUATION_FAILED", "inspect-failure"],
  ])("discards the earlier result on %s, and asks nothing again by itself", async (_what, status, code, testId) => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      inspected: { [SAM]: SAMS_ACCESS },
    });
    await dom.render(accountPath("effective"), server);
    await click(dom.required("inspect-show"));
    expect(dom.required("access-listing")).toBeTruthy();
    expect(dom.required("inspect-check-open")).toBeTruthy();
    server.respond = (call) =>
      call.path === INSPECT ? Response.json({ code }, { status }) : undefined;
    await click(dom.required("inspect-show"));
    await settle(20);
    expect(dom.required(testId)).toBeTruthy();
    expect(dom.query("access-listing")).toBeNull();
    expect(dom.query("inspect-check-open")).toBeNull();
    expect(dom.query("inspect-stale")).toBeNull();
    expect(dom.required("inspect-show").textContent).toBe("Show what they can do");
    expect(server.to(INSPECT)).toHaveLength(2);
    expect(server.to(EXPLAIN)).toEqual([]);
  });

  it("still marks a shown result stale after a change, and inspects nothing by itself", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      inspected: { [SAM]: SAMS_ACCESS },
      roles: [role({ name: "Display team", permissions: ["core.devices.manage"] })],
    });
    await dom.render(accountPath("effective"), server);
    await click(dom.required("inspect-show"));
    const tab = (label: string) =>
      [...dom.container().querySelectorAll('[role="tab"]')].find(
        (item) => item.textContent === label,
      ) ?? null;
    await click(tab("Roles"));
    await click(dom.required("assign-open"));
    await choose(dom.container(), dom.required("assign-role"), "Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    await click(tab("What they can do"));
    expect(dom.required("inspect-stale")).toBeTruthy();
    expect(server.to(INSPECT)).toHaveLength(1);
  });
});

describe("typed confirmations never weaken when classification is unknown", () => {
  const ADMINS = role({
    name: "Access administrators",
    permissions: ["core.authorization.roles.manage"],
  });
  const removeFirstAssignment = async () => {
    await click(dom.all("assignment-menu")[0] ?? null);
    await click(dom.required("assignment-remove"));
    return dom.required("remove-access-dialog");
  };
  const confirmButton = (dialog: HTMLElement, label: string) =>
    button(dialog, label) as HTMLButtonElement;

  it("asks for the exact name of a role that includes managing access, and sends nothing before it matches", async () => {
    const server = createAccessServer({
      access: MANAGER,
      assignments: { [SAM]: [assignment(SAM, ADMINS.id)] },
      catalog: CATALOG,
      roles: [ADMINS],
    });
    await dom.render(accountPath("roles"), server);
    const dialog = await removeFirstAssignment();
    expect(plain(dialog.textContent)).toContain(
      "This role includes managing access. Type “Access administrators” to confirm.",
    );
    await type(dialog.querySelector("input"), "Access administrator");
    expect(confirmButton(dialog, "Remove role").disabled).toBe(true);
    await submit(dialog.querySelector("form"));
    expect(server.mutations()).toEqual([]);
    await type(dialog.querySelector("input"), "Access administrators");
    expect(confirmButton(dialog, "Remove role").disabled).toBe(false);
  });

  it("asks for typing, without calling it administrative, when the role can't be found", async () => {
    const server = createAccessServer({
      access: MANAGER,
      assignments: { [SAM]: [assignment(SAM, "00000000-0000-4000-8000-0000000000ff")] },
      catalog: CATALOG,
      roles: [ADMINS],
    });
    await dom.render(accountPath("roles"), server);
    const dialog = await removeFirstAssignment();
    const text = plain(dialog.textContent);
    expect(text).toContain("can't be checked right now");
    expect(text).not.toContain("This role includes managing access");
    const input = dialog.querySelector("input");
    expect(input).toBeTruthy();
    expect(confirmButton(dialog, "Remove role").disabled).toBe(true);
    await submit(dialog.querySelector("form"));
    expect(server.mutations()).toEqual([]);
  });

  it("asks for typing when the roles can't be read", async () => {
    const server = createAccessServer({
      access: MANAGER,
      assignments: { [SAM]: [assignment(SAM, ADMINS.id)] },
      catalog: CATALOG,
      respond: (call) =>
        call.path === "/api/v1/roles"
          ? Response.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, { status: 503 })
          : undefined,
      roles: [ADMINS],
    });
    await dom.render(accountPath("roles"), server);
    expect(plain(dom.text())).not.toContain("no longer exists");
    const dialog = await removeFirstAssignment();
    expect(plain(dialog.textContent)).toContain("can't be checked right now");
    expect(dialog.querySelector("input")).toBeTruthy();
  });

  it("asks for typing, without calling it administrative, when the catalog can't be read", async () => {
    const team = role({ name: "Display team", permissions: ["core.devices.manage"] });
    const server = createAccessServer({
      access: MANAGER,
      assignments: { [SAM]: [assignment(SAM, team.id)] },
      catalog: "fails",
      grants: { [SAM]: [grant(SAM, "core.devices.manage")] },
      roles: [team],
    });
    await dom.render(accountPath("roles"), server);
    const dialog = await removeFirstAssignment();
    expect(plain(dialog.textContent)).toContain("can't be checked right now");
    expect(plain(dialog.textContent)).not.toContain("This role includes managing access");
    expect(confirmButton(dialog, "Remove role").disabled).toBe(true);
    await type(dialog.querySelector("input"), "Display team");
    expect(confirmButton(dialog, "Remove role").disabled).toBe(false);
    await click(button(dialog, "Cancel"));
    const tab = [...dom.container().querySelectorAll('[role="tab"]')].find(
      (item) => item.textContent === "Direct access",
    );
    await click(tab ?? null);
    await click(dom.all("grant-menu")[0] ?? null);
    await click(dom.required("grant-remove"));
    const grantDialog = dom.required("remove-access-dialog");
    expect(plain(grantDialog.textContent)).toContain("can't be checked right now");
    expect(plain(grantDialog.textContent)).not.toContain("isn't installed");
    expect(grantDialog.querySelector("input")).toBeTruthy();
  });

  it("asks for an administrative grant's description without its final stop", async () => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: [
        ...CATALOG.filter((entry) => entry.id !== "core.authorization.access.inspect"),
        catalogEntry("core.authorization.access.inspect", {
          description:
            "See any account's effective access, and why a permission is allowed or denied.",
        }),
      ],
      grants: { [SAM]: [grant(SAM, "core.authorization.access.inspect")] },
    });
    await dom.render(accountPath("direct"), server);
    await click(dom.required("grant-menu"));
    await click(dom.required("grant-remove"));
    const dialog = dom.required("remove-access-dialog");
    const phrase = "See any account's effective access, and why a permission is allowed or denied";
    expect(plain(dialog.textContent)).toContain(
      `This is managing access. Type “${phrase}” to confirm.`,
    );
    await type(dialog.querySelector("input"), `${phrase}.`);
    expect(confirmButton(dialog, "Remove access").disabled).toBe(true);
    await type(dialog.querySelector("input"), phrase);
    expect(confirmButton(dialog, "Remove access").disabled).toBe(false);
    expect(server.mutations()).toEqual([]);
    await click(confirmButton(dialog, "Remove access"));
    expect(server.mutations().map((call) => call.path)).toEqual([
      `/api/v1/grants/${server.state.grants[SAM]?.[0]?.id}/revoke`,
    ]);
  });

  it.each([
    ["Media team."],
    ["."],
    ["«Ω» ✝ 🕊"],
    ["فريق الإعلام!"],
    ["Team — (north)?"],
  ])("asks for the role's exact name, punctuation and all: %s", async (name) => {
    const admins = role({ name, permissions: ["core.authorization.grants.manage"] });
    const server = createAccessServer({
      access: MANAGER,
      assignments: { [SAM]: [assignment(SAM, admins.id)] },
      catalog: CATALOG,
      roles: [admins],
    });
    await dom.render(accountPath("roles"), server);
    const dialog = await removeFirstAssignment();
    expect(plain(dialog.textContent)).toContain(`Type “${name}” to confirm.`);
    if (name.length > 1) {
      await type(dialog.querySelector("input"), name.slice(0, -1));
      expect(confirmButton(dialog, "Remove role").disabled).toBe(true);
    }
    await type(dialog.querySelector("input"), "");
    expect(confirmButton(dialog, "Remove role").disabled).toBe(true);
    await type(dialog.querySelector("input"), name);
    expect(confirmButton(dialog, "Remove role").disabled).toBe(false);
    expect(server.mutations()).toEqual([]);
  });
});

describe("the Account's status comes from its most recent authorized source", () => {
  const heading = () => plain(dom.required("account-access").querySelector("h1")?.textContent);
  const withStatus = (deactivated: boolean): WireAccess => ({ ...SAMS_ACCESS, deactivated });

  it("shows no status until an authorized source gives one, then the inspection's", async () => {
    const server = createAccessServer({
      access: { inspect: true },
      inspected: { [SAM]: withStatus(false) },
    });
    await dom.render(accountPath(), server);
    expect(heading()).not.toMatch(/Active|Deactivated/u);
    await click(dom.required("inspect-show"));
    expect(heading()).toContain("Active");
    expect(dom.query("account-deactivated")).toBeNull();
  });

  it.each([
    ["active", true, "Deactivated"],
    ["deactivated", false, "Active"],
  ] as const)("lets a later inspection supersede a %s lookup", async (looked, inspectedDeactivated, shown) => {
    const server = createAccessServer({
      access: MANAGER,
      catalog: CATALOG,
      inspected: { [SAM]: withStatus(inspectedDeactivated) },
      lookup: { [SAM_EMAIL]: { id: SAM, status: looked } },
    });
    await dom.render("/settings/access", server);
    await type(dom.required("find-account-email"), SAM_EMAIL);
    await submit(dom.required("find-account"));
    await click(dom.required("find-account-open"));
    expect(heading()).toContain(looked === "active" ? "Active" : "Deactivated");
    const tab = [...dom.container().querySelectorAll('[role="tab"]')].find(
      (item) => item.textContent === "What they can do",
    );
    await click(tab ?? null);
    await click(dom.required("inspect-show"));
    expect(heading()).toContain(shown);
    expect(heading()).not.toContain(shown === "Active" ? "Deactivated" : "Active");
    expect(dom.query("account-deactivated") !== null).toBe(shown === "Deactivated");
  });
});

describe("what coverage failures promise", () => {
  it("never promises a workflow the page can't offer, and stays with the listing's own permission", async () => {
    const server = createAccessServer({
      access: { assignRoles: true, manageGrants: true },
      ownAccess: {
        deactivated: false,
        permissions: [
          permissionAccess("core.authorization.roles.assign", {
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
        call.method === "GET" &&
        (call.path === "/api/v1/role-assignments" || call.path === "/api/v1/grants")
          ? Response.json({ code: "SCOPE_COVERAGE_UNAVAILABLE" }, { status: 503 })
          : undefined,
    });
    await dom.render(accountPath("roles"), server);
    const roles = plain(dom.required("coverage-unavailable").textContent);
    expect(roles).not.toMatch(/You can still/u);
    expect(roles).toContain("Youth");
    const tab = [...dom.container().querySelectorAll('[role="tab"]')].find(
      (item) => item.textContent === "Direct access",
    );
    await click(tab ?? null);
    const direct = plain(dom.required("coverage-unavailable").textContent);
    // A roles.assign holding says nothing about where this viewer may give access directly.
    expect(direct).not.toContain("Youth");
    expect(direct).not.toMatch(/You can still/u);
  });
});

describe("a suspended permission and one whose wider version waits are told apart", () => {
  const SUSPENDED = catalogEntry("example.boards.archive", {
    administrative: false,
    description: "Archive boards",
    module: { id: "example", name: "Boards" },
    state: "pending_review",
  });
  const WIDER = catalogEntry("example.boards.rename", {
    administrative: false,
    awaitingReview: true,
    description: "Rename boards",
    module: { id: "example", name: "Boards" },
  });

  it("says on a role which gives nothing and which is in effect as approved", async () => {
    const both = role({ name: "Board keepers", permissions: [SUSPENDED.id, WIDER.id] });
    await dom.render(
      `/settings/access/roles/${both.id}`,
      createAccessServer({
        access: { ...MANAGER, editRoles: true },
        catalog: [...CATALOG, SUSPENDED, WIDER],
        roles: [both],
      }),
    );
    const cards = dom.all("role-permission").map((card) => plain(card.textContent));
    const suspended = cards.find((text) => text.includes("Archive boards")) ?? "";
    const wider = cards.find((text) => text.includes("Rename boards")) ?? "";
    expect(suspended).toContain("Waiting for review");
    expect(suspended).toContain("Suspended: it gives nothing until it is reviewed.");
    expect(wider).toContain("In effect as approved. A wider version is waiting for review.");
    expect(wider).not.toContain("gives nothing");
    expect(wider).not.toContain("Suspended");
  });

  it("keeps both out of the picker, saying the wider one still applies as approved", async () => {
    const helpers = role({ name: "Helpers" });
    await dom.render(
      `/settings/access/roles/${helpers.id}`,
      createAccessServer({
        access: { ...MANAGER, editRoles: true },
        catalog: [...CATALOG, SUSPENDED, WIDER],
        roles: [helpers],
      }),
    );
    await click(dom.required("role-add"));
    const input = (id: string) => {
      const element = dom.required(`permission-${id}`);
      return (
        element instanceof HTMLInputElement ? element : element.querySelector("input")
      ) as HTMLInputElement;
    };
    const suspended = input(SUSPENDED.id);
    const wider = input(WIDER.id);
    expect(suspended.disabled).toBe(true);
    expect(wider.disabled).toBe(true);
    const picker = plain(dom.required("permission-picker").textContent);
    expect(picker).toContain("Waiting for review: it gives nothing until it is reviewed");
    expect(picker).toContain(
      "A wider version is waiting for review, so it can't be chosen now. What was approved still applies",
    );
  });
});

describe("a rate-limited Find reads the wait and the request id whenever the browser can (ADR 0098)", () => {
  const REQUEST_ID = "3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f";
  const limitedBy = (headers: Record<string, string>) =>
    createAccessServer({
      access: MANAGER,
      respond: (call) =>
        call.path === "/api/v1/accounts/lookup"
          ? new Response(JSON.stringify({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" }), {
              headers: { "content-type": "application/json", ...headers },
              status: 429,
            })
          : undefined,
    });
  const find = async () => {
    await type(dom.required("find-account-email"), SAM_EMAIL);
    await submit(dom.required("find-account"));
  };

  it("counts down and shows the request id when both are readable", async () => {
    const server = limitedBy({ "retry-after": "90", "x-request-id": REQUEST_ID });
    await dom.render("/settings/access", server);
    await find();
    expect(plain(dom.required("find-account-limited").textContent)).toContain(
      "You can search again in 2 minutes.",
    );
    expect((dom.required("find-account-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(dom.required("find-account-details").textContent).toContain(`Request: ${REQUEST_ID}`);
    expect(dom.required("find-account-details").textContent).toContain(
      "Code: ACCOUNT_LOOKUP_RATE_LIMITED",
    );
    await settle(20);
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });

  it.each([
    ["missing", {}],
    ["malformed", { "retry-after": "soon", "x-request-id": "not-a-request-id" }],
    ["negative", { "retry-after": "-5", "x-request-id": "<script>" }],
  ])("falls back gracefully when they are %s", async (_what, headers) => {
    await dom.render("/settings/access", limitedBy(headers as Record<string, string>));
    await find();
    expect(plain(dom.required("find-account-limited").textContent)).toBe(
      "You've searched for a lot of addresses in a short time. Try again later.",
    );
    expect((dom.required("find-account-submit") as HTMLButtonElement).disabled).toBe(false);
    const details = dom.required("find-account-details").textContent ?? "";
    expect(details).toContain("Code: ACCOUNT_LOOKUP_RATE_LIMITED");
    expect(details).not.toContain("Request:");
  });
});
