import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  SECURITY_AUDIT_ANCHORS_FORMAT,
  securityAuditRawPublicKey,
  securityAuditSigningKeyId,
  signSecurityAuditCheckpoint,
} from "../src/audit/checkpoint-format.js";
import { main } from "../src/cli/audit-checkpoint-file.js";

/**
 * `audit-checkpoint-file`, the quiesced backup's check of the checkpoint file it copied (review of
 * #143): the copy counts only as Core's own reader, the one a restore's verification uses, takes it
 * whole. A damaged file whose newest checkpoint still reads is refused (tests/installer-backup-
 * quiesced.test.ts holds the installer to refusing the run for it). With the installation's own public
 * key (`--key`, the off-host anchors' check, slice S7), a file another key signed is refused too.
 */

const INSTALLATION_ID = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const HEX = (character: string) => character.repeat(64);
const LINK = HEX("7");
const AT = "2026-12-10T12:00:00.000000Z";

/** A checkpoint file as the audit worker writes it, unsigned (no signing key configured). */
const unsigned = (...checkpoints: Array<[number, string]>) =>
  `${JSON.stringify({
    checkpoints: checkpoints.map(([seq, linkHash]) => ({
      at: AT,
      keyId: null,
      linkHash,
      seq: String(seq),
      signature: null,
    })),
    format: SECURITY_AUDIT_ANCHORS_FORMAT,
    installationId: INSTALLATION_ID,
    signingKeys: [],
  })}\n`;
const CHECKPOINTS = unsigned([5, HEX("5")], [7, LINK]);

/** A file as the worker writes it with a signing key, its newest checkpoint signed. */
function signed(
  key: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync("ed25519"),
  seq = "7",
  installationId = INSTALLATION_ID,
): { content: string; signature: string } {
  const { privateKey, publicKey } = key;
  const raw = securityAuditRawPublicKey(publicKey);
  const keyId = securityAuditSigningKeyId(raw);
  const checkpoint = signSecurityAuditCheckpoint(
    installationId,
    { seq, linkHash: LINK, at: AT },
    { privateKey, keyId },
  );
  const content = `${JSON.stringify({
    checkpoints: [checkpoint],
    format: SECURITY_AUDIT_ANCHORS_FORMAT,
    installationId,
    signingKeys: [{ keyId, publicKey: raw.toString("base64") }],
  })}\n`;
  return { content, signature: checkpoint.signature ?? "" };
}

let directory = "";
beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "audit-checkpoint-file-"));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** The command's exit status and its one line, for a path, and a public key file when given. */
async function check(file: string, key?: string): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
  try {
    return { code: await main(key === undefined ? [file] : [file, "--key", key]), lines };
  } finally {
    log.mockRestore();
  }
}

let count = 0;
/** The command's exit status and its one line, for a file holding `content`. */
async function line(content: string, key?: string): Promise<{ code: number; lines: string[] }> {
  count += 1;
  const file = path.join(directory, `checkpoints-${count}.json`);
  await writeFile(file, content);
  return check(file, key);
}

