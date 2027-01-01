import { isEkklesiaUserId } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  buildSecurityAuditEnvelope,
  CORE_SECURITY_AUDIT_ACTIONS,
  canonicalJson,
  SECURITY_AUDIT_ACTOR_KINDS,
  type SecurityAuditActionDefinition,
  SecurityAuditError,
  type SecurityAuditRecordInput,
} from "../src/audit/index.js";

/**
 * The writer's identifier domains (ADR 0099, reconciled by ADR 0100 decision 6; #267).
 *
 * - **The Account domain** is exactly three fields: `actor.id` when the actor's kind is `account`,
 *   `subjectAccountId`, and `target.id` when the action's **registered** target kind is `account`.
 *   Its rule is the published contract's, `isEkklesiaUserId`: a string, well-formed, without U+0000,
 *   of 1 to 128 code points. The value is recorded exactly as given, or refused.
 * - **Every other identifier field** keeps the writer's shared rule, byte for byte:
 *   `^[A-Za-z0-9._:@/-]{1,200}$`.
 */

/** The shared rule, as the writer has always applied it. Pinned here, not imported. */
const SHARED_RULE = /^[A-Za-z0-9._:@/-]{1,200}$/u;

/** ADR 0100 decision 1, stated independently of the contract's implementation. */
function accountRule(value: unknown): boolean {
  if (typeof value !== "string" || !value.isWellFormed() || value.includes("\u0000")) {
    return false;
  }
  const codePoints = Array.from(value).length;
  return codePoints >= 1 && codePoints <= 128;
}

const ASTRAL = "\u{1F464}";

/** Accepted in the Account domain, exactly as given (the brief's matrix, and Appendix A's). */
const ACCEPTED: readonly (readonly [label: string, value: string])[] = [
  ["#267's identifier", "-imported o'brien $id"],
  ["a generated identifier", "Qx7Rk2Lm9Pz4Wn8Ts1Vb6Yc3Hd5Jf0Ga"],
  ["a hyphen-led import", "-legacy-import-7f3a"],
  ["a leading space", " a"],
  ["a trailing space", "a "],
  ["spaces only", "   "],
  ["a leading tab", "\ta"],
  ["a leading U+00A0", " a"],
  ["a trailing U+00A0", "a "],
  ["a leading U+1680", " a"],
  ["a leading U+2007", " a"],
  ["a leading U+202F", " a"],
  ["a leading U+3000", "　a"],
  ["a leading U+FEFF", "﻿a"],
  ["a leading U+0085", "\u0085a"],
  ["NFC", "café"],
  ["NFD", "café"],
  ["the Angstrom sign", "Å"],
  ["its NFC form", "Å"],
  ["upper case", "ÉMILE"],
  ["lower case", "émile"],
  ["sharp s", "straße"],
  ["an inner space", "a b"],
  ["?", "a?b"],
  ["#", "a#b"],
  ["%", "a%b"],
  ["an encoded slash, as text", "a%2Fb"],
  ["a backslash", "a\\b"],
  ["a double quote", 'a"b'],
  ["an apostrophe", "a'b"],
  ["angle brackets", "a<b>"],
  [";", "a;b"],
  ["a backtick", "a`b"],
  ["|", "a|b"],
  ["&", "a&b"],
  ["+", "a+b"],
  ["=", "a=b"],
  [",", "a,b"],
  ["*", "a*b"],
  ["~", "a~b"],
  ["a command substitution, as text", "$(id)"],
  ["a slash", "a/b"],
  ["an address shape", "a.b@c"],
  [":", "a:b"],
  [".", "."],
  ["..", ".."],
  ["an option shape", "--account"],
  ["an inner LF", "a\nb"],
  ["an inner tab", "a\tb"],
  ["U+0001", "a\u0001b"],
  ["a leading U+0001", "\u0001a"],
  ["ESC", "a\u001bb"],
  ["DEL", "a\u007fb"],
  ["C1 CSI", "a\u009bb"],
  ["a right-to-left override", "a‮b"],
  ["a left-to-right embedding", "a‪b"],
  ["a left-to-right isolate", "a⁦b"],
  ["a pop directional isolate", "a⁩b"],
  ["a right-to-left mark", "‏a"],
  ["an Arabic letter mark", "a؜b"],
  ["a zero-width space", "a​b"],
  ["a zero-width joiner", "a‍b"],
  ["a word joiner", "a⁠b"],
  ["U+FFFD typed as itself", "a�b"],
  ["U+FFFD alone", "�"],
  ["U+2028", "a b"],
  ["U+2029", "a b"],
  ["a leading U+2028", " a"],
  ["a noncharacter", "a￿b"],
  ["a private-use character", ""],
  ["CJK", "用户"],
  ["Arabic", "مستخدم"],
  ["an astral character", `${ASTRAL}x`],
  ["128 ASCII characters", "x".repeat(128)],
  ["128 two-byte characters", "é".repeat(128)],
  ["64 astral characters", ASTRAL.repeat(64)],
  ["65 astral characters", ASTRAL.repeat(65)],
  ["128 astral characters (256 UTF-16 units)", ASTRAL.repeat(128)],
  ["128 of the last code point", "\u{10FFFF}".repeat(128)],
];

