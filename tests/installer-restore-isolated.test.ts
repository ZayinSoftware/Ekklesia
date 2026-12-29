import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * A proof restore's steps 7 to 9 (ADR 0102 §15; slice S8-3), each of the installer's own functions
 * run with Docker, Compose and restic stubbed: the isolation overlay, in every Compose command of the
 * instance from the restore's compose step on; no audit signing key; every anchors copy read with R′
 * while the share is mounted; R and R′ forgotten and the share unmounted before anything starts; the
 * check against every copy, before any service starts, a stop final and never acknowledged, an
 * expected truncation's gaps acknowledged in the audit service, each checked against its anchor; Doctor
 * READY; and the proof recorded, never leaving isolation, discarded once accepted. The real share,
 * anchors, audit worker and Doctor are in scripts/test-backup-share-host.sh, section 14.
 */

afterAll(removeScratch);

const RUN = "20261207T023005Z-3c3c3c3c";
const R_PRIME = "ZYXWVUTSRQPONMLKJIHGFEDCBA765432ZYXWVUTS";
const OLDER = "a1".repeat(32);
const NEWER = "b2".repeat(32);
const GAP_ONE = "6f1c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";
const GAP_TWO = "7a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9";
const ANCHORS = "/var/lib/ekklesia/restore-anchors";
const FINGERPRINT = "c3".repeat(32);

/** What the restic stub dumps as a copy's checkpoint file, and its digest as the inventory records it. */
const copyContent = (id: string): string => `{"copy":"${id}"}\n`;
const digest = (content: string): string =>
  `sha256:${createHash("sha256").update(content).digest("hex")}`;
const inventory = (ids: readonly string[]): string =>
  ids.map((id) => `${id} ${digest(copyContent(id))}\n`).join("");

/** The new instance, `restored`, its run chosen, R′ held. */
const TARGET = [
  'instance=restored; project=ekklesia-restored; etc_directory="$WORK/new/etc/restored"',
  'state_directory="$WORK/new/state/restored"; restore_mode=proof',
  `restore_chosen[run]=${RUN}; restore_r_prime=${R_PRIME}; answers[RESTORE_COMPUTER]=church-server`,
  'mkdir -p "$etc_directory/audit-key" "$state_directory/steps" "$state_directory/logs"',
].join("\n");

async function recordInProgress(installation: Installation): Promise<void> {
  await mkdir(path.join(installation.work, "new/state/restored"), { recursive: true });
  await writeFile(
    path.join(installation.work, "new/state/restored/restore"),
    `mode=proof\nrun=${RUN}\ninstallation=${INSTALLATION}\nresult=in-progress\nat=2026-12-08T03:00:00Z\n`,
  );
}

