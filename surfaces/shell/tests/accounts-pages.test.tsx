import { afterEach, describe, expect, it, vi } from "vitest";
import { dashboardPath } from "../src/dashboard-routes.js";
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
import { act } from "./support/react-steps.js";
import {
  type AccessCall,
  createAccessServer,
  directoryAccount,
  directoryCursor,
  type WireDirectoryAccount,
} from "./support/access-server.js";

/**
 * Settings → Accounts (Stage 2 task 19c, ADR 0097 design §3.2, §3.3, §3.17): who sees it (the
 * Settings response, never an owner check), explicit search kept only in memory, the `?status=`
 * filter, cursor pagination and a cursor the server no longer accepts, every failure state, the
 * shared rate-limit wait, an Account's details, the host-only lifecycle guidance, copy-only host
 * commands, and that nothing of one search, filter, page, Account, or viewer reaches another.
 *
 * Every read here is recorded and limited by the server, so the tests count requests exactly.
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
// In the server's own order (`SETTINGS_SECTION_NAMES`), which the shell keeps.
const OWNER_SECTIONS = [
  "general",
  "branding",
  "accounts",
  "access",
  "displays",
  "navigation",
  "system",
];

const SAM = directoryAccount({
  displayName: "Sam Rivera",
  email: "sam@example.org",
  id: "u_sam",
  platformOwner: true,
});
const JO = directoryAccount({
  displayName: "Jo Chen",
  email: "jo@example.org",
  emailVerified: false,
  id: "u_jo",
  status: "deactivated",
});
const ANN = directoryAccount({ displayName: "Ann Lee", email: "ann@church.test", id: "u_ann" });
const PEOPLE = [SAM, JO, ANN];

const many = (count: number): WireDirectoryAccount[] =>
  Array.from({ length: count }, (_, index) =>
    directoryAccount({
      displayName: `Person ${String(index + 1).padStart(3, "0")}`,
      email: `person${index + 1}@example.org`,
      id: `u_${String(index + 1).padStart(3, "0")}`,
    }),
  );

const ownerServer = (
  directory: WireDirectoryAccount[] | "denied" = PEOPLE,
  more: Parameters<typeof createAccessServer>[0] = {},
) => createAccessServer({ access: OWNER_ACCESS, directory, sections: OWNER_SECTIONS, ...more });

const directoryCalls = (server: ReturnType<typeof createAccessServer>) =>
  server.to("/api/v1/accounts/directory", "POST");
const detailCalls = (server: ReturnType<typeof createAccessServer>) =>
  server.to(/^\/api\/v1\/accounts\/(?!directory$|lookup$|display-names$)[^/]+$/u, "GET");
const names = () => dom.all("account-row-link").map((link) => plain(link.textContent));
const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", ...headers },
    status,
  });

/** What a screen reader treats as a live region: an `aria-live` other than `off`, or a live role. */
const LIVE =
  "[aria-live]:not([aria-live='off']), [role='status'], [role='alert'], [role='log'], [role='timer'], [role='marquee']";
/** How many live regions hold `node`, itself included (#272: never more than one). */
const liveRegionsHolding = (node: Element | null): number => {
  let count = 0;
  for (
    let at = node?.closest(LIVE) ?? null;
    at !== null;
    at = at.parentElement?.closest(LIVE) ?? null
  ) {
    count += 1;
  }
  return count;
};
/** Every live region on the page that sits inside another, as a short description. */
const nestedLiveRegions = (): string[] =>
  [...dom.container().querySelectorAll(LIVE)]
    .filter((region) => region.parentElement?.closest(LIVE) !== null)
    .map(
      (region) =>
        `${region.tagName} ${region.getAttribute("data-testid") ?? ""}: ${plain(region.textContent).slice(0, 60)}`,
    );

async function searchFor(text: string): Promise<void> {
  await type(dom.required("accounts-search-text"), text);
  await submit(dom.required("accounts-search"));
}

afterEach(() => {
  vi.useRealTimers();
});

// ----- Who sees it ----------------------------------------------------------------------------

describe("Accounts appears when the Settings response lists it, and only then", () => {
  it("is in the navigation after Branding and before Roles & Access, on the landing page, and linked from Roles & Access", async () => {
    const server = ownerServer();
    await dom.render("/settings", server);
    const items = [...dom.required("settings-subnavigation").querySelectorAll("a")].map((link) =>
      link.getAttribute("data-testid"),
    );
    expect(items.indexOf("select-settings-accounts")).toBe(
      items.indexOf("select-settings-branding") + 1,
    );
    expect(items.indexOf("select-settings-access")).toBe(
      items.indexOf("select-settings-accounts") + 1,
    );
    const cards = dom.all("settings-summary-accounts");
    expect(cards).toHaveLength(1);
    expect(plain(cards[0]?.textContent)).toContain(
      "Everyone who can sign in, and whether they can.",
    );
    // The landing page reads nothing from the directory: that would be a recorded read.
    expect(directoryCalls(server)).toEqual([]);
    // In navigation order: the Accounts card comes just before Roles & Access's.
    const access = dom.required("settings-summary-access");
    expect(cards[0]?.nextElementSibling).toBe(access);

    await click(dom.required("select-settings-access"));
    expect(dom.required("browse-accounts-link").getAttribute("href")).toBe("/settings/accounts");
    await click(dom.required("browse-accounts-link"));
    expect(dom.query("accounts-page")).not.toBeNull();
    expect(dom.required("select-settings-accounts").getAttribute("aria-current")).toBe("page");
  });

  it("checks for no owner: any viewer the response lists it for sees it, with no other access", async () => {
    const server = createAccessServer({ directory: PEOPLE, sections: ["accounts"] });
    const { titles } = await dom.render("/settings/accounts", server);
    expect(names()).toEqual(["Sam Rivera", "Jo Chen", "Ann Lee"]);
    expect(titles.at(-1)).toBe("Accounts settings");
    // With no access flags, nothing leads to Roles & Access.
    await click(dom.all("account-row-link")[0] ?? null);
    expect(dom.query("account-details")).not.toBeNull();
    expect(dom.query("account-access-panel")).toBeNull();
    expect(dom.query("account-open-access")).toBeNull();
    expect(dom.container().querySelector('a[href^="/settings/access"]')).toBeNull();
  });

  it("is not offered, and says it isn't available, when the response doesn't list it", async () => {
    const server = createAccessServer({
      access: { findAccount: true, inspect: true },
      directory: PEOPLE,
    });
    await dom.render("/settings", server);
    expect(dom.query("select-settings-accounts")).toBeNull();
    expect(dom.query("settings-summary-accounts")).toBeNull();
    expect(dom.container().querySelector('a[href^="/settings/accounts"]')).toBeNull();
    for (const path of ["/settings/accounts", "/settings/accounts/u_sam"]) {
      await dom.unmount();
      await dom.render(path, server);
      // Shipped but not authorized: the not-permitted page, never not-found (design §2.5).
      expect(dom.query("settings-no-access"), path).not.toBeNull();
      expect(dom.query("host-not-found"), path).toBeNull();
    }
    await dom.unmount();
    await dom.render("/settings/access", server);
    expect(dom.query("browse-accounts")).toBeNull();
    expect(directoryCalls(server)).toEqual([]);
    expect(detailCalls(server)).toEqual([]);
  });

  it("links Roles & Access to Accounts even when Find an Account isn't shown", async () => {
    const server = createAccessServer({
      access: { roles: true },
      directory: PEOPLE,
      sections: ["accounts", "access"],
    });
    await dom.render("/settings/access", server);
    expect(dom.query("find-account")).toBeNull();
    expect(dom.required("browse-accounts-link").getAttribute("href")).toBe("/settings/accounts");
  });

  it.each([
    ["no Roles & Access", { sections: ["accounts"], access: {} }, false],
    ["Roles & Access with only Roles", { sections: ["accounts"], access: { roles: true } }, false],
    ["Roles tab", { sections: ["accounts"], access: { assignRoles: true } }, true],
    ["Direct access tab", { sections: ["accounts"], access: { manageGrants: true } }, true],
    ["What they can do tab", { sections: ["accounts"], access: { inspect: true } }, true],
  ] as const)("links an Account's details to its access only with a tab to show: %s", async (_name, settings, linked) => {
    const server = createAccessServer({
      access: settings.access,
      directory: [JO],
      sections: settings.sections,
    });
    await dom.render(`/settings/accounts/${JO.id}`, server);
    expect(dom.query("account-open-access") !== null).toBe(linked);
    expect(dom.query("account-review-first") !== null).toBe(linked);
    // One link to their access, never a second one in the Status panel.
    expect(
      dom.container().querySelectorAll(`a[href^="/settings/access/accounts/${JO.id}"]`),
    ).toHaveLength(linked ? 1 : 0);
    expectNoBrokenLinks(dom.container());
  });
});

