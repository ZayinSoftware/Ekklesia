import { describe, expect, it } from "vitest";
import type {
  HostAccessNearMiss,
  HostAccessSource,
  HostEffectiveAccess,
  HostPermissionAccess,
} from "../src/access-protocol.js";
import {
  type CopyContext,
  failureDetails,
  isolate,
  managedScopePhrase,
  NEAR_MISS_REASONS,
  neutralAccountLabel,
  OUTCOMES,
  outcomeText,
  PHRASED_CODES,
  nearMissText as rawNearMissText,
  refusalText as rawRefusalText,
  scopePhrase as rawScopePhrase,
  sourceText as rawSourceText,
  SOURCE_KINDS,
} from "../src/browser/access-copy.js";
import {
  entryOf,
  groupedAccess,
  isHolding,
  isOwnerListing,
  managedAreas,
} from "../src/browser/access-view.js";

/**
 * The plain words of the access pages (ADR 0097 design §3.12, §3.13). Every evaluator value and every
 * refusal code has copy, so a new value without copy fails here; and the §1.5 display rule.
 */

/** The copy as read: names and labels are isolated from the sentence's direction (`isolate`), with
 * invisible marks these comparisons leave out. */
const plain = <T extends string | undefined>(text: T): T =>
  (text === undefined ? text : text.replace(/[\u2068\u2069]/gu, "")) as T;
const sourceText = (...args: Parameters<typeof rawSourceText>) => plain(rawSourceText(...args));
const nearMissText = (...args: Parameters<typeof rawNearMissText>) =>
  plain(rawNearMissText(...args));
const scopePhrase = (...args: Parameters<typeof rawScopePhrase>) => plain(rawScopePhrase(...args));
const refusalText = (...args: Parameters<typeof rawRefusalText>) => plain(rawRefusalText(...args));

const CONTEXT = (voice: "you" | "they"): CopyContext => ({
  describe: (id) =>
    ({
      "signage.content.edit": "Edit signage content",
      "signage.view": "View signage",
    })[id],
  locale: "en-GB",
  now: new Date("2026-11-26T16:00:00.000Z"),
  timeZone: "America/Chicago",
  voice,
});

const source = (overrides: Partial<HostAccessSource>): HostAccessSource => ({
  expiresAt: null,
  kind: "role",
  scope: { kind: "none" },
  ...overrides,
});

const nearMiss = (
  why: string,
  overrides: Partial<HostAccessNearMiss> = {},
): HostAccessNearMiss => ({
  ...source(overrides),
  why,
});

describe("isolate", () => {
  it("isolates a name from the sentence around it, with first-strong direction", () => {
    expect(isolate("مريم")).toBe("\u2068مريم\u2069");
  });
});

