import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch, repositoryRoot } from "./backup-test-support.js";
import { kitCode, kitKeys, kitRecord } from "./recovery-kit-support.js";

/**
 * A restore's audit signing key (ADR 0102 §15 step 4; slice S8-4a), with restic stubbed and the real
 * openssl: K and the key's `ekklesia-audit-key-v1` line typed at the terminal, never for a plan; the
 * keys repository's newest copy read with K alone, its fingerprint computed from the key read through
 * a pipe and compared with the line the operator kept off the server; a proof keeps the key's
 * directory empty and records only the fingerprint and the copy. The real keys repository, read from
 * the share, is in scripts/test-backup-share-host.sh, section 14.
 */

afterAll(removeScratch);

const RUN = "20261207T023005Z-3c3c3c3c";
const K = "KKKKKLLLLLMMMMMNNNNNOOOOOPPPPPQQQQQRRRRR";
/** The keys repository's restic identifier, as its config holds it. */
const KEYS_ID = "e5".repeat(32);
const OLDER = "a1".repeat(32);
const NEWER = "b2".repeat(32);

/** An Ed25519 key as create-audit-key.sh makes it, with its fingerprint and public key. */
function signingKey(): { pem: string; fingerprint: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return {
    pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    fingerprint: createHash("sha256").update(raw).digest("hex"),
    publicKey: raw.toString("base64"),
  };
}

const LIVE = signingKey();
const EARLIER = signingKey();

/** The new instance, `restored`, its run chosen, K and the line held; restic stubbed. */
function target(line: { fingerprint: string; publicKey?: string } = LIVE): string {
  return [
    'instance=restored; project=ekklesia-restored; etc_directory="$WORK/new/etc/restored"',
    'state_directory="$WORK/new/state/restored"; restore_mode=proof',
    `restore_chosen[run]=${RUN}; restore_k=${K}; answers[RESTORE_COMPUTER]=church-server`,
    `restore_line_fingerprint=${line.fingerprint}; restore_line_public=${line.publicKey ?? ""}`,
    'mkdir -p "$etc_directory/audit-key" "$state_directory/steps" "$state_directory/logs"',
    'export K_EXPECTED="${K_EXPECTED-' + K + '}"',
    'restore_restic() { local key="$1" repository="$2"; shift 2; printf "%s %s\\n" "$repository" "$*" >>"$WORK/restic-calls";',
    '  [[ "$key" == "$K_EXPECTED" ]] || return 12',
    // With $WORK/dump-fails, a dump writes the whole key, then fails, as a read error after it would.
    '  case "$1" in snapshots) cat "$WORK/keys-snapshots.json" ;;',
    // The keys repository's config: its identifier, KEYS_ID unless $WORK/keys-id names another.
    `  cat) printf '{\\n  "version": 2,\\n  "id": "%s",\\n  "chunker_polynomial": "3c657535c4d6f5"\\n}\\n' "$(cat "$WORK/keys-id" 2>/dev/null || echo ${KEYS_ID})" ;;`,
    '  dump) cat "$WORK/keys/$2.pem"; [[ ! -e "$WORK/dump-fails" ]] || return 1 ;; esac; }',
    // backup-runs.mjs itself, as restore_runs runs it in the pinned Node image (whose command line
    // installer-restore.test.ts checks): the listing read whole, or refused.
    `restore_runs() { printf "%s\\n" "$*" >>"$WORK/runs-calls"; node ${JSON.stringify(path.join(repositoryRoot, "deploy/scripts/backup-runs.mjs"))} "$@"; }`,
  ].join("\n");
}

/** The keys repository on the share: its config, and its copies of the key, oldest first. */
async function keysRepository(
  installation: Installation,
  copies: { id: string; time: string; pem: string }[],
): Promise<void> {
  const repository = path.join(
    installation.work,
    "state-root/.restore/restored/ekklesia-backups/church-server-keys/ekklesia",
  );
  await mkdir(repository, { recursive: true });
  await writeFile(path.join(repository, "config"), "encrypted\n");
  await mkdir(path.join(installation.work, "keys"), { recursive: true });
  for (const copy of copies) {
    await writeFile(path.join(installation.work, "keys", `${copy.id}.pem`), copy.pem);
  }
  await writeFile(
    path.join(installation.work, "keys-snapshots.json"),
    `${JSON.stringify(
      [...copies].reverse().map((copy) => ({
        time: copy.time,
        tree: "f0".repeat(32),
        paths: ["/signing-key.pem"],
        hostname: "church-server",
        tags: ["signing-key"],
        id: copy.id,
        short_id: copy.id.slice(0, 8),
      })),
    )}\n`,
  );
}