// ----- Search ----------------------------------------------------------------------------------

describe("the directory's search is explicit, and kept only in memory", () => {
  it("asks once on opening, with nothing but the page size", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    expect(directoryCalls(server).map((call) => call.body)).toEqual([{ limit: 50 }]);
    expect(names()).toEqual(["Sam Rivera", "Jo Chen", "Ann Lee"]);
    const rows = dom.all("account-row").map((row) => plain(row.textContent));
    expect(rows[0]).toContain("sam@example.org · Platform owner");
    expect(rows[0]).toContain("Active");
    expect(rows[1]).toContain("jo@example.org · Email not verified");
    expect(rows[1]).toContain("Deactivated");
    expect(dom.required("account-row-link").getAttribute("href")).toBe("/settings/accounts/u_sam");
    // Accounts, never people: no Person, membership, group, or access in a row.
    expect(dom.required("accounts-list").textContent).not.toMatch(/member|person|group|role/iu);
  });

  it("sends nothing while typing; Search, or Enter, sends the trimmed text", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    await type(dom.required("accounts-search-text"), "  CHURCH.test ");
    await settle(20);
    expect(directoryCalls(server)).toHaveLength(1);
    await click(dom.required("accounts-search-submit"));
    expect(directoryCalls(server).at(-1)?.body).toEqual({ limit: 50, query: "CHURCH.test" });
    expect(names()).toEqual(["Ann Lee"]);
    expect(plain(dom.required("accounts-search-chip").textContent)).toContain(
      "Matching “CHURCH.test”",
    );
    await type(dom.required("accounts-search-text"), "jo");
    await submit(dom.required("accounts-search"));
    expect(directoryCalls(server)).toHaveLength(3);
    expect(names()).toEqual(["Jo Chen"]);
  });

  it("keeps the field's text apart from the search the list shows", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    await searchFor("sam");
    await type(dom.required("accounts-search-text"), "ann");
    await settle(10);
    expect(names()).toEqual(["Sam Rivera"]);
    expect(plain(dom.required("accounts-search-chip").textContent)).toContain("Matching “sam”");
  });

  it("never sends a search the API would refuse, and says why", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    await searchFor("s");
    expect(dom.text()).toContain("Enter at least 2 characters to search.");
    await searchFor(" x ");
    await searchFor("y".repeat(101));
    expect(dom.text()).toContain("Enter at most 100 characters to search.");
    await searchFor("   ");
    expect(directoryCalls(server)).toHaveLength(1);
    expect(names()).toEqual(["Sam Rivera", "Jo Chen", "Ann Lee"]);
  });

  it("clears a search with its chip, or by searching for nothing, once each", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    await searchFor("sam");
    await click(dom.required("accounts-search-clear"));
    expect(directoryCalls(server).at(-1)?.body).toEqual({ limit: 50 });
    expect((dom.required("accounts-search-text") as HTMLInputElement).value).toBe("");
    expect(dom.query("accounts-search-chip")).toBeNull();
    await searchFor("jo");
    await searchFor("");
    expect(directoryCalls(server).map((call) => call.body)).toEqual([
      { limit: 50 },
      { limit: 50, query: "sam" },
      { limit: 50 },
      { limit: 50, query: "jo" },
      { limit: 50 },
    ]);
  });

  it("says when nothing matches, as no match rather than an empty directory", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    await searchFor("nobody here");
    // The chips already show the search and the filter: the message doesn't repeat them.
    expect(plain(dom.required("accounts-no-match").textContent)).toBe(
      "No Account matches “nobody here”.",
    );
    // The search is literal: wildcard characters match only themselves.
    await searchFor("%_");
    expect(dom.query("accounts-no-match")).not.toBeNull();
  });

  it("says when there are no Accounts at all, or none with a status", async () => {
    await dom.render("/settings/accounts", ownerServer([]));
    expect(dom.required("accounts-none").textContent).toBe("No Accounts to show.");
    await dom.unmount();
    await dom.render("/settings/accounts?status=deactivated", ownerServer([SAM]));
    expect(dom.required("accounts-none-with-status").textContent).toBe("No deactivated Accounts.");
  });

  it("keeps the search out of the address, history, storage, and the console", async () => {
    const server = ownerServer();
    const spies = (["log", "info", "warn", "debug", "trace"] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const { history, titles } = await dom.render("/settings/accounts", server);
    await searchFor("Rivera");
    await choose(dom.container(), dom.required("accounts-status"), "Active");
    await click(dom.all("account-row-link")[0] ?? null);
    expect(dom.query("account-details")).not.toBeNull();
    const everything = JSON.stringify({
      entries: history.entries,
      local: { ...localStorage },
      session: { ...sessionStorage },
      titles,
    });
    expect(everything).not.toMatch(/rivera/iu);
    expect(everything).not.toContain("sam@example.org");
    for (const call of [
      ...spies.flatMap((spy) => spy.mock.calls),
      ...(console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls,
    ]) {
      expect(JSON.stringify(call)).not.toMatch(/rivera|sam@example/iu);
    }
    // Only in a request body, never a URL.
    for (const call of server.calls) {
      expect(call.url).not.toMatch(/rivera/iu);
    }
    expect(directoryCalls(server)[1]?.body).toEqual({ limit: 50, query: "Rivera" });
  });

  it("forgets the search on leaving the page", async () => {
    const server = ownerServer();
    const { history } = await dom.render("/settings/accounts", server);
    await searchFor("sam");
    history.push("/settings/access");
    await settle();
    history.push("/settings/accounts");
    await settle();
    expect((dom.required("accounts-search-text") as HTMLInputElement).value).toBe("");
    expect(dom.query("accounts-search-chip")).toBeNull();
    expect(directoryCalls(server).at(-1)?.body).toEqual({ limit: 50 });
  });
});

// ----- The status filter --------------------------------------------------------------------------

describe("the status filter is the one thing in the address", () => {
  it("is set and cleared in the URL, starting from the first page, once per change, keeping the search", async () => {
    const server = ownerServer(many(70).concat([JO]));
    const { history } = await dom.render("/settings/accounts", server);
    await searchFor("example.org");
    await click(dom.required("accounts-more"));
    await choose(dom.container(), dom.required("accounts-status"), "Deactivated");
    expect(history.entries.at(-1)).toBe("/settings/accounts?status=deactivated");
    expect(directoryCalls(server).at(-1)?.body).toEqual({
      limit: 50,
      query: "example.org",
      status: "deactivated",
    });
    expect(names()).toEqual(["Jo Chen"]);
    expect(dom.required("accounts-status-chip").textContent).toContain("Deactivated");
    expect(plain(dom.required("accounts-search-chip").textContent)).toContain("example.org");
    const before = directoryCalls(server).length;
    await click(dom.required("accounts-filters-clear"));
    expect(history.entries.at(-1)).toBe("/settings/accounts");
    expect(directoryCalls(server)).toHaveLength(before + 1);
    expect(directoryCalls(server).at(-1)?.body).toEqual({ limit: 50, query: "example.org" });
    expect(dom.query("accounts-status-chip")).toBeNull();
    // Choosing the filter already in force asks nothing.
    await choose(dom.container(), dom.required("accounts-status"), "All");
    expect(directoryCalls(server)).toHaveLength(before + 1);
  });

  it("removes the filter with its chip's own button", async () => {
    const server = ownerServer();
    const { history } = await dom.render("/settings/accounts?status=active", server);
    expect(directoryCalls(server).map((call) => call.body)).toEqual([
      { limit: 50, status: "active" },
    ]);
    expect(names()).toEqual(["Sam Rivera", "Ann Lee"]);
    await click(dom.required("accounts-status-remove"));
    expect(history.entries.at(-1)).toBe("/settings/accounts");
    expect(directoryCalls(server)).toHaveLength(2);
  });

  it.each([
    "?status=all",
    "?status=Deactivated",
    "?status=active&status=deactivated",
    "?status=",
    "?status=%3Cscript%3E",
  ])("reads %s as no filter, and sends none", async (search) => {
    const server = ownerServer();
    await dom.render(`/settings/accounts${search}`, server);
    expect(directoryCalls(server).map((call) => call.body)).toEqual([{ limit: 50 }]);
    expect(dom.query("accounts-status-chip")).toBeNull();
    expect(dom.required("accounts-status").textContent).toContain("All");
  });
});

// ----- Pages -------------------------------------------------------------------------------------

