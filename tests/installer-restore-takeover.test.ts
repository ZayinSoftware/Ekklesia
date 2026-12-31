import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * A takeover restore (ADR 0102 §15; slice S8-4b1), each of the installer's own functions run with
 * Docker, Compose and restic stubbed and the real openssl: the old host's fencing confirmed before
 * anything is made; the installation's own host names; the keys repository's copy of the signing key
 * restored, once proved the line's, as create-audit-key.sh leaves a key; the audit worker keeping it in
 * isolation; the restore verified and left isolated; and an install run alone taking it over, leaving
 * isolation. Backups after a takeover are slice S8-4b2.
 */

afterAll(removeScratch);

const RUN = "20261207T023005Z-3c3c3c3c";
const K = "KKKKKLLLLLMMMMMNNNNNOOOOOPPPPPQQQQQRRRRR";
/** The keys repository's restic identifier, as its config holds it. */
const KEYS_ID = "e5".repeat(32);
/** The data and anchors repositories' identifiers, as step 0 reads them. */
const DATA_ID = "d6".repeat(32);
const ANCHORS_ID = "a7".repeat(32);
/** The repositories a restore read the run from, as its record names them. */
const IDENTITIES = `data-repository=${DATA_ID}\nanchors-repository=${ANCHORS_ID}\nkeys-repository=${KEYS_ID}\n`;
const COPY = "b2".repeat(32);

function signingKey(): { pem: string; pub: string; fingerprint: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return {
    pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    // The public half as Core's audit-signing-key.js create writes it beside the key.
    pub: publicKey.export({ format: "pem", type: "spki" }).toString(),
    fingerprint: createHash("sha256").update(raw).digest("hex"),
    publicKey: raw.toString("base64"),
  };
}

const LIVE = signingKey();
const OTHER = signingKey();

/** The new instance, `restored`, a takeover of the run, K and the line held; restic stubbed. */
function target(line: string = LIVE.fingerprint): string {
  return [
    'instance=restored; project=ekklesia-restored; etc_directory="$WORK/new/etc/restored"',
    'state_directory="$WORK/new/state/restored"; restore_mode=takeover',
    `restore_chosen[run]=${RUN}; restore_k=${K}; answers[RESTORE_COMPUTER]=church-server`,
    `restore_line_fingerprint=${line}; restore_line_public=""`,
    'mkdir -p "$etc_directory/audit-key" "$state_directory/steps" "$state_directory/logs"',
    'chmod 700 "$etc_directory/audit-key"',
    // What chown would have given the image's user reads as the image's user's.
    'stat() { if [[ "$1 $2" == "-c %u %a" ]]; then command stat -c "1000 %a" "${@:3}"; else command stat "$@"; fi; }',
    'restore_restic() { local key="$1" repository="$2"; shift 2; printf "%s %s\\n" "$repository" "$*" >>"$WORK/restic-calls";',
    `  [[ "$key" == "${K}" ]] || return 12`,
    // With $WORK/dump-fails, a dump writes the whole key, then fails, as a read error after it would.
    '  case "$1" in snapshots) cat "$WORK/keys-snapshots.json" ;;',
    // The keys repository's config: its identifier, KEYS_ID unless $WORK/keys-id names another.
    `  cat) printf '{\\n  "version": 2,\\n  "id": "%s",\\n  "chunker_polynomial": "3c657535c4d6f5"\\n}\\n' "$(cat "$WORK/keys-id" 2>/dev/null || echo ${KEYS_ID})" ;;`,
    '  dump) cat "$WORK/keys/$2.pem"; [[ ! -e "$WORK/dump-fails" ]] || return 1 ;; esac; }',
    // backup-runs.mjs itself, as restore_runs runs it in the pinned Node image: the keys listing read
    // whole, as tests/installer-restore-keys.test.ts checks.
    `restore_runs() { node ${JSON.stringify(path.join(repositoryRoot, "deploy/scripts/backup-runs.mjs"))} "$@"; }`,
  ].join("\n");
}

async function keysRepository(installation: Installation, pem: string): Promise<void> {
  const repository = path.join(
    installation.work,
    "state-root/.restore/restored/ekklesia-backups/church-server-keys/ekklesia",
  );
  await mkdir(repository, { recursive: true });
  await writeFile(path.join(repository, "config"), "encrypted\n");
  await mkdir(path.join(installation.work, "keys"), { recursive: true });
  await writeFile(path.join(installation.work, "keys", `${COPY}.pem`), pem);
  await writeFile(
    path.join(installation.work, "keys-snapshots.json"),
    `${JSON.stringify([
      {
        time: "2026-12-01T02:00:00.1+00:00",
        tree: "f0".repeat(32),
        paths: ["/signing-key.pem"],
        hostname: "church-server",
        tags: ["signing-key"],
        id: COPY,
        short_id: COPY.slice(0, 8),
      },
    ])}\n`,
  );
}

async function recorded(installation: Installation, lines: string): Promise<void> {
  await mkdir(path.join(installation.work, "new/state/restored/steps"), { recursive: true });
  await writeFile(
    path.join(installation.work, "new/state/restored/restore"),
    `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\ncomputer=church-server\n${lines}`,
  );
}

const VERIFIED = `result=verified\nat=2026-12-08T04:00:00Z\nchecked=expected-truncation\nanchors=7\nkey=${LIVE.fingerprint}\n`;

