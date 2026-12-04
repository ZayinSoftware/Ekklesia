import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  evaluateNewPassword,
  evaluateNewPasswordForHandoff,
  type PasswordEvaluationContext,
} from "../src/identity/password-policy.js";
import { createPasswordHandoff } from "../src/password-breach/handoff.js";
import {
  PASSWORD_HANDOFF_LIFETIME_MILLISECONDS,
  type PasswordBreachChecker,
  type PasswordBreachOutcome,
  type PasswordHandoff,
  runWithPasswordHandoff,
  takePasswordHandoff,
} from "../src/password-breach/index.js";

/**
 * The breach check inside the policy (ADR 0101 §6): only after every local check, failing open, and
 * reused once through the handoff. And with the check off, nothing leaves the process at all.
 */

const CONTEXT: PasswordEvaluationContext = {
  account: { email: "member@example.org", name: "Member" },
  installation: { churchName: { state: "not-configured" }, domains: { state: "not-configured" } },
};
const STRONG = "tangerine bicycle lantern";

function stubChecker(outcome: PasswordBreachOutcome | (() => Promise<PasswordBreachOutcome>)) {
  const check = vi.fn(async () => (typeof outcome === "function" ? outcome() : outcome));
  return { check } satisfies PasswordBreachChecker;
}

describe("the breach step in the policy (ADR 0101 §6)", () => {
  it.each([
    "short",
    "passwordpassword",
    "member@example.org",
    "manchesterunited",
  ])("never asks about %j, which a local check refuses first", async (candidate) => {
    const checker = stubChecker({ kind: "found" });
    const evaluation = await evaluateNewPassword(candidate, CONTEXT, { breachChecker: checker });
    expect(evaluation.accepted).toBe(false);
    expect(checker.check).not.toHaveBeenCalled();
  });

  it("refuses a found password as compromised, accepts a not-found one, and marks a degraded one", async () => {
    expect(
      await evaluateNewPassword(STRONG, CONTEXT, { breachChecker: stubChecker({ kind: "found" }) }),
    ).toEqual({
      accepted: false,
      code: "PASSWORD_COMPROMISED",
      message: "This password has appeared in a data breach. Choose another.",
      reason: "compromised",
    });
    expect(
      await evaluateNewPassword(STRONG, CONTEXT, {
        breachChecker: stubChecker({ kind: "not-found" }),
      }),
    ).toEqual({ accepted: true });
    expect(
      await evaluateNewPassword(STRONG, CONTEXT, {
        breachChecker: stubChecker({ cause: "timeout", kind: "degraded" }),
      }),
    ).toEqual({ accepted: true, breachCheckDegraded: "timeout" });
  });

  it("fails open, never throwing, when a checker throws or rejects", async () => {
    for (const checker of [
      {
        check: () => {
          throw new Error("a bug in a checker");
        },
      },
      { check: () => Promise.reject(new Error("a rejected check")) },
    ] as PasswordBreachChecker[]) {
      expect(await evaluateNewPassword(STRONG, CONTEXT, { breachChecker: checker })).toEqual({
        accepted: true,
        breachCheckDegraded: "unavailable",
      });
    }
  });
});