describe("the directory pages by the server's own cursor", () => {
  it("adds the next 50, moves focus to the first new row, and says how many are shown", async () => {
    const server = ownerServer(many(120));
    await dom.render("/settings/accounts", server);
    expect(dom.all("account-row")).toHaveLength(50);
    expect(dom.required("accounts-count").textContent).toBe("");
    await click(dom.required("accounts-more"));
    expect(directoryCalls(server).at(-1)?.body).toEqual({ cursor: directoryCursor(50), limit: 50 });
    expect(dom.all("account-row")).toHaveLength(100);
    expect(document.activeElement).toBe(dom.all("account-row-link")[50]);
    expect(dom.required("accounts-count").getAttribute("aria-live")).toBe("polite");
    expect(dom.required("accounts-count").textContent).toBe("Showing 100 Accounts");
    await click(dom.required("accounts-more"));
    expect(dom.all("account-row")).toHaveLength(120);
    expect(dom.required("accounts-count").textContent).toBe("Showing 120 Accounts");
    expect(dom.query("accounts-more")).toBeNull();
    // No totals, and no page numbers.
    expect(dom.text()).not.toMatch(/\bof 120\b|page \d/iu);
  });

  it("sends the submitted search and filter with the cursor, never the field's newer text", async () => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts?status=active", server);
    await searchFor("example.org");
    await type(dom.required("accounts-search-text"), "something else");
    await click(dom.required("accounts-more"));
    expect(directoryCalls(server).at(-1)?.body).toEqual({
      cursor: directoryCursor(50),
      limit: 50,
      query: "example.org",
      status: "active",
    });
  });

  it("explains a cursor the server no longer accepts, keeps the search and filter, and starts again only when asked", async () => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts?status=active", server);
    await searchFor("person");
    server.respond = (call) =>
      call.path === "/api/v1/accounts/directory" &&
      (call.body as Record<string, unknown>).cursor !== undefined
        ? json({ code: "INVALID_REQUEST" }, 400)
        : undefined;
    await click(dom.required("accounts-more"));
    expect(plain(dom.required("accounts-invalidated").textContent)).toBe(
      "This list changed after it was opened.",
    );
    expect(dom.required("accounts-invalidated-details").textContent).toContain(
      "Code: INVALID_REQUEST",
    );
    // Never an empty last page: the rows stay, and there is no Show more to press again.
    expect(dom.all("account-row")).toHaveLength(50);
    expect(dom.query("accounts-more")).toBeNull();
    expect(dom.query("accounts-none")).toBeNull();
    const asked = directoryCalls(server).length;
    await settle(30);
    expect(directoryCalls(server)).toHaveLength(asked);
    await click(dom.required("accounts-restart"));
    expect(directoryCalls(server)).toHaveLength(asked + 1);
    expect(directoryCalls(server).at(-1)?.body).toEqual({
      limit: 50,
      query: "person",
      status: "active",
    });
    expect(dom.query("accounts-invalidated")).toBeNull();
    expect(dom.all("account-row")).toHaveLength(50);
    expect(plain(dom.required("accounts-search-chip").textContent)).toContain("person");
  });

  it("keeps the rows when a later page fails, and asks for the same page again only on Try again", async () => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts", server);
    server.respond = (call) =>
      (call.body as Record<string, unknown> | undefined)?.cursor !== undefined
        ? json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503)
        : undefined;
    await click(dom.required("accounts-more"));
    expect(dom.all("account-row")).toHaveLength(50);
    expect(dom.required("accounts-more-failure-read-failed").textContent).toBe(
      "Couldn't load Accounts. Try again.",
    );
    expect(dom.query("accounts-invalidated")).toBeNull();
    server.respond = undefined;
    await click(dom.required("accounts-more-failure-retry"));
    expect(directoryCalls(server).at(-1)?.body).toEqual({ cursor: directoryCursor(50), limit: 50 });
    expect(dom.all("account-row")).toHaveLength(80);
  });

  it("never appends a page that answers after the search changed", async () => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts", server);
    const held = server.hold("/api/v1/accounts/directory");
    await click(dom.required("accounts-more"));
    await searchFor("person 07");
    held.release();
    await settle();
    expect(names().every((name) => name.startsWith("Person 07"))).toBe(true);
    expect(dom.all("account-row")).toHaveLength(10);
  });

  it("never shows a search's answer once a newer search was made", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    const held = server.hold("/api/v1/accounts/directory");
    await searchFor("sam");
    await searchFor("ann");
    held.release();
    await settle();
    expect(names()).toEqual(["Ann Lee"]);
  });

  it("never appends a page that answers after the filter changed", async () => {
    const server = ownerServer(many(70).concat([JO]));
    await dom.render("/settings/accounts", server);
    const held = server.hold("/api/v1/accounts/directory");
    await click(dom.required("accounts-more"));
    await choose(dom.container(), dom.required("accounts-status"), "Deactivated");
    held.release();
    await settle();
    expect(names()).toEqual(["Jo Chen"]);
  });

  it("drops a late answer by itself, even one its cancelled request still delivers", async () => {
    const server = ownerServer(many(80), { ignoreAborts: true });
    await dom.render("/settings/accounts", server);
    const page = server.hold("/api/v1/accounts/directory");
    await click(dom.required("accounts-more"));
    await searchFor("person 07");
    page.release();
    await settle();
    expect(dom.all("account-row")).toHaveLength(10);
    const first = server.hold("/api/v1/accounts/directory");
    await searchFor("person 01");
    await searchFor("person 02");
    first.release();
    await settle();
    expect(names().every((name) => name.startsWith("Person 02"))).toBe(true);
  });

  it("drops an answer that arrives after the page closed", async () => {
    const server = ownerServer();
    const held = server.hold("/api/v1/accounts/directory");
    const { history } = await dom.render("/settings/accounts", server);
    history.push("/settings/access");
    await settle();
    held.release();
    await settle();
    expect(dom.query("accounts-page")).toBeNull();
    expect(dom.text()).not.toContain("Sam Rivera");
  });
});

// ----- States ------------------------------------------------------------------------------------

describe("the directory's states", () => {
  it("shows five skeleton rows while the first page loads", async () => {
    const server = ownerServer();
    const held = server.hold("/api/v1/accounts/directory");
    await dom.render("/settings/accounts", server);
    const group = dom.container().querySelector('[aria-busy="true"]');
    expect(group?.textContent).toBe("Loading Accounts");
    expect(group?.querySelectorAll(":scope > :not(.ek-visually-hidden)")).toHaveLength(5);
    held.release();
    await settle();
    expect(names()).toHaveLength(3);
  });

  it.each([
    [
      "not permitted",
      json({ code: "AUTHORIZATION_DENIED" }, 403),
      "accounts-failure-not-permitted",
      "You can't open the Accounts directory.",
      false,
    ],
    [
      "read failed",
      json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503),
      "accounts-failure-read-failed",
      "Couldn't load Accounts. Try again.",
      true,
    ],
    [
      "not recorded",
      json({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" }, 503),
      "accounts-failure-not-recorded",
      "Accounts can't be shown because this view couldn't be recorded. Try again later.",
      true,
    ],
  ] as const)("says %s in plain words, with Details, and asks again only on Try again", async (_name, answer, testId, message, retry) => {
    const server = ownerServer(PEOPLE, {
      respond: (call) =>
        call.path === "/api/v1/accounts/directory"
          ? new Response(answer.clone().body, {
              headers: {
                ...Object.fromEntries(answer.headers),
                "x-request-id": "3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f",
              },
              status: answer.status,
            })
          : undefined,
    });
    await dom.render("/settings/accounts", server);
    expect(dom.required(testId).textContent).toBe(message);
    const details = dom.required("accounts-failure-details").textContent ?? "";
    expect(details).toContain("Code: ");
    // Who to ask if it keeps happening is detail on demand, only where someone else must look.
    expect(details.includes("ask your host operator to check the security audit")).toBe(
      testId === "accounts-failure-not-recorded",
    );
    expect(details).toContain("Request: 3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f");
    // An audit failure is never shown as an empty directory.
    expect(dom.query("accounts-none")).toBeNull();
    expect(dom.query("accounts-list")).toBeNull();
    await settle(30);
    expect(directoryCalls(server)).toHaveLength(1);
    expect(dom.query("accounts-failure-retry") !== null).toBe(retry);
    if (retry) {
      await click(dom.required("accounts-failure-retry"));
      expect(directoryCalls(server)).toHaveLength(2);
    }
  });

  it("never shows the earlier rows when a new search fails", async () => {
    const server = ownerServer();
    await dom.render("/settings/accounts", server);
    server.respond = (call) =>
      call.path === "/api/v1/accounts/directory"
        ? json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503)
        : undefined;
    await searchFor("sam");
    expect(dom.query("accounts-list")).toBeNull();
    expect(dom.text()).not.toContain("Sam Rivera");
    expect(dom.query("accounts-failure-read-failed")).not.toBeNull();
  });

  it("phrases an unreadable or unreachable answer generically, never as no Accounts", async () => {
    const server = ownerServer(PEOPLE, {
      respond: (call) =>
        call.path === "/api/v1/accounts/directory"
          ? json({ accounts: [{ id: "u_x" }], nextCursor: null }, 200)
          : undefined,
    });
    await dom.render("/settings/accounts", server);
    expect(dom.required("accounts-failure-other").textContent).toBe(
      "The answer couldn't be read. Reload the page, and try again.",
    );
    expect(dom.query("accounts-none")).toBeNull();
  });
});