/** Refused in the Account domain. */
const REFUSED: readonly (readonly [label: string, value: unknown])[] = [
  ["empty", ""],
  ["129 ASCII characters", "x".repeat(129)],
  ["200 ASCII characters, which the shared rule accepts", "x".repeat(200)],
  ["129 two-byte characters", "é".repeat(129)],
  ["129 astral characters", ASTRAL.repeat(129)],
  ["a lone high surrogate", "\ud800"],
  ["a lone high surrogate at the end", "a\ud83d"],
  ["a lone low surrogate", "\udc00a"],
  ["a reversed pair", "a\udc00\ud800b"],
  ["U+0000", "\u0000"],
  ["an inner U+0000", "a\u0000b"],
  ["a trailing U+0000", "a\u0000"],
  ["a number", 1],
  ["zero", 0],
  ["a boolean", true],
  ["null", null],
  ["an object", {}],
  ["an array", ["a"]],
  ["a String object", new String("a")],
];

const PLAIN = "u_plain";

type Field = "actor" | "subject" | "target";

/** One record, of an action whose target is an Account, with exactly one field set to `value`. */
function accountRecord(field: Field, value: unknown): SecurityAuditRecordInput {
  return {
    action: "account.directory.read",
    actor: { id: field === "actor" ? value : PLAIN, kind: "account" },
    metadata: { found: true, operation: "detail" },
    subjectAccountId: field === "subject" ? value : PLAIN,
    targetId: field === "target" ? value : PLAIN,
  } as unknown as SecurityAuditRecordInput;
}

function fieldOf(field: Field, envelope: Readonly<Record<string, unknown>>): unknown {
  if (field === "subject") return envelope.subjectAccountId;
  const part = envelope[field] as { readonly id?: unknown } | undefined;
  return part?.id;
}

/** The envelope, or `refused` when the writer refuses the record with its one fixed error. */
function attempt(input: unknown): Readonly<Record<string, unknown>> | "refused" {
  try {
    return buildSecurityAuditEnvelope(input as SecurityAuditRecordInput);
  } catch (error) {
    if (error instanceof SecurityAuditError && error.code === "SECURITY_AUDIT_RECORD_INVALID") {
      return "refused";
    }
    throw error;
  }
}

const FIELDS: readonly Field[] = ["actor", "subject", "target"];

