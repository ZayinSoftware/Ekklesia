import { describe, expect, it, vi } from "vitest";
import {
  button,
  click,
  expectNoBrokenLinks,
  plain,
  settle,
  setupAccessDom,
  submit,
  type,
} from "./support/access-dom.js";
import {
  catalogEntry,
  CORE_CATALOG,
  createAccessServer,
  reviewDeclaration,
  reviewItem,
  type WireReviewItem,
} from "./support/access-server.js";

/**
 * Permission review (task 19d, ADR 0093, ADR 0097 design §3.14, §3.15, §9): the list, one item, Keep
 * switched off, the host commands, and the counts, each against a fake of the real routes that
 * answers their wire shapes. Every request a page makes is recorded, so "nothing is asked for" and
 * "sent once" are proven at the request level.
 */

const dom = setupAccessDom();

/** A holder of `roles.manage`, as the Settings response gives them. */
const REVIEWER = { editRoles: true, review: true, roles: true } as const;
/** A manager without `roles.manage`: no review at all. */
const MANAGER = {
  assignRoles: true,
  findAccount: true,
  inspect: true,
  manageGrants: true,
  roles: true,
} as const;

const CATALOG = [
  ...CORE_CATALOG,
  catalogEntry("example.boards.view", {
    description: "View boards",
    module: { id: "example", name: "Boards" },
  }),
  catalogEntry("example.boards.manage", {
    description: "Manage boards",
    module: { id: "example", name: "Boards" },
  }),
  catalogEntry("example.boards.notes", {
    description: "Read board notes",
    module: { id: "example", name: "Boards" },
  }),
];

const RETURNED = reviewItem("example.boards.edit", {
  affects: {
    accounts: 3,
    baseline: "restricted",
    direct: { accounts: 2, assignments: 2, grants: 1, relationshipGrants: 0 },
    indirect: { accounts: 1, assignments: 1, grants: 0, relationshipGrants: 0 },
    ineffective: {
      archivedRoleAssignments: 1,
      deactivatedAccounts: 1,
      relationshipNotApproved: 0,
      scopeTypeNotAccepted: 0,
      throughSuspended: 0,
    },
    references: { assignments: 4, grants: 1, relationshipGrants: 2 },
    roles: { direct: 2, indirect: 1 },
    untypedScopes: 1,
  },
  approved: reviewDeclaration({ description: "Edit boards", moduleVersion: "1.2.0" }),
  changes: {
    baseline: "looser",
    descriptionChanged: true,
    impliesAdded: ["example.boards.view"],
    impliesRemoved: ["example.boards.notes"],
    relationshipGrantable: "added",
    scopeTypesAdded: ["example.board"],
    scopeTypesRemoved: ["example.room"],
  },
  current: reviewDeclaration({
    baseline: "authenticated",
    description: "Edit boards and their layout",
    implies: ["example.boards.view"],
    moduleVersion: "1.3.0",
    relationshipGrantable: true,
    scopeTypes: ["example.board"],
  }),
  hostActions: ["reactivate"],
  impliedBy: ["example.boards.manage"],
  kind: "returned",
  scopeTypesWithoutOwner: ["example.room"],
});

const DORMANT = reviewItem("example.boards.archive", {
  approved: reviewDeclaration({ description: "Archive boards" }),
  kind: "dormant",
});

const EXPANSION = reviewItem("signage.publish", {
  approved: reviewDeclaration({ description: "Publish to displays", moduleVersion: "2.0.0" }),
  changes: {
    baseline: "same",
    descriptionChanged: false,
    impliesAdded: [],
    impliesRemoved: [],
    relationshipGrantable: "same",
    scopeTypesAdded: ["signage.zone"],
    scopeTypesRemoved: [],
  },
  current: reviewDeclaration({
    description: "Publish to displays",
    moduleVersion: "2.1.0",
    scopeTypes: ["signage.zone"],
  }),
  hostActions: ["accept-expansion"],
  kind: "expansion",
  pending: reviewDeclaration({
    description: "Publish to displays",
    moduleVersion: "2.1.0",
    scopeTypes: ["signage.zone"],
  }),
});

const PLATFORM = reviewItem("core.devices.manage", {
  approved: reviewDeclaration({ description: "Manage displays", moduleVersion: null }),
  hostActions: ["reactivate", "start-fresh"],
  kind: "returned",
});

const reviewer = (reviews: WireReviewItem[] | "fails", more = {}) =>
  createAccessServer({
    access: REVIEWER,
    catalog: CATALOG,
    reviews,
    sections: ["general", "system"],
    ...more,
  });

const reviewCalls = (server: ReturnType<typeof createAccessServer>) =>
  server.to(/^\/api\/v1\/permission-reviews/u);

