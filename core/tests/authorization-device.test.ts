import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  createDevicePrincipal,
  parsePermissionId,
} from "@ekklesia/contracts";
import { describe, expect, it, vi } from "vitest";
import { createAuthorizationEvaluator } from "../src/authorization/evaluator.js";
import { activeRecord } from "./support/authorization-facts.js";

/**
 * Device authority, decided by the **same** evaluator that decides everything else.
 *
 * The point of these tests is mostly negative: a device must not acquire authority from being a
 * principal, from being paired, from an `authenticated` baseline, or from platform ownership. The
 * only thing that ever makes a device allowed is an explicit permission granted to that exact
 * device (ADR 0036).
 */
const displayPermission = parsePermissionId("announcements.slideshow.view");
const otherPermission = parsePermissionId("calendar.display.view");
const deviceId = "3f1c8a4e-1d2b-4c3a-9e5f-6a7b8c9d0e1f";
const allowingFacts = {
  assignments: [],
  deactivated: false,
  grants: [displayPermission, otherPermission].map((permissionId) => ({
    expiresAt: null,
    id: `grant-${permissionId}`,
    permissionId,
    revokedAt: null,
    scope: null,
    sourceKind: "explicit" as const,
  })),
  platformOwner: true,
  records: [displayPermission, otherPermission].map((permissionId) =>
    activeRecord(permissionId, "restricted"),
  ),
};

function evaluator(options: { readonly devicePermissions?: readonly string[] } = {}) {
  const granted = new Set(options.devicePermissions ?? []);
  const hasActivePermission = vi.fn(async (_deviceId: string, permission: string) =>
    granted.has(permission),
  );
  // Deliberately all-allowing: if the evaluator ever read an Account's facts for a device (an
  // owner row, a grant of everything, every record active), every assertion below would flip,
  // which is exactly what must not happen.
  const readAuthorizationFacts = vi.fn(async () => allowingFacts);
  return {
    evaluator: createAuthorizationEvaluator({
      devices: { hasActivePermission } as never,
      facts: { readAuthorizationFacts } as never,
    }),
    hasActivePermission,
    readAuthorizationFacts,
  };
}

