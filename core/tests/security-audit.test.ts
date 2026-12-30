import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildSecurityAuditEnvelope,
  CORE_SECURITY_AUDIT_ACTIONS,
  canonicalJson,
  canonicalSecurityAuditRecord,
  describeSecurityAuditIntegrityProblem,
  EXPECTED_EVENT_LOG_TRIGGERS,
  EXPECTED_SECURITY_AUDIT_FUNCTIONS,
  EXPECTED_SECURITY_AUDIT_TRIGGERS,
  SECURITY_AUDIT_CATEGORIES,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
  SECURITY_AUDIT_FUNCTIONS,
  SECURITY_AUDIT_PROTECTED_TABLES,
  SECURITY_AUDIT_RETENTION_CLASSES,
  SECURITY_AUDIT_TARGET_KINDS,
  SecurityAuditError,
  type StoredSecurityAuditRecord,
  securityAuditGenesisHash,
  securityAuditLinkHash,
  securityAuditRecordHash,
  securityAuditTriggerType,
  securityAuditVerificationFailureMetadata,
  summarizeSecurityAuditIntegrityProblem,
  TABLE_SECURITY_AUDIT_ACTIONS,
} from "../src/audit/index.js";
import {
  formatSecurityAuditVerification,
  securityAuditVerificationFailed,
} from "../src/cli/audit-report.js";
import { securityAuditChecks } from "../src/diagnostics/security-audit-checks.js";
import { RESTORE_CHECK_A_EXPRESSION } from "../src/events/index.js";
import {
  CLEAN_SECURITY_AUDIT_VERIFICATION,
  HEALTHY_SECURITY_AUDIT_DIAGNOSIS,
} from "./fixtures/security-audit-results.js";

/**
 * The security audit's Docker-free halves (ADR 0080 slice 1; Stage 2 implementation plan, task 8):
 * the canonical form and hashes, the action schemas, the writer's validation, the migration's
 * agreement with the code, and what Doctor and `pnpm audit:verify` say. The behaviour against real
 * PostgreSQL is `security-audit.integration.ts`.
 */

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = () => readFile(path.join(coreRoot, "drizzle", "0011_security_audit.sql"), "utf8");
/** The audit's migrations: the store (0011), the capture triggers (0012, task 9), and checkpoints
 * with restore (0015, task 12), strict privileges (0016), and the device and module capture (0017,
 * task 13). */
const migrations = async () =>
  (await migration()) +
  (await readFile(path.join(coreRoot, "drizzle", "0012_security_audit_capture.sql"), "utf8")) +
  (await readFile(path.join(coreRoot, "drizzle", "0015_security_audit_checkpoints.sql"), "utf8")) +
  (await readFile(
    path.join(coreRoot, "drizzle", "0016_security_audit_strict_privileges.sql"),
    "utf8",
  )) +
  (await readFile(path.join(coreRoot, "drizzle", "0017_device_module_audit.sql"), "utf8")) +
  (await readFile(path.join(coreRoot, "drizzle", "0018_roles_permission_records.sql"), "utf8")) +
  (await readFile(path.join(coreRoot, "drizzle", "0019_account_status.sql"), "utf8")) +
  // Migration 0020 replaces 0018's capture function (task 15a, ADR 0089).
  (await readFile(path.join(coreRoot, "drizzle", "0020_permission_reactivation.sql"), "utf8")) +
  // Migration 0021 replaces 0012's capture function for grants (task 17a, ADR 0091).
  (await readFile(path.join(coreRoot, "drizzle", "0021_grant_expiry_change.sql"), "utf8")) +
  (await readFile(
    path.join(coreRoot, "drizzle", "0022_permission_declaration_accept.sql"),
    "utf8",
  )) +
  // Migration 0023 replaces 0021's grant and 0022's permission-record capture functions (task 18c,
  // ADR 0096).
  (await readFile(path.join(coreRoot, "drizzle", "0023_relationship_grants.sql"), "utf8")) +
  // Migration 0027 creates the reset-row capture trigger again, recognizing both stored forms
  // (ADR 0121).
  (await readFile(path.join(coreRoot, "drizzle", "0027_password_reset_stored_hashed.sql"), "utf8"));
/**
 * Triggers a later migration dropped and did not create again: created once, and expected no more.
 * One dropped and then created again is expected, as its newest definition.
 */
const dropped = (sql: string) => {
  const lastAt = (pattern: RegExp) => {
    const at = new Map<string, number>();
    for (const match of sql.matchAll(pattern)) {
      at.set(match[1] as string, match.index);
    }
    return at;
  };
  const created = lastAt(/CREATE (?:CONSTRAINT )?TRIGGER "([a-z_]+)"/gu);
  return new Set(
    [...lastAt(/DROP TRIGGER "([a-z_]+)"/gu)]
      .filter(([name, at]) => (created.get(name) ?? -1) < at)
      .map(([name]) => name),
  );
};

function storedRecord(
  overrides: Partial<StoredSecurityAuditRecord> = {},
): StoredSecurityAuditRecord {
  return {
    id: "6d1f2c4e-1b2a-4c3d-8e9f-0a1b2c3d4e5f",
    envelope_version: 1,
    imported: false,
    source: "core",
    module_id: null,
    category: "authorization",
    action: "grant.create",
    action_version: 1,
    outcome: "succeeded",
    reason_code: null,
    actor_kind: "account",
    actor_id: "user-ada",
    authority: null,
    actor_session_id: null,
    operator_label: null,
    operator_system_user: null,
    target_kind: "grant",
    target_id: "00000000-0000-4000-8000-000000000001",
    subject_account_id: "user-grace",
    permission_id: "core.settings.view",
    scope: null,
    protection_level: null,
    metadata: {},
    correlation_id: null,
    caused_by: null,
    client_network: null,
    client_kind: null,
    retention_class: "administrative",
    idempotency_key: null,
    occurred_at: "2026-11-12T08:15:30.123456Z",
    ...overrides,
  };
}

describe("RFC 8785 canonical JSON", () => {
  it("sorts members by UTF-16 code units, recursively, with no whitespace", () => {
    expect(canonicalJson({ b: 1, a: { d: true, c: null }, "€": 2, "\u0080": 3 })).toBe(
      '{"a":{"c":null,"d":true},"b":1,"\u0080":3,"€":2}',
    );
    expect(canonicalJson([3, "x", false])).toBe('[3,"x",false]');
  });

  it("serializes numbers and strings as RFC 8785 does", () => {
    expect(canonicalJson(1.0)).toBe("1");
    expect(canonicalJson(-0)).toBe("0");
    expect(canonicalJson(1e21)).toBe("1e+21");
    expect(canonicalJson('line\nbreak\u001f"quote')).toBe('"line\\nbreak\\u001f\\"quote"');
  });

  it("refuses what JSON cannot hold, without echoing it", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, new Date(0), () => 1, 1n]) {
      expect(() => canonicalJson(value)).toThrow("The value cannot be canonicalized.");
    }
  });
});

