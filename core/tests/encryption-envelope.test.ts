import { createDecipheriv, randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { format, inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { boundData, encryptionKey, strictBase64url } from "../src/encryption/cipher.js";
import {
  coreEncryptionDomain,
  ENCRYPTED_DATA_CLASSES,
  encryptionDomainName,
  moduleEncryptionDomain,
} from "../src/encryption/domains.js";
import {
  type EnvelopePlace,
  isEnvelope,
  openEnvelope,
  parseEnvelope,
  sealEnvelope,
} from "../src/encryption/envelope.js";
import { EncryptionError } from "../src/encryption/errors.js";
import {
  createKeyCheck,
  keyCheckVerifies,
  type StoredKeyIdentity,
  unwrapKey,
  wrapKey,
  wrappingAad,
} from "../src/encryption/key-wrapping.js";
import {
  createEnvelopeRedactor,
  guardLogStream,
  redactEnvelopes,
} from "../src/encryption/log-redaction.js";
import { Protected } from "../src/encryption/protected.js";

const keyRef = "3f8e8f4e-6f0b-4b0e-9a55-0a4f6f1f2d11";
const place: EnvelopePlace = {
  field: "contact.phone",
  owner: "module:people",
  recordId: "person-1",
};
const key = encryptionKey(randomBytes(32));

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was thrown.");
}

const integrityFailure = expect.objectContaining({ code: "INTEGRITY_FAILURE" });

describe("the envelope (ADR 0081 §2)", () => {
  it.each([
    ["empty", ""],
    ["short", "555 0100"],
    ["Unicode", "Zoë Müller · 佐藤 · 👩‍👩‍👧 · \u0000\n"],
    ["large", "грейс ".repeat(200_000)],
  ])("opens what it sealed: %s", (_name, value) => {
    const envelope = sealEnvelope(key, keyRef, place, value);
    expect(envelope).toMatch(/^ekx1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/u);
    expect(isEnvelope(envelope)).toBe(true);
    if (value.length > 3) expect(envelope).not.toContain(value.slice(0, 6));
    expect(openEnvelope(key, parseEnvelope(envelope), place)).toBe(value);
  });

  it("is plain AES-256-GCM with a 96-bit nonce and a 128-bit tag, bound to its place", () => {
    const raw = randomBytes(32);
    const { nonce, sealed } = parseEnvelope(
      sealEnvelope(encryptionKey(raw), keyRef, place, "the same everywhere"),
    );
    expect(nonce).toHaveLength(12);
    const decipher = createDecipheriv("aes-256-gcm", raw, nonce);
    // Written out here on purpose: the format is stored for years, so a change to it must fail this.
    const aad = ["ekklesia:envelope:v1", place.owner, place.field, place.recordId, keyRef].flatMap(
      (part) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(Buffer.byteLength(part));
        return [length, Buffer.from(part)];
      },
    );
    decipher.setAAD(Buffer.concat(aad));
    decipher.setAuthTag(sealed.subarray(-16));
    expect(
      Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]).toString(),
    ).toBe("the same everywhere");
  });

  it("fails on any changed byte of the nonce, the ciphertext, or the tag", () => {
    const envelope = sealEnvelope(key, keyRef, place, "a protected value");
    const { nonce, sealed } = parseEnvelope(envelope);
    const rebuilt = (n: Buffer, s: Buffer) =>
      `ekx1.${keyRef}.${n.toString("base64url")}.${s.toString("base64url")}`;
    expect(rebuilt(nonce, sealed)).toBe(envelope);
    for (let index = 0; index < nonce.length; index += 1) {
      const changed = Buffer.from(nonce);
      changed[index] = (changed[index] as number) ^ 1;
      expect(
        thrownBy(() => openEnvelope(key, parseEnvelope(rebuilt(changed, sealed)), place)),
      ).toEqual(integrityFailure);
    }
    for (let index = 0; index < sealed.length; index += 1) {
      const changed = Buffer.from(sealed);
      changed[index] = (changed[index] as number) ^ 0x80;
      expect(
        thrownBy(() => openEnvelope(key, parseEnvelope(rebuilt(nonce, changed)), place)),
      ).toEqual(integrityFailure);
    }
    // A shorter tag, which AES-GCM itself would allow, is refused before it is tried.
    for (const length of [0, 4, 12, 15, sealed.length - 1]) {
      expect(
        thrownBy(() =>
          openEnvelope(key, parseEnvelope(rebuilt(nonce, sealed.subarray(0, length))), place),
        ),
      ).toEqual(integrityFailure);
    }
  });

  it("fails when moved to another record, field, owner, or key reference", () => {
    const envelope = sealEnvelope(key, keyRef, place, "a protected value");
    const parsed = parseEnvelope(envelope);
    for (const elsewhere of [
      { ...place, recordId: "person-2" },
      { ...place, field: "contact.email" },
      { ...place, owner: "core" },
      // The same characters, divided differently between the field and the record.
      { ...place, field: "contact.phonep", recordId: "erson-1" },
    ]) {
      expect(thrownBy(() => openEnvelope(key, parsed, elsewhere))).toEqual(integrityFailure);
    }
    const otherRef = keyRef.replace("3f8e", "3f8f");
    expect(
      thrownBy(() => openEnvelope(key, parseEnvelope(envelope.replace(keyRef, otherRef)), place)),
    ).toEqual(integrityFailure);
    expect(thrownBy(() => openEnvelope(encryptionKey(randomBytes(32)), parsed, place))).toEqual(
      integrityFailure,
    );
  });

  it("tells a value that is no envelope from a damaged one", () => {
    for (const value of ["", "555 0100", "ekx2.abc", "EKX1.abc"]) {
      expect(thrownBy(() => parseEnvelope(value))).toEqual(
        expect.objectContaining({ code: "ENCRYPTION_NOT_AN_ENVELOPE" }),
      );
    }
    const envelope = sealEnvelope(key, keyRef, place, "value");
    for (const damaged of [
      "ekx1.",
      `ekx1.${keyRef}`,
      `${envelope}.more`,
      `${envelope}=`,
      `${envelope} `,
      envelope.replace(keyRef, keyRef.toUpperCase()),
      envelope.slice(0, -30),
    ]) {
      expect(
        thrownBy(() => parseEnvelope(damaged)),
        damaged,
      ).toEqual(integrityFailure);
    }
  });

  it("never repeats a nonce across many encryptions of one value under one key", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 50_000; index += 1) {
      seen.add(sealEnvelope(key, keyRef, place, "same").split(".")[2] as string);
    }
    expect(seen.size).toBe(50_000);
  });

  it("says nothing about the value, the envelope, or the key in an error", () => {
    const envelope = sealEnvelope(key, keyRef, place, "a protected value");
    const error = thrownBy(() =>
      openEnvelope(key, parseEnvelope(envelope), { ...place, recordId: "person-2" }),
    );
    expect(error).toBeInstanceOf(EncryptionError);
    const printed = `${inspect(error, { depth: 9, showHidden: true })}${(error as Error).stack}`;
    for (const secret of ["protected value", envelope, keyRef, "person-1", "person-2", "node:"]) {
      expect(printed).not.toContain(secret);
    }
  });
});