describe("the list", () => {
  it("groups what waits by module, Platform last, each card with its description, kind, and counts", async () => {
    const server = reviewer([PLATFORM, RETURNED, EXPANSION, DORMANT]);
    await dom.render("/settings/access/review", server);
    const groups = dom.all("review-group");
    // A running module is named from the catalog; one the catalog doesn't know by its id.
    expect(groups.map((group) => plain(group.querySelector("h2")?.textContent))).toEqual([
      "Boards (example)",
      "signage",
      "Platform",
    ]);
    const cards = dom.all("review-card").map((card) => plain(card.textContent));
    // Each card is its description, its kind's badge, and its counts: no explanation of its kind,
    // which the list says once (DESIGN.md §2.9).
    expect(cards).toEqual([
      "Edit boards•Came backWould affect 3 Accounts · 2 roles · 1 direct grant".replace("•", "i"),
      "Archive boards•Switched offWould affect 0 Accounts · 0 roles · 0 direct grants",
      "Publish to displaysiAsks for moreWould affect 0 Accounts · 0 roles · 0 direct grants",
      "Manage displaysiCame backWould affect 0 Accounts · 0 roles · 0 direct grants",
    ]);
    // Each card opens its own item.
    expect(dom.all("review-card-link").map((link) => link.getAttribute("href"))).toEqual([
      "/settings/access/review/example.boards.edit",
      "/settings/access/review/example.boards.archive",
      "/settings/access/review/signage.publish",
      "/settings/access/review/core.devices.manage",
    ]);
    expectNoBrokenLinks(dom.container());
    expect(reviewCalls(server).map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/v1/permission-reviews",
    ]);
  });

  it("badges a removal in the neutral tone, never as a fault", async () => {
    await dom.render("/settings/access/review", reviewer([DORMANT, RETURNED, EXPANSION]));
    const badge = (index: number) =>
      dom.all("review-card")[index]?.querySelector(".ek-badge")?.className ?? "";
    expect(badge(0)).toMatch(/neutral/u);
    expect(badge(0)).not.toMatch(/warning|danger/u);
    expect(badge(1)).toMatch(/info/u);
    expect(badge(2)).toMatch(/info/u);
  });

  it("says nothing waits when nothing does, distinct from a failure, which offers Try again", async () => {
    await dom.render("/settings/access/review", reviewer([]));
    expect(dom.required("review-empty").textContent).toContain("Nothing to review.");
    expect(dom.query("review-failure")).toBeNull();
    await dom.unmount();

    const failing = reviewer("fails");
    await dom.render("/settings/access/review", failing);
    expect(dom.query("review-empty")).toBeNull();
    expect(dom.required("review-failure").textContent).toContain(
      "couldn't be read or recorded just now",
    );
    expect(reviewCalls(failing)).toHaveLength(1);
    // Never again by itself; once, on Try again.
    await settle(20);
    expect(reviewCalls(failing)).toHaveLength(1);
    await click(button(dom.container(), "Try again"));
    expect(reviewCalls(failing)).toHaveLength(2);
  });

  it("shows the loading state until the answer arrives", async () => {
    const server = reviewer([RETURNED]);
    const held = server.hold("/api/v1/permission-reviews");
    await dom.render("/settings/access/review", server);
    expect(dom.container().querySelector('[aria-busy="true"], .ek-skeleton')).not.toBeNull();
    expect(dom.query("review-card")).toBeNull();
    held.release();
    await settle();
    expect(dom.all("review-card")).toHaveLength(1);
  });
});

describe("who may open it", () => {
  it("is the calm denial on a direct address for anyone without access.review, and asks for nothing", async () => {
    const server = createAccessServer({ access: MANAGER, catalog: CATALOG, reviews: [RETURNED] });
    const { history } = await dom.render("/settings/access/review", server);
    expect(dom.query("settings-no-access")).not.toBeNull();
    for (const path of [
      "/settings/access/review/example.boards.edit",
      "/settings/access",
      "/settings",
      "/account/access",
    ]) {
      history.push(path);
      await settle();
    }
    expect(dom.query("select-access-review")).toBeNull();
    expect(dom.query("access-review-card")).toBeNull();
    expect(dom.container().querySelector('a[href*="review"]')).toBeNull();
    expect(reviewCalls(server)).toEqual([]);
  });

  it("lists Permission review in the navigation for a reviewer, current on the review and an item", async () => {
    const { history } = await dom.render("/settings/access", reviewer([RETURNED]));
    expect(dom.required("select-access-review").getAttribute("href")).toBe(
      "/settings/access/review",
    );
    history.push("/settings/access/review/example.boards.edit");
    await settle();
    expect(dom.required("select-access-review").getAttribute("aria-current")).toBe("page");
    expect(dom.required("select-access-roles").getAttribute("aria-current")).toBeNull();
  });

  it("keeps no item from one viewer for the next", async () => {
    const server = createAccessServer({
      access: REVIEWER,
      catalog: CATALOG,
      reviews: [RETURNED],
      signIns: { "next@example.test": "u_next" },
    });
    await dom.render("/settings/access/review/example.boards.edit", server);
    expect(dom.text()).toContain("Edit boards");
    // The next viewer's own answer is held: until it arrives, nothing of the first one is shown.
    const held = server.hold("/api/v1/permission-reviews/example.boards.edit");
    await click(dom.required("host-account-menu"));
    await click(dom.required("host-logout"));
    await settle(20);
    const email = dom.required("login-email") as HTMLInputElement;
    await type(email, "next@example.test");
    await type(dom.required("login-password"), "correct password");
    await submit(email.form);
    await settle(20);
    expect(dom.text()).not.toContain("Edit boards");
    const reads = server.to("/api/v1/permission-reviews/example.boards.edit", "GET");
    held.release();
    await settle();
    // The next viewer's page read the item for them, once: nothing was carried over.
    expect(reads).toHaveLength(2);
    expect(dom.text()).toContain("Edit boards");
  });
});

