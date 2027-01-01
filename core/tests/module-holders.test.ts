import type { PermissionBaseline } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  type HolderFacts,
  moduleHolders,
  type ReturningModule,
  returningHolders,
} from "../src/authorization/module-holders.js";
import type { PermissionImpactSource } from "../src/authorization/permission-impact.js";
import type {
  ObservedPermission,
  PermissionDeclarationSnapshot,
  PermissionRecord,
} from "../src/authorization/permission-records.js";

/**
 * Who can use a module that comes back in a newer release, which may declare less than the one that was
 * removed, or more (ADR 0143 §8). `permission-review.integration.ts` holds the same answers against what
 * the start and the reactivation then do to a real database.
 */

type Declared = Partial<PermissionDeclarationSnapshot>;

const declaration = (change: Declared = {}): PermissionDeclarationSnapshot => ({
  baseline: "restricted",
  description: "Do it.",
  implies: [],
  moduleVersion: "1.0.0",
  relationshipGrantable: false,
  scopes: [],
  ...change,
});
/** A permission of a removed module, as it was last approved. */
const away = (permissionId: string, approved: Declared = {}): PermissionRecord => ({
  approved: declaration(approved),
  moduleId: permissionId.split(".")[0] ?? null,
  pending: null,
  permissionId,
  state: "dormant",
});
const declares = (permissionId: string, change: Declared = {}): ObservedPermission => ({
  declaration: declaration({ moduleVersion: "2.0.0", ...change }),
  moduleId: permissionId.split(".")[0] ?? null,
  permissionId,
});
let sources = 0;
const source = (
  kind: PermissionImpactSource["kind"],
  permissions: readonly string[],
  change: Partial<PermissionImpactSource> = {},
): PermissionImpactSource => ({
  archived: false,
  deactivated: false,
  id: String(++sources),
  kind,
  permissions,
  scopeType: null,
  sourceKind: kind === "grant" ? "explicit" : null,
  userId: kind === "role" ? null : "u_sam",
  ...change,
});
const grant = (permission: string, scopeType: string | null = null, sourceKind = "explicit") =>
  source("grant", [permission], { scopeType, sourceKind });
/** The same given to a platform owner, who can use everything without it. */
const toOwner = (given: PermissionImpactSource) => ({ ...given, userId: "u_owner" });
const owners = new Set(["u_owner"]);

const returning = (
  records: readonly PermissionRecord[],
  given: readonly PermissionImpactSource[],
  module: ReturningModule,
  facts: Partial<HolderFacts> = {},
) =>
  returningHolders(
    "songs",
    module,
    { installedScopeTypes: new Set(), owners, records, sources: given, ...facts },
    new Set(),
  );

const SING = "songs.sing";
const LEAD = "songs.lead";
const both = [SING, LEAD];

