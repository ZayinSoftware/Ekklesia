import { MODULE_UI_ABI_VERSION } from "@ekklesia/module-ui-sdk";
import { Profiler } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport } from "../src/browser/host-viewport.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import { dashboardPath } from "../src/dashboard-routes.js";
import {
  codePointLabel,
  hasHiddenCharacters,
  visibleIdentifierParts,
  visibleIdentifierText,
} from "../src/visible-identifier.js";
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
import { act } from "./support/react-steps.js";
import {
  CORE_CATALOG,
  createAccessServer,
  directoryAccount,
  permissionAccess,
  role,
  type WireDirectoryAccount,
} from "./support/access-server.js";

/**
 * Account references in the shell (ADR 0100 §8, step 273c; #280): every identifier the contract
 * accepts is listed, opened, and inspected by its one URL, plain or encoded; an older link opens
 * nothing; lookalikes never share a page; and an identifier is shown safely (ADR 0099 decision 7).
 */

const dom = setupAccessDom();

const OWNER_ACCESS = {
  assignRoles: true,
  editRoles: true,
  findAccount: true,
  inspect: true,
  manageGrants: true,
  review: true,
  roles: true,
} as const;
const OWNER_SECTIONS = ["general", "branding", "accounts", "access", "displays", "navigation"];

const NBSP_A = " a";
const BOM_A = "﻿a";
const RLO = "a‮b";
const ASTRAL = "\u{1F464}".repeat(128);

const PLAIN_A = directoryAccount({ displayName: "Plain A", email: "a@example.org", id: "a" });
const LOOKALIKE = directoryAccount({
  displayName: "Spaced A",
  email: "na@example.org",
  id: NBSP_A,
});
const MARKED = directoryAccount({ displayName: "Marked A", email: "ba@example.org", id: BOM_A });
const DOT = directoryAccount({ displayName: "Dot", email: "dot@example.org", id: "." });
const LG = directoryAccount({ displayName: "Literal Lg", email: "lg@example.org", id: "Lg" });
const OVERRIDE = directoryAccount({ displayName: "Override", email: "rlo@example.org", id: RLO });
const LONG = directoryAccount({ displayName: "Long", email: "long@example.org", id: ASTRAL });
const MIXED: WireDirectoryAccount[] = [PLAIN_A, LOOKALIKE, MARKED, DOT, LG, OVERRIDE, LONG];

const ownerServer = (
  directory: WireDirectoryAccount[] = MIXED,
  more: Parameters<typeof createAccessServer>[0] = {},
) => createAccessServer({ access: OWNER_ACCESS, directory, sections: OWNER_SECTIONS, ...more });

/** Every request that names one Account: a detail, an inspection, or a listing. */
const accountCalls = (server: ReturnType<typeof createAccessServer>) =>
  server.calls.filter(
    (call) =>
      /^\/api\/v1\/(?:encoded-)?accounts\/(?!directory$|lookup$|display-names$)/u.test(call.path) ||
      call.path === "/api/v1/grants" ||
      call.path === "/api/v1/role-assignments",
  );

describe("an identifier shown safely (ADR 0099 decision 7)", () => {
  it("shows every character that prints nothing, or controls layout, as its code point", () => {
    expect(visibleIdentifierText(NBSP_A)).toBe("[U+00A0]a");
    expect(visibleIdentifierText(BOM_A)).toBe("[U+FEFF]a");
    expect(visibleIdentifierText(RLO)).toBe("a[U+202E]b");
    expect(visibleIdentifierText("a b")).toBe("a[U+0020]b");
    expect(visibleIdentifierText("a\u001bb\u0085c⁦d​eㅤf")).toBe(
      "a[U+001B]b[U+0085]c[U+2066]d[U+200B]e[U+3164]f",
    );
    expect(visibleIdentifierText("café́\u{1F464}�.:/")).toBe("café́\u{1F464}�.:/");
    expect(codePointLabel("\u{1F464}")).toBe("U+1F464");
    expect(visibleIdentifierParts(" a ")).toEqual([
      { codePoint: "U+00A0", kind: "hidden" },
      { kind: "text", text: "a" },
      { codePoint: "U+00A0", kind: "hidden" },
    ]);
    expect(hasHiddenCharacters("u_sam")).toBe(false);
    expect(hasHiddenCharacters(NBSP_A)).toBe(true);
  });
});