const COPIES = [
  { id: OLDER, time: "2026-11-01T02:00:00.1+00:00", pem: EARLIER.pem },
  { id: NEWER, time: "2026-12-01T02:00:00.1+00:00", pem: LIVE.pem },
];

/** Every file the test made, except the keys repository's stand-in, holds no private key. */
async function privateKeyNowhere(installation: Installation, output: string): Promise<void> {
  const body = LIVE.pem.split("\n")[1] ?? "";
  expect(body.length).toBeGreaterThan(20);
  expect(output).not.toContain(body);
  const files: string[] = [];
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (full !== path.join(installation.work, "keys")) await walk(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }
  await walk(installation.work);
  for (const file of files) {
    expect(await readFile(file, "utf8").catch(() => ""), file).not.toContain(body);
  }
}

describe("restore: the audit signing key's line, typed", () => {
  async function typed(line: string): Promise<{ code: number | null; output: string }> {
    const installation = await Installation.create();
    return installation.run(
      [
        'exec {recovery_terminal}>"$recovery_terminal_path"',
        "restore_key_line",
        'echo "LINE [${restore_line_fingerprint}] [${restore_line_public}]"',
      ].join("\n"),
      { typed: [line] },
    );
  }

  it("takes the whole line, or the fingerprint alone in any case and spacing", async () => {
    let result = await typed(`ekklesia-audit-key-v1 ${LIVE.fingerprint} ${LIVE.publicKey}`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`LINE [${LIVE.fingerprint}] [${LIVE.publicKey}]`);
    const spaced = LIVE.fingerprint.toUpperCase().replace(/(.{8})/gu, "$1 ");
    result = await typed(`  ${spaced} `);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`LINE [${LIVE.fingerprint}] []`);
  });

  it("refuses anything else, before anything is read", async () => {
    for (const line of [
      "",
      LIVE.fingerprint.slice(1),
      `ekklesia-audit-key-v1 ${LIVE.fingerprint}x ${LIVE.publicKey}`,
      `ekklesia-audit-key-v1 ${LIVE.fingerprint} not-a-key`,
      `ekklesia-audit-key-v1 ${LIVE.fingerprint} ${LIVE.publicKey} more`,
      `ekklesia-audit-anchor-v1 ${LIVE.fingerprint}`,
    ]) {
      const result = await typed(line);
      expect(result.code, line).toBe(1);
      expect(result.output).toContain("what was typed is not the audit signing key's line");
      expect(result.output).not.toContain("LINE [");
    }
  });
});