// ----- The rate limit ------------------------------------------------------------------------------

describe("the directory's rate limit (the wait shared with Find an Account)", () => {
  const limited = (headers: Record<string, string>) =>
    ownerServer(PEOPLE, {
      respond: (call) =>
        call.path === "/api/v1/accounts/directory" || /^\/api\/v1\/accounts\/u_/u.test(call.path)
          ? json({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" }, 429, headers)
          : undefined,
    });

  it("counts down from Retry-After on a monotonic clock, disables every control that would ask, and asks nothing when it ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    let clock = 1_000_000;
    const server = limited({ "retry-after": "125" });
    await dom.render("/settings/accounts", server, { monotonic: () => clock });
    expect(plain(dom.required("accounts-failure-limited").textContent)).toBe(
      "You've viewed a lot of Accounts in a short time. You can continue in 3 minutes.",
    );
    // The wait itself is not re-announced as it changes.
    expect(dom.required("accounts-failure-limited-wait").getAttribute("aria-live")).toBe("off");
    // It is announced by its own notice, the one live region holding it (#272).
    expect(dom.required("accounts-failure-limited").closest(LIVE)?.getAttribute("role")).toBe(
      "status",
    );
    expect(liveRegionsHolding(dom.required("accounts-failure-limited"))).toBe(1);
    for (const testId of ["accounts-search-submit", "accounts-failure-retry"]) {
      expect((dom.required(testId) as HTMLButtonElement).disabled, testId).toBe(true);
    }
    expect(dom.required("accounts-status").hasAttribute("disabled")).toBe(true);
    await searchFor("sam");
    expect(directoryCalls(server)).toHaveLength(1);

    clock += 65_000;
    await act(async () => {
      vi.advanceTimersByTime(65_000);
    });
    expect(plain(dom.required("accounts-failure-limited-wait").textContent)).toBe(
      "You can continue in 1 minute.",
    );
    clock += 31_000;
    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    expect(plain(dom.required("accounts-failure-limited-wait").textContent)).toBe(
      "You can continue in 29 seconds.",
    );
    clock += 29_000;
    await act(async () => {
      vi.advanceTimersByTime(29_000);
    });
    expect(plain(dom.required("accounts-failure-limited").textContent)).toBe(
      "You've viewed a lot of Accounts in a short time. You can continue now.",
    );
    expect((dom.required("accounts-failure-retry") as HTMLButtonElement).disabled).toBe(false);
    await settle(10);
    expect(directoryCalls(server)).toHaveLength(1);
    server.respond = undefined;
    await click(dom.required("accounts-failure-retry"));
    expect(directoryCalls(server)).toHaveLength(2);
    expect(names()).toHaveLength(3);
  });

  it("follows the monotonic clock, not the timer, when the computer sleeps", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    let clock = 5_000;
    await dom.render("/settings/accounts", limited({ "retry-after": "600" }), {
      monotonic: () => clock,
    });
    expect(plain(dom.required("accounts-failure-limited-wait").textContent)).toBe(
      "You can continue in 10 minutes.",
    );
    // Asleep for nine minutes: one late timer, and the wait shown is what is really left.
    clock += 9 * 60_000;
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(plain(dom.required("accounts-failure-limited-wait").textContent)).toBe(
      "You can continue in 1 minute.",
    );
  });

  it.each([
    ["missing", {}],
    ["malformed", { "retry-after": "soon" }],
    ["a date", { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }],
    ["negative", { "retry-after": "-5" }],
  ])("never invents a wait when Retry-After is %s", async (_what, headers) => {
    const server = limited(headers as Record<string, string>);
    await dom.render("/settings/accounts", server);
    expect(plain(dom.required("accounts-failure-limited").textContent)).toBe(
      "You've viewed a lot of Accounts in a short time. Try again later.",
    );
    expect((dom.required("accounts-failure-retry") as HTMLButtonElement).disabled).toBe(false);
    await settle(20);
    expect(directoryCalls(server)).toHaveLength(1);
  });

  it("clears its timer when the page closes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const { history } = await dom.render("/settings/accounts", limited({ "retry-after": "90" }), {
      monotonic: () => 0,
    });
    const before = clear.mock.calls.length;
    history.push("/settings");
    await settle();
    expect(clear.mock.calls.length).toBeGreaterThan(before);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is the same wait for Find an Account, which says when it may search again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    let clock = 0;
    const server = createAccessServer({
      access: { findAccount: true },
      respond: (call) =>
        call.path === "/api/v1/accounts/lookup"
          ? json({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" }, 429, { "retry-after": "45" })
          : undefined,
    });
    await dom.render("/settings/access", server, { monotonic: () => clock });
    await type(dom.required("find-account-email"), "sam@example.org");
    await submit(dom.required("find-account"));
    expect(plain(dom.required("find-account-limited").textContent)).toBe(
      "You've searched for a lot of addresses in a short time. You can search again in 45 seconds.",
    );
    expect((dom.required("find-account-submit") as HTMLButtonElement).disabled).toBe(true);
    clock += 45_000;
    await act(async () => {
      vi.advanceTimersByTime(45_000);
    });
    expect(plain(dom.required("find-account-limited").textContent)).toBe(
      "You've searched for a lot of addresses in a short time. You can search again now.",
    );
    expect((dom.required("find-account-submit") as HTMLButtonElement).disabled).toBe(false);
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });
});

// ----- An Account's details ------------------------------------------------------------------------