describe("who can use a module that is installed again", () => {
  it("is everyone who could, when the release declares what the one before did", () => {
    expect(
      returning([away(SING), away(LEAD)], [grant(SING), grant(LEAD)], {
        declares: [declares(SING), declares(LEAD)],
        returns: both,
      }),
    ).toEqual({ returns: "all", waits: false });
  });

  it("is not everyone when the release has one permission no more, one narrower, and one wider", () => {
    const team = "songs.team";
    const choir = "songs.choir";
    const records = [
      away(SING),
      away(LEAD, { scopes: [team, choir] }),
      away("songs.plan", { scopes: [team] }),
    ];
    const returns = [SING, LEAD, "songs.plan"];
    const wider = declares("songs.plan", { scopes: [team, choir] });
    const same = declares(LEAD, { scopes: [team, choir] });
    const given = [grant(SING), grant(LEAD, team), grant("songs.plan", team)];

    // songs.sing isn't declared any more. What its holder had waits, and songs.plan's wider part.
    expect(returning(records, given, { declares: [same, wider], returns })).toEqual({
      returns: "part",
      waits: true,
    });
    // Each by itself.
    expect(
      returning(records, given, {
        declares: [same, declares("songs.plan", { scopes: [team] })],
        returns,
      }),
    ).toEqual({ returns: "part", waits: true });
    const narrower = [
      declares(SING),
      declares(LEAD, { scopes: [choir] }),
      declares("songs.plan", { scopes: [team] }),
    ];
    expect(returning(records, given, { declares: narrower, returns })).toEqual({
      returns: "part",
      waits: false,
    });
    expect(returning(records, given, { declares: [declares(SING), same, wider], returns })).toEqual(
      { returns: "all", waits: true },
    );
  });

  it("is everyone still when the release drops only what nobody had", () => {
    const records = [away(SING), away(LEAD, { scopes: ["songs.team", "songs.choir"] })];
    const narrower = [declares(LEAD, { scopes: ["songs.choir"] })];
    expect(
      returning(records, [grant(LEAD, "songs.choir")], { declares: narrower, returns: both }),
    ).toEqual({ returns: "all", waits: false });
    // A role still lists what is gone, which somebody could be given: the review asks about it.
    expect(
      returning(records, [grant(LEAD, "songs.choir"), source("role", [SING])], {
        declares: narrower,
        returns: both,
      }),
    ).toEqual({ returns: "all", waits: true });
  });

  it("counts what came with another permission, and what a module gave by itself", () => {
    const records = [
      away(LEAD, { implies: [SING], relationshipGrantable: true }),
      away(SING),
      away("songs.see"),
    ];
    const returns = [LEAD, SING];
    const relation = grant(LEAD, null, "songs.leader");
    const now = (change: Declared, given: readonly PermissionImpactSource[]) =>
      returning(records, given, { declares: [declares(LEAD, change), declares(SING)], returns });
    const unchanged = { implies: [SING], relationshipGrantable: true };
    expect(now(unchanged, [relation])).toEqual({ returns: "all", waits: false });
    // songs.lead no longer brings songs.sing.
    expect(now({ relationshipGrantable: true }, [relation])).toMatchObject({ returns: "part" });
    // The module may no longer give it: what it gave gives nothing.
    expect(now({ implies: [SING] }, [relation])).toMatchObject({ returns: "part" });
    expect(now({ implies: [SING] }, [grant(LEAD)])).toEqual({ returns: "all", waits: false });
  });

  it("knows what everyone signed in had without being given it", () => {
    const now = (before: PermissionBaseline, after: PermissionBaseline) =>
      returning([away(SING, { baseline: before })], [], {
        declares: [declares(SING, { baseline: after })],
        returns: [SING],
      });
    expect(now("authenticated", "authenticated")).toEqual({ returns: "all", waits: false });
    expect(now("authenticated", "restricted")).toEqual({ returns: "part", waits: false });
    expect(now("restricted", "restricted")).toEqual({ returns: "none", waits: false });
    // Nobody had it, and everyone would: that is asked, never done.
    expect(now("restricted", "authenticated")).toEqual({ returns: "none", waits: true });
  });

  it("doesn't count what an owner was given", () => {
    const records = [away(SING), away(LEAD, { scopes: ["songs.team"] })];
    const narrower = { declares: [declares(SING), declares(LEAD)], returns: both };
    const owned = [toOwner(grant(SING)), toOwner(grant(LEAD, "songs.team"))];
    expect(returning(records, owned, narrower)).toEqual({ returns: "none", waits: false });
    // An owner loses nothing with the narrower permission; somebody else does.
    expect(returning(records, [...owned, grant(SING)], narrower)).toMatchObject({ returns: "all" });
    expect(returning(records, [...owned, grant(LEAD, "songs.team")], narrower)).toMatchObject({
      returns: "part",
    });
    expect(returning(records, owned, narrower, { owners: new Set() })).toMatchObject({
      returns: "part",
    });
  });

  it("gives back only what was active when the module was removed", () => {
    const module = { declares: [declares(SING), declares(LEAD)], returns: [LEAD] };
    const records = [away(SING), away(LEAD)];
    expect(returning(records, [grant(SING)], module)).toEqual({ returns: "none", waits: true });
    expect(returning(records, [grant(SING), grant(LEAD)], module)).toEqual({
      returns: "all",
      waits: true,
    });
  });

  it("doesn't promise what another module's scopes held when that module isn't there", () => {
    const records = [away(SING, { scopes: ["people.group"] })];
    const module = {
      declares: [declares(SING, { scopes: ["people.group"] })],
      returns: [SING],
    };
    const given = [grant(SING, "people.group")];
    expect(returning(records, given, module)).toMatchObject({ returns: "part" });
    expect(
      returning(records, given, module, { installedScopeTypes: new Set(["people.group"]) }),
    ).toEqual({ returns: "all", waits: false });
  });

  it("says nothing of a module that was never here", () => {
    const module = { declares: [declares(SING)], returns: [] };
    expect(returning([], [], module)).toBeUndefined();
    expect(returning([away("people.see")], [grant("people.see")], module)).toBeUndefined();
  });
});

