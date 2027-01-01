import {
  createAuthenticatedPrincipal,
  type ModuleId,
  type ModuleRequestAuthorization,
  type ModuleScopeDirectory,
} from "@ekklesia/contracts";
import { SCOPE_COVERAGE_MAX_PARENTS } from "@ekklesia/core/authorization";
import type { RegisteredScopeDirectory } from "@ekklesia/core/modules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createScopeDirectoryAccess,
  declaredScopeTypesOf,
  SCOPE_CONTAINMENT_MAX_QUESTIONS,
  SCOPE_WITHIN_MAX_PAGES,
  scopeDirectoryModules,
  shownLabels,
} from "../src/scope-directory-access.js";

/**
 * The running modules' scope directories, asked per request (ADR 0095 §1, §2): one deadline and one
 * question budget per request, each question once; only the child's owner, for its own types or a
 * dependency's; anything but a confirmation confirms nothing; anything but a valid label hides it;
 * and nothing a module does reaches the process or the log beyond its module and scope type.
 */

const viewer = createAuthenticatedPrincipal("u_viewer");
const S = (scope: string) => scope as never;

function registered(
  moduleId: string,
  scopeType: string,
  directory: Partial<ModuleScopeDirectory>,
): RegisteredScopeDirectory {
  return Object.freeze({
    directory: { labels: () => [], ...directory } as ModuleScopeDirectory,
    moduleId: moduleId as ModuleId,
    scopeType,
  });
}

const modules = [
  { dependencies: [], id: "sites", scopeTypes: ["sites.campus"] },
  { dependencies: ["sites"], id: "people", scopeTypes: ["people.team", "people.group"] },
  { dependencies: [], id: "other", scopeTypes: ["other.team"] },
];

function access(
  directories: readonly RegisteredScopeDirectory[],
  overrides: { readonly timeoutMs?: number; readonly log?: (line: string) => void } = {},
) {
  const authorization = { check: vi.fn() } as unknown as ModuleRequestAuthorization;
  const authorizationFor = vi.fn(() => authorization);
  const services = new Map<string, unknown>([
    ["people", { database: "people-db" }],
    ["sites", { database: "sites-db" }],
    ["other", { database: "other-db" }],
  ]);
  return {
    access: createScopeDirectoryAccess({
      authorizationFor,
      directories: new Map(directories.map((entry) => [entry.scopeType, entry])),
      ...(overrides.log === undefined ? {} : { log: overrides.log }),
      modules,
      services,
      ...(overrides.timeoutMs === undefined ? {} : { timeoutMs: overrides.timeoutMs }),
    }),
    authorization,
    authorizationFor,
  };
}

// Each test starts with an empty collector, so one test's rejection can never fail another (#35).
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
process.on("unhandledRejection", onUnhandled);