describe("an Account's details", () => {
  it("shows the Account's own data, with a generic browser title", async () => {
    const server = ownerServer();
    const { titles } = await dom.render("/settings/accounts", server);
    await click(dom.all("account-row-link")[0] ?? null);
    expect(detailCalls(server).map((call) => call.url)).toEqual([
      "https://dashboard.example.test/api/v1/accounts/u_sam",
    ]);
    expect(plain(dom.required("account-details-name").textContent)).toBe("Sam Rivera");
    expect(plain(dom.required("account-details-email").textContent)).toBe("sam@example.org");
    // Each fact once: the heading names the Account, its email, and its status; About the rest.
    expect(dom.required("account-fact-email").textContent).toBe("Verified");
    expect(dom.required("account-fact-created").textContent).toBe("12 March 2026");
    const page = plain(dom.required("account-details").textContent);
    expect(page.split("sam@example.org")).toHaveLength(2);
    expect(page.split("Sam Rivera")).toHaveLength(2);
    expect(dom.required("account-fact-owner").textContent).toBe("Yes");
    expect(dom.required("account-fact-id").textContent).toContain("u_sam");
    expect(titles.at(-1)).toBe("Account details");
    expect(titles.join(" ")).not.toMatch(/Sam|sam@/u);
    expect(dom.required("account-details").textContent).not.toMatch(/member|person|group/iu);
  });

  it("goes back to Accounts", async () => {
    const server = ownerServer();
    const { history } = await dom.render(`/settings/accounts/${SAM.id}`, server);
    const back = dom.container().querySelector<HTMLAnchorElement>("a.ek-page-header__back");
    expect(back?.getAttribute("href")).toBe("/settings/accounts");
    expect(plain(back?.textContent)).toContain("Back to Accounts");
    await click(back ?? null);
    expect(history.entries.at(-1)).toBe("/settings/accounts");
  });

  it("names an Account with no display name by its email, and never by its email in a sentence", async () => {
    const blank = directoryAccount({
      displayName: "  ",
      email: "no.name@example.org",
      id: "u_blank",
    });
    await dom.render(`/settings/accounts/${blank.id}`, ownerServer([blank]));
    expect(plain(dom.required("account-details-name").textContent)).toBe("no.name@example.org");
    expect(dom.required("account-details-email").textContent).toBe("No display name");
    expect(dom.required("account-status-panel").textContent).not.toContain("no.name@");
  });

  it("says in one sentence what deactivation does, that a host operator does it, and keeps the rest on demand", async () => {
    const server = ownerServer([ANN, SAM]);
    await dom.render(`/settings/accounts/${ANN.id}`, server);
    expect(dom.required("account-status-summary").textContent).toBe(
      "Deactivating this Account signs them out and prevents sign-in. Their existing access is preserved.",
    );
    expect(dom.required("account-status-operator").textContent).toBe(
      "Only your host operator can deactivate an Account.",
    );
    // The consequences and the command are instructions, closed until asked for.
    const instructions = dom.required("account-status-instructions") as HTMLDetailsElement;
    expect(instructions.tagName).toBe("DETAILS");
    expect(instructions.open).toBe(false);
    expect(instructions.querySelector("summary")?.textContent).toBe("Deactivation instructions");
    expect(instructions.contains(dom.required("account-command"))).toBe(true);
    // Every consequence ADR 0088 §3 and ADR 0097 §5 name is still there, inside.
    expect(
      [...dom.required("account-status-effects").querySelectorAll("li")].map((item) =>
        plain(item.textContent),
      ),
    ).toEqual([
      "Every session ends at once, and sign-in is refused.",
      "Roles and access are kept on record but give nothing: the Account can do only what everyone can.",
      "Modules are told the Account was deactivated.",
      "Nothing is deleted.",
      "The only active platform owner can't be deactivated.",
    ]);
    expect(instructions.contains(dom.required("account-status-effects"))).toBe(true);
    expect(dom.query("account-last-owner")).toBeNull();
    const panel = dom.required("account-status-panel");
    // The only controls are Copy: nothing changes a status.
    expect(
      [...panel.querySelectorAll("button")].map((control) => control.textContent?.trim()),
    ).toEqual(["Copy command", "Copy command"]);
    expect(panel.querySelectorAll("a")).toHaveLength(0);
    // The status itself is the heading's badge, not repeated as the panel's title.
    expect(panel.closest("section")?.querySelector("h2")?.textContent).toBe("Status");
  });

  it("says in one sentence what reactivation restores, and keeps what stays off on demand", async () => {
    await dom.render(`/settings/accounts/${JO.id}`, ownerServer());
    expect(dom.required("account-status-summary").textContent).toBe(
      "This Account cannot sign in. Reactivating it restores sign-in and any access that is still valid.",
    );
    expect(dom.required("account-status-operator").textContent).toBe(
      "Only your host operator can reactivate an Account.",
    );
    const instructions = dom.required("account-status-instructions") as HTMLDetailsElement;
    expect(instructions.open).toBe(false);
    expect(instructions.querySelector("summary")?.textContent).toBe("Reactivation instructions");
    expect(
      [...dom.required("account-status-effects").querySelectorAll("li")].map((item) =>
        plain(item.textContent),
      ),
    ).toEqual([
      "They sign in again, with a new session.",
      "Access that is still valid works again, including anything given while the Account was deactivated.",
      "Access that has ended or doesn't count stays off: expired or removed access, archived roles, and permissions that are turned off or waiting for review.",
      "Modules are told the Account was reactivated.",
    ]);
    // Reviewing their access is suggested in the instructions, with no second link.
    expect(dom.required("account-review-first").textContent).toBe(
      "Consider reviewing their access first.",
    );
    expect(instructions.contains(dom.required("account-review-first"))).toBe(true);
    expect(dom.required("account-status-panel").querySelectorAll("a")).toHaveLength(0);
    expect(dom.required("account-fact-email").textContent).toBe("Not verified");
  });

  it("says the host command will refuse the only active platform owner, from the server's answer alone", async () => {
    // Two owners, one deactivated: the server's own flag decides, never a count in the browser.
    const retired = directoryAccount({ id: "u_old", platformOwner: true, status: "deactivated" });
    await dom.render(`/settings/accounts/${SAM.id}`, ownerServer([SAM, retired, ANN]));
    expect(plain(dom.required("account-last-owner").textContent)).toBe(
      "This is the only active platform owner. It can't be deactivated until another platform owner is active.",
    );
    // A warning that applies now is always in view, never behind the instructions.
    expect(
      dom.required("account-status-instructions").contains(dom.required("account-last-owner")),
    ).toBe(false);
    // The command is still given: the page promises nothing about whether it will succeed.
    expect(dom.query("account-command")).not.toBeNull();
    await dom.unmount();
    const server = ownerServer([SAM, ANN], {
      respond: (call) =>
        call.path === `/api/v1/accounts/${SAM.id}`
          ? json({ account: { ...SAM, onlyActivePlatformOwner: false } }, 200)
          : undefined,
    });
    await dom.render(`/settings/accounts/${SAM.id}`, server);
    expect(dom.query("account-last-owner")).toBeNull();
  });

  it("reloads only when asked, and never polls", async () => {
    const server = ownerServer();
    await dom.render(`/settings/accounts/${SAM.id}`, server);
    await settle(40);
    expect(detailCalls(server)).toHaveLength(1);
    await click(dom.required("account-details-reload"));
    expect(detailCalls(server)).toHaveLength(2);
  });

  it.each([
    [
      "missing",
      json({ code: "ACCOUNT_NOT_FOUND" }, 404),
      "account-details-missing",
      "There's no Account with this ID.",
    ],
    [
      "not permitted",
      json({ code: "AUTHORIZATION_DENIED" }, 403),
      "account-details-failure-not-permitted",
      "You can't open the Accounts directory.",
    ],
    [
      "read failed",
      json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503),
      "account-details-failure-read-failed",
      "Couldn't load this Account. Try again.",
    ],
    [
      "not recorded",
      json({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" }, 503),
      "account-details-failure-not-recorded",
      "This Account can't be shown because this view couldn't be recorded. Try again later.",
    ],
    [
      "rate limited",
      json({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" }, 429),
      "account-details-failure-limited",
      "You've viewed a lot of Accounts in a short time. Try again later.",
    ],
    [
      "about another Account",
      json({ account: { ...ANN, onlyActivePlatformOwner: false } }, 200),
      "account-details-failure-other",
      "The answer couldn't be read. Reload the page, and try again.",
    ],
  ] as const)("says %s, and shows no Account data", async (_name, answer, testId, message) => {
    const server = ownerServer(PEOPLE, {
      respond: (call) => (call.path === `/api/v1/accounts/${SAM.id}` ? answer.clone() : undefined),
    });
    await dom.render(`/settings/accounts/${SAM.id}`, server);
    expect(plain(dom.required(testId).textContent)).toBe(message);
    // Every failure has its Details: the code, and the request id when there is one.
    expect(
      dom.required("account-details-status-area").querySelector("details")?.textContent,
    ).toContain("Code: ");
    expect(dom.query("account-facts")).toBeNull();
    expect(dom.query("account-status-panel")).toBeNull();
    expect(dom.text()).not.toMatch(/Sam Rivera|Ann Lee|sam@|ann@/u);
    await settle(20);
    expect(detailCalls(server)).toHaveLength(1);
  });

  it("shows nothing of the previous Account while the next loads", async () => {
    const server = ownerServer();
    const { history } = await dom.render(`/settings/accounts/${SAM.id}`, server);
    const held = server.hold(`/api/v1/accounts/${ANN.id}`);
    history.push(`/settings/accounts/${ANN.id}`);
    await settle();
    expect(dom.text()).not.toContain("Sam Rivera");
    expect(dom.query("account-facts")).toBeNull();
    held.release();
    await settle();
    expect(plain(dom.required("account-details-name").textContent)).toBe("Ann Lee");
  });

  it("drops a detail that answers after moving to another Account", async () => {
    const server = ownerServer();
    const held = server.hold(`/api/v1/accounts/${SAM.id}`);
    const { history } = await dom.render(`/settings/accounts/${SAM.id}`, server);
    history.push(`/settings/accounts/${ANN.id}`);
    await settle();
    held.release();
    await settle();
    expect(plain(dom.required("account-details-name").textContent)).toBe("Ann Lee");
    expect(dom.text()).not.toContain("Sam Rivera");
  });
});

// ----- Roles & Access from an Account's details ------------------------------------------------

describe("an Account's access, opened from its details", () => {
  it("opens without inspecting, goes back to the details, and keeps that across tabs", async () => {
    const server = ownerServer(PEOPLE, { names: { [ANN.id]: "Ann Lee" } });
    const { history } = await dom.render(`/settings/accounts/${ANN.id}`, server);
    const link = dom.required("account-open-access");
    expect(link.getAttribute("href")).toBe(
      `/settings/access/accounts/${ANN.id}?return=%2Fsettings%2Faccounts%2F${ANN.id}`,
    );
    await click(link);
    expect(dom.query("account-access")).not.toBeNull();
    // Opening is not inspecting (design §8 P5), and the details' data isn't handed over.
    expect(server.to(/\/access$/u, "GET").filter((call) => call.path.includes(ANN.id))).toEqual([]);
    expect(dom.query("account-access-name")?.textContent).not.toContain("ann@church.test");
    const back = () => dom.container().querySelector<HTMLAnchorElement>("a.ek-page-header__back");
    expect(back()?.getAttribute("href")).toBe(`/settings/accounts/${ANN.id}`);
    expect(plain(back()?.textContent)).toContain("Back to Account");
    const tabs = [...dom.container().querySelectorAll<HTMLElement>('[role="tab"]')];
    await click(tabs.find((tab) => tab.textContent === "Direct access") ?? null);
    expect(history.entries.at(-1)).toContain("return=%2Fsettings%2Faccounts%2Fu_ann");
    expect(history.entries.at(-1)).toContain("tab=");
    expect(plain(back()?.textContent)).toContain("Back to Account");
    await click(back());
    expect(history.entries.at(-1)).toBe(`/settings/accounts/${ANN.id}`);
    expect(dom.query("account-details")).not.toBeNull();
  });

  it("goes back to Roles & Access when opened directly, or with any other return target", async () => {
    for (const path of [
      `/settings/access/accounts/${ANN.id}`,
      `/settings/access/accounts/${ANN.id}?return=%2Fsettings%2Faccounts%2F${SAM.id}`,
      `/settings/access/accounts/${ANN.id}?return=%2Fsettings%2Faccounts`,
      `/settings/access/accounts/${ANN.id}?return=https%3A%2F%2Fevil.example`,
      `/settings/access/accounts/${ANN.id}?return=%2Fsettings%2Faccounts%2F${ANN.id}%3Fx%3D1`,
    ]) {
      await dom.unmount();
      await dom.render(path, ownerServer());
      const back = dom.container().querySelector("a.ek-page-header__back");
      expect(back?.getAttribute("href"), path).toBe("/settings/access");
      expect(back?.textContent, path).toContain("Back to Roles & Access");
    }
  });

  it("doesn't go back to details the viewer can't open", async () => {
    const server = createAccessServer({ access: { inspect: true }, directory: PEOPLE });
    await dom.render(
      `/settings/access/accounts/${ANN.id}?return=%2Fsettings%2Faccounts%2F${ANN.id}`,
      server,
    );
    expect(dom.container().querySelector("a.ek-page-header__back")?.textContent).toContain(
      "Back to Roles & Access",
    );
  });
});

// ----- Host commands ------------------------------------------------------------------------------

describe("host commands are copied, never run", () => {
  it("gives the reference deployment's command, the source checkout's under a disclosure, and the guide's section", async () => {
    await dom.render(`/settings/accounts/${ANN.id}`, ownerServer());
    expect(dom.required("account-command").querySelector("code")?.textContent).toBe(
      "docker compose run --rm migrations node core/dist/cli/account-status.js --deactivate --account u_ann",
    );
    const source = dom.required("account-command-source") as HTMLDetailsElement;
    expect(source.tagName).toBe("DETAILS");
    expect(source.open).toBe(false);
    expect(source.querySelector("summary")?.textContent).toBe("From a source checkout");
    expect(source.querySelector("code")?.textContent).toBe(
      "pnpm accounts:deactivate -- --account u_ann",
    );
    expect(dom.required("account-command-guide").textContent).toBe(
      "Operator guide: “Changing an Account's status”.",
    );
    await dom.unmount();
    await dom.render(`/settings/accounts/${JO.id}`, ownerServer());
    expect(dom.required("account-command").querySelector("code")?.textContent).toBe(
      "docker compose run --rm migrations node core/dist/cli/account-status.js --reactivate --account u_jo",
    );
    expect(dom.required("account-command-pnpm").querySelector("code")?.textContent).toBe(
      "pnpm accounts:reactivate -- --account u_jo",
    );
  });

  it("copies the exact command on a click, asking nothing, and says when the clipboard refuses", async () => {
    const server = ownerServer();
    await dom.render(`/settings/accounts/${ANN.id}`, server);
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const asked = server.calls.length;
    await click(button(dom.required("account-command"), "Copy command"));
    expect(writeText).toHaveBeenCalledWith(
      "docker compose run --rm migrations node core/dist/cli/account-status.js --deactivate --account u_ann",
    );
    expect(dom.required("account-command").textContent).toContain("Copied.");
    expect(server.calls).toHaveLength(asked);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
    });
    await click(button(dom.required("account-command-pnpm"), "Copy command"));
    expect(dom.required("account-command-pnpm").textContent).toContain(
      "This browser couldn't copy it. Select the text and copy it instead.",
    );
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });

  it.each([
    ["a leading hyphen", "-rf"],
    ["a quote", "o'brien"],
    ["a double quote", 'a"b'],
    ["a space", "a b"],
    ["a dollar", "$HOME"],
    ["a backtick", "a`id`"],
    ["a semicolon", "a;rm"],
    ["a slash", "a/b"],
    ["a non-ASCII letter", "ünïcode"],
  ])("gives no command for an id with %s, only the guidance", async (_what, id) => {
    const odd = directoryAccount({ displayName: "Odd Id", id });
    const server = ownerServer([odd]);
    await dom.render(dashboardPath({ accountId: id, kind: "account-details" }), server);
    expect(plain(dom.required("account-details-name").textContent)).toBe("Odd Id");
    expect(dom.required("account-command-unavailable").textContent).toBe(
      "This Account's ID can't be used safely in a command. Ask your host operator to find this Account by its sign-in email.",
    );
    expect(dom.query("account-command")).toBeNull();
    expect(dom.query("account-command-pnpm")).toBeNull();
    const panel = dom.required("account-status-panel").textContent ?? "";
    expect(panel).not.toContain("account-status.js");
    expect(panel).not.toContain("accounts:deactivate");
    expect(panel).not.toContain(id);
  });

  it("never names an Account's name or email in a command", async () => {
    await dom.render(`/settings/accounts/${SAM.id}`, ownerServer());
    for (const code of dom.required("account-status-panel").querySelectorAll("code")) {
      expect(code.textContent).not.toMatch(/Sam|sam@example/u);
    }
  });
});

// ----- No change from the browser, and isolation ----------------------------------------------

describe("nothing here changes an Account, and nothing crosses viewers", () => {
  it("makes no lifecycle request on any path through both pages", async () => {
    const server = ownerServer(many(60).concat([JO, SAM]));
    const { history } = await dom.render("/settings/accounts", server);
    await searchFor("example.org");
    await click(dom.required("accounts-more"));
    await choose(dom.container(), dom.required("accounts-status"), "Deactivated");
    await click(dom.all("account-row-link")[0] ?? null);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    });
    await click(button(dom.required("account-command"), "Copy command"));
    await click(dom.required("account-details-reload"));
    history.push(`/settings/accounts/${SAM.id}`);
    await settle();
    expect(server.mutations()).toEqual([]);
    expect(
      server.calls.filter((call: AccessCall) =>
        /deactivat|reactivat|status|delete/iu.test(`${call.method} ${call.path}`),
      ),
    ).toEqual([]);
    expect(server.calls.every((call) => call.method === "GET" || call.method === "POST")).toBe(
      true,
    );
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });

  it("starts fresh for another Account signing in: no search, rows, or late answer of the last", async () => {
    const server = ownerServer(PEOPLE, {
      signIns: { "other@example.test": "u_other" },
    });
    await dom.render("/settings/accounts", server);
    await searchFor("sam");
    expect(names()).toEqual(["Sam Rivera"]);
    const held = server.hold("/api/v1/accounts/directory");
    await searchFor("ann");
    await click(dom.required("host-account-menu"));
    await click(dom.required("host-logout"));
    await settle(20);
    await type(dom.required("login-email"), "other@example.test");
    await type(dom.required("login-password"), "correct password");
    await submit((dom.required("login-email") as HTMLInputElement).form);
    await settle(20);
    held.release();
    await settle(20);
    expect(dom.query("accounts-page")).not.toBeNull();
    expect((dom.required("accounts-search-text") as HTMLInputElement).value).toBe("");
    expect(dom.query("accounts-search-chip")).toBeNull();
    expect(directoryCalls(server).at(-1)?.body).toEqual({ limit: 50 });
    expect(names()).toEqual(["Sam Rivera", "Jo Chen", "Ann Lee"]);
    expect(server.to("/api/v1/principal").length).toBeGreaterThan(1);
  });

  it("links nowhere that doesn't exist, and names no product", async () => {
    const server = ownerServer(PEOPLE, { names: {} });
    const { history } = await dom.render("/settings/accounts", server);
    for (const path of [
      "/settings",
      "/settings/accounts",
      "/settings/accounts?status=deactivated",
      `/settings/accounts/${SAM.id}`,
      `/settings/accounts/${JO.id}`,
      `/settings/access/accounts/${JO.id}?return=%2Fsettings%2Faccounts%2F${JO.id}`,
      "/settings/access",
    ]) {
      history.push(path);
      await settle();
      expectNoBrokenLinks(dom.container());
      expect(dom.container().querySelector("main")?.textContent, path).not.toMatch(/ekklesia/iu);
      // Permission review shipped with task 19d: a link to it, where there is one, is to the review.
      for (const link of dom.container().querySelectorAll('a[href*="review"]')) {
        expect(link.getAttribute("href"), path).toMatch(/^\/settings\/access\/review(?:\/|$)/u);
      }
    }
  });
});