describe("Settings → Accounts with legacy identifiers (#280, ADR 0100 §8)", () => {
  it("lists every Account the contract accepts, linking each by its one URL", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    const links = dom.all("account-row-link");
    expect(links.map((link) => plain(link.textContent))).toEqual(
      MIXED.map((account) => account.displayName),
    );
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/settings/accounts/a",
      "/settings/accounts/~/wqBh",
      "/settings/accounts/~/77u_YQ",
      "/settings/accounts/~/Lg",
      "/settings/accounts/Lg",
      "/settings/accounts/~/YeKArmI",
      `/settings/accounts/~/${Buffer.from(ASTRAL).toString("base64url")}`,
    ]);
    // The list itself asks about no single Account.
    expect(accountCalls(server)).toEqual([]);
  });

  it("opens each Account exactly, by its encoded URL, and never a lookalike", async () => {
    for (const account of [LOOKALIKE, MARKED, DOT, LG, OVERRIDE, LONG, PLAIN_A]) {
      const server = ownerServer();
      await dom.render(dashboardPath({ accountId: account.id, kind: "account-details" }), server);
      expect(plain(dom.required("account-details-name").textContent), account.id).toBe(
        account.displayName,
      );
      const calls = accountCalls(server);
      expect(calls, account.id).toHaveLength(1);
      expect(calls[0]?.path).toBe(
        account.id === "a" || account.id === "Lg"
          ? `/api/v1/accounts/${account.id}`
          : `/api/v1/encoded-accounts/${Buffer.from(account.id).toString("base64url")}`,
      );
      await dom.unmount();
    }
  });

  it("shows an identifier with hidden characters safely, and copies it exactly", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts/~/YeKArmI", server);
    const field = dom.required("account-fact-id");
    expect(field.textContent).toContain("aU+202Eb");
    expect(field.textContent).not.toContain("‮");
    expect(field.textContent).toContain("Copy copies the exact ID.");
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await click(button(field, "Copy"));
    expect(writeText).toHaveBeenCalledWith(RLO);
    expect(field.textContent).toContain("Copied the exact ID.");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    // A plain identifier is shown and copied as itself, as before.
    await dom.unmount();
    await dom.render("/settings/accounts/a", ownerServer());
    expect(dom.required("account-fact-id").textContent).not.toContain("Copy copies the exact ID.");
  });

  it("never shows one Account's details for its lookalike, even when the lookalike fails", async () => {
    const server = ownerServer();
    const { history } = await dom.render("/settings/accounts/a", server);
    expect(plain(dom.required("account-details-name").textContent)).toBe("Plain A");
    server.respond = (call) =>
      call.path === "/api/v1/encoded-accounts/wqBh"
        ? new Response(JSON.stringify({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" }), {
            headers: { "content-type": "application/json" },
            status: 503,
          })
        : undefined;
    await act(async () => history.push("/settings/accounts/~/wqBh"));
    await settle();
    expect(dom.query("account-details-name")).toBeNull();
    expect(dom.text()).not.toContain("Plain A");
    expect(dom.text()).not.toContain("a@example.org");
    expect(dom.required("account-details-failure")).toBeTruthy();
    // Back to `a`: read again, as itself.
    server.respond = undefined;
    await act(async () => history.go(-1));
    await settle();
    expect(plain(dom.required("account-details-name").textContent)).toBe("Plain A");
    expect(accountCalls(server).map((call) => call.path)).toEqual([
      "/api/v1/accounts/a",
      "/api/v1/encoded-accounts/wqBh",
      "/api/v1/accounts/a",
    ]);
  });

  it("never commits one Account's details under its lookalike's address, at any render", async () => {
    // The page's own reload hides stale data once its effect runs; this checks every commit, so a
    // frame showing `a` under `[U+00A0]a`'s address would fail it too.
    const server = ownerServer();
    const history = createMemoryHostHistory("/settings/accounts/a");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const commits: { readonly path: string; readonly text: string }[] = [];
    await act(async () => {
      root.render(
        <Profiler
          id="commits"
          onRender={() =>
            commits.push({ path: history.pathname(), text: container.textContent ?? "" })
          }
        >
          <HostApp
            accessClock={{
              locale: "en-GB",
              now: () => new Date("2026-11-20T12:00:00.000Z"),
              timeZone: "Europe/London",
            }}
            config={{ apiBaseUrl: "https://dashboard.example.test", fetch: server.fetch }}
            history={history}
            importModule={
              (async () => ({
                default: { abi: MODULE_UI_ABI_VERSION, id: "x", mount() {}, version: "0.1.0" },
              })) as never
            }
            sidebarPreference={createMemorySidebarPreference()}
            viewport={createMemoryHostViewport(false)}
          />
        </Profiler>,
      );
    });
    await settle(20);
    expect(container.textContent).toContain("Plain A");
    commits.length = 0;
    await act(async () => history.push("/settings/accounts/~/wqBh"));
    await settle(20);
    const after = commits.filter((commit) => commit.path === "/settings/accounts/~/wqBh");
    expect(after.length).toBeGreaterThan(0);
    for (const commit of after) {
      expect(commit.text).not.toContain("Plain A");
    }
    expect(container.textContent).toContain("Spaced A");
    await act(async () => root.unmount());
    container.remove();
  });

  it("moves between Accounts with Back and Forward, each read exactly", async () => {
    const server = ownerServer();
    const { history } = await dom.render("/settings/accounts", server);
    await click(dom.all("account-row-link")[3] as HTMLElement);
    expect(history.pathname()).toBe("/settings/accounts/~/Lg");
    expect(plain(dom.required("account-details-name").textContent)).toBe("Dot");
    await act(async () => history.go(-1));
    await settle();
    await click(dom.all("account-row-link")[4] as HTMLElement);
    expect(history.pathname()).toBe("/settings/accounts/Lg");
    expect(plain(dom.required("account-details-name").textContent)).toBe("Literal Lg");
    await act(async () => history.go(-1));
    await settle();
    await act(async () => history.go(1));
    await settle();
    expect(plain(dom.required("account-details-name").textContent)).toBe("Literal Lg");
    expect(accountCalls(server).map((call) => call.path)).toEqual([
      "/api/v1/encoded-accounts/Lg",
      "/api/v1/accounts/Lg",
      "/api/v1/accounts/Lg",
    ]);
  });

  it("opens Roles & Access for an encoded Account, with Back returning to its details", async () => {
    const server = ownerServer(MIXED, {
      grants: {
        [NBSP_A]: [],
      },
    });
    const { history } = await dom.render("/settings/accounts/~/wqBh", server);
    await click(dom.required("account-open-access"));
    expect(history.pathname()).toBe("/settings/access/accounts/~/wqBh");
    expect(new URLSearchParams(history.search()).get("return")).toBe("/settings/accounts/~/wqBh");
    await settle();
    // The listings ask for exactly this Account, by its encoded form.
    const listings = server.calls.filter(
      (call) => call.path === "/api/v1/grants" || call.path === "/api/v1/role-assignments",
    );
    expect(listings.length).toBeGreaterThan(0);
    for (const call of listings) {
      expect(new URLSearchParams(call.search).get("encodedUserId"), call.path).toBe("wqBh");
      expect(new URLSearchParams(call.search).has("userId"), call.path).toBe(false);
    }
    expect(dom.required("account-id").textContent).toContain("U+00A0a");
    const back = dom.container().querySelector<HTMLAnchorElement>("a.ek-page-header__back");
    expect(back?.getAttribute("href")).toBe("/settings/accounts/~/wqBh");
  });
});