describe("takeover: the old host fenced first", () => {
  it("shows what fencing is and goes on only when the instance's name is typed", async () => {
    for (const [typed, code] of [
      ["restored", 0],
      ["yes", 1],
      ["", 1],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run(
        [
          "instance=restored",
          'exec {recovery_terminal}>"$recovery_terminal_path"',
          "restore_confirm_fenced && echo CONFIRMED",
        ].join("\n"),
        { typed: [typed] },
      );
      expect(result.code, typed).toBe(code);
      const terminal = (await installation.read("terminal")) ?? "";
      expect(terminal).toContain("the share account's password changed on the storage server");
      expect(terminal).toContain("every connection the old host holds to the share ended");
      expect(terminal).toContain(
        "Type the instance's name, restored, to confirm the old host is fenced:",
      );
      if (code === 0) {
        expect(result.output).toContain("CONFIRMED");
      } else {
        expect(result.output).toContain(
          "the old host's fencing was not confirmed (the name typed is not restored); nothing was changed.",
        );
      }
    }
  });
});

describe("takeover: the installation's own host names", () => {
  async function names(
    mode: string,
    hostname: string,
    storage: string,
  ): Promise<{ code: number | null; output: string }> {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "run/env"), { recursive: true });
    await writeFile(
      path.join(installation.work, "run/env/ekklesia.env"),
      "EKKLESIA_IDENTITY_BASE_URL=https://www.example.org\nS3_DELIVERY_ENDPOINT=https://files.example.org\n",
    );
    return installation.run(
      [
        `restore_mode=${mode}; restore_chosen[run]=${RUN}`,
        `answers[HOSTNAME]=${hostname}; answers[STORAGE_HOSTNAME]=${storage}`,
        'restore_host_names "$WORK/run" && echo NAMES-TAKEN',
      ].join("\n"),
    );
  }

  it("keeps the run's names in a takeover, and refuses others", async () => {
    let result = await names("takeover", "WWW.example.org", "files.example.org");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("NAMES-TAKEN");
    for (const [hostname, storage] of [
      ["proof.example.org", "files.example.org"],
      ["www.example.org", "storage.proof.example.org"],
    ]) {
      result = await names("takeover", hostname as string, storage as string);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        `a takeover keeps the installation's own host names: HOSTNAME and STORAGE_HOSTNAME must be run ${RUN}'s (www.example.org and files.example.org).`,
      );
    }
  });

  it("gives it others only when that is said, and then no others than new ones", async () => {
    const elsewhere = "takeover; restore_new_address=1";
    let result = await names(elsewhere, "app.example.net", "app-files.example.net");
    expect(result.code, result.output).toBe(0);
    result = await names(elsewhere, "WWW.example.org", "files.example.org");
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `HOSTNAME and STORAGE_HOSTNAME are run ${RUN}'s own (www.example.org and files.example.org), and --new-address restores it at others.`,
    );
    result = await names("takeover", "app.example.net", "app-files.example.net");
    expect(result.output).toContain("add --new-address. Nothing was changed.");
  });

  it("continues as it began, at the old names or at new ones", async () => {
    for (const [recorded, given, said] of [
      ["new-address=yes\\n", 0, "give --new-address again."],
      ["", 1, "leave --new-address out, or discard this instance first"],
      ["new-address=yes\\n", 1, "CONTINUES"],
      ["", 0, "CONTINUES"],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run(
        [
          "owned_directory() { :; }",
          `printf 'mode=takeover\\nrun=${RUN}\\nresult=in-progress\\n${recorded}' >"$(restore_record_file)"`,
          `restore_mode=takeover; restore_new_address=${given}`,
          "restore_resume_check && echo CONTINUES",
        ].join("\n"),
      );
      expect(result.output, `${recorded}${given}`).toContain(said);
      expect(result.code).toBe(said === "CONTINUES" ? 0 : 1);
    }
  });

  it("still refuses the live names for a proof", async () => {
    let result = await names("proof", "proof.example.org", "storage.proof.example.org");
    expect(result.code, result.output).toBe(0);
    result = await names("proof", "www.example.org", "storage.proof.example.org");
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "a proof restore never uses the live installation's host names",
    );
  });
});