describe("the parts an AAD is made of", () => {
  it("never encodes two different lists the same way", () => {
    expect(boundData("l", ["ab", "c"])).not.toEqual(boundData("l", ["a", "bc"]));
    expect(boundData("l", ["a"])).not.toEqual(boundData("l", ["a", ""]));
    expect(boundData("la", [])).not.toEqual(boundData("l", ["a"]));
  });

  it("reads one spelling of base64url only", () => {
    expect(strictBase64url("AAEC")).toEqual(Buffer.from([0, 1, 2]));
    for (const text of ["AAE", "AAEC=", "AA+C", "A A", "AAEC\n"]) {
      // "AAE" carries stray bits only when its last character does.
      const decoded = strictBase64url(text);
      if (decoded !== undefined) expect(decoded.toString("base64url")).toBe(text);
    }
    expect(strictBase64url("AAF")).toBeUndefined();
    expect(strictBase64url("AA+C")).toBeUndefined();
    expect(strictBase64url("AAEC=")).toBeUndefined();
  });
});

describe("wrapped keys (ADR 0081 §2)", () => {
  const identity: StoredKeyIdentity = {
    dataClass: "personal",
    domain: "person.contact",
    fieldId: undefined,
    id: "0d7a4c4c-7f8f-4a83-a45f-5f7e6b8a9c01",
    owner: "module:people",
    purpose: "record",
    recordId: "note-1",
    subjectId: "person-1",
    subjectType: "person",
    version: 1,
    wrappedBy: keyRef,
  };

  it("unwraps only for the very row it was wrapped for, and only with its own wrapping key", () => {
    const wrapping = encryptionKey(randomBytes(32));
    const bytes = randomBytes(32);
    const wrapped = wrapKey(wrapping, bytes, wrappingAad(identity));
    expect(wrapped).toMatch(/^ekw1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{64}$/u);
    expect(unwrapKey(wrapping, wrapped, wrappingAad(identity))).toEqual(bytes);
    for (const other of [
      { id: keyRef },
      { purpose: "domain" as const },
      { owner: "core" },
      { domain: "person.notes" },
      { dataClass: "sensitive" },
      { version: 2 },
      { wrappedBy: identity.id },
      // Another record's, another subject's, or a field's lookup key.
      { recordId: "note-2" },
      { recordId: undefined },
      { subjectId: "person-2" },
      { subjectType: "household" },
      { subjectId: undefined, subjectType: undefined },
      { fieldId: "note-1", recordId: undefined },
    ]) {
      expect(
        thrownBy(() => unwrapKey(wrapping, wrapped, wrappingAad({ ...identity, ...other }))),
        JSON.stringify(other),
      ).toEqual(integrityFailure);
    }
    expect(
      thrownBy(() => unwrapKey(encryptionKey(randomBytes(32)), wrapped, wrappingAad(identity))),
    ).toEqual(integrityFailure);
    for (const damaged of ["", "ekw1", `ekw2${wrapped.slice(4)}`, `${wrapped}.x`]) {
      expect(thrownBy(() => unwrapKey(wrapping, damaged, wrappingAad(identity)))).toEqual(
        integrityFailure,
      );
    }
  });

  it("checks a domain key without anyone's data, and cannot pass its check for another key", () => {
    const check = createKeyCheck(key, identity.id);
    expect(keyCheckVerifies(key, identity.id, check)).toBe(true);
    expect(keyCheckVerifies(key, keyRef, check)).toBe(false);
    expect(keyCheckVerifies(encryptionKey(randomBytes(32)), identity.id, check)).toBe(false);
    expect(keyCheckVerifies(key, identity.id, wrapKey(key, randomBytes(32), Buffer.alloc(0)))).toBe(
      false,
    );
  });
});

