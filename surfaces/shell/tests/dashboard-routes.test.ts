// @vitest-environment node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_SECTIONS,
  accountStatusFromSearch,
  accountsPath,
  DASHBOARD_PLATFORM_PAGES,
  DISCOVER_CHILD_VIEWS,
  DISCOVER_VIEWS,
  dashboardPath,
  dashboardPathReturningTo,
  HOST_NAMESPACES,
  parseDashboardPath,
  parseModuleRoute,
  returnTargetFromSearch,
  SETTINGS_SECTION_ALIASES,
  SETTINGS_SECTIONS,
} from "../src/dashboard-routes.js";
import { parseReturnTarget } from "../src/return-target.js";

const packageDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

describe("the Dashboard's own top-level pages", () => {
  it("are exactly Settings and Account, frozen", () => {
    expect(Object.isFrozen(DASHBOARD_PLATFORM_PAGES)).toBe(true);
    expect(DASHBOARD_PLATFORM_PAGES).toEqual(["settings", "account"]);
  });
});

describe("parseDashboardPath", () => {
  it("makes the root the Overview", () => {
    expect(parseDashboardPath("/")).toEqual({ kind: "overview" });
  });

  it("names a module page by its id at the top level, tolerating one trailing slash", () => {
    expect(parseDashboardPath("/signage")).toEqual({
      kind: "module",
      moduleId: "signage",
      path: "",
    });
    expect(parseDashboardPath("/signage/")).toEqual({
      kind: "module",
      moduleId: "signage",
      path: "",
    });
    expect(parseDashboardPath("/people")).toEqual({ kind: "module", moduleId: "people", path: "" });
  });

  it("decodes a percent-encoded segment, so an id is compared as the server spells it", () => {
    expect(parseDashboardPath("/sign%61ge")).toEqual({
      kind: "module",
      moduleId: "signage",
      path: "",
    });
  });

  it("never reads a platform page as a module page", () => {
    expect(parseDashboardPath("/settings")).toEqual({ kind: "settings" });
    expect(parseDashboardPath("/account")).toEqual({ kind: "account" });
  });

  it("reads the account area: the account page and its personal settings pages (ADR 0062)", () => {
    expect(parseDashboardPath("/account")).toEqual({ kind: "account" });
    expect(parseDashboardPath("/account/")).toEqual({ kind: "account" });
    expect(parseDashboardPath("/account/appearance")).toEqual({
      kind: "account-section",
      section: "appearance",
    });
    expect(parseDashboardPath("/account/appearance/")).toEqual({
      kind: "account-section",
      section: "appearance",
    });
    expect(dashboardPath({ kind: "account" })).toBe("/account");
    expect(dashboardPath({ kind: "account-section", section: "appearance" })).toBe(
      "/account/appearance",
    );
    // Your access (ADR 0097 design §3.13).
    expect(parseDashboardPath("/account/access")).toEqual({
      kind: "account-section",
      section: "access",
    });
    expect(dashboardPath({ kind: "account-section", section: "access" })).toBe("/account/access");
    expect(ACCOUNT_SECTIONS).toEqual(["appearance", "access"]);
    for (const pathname of [
      "/account/profile",
      "/account/appearance/extra",
      "/account/Appearance",
      "/account//appearance",
      "/accounts",
    ]) {
      expect(parseDashboardPath(pathname), pathname).toEqual(
        pathname === "/accounts"
          ? { kind: "module", moduleId: "accounts", path: "" }
          : { kind: "not-found" },
      );
    }
  });

  it("treats every other shape as not found rather than guessing", () => {
    for (const pathname of [
      "",
      "//",
      "//signage",
      "/signage//",
      "/signage/a//b",
      "/%E0%A4%A",
      // The host's non-Dashboard namespaces are never pages, however deep (ADR 0063).
      "/api",
      "/api/v1/principal",
      "/assets/ekklesia-dashboard/app.js",
      "/display/signage",
      // Deeper Settings pages are reserved for later (ADR 0061).
      "/settings/devices/add",
      "/settings/signage/timelines",
      "/settings//signage",
      "signage",
    ]) {
      expect(parseDashboardPath(pathname), pathname).toEqual({ kind: "not-found" });
    }
  });
});