describe("an older link opens no Account (ADR 0100 §8)", () => {
  it("names the Account an older link meant, asks nothing, and opens it only when chosen", async () => {
    const server = ownerServer();
    const { history } = await dom.render("/settings/accounts/%C2%A0a", server);
    expect(dom.required("account-link-older")).toBeTruthy();
    expect(dom.required("account-link-id").textContent).toBe("U+00A0a");
    expect(dom.query("account-details")).toBeNull();
    // No request about any Account, and the address is as it arrived.
    expect(accountCalls(server)).toEqual([]);
    expect(history.entries).toEqual(["/settings/accounts/%C2%A0a"]);
    const open = dom.required("account-link-open");
    expect(open.getAttribute("href")).toBe("/settings/accounts/~/wqBh");
    await click(open);
    expect(history.pathname()).toBe("/settings/accounts/~/wqBh");
    expect(plain(dom.required("account-details-name").textContent)).toBe("Spaced A");
    expect(accountCalls(server).map((call) => call.path)).toEqual([
      "/api/v1/encoded-accounts/wqBh",
    ]);
  });

  it("never opens the plain Account an older link looks like", async () => {
    // `%61` decodes to `a`, a real Account: still not opened by itself.
    const server = ownerServer();
    await dom.render("/settings/accounts/%61", server);
    expect(dom.required("account-link-id").textContent).toBe("a");
    expect(accountCalls(server)).toEqual([]);
  });

  it("says a link that names no Account isn't valid, guessing nothing", async () => {
    for (const path of [
      "/settings/accounts/a%FFb",
      "/settings/accounts/~/Lh",
      "/settings/accounts/~/TGc",
      "/settings/access/accounts/~/Lg%3D%3D",
      "/settings/access/accounts/a%00b",
    ]) {
      const server = ownerServer();
      const { history } = await dom.render(path, server);
      expect(dom.required("account-link-invalid"), path).toBeTruthy();
      expect(dom.query("account-link-open")).toBeNull();
      expect(accountCalls(server), path).toEqual([]);
      expect(history.entries, path).toEqual([path]);
      await dom.unmount();
    }
  });

  it("offers an older access link's current access page, inside Roles & Access", async () => {
    const server = ownerServer();
    const { history } = await dom.render("/settings/access/accounts/a%2Fb", server);
    expect(dom.required("account-link-id").textContent).toBe("a/b");
    expect(dom.required("account-link-open").getAttribute("href")).toBe(
      "/settings/access/accounts/~/YS9i",
    );
    expect(accountCalls(server)).toEqual([]);
    expect(history.entries).toEqual(["/settings/access/accounts/a%2Fb"]);
  });

  it("shows an older link only to someone who could open the page it names", async () => {
    const server = createAccessServer({ directory: MIXED, sections: ["general"] });
    await dom.render("/settings/accounts/%C2%A0a", server);
    expect(dom.query("account-link-older")).toBeNull();
    expect(dom.query("account-link-id")).toBeNull();
    expect(accountCalls(server)).toEqual([]);
  });
});

