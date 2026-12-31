import { describe, expect, it } from "vitest";
import type { PermissionReviewItem } from "../src/authorization/index.js";
import {
  permissionReviewCheck,
  permissionReviewLinkOrigin,
  permissionReviewPath,
  skippedPermissionReviewCheck,
  unreadablePermissionReviewCheck,
} from "../src/diagnostics/permission-review-check.js";

/**
 * Doctor's `permissions.review` (task 19d, ADR 0097 design §10): its lines, its status, and its
 * links, from the review's own items. Information only, and never a description, a scope type, an
 * `implies` target, an Account, or a count of holders.
 */

const SECRET_DESCRIPTION = "Secret description of boards";
const SECRET_SCOPE_TYPE = "secret.scopetype";
const SECRET_IMPLIED = "secret.implied";

/** A full review item, carrying everything Doctor must not print. */
function item(
  permission: string,
  kind: PermissionReviewItem["kind"],
  hostActions: PermissionReviewItem["hostActions"],
  moduleId: string | null = permission.split(".")[0] ?? null,
): PermissionReviewItem {
  const declaration = {
    baseline: "restricted" as const,
    description: SECRET_DESCRIPTION,
    implies: [SECRET_IMPLIED],
    moduleVersion: "1.0.0",
    relationshipGrantable: false,
    scopeTypes: [SECRET_SCOPE_TYPE],
  };
  const holders = { accounts: 7, assignments: 8, grants: 9, relationshipGrants: 10 };
  return {
    affects: {
      accounts: 7,
      baseline: "restricted",
      direct: holders,
      indirect: holders,
      ineffective: {
        archivedRoleAssignments: 11,
        deactivatedAccounts: 12,
        relationshipNotApproved: 13,
        scopeTypeNotAccepted: 14,
        throughSuspended: 15,
      },
      references: { assignments: 16, grants: 17, relationshipGrants: 18 },
      roles: { direct: 19, indirect: 20 },
      untypedScopes: 21,
    },
    approved: declaration,
    changes: null,
    current: null,
    hostActions,
    impliedBy: ["secret.including"],
    kind,
    managementRestored: {
      accounts: 22,
      grantsManage: { assignments: 23, grants: 24 },
      ineffective: { archivedRoleAssignments: 25, deactivatedAccounts: 26 },
      relationshipOnly: { accounts: 27, grants: 28 },
      rolesAssign: { assignments: 29, grants: 30 },
      scopeTypes: 31,
    },
    moduleId,
    pending: kind === "expansion" ? declaration : null,
    permission,
    registered: kind !== "dormant",
    scopeTypesWithoutOwner: ["secret.unowned"],
    state: kind === "dormant" ? "dormant" : kind === "returned" ? "pending_review" : "active",
  } as unknown as PermissionReviewItem;
}

const DORMANT = item("example.boards.edit", "dormant", []);
const RETURNED = item("signage.publish", "returned", ["reactivate", "start-fresh"]);
const EXPANSION = item("example.boards.view", "expansion", ["accept-expansion"]);
const ORIGIN = "https://dash.example.org";