describe("Settings routes (ADR 0061)", () => {
  it("names exactly the platform's own Settings sections, frozen", () => {
    expect(Object.isFrozen(SETTINGS_SECTIONS)).toBe(true);
    expect(SETTINGS_SECTIONS).toEqual([
      "branding",
      "email",
      "accounts",
      "access",
      "devices",
      "navigation",
      "discover",
      "system",
    ]);
    expect(Object.isFrozen(DISCOVER_VIEWS)).toBe(true);
    expect(DISCOVER_VIEWS).toEqual(["browse", "installed"]);
  });

  it("has a landing page of its own, tolerating one trailing slash", () => {
    expect(parseDashboardPath("/settings")).toEqual({ kind: "settings" });
    expect(parseDashboardPath("/settings/")).toEqual({ kind: "settings" });
  });

  it("reads each platform section, and nothing else, as a platform section", () => {
    for (const section of ["branding", "email", "devices", "system"] as const) {
      expect(parseDashboardPath(`/settings/${section}`), section).toEqual({
        kind: "settings-section",
        section,
      });
    }
  });

  it("still reads the earlier /settings/displays, as Devices, which the shell respells (ADR 0138)", () => {
    for (const earlier of ["/settings/displays", "/settings/displays/"]) {
      expect(parseDashboardPath(earlier)).toEqual({ kind: "settings-section", section: "devices" });
    }
    expect(parseDashboardPath("/settings/displays/add")).toEqual({ kind: "not-found" });
  });

  it("reads one device's page, by an id only the server makes (ADR 0138 §1)", () => {
    const deviceId = "0e7f4f0a-8c1e-4f0e-9b7e-2a5b1c3d4e5f";
    const route = { deviceId, kind: "device" } as const;
    expect(parseDashboardPath(`/settings/devices/${deviceId}`)).toEqual(route);
    expect(parseDashboardPath(`/settings/devices/${deviceId}/`)).toEqual(route);
    expect(dashboardPath(route)).toBe(`/settings/devices/${deviceId}`);
    for (const pathname of [
      `/settings/devices/${deviceId.toUpperCase()}`,
      `/settings/devices/${deviceId}/history`,
      "/settings/devices/rooms",
      "/settings/devices/%2E%2E",
      "/settings/devices//",
    ]) {
      expect(parseDashboardPath(pathname), pathname).toEqual({ kind: "not-found" });
    }
  });

  it("still reads the earlier /settings/general, as Branding, which the shell respells (ADR 0129)", () => {
    expect(Object.isFrozen(SETTINGS_SECTION_ALIASES)).toBe(true);
    expect(SETTINGS_SECTION_ALIASES).toEqual({ displays: "devices", general: "branding" });
    expect(parseDashboardPath("/settings/general")).toEqual({
      kind: "settings-section",
      section: "branding",
    });
    expect(parseDashboardPath("/settings/general/")).toEqual({
      kind: "settings-section",
      section: "branding",
    });
    expect(dashboardPath(parseDashboardPath("/settings/general") as never)).toBe(
      "/settings/branding",
    );
    // Only the section's own address: nothing beneath it, and no module of that name.
    expect(parseDashboardPath("/settings/general/name")).toEqual({ kind: "not-found" });
    // An inherited property name is no alias.
    expect(parseDashboardPath("/settings/constructor")).toEqual({
      kind: "module-settings",
      moduleId: "constructor",
    });
  });

  it("reads Discover's own page at /settings/discover, and Installed beneath it", () => {
    expect(DISCOVER_CHILD_VIEWS).toEqual(["installed"]);
    // Discover itself is where modules are found and installed (ADR 0064): one canonical address.
    expect(parseDashboardPath("/settings/discover")).toEqual({ kind: "discover", view: "browse" });
    expect(parseDashboardPath("/settings/discover/")).toEqual({ kind: "discover", view: "browse" });
    expect(dashboardPath({ kind: "discover", view: "browse" })).toBe("/settings/discover");
    for (const view of DISCOVER_CHILD_VIEWS) {
      expect(parseDashboardPath(`/settings/discover/${view}`), view).toEqual({
        kind: "discover",
        view,
      });
      expect(dashboardPath({ kind: "discover", view }), view).toBe(`/settings/discover/${view}`);
    }
    for (const pathname of [
      "/settings/discover/catalog",
      "/settings/discover/browse/signage",
      "/settings/discover/installed/signage",
      "/settings/discover/updates/signage",
      "/settings/discover//",
    ]) {
      expect(parseDashboardPath(pathname), pathname).toEqual({ kind: "not-found" });
    }
  });

  it("still reads the earlier /settings/discover/browse, only as an alias the shell respells", () => {
    // A bookmark from before ADR 0064 keeps working: it reads as Discover's own page, whose one
    // canonical spelling is `/settings/discover`, so the shell replaces it in place.
    expect(parseDashboardPath("/settings/discover/browse")).toEqual({
      kind: "discover",
      view: "browse",
    });
    expect(dashboardPath(parseDashboardPath("/settings/discover/browse") as never)).toBe(
      "/settings/discover",
    );
  });

  it("still reads the earlier /settings/discover/updates, as Installed, which the shell respells (ADR 0127)", () => {
    expect(parseDashboardPath("/settings/discover/updates")).toEqual({
      kind: "discover",
      view: "installed",
    });
    expect(dashboardPath(parseDashboardPath("/settings/discover/updates") as never)).toBe(
      "/settings/discover/installed",
    );
  });

  it("reads every other name as a module's settings — never under /settings/modules/", () => {
    expect(parseDashboardPath("/settings/signage")).toEqual({
      kind: "module-settings",
      moduleId: "signage",
    });
    expect(parseDashboardPath("/settings/sign%61ge/")).toEqual({
      kind: "module-settings",
      moduleId: "signage",
    });
    expect(parseDashboardPath("/settings/modules/signage")).toEqual({ kind: "not-found" });
    // `modules` is no longer a platform section, so it is simply a module id like any other.
    expect(parseDashboardPath("/settings/modules")).toEqual({
      kind: "module-settings",
      moduleId: "modules",
    });
  });

  it("reads a reserved section without a page as not found: never a module's settings, never a denial (ADR 0097 §15)", () => {
    // Every reserved section has its page (Accounts with task 19c, Permission review with 19d); what
    // remains not found is an address beneath them that names no page.
    for (const path of [
      "/settings/accounts/0f3c9a12/extra",
      "/settings/accounts//",
      "/settings/access/accounts//",
      "/settings/access/review/example.boards.edit/extra",
      "/settings/access/review//",
      "/settings/access/accounts",
      "/settings/access/roles/not-a-role",
      "/settings/access/roles/new/extra",
      "/settings/access/anything",
    ]) {
      expect(parseDashboardPath(path), path).toEqual({ kind: "not-found" });
    }
  });

  it("reads Permission review and one permission waiting for it (ADR 0097 design §3.14)", () => {
    expect(parseDashboardPath("/settings/access/review")).toEqual({ kind: "access-review" });
    expect(parseDashboardPath("/settings/access/review/example.boards.edit")).toEqual({
      kind: "access-review-item",
      permissionId: "example.boards.edit",
    });
    expect(parseDashboardPath("/settings/access/review/core.authorization.roles.manage")).toEqual({
      kind: "access-review-item",
      permissionId: "core.authorization.roles.manage",
    });
    expect(dashboardPath({ kind: "access-review" })).toBe("/settings/access/review");
    expect(dashboardPath({ kind: "access-review-item", permissionId: "example.boards.edit" })).toBe(
      "/settings/access/review/example.boards.edit",
    );
    // A segment is matched as it is: one that needs decoding, or that isn't a permission id by the
    // contract's grammar, names no permission.
    for (const path of [
      "/settings/access/review/example%2Eboards.edit",
      "/settings/access/review/example%2eboards%2eedit",
      "/settings/access/review/Example.boards.edit",
      "/settings/access/review/example",
      "/settings/access/review/-example.boards",
      "/settings/access/review/example..boards",
      "/settings/access/review/example.boards.",
      "/settings/access/review/example.boards edit",
      "/settings/access/review/example.boards%20edit",
      "/settings/access/review/example.boards;id",
      "/settings/access/review/example.boards$x",
      `/settings/access/review/a.${"b".repeat(159)}`,
      "/settings/access/review/example.boards.edit//",
      "/settings/access/review/example.boards.edit/extra",
    ]) {
      expect(parseDashboardPath(path), path).toEqual({ kind: "not-found" });
    }
    // One trailing slash is tolerated, as everywhere, and respelled by the shell.
    expect(parseDashboardPath("/settings/access/review/example.boards.edit/")).toEqual({
      kind: "access-review-item",
      permissionId: "example.boards.edit",
    });
    // The longest id the contract allows is a page, and no link is ever built to anything else.
    const longest = `a.${"b".repeat(158)}`;
    expect(parseDashboardPath(`/settings/access/review/${longest}`)).toEqual({
      kind: "access-review-item",
      permissionId: longest,
    });
    for (const invalid of ["example", "Example.boards", "-x.y", "a.b c", "a.b/../c", "a.b%2Fc"]) {
      expect(
        () => dashboardPath({ kind: "access-review-item", permissionId: invalid }),
        invalid,
      ).toThrow(TypeError);
    }
    // A review item is a page to come back to, like any other.
    expect(parseReturnTarget("/settings/access/review/example.boards.edit")).toEqual({
      kind: "access-review-item",
      permissionId: "example.boards.edit",
    });
    expect(parseReturnTarget("/settings/access/review")).toEqual({ kind: "access-review" });
    expect(parseReturnTarget("/settings/access/review/example%2Eboards.edit")).toBeUndefined();
  });

  it("reads Roles & Access and the pages beneath it (ADR 0097 design §2.1)", () => {
    const role = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    for (const [path, route] of [
      ["/settings/access", { kind: "settings-section", section: "access" }],
      ["/settings/access/roles", { kind: "access-roles" }],
      ["/settings/access/roles/new", { kind: "access-role-new" }],
      [`/settings/access/roles/${role}`, { kind: "access-role", roleId: role }],
      ["/settings/access/accounts/u_sam", { accountId: "u_sam", kind: "access-account" }],
      ["/settings/access/accounts/~/YS9i", { accountId: "a/b", kind: "access-account" }],
      ["/settings/access/accounts/~/Lg", { accountId: ".", kind: "access-account" }],
    ] as const) {
      expect(parseDashboardPath(path), path).toEqual(route);
      expect(dashboardPath(route as never), path).toBe(path);
    }
    // An Account id outside the contract's bounds names no Account; nothing deeper is a page.
    for (const path of [
      `/settings/access/accounts/~/${"A".repeat(684)}`,
      "/settings/access/accounts/~/Lh",
      "/settings/access/accounts/~/dV9zYW0",
    ]) {
      expect(parseDashboardPath(path), path).toEqual({
        kind: "account-link",
        page: "access-account",
        reason: "invalid",
      });
    }
    expect(parseDashboardPath("/settings/access/accounts/u_sam/extra")).toEqual({
      kind: "not-found",
    });
  });

  it("reads Accounts and one Account's details, plain or encoded (ADR 0097 design §2.1, ADR 0100 §8)", () => {
    for (const [path, route] of [
      ["/settings/accounts", { kind: "settings-section", section: "accounts" }],
      ["/settings/acc%6Funts", { kind: "settings-section", section: "accounts" }],
      ["/settings/accounts/", { kind: "settings-section", section: "accounts" }],
      ["/settings/accounts/u_sam", { accountId: "u_sam", kind: "account-details" }],
      ["/settings/accounts/u_sam/", { accountId: "u_sam", kind: "account-details" }],
      ["/settings/accounts/Lg", { accountId: "Lg", kind: "account-details" }],
      ["/settings/accounts/-rf", { accountId: "-rf", kind: "account-details" }],
      ["/settings/accounts/~/Lg", { accountId: ".", kind: "account-details" }],
      ["/settings/accounts/~/YS9i", { accountId: "a/b", kind: "account-details" }],
      ["/settings/accounts/~/Okxn", { accountId: ":Lg", kind: "account-details" }],
      ["/settings/accounts/~/77u_YQ", { accountId: "\ufeffa", kind: "account-details" }],
    ] as const) {
      expect(parseDashboardPath(path), path).toEqual(route);
    }
    // Every identifier has one canonical path, which reads back as exactly itself.
    for (const accountId of [
      "u_sam",
      "Lg",
      ".",
      "..",
      "a/b",
      ":Lg",
      "o'brien $x",
      "\u00a0a",
      "\ufeffa",
      "a?b",
      "a#b",
      "a b",
      "a+b",
      "%41",
      "~",
      "\u{1F464}".repeat(128),
    ]) {
      const route = { accountId, kind: "account-details" } as const;
      const path = dashboardPath(route);
      expect(path, accountId).toMatch(
        /^\/settings\/accounts\/(?:[A-Za-z0-9_-]+|~\/[A-Za-z0-9_-]+)$/u,
      );
      expect(parseDashboardPath(path), accountId).toEqual(route);
      const access = { accountId, kind: "access-account" } as const;
      expect(parseDashboardPath(dashboardPath(access)), accountId).toEqual(access);
    }
    expect(() => dashboardPath({ accountId: "", kind: "account-details" })).toThrow(TypeError);
    expect(() => dashboardPath({ accountId: "a".repeat(129), kind: "account-details" })).toThrow(
      TypeError,
    );
    // An encoded segment that isn't valid names no Account, and says so.
    for (const path of [
      "/settings/accounts/~/Lh",
      "/settings/accounts/~/Lg%3D%3D",
      "/settings/accounts/~/TGc",
      "/settings/accounts/~/_w",
      "/settings/accounts/~/AA",
      `/settings/accounts/~/${"A".repeat(684)}`,
    ]) {
      expect(parseDashboardPath(path), path).toEqual({
        kind: "account-link",
        page: "account-details",
        reason: "invalid",
      });
    }
    // Nothing deeper is a page.
    for (const path of [
      "/settings/accounts/u_sam/access",
      "/settings/accounts/~/Lg/extra",
      "/settings/accounts/%7E/Lg",
      "/settings/accounts/~~/Lg",
      "/settings/accounts/~//",
    ]) {
      expect(parseDashboardPath(path), path).toEqual({ kind: "not-found" });
    }
  });

  it("opens no Account from an older link, naming what it can, never guessing (ADR 0100 §8)", () => {
    const older = (accountId: string | undefined) => ({
      ...(accountId === undefined ? {} : { accountId }),
      kind: "account-link",
      page: "account-details",
      reason: "older",
    });
    for (const [path, named] of [
      ["/settings/accounts/a%2Fb", "a/b"],
      ["/settings/accounts/%C2%A0a", "\u00a0a"],
      ["/settings/accounts/%EF%BB%BFa", "\ufeffa"],
      ["/settings/accounts/a.b", "a.b"],
      ["/settings/accounts/:Lg", ":Lg"],
      ["/settings/accounts/%3ALg", ":Lg"],
      ["/settings/accounts/%61", "a"],
      ["/settings/accounts/~", "~"],
      ["/settings/accounts/%7E", "~"],
      ["/settings/accounts/a+b", "a+b"],
      ["/settings/accounts/a%20b", "a b"],
      ["/settings/accounts/a%252Fb", "a%2Fb"],
      [`/settings/accounts/${"%F0%9F%91%A4".repeat(128)}`, "\u{1F464}".repeat(128)],
    ] as const) {
      expect(parseDashboardPath(path), path).toEqual(older(named));
    }
    // Not decodable, or no identifier: an older link that names nothing.
    for (const path of [
      "/settings/accounts/a%FFb",
      "/settings/accounts/a%2",
      "/settings/accounts/a%00b",
      "/settings/accounts/%ED%A0%80",
      `/settings/accounts/${"%C3%A9".repeat(129)}`,
    ]) {
      expect(parseDashboardPath(path), path).toEqual(older(undefined));
    }
    expect(parseDashboardPath("/settings/access/accounts/a%2Fb")).toEqual({
      accountId: "a/b",
      kind: "account-link",
      page: "access-account",
      reason: "older",
    });
  });

  it("reads Accounts' status filter from ?status=, safely (design §2.1)", () => {
    expect(accountStatusFromSearch("")).toBeUndefined();
    expect(accountStatusFromSearch("?status=active")).toBe("active");
    expect(accountStatusFromSearch("?status=deactivated")).toBe("deactivated");
    for (const search of [
      "?status=all",
      "?status=Active",
      "?status=",
      "?status=active&status=deactivated",
      "?status=active%00",
      "?status=%E0%A4%A",
      "?status[]=active",
    ]) {
      expect(accountStatusFromSearch(search), search).toBeUndefined();
    }
    expect(accountsPath(undefined)).toBe("/settings/accounts");
    expect(accountsPath("active")).toBe("/settings/accounts?status=active");
    expect(accountsPath("deactivated")).toBe("/settings/accounts?status=deactivated");
  });

  it("spells each Settings destination canonically and round-trips it", () => {
    for (const [route, path] of [
      [{ kind: "settings" }, "/settings"],
      [{ kind: "settings-section", section: "devices" }, "/settings/devices"],
      [{ kind: "discover", view: "installed" }, "/settings/discover/installed"],
      [{ kind: "module-settings", moduleId: "signage" }, "/settings/signage"],
    ] as const) {
      expect(dashboardPath(route)).toBe(path);
      expect(parseDashboardPath(path)).toEqual(route);
    }
  });
});