describe("Protected (ADR 0081 §5 and §12)", () => {
  const secret = "the note's text";

  it("gives its value only through reveal", () => {
    expect(new Protected(secret).reveal()).toBe(secret);
    expect(Object.keys(new Protected(secret))).toEqual([]);
  });

  it("prints [protected] through String, templates, JSON, console, errors, and inspection", () => {
    const value = new Protected(secret);
    const nested = { list: [value], value };
    const printed = [
      String(value),
      `${value}`,
      `${value as unknown as string}!`,
      value.toLocaleString(),
      JSON.stringify(value),
      JSON.stringify(nested),
      format("%s %j %o %O", value, value, value, value),
      format(nested),
      inspect(nested, { depth: 9, showHidden: true }),
      inspect(value, { customInspect: false, showHidden: true }),
      inspect(new Error(`failed for ${value}`, { cause: value })),
      String(new Error(String(value))),
      JSON.stringify(Object.entries({ ...value })),
    ];
    for (const text of printed) {
      expect(text).not.toContain(secret);
    }
    expect(printed.slice(0, 5)).toEqual([
      "[protected]",
      "[protected]",
      "[protected]!",
      "[protected]",
      '"[protected]"',
    ]);
    // A copy carries nothing.
    expect(JSON.stringify(structuredClone(value))).not.toContain(secret);
  });
});