describe("restore: the keys repository's copy of the signing key, proved (§15 step 4)", () => {
  it("reads the newest copy with K alone, proves it by its fingerprint, and keeps no key", async () => {
    for (const line of [LIVE, { fingerprint: LIVE.fingerprint }]) {
      const installation = await Installation.create();
      await keysRepository(installation, COPIES);
      const result = await installation.run(
        [target(line), "act_restore_audit_key && verify_restore_audit_key && echo PROVED"].join(
          "\n",
        ),
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("PROVED");
      expect(result.output).toContain(
        `The keys repository's copy b2b2b2b2 is the key of the line kept off the server (fingerprint ${LIVE.fingerprint.slice(0, 16)}…): proved, and never started.`,
      );
      // Listed, its repository's identifier read, the copy read and proved; then the identifier and the
      // copy read again by the verification, with the same K and line.
      expect(await installation.lines("restic-calls")).toEqual([
        "church-server-keys/ekklesia snapshots --json --host church-server --tag signing-key",
        "church-server-keys/ekklesia cat config",
        `church-server-keys/ekklesia dump ${NEWER} /signing-key.pem`,
        "church-server-keys/ekklesia cat config",
        `church-server-keys/ekklesia dump ${NEWER} /signing-key.pem`,
      ]);
      expect(await installation.read("new/state/restored/restore-key")).toMatch(
        new RegExp(
          `^fingerprint=${LIVE.fingerprint}\\nsnapshot=${NEWER}\\nrepository=${KEYS_ID}\\nat=\\S+Z\\n$`,
          "u",
        ),
      );
      expect(await installation.mode("new/state/restored/restore-key")).toBe("600");
      expect(await readdir(path.join(installation.work, "new/etc/restored/audit-key"))).toEqual([]);
      await privateKeyNowhere(installation, result.output);
    }
  });

  it("proves it against a recovery kit's record, and reads no other keys repository than the one it names", async () => {
    const named = (keys: string) => `kit_record=([kit]=2 [keys]=${keys})`;
    const prove = "act_restore_audit_key && verify_restore_audit_key && echo PROVED";
    const installation = await Installation.create();
    await keysRepository(installation, COPIES);
    const line = target({ fingerprint: LIVE.fingerprint });
    const proved = await installation.run([line, named(KEYS_ID), prove].join("\n"));
    expect(proved.code, proved.output).toBe(0);
    expect(proved.output).toContain("PROVED");
    expect(proved.output).toContain(
      "The keys repository's copy b2b2b2b2 is the key recovery kit 2's record names (fingerprint",
    );
    const other = await installation.run([line, named("9".repeat(64)), prove].join("\n"));
    expect(other.code).toBe(1);
    expect(other.output).toContain(
      "the keys repository on the share is not the one recovery kit 2 was made for",
    );
    const earlier = await installation.run(
      [target({ fingerprint: EARLIER.fingerprint }), named(KEYS_ID), prove].join("\n"),
    );
    expect(earlier.code).toBe(1);
    expect(earlier.output).toContain(
      `has fingerprint ${LIVE.fingerprint}, not ${EARLIER.fingerprint}, the one recovery kit 2's record names`,
    );
  });

  it("stops where the copy is not the key of the line typed, and records nothing", async () => {
    for (const [line, refusal] of [
      [
        { fingerprint: EARLIER.fingerprint },
        `the keys repository's audit signing key (copy b2b2b2b2) has fingerprint ${LIVE.fingerprint}, not ${EARLIER.fingerprint}, the one in the line typed.`,
      ],
      [
        { fingerprint: LIVE.fingerprint, publicKey: EARLIER.publicKey },
        `the line typed names fingerprint ${LIVE.fingerprint} with another public key than the keys repository's copy holds`,
      ],
    ] as const) {
      const installation = await Installation.create();
      await keysRepository(installation, COPIES);
      const result = await installation.run(
        [target(line), "verify_restore_audit_key || echo UNVERIFIED", "act_restore_audit_key"].join(
          "\n",
        ),
      );
      expect(result.code).toBe(1);
      expect(result.output).toContain("UNVERIFIED");
      expect(result.output).toContain(refusal);
      expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
      await privateKeyNowhere(installation, result.output);
    }
  });

  it("stops on a K that does not open the repository, no repository, no copy, or a key that is not Ed25519", async () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();
    for (const [prepare, settings, refusal] of [
      [
        COPIES,
        "K_EXPECTED=another",
        "K does not open the keys repository on the share. Check it against record 2",
      ],
      [
        null,
        "",
        "the share holds no keys repository for computer church-server (ekklesia-backups/church-server-keys/ekklesia), so the audit signing key cannot be proved.",
      ],
      [[], "", "the keys repository holds no copy of the audit signing key"],
      [
        [{ id: NEWER, time: "2026-12-01T02:00:00.1+00:00", pem: rsa }],
        "",
        "the keys repository's copy b2b2b2b2 could not be read as an Ed25519 signing key",
      ],
      [
        [{ id: NEWER, time: "2026-12-01T02:00:00.1+00:00", pem: "not a key\n" }],
        "",
        "the keys repository's copy b2b2b2b2 could not be read as an Ed25519 signing key",
      ],
    ] as const) {
      const installation = await Installation.create();
      if (prepare !== null) await keysRepository(installation, [...prepare]);
      const result = await installation.run(
        [settings, target(), "act_restore_audit_key"].join("\n"),
      );
      expect(result.code, refusal).toBe(1);
      expect(result.output).toContain(refusal);
      expect(result.output).toMatch(/nothing more was restored/iu);
      expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
    }
  });

  it("never reads a keys listing it cannot read whole, or a snapshot that is not a copy of the key", async () => {
    const installation = await Installation.create();
    await keysRepository(installation, COPIES);
    const whole = JSON.parse(
      await readFile(path.join(installation.work, "keys-snapshots.json"), "utf8"),
    ) as Record<string, unknown>[];
    for (const [listing, why] of [
      ["[", "truncated"],
      [JSON.stringify([{ ...whole[0], tree: undefined }, whole[1]]), "a copy without its tree"],
      [JSON.stringify([whole[0], { ...whole[1], tags: ["ekklesia-anchor"] }]), "not a key's copy"],
      [JSON.stringify([whole[0], whole[0]]), "a copy listed twice"],
    ] as const) {
      await writeFile(path.join(installation.work, "keys-snapshots.json"), listing);
      const result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
      expect(result.code, why).toBe(1);
      expect(result.output, why).toContain(
        "the keys repository's copies could not be read whole; nothing more was restored.",
      );
      expect(await installation.exists("new/state/restored/restore-key"), why).toBe(false);
    }
    expect(
      (await installation.lines("restic-calls")).filter((call) => call.includes(" dump ")),
    ).toEqual([]);
    expect(await installation.lines("runs-calls")).toEqual(
      Array.from({ length: 4 }, () => "keys church-server"),
    );
  });

  it("verifies a proved copy again only against the line typed in the same run", async () => {
    const installation = await Installation.create();
    await keysRepository(installation, COPIES);
    let result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
    expect(result.code, result.output).toBe(0);
    result = await installation.run(
      [target(), "if verify_restore_audit_key; then echo VERIFIED; else echo UNVERIFIED; fi"].join(
        "\n",
      ),
    );
    expect(result.output.trim().split("\n").at(-1)).toBe("VERIFIED");
    // Continued with another line typed: not verified, so the copy is proved again against it.
    result = await installation.run(
      [
        target({ fingerprint: EARLIER.fingerprint }),
        "if verify_restore_audit_key; then echo VERIFIED; else echo UNVERIFIED; fi",
      ].join("\n"),
    );
    expect(result.output.trim().split("\n").at(-1)).toBe("UNVERIFIED");
  });

  it("proves a step done by an earlier run again with this run's K and line, and runs it again otherwise", async () => {
    // The step as a restore runs it, and continues it: run_step verifies a recorded result before
    // taking it as done.
    const STEP =
      'step_number=7; step_total=19; run_step restore-audit-key "the keys repository\'s copy" && echo STEP-DONE';
    const installation = await Installation.create();
    await keysRepository(installation, COPIES);
    let result = await installation.run([target(), STEP].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("STEP-DONE");
    const recorded = await installation.read("new/state/restored/restore-key");
    // Continued with the same K and line: the recorded copy is read again with them, not listed again.
    await writeFile(path.join(installation.work, "restic-calls"), "");
    result = await installation.run([target(), STEP].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("restore-audit-key: done, and verified again");
    expect(await installation.lines("restic-calls")).toEqual([
      "church-server-keys/ekklesia cat config",
      `church-server-keys/ekklesia dump ${NEWER} /signing-key.pem`,
    ]);
    for (const [settings, line, refusal] of [
      // A mistyped K opens nothing: the step runs again, and says so.
      [
        "K_EXPECTED=another",
        LIVE,
        "K does not open the keys repository on the share. Check it against record 2",
      ],
      // The whole line, its fingerprint the recorded one and its public key another.
      [
        "",
        { fingerprint: LIVE.fingerprint, publicKey: EARLIER.publicKey },
        `the line typed names fingerprint ${LIVE.fingerprint} with another public key than the keys repository's copy holds`,
      ],
      // Another line altogether.
      [
        "",
        { fingerprint: EARLIER.fingerprint },
        `has fingerprint ${LIVE.fingerprint}, not ${EARLIER.fingerprint}, the one in the line typed.`,
      ],
    ] as const) {
      result = await installation.run([settings, target(line), STEP].join("\n"));
      expect(result.code, refusal).toBe(1);
      expect(result.output, refusal).not.toContain("done, and verified again");
      expect(result.output, refusal).toContain(refusal);
      expect(await installation.read("new/state/restored/restore-key"), refusal).toBe(recorded);
    }
    // Another keys repository at the same path (another share's), which K opens and which holds the same
    // copy: not verified, and the step, run again, refuses it rather than proving the key from it.
    await writeFile(path.join(installation.work, "keys-id"), "f6".repeat(32));
    result = await installation.run([target(), STEP].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).not.toContain("done, and verified again");
    expect(result.output).toContain(
      "the share's keys repository is not the one this restore first read the audit signing key from: its identifier differs. A restore continues only from the repositories it began with; check RESTORE_SHARE. Nothing more was changed.",
    );
    expect(await installation.read("new/state/restored/restore-key")).toBe(recorded);
    await rm(path.join(installation.work, "keys-id"));
    // The copy read whole, then restic failing: not verified, and the step, run again, stops.
    await writeFile(path.join(installation.work, "dump-fails"), "");
    result = await installation.run([target(), STEP].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).not.toContain("done, and verified again");
    expect(result.output).toContain(
      "the keys repository's copy b2b2b2b2 could not be read whole with K; nothing more was restored.",
    );
    expect(await installation.read("new/state/restored/restore-key")).toBe(recorded);
    await rm(path.join(installation.work, "dump-fails"));
    // The recorded copy gone from the repository: not verified, so the step lists and reads again.
    await rm(path.join(installation.work, "keys", `${NEWER}.pem`));
    result = await installation.run([target(), STEP].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).not.toContain("done, and verified again");
    expect(result.output).toContain(
      "the keys repository's copy b2b2b2b2 could not be read as an Ed25519 signing key",
    );
    await privateKeyNowhere(installation, result.output);
  });

  it("proves nothing from a copy restic did not read whole, even when the key came through", async () => {
    const installation = await Installation.create();
    await keysRepository(installation, COPIES);
    await writeFile(path.join(installation.work, "dump-fails"), "");
    const result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the keys repository's copy b2b2b2b2 could not be read whole with K; nothing more was restored.",
    );
    expect(await installation.exists("new/state/restored/restore-key")).toBe(false);
    await privateKeyNowhere(installation, result.output);
  });

  it("never takes a key's directory it cannot list for an empty one", async () => {
    // The listing failing with nothing on its output, as an unreadable directory makes it, as root or not.
    const UNLISTABLE = 'find() { [[ "$1" == */audit-key ]] && return 1; command find "$@"; }';
    const installation = await Installation.create();
    await keysRepository(installation, COPIES);
    let result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
    expect(result.code, result.output).toBe(0);
    result = await installation.run(
      [
        target(),
        UNLISTABLE,
        "verify_restore_audit_key || echo UNVERIFIED",
        "act_restore_audit_key",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("UNVERIFIED");
    expect(result.output).toContain(
      `${installation.work}/new/etc/restored/audit-key could not be listed, so whether it holds an audit signing key is not known: a proof restore never holds one. Nothing more was changed.`,
    );
  });

  it("refuses a key's directory that holds anything, before the keys repository is read", async () => {
    const installation = await Installation.create();
    await keysRepository(installation, COPIES);
    await mkdir(path.join(installation.work, "new/etc/restored/audit-key"), { recursive: true });
    await writeFile(
      path.join(installation.work, "new/etc/restored/audit-key/signing-key.pem"),
      LIVE.pem,
    );
    const result = await installation.run([target(), "act_restore_audit_key"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain("a proof restore never holds an audit signing key");
    expect(await installation.exists("restic-calls")).toBe(false);
  });
});

describe("restore: K and the line, asked only where a restore proves the key", () => {
  const STUBS = [
    "fault_point() { :; }; pinned_restic_image() { echo restic; }",
    'restore_key() { echo "ASKED $1 record $3"; restore_key_value="KEY-$1"; }',
    'restore_key_line() { echo "ASKED the line"; }; restore_confirm_fenced() { echo "ASKED fencing"; }',
    "restore_choose_run() { :; }; restore_moved_run() { :; }; restore_read_anchors() { :; }; restore_show_plan() { echo PLAN; }",
    "restore_now() { :; }; in_place_now() { :; }; restore_cleanup() { :; }; restore_release() { :; }; restore_isolated() { :; }",
    'instance=restored; state_directory="$WORK/new/state/restored"',
  ].join("\n");

  it("asks for a recovery kit's code alone where the share holds its record, which names the key", async () => {
    const kit = kitCode("ABCDEFGHJKLMNPQRSTUVWXYZ");
    const keys = kitKeys(kit);
    for (const [settings, asked, held, suspect] of [
      ["restore_mode=proof; restore_plan=0", [], [keys.data, keys.anchors, keys.keys], ""],
      [
        "restore_mode=takeover; restore_plan=0",
        ["fencing"],
        [keys.data, keys.anchors, keys.keys],
        "",
      ],
      ["restore_mode=in-place; restore_plan=0", [], [keys.data, keys.anchors, ""], ""],
      [
        "restore_mode=takeover; restore_plan=0; restore_compromised_from=2026-12-01T00:00:00Z",
        ["the compromise"],
        [keys.data, keys.anchors, ""],
        "suspect",
      ],
    ] as const) {
      const installation = await Installation.create();
      const kits = path.join(
        installation.work,
        "state-root/.restore/restored/ekklesia-backups/church-server-keys/kits",
      );
      await mkdir(kits, { recursive: true });
      await writeFile(
        path.join(kits, "kit-2"),
        kitRecord(kit, {
          kit: 2,
          made: "2026-12-05",
          installation: "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
          computer: "church-server",
          data: "1".repeat(64),
          anchors: "2".repeat(64),
          keys: "3".repeat(64),
          signingKey: LIVE.fingerprint,
        }),
      );
      const now = `echo "HELD $restore_r $restore_r_prime $restore_k|$restore_line_fingerprint"; restore_restic() { :; }`;
      const result = await installation.run(
        [
          STUBS.replace(/^restore_key\(\).*$/mu, ""),
          'answers[RESTORE_COMPUTER]=church-server; exec {recovery_terminal}>>"$WORK/terminal"',
          'restore_confirm_compromise() { echo "ASKED the compromise"; }',
          "restore_moved_run() { :; }; restore_choose_run() { restore_identities=([data]=" +
            `${"1".repeat(64)} [anchors]=${"2".repeat(64)}); }`,
          `restore_now() { ${now}; }; in_place_now() { ${now}; }`,
          `restore_isolated() { echo "AFTER [$restore_r$restore_r_prime$restore_k$kit_code]"; }`,
          settings,
          "restore_mounted",
        ].join("\n"),
        { typed: [kit, "never asked"] },
      );
      expect(result.code, result.output).toBe(0);
      const lines = result.output.split("\n");
      expect(
        lines.filter((line) => line.startsWith("ASKED ")).map((line) => line.slice(6)),
      ).toEqual(asked);
      expect(lines, suspect).toContain(`HELD ${held.join(" ")}|${LIVE.fingerprint}`);
      expect(lines).toContain("AFTER []");
      const terminal = (await installation.read("terminal")) ?? "";
      expect(terminal.match(/Type [^:]*/gu)).toEqual([
        "Type the code from the recovery kit (8 groups of 4)",
      ]);
    }
  });

  it("asks for K from record 2 and the line in a proof or takeover restore, and a takeover's fencing, never for a plan or in place", async () => {
    for (const [settings, asked] of [
      [
        "restore_mode=proof; restore_plan=0",
        ["R record 1", "R′ record 1", "K record 2", "the line"],
      ],
      [
        "restore_mode=takeover; restore_plan=0",
        ["R record 1", "R′ record 1", "K record 2", "the line", "fencing"],
      ],
      ["restore_mode=proof; restore_plan=1", ["R record 1", "R′ record 1"]],
      ["restore_mode=in-place; restore_plan=0", ["R record 1", "R′ record 1"]],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run([STUBS, settings, "restore_mounted"].join("\n"));
      expect(result.code, result.output).toBe(0);
      expect(
        result.output
          .split("\n")
          .filter((line) => line.startsWith("ASKED "))
          .map((line) => line.slice(6)),
      ).toEqual(asked);
    }
  });
});

describe("restore --plan: the keys repository", () => {
  it("says whether the share holds one, and what a restore will ask for", async () => {
    const installation = await Installation.create();
    const show = [
      'instance=restored; restore_mode=proof; answers[RESTORE_COMPUTER]=church-server; answers[RESTORE_SHARE]="//share/backups"',
      `restore_chosen+=([run]=${RUN} [composition]=development [revision]=${"0".repeat(40)} [anchors-copies]=none [anchors-own]="" [mail]=none)`,
      "restore_chosen+=([kind]=quiesced [started]=x [completed]=x [installation]=x [instance]=x [database]=x [entries]=1 [files]=x [files-count]=1)",
      "restore_show_plan",
    ].join("\n");
    let result = await installation.run(show);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "  Keys         the share holds no keys repository for this computer: a restore would stop at its audit-key step",
    );
    await keysRepository(installation, COPIES);
    result = await installation.run(show);
    expect(result.output).toContain(
      "  Keys         a keys repository is there: without --plan, the restore reads it with the recovery kit (or asks for K from record 2 and the audit signing key's line kept when the key was made), and proves the key's copy by its fingerprint",
    );
    result = await installation.run(show.replace("restore_mode=proof", "restore_mode=in-place"));
    expect(result.output).not.toContain("  Keys ");
  });
});