beforeEach(() => {
  unhandled.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Holds `Date.now()` still, so only the deadline's real timer can end a request. Under load the
 * clock can pass a short deadline between two questions asked together, which is correct behaviour
 * but not what a test about something else means to exercise (#35).
 */
const stillClock = () => vi.spyOn(Date, "now").mockReturnValue(Date.now());

describe("who may confirm containment (ADR 0095 §2)", () => {
  it("lets the child's owner confirm its own types and a dependency's, and nothing else", () => {
    const session = access([]).access.begin();
    expect(session.mayClaim("people.team", "people.group")).toBe(true);
    expect(session.mayClaim("people.team", "people.team")).toBe(true);
    expect(session.mayClaim("people.team", "sites.campus")).toBe(true);
    // Not the other way round, not another module's, and not a type no running module declares.
    expect(session.mayClaim("sites.campus", "people.team")).toBe(false);
    expect(session.mayClaim("people.team", "other.team")).toBe(false);
    expect(session.mayClaim("people.team", "gone.team")).toBe(false);
    expect(session.mayClaim("gone.team", "people.team")).toBe(false);
  });

  it("asks only the child's owner, only about claimable parents, with its own services", async () => {
    const contains = vi.fn(async ({ parent }: { readonly parent: string }) =>
      parent.startsWith("people.team:"),
    );
    const otherContains = vi.fn(async () => true);
    const session = access([
      registered("people", "people.team", { contains }),
      registered("other", "other.team", { contains: otherContains }),
    ]).access.begin();
    await expect(
      session.confirm(S("people.team:girls"), [
        S("people.team:youth"),
        S("other.team:youth"),
        S("people.group:all"),
      ]),
    ).resolves.toEqual(["people.team:youth"]);
    expect(contains).toHaveBeenCalledTimes(2);
    expect(contains).toHaveBeenCalledWith({
      child: "people.team:girls",
      parent: "people.team:youth",
      services: { database: "people-db" },
    });
    expect(otherContains).not.toHaveBeenCalled();
  });

  it("confirms nothing for a flat type, or a type with no directory", async () => {
    const session = access([registered("people", "people.team", {})]).access.begin();
    await expect(session.confirm(S("people.team:a"), [S("people.team:b")])).resolves.toEqual([]);
    await expect(session.confirm(S("people.group:a"), [S("people.team:b")])).resolves.toEqual([]);
  });
});

describe("containment fails closed and is contained (ADR 0095 §1)", () => {
  it("confirms only exactly true", async () => {
    for (const answer of [false, "true", 1, {}, null, undefined, Promise.resolve("yes")]) {
      const session = access([
        registered("people", "people.team", { contains: () => answer as never }),
      ]).access.begin();
      await expect(
        session.confirm(S("people.team:a"), [S("people.team:b")]),
        String(answer),
      ).resolves.toEqual([]);
    }
  });

  it("contains a synchronous throw, a rejection, and a late rejection, logging the module and type only", async () => {
    const lines: string[] = [];
    let rejectLate: (reason: unknown) => void = () => undefined;
    const late = new Promise<boolean>((_resolve, reject) => {
      rejectLate = reject;
    });
    const asked: string[] = [];
    stillClock();
    const session = access(
      [
        registered("people", "people.team", {
          contains: ({ parent }) => {
            asked.push(parent);
            if (parent === "people.team:throws") throw new Error("secret-scope people.team:x");
            if (parent === "people.team:rejects") return Promise.reject(new Error("db down"));
            return late;
          },
        }),
      ],
      { log: (line) => lines.push(line), timeoutMs: 20 },
    ).access.begin();
    await expect(
      session.confirm(S("people.team:a"), [
        S("people.team:throws"),
        S("people.team:rejects"),
        S("people.team:late"),
      ]),
    ).resolves.toEqual([]);
    // Core asked the module for the late answer, so the late rejection is Core's to contain.
    expect(asked).toEqual(["people.team:throws", "people.team:rejects", "people.team:late"]);
    rejectLate(new Error("late"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandled).toEqual([]);
    expect(lines).toEqual([
      "Scope directory: module people, scope type people.team: contains failed.",
      "Scope directory: module people, scope type people.team: contains timed out.",
    ]);
    for (const secret of ["people.team:a", "people.team:throws", "secret-scope", "db down"]) {
      expect(lines.join("\n")).not.toContain(secret);
    }
  });

  it("holds every call of a request to one deadline from its first question", async () => {
    let resolveSlow: (value: boolean) => void = () => undefined;
    const slow = new Promise<boolean>((resolve) => {
      resolveSlow = resolve;
    });
    const contains = vi.fn(({ parent }: { readonly parent: string }) =>
      parent === "people.team:slow" ? slow : true,
    );
    const session = access([registered("people", "people.team", { contains })], {
      timeoutMs: 30,
    }).access.begin();
    const first = session.confirm(S("people.team:a"), [S("people.team:slow")]);
    await expect(first).resolves.toEqual([]);
    // The deadline has passed: a later question in the same request is not asked at all.
    await expect(session.confirm(S("people.team:b"), [S("people.team:fast")])).resolves.toEqual([]);
    expect(contains).toHaveBeenCalledTimes(1);
    resolveSlow(true);
    // A new request has its own deadline.
    const next = access([registered("people", "people.team", { contains: () => true })], {
      timeoutMs: 30,
    }).access.begin();
    await expect(next.confirm(S("people.team:b"), [S("people.team:fast")])).resolves.toEqual([
      "people.team:fast",
    ]);
  });

  it("asks nothing more once the deadline's timer has fired, even while the clock is behind it (#112)", async () => {
    // Node's timers run on the event loop's cached time, so the timer can fire a little before
    // `Date.now()` reaches the deadline. Held still here, the clock never reaches it at all: only
    // the timer can say the deadline has passed, and once it has, nothing more is asked.
    stillClock();
    const never = new Promise<boolean>(() => undefined);
    const contains = vi.fn(({ parent }: { readonly parent: string }) =>
      parent === "people.team:slow" ? never : true,
    );
    const session = access([registered("people", "people.team", { contains })], {
      timeoutMs: 30,
    }).access.begin();
    await expect(session.confirm(S("people.team:a"), [S("people.team:slow")])).resolves.toEqual([]);
    await expect(session.confirm(S("people.team:b"), [S("people.team:fast")])).resolves.toEqual([]);
    expect(contains).toHaveBeenCalledTimes(1);
  });

  it("asks each question once per request, and at most the budget", async () => {
    const contains = vi.fn(() => true);
    const session = access([registered("people", "people.team", { contains })]).access.begin();
    await session.confirm(S("people.team:a"), [S("people.team:p")]);
    await session.confirm(S("people.team:a"), [S("people.team:p")]);
    expect(contains).toHaveBeenCalledTimes(1);
    const parents = Array.from({ length: SCOPE_CONTAINMENT_MAX_QUESTIONS + 5 }, (_, index) =>
      S(`people.team:q${index}`),
    );
    const confirmed = await session.confirm(S("people.team:b"), parents);
    expect(contains).toHaveBeenCalledTimes(SCOPE_CONTAINMENT_MAX_QUESTIONS);
    expect(confirmed).toHaveLength(SCOPE_CONTAINMENT_MAX_QUESTIONS - 1);
  });
});

describe("labels (ADR 0095 §1, §7)", () => {
  it("asks once per scope type, with the viewer, request-bound authorization, and services", async () => {
    const labels = vi.fn(({ scopes }: { readonly scopes: readonly string[] }) =>
      scopes.map((scope) => ({ label: `Team ${scope.slice(12)}` })),
    );
    const {
      access: directories,
      authorization,
      authorizationFor,
    } = access([registered("people", "people.team", { labels })]);
    const shown = await directories
      .begin()
      .labels(viewer, [S("people.team:b"), S("people.team:a"), S("people.team:a")]);
    expect([...shown]).toEqual([
      ["people.team:a", { kind: "shown", label: "Team a" }],
      ["people.team:b", { kind: "shown", label: "Team b" }],
    ]);
    expect([...shownLabels(shown)]).toEqual([
      ["people.team:a", "Team a"],
      ["people.team:b", "Team b"],
    ]);
    expect(labels).toHaveBeenCalledTimes(1);
    expect(labels).toHaveBeenCalledWith({
      authorization,
      scopes: ["people.team:a", "people.team:b"],
      services: { database: "people-db" },
      viewer,
    });
    expect(authorizationFor).toHaveBeenCalledWith("people", viewer);
  });

  it("shows only exactly a plain label of 1 to 120 characters, and tells hidden from malformed, item by item", async () => {
    const answers: unknown[] = [
      { label: "Youth" },
      { hidden: true },
      { label: "" },
      { label: "   " },
      { label: "x".repeat(121) },
      { label: "x".repeat(120) },
      { label: "Bell\u0007" },
      { label: "Line\nbreak" },
      { label: "evil‮override" },
      { label: "Youth", extra: 1 },
      { label: 42 },
      "Youth",
      null,
    ];
    const scopes = answers.map((_answer, index) =>
      S(`people.team:${String(index).padStart(2, "0")}`),
    );
    const session = access([
      registered("people", "people.team", { labels: () => answers as never }),
    ]).access.begin();
    const outcomes = await session.labels(viewer, scopes);
    expect([...outcomes].map(([scope, outcome]) => [scope.slice(12), outcome])).toEqual([
      ["00", { kind: "shown", label: "Youth" }],
      ["01", { kind: "hidden" }],
      ["02", { kind: "unavailable" }],
      ["03", { kind: "unavailable" }],
      ["04", { kind: "unavailable" }],
      ["05", { kind: "shown", label: "x".repeat(120) }],
      ["06", { kind: "unavailable" }],
      ["07", { kind: "unavailable" }],
      ["08", { kind: "unavailable" }],
      ["09", { kind: "unavailable" }],
      ["10", { kind: "unavailable" }],
      ["11", { kind: "unavailable" }],
      ["12", { kind: "unavailable" }],
    ]);
    expect([...shownLabels(outcomes)]).toEqual([
      ["people.team:00", "Youth"],
      ["people.team:05", "x".repeat(120)],
    ]);
  });

  it("hides every label of a type on a wrong count, a failure, a timeout, or an unreadable answer", async () => {
    const lines: string[] = [];
    const never = new Promise<never>(() => undefined);
    const unreadable = new Proxy([], {
      get: () => {
        throw new Error("boom");
      },
    });
    for (const [labels, outcome] of [
      [() => [{ label: "One" }], "answered malformed"],
      [() => "Youth", "answered malformed"],
      // Reading the answer itself throws (its `then`): a failure.
      [() => unreadable, "failed"],
      // An item that throws when read.
      [
        () => [
          {
            get label() {
              throw new Error("boom");
            },
          },
          { label: "B" },
        ],
        "answered malformed",
      ],
      [
        () => {
          throw new Error("module bug");
        },
        "failed",
      ],
      [() => Promise.reject(new Error("module bug")), "failed"],
      [() => never, "timed out"],
    ] as const) {
      const session = access([registered("people", "people.team", { labels: labels as never })], {
        log: (line) => lines.push(line),
        timeoutMs: 20,
      }).access.begin();
      const outcomes = await session.labels(viewer, [S("people.team:a"), S("people.team:b")]);
      expect([...outcomes.values()]).toEqual([{ kind: "unavailable" }, { kind: "unavailable" }]);
      expect(shownLabels(outcomes).size).toBe(0);
      expect(lines.at(-1)).toBe(
        `Scope directory: module people, scope type people.team: labels ${outcome}.`,
      );
    }
    expect(unhandled).toEqual([]);
  });

  it("asks about at most 100 scopes of a type, leaving the rest hidden", async () => {
    const labels = vi.fn(({ scopes }: { readonly scopes: readonly string[] }) =>
      scopes.map(() => ({ label: "Shown" })),
    );
    const session = access([registered("people", "people.team", { labels })]).access.begin();
    const scopes = Array.from({ length: 105 }, (_, index) =>
      S(`people.team:${String(index).padStart(3, "0")}`),
    );
    const outcomes = await session.labels(viewer, scopes);
    expect(shownLabels(outcomes).size).toBe(100);
    expect(outcomes.get("people.team:104")).toEqual({ kind: "unavailable" });
  });

  it("tells a type with no running directory apart, and shows nothing for it", async () => {
    const session = access([]).access.begin();
    const outcomes = await session.labels(viewer, [S("people.team:a")]);
    expect([...outcomes]).toEqual([["people.team:a", { kind: "missing" }]]);
    expect(shownLabels(outcomes).size).toBe(0);
  });
});

describe("composition", () => {
  it.each([
    10, 11,
  ])("reads scope types and dependencies from the running modules' manifests (version %i)", (manifestVersion) => {
    const facts = scopeDirectoryModules([
      {
        manifest: {
          dependencies: { modules: { optional: { sites: "*" }, required: { core: "*" } } },
          id: "people",
          manifestVersion,
          scopeTypes: [{ id: "people.team" }],
        } as never,
      },
      { manifest: { id: "legacy", manifestVersion: 8 } },
      {
        linksOff: [{ id: "sites", kind: "module", range: "^2.0.0", version: "1.0.0" }],
        manifest: {
          dependencies: { modules: { optional: { people: "*", sites: "^2.0.0" } } },
          id: "rooms",
          manifestVersion: 10,
        } as never,
      },
    ]);
    expect(facts).toEqual([
      { dependencies: ["core", "sites"], id: "people", scopeTypes: ["people.team"] },
      { dependencies: [], id: "legacy", scopeTypes: [] },
      // Of what it doesn't fit it gets nothing, as when that isn't installed.
      { dependencies: ["people"], id: "rooms", scopeTypes: [] },
    ]);
    expect([...declaredScopeTypesOf(facts)]).toEqual(["people.team"]);
  });
});

describe("listing coverage (ADR 0095 §5; review of #254)", () => {
  const page = (scopes: string[], more = false) => ({ more, scopes });
  const hierarchical = (
    within: (request: { readonly after?: string; readonly parent: string }) => unknown,
  ) => registered("people", "people.team", { contains: () => true, within: within as never });

  it("lists what lies within a parent, page by page, from the directories that can list it", async () => {
    const pages: Record<string, { scopes: string[]; more: boolean }> = {
      first: page(["people.team:a", "people.team:b"], true),
      "people.team:b": page(["people.team:c"]),
    };
    const within = vi.fn(
      ({ after }: { readonly after?: string }) => pages[after ?? "first"] ?? page([]),
    );
    const contains = vi.fn((_request: { readonly parent: string; readonly child: string }) => true);
    const session = access([
      registered("people", "people.team", { contains, within }),
      registered("other", "other.team", { contains: () => true }),
    ]).access.begin();
    await expect(session.covering([S("people.team:youth")])).resolves.toEqual({
      available: true,
      scopes: ["people.team:a", "people.team:b", "people.team:c"],
    });
    expect(within).toHaveBeenCalledTimes(2);
    // Each enumerated scope confirmed by the same directory's contains.
    expect(contains.mock.calls.map(([request]) => [request.parent, request.child])).toEqual([
      ["people.team:youth", "people.team:a"],
      ["people.team:youth", "people.team:b"],
      ["people.team:youth", "people.team:c"],
    ]);
    expect(within).toHaveBeenLastCalledWith(
      expect.objectContaining({ after: "people.team:b", limit: 100, parent: "people.team:youth" }),
    );
  });

  it("asks a dependent module's directory about a dependency's scope, and no other module's", async () => {
    const campus = vi.fn(() => page(["sites.campus:annex"]));
    const teams = vi.fn(() => page(["people.team:north"]));
    const others = vi.fn(() => page(["other.team:x"]));
    const session = access([
      registered("sites", "sites.campus", { contains: () => true, within: campus }),
      registered("people", "people.team", { contains: () => true, within: teams }),
      registered("other", "other.team", { contains: () => true, within: others }),
    ]).access.begin();
    await expect(session.covering([S("sites.campus:main")])).resolves.toEqual({
      available: true,
      scopes: ["people.team:north", "sites.campus:annex"],
    });
    expect(others).not.toHaveBeenCalled();
  });

  it("covers by equality alone for a flat directory, or a type with none, asking nothing", async () => {
    const labels = vi.fn(() => []);
    const session = access([registered("people", "people.team", { labels })]).access.begin();
    await expect(
      session.covering([S("people.team:youth"), S("people.group:choir")]),
    ).resolves.toEqual({ available: true, scopes: [] });
    expect(labels).not.toHaveBeenCalled();
  });

  it("is unavailable when a hierarchical directory that may claim the scopes cannot list", async () => {
    const lines: string[] = [];
    const session = access([registered("people", "people.team", { contains: () => true })], {
      log: (line) => lines.push(line),
    }).access.begin();
    await expect(session.covering([S("people.team:youth")])).resolves.toEqual({
      available: false,
    });
    // A dependency's scope too: the dependent's directory may hold scopes within it.
    await expect(
      access([registered("people", "people.team", { contains: () => true })])
        .access.begin()
        .covering([S("sites.campus:main")]),
    ).resolves.toEqual({ available: false });
    // Not when it may not claim them.
    await expect(
      access([registered("people", "people.team", { contains: () => true })])
        .access.begin()
        .covering([S("other.team:x")]),
    ).resolves.toEqual({ available: true, scopes: [] });
    expect(lines).toEqual([
      "Scope directory: module people, scope type people.team: within not provided.",
    ]);
  });

  it("enumerates nothing of a type with more claimable parents than a decision asks about", async () => {
    const within = vi.fn(() => page(["people.team:below"]));
    const parents = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        S(`people.team:p${String(index).padStart(2, "0")}`),
      );
    const at = access([hierarchical(within)]).access.begin();
    expect((await at.covering(parents(SCOPE_COVERAGE_MAX_PARENTS))).available).toBe(true);
    expect(within).toHaveBeenCalledTimes(SCOPE_COVERAGE_MAX_PARENTS);
    within.mockClear();
    // One more: a change by id asks nothing, so only equal scopes cover, and a listing agrees.
    await expect(
      access([hierarchical(within)])
        .access.begin()
        .covering(parents(SCOPE_COVERAGE_MAX_PARENTS + 1)),
    ).resolves.toEqual({ available: true, scopes: [] });
    expect(within).not.toHaveBeenCalled();
  });

  it("is unavailable, never partial, when a page is malformed, makes no progress, fails, or times out", async () => {
    const cases: readonly [
      string,
      (request: { readonly after?: string; readonly parent: string }) => unknown,
    ][] = [
      ["another type", () => page(["other.team:x"])],
      ["the parent itself", ({ parent }) => page([parent])],
      ["a repeat within a page", () => page(["people.team:a", "people.team:a"])],
      [
        "a repeat on a later page",
        ({ after }) =>
          after === undefined ? page(["people.team:a"], true) : page(["people.team:a"]),
      ],
      ["more with nothing", () => page([], true)],
      [
        "more than the limit",
        () => page(Array.from({ length: 101 }, (_, n) => `people.team:s${n}`)),
      ],
      ["an empty id", () => page(["people.team:"])],
      ["surrounding space", () => page([" people.team:a"])],
      ["a scope too long", () => page([`people.team:${"x".repeat(250)}`])],
      ["an extra key", () => ({ ...page(["people.team:a"]), total: 1 })],
      ["more that is not a boolean", () => ({ more: "no", scopes: [] })],
      ["no object", () => [["people.team:a"]]],
      [
        "a throw",
        () => {
          throw new Error("down");
        },
      ],
      ["a rejection", () => Promise.reject(new Error("down"))],
    ];
    for (const [name, within] of cases) {
      const session = access([hierarchical(within)]).access.begin();
      await expect(session.covering([S("people.team:youth")]), name).resolves.toEqual({
        available: false,
      });
    }
    // Past the deadline.
    const slow = access([hierarchical(() => new Promise(() => undefined))], { timeoutMs: 20 });
    await expect(slow.access.begin().covering([S("people.team:youth")])).resolves.toEqual({
      available: false,
    });
  });

  it("counts pages across parents and types, and past the budget is unavailable", async () => {
    let calls = 0;
    // Each directory lists one scope of its own type below each parent it is asked about.
    const lister =
      (type: string) =>
      ({ parent }: { readonly parent: string }) => {
        calls += 1;
        return page([`${type}:under-${parent.replace(":", "-")}`]);
      };
    const teams = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        S(`people.team:t${String(index).padStart(2, "0")}`),
      );
    const sites = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        S(`sites.campus:c${String(index).padStart(2, "0")}`),
      );
    // people's two directories may claim teams and campuses; sites' only campuses.
    const three = () =>
      access([
        registered("people", "people.team", {
          contains: () => true,
          within: lister("people.team"),
        }),
        registered("people", "people.group", {
          contains: () => true,
          within: lister("people.group"),
        }),
        registered("sites", "sites.campus", {
          contains: () => true,
          within: lister("sites.campus"),
        }),
      ]).access.begin();
    // 4 teams and 4 campuses: 8 + 8 + 4 pages.
    const fits = await three().covering([...teams(4), ...sites(4)]);
    expect(fits.available).toBe(true);
    expect(calls).toBe(20);
    calls = 0;
    // 7 teams and 8 campuses: 15 + 15 + 8 = 38 pages, past the budget.
    expect((await three().covering([...teams(7), ...sites(8)])).available).toBe(false);
    expect(calls).toBe(SCOPE_WITHIN_MAX_PAGES);
  });

  it("stops an enumeration that never ends at the page budget", async () => {
    let n = 0;
    const within = vi.fn(() => {
      n += 1;
      return page([`people.team:s${n}`], true);
    });
    await expect(
      access([hierarchical(within)])
        .access.begin()
        .covering([S("people.team:youth")]),
    ).resolves.toEqual({ available: false });
    expect(within).toHaveBeenCalledTimes(SCOPE_WITHIN_MAX_PAGES);
  });

  describe("confirmation: within proposes, contains decides (review of #254)", () => {
    const listing = (
      contains: (request: { readonly parent: string; readonly child: string }) => unknown,
      within: (request: { readonly parent: string }) => unknown = () =>
        page(["people.team:in", "people.team:out"]),
      overrides: { readonly timeoutMs?: number } = {},
    ) =>
      access(
        [
          registered("people", "people.team", {
            contains: contains as never,
            within: within as never,
          }),
        ],
        overrides,
      ).access.begin();

    it("is unavailable when contains refuses a scope within listed", async () => {
      const lines: string[] = [];
      const session = access(
        [
          registered("people", "people.team", {
            contains: ({ child }) => child === "people.team:in",
            within: () => page(["people.team:in", "people.team:out"]),
          }),
        ],
        { log: (line) => lines.push(line) },
      ).access.begin();
      await expect(session.covering([S("people.team:youth")])).resolves.toEqual({
        available: false,
      });
      // Logged by module and type only, never the scope.
      expect(lines).toEqual([
        "Scope directory: module people, scope type people.team: contains refused what within listed.",
      ]);
    });

    it("admits only an explicit true: a malformed answer, a failure, or a timeout confirms nothing", async () => {
      for (const [name, contains] of [
        ["the string true", () => "true"],
        ["one", () => 1],
        ["an object", () => ({ contained: true })],
        ["nothing", () => undefined],
        [
          "a throw",
          () => {
            throw new Error("down");
          },
        ],
        ["a rejection", () => Promise.reject(new Error("down"))],
      ] as const) {
        await expect(
          listing(contains as never).covering([S("people.team:youth")]),
          name,
        ).resolves.toEqual({ available: false });
      }
      await expect(
        listing(() => new Promise(() => undefined), undefined, { timeoutMs: 20 }).covering([
          S("people.team:youth"),
        ]),
      ).resolves.toEqual({ available: false });
    });

    it("asks once per enumerated parent and scope, nothing for the delegate's own scopes, and reuses the request's answers", async () => {
      // Youth holds Girls and Choir; Girls holds Choir. The delegate holds Youth and Girls.
      const below: Record<string, string[]> = {
        "people.team:girls": ["people.team:choir"],
        "people.team:youth": ["people.team:choir", "people.team:girls"],
      };
      const contains = vi.fn(({ parent, child }: { parent: string; child: string }) =>
        (below[parent] ?? []).includes(child),
      );
      const session = access([
        registered("people", "people.team", {
          contains,
          within: ({ parent }) => page(below[parent] ?? []),
        }),
      ]).access.begin();
      // A decision earlier in the request already asked about Choir within Youth.
      await session.confirm(S("people.team:choir"), [S("people.team:youth")]);
      await expect(
        session.covering([S("people.team:youth"), S("people.team:girls")]),
      ).resolves.toEqual({ available: true, scopes: ["people.team:choir"] });
      // Choir is asked about under each parent that listed it; Girls, the delegate's own, never;
      // and the earlier answer is reused.
      expect(contains.mock.calls.map(([request]) => [request.parent, request.child])).toEqual([
        ["people.team:youth", "people.team:choir"],
        ["people.team:girls", "people.team:choir"],
      ]);
    });

    it("is unavailable when one parent's within disagrees, even if another parent's confirms the same scope", async () => {
      const session = access([
        registered("people", "people.team", {
          // Choir lies within Girls, not within Adults; both list it.
          contains: ({ parent }) => parent === "people.team:girls",
          within: () => page(["people.team:choir"]),
        }),
      ]).access.begin();
      await expect(
        session.covering([S("people.team:girls"), S("people.team:adults")]),
      ).resolves.toEqual({ available: false });
    });

    it("confirms up to the question budget, and past it is unavailable without asking any of it", async () => {
      const scopes = (count: number) =>
        Array.from({ length: count }, (_, n) => `people.team:s${String(n).padStart(3, "0")}`);
      const contains = vi.fn(() => true);
      const atBudget = listing(contains, () => page(scopes(SCOPE_CONTAINMENT_MAX_QUESTIONS)));
      expect((await atBudget.covering([S("people.team:youth")])).available).toBe(true);
      expect(contains).toHaveBeenCalledTimes(SCOPE_CONTAINMENT_MAX_QUESTIONS);
      contains.mockClear();
      const over = listing(contains, () => page(scopes(SCOPE_CONTAINMENT_MAX_QUESTIONS + 1)));
      await expect(over.covering([S("people.team:youth")])).resolves.toEqual({
        available: false,
      });
      expect(contains).not.toHaveBeenCalled();
      // The same scope under two parents is two questions: 33 scopes under two parents is 66.
      const twice = listing(contains, () => page(scopes(33)));
      await expect(
        twice.covering([S("people.team:youth"), S("people.team:adults")]),
      ).resolves.toEqual({ available: false });
      expect(contains).not.toHaveBeenCalled();
    });

    it("asks nothing for exact or unscoped coverage, or for a flat directory", async () => {
      const contains = vi.fn(() => true);
      const within = vi.fn(() => page([]));
      // Nothing lies within: nothing to confirm.
      await expect(listing(contains, within).covering([S("people.team:youth")])).resolves.toEqual({
        available: true,
        scopes: [],
      });
      expect(contains).not.toHaveBeenCalled();
      // A flat directory: neither method is asked.
      const flat = vi.fn(() => []);
      await expect(
        access([registered("people", "people.team", { labels: flat })])
          .access.begin()
          .covering([S("people.team:youth")]),
      ).resolves.toEqual({ available: true, scopes: [] });
    });
  });
});