describe("the canonical record and the chain's hashes", () => {
  it("is pinned: this exact record has this exact hash", () => {
    // A known answer, so the format can never drift unnoticed: the verifier, exports, and the
    // standalone verifier of a later task must all recompute these bytes.
    expect(canonicalJson(canonicalSecurityAuditRecord(storedRecord()))).toBe(
      '{"action":"grant.create","actionVersion":1,"actor":{"id":"user-ada","kind":"account"},"category":"authorization","envelopeVersion":1,"id":"6d1f2c4e-1b2a-4c3d-8e9f-0a1b2c3d4e5f","imported":false,"metadata":{},"occurredAt":"2026-11-12T08:15:30.123456Z","outcome":"succeeded","permissionId":"core.settings.view","retentionClass":"administrative","source":"core","subjectAccountId":"user-grace","target":{"id":"00000000-0000-4000-8000-000000000001","kind":"grant"}}',
    );
    expect(securityAuditRecordHash(storedRecord()).toString("hex")).toBe(
      "b8d2460a36d6f1980cf0197bf2cde4ecc3845833f326cd8283701ceb28cfb5bd",
    );
  });

  it("leaves null fields out, so a field added later changes no existing hash", () => {
    const canonical = canonicalSecurityAuditRecord(storedRecord());
    for (const absent of ["reasonCode", "authority", "scope", "operatorLabel", "clientNetwork"]) {
      expect(canonical).not.toHaveProperty(absent);
    }
  });

  it("never hashes the reader's transaction id or position, which a re-baseline rewrites", () => {
    const withReaderColumns = { ...storedRecord(), xid: "999", position: "7" } as never;
    expect(securityAuditRecordHash(withReaderColumns)).toEqual(
      securityAuditRecordHash(storedRecord()),
    );
  });

  it("changes when any envelope field changes, including the imported mark", () => {
    const base = securityAuditRecordHash(storedRecord()).toString("hex");
    for (const change of [
      { actor_id: "user-eve" },
      { imported: true },
      { occurred_at: "2026-11-12T08:15:30.123457Z" },
      { metadata: { count: 1 } },
      { scope: "signage:channel-group:1" },
      { outcome: "refused", reason_code: "not-permitted" },
    ] as const) {
      expect(
        securityAuditRecordHash(storedRecord(change)).toString("hex"),
        JSON.stringify(change),
      ).not.toBe(base);
    }
  });

  it("derives the genesis from the installation identifier, case-insensitively, and refuses anything else", () => {
    const id = "0b5e3f6a-9c1d-4e2f-8a7b-6c5d4e3f2a1b";
    expect(securityAuditGenesisHash(id)).toEqual(securityAuditGenesisHash(id.toUpperCase()));
    expect(securityAuditGenesisHash(id)).not.toEqual(
      securityAuditGenesisHash("0b5e3f6a-9c1d-4e2f-8a7b-6c5d4e3f2a1c"),
    );
    expect(() => securityAuditGenesisHash("not-a-uuid")).toThrow();
  });

  it("links SHA-256(prev ‖ seq as 8 bytes big-endian ‖ record hash), and refuses malformed inputs", () => {
    const previous = Buffer.alloc(32, 1);
    const record = Buffer.alloc(32, 2);
    const sequence = Buffer.from([0, 0, 0, 0, 0, 0, 1, 0]);
    const expected = createHash("sha256").update(previous).update(sequence).update(record).digest();
    expect(securityAuditLinkHash(previous, 256n, record)).toEqual(expected);
    expect(securityAuditLinkHash(previous, 1n, record)).not.toEqual(
      securityAuditLinkHash(previous, 2n, record),
    );
    expect(() => securityAuditLinkHash(Buffer.alloc(31), 1n, record)).toThrow();
    expect(() => securityAuditLinkHash(previous, 0n, record)).toThrow();
  });
});