describe("§3.13: every source, outcome, and near miss has its words", () => {
  it("names each source kind, in both voices", () => {
    const expected: Record<string, [string, string]> = {
      baseline: ["Everyone who is signed in can", "Everyone who is signed in can"],
      device: ["As a paired display", "As a paired display"],
      grant: ["Given to you directly", "Given to them directly"],
      "platform-owner": ["As a platform owner", "As a platform owner"],
      "relationship-grant": [
        "Given to you automatically by a module",
        "Given to them automatically by a module",
      ],
      role: ["From your role Media team", "From their role Media team"],
    };
    for (const kind of SOURCE_KINDS) {
      const entry = source({ kind, roleName: "Media team" });
      expect(sourceText(entry, CONTEXT("you")), kind).toBe(expected[kind]?.[0]);
      expect(sourceText(entry, CONTEXT("they")), kind).toBe(expected[kind]?.[1]);
    }
    expect(
      sourceText({ ...source({ kind: "baseline" }), baseline: "public" }, CONTEXT("you")),
    ).toBe("Everyone can");
    expect(
      sourceText(source({ includedBy: "signage.content.edit", kind: "role" }), CONTEXT("you")),
    ).toBe("Included because you can edit signage content");
    expect(sourceText(source({ kind: "something-new" }), CONTEXT("you"))).toBe(
      "From a source this page can't describe",
    );
  });

  it("explains each outcome", () => {
    const expected: Record<string, string> = {
      allowed: "You can do this.",
      deactivated: "This Account is deactivated, so it can do only what everyone can.",
      "device-not-held": "This can't be explained here.",
      dormant: "Switched off: the module it belongs to was removed.",
      "invalid-request": "This can't be explained here.",
      "no-record": "This isn't something this Dashboard recognizes.",
      "no-source": "Nothing gives you this.",
      "not-signed-in": "This can't be explained here.",
      "pending-review":
        "Waiting for review: its module came back, and an administrator hasn't decided yet.",
    };
    for (const outcome of OUTCOMES) {
      expect(outcomeText(outcome, "you"), outcome).toBe(expected[outcome]);
    }
    expect(outcomeText("no-source", "they")).toBe("Nothing gives them this.");
  });

  it("explains each near miss, and tells a listing's holding from an explanation's 'not here'", () => {
    const expected: Record<string, string> = {
      expired: "Ended 20 Nov: it was given only until then",
      "other-scope": "Only in Youth",
      "permission-suspended": "Would apply again if the permission is restored",
      "relationship-not-approved":
        "Waiting for an administrator to approve automatic access from its module",
      revoked: "Removed recently",
      "role-archived": "The role Media team is archived",
      "scope-type-not-accepted":
        "No longer applies: it can't be limited to that kind of area any more",
    };
    for (const why of NEAR_MISS_REASONS) {
      const entry = nearMiss(why, {
        expiresAt: new Date("2026-11-20T18:00:00.000Z"),
        roleName: "Media team",
        scope: { kind: "labelled", label: "Youth" },
      });
      expect(nearMissText(entry, CONTEXT("they"), "listing"), why).toBe(expected[why]);
    }
    expect(
      nearMissText(
        nearMiss("other-scope", { scope: { kind: "labelled", label: "Youth" } }),
        CONTEXT("you"),
        "explanation",
      ),
    ).toBe("You have it only in Youth, not here");
  });

  it("never shows an inspector a raw scope, and keeps the Account's own unlabelled id apart", () => {
    expect(scopePhrase({ kind: "hidden" }, "they")).toBe("Only in a scope you can't view");
    expect(scopePhrase({ kind: "labelled", label: "Youth" }, "they")).toBe("Only in Youth");
    expect(scopePhrase({ id: "example.board:7f3a", kind: "own" }, "you")).toBe(
      "Only in one example.board area",
    );
    expect(scopePhrase({ id: "example.board:7f3a", kind: "own", label: "Youth" }, "you")).toBe(
      "Only in Youth",
    );
    expect(managedScopePhrase({ scope: "example.board:7f3a" })).toBe(
      "In an area whose name you can't see",
    );
    expect(managedScopePhrase({ scope: "example.board:7f3a", scopeLabel: "Youth" })).toBe(
      "In Youth",
    );
    expect(managedScopePhrase({ scope: null })).toBe("Everywhere");
  });
});