describe("takeover: the signing key restored (§15 step 4)", () => {
  it("writes the keys repository's copy as create-audit-key.sh leaves a key, once proved the line's", async () => {
    const installation = await Installation.create();
    await keysRepository(installation, LIVE.pem);
    const result = await installation.run(
      [target(), "act_restore_audit_key && verify_restore_audit_key && echo RESTORED"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RESTORED");
    expect(result.output).toContain(
      `The keys repository's copy b2b2b2b2 is the key of the line kept off the server (fingerprint ${LIVE.fingerprint.slice(0, 16)}…): restored, for this installation's audit worker.`,
    );
    expect(await installation.read("new/etc/restored/audit-key/signing-key.pem")).toBe(LIVE.pem);
    expect(await installation.mode("new/etc/restored/audit-key/signing-key.pem")).toBe("600");
    expect(await installation.mode("new/etc/restored/audit-key")).toBe("700");
    // Its public half beside it, byte for byte as create-audit-key.sh writes it: the anchors tick binds
    // every copy to it.
    expect(await installation.read("new/etc/restored/audit-key/signing-key.pem.pub")).toBe(
      LIVE.pub,
    );
    expect(await installation.mode("new/etc/restored/audit-key/signing-key.pem.pub")).toBe("644");
    expect(await readdir(path.join(installation.work, "new/etc/restored/audit-key"))).toEqual([
      "signing-key.pem",
      "signing-key.pem.pub",
    ]);
    expect(await installation.read("new/state/restored/restore-key")).toMatch(
      new RegExp(
        `^fingerprint=${LIVE.fingerprint}\\nsnapshot=${COPY}\\nrepository=${KEYS_ID}\\nat=\\S+Z\\n$`,
        "u",
      ),
    );
    expect(result.output).not.toContain(LIVE.pem.split("\n")[1]);
    // Verified again only against the line typed in the same run: a continued takeover with another
    // line refuses the key it restored first.
    const again = await installation.run(
      [target(OTHER.fingerprint), "verify_restore_audit_key || echo UNVERIFIED"].join("\n"),
    );
    expect(again.output).toContain("UNVERIFIED");
    // Nor with a mistyped K: the recorded copy is read again with this run's K.
    const mistyped = await installation.run(
      [target(), "restore_k=MISTYPED", "verify_restore_audit_key || echo UNVERIFIED"].join("\n"),
    );
    expect(mistyped.output).toContain("UNVERIFIED");
    const same = await installation.run(
      [target(), "verify_restore_audit_key && echo VERIFIED"].join("\n"),
    );
    expect(same.output).toContain("VERIFIED");
    // Nor once its public half is another key's.
    await writeFile(
      path.join(installation.work, "new/etc/restored/audit-key/signing-key.pem.pub"),
      OTHER.pub,
    );
    const otherPublic = await installation.run(
      [target(), "verify_restore_audit_key || echo UNVERIFIED"].join("\n"),
    );
    expect(otherPublic.output).toContain("UNVERIFIED");
  });

  it("keeps no part of a copy that is not the line's key, nor of one that is no key", async () => {
    for (const [pem, refusal, fails] of [
      [
        LIVE.pem,
        "the keys repository's copy b2b2b2b2 could not be read whole with K; nothing more was restored.",
        true,
      ],
      [
        OTHER.pem,
        `the keys repository's audit signing key (copy b2b2b2b2) has fingerprint ${OTHER.fingerprint}, not ${LIVE.fingerprint}, the one in the line typed.`,
      ],
      [
        "not a key\n",
        "the keys repository's copy b2b2b2b2 could not be read as an Ed25519 signing key",
      ],
    ] as const) {
      const installation = await Installation.create();
      await keysRepository(installation, pem);
      if (fails) await writeFile(path.join(installation.work, "dump-fails"), "");
      const result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
      expect(result.code).toBe(1);
      expect(result.output).toContain(refusal);
      expect(await readdir(path.join(installation.work, "new/etc/restored/audit-key"))).toEqual([]);
      expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
    }
  });

  it("resumes wherever a run stopped: the source proved again, the key finished, owned and recorded", async () => {
    // Stopped with the copy staged, with it published, and with its public half published, not yet
    // owned or recorded.
    for (const point of ["staged", "published", "public"] as const) {
      const installation = await Installation.create();
      await keysRepository(installation, LIVE.pem);
      const directory = path.join(installation.work, "new/etc/restored/audit-key");
      let result = await installation.run(
        [
          target(),
          `export EKKLESIA_INSTALL_FAULT=restore-audit-key:${point}`,
          "act_restore_audit_key",
        ].join("\n"),
      );
      expect(result.code, point).not.toBe(0);
      expect(result.output).toContain(`fault injected at restore-audit-key:${point}`);
      expect(await readdir(directory)).toEqual(
        {
          staged: [".signing-key.pem.part"],
          published: ["signing-key.pem"],
          public: ["signing-key.pem", "signing-key.pem.pub"],
        }[point],
      );
      expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
      const before = (await installation.lines("restic-calls")).length;
      result = await installation.run(
        [target(), "act_restore_audit_key && verify_restore_audit_key && echo RESTORED"].join("\n"),
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("RESTORED");
      expect(await installation.read("new/etc/restored/audit-key/signing-key.pem")).toBe(LIVE.pem);
      expect(await installation.mode("new/etc/restored/audit-key/signing-key.pem")).toBe("600");
      expect(await installation.mode("new/etc/restored/audit-key")).toBe("700");
      expect(await installation.read("new/etc/restored/audit-key/signing-key.pem.pub")).toBe(
        LIVE.pub,
      );
      expect(await installation.mode("new/etc/restored/audit-key/signing-key.pem.pub")).toBe("644");
      expect(await readdir(directory)).toEqual(["signing-key.pem", "signing-key.pem.pub"]);
      expect(await installation.read("new/state/restored/restore-key")).toMatch(
        new RegExp(
          `^fingerprint=${LIVE.fingerprint}\\nsnapshot=${COPY}\\nrepository=${KEYS_ID}\\nat=\\S+Z\\n$`,
          "u",
        ),
      );
      // The source is listed and proved again whatever the earlier pass did; a staged copy is read
      // once more to be published, a published one is not.
      const resumed = (await installation.lines("restic-calls")).slice(before);
      expect(resumed.filter((call) => call.includes(" snapshots ")).length, point).toBeGreaterThan(
        0,
      );
      expect(
        resumed.filter((call) => call.includes(" dump ")),
        point,
      ).toHaveLength(point === "staged" ? 3 : 2);
    }
  });

  it("keeps no key there that is not exactly the copy just proved, and no file a takeover did not put there", async () => {
    for (const [held, kind] of [
      [OTHER.pem, "file"],
      ["not a key\n", "file"],
      [LIVE.pem, "link"],
    ] as const) {
      const installation = await Installation.create();
      await keysRepository(installation, LIVE.pem);
      const directory = path.join(installation.work, "new/etc/restored/audit-key");
      await mkdir(directory, { recursive: true });
      if (kind === "link") {
        await writeFile(path.join(installation.work, "elsewhere.pem"), held);
        await symlink(
          path.join(installation.work, "elsewhere.pem"),
          path.join(directory, "signing-key.pem"),
        );
      } else {
        await writeFile(path.join(directory, "signing-key.pem"), held);
      }
      const result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
      expect(result.code, kind).toBe(1);
      expect(result.output).toContain(
        "holds a signing key that is not the keys repository's copy of the line typed; nothing more was changed. Discard this instance and restore again.",
      );
      expect(await readdir(directory)).toEqual(["signing-key.pem"]);
      expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
    }

    for (const files of [
      ["notes"],
      [".signing-key.pem.part", "notes"],
      [".signing-key.pem.pub.part", "notes"],
      ["x.signing-key.pem.part"],
      // Whatever an entry's name, even line breaks alone, which a captured `ls` listing loses.
      ["\n"],
      ["\n\n", "signing-key.pem.pub"],
      ["signing-key.pem\n"],
      ["\n.signing-key.pem.part"],
    ]) {
      const installation = await Installation.create();
      await keysRepository(installation, LIVE.pem);
      const directory = path.join(installation.work, "new/etc/restored/audit-key");
      await mkdir(directory, { recursive: true });
      for (const file of files) await writeFile(path.join(directory, file), "x\n");
      const result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
      expect(result.code, files.join()).toBe(1);
      expect(result.output).toContain("holds files a takeover did not put there");
      expect(await installation.exists("restic-calls")).toBe(false);
    }
  });

  it("keeps a public half there only while it is exactly the proved copy's, and never one alone", async () => {
    for (const [files, refusal] of [
      [
        { "signing-key.pem": LIVE.pem, "signing-key.pem.pub": OTHER.pub },
        "holds a public key that is not the keys repository's copy's; nothing more was changed. Discard this instance and restore again.",
      ],
      [
        { "signing-key.pem.pub": LIVE.pub },
        "holds a public key without its signing key, which a takeover never leaves; nothing more was changed.",
      ],
    ] as const) {
      const installation = await Installation.create();
      await keysRepository(installation, LIVE.pem);
      const directory = path.join(installation.work, "new/etc/restored/audit-key");
      await mkdir(directory, { recursive: true });
      for (const [file, content] of Object.entries(files)) {
        await writeFile(path.join(directory, file), content);
      }
      const result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
      expect(result.code).toBe(1);
      expect(result.output).toContain(refusal);
      expect((await readdir(directory)).sort()).toEqual(Object.keys(files).sort());
      expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
    }

    // A staging file of the public half an interrupted run left: removed, and the half written whole.
    const installation = await Installation.create();
    await keysRepository(installation, LIVE.pem);
    const directory = path.join(installation.work, "new/etc/restored/audit-key");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "signing-key.pem"), LIVE.pem);
    await writeFile(path.join(directory, ".signing-key.pem.pub.part"), "-----BEGIN PUB");
    const result = await installation.run(
      [target(), "act_restore_audit_key && verify_restore_audit_key && echo RESTORED"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RESTORED");
    expect(await readdir(directory)).toEqual(["signing-key.pem", "signing-key.pem.pub"]);
    expect(await installation.read("new/etc/restored/audit-key/signing-key.pem.pub")).toBe(
      LIVE.pub,
    );
  });

  it("never publishes a copy that, read again to be written, is not the key just proved", async () => {
    const installation = await Installation.create();
    await keysRepository(installation, LIVE.pem);
    await writeFile(path.join(installation.work, "other.pem"), OTHER.pem);
    const result = await installation.run(
      [
        target(),
        // The copy changes under the restore once it is proved.
        'eval "$(declare -f restore_restic | sed "1s/restore_restic/keys_restic/")"',
        `restore_restic() { local status=0; keys_restic "$@" || status=$?; [[ "$3" != dump ]] || cp "$WORK/other.pem" "$WORK/keys/${COPY}.pem"; return "$status"; }`,
        "act_restore_audit_key",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the keys repository's copy b2b2b2b2, read again, is not the key just proved; nothing more was restored.",
    );
    expect(await readdir(path.join(installation.work, "new/etc/restored/audit-key"))).toEqual([]);
    expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
  });

  it("runs the audit worker with its key in isolation: only a proof's overlay takes it away", async () => {
    const installation = await Installation.create();
    const result = await installation.run([target(), "isolation_content"].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output).not.toContain("EKKLESIA_AUDIT_SIGNING_KEY_FILE");
    expect(result.output).toContain("networks:\n  egress:\n    internal: true\n");
  });
});

describe("takeover: verified isolated, then taken over by an install run", () => {
  it("records a verified takeover, isolated until an install run takes it over", async () => {
    const installation = await Installation.create();
    // Step 0 named the data and anchors repositories as the restore began; its audit-key step, the keys.
    await recorded(
      installation,
      `data-repository=${DATA_ID}\nanchors-repository=${ANCHORS_ID}\nresult=in-progress\nat=2026-12-08T03:00:00Z\n`,
    );
    await writeFile(
      path.join(installation.work, "new/state/restored/restore-check"),
      "result=expected-truncation\nanchors=7\ngaps=2\nat=2026-12-08T03:10:00Z\n",
    );
    await writeFile(
      path.join(installation.work, "new/state/restored/restore-key"),
      `fingerprint=${LIVE.fingerprint}\nsnapshot=${COPY}\nat=2026-12-08T03:01:00Z\n`,
    );
    const STUBS = [
      'run_step() { echo "STEP $1"; }',
      "inspect_and_report_storage_encryption() { :; }; write_record() { :; }",
      "storage_encryption_rendered() { :; }; rendered_value() { echo not-confirmed; }",
      'storage_inspection_file() { printf "%s/inspection" "$WORK"; }; echo "format 2026-12-08T03:11:00Z" >"$WORK/inspection"',
    ].join("\n");
    const result = await installation.run(
      [target(), STUBS, `restore_identities[keys]=${KEYS_ID}`, "restore_isolated"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "It stays isolated until you take it over: ekklesia-install install --answers <file>",
    );
    expect(result.output).toContain(`Verified: run ${RUN}`);
    expect(result.output).not.toContain("Proved:");
    expect(await installation.read("new/state/restored/restore")).toMatch(
      new RegExp(
        `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\n${IDENTITIES}result=verified\\nat=\\S+\\nchecked=expected-truncation\\nanchors=7\\nkey=${LIVE.fingerprint}\\n$`,
        "u",
      ),
    );
  });

  it("continues only from the repositories it began with", async () => {
    const installation = await Installation.create();
    await recorded(
      installation,
      `data-repository=${DATA_ID}\nanchors-repository=${ANCHORS_ID}\nresult=in-progress\nat=2026-12-08T03:00:00Z\n`,
    );
    const resume = (data: string, anchors: string) =>
      installation.run(
        [
          target(),
          `install_id=${INSTALLATION}; restore_resuming=1; restore_chosen[installation]=${INSTALLATION}`,
          // What step 0 of this run read; anything past the check stops here.
          `restore_identities=([data]=${data} [anchors]=${anchors})`,
          "restore_stage_files() { echo STAGING; exit 0; }",
          "restore_now",
        ].join("\n"),
      );
    let result = await resume(DATA_ID, ANCHORS_ID);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("STAGING");
    for (const [data, anchors, repository] of [
      ["f8".repeat(32), ANCHORS_ID, "data"],
      [DATA_ID, "none", "anchors"],
    ] as const) {
      result = await resume(data, anchors);
      expect(result.code, repository).toBe(1);
      expect(result.output, repository).toContain(
        `the share's ${repository} repository is not the one this restore of run ${RUN} began reading: its identifier differs from the one its record names. A restore continues only from the repositories it began with; check RESTORE_SHARE. Nothing was changed.`,
      );
      expect(result.output, repository).not.toContain("STAGING");
    }
  });

  it("names the repositories it read in its record, and keeps them through every later result", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      [
        target(),
        `install_id=${INSTALLATION}`,
        `restore_identities=([data]=${DATA_ID} [anchors]=${ANCHORS_ID})`,
        "write_restore_record in-progress",
        'cp "$state_directory/restore" "$WORK/in-progress"',
        // A later run: what this run's audit-key step read, and nothing read again of the others.
        `restore_identities=([keys]=${KEYS_ID})`,
        'write_restore_record verified "key=x"',
        'cp "$state_directory/restore" "$WORK/verified"',
        // The install run taking it over reads none of them.
        "restore_identities=()",
        'write_restore_record taken-over "key=x"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(await installation.read("in-progress")).toMatch(
      new RegExp(
        `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\ndata-repository=${DATA_ID}\\nanchors-repository=${ANCHORS_ID}\\nresult=in-progress\\nat=\\S+\\n$`,
        "u",
      ),
    );
    for (const [file, outcome] of [
      ["verified", "verified"],
      ["new/state/restored/restore", "taken-over"],
    ] as const) {
      expect(await installation.read(file)).toMatch(
        new RegExp(
          `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\n${IDENTITIES}result=${outcome}\\nat=\\S+\\nkey=x\\n$`,
          "u",
        ),
      );
    }
  });

  it("is taken over by install alone; configure waits, and a taken-over instance is any installation", async () => {
    const installation = await Installation.create();
    await recorded(installation, VERIFIED);
    let result = await installation.run(
      [
        target(),
        `install_id=${INSTALLATION}`,
        "refuse_restored_instance install && echo INSTALL-TAKES-IT",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("INSTALL-TAKES-IT");
    result = await installation.run(
      [target(), `install_id=${INSTALLATION}`, "refuse_restored_instance"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `instance restored is a takeover of run ${RUN}, verified and still isolated: ekklesia-install install --answers <file> takes it over, leaving isolation.`,
    );
    result = await installation.run([target(), "restore_status"].join("\n"));
    expect(result.output).toContain(
      `Restore:       takeover restore of run ${RUN}: verified 2026-12-08T04:00:00Z, checked expected-truncation against 7 anchors copies, the signing key restored (fingerprint ${LIVE.fingerprint.slice(0, 16)}…); isolated until an install run takes it over`,
    );

    await recorded(
      installation,
      `result=taken-over\nat=2026-12-08T05:00:00Z\nchecked=expected-truncation\nanchors=7\nkey=${LIVE.fingerprint}\n`,
    );
    for (const command of ["refuse_restored_instance install", "refuse_restored_instance"]) {
      result = await installation.run(
        [target(), `install_id=${INSTALLATION}`, `${command} && echo ANY-INSTALLATION`].join("\n"),
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("ANY-INSTALLATION");
    }
    result = await installation.run([target(), "restore_status"].join("\n"));
    expect(result.output).toContain(
      `Restore:       takeover restore of run ${RUN}: taken over 2026-12-08T05:00:00Z, checked expected-truncation against 7 anchors copies; the live installation`,
    );
    result = await installation.run(
      [
        target(),
        `installation_id() { printf '%s' ${INSTALLATION}; }; list_project_resources() { :; }`,
        'restore_run=""',
        "restore_target_check",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `instance restored was already restored from run ${RUN}; it is never restored again.`,
    );
  });

  it("leaves isolation: stops everything isolated, removes the overlay from every later command, and records the takeover", async () => {
    const installation = await Installation.create();
    await recorded(installation, IDENTITIES + VERIFIED);
    await mkdir(path.join(installation.work, "new/etc/restored"), { recursive: true });
    await writeFile(
      path.join(installation.work, "new/etc/restored/isolation.yaml"),
      "networks: {}\n",
    );
    const result = await installation.run(
      [
        target(),
        ': >"$WORK/compose.yaml"',
        'compose_args=(--project-name ekklesia-restored --file "$WORK/compose.yaml"); add_isolation_overlay',
        // An overlay this run adds, not yet written: not in the stop, kept for every later command.
        'compose_args+=(--file "$WORK/backup.yaml")',
        'compose() { echo "COMPOSE $* [${compose_args[*]##*/}]" >>"$WORK/compose-calls"; }',
        "restore_leave_isolation",
        'echo "ARGS ${compose_args[*]}"',
        'cp "$state_directory/restore" "$WORK/while-taking-over"',
        "restore_taken_over",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `Taking over: instance restored, restored from run ${RUN} and verified isolated, leaves isolation and becomes the live installation.`,
    );
    expect(await installation.lines("compose-calls")).toEqual([
      "COMPOSE down --remove-orphans [--project-name ekklesia-restored --file compose.yaml --file isolation.yaml]",
    ]);
    expect(result.output).toContain(
      `ARGS --project-name ekklesia-restored --file ${installation.work}/compose.yaml --file ${installation.work}/backup.yaml`,
    );
    expect(await installation.exists("new/etc/restored/isolation.yaml")).toBe(false);
    // Being taken over until the install run has run every step; only then taken over.
    expect(await installation.read("while-taking-over")).toMatch(
      new RegExp(
        `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\n${IDENTITIES}result=taking-over\\nat=\\S+\\nchecked=expected-truncation\\nanchors=7\\nkey=${LIVE.fingerprint}\\n$`,
        "u",
      ),
    );
    expect(await installation.read("new/state/restored/restore")).toMatch(
      new RegExp(
        `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\n${IDENTITIES}result=taken-over\\nat=\\S+\\nchecked=expected-truncation\\nanchors=7\\nkey=${LIVE.fingerprint}\\n$`,
        "u",
      ),
    );
  });

  it("leaves isolation where install runs it: after every refusal, before any step", async () => {
    const source = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    // command_install, then install_run (its checks and steps) and install_finish, in that order.
    const install = source.slice(
      source.indexOf("command_install() {"),
      source.indexOf("\n}\n", source.indexOf("install_finish() {")),
    );
    expect(install).toMatch(
      /\n {2}install_run\n {2}docker_work_done "\$\(docker_work_file\)"\n {2}install_finish\n\}\n/u,
    );
    const leaving = install.indexOf("restore_leave_isolation");
    expect(install.indexOf("refuse_restored_instance install")).toBeGreaterThan(0);
    expect(leaving).toBeGreaterThan(install.indexOf("refuse_interrupted_configure"));
    expect(leaving).toBeGreaterThan(install.indexOf("tunnel_preflight"));
    expect(leaving).toBeGreaterThan(install.indexOf("remote_preflight"));
    // Under the host name lock, the directories step's claim checked first, the lock held on.
    expect(leaving).toBeGreaterThan(install.indexOf("take_hostnames_lock"));
    // The claim checked under the lock, then recorded with the live PROXY, before anything stops.
    const before = install.slice(
      install.lastIndexOf("    plan_hostname_claim\n", leaving),
      leaving,
    );
    expect(before).toMatch(
      /^ {4}plan_hostname_claim\n[\s\S]* {4}write_network "\$\{claimed_subnets\[@\]\}"\n {4}$/u,
    );
    expect(leaving).toBeLessThan(install.indexOf('for step in "${STEPS[@]}"'));
    expect(install.slice(install.lastIndexOf("\n  if [[", leaving), leaving)).toContain(
      '"$(recorded_restore result)" =~ ^(verified|taking-over)$',
    );
    // Taken over only once every step has run.
    expect(install).toMatch(
      /\n {2}for step in "\$\{STEPS\[@\]\}"; do install_step "\$step"; done\n {2}current_step=""\n\}\n[\s\S]*\ninstall_finish\(\) \{\n {2}restore_taken_over\n/u,
    );
  });

  it("takes the live PROXY in place of the restore's none only until an install run binds it", async () => {
    const RESOLVE = [
      target(),
      "answers[HOSTNAME]=www.example.org; answers[STORAGE_HOSTNAME]=files.example.org",
      'compose_args=(--project-name ekklesia-restored --file "$WORK/compose.yaml")',
    ];
    for (const [state, proxy, given, taken] of [
      ["verified", "none", "existing", true],
      ["taking-over", "none", "existing", false],
      ["taken-over", "none", "existing", false],
      ["no restore", "none", "existing", false],
      // Bound by an earlier run once it was checked under the lock, though it was stopped before
      // leaving isolation.
      ["verified", "existing", "none", false],
    ] as const) {
      const installation = await Installation.create();
      if (state === "no restore") {
        await mkdir(path.join(installation.work, "new/etc/restored"), { recursive: true });
      } else {
        await recorded(installation, VERIFIED.replace("result=verified", `result=${state}`));
        await mkdir(path.join(installation.work, "new/etc/restored"), { recursive: true });
      }
      await writeFile(
        path.join(installation.work, "new/etc/restored/network"),
        `proxy=${proxy}\norigins=same\ndashboard-hostname=\nprivate=yes\nhostnames=files.example.org www.example.org\ningress-subnet=\n`,
      );
      const result = await installation.run(
        [
          ...RESOLVE,
          `answers[PROXY]=${given}`,
          'resolve_network_answers && echo "PROXY=${answers[PROXY]}"',
        ].join("\n"),
      );
      if (taken) {
        expect(result.code, state).toBe(0);
        expect(result.output).toContain(`PROXY=${given}`);
      } else {
        expect(result.code, `${state} ${proxy}`).toBe(1);
        expect(result.output).toContain(
          `PROXY differs from what instance restored was installed with (${proxy}); an install run never changes how it is reached.`,
        );
      }
    }
  });

  // The restore records PRIVATE's default (yes) beside its PROXY=none, where it decided nothing. A public
  // installation, a tunnel above all, is taken over with PRIVATE=no: refused before, so the documented
  // takeover of a managed tunnel could never leave isolation (found by the host suite's tunnel part).
  it("takes the live PRIVATE in place of the one recorded with the restore's none only until an install run binds it", async () => {
    for (const [state, proxy, given, taken] of [
      ["verified", "none", "existing", true],
      ["taking-over", "none", "none", false],
      ["taken-over", "none", "none", false],
      ["no restore", "none", "none", false],
      // Bound by an earlier run with its PROXY, and the PRIVATE that run gave, before it was stopped.
      ["verified", "existing", "existing", false],
    ] as const) {
      const installation = await Installation.create();
      if (state !== "no restore") {
        await recorded(
          installation,
          `public-names=files.example.org www.example.org\n${VERIFIED.replace("result=verified", `result=${state}`)}`,
        );
      }
      await mkdir(path.join(installation.work, "new/etc/restored"), { recursive: true });
      await writeFile(
        path.join(installation.work, "new/etc/restored/network"),
        `proxy=${proxy}\norigins=same\ndashboard-hostname=\nprivate=yes\nhostnames=files.example.org www.example.org\ningress-subnet=\n`,
      );
      const result = await installation.run(
        [
          target(),
          "answers[HOSTNAME]=www.example.org; answers[STORAGE_HOSTNAME]=files.example.org",
          'compose_args=(--project-name ekklesia-restored --file "$WORK/compose.yaml")',
          `answers[PROXY]=${given}`,
          "answers[PRIVATE]=no",
          ...(given === "none"
            ? []
            : ['answers[PUBLIC_HOSTNAMES]="www.example.org files.example.org"']),
          'resolve_network_answers && echo "PROXY=${answers[PROXY]} PRIVATE=${answers[PRIVATE]}"',
        ].join("\n"),
      );
      if (taken) {
        expect(result.code, state).toBe(0);
        expect(result.output).toContain(`PROXY=${given} PRIVATE=no`);
      } else {
        expect(result.code, `${state} ${proxy}`).toBe(1);
        expect(result.output).toContain(
          "PRIVATE differs from what instance restored was installed with (yes); an install run never changes how it is reached.",
        );
      }
    }
  });

  // The install run that takes a restore over with a proxy adds its ingress overlay before the step that
  // writes it. Its check for an interrupted configure listed the isolated API with that overlay, which
  // Compose refuses as a missing file: so no takeover with any PROXY but none could leave isolation
  // (found by the host suite's tunnel part).
  it("lists the isolated API with the files it runs with, never an overlay the run writes later", async () => {
    const installation = await Installation.create();
    await recorded(installation, VERIFIED);
    const etc = path.join(installation.work, "new/etc/restored");
    await mkdir(path.join(etc, "compose"), { recursive: true });
    await mkdir(path.join(etc, "env"), { recursive: true });
    await writeFile(path.join(etc, "compose/compose.yaml"), "services: {}\n");
    await writeFile(path.join(etc, "resources.yaml"), "services: {}\n");
    await writeFile(path.join(etc, "isolation.yaml"), "networks: {}\n");
    await writeFile(path.join(etc, "env/ekklesia.env"), "EKKLESIA_PASSWORD_BREACH_CHECK=off\n");
    await writeFile(path.join(etc, "first-use"), "password-breach-check=off\n");
    for (const [api, code, said] of [
      ["", 0, "NO CONFIGURE LEFT"],
      ["off", 0, "NO CONFIGURE LEFT"],
      ["k-anonymity", 1, "the running API still has the previous breach check"],
    ] as const) {
      const result = await installation.run(
        [
          target(),
          `install_id=${INSTALLATION}`,
          'compose_args=(--project-name ekklesia-restored --file "$etc_directory/compose/compose.yaml" --file "$etc_directory/resources.yaml" --file "$etc_directory/isolation.yaml" --file "$etc_directory/tunnel.yaml")',
          // Compose as it is: a file that is not there is refused.
          "docker() {",
          '  if [[ "$1" == compose ]]; then',
          '    echo "COMPOSE ${*:2}" >>"$WORK/compose-calls"',
          '    local argument previous=""',
          '    for argument in "$@"; do',
          '      [[ "$previous" != --file || -f "$argument" ]] || { echo "open ${argument}: no such file or directory" >&2; return 1; }',
          '      previous="$argument"',
          "    done",
          `    [[ -z "${api}" ]] || echo api-container`,
          `  elif [[ "$1" == inspect ]]; then printf 'EKKLESIA_PASSWORD_BREACH_CHECK=%s\\n' "${api}"; fi`,
          "}",
          'refuse_interrupted_configure && echo "NO CONFIGURE LEFT"',
          // The run's own Compose files are as they were: the ingress overlay stays for its later steps.
          'echo "ARGS ${compose_args[*]##*/}"',
        ].join("\n"),
      );
      expect(result.code, api).toBe(code);
      expect(result.output).toContain(said);
      if (code === 0) {
        expect(result.output).toContain(
          "ARGS --project-name ekklesia-restored --file compose.yaml --file resources.yaml --file isolation.yaml --file tunnel.yaml",
        );
      }
    }
    const calls = await installation.lines("compose-calls");
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call).toBe(
        `COMPOSE --project-name ekklesia-restored --file ${etc}/compose/compose.yaml --file ${etc}/resources.yaml --file ${etc}/isolation.yaml ps --quiet api`,
      );
    }
  });

  it("leaves isolation only once nothing can refuse the run, and is being taken over until the run finishes", async () => {
    const installation = await Installation.create();
    await recorded(installation, VERIFIED);
    await mkdir(path.join(installation.work, "new/etc/restored"), { recursive: true });
    const overlay = path.join(installation.work, "new/etc/restored/isolation.yaml");
    await writeFile(overlay, "networks: {}\n");
    await writeFile(path.join(installation.work, "compose.yaml"), "services: {}\n");
    // The network record as the restore's directories step leaves it: PROXY=none, its own.
    const network = path.join(installation.work, "new/etc/restored/network");
    await writeFile(
      network,
      "proxy=none\norigins=same\ndashboard-hostname=\nprivate=yes\nhostnames=files.example.org www.example.org\ningress-subnet=",
    );
    const record = await installation.read("new/state/restored/restore");
    // command_install itself, through the real network resolver, every check before it passing. The
    // install run gives the installation's own PROXY, a proxy already on the host.
    const INSTALL = [
      target(),
      "answers[HOSTNAME]=www.example.org; answers[STORAGE_HOSTNAME]=files.example.org; answers[PROXY]=existing",
      "resolve_install_answers() { :; }; set_image_tag() { :; }; preflight() { :; }",
      "resolve_composition() { :; }; resolve_first_use() { :; }",
      "resolve_backup_answers() { :; }; add_backup_overlay() { :; }; refuse_used_hostnames() { :; }",
      "verify_composition() { :; }; refuse_unintended_upgrade() { :; }; resolve_modules() { :; }",
      "fetch_modules() { :; }; refuse_foreign_directories() { :; }; refuse_foreign_resources() { :; }",
      "refuse_interrupted_configure() { :; }; composition_description() { echo the release; }",
      // The host's networks and routes: none in the way; each time the subnets are chosen, noted.
      'used_ipv4_ranges() { echo chosen >>"$WORK/subnet-choices"; }',
      "answers[BACKUP_SHARE]=later",
      // The host name lock is the real one, under $WORK.
      'compose_args=(--project-name ekklesia-restored --file "$WORK/compose.yaml"); add_isolation_overlay',
      'compose() { echo "COMPOSE $* [${compose_args[*]##*/}]" >>"$WORK/compose-calls"; }',
    ];
    for (const [refusing, script, refusal] of [
      [
        "tunnel",
        'tunnel_preflight() { die "refused by tunnel_preflight. Nothing was changed."; }',
        "refused by tunnel_preflight.",
      ],
      [
        "remote",
        'remote_preflight() { die "refused by remote_preflight. Nothing was changed."; }',
        "refused by remote_preflight.",
      ],
      // Backups to adopt, and no terminal to type R and R′ at.
      [
        "adoption",
        'answers[BACKUP_SHARE]="//127.0.0.1/backups"',
        "its backups continue in the repositories that run came from",
      ],
      // Another installation holds the host name lock past its wait.
      [
        "lock",
        "flock() { return 1; }; sleep() { :; }",
        "has been claiming its host names for 120 seconds; run the installer again once it is done. Nothing was changed.",
      ],
      // Another installation claimed the name after the check without the lock: the check under it refuses.
      [
        "claimed",
        'refuse_used_hostnames() { [[ -z "$hostnames_lock_fd" ]] || die "www.example.org is already a host name of other under $etc_root. Nothing was changed."; }',
        "www.example.org is already a host name of other",
      ],
    ] as const) {
      const result = await installation.run(
        [
          ...INSTALL,
          "tunnel_preflight() { :; }; remote_preflight() { :; }",
          script,
          "command_install",
        ].join("\n"),
      );
      expect(result.code, refusing).toBe(1);
      expect(result.output).toContain(refusal);
      expect(result.output).not.toContain("Taking over");
      expect(await installation.exists("compose-calls"), refusing).toBe(false);
      expect(await installation.read("new/etc/restored/isolation.yaml")).toBe("networks: {}\n");
      expect(await installation.read("new/state/restored/restore")).toBe(record);
      expect(await readFile(network, "utf8"), refusing).toMatch(/^proxy=none\n/u);
    }

    // Stopped by a step once it has left isolation: being taken over, not the live installation.
    const STOPPING = [
      ...INSTALL,
      'run_step() { die "the $1 step stopped."; }',
      "command_install",
    ].join("\n");
    let result = await installation.run(STOPPING);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `Taking over: instance restored, restored from run ${RUN} and verified isolated, leaves isolation and becomes the live installation.`,
    );
    expect(result.output).toContain("the directories step stopped.");
    // Stopped with the files it runs with: the ingress overlay this run adds is not written yet.
    const DOWN =
      "COMPOSE down --remove-orphans [--project-name ekklesia-restored --file compose.yaml --file isolation.yaml]";
    expect(await installation.lines("compose-calls")).toEqual([DOWN]);
    expect(await installation.exists("new/etc/restored/isolation.yaml")).toBe(false);
    // The live PROXY and the subnet chosen under the lock, recorded before anything stopped.
    const bound = await readFile(network, "utf8");
    expect(bound).toMatch(
      /^proxy=existing\norigins=same\ndashboard-hostname=\nprivate=yes\nhostnames=files\.example\.org www\.example\.org\ningress-subnet=10\.249\.\d+\.0\/24\n$/u,
    );
    expect(await installation.lines("subnet-choices")).toHaveLength(1);
    const takingOver = await installation.read("new/state/restored/restore");
    expect(takingOver).toMatch(
      new RegExp(
        `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\nresult=taking-over\\nat=\\S+\\nchecked=expected-truncation\\nanchors=7\\nkey=${LIVE.fingerprint}\\n$`,
        "u",
      ),
    );
    result = await installation.run([target(), "restore_status"].join("\n"));
    expect(result.output).toMatch(
      new RegExp(
        `Restore: {7}takeover restore of run ${RUN}: being taken over since \\S+, checked expected-truncation against 7 anchors copies: the install run taking it over did not finish, so it is not yet the live installation; run ekklesia-install install --answers <file> again to finish it`,
        "u",
      ),
    );
    result = await installation.run(
      [target(), `install_id=${INSTALLATION}`, "refuse_restored_instance"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `instance restored is being taken over from run ${RUN}, and the install run doing it did not finish: run ekklesia-install install --answers <file> again to finish it. Nothing was changed.`,
    );
    result = await installation.run(
      [
        target(),
        `install_id=${INSTALLATION}`,
        "refuse_restored_instance install && echo CONTINUES",
      ].join("\n"),
    );
    expect(result.output).toContain("CONTINUES");

    // Stopped again: continued, nothing isolated left to stop, still being taken over.
    result = await installation.run(STOPPING);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `Taking over: instance restored, restored from run ${RUN}, continues the takeover an earlier install run began.`,
    );
    expect(await installation.lines("compose-calls")).toEqual([DOWN]);
    expect(await installation.read("new/state/restored/restore")).toBe(takingOver);
    expect(await readFile(network, "utf8")).toBe(bound);
    expect(await installation.lines("subnet-choices")).toHaveLength(1);
    // From here it is held to the PROXY it was taken over with, as any installation.
    result = await installation.run(
      [...INSTALL, "answers[PROXY]=none", "command_install"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "PROXY differs from what instance restored was installed with (existing); an install run never changes how it is reached.",
    );

    // A run that runs every step takes it over.
    result = await installation.run(
      [
        ...INSTALL,
        "answers[BACKUP_SHARE]=later",
        'run_step() { echo "STEP $1"; }; skip_step() { echo "SKIP $1"; }',
        "write_first_use() { :; }; keep_release_verification() { :; }",
        "ingress_description() { :; }; tunnel_step_description() { :; }; publish_step_description() { :; }",
        "inspect_and_report_storage_encryption() { :; }; write_record() { :; }; report_readiness() { :; }",
        "storage_encryption_rendered() { :; }; rendered_value() { echo not-confirmed; }",
        'storage_inspection_file() { printf "%s/inspection" "$WORK"; }; echo "format 2026-12-08T03:11:00Z" >"$WORK/inspection"',
        "command_install",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("STEP publish");
    // The directories step's claim records what was checked under the lock: no subnet chosen again.
    expect(await readFile(network, "utf8")).toBe(bound);
    expect(await installation.lines("subnet-choices")).toHaveLength(1);
    expect(await installation.read("new/state/restored/restore")).toMatch(
      new RegExp(
        `^mode=takeover\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\nresult=taken-over\\nat=\\S+\\nchecked=expected-truncation\\nanchors=7\\nkey=${LIVE.fingerprint}\\n$`,
        "u",
      ),
    );
  });
});