describe("permissions.review", () => {
  it("passes with nothing waiting, and says so", () => {
    expect(permissionReviewCheck([], { origin: ORIGIN })).toEqual({
      details: ["Nothing waits for review."],
      id: "permissions.review",
      status: "pass",
      summary: "Permission review: nothing waiting",
    });
  });

  it("gives each kind its line: kind, id, module, the first host command by script, and the link", () => {
    const check = permissionReviewCheck([DORMANT, RETURNED, EXPANSION], { origin: ORIGIN });
    expect(check.status).toBe("pass");
    expect(check.summary).toBe("Permission review: 3 waiting (information only)");
    expect(check.details).toEqual([
      "1 dormant, 1 returned, 1 expansion. Information only: none of these affects readiness.",
      "dormant example.boards.edit: module example: no longer declared — https://dash.example.org/settings/access/review/example.boards.edit",
      "returned signage.publish: module signage: declared again, waiting for recovery — host: permission-records.js --reactivate --permission signage.publish — https://dash.example.org/settings/access/review/signage.publish",
      "expansion example.boards.view: module example: wider declaration pending — host: permission-records.js --accept-expansion --permission example.boards.view — https://dash.example.org/settings/access/review/example.boards.view",
    ]);
  });

  it("names Core's own permissions by the platform version", () => {
    const check = permissionReviewCheck(
      [
        item("core.devices.manage", "dormant", [], null),
        item("core.audit.read", "returned", ["reactivate"], null),
        item("core.modules.manage", "expansion", [], null),
      ],
      { origin: undefined },
    );
    expect(check.details.slice(1, 4)).toEqual([
      "dormant core.devices.manage: platform: no longer declared — /settings/access/review/core.devices.manage",
      "returned core.audit.read: platform: declared again, waiting for recovery — host: permission-records.js --reactivate --permission core.audit.read — /settings/access/review/core.audit.read",
      "expansion core.modules.manage: platform: wider declaration pending — /settings/access/review/core.modules.manage",
    ]);
  });

  it("says the same of a removed module's permission and one an installed module no longer declares", () => {
    // The review can't tell them apart: neither line says a module was removed.
    const check = permissionReviewCheck(
      [item("chores.tasks.edit", "dormant", []), item("example.boards.legacy", "dormant", [])],
      { origin: undefined },
    );
    expect(check.details.slice(1, 3)).toEqual([
      "dormant chores.tasks.edit: module chores: no longer declared — /settings/access/review/chores.tasks.edit",
      "dormant example.boards.legacy: module example: no longer declared — /settings/access/review/example.boards.legacy",
    ]);
    expect(check.details.join("\n")).not.toMatch(/removed|returned/u);
    expect(check.status).toBe("pass");
  });

  it("counts several of one kind, and only the kinds that wait", () => {
    const check = permissionReviewCheck(
      [DORMANT, item("example.boards.archive", "dormant", []), RETURNED],
      { origin: ORIGIN },
    );
    expect(check.summary).toBe("Permission review: 3 waiting (information only)");
    expect(check.details[0]).toBe(
      "2 dormant, 1 returned. Information only: none of these affects readiness.",
    );
  });

  it("gives a dormant permission with no host action only its link", () => {
    const [, line] = permissionReviewCheck([DORMANT], { origin: ORIGIN }).details;
    expect(line).not.toContain("host:");
    expect(line).not.toContain("permission-records.js");
  });

  it("links relatively without an accepted Dashboard origin, and says so", () => {
    const check = permissionReviewCheck([RETURNED], { origin: undefined });
    expect(check.details[1]).toMatch(/ — \/settings\/access\/review\/signage\.publish$/u);
    expect(check.details.at(-1)).toBe(
      "Links are relative to the Dashboard: EKKLESIA_DASHBOARD_ORIGIN is not set to an origin the API accepts.",
    );
    expect(check.status).toBe("pass");
  });

  it("prints no description, scope type, implied or including permission, or count of holders", () => {
    const output = JSON.stringify(
      permissionReviewCheck([DORMANT, RETURNED, EXPANSION], { origin: ORIGIN }),
    );
    for (const secret of [
      SECRET_DESCRIPTION,
      SECRET_SCOPE_TYPE,
      SECRET_IMPLIED,
      "secret.including",
      "secret.unowned",
      "u_",
      "select ",
    ]) {
      expect(output).not.toContain(secret);
    }
    // No number but the per-kind counts and the total.
    expect(output.match(/\d+/gu)?.filter((value) => !["1", "3"].includes(value))).toEqual([]);
  });

  it("prints nothing of a record whose ids aren't the contract's: no line, command, or link", () => {
    // The records are written by the runtime role, which the API runs as: an id is never trusted.
    const planted = [
      item("x.y; rm -rf ~ #", "returned", ["reactivate"]),
      item("example.ok\u001b[31m", "returned", ["reactivate"]),
      item("--dry-run", "dormant", []),
      item("example.boards.view", "expansion", ["accept-expansion"], "ex ample$(id)"),
    ];
    const check = permissionReviewCheck([...planted, RETURNED], { origin: ORIGIN });
    expect(check.status).toBe("pass");
    expect(check.summary).toBe("Permission review: 5 waiting (information only)");
    const text = check.details.join("\n");
    for (const fragment of [
      "rm -rf",
      "\u001b",
      "--dry-run",
      "$(id)",
      "ex ample",
      "example.boards.view",
    ]) {
      expect(text).not.toContain(fragment);
    }
    expect(check.details).toContain(
      "4 more waiting permissions have records whose identifier isn't valid, so they are not shown here.",
    );
    // The valid one is printed as usual.
    expect(text).toContain("permission-records.js --reactivate --permission signage.publish");
    expect(
      permissionReviewCheck([planted[0] as PermissionReviewItem], { origin: undefined }).details,
    ).toContain(
      "1 more waiting permission has a record whose identifier isn't valid, so it is not shown here.",
    );
  });

  it("is skipped, sanitized, and never a count, when it can't be read", () => {
    expect(unreadablePermissionReviewCheck()).toEqual({
      details: [
        "The permission records could not be read safely, so what waits for review is unknown.",
      ],
      id: "permissions.review",
      status: "skipped",
      summary: "Permission review skipped",
    });
    expect(skippedPermissionReviewCheck("A successful PostgreSQL connection is required.")).toEqual(
      {
        details: ["A successful PostgreSQL connection is required."],
        id: "permissions.review",
        status: "skipped",
        summary: "Permission review skipped",
      },
    );
    expect(JSON.stringify(unreadablePermissionReviewCheck())).not.toMatch(/\b0\b|nothing/iu);
  });

  it("links to the review's one address for each permission", () => {
    expect(permissionReviewPath("example.boards.edit")).toBe(
      "/settings/access/review/example.boards.edit",
    );
  });
});