describe("restore: the isolation overlay", () => {
  it("makes the one network with a route off the host internal, and runs a proof's audit worker without a key", async () => {
    const installation = await Installation.create();
    const result = await installation.run([TARGET, "isolation_content"].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      '\nservices:\n  audit:\n    environment:\n      EKKLESIA_AUDIT_SIGNING_KEY_FILE: ""\nnetworks:\n  egress:\n    internal: true\n',
    );
    expect(result.output.match(/^[a-z]+:$/gmu)).toEqual(["services:", "networks:"]);
  });

  it("is written by the restore's compose step before anything else, and is in every Compose command from then on", async () => {
    const installation = await Installation.create();
    const STUBS = [
      "compose_env_content() { echo settings; }; resources_content() { echo resources; }",
      "ensure_installation_report() { :; }; ensure_setup_directory() { :; }; answers[PROXY]=none",
      'mkdir -p "$etc_directory/compose/postgres"',
    ].join("\n");
    let result = await installation.run(
      [
        TARGET,
        STUBS,
        'outside="$(inputs_compose)"; restore_isolating=1; inside="$(inputs_compose)"',
        '[[ "$outside" != "$inside" ]] && echo INPUTS-DIFFER',
        "act_compose",
        'printf "ARG %s\\n" "${compose_args[@]}"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("INPUTS-DIFFER");
    expect(result.output).toContain(`ARG ${installation.work}/new/etc/restored/isolation.yaml`);
    expect(await installation.read("new/etc/restored/isolation.yaml")).toContain(
      "networks:\n  egress:\n    internal: true\n",
    );
    expect(await installation.mode("new/etc/restored/isolation.yaml")).toBe("600");
    // Every later command of the instance: status, discard, a continued restore.
    result = await installation.run(
      [
        `answers[INSTANCE]=restored; answers[ETC_ROOT]="$WORK/new/etc"; answers[STATE_ROOT]="$WORK/new/state"`,
        "resolve_instance; add_isolation_overlay",
        'printf "ARG %s\\n" "${compose_args[@]}"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output.split("\n").filter((line) => line.endsWith("/isolation.yaml"))).toEqual([
      `ARG ${installation.work}/new/etc/restored/isolation.yaml`,
    ]);
    // An instance no restore made has none.
    result = await installation.run(
      [
        `answers[INSTANCE]=other; answers[ETC_ROOT]="$WORK/new/etc"; answers[STATE_ROOT]="$WORK/new/state"`,
        "resolve_instance",
        'printf "ARG %s\\n" "${compose_args[@]}"',
      ].join("\n"),
    );
    expect(result.output).not.toContain("isolation.yaml");
  });
});

describe("restore: no audit signing key (§15 step 4)", () => {
  // The keys repository's copy, as tests/installer-restore-keys.test.ts reads and proves it against
  // the line typed in the same run.
  const PROVED = [
    `restore_line_fingerprint=${FINGERPRINT}`,
    `restore_prove_signing_key() { restore_key_snapshot=${"d4".repeat(32)}; restore_key_fingerprint=${FINGERPRINT}; restore_identities[keys]=${"e5".repeat(32)}; }`,
    // The repository and the copy read again by the verification, with the same K.
    `restore_repository_identity() { echo ${"e5".repeat(32)}; }`,
    `restore_key_read() { restore_key_public=""; restore_key_fingerprint=${FINGERPRINT}; }`,
  ].join("\n");

  it("keeps the key's directory empty, and stops on one that holds anything", async () => {
    const installation = await Installation.create();
    let result = await installation.run(
      [TARGET, PROVED, "act_restore_audit_key && verify_restore_audit_key && echo NO-KEY"].join(
        "\n",
      ),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("NO-KEY");
    await writeFile(
      path.join(installation.work, "new/etc/restored/audit-key/signing-key.pem"),
      "a key\n",
    );
    result = await installation.run(
      [TARGET, PROVED, "verify_restore_audit_key || echo UNVERIFIED", "act_restore_audit_key"].join(
        "\n",
      ),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("UNVERIFIED");
    expect(result.output).toContain(
      "audit-key is not empty: a proof restore never holds an audit signing key.",
    );
    // Whatever an entry's name, even line breaks alone, which a captured `ls` listing loses.
    await rm(path.join(installation.work, "new/etc/restored/audit-key/signing-key.pem"));
    for (const name of ["\n", "\n\n", " "]) {
      const file = path.join(installation.work, "new/etc/restored/audit-key", name);
      await writeFile(file, "a key\n");
      result = await installation.run(
        [
          TARGET,
          PROVED,
          "verify_restore_audit_key || echo UNVERIFIED",
          "act_restore_audit_key",
        ].join("\n"),
      );
      expect(result.code, JSON.stringify(name)).toBe(1);
      expect(result.output, JSON.stringify(name)).toContain("UNVERIFIED");
      expect(result.output, JSON.stringify(name)).toContain(
        "audit-key is not empty: a proof restore never holds an audit signing key.",
      );
      await rm(file);
    }
  });
});

describe("restore: every anchors copy, read with R′ while the share is mounted", () => {
  // Two copies, listed newest first: each is read once, oldest first.
  const LISTING = JSON.stringify([
    {
      time: "2026-12-08T02:10:00.5Z",
      tree: "c3".repeat(32),
      paths: ["/audit"],
      hostname: "church-server",
      tags: ["ekklesia-anchor"],
      id: NEWER,
      short_id: NEWER.slice(0, 8),
    },
    {
      time: "2026-12-08T01:05:00.25Z",
      tree: "d4".repeat(32),
      paths: ["/audit"],
      hostname: "church-server",
      tags: ["ekklesia-anchor"],
      id: OLDER,
      short_id: OLDER.slice(0, 8),
    },
  ]);
  const RESTIC = [
    'restore_restic() { printf "%s\\n" "$*" >>"$WORK/restic-calls"; shift 2',
    '  case "$1" in',
    '  snapshots) [[ -z "${WRONG_KEY-}" ]] || return 12; cat "$WORK/listing" ;;',
    '  dump) [[ "$2" != "${FAILING-}" ]] || { printf "partial"; return 1; }; printf "{\\"copy\\":\\"%s\\"}\\n" "$2" ;;',
    "  esac",
    "}",
    // backup-runs.mjs itself, as restore_runs runs it in the pinned Node image (whose command line
    // installer-restore.test.ts checks): the listing read whole, or refused.
    `restore_runs() { printf "%s\\n" "$*" >>"$WORK/runs-calls"; node ${JSON.stringify(path.join(repositoryRoot, "deploy/scripts/backup-runs.mjs"))} "$@"; }`,
  ].join("\n");

  async function anchorsRepository(installation: Installation): Promise<void> {
    const repository = path.join(
      installation.work,
      "state-root/.restore/restored/ekklesia-backups/church-server-anchors/ekklesia",
    );
    await mkdir(repository, { recursive: true });
    await writeFile(path.join(repository, "config"), "config\n");
    await writeFile(path.join(installation.work, "listing"), LISTING);
  }

  it("reads each copy once, oldest first, with R′ alone, into the instance's own directory", async () => {
    const installation = await Installation.create();
    await anchorsRepository(installation);
    const result = await installation.run(
      [
        TARGET,
        RESTIC,
        "act_restore_anchors && verify_restore_anchors && echo ANCHORS-VERIFIED",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("ANCHORS-VERIFIED");
    expect(result.output).toContain("2 copies in the anchors repository, read with R′");
    expect(result.output).toContain("2 of 2 read");
    expect(result.output).not.toContain(R_PRIME);
    expect(await installation.lines("restic-calls")).toEqual([
      `${R_PRIME} church-server-anchors snapshots --json --host church-server --tag ekklesia-anchor`,
      `${R_PRIME} church-server-anchors dump ${OLDER} /audit/checkpoints.json`,
      `${R_PRIME} church-server-anchors dump ${NEWER} /audit/checkpoints.json`,
    ]);
    expect(await installation.lines("runs-calls")).toEqual(["anchors church-server"]);
    const directory = "new/state/restored/restore-anchors";
    // The inventory: each copy's whole id and the digest of the bytes kept, oldest first.
    expect(await installation.read(`${directory}/copies`)).toBe(inventory([OLDER, NEWER]));
    expect(await installation.read(`${directory}/${OLDER}.json`)).toBe(copyContent(OLDER));
    expect(await installation.mode(`${directory}/${NEWER}.json`)).toBe("644");
  });

  it("continues an interrupted read without reading a copy twice", async () => {
    const installation = await Installation.create();
    await anchorsRepository(installation);
    let result = await installation.run(
      [TARGET, RESTIC, `FAILING=${NEWER}`, "act_restore_anchors"].join("\n"),
    );
    expect(result.code).toBe(1);
    result = await installation.run([TARGET, RESTIC, "act_restore_anchors"].join("\n"));
    expect(result.code, result.output).toBe(0);
    const dumps = (await installation.lines("restic-calls")).filter((call) =>
      call.includes(" dump "),
    );
    expect(dumps).toEqual([
      `${R_PRIME} church-server-anchors dump ${OLDER} /audit/checkpoints.json`,
      `${R_PRIME} church-server-anchors dump ${NEWER} /audit/checkpoints.json`,
      `${R_PRIME} church-server-anchors dump ${NEWER} /audit/checkpoints.json`,
    ]);
  });

  it("recovers a step interrupted after its inventory was written, reading nothing again, unless the evidence changed", async () => {
    const installation = await Installation.create();
    await anchorsRepository(installation);
    const STEP = [
      TARGET,
      RESTIC,
      "write_record() { :; }",
      'step_number=15; step_total=19; run_step restore-anchors "every copy" && echo STEP-DONE',
    ].join("\n");
    // Killed at the step's `after` fault point: the inventory is written, the step not recorded.
    let result = await installation.run(
      [
        TARGET,
        RESTIC,
        "export EKKLESIA_INSTALL_FAULT=restore-anchors:after",
        'step_number=15; step_total=19; run_step restore-anchors "every copy"',
      ].join("\n"),
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("fault injected at restore-anchors:after");
    const directory = path.join(installation.work, "new/state/restored/restore-anchors");
    expect(await readFile(path.join(directory, "copies"), "utf8")).toBe(inventory([OLDER, NEWER]));
    expect(await installation.lines("restic-calls")).toHaveLength(3);

    // Continued: the inventory verifies, so the step is done with nothing listed or read again.
    result = await installation.run(STEP);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("==> [16/19] restore-anchors: every copy");
    expect(result.output).toContain(
      "The 2 anchors copies read before the restore was interrupted still match their inventory: none is read again.",
    );
    expect(result.output).toContain("STEP-DONE");
    expect(await installation.lines("restic-calls")).toHaveLength(3);
    expect(await readFile(path.join(directory, "copies"), "utf8")).toBe(inventory([OLDER, NEWER]));
    result = await installation.run(STEP);
    expect(result.output).toContain("==> [16/19] restore-anchors: done, and verified again");
  });

  it("never reads over an inventory whose copies changed, or that a saved check was not made against", async () => {
    for (const change of ["bytes", "check"] as const) {
      const installation = await Installation.create();
      await anchorsRepository(installation);
      let result = await installation.run([TARGET, RESTIC, "act_restore_anchors"].join("\n"));
      expect(result.code, result.output).toBe(0);
      const directory = path.join(installation.work, "new/state/restored/restore-anchors");
      if (change === "bytes") {
        await writeFile(path.join(directory, `${NEWER}.json`), '{"copy":"changed"}\n');
      } else {
        await writeFile(
          path.join(installation.work, "new/state/restored/restore-check"),
          `result=verified\nanchors=1\ngaps=0\nevidence=${digest(inventory([NEWER]))}\nat=2026-12-08T03:10:00Z\n`,
        );
      }
      result = await installation.run([TARGET, RESTIC, "act_restore_anchors"].join("\n"));
      expect(result.code, change).toBe(1);
      expect(result.output, change).toContain(
        "no longer match the record of what was read from the share; the restore cannot be checked against them, and nothing of it was started.",
      );
      expect(await installation.lines("restic-calls"), change).toHaveLength(3);
    }
  });

  it("verifies every copy's bytes against the inventory, and the run's own copy in it", async () => {
    const installation = await Installation.create();
    await anchorsRepository(installation);
    const result = await installation.run([TARGET, RESTIC, "act_restore_anchors"].join("\n"));
    expect(result.code, result.output).toBe(0);
    const directory = path.join(installation.work, "new/state/restored/restore-anchors");
    const verify = async (settings: string): Promise<string> =>
      (
        await installation.run(
          [
            TARGET,
            settings,
            "if verify_restore_anchors; then echo VERIFIED; else echo UNVERIFIED; fi",
          ].join("\n"),
        )
      ).output.trim();
    expect(await verify("")).toBe("VERIFIED");
    expect(await verify(`restore_chosen[anchors-snapshot]=${OLDER}`)).toBe("VERIFIED");
    // The run's own copy not among those read.
    expect(await verify(`restore_chosen[anchors-snapshot]=${"e5".repeat(32)}`)).toBe("UNVERIFIED");
    // A copy's bytes changed, or gone.
    await writeFile(path.join(directory, `${NEWER}.json`), '{"copy":"changed"}\n');
    expect(await verify("")).toBe("UNVERIFIED");
    await rm(path.join(directory, `${NEWER}.json`));
    expect(await verify("")).toBe("UNVERIFIED");
    // An empty inventory is no evidence.
    await writeFile(path.join(directory, "copies"), "");
    expect(await verify("")).toBe("UNVERIFIED");
  });

  it("stops on a copy it cannot read, keeping no part of it, and on a key that does not open the repository", async () => {
    const installation = await Installation.create();
    await anchorsRepository(installation);
    let result = await installation.run(
      [TARGET, RESTIC, `FAILING=${NEWER}`, "act_restore_anchors"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `anchors copy ${NEWER.slice(0, 12)} could not be read from the share; nothing of the restore was started.`,
    );
    const directory = "new/state/restored/restore-anchors";
    expect(await installation.exists(`${directory}/${NEWER}.json`)).toBe(false);
    expect(await installation.exists(`${directory}/.${NEWER}.json.part`)).toBe(false);
    expect(await installation.exists(`${directory}/copies`)).toBe(false);
    result = await installation.run(
      [TARGET, RESTIC, "verify_restore_anchors || echo UNVERIFIED"].join("\n"),
    );
    expect(result.output).toContain("UNVERIFIED");

    result = await installation.run(
      [TARGET, RESTIC, "WRONG_KEY=1", "act_restore_anchors"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("R′ does not open the anchors repository on the share.");
  });

  it("never reads a listing it cannot read whole, or a copy that is not tagged as one", async () => {
    const whole = JSON.parse(LISTING) as Record<string, unknown>[];
    for (const [listing, why] of [
      ["[", "truncated"],
      ['{"time":"2026-12-08T02:10:00Z","id":"' + NEWER + '"}', "not an array"],
      [JSON.stringify([{ ...whole[0], tree: undefined }, whole[1]]), "a copy without its tree"],
      [JSON.stringify([whole[0], { ...whole[1], tags: ["ekklesia-run=x"] }]), "an untagged copy"],
      [JSON.stringify([whole[0], whole[0]]), "a copy listed twice"],
    ] as const) {
      const installation = await Installation.create();
      await anchorsRepository(installation);
      await writeFile(path.join(installation.work, "listing"), listing);
      const result = await installation.run([TARGET, RESTIC, "act_restore_anchors"].join("\n"));
      expect(result.code, why).toBe(1);
      expect(result.output, why).toContain(
        "the anchors repository's copies could not be read whole; nothing of the restore was started.",
      );
      expect(await installation.lines("restic-calls"), why).toHaveLength(1);
      expect(await installation.exists("new/state/restored/restore-anchors/copies"), why).toBe(
        false,
      );
    }
  });

  it("stops before any check without evidence: no anchors repository, no copy, or not the run's own", async () => {
    // No anchors repository on the share.
    let installation = await Installation.create();
    let result = await installation.run([TARGET, RESTIC, "act_restore_anchors"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the share holds no anchors repository for church-server, so run ${RUN}'s audit history cannot be checked against any anchor (ADR 0102 §15); nothing of the restore was started.`,
    );
    expect(await installation.exists("restic-calls")).toBe(false);
    expect(await installation.exists("new/state/restored/restore-anchors/copies")).toBe(false);

    // A repository that holds no copy yet.
    installation = await Installation.create();
    await anchorsRepository(installation);
    await writeFile(path.join(installation.work, "listing"), "[]");
    result = await installation.run([TARGET, RESTIC, "act_restore_anchors"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the anchors repository holds no copy yet, so run ${RUN}'s audit history cannot be checked against any anchor (ADR 0102 §15); nothing of the restore was started.`,
    );
    expect(await installation.lines("restic-calls")).toHaveLength(1);
    expect(await installation.exists("new/state/restored/restore-anchors/copies")).toBe(false);

    // Copies, but not the one the run's manifest names; with it, the restore goes on.
    const own = "e5".repeat(32);
    installation = await Installation.create();
    await anchorsRepository(installation);
    result = await installation.run(
      [TARGET, RESTIC, `restore_chosen[anchors-snapshot]=${own}`, "act_restore_anchors"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `the anchors copy run ${RUN}'s manifest names (e5e5e5e5) is not in the anchors repository, so its audit history cannot be checked against the anchor taken with it (ADR 0102 §15); nothing of the restore was started.`,
    );
    expect(await installation.lines("restic-calls")).toHaveLength(1);
    result = await installation.run(
      [
        TARGET,
        RESTIC,
        `restore_chosen[anchors-snapshot]=${OLDER}`,
        "act_restore_anchors && verify_restore_anchors && echo OWN-READ",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("OWN-READ");
  });
});

describe("restore: the check against every anchors copy (§15 steps 6 to 8)", () => {
  const COMPOSE = [
    'compose() { printf "%s\\n" "$*" >>"$WORK/compose-calls"',
    '  case "$*" in',
    '  *" migrate node core/dist/cli/audit-verify.js --restore-check"*) cat "$WORK/verify-output"; return "$(cat "$WORK/verify-status")" ;;',
    '  *" --entrypoint sh audit -ec "*) cat "$WORK/acknowledge-output"; return "$(cat "$WORK/acknowledge-status" 2>/dev/null || echo 0)" ;;',
    "  *) return 9 ;;",
    "  esac",
    "}",
  ].join("\n");

  async function checked(
    verifyOutput: string[],
    verifyStatus: number,
    options: { acknowledged?: string[]; acknowledgeStatus?: number; copies?: string[] } = {},
  ): Promise<{ installation: Installation; code: number | null; output: string }> {
    const installation = await Installation.create();
    await recordInProgress(installation);
    const directory = path.join(installation.work, "new/state/restored/restore-anchors");
    await mkdir(directory, { recursive: true });
    const copies = options.copies ?? [OLDER, NEWER];
    for (const id of copies) await writeFile(path.join(directory, `${id}.json`), copyContent(id));
    await writeFile(path.join(directory, "copies"), inventory(copies));
    await writeFile(path.join(installation.work, "verify-output"), `${verifyOutput.join("\n")}\n`);
    await writeFile(path.join(installation.work, "verify-status"), `${verifyStatus}\n`);
    if (options.acknowledged !== undefined) {
      await writeFile(
        path.join(installation.work, "acknowledge-output"),
        `${options.acknowledged.join("\n")}\n`,
      );
      await writeFile(
        path.join(installation.work, "acknowledge-status"),
        `${options.acknowledgeStatus ?? 0}\n`,
      );
    }
    const result = await installation.run(
      [TARGET, COMPOSE, "act_restore_check && verify_restore_check && echo CHECK-VERIFIED"].join(
        "\n",
      ),
    );
    return { installation, ...result };
  }

  const verifyArguments = `run --rm --no-deps -T --volume __WORK__/new/state/restored/restore-anchors:${ANCHORS}:ro migrate node core/dist/cli/audit-verify.js --restore-check --anchors ${ANCHORS}/${OLDER}.json ${ANCHORS}/${NEWER}.json`;

  const acknowledgeCall = async (installation: Installation) =>
    (await readFile(path.join(installation.work, "compose-calls"), "utf8"))
      .split("run --rm --no-deps -T --volume")
      .at(-1);

  it("proceeds on a verified history, against every copy, with nothing to acknowledge", async () => {
    const { installation, code, output } = await checked(
      [
        "Audit verification: ...",
        "  Restore classification: VERIFIED. The anchors given agree with every link through sequence 41, the restored head.",
        "Restore check: verified",
      ],
      0,
      {
        acknowledged: [
          "No restore gap is acknowledged in the database only: every acknowledged one is marked on this host. Nothing was recorded.",
        ],
      },
    );
    expect(code, output).toBe(0);
    expect(output).toContain("CHECK-VERIFIED");
    expect(output).toContain(
      "    VERIFIED. The anchors given agree with every link through sequence 41",
    );
    expect(output).not.toContain("Acknowledging the");
    expect(output).not.toContain("Acknowledged again");
    const calls = await installation.lines("compose-calls");
    expect(calls[0]).toBe(verifyArguments.replace("__WORK__", installation.work));
    // The one call in the audit service still looks for an earlier restore's acknowledgement this
    // host has no marker of (#240), with no gap of its own to acknowledge.
    const acknowledge = await acknowledgeCall(installation);
    expect(acknowledge).toContain(
      ` ${installation.work}/new/state/restored/restore-anchors:${ANCHORS}:ro --entrypoint sh audit -ec `,
    );
    expect(acknowledge).toContain(
      'node core/dist/cli/audit-acknowledge-gap.js --acknowledged-elsewhere --reason restored-from-backup --operator "$operator" "$@"',
    );
    expect(acknowledge?.trimEnd()).toMatch(
      new RegExp(
        ` sh ekklesia-install restore of run ${RUN} 0 --anchors ${ANCHORS}/${OLDER}\\.json ${ANCHORS}/${NEWER}\\.json$`,
        "u",
      ),
    );
    expect(await installation.read("new/state/restored/restore-check")).toMatch(
      new RegExp(
        `^result=verified\\nanchors=2\\ngaps=0\\nevidence=${digest(inventory([OLDER, NEWER]))}\\nat=\\S+\\n$`,
        "u",
      ),
    );
    expect(await installation.read("new/state/restored/logs/restore-check.log")).toContain(
      "Restore check: verified",
    );
    expect(await installation.read("new/state/restored/restore")).toContain("result=in-progress\n");
  });

  it("acknowledges an expected truncation's every gap in the audit service, each checked against its anchor", async () => {
    const { installation, code, output } = await checked(
      [
        `  Restore gap recorded: audit.restore.detected ${GAP_ONE}, for ${NEWER.slice(0, 12)}.json.`,
        `  Restore gap recorded: audit.restore.detected ${GAP_TWO}, for ${OLDER.slice(0, 12)}.json.`,
        "  Restore classification: EXPECTED TRUNCATION. An anchor holds links 42 to 57, which the restored database lacks.",
        "Restore check: expected-truncation",
      ],
      0,
      {
        acknowledged: [
          `Recorded audit.gap.acknowledge 1 for ${GAP_ONE}.`,
          "  Checked: the anchor matches the database at 3 checkpoint(s) through sequence 41, at or before the head 41; what it holds after the head is the expected truncation.",
          `Recorded audit.gap.acknowledge 2 for ${GAP_TWO}.`,
          "  Checked: the anchor holds nothing at or before the head 41, so no disagreement was observed, but no matching history was verified either.",
        ],
      },
    );
    expect(code, output).toBe(0);
    expect(output).toContain("CHECK-VERIFIED");
    expect(output).toContain("Acknowledging the 2 restore gap(s) in the audit service");
    const calls = await installation.lines("compose-calls");
    expect(calls[0]).toBe(verifyArguments.replace("__WORK__", installation.work));
    const acknowledge = await acknowledgeCall(installation);
    expect(acknowledge).toContain(
      ` ${installation.work}/new/state/restored/restore-anchors:${ANCHORS}:ro --entrypoint sh audit -ec `,
    );
    expect(acknowledge).toContain(
      'node core/dist/cli/audit-acknowledge-gap.js --record "$record" --reason restored-from-backup',
    );
    expect(acknowledge?.trimEnd()).toMatch(
      new RegExp(
        ` sh ekklesia-install restore of run ${RUN} 2 ${GAP_ONE} ${GAP_TWO} --anchors ${ANCHORS}/${OLDER}\\.json ${ANCHORS}/${NEWER}\\.json$`,
        "u",
      ),
    );
    // Its own gaps first, then the earlier restores' acknowledgements in the same service (#240).
    expect(acknowledge).toMatch(
      /--record "\$record" --reason restored-from-backup --operator "\$operator" "\$@"\n\s+done\n\s+node core\/dist\/cli\/audit-acknowledge-gap\.js --acknowledged-elsewhere --reason restored-from-backup /u,
    );
    expect(await installation.read("new/state/restored/restore-check")).toMatch(
      new RegExp(
        `^result=expected-truncation\\nanchors=2\\ngaps=2\\nevidence=${digest(inventory([OLDER, NEWER]))}\\nat=\\S+\\n$`,
        "u",
      ),
    );
  });

  it("goes no further when a gap is not acknowledged, or not checked against its anchor", async () => {
    for (const [acknowledged, status] of [
      [
        [
          `Recorded audit.gap.acknowledge 1 for ${GAP_ONE}.`,
          "  Checked: the anchor matches the database at 3 checkpoint(s) through sequence 41.",
        ],
        1,
      ],
      [
        [
          `Recorded audit.gap.acknowledge 1 for ${GAP_ONE}.`,
          "  Checked: the anchor matches the database at 3 checkpoint(s) through sequence 41.",
          `Recorded audit.gap.acknowledge 2 for ${GAP_TWO}.`,
          "  Not checked against the gap's anchor: no file here or given is that anchor.",
        ],
        0,
      ],
    ] as const) {
      const { installation, code, output } = await checked(
        [
          `  Restore gap recorded: audit.restore.detected ${GAP_ONE}, for a.json.`,
          `  Restore gap recorded: audit.restore.detected ${GAP_TWO}, for b.json.`,
          "Restore check: expected-truncation",
        ],
        0,
        { acknowledged: [...acknowledged], acknowledgeStatus: status },
      );
      expect(code, output).toBe(1);
      expect(output).toContain(
        "the restore gaps could not all be acknowledged, each checked against its anchor",
      );
      expect(output).toContain("nothing of the restore was started. Run the restore again");
      expect(await installation.exists("new/state/restored/restore-check")).toBe(false);
      expect(await installation.read("new/state/restored/restore")).toContain(
        "result=in-progress\n",
      );
    }
  });

  it("acknowledges again on this host, each checked, the gaps an earlier restore acknowledged that a backup carries in the database only (#240)", async () => {
    const { installation, code, output } = await checked(
      [
        "  Restore classification: UNANCHORED TAIL. Verified through sequence 42; the links after it, through 46, were written after the newest anchor, and are reported, not verified. Nothing disagrees.",
        "Restore check: unanchored-tail",
      ],
      0,
      {
        acknowledged: [
          `Left for an operator: audit.restore.detected ${GAP_TWO}, acknowledged in the database as investigated, not only as restored-from-backup. It is not acknowledged again here, and Doctor reports it until an operator acknowledges it in the audit service.`,
          "1 restore gap(s) acknowledged in the database only as restored-from-backup, none of them marked on this host: each is acknowledged again here, checked against its anchor.",
          `audit.restore.detected ${GAP_ONE}:`,
          `Recorded audit.gap.acknowledge 0b0c0d0e-1f20-4a3b-8c4d-5e6f7a8b9c0d for ${GAP_ONE}.`,
          "  Marked on this host as well. Nothing was erased: the missing range stays reported by pnpm audit:verify.",
          "  Checked: the anchor matches the database at 4 checkpoint(s) through sequence 5, at or before the head 5; what it holds after the head is the expected truncation.",
        ],
      },
    );
    expect(code, output).toBe(0);
    expect(output).toContain("CHECK-VERIFIED");
    expect(output).toContain(
      "    Acknowledged again in the audit service: 1 restore gap(s) an earlier restore acknowledged, which a backup carries in the database but not on this host, each checked against its anchor among the same copies (#240).",
    );
    expect(output).not.toContain("Acknowledging the");
    // One an operator acknowledged otherwise is named, never made again for them.
    expect(output).toContain(
      `    Left for an operator: audit.restore.detected ${GAP_TWO}, acknowledged in the database as investigated`,
    );
    expect(await installation.read("new/state/restored/logs/restore-acknowledge.log")).toContain(
      `Recorded audit.gap.acknowledge 0b0c0d0e-1f20-4a3b-8c4d-5e6f7a8b9c0d for ${GAP_ONE}.`,
    );
    // The result is the check's own: its gaps are only those it recorded.
    expect(await installation.read("new/state/restored/restore-check")).toMatch(
      /^result=unanchored-tail\nanchors=2\ngaps=0\n/u,
    );
  });

  it("goes no further when an earlier restore's acknowledgement cannot be made again here, checked against its anchor (#240)", async () => {
    for (const [acknowledged, status] of [
      // Refused by the audit service: its anchor is among none of the copies, or disagrees.
      [
        [
          "1 restore gap(s) acknowledged in the database only as restored-from-backup, none of them marked on this host: each is acknowledged again here, checked against its anchor.",
          `audit.restore.detected ${GAP_ONE}:`,
          "The restore gap's anchor does not show an expected truncation.",
        ],
        1,
      ],
      // Recorded with no check: never counted.
      [
        [
          `Recorded audit.gap.acknowledge 1 for ${GAP_ONE}.`,
          "  Not checked against the gap's anchor: no file here or given is that anchor.",
        ],
        0,
      ],
      // One of two checked.
      [
        [
          `Recorded audit.gap.acknowledge 1 for ${GAP_ONE}.`,
          "  Checked: the anchor matches the database at 3 checkpoint(s) through sequence 41.",
          `Recorded audit.gap.acknowledge 2 for ${GAP_TWO}.`,
        ],
        0,
      ],
    ] as const) {
      const { installation, code, output } = await checked(
        [
          "  Restore classification: VERIFIED. The anchors given agree with every link through sequence 41, the restored head.",
          "Restore check: verified",
        ],
        0,
        { acknowledged: [...acknowledged], acknowledgeStatus: status },
      );
      expect(code, output).toBe(1);
      expect(output).toContain(
        "the restore gaps could not all be acknowledged, each checked against its anchor",
      );
      expect(output).toContain("nothing of the restore was started. Run the restore again");
      expect(await installation.exists("new/state/restored/restore-check")).toBe(false);
      expect(await installation.read("new/state/restored/restore")).toContain(
        "result=in-progress\n",
      );
    }
  });

  it("stops for good where the history does not agree with the anchors, and offers no acknowledgement", async () => {
    const { installation, code, output } = await checked(
      [
        `  Restore gap recorded: audit.restore.detected ${GAP_ONE}, for b.json.`,
        "  Restore classification: STOP. The restore must not proceed, and stays isolated:",
        "    2 checkpoint(s) in b.json disagree with the restored database at or before sequence 41, its head: the restored history is not the history the anchor saw.",
        "    a.json holds a checkpoint whose signature fails against a trusted key: forged or damaged evidence.",
        "Restore check: stop",
      ],
      1,
    );
    expect(code).toBe(1);
    expect(output).toContain("does not agree with the anchors (above; the whole report is in");
    expect(output).toContain(
      "nothing of it was started, it never will be, and no acknowledgement is offered (ADR 0102 §15)",
    );
    expect(output).toContain("      2 checkpoint(s) in b.json disagree");
    expect(output).not.toContain("Restore check: stop\n");
    expect(await installation.lines("compose-calls")).toHaveLength(1);
    const record = (await installation.read("new/state/restored/restore")) ?? "";
    expect(record).toContain("result=stopped\n");
    expect(record).toContain(
      "reason=2 checkpoint(s) in b.json disagree with the restored database at or before sequence 41, its head: the restored history is not the history the anchor saw. a.json holds a checkpoint whose signature fails against a trusted key: forged or damaged evidence.\n",
    );
    expect(await installation.exists("new/state/restored/restore-check")).toBe(false);
  });

  it("checks again, recording nothing, when the check itself could not run", async () => {
    for (const [lines, status] of [
      [["The security audit could not be verified."], 1],
      [["  Restore classification: VERIFIED.", "Restore check: verified"], 1],
      [["Restore check: verified"], 7],
    ] as const) {
      const { installation, code, output } = await checked([...lines], status);
      expect(code).toBe(1);
      expect(output).toContain(
        "audit history could not be compared with the anchors (the report is in",
      );
      expect(output).toContain("Run the restore again to check it again.");
      expect(await installation.read("new/state/restored/restore")).toContain(
        "result=in-progress\n",
      );
    }
  });

  it("finds gaps only with an expected truncation, and gives no anchors when the share held none", async () => {
    let { code, output } = await checked(
      [
        `  Restore gap recorded: audit.restore.detected ${GAP_ONE}, for b.json.`,
        "Restore check: verified",
      ],
      0,
    );
    expect(code).toBe(1);
    expect(output).toContain("the check found verified, yet named 1 restore gap(s)");
    ({ code, output } = await checked(["Restore check: expected-truncation"], 0));
    expect(code).toBe(1);
    expect(output).toContain("the check found the expected truncation, but named no restore gap");

    // No inventory to check against: refused before any check runs.
    const none = await checked(["Restore check: verified"], 0, { copies: [] });
    expect(none.code).toBe(1);
    expect(none.output).toContain("do not match the record of what was read from the share");
    expect(await none.installation.exists("compose-calls")).toBe(false);
  });

  it("relies on a saved check only while the evidence is what it checked: interrupted before startup, changed evidence stops the restore", async () => {
    const { installation, code, output } = await checked(
      [
        "  Restore classification: VERIFIED. The anchors given agree with every link.",
        "Restore check: verified",
      ],
      0,
    );
    expect(code, output).toBe(0);
    const directory = path.join(installation.work, "new/state/restored/restore-anchors");
    // The check done and its step recorded, as a run interrupted before its services leaves it; the
    // services are never started below.
    const RESUME = [
      TARGET,
      COMPOSE,
      "write_record() { :; }; act_services() { echo SERVICES-STARTED; }",
      "inputs_services() { echo services; }; verify_services() { :; }",
      'mark_step restore-check "$(inputs_restore_check)"',
      'step_number=16; step_total=19; restore_isolated() { run_step restore-check "the check" && run_step services "the services"; }',
      "restore_isolated",
    ].join("\n");
    const calls = (await installation.lines("compose-calls")).length;

    // A copy's bytes changed since the check.
    await writeFile(path.join(directory, `${NEWER}.json`), '{"copy":"changed"}\n');
    let result = await installation.run(RESUME);
    expect(result.code).toBe(1);
    expect(result.output).toContain("==> [17/19] restore-check: the check");
    expect(result.output).toContain(
      "do not match the record of what was read from the share; nothing of the restore was started.",
    );
    expect(result.output).not.toContain("SERVICES-STARTED");
    await writeFile(path.join(directory, `${NEWER}.json`), copyContent(NEWER));

    // The inventory shortened since the check: every copy left still matches, but not what it checked.
    await writeFile(path.join(directory, "copies"), inventory([NEWER]));
    result = await installation.run(RESUME);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `run ${RUN}'s check was made against other anchors evidence than instance restored now keeps`,
    );
    expect(result.output).not.toContain("SERVICES-STARTED");
    expect(await installation.lines("compose-calls")).toHaveLength(calls);

    // The evidence as checked: the check is verified again, never run again, and the services start.
    await writeFile(path.join(directory, "copies"), inventory([OLDER, NEWER]));
    result = await installation.run(RESUME);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("==> [17/19] restore-check: done, and verified again");
    expect(result.output).toContain("SERVICES-STARTED");
    expect(await installation.lines("compose-calls")).toHaveLength(calls);
  });
});

describe("restore: started isolated, once the share is unmounted (§15 steps 7 to 9)", () => {
  it("forgets R, R′ and K, removes what it staged and unmounts the share before anything starts", async () => {
    const installation = await Installation.create();
    const STUBS = [
      "fault_point() { :; }; pinned_restic_image() { echo restic; }",
      'restore_key() { restore_key_value="KEY-$1"; }',
      `restore_key_line() { restore_line_fingerprint=${FINGERPRINT}; }`,
      "restore_choose_run() { :; }; restore_read_anchors() { :; }",
      'restore_now() { echo "NOW ${restore_r} ${restore_r_prime} ${restore_k} ${restore_line_fingerprint:0:4}"; }',
      'restore_cleanup() { echo CLEANUP; [[ -z "${CLEANUP_FAILS-}" ]]; }',
      // Only the mount this restore made, as at its end.
      'restore_release() { echo "UNMOUNT [${restore_r}${restore_r_prime}${restore_k}]"; [[ -z "${UNMOUNT_FAILS-}" ]]; }',
      'restore_isolated() { echo "ISOLATED [${restore_r}${restore_r_prime}${restore_k}]"; }',
    ].join("\n");
    let result = await installation.run([TARGET, STUBS, "restore_mounted"].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output.split("\n").filter((line) => /^[A-Z]+ /u.test(line))).toEqual([
      "NOW KEY-R KEY-R′ KEY-K c3c3",
      "UNMOUNT []",
      "ISOLATED []",
    ]);
    expect(result.output.indexOf("CLEANUP")).toBeLessThan(result.output.indexOf("UNMOUNT"));
    result = await installation.run(
      [TARGET, STUBS, "UNMOUNT_FAILS=1", "restore_mounted"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the backup share could not be unmounted, so nothing of the restore was started.",
    );
    expect(result.output).not.toContain("ISOLATED");
    // What it staged (the run's files, the storage identity) not all removed: nothing starts either.
    result = await installation.run(
      [TARGET, STUBS, "CLEANUP_FAILS=1", "restore_mounted"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "what the restore staged could not all be removed (above), so nothing of the restore was started.",
    );
    expect(result.output).not.toContain("UNMOUNT");
    expect(result.output).not.toContain("ISOLATED");
  });

  it("checks, starts every service, runs Doctor, and records the proof, isolated for good", async () => {
    const installation = await Installation.create();
    await recordInProgress(installation);
    await writeFile(
      path.join(installation.work, "new/state/restored/restore-check"),
      "result=expected-truncation\nanchors=7\ngaps=2\nat=2026-12-08T03:10:00Z\n",
    );
    await writeFile(
      path.join(installation.work, "new/state/restored/restore-key"),
      `fingerprint=${FINGERPRINT}\nsnapshot=${"d4".repeat(32)}\nat=2026-12-08T03:01:00Z\n`,
    );
    const STUBS = [
      'run_step() { echo "STEP $1 [${doctor_refusal_note}]"; }',
      "inspect_and_report_storage_encryption() { :; }; write_record() { :; }",
      "storage_encryption_rendered() { :; }; rendered_value() { echo not-confirmed; }",
      'storage_inspection_file() { printf "%s/inspection" "$WORK"; }; echo "format 2026-12-08T03:11:00Z" >"$WORK/inspection"',
    ].join("\n");
    const result = await installation.run([TARGET, STUBS, "restore_isolated"].join("\n"));
    expect(result.code, result.output).toBe(0);
    expect(result.output.split("\n").filter((line) => line.startsWith("STEP "))).toEqual([
      "STEP restore-check [: the restore stays isolated, and running it again checks again]",
      "STEP services [: the restore stays isolated, and running it again checks again]",
      "STEP doctor [: the restore stays isolated, and running it again checks again]",
    ]);
    expect(result.output).toContain(
      "checked against all 7 anchors copies: it agrees with the anchors, which also hold what was written after the run (the expected truncation, acknowledged); the keys repository's copy of its signing key proved by its fingerprint; and Doctor reports READY.",
    );
    expect(result.output).toContain("A proof restore never leaves isolation");
    expect(result.output).toContain(`Proved: run ${RUN}`);
    expect(await installation.read("new/state/restored/restore")).toMatch(
      new RegExp(
        `^mode=proof\\nrun=${RUN}\\ninstallation=${INSTALLATION}\\ncomputer=church-server\\nresult=proved\\nat=\\S+\\nchecked=expected-truncation\\nanchors=7\\nkey=${FINGERPRINT}\\nwipe=once the proof is accepted: ekklesia-install discard --instance restored\\n$`,
        "u",
      ),
    );
    expect(await installation.read("new/state/restored/history")).toMatch(/^restore \S+\n$/u);
  });

  it("says Doctor's refusal keeps the restore isolated", async () => {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "new/state/restored/audit"), { recursive: true });
    await writeFile(
      path.join(installation.work, "new/state/restored/audit/checkpoints.json"),
      "{}\n",
    );
    const result = await installation.run(
      [
        TARGET,
        'compose() { echo "Result: NOT READY"; return 1; }',
        'doctor_refusal_note=": the restore stays isolated, and running it again checks again"',
        "act_doctor",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "Doctor did not pass the checks an installation needs (database.roles,database.privileges,database.owner-rights,audit.privileges,audit.worker): the restore stays isolated, and running it again checks again.",
    );
  });
});

describe("restore: a proof, stopped or proved", () => {
  async function recorded(lines: string): Promise<Installation> {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "new/state/restored/steps"), { recursive: true });
    await writeFile(
      path.join(installation.work, "new/state/restored/restore"),
      `mode=proof\nrun=${RUN}\ninstallation=${INSTALLATION}\n${lines}`,
    );
    return installation;
  }
  const STOPPED =
    "result=stopped\nat=2026-12-08T03:10:00Z\nreason=1 checkpoint(s) in b.json disagree with the restored database.\n";
  const PROVED = `result=proved\nat=2026-12-08T03:20:00Z\nchecked=verified\nanchors=3\nkey=${FINGERPRINT}\nwipe=once the proof is accepted: ekklesia-install discard --instance restored\n`;

  it("is never started by install or configure, never continued, and shows why", async () => {
    for (const [lines, refusal, resume, status] of [
      [
        STOPPED,
        "instance restored's restore from run 20261207T023005Z-3c3c3c3c stopped: its audit history does not agree with the anchors (1 checkpoint(s) in b.json disagree with the restored database.). It stays isolated",
        "A stopped restore is never continued: discard it, then restore a run whose history agrees with them.",
        "STOPPED, isolated; its audit history does not agree with the anchors",
      ],
      [
        PROVED,
        "instance restored is a proof restore of run 20261207T023005Z-3c3c3c3c: it never leaves isolation, and this command would start it outside isolation. Wipe it once the proof is accepted: ekklesia-install discard --instance restored. Nothing was changed.",
        "instance restored was already restored from run 20261207T023005Z-3c3c3c3c; it is never restored again.",
        "proved 2026-12-08T03:20:00Z, checked verified against 3 anchors copies, the signing key's copy proved (fingerprint c3c3c3c3c3c3c3c3…); isolated for good. Wipe it once the proof is accepted",
      ],
    ] as const) {
      const installation = await recorded(lines);
      let result = await installation.run(
        [TARGET, `install_id=${INSTALLATION}`, "refuse_restored_instance"].join("\n"),
      );
      expect(result.code).toBe(1);
      expect(result.output).toContain(refusal);
      result = await installation.run(
        [
          TARGET,
          `installation_id() { printf '%s' ${INSTALLATION}; }; list_project_resources() { :; }`,
          'restore_run=""',
          "restore_target_check",
        ].join("\n"),
      );
      expect(result.code).toBe(1);
      expect(result.output).toContain(resume);
      result = await installation.run([TARGET, "restore_status"].join("\n"));
      expect(result.output).toContain(`Restore:       proof restore of run ${RUN}: ${status}`);
    }
  });

  it("is a copy discard removes with its Accounts; no other installation is", async () => {
    let installation = await recorded(PROVED);
    let result = await installation.run(
      [TARGET, "proof_restore_copy && echo PROOF-COPY"].join("\n"),
    );
    expect(result.output).toContain("PROOF-COPY");
    installation = await recorded(STOPPED);
    await writeFile(
      path.join(installation.work, "new/state/restored/restore"),
      `mode=takeover\nrun=${RUN}\ninstallation=${INSTALLATION}\nresult=in-progress\n`,
    );
    result = await installation.run([TARGET, "proof_restore_copy || echo NOT-A-COPY"].join("\n"));
    expect(result.output).toContain("NOT-A-COPY");
    // A takeover's is one until an install run takes it over: from then on it is the installation.
    for (const [mode, state, copy] of [
      ["takeover", "in-progress", true],
      ["takeover", "stopped", true],
      ["takeover", "verified", true],
      ["takeover", "taking-over", false],
      ["takeover", "taken-over", false],
      ["in-place", "stopped", false],
    ] as const) {
      await writeFile(
        path.join(installation.work, "new/state/restored/restore"),
        `mode=${mode}\nrun=${RUN}\ninstallation=${INSTALLATION}\nresult=${state}\n`,
      );
      result = await installation.run(
        [TARGET, "takeover_copy && echo COPY || echo KEPT"].join("\n"),
      );
      expect(result.output, `${mode} ${state}`).toContain(copy ? "COPY" : "KEPT");
    }
    const code = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const discard = code.slice(code.indexOf("command_discard() {"));
    expect(discard.indexOf("if takeover_copy; then")).toBeLessThan(
      discard.indexOf("start_account_fence"),
    );
    const present = discard.slice(discard.indexOf("accounts=present)"));
    expect(present.indexOf("if proof_restore_copy; then")).toBeLessThan(
      present.indexOf("It is never discarded (ADR 0102 §5)"),
    );
  });
});