describe("Core's action schemas", () => {
  it("declare exactly these metadata fields, and no free text", () => {
    // ADR 0080 §4: each action's schema states which fields it carries. A new field, or a new kind
    // of value, is a deliberate change here.
    expect(
      Object.fromEntries(
        Object.entries({ ...CORE_SECURITY_AUDIT_ACTIONS, ...TABLE_SECURITY_AUDIT_ACTIONS }).map(
          ([name, definition]) => [
            name,
            Object.entries(definition.metadata).map(([key, field]) => `${key}:${field.kind}`),
          ],
        ),
      ),
    ).toEqual({
      "account.created": ["how:enum"],
      "settings.mail.update": [
        "changeId:identifier",
        "fromRevision:identifier",
        "kind:enum",
        "password:enum",
        "relayChanged:boolean",
        "portChanged:boolean",
        "securityChanged:boolean",
        "usernameChanged:boolean",
        "senderChanged:boolean",
        "senderNameChanged:boolean",
        "greetingChanged:boolean",
      ],
      "settings.mail.update.result": ["changeId:identifier", "kind:enum"],
      // ADR 0107 §5: the test message's attempt and result, linked by a random id. Never the
      // recipient, the relay, or anything else from the settings.
      "settings.mail.test": ["attemptId:identifier", "source:enum", "revision:identifier"],
      "settings.mail.test.result": ["attemptId:identifier", "result:enum", "code:enum"],
      // ADR 0135 §8: an owner had this server open the guided setup.
      "settings.setup.open": [],
      "access.inspect": ["view:enum"],
      "account.deactivated": [],
      "account.reactivated": [],
      "account.sessions.end": ["sessions:count", "reason:enum"],
      // ADR 0102 §15: counts only, never a hash, a token, or the Accounts concerned.
      "account.sessions.end-all": [
        "sessions:count",
        "accounts:count",
        "verifications:count",
        "reason:enum",
      ],
      "account.password.invalidate-all": ["credentials:count", "accounts:count", "reason:enum"],
      // ADR 0117 §7: the operator's terminal reset of an owner's password, counts and a reason only.
      "account.password.operator-reset": ["sessions:count", "resetTokens:count", "reason:enum"],
      "account.deleted": [],
      // ADR 0097 §2: never a search text, an email, a name, or the Accounts a list returned.
      "account.directory.read": [
        "operation:enum",
        "searched:boolean",
        "statusFiltered:boolean",
        "returned:count",
        "found:boolean",
      ],
      "account.email.changed": [],
      "account.email.unverified": [],
      // ADR 0097 §3: only whether an Account was found, never any form of the address.
      "account.lookup": ["found:boolean"],
      "account.signin-method.add": ["providerId:identifier"],
      "account.signin-method.remove": ["providerId:identifier"],
      "audit.records.suppressed": [
        "forAction:identifier",
        "suppressed:count",
        "lost:count",
        "windowSeconds:count",
      ],
      "audit.verify.failed": [
        "altered:count",
        "missing:count",
        "removedOrReordered:count",
        "protectionProblems:count",
        "restoreDetected:boolean",
        "legacyNotImported:count",
        "rewritten:count",
        "truncated:count",
        "firstSeq:count",
      ],
      "audit.consistency.baseline": ["devices:count", "moduleDecisions:count", "digest:identifier"],
      "audit.export": ["links:count", "records:count", "checkpoints:count", "head:count"],
      "audit.gap.acknowledge": ["reason:enum", "anchorSeq:count"],
      "audit.restore.detected": [
        "evidence:enum",
        "rebaselined:boolean",
        "recordsRewritten:count",
        "databaseHead:count",
        "anchorSeq:count",
        "anchorAt:identifier",
        "anchorKind:enum",
        "consistentThrough:count",
        "missingAtLeast:count",
      ],
      "audit.signing-key.register": ["keyId:identifier", "publicKey:identifier"],
      "audit.signing-key.suspect": [
        "keyId:identifier",
        "from:identifier",
        "evidence:count",
        "held:count",
      ],
      "auth.email.verified": [],
      "auth.password.changed": [],
      "auth.password.check.degraded": ["cause:enum"],
      "auth.password.refused": ["reason:enum"],
      "auth.password.reset.request": [],
      "auth.signin": [],
      "auth.sessions.revoke": ["which:enum"],
      "auth.signin.failed": [],
      "auth.signout": [],
      "auth.token.refused": ["purpose:enum"],
      "database.change.unattributed": ["table:enum", "operation:enum", "key:identifier"],
      "device.credential.refused": [],
      "device.pairing.approve": ["moduleId:identifier"],
      "device.pairing.complete": ["pairingRequestId:identifier"],
      "device.pairing.purge": ["expired:count", "unclaimed:count", "consumed:count"],
      "device.pairing.refused": ["step:enum"],
      "device.pairing.request": [],
      "device.permission.grant": [],
      "device.permission.revoke": [],
      "device.revoke": ["permissionsRevoked:count"],
      // ADR 0081 §10: which key and which domain, never a key, a value, or whose it is.
      "encryption.integrity.failure": ["domain:identifier", "failures:count"],
      "encryption.key.create": [
        "keyId:identifier",
        "purpose:enum",
        "domain:identifier",
        "dataClass:enum",
        "version:count",
      ],
      // One whole entry of the destroyed-key ledger (ADR 0081 §9), and nothing that joins two of them.
      "encryption.key.destroy": [
        "keyId:identifier",
        "purpose:enum",
        "domain:identifier",
        "dataClass:enum",
        "holdCheck:enum",
        "sequence:count",
        "destroyedAt:identifier",
        "previousHead:identifier",
        "chainHead:identifier",
        "seal:identifier",
      ],
      "encryption.key.rotate": [
        "keyId:identifier",
        "purpose:enum",
        "domain:identifier",
        "dataClass:enum",
        "version:count",
      ],
      "encryption.key.unavailable": [],
      "encryption.ledger.altered": ["copy:enum", "sequence:count"],
      "encryption.ledger.fork": ["sequence:count", "missingThrough:count"],
      "encryption.ledger.gap-accepted": [
        "problem:enum",
        "sequenceBefore:count",
        "missingThrough:count",
        "sequence:count",
        "chainHead:identifier",
      ],
      "encryption.ledger.reconcile": [
        "sequence:count",
        "chainHead:identifier",
        "fileRepaired:boolean",
        "databaseRepaired:boolean",
        "keysErased:count",
      ],
      "encryption.ledger.rollback": ["sequence:count", "missingThrough:count"],
      "encryption.reencrypt.complete": [
        "jobId:identifier",
        "domain:identifier",
        "dataClass:enum",
        "field:identifier",
        "examined:count",
        "reencrypted:count",
      ],
      "encryption.reencrypt.start": [
        "jobId:identifier",
        "domain:identifier",
        "dataClass:enum",
        "field:identifier",
      ],
      "encryption.root.create": ["version:count", "provider:enum", "fingerprint:identifier"],
      "encryption.root.rotate": [
        "version:count",
        "previousVersion:count",
        "provider:enum",
        "fingerprint:identifier",
        "domainKeys:count",
      ],
      "events.consumer.convert": [
        "subscription:identifier",
        "reason:enum",
        "fromVersion:count",
        "throughVersion:count",
      ],
      "events.consumer.pause": ["subscription:identifier"],
      "events.consumer.reconcile": ["subscription:identifier"],
      "events.consumer.resume": ["subscription:identifier", "previousReason:enum"],
      "events.rebaseline": ["reason:enum", "consumers:count", "events:count"],
      "events.stream.retry": ["subscription:identifier", "version:count"],
      "events.stream.skip": ["subscription:identifier", "version:count"],
      "grant.create": [],
      "grant.expiry.change": ["fromExpiresAt:identifier", "toExpiresAt:identifier"],
      "grant.relationship.create": [],
      "grant.relationship.revoke": [],
      "grant.revoke": [],
      "migrations.apply": ["moduleId:identifier", "migration:identifier"],
      "module.blocked": ["reason:enum"],
      // ADR 0143 §3: what an owner asked, and what became of it.
      "module.change.request": [
        "requestId:identifier",
        "change:enum",
        "version:identifier",
        "versionSha256:identifier",
        "build:identifier",
        "buildSha256:identifier",
        "packageSha256:identifier",
      ],
      "module.change.result": ["requestId:identifier", "change:enum"],
      "module.configuration.change": ["key:identifier", "change:enum"],
      "module.disable": [],
      "module.discovered": [
        "version:identifier",
        "versionSha256:identifier",
        "build:identifier",
        "buildSha256:identifier",
      ],
      "module.enable": [],
      "module.look": [],
      "module.removed": [
        "version:identifier",
        "versionSha256:identifier",
        "build:identifier",
        "buildSha256:identifier",
      ],
      "module.unblocked": ["reason:enum"],
      "module.version.changed": [
        "fromVersion:identifier",
        "fromVersionSha256:identifier",
        "fromBuild:identifier",
        "fromBuildSha256:identifier",
        "toVersion:identifier",
        "toVersionSha256:identifier",
        "toBuild:identifier",
        "toBuildSha256:identifier",
      ],
      // ADR 0093: the operator's acceptance of an expansion, in counts.
      "permission.declaration.accept": [
        "moduleId:identifier",
        "approvedBaseline:enum",
        "acceptedBaseline:enum",
        "scopesAdded:count",
        "impliesAdded:count",
        "relationshipGrantsAdded:boolean",
        "descriptionChanged:boolean",
        "approvedVersion:identifier",
        "approvedVersionSha256:identifier",
        "approvedBuild:identifier",
        "approvedBuildSha256:identifier",
        "acceptedVersion:identifier",
        "acceptedVersionSha256:identifier",
        "acceptedBuild:identifier",
        "acceptedBuildSha256:identifier",
        "roles:count",
        "grants:count",
        "assignments:count",
        "accounts:count",
      ],
      "permission.declaration.expanded": ["moduleId:identifier"],
      "permission.declaration.narrowed": ["moduleId:identifier", "pendingCleared:boolean"],
      "permission.dormant": ["moduleId:identifier"],
      // ADR 0093: an administrator kept it dormant; nothing changed.
      "permission.dormant.keep": [
        "moduleId:identifier",
        "state:enum",
        "baseline:enum",
        "roles:count",
        "grants:count",
        "assignments:count",
        "accounts:count",
        "indirectAccounts:count",
      ],
      // ADR 0093: the operator started it fresh; each removal has its own record.
      "permission.dormant.purge": [
        "moduleId:identifier",
        "fromState:enum",
        "rolesRemoved:count",
        "grantsRevoked:count",
        "relationshipGrantsRevoked:count",
        "assignmentsAffected:count",
      ],
      // ADR 0095 §3 (review of #254): one record per host operation that newly approves a scope
      // type for the management permissions, in counts deduplicated across what it changed.
      "permission.management.restored": [
        "operation:enum",
        "scopeTypes:count",
        "rolesAssignGrants:count",
        "rolesAssignAssignments:count",
        "grantsManageGrants:count",
        "grantsManageAssignments:count",
        "accounts:count",
        "relationshipGrants:count",
        "relationshipAccounts:count",
        "archivedRoleAssignments:count",
        "deactivatedAccounts:count",
      ],
      "permission.pending.refreshed": ["moduleId:identifier"],
      // ADR 0089: the operator's recovery, with ADR 0076 §11's facts, within 16 keys.
      "permission.reactivate": [
        "moduleId:identifier",
        "fromState:enum",
        "approvedBaseline:enum",
        "currentBaseline:enum",
        "scopesDropped:count",
        "scopesPending:count",
        "impliesDropped:count",
        "impliesPending:count",
        "descriptionChanged:boolean",
        "approvedVersion:identifier",
        "approvedVersionSha256:identifier",
        "approvedBuild:identifier",
        "approvedBuildSha256:identifier",
        "currentVersion:identifier",
        "currentVersionSha256:identifier",
        "currentBuild:identifier",
        "currentBuildSha256:identifier",
        "roles:count",
        "grants:count",
        "assignments:count",
      ],
      "permission.registered": ["moduleId:identifier"],
      "permission.returned": ["moduleId:identifier"],
      "platform_owner.grant": [],
      "platform_owner.revoke": [],
      // ADR 0087 §6: never a role's name or description, which are free text.
      "role.archive": [],
      "role.assign": ["roleId:identifier", "expiresAt:identifier"],
      "role.assignment.expiry.change": [
        "roleId:identifier",
        "fromExpiresAt:identifier",
        "toExpiresAt:identifier",
      ],
      "role.assignment.revoke": ["roleId:identifier"],
      "role.create": ["scopeType:identifier"],
      "role.unarchive": [],
      "role.update": ["change:enum", "scopeType:identifier"],
      // ADR 0102 §9: which field of the church's identity changed, never its value.
      "settings.identity.update": ["field:enum", "change:enum"],
    });
  });

  it("use only the envelope's categories, retention classes, and target kinds", () => {
    for (const definition of Object.values({
      ...CORE_SECURITY_AUDIT_ACTIONS,
      ...TABLE_SECURITY_AUDIT_ACTIONS,
    })) {
      expect(SECURITY_AUDIT_CATEGORIES).toContain(definition.category);
      expect(SECURITY_AUDIT_RETENTION_CLASSES).toContain(definition.retentionClass);
      if (definition.targetKind !== null) {
        expect(SECURITY_AUDIT_TARGET_KINDS).toContain(definition.targetKind);
      }
      // Every schema is its first, except those that have gained versions: audit.verify.failed's
      // (#209, task 12), the acceptance, which now says whether it approved relationship grants
      // (ADR 0096 §7), and a new encryption key's, which may be a lookup key (ADR 0081 §5).
      const versions: Readonly<Record<string, number>> = {
        "audit.verify.failed": 3,
        "encryption.key.create": 2,
        "permission.declaration.accept": 2,
      };
      expect(definition.actionVersion, definition.action).toBe(versions[definition.action] ?? 1);
    }
  });
});