describe("the log guard (ADR 0081 §12)", () => {
  function capture() {
    const written: string[] = [];
    const stream = {
      write: ((chunk: string | Uint8Array, ...rest: unknown[]) => {
        written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        const done = rest.find((entry) => typeof entry === "function") as (() => void) | undefined;
        done?.();
        return true;
      }) as NodeJS.WriteStream["write"],
    };
    return { stream, written };
  }

  it("replaces an envelope, whole or damaged, wherever it stands in a line", () => {
    const envelope = sealEnvelope(key, keyRef, place, "value");
    expect(redactEnvelopes(`before ${envelope} after`)).toBe("before [protected] after");
    expect(redactEnvelopes(`{"a":"${envelope}","b":"${envelope}"}`)).toBe(
      '{"a":"[protected]","b":"[protected]"}',
    );
    expect(redactEnvelopes(envelope.slice(0, 60))).toBe("[protected]");
    expect(redactEnvelopes("Ekklesia API listening on 127.0.0.1:3000")).toBe(
      "Ekklesia API listening on 127.0.0.1:3000",
    );
  });

  it("covers text and bytes written to a stream, keeps callbacks, and can be removed", () => {
    const envelope = sealEnvelope(key, keyRef, place, "value");
    const { stream, written } = capture();
    const original = stream.write;
    const remove = guardLogStream(stream);
    let called = 0;
    expect(stream.write(`text ${envelope}\n`, () => (called += 1))).toBe(true);
    stream.write(Buffer.from(`bytes ${envelope}\n`));
    stream.write("plain\n");
    expect(written).toEqual(["text [protected]\n", "bytes [protected]\n", "plain\n"]);
    expect(called).toBe(1);
    remove();
    expect(stream.write).toBe(original);
  });

  describe("when an envelope is written in pieces", () => {
    const envelope = sealEnvelope(key, keyRef, place, "Zoë's number");
    const [, id, nonce, sealed] = envelope.split(".") as [string, string, string, string];
    /** No part of the envelope that is not the same in every envelope. */
    const showsNothing = (output: string) => {
      expect(output).not.toContain("ekx1.");
      for (const part of [id, nonce, sealed]) {
        for (let at = 0; at + 6 <= part.length; at += 1) {
          expect(output).not.toContain(part.slice(at, at + 6));
        }
      }
    };

    it("replaces it once, wherever it is cut in two", () => {
      for (let cut = 1; cut < envelope.length; cut += 1) {
        for (const asBytes of [false, true]) {
          const { stream, written } = capture();
          guardLogStream(stream);
          for (const piece of [`zoë ${envelope.slice(0, cut)}`, `${envelope.slice(cut)} after\n`]) {
            stream.write(asBytes ? Buffer.from(piece) : piece);
          }
          const output = written.join("");
          showsNothing(output);
          // Only the prefix's own first characters can be out before it is known for one.
          const begun = cut < "ekx1.".length ? envelope.slice(0, cut) : "";
          expect(output, `cut at ${cut}`).toBe(`zoë ${begun}[protected] after\n`);
        }
      }
    });

    it("replaces it once when it comes a character, or a byte, at a time", () => {
      const line = `${envelope} é ${envelope}\n`;
      for (const pieces of [[...line], [...Buffer.from(line)].map((byte) => Buffer.of(byte))]) {
        const bytes: Buffer[] = [];
        const stream = {
          write: ((chunk: string | Uint8Array) => {
            bytes.push(Buffer.from(chunk as Uint8Array));
            return true;
          }) as NodeJS.WriteStream["write"],
        };
        guardLogStream(stream);
        for (const piece of pieces) stream.write(piece);
        const output = Buffer.concat(bytes).toString("utf8");
        showsNothing(output);
        expect(output).toBe("ekx1[protected] é ekx1[protected]\n");
      }
    });

    it("does the same for a lookup token and a wrapped key", () => {
      for (const kind of ["t", "w"]) {
        for (const cut of [2, 3, 4, 5, 20]) {
          const whole = `ek${kind}1.${id}.${sealed}`;
          const redact = createEnvelopeRedactor();
          const output = redact(`a ${whole.slice(0, cut)}`) + redact(`${whole.slice(cut)} b`);
          expect(output).toBe(`a ${cut < 5 ? whole.slice(0, cut) : ""}[protected] b`);
        }
      }
    });

    it("holds nothing back, so a stream that stops has written all but the envelope", () => {
      const { stream, written } = capture();
      guardLogStream(stream);
      stream.write("the last line e");
      expect(written.join("")).toBe("the last line e");
      stream.write("kx");
      expect(written.join("")).toBe("the last line ekx");
      stream.write("cel and exe.");
      expect(written.join("")).toBe("the last line ekxcel and exe.");
      // An empty write still reaches the stream, which answers its callback.
      let called = 0;
      stream.write(`${envelope}`);
      stream.write("", () => (called += 1));
      stream.write("AAAA", () => (called += 1));
      expect(called).toBe(2);
      expect(written.join("")).toBe("the last line ekxcel and exe.[protected]");
    });

    it("keeps nothing of a long one but where it stands", () => {
      const redact = createEnvelopeRedactor();
      expect(redact("ekx1.")).toBe("[protected]");
      for (let index = 0; index < 1_000; index += 1) expect(redact("A".repeat(1_000))).toBe("");
      expect(redact("A\nnext ekx")).toBe("\nnext ekx");
      expect(redact("1.BBBB end")).toBe("[protected] end");
    });

    it("covers what ends a stream, and text that stands for bytes", async () => {
      const written: Buffer[] = [];
      const stream = new Writable({
        write(chunk, _encoding, done) {
          written.push(chunk);
          done();
        },
      });
      guardLogStream(stream as unknown as Parameters<typeof guardLogStream>[0]);
      stream.write(Buffer.from(`${envelope}\n`).toString("hex"), "hex");
      stream.write(`one ${envelope.slice(0, 20)}`);
      await new Promise<void>((resolve) => stream.end(envelope.slice(20), "utf8", resolve));
      const output = Buffer.concat(written).toString("utf8");
      showsNothing(output);
      expect(output).toBe("[protected]\none [protected]");
    });

    it("covers a stream ended without a last text, and gives its functions back", async () => {
      const stream = new Writable({ write: (_chunk, _encoding, done) => done() });
      const { end, write } = stream;
      const remove = guardLogStream(stream as unknown as Parameters<typeof guardLogStream>[0]);
      expect(stream.end).not.toBe(end);
      remove();
      expect([stream.end, stream.write]).toEqual([end, write]);
      guardLogStream(stream as unknown as Parameters<typeof guardLogStream>[0]);
      await new Promise<void>((resolve) => stream.end(resolve));
      expect(stream.writableFinished).toBe(true);
    });
  });
});