describe("one permission", () => {
  it("compares the installed version with the approved one, warning only for a looser baseline and a new automatic grant", async () => {
    await dom.render("/settings/access/review/example.boards.edit", reviewer([RETURNED]));
    const changed = dom.required("review-what-changed");
    expect(plain(changed.textContent)).toContain(
      "The installed version, compared with the approved one:",
    );
    expect(dom.required("review-change-baseline").textContent).toContain(
      "Everyone who is signed in, instead of only people given it: more people would have it",
    );
    expect(dom.query("review-change-baseline-warning")).not.toBeNull();
    expect(dom.required("review-change-relationship").textContent).toContain(
      "Its module could now give it automatically to people it relates to",
    );
    expect(dom.query("review-change-relationship-warning")).not.toBeNull();
    // Added and removed are said in words, not only by + and −.
    const scopes = plain(dom.required("review-change-scope-types").textContent);
    expect(scopes).toContain("example.board (added)");
    expect(scopes).toContain("example.room (removed)");
    expect(dom.query("review-change-scope-types-warning")).toBeNull();
    // What it includes, described from the catalog.
    const implies = plain(dom.required("review-change-implies").textContent);
    expect(implies).toContain("View boards (added)");
    expect(implies).toContain("Read board notes (removed)");
    expect(implies).not.toContain("example.boards.view");
    // The description changed: both, labelled, under a disclosure.
    const both = dom.required("review-description-both");
    expect(both.tagName).toBe("DETAILS");
    expect(plain(both.textContent)).toContain("ApprovedEdit boards");
    expect(plain(both.textContent)).toContain("Installed nowEdit boards and their layout");
    expect(dom.query("review-unchanged")).toBeNull();
    // Technical name and module once, with the versions.
    expect(plain(dom.required("review-item-technical").textContent)).toBe(
      "Technical name: example.boards.edit · from Boards (example) 1.2.0 → 1.3.0",
    );
  });

  it("names modules by their ids when the catalog can't be read, and still shows everything else", async () => {
    await dom.render(
      "/settings/access/review/example.boards.edit",
      reviewer([RETURNED], { catalog: "fails" }),
    );
    expect(plain(dom.required("review-item-technical").textContent)).toBe(
      "Technical name: example.boards.edit · from example 1.2.0 → 1.3.0",
    );
    // What it includes falls back to the technical names.
    expect(plain(dom.required("review-change-implies").textContent)).toContain(
      "example.boards.view (added)",
    );
    expect(dom.query("review-what-changed")).not.toBeNull();
  });

  it("uses no warning for a stricter baseline or a removed automatic grant, and names what's unchanged", async () => {
    const stricter = reviewItem("example.boards.edit", {
      ...RETURNED,
      changes: {
        baseline: "stricter",
        descriptionChanged: false,
        impliesAdded: [],
        impliesRemoved: [],
        relationshipGrantable: "removed",
        scopeTypesAdded: [],
        scopeTypesRemoved: [],
      },
      current: reviewDeclaration({ baseline: "restricted", description: "Edit boards" }),
      approved: reviewDeclaration({
        baseline: "authenticated",
        description: "Edit boards",
        relationshipGrantable: true,
      }),
    });
    await dom.render("/settings/access/review/example.boards.edit", reviewer([stricter]));
    expect(dom.required("review-change-baseline").textContent).toContain(
      "fewer people would have it",
    );
    expect(dom.query("review-change-baseline-warning")).toBeNull();
    expect(dom.required("review-change-relationship").textContent).toContain(
      "Its module could no longer give it automatically",
    );
    expect(dom.query("review-change-relationship-warning")).toBeNull();
    expect(dom.required("review-unchanged").textContent).toBe(
      "Unchanged: where it can apply, what it includes, its description.",
    );
  });

  it("says there is nothing to compare with when the installed software doesn't declare it, saying why once", async () => {
    await dom.render("/settings/access/review/example.boards.archive", reviewer([DORMANT]));
    // A switched-off permission's own sentence says it isn't declared, so nothing repeats it.
    expect(dom.required("review-nothing-to-compare").textContent).toBe(
      "Nothing to compare it with.",
    );
    expect(dom.query("review-item-unregistered")).toBeNull();
    expect(
      plain(dom.required("review-item").textContent).match(/no longer declares it/gu),
    ).toHaveLength(1);
    expect(dom.required("review-declaration-current").textContent).toContain(
      "The installed software doesn't declare it.",
    );
    // An item of another kind that isn't declared says both.
    await dom.unmount();
    const undeclared = reviewItem("example.boards.edit", {
      ...RETURNED,
      changes: null,
      current: null,
      registered: false,
    });
    await dom.render("/settings/access/review/example.boards.edit", reviewer([undeclared]));
    expect(dom.required("review-nothing-to-compare").textContent).toBe(
      "Nothing to compare it with: the installed software doesn't declare it.",
    );
    expect(dom.required("review-item-unregistered").textContent).toBe(
      "The installed software no longer declares it.",
    );
  });

  it("never shows a waiting declaration as approved: each is labelled, and the approved one is in force", async () => {
    await dom.render("/settings/access/review/signage.publish", reviewer([EXPANSION]));
    expect(plain(dom.required("review-compared").textContent)).toBe(
      "The waiting version, compared with the approved one:",
    );
    const approved = plain(dom.required("review-declaration-approved").textContent);
    const pending = plain(dom.required("review-declaration-pending").textContent);
    expect(approved).toContain("Approved: in force now");
    expect(approved).toContain("Everywhere only");
    expect(approved).not.toContain("signage.zone");
    expect(pending).toContain("Waiting: not in effect");
    expect(pending).toContain("signage.zone");
    // Who it affects is what acceptance would bring about, never what holds now.
    // What holds now, then what would after the decision.
    expect(dom.required("review-affects-accounts").textContent).toContain(
      "What was approved is in force now. Under the wider version, if it's accepted, 0 Accounts would have it.",
    );
    expect(dom.required("review-affects-baseline").textContent).toContain(
      "By default, if it's accepted:",
    );
    // An expansion is never kept switched off.
    expect(dom.query("review-keep")).toBeNull();
  });

  it("counts who it affects, each count apart, none summed, and none of it Accounts or scopes", async () => {
    await dom.render("/settings/access/review/example.boards.edit", reviewer([RETURNED]));
    const affects = plain(dom.required("review-affects").textContent);
    expect(dom.required("review-affects-accounts").textContent).toContain(
      "3 Accounts would have it again if it's turned back on.",
    );
    expect(affects).toContain(
      "access that ended or was removed isn't counted, and doesn't come back",
    );
    expect(plain(dom.required("review-affects-direct").textContent)).toBe(
      "Directly: 2 Accounts, through 2 role assignments, 1 direct grant, 0 automatic grants. Listed in 2 roles.",
    );
    expect(plain(dom.required("review-affects-indirect").textContent)).toBe(
      "Through permissions that include it: 1 more Account, through 1 role assignment, 0 direct grants, 0 automatic grants. In 1 more role.",
    );
    expect(plain(dom.required("review-affects-baseline").textContent)).toBe(
      "By default, once it's on: only people given it.",
    );
    expect(dom.required("review-affects-untyped").textContent).toBe(
      "1 at an area with no recognizable kind.",
    );
    expect(dom.required("review-affects-unowned").textContent).toBe(
      "Kinds of area no installed module provides: example.room.",
    );
    expect(plain(dom.required("review-affects-implied-by").textContent)).toBe(
      "Included by: Manage boards (so it can't start fresh).",
    );
    // Kept but not in effect: only the non-zero counts, behind a disclosure.
    const kept = dom.required("review-affects-ineffective");
    expect(kept.tagName).toBe("DETAILS");
    expect(plain(kept.textContent)).toContain("1 assignment of an archived role");
    expect(plain(kept.textContent)).toContain("1 deactivated Account");
    expect(plain(kept.textContent)).not.toMatch(/\b0 /u);
    // No management to restore: no panel.
    expect(dom.query("review-management")).toBeNull();
  });

  it("shows the access management a decision would restore only when there is some, apart from what is only automatic", async () => {
    const restoring = reviewItem("core.authorization.roles.assign", {
      approved: reviewDeclaration({ description: "Assign roles", moduleVersion: null }),
      hostActions: ["reactivate"],
      kind: "returned",
      managementRestored: {
        accounts: 2,
        grantsManage: { assignments: 0, grants: 1 },
        ineffective: { archivedRoleAssignments: 1, deactivatedAccounts: 0 },
        relationshipOnly: { accounts: 1, grants: 1 },
        rolesAssign: { assignments: 2, grants: 0 },
        scopeTypes: 1,
      },
    });
    await dom.render(
      "/settings/access/review/core.authorization.roles.assign",
      reviewer([restoring]),
    );
    expect(plain(dom.required("review-management-summary").textContent)).toBe(
      "Deciding this also lets 2 Accounts manage roles or access, and give that on to others, in 1 more kind of area.",
    );
    expect(plain(dom.required("review-management-assign").textContent)).toBe(
      "Assigning roles: 2 role assignments and 0 direct grants.",
    );
    expect(plain(dom.required("review-management-grants").textContent)).toBe(
      "Giving access: 0 role assignments and 1 direct grant.",
    );
    expect(plain(dom.required("review-management-relationship").textContent)).toBe(
      "1 more Account would hold it only through 1 automatic grant: they could manage, but never give it on.",
    );
    expect(plain(dom.required("review-management-kept").textContent)).toBe(
      "Kept but not restored: 1 assignment of an archived role.",
    );
  });

  it("says when nothing waits under the name, distinct from a failure", async () => {
    const server = reviewer([RETURNED]);
    await dom.render("/settings/access/review/example.notes.read", server);
    expect(dom.query("review-item-not-found")).not.toBeNull();
    expect(dom.query("review-item-failure")).toBeNull();
    await dom.unmount();
    await dom.render("/settings/access/review/example.notes.read", reviewer("fails"));
    expect(dom.query("review-item-not-found")).toBeNull();
    expect(dom.query("review-item-failure")).not.toBeNull();
  });

  it("drops a late answer for a permission the viewer has moved on from", async () => {
    const server = reviewer([RETURNED, DORMANT]);
    const held = server.hold("/api/v1/permission-reviews/example.boards.edit");
    const { history } = await dom.render("/settings/access/review/example.boards.edit", server);
    history.push("/settings/access/review/example.boards.archive");
    await settle();
    expect(dom.text()).toContain("Archive boards");
    held.release();
    await settle();
    expect(dom.text()).toContain("Archive boards");
    expect(dom.text()).not.toContain("Edit boards");
  });

  it("never shows an Account or a scope, even when an answer carries one", async () => {
    const leaky = {
      ...RETURNED,
      affects: {
        ...RETURNED.affects,
        userId: "u_secret_account",
        scope: "example.board:secret-board",
      },
      scope: "example.board:secret-board",
      userId: "u_secret_account",
      holders: [{ userId: "u_secret_account", scope: "example.board:secret-board" }],
    } as unknown as WireReviewItem;
    await dom.render("/settings/access/review/example.boards.edit", reviewer([leaky]));
    expect(dom.text()).toContain("Edit boards");
    const html = dom.container().innerHTML;
    expect(html).not.toContain("u_secret_account");
    expect(html).not.toContain("secret-board");
    await dom.unmount();
    await dom.render("/settings/access/review", reviewer([leaky]));
    expect(dom.container().innerHTML).not.toContain("u_secret_account");
  });
});