describe("the writer's validation", () => {
  const grant = {
    action: "grant.create",
    actor: { kind: "account", id: "user-ada" },
    permissionId: "core.settings.view",
    subjectAccountId: "user-grace",
    targetId: "00000000-0000-4000-8000-000000000001",
  } as const;

  it("binds the source, category, version, and retention class from the action, never the caller", () => {
    expect(buildSecurityAuditEnvelope(grant)).toMatchObject({
      action: "grant.create",
      actionVersion: 1,
      category: "authorization",
      outcome: "succeeded",
      retentionClass: "administrative",
      source: "core",
      target: { id: grant.targetId, kind: "grant" },
    });
  });

  it.each([
    ["a justification, until ADR 0081 can seal one", { ...grant, justification: "because" }],
    ["a source of its own", { ...grant, source: "module" }],
    ["an undeclared metadata key", { ...grant, metadata: { note: "x" } }],
    ["an unknown action", { ...grant, action: "grant.delete" }],
    ["a refusal without a reason code", { ...grant, outcome: "refused" }],
    ["a success with a reason code", { ...grant, reasonCode: "denied" }],
    ["an operator label on a non-operator", { ...grant, operatorLabel: { label: "x" } }],
    ["a grant record without its subject", { ...grant, subjectAccountId: undefined }],
    [
      "an owner record naming a permission",
      {
        action: "platform_owner.grant",
        actor: { kind: "operator" },
        subjectAccountId: "u",
        permissionId: "p",
      },
    ],
    ["an actor kind outside the envelope", { ...grant, actor: { kind: "root" } }],
    // The shared rule, outside the Account domain (ADR 0099 decision 4).
    ["an identifier that is not one", { ...grant, permissionId: "two words" }],
    // The Account domain's own rule (#267): a valid Account identifier may hold a space, but never
    // U+0000, and never more than 128 code points.
    ["an Account identifier that is not one", { ...grant, subjectAccountId: "two\u0000words" }],
    ["a malformed correlation id", { ...grant, correlationId: "x".repeat(65) }],
    [
      "a missing required count",
      {
        action: "audit.verify.failed",
        actor: { kind: "operator" },
        metadata: { altered: 1, missing: 0 },
      },
    ],
    [
      "a count that is not one",
      {
        action: "audit.verify.failed",
        actor: { kind: "operator" },
        metadata: { altered: -1, missing: 0, removedOrReordered: 0 },
      },
    ],
  ])("refuses %s", (_label, input) => {
    let captured: unknown;
    try {
      buildSecurityAuditEnvelope(input as never);
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(SecurityAuditError);
    expect(captured).toMatchObject({ code: "SECURITY_AUDIT_RECORD_INVALID" });
    expect(String((captured as Error).message)).not.toMatch(/user-|because|two words/u);
  });

  it("requires a role change's role and kind of change of a success, and lets a refusal omit what it cannot know yet (ADR 0091)", () => {
    const assign = {
      action: "role.assign",
      actor: { kind: "account", id: "user-ada" },
      subjectAccountId: "user-grace",
      targetId: "00000000-0000-4000-8000-000000000002",
      metadata: { roleId: "00000000-0000-4000-8000-000000000003" },
    } as const;
    const invalid = (input: unknown) => {
      try {
        buildSecurityAuditEnvelope(input as never);
        return false;
      } catch (error) {
        return error instanceof SecurityAuditError;
      }
    };

    expect(invalid(assign)).toBe(false);
    expect(invalid({ ...assign, metadata: {} })).toBe(true);
    expect(
      invalid({
        action: "role.update",
        actor: { kind: "account", id: "user-ada" },
        targetId: "00000000-0000-4000-8000-000000000003",
      }),
    ).toBe(true);
    // A refusal before the body was read knows neither; a §6 refusal names the permission.
    for (const outcome of ["refused", "failed"] as const) {
      expect(
        invalid({
          action: "role.assign",
          actor: assign.actor,
          outcome,
          reasonCode: "not-permitted",
        }),
      ).toBe(false);
      expect(
        invalid({
          action: "role.update",
          actor: assign.actor,
          outcome,
          permissionId: "people.read",
          reasonCode: "not-held",
        }),
      ).toBe(false);
    }
    // A succeeded assignment never names a permission: only a refusal may.
    expect(invalid({ ...assign, permissionId: "people.read" })).toBe(true);
    expect(
      invalid({
        action: "role.assign",
        actor: assign.actor,
        outcome: "refused",
        permissionId: "people.read",
        reasonCode: "not-held",
      }),
    ).toBe(false);
    // Other actions keep their required metadata on every outcome.
    expect(
      invalid({
        action: "auth.token.refused",
        actor: { kind: "anonymous" },
        outcome: "refused",
        reasonCode: "expired",
      }),
    ).toBe(true);
  });

  it("only ever sends fields the database's append function accepts", async () => {
    const sql = await migration();
    const accepted = /envelope_fields CONSTANT text\[\] := ARRAY\[([^\]]+)\]/u.exec(sql)?.[1] ?? "";
    const fields = new Set([...accepted.matchAll(/'([A-Za-z]+)'/gu)].map((match) => match[1]));
    expect(fields.has("justification")).toBe(false);
    const envelopes = [
      buildSecurityAuditEnvelope({
        ...grant,
        scope: "s",
        correlationId: "c-1",
        idempotencyKey: "k",
      }),
      buildSecurityAuditEnvelope({
        action: "audit.verify.failed",
        actor: { kind: "operator" },
        authority: "operator",
        operatorLabel: { label: "maintenance", systemUser: "root" },
        metadata: {
          altered: 1,
          missing: 0,
          removedOrReordered: 0,
          protectionProblems: 0,
          restoreDetected: false,
          legacyNotImported: 0,
          rewritten: 0,
          truncated: 0,
          firstSeq: 3,
        },
      }),
    ];
    for (const envelope of envelopes) {
      for (const key of Object.keys(JSON.parse(JSON.stringify(envelope)))) {
        expect(fields, key).toContain(key);
      }
    }
  });
});