describe("the handoff (ADR 0101 §6)", () => {
  it("is made by the early check only for an accepted password whose breach check ran", async () => {
    const found = await evaluateNewPasswordForHandoff(STRONG, CONTEXT, {
      breachChecker: stubChecker({ kind: "found" }),
    });
    expect(found.handoff).toBeUndefined();
    expect((await evaluateNewPasswordForHandoff(STRONG, CONTEXT)).handoff).toBeUndefined();
    const checked = await evaluateNewPasswordForHandoff(STRONG, CONTEXT, {
      breachChecker: stubChecker({ kind: "not-found" }),
    });
    expect(checked.handoff).toBeDefined();
  });

  it("lets the seam reuse its outcome once, for the identical candidate, without asking again", async () => {
    const early = stubChecker({ cause: "unavailable", kind: "degraded" });
    const { handoff } = await evaluateNewPasswordForHandoff(STRONG, CONTEXT, {
      breachChecker: early,
    });
    const seam = stubChecker({ kind: "found" });
    const [first, second] = await runWithPasswordHandoff(handoff as PasswordHandoff, async () => [
      await evaluateNewPassword(STRONG, CONTEXT, { breachChecker: seam, useHandoff: true }),
      await evaluateNewPassword(STRONG, CONTEXT, { breachChecker: seam, useHandoff: true }),
    ]);
    // The degraded outcome is reused, not retried; then it is used up, and the seam asks itself.
    expect(first).toEqual({ accepted: true, breachCheckDegraded: "unavailable" });
    expect(second?.accepted).toBe(false);
    expect(early.check).toHaveBeenCalledTimes(1);
    expect(seam.check).toHaveBeenCalledTimes(1);
  });

  it("is ignored for a different candidate, and left for the right one", async () => {
    const handoff = createPasswordHandoff(STRONG, { kind: "not-found" });
    await runWithPasswordHandoff(handoff, async () => {
      expect(takePasswordHandoff("copper candle river stone")).toBeUndefined();
      expect(takePasswordHandoff(STRONG)).toEqual({ kind: "not-found" });
      expect(takePasswordHandoff(STRONG)).toBeUndefined();
    });
  });

  it("is ignored once older than 5 minutes", async () => {
    const handoff = createPasswordHandoff(STRONG, { kind: "not-found" }, 1_000);
    await runWithPasswordHandoff(handoff, async () => {
      expect(takePasswordHandoff(STRONG, 1_000 + PASSWORD_HANDOFF_LIFETIME_MILLISECONDS + 1)).toBe(
        undefined,
      );
      expect(takePasswordHandoff(STRONG, 1_000 + PASSWORD_HANDOFF_LIFETIME_MILLISECONDS)).toEqual({
        kind: "not-found",
      });
    });
  });

  it("is never found outside its scope, even by a concurrent call", async () => {
    const handoff = createPasswordHandoff(STRONG, { kind: "not-found" });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inside = runWithPasswordHandoff(handoff, async () => {
      await held;
      return takePasswordHandoff(STRONG);
    });
    // Outside, at the same moment: nothing, and the handoff is left unused.
    expect(takePasswordHandoff(STRONG)).toBeUndefined();
    release();
    expect(await inside).toEqual({ kind: "not-found" });
  });

  it("can't be made or carried from outside Core, and prints nothing", async () => {
    expect(() => runWithPasswordHandoff({} as PasswordHandoff, async () => undefined)).toThrow(
      TypeError,
    );
    const handoff = createPasswordHandoff(STRONG, { kind: "found" });
    expect(Object.keys(handoff)).toEqual([]);
    expect(JSON.stringify(handoff)).toBe("{}");
    expect(inspect(handoff, { depth: 5, showHidden: true })).not.toMatch(/found|tangerine/u);
  });

  it("still lets every local check refuse: a handoff never stands in for them", async () => {
    const handoff = createPasswordHandoff("passwordpassword", { kind: "not-found" });
    const evaluation = await runWithPasswordHandoff(handoff, () =>
      evaluateNewPassword("passwordpassword", CONTEXT, { useHandoff: true }),
    );
    expect(evaluation).toMatchObject({ accepted: false, code: "PASSWORD_COMMON" });
  });
});

describe("fully offline with the check off (ADR 0101 §6, decision D)", () => {
  it("evaluates with every way out of the process refused", async () => {
    const refused = () => {
      throw new Error("network used");
    };
    const spies = [
      vi.spyOn(globalThis, "fetch").mockImplementation(refused),
      vi.spyOn(https, "request").mockImplementation(refused),
      vi.spyOn(https, "get").mockImplementation(refused),
      vi.spyOn(http, "request").mockImplementation(refused),
      vi.spyOn(tls, "connect").mockImplementation(refused),
      vi.spyOn(net, "connect").mockImplementation(refused),
      vi.spyOn(net, "createConnection").mockImplementation(refused),
      vi.spyOn(dns, "lookup").mockImplementation(refused),
    ];
    try {
      expect(await evaluateNewPassword(STRONG, CONTEXT)).toEqual({ accepted: true });
      expect(await evaluateNewPassword("manchesterunited", CONTEXT)).toMatchObject({
        code: "PASSWORD_COMMON",
      });
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });
});
