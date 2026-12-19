import { createHash, generateKeyPairSync } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * A compromise recovery's restore (ADR 0102 §15, compromise recovery; slice S12-5a), each of the
 * installer's own functions run with Docker, Compose and restic stubbed and the real openssl:
 * `--compromised-from T` made UTC, a takeover only; its own confirmation that the share is the storage
 * server's snapshot from before T; nothing on the share recorded at or after T; the keys repository
 * never read, the old key's line taken to name the suspect key; a new signing key in its place; the old
 * one recorded as suspect with every anchors copy as evidence; every session ended and every password
 * replaced; the storage attestations voided as a recovery's; and the restore verified, isolated, and
 * not taken over by this release. The real share, Core commands and Doctor are in
 * scripts/test-backup-share-host.sh, section 17.
 */

afterAll(removeScratch);

const RUN = "20261207T023005Z-3c3c3c3c";
const T = "2026-12-10T08:30:00Z";
const COPY_ONE = "a1".repeat(32);
const COPY_TWO = "b2".repeat(32);
const ANCHORS = "/var/lib/ekklesia/restore-anchors";

function signingKey(): { fingerprint: string; publicKey: string } {
  const { publicKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return {
    fingerprint: createHash("sha256").update(raw).digest("hex"),
    publicKey: raw.toString("base64"),
  };
}

/** The compromised host's key, which the line typed names. */
const SUSPECT = signingKey();

/** The new instance, `restored`, a compromise recovery of the run, the suspect key's line held. */
function target(line: { fingerprint: string; publicKey: string } = SUSPECT, publicHalf = true) {
  return [
    'instance=restored; project=ekklesia-restored; etc_directory="$WORK/new/etc/restored"',
    'state_directory="$WORK/new/state/restored"; restore_mode=takeover',
    `restore_chosen[run]=${RUN}; answers[RESTORE_COMPUTER]=church-server; restore_compromised_from=${T}`,
    `restore_line_fingerprint=${line.fingerprint}; restore_line_public=${publicHalf ? line.publicKey : '""'}`,
    'mkdir -p "$etc_directory/audit-key" "$state_directory/steps" "$state_directory/logs" "$state_directory/audit"',
    'chmod 700 "$etc_directory/audit-key"',
    // What chown would have given the image's user reads as the image's user's.
    'stat() { if [[ "$1 $2" == "-c %u %a" ]]; then command stat -c "1000 %a" "${@:3}"; else command stat "$@"; fi; }',
    "image_tag=ekklesia:restored",
  ].join("\n");
}

/** A create-audit-key.sh that makes a real Ed25519 key as the real one leaves it, and logs each call. */
async function keyMaker(installation: Installation): Promise<string> {
  const scripts = path.join(installation.work, "scripts");
  await mkdir(scripts, { recursive: true });
  await writeFile(
    path.join(scripts, "create-audit-key.sh"),
    [
      "#!/bin/sh",
      'echo "$*" >>"$WORK/create-audit-key-calls"',
      'openssl genpkey -algorithm ed25519 -out "$1/signing-key.pem" 2>/dev/null',
      'openssl pkey -in "$1/signing-key.pem" -pubout -out "$1/signing-key.pem.pub"',
      "echo ekklesia-audit-key-v1 new-line",
      "",
    ].join("\n"),
  );
  await chmod(path.join(scripts, "create-audit-key.sh"), 0o755);
  return `scripts_directory=${JSON.stringify(scripts)}`;
}

/** The anchors copies the restore read and kept, with their inventory. */
async function anchors(installation: Installation): Promise<void> {
  const directory = path.join(installation.work, "new/state/restored/restore-anchors");
  await mkdir(directory, { recursive: true });
  let inventory = "";
  for (const id of [COPY_ONE, COPY_TWO]) {
    const content = `{"copy":"${id}"}\n`;
    await writeFile(path.join(directory, `${id}.json`), content);
    inventory += `${id} sha256:${createHash("sha256").update(content).digest("hex")}\n`;
  }
  await writeFile(path.join(directory, "copies"), inventory);
}

describe("compromise recovery: --compromised-from", () => {
  it("is made UTC as a backup writes its times, a fraction of a second dropped", async () => {
    const installation = await Installation.create();
    for (const [given, made] of [
      ["2026-12-10T09:30+01:00", "2026-12-10T08:30:00Z"],
      ["2026-12-10T08:30:00.999Z", "2026-12-10T08:30:00Z"],
      ["2026-12-10T03:30:00-0500", "2026-12-10T08:30:00Z"],
      ["2026-12-10T08:30Z", "2026-12-10T08:30:00Z"],
    ]) {
      const result = await installation.run(
        [
          `restore_compromised_from=${JSON.stringify(given)}`,
          'restore_compromise_moment; echo "T=$restore_compromised_from"',
        ].join("\n"),
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain(`T=${made}`);
    }
  });

  it("refuses a time without its zone, anything that is not a time, and the future", async () => {
    const installation = await Installation.create();
    for (const given of ["2026-12-10", "2026-12-10T08:30", "yesterday", "2026-12-10T08:30Z junk"]) {
      const result = await installation.run(
        `restore_compromised_from=${JSON.stringify(given)}; restore_compromise_moment; echo TAKEN`,
      );
      expect(result.code, given).toBe(1);
      expect(result.output).toContain(
        "--compromised-from must be an ISO 8601 time with its zone: when the host, or a credential on it, is first suspected to be exposed",
      );
      expect(result.output).not.toContain("TAKEN");
    }
    const result = await installation.run(
      "restore_compromised_from=2999-01-01T00:00Z; restore_compromise_moment; echo TAKEN",
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("--compromised-from is in the future");
  });

  it("is a takeover's alone", async () => {
    const installation = await Installation.create();
    for (const mode of ["proof", "in-place"]) {
      const result = await installation.run(
        `main restore --mode ${mode} --compromised-from ${T} --answers /dev/null`,
      );
      expect(result.code, mode).toBe(64);
      expect(result.output).toContain("--compromised-from TIME");
    }
  });
});

describe("compromise recovery: confirmed, and nothing on the share at or after T", () => {
  it("asks the operator to confirm the share is the snapshot from before T and the old host is cut off", async () => {
    for (const [typed, code] of [
      ["restored", 0],
      ["yes", 1],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run(
        [
          `instance=restored; restore_compromised_from=${T}`,
          'exec {recovery_terminal}>"$recovery_terminal_path"',
          "restore_confirm_compromise && echo CONFIRMED",
        ].join("\n"),
        { typed: [typed] },
      );
      expect(result.code, typed).toBe(code);
      const terminal = (await installation.read("terminal")) ?? "";
      expect(terminal).toContain(
        `RESTORE_SHARE is the storage server's newest snapshot from before ${T}: the share rolled back`,
      );
      expect(terminal).toContain("every connection the old host holds to the share ended there");
      expect(terminal).toContain("its certificate for the name revoked");
      expect(terminal).toContain(
        "Type the instance's name, restored, to confirm the share is that snapshot and the old host is cut off:",
      );
      expect(result.output.includes("CONFIRMED")).toBe(code === 0);
      if (code !== 0) {
        expect(result.output).toContain(
          "the compromise recovery was not confirmed (the name typed is not restored); nothing was changed.",
        );
      }
    }
  });

  it("asks for R, R′ and the suspect key's line, never K, then the confirmation", async () => {
    const installation = await Installation.create();
    const R = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGH";
    const R_PRIME = "ZYXWVUTSRQPONMLKJIHGFEDCBA765432ZYXWVUTS";
    const result = await installation.run(
      [
        `instance=restored; restore_mode=takeover; restore_compromised_from=${T}`,
        'exec {recovery_terminal}>"$recovery_terminal_path"',
        "pinned_restic_image() { echo restic; }; pinned_node_image() { echo node; }",
        "restore_choose_run() { :; }; restore_read_anchors() { :; }; restore_cleanup() { :; }; restore_release() { :; }",
        'restore_now() { echo "NOW [${restore_k}] ${restore_line_fingerprint}"; }; restore_isolated() { echo ISOLATED; }',
        "restore_mounted",
      ].join("\n"),
      {
        typed: [
          R,
          R_PRIME,
          `ekklesia-audit-key-v1 ${SUSPECT.fingerprint} ${SUSPECT.publicKey}`,
          "restored",
        ],
      },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`NOW [] ${SUSPECT.fingerprint}`);
    expect(result.output).toContain("ISOLATED");
    const terminal = (await installation.read("terminal")) ?? "";
    expect(terminal).toContain("Type R, the data repository's recovery key");
    expect(terminal).toContain("Type R′, the anchors repository's recovery key");
    expect(terminal).not.toContain("Type K");
    expect(terminal).toContain(
      "Type or paste the line of the audit signing key the compromised host signed with, which is recorded as suspect and never restored",
    );
    expect(terminal.indexOf("compromised host signed with")).toBeLessThan(
      terminal.indexOf("to confirm the share is that snapshot"),
    );
  });

  it("stops when the share holds a run recorded at or after T, complete or not", async () => {
    const installation = await Installation.create();
    const before = "20261209T020000Z-11111111";
    const complete = (completed: string) =>
      `quiesced installation=${INSTALLATION} started=2026-12-09T02:00:00Z completed=${completed}`;
    const runs = (lines: string[]) =>
      [
        `restore_compromised_from=${T}`,
        ...lines,
        "restore_before_compromise && echo BEFORE-T",
      ].join("\n");
    let result = await installation.run(
      runs([
        `restore_found[${before}]=1; restore_complete[${before}]="${complete("2026-12-10T08:29:59Z")}"`,
        `restore_found[20261210T082000Z-22222222]=1; restore_incomplete[20261210T082000Z-22222222]="torn"`,
      ]),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("BEFORE-T");
    // Completed at T, though begun before it.
    result = await installation.run(
      runs([`restore_found[${before}]=1; restore_complete[${before}]="${complete(T)}"`]),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the share holds run ${before}, recorded at ${T}, at or after ${T} (--compromised-from). The storage server's snapshot from before then holds nothing written after it, so the share is not that snapshot, or the time is wrong. Check RESTORE_SHARE and --compromised-from; nothing was changed.`,
    );
    // Begun after it, never completed.
    result = await installation.run(
      runs([
        `restore_found[20261211T020000Z-33333333]=1; restore_incomplete[20261211T020000Z-33333333]="torn"`,
      ]),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the share holds run 20261211T020000Z-33333333, recorded at 2026-12-11T02:00:00Z, at or after",
    );
  });

  it("stops when the anchors repository holds a copy made at or after T", async () => {
    const installation = await Installation.create();
    const repository = path.join(
      installation.work,
      "state-root/.restore/restored/ekklesia-backups/church-server-anchors/ekklesia",
    );
    await mkdir(repository, { recursive: true });
    await writeFile(path.join(repository, "config"), "encrypted\n");
    const read = (copies: string) =>
      installation.run(
        [
          `instance=restored; answers[RESTORE_COMPUTER]=church-server; restore_compromised_from=${T}`,
          "restore_chosen[anchors-snapshot]=",
          'restore_restic() { echo "[]"; }',
          `restore_repository_identity() { echo ${"a7".repeat(32)}; }`,
          `restore_runs() { printf '${copies}'; }`,
          'restore_read_anchors && echo "COPIES ${restore_chosen[anchors-copies]}"',
        ].join("\n"),
      );
    let result = await read(
      `copy ${COPY_TWO} 2026-12-10T08:29:59Z\\ncopy ${COPY_ONE} 2026-12-09T02:05:00Z\\n`,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("COPIES 2");
    result = await read(`copy ${COPY_TWO} ${T}\\ncopy ${COPY_ONE} 2026-12-09T02:05:00Z\\n`);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the anchors repository holds copy ${COPY_TWO.slice(0, 8)}, made at ${T}, at or after ${T} (--compromised-from).`,
    );
  });
});

describe("compromise recovery: a new signing key, never the suspect one", () => {
  it("makes a new key as create-audit-key.sh leaves one, and records both fingerprints", async () => {
    const installation = await Installation.create();
    const maker = await keyMaker(installation);
    let result = await installation.run(
      [
        target(),
        maker,
        "act_restore_audit_key && verify_restore_audit_key && echo KEY-VERIFIED",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("KEY-VERIFIED");
    expect(result.output).toContain("ekklesia-audit-key-v1 new-line");
    expect(result.output).toContain(
      `the old one (${SUSPECT.fingerprint.slice(0, 16)}…) is never restored, and is recorded as suspect once the history is checked.`,
    );
    const record = (await installation.read("new/state/restored/restore-key")) ?? "";
    const fingerprint = /^fingerprint=([0-9a-f]{64})$/mu.exec(record)?.[1];
    expect(fingerprint).toBeDefined();
    expect(fingerprint).not.toBe(SUSPECT.fingerprint);
    expect(record).toContain(`\nsuspect=${SUSPECT.fingerprint}\n`);
    // The old key's public half, as Core reads a public key file, for its checkpoints' evidence.
    expect(await installation.read("new/state/restored/restore-suspect-key.pem.pub")).toBe(
      `-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA${SUSPECT.publicKey}\n-----END PUBLIC KEY-----\n`,
    );
    expect(await installation.read("create-audit-key-calls")).toBe(
      `${installation.work}/new/etc/restored/audit-key ekklesia:restored\n`,
    );
    // Run again: the key made is kept, never made twice.
    result = await installation.run(
      [
        target(),
        maker,
        "act_restore_audit_key && verify_restore_audit_key && echo KEY-VERIFIED",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect((await installation.read("create-audit-key-calls"))?.split("\n").length).toBe(2);
    expect(await installation.read("new/state/restored/restore-key")).toContain(
      `fingerprint=${fingerprint}\n`,
    );
    // Verified again only with the same suspect key's line typed.
    result = await installation.run(
      [target(signingKey()), maker, "verify_restore_audit_key || echo NOT-VERIFIED"].join("\n"),
    );
    expect(result.output).toContain("NOT-VERIFIED");
  });

  it("takes a line without a public half, and keeps no file for it", async () => {
    const installation = await Installation.create();
    const maker = await keyMaker(installation);
    const result = await installation.run(
      [
        target(SUSPECT, false),
        maker,
        "act_restore_audit_key && verify_restore_audit_key && echo KEY-VERIFIED",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("KEY-VERIFIED");
    expect(await installation.exists("new/state/restored/restore-suspect-key.pem.pub")).toBe(false);
  });

  it("writes the public half an interruption left out, and refuses a directory it did not fill", async () => {
    const installation = await Installation.create();
    const maker = await keyMaker(installation);
    let result = await installation.run(
      [target(), maker, "act_restore_audit_key && echo MADE"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    await writeFile(
      path.join(installation.work, "new/etc/restored/audit-key/signing-key.pem.pub"),
      "",
    );
    const { rm } = await import("node:fs/promises");
    await rm(path.join(installation.work, "new/etc/restored/audit-key/signing-key.pem.pub"));
    result = await installation.run(
      [
        target(),
        maker,
        "act_restore_audit_key && verify_restore_audit_key && echo KEY-VERIFIED",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("KEY-VERIFIED");
    await writeFile(path.join(installation.work, "new/etc/restored/audit-key/notes.txt"), "x\n");
    result = await installation.run([target(), maker, "act_restore_audit_key"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "audit-key holds files a compromise recovery did not put there, or could not be listed; nothing more was changed.",
    );
  });

  it("never takes the suspect key itself for the new one", async () => {
    const installation = await Installation.create();
    const directory = path.join(installation.work, "new/etc/restored/audit-key");
    await mkdir(directory, { recursive: true });
    // The suspect key put where the new one goes, as a copy from the old host would be.
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
    await writeFile(
      path.join(directory, "signing-key.pem"),
      privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    );
    const suspect = {
      fingerprint: createHash("sha256").update(raw).digest("hex"),
      publicKey: raw.toString("base64"),
    };
    const result = await installation.run(
      [target(suspect), await keyMaker(installation), "act_restore_audit_key"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `holds the suspect key itself (fingerprint ${suspect.fingerprint.slice(0, 16)}…), which a compromise recovery never restores`,
    );
    expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
  });
});

describe("compromise recovery: the old key recorded as suspect", () => {
  const COMPOSE = [
    'compose() { printf "%s\\n" "$*" >>"$WORK/compose-calls"; [[ ! -e "$WORK/compose-fails" ]] || { echo "Nothing was recorded."; return 1; }',
    `  printf '{"keys":[{"keyId":"%s"}]}\\n' "$restore_line_fingerprint" >"$state_directory/audit/suspect-keys.json"; echo "Recorded."; }`,
  ].join("\n");

  it("records it in the audit service from T, with every anchors copy and the line's public half as evidence", async () => {
    const installation = await Installation.create();
    await anchors(installation);
    await installation.run(
      [target(), await keyMaker(installation), "act_restore_audit_key"].join("\n"),
    );
    const result = await installation.run(
      [target(), COMPOSE, "act_suspect_key && verify_suspect_key && echo SUSPECT-VERIFIED"].join(
        "\n",
      ),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("SUSPECT-VERIFIED");
    expect(result.output).toContain(
      `Key ${SUSPECT.fingerprint.slice(0, 16)}… recorded as suspect from ${T}, with all 2 anchors copies as evidence, in the audit service.`,
    );
    const state = `${installation.work}/new/state/restored`;
    expect(await installation.read("compose-calls")).toBe(
      `run --rm --no-deps -T --volume ${state}/restore-anchors:${ANCHORS}:ro --volume ${state}/restore-suspect-key.pem.pub:/var/lib/ekklesia/restore-suspect-key.pem.pub:ro audit node core/dist/cli/audit-suspect-key.js --key ${SUSPECT.fingerprint} --from ${T} --operator ekklesia-install restore of run ${RUN} --evidence ${ANCHORS}/${COPY_ONE}.json --evidence ${ANCHORS}/${COPY_TWO}.json --public-key /var/lib/ekklesia/restore-suspect-key.pem.pub\n`,
    );
    expect(await installation.read("new/state/restored/restore-suspect")).toMatch(
      new RegExp(
        `^key=${SUSPECT.fingerprint}\\nfrom=${T}\\nevidence=sha256:[0-9a-f]{64}\\nat=\\S+\\n$`,
        "u",
      ),
    );
    expect(await installation.read("new/state/restored/logs/restore-suspect-key.log")).toBe(
      "Recorded.\n",
    );
  });

  it("is verified again only while the marker names the key and the evidence is unchanged", async () => {
    const installation = await Installation.create();
    await anchors(installation);
    let result = await installation.run(
      [target(SUSPECT, false), COMPOSE, "act_suspect_key"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(await installation.read("compose-calls")).not.toContain("--public-key");
    await writeFile(
      path.join(installation.work, "new/state/restored/audit/suspect-keys.json"),
      "{}\n",
    );
    result = await installation.run(
      [target(SUSPECT, false), "verify_suspect_key || echo NOT-VERIFIED"].join("\n"),
    );
    expect(result.output).toContain("NOT-VERIFIED");
    result = await installation.run(
      [target(SUSPECT, false), COMPOSE, "act_suspect_key"].join("\n"),
    );
    await writeFile(
      path.join(installation.work, "new/state/restored/restore-anchors", `${COPY_ONE}.json`),
      "{}\n",
    );
    result = await installation.run(
      [target(SUSPECT, false), "verify_suspect_key || echo NOT-VERIFIED"].join("\n"),
    );
    expect(result.output).toContain("NOT-VERIFIED");
  });

  it("stops, recording nothing, when the audit service refuses", async () => {
    const installation = await Installation.create();
    await anchors(installation);
    await writeFile(path.join(installation.work, "compose-fails"), "");
    const result = await installation.run([target(), COMPOSE, "act_suspect_key"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the compromised host's signing key could not be recorded as suspect (the report is in",
    );
    expect(await installation.exists("new/state/restored/restore-suspect")).toBe(false);
  });
});

describe("compromise recovery: every session ended, every password replaced", () => {
  const COMPOSE = [
    'compose() { printf "%s\\n" "$*" >>"$WORK/compose-calls"',
    '  if [[ -e "$WORK/fails-$8" ]]; then echo "Nothing was changed."; return 1; fi',
    '  echo "Done: $8."; }',
  ].join("\n");

  it("ends every session, then replaces every password, as the owner role, before anything starts", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      [target(), COMPOSE, "act_sessions && verify_sessions && echo SESSIONS-VERIFIED"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("SESSIONS-VERIFIED");
    expect(await installation.read("compose-calls")).toBe(
      [
        "run --rm --no-deps -T migrations node core/dist/cli/account-recovery.js --end-every-session --reason recovery",
        "run --rm --no-deps -T migrations node core/dist/cli/account-recovery.js --invalidate-passwords --reason recovery",
        "",
      ].join("\n"),
    );
    expect(result.output).toContain("    Done: --end-every-session.");
    expect(result.output).toContain("    Done: --invalidate-passwords.");
    expect(await installation.read("new/state/restored/restore-sessions")).toMatch(
      /^result=ended\nat=\S+\n$/u,
    );
  });

  it("stops at the first that fails, the next never run", async () => {
    const installation = await Installation.create();
    await writeFile(path.join(installation.work, "fails---end-every-session"), "");
    const result = await installation.run([target(), COMPOSE, "act_sessions"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain("end-every-session did not complete (the report is in");
    expect(await installation.read("compose-calls")).not.toContain("--invalidate-passwords");
    expect(await installation.exists("new/state/restored/restore-sessions")).toBe(false);
  });
});

/** The instance `restored`, its state directory, as a restore left it. */
const STATE = 'instance=restored; state_directory="$WORK/new/state/restored"';

/** A verified compromise recovery's record, as the restore wrote it (result and lines as given). */
async function compromised(
  installation: Installation,
  result = "verified",
  extra = "",
): Promise<void> {
  await mkdir(path.join(installation.work, "new/state/restored"), {
    recursive: true,
  });
  await writeFile(
    path.join(installation.work, "new/state/restored/restore"),
    `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\ncompromised-from=${T}\nresult=${result}\nat=2026-12-11T03:20:00Z\nchecked=verified\nanchors=2\nkey=${"c3".repeat(32)}\nsuspect=${SUSPECT.fingerprint}\n${extra}`,
  );
}

describe("compromise recovery: the restore's steps and record", () => {
  it("records the old key suspect and ends every session after the check, before anything starts", async () => {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "new/state/restored"), {
      recursive: true,
    });
    await writeFile(
      path.join(installation.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\ncompromised-from=${T}\nresult=in-progress\nat=2026-12-11T03:00:00Z\n`,
    );
    await writeFile(
      path.join(installation.work, "new/state/restored/restore-check"),
      "result=verified\nanchors=2\ngaps=0\nat=2026-12-11T03:10:00Z\n",
    );
    await writeFile(
      path.join(installation.work, "new/state/restored/restore-key"),
      `fingerprint=${"c3".repeat(32)}\nsuspect=${SUSPECT.fingerprint}\nat=2026-12-11T03:01:00Z\n`,
    );
    const STUBS = [
      'run_step() { echo "STEP $1"; }',
      "inspect_and_report_storage_encryption() { :; }; write_record() { :; }",
      "storage_encryption_rendered() { :; }; rendered_value() { echo not-confirmed; }",
      'storage_inspection_file() { printf "%s/inspection" "$WORK"; }; echo "format 2026-12-11T03:11:00Z" >"$WORK/inspection"',
    ].join("\n");
    const result = await installation.run([target(), STUBS, "restore_isolated"].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output.split("\n").filter((line) => line.startsWith("STEP "))).toEqual([
      "STEP restore-check",
      "STEP suspect-key",
      "STEP sessions",
      "STEP services",
      "STEP doctor",
    ]);
    expect(result.output).toContain(
      `Run ${RUN}, from before ${T}, is restored whole as instance restored, isolated: its audit history, checked against all 2 anchors copies: the anchors verify it through its head; every credential the installer generated made new, and a new installation CA, never the run's; a new signing key in place of the compromised host's, which is recorded as suspect from then; every session ended and every password replaced with one nobody knows; and Doctor reports READY.`,
    );
    // What it cannot replace, listed, with where each is changed (rotate's list).
    for (const held of [
      "Not changed here, because this host does not hold them alone: change each where it is kept, before the installation serves again.",
      "  - The mail relay's password: at the relay, then in Settings → Email, or EKKLESIA_SMTP_PASSWORD in ekklesia.env.",
      "  - Module secrets (EKKLESIA_MODULE_SECRET_*): with each module's own service.",
      "  - A tunnel's token, if the old host had one: rotate it in Cloudflare, and give the new one to the installation here.",
    ]) {
      expect(result.output).toContain(held);
    }
    expect(result.output).toContain(
      'It stays isolated until you take it over, at a terminal: ekklesia-install install --answers <file>, with the installation\'s own answers, BACKUP_SHARE and a NEW BACKUP_COMPUTER, has the owner set a new password before anything is published, and makes new backup repositories with new recovery keys (deploy/README.md, "Recovering from a compromise").',
    );
    expect(result.output).toContain(`Verified: run ${RUN}`);
    expect(await installation.read("new/state/restored/restore")).toMatch(
      new RegExp(
        `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\ncompromised-from=${T}\\nresult=verified\\nat=\\S+\\nchecked=verified\\nanchors=2\\nkey=${"c3".repeat(32)}\\nsuspect=${SUSPECT.fingerprint}\\n$`,
        "u",
      ),
    );
  });

  it("counts its own steps among the restore's", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      [
        target(),
        "restore_resuming=0; restore_stage_files() { :; }; restore_prepare() { :; }; take_hostnames_lock() { :; }",
        "composition_description() { echo a build; }; write_first_use() { :; }; claim_hostnames() { :; }",
        'run_step() { echo "STEP $1 of ${step_total}: $2"; }',
        "restore_now",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "STEP restore-audit-key of 21: a new audit signing key, in place of the compromised host's, which is never restored (create-audit-key.sh)",
    );
  });

  it("is continued only as a compromise recovery from the same T, and an ordinary takeover never becomes one", async () => {
    const cases: [string, string, string][] = [
      [`compromised-from=${T}\n`, "", `give --compromised-from ${T} again`],
      [`compromised-from=${T}\n`, "2026-12-09T00:00:00Z", `give --compromised-from ${T} again`],
      ["", T, "is being restored as an ordinary takeover, which a restore continues as it began"],
    ];
    for (const [recordedLine, given, words] of cases) {
      const installation = await Installation.create();
      await mkdir(path.join(installation.work, "new/state/restored"), {
        recursive: true,
      });
      await writeFile(
        path.join(installation.work, "new/state/restored/restore"),
        `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\n${recordedLine}result=in-progress\nat=2026-12-11T03:00:00Z\n`,
      );
      const result = await installation.run(
        [
          'instance=restored; etc_directory="$WORK/new/etc/restored"; state_directory="$WORK/new/state/restored"',
          `restore_mode=takeover; restore_compromised_from=${JSON.stringify(given)}`,
          "restore_resume_check && echo CONTINUED",
        ].join("\n"),
      );
      expect(result.code, words).toBe(1);
      expect(result.output).toContain(words);
    }
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "new/state/restored"), {
      recursive: true,
    });
    await writeFile(
      path.join(installation.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\ncompromised-from=${T}\nresult=in-progress\nat=2026-12-11T03:00:00Z\n`,
    );
    const result = await installation.run(
      [
        'instance=restored; etc_directory="$WORK/new/etc/restored"; state_directory="$WORK/new/state/restored"',
        `restore_mode=takeover; restore_compromised_from=${T}`,
        'restore_resume_check && echo "CONTINUED ${restore_run}"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`CONTINUED ${RUN}`);
  });

  it("is taken over by install alone, and status says what it is", async () => {
    const installation = await Installation.create();
    await compromised(installation);
    let result = await installation.run(
      [STATE, "refuse_restored_instance install && echo TAKEN"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("TAKEN");
    result = await installation.run(
      [STATE, "refuse_restored_instance configure && echo STARTED"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `instance restored is a takeover of run ${RUN}, verified and still isolated: ekklesia-install install --answers <file> takes it over`,
    );
    expect(result.output).not.toContain("STARTED");
    result = await installation.run([STATE, "restore_status"].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `takeover restore of run ${RUN}: a compromise recovery from before ${T}, verified 2026-12-11T03:20:00Z, checked verified against 2 anchors copies; new credentials and a new installation CA; a new signing key (fingerprint ${"c3".repeat(8)}…), the old one (${SUSPECT.fingerprint.slice(0, 16)}…) recorded as suspect; every session ended and every password replaced; isolated`,
    );
  });

  it("keeps T in every later record of the restore", async () => {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "new/state/restored"), {
      recursive: true,
    });
    await writeFile(
      path.join(installation.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\ncompromised-from=${T}\nresult=in-progress\nat=2026-12-11T03:00:00Z\n`,
    );
    const result = await installation.run(
      [
        'instance=restored; state_directory="$WORK/new/state/restored"; restore_mode=takeover',
        `restore_chosen[run]=${RUN}; restore_compromised_from=""`,
        "write_restore_record stopped reason=test",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(await installation.read("new/state/restored/restore")).toContain(
      `computer=church-server\ncompromised-from=${T}\nresult=stopped\n`,
    );
  });
});

describe("compromise recovery: taken over (S12-5b)", () => {
  it("makes new repositories under a new BACKUP_COMPUTER, never the run's, and adopts nothing", async () => {
    const installation = await Installation.create();
    await compromised(installation);
    const stubs = [
      STATE,
      "check_share_credentials() { :; }; resolve_backup_schedule() { :; }",
      'for program in systemd-escape; do printf "#!/bin/sh\\n" >"$WORK/bin/$program"; chmod 755 "$WORK/bin/$program"; done',
      'answers[BACKUP_SHARE_CREDENTIALS]="$WORK/share.credentials"',
      'backup_repositories_file() { printf "%s/repositories" "$WORK"; }',
    ].join("\n");
    const same = await installation.run(`${stubs}\nresolve_backup_answers`, {
      answers: {
        BACKUP_SHARE: "//nas.example.org/backups",
        BACKUP_COMPUTER: "church-server",
      },
    });
    expect(same.code).not.toBe(0);
    expect(same.output).toContain(
      `a compromise recovery's backups go to new repositories, never to the ones the compromised host could open and add to: BACKUP_COMPUTER must be a name other than church-server, run ${RUN}'s (ADR 0102 §15). Nothing was changed.`,
    );
    const unset = await installation.run(`${stubs}\nresolve_backup_answers`, {
      answers: { BACKUP_SHARE: "//nas.example.org/backups" },
    });
    expect(unset.code).not.toBe(0);
    expect(unset.output).toContain("BACKUP_COMPUTER");
    const other = await installation.run(
      [
        stubs,
        'resolve_backup_answers && echo "computer=${answers[BACKUP_COMPUTER]}"',
        '[[ -z "$(backup_takeover_run)" ]] && echo NO-TAKEOVER-RUN',
        "backup_adoption_due || echo NOTHING-ADOPTED",
      ].join("\n"),
      {
        answers: {
          BACKUP_SHARE: "//nas.example.org/backups",
          BACKUP_COMPUTER: "church-server-2",
        },
      },
    );
    expect(other.code, other.output).toBe(0);
    expect(other.output).toContain("computer=church-server-2");
    expect(other.output).toContain("NO-TAKEOVER-RUN");
    expect(other.output).toContain("NOTHING-ADOPTED");
    // An ordinary takeover's still continues in its run's.
    const ordinary = await Installation.create();
    await mkdir(path.join(ordinary.work, "new/state/restored"), {
      recursive: true,
    });
    await writeFile(
      path.join(ordinary.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\nresult=verified\n`,
    );
    const continued = await ordinary.run(
      `${stubs}\n[[ "$(backup_takeover_run)" == ${RUN} ]] && echo CONTINUES`,
    );
    expect(continued.output).toContain("CONTINUES");
  });

  /**
   * The owner step's setup: a Compose that logs each call and what it was given to read, and, as
   * reset-owner-password.js does (ADR 0117 §2), refuses before reading anything when the address is
   * not the one the platform owner signs in with now (`$WORK/owner-now`; owner@example.org unless
   * written).
   */
  const OWNER_STEP = [
    STATE,
    `printf '%s\\n' '${[
      "#!/bin/sh",
      'printf "%s\\n" "$*" >>"$WORK/docker-calls"',
      'if [ -e "/proc/self/fd/$LOCK_FD" ]; then echo LOCK-INHERITED >>"$WORK/docker-calls"; fi',
      'now="$(cat "$WORK/owner-now" 2>/dev/null || echo owner@example.org)"',
      'case " $* " in *" --email $now "*) ;; *) echo "No account signs in with this email address. No changes were made." >&2; exit 1 ;; esac',
      'cat >>"$WORK/docker-stdin"',
      'exit "${DOCKER_STATUS:-0}"',
    ]
      .join("\n")
      .replaceAll("'", "'\\''")}' >"$WORK/bin/docker"; chmod 755 "$WORK/bin/docker"`,
    "database_state() { echo completed; }",
    "compose_args=(--project-name ekklesia-restored)",
    // The instance's lock, held as a real run holds it: never inherited by the command.
    'exec {lock_fd}>>"$WORK/lock"; export LOCK_FD=$lock_fd',
    "answers[OWNER_EMAIL]=owner@example.org; answers[PASSWORD_BREACH_CHECK]=off",
  ].join("\n");
  const RESET = `compose --project-name ekklesia-restored run --rm --no-deps migrate node core/dist/cli/reset-owner-password.js --reason compromise --operator ekklesia-install takeover of run ${RUN}`;
  const resetFor = (email: string) => RESET.replace("--reason", `--email ${email} --reason`);
  const ASKED =
    "The address the platform owner signs in with now (Enter for owner@example.org, the one this installation was bootstrapped with): ";

  it("has the owner set a new password at the terminal, once, with the reason compromise", async () => {
    const installation = await Installation.create();
    await compromised(installation, "taking-over");
    // Not at a terminal: refused before anything, nothing recorded.
    const away = await installation.run(`${OWNER_STEP}\nverify_owner || act_owner`);
    expect(away.code).toBe(1);
    expect(away.output).toContain(
      "the owner's new password is set at a terminal, which reset-owner-password.js reads it from alone",
    );
    expect(await installation.exists("docker-calls")).toBe(false);
    // The command fails: nothing recorded, the step stays to do.
    const failed = await installation.run(
      `${OWNER_STEP}\nexport DOCKER_STATUS=1\nverify_owner || act_owner`,
      { typed: ["", "typed-at-the-terminal"] },
    );
    expect(failed.code).toBe(1);
    expect(failed.output).toContain("the owner's new password was not set (above).");
    expect(await installation.exists("new/state/restored/restore-owner")).toBe(false);
    // At a terminal: asked for the owner's address (Enter: the bootstrap's), then the real command,
    // whose standard input is the operator's.
    const set = await installation.run(
      `${OWNER_STEP}\nverify_owner && echo ALREADY || act_owner && verify_owner && echo OWNER-VERIFIED`,
      { typed: ["", "typed-at-the-terminal"] },
    );
    expect(set.code, set.output).toBe(0);
    expect(set.output).toContain("OWNER-VERIFIED");
    expect(set.output).not.toContain("ALREADY");
    expect(set.output).toContain(
      "A compromise recovery: the platform owner sets a new password here, at the terminal, before anything is published.",
    );
    expect(await installation.read("terminal")).toContain(ASKED);
    expect((await installation.lines("docker-calls")).at(-1)).toBe(resetFor("owner@example.org"));
    // Each run's command read what was typed after the address, the address itself never.
    expect(await installation.read("docker-stdin")).toBe(
      "typed-at-the-terminal\ntyped-at-the-terminal\n",
    );
    expect(await installation.read("docker-calls")).not.toContain("LOCK-INHERITED");
    expect(await installation.read("new/state/restored/restore-owner")).toMatch(
      /^owner=owner@example\.org\nat=\S+\n$/u,
    );
    // Once set, never asked again.
    const again = await installation.run(`${OWNER_STEP}\nverify_owner && echo NOTHING-ASKED`);
    expect(again.output).toContain("NOTHING-ASKED");
  });

  it("resets the owner by the address they sign in with now, which may have changed since the bootstrap", async () => {
    const installation = await Installation.create();
    await compromised(installation, "taking-over");
    // The owner changed their Account email in the Dashboard after the bootstrap. OWNER_EMAIL stays the
    // bootstrap's record: a different one is still refused, and the recorded one is kept.
    await mkdir(path.join(installation.work, "etc"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc/first-use"),
      "owner-email=owner@example.org\npassword-breach-check=off\n",
    );
    await writeFile(path.join(installation.work, "owner-now"), "pastor@example.org");
    const changed = await installation.run(
      'answers[OWNER_EMAIL]=pastor@example.org\nresolve_first_use && echo "TAKEN ${answers[OWNER_EMAIL]}"',
    );
    expect(changed.code).toBe(1);
    expect(changed.output).toContain(
      "OWNER_EMAIL differs from the address this installation's initial owner was bootstrapped with",
    );
    const kept = await installation.run('resolve_first_use && echo "KEPT ${answers[OWNER_EMAIL]}"');
    expect(kept.output).toContain("KEPT owner@example.org");
    // Enter, for the bootstrap's address: the command refuses it, before a password is asked for.
    const bootstrap = await installation.run(`${OWNER_STEP}\nverify_owner || act_owner`, {
      typed: ["", "typed-at-the-terminal"],
    });
    expect(bootstrap.code).toBe(1);
    expect(bootstrap.output).toContain("No account signs in with this email address.");
    expect(bootstrap.output).toContain(
      "the owner's new password was not set (above). Run the installer again at a terminal, with the address the owner signs in with now (RECOVERY_OWNER_EMAIL, or typed when asked); nothing is published until it is set.",
    );
    expect(await installation.exists("docker-stdin")).toBe(false);
    expect(await installation.exists("new/state/restored/restore-owner")).toBe(false);
    // Typed, as the owner signs in now: reset, and recorded under that address.
    const typed = await installation.run(
      `${OWNER_STEP}\nverify_owner || act_owner && verify_owner && echo OWNER-VERIFIED`,
      { typed: ["Pastor@Example.org", "typed-at-the-terminal"] },
    );
    expect(typed.code, typed.output).toBe(0);
    expect(typed.output).toContain("OWNER-VERIFIED");
    expect((await installation.lines("docker-calls")).at(-1)).toBe(resetFor("pastor@example.org"));
    expect(await installation.read("docker-stdin")).toBe("typed-at-the-terminal\n");
    expect(await installation.read("new/state/restored/restore-owner")).toMatch(
      /^owner=pastor@example\.org\nat=\S+\n$/u,
    );
    expect(await installation.read("etc/first-use")).toBe(
      "owner-email=owner@example.org\npassword-breach-check=off\n",
    );
  });

  it("takes the owner's address from RECOVERY_OWNER_EMAIL without asking, refuses one that is no address, and never keeps it", async () => {
    const installation = await Installation.create();
    await compromised(installation, "taking-over");
    await writeFile(path.join(installation.work, "owner-now"), "pastor@example.org");
    // Typed, not an address: refused before the command runs.
    const typo = await installation.run(`${OWNER_STEP}\nverify_owner || act_owner`, {
      typed: ["pastor at example.org", "typed-at-the-terminal"],
    });
    expect(typo.code).toBe(1);
    expect(typo.output).toContain(
      "RECOVERY_OWNER_EMAIL must be an email address, such as owner@example.org. Nothing was changed.",
    );
    expect(await installation.exists("docker-calls")).toBe(false);
    // Given in the answers file: not asked, the password still typed at the terminal.
    const given = await installation.run(
      `${OWNER_STEP}\nrm -f "$WORK/terminal"; answers[RECOVERY_OWNER_EMAIL]=pastor@example.org; given_answers[RECOVERY_OWNER_EMAIL]=1\nverify_owner || act_owner && verify_owner && echo OWNER-VERIFIED\nself_directory="$WORK"; mkdir -p "$etc_directory"; write_saved_answers`,
      { typed: ["typed-at-the-terminal"] },
    );
    expect(given.code, given.output).toBe(0);
    expect(given.output).toContain("OWNER-VERIFIED");
    expect(await installation.read("terminal")).not.toContain(ASKED);
    expect((await installation.lines("docker-calls")).at(-1)).toBe(resetFor("pastor@example.org"));
    expect(await installation.read("docker-stdin")).toBe("typed-at-the-terminal\n");
    // One run's answer: an upgrade never inherits it.
    expect(await installation.read("etc/answers")).toContain("INSTANCE=restored");
    expect(await installation.read("etc/answers")).not.toContain("RECOVERY_OWNER_EMAIL");
    const wrong = await installation.run(
      `${OWNER_STEP}\nanswers[RECOVERY_OWNER_EMAIL]=owner@example; rm -f "$WORK/new/state/restored/restore-owner"\nverify_owner || act_owner`,
      { typed: ["typed-at-the-terminal"] },
    );
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain("RECOVERY_OWNER_EMAIL must be an email address");
  });

  it("is refused before anything at no terminal, and an ordinary takeover's owner step asks nothing", async () => {
    const source = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const install = source.slice(source.indexOf("install_run() {"));
    // The refusal sits beside the adoption's, before anything is changed, isolation included.
    // Until it is taken over: an earlier run that set the owner's password leaves the records to make.
    const refusal = install.indexOf("if compromise_takeover_due && ! recovery_attended; then");
    expect(refusal).toBeGreaterThan(
      install.indexOf("if backup_adoption_due && ! recovery_attended; then"),
    );
    expect(refusal).toBeLessThan(install.indexOf("restore_leave_isolation"));
    const ordinary = await Installation.create();
    await mkdir(path.join(ordinary.work, "new/state/restored"), {
      recursive: true,
    });
    await writeFile(
      path.join(ordinary.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\nresult=taking-over\n`,
    );
    const result = await ordinary.run(
      [
        STATE,
        "database_state() { echo completed; }",
        "verify_owner && act_owner && echo NOTHING-ASKED",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("NOTHING-ASKED");
    expect(result.output).toContain(
      "The initial owner's bootstrap has already completed; nothing is asked for.",
    );
  });

  it("keeps the suspect key in the takeover's records, and status says what it left behind", async () => {
    const installation = await Installation.create();
    await compromised(installation);
    await mkdir(path.join(installation.work, "new/etc/restored"), {
      recursive: true,
    });
    const result = await installation.run(
      [
        STATE,
        'etc_directory="$WORK/new/etc/restored"; restore_mode=takeover',
        "compose_args=(--project-name ekklesia-restored); compose() { :; }",
        "restore_leave_isolation",
        'cp "$state_directory/restore" "$WORK/while-taking-over"',
        // Its owner's password and new backups, made and verified as their steps verify them.
        ': >"$state_directory/restore-owner"; answers[BACKUP_SHARE]=//nas.example.org/backups',
        "verify_backup_repositories() { :; }; verify_backup_recovery() { :; }",
        "restore_taken_over",
        'recorded_repository() { [[ "$1" != computer ]] || echo church-server-2; }',
        "restore_status",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    for (const file of ["while-taking-over", "new/state/restored/restore"]) {
      const record = (await installation.read(file)) ?? "";
      expect(record, file).toContain(`computer=church-server\ncompromised-from=${T}\n`);
      expect(record, file).toMatch(
        new RegExp(
          `checked=verified\\nanchors=2\\nkey=${"c3".repeat(32)}\\nsuspect=${SUSPECT.fingerprint}\\n$`,
          "u",
        ),
      );
    }
    expect(await installation.read("while-taking-over")).toContain("result=taking-over\n");
    expect(await installation.read("new/state/restored/restore")).toContain("result=taken-over\n");
    expect(result.output).toContain(
      `; the live installation; a compromise recovery from before ${T}: new credentials, CA and signing key (the old one, ${SUSPECT.fingerprint.slice(0, 16)}…, suspect), the owner's password set at the terminal, and new backup repositories under church-server-2; church-server's stay on the share, untouched, as readable by an attacker`,
    );
  });
});

describe("compromise recovery: never taken over without its new backups (S12-5b)", () => {
  const SHARE = "//nas.example.org/backups";
  const resolving = [
    STATE,
    "check_share_credentials() { :; }; resolve_backup_schedule() { :; }",
    'for program in systemd-escape; do printf "#!/bin/sh\\n" >"$WORK/bin/$program"; chmod 755 "$WORK/bin/$program"; done',
    'answers[BACKUP_SHARE_CREDENTIALS]="$WORK/share.credentials"',
    'backup_repositories_file() { printf "%s/repositories" "$WORK"; }',
    "resolve_backup_answers && echo RESOLVED",
  ].join("\n");

  it.each([
    ["omitted (later by default)", {}],
    ["later", { BACKUP_SHARE: "later" }],
  ])("refuses BACKUP_SHARE %s before anything, verified or being taken over", async (_, answers) => {
    for (const result of ["verified", "taking-over"]) {
      const installation = await Installation.create();
      await compromised(installation, result);
      const refused = await installation.run(resolving, { answers });
      expect(refused.code, result).not.toBe(0);
      expect(refused.output, result).toContain(
        `instance restored is a compromise recovery of run ${RUN}: its takeover makes new backup repositories and recovery keys before it leaves isolation (ADR 0102 §15), so BACKUP_SHARE must name the backup share, never later. Nothing was changed.`,
      );
      expect(refused.output, result).not.toContain("RESOLVED");
    }
  });

  it("keeps BACKUP_SHARE=later for an ordinary takeover, an install, and a compromise recovery taken over", async () => {
    const ordinary = await Installation.create();
    await mkdir(path.join(ordinary.work, "new/state/restored"), {
      recursive: true,
    });
    await writeFile(
      path.join(ordinary.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\nresult=verified\n`,
    );
    expect((await ordinary.run(resolving, { answers: {} })).output).toContain("RESOLVED");
    const plain = await Installation.create();
    expect((await plain.run(resolving, { answers: { BACKUP_SHARE: "later" } })).output).toContain(
      "RESOLVED",
    );
    const done = await Installation.create();
    await compromised(done, "taken-over");
    expect((await done.run(resolving, { answers: {} })).output).toContain("RESOLVED");
  });

  // What a compromise recovery's takeover run has made by the time it would publish or end: each
  // verified by its own step's check, stubbed here as present or missing.
  const made = (pieces: {
    owner?: boolean;
    repositories?: boolean;
    recovery?: boolean;
    pending?: boolean;
    share?: string;
  }) =>
    [
      STATE,
      // As restore_leave_isolation leaves them, earlier in the run.
      'restore_mode=takeover; restore_chosen[run]="$(recorded_restore run)"',
      pieces.owner === false ? "" : ': >"$state_directory/restore-owner"',
      `answers[BACKUP_SHARE]=${pieces.share ?? SHARE}`,
      `verify_backup_repositories() { ${pieces.repositories === false ? "return 1" : ":"}; }`,
      `verify_backup_recovery() { ${pieces.recovery === false ? "return 1" : ":"}; }`,
      `backup_recovery_pending=${pieces.pending ? 1 : 0}`,
    ].join("\n");
  const OWNER = "the owner's new password, set at the terminal";
  const REPOSITORIES = "new data and anchors repositories under a new BACKUP_COMPUTER";
  const RECOVERY =
    "new recovery keys R, R′ and K, their records, and the new signing key backed up";

  it.each([
    ["the owner's password is not set", { owner: false }, [OWNER]],
    ["the new repositories do not verify", { repositories: false }, [REPOSITORIES]],
    ["the recovery keys do not verify", { recovery: false }, [RECOVERY]],
    ["the recovery step was left pending", { pending: true }, [RECOVERY]],
    ["there is no backup share", { share: "later" }, [REPOSITORIES, RECOVERY]],
  ] as const)("publishes nothing and is not taken over when %s", async (_, pieces, missing) => {
    const installation = await Installation.create();
    await compromised(installation, "taking-over");
    for (const [command, sentence] of [
      [
        'refuse_compromise_unwhole "Nothing is published" && echo PUBLISHING',
        "Nothing is published",
      ],
      ["restore_taken_over && echo TAKEN-OVER", "It is not recorded as taken over"],
    ]) {
      const result = await installation.run(`${made(pieces)}\n${command}`);
      expect(result.code, command).toBe(1);
      expect(result.output, command).toContain(
        `instance restored is a compromise recovery of run ${RUN}, and its takeover has not made: ${missing.join("; ")}. ${sentence} until it has (ADR 0102 §15). Run the installer again at a terminal, with BACKUP_SHARE naming the backup share.`,
      );
      expect(result.output, command).not.toMatch(/PUBLISHING|TAKEN-OVER/u);
    }
    expect(await installation.read("new/state/restored/restore")).toContain("result=taking-over\n");
  });

  it("is taken over once all of them verify, and an ordinary takeover is held to none of them", async () => {
    const installation = await Installation.create();
    await compromised(installation, "taking-over");
    const result = await installation.run(
      `${made({})}\nrefuse_compromise_unwhole "Nothing is published" && restore_taken_over && echo TAKEN-OVER`,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("TAKEN-OVER");
    expect(await installation.read("new/state/restored/restore")).toContain("result=taken-over\n");
    const ordinary = await Installation.create();
    await mkdir(path.join(ordinary.work, "new/state/restored"), {
      recursive: true,
    });
    await writeFile(
      path.join(ordinary.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\nresult=taking-over\n`,
    );
    const taken = await ordinary.run(
      `${made({ owner: false, repositories: false, recovery: false, share: "later" })}\nrefuse_compromise_unwhole "Nothing is published" && restore_taken_over && echo TAKEN-OVER`,
    );
    expect(taken.code, taken.output).toBe(0);
    expect(await ordinary.read("new/state/restored/restore")).toContain("result=taken-over\n");
  });

  it("checks before the publish step and before the record says taken over", async () => {
    const source = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    expect(source).toContain(
      '    publish)\n      refuse_compromise_unwhole "Nothing is published"\n',
    );
    expect(source).toContain(
      '  [[ -f "$(restore_record_file)" && "$(recorded_restore result)" == taking-over ]] || return 0\n  refuse_compromise_unwhole "It is not recorded as taken over"\n  write_restore_record taken-over',
    );
  });
});

describe("compromise recovery: the plan", () => {
  it("says the keys repository is never read, and what the recovery would do", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      [
        `instance=restored; restore_mode=takeover; restore_compromised_from=${T}`,
        "answers[RESTORE_SHARE]=//nas.example.org/snapshot; answers[RESTORE_COMPUTER]=church-server",
        `restore_chosen=([run]=${RUN} [kind]=quiesced [started]=2026-12-07T02:30:05Z [completed]=2026-12-07T02:31:00Z [installation]=${INSTALLATION} [instance]=main [composition]=development [revision]=${"ab".repeat(20)} [database]=${"d1".repeat(32)} [entries]=12 [files]=${"f1".repeat(32)} [files-count]=3 [mail]=none [anchors-copies]=2 [anchors-newest-at]=2026-12-07T02:35:00Z [anchors-own]= [anchors-snapshot]=)`,
        "restore_show_plan",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "Keys         the keys repository is never read: the signing key it holds is the compromised host's.",
    );
    expect(result.output).toContain(
      `A compromise recovery would rebuild it here as instance restored, isolated, from before ${T}`,
    );
    expect(result.output).toContain(
      "It would make every credential the installer generated new, and a new installation CA (and site CA, where the run has one), never the run's;",
    );
    expect(result.output).toContain(
      `Without --plan, the compromise recovery asks you to confirm the share is the storage server's snapshot from before ${T}`,
    );
  });
});

// The run's own repository root, as the other restore tests reach backup-runs.mjs.
void repositoryRoot;