describe("Keep switched off", () => {
  it("is a plain confirmation that sends one empty request, records the decision, and keeps the item listed", async () => {
    const server = reviewer([RETURNED]);
    await dom.render("/settings/access/review/example.boards.edit", server);
    await click(dom.required("review-keep-open"));
    const dialog = dom.required("review-keep-dialog");
    // One question, naming the permission, and what it does.
    expect(plain(dialog.querySelector("h2")?.textContent)).toBe("Keep “Edit boards” switched off?");
    expect(plain(dialog.textContent)).toContain(
      "This records your decision. Nobody's access changes, and your host operator can still turn it back on.",
    );
    expect(plain(dialog.textContent).match(/switched off\?/gu)).toHaveLength(1);
    // A plain confirmation: nothing to type.
    expect(dialog.querySelector("input")).toBeNull();
    expect(server.mutations()).toEqual([]);
    await click(button(dialog, "Keep switched off"));
    const posts = server.to("/api/v1/permission-reviews/example.boards.edit/keep-dormant", "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({});
    expect(dom.query("review-keep-dialog")).toBeNull();
    expect(dom.required("review-kept").textContent).toContain("Your decision is recorded.");
    // Still here, and still offered.
    expect(dom.text()).toContain("Edit boards");
    expect(dom.query("review-keep-open")).not.toBeNull();
    expect(server.mutations()).toHaveLength(1);
  });

  it("is sent once however often Confirm is pressed while it is on its way", async () => {
    const server = reviewer([DORMANT]);
    await dom.render("/settings/access/review/example.boards.archive", server);
    await click(dom.required("review-keep-open"));
    const held = server.hold(/keep-dormant$/u, "POST");
    const confirm = button(dom.required("review-keep-dialog"), "Keep switched off");
    await click(confirm);
    await click(confirm);
    await click(confirm);
    held.release();
    await settle();
    expect(server.to(/keep-dormant$/u, "POST")).toHaveLength(1);
  });

  it("says a failure changed nothing, keeps the dialog, and never tries again by itself", async () => {
    const server = reviewer([DORMANT]);
    await dom.render("/settings/access/review/example.boards.archive", server);
    server.respond = (call) =>
      call.path.endsWith("/keep-dormant")
        ? new Response(JSON.stringify({ code: "PERMISSION_REVIEW_FAILED" }), {
            headers: { "content-type": "application/json" },
            status: 503,
          })
        : undefined;
    await click(dom.required("review-keep-open"));
    await click(button(dom.required("review-keep-dialog"), "Keep switched off"));
    expect(dom.required("review-keep-failure").textContent).toContain("Nothing was changed.");
    await settle(20);
    expect(server.to(/keep-dormant$/u, "POST")).toHaveLength(1);
    expect(dom.query("review-kept")).toBeNull();
  });

  it.each([
    ["PERMISSION_REVIEW_NOT_SUSPENDED", 409, "It isn't switched off any more"],
    ["PERMISSION_REVIEW_NOT_FOUND", 404, ""],
    ["AUTHORIZATION_DENIED", 403, ""],
  ])("reads the item again when the answer is %s, so nothing stale stays on screen", async (code, status, said) => {
    const server = reviewer([DORMANT]);
    await dom.render("/settings/access/review/example.boards.archive", server);
    const reads = () =>
      server.to("/api/v1/permission-reviews/example.boards.archive", "GET").length;
    expect(reads()).toBe(1);
    server.respond = (call) =>
      call.path.endsWith("/keep-dormant") ||
      (status !== 409 && call.path === "/api/v1/permission-reviews/example.boards.archive")
        ? new Response(JSON.stringify({ code }), {
            headers: { "content-type": "application/json" },
            status,
          })
        : undefined;
    await click(dom.required("review-keep-open"));
    await click(button(dom.required("review-keep-dialog"), "Keep switched off"));
    expect(dom.query("review-keep-dialog")).toBeNull();
    expect(reads()).toBe(2);
    expect(server.to(/keep-dormant$/u, "POST")).toHaveLength(1);
    if (status === 409) {
      expect(dom.required("review-item-stale").textContent).toContain(said);
    } else {
      // The item is gone or refused: none of it stays.
      expect(dom.text()).not.toContain("Archive boards");
    }
  });
});

describe("the host commands", () => {
  it("offers exactly the item's host actions, dry run first, the deployment's form first, and the source checkout's under a disclosure", async () => {
    await dom.render("/settings/access/review/core.devices.manage", reviewer([PLATFORM]));
    expect(dom.query("review-host-reactivate")).not.toBeNull();
    expect(dom.query("review-host-start-fresh")).not.toBeNull();
    expect(dom.query("review-host-accept-expansion")).toBeNull();
    const values = (testId: string) => dom.required(testId).querySelector("code")?.textContent;
    expect(values("review-command-reactivate-dry-run")).toBe(
      "docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --permission core.devices.manage --dry-run",
    );
    expect(values("review-command-reactivate")).toBe(
      "docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --permission core.devices.manage",
    );
    expect(values("review-command-start-fresh-dry-run-pnpm")).toBe(
      "pnpm permissions:start-fresh -- --permission core.devices.manage --dry-run",
    );
    // In the order shown: the dry run before the change, the deployment's before the checkout's.
    const commands = dom.required("review-host-reactivate-commands");
    const order = [...commands.querySelectorAll("[data-testid]")].map((node) =>
      node.getAttribute("data-testid"),
    );
    expect(order.indexOf("review-command-reactivate-dry-run")).toBeLessThan(
      order.indexOf("review-command-reactivate"),
    );
    expect(order.indexOf("review-command-reactivate")).toBeLessThan(
      order.indexOf("review-command-reactivate-source"),
    );
    expect(dom.required("review-command-reactivate-source").tagName).toBe("DETAILS");
    expect(commands.tagName).toBe("DETAILS");
    expect(commands.hasAttribute("open")).toBe(false);
    expect(plain(commands.querySelector("summary")?.textContent)).toBe(
      "Turn it back on: commands for your host operator",
    );
    expect(plain(commands.textContent)).toContain("checks the current facts again when it runs");
    expect(dom.required("review-command-reactivate-guide").textContent).toContain(
      "Recovering suspended permission records",
    );
    expect(plain(dom.required("review-host-start-fresh").querySelector("p")?.textContent)).toBe(
      "Start fresh: turns it back on without the access given before. It is removed from 0 roles, so 0 role assignments stop giving it (the assignments themselves stay), and 0 direct grants and 0 automatic grants end.",
    );
    // What it leaves alone (ADR 0093 §4), on demand, in its own commands' disclosure.
    expect(
      dom
        .required("review-host-start-fresh-commands")
        .contains(dom.required("review-start-fresh-unaffected")),
    ).toBe(true);
    expect(plain(dom.required("review-start-fresh-unaffected").textContent)).toBe(
      "Assignments are kept: their roles just no longer include it. Platform owners still have it through their bypass, and a paired display that holds it as its own permission is unaffected.",
    );
    expect(dom.text()).not.toMatch(/nobody has it/iu);
    // Copying is the only control: nothing is run, and no request leaves the page.
    expect(dom.container().querySelectorAll("form")).toHaveLength(0);
  });

  it("offers no command it doesn't list: start fresh absent for an implied permission, accept only for an expansion", async () => {
    await dom.render("/settings/access/review/example.boards.edit", reviewer([RETURNED]));
    expect(dom.query("review-host-reactivate")).not.toBeNull();
    expect(dom.query("review-host-start-fresh")).toBeNull();
    expect(dom.query("review-host-accept-expansion")).toBeNull();
    expect(dom.text()).toContain(
      "Turn it back on: makes the access given before count again, where it is still valid.",
    );
    await dom.unmount();
    await dom.render("/settings/access/review/signage.publish", reviewer([EXPANSION]));
    expect(dom.query("review-host-reactivate")).toBeNull();
    expect(dom.query("review-host-accept-expansion")).not.toBeNull();
    expect(dom.required("review-command-accept-expansion-guide").textContent).toContain(
      "Starting a permission fresh, and accepting an expansion",
    );
  });

  it("says there is nothing to run when the item lists no action, as for a removed module", async () => {
    await dom.render("/settings/access/review/example.boards.archive", reviewer([DORMANT]));
    expect(dom.required("review-no-host-actions").textContent).toBe(
      "There's nothing your host operator can run for it now.",
    );
    expect(dom.container().querySelector(".ek-copy-field")).toBeNull();
    // Still decided in Settings: Keep switched off.
    expect(dom.query("review-keep")).not.toBeNull();
  });
});

describe("the counts", () => {
  it("counts what waits on the landing page, the overview, and System, for a reviewer", async () => {
    const server = reviewer([RETURNED, DORMANT]);
    const { history } = await dom.render("/settings", server);
    expect(plain(dom.required("settings-home-review-count").textContent)).toBe(
      "2 permissions wait for review.",
    );
    history.push("/settings/access");
    await settle();
    expect(dom.required("access-review-count").textContent).toBe("2 wait for a decision");
    history.push("/settings/system");
    await settle();
    expect(dom.required("system-review-count").textContent).toBe("2 permissions wait for review");
    expect(dom.required("system-open-review").getAttribute("href")).toBe("/settings/access/review");
    // The card sits on System's own page (ADR 0130).
    expect(dom.query("settings-section-system")).not.toBeNull();
    // One read per card, never polled.
    await settle(30);
    expect(reviewCalls(server)).toHaveLength(3);
  });

  it("shows nothing waiting as nothing: no landing line, no System card, and the overview says so", async () => {
    const { history } = await dom.render("/settings", reviewer([]));
    expect(dom.query("settings-home-review-count")).toBeNull();
    history.push("/settings/system");
    await settle();
    expect(dom.query("system-review-card")).toBeNull();
    history.push("/settings/access");
    await settle();
    expect(dom.required("access-review-count").textContent).toBe("Nothing waits for a decision");
  });

  it("never shows a failed count as zero", async () => {
    const { history } = await dom.render("/settings", reviewer("fails"));
    expect(dom.required("settings-home-review-failed").textContent).toContain(
      "Couldn't check whether any permissions wait for review.",
    );
    history.push("/settings/access");
    await settle();
    expect(dom.required("access-review-count").textContent).toBe(
      "Couldn't check what waits for a decision.",
    );
    history.push("/settings/system");
    await settle();
    expect(dom.required("system-review-count").textContent).toBe(
      "Couldn't check whether any permissions wait for review.",
    );
    expect(dom.text()).not.toMatch(/\b0 permissions?\b|Nothing waits/u);
  });

  it("counts again after a reload, and shows no card on System without access.review", async () => {
    const server = reviewer([RETURNED]);
    await dom.render("/settings/system", server);
    expect(dom.required("system-review-count").textContent).toBe("1 permission waits for review");
    server.state.reviews.push(DORMANT);
    await dom.unmount();
    await dom.render("/settings/system", server);
    expect(dom.required("system-review-count").textContent).toBe("2 permissions wait for review");
    await dom.unmount();
    const manager = createAccessServer({
      access: MANAGER,
      reviews: [RETURNED],
      sections: ["system"],
    });
    await dom.render("/settings/system", manager);
    expect(dom.query("settings-section-system")).not.toBeNull();
    expect(dom.query("system-review-card")).toBeNull();
    expect(reviewCalls(manager)).toEqual([]);
  });
});

describe("links to the review", () => {
  it("are given to a reviewer from Your access and an inspection, for a permission switched off or waiting", async () => {
    const ownAccess = {
      deactivated: false,
      permissions: [
        {
          allowed: false,
          baseline: "restricted",
          description: "Edit boards",
          nearMisses: [],
          outcome: "pending-review",
          permission: "example.boards.edit",
          registered: true,
          sources: [],
        },
      ],
      userId: "u_viewer",
    };
    const server = reviewer([RETURNED], { ownAccess });
    const { history } = await dom.render("/account/access", server);
    await click(dom.required("access-filter-limited"));
    expect(dom.required("access-entry-review").getAttribute("href")).toBe(
      "/settings/access/review/example.boards.edit",
    );
    await dom.unmount();
    const manager = createAccessServer({ access: { ...MANAGER }, ownAccess });
    await dom.render("/account/access", manager);
    await click(dom.required("access-filter-limited"));
    expect(dom.query("access-entry-review")).toBeNull();
    expect(dom.text()).toContain("Waiting for review");
    void history;
  });
});

describe("links to the review from where a permission waits", () => {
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
  const ACTIVE = catalogEntry("example.boards.view", {
    administrative: false,
    description: "View boards",
    module: { id: "example", name: "Boards" },
  });
  const KEEPERS = {
    archivedAt: null,
    createdAt: "2026-11-01T10:00:00.000Z",
    description: "",
    id: "6f1c2b9a-4d3e-4f5a-8b7c-9d0e1f2a3b4c",
    name: "Board keepers",
    permissions: [SUSPENDED.id, WIDER.id],
    scopeType: null,
    updatedAt: "2026-11-01T10:00:00.000Z",
  };
  const HELPERS = {
    ...KEEPERS,
    id: "7a2d3c0b-5e4f-4a6b-9c8d-0e1f2a3b4c5d",
    name: "Helpers",
    permissions: [],
  };
  const catalog = [...CATALOG, SUSPENDED, WIDER, ACTIVE];
  const asReviewer = (more = {}) =>
    createAccessServer({
      access: { ...MANAGER, ...REVIEWER },
      catalog,
      reviews: [],
      roles: [KEEPERS, HELPERS],
      ...more,
    });
  const asManager = (more = {}) =>
    createAccessServer({
      access: { ...MANAGER, editRoles: true },
      catalog,
      reviews: [],
      roles: [KEEPERS, HELPERS],
      ...more,
    });

  it("from a role's waiting permissions, for a reviewer only", async () => {
    await dom.render(`/settings/access/roles/${KEEPERS.id}`, asReviewer());
    expect(dom.all("role-permission-review").map((link) => link.getAttribute("href"))).toEqual([
      "/settings/access/review/example.boards.archive",
      "/settings/access/review/example.boards.rename",
    ]);
    await dom.unmount();
    const manager = asManager();
    await dom.render(`/settings/access/roles/${KEEPERS.id}`, manager);
    expect(dom.query("role-permission-review")).toBeNull();
    expect(dom.text()).toContain("Waiting for review");
    expect(reviewCalls(manager)).toEqual([]);
  });

  it("from the picker's waiting entries, beside them and never inside their labels, for a reviewer only", async () => {
    await dom.render(`/settings/access/roles/${HELPERS.id}`, asReviewer());
    await click(dom.required("role-add"));
    const links = dom.all("permission-review-link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/settings/access/review/example.boards.archive",
      "/settings/access/review/example.boards.rename",
    ]);
    for (const link of links) expect(link.closest("label")).toBeNull();
    await dom.unmount();
    await dom.render(`/settings/access/roles/${HELPERS.id}`, asManager());
    await click(dom.required("role-add"));
    expect(dom.query("permission-review-link")).toBeNull();
    expect(dom.container().querySelector(".ek-shell-choice__review")).toBeNull();
  });

  it("from a refusal that a permission waits, keeping its message, for a reviewer only", async () => {
    const suspendedAnswer = (call: { path: string; method: string }) =>
      call.method === "POST" && call.path === `/api/v1/roles/${HELPERS.id}/permissions`
        ? new Response(
            JSON.stringify({ code: "ROLE_PERMISSION_NOT_ACTIVE", permission: ACTIVE.id }),
            { headers: { "content-type": "application/json" }, status: 409 },
          )
        : undefined;
    for (const [server, linked] of [
      [asReviewer({ respond: suspendedAnswer }), true],
      [asManager({ respond: suspendedAnswer }), false],
    ] as const) {
      await dom.render(`/settings/access/roles/${HELPERS.id}`, server);
      await click(dom.required("role-add"));
      await click(dom.required(`permission-${ACTIVE.id}`).querySelector("input"));
      await click(button(dom.container(), "Add permission"));
      expect(plain(dom.required("role-add-refused").textContent)).toContain(
        "“View boards” is waiting for review, so it can't be given now.",
      );
      const link = dom.query("role-add-refused-review");
      expect(link?.getAttribute("href") ?? null).toBe(
        linked ? "/settings/access/review/example.boards.view" : null,
      );
      await dom.unmount();
    }
  });

  it("from an unarchive refused because a permission waits, for a reviewer only", async () => {
    const archived = { ...KEEPERS, archivedAt: "2026-11-10T10:00:00.000Z" };
    const refuse = (call: { path: string; method: string }) =>
      call.method === "POST" && call.path.endsWith("/unarchive")
        ? new Response(
            JSON.stringify({ code: "ROLE_PERMISSION_NOT_ACTIVE", permission: SUSPENDED.id }),
            { headers: { "content-type": "application/json" }, status: 409 },
          )
        : undefined;
    for (const [server, linked] of [
      [asReviewer({ respond: refuse, roles: [archived] }), true],
      [asManager({ respond: refuse, roles: [archived] }), false],
    ] as const) {
      await dom.render(`/settings/access/roles/${KEEPERS.id}`, server);
      await click(button(dom.container(), "Unarchive role"));
      await click(button(dom.required("role-unarchive-dialog"), "Unarchive role"));
      // The refusal keeps its own message either way.
      expect(plain(dom.required("role-confirm-failure").textContent)).toContain(
        "is waiting for review, so it can't be given now.",
      );
      expect(dom.query("access-failure-review")?.getAttribute("href") ?? null).toBe(
        linked ? "/settings/access/review/example.boards.archive" : null,
      );
      if (!linked) expect(reviewCalls(server)).toEqual([]);
      await dom.unmount();
    }
  });

  it("from an inspection, for a reviewer only, and nothing is asked for anyone else", async () => {
    const inspected = {
      u_sam: {
        deactivated: false,
        permissions: [
          {
            allowed: false,
            baseline: "restricted",
            description: "Archive boards",
            nearMisses: [],
            outcome: "dormant",
            permission: SUSPENDED.id,
            registered: false,
            sources: [],
          },
        ],
        userId: "u_sam",
      },
    };
    for (const [server, linked] of [
      [asReviewer({ inspected }), true],
      [asManager({ inspected }), false],
    ] as const) {
      await dom.render("/settings/access/accounts/u_sam?tab=effective", server);
      await click(dom.required("inspect-show"));
      await click(dom.required("access-filter-limited"));
      expect(dom.text()).toContain("Switched off: the module it belongs to was removed.");
      expect(dom.query("access-entry-review")?.getAttribute("href") ?? null).toBe(
        linked ? "/settings/access/review/example.boards.archive" : null,
      );
      if (!linked) expect(reviewCalls(server)).toEqual([]);
      await dom.unmount();
    }
  });
});

