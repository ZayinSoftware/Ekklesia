import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encryptionKey } from "../src/encryption/cipher.js";
import type { DestructionRequest } from "../src/encryption/destruction.js";
import {
  destructionToken,
  openDestruction,
  sealDestruction,
} from "../src/encryption/destruction-seal.js";
import { coreEncryptionDomain, moduleEncryptionDomain } from "../src/encryption/domains.js";
import { openEnvelope, parseEnvelope, sealEnvelope } from "../src/encryption/envelope.js";
import { isEncryptionError } from "../src/encryption/errors.js";
import type { DestructionTarget } from "../src/encryption/ledger-store.js";

/** How a deletion's request waits for its keys to be destroyed (`destruction-seal.ts`). */

const key = { id: randomUUID(), key: encryptionKey(Buffer.alloc(32, 7)) };
const contact = moduleEncryptionDomain("people", "person.contact", "personal");
const id = "5f0f2a52-9f0f-4d7f-9a1c-0a4f8f0f7a10";
const request: DestructionRequest = {
  deletionId: "0b9f6f0e-3d34-4c56-8a51-9a1f2f0d3c11",
  domain: contact,
  target: { kind: "subject", subject: { id: "Ada-1", type: "person" } },
};
/** What a held request looks like for years, in every backup. Written out by hand: a change to it
 * would leave old requests unreadable. */
const place = { field: "target", owner: "core", recordId: id };
const written =
  '{"deletionId":"0b9f6f0e-3d34-4c56-8a51-9a1f2f0d3c11","domain":{"owner":"module:people","id":"person.contact","dataClass":"personal"},"target":{"kind":"subject","subject":{"id":"Ada-1","type":"person"}}}';

describe("a deletion's request while it waits", () => {
  it("is sealed for its own row, in a form that stays readable", () => {
    const sealed = sealDestruction(key, id, request);
    expect(sealed).toMatch(new RegExp(`^ekx1\\.${key.id}\\.`, "u"));
    expect(openEnvelope(key.key, parseEnvelope(sealed), place)).toBe(written);
    expect(openDestruction(key, id, sealEnvelope(key.key, key.id, place, written))).toEqual(
      request,
    );
    expect(sealDestruction(key, id, request)).not.toBe(sealed);
    let refused: unknown;
    try {
      openDestruction(key, randomUUID(), sealed);
    } catch (error) {
      refused = error;
    }
    expect(isEncryptionError(refused, "INTEGRITY_FAILURE")).toBe(true);
  });

  it("has one token for one thing, and another for everything else", () => {
    const record = (recordId: string): DestructionTarget => ({ kind: "record", recordId });
    const subject = (type: string, of: string): DestructionTarget => ({
      kind: "subject",
      subject: { id: of, type },
    });
    const tokens = [
      destructionToken(key, contact, subject("person", "Ada-1")),
      // Ids are compared exactly.
      destructionToken(key, contact, subject("person", "ada-1")),
      destructionToken(key, contact, subject("household", "Ada-1")),
      destructionToken(key, contact, record("Ada-1")),
      destructionToken(key, contact, { kind: "object", recordId: "Ada-1" }),
      destructionToken(
        key,
        moduleEncryptionDomain("people", "person.contact", "sensitive"),
        record("Ada-1"),
      ),
      destructionToken(
        key,
        moduleEncryptionDomain("groups", "person.contact", "personal"),
        record("Ada-1"),
      ),
      destructionToken(key, coreEncryptionDomain("person.contact", "personal"), record("Ada-1")),
      destructionToken({ ...key, id: randomUUID() }, contact, record("Ada-1")),
    ];
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(destructionToken(key, contact, subject("person", "Ada-1"))).toBe(tokens[0]);
    for (const token of tokens) expect(token).toMatch(/^ekt1\.[0-9a-f-]{36}\.[\w-]{43}$/u);
  });
});