describe("§3.12: every refusal and failure has its message", () => {
  it("phrases every code the pages handle, and falls back for the rest", () => {
    const subject = {
      accountName: "Sam Rivera",
      describe: CONTEXT("you").describe,
      permission: "signage.content.edit",
      scopeType: "example.board",
    };
    for (const code of PHRASED_CODES) {
      const message = refusalText({ code, status: 400 }, subject);
      expect(message, code).not.toMatch(/^Something went wrong/u);
      expect(message, code).not.toContain(code);
    }
    expect(refusalText({ code: "SOMETHING_NEW", status: 503 })).toMatch(/^Something went wrong/u);
    expect(refusalText({ code: "HOST_REQUEST_FAILED", status: 0 })).toMatch(/^Couldn't reach/u);
  });

  it("gives each delegation reason its own message, naming the permission when it can", () => {
    const describe = CONTEXT("you").describe;
    const refused = (reason: string, permission?: string) =>
      refusalText(
        {
          code: "AUTHORIZATION_DELEGATION_REFUSED",
          reason: reason as never,
          status: 403,
          ...(permission === undefined ? {} : { permission }),
        },
        { describe },
      );
    expect(refused("not-permitted")).toBe(
      "You can't manage this here. It's outside what you manage.",
    );
    expect(refused("not-held", "signage.content.edit")).toBe(
      "You can only give access you have yourself. You don't have “Edit signage content” here.",
    );
    expect(refused("held-too-briefly", "signage.content.edit")).toBe(
      "Your own access to “Edit signage content” ends sooner than this. Choose an earlier end, or ask someone whose access lasts longer.",
    );
    expect(refused("administrative-scoped")).toBe(
      "Managing access can only be given by someone who has it everywhere, not only in one area.",
    );
    expect(refused("not-peer")).toBe(
      "This includes managing access you don't have everywhere, so you can't remove it. Ask an administrator who does.",
    );
  });

  it("never names the product, and shows only the allowed details", () => {
    for (const code of PHRASED_CODES) {
      expect(refusalText({ code, status: 403 })).not.toMatch(/ekklesia/iu);
    }
    expect(
      failureDetails({
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        permission: "signage.content.edit",
        reason: "not-held",
        requestId: "00000000-0000-4000-8000-000000000001",
        status: 403,
      }),
    ).toBe(
      "Code: AUTHORIZATION_DELEGATION_REFUSED\nReason: not-held\nPermission: signage.content.edit\nRequest: 00000000-0000-4000-8000-000000000001",
    );
  });

  it("names an Account without its name by the first eight characters of its identifier", () => {
    expect(neutralAccountLabel("0f3c9a12d4e5")).toBe("An Account · 0f3c9a12");
  });
});

describe("§1.5: a scoped holding is something the Account can do", () => {
  const entry = (overrides: Partial<HostPermissionAccess>): HostPermissionAccess => ({
    allowed: false,
    baseline: "restricted",
    description: "Edit signage content",
    nearMisses: [],
    outcome: "no-source",
    permission: "signage.content.edit",
    registered: true,
    sources: [],
    ...overrides,
  });

  it("puts an other-scope role, grant, or relationship near miss among what they can do", () => {
    for (const kind of ["role", "grant", "relationship-grant"]) {
      const shown = entryOf(
        entry({
          nearMisses: [
            nearMiss("other-scope", {
              kind,
              roleName: "Youth leader",
              scope: { kind: "labelled", label: "Youth" },
            }),
          ],
        }),
        CONTEXT("they"),
        "Edit signage content",
      );
      expect(shown.can.length, kind).toBe(1);
      expect(shown.limited, kind).toEqual([]);
      expect(plain(shown.can[0]?.text)).toMatch(/^Only in Youth · /u);
    }
    expect(isHolding({ kind: "baseline", why: "other-scope" })).toBe(false);
  });

  it("puts ended and suspended sources, and refusals, under limited or ended", () => {
    const shown = entryOf(
      entry({
        nearMisses: [nearMiss("expired", { expiresAt: new Date("2026-11-20T18:00:00.000Z") })],
      }),
      CONTEXT("they"),
      "Edit signage content",
    );
    expect(shown.can).toEqual([]);
    expect(shown.limited.map((line) => line.text)).toEqual([
      "Ended 20 Nov: it was given only until then · from their role",
    ]);
    const dormant = entryOf(
      entry({ nearMisses: [nearMiss("permission-suspended")], outcome: "dormant" }),
      CONTEXT("they"),
      "Edit signage content",
    );
    expect(dormant.limited[0]?.text).toBe("Switched off: the module it belongs to was removed.");
  });

  it("keeps the Account's own unlabelled scope for Technical details only", () => {
    const shown = entryOf(
      entry({
        allowed: false,
        nearMisses: [nearMiss("other-scope", { scope: { id: "example.board:7f3a", kind: "own" } })],
      }),
      CONTEXT("you"),
      "Edit signage content",
    );
    expect(shown.can[0]?.text).not.toContain("7f3a");
    expect(shown.can[0]?.ownScope).toBe("example.board:7f3a");
  });

  it("groups by the catalog's module, or the id's module without it, with Platform last", () => {
    const access: HostEffectiveAccess = {
      deactivated: false,
      permissions: [
        entry({
          allowed: true,
          outcome: "allowed",
          permission: "core.account.self.manage",
          sources: [source({ kind: "baseline" })],
        }),
        entry({ allowed: true, outcome: "allowed", sources: [source({ roleName: "Media" })] }),
      ],
      userId: "u_sam",
    };
    const withoutCatalog = groupedAccess(access, CONTEXT("you"), {}, "can");
    expect(withoutCatalog.map((group) => group.name)).toEqual(["signage", "Platform"]);
    const named = groupedAccess(
      access,
      CONTEXT("you"),
      { moduleName: (id) => (id === "signage" ? "Signage" : undefined) },
      "can",
    );
    expect(named.map((group) => group.name)).toEqual(["Signage", "Platform"]);
  });

  it("recognizes the owner's listing, and lists only labelled management areas", () => {
    const owner: HostEffectiveAccess = {
      deactivated: false,
      permissions: [
        entry({ allowed: true, sources: [source({ kind: "platform-owner" })] }),
        entry({
          allowed: true,
          permission: "core.authorization.roles.assign",
          sources: [source({ kind: "platform-owner" })],
        }),
      ],
      userId: "u_owner",
    };
    expect(isOwnerListing(owner)).toBe(true);
    const manager: HostEffectiveAccess = {
      deactivated: false,
      permissions: [
        entry({
          nearMisses: [
            nearMiss("other-scope", {
              scope: { id: "example.board:y", kind: "own", label: "Youth" },
            }),
            nearMiss("other-scope", {
              scope: { id: "example.board:k", kind: "own", label: "Kids" },
            }),
            nearMiss("other-scope", { scope: { id: "example.board:hidden", kind: "own" } }),
          ],
          permission: "core.authorization.roles.assign",
        }),
      ],
      userId: "u_lead",
    };
    expect(isOwnerListing(manager)).toBe(false);
    expect(managedAreas(manager, ["core.authorization.roles.assign"])).toEqual(["Kids", "Youth"]);
  });
});
