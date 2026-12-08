import type { SecurityAuditDiagnosis } from "../../src/audit/diagnosis.js";
import type { SecurityAuditVerification } from "../../src/audit/verify.js";

/**
 * A clean verification and a healthy Doctor diagnosis of the security audit, for tests of what is
 * reported (plan tasks 8 and 12). Each test spreads what it changes over these.
 */

export const CLEAN_SECURITY_AUDIT_VERIFICATION: SecurityAuditVerification = Object.freeze({
  installationId: "00000000-0000-4000-8000-000000000001",
  head: "3",
  headLinkHash: "a".repeat(64),
  linksChecked: 3,
  counts: Object.freeze({
    altered: 0,
    missing: 0,
    "removed-or-reordered": 0,
    rewritten: 0,
    truncated: 0,
  }),
  findings: Object.freeze([]),
  checkpoints: Object.freeze({
    total: 0,
    valid: 0,
    invalid: 0,
    untrustedKey: 0,
    suspectKey: 0,
    unsigned: 0,
    newest: null,
    signedThrough: null,
  }),
  anchors: Object.freeze([]),
  trustedKeys: Object.freeze([]),
  suspectKeys: Object.freeze({ marker: "none", keys: Object.freeze([]) }),
  assurance: Object.freeze({
    state: "completeness-cannot-be-established",
    verifiedThrough: null,
    stretches: Object.freeze([
      Object.freeze({
        fromSeq: "1",
        throughSeq: "3",
        state: "completeness-cannot-be-established",
      }),
    ]),
  }),
  unsealed: Object.freeze({ count: 0, oldestOccurredAt: null }),
  integrity: Object.freeze({
    ok: true,
    triggersChecked: 11,
    functionsChecked: 3,
    tablesChecked: 7,
    problems: Object.freeze([]),
  }),
  restoreDetected: false,
  legacyNotImported: 0,
  baseline: Object.freeze({ devices: 0, matches: true, moduleDecisions: 0 }),
  inconsistent: Object.freeze({
    assignmentsWithoutCreation: 0,
    devicesWithoutPairing: 0,
    grantsWithoutCreation: 0,
    modulesWithoutDecision: 0,
    ownersWithoutGrant: 0,
    permissionRecordsWithoutRegistration: 0,
    rolesWithoutCreation: 0,
  }),
  restoreGaps: Object.freeze([]),
  suspectRecords: Object.freeze([]),
});

const KEY_ID = "b".repeat(64);

/** A healthy installation: signed, recent checkpoints, a matching file, and its public key. */
export const HEALTHY_SECURITY_AUDIT_DIAGNOSIS: SecurityAuditDiagnosis = Object.freeze({
  installed: true,
  records: 3,
  links: 3,
  integrity: CLEAN_SECURITY_AUDIT_VERIFICATION.integrity,
  restoreDetected: false,
  legacyNotImported: 0,
  boundary: Object.freeze({ suppressed: 0, lost: 0 }),
  unsealed: Object.freeze({ count: 0, oldestAgeSeconds: null }),
  verification: CLEAN_SECURITY_AUDIT_VERIFICATION,
  sealerPresent: true,
  head: "3",
  checkpoints: Object.freeze({
    count: 1,
    newest: Object.freeze({
      seq: "3",
      linkHash: "a".repeat(64),
      at: "2026-11-16T10:00:00.000000Z",
      keyId: KEY_ID,
      signature: `${"A".repeat(86)}==`,
    }),
    newestAgeSeconds: 60,
  }),
  host: Object.freeze({
    configured: true,
    file: Object.freeze({
      status: "ok",
      file: Object.freeze({
        installationId: CLEAN_SECURITY_AUDIT_VERIFICATION.installationId,
        signingKeys: Object.freeze([]),
        checkpoints: Object.freeze([]),
      }),
    }),
    retained: Object.freeze([]),
    publicKey: Object.freeze({ status: "ok", keyId: KEY_ID, rawPublicKey: Buffer.alloc(32) }),
    anchors: Object.freeze([]),
    trustedKeys: Object.freeze([]),
    acknowledged: new Map<string, string | null>(),
    classifications: {
      byRecord: new Map(),
      unreadable: new Map(),
      truncated: false,
      unavailable: false,
    },
    suspectKeys: Object.freeze({ status: "missing" }),
  }),
  fileComparison: "matches",
  restoreGaps: Object.freeze([]),
  restoreRecordCount: 0,
  // The runtime role of a converted installation after ADR 0084 P4: it can modify no audit table.
  privileges: Object.freeze({
    ownsAudit: false,
    converted: true,
    insertRecords: false,
    changeRecords: false,
    updateRestoreMarker: false,
    insertLinks: false,
    updateSealerProgress: false,
    changeCheckpoints: false,
    callSealerFunctions: false,
  }),
  // The audit worker holds both claims as the sealer role.
  workers: Object.freeze({
    sealerRole: "ekklesia_sealer",
    sessionRole: "ekklesia_runtime",
    sessionOwnsAudit: false,
    sealer: Object.freeze({ role: "ekklesia_sealer" }),
    checkpointer: Object.freeze({ role: "ekklesia_sealer" }),
  }),
});