describe("the migration agrees with the code", () => {
  it("records function digests with exactly the expression the checker recomputes", async () => {
    const sql = await migrations();
    expect(sql).toContain(SECURITY_AUDIT_FUNCTION_DIGEST_SQL.replaceAll("\\n", "\\n"));
    for (const name of SECURITY_AUDIT_FUNCTIONS) {
      expect(sql).toContain(`('${name}')`);
    }
  });

  it("embeds restore check A exactly as the shared reader defines it", async () => {
    expect(await migration()).toContain(RESTORE_CHECK_A_EXPRESSION);
  });

  it("creates every expected trigger, on its table, and sets each ENABLE ALWAYS", async () => {
    const sql = await migrations();
    for (const trigger of EXPECTED_SECURITY_AUDIT_TRIGGERS) {
      expect(sql).toMatch(
        new RegExp(
          `CREATE (?:CONSTRAINT )?TRIGGER "${trigger.name}" [^;]* ON "${trigger.table}"\\s+(?:DEFERRABLE INITIALLY DEFERRED )?FOR EACH [A-Z]+ (?:WHEN \\([^)]*\\)\\s+)?EXECUTE FUNCTION "${trigger.functionName}"\\(\\)`,
          "u",
        ),
      );
      expect(sql).toContain(
        `ALTER TABLE "${trigger.table}" ENABLE ALWAYS TRIGGER "${trigger.name}"`,
      );
    }
  });

  it("creates each expected trigger exactly as the release expects it: timing, events, level, deferral, and condition (#189)", async () => {
    const sql = await migrations();
    const created = new Map<string, RegExpExecArray>();
    const gone = dropped(sql);
    for (const match of sql.matchAll(
      /CREATE (CONSTRAINT )?TRIGGER "([a-z_]+)" (BEFORE|AFTER) ([A-Z ]+?) ON "([a-z_]+)"\s+(DEFERRABLE INITIALLY DEFERRED )?FOR EACH (ROW|STATEMENT) (?:WHEN \((.*?)\)\s+)?EXECUTE FUNCTION "([a-z_]+)"\(\);/gu,
    )) {
      // Migration 0019 also creates the account-status table's event-log triggers, which
      // event-log.test.ts checks against their own constants.
      if (
        !gone.has(match[2] as string) &&
        !(match[9] as string).startsWith("ekklesia_core_event_")
      ) {
        created.set(match[2] as string, match);
      }
    }
    // Migration 0015 split the records' refusal into a delete refusal and the narrow update rule.
    expect([...gone]).toEqual(["ekklesia_core_security_audit_refuse_change"]);
    expect([...created.keys()].sort()).toEqual(
      EXPECTED_SECURITY_AUDIT_TRIGGERS.map((trigger) => trigger.name).sort(),
    );
    for (const trigger of EXPECTED_SECURITY_AUDIT_TRIGGERS) {
      const match = created.get(trigger.name) as RegExpExecArray;
      expect(match[5], trigger.name).toBe(trigger.table);
      expect(match[3], trigger.name).toBe(trigger.timing);
      expect((match[4] as string).split(" OR ").sort(), trigger.name).toEqual(
        [...trigger.events].sort(),
      );
      expect(match[7], trigger.name).toBe(trigger.level);
      expect(match[1] !== undefined && match[6] !== undefined, trigger.name).toBe(trigger.deferred);
      expect(match[9], trigger.name).toBe(trigger.functionName);
      // The migration writes the condition; the release holds PostgreSQL's rendering of it.
      expect(match[8] === undefined, trigger.name).toBe(trigger.when === null);
    }
    // Read from pg_get_triggerdef on a migrated PostgreSQL 18 database: both stored forms of a reset
    // row (ADR 0121).
    expect(EXPECTED_SECURITY_AUDIT_TRIGGERS.find((t) => t.when !== null)?.when).toBe(
      "((new.identifier ~~ 'reset-password:%'::text) OR (new.identifier ~~ 'reset-password-sha256:%'::text))",
    );
    expect(created.get("ekklesia_core_verification_audit_capture")?.[8]).toBe(
      "NEW.identifier LIKE 'reset-password:%' OR NEW.identifier LIKE 'reset-password-sha256:%'",
    );
  });

  it("computes PostgreSQL's trigger type bits for each definition", () => {
    const byName = new Map(EXPECTED_SECURITY_AUDIT_TRIGGERS.map((t) => [t.name, t]));
    const type = (name: string) =>
      securityAuditTriggerType(byName.get(name) as (typeof EXPECTED_SECURITY_AUDIT_TRIGGERS)[0]);
    // Read from pg_trigger.tgtype on a migrated PostgreSQL 18 database.
    expect(type("ekklesia_core_security_audit_guard_insert")).toBe(7);
    expect(type("ekklesia_core_security_audit_refuse_delete")).toBe(11);
    expect(type("ekklesia_core_security_audit_refuse_update")).toBe(19);
    expect(type("ekklesia_core_security_audit_checkpoint_refuse_change")).toBe(27);
    expect(type("ekklesia_core_installation_refuse_change")).toBe(31);
    expect(type("ekklesia_core_security_audit_refuse_truncate")).toBe(34);
    expect(type("ekklesia_core_user_audit_capture")).toBe(29);
    expect(type("ekklesia_core_session_audit_capture")).toBe(5);
    expect(type("ekklesia_core_grant_audit_capture_truncate")).toBe(32);
  });

  it("states a released digest and volatility for every audit function the migrations create, and no other", async () => {
    const sql = await migrations();
    const created = [
      // The audit's own functions, and the session refusal of migration 0019 (ADR 0088 §4), which
      // guards a table the audit protects and is checked with its functions.
      ...sql.matchAll(
        /CREATE FUNCTION "(ekklesia_core_security_audit_[a-z_]+|ekklesia_core_account_refuse_deactivated_session|ekklesia_core_account_end_sessions)"/gu,
      ),
    ].map((match) => match[1]);
    expect(EXPECTED_SECURITY_AUDIT_FUNCTIONS.map((f) => f.signature.split("(")[0]).sort()).toEqual(
      [...created].sort(),
    );
    for (const expected of EXPECTED_SECURITY_AUDIT_FUNCTIONS) {
      expect(expected.sha256).toMatch(/^[0-9a-f]{64}$/u);
      const name = expected.signature.split("(")[0] as string;
      // The newest definition the migrations leave: a later CREATE OR REPLACE supersedes the first.
      const at = Math.max(
        sql.indexOf(`CREATE FUNCTION "${name}"`),
        sql.lastIndexOf(`CREATE OR REPLACE FUNCTION "${name}"`),
      );
      const header = sql.slice(at).split("AS $$")[0] as string;
      const declared = /\bIMMUTABLE\b/u.test(header) ? "i" : /\bSTABLE\b/u.test(header) ? "s" : "v";
      expect(expected.volatility, name).toBe(declared);
      expect(header, name).not.toMatch(/\bSTRICT\b|RETURNS NULL ON NULL INPUT/u);
      // The audit's definers: the append function (P2, migration 0016) and task 12's three, which
      // the runtime role must call because it holds SELECT only on what they change. Each sets a
      // fixed search path, and the manifest says the same.
      const definers = [
        "ekklesia_core_security_audit_append",
        "ekklesia_core_security_audit_checkpointer_claim",
        "ekklesia_core_security_audit_record_checkpoint",
        "ekklesia_core_security_audit_rebaseline",
        // Migration 0019: the session refusal (ADR 0088 §4).
        "ekklesia_core_account_refuse_deactivated_session",
      ];
      expect(/SECURITY DEFINER/u.test(header), name).toBe(definers.includes(name));
      if (definers.includes(name)) {
        expect(header, name).toContain("SET search_path = pg_catalog, public, pg_temp");
      }
    }
    expect(SECURITY_AUDIT_FUNCTIONS).toEqual(
      EXPECTED_SECURITY_AUDIT_FUNCTIONS.map((f) => f.signature),
    );
  });

  it("protects the sealer's row and every table an expected trigger is on", () => {
    expect([...SECURITY_AUDIT_PROTECTED_TABLES].sort()).toEqual(
      [
        ...new Set([
          ...EXPECTED_SECURITY_AUDIT_TRIGGERS.map((t) => t.table),
          ...EXPECTED_EVENT_LOG_TRIGGERS.map((t) => t.table),
          "ekklesia_core_security_audit_sealer",
        ]),
      ].sort(),
    );
  });

  it("creates no plaintext justification column, and starts the sealer at the beginning of history", async () => {
    const sql = await migration();
    expect(sql).not.toMatch(/"justification"/u);
    expect(sql).toContain(`VALUES ('sealer', '1:1:', 0)`);
  });

  it("imports the old authorization audit marked imported, and freezes it", async () => {
    const sql = await migration();
    expect(sql).toMatch(
      /SELECT a\."id", pg_current_xact_id\(\), 1, true, 'core', 'authorization'/u,
    );
    expect(sql).toContain(
      'CREATE TRIGGER "ekklesia_core_authorization_audit_refuse_change" BEFORE INSERT OR UPDATE OR DELETE ON "ekklesia_core_authorization_audit"',
    );
  });
});

