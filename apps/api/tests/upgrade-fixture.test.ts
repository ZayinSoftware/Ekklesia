import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { executableDumpSql, loadUpgradeFixture } from "./support/upgrade-fixture.js";

/**
 * The 0.2.8 upgrade fixture is **frozen** (Stage 2 implementation plan, task 1): it is only worth
 * anything because the released 0.2.8 code wrote it. These digests make any change to it, including
 * regenerating it with the same generator, fail `pnpm verify` until the change is made here too,
 * which is visible in review. Never update them to make a test pass; a new release's fixture goes in
 * a new directory, beside this one (core/tests/fixtures/upgrade-0.2.8/README.md).
 */
const FROZEN_0_2_8 = Object.freeze({
  databaseSha256: "840fbfc8cc4e29245d311b468d2aed0701b297a15902a725ced5c2b722eac9c8",
  fixtureSha256: "ad31df70daf8389a5ae8b33c35d0d3c66093cd05712bd4bb96fbb0ed68c19c33",
});

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("the frozen 0.2.8 upgrade fixture", () => {
  it("is byte for byte the fixture the 0.2.8 release wrote", async () => {
    const loaded = await loadUpgradeFixture("0.2.8");
    expect(loaded.sqlSha256).toBe(FROZEN_0_2_8.databaseSha256);
    expect(loaded.fixtureSha256).toBe(FROZEN_0_2_8.fixtureSha256);
    expect(loaded.fixture.provenance.databaseSha256).toBe(FROZEN_0_2_8.databaseSha256);
  });

  it("records that the released 0.2.8 code, Better Auth 1.6.23, and Signage 0.2.0 made it", async () => {
    const { fixture } = await loadUpgradeFixture("0.2.8");
    expect(fixture.provenance).toMatchObject({
      release: "v0.2.8",
      releaseCommit: "7412668c8257106cc1dd6b41b3b2e0e40c253459",
    });
    const provenance = fixture.provenance as unknown as Record<string, string>;
    expect(provenance.betterAuth).toContain("1.6.23");
    expect(provenance.signagePackageSha256).toBe(
      (
        await readFile(
          path.join(repositoryRoot, "scripts/fixtures/upgrade-0.2.8/signage-0.2.0.sha256"),
          "utf8",
        )
      ).trim(),
    );
  });

  it("covers what the plan requires: owners, every grant kind, displays, sessions, an 8-character password", async () => {
    const { fixture } = await loadUpgradeFixture("0.2.8");
    expect(fixture.platformOwners).toEqual({ current: ["owner"], revoked: ["formerOwner"] });
    const kinds = fixture.grants.map((grant) => {
      if (grant.revoked) return "revoked";
      if (grant.expired) return "expired";
      if (grant.scope) return "scoped";
      return String(grant.source);
    });
    expect(new Set(kinds)).toEqual(
      new Set(["explicit", "relationship", "scoped", "expired", "revoked"]),
    );
    expect(fixture.grants.some((grant) => String(grant.permission).startsWith("signage."))).toBe(
      true,
    );
    expect(Object.keys(fixture.devices).sort()).toEqual(["foyer", "lobby"]);
    expect(fixture.devices.lobby?.revoked).toBe(true);
    expect(Object.keys(fixture.sessions).sort()).toEqual(["editor", "member", "owner"]);
    expect(fixture.accounts.member?.password).toHaveLength(8);
    expect(fixture.tables["public.signage_timelines"]).toBe(1);
  });

  it("holds only synthetic credentials on the reserved .test domain", async () => {
    const { fixture, sql } = await loadUpgradeFixture("0.2.8");
    for (const account of Object.values(fixture.accounts)) {
      expect(account.email).toMatch(/@upgrade-fixture\.test$/u);
    }
    expect(fixture.identitySecret).toContain("not-for-production");
    const emails = sql.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/gu) ?? [];
    expect(emails.every((email) => email.endsWith("upgrade-fixture.test"))).toBe(true);
  });

  it("restores through any client: only pg_dump's own \\restrict lines are dropped", () => {
    const sql = "\\restrict abc123\nselect 1;\n\\unrestrict abc123\n";
    expect(executableDumpSql(sql)).toBe("select 1;\n");
    expect(() => executableDumpSql("select 1;\n\\! rm -rf /\n")).toThrow(
      /unexpected psql meta-command/u,
    );
    expect(() => executableDumpSql("\\connect other\n")).toThrow(/unexpected psql meta-command/u);
  });

  it("is never overwritten by its own generator", async () => {
    const generator = await readFile(
      path.join(repositoryRoot, "scripts/fixtures/upgrade-0.2.8/generate.sh"),
      "utf8",
    );
    expect(generator).toContain('[[ ! -e "$output" ]]');
  });
});