describe("Find an Account with a legacy identifier (#280, ADR 0100 §8)", () => {
  it("finds it, and opens its access by its encoded URL, exactly", async () => {
    const server = ownerServer(MIXED, {
      lookup: { "na@example.org": { id: NBSP_A, status: "active" } },
    });
    const { history } = await dom.render("/settings/access", server);
    await type(dom.required("find-account-email"), "na@example.org");
    await submit(dom.required("find-account"));
    const open = dom.required("find-account-open");
    expect(open.getAttribute("href")).toBe("/settings/access/accounts/~/wqBh");
    // The found Account's start is shown safely when it has no name to go by.
    expect(dom.required("find-account-found").textContent).not.toContain(" ");
    await click(open);
    expect(history.pathname()).toBe("/settings/access/accounts/~/wqBh");
    await settle();
    expect(dom.required("account-id").textContent).toContain("U+00A0a");
  });
});

describe("Roles & Access for an encoded Account (ADR 0100 §8)", () => {
  const DISPLAY_TEAM = role({ name: "Display team", permissions: ["core.devices.manage"] });
  const inspected = (userId: string) => ({
    deactivated: false,
    permissions: [
      permissionAccess("core.devices.manage", {
        description: "Manage displays",
        sources: [{ expiresAt: null, kind: "grant", scope: null }],
      }),
    ],
    userId,
  });

  it("assigns a role to the identifier itself, never its encoded form", async () => {
    const server = ownerServer(MIXED, { catalog: CORE_CATALOG, roles: [DISPLAY_TEAM] });
    await dom.render("/settings/access/accounts/~/wqBh?tab=roles", server);
    await click(dom.required("assign-open"));
    await choose(dom.container(), dom.required("assign-role"), "Display team");
    await click(dom.required("where-everywhere"));
    await click(dom.required("assign-submit"));
    const [posted] = server.to("/api/v1/role-assignments", "POST");
    expect(posted?.body).toEqual({ roleId: DISPLAY_TEAM.id, userId: NBSP_A });
    expect(JSON.stringify(posted?.body)).not.toContain("wqBh");
  });

  it("inspects by the encoded path, only when asked, and shows that Account's answer", async () => {
    const server = ownerServer(MIXED, {
      catalog: CORE_CATALOG,
      inspected: { [NBSP_A]: inspected(NBSP_A) },
    });
    await dom.render("/settings/access/accounts/~/wqBh?tab=effective", server);
    const inspections = () =>
      server.to(/^\/api\/v1\/(?:encoded-)?accounts\/[^/]+\/access(?:\/explain)?$/u);
    expect(inspections()).toEqual([]);
    await click(dom.required("inspect-show"));
    expect(inspections().map((call) => call.path)).toEqual([
      "/api/v1/encoded-accounts/wqBh/access",
    ]);
  });

  it("never shows one Account's access for its lookalike, even when the lookalike fails", async () => {
    const server = ownerServer(MIXED, {
      catalog: CORE_CATALOG,
      grants: {},
      inspected: { a: inspected("a") },
    });
    const { history } = await dom.render("/settings/access/accounts/a?tab=effective", server);
    await click(dom.required("inspect-show"));
    expect(dom.text()).toContain("Manage displays");
    server.respond = (call) =>
      call.path.startsWith("/api/v1/encoded-accounts/wqBh") ||
      new URLSearchParams(call.search).get("encodedUserId") === "wqBh"
        ? new Response(JSON.stringify({ code: "INTERNAL_ERROR" }), {
            headers: { "content-type": "application/json" },
            status: 503,
          })
        : undefined;
    await act(async () => history.push("/settings/access/accounts/~/wqBh?tab=effective"));
    await settle();
    expect(dom.required("account-id").textContent).toContain("U+00A0a");
    // Nothing of `a`'s inspection is shown for its lookalike, and nothing is asked until chosen.
    expect(dom.text()).not.toContain("Manage displays");
    await click(dom.required("inspect-show"));
    await settle();
    expect(dom.text()).not.toContain("Manage displays");
  });
});