describe("the Dashboard origin Doctor links to", () => {
  const identity = {
    baseUrl: "https://api.example.org",
    environment: "production" as const,
    secret: "correct-horse-battery-staple-0123456789",
    trustedOrigins: ["https://dash.example.org"],
  };

  it("is the explicitly configured one, when the API would accept it", () => {
    expect(
      permissionReviewLinkOrigin({ ...identity, dashboardOrigin: "https://dash.example.org" }),
    ).toBe("https://dash.example.org");
    // Configured as the API's own origin is still explicit, and accepted.
    expect(
      permissionReviewLinkOrigin({ ...identity, dashboardOrigin: "https://api.example.org" }),
    ).toBe("https://api.example.org");
  });

  it("is none when it isn't configured: never inferred from the API's or identity's origin", () => {
    expect(permissionReviewLinkOrigin(identity)).toBeUndefined();
    expect(permissionReviewLinkOrigin({ ...identity, dashboardOrigin: "" })).toBeUndefined();
    expect(permissionReviewLinkOrigin({ ...identity, dashboardOrigin: "   " })).toBeUndefined();
    expect(permissionReviewLinkOrigin(undefined)).toBeUndefined();
  });

  it("is none when it is untrusted", () => {
    expect(
      permissionReviewLinkOrigin({ ...identity, dashboardOrigin: "https://elsewhere.example.org" }),
    ).toBeUndefined();
  });

  it.each([
    ["not an origin", "dash.example.org"],
    ["not canonical", "https://dash.example.org/"],
    ["with a path", "https://dash.example.org/settings"],
    ["insecure in production", "http://dash.example.org"],
    ["loopback in production", "https://localhost"],
  ])("is none when it is %s, even when listed as trusted", (_what, dashboardOrigin) => {
    expect(
      permissionReviewLinkOrigin({
        ...identity,
        dashboardOrigin,
        trustedOrigins: [...identity.trustedOrigins, dashboardOrigin],
      }),
    ).toBeUndefined();
  });

  it("is none when the identity configuration the API would start with is invalid", () => {
    expect(
      permissionReviewLinkOrigin({
        ...identity,
        dashboardOrigin: "https://dash.example.org",
        secret: "short",
      }),
    ).toBeUndefined();
  });
});