describe("moving between items", () => {
  it("shows the next item as read, never the decision recorded on the last", async () => {
    const server = reviewer([DORMANT, RETURNED]);
    const { history } = await dom.render("/settings/access/review/example.boards.archive", server);
    await click(dom.required("review-keep-open"));
    await click(button(dom.required("review-keep-dialog"), "Keep switched off"));
    expect(dom.query("review-kept")).not.toBeNull();
    history.push("/settings/access/review/example.boards.edit");
    await settle();
    expect(plain(dom.required("review-item-technical").textContent)).toContain(
      "example.boards.edit",
    );
    expect(dom.text()).toContain("Edit boards");
    expect(dom.text()).not.toContain("Archive boards");
    expect(dom.query("review-kept")).toBeNull();
  });
});

describe("leaving while a decision is on its way", () => {
  it("drops its answer, and nothing more is sent", async () => {
    const server = reviewer([DORMANT]);
    const { history } = await dom.render("/settings/access/review/example.boards.archive", server);
    await click(dom.required("review-keep-open"));
    const held = server.hold(/keep-dormant$/u, "POST");
    await click(button(dom.required("review-keep-dialog"), "Keep switched off"));
    history.push("/settings/access/review");
    await settle();
    held.release();
    await settle(20);
    expect(dom.query("review-kept")).toBeNull();
    expect(dom.query("permission-review")).not.toBeNull();
    expect(server.to(/keep-dormant$/u, "POST")).toHaveLength(1);
  });
});