describe("audit-checkpoint-file", () => {
  it("prints the newest checkpoint and the installation of a file Core's reader takes", async () => {
    expect(await line(CHECKPOINTS)).toEqual({
      code: 0,
      lines: [`ok ${INSTALLATION_ID} 7 ${LINK}`],
    });
    expect(await line(signed().content)).toEqual({
      code: 0,
      lines: [`ok ${INSTALLATION_ID} 7 ${LINK}`],
    });
    expect(await line(unsigned())).toEqual({ code: 0, lines: [`empty ${INSTALLATION_ID}`] });
  });

  it("refuses a damaged file whose newest checkpoint still reads, as a restore does", async () => {
    // Torn after the checkpoints: every field of the newest is still there, and would match.
    const torn = CHECKPOINTS.slice(0, CHECKPOINTS.indexOf(',"format"'));
    expect(torn).toContain(`"linkHash":"${LINK}","seq":"7"`);
    expect(await line(torn)).toEqual({ code: 1, lines: ["refused anchor-file-invalid"] });
    // A field the format does not have, and checkpoints out of order.
    const extra = CHECKPOINTS.replace('"signingKeys":[]', '"signingKeys":[],"note":"x"');
    expect(await line(extra)).toEqual({ code: 1, lines: ["refused anchor-file-invalid"] });
    const disordered = unsigned([7, LINK], [5, HEX("5")], [7, LINK]);
    expect(await line(disordered)).toEqual({ code: 1, lines: ["refused anchor-file-order"] });
  });

  it("refuses a newest checkpoint whose signature does not hold, or whose key the file lacks", async () => {
    const { content, signature } = signed();
    const flipped = signature.startsWith("A") ? `B${signature.slice(1)}` : `A${signature.slice(1)}`;
    expect(await line(content.replace(signature, flipped))).toEqual({
      code: 1,
      lines: ["refused signature-invalid"],
    });
    const keyless = JSON.parse(content) as { signingKeys: unknown[] };
    keyless.signingKeys = [];
    expect(await line(`${JSON.stringify(keyless)}\n`)).toEqual({
      code: 1,
      lines: ["refused signing-key-missing"],
    });
  });

  it("refuses what is not one regular file, and prints nothing of a file's content", async () => {
    await writeFile(path.join(directory, "target.json"), CHECKPOINTS);
    await symlink(path.join(directory, "target.json"), path.join(directory, "link.json"));
    expect(await check(path.join(directory, "link.json"))).toEqual({
      code: 1,
      lines: ["refused symbolic-link"],
    });
    expect(await check(path.join(directory, "none.json"))).toEqual({
      code: 1,
      lines: ["refused missing"],
    });
    expect(await check(directory)).toEqual({ code: 1, lines: ["refused not-a-file"] });
    expect(await line("not json, holding a secret\n")).toEqual({
      code: 1,
      lines: ["refused anchor-file-invalid"],
    });
  });

  it("with the installation's own public key, takes only a newest checkpoint that key signed (slice S7)", async () => {
    const own = generateKeyPairSync("ed25519");
    const key = path.join(directory, "signing-key.pem.pub");
    await writeFile(key, own.publicKey.export({ format: "pem", type: "spki" }));
    expect(await line(signed(own).content, key)).toEqual({
      code: 0,
      lines: [`ok ${INSTALLATION_ID} 7 ${LINK}`],
    });
    // Another installation's file, whole and validly signed by its own key, further along: no copy
    // of this installation's audit.
    const other = signed(
      generateKeyPairSync("ed25519"),
      "90",
      "1a2b3c4d-5e6f-4a0b-8c1d-2e3f4a5b6c7d",
    );
    expect(await line(other.content)).toEqual({
      code: 0,
      lines: [`ok 1a2b3c4d-5e6f-4a0b-8c1d-2e3f4a5b6c7d 90 ${LINK}`],
    });
    expect(await line(other.content, key)).toEqual({
      code: 1,
      lines: ["refused signing-key-other"],
    });
    // The signature covers the installation: this key's checkpoint under another installation's id.
    const renamed = signed(own).content.replace(
      `"installationId":"${INSTALLATION_ID}"`,
      '"installationId":"1a2b3c4d-5e6f-4a0b-8c1d-2e3f4a5b6c7d"',
    );
    expect(await line(renamed, key)).toEqual({ code: 1, lines: ["refused signature-invalid"] });
    expect(await line(CHECKPOINTS, key)).toEqual({ code: 1, lines: ["refused unsigned"] });
    // Nothing is signed in a file with no checkpoint yet.
    expect(await line(unsigned(), key)).toEqual({ code: 0, lines: [`empty ${INSTALLATION_ID}`] });
  });

  it("refuses every file when the public key given cannot be read as one", async () => {
    const own = generateKeyPairSync("ed25519");
    const content = signed(own).content;
    const pem = path.join(directory, "own.pem.pub");
    await writeFile(pem, own.publicKey.export({ format: "pem", type: "spki" }));
    await symlink(pem, path.join(directory, "linked.pem.pub"));
    await writeFile(path.join(directory, "not-a-key.pem.pub"), "not a key\n");
    for (const name of ["missing.pem.pub", "linked.pem.pub", "not-a-key.pem.pub"]) {
      expect(await line(content, path.join(directory, name))).toEqual({
        code: 1,
        lines: ["refused key-unreadable"],
      });
    }
  });

  it("takes exactly one file, and a key only after --key", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await main([])).toBe(64);
      expect(await main(["a", "b"])).toBe(64);
      expect(await main(["--help"])).toBe(64);
      expect(await main(["a", "--key"])).toBe(64);
      expect(await main(["a", "--key", "-k"])).toBe(64);
      expect(await main(["a", "--other", "k"])).toBe(64);
      expect(await main(["a", "--key", "k", "b"])).toBe(64);
    } finally {
      error.mockRestore();
    }
  });
});