describe("the Account domain: three fields, the contract's rule, exactly (ADR 0099, ADR 0100)", () => {
  for (const field of FIELDS) {
    describe(`as ${field === "actor" ? "an account actor's id" : field === "subject" ? "subjectAccountId" : "an account target's id"}`, () => {
      it.each(ACCEPTED)("records %s exactly as given", (_label, value) => {
        expect(accountRule(value)).toBe(true);
        const envelope = attempt(accountRecord(field, value));
        expect(envelope).not.toBe("refused");
        const recorded = fieldOf(field, envelope as Readonly<Record<string, unknown>>);
        // The same string: never trimmed, normalized, case-folded, encoded, or replaced.
        expect(recorded).toBe(value);
        // And the same after JSON, which is how the append function receives it.
        expect(fieldOf(field, JSON.parse(JSON.stringify(envelope)))).toBe(value);
        // The canonical form holds it as JSON.stringify writes it (RFC 8785).
        expect(canonicalJson(value)).toBe(JSON.stringify(value));
      });

      it.each(REFUSED)("refuses %s", (_label, value) => {
        expect(accountRule(value)).toBe(false);
        expect(attempt(accountRecord(field, value))).toBe("refused");
      });
    });
  }

  it("decides each field independently: one refused field refuses the record, whichever it is", () => {
    for (const field of FIELDS) {
      for (const other of FIELDS) {
        const input = accountRecord(field, "a b") as unknown as Record<string, unknown>;
        const refusedOther = { ...accountRecord(other, "\u0000") } as unknown as Record<
          string,
          unknown
        >;
        const mixed = {
          ...input,
          ...(other === "actor" ? { actor: refusedOther.actor } : {}),
          ...(other === "subject" ? { subjectAccountId: refusedOther.subjectAccountId } : {}),
          ...(other === "target" ? { targetId: refusedOther.targetId } : {}),
        };
        expect(attempt(mixed), `${field} valid, ${other} refused`).toBe("refused");
      }
    }
  });

  it("measures code points, never UTF-16 units, and refuses at 129 whatever the characters", () => {
    for (const unit of ["x", "é", "用", ASTRAL]) {
      expect(attempt(accountRecord("subject", unit.repeat(128))), unit).not.toBe("refused");
      expect(attempt(accountRecord("subject", unit.repeat(129))), unit).toBe("refused");
    }
  });

  it("agrees with the published predicate and with the rule as stated, for every generated string (deterministic)", () => {
    // A fixed-seed generator over the code units that decide the rule: ASCII, spaces, controls,
    // U+0000, both surrogate halves alone and paired, separators, U+FEFF, U+FFFD, and marks.
    let seed = 0x267;
    const next = () => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return seed;
    };
    const units = [
      0x0000, 0x0001, 0x0009, 0x000a, 0x001b, 0x0020, 0x0022, 0x0025, 0x002e, 0x002f, 0x003a,
      0x0040, 0x0041, 0x005f, 0x0061, 0x007a, 0x007f, 0x0085, 0x00a0, 0x00e9, 0x0301, 0x200b,
      0x200f, 0x2028, 0x2029, 0x202e, 0x3000, 0xd83d, 0xdc64, 0xd800, 0xdfff, 0xfeff, 0xfffd,
    ];
    let accepted = 0;
    let refused = 0;
    for (let index = 0; index < 4000; index += 1) {
      const shape = next() % 10;
      const length =
        shape === 0
          ? 0
          : shape === 1
            ? 120 + (next() % 140)
            : shape === 2
              ? 250 + (next() % 12)
              : 1 + (next() % 12);
      let value = "";
      for (let unit = 0; unit < length; unit += 1) {
        // Mostly paired astral characters for long strings, so that code points and units differ.
        value +=
          shape === 1 && next() % 2 === 0
            ? ASTRAL
            : String.fromCharCode(units[next() % units.length] as number);
      }
      const expected = isEkklesiaUserId(value);
      expect(accountRule(value), JSON.stringify(value)).toBe(expected);
      for (const field of FIELDS) {
        const envelope = attempt(accountRecord(field, value));
        if (expected) {
          expect(envelope, `${field} ${JSON.stringify(value)}`).not.toBe("refused");
          expect(fieldOf(field, envelope as Readonly<Record<string, unknown>>)).toBe(value);
        } else {
          expect(envelope, `${field} ${JSON.stringify(value)}`).toBe("refused");
        }
      }
      if (expected) accepted += 1;
      else refused += 1;
    }
    // The generator reaches both sides.
    expect(accepted).toBeGreaterThan(500);
    expect(refused).toBeGreaterThan(500);
  });
});

/** Every other identifier field, with the values that decide the shared rule. */
const SHARED_CASES: readonly unknown[] = [
  "a",
  "a.b@c",
  "a/b",
  "a:b",
  ".",
  "..",
  "--x",
  "00000000-0000-4000-8000-000000000001",
  "x".repeat(200),
  "x".repeat(201),
  "",
  "a b",
  " a",
  " a",
  "café",
  "a b",
  "a‮b",
  "a\u0000b",
  "\ud800",
  ASTRAL,
  "-imported o'brien $id",
  1,
  null,
  {},
];