/** The installed version's records are there, and the version before is what is declared next. */
describe("who can use a module that goes back to the version before its update", () => {
  const here = (permissionId: string, approved: Declared = {}): PermissionRecord => ({
    ...away(permissionId, approved),
    state: "active",
  });
  const given = [grant(SING), grant(LEAD)];
  const before = { declares: [declares(SING), declares(LEAD)], returns: both };

  it("says nothing comes back when nobody lacks anything", () => {
    const nothing = { returns: "none", waits: false };
    expect(returning([here(SING), here(LEAD)], given, before)).toEqual(nothing);
    expect(returning([here(SING), here(LEAD)], given, { ...before, returns: [] })).toEqual(nothing);
  });

  it("is everyone again when the update had a permission no more", () => {
    expect(returning([here(SING), away(LEAD)], given, before)).toEqual({
      returns: "all",
      waits: false,
    });
    // Nobody was given that one.
    expect(returning([here(SING), away(LEAD)], [grant(SING)], before)).toEqual({
      returns: "none",
      waits: false,
    });
  });

  it("gives back nothing that already waited before the update", () => {
    const waited = { ...before, returns: [SING] };
    expect(returning([here(SING), away(LEAD)], given, waited)).toEqual({
      returns: "none",
      waits: true,
    });
    // Beside something that does come back.
    expect(returning([away(SING), away(LEAD)], given, waited)).toEqual({
      returns: "all",
      waits: true,
    });
  });

  it("asks about what the update narrowed, which is never given back by itself", () => {
    const [team, choir] = ["songs.team", "songs.choir"];
    const wider = {
      declares: [declares(SING), declares(LEAD, { scopes: [team, choir] })],
      returns: both,
    };
    expect(
      returning([here(SING), here(LEAD, { scopes: [team] })], [grant(LEAD, choir)], wider),
    ).toEqual({ returns: "none", waits: true });
  });

  it("doesn't count what came with the update as had before", () => {
    // Accepted since, and the version before declares less: nobody had it then.
    const scopes = ["songs.team"];
    expect(
      returning(
        [here(SING, { scopes }), away(LEAD)],
        [grant(SING, "songs.team"), grant(LEAD)],
        before,
      ),
    ).toEqual({ returns: "all", waits: false });
  });
});

describe("who can use an installed module", () => {
  const holders = (
    records: readonly PermissionRecord[],
    given: readonly PermissionImpactSource[],
    observed: readonly ObservedPermission[] = [declares(SING)],
  ) =>
    moduleHolders("songs", new Map(observed.map((entry) => [entry.permissionId, entry])), {
      installedScopeTypes: new Set(),
      owners,
      records,
      sources: given,
    });
  const active = (change: Partial<PermissionRecord> = {}, approved: Declared = {}) => ({
    ...away(SING, approved),
    state: "active" as const,
    ...change,
  });

  it("is only the owners until somebody is given it", () => {
    expect(holders([active()], [])).toEqual({ given: false, waits: false });
    expect(holders([active()], [grant(SING)])).toEqual({ given: true, waits: false });
    expect(holders([active({}, { baseline: "authenticated" })], [])).toEqual({
      given: true,
      waits: false,
    });
    // A role nobody has, or somebody who can't sign in, is nobody.
    expect(holders([active()], [source("role", [SING])])).toMatchObject({ given: false });
    expect(
      holders([active()], [source("assignment", [SING], { deactivated: true })]),
    ).toMatchObject({ given: false });
    expect(holders([away("people.see")], [grant("people.see")])).toBeUndefined();
  });

  it("is only the owners when just an owner was given it", () => {
    const assignment = source("assignment", [SING]);
    for (const given of [grant(SING), assignment, grant(SING, null, "songs.leader")]) {
      const records = [active({}, { relationshipGrantable: true })];
      expect(holders(records, [toOwner(given)])).toEqual({ given: false, waits: false });
      expect(holders(records, [given])).toEqual({ given: true, waits: false });
      expect(holders(records, [toOwner(given), given])).toEqual({ given: true, waits: false });
    }
    // Also through a permission that brings it, and never less than everyone who has it unasked.
    const lead = { ...away(LEAD, { implies: [SING] }), state: "active" as const };
    expect(holders([active(), lead], [toOwner(grant(LEAD))])).toMatchObject({ given: false });
    expect(
      holders([active({}, { baseline: "authenticated" })], [toOwner(grant(SING))]),
    ).toMatchObject({ given: true });
  });

  it("says that access waits whenever Permission review asks, also about what an owner was given", () => {
    const suspended = { ...away(SING), state: "pending_review" as const };
    expect(holders([suspended], [toOwner(grant(SING))])).toEqual({ given: false, waits: true });
  });

  it("is nobody else while what was to be given back still waits", () => {
    const suspended = {
      ...away(SING),
      pending: declaration(),
      state: "pending_review" as const,
    };
    expect(holders([suspended], [grant(SING)])).toEqual({ given: false, waits: true });
    expect(holders([suspended], [])).toEqual({ given: false, waits: false });
  });

  it("asks about a wider declaration only when it would give somebody something", () => {
    // A new permission its module may give by itself waits to be allowed that (ADR 0096 §7).
    const wider = active({ pending: declaration({ relationshipGrantable: true }) });
    expect(holders([wider], [])).toEqual({ given: false, waits: false });
    expect(holders([wider], [grant(SING)])).toEqual({ given: true, waits: true });
  });
});