// ----- Corrections from the independent review of #268 ------------------------------------------

describe("Find an Account keeps a known wait in view while the address is edited", () => {
  const limitedFind = (headers: Record<string, string>) =>
    createAccessServer({
      access: { findAccount: true },
      respond: (call) =>
        call.path === "/api/v1/accounts/lookup"
          ? json({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" }, 429, {
              "x-request-id": "3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f",
              ...headers,
            })
          : undefined,
    });

  it("keeps the same countdown and Details, Find disabled, and asks nothing", async () => {
    const server = limitedFind({ "retry-after": "120" });
    await dom.render("/settings/access", server, { monotonic: () => 0 });
    await type(dom.required("find-account-email"), "sam@example.org");
    await submit(dom.required("find-account"));
    const message = dom.required("find-account-limited");
    const details = dom.required("find-account-details");
    await type(dom.required("find-account-email"), "someone.else@example.org");
    await settle(10);
    // The very same elements: nothing remounts, so nothing is announced again.
    expect(dom.required("find-account-limited")).toBe(message);
    expect(dom.required("find-account-details")).toBe(details);
    expect(plain(message.textContent)).toBe(
      "You've searched for a lot of addresses in a short time. You can search again in 2 minutes.",
    );
    expect(details.textContent).toContain("Request: 3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f");
    expect((dom.required("find-account-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });

  it("still clears a limit with no readable wait, which leaves Find enabled", async () => {
    const server = limitedFind({});
    await dom.render("/settings/access", server);
    await type(dom.required("find-account-email"), "sam@example.org");
    await submit(dom.required("find-account"));
    expect(dom.query("find-account-limited")).not.toBeNull();
    await type(dom.required("find-account-email"), "other@example.org");
    expect(dom.query("find-account-limited")).toBeNull();
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });

  it("still clears a found result, so a result is only shown for the address it answered", async () => {
    const server = createAccessServer({
      access: { findAccount: true },
      lookup: { "sam@example.org": { id: "u_sam", status: "active" } },
    });
    await dom.render("/settings/access", server);
    await type(dom.required("find-account-email"), "sam@example.org");
    await submit(dom.required("find-account"));
    expect(dom.query("find-account-found")).not.toBeNull();
    await type(dom.required("find-account-email"), "sam@example.or");
    expect(dom.query("find-account-found")).toBeNull();
    expect(server.to("/api/v1/accounts/lookup")).toHaveLength(1);
  });
});

describe("an Account's details return to the same status filter, and never to a search", () => {
  it("carries ?status= to the details and back, and nothing else", async () => {
    const server = ownerServer();
    const { history } = await dom.render("/settings/accounts?status=deactivated", server);
    await searchFor("chen");
    const link = dom.required("account-row-link");
    expect(link.getAttribute("href")).toBe("/settings/accounts/u_jo?status=deactivated");
    await click(link);
    expect(history.entries.at(-1)).toBe("/settings/accounts/u_jo?status=deactivated");
    // The detail read itself takes no query: the route refuses one.
    expect(detailCalls(server).map((call) => call.url)).toEqual([
      "https://dashboard.example.test/api/v1/accounts/u_jo",
    ]);
    const back = dom.container().querySelector<HTMLAnchorElement>("a.ek-page-header__back");
    expect(back?.getAttribute("href")).toBe("/settings/accounts?status=deactivated");
    const before = directoryCalls(server).length;
    await click(back ?? null);
    expect(history.entries.at(-1)).toBe("/settings/accounts?status=deactivated");
    expect(directoryCalls(server)).toHaveLength(before + 1);
    expect(directoryCalls(server).at(-1)?.body).toEqual({ limit: 50, status: "deactivated" });
    // The search stayed in the directory's memory, which closed: it is gone.
    expect((dom.required("accounts-search-text") as HTMLInputElement).value).toBe("");
    expect(history.entries.join(" ")).not.toContain("chen");
  });

  it("links without a query when there is no filter, and ignores a status it doesn't know", async () => {
    await dom.render("/settings/accounts", ownerServer());
    expect(dom.required("account-row-link").getAttribute("href")).toBe("/settings/accounts/u_sam");
    for (const search of ["?status=all", "?status=%3Cx%3E", "?status=active&status=deactivated"]) {
      await dom.unmount();
      await dom.render(`/settings/accounts/u_sam${search}`, ownerServer());
      expect(
        dom.container().querySelector("a.ek-page-header__back")?.getAttribute("href"),
        search,
      ).toBe("/settings/accounts");
    }
  });
});

describe("a later page's authorization denial withdraws the list", () => {
  it("discards the rows, explains, and moves focus to the explanation", async () => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts", server);
    server.respond = (call) =>
      (call.body as Record<string, unknown> | undefined)?.cursor !== undefined
        ? json({ code: "AUTHORIZATION_DENIED" }, 403)
        : undefined;
    await click(dom.required("accounts-more"));
    expect(dom.query("accounts-list")).toBeNull();
    expect(dom.query("account-row")).toBeNull();
    expect(dom.query("accounts-more")).toBeNull();
    expect(dom.required("accounts-failure-not-permitted").textContent).toBe(
      "You can't open the Accounts directory.",
    );
    // Focus lands on the area that holds the denial, named by it, so it says what happened.
    const area = dom.required("accounts-status-area");
    expect(document.activeElement).toBe(area);
    expect(area.getAttribute("role")).toBe("group");
    const label = area.getAttribute("aria-labelledby");
    expect(label === null ? null : document.getElementById(label)).toBe(
      dom.required("accounts-failure-not-permitted"),
    );
    // Not a live region itself: the notice inside announces the denial (#272).
    expect(area.matches(LIVE)).toBe(false);
    expect(liveRegionsHolding(dom.required("accounts-failure-not-permitted"))).toBe(1);
    // The count of the rows it withdrew is not left behind.
    expect(dom.required("accounts-count").textContent).toBe("");
    await settle(20);
    expect(directoryCalls(server)).toHaveLength(2);
  });

  it.each([
    ["a cross-site refusal", json({ code: "CROSS_SITE_REQUEST_REFUSED" }, 403)],
    ["an unreachable server", json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503)],
  ])("keeps the rows already shown for %s, with its own state", async (_what, answer) => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts", server);
    server.respond = (call) =>
      (call.body as Record<string, unknown> | undefined)?.cursor !== undefined
        ? answer.clone()
        : undefined;
    await click(dom.required("accounts-more"));
    expect(dom.all("account-row")).toHaveLength(50);
    expect(dom.query("accounts-failure-not-permitted")).toBeNull();
    expect(dom.required("accounts-more-area").textContent).not.toBe("");
    // Nothing was withdrawn, so the status area is not named or focused.
    expect(dom.required("accounts-status-area").hasAttribute("role")).toBe(false);
    expect(document.activeElement).not.toBe(dom.required("accounts-status-area"));
  });

  it("shows no Account data when a details Reload is denied", async () => {
    const server = ownerServer();
    await dom.render(`/settings/accounts/${SAM.id}`, server);
    expect(dom.query("account-facts")).not.toBeNull();
    server.respond = (call) =>
      call.path === `/api/v1/accounts/${SAM.id}`
        ? json({ code: "AUTHORIZATION_DENIED" }, 403)
        : undefined;
    await click(dom.required("account-details-reload"));
    expect(dom.query("account-facts")).toBeNull();
    expect(dom.query("account-status-panel")).toBeNull();
    expect(dom.text()).not.toMatch(/Sam Rivera|sam@example/u);
    expect(dom.required("account-details-failure-not-permitted").textContent).toBe(
      "You can't open the Accounts directory.",
    );
  });
});

describe("a countdown is announced when it appears and when it ends, never at each tick", () => {
  /** What a screen reader could be told: text changes whose nearest live region is not `off`. */
  function watch(root: HTMLElement): {
    announceable: () => number;
    nested: () => number;
    ticks: () => number;
  } {
    let announceable = 0;
    let nested = 0;
    let ticks = 0;
    const count = (records: MutationRecord[]) => {
      for (const record of records) {
        const node =
          record.target.nodeType === Node.ELEMENT_NODE
            ? (record.target as Element)
            : record.target.parentElement;
        const live = node?.closest("[aria-live], [role='status'], [role='alert']");
        if (live?.getAttribute("aria-live") === "off") ticks += 1;
        else if (live !== null && live !== undefined) {
          announceable += 1;
          // Each announceable change is held by exactly one live region (#272).
          if (liveRegionsHolding(live) !== 1) nested += 1;
        }
      }
    };
    const observer = new MutationObserver(count);
    observer.observe(root, { characterData: true, childList: true, subtree: true });
    // Records not yet delivered are counted before every answer.
    const drain = () => count(observer.takeRecords());
    return {
      announceable: () => {
        drain();
        return announceable;
      },
      nested: () => {
        drain();
        return nested;
      },
      ticks: () => {
        drain();
        return ticks;
      },
    };
  }

  it.each([
    [
      "Accounts",
      "/settings/accounts",
      "accounts-status-area",
      "accounts-failure-limited-wait",
      "/api/v1/accounts/directory",
      "ACCOUNT_DIRECTORY_RATE_LIMITED",
    ],
    [
      "Find an Account",
      "/settings/access",
      "find-account-result",
      "find-account-limited-wait",
      "/api/v1/accounts/lookup",
      "ACCOUNT_LOOKUP_RATE_LIMITED",
    ],
  ])("on %s", async (name, path, area, waitId, route, code) => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    let clock = 0;
    const server = ownerServer(PEOPLE, {
      respond: (call) =>
        call.path === route ? json({ code }, 429, { "retry-after": "65" }) : undefined,
    });
    await dom.render(path, server, { monotonic: () => clock });
    if (name === "Find an Account") {
      await type(dom.required("find-account-email"), "sam@example.org");
      await submit(dom.required("find-account"));
    }
    expect(dom.required(waitId).getAttribute("aria-live")).toBe("off");
    const seen = watch(dom.required(area));
    // Sixty-four seconds of ticks, from "2 minutes" through "1 minute" to "1 second".
    for (let second = 0; second < 64; second += 1) {
      clock += 1_000;
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
    }
    expect(plain(dom.required(waitId).textContent)).toMatch(/in 1 second\.$/u);
    expect(seen.ticks()).toBeGreaterThan(0);
    expect(seen.announceable()).toBe(0);
    clock += 1_000;
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(dom.query(waitId)).toBeNull();
    // The end is one change of the message, announced once, by one live region.
    expect(seen.announceable()).toBeGreaterThan(0);
    expect(seen.announceable()).toBeLessThanOrEqual(2);
    expect(seen.nested()).toBe(0);
  });
});

// ----- One live region at a time (#272) -------------------------------------------------------

describe("no live region on the Accounts pages sits inside another", () => {
  const directory = (answer: Response) =>
    ownerServer(PEOPLE, {
      respond: (call) => (call.path === "/api/v1/accounts/directory" ? answer.clone() : undefined),
    });

  it.each([
    [
      "rate limited",
      json({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" }, 429, { "retry-after": "65" }),
      "accounts-failure-limited",
      "status",
    ],
    [
      "not recorded",
      json({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" }, 503),
      "accounts-failure-not-recorded",
      "alert",
    ],
    [
      "failed",
      json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503),
      "accounts-failure-read-failed",
      "alert",
    ],
    [
      "not permitted",
      json({ code: "AUTHORIZATION_DENIED" }, 403),
      "accounts-failure-not-permitted",
      "alert",
    ],
    [
      "unreadable",
      json({ accounts: [{ id: "u_x" }], nextCursor: null }, 200),
      "accounts-failure-other",
      "alert",
    ],
  ] as const)("on the directory's first page when %s: its notice alone announces it", async (_name, answer, testId, role) => {
    await dom.render("/settings/accounts", directory(answer));
    expect(dom.required(testId).closest(LIVE)?.getAttribute("role")).toBe(role);
    expect(liveRegionsHolding(dom.required(testId))).toBe(1);
    expect(nestedLiveRegions()).toEqual([]);
  });

  it.each([
    [
      "an invalidated cursor",
      json({ code: "INVALID_REQUEST" }, 400),
      "accounts-invalidated",
      "status",
    ],
    [
      "a failure",
      json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503),
      "accounts-more-failure-read-failed",
      "alert",
    ],
    [
      "a rate limit",
      json({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" }, 429, { "retry-after": "65" }),
      "accounts-more-failure-limited",
      "status",
    ],
    [
      "a denial",
      json({ code: "AUTHORIZATION_DENIED" }, 403),
      "accounts-failure-not-permitted",
      "alert",
    ],
  ] as const)("on a later page after %s, beside the count's own region", async (_name, answer, testId, role) => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts", server);
    server.respond = (call) =>
      (call.body as Record<string, unknown> | undefined)?.cursor !== undefined
        ? answer.clone()
        : undefined;
    await click(dom.required("accounts-more"));
    expect(dom.required(testId).closest(LIVE)?.getAttribute("role")).toBe(role);
    expect(liveRegionsHolding(dom.required(testId))).toBe(1);
    // The count keeps its own polite region, outside every notice.
    expect(dom.required("accounts-count").getAttribute("aria-live")).toBe("polite");
    expect(liveRegionsHolding(dom.required("accounts-count"))).toBe(1);
    expect(nestedLiveRegions()).toEqual([]);
  });

  it.each([
    ["missing", json({ code: "ACCOUNT_NOT_FOUND" }, 404), "account-details-missing", "status"],
    [
      "rate limited",
      json({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" }, 429),
      "account-details-failure-limited",
      "status",
    ],
    [
      "not recorded",
      json({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" }, 503),
      "account-details-failure-not-recorded",
      "alert",
    ],
    [
      "not permitted",
      json({ code: "AUTHORIZATION_DENIED" }, 403),
      "account-details-failure-not-permitted",
      "alert",
    ],
  ] as const)("on an Account's details when %s", async (_name, answer, testId, role) => {
    const server = ownerServer(PEOPLE, {
      respond: (call) => (call.path === `/api/v1/accounts/${SAM.id}` ? answer.clone() : undefined),
    });
    await dom.render(`/settings/accounts/${SAM.id}`, server);
    expect(dom.required(testId).closest(LIVE)?.getAttribute("role")).toBe(role);
    expect(liveRegionsHolding(dom.required(testId))).toBe(1);
    expect(dom.required("account-details-status-area").matches(LIVE)).toBe(false);
    expect(nestedLiveRegions()).toEqual([]);
  });

  /** The area's status notice: there, empty and visually hidden, before anything goes wrong. */
  const waitingStatus = (areaId: string): Element => {
    const area = dom.required(areaId);
    const status = area.querySelector(":scope > [role='status']");
    expect(status, areaId).not.toBeNull();
    expect(plain(status?.textContent).replace("!", ""), areaId).toBe("");
    expect(status?.classList.contains("ek-shell-visually-hidden"), areaId).toBe(true);
    expect(area.classList.contains("ek-shell-accounts-live--idle"), areaId).toBe(true);
    return status as Element;
  };

  it("writes a warning into a status region that was already there, so its first words are announced", async () => {
    const server = ownerServer(PEOPLE);
    await dom.render("/settings/accounts", server);
    const status = waitingStatus("accounts-status-area");
    server.respond = (call) =>
      call.path === "/api/v1/accounts/directory"
        ? json({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" }, 429, { "retry-after": "65" })
        : undefined;
    await searchFor("sam");
    // The same element: the words are a change inside it, not a region added with them.
    expect(dom.required("accounts-failure-limited").closest(LIVE)).toBe(status);
    expect(status.classList.contains("ek-shell-visually-hidden")).toBe(false);
    expect(
      dom.required("accounts-status-area").classList.contains("ek-shell-accounts-live--idle"),
    ).toBe(false);
  });

  it("does the same for a later page's invalidated cursor", async () => {
    const server = ownerServer(many(80));
    await dom.render("/settings/accounts", server);
    const status = waitingStatus("accounts-more-area");
    server.respond = (call) =>
      (call.body as Record<string, unknown> | undefined)?.cursor !== undefined
        ? json({ code: "INVALID_REQUEST" }, 400)
        : undefined;
    await click(dom.required("accounts-more"));
    expect(dom.required("accounts-invalidated").closest(LIVE)).toBe(status);
  });

  it("does the same for an Account that is no longer there, on Reload", async () => {
    const server = ownerServer();
    await dom.render(`/settings/accounts/${SAM.id}`, server);
    const status = waitingStatus("account-details-status-area");
    server.respond = (call) =>
      call.path === `/api/v1/accounts/${SAM.id}`
        ? json({ code: "ACCOUNT_NOT_FOUND" }, 404)
        : undefined;
    await click(dom.required("account-details-reload"));
    expect(dom.required("account-details-missing").closest(LIVE)).toBe(status);
  });

  it("adds a danger as an alert, leaving the status region empty", async () => {
    const server = ownerServer(PEOPLE);
    await dom.render("/settings/accounts", server);
    const status = waitingStatus("accounts-status-area");
    server.respond = (call) =>
      call.path === "/api/v1/accounts/directory"
        ? json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503)
        : undefined;
    await searchFor("sam");
    expect(dom.required("accounts-failure-read-failed").closest(LIVE)?.getAttribute("role")).toBe(
      "alert",
    );
    expect(status.isConnected).toBe(true);
    expect(plain(status.textContent).replace("!", "")).toBe("");
  });

  it("keeps the last-owner warning a single region of its own", async () => {
    await dom.render(
      `/settings/accounts/${SAM.id}`,
      ownerServer(PEOPLE, {
        respond: (call) =>
          call.path === `/api/v1/accounts/${SAM.id}`
            ? json({ account: { ...SAM, onlyActivePlatformOwner: true, platformOwner: true } }, 200)
            : undefined,
      }),
    );
    expect(liveRegionsHolding(dom.required("account-last-owner"))).toBe(1);
    expect(nestedLiveRegions()).toEqual([]);
  });
});