/** A minimal valid record of `definition`, with every required field filled by a plain value. */
function minimal(definition: SecurityAuditActionDefinition): Record<string, unknown> {
  const metadata: Record<string, string | number | boolean> = {};
  for (const [key, field] of Object.entries(definition.metadata)) {
    if (field.optional === true) continue;
    metadata[key] =
      field.kind === "identifier"
        ? "m"
        : field.kind === "count"
          ? 0
          : field.kind === "boolean"
            ? false
            : (field.values[0] as string);
  }
  return {
    action: definition.action,
    actor: { kind: "system" },
    metadata,
    ...(definition.subjectAccount === "required" ? { subjectAccountId: PLAIN } : {}),
    ...(definition.permission === "required" ? { permissionId: "core.settings.view" } : {}),
  };
}

const DEFINITIONS = Object.values(CORE_SECURITY_AUDIT_ACTIONS) as SecurityAuditActionDefinition[];

describe("every other identifier field keeps the shared rule, byte for byte (ADR 0099 decision 4)", () => {
  it("builds a minimal record of every catalog action, so the table below covers them all", () => {
    // 68 since ADR 0101 §7 added `auth.password.refused` and `auth.password.check.degraded`; 69
    // since ADR 0102 §9 added `settings.identity.update`; 71 since ADR 0107 added
    // `settings.mail.update` and `settings.mail.update.result`; 73 since its test message added
    // `settings.mail.test` and `settings.mail.test.result`; 75 since ADR 0102 §15's recovery added
    // `account.sessions.end-all` and `account.password.invalidate-all`; 76 since its suspect-key
    // marker (slice S12-2) added `audit.signing-key.suspect`; 79 since ADR 0117
    // added `account.password.operator-reset` and moved `auth.password.changed` and
    // `auth.password.reset.request` to the writer's list; 82 since ADR 0143 §3 added
    // `module.change.request`, `module.change.result` and `module.look`; 83 since ADR 0135 §8 added
    // `settings.setup.open`; 88 since plan task 50 added platform encryption's five (ADR 0081 §10); 91 since
    // ADR 0152 §2 added `platform.update.request`, `platform.update.result` and `platform.update.look`; 96
    // since ADR 0138 §12 added `device.rename`, `device.move`, `room.create`, `room.rename`, and `room.archive`;
    // 97 since ADR 0167 §13 added `settings.backup.run`.
    expect(DEFINITIONS.length).toBe(97);
    for (const definition of DEFINITIONS) {
      expect(attempt(minimal(definition)), definition.action).not.toBe("refused");
    }
  });

  it("applies the Account rule to a target only when the action's registered kind is `account`, and the shared rule to every other kind", () => {
    const kinds = new Map<string, number>();
    for (const definition of DEFINITIONS) {
      if (definition.targetKind === null) {
        // No target at all: a target id is refused whatever it is.
        expect(attempt({ ...minimal(definition), targetId: "a" }), definition.action).toBe(
          "refused",
        );
        continue;
      }
      kinds.set(definition.targetKind, (kinds.get(definition.targetKind) ?? 0) + 1);
      for (const value of [...SHARED_CASES, ...ACCEPTED.map(([, v]) => v)]) {
        const envelope = attempt({ ...minimal(definition), targetId: value });
        const expected =
          definition.targetKind === "account"
            ? accountRule(value)
            : typeof value === "string" && SHARED_RULE.test(value);
        expect(envelope !== "refused", `${definition.action} ${JSON.stringify(value)}`).toBe(
          expected,
        );
        if (envelope !== "refused") {
          // The kind is the catalog's, never the caller's.
          expect(envelope.target).toEqual({ id: value, kind: definition.targetKind });
        }
      }
    }
    // Fifteen actions target an Account (ADR 0101 §7's `auth.password.refused` and
    // `auth.password.check.degraded` are the eleventh and twelfth; ADR 0117's
    // `account.password.operator-reset`, `auth.password.changed` and `auth.password.reset.request`
    // the thirteenth to fifteenth); every other kind keeps the shared rule.
    expect(kinds.get("account")).toBe(15);
    expect([...kinds.keys()].sort()).toEqual(
      [
        "account",
        "assignment",
        "audit",
        "device",
        "grant",
        "installation",
        "module",
        "module-configuration",
        "pairing-request",
        "permission",
        "role",
        "room",
      ].sort(),
    );
  });

  it("applies the Account rule to an actor's id only when its kind is `account`", () => {
    for (const kind of SECURITY_AUDIT_ACTOR_KINDS) {
      for (const value of [...SHARED_CASES, ...ACCEPTED.map(([, v]) => v)]) {
        const envelope = attempt({
          action: "account.lookup",
          actor: { id: value, kind },
          metadata: minimal(CORE_SECURITY_AUDIT_ACTIONS["account.lookup"]).metadata,
        });
        const expected =
          kind === "account"
            ? accountRule(value)
            : typeof value === "string" && SHARED_RULE.test(value);
        expect(envelope !== "refused", `${kind} ${JSON.stringify(value)}`).toBe(expected);
        if (envelope !== "refused") {
          expect(envelope.actor).toEqual({ id: value, kind });
        }
      }
    }
  });

  it.each([
    ["actorSessionId", (value: unknown) => ({ actorSessionId: value })],
    ["permissionId", (value: unknown) => ({ permissionId: value })],
    ["idempotencyKey", (value: unknown) => ({ idempotencyKey: value })],
  ])("keeps the shared rule for %s, Account-only values included", (_field, set) => {
    for (const value of [...SHARED_CASES, ...ACCEPTED.map(([, v]) => v)]) {
      const envelope = attempt({
        action: "grant.create",
        actor: { id: PLAIN, kind: "account" },
        permissionId: "core.settings.view",
        subjectAccountId: PLAIN,
        targetId: "00000000-0000-4000-8000-000000000001",
        ...set(value),
      });
      expect(envelope !== "refused", JSON.stringify(value)).toBe(
        typeof value === "string" && SHARED_RULE.test(value),
      );
    }
  });

  it("keeps the shared rule for every metadata identifier of every action", () => {
    let fields = 0;
    for (const definition of DEFINITIONS) {
      for (const [key, field] of Object.entries(definition.metadata)) {
        if (field.kind !== "identifier") continue;
        fields += 1;
        for (const value of [...SHARED_CASES, "-imported o'brien $id", " a", ASTRAL]) {
          const base = minimal(definition);
          const envelope = attempt({
            ...base,
            metadata: { ...(base.metadata as Record<string, unknown>), [key]: value },
          });
          expect(
            envelope !== "refused",
            `${definition.action}.${key} ${JSON.stringify(value)}`,
          ).toBe(typeof value === "string" && SHARED_RULE.test(value));
        }
      }
    }
    expect(fields).toBeGreaterThan(40);
  });

  it("never lets a caller choose a target kind, or bring one of its own", () => {
    const base = minimal(CORE_SECURITY_AUDIT_ACTIONS["events.stream.retry"]);
    // A module's id outside the shared rule stays refused: its kind is the catalog's.
    expect(attempt({ ...base, targetId: "a b" })).toBe("refused");
    for (const extra of [
      { target: { id: "a b", kind: "account" } },
      { targetKind: "account", targetId: "a b" },
      { actor: { id: "a b", kind: "module", type: "account" } },
    ]) {
      expect(attempt({ ...base, ...extra }), JSON.stringify(extra)).toBe("refused");
    }
    // And an account target's id may be an Account's, whatever else the record names.
    const read = attempt(accountRecord("target", "a b"));
    expect(read).not.toBe("refused");
    expect((read as Record<string, unknown>).target).toEqual({ id: "a b", kind: "account" });
  });

  it("narrows the Account fields from the shared rule's 200 characters to the contract's 128 code points", () => {
    // Before #267 the shared rule held every field to at most 200 of its characters. No Account
    // identifier is longer than 128 code points, so 129 to 200 can name no Account.
    for (const field of FIELDS) {
      expect(attempt(accountRecord(field, "x".repeat(128))), field).not.toBe("refused");
      expect(attempt(accountRecord(field, "x".repeat(129))), field).toBe("refused");
      expect(attempt(accountRecord(field, "x".repeat(200))), field).toBe("refused");
    }
    expect(
      attempt({
        ...minimal(CORE_SECURITY_AUDIT_ACTIONS["events.stream.retry"]),
        targetId: "x".repeat(200),
      }),
    ).not.toBe("refused");
  });

  it("refuses with one fixed message that names nothing of the value", () => {
    for (const value of ["a\u0000secret-name", "x".repeat(129)]) {
      let captured: unknown;
      try {
        buildSecurityAuditEnvelope(accountRecord("subject", value));
      } catch (error) {
        captured = error;
      }
      expect(captured).toBeInstanceOf(SecurityAuditError);
      expect(String((captured as Error).message)).toBe(
        "The security audit record does not match its action's schema.",
      );
      expect(String((captured as Error).stack)).not.toMatch(/secret-name|xxxx/u);
    }
  });
});