describe("key domains (ADR 0081 §3)", () => {
  const invalid = expect.objectContaining({ code: "ENCRYPTION_INPUT_INVALID" });

  it("names an owner, an id, and one of the three encrypted classes", () => {
    const domain = moduleEncryptionDomain("people", "person.contact", "personal");
    expect(domain).toEqual({
      dataClass: "personal",
      id: "person.contact",
      owner: "module:people",
    });
    expect(encryptionDomainName(domain)).toBe("module:people:person.contact");
    expect(encryptionDomainName(coreEncryptionDomain("audit.justification", "sensitive"))).toBe(
      "core:audit.justification",
    );
    expect(ENCRYPTED_DATA_CLASSES).toEqual(["personal", "sensitive", "safeguarding"]);
    for (const dataClass of ["public", "operational", "end-to-end", ""]) {
      expect(thrownBy(() => coreEncryptionDomain("notes", dataClass as "personal"))).toEqual(
        invalid,
      );
    }
  });

  it("cannot be made to name Core's domains, or another module's, through a module's id", () => {
    for (const moduleId of ["core:audit", "people:notes", "../core", "", "People"]) {
      expect(
        thrownBy(() => moduleEncryptionDomain(moduleId, "notes", "sensitive")),
        moduleId,
      ).toEqual(invalid);
    }
    for (const id of ["", "Notes", "a..b", ".a", "a:b", "a b", "x".repeat(101)]) {
      expect(
        thrownBy(() => moduleEncryptionDomain("people", id, "sensitive")),
        id,
      ).toEqual(invalid);
    }
  });

  it("refuses a domain for Chat or other end-to-end keys, whoever owns it (ADR 0081 §11)", () => {
    for (const id of [
      "chat",
      "chat.keys",
      "chat-history",
      "mls",
      "keys.mls",
      "mls-epochs.secrets",
      "e2e",
      "e2ee.devices",
      "end-to-end",
      "end-to-end-keys",
    ]) {
      for (const dataClass of ENCRYPTED_DATA_CLASSES) {
        expect(
          thrownBy(() => coreEncryptionDomain(id, dataClass)),
          id,
        ).toEqual(invalid);
        expect(
          thrownBy(() => moduleEncryptionDomain("people", id, dataClass)),
          id,
        ).toEqual(invalid);
      }
    }
  });
});