describe("dashboardPath", () => {
  it("spells each route canonically, with no implementation prefix", () => {
    expect(dashboardPath({ kind: "overview" })).toBe("/");
    expect(dashboardPath({ kind: "module", moduleId: "signage", path: "" })).toBe("/signage");
  });

  it("encodes a module id so it can never escape its own segment", () => {
    expect(dashboardPath({ kind: "module", moduleId: "a/../b", path: "" })).toBe("/a%2F..%2Fb");
    expect(
      parseDashboardPath(dashboardPath({ kind: "module", moduleId: "a/../b", path: "" })),
    ).toEqual({
      kind: "module",
      moduleId: "a/../b",
      path: "",
    });
  });

  it("round-trips through the parser", () => {
    for (const route of [
      { kind: "overview" } as const,
      { kind: "module", moduleId: "example", path: "" } as const,
      { kind: "module", moduleId: "example", path: "records" } as const,
      { kind: "module", moduleId: "media", path: "sermons/2026-10-11_service~1.mp4" } as const,
    ]) {
      expect(parseDashboardPath(dashboardPath(route))).toEqual(route);
    }
  });
});

describe("module routes (ADR 0063)", () => {
  it("reads everything beneath a module's root as that module's own route", () => {
    expect(parseDashboardPath("/signage/timelines")).toEqual({
      kind: "module",
      moduleId: "signage",
      path: "timelines",
    });
    expect(parseDashboardPath("/signage/timelines/")).toEqual({
      kind: "module",
      moduleId: "signage",
      path: "timelines",
    });
    expect(parseDashboardPath("/media/sermons/123")).toEqual({
      kind: "module",
      moduleId: "media",
      path: "sermons/123",
    });
  });

  it("spells a module route canonically, its path beneath the encoded module id", () => {
    expect(dashboardPath({ kind: "module", moduleId: "signage", path: "timelines" })).toBe(
      "/signage/timelines",
    );
    expect(dashboardPath({ kind: "module", moduleId: "signage", path: "" })).toBe("/signage");
  });

  it.each([
    ["", ""],
    ["/", ""],
    ["timelines", "timelines"],
    ["/timelines", "timelines"],
    ["media/sermons/123", "media/sermons/123"],
    ["a.b_c~d-e", "a.b_c~d-e"],
  ])("accepts the module route %j as %j", (input, expected) => {
    expect(parseModuleRoute(input)).toBe(expected);
  });

  it.each([
    "../calendar",
    "media/../../settings",
    "./timelines",
    "media/.",
    "//evil.example.test",
    "https://evil.example.test",
    "javascript:alert(1)",
    "timelines?x=1",
    "timelines#top",
    "media%2F..%2Fapi",
    "media\\library",
    "media//library",
    "timelines/",
    "time lines",
    "a/b/c/d/e/f/g/h/i",
    `${"a".repeat(513)}`,
  ])("refuses the module route %j", (input) => {
    expect(parseModuleRoute(input)).toBeUndefined();
  });

  it("refuses anything that is not a string", () => {
    for (const value of [undefined, null, 1, ["timelines"], { path: "timelines" }]) {
      expect(parseModuleRoute(value)).toBeUndefined();
    }
  });

  it("names exactly the host's non-Dashboard namespaces", () => {
    expect(HOST_NAMESPACES).toEqual(["api", "assets", "display"]);
  });

  it("carries a return target on its own query parameter, readable only as a raw value", () => {
    const href = dashboardPathReturningTo(
      { kind: "module-settings", moduleId: "signage" },
      { kind: "module", moduleId: "signage", path: "timelines" },
    );
    expect(href).toBe("/settings/signage?return=%2Fsignage%2Ftimelines");
    expect(returnTargetFromSearch("?return=%2Fsignage%2Ftimelines")).toBe("/signage/timelines");
    expect(returnTargetFromSearch("")).toBeUndefined();
    expect(returnTargetFromSearch("?other=1")).toBeUndefined();
  });
});

describe("the route locator is published for the API that serves the page", () => {
  it("is a narrow package subpath, not the shell root barrel", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(packageDirectory, "package.json"), "utf8"),
    ) as { exports?: Record<string, unknown> };
    expect(manifest.exports?.["./dashboard-routes"]).toEqual({
      import: "./dist/dashboard-routes.js",
      types: "./dist/dashboard-routes.d.ts",
    });
  });
});