describe("errors", () => {
  it("carry a fixed code and message, never a cause or a stack beyond themselves", () => {
    const error = new SecurityAuditError("SECURITY_AUDIT_APPEND_FAILED");
    expect(error.message).toBe("The security audit record could not be written.");
    expect(error.stack).toBe("SecurityAuditError: The security audit record could not be written.");
    expect(error).not.toHaveProperty("cause");
  });
});

describe("what is reported", () => {
  const clean = CLEAN_SECURITY_AUDIT_VERIFICATION;

  it("never calls a chain verified while no independent anchor exists", () => {
    const lines = formatSecurityAuditVerification(clean).join("\n");
    expect(lines).not.toMatch(/\bverified\b/iu);
    expect(lines).toContain("  Assurance: completeness cannot be established.");
    expect(lines).toContain(
      "No anchor signed by a trusted key matches the chain, so nothing kept outside the database shows that records were not removed or rewritten.",
    );
    expect(securityAuditVerificationFailed(clean)).toBe(false);
  });

  it("fails, and says why, when frozen authorization records were written after the import", () => {
    const bypassed = { ...clean, legacyNotImported: 1 };
    expect(securityAuditVerificationFailed(bypassed)).toBe(true);
    expect(formatSecurityAuditVerification(bypassed).join("\n")).toContain(
      "1 record(s) in the frozen authorization audit table were written after the import and are not in the security audit.",
    );
  });

  it("names each finding by sequence number, and fails", () => {
    const broken = {
      ...clean,
      counts: { altered: 1, missing: 1, "removed-or-reordered": 1, rewritten: 0, truncated: 0 },
      findings: [
        { kind: "altered", fromSeq: "2", throughSeq: "2", evidence: "chain" },
        { kind: "missing", fromSeq: "3", throughSeq: "3", evidence: "chain" },
        { kind: "removed-or-reordered", fromSeq: "5", throughSeq: "5", evidence: "chain" },
      ],
      assurance: { ...clean.assurance, state: "problem-found" },
    } as const;
    const lines = formatSecurityAuditVerification(broken);
    expect(lines).toContain("    sequence 2: altered: the record no longer matches its link");
    expect(lines).toContain("    sequence 3: missing: the link's record is absent");
    expect(lines).toContain("    sequence 5: removed or reordered: the chain breaks here");
    expect(securityAuditVerificationFailed(broken)).toBe(true);
  });

  it("gives Doctor a failure for a changed protection, a restore, or a problem, and states the limits on a pass", () => {
    const base = HEALTHY_SECURITY_AUDIT_DIAGNOSIS;
    const statuses = (diagnosis: unknown) =>
      securityAuditChecks(diagnosis as never).map((check) => `${check.id}:${check.status}`);
    expect(statuses(base)).toEqual([
      "audit.store:pass",
      "audit.capture:pass",
      "audit.sealing:pass",
      "audit.integrity:pass",
      "audit.checkpoints:pass",
      // Never a pass in this release: Doctor sees only this server's file (ADR 0080 §10).
      "audit.anchors:warning",
      // ADR 0084 P4: the API's role can modify no audit table, and the worker holds its claims.
      "audit.privileges:pass",
      "audit.worker:pass",
    ]);
    const passing = securityAuditChecks(base as never);
    // After P2 the store's line follows what the role was probed to hold.
    expect(passing[0]?.details.join(" ")).toContain(
      "appends only through the definer append function, and cannot insert, change, or delete a record directly",
    );
    expect(passing[0]?.details.join(" ")).toContain(
      "append a forged record through the append function",
    );
    const singleRole = securityAuditChecks({
      ...base,
      privileges: {
        ...(base as { privileges: object }).privileges,
        insertRecords: true,
        ownsAudit: true,
      },
    } as never);
    expect(singleRole[0]?.details.join(" ")).toContain(
      "the role the API uses can still insert records directly",
    );
    expect(passing[3]?.details.join(" ")).toContain(
      "a chain that recomputes may still be incomplete",
    );
    expect(passing.map((check) => check.summary).join(" ")).not.toMatch(/\bverified\b/iu);

    expect(
      statuses({
        ...base,
        integrity: {
          ...clean.integrity,
          ok: false,
          problems: [{ kind: "trigger-not-always", trigger: "t" }],
        },
      }),
    ).toEqual([
      "audit.store:pass",
      "audit.capture:failure",
      "audit.sealing:warning",
      // A clean chain is never a plain pass while a protection is changed (#189).
      "audit.integrity:warning",
      "audit.checkpoints:pass",
      "audit.anchors:warning",
      "audit.privileges:pass",
      "audit.worker:pass",
    ]);
    expect(statuses({ ...base, restoreDetected: true })[2]).toBe("audit.sealing:failure");
    expect(statuses({ ...base, unsealed: { count: 4, oldestAgeSeconds: 900 } })[2]).toBe(
      "audit.sealing:warning",
    );
    expect(
      statuses({
        ...base,
        verification: {
          ...clean,
          assurance: { ...clean.assurance, state: "problem-found" },
          counts: { ...clean.counts, altered: 1 },
          findings: [{ kind: "altered", fromSeq: "2", throughSeq: "2", evidence: "chain" }],
        },
      })[3],
    ).toBe("audit.integrity:failure");
    // Legacy rows written past the freeze are never silently outside the audit.
    expect(statuses({ ...base, legacyNotImported: 2 })[0]).toBe("audit.store:failure");
    expect(securityAuditChecks({ ...base, legacyNotImported: 2 } as never)[0]?.details[0]).toBe(
      "2 records in the frozen authorization audit table were written after the import and are not in the security audit.",
    );
    expect(statuses({ ...base, installed: false })).toEqual([
      "audit.store:warning",
      "audit.capture:skipped",
      "audit.sealing:skipped",
      "audit.integrity:skipped",
      "audit.checkpoints:skipped",
      "audit.anchors:skipped",
      "audit.privileges:skipped",
      "audit.worker:skipped",
    ]);
  });

  it("passes audit.privileges only when the API's role can modify no audit table, and fails a wider one (ADR 0084 P4)", () => {
    const base = HEALTHY_SECURITY_AUDIT_DIAGNOSIS;
    const privileges = (change: Record<string, boolean>) =>
      securityAuditChecks({
        ...base,
        privileges: { ...(base.privileges as object), ...change },
      } as never).find((check) => check.id === "audit.privileges");
    expect(privileges({})).toMatchObject({
      status: "pass",
      summary: "The API's database role can modify no audit table",
    });
    // Each route the P2–P4 interim left open, by a grant or by a callable definer, now fails.
    for (const [change, words] of [
      [{ insertLinks: true }, "insert or change chain links"],
      [{ updateSealerProgress: true }, "move the sealer's progress"],
      [
        { callSealerFunctions: true },
        "call the re-baseline or the audit worker's claim or checkpoint function",
      ],
      [{ updateRestoreMarker: true }, "set or clear the restore marker"],
      [{ insertRecords: true }, "insert audit records directly"],
      [{ changeCheckpoints: true }, "write checkpoints directly"],
    ] as const) {
      const check = privileges(change);
      expect(check?.status, words).toBe("failure");
      expect(check?.summary).toBe("The API's database role can write the audit");
      expect(check?.details.join(" ")).toContain(words);
    }
    // Single-role mode stays a warning until activation (D6); a superuser on a converted
    // installation is recovery mode, a failure (ADR 0084 §7).
    expect(privileges({ ownsAudit: true, converted: false })?.status).toBe("warning");
    expect(privileges({ ownsAudit: true, converted: true })).toMatchObject({
      status: "failure",
      summary: "This process connects as the audit's owner on a converted installation",
    });
  });

  it("reports who holds the audit worker's claims (ADR 0084 P4)", () => {
    const base = HEALTHY_SECURITY_AUDIT_DIAGNOSIS;
    const worker = (workers: Record<string, unknown>) =>
      securityAuditChecks({
        ...base,
        workers: { ...(base.workers as object), ...workers },
      } as never).find((check) => check.id === "audit.worker");
    expect(worker({})).toMatchObject({ status: "pass" });
    const stopped = worker({ sealer: null, checkpointer: null });
    expect(stopped).toMatchObject({
      status: "warning",
      summary: "The audit worker is not running",
    });
    expect(stopped?.details.join(" ")).toContain("No process holds the sealer's claim.");
    expect(stopped?.details.join(" ")).toContain("EKKLESIA_SEALER_DATABASE_URL");
    expect(worker({ checkpointer: null })?.status).toBe("warning");
    // The API's role holding the sealer's lock stalls sealing: never quiet.
    const squatted = worker({ sealer: { role: "ekklesia_runtime" } });
    expect(squatted).toMatchObject({
      status: "failure",
      summary: "An audit claim is held by an unexpected role",
    });
    expect(squatted?.details.join(" ")).toContain(
      "The sealer's claim is held by ekklesia_runtime.",
    );
    expect(squatted?.details.join(" ")).toContain(
      "Only ekklesia_sealer may hold them (ADR 0084 P4).",
    );
    // Single-role mode: the one role holds both, through the API or a worker.
    expect(
      worker({
        sessionOwnsAudit: true,
        sessionRole: "ekklesia",
        sealer: { role: "ekklesia" },
        checkpointer: { role: "ekklesia" },
      })?.status,
    ).toBe("pass");
    expect(securityAuditChecks({ ...base, workers: null } as never).at(-1)?.status).toBe("skipped");
  });

  describe("a changed protection (#189)", () => {
    const changed = {
      ...clean.integrity,
      ok: false,
      problems: [
        { kind: "trigger-definition-changed", trigger: "ekklesia_core_grant_audit_capture" },
        {
          kind: "trigger-unexpected",
          table: "ekklesia_core_security_audit",
          trigger: "zz_filter",
        },
        { kind: "rule-unexpected", table: "ekklesia_core_security_audit", rule: "zz_drop" },
        { kind: "row-security-enabled", table: "ekklesia_core_security_audit" },
        { kind: "function-shadowed", function: "ekklesia_core_security_audit_refuse()" },
        { kind: "digest-changed", function: "ekklesia_core_security_audit_refuse()" },
        { kind: "setting-default", setting: "ekklesia.audit_described" },
      ],
    } as const;

    it("names every problem in one sentence, the same in Doctor, audit:verify, and the sealer", () => {
      const sentences = changed.problems.map(describeSecurityAuditIntegrityProblem);
      expect(sentences).toEqual([
        "Trigger ekklesia_core_grant_audit_capture no longer fires as installed (timing, events, level, condition, or deferral changed).",
        "Table ekklesia_core_security_audit has a trigger the release does not install: zz_filter.",
        "Table ekklesia_core_security_audit has a rule the release does not install: zz_drop.",
        "Table ekklesia_core_security_audit has row security enabled, which can hide or refuse records.",
        "Function ekklesia_core_security_audit_refuse() has another function of the same name, in another schema or with other arguments.",
        "The recorded digest of function ekklesia_core_security_audit_refuse() was changed.",
        "Setting ekklesia.audit_described has a database, role, server, or connection default, which can silence capture.",
      ]);
      const doctor = securityAuditChecks({
        ...HEALTHY_SECURITY_AUDIT_DIAGNOSIS,
        integrity: changed,
        verification: { ...clean, integrity: changed },
      } as never);
      expect(doctor[1]?.details.slice(0, sentences.length)).toEqual(sentences);
      expect(doctor[3]).toMatchObject({
        status: "warning",
        summary: "Audit chain cannot be relied on",
      });
      const report = formatSecurityAuditVerification({ ...clean, integrity: changed });
      for (const sentence of sentences) {
        expect(report).toContain(`    ${sentence}`);
      }
      expect(changed.problems.map(summarizeSecurityAuditIntegrityProblem)).toContain(
        "trigger-unexpected ekklesia_core_security_audit.zz_filter",
      );
    });

    it("says a database behind this release may explain it, keeping every failure and name (#44)", () => {
      const sentences = changed.problems.map(describeSecurityAuditIntegrityProblem);
      const diagnosis = {
        ...HEALTHY_SECURITY_AUDIT_DIAGNOSIS,
        integrity: changed,
        verification: { ...clean, integrity: changed },
      } as never;
      const behind = securityAuditChecks(diagnosis, { pendingCoreMigrations: 2 });
      expect(behind[1]).toMatchObject({
        id: "audit.capture",
        status: "failure",
        summary: "Audit protections differ from this release: migrations pending",
      });
      expect(behind[1]?.details.slice(0, sentences.length)).toEqual(sentences);
      expect(behind[1]?.details[sentences.length]).toBe(
        "This database is behind this release: 2 Core migrations are not applied yet (postgresql.plan). A release's migrations replace and add protections like these, so until they are applied this release cannot tell an upgrade from a change.",
      );
      // Applying the migrations first is only for a difference known to be the upgrade's.
      expect(behind[1]?.details[sentences.length + 1]).toBe(
        "If every difference above is one the pending migrations make (this database is being upgraded, the earlier release's Doctor found its protections in place just before, and this release's notes name these objects), apply them, then run Doctor again.",
      );
      // Anything else is preserved first, before anything is applied, and a clean recheck proves
      // only the current protections (review of #160).
      expect(behind[1]?.details[sentences.length + 2]).toBe(
        "Otherwise, or if you can't tell, preserve the database as it is first, before applying anything: the migrations replace these objects, and with them the evidence of what they were. Then restore the objects from the release's migrations, not from this database. Doctor passing after the migrations shows only that the protections now match this release, not that nothing went uncaptured while they differed. Sealing has stopped until they match this release.",
      );
      expect(behind[1]?.details).toHaveLength(sentences.length + 3);
      expect(behind[2]).toMatchObject({ id: "audit.sealing", status: "warning" });
      expect(behind[2]?.details[0]).toBe(
        "An audit protection differs from this release while its migrations are pending (see audit.capture).",
      );
      expect(behind[3]).toMatchObject({
        id: "audit.integrity",
        status: "warning",
        summary: "Audit chain cannot be relied on",
      });
      expect(behind[3]?.details).toContain(
        "An audit protection differs from this release while its migrations are pending (see audit.capture). Unless the difference is known to be the upgrade's, records may have been dropped, or changed before they were sealed, and the chain cannot show it. Doctor passing after the migrations shows only that the protections now match this release, not that nothing went uncaptured while they differed.",
      );

      // A current database, or one Doctor could not plan, keeps the tampering wording unchanged.
      for (const release of [undefined, { pendingCoreMigrations: 0 }]) {
        const current = securityAuditChecks(diagnosis, release);
        expect(current[1]?.summary).toBe("Audit protections changed");
        expect(current[2]?.details[0]).toBe("An audit protection changed (see audit.capture).");
        expect(current.flatMap((check) => check.details).join(" ")).not.toContain(
          "behind this release",
        );
      }
      // Pending migrations change nothing where the protections match this release.
      expect(
        securityAuditChecks(HEALTHY_SECURITY_AUDIT_DIAGNOSIS as never, {
          pendingCoreMigrations: 2,
        }),
      ).toEqual(securityAuditChecks(HEALTHY_SECURITY_AUDIT_DIAGNOSIS as never));
    });

    it("never says the chain shows nothing wrong, and fails audit:verify", () => {
      const result = { ...clean, integrity: changed };
      const report = formatSecurityAuditVerification(result).join("\n");
      expect(report).not.toContain("  Result: no problem found in the chain, its checkpoints");
      expect(report).toContain("but it cannot be relied on: an audit protection changed");
      expect(report).toContain("  Protections: CRITICAL. Sealing and checkpoints have stopped.");
      expect(securityAuditVerificationFailed(result)).toBe(true);
    });

    it("records why every kind of failed verification failed, in counts only (#209)", () => {
      const finding = {
        kind: "altered",
        fromSeq: "2",
        throughSeq: "2",
        evidence: "chain",
      } as const;
      const cases = [
        [
          "a chain finding",
          {
            ...clean,
            assurance: { ...clean.assurance, state: "problem-found" },
            counts: { ...clean.counts, altered: 1 },
            findings: [finding],
          },
          { altered: 1, firstSeq: 2 },
        ],
        [
          "a changed protection",
          { ...clean, integrity: changed },
          { protectionProblems: changed.problems.length },
        ],
        ["a detected restore", { ...clean, restoreDetected: true }, { restoreDetected: true }],
        ["legacy rows not imported", { ...clean, legacyNotImported: 7 }, { legacyNotImported: 7 }],
      ] as const;
      const nothing = {
        altered: 0,
        missing: 0,
        removedOrReordered: 0,
        protectionProblems: 0,
        restoreDetected: false,
        legacyNotImported: 0,
        rewritten: 0,
        truncated: 0,
      };
      for (const [label, result, expected] of cases) {
        expect(securityAuditVerificationFailed(result as never), label).toBe(true);
        const metadata = securityAuditVerificationFailureMetadata(result as never);
        expect(metadata, label).toEqual({ ...nothing, ...expected });
        // The writer accepts it as the action's current schema, so none of the four is refused.
        const envelope = buildSecurityAuditEnvelope({
          action: "audit.verify.failed",
          actor: { kind: "operator" },
          authority: "operator",
          metadata: { ...metadata },
        });
        expect(envelope.actionVersion, label).toBe(3);
        // Counts and a boolean: no trigger or function name ever reaches the record.
        expect(JSON.stringify(envelope.metadata), label).not.toMatch(/ekklesia_core/u);
      }
    });
  });
});

describe("the audit's surface", () => {
  it("is a private Core subpath, and never re-exports the shared snapshot reader", async () => {
    const manifest = JSON.parse(await readFile(path.join(coreRoot, "package.json"), "utf8")) as {
      private?: boolean;
      exports: Record<string, unknown>;
    };
    expect(manifest.private).toBe(true);
    expect(manifest.exports).toHaveProperty("./audit");
    const audit = await import("../src/audit/index.js");
    for (const name of [
      "claimSnapshotReader",
      "beginWindow",
      "readWindowBatch",
      "advanceWindow",
      "restartCursor",
      "sealSecurityAudit",
    ]) {
      expect(audit, name).not.toHaveProperty(name);
    }
  });

  it("offers modules no audit capability in this version (ADR 0080 §11)", async () => {
    const sdkSource = await readFile(
      path.join(coreRoot, "..", "packages", "module-sdk", "src", "index.ts"),
      "utf8",
    );
    expect(sdkSource).not.toMatch(/\baudit\.record\b|recordAudit|securityAudit/u);
  });
});