describe("device principals go through the ordinary evaluator", () => {
  it("allows a device holding the exact restricted permission", async () => {
    const harness = evaluator({ devicePermissions: [displayPermission] });

    await expect(
      harness.evaluator.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: createDevicePrincipal(deviceId),
      }),
    ).resolves.toEqual({ allowed: true });
    expect(harness.hasActivePermission).toHaveBeenCalledWith(deviceId, displayPermission);
  });

  it("denies a device any permission it was not granted", async () => {
    const harness = evaluator({ devicePermissions: [displayPermission] });

    // Pairing a screen for one display is not authority over another module's.
    await expect(
      harness.evaluator.authorize({
        baseline: "restricted",
        permission: otherPermission,
        principal: createDevicePrincipal(deviceId),
      }),
    ).resolves.toEqual({ allowed: false });
  });

  it("never satisfies an authenticated baseline, however many permissions it holds", async () => {
    const harness = evaluator({ devicePermissions: [displayPermission] });

    // "A person is signed in" is not true of a television. Every route that settles for the
    // `authenticated` baseline — the module UI inventory among them — stays closed.
    await expect(
      harness.evaluator.authorize({
        baseline: "authenticated",
        permission: displayPermission,
        principal: createDevicePrincipal(deviceId),
      }),
    ).resolves.toEqual({ allowed: false });
    expect(harness.hasActivePermission).not.toHaveBeenCalled();
  });

  it("never consults platform ownership or user grants for a device", async () => {
    const harness = evaluator();

    await expect(
      harness.evaluator.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: createDevicePrincipal(deviceId),
      }),
    ).resolves.toEqual({ allowed: false });

    // The facts would have answered "yes" (an owner, a grant). A device is denied anyway, because
    // neither is a path a device can reach — there is no device that is a platform owner.
    expect(harness.readAuthorizationFacts).not.toHaveBeenCalled();
  });

  it("denies every device when the deployment composed no device support at all", async () => {
    const withoutDevices = createAuthorizationEvaluator({
      facts: { readAuthorizationFacts: async () => allowingFacts } as never,
    });

    await expect(
      withoutDevices.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: createDevicePrincipal(deviceId),
      }),
    ).resolves.toEqual({ allowed: false });
  });

  it("denies a scoped check for a device rather than treating it as unscoped", async () => {
    const harness = evaluator({ devicePermissions: [displayPermission] });

    await expect(
      harness.evaluator.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: createDevicePrincipal(deviceId),
        scopes: ["announcements.event:event-1"],
      }),
    ).resolves.toEqual({ allowed: false });
  });

  it("holds a device's own permission for unscoped checks only, and a public one everywhere (ADR 0094 §3)", async () => {
    const harness = evaluator({ devicePermissions: [displayPermission] });
    const device = createDevicePrincipal(deviceId);

    await expect(
      harness.evaluator.holdingsMany(device, [
        { baseline: "restricted", permission: displayPermission },
        { baseline: "public", permission: displayPermission },
        { baseline: "authenticated", permission: displayPermission },
      ]),
    ).resolves.toEqual([{ kind: "unscoped" }, { kind: "all" }, { kind: "none" }]);
    await expect(
      evaluator().evaluator.holdingsMany(device, [
        { baseline: "restricted", permission: displayPermission },
      ]),
    ).resolves.toEqual([{ kind: "none" }]);
  });

  it("keeps a public baseline open to a device at any scope, while its own restricted permission stays unscoped", async () => {
    const harness = evaluator({ devicePermissions: [displayPermission] });
    const device = createDevicePrincipal(deviceId);
    const scopes = ["announcements.event:event-1"];

    await expect(
      harness.evaluator.authorize({
        baseline: "public",
        permission: displayPermission,
        principal: device,
        scopes,
      }),
    ).resolves.toEqual({ allowed: true });
    await expect(
      harness.evaluator.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: device,
        scopes,
      }),
    ).resolves.toEqual({ allowed: false });
  });

  it("still allows a device through a public baseline, like any other principal", async () => {
    const harness = evaluator();

    await expect(
      harness.evaluator.authorize({
        baseline: "public",
        permission: displayPermission,
        principal: createDevicePrincipal(deviceId),
      }),
    ).resolves.toEqual({ allowed: true });
  });

  it("leaves human and anonymous decisions exactly as they were", async () => {
    const harness = evaluator();

    await expect(
      harness.evaluator.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: createAuthenticatedPrincipal("user-1"),
      }),
    ).resolves.toEqual({ allowed: true });
    await expect(
      harness.evaluator.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: ANONYMOUS_PRINCIPAL,
      }),
    ).resolves.toEqual({ allowed: false });
    await expect(
      harness.evaluator.authorize({
        baseline: "authenticated",
        permission: displayPermission,
        principal: createAuthenticatedPrincipal("user-1"),
      }),
    ).resolves.toEqual({ allowed: true });
  });

  it("propagates a device lookup failure rather than reporting it as denied", async () => {
    const failing = createAuthorizationEvaluator({
      devices: {
        hasActivePermission: async () => {
          throw new Error("database unavailable");
        },
      } as never,
      facts: { readAuthorizationFacts: async () => allowingFacts } as never,
    });

    // A caller must never be told "no permission" when the true answer is "could not be
    // determined", exactly as for a human.
    await expect(
      failing.authorize({
        baseline: "restricted",
        permission: displayPermission,
        principal: createDevicePrincipal(deviceId),
      }),
    ).rejects.toMatchObject({ code: "AUTHORIZATION_EVALUATION_FAILED" });
  });
});