describe("the review's corrections (review of #293)", () => {
  it("explains each kind present once, above the list, and keeps each item's explanation on its page", async () => {
    const { history } = await dom.render(
      "/settings/access/review",
      reviewer([RETURNED, DORMANT, reviewItem("example.boards.extra", { kind: "dormant" })]),
    );
    const legend = dom.required("review-legend");
    expect(dom.all("review-legend")).toHaveLength(1);
    // Only the kinds present, each once.
    expect(dom.query("review-legend-expansion")).toBeNull();
    expect(plain(dom.required("review-legend-dormant").textContent)).toBe(
      "•Switched offNo longer declared by the installed software. Access given before is kept, and gives nothing.",
    );
    expect(plain(dom.required("review-legend-returned").textContent)).toBe(
      "iCame backDeclared again. Access given before stays off until your host operator turns it back on.",
    );
    expect(legend.tagName).toBe("DL");
    // No card repeats it.
    for (const card of dom.all("review-card")) {
      expect(plain(card.textContent)).not.toMatch(/declared|kept|host operator/u);
    }
    // The page's introduction says what waits, without claiming what holds.
    expect(dom.text()).toContain(
      "Permissions that changed with the installed software, and wait for a decision.",
    );
    expect(dom.text()).not.toContain("Nothing waiting here gives anyone access");
    history.push("/settings/access/review/example.boards.archive");
    await settle();
    expect(dom.required("review-item-sentence").textContent).toBe(
      "The installed software no longer declares it. Access given before is kept on record, and gives nothing. If that was intended, nothing needs doing.",
    );
  });

  it("explains an expansion's present and pending access apart, in the legend", async () => {
    await dom.render("/settings/access/review", reviewer([EXPANSION]));
    expect(plain(dom.required("review-legend-expansion").textContent)).toBe(
      "iAsks for moreAn update declares more. What was approved stays in force, and the wider version waits.",
    );
  });

  it("describes a switched-off permission accurately whether its module was removed or an installed version stopped declaring it", async () => {
    // A removed module's permission, and one an installed module no longer declares: the review
    // can't tell them apart, and neither is said to be a removal.
    const removed = reviewItem("chores.tasks.edit", {
      approved: reviewDeclaration({ description: "Edit the chore rota" }),
      kind: "dormant",
    });
    const undeclared = reviewItem("example.boards.legacy", {
      approved: reviewDeclaration({ description: "Use legacy boards" }),
      kind: "dormant",
    });
    const server = reviewer([removed, undeclared, RETURNED]);
    const { history } = await dom.render("/settings/access/review/chores.tasks.edit", server);
    const sentence = () => dom.required("review-item-sentence").textContent;
    const accurate =
      "The installed software no longer declares it. Access given before is kept on record, and gives nothing. If that was intended, nothing needs doing.";
    expect(sentence()).toBe(accurate);
    history.push("/settings/access/review/example.boards.legacy");
    await settle();
    expect(sentence()).toBe(accurate);
    // A switched-off permission is information, never a fault.
    expect(dom.required("review-item-summary").querySelector(".ek-badge")?.className).toMatch(
      /neutral/u,
    );
    history.push("/settings/access/review/example.boards.edit");
    await settle();
    expect(sentence()).toBe(
      "It's declared again, and waits for recovery. Access given before is kept, and stays off until your host operator turns it back on.",
    );
    expect(dom.text()).not.toMatch(/module was removed|module returned/iu);
  });

  it("says nothing waits in words that don't assume a module was removed", async () => {
    await dom.render("/settings/access/review", reviewer([]));
    expect(plain(dom.required("review-empty").textContent)).toBe(
      "Nothing to review. When the installed software stops declaring a permission, declares it again, or asks for more, it appears here.",
    );
  });

  it.each([
    ["an upper-case module id", "Example"],
    ["an empty module id", ""],
    ["a module id with a dot", "example.boards"],
    ["a module id with a colon", ":platform"],
    ["a module id with a hidden character", "exam​ple"],
    ["a module id with a control character", "exam\u0007ple"],
    ["a module id that isn't text", 7],
  ])("refuses the whole answer with %s: no card, no count, no command", async (_what, moduleId) => {
    const bad = { ...RETURNED, moduleId } as unknown as WireReviewItem;
    const server = reviewer([DORMANT, bad]);
    const { history } = await dom.render("/settings/access/review", server);
    expect(dom.query("review-card")).toBeNull();
    expect(dom.query("review-legend")).toBeNull();
    expect(dom.required("review-failure").textContent).toContain("couldn't be read");
    history.push("/settings/access/review/example.boards.edit");
    await settle();
    expect(dom.query("review-what-changed")).toBeNull();
    expect(dom.container().querySelector(".ek-copy-field")).toBeNull();
    expect(dom.required("review-item-failure").textContent).toContain("couldn't be read");
    history.push("/settings/access");
    await settle();
    expect(dom.required("access-review-count").textContent).toBe(
      "Couldn't check what waits for a decision.",
    );
  });

  it("keeps Platform's group apart from a module whose id is platform", async () => {
    const errors = vi.spyOn(console, "error");
    const module = reviewItem("platform.things.edit", {
      approved: reviewDeclaration({ description: "Edit platform things" }),
      moduleId: "platform",
    });
    await dom.render("/settings/access/review", reviewer([PLATFORM, module]));
    expect(
      dom.all("review-group").map((group) => plain(group.querySelector("h2")?.textContent)),
    ).toEqual(["platform", "Platform"]);
    expect(dom.all("review-card")).toHaveLength(2);
    expect(errors.mock.calls.some((call) => String(call[0]).includes("same key"))).toBe(false);
  });

  it.each([
    ["PERMISSION_REVIEW_NOT_SUSPENDED", 409],
    ["AUTHORIZATION_DENIED", 403],
  ])("stops showing the item and its actions as soon as a decision is answered %s, before the item is read again", async (code, status) => {
    const server = reviewer([DORMANT]);
    await dom.render("/settings/access/review/example.boards.archive", server);
    expect(dom.query("review-keep-open")).not.toBeNull();
    const path = "/api/v1/permission-reviews/example.boards.archive";
    // What the page shows at the very moment it asks for the item again: the replacement request is
    // sent from the render that follows the answer.
    let atReread: { keep: boolean; item: boolean; stale: boolean } | undefined;
    // The replacement is answered only when the test lets it: a delayed replacement response.
    let release: () => void = () => undefined;
    const replacement = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    });
    server.respond = (call) => {
      if (call.path.endsWith("/keep-dormant")) {
        return new Response(JSON.stringify({ code }), {
          headers: { "content-type": "application/json" },
          status,
        });
      }
      if (call.method === "GET" && call.path === path && atReread === undefined) {
        // Recorded as the request is made, from the render that follows the decision's answer.
        atReread = {
          item: dom.query("review-what-changed") !== null || dom.text().includes("Archive boards"),
          keep: dom.query("review-keep-open") !== null,
          stale: dom.query("review-item-stale") !== null,
        };
        return replacement;
      }
      return undefined;
    };
    await click(dom.required("review-keep-open"));
    await click(button(dom.required("review-keep-dialog"), "Keep switched off"));
    // The replacement is still on its way: nothing of the old item, and no action on it.
    expect(dom.query("review-keep-open")).toBeNull();
    expect(dom.query("review-what-changed")).toBeNull();
    expect(dom.text()).not.toContain("Archive boards");
    expect(dom.query("review-item-stale")).not.toBeNull();
    expect(atReread).toEqual({ item: false, keep: false, stale: true });
    release();
    await settle();
  });
});
