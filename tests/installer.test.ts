import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * The installer, deploy/ekklesia-install (ADR 0102 §3, slice S1). Its behaviour on Docker is proved by
 * scripts/test-installer.sh (CI `installer`); these hold what can be read from the files themselves,
 * and the refusals that happen before it needs root.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerPath = path.join(repositoryRoot, "deploy", "ekklesia-install");
const execFileAsync = promisify(execFile);

async function installer(): Promise<string> {
  return readFile(installerPath, "utf8");
}

/** The installer's own code: comments and blank lines removed. */
async function installerCode(): Promise<string> {
  return (await installer())
    .split("\n")
    .filter((line) => !/^\s*#/u.test(line) && line.trim() !== "")
    .join("\n");
}

async function run(args: readonly string[]): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("bash", [installerPath, ...args], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, output: (failure.stdout ?? "") + (failure.stderr ?? "") };
  }
}

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped). */
async function withInstaller(script: string): Promise<{ code: number; output: string }> {
  const work = await mkdtemp(path.join(tmpdir(), "ekklesia-installer-functions-"));
  const functions = path.join(work, "installer.sh");
  const lines = (await installer()).split("\n");
  while (lines.at(-1) === "") lines.pop();
  expect(lines.at(-1)).toBe('main "$@"');
  await writeFile(functions, `${lines.slice(0, -1).join("\n")}\n`);
  try {
    const { stdout, stderr } = await execFileAsync(
      "bash",
      ["-c", `source ${JSON.stringify(functions)}\nWORK=${JSON.stringify(work)}\n${script}`],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, output: (failure.stdout ?? "") + (failure.stderr ?? "") };
  }
}

async function answersFile(content: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "installer-test-"));
  const file = path.join(directory, "answers.env");
  await writeFile(file, content, { mode: 0o600 });
  return file;
}

describe("the installer adds no mechanism of its own (ADR 0102 §3)", () => {
  it("gives each of its functions a name of its own: a second one would take the first one's place", async () => {
    const names = [...(await installer()).matchAll(/^([a-z_][a-z0-9_]*)\(\)/gmu)].map(
      ([, name]) => name,
    );
    expect(names.length).toBeGreaterThan(1000);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it("runs only the reference deployment's scripts", async () => {
    const used = new Set(
      [...(await installer()).matchAll(/\$scripts_directory\/([a-z-]+\.sh)/gu)].map(
        (match) => match[1],
      ),
    );
    expect([...used].sort()).toEqual(
      [
        "account-fence.sh",
        "client-certificate.sh",
        "create-audit-key.sh",
        "database-state.sh",
        "gen-secrets.sh",
        "init-tls.sh",
        "isolate-cluster.sh",
        "module-tables.sh",
        "provision-database.sh",
        "remove-superuser-password.sh",
        "restore-database.sh",
        "server-certificate.sh",
        "set-aside-database.sh",
        "storage-encryption-report.sh",
        "storage-encryption.sh",
      ].sort(),
    );
  });

  it("holds no SQL: what it changes in the database goes through documented scripts", async () => {
    const code = await installerCode();
    expect(code).not.toMatch(
      /\b(?:SELECT|INSERT|UPDATE|DELETE|ALTER|REVOKE|GRANT|CREATE ROLE|DROP)\s/u,
    );
    expect(code).not.toMatch(/\bpsql\b/u);
  });

  it("never sources or evaluates the answers file, and passes no secret as an argument", async () => {
    const code = await installerCode();
    expect(code).not.toMatch(/\beval\b/u);
    expect(code).not.toMatch(/^\s*(?:source|\.)\s+"?\$/mu);
    // Values reach awk through its environment, never its arguments.
    expect(code).not.toMatch(/awk\s+-v/u);
  });

  it("requires the five Doctor checks ADR 0102 §6 names", async () => {
    // That each is a check Doctor reports is pinned in core/tests/doctor-requirements.test.ts.
    const gate = /readonly DOCTOR_GATE="([^"]+)"/u.exec(await installer())?.[1];
    expect(gate?.split(",")).toEqual([
      "database.roles",
      "database.privileges",
      "database.owner-rights",
      "audit.privileges",
      "audit.worker",
    ]);
  });

  it("gives every service in compose.yaml a default limit (owner decision B5)", async () => {
    const compose = parse(
      await readFile(path.join(repositoryRoot, "deploy", "compose.yaml"), "utf8"),
    );
    const services = Object.keys((compose as { services: Record<string, unknown> }).services);
    const block = /readonly DEFAULT_LIMITS=\(([\s\S]*?)\n\)/u.exec(await installer())?.[1] ?? "";
    const limited = [...block.matchAll(/"([a-z-]+) ([0-9.]+) ([0-9]+[MG])"/gu)].map(
      (match) => match[1],
    );
    expect(limited.sort()).toEqual(services.sort());
  });

  it("builds exactly the verified commit, in a limited builder, labelled with its composition (S2a)", async () => {
    const code = await installerCode();
    // An archive of the commit, never the working tree.
    expect(code).toContain('archive --format=tar "$source_revision"');
    expect(code).toContain('--label "org.ekklesia.build=${composition_kind}"');
    expect(code).toContain('--build-arg "REVISION=${source_revision}"');
    // Only a release states a version.
    expect(code).toContain('version_args=(--build-arg "VERSION=${release_version}"');
    // The builder is a container with limits and the installer's mark, its digest pinned.
    expect(code).toMatch(/readonly BUILDKIT_IMAGE="moby\/buildkit:[^"]+@sha256:[0-9a-f]{64}"/u);
    expect(code).toContain('--driver-opt "memory=${answers[BUILD_MEMORY],,}"');
    expect(code).toContain('--driver-opt "memory-swap=${answers[BUILD_MEMORY],,}"');
    expect(code).toContain(
      '--driver-opt "cpu-quota=$(builder_cpu_quota)" --driver-opt cpu-period=100000',
    );
    // The mark names the configuration root whose installations share the builder, and its lock.
    expect(code).toContain('--driver-opt "env.EKKLESIA_INSTALL_BUILDER=${etc_root}"');
    expect(code).not.toMatch(/^\s*if ! docker build /mu);
  });

  it("holds the builder's own lock from creating or replacing it to the end of the build (S2a)", async () => {
    const code = await installerCode();
    // Every build, the install's and an upgrade plan's, is build_composition_image's.
    expect(
      code.slice(code.indexOf("act_image() {"), code.indexOf("build_composition_image() {")),
    ).toContain('build_composition_image "$checkout" "$image_tag"');
    // The one other build is the managed proxy's DNS build (ADR 0112 §1), under the same lock.
    expect(code.match(/docker buildx build /gu)).toHaveLength(2);
    const builds = [
      code.slice(code.indexOf("build_composition_image() {"), code.indexOf("verify_image() {")),
      code.slice(code.indexOf("ensure_dns_image() {"), code.indexOf("verify_dns_image() {")),
    ];
    for (const build of builds) {
      expect(build.match(/docker buildx build /gu)).toHaveLength(1);
      const locked = build.indexOf("take_builder_lock");
      expect(locked).toBeGreaterThan(0);
      expect(build.indexOf("ensure_builder")).toBeGreaterThan(locked);
      expect(build.indexOf("docker buildx build ")).toBeGreaterThan(
        build.indexOf("ensure_builder"),
      );
      // Released only after the build and its memory check, never before.
      expect(build.lastIndexOf("release_builder_lock")).toBeGreaterThan(
        build.lastIndexOf("builder_oom_kills"),
      );
      expect(build.indexOf("release_builder_lock")).toBe(build.lastIndexOf("release_builder_lock"));
    }
    // ensure_builder never runs without it. The build inherits it, so an installer killed mid-build
    // leaves the builder locked until its build ends; the instance's lock is never inherited.
    expect(code).toContain(`[[ -n "$builder_lock_fd" ]] || die "the builder's lock is not held."`);
    const wrapper = code.slice(code.indexOf("docker() {"), code.indexOf("without_lock() {"));
    expect(wrapper).toContain('command docker "$@" {lock_fd}>&-');
    // Only release_builder_lock closes it, in the installer itself: never for a child.
    const closing = code.split("\n").filter((line) => line.includes("{builder_lock_fd}>&-"));
    expect(closing.map((line) => line.trim())).toEqual(["exec {builder_lock_fd}>&-"]);
    // A run waits for the lock, but less than a CI job's limit, then stops with its own message.
    const wait = /readonly BUILDER_LOCK_WAIT_SECONDS=(\d+)/u.exec(code);
    expect(Number(wait?.[1])).toBeGreaterThan(0);
    expect(Number(wait?.[1])).toBeLessThanOrEqual(20 * 60);
    // By trying again, not `flock -w`: BusyBox's flock has no -w.
    expect(code).not.toContain("flock -w");
    expect(code).toMatch(
      /until try_builder_lock; do\s+\(\(waited < BUILDER_LOCK_WAIT_SECONDS\)\) \|\|/u,
    );
    // Preflight judges the builder only while it holds the lock; held, the image step judges it.
    const preflight = code.slice(
      code.indexOf("preflight() {"),
      code.indexOf("# --- Step: directories"),
    );
    expect(preflight).toMatch(
      /if try_builder_lock; then\s+state="\$\(builder_state\)"\s+refuse_builder_state "\$state"/u,
    );
    // Never adopted: no mark, another root's mark, or a cache without its builder.
    for (const state of ["foreign)", "another-root)", "orphaned-cache)"]) {
      expect(code.slice(code.indexOf("refuse_builder_state() {"))).toContain(state);
    }
  });

  it("documents removing the builder where the installer keeps it, under its lock (#176)", async () => {
    const code = await installerCode();
    const readme = await readFile(path.join(repositoryRoot, "deploy", "README.md"), "utf8");
    // The installer keeps its builders in a buildx configuration of its own, under the root, and
    // locks each with a file beside it: the documented command must reach both.
    expect(code).toContain('export BUILDX_CONFIG="${etc_root}/.buildx"');
    expect(code).toContain(
      'builder_lock_file() { printf \'%s/.builder.%s.lock\' "$etc_root" "$builder_name"; }',
    );
    // The defaults the answers give them, which the README's example uses.
    const etcRoot = /^\s*answer ETC_ROOT "Configuration root" (\S+)$/mu.exec(code)?.[1];
    const builder = /^\s*answer BUILDER "" (\S+)$/mu.exec(code)?.[1];
    expect([etcRoot, builder]).toEqual(["/etc/ekklesia", "ekklesia-install"]);
    expect(readme).toContain(
      [
        `  sudo flock -n ${etcRoot}/.builder.${builder}.lock \\`,
        `    env BUILDX_CONFIG=${etcRoot}/.buildx docker buildx rm ${builder}`,
      ].join("\n"),
    );
    // No instruction to remove it with a plain `docker buildx rm`, which looks in the operator's own
    // configuration and removes nothing.
    const plain = readme
      .split("\n")
      .filter((line) => /docker buildx rm/u.test(line) && !/BUILDX_CONFIG=/u.test(line));
    expect(plain).toEqual([
      "  `docker buildx rm <name>` looks in your own configuration and finds nothing (#176). Remove it there,",
    ]);
  });

  it("verifies a release from GitHub alone, never local references or configuration (S2a, ADR 0108 §18)", async () => {
    const code = await installerCode();
    for (const setting of [
      "GIT_CONFIG_GLOBAL=/dev/null",
      "GIT_CONFIG_NOSYSTEM=1",
      "GIT_TERMINAL_PROMPT=0",
      "-c credential.helper=",
      "-c http.sslVerify=true",
      // Git follows the first request's redirect, to any origin, unless told not to.
      "-c http.followRedirects=false -c protocol.allow=never",
      "-c protocol.https.allow=always",
    ]) {
      expect(code).toContain(setting);
    }
    // The tag and the release branch, as GitHub's Git holds them; then the history, commits only.
    expect(code).toContain('release_git "$3" ls-remote "${repository}.git"');
    expect(code).toContain("--bare --no-tags --single-branch --branch main --filter=tree:0");
    expect(code).toContain('rev-list --parents -n 1 "${commit}^{commit}"');
    expect(code).toContain('[[ "$parents" == "${commit} ${base}" ]] || return 3');
    expect(code).toContain('merge-base --is-ancestor "$base" refs/heads/main');
    // The release authorization, by the pinned verifier, in the Node image deploy/Dockerfile pins:
    // unprivileged, with no capability, no credential and the scripts read-only.
    expect(code).toMatch(
      /docker run --rm --network "\$RELEASE_HELPER_NETWORK" --read-only --cap-drop ALL \\\n\s+--security-opt no-new-privileges --user 65534:65534/u,
    );
    expect(code).toContain('-v "${scripts_directory}:/run/release/scripts:ro"');
    expect(code).toContain("/run/release/scripts/release-authorization.mjs");
    // Whether it is a prerelease is the signed manifest's to say, never GitHub's editable flag.
    expect(code).toContain('release_prerelease="$(field_of "$verified" prerelease)"');
    // Verification, and the comparison with the recorded composition, come before anything is made.
    const install = code.slice(code.indexOf("command_install() {"));
    const verified = install.indexOf("verify_composition");
    expect(verified).toBeGreaterThan(0);
    expect(install.indexOf("fetch_modules")).toBeGreaterThan(verified);
    expect(install.indexOf("refuse_unintended_upgrade")).toBeGreaterThan(verified);
    expect(install.indexOf("refuse_foreign_directories")).toBeGreaterThan(verified);
    expect(install.indexOf("run_step")).toBeGreaterThan(verified);
    // The release repository is part of the composition, compared before anything is contacted.
    const resolve = code.slice(
      code.indexOf("resolve_composition() {"),
      code.indexOf("release_git() {"),
    );
    expect(resolve).toContain('"$recorded_repository" == "$release_repository"');
    expect(install.indexOf("resolve_composition")).toBeLessThan(verified);
    expect(code).toMatch(
      /printf 'release %s %s %s %s' "\$release_version" "\$source_revision" "\$release_manifest_sha256" \\\n\s+"\$release_repository"/u,
    );
  });

  it("closes the lock's descriptor for every docker command and script it runs", async () => {
    const code = await installerCode();
    expect(code).toContain('command docker "$@" {lock_fd}>&-');
    for (const line of code.split("\n")) {
      if (/(?:^|\s)(?:sh|bash) "\$scripts_directory\//u.test(line)) {
        expect(line).toMatch(
          /without_lock (?:timeout "\$[A-Z_]+" )?(?:sh|bash) "\$scripts_directory\/|\{lock_fd\}>&-/u,
        );
      }
    }
  });
});

describe("the installer keeps what it must never make again", () => {
  it("defines each of its functions once: a later definition would silently replace the earlier one", async () => {
    const names = [...(await installer()).matchAll(/^([A-Za-z_][A-Za-z0-9_]*)\(\) \{/gmu)].map(
      (match) => match[1],
    );
    expect(names.length).toBeGreaterThan(100);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it("never redirects its own error output away for good (`exec … 2>/dev/null`)", async () => {
    expect(await installerCode()).not.toMatch(/^\s*exec\s[^\n]*2>\/dev\/null/mu);
  });

  it("keeps the lock file it holds, never unlinking it", async () => {
    expect(await installerCode()).not.toMatch(/rm [^\n]*\$lock_file/u);
  });

  it("refuses, rather than generating again, credentials, TLS material, or an audit key once recorded", async () => {
    const code = await installerCode();
    expect(code).toContain("Committed credentials are never generated again");
    expect(code).toContain("TLS material");
    expect(code).toContain("It is never replaced by a new one here");
    // The commit's marker is written before the rename that commits the set.
    expect(code.indexOf('write_file "$(committed_marker)"')).toBeLessThan(
      code.indexOf('mv -T -- "$staging" "$env_directory"\n  sync'),
    );
  });

  it("keeps none of its caller's environment but an allowlist, and sets its own after it", async () => {
    const text = await installer();
    const start = text.indexOf("while IFS= read -r variable; do");
    const end = text.indexOf("export LC_ALL=C DOCKER_BUILDKIT=1");
    expect(start).toBeGreaterThan(0);
    // Set after the allowlist, which would otherwise remove them again.
    expect(end).toBeGreaterThan(text.indexOf("done < <(compgen -e)", start));
    const prologue = text.slice(start, text.indexOf("\n", end));
    const { stdout } = await execFileAsync("bash", ["-c", `${prologue}\nenv`], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: "/root",
        DOCKER_HOST: "unix:///run/docker.sock",
        EKKLESIA_INSTALL_FAULT: "",
        EKKLESIA_ENV_DIR: "/etc/ekklesia/other/env",
        EKKLESIA_IMAGE: "registry.example.org/other:1",
        COMPOSE_PROJECT_NAME: "ekklesia-other",
        COMPOSE_FILE: "/elsewhere/compose.yaml",
        DOCKER_BUILDKIT: "0",
        BUILDX_BUILDER: "elsewhere",
        LC_ALL: "fr_FR.UTF-8",
      },
    });
    const names = stdout.split("\n").map((line) => line.split("=")[0]);
    for (const dropped of [
      "EKKLESIA_ENV_DIR",
      "EKKLESIA_IMAGE",
      "COMPOSE_PROJECT_NAME",
      "COMPOSE_FILE",
      "BUILDX_BUILDER",
    ]) {
      expect(names, dropped).not.toContain(dropped);
    }
    for (const kept of ["PATH", "HOME", "DOCKER_HOST", "EKKLESIA_INSTALL_FAULT"]) {
      expect(names, kept).toContain(kept);
    }
    expect(stdout).toMatch(/^DOCKER_BUILDKIT=1$/mu);
    expect(stdout).toMatch(/^LC_ALL=C$/mu);
  });
});

/** Runs the account fence with a stub `docker`, its input held open for `holdMs`. */
async function fence(
  stub: string,
  holdMs: number,
): Promise<{ lines: string[]; endedAfterMs: number }> {
  const directory = await mkdtemp(path.join(tmpdir(), "fence-test-"));
  await writeFile(path.join(directory, "docker"), stub, { mode: 0o755 });
  const { spawn } = await import("node:child_process");
  const started = Date.now();
  const child = spawn(
    "bash",
    [path.join(repositoryRoot, "deploy", "scripts", "account-fence.sh"), "-f", "x"],
    {
      env: { PATH: `${directory}:${process.env.PATH ?? "/usr/bin:/bin"}` },
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const lines: string[] = [];
  let buffered = "";
  const ended = new Promise<number>((resolve) => {
    child.stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      lines.push(...buffered.split("\n").slice(0, -1));
      buffered = buffered.slice(buffered.lastIndexOf("\n") + 1);
    });
    child.stdout.on("end", () => resolve(Date.now() - started));
  });
  const release = setTimeout(() => child.stdin.end(), holdMs);
  const endedAfterMs = await ended;
  clearTimeout(release);
  child.stdin.end();
  return { lines, endedAfterMs };
}

describe("the account fence (deploy/scripts/account-fence.sh)", () => {
  it("reports its verdict at once, and holds the session until its input closes", async () => {
    const result = await fence("#!/bin/sh\necho accounts=none\ncat >/dev/null\n", 1500);
    expect(result.lines).toEqual(["accounts=none"]);
    expect(result.endedAfterMs).toBeGreaterThanOrEqual(1400);
  });

  it("ends its output as soon as the session fails, so the caller refuses at once", async () => {
    const result = await fence("#!/bin/sh\nexit 1\n", 10_000);
    expect(result.lines).toEqual([]);
    expect(result.endedAfterMs).toBeLessThan(5000);
  });
});

describe("the installer refuses before it needs root", () => {
  it("takes `keys` alone as no command", async () => {
    // Every command of ADR 0102's slices is in this release now: `fence` and `maintenance keys` are
    // S12-3's (tests/installer-fence.test.ts, tests/installer-backup-keys.test.ts), `rotate` S12-4's
    // (tests/installer-rotate.test.ts), `upgrade` S9-1's and S9-2's, and `rollback` S9-3's
    // (tests/installer-upgrade.test.ts), below. `keys` alone is no command.
    const keys = await run(["keys"]);
    expect(keys.code).toBe(64);
    expect(keys.output).toContain(
      "ekklesia-install maintenance keys [--answers FILE] [--instance NAME]",
    );
    expect(keys.output).not.toContain("is not in this release");
  });

  it("rolls an upgrade back, with its answers, instance and confirmation, and nothing else", async () => {
    for (const args of [
      ["rollback", "--answers", "/nonexistent"],
      ["rollback", "--answers", "/nonexistent", "--instance", "main", "--confirm", "main"],
    ]) {
      const result = await run(args);
      expect(result.code, args.join(" ")).toBe(1);
      expect(result.output, args.join(" ")).toContain("the answers file cannot be read.");
      expect(result.output).not.toContain("is not in this release of the installer");
    }
    for (const args of [
      ["rollback", "--plan"],
      ["rollback", "--to", "0.3.0"],
      ["rollback", "--confirm"],
      ["rollback", "--put-back"],
    ]) {
      const refused = await run(args);
      expect(refused.code, args.join(" ")).toBe(64);
      expect(refused.output, args.join(" ")).toContain(
        "ekklesia-install rollback [--answers FILE] [--instance NAME] [--confirm NAME]",
      );
    }
  });

  it("plans an upgrade, and upgrades, and takes a confirmation only for the upgrade itself", async () => {
    // The upgrade itself (slice S9-2) goes on to read its answers, as its plan does.
    for (const args of [
      ["upgrade", "--answers", "/nonexistent"],
      [
        "upgrade",
        "--answers",
        "/nonexistent",
        "--instance",
        "main",
        "--to",
        "0.3.0",
        "--confirm",
        "main",
      ],
    ]) {
      const result = await run(args);
      expect(result.code, args.join(" ")).toBe(1);
      expect(result.output, args.join(" ")).toContain("the answers file cannot be read.");
      expect(result.output).not.toContain("is not in this release of the installer");
    }
    // A plan changes nothing, so it takes no confirmation.
    for (const args of [
      ["upgrade", "--plan", "--confirm", "main"],
      ["upgrade", "--confirm"],
    ]) {
      const refused = await run(args);
      expect(refused.code, args.join(" ")).toBe(64);
      expect(refused.output, args.join(" ")).toContain(
        "ekklesia-install upgrade [--answers FILE] [--instance NAME] [--to VERSION] [--with-modules] [--confirm NAME]",
      );
    }
    // Its plan is: it goes on to read its answers.
    const plan = await run([
      "upgrade",
      "--plan",
      "--answers",
      "/nonexistent",
      "--to",
      "0.3.0-rc.1",
    ]);
    expect(plan.code).toBe(1);
    expect(plan.output).toContain("the answers file cannot be read.");
    expect(plan.output).not.toContain("is not in this release of the installer");
    const misnamed = await run(["upgrade", "--plan", "--to", "v0.3.0"]);
    expect(misnamed.code).toBe(1);
    expect(misnamed.output).toContain(
      "--to must name a release version, such as 0.3.0 or 0.3.0-rc.1.",
    );
    for (const args of [
      ["upgrade", "--plan", "--to"],
      ["upgrade", "--plan", "--to", ""],
      ["install", "--to", "0.3.0"],
      ["status", "--plan"],
      ["upgrade", "--plan", "--mode", "proof"],
    ]) {
      const refused = await run(args);
      expect(refused.code, args.join(" ")).toBe(64);
      expect(refused.output, args.join(" ")).toContain(
        "ekklesia-install upgrade --plan [--answers FILE] [--instance NAME] [--to VERSION]",
      );
    }
  });

  it("takes a restore with its mode and answers, an in-place one with its instance alone", async () => {
    // Every mode is in this release (slices S8-3, S8-4, S8-5): each goes on to read its answers, an
    // in-place restore its instance's.
    for (const args of [
      ["restore", "--mode", "proof", "--answers", "/nonexistent"],
      ["restore", "--mode", "takeover", "--answers", "/nonexistent"],
      ["restore", "--mode", "in-place", "--answers", "/nonexistent"],
      ["restore", "--mode", "in-place", "--plan", "--answers", "/nonexistent"],
      ["restore", "--mode", "in-place", "--instance", "main"],
      ["restore", "--mode", "in-place", "--instance", "main", "--put-back"],
      ["restore", "--mode", "in-place", "--instance", "main", "--put-back", "--confirm", "main"],
      [
        "restore",
        "--mode",
        "in-place",
        "--instance",
        "main",
        "--remove-replaced",
        "--confirm",
        "main",
      ],
    ]) {
      const restore = await run(args);
      expect(restore.code, args.join(" ")).not.toBe(64);
      expect(restore.output, args.join(" ")).not.toContain(
        "is not in this release of the installer",
      );
    }
    for (const args of [
      ["restore", "--mode", "in-place"],
      ["restore", "--mode", "proof", "--instance", "main"],
      ["restore", "--mode", "proof", "--answers", "/nonexistent", "--put-back"],
      ["restore", "--mode", "takeover", "--answers", "/nonexistent", "--confirm", "main"],
      ["restore", "--mode", "in-place", "--instance", "main", "--confirm", "main"],
      ["restore", "--mode", "in-place", "--instance", "main", "--put-back", "--remove-replaced"],
      ["restore", "--mode", "in-place", "--instance", "main", "--put-back", "--plan"],
      [
        "restore",
        "--mode",
        "in-place",
        "--instance",
        "main",
        "--remove-replaced",
        "--run",
        "20261201T020000Z-0a1b2c3d",
      ],
      ["status", "--put-back"],
      ["restore", "--plan", "--answers", "/nonexistent"],
      ["restore", "--mode", "proof", "--plan"],
      ["restore", "--mode", "elsewhere", "--plan", "--answers", "/nonexistent"],
      ["restore", "--mode", "proof", "--run", "latest", "--plan", "--answers", "/nonexistent"],
      ["backup", "--plan"],
      ["backup", "--mode", "proof"],
    ]) {
      const refused = await run(args);
      expect(refused.code, args.join(" ")).toBe(64);
      expect(refused.output, args.join(" ")).toContain("Usage: ekklesia-install");
    }
  });

  it("refuses an answers file with a question it does not ask, a repeated one, or a malformed line", async () => {
    const cases: [string, string][] = [
      [
        "INSTANCE=main\nPOSTGRES_PASSWORD=x\n",
        "POSTGRES_PASSWORD is not a question this installer asks",
      ],
      ["INSTANCE=main\nINSTANCE=other\n", "INSTANCE is given twice"],
      ["INSTANCE=main\nexport HOSTNAME=x\n", "expected NAME=value"],
      ["INSTANCE=main\n$(touch /tmp/x)\n", "expected NAME=value"],
    ];
    for (const [content, message] of cases) {
      const result = await run(["status", "--answers", await answersFile(content)]);
      expect(result.code, content).toBe(1);
      expect(result.output).toContain(message);
    }
  });

  it("refuses an instance name that is not a safe project and directory name, without repeating it", async () => {
    for (const name of ["Main", "-main", "main-", "ma--in", "main/../x", "tls", "a".repeat(55)]) {
      const result = await run(["status", "--instance", name]);
      expect(result.code, name).toBe(1);
      expect(result.output).toMatch(/INSTANCE (?:must be|cannot be)/u);
    }
  });

  it("refuses roots that are not plain absolute paths", async () => {
    for (const root of ["relative/etc", "/etc/../root", "/etc/./x", "/", "/etc//x"]) {
      const result = await run([
        "status",
        "--answers",
        await answersFile(`INSTANCE=main\nETC_ROOT=${root}\n`),
      ]);
      expect(result.code, root).toBe(1);
      expect(result.output).toContain("ETC_ROOT must be an absolute directory path");
    }
  });

  it("requires an answer it cannot ask without a terminal", async () => {
    const result = await run(["status"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("INSTANCE is required");
  });
});

describe("the installer's releases come from GitHub alone (ADR 0108 §11, §18)", () => {
  it("accepts a release or module repository only as https://github.com/<owner>/<repository>", async () => {
    const sha256 = "a".repeat(64);
    const result = await withInstaller(
      [
        'for r in https://github.com/ZayinSoftware/Ekklesia https://github.com/a.b/c_d-e; do valid_github_repository "$r" || echo "refused? $r"; done',
        'for r in http://github.com/a/b https://github.com/a/b.git https://git.example.org/a/b https://github.com/a https://github.com/a/b/c https://github.com/a/.. https://github.com/./b "https://github.com/a/b " https://github.com:443/a/b https://user@github.com/a/b https://api.github.com/a/b; do valid_github_repository "$r" && echo "accepted? $r"; done',
        `pin="example 0.1.0 any https://github.com/ZayinSoftware/Signage ${sha256}"`,
        'valid_module_pin "$pin" || echo "refused? pin"',
        'valid_module_pin "$pin prerelease" || echo "refused? prerelease pin"',
        'valid_module_pin "${pin/github.com/git.example.org}" && echo "accepted? another server"',
        'valid_module_pin "${pin/Signage /Signage.git }" && echo "accepted? .git"',
        "valid_answer RELEASE_REPOSITORY https://git.example.org/a/b || true",
        "echo done",
      ].join("\n"),
    );
    expect(result).toEqual({
      code: 0,
      output:
        "RELEASE_REPOSITORY must be a repository on GitHub, https://github.com/<owner>/<repository>: no other release server is trusted.\ndone\n",
    });
  });

  it("reports a release helper's refusal as its code and reasons only, never its other output", async () => {
    const result = await withInstaller(
      [
        "refusal_of $'release-authorization: AUTHORIZATION_MISMATCH\\nrelease-authorization: the authorization does not cover example-0.1.2-any.tar.gz'; echo",
        "refusal_of $'TypeError: boom\\n    at /run/release/scripts/release-authorization.mjs:1:1'; echo",
        "refusal_of $'release-authorization: RELEASE_NOT_FOUND'; echo",
      ].join("\n"),
    );
    expect(result).toEqual({
      code: 0,
      output:
        "AUTHORIZATION_MISMATCH: the authorization does not cover example-0.1.2-any.tar.gz\nFAILED\nRELEASE_NOT_FOUND\n",
    });
  });

  it("ships its release helpers on the host's network, and the verifier with Sigstore's own trust root", async () => {
    // The installer test changes exactly these two lines in its own copy, and nothing else
    // (scripts/lib/installer-github.ts): the shipped installer never names a trust root of its own.
    const source = await installer();
    expect(source.match(/^readonly RELEASE_HELPER_NETWORK=host$/gmu)).toHaveLength(1);
    expect(source).not.toContain("custom-trusted-root");
    const helper = await readFile(
      path.join(repositoryRoot, "deploy", "scripts", "release-authorization.mjs"),
      "utf8",
    );
    expect(helper).not.toContain("custom-trusted-root");
    expect(helper.match(/"--format",\s*"json",/gu)).toHaveLength(1);
    await expect(
      readFile(path.join(repositoryRoot, "deploy", "scripts", "test-trusted-root.jsonl")),
    ).rejects.toThrow();
  });

  it("pins a release identity for every repository in the reviewed module catalog", async () => {
    const { SIGNERS } = await import("../deploy/scripts/release-authorization.mjs");
    const firstParty = (
      await readFile(path.join(repositoryRoot, ".github", "first-party-modules.txt"), "utf8")
    )
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"));
    const catalog = (await readFile(path.join(repositoryRoot, "deploy", "module-catalog"), "utf8"))
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(catalog.length).toBeGreaterThan(0);
    for (const line of catalog) {
      const [, repository] = line.split(" ");
      const name = /^https:\/\/github\.com\/([^/]+\/[^/]+)$/u.exec(repository ?? "")?.[1];
      expect(name, line).toBeDefined();
      expect(Object.hasOwn(SIGNERS, name as string), line).toBe(true);
      expect(firstParty, line).toContain(name);
    }
  });

  it("keeps the verifier and its trust state with the installation, once its directories exist", async () => {
    const code = await installerCode();
    const directories = code.slice(code.indexOf("    directories)"));
    expect(directories.indexOf("keep_release_verification")).toBeGreaterThan(
      directories.indexOf("claim_hostnames"),
    );
    const keep = code.slice(
      code.indexOf("keep_release_verification() {"),
      code.indexOf("release_check() {"),
    );
    expect(keep).toContain('install -d -m 700 -o root -g root -- "$kept"');
    expect(keep).toContain('chown -R --no-dereference 65534:65534 -- "$kept/.${part}.incoming"');
    expect(keep).toContain('mv -T -- "$kept/.${part}.incoming" "$kept/$part"');
  });
});

describe("a first install's checkout: verify-release, from main (ADR 0108 §18)", () => {
  it("needs a release and a new directory, and takes no instance", async () => {
    for (const args of [
      ["verify-release"],
      ["verify-release", "--release", "0.2.11"],
      ["verify-release", "--into", "/tmp/never"],
      ["verify-release", "--release", "0.2.11", "--into", "/tmp/never", "--instance", "main"],
      ["install", "--release", "0.2.11"],
      ["install", "--into", "/tmp/never"],
    ]) {
      const { code, output } = await run(args);
      expect(code, args.join(" ")).toBe(64);
      expect(output).toContain(
        "ekklesia-install verify-release --release VERSION --into DIRECTORY",
      );
    }
  });

  it("verifies before anything of the release is on the host, and checks out only the commit it verified", async () => {
    const code = await installerCode();
    const command = code.slice(
      code.indexOf("command_verify_release() {"),
      code.indexOf("\n}\n", code.indexOf("command_verify_release() {")),
    );
    const verified = command.indexOf("verify_release_on_github");
    const cloned = command.indexOf('clone_verified_release "$incoming/checkout"');
    expect(verified).toBeGreaterThan(0);
    expect(cloned).toBeGreaterThan(verified);
    expect(command.indexOf("take_lock")).toBeLessThan(verified);
    expect(command.indexOf('mv -T -- "$incoming/checkout" "$verify_into"')).toBeGreaterThan(cloned);
    // The clone's commit is compared with the verified one before any of its files is written.
    const clone = code.slice(
      code.indexOf("clone_verified_release() {"),
      code.indexOf("\n}\n", code.indexOf("clone_verified_release() {")),
    );
    const compared = clone.indexOf('[[ "$head" == "$source_revision" ]]');
    expect(compared).toBeGreaterThan(clone.indexOf("clone --quiet --no-checkout --single-branch"));
    expect(clone.indexOf('checkout --quiet --detach "$source_revision"')).toBeGreaterThan(compared);
    // It says the release verified only once the checkout is in place.
    expect(command.indexOf('say "$release_verified"')).toBeGreaterThan(
      command.indexOf('mv -T -- "$incoming/checkout" "$verify_into"'),
    );
    // It reads and keeps nothing of an installation.
    expect(command).not.toContain("keep_release_verification");
    expect(command).not.toContain("resolve_instance");
    expect(code).toContain('if [[ "$verify_only" != 1 && ( -e "$(verification_marker)"');
    // Its lock and working directory can be no installation's: an instance name has no underscore.
    expect(command).toContain("instance=verify_release");
    // An unfinished checkout is removed however the run ends.
    expect(code.slice(code.indexOf("remove_run_files() {"))).toContain(
      'if [[ -n "$verify_incoming" && -d "$verify_incoming" ]]; then rm -rf -- "$verify_incoming"; fi',
    );
  });
});

describe("a verified release's checkout is readable, as any clone is", () => {
  it("is made with umask 022 under the installer's own umask 077, which it then keeps", async () => {
    const { code, output } = await withInstaller(
      [
        "set -Eeuo pipefail",
        "exec {operator_input}</dev/null",
        'printf "BEFORE %s\\n" "$(umask)"',
        'git init -q "$WORK/source" && mkdir -p "$WORK/source/deploy/scripts"',
        'printf "x\\n" >"$WORK/source/deploy/scripts/check.mjs"',
        'git -C "$WORK/source" add . && git -C "$WORK/source" -c user.name=t -c user.email=t@t commit -qm t',
        'git -C "$WORK/source" tag v1.2.3 && git clone -q --bare "$WORK/source" "$WORK/origin.git"',
        'release_version=1.2.3 release_repository="$WORK/origin" release_ca_file=""',
        'source_revision="$(git -C "$WORK/source" rev-parse HEAD)"',
        // Git itself, without the HTTPS-only settings that refuse this local origin.
        'release_git() { shift; git -c protocol.file.allow=always "$@"; }',
        'clone_verified_release "$WORK/checkout"',
        'stat -c "MODE %a %n" "$WORK/checkout" "$WORK/checkout/deploy/scripts" "$WORK/checkout/deploy/scripts/check.mjs"',
        'printf "AFTER %s\\n" "$(umask)"',
      ].join("\n"),
    );
    expect(code, output).toBe(0);
    expect(output).toContain("BEFORE 0077");
    expect(output).toMatch(/^MODE 755 .*\/checkout$/mu);
    expect(output).toMatch(/^MODE 755 .*\/checkout\/deploy\/scripts$/mu);
    expect(output).toMatch(/^MODE 644 .*\/checkout\/deploy\/scripts\/check\.mjs$/mu);
    // Only the clone: the rest of the run keeps its own umask.
    expect(output).toContain("AFTER 0077");
  });
});

describe("what a verified release is said to be", () => {
  it("says it for a full release and a prerelease alike, under the installer's own errexit", async () => {
    for (const [prerelease, verifyOnly, expected] of [
      [
        "false",
        "0",
        "tag, release branch and checkout name commit c0ffee, whose only parent, ba5e, is in main's history.",
      ],
      ["true", "0", "is in main's history; a prerelease."],
      ["false", "1", "its manifest, tag and release branch name commit c0ffee"],
    ] as const) {
      const { code, output } = await withInstaller(
        [
          "set -Eeuo pipefail",
          `release_version=1.2.3 source_revision=c0ffee release_base=ba5e release_prerelease=${prerelease} verify_only=${verifyOnly}`,
          'release_verified="$(verified_summary ZayinSoftware/Ekklesia 42)"',
          'printf "%s\\n" "$release_verified" "AFTER"',
        ].join("\n"),
      );
      expect(code, `prerelease=${prerelease}`).toBe(0);
      expect(output).toContain(
        "Release 1.2.3 verified: its release authorization was signed by ZayinSoftware/Ekklesia's release workflow on main (run 42)",
      );
      expect(output).toContain(expected);
      expect(output).toContain("AFTER");
    }
  });
});

describe("a reader that stops at its first match never meets a closed pipe (#238)", () => {
  // Bash writes a pipe one line at a time. A reader that stops early, fed that way, can leave the next
  // line a closed pipe: SIGPIPE, which pipefail and errexit turn into the installer ending with status
  // 141 and no word. A value longer than a pipe's buffer makes that certain, not a race.
  const long = 'long="$(seq 1 100000 | sed "s/^/filler=/")"';

  it("reads a release check's field and an asset's digest at the head of a long result", async () => {
    const digest = "d".repeat(64);
    const { code, output } = await withInstaller(
      [
        "set -Eeuo pipefail",
        long,
        `checked="$(printf 'version=1.2.3\\nasset= deploy.tar.gz\\nasset=deploy.tar.gz ${digest}\\n%s' "$long")"`,
        'version="$(field_of "$checked" version)"',
        'digest="$(verified_digest "$checked" deploy.tar.gz)"',
        'printf "AFTER %s %s\\n" "$version" "$digest"',
      ].join("\n"),
    );
    expect(code, output).toBe(0);
    expect(output).toContain(`AFTER 1.2.3 ${digest}`);
  });

  it("reads the builder's mark at the head of a long environment", async () => {
    // Run in the shell itself, as errexit holds it: the installer's own callers read it through a
    // command substitution, where errexit does not reach, so this one was latent.
    const { code, output } = await withInstaller(
      [
        "set -Eeuo pipefail",
        long,
        'etc_root="$WORK/etc"; builder_name=ekklesia',
        'docker() { case "$1" in ps) builder_container ;; inspect) printf "EKKLESIA_INSTALL_BUILDER=%s\\n%s\\n" "$etc_root" "$long" ;; esac; }',
        'builder_state >"$WORK/state"',
        'printf "AFTER %s\\n" "$(cat "$WORK/state")"',
      ].join("\n"),
    );
    expect(code, output).toBe(0);
    expect(output).toContain("AFTER ours");
  });

  it("feeds no reader that stops early from printf or echo through a pipe", async () => {
    const early = (await installerCode()).split("\n").filter((line) => {
      const piped = /\b(?:printf|echo)\b[^|]*\|([^|]*)/u.exec(line);
      if (piped === null) return false;
      const reader = (piped[1] ?? "").replace(/END\s*\{[^}]*\}/gu, "");
      return /\bhead\b|\bgrep\s+-[a-zA-Z]*[qm]|\bexit\b/u.test(reader);
    });
    expect(early).toEqual([]);
  });
});

describe("the kept release verifier and trust state fail closed (ADR 0108 §18)", () => {
  const setup = [
    'etc_root="$WORK/etc" state_root="$WORK/state" instance=t',
    'etc_directory="$etc_root/t" state_directory="$state_root/t"',
    'mkdir -p "$etc_directory" "$state_directory/release-verification/verifier" "$state_directory/release-verification/trust"',
    'checkout="$WORK/no-checkout"',
  ].join("\n");

  it("refuses, before any helper runs, once kept trust state is missing or unsafe", async () => {
    for (const [damage, problem] of [
      ['rm -rf "$state_directory/release-verification"', "are missing"],
      [
        'mv "$state_directory/release-verification/trust" "$WORK/elsewhere" && ln -s "$WORK/elsewhere" "$state_directory/release-verification/trust"',
        "hold a symbolic link as trust",
      ],
      [
        'mv "$state_directory/release-verification" "$WORK/elsewhere" && ln -s "$WORK/elsewhere" "$state_directory/release-verification"',
        "are reached through a symbolic link",
      ],
      ['rmdir "$state_directory/release-verification/verifier"', "have no verifier"],
    ] as const) {
      const { code, output } = await withInstaller(
        `${setup}\nverify_only=0\necho kept=now >"$etc_directory/release-verification"\n${damage}\nrelease_verifier\necho HELPER-STEP-RAN`,
      );
      expect(code, damage).toBe(1);
      expect(output).toContain("this installation's kept release verifier and trust state (");
      expect(output).toContain(`/state/t/release-verification) ${problem}.`);
      expect(output).toContain("A run never starts them again by itself");
      expect(output).not.toContain("HELPER-STEP-RAN");
    }
  });

  it("refuses kept trust state that is not root's and the helpers' own, mode 700", async () => {
    const { code, output } = await withInstaller(
      `${setup}\nchmod 700 "$state_directory/release-verification"\nverify_only=0\necho kept=now >"$etc_directory/release-verification"\nrelease_verifier`,
    );
    expect(code).toBe(1);
    // Root's directory, holding the helpers' user's: a test run as anyone else is neither.
    expect(output).toMatch(/with another owner or mode than/u);
  });

  it("starts this run's own, and never reads kept state, while nothing is recorded or for verify-release", async () => {
    const code = await installerCode();
    const verifier = code.slice(
      code.indexOf("release_verifier() {"),
      code.indexOf("keep_release_verification() {"),
    );
    expect(verifier).toMatch(
      /else\s+verifier_directory="\$\(helper_directory verifier\)"\s+trust_directory="\$\(helper_directory trust\)"/u,
    );
    // The record is written last, once both parts are in place and checked.
    const keep = code.slice(
      code.indexOf("keep_release_verification() {"),
      code.indexOf("release_check() {"),
    );
    expect(keep.indexOf('write_file "$(verification_marker)" 600 root:root')).toBeGreaterThan(
      keep.indexOf('problem="$(kept_verification_problem "$kept")"'),
    );
    expect(keep.indexOf('problem="$(kept_verification_problem "$kept")"')).toBeGreaterThan(
      keep.lastIndexOf('mv -T -- "$kept/.${part}.incoming" "$kept/$part"'),
    );
  });
});

describe("the installer's first use (ADR 0102 §8, S2b)", () => {
  it("gives the operator's input to the initial-owner command alone, and never reads a password itself", async () => {
    const code = await installerCode();
    // Saved on its own descriptor; every child gets /dev/null as its standard input.
    expect(code).toContain("exec {operator_input}<&0 </dev/null");
    const wrapper = code.slice(code.indexOf("docker() {"), code.indexOf("fault_point() {"));
    for (const line of wrapper.split("\n").filter((candidate) => candidate.includes('"$@"'))) {
      expect(line).toContain("{operator_input}<&-");
    }
    // Exactly two children read it: the initial-owner command and, in a compromise recovery's
    // takeover, the owner's reset (ADR 0117), each with no password in its arguments. An upgrade
    // hands it on only to the installer that runs in this one's place, the new release's (slice S9-2) or,
    // for an update on trial, whichever goes on with it (ADR 0152), and which keeps it on its own
    // descriptor in turn.
    const lines = code.split("\n");
    const readers = lines.flatMap((line, index) =>
      line.includes('<&"$operator_input"') ? [{ line: line.trim(), index }] : [],
    );
    expect(readers.map(({ line }) => line)).toEqual([
      '<&"$operator_input" {operator_input}<&- {lock_fd}>&- || status=$?',
      '<&"$operator_input" {operator_input}<&- {lock_fd}>&- || status=$?',
      'exec <&"$operator_input" {operator_input}<&-',
      'exec <&"$operator_input" {operator_input}<&-',
    ]);
    expect(lines.slice((readers[0]?.index ?? 0) - 2, readers[0]?.index).join("\n")).toContain(
      'node core/dist/cli/create-initial-owner.js --email "${answers[OWNER_EMAIL]}"',
    );
    const reset = lines.slice((readers[1]?.index ?? 0) - 3, readers[1]?.index).join("\n");
    // The address the owner signs in with now, given or typed before the command starts
    // (compromise_owner_address), not necessarily the bootstrap's OWNER_EMAIL.
    expect(reset).toContain(
      'node core/dist/cli/reset-owner-password.js --email "$owner" --reason compromise',
    );
    expect(reset).not.toMatch(/--password|PASSWORD=/u);
    const handOver = code.slice(code.indexOf('exec <&"$operator_input" {operator_input}<&-'));
    expect(handOver.split("\n")[1]?.trim()).toBe(
      'exec bash "${1}/deploy/ekklesia-install" upgrade "${options[@]}"',
    );
    const ownerStart = code.indexOf("act_owner() {");
    const owner = code.slice(ownerStart, code.indexOf("\n}\n", ownerStart));
    expect(code.slice(code.indexOf("act_owner() {"))).toContain(
      'create-initial-owner.js --email "${answers[OWNER_EMAIL]}"',
    );
    expect(owner).not.toMatch(/--password|PASSWORD=/u);
    expect(code).not.toMatch(/\bOWNER_PASSWORD\b/u);
    // The installer's own reads are its questions, from a terminal only.
    for (const line of code
      .split("\n")
      .filter((candidate) => /\bread -r\b.* -p /u.test(candidate))) {
      expect(line).toContain('-u "$operator_input"');
    }
  });

  it("installs modules right after the image, the owner only after Doctor, and publishes last", async () => {
    const code = await installerCode();
    const steps =
      /readonly STEPS=\(([^)]*)\)/u.exec(code)?.[1]?.split(/\s+/u).filter(Boolean) ?? [];
    expect(steps.indexOf("modules")).toBe(steps.indexOf("image") + 1);
    expect(steps.indexOf("modules")).toBeLessThan(steps.indexOf("migrations"));
    expect(steps.indexOf("owner")).toBe(steps.indexOf("doctor") + 1);
    // The attended backup-recovery step after the owner: neither stops the run when pending.
    expect(steps.indexOf("backup-recovery")).toBe(steps.indexOf("owner") + 1);
    // The backup job's setup right after the repositories it backs up to.
    expect(steps.indexOf("backup-job")).toBe(steps.indexOf("backup-repositories") + 1);
    // The nightly timer once the job it starts is set up, and before Doctor reads the schedule.
    expect(steps.indexOf("backup-schedule")).toBe(steps.indexOf("backup-job") + 1);
    // Every step has its case in the install run's loop: one without is silently never run (the
    // backup-schedule step, on CI's install runs, before this was checked).
    expect(code).toContain('\n  for step in "${STEPS[@]}"; do install_step "$step"; done\n');
    const loop = code.slice(
      code.indexOf("\ninstall_step() {\n"),
      code.indexOf("\n  esac\n}\n", code.indexOf("\ninstall_step() {\n")),
    );
    expect(loop.length).toBeGreaterThan(0);
    for (const step of steps) {
      expect(loop, step).toMatch(new RegExp(`\\n  ${step}\\)[ \\n]`, "u"));
    }
    // Doctor, then the owner, then publish last (ADR 0109 §12, ADR 0113 §1): nothing is published
    // before the owner exists.
    expect(steps.at(-1)).toBe("publish");
    // Doctor's step stops the run when a required check fails, so the owner step is never reached.
    expect(code).toContain(
      'die "Doctor did not pass the checks an installation needs (${gate})${doctor_refusal_note}.',
    );
    // Its gate is the installation's, and an upgrade's adds the audit's and the event log's protections.
    expect(code).toContain('local waited=0 output status=0 gate="$DOCTOR_GATE"');
    expect(code).toContain('((!upgrading)) || gate+=",audit.capture,events.log"');
    // Pins and packages are judged before anything is made, after the composition is verified.
    const install = code.slice(code.indexOf("command_install() {"));
    expect(install.indexOf("fetch_modules")).toBeGreaterThan(install.indexOf("verify_composition"));
    expect(install.indexOf("fetch_modules")).toBeLessThan(
      install.indexOf("refuse_foreign_directories"),
    );
    // The digest is checked before the image's verifier ever opens the package, and handed to it.
    const fetch = code.slice(code.indexOf("\nfetch_modules() {"));
    expect(fetch).toMatch(
      /\[\[ "\$module_digest" == "\$sha256" \]\] \|\|\n\s+die "[^\n]* does not have its pinned SHA-256; nothing was opened or made\."/u,
    );
    expect(code).toMatch(
      /module_package_command verify-module-package "\$packages" "\$staging" "\/package\/\$file" (?:\\\n\s+)?--sha256 "\$sha256" (?:\\\n\s+)?--extract-to "\/staging\/\$id"/u,
    );
    // The catalog comes from the verified commit, never the working tree.
    expect(code).toContain('show "${source_revision}:deploy/module-catalog"');
  });

  it("never lets an interrupted module install resume with other packages", async () => {
    const code = await installerCode();
    const start = code.indexOf("act_modules() {");
    const act = code.slice(start, code.indexOf("\n}\n", start));
    // Every package verified and extracted before anything is recorded or enters module storage.
    const verified = act.indexOf("--extract-to");
    const recorded = act.indexOf("printf 'selection=%s\\n' \"${#module_pins[@]}\"");
    const installed = act.indexOf('mv -- "$storage/.incoming-${id}" "$storage/$id"');
    expect(verified).toBeGreaterThan(0);
    expect(recorded).toBeGreaterThan(verified);
    expect(installed).toBeGreaterThan(recorded);
    // A module already in storage counts only if it is exactly the recorded package.
    expect(act).toContain("module storage holds a ${id} that is not the recorded package");
    // Once recorded, a run with other pins is refused before anything is fetched.
    expect(code).toContain("a run never resumes with other packages");
    // A module an interrupted run installed is kept only if every file is the recorded package's.
    expect(act).toContain('installed_module_check "$id" "$recorded_digest"');
  });

  it("verifies the exact module inventory, and every installed file, against the record", async () => {
    const code = await installerCode();
    // An empty selection is recorded explicitly.
    expect(code).toContain("printf 'selection=0\\n' | write_file \"$(modules_file)\"");
    const start = code.indexOf("verify_modules() {");
    const verify = code.slice(start, code.indexOf("\n}\n", start));
    expect(verify).toContain("modules_record_problem");
    expect(verify).toContain("module_storage_problem");
    // Every installed module checked by the image's own verifier, against its recorded metadata.
    expect(code).toContain(
      'core/dist/cli/verify-module-package.js --installed /module --metadata-sha256 "$2"',
    );
    // A committed selection that no longer verifies is never repaired, replaced or adopted.
    expect(code).toContain("The installer never repairs, replaces or adopts module storage");
  });

  it("compares module ids exactly, fails closed on a listing, and never mounts a link", async () => {
    const code = await installerCode();
    const start = code.indexOf("read_recorded_packages() {");
    const modules = code.slice(start, code.indexOf("verify_modules() {"));
    // No identifier or storage entry is ever put into a pattern.
    expect(modules).not.toMatch(/grep[^\n]*\$\{?(id|entry|pin)\b/u);
    expect(code).not.toMatch(/sed -n "s\/\^package=\$\{id\}/u);
    expect(modules).toContain('if [[ "${recorded_ids[$index]}" == "$1" ]]; then');
    // Module storage is listed only through a listing whose failure is a refusal, never "empty"; so
    // are the recovery kits' records (kit_records) and the keys repositories on the backup share, which
    // discard reads (keys_repository_snapshots). What the Dashboard asked for and was told, and kept
    // offers (ADR 0143), are listed in their own part, where nothing is decided by one being empty.
    const listings = code
      .slice(0, code.indexOf("\nmodule_requests_directory() {"))
      .split("\n")
      .filter((line) => line.includes("-mindepth 1 -maxdepth 1"));
    expect(listings.map((line) => line.trim())).toEqual([
      "find \"$storage\" -mindepth 1 -maxdepth 1 -printf '%f\\n'",
      // directory_entries: one `/` for each entry, whatever its name (the backup and restore mount
      // points, the restore's key directory).
      "find \"$1\" -mindepth 1 -maxdepth 1 -printf '%f/' 2>/dev/null",
      // The claims (ADR 0136 §1): one claim by its name, all of them, and a server's sign of life. A
      // look that fails says so, and is never "none".
      'there="$(find . -mindepth 1 -maxdepth 1 -name "$name" -printf x)" || exit 1',
      `find . -mindepth 1 -maxdepth 1 "(" -name "*.claim" -o -name "*.outcome" ")" -printf "%y %f\\n"' sh "$claims_root" "$install_id" 2>/dev/null)" ||`,
      'seen="$(find "$1" -mindepth 1 -maxdepth 1 -name "$2.alive" -printf "%Ts")" || exit 1',
      'find "$1" -mindepth 1 -maxdepth 1 -name "*.alive" ! -name "$2.alive" -printf "%Ts\\n" || exit 1',
      'there="$(find "$1" -mindepth 1 -maxdepth 1 -name "$2.alive" -printf x)" || exit 1',
      // take_backup_requests: what the Dashboard asked for (ADR 0167 §13), as with the modules' below.
      '[[ -n "$(find "$(backup_asked_directory)" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]] || return 0',
      'find "$(backup_asked_directory)" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + 2>/dev/null',
      'found="$(find "$1" -mindepth 1 -maxdepth 1 -type f -print 2>/dev/null)" || return 1',
      // keys_places: the keys repositories' places.
      "found=\"$(find \"$1\" -mindepth 1 -maxdepth 1 -name 'ekklesia*' -printf '%f\\n' 2>/dev/null)\" || return 1",
      'found="$(find "$part" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" || return 1',
      'found="$(find "$1" -mindepth 1 -maxdepth 1 -name "$2" -print 2>/dev/null)" || return 1',
      // kit_last_number: whatever is named as a kit's record, for a number no kit has yet.
      'records="$([[ ! -d "$(kit_records_directory)" ]] || find "$(kit_records_directory)" -mindepth 1 -maxdepth 1 -printf \'%f\\n\' 2>/dev/null)" &&',
      // share_answers: only whether the share answers at all.
      'timeout -k 5 "$CLAIMS_READ_SECONDS" find "$(backup_mount_point)" -mindepth 1 -maxdepth 1 -print >/dev/null 2>&1',
      // What the Dashboard asks about the platform itself, and who asked for a look (ADR 0152 §2): one that is
      // empty means that nobody asked.
      "done < <(find \"$(module_asked_directory)\" -mindepth 1 -maxdepth 1 -name '*.platform-*' -printf '%T@ %f\\0' | sort -z -n)",
      'update_asked() { [[ -n "$(find "$(update_offer_file looks)" -mindepth 1 -maxdepth 1 -type f -print -quit 2>/dev/null)" ]]; }',
      "mapfile -t looks < <(find \"$(update_offer_file looks)\" -mindepth 1 -maxdepth 1 -type f -printf '%f\\n')",
    ]);
    expect(code).toContain('[[ -d "$storage" && ! -L "$storage" ]] || return 1');
    for (const call of code
      .split("\n")
      .filter((line) => line.includes('listing="$(module_storage_listing)"'))) {
      expect(call).toMatch(/\|\| \{?$|\|\|$/u);
    }
    // A link is refused before the verifier's bind mount.
    const check = code.slice(code.indexOf("installed_module_check() {"));
    expect(check.indexOf("|| return 10")).toBeGreaterThan(0);
    expect(check.indexOf("|| return 10")).toBeLessThan(check.indexOf("docker run"));
  });

  it("finishes an interrupted configure when it is run again", async () => {
    const code = await installerCode();
    const start = code.indexOf("command_configure() {");
    const configure = code.slice(start, code.indexOf("\n}\n", start));
    // Each part done only if not yet done: the file, the record, then the running API's own setting.
    expect(configure).toContain('if [[ "$current_env" != "$value" ]]; then');
    expect(configure).toContain('if [[ "$current_record" != "$value" ]]; then');
    expect(configure).toContain('if [[ "$api_value" != "$value" ]]; then');
    expect(code).toContain(
      "a configure run was interrupted. Finish it by running ekklesia-install configure",
    );
    // The installer's own safeguards come before anything is changed.
    const firstChange = configure.indexOf("env_set EKKLESIA_PASSWORD_BREACH_CHECK");
    for (const safeguard of [
      "refuse_foreign_directories",
      'owned_directory "$etc_directory" && owned_directory "$state_directory"',
      "refuse_foreign_resources",
    ]) {
      expect(configure.indexOf(safeguard), safeguard).toBeGreaterThan(0);
      expect(configure.indexOf(safeguard), safeguard).toBeLessThan(firstChange);
    }
    // No Docker failure is read as "no API".
    expect(configure).not.toContain("2>/dev/null || true");
    expect(configure).toContain('api_container="$(compose ps --quiet api)" || die');
    // An ordinary run detects a configure that left the running API on the previous setting.
    const install = code.slice(code.indexOf("command_install() {"));
    expect(install.indexOf("refuse_interrupted_configure")).toBeGreaterThan(0);
    expect(install.indexOf("refuse_interrupted_configure")).toBeLessThan(
      install.indexOf("run_step"),
    );
    expect(code).toContain("the running API still has the previous breach check");
  });

  it("keeps the breach check off unless chosen, and changes it only through configure", async () => {
    const code = await installerCode();
    expect(code).toContain('answers[PASSWORD_BREACH_CHECK]="${value:-off}"');
    expect(code).toContain(
      "An install run never changes it: use ekklesia-install configure --password-breach-check <value>.",
    );
    expect(code).toContain("readonly OWNER_PENDING_STATUS=3");
    const catalog = await readFile(path.join(repositoryRoot, "deploy", "module-catalog"), "utf8");
    const entries = catalog
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"));
    // Reviewed first-party modules only: each an id and its repository on the canonical server.
    for (const entry of entries) {
      expect(entry).toMatch(
        /^[a-z][a-z0-9-]* https:\/\/github\.com\/ZayinSoftware\/[A-Za-z0-9._-]+$/u,
      );
    }
  });
});

describe("the installer test's builder-contention holder (#351)", () => {
  it("waits, bounded, for the lock instead of giving up while the poller probes it", async () => {
    const host = await readFile(
      path.join(repositoryRoot, "scripts", "lib", "installer-test-host.sh"),
      "utf8",
    );
    const start = host.indexOf("builder-contention)");
    const contention = host.slice(start, host.indexOf("\n  ;;\n", start));
    expect(start).toBeGreaterThan(0);
    // A single non-blocking attempt raced the poller's probe, and the lock was then never held.
    expect(contention).not.toContain("flock -n 9 || exit 1");
    expect(contention).toMatch(
      /for _ in \$\(seq 1 40\); do\s+flock -n 9 && exec sleep 900\s+sleep 0\.25\s+done\s+exit 1/u,
    );
  });
});

describe("searching command output in the installer test (#352)", () => {
  const listingPath = path.join(repositoryRoot, "scripts", "lib", "listing.sh");

  /** Runs a script under the installer test's own shell options, with scripts/lib/listing.sh sourced. */
  async function shell(script: string): Promise<{ code: number; stdout: string; stderr: string }> {
    const prologue = `set -Eeuo pipefail\nsource ${JSON.stringify(listingPath)}\n`;
    try {
      const { stdout, stderr } = await execFileAsync("bash", ["-c", prologue + script], {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
        maxBuffer: 16 * 1024 * 1024,
      });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string };
      return {
        code: failure.code ?? 1,
        stdout: failure.stdout ?? "",
        stderr: failure.stderr ?? "",
      };
    }
  }

  // Far longer than a pipe holds: piped into `grep -q`, the listing would still be writing when grep
  // exits at a match near its start, and pipefail would read the name as absent.
  const long = "seq 1 300000";

  it("finds a whole line anywhere in a long listing, and only a whole line", async () => {
    const result = await shell(
      [
        `first() { echo buildx_buildkit_x0_state; ${long}; }`,
        `last() { ${long}; echo buildx_buildkit_x0_state; }`,
        "listing_has_line buildx_buildkit_x0_state first && echo first-found",
        "listing_has_line buildx_buildkit_x0_state last && echo last-found",
        "listing_has_line buildx_buildkit_x0 first || echo part-absent",
        "listing_has_line buildx_buildkit_y0_state first || echo other-absent",
      ].join("\n"),
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout.split("\n")).toEqual([
      "first-found",
      "last-found",
      "part-absent",
      "other-absent",
      "",
    ]);
  });

  it("finds text in a long output's standard output or standard error", async () => {
    const result = await shell(
      [
        `logs() { echo "start the-secret"; ${long}; echo "an error with another-secret" >&2; }`,
        "output_has_text the-secret logs && echo stdout-found",
        "output_has_text another-secret logs && echo stderr-found",
        "output_has_text not-there logs || echo absent",
      ].join("\n"),
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toBe("stdout-found\nstderr-found\nabsent\n");
  });

  it("stops the test when the command fails, never reading that as absent or printing what it captured", async () => {
    const failing = "failing() { echo the-listing; echo the-error >&2; return 3; }";
    const stopped = (search: string, needle: string) =>
      shell(
        [
          failing,
          `if ${search} ${needle} failing; then echo found; else echo absent; fi`,
          "echo unreachable",
        ].join("\n"),
      );
    const message = "listing: failing failed, so its output could not be searched\n";
    // A listing's own error messages still reach the log; its output is never printed.
    const listing = await stopped("listing_has_line", "the-listing");
    expect(listing).toEqual({ code: 2, stdout: "", stderr: `the-error\n${message}` });
    // A leak check captures both streams, and prints neither.
    const text = await stopped("output_has_text", "the-listing");
    expect(text).toEqual({ code: 2, stdout: "", stderr: message });
  });

  it("is how both installer test scripts search Docker's output: no Docker command is piped into grep", async () => {
    for (const file of ["scripts/test-installer.sh", "scripts/lib/installer-test-host.sh"]) {
      const code = (await readFile(path.join(repositoryRoot, file), "utf8"))
        .split("\n")
        .filter((line) => !/^\s*#/u.test(line))
        .join("\n")
        // A command continued onto the next line is one command.
        .replaceAll(/\\\n\s*/gu, " ")
        .replaceAll(/\|\n\s*/gu, "| ");
      expect(code, file).not.toMatch(/\bdocker\b[^\n|]*\|\s*grep\b/u);
    }
    const test = await readFile(path.join(repositoryRoot, "scripts", "test-installer.sh"), "utf8");
    const host = await readFile(
      path.join(repositoryRoot, "scripts", "lib", "installer-test-host.sh"),
      "utf8",
    );
    expect(test).toContain('source "$repository_root/scripts/lib/listing.sh"');
    expect(host).toContain('source "$(dirname "${BASH_SOURCE[0]}")/listing.sh"');
    expect(host).toContain('output_has_text "$password" docker logs "$container"');
  });
});

/**
 * A compatibility fixture's golden.txt as this installer prints it: since S10c, `migrate` mounts the
 * installation report read-only (ADR 0102 §16, D4), and since ADR 0130 `api` does too, for Settings →
 * System, in resources.yaml and so in the compose step's inputs. `api` has the setup's directory beside
 * it (ADR 0135 §8). The next run rewrites resources.yaml; `migrate` never runs as a service, and `api`
 * is recreated once to gain the mounts (scripts/test-installer.sh, "an installation from before the
 * report"). `count` is how many `migrate` definitions the fixture prints, and as many `api` ones.
 */
function withReportMount(golden: string, count: number): string {
  const mounted =
    /^( {2}(?:api|migrate):\n {4}labels:\n {6}org\.ekklesia\.install\.id: "[^"\n]+"\n {6}org\.ekklesia\.install\.instance: "([^"\n]+)"\n {4}deploy:\n {6}resources:\n {8}limits:\n {10}cpus: "1\.0"\n {10}memory: 768M\n)/gmu;
  const found = golden.match(mounted) ?? [];
  expect(found.filter((definition) => definition.startsWith("  migrate:"))).toHaveLength(count);
  expect(found.filter((definition) => definition.startsWith("  api:"))).toHaveLength(count);
  return golden.replaceAll(mounted, (_, definition: string, instance: string) => {
    const api = definition.startsWith("  api:");
    return `${definition}${[
      "    environment:",
      "      EKKLESIA_INSTALLATION_REPORT_FILE: /run/ekklesia/report/installation-report.json",
      ...(api ? ["      EKKLESIA_SETUP_DIR: /run/ekklesia/setup"] : []),
      "    volumes:",
      "      - type: bind",
      `        source: <work>/state/${instance}/report`,
      "        target: /run/ekklesia/report",
      "        read_only: true",
      "        bind:",
      "          create_host_path: false",
      ...(api
        ? [
            "      - type: bind",
            `        source: <work>/state/${instance}/setup`,
            "        target: /run/ekklesia/setup",
            "        bind:",
            "          create_host_path: false",
          ]
        : []),
      "",
    ].join("\n")}`;
  });
}

/**
 * Dashboard mail's host directory (ADR 0107, D8), which joins each instance's compose.env after its
 * audit directory: an installation made before it re-runs the compose step once, to mount that
 * directory, and nothing else of compose.env changes. `instances` names, in order, each audit
 * directory line the golden record holds.
 */
function withMailDirectory(golden: string, instances: readonly string[]): string {
  const auditDirectory = /^EKKLESIA_AUDIT_HOST_DIR=<work>\/state\/([a-z]+)\/audit\n/gmu;
  expect([...golden.matchAll(auditDirectory)].map((match) => match[1])).toEqual(instances);
  return golden.replaceAll(
    auditDirectory,
    (line, instance: string) => `${line}EKKLESIA_MAIL_HOST_DIR=<work>/state/${instance}/mail\n`,
  );
}

/**
 * What the Dashboard's requests give `api`, for modules (ADR 0143) and for a backup now (ADR 0167 §13):
 * where it asks, which it may write, and where it is told, which it may only read. Applied to golden
 * output from before them, with the report mount already added (withReportMount), once for each instance's
 * `api` and to nothing else.
 */
function withRequests(golden: string, count: number): string {
  const api =
    /^( {2}api:\n(?: {4}.*\n)*? {4}environment:\n {6}EKKLESIA_INSTALLATION_REPORT_FILE: .*\n(?: {6}.*\n)*)( {4}volumes:\n {6}- type: bind\n {8}source: <work>\/state\/([a-z]+)\/report\n(?: {6,}.*\n)*)/gmu;
  expect(golden.match(api) ?? []).toHaveLength(count);
  const mounts = (instance: string, name: string) => [
    "      - type: bind",
    `        source: <work>/state/${instance}/${name}/asked`,
    `        target: /run/ekklesia/${name}/asked`,
    "        bind:",
    "          create_host_path: false",
    "      - type: bind",
    `        source: <work>/state/${instance}/${name}/told`,
    `        target: /run/ekklesia/${name}/told`,
    "        read_only: true",
    "        bind:",
    "          create_host_path: false",
  ];
  return golden.replaceAll(
    api,
    (_, environment: string, volumes: string, instance: string) =>
      `${environment}      EKKLESIA_MODULE_REQUESTS_DIR: /run/ekklesia/module-requests\n      EKKLESIA_BACKUP_REQUESTS_DIR: /run/ekklesia/backup-requests\n${volumes}${[
        ...mounts(instance, "module-requests"),
        ...mounts(instance, "backup-requests"),
        "",
      ].join("\n")}`,
  );
}

/**
 * What tells `audit` that the installer's door is closed (ADR 0152 §6): the directory where `api` is told,
 * to read, and nothing of where it asks. Applied to golden output from before it, once for each instance's
 * `audit` and to nothing else.
 */
function withAuditDoor(golden: string, instances: readonly string[]): string {
  const audit =
    /^ {2}audit:\n {4}labels:\n(?: {6}.*\n)*? {6}[a-z.]+instance: "([a-z]+)"\n(?: {6}.*\n)* {4}deploy:\n(?: {6,}.*\n)*/gmu;
  expect([...golden.matchAll(audit)].map((match) => match[1])).toEqual(instances);
  return golden.replaceAll(
    audit,
    (definition, instance: string) =>
      `${definition}${[
        "    environment:",
        "      EKKLESIA_MODULE_REQUESTS_DIR: /run/ekklesia/module-requests",
        "    volumes:",
        "      - type: bind",
        `        source: <work>/state/${instance}/module-requests/told`,
        "        target: /run/ekklesia/module-requests/told",
        "        read_only: true",
        "        bind:",
        "          create_host_path: false",
        "",
      ].join("\n")}`,
  );
}

/**
 * `api`'s own address on the ingress network (ADR 0152 §9), which the waiting page has while the API is away: a proxy
 * that looked the name up once finds either there. It is outside the range that Docker hands out, as the proxy's is,
 * which stays the same, and so does the network. Applied to golden output from before it, `times` times.
 */
function withApiAddress(golden: string, times: number): string {
  const trusted =
    /TRUSTED_PROXIES: (10\.249\.\d+)\.254\/32\nservices:\n {2}api:\n {4}networks:\n {6}ingress:\n/gu;
  expect(golden.match(trusted)).toHaveLength(times);
  return golden.replaceAll(
    trusted,
    (before, subnet: string) => `${before}        ipv4_address: ${subnet}.252\n`,
  );
}

describe("an installation made before S3a, re-run by this installer (ADR 0102 S3)", () => {
  it("computes every same-origin setting, input and Compose argument as main's installer did before S3a", async () => {
    const fixture = path.join(repositoryRoot, "tests", "fixtures", "installer-same-origin");
    const { stdout } = await execFileAsync(
      "bash",
      [path.join(fixture, "probe.sh"), installerPath],
      {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    // golden.txt is what the installer on main before S3a (5dc516a) printed from the same inputs. A
    // difference means an installation made before S3a would have its settings, its steps' inputs, or
    // its Compose project changed by the next run, with no networking answer given.
    //
    // Four differences are intended, and are the only ones allowed, each applied here rather than by
    // editing golden.txt, so the evidence stays exactly what that installer printed: `migrate`'s and
    // `api`'s report mount, with the setup's directory for `api` (withReportMount), what `api` asks of
    // the server (withRequests), what tells `audit` that the door is closed (withAuditDoor), and
    // Dashboard mail's host directory in compose.env (withMailDirectory).
    const golden = await readFile(path.join(fixture, "golden.txt"), "utf8");
    expect(stdout).toBe(
      withMailDirectory(
        withAuditDoor(withRequests(withReportMount(golden, 2), 2), ["main", "main"]),
        ["main", "main"],
      ),
    );
  });
});

describe("an installation made with an existing proxy by S3a part 1, re-run by this installer (ADR 0102 S3)", () => {
  it("keeps its recorded networking, ingress overlay, proxy routes and step inputs, same and split origins", async () => {
    const fixture = path.join(repositoryRoot, "tests", "fixtures", "installer-existing-proxy");
    const { stdout } = await execFileAsync(
      "bash",
      [path.join(fixture, "probe.sh"), installerPath],
      {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    // golden.txt is what the installer on main at 569ba12 (S3a part 1) printed from the same inputs and
    // the `network` file it recorded. A difference means an installation made with PROXY=existing would
    // have its networking record, its ingress network, its proxy's routes, or its steps' inputs changed
    // by the next run. The differences allowed are `migrate`'s and `api`'s report mount, with the setup's
    // directory for `api` (withReportMount), what `api` asks of the server for modules
    // (withRequests), what tells `audit` that the door is closed (withAuditDoor), `api`'s address on the
    // ingress network (withApiAddress), and Dashboard mail's host directory in compose.env (withMailDirectory).
    const golden = await readFile(path.join(fixture, "golden.txt"), "utf8");
    expect(stdout).toBe(
      withMailDirectory(
        withAuditDoor(withRequests(withReportMount(withApiAddress(golden, 4), 2), 2), ["x", "m"]),
        ["x", "m"],
      ),
    );
  });
});

describe("the installer's networking checks, with Docker and the host stubbed (ADR 0104)", () => {
  it("tells private addresses from public ones", async () => {
    const result = await withInstaller(
      [
        'for a in 127.0.0.1 10.1.2.3 192.168.10.20 172.16.0.1 172.31.255.254 169.254.1.1 100.64.0.1 100.127.9.9 ::1 fe80::1 fd12::1 fc00::1; do private_address "$a" || echo "public? $a"; done',
        'for a in 8.8.8.8 172.15.0.1 172.32.0.1 100.63.0.1 100.128.0.1 203.0.113.5 2001:db8::1; do private_address "$a" && echo "private? $a"; done',
        "echo done",
      ].join("\n"),
    );
    expect(result).toEqual({ code: 0, output: "done\n" });
  });

  it("refuses, in private mode, a proxy that listens on a public address of the host", async () => {
    // docker inspect of the proxy: name|network mode|published host addresses.
    const run = (inspect: string, addresses: string) =>
      withInstaller(
        [
          `docker() { [[ "$1" == inspect ]] && printf '%s\\n' ${JSON.stringify(inspect)}; }`,
          `ip() { printf '%s\\n' ${addresses
            .split(" ")
            .map((a, i) => JSON.stringify(`${i + 1}: eth${i} inet ${a}/24 scope global`))
            .join(" ")}; }`,
          "project=ekklesia-main; refuse_public_proxy proxy-id && echo private",
        ].join("\n"),
      );
    // Bound to every address: private only when every address of the host is.
    expect(await run("/proxy|bridge|0.0.0.0 :: ", "127.0.0.1 192.168.1.10")).toEqual({
      code: 0,
      output: "private\n",
    });
    const wildcard = await run("/proxy|bridge|0.0.0.0 ", "127.0.0.1 203.0.113.5");
    expect(wildcard.code).toBe(1);
    expect(wildcard.output).toContain(
      "PRIVATE=yes, but your proxy proxy listens on a public address of this host: 203.0.113.5.",
    );
    // Bound to one private address: private, whatever else the host has.
    expect(await run("/proxy|bridge|127.0.0.1 ", "203.0.113.5")).toEqual({
      code: 0,
      output: "private\n",
    });
    // On the host's own network: every address of the host counts.
    const hostNetwork = await run("/proxy|host|", "10.0.0.2 2001:db8::5");
    expect(hostNetwork.code).toBe(1);
    expect(hostNetwork.output).toContain("listens on a public address of this host: 2001:db8::5.");
  });

  it("reads the host name registry under the root, and fails closed on what it cannot read", async () => {
    const setup = [
      'etc_root="$WORK/etc"; instance=new; install_id=""; etc_directory="$etc_root/new"; MARKER="$MARKER_NAME"',
      'mkdir -p "$etc_root/one" "$etc_root/old/env" "$etc_root/env" "$etc_root/new"',
      'touch "$etc_root/one/$MARKER" "$etc_root/old/$MARKER" "$etc_root/new/$MARKER"',
      "printf 'hostnames=one.example.org storage.one.example.org\\n' >\"$etc_root/one/network\"",
      "printf 'EKKLESIA_IDENTITY_BASE_URL=https://old.example.org\\nS3_DELIVERY_ENDPOINT=https://storage.old.example.org\\n' >\"$etc_root/old/env/ekklesia.env\"",
      "printf 'EKKLESIA_IDENTITY_BASE_URL=https://Manual.Example.org.\\n' >\"$etc_root/env/ekklesia.env\"",
      "printf 'hostnames=new.example.org\\n' >\"$etc_root/new/network\"",
    ].join("\n");
    const known = await withInstaller(`${setup}\nknown_hostnames`);
    expect(known).toEqual({
      code: 0,
      output: [
        "old.example.org old",
        "storage.old.example.org old",
        "one.example.org one",
        "storage.one.example.org one",
        "manual.example.org the manually configured deployment",
        "",
      ].join("\n"),
    });
    // Another installation's directory made by the installer, with no host names to read: fails closed.
    const unreadable = await withInstaller(
      `${setup}\nmkdir "$etc_root/half"; touch "$etc_root/half/$MARKER"\nknown_hostnames && echo read`,
    );
    expect(unreadable.code).toBe(1);
    expect(unreadable.output).toContain("the host names of half cannot be read");
    // A link to an installation is never followed.
    const linked = await withInstaller(
      `${setup}\nln -s "$etc_root/one" "$etc_root/alias"\nknown_hostnames && echo read`,
    );
    expect(linked.code).toBe(1);
    expect(linked.output).toContain(
      "is a link to an installation; the installer never follows one.",
    );
  });

  it("keeps every DNS label of the ingress aliases within 63 characters, for the longest instance name", async () => {
    // INSTANCE allows 54 characters, so the Compose project is up to 63. A label over 63 does not
    // resolve, and the proxy's route to that service fails (502).
    const longest = `a${"b".repeat(53)}`;
    const result = await withInstaller(
      [
        `instance=${longest}; project="ekklesia-$instance"; install_id=x; etc_directory="$WORK/etc"`,
        'mkdir -p "$etc_directory"; printf "ingress-subnet=10.249.230.0/24\\n" >"$etc_directory/network"',
        "ingress_content",
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    const aliases = [...result.output.matchAll(/^ {10}- (\S+)$/gmu)].map((match) => match[1] ?? "");
    expect(aliases).toEqual([`api.ekklesia-${longest}`, `object-storage.ekklesia-${longest}`]);
    for (const alias of aliases) {
      for (const label of alias.split(".")) expect(label.length, alias).toBeLessThanOrEqual(63);
    }
  });

  it("chooses an ingress subnet clear of every Docker network and route", async () => {
    const result = await withInstaller(
      [
        "docker() {",
        '  case "$1 $2" in',
        '  "network ls") printf "n1\\nn2\\n" ;;',
        '  "network inspect") [[ "${@: -1}" == n1 ]] && printf "10.249.220.0/24\\n" || printf "10.249.0.0/22\\nfd00::/64\\n" ;;',
        "  esac",
        "}",
        "ip() { printf 'default via 192.168.1.1 dev eth0\\n10.249.221.0/24 dev wg0 scope link\\nlocal 10.249.222.7 dev lo table local\\n'; }",
        "choose_ingress_subnet",
      ].join("\n"),
    );
    // .220 is a network, .221 a route, .222 holds a local address: the first free /24 is .223.
    expect(result).toEqual({ code: 0, output: "10.249.223.0/24\n" });
  });

  // --- PROXY=other: the routing service and its Unix socket (ADR 0104 §12, S3a part 2a) ---------------

  /** The answers of an installation with PROXY=other, under $WORK, for the functions that read them. */
  const otherSetup = (origins: "same" | "split") =>
    [
      `checkout=${JSON.stringify(repositoryRoot)}; instance=main; project=ekklesia-main; install_id=id-1; source_revision=rev`,
      'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
      "answers[PROXY]=other; answers[PRIVATE]=yes; answers[HOSTNAME]=ekklesia.example.org",
      "answers[STORAGE_HOSTNAME]=storage.example.org; routing_gid=4242",
      `answers[ORIGINS]=${origins}`,
      origins === "split" ? "answers[DASHBOARD_HOSTNAME]=dashboard.example.org" : "",
    ].join("\n");

  it("serves every site of the routes on the group-only socket, with the routing certificate, and nothing else", async () => {
    for (const origins of ["same", "split"] as const) {
      const result = await withInstaller(
        `${otherSetup(origins)}\nhost_identity() { echo sha256:this-server; }\nrouting_caddyfile_content`,
      );
      expect(result.code, result.output).toBe(0);
      const config = result.output;
      const sites = [...config.matchAll(/^(\S+) \{$/gmu)].map((match) => match[1]);
      const expected =
        origins === "split"
          ? ["dashboard.example.org", "ekklesia.example.org", "storage.example.org"]
          : ["ekklesia.example.org", "storage.example.org"];
      // The health listener, the snippet, and exactly the installation's host names.
      expect(sites).toEqual(["http://127.0.0.1:2020", "(ekklesia_forwarding)", ...expected]);
      for (const site of expected) {
        const block = config.slice(config.indexOf(`${site} {\n`));
        expect(block).toMatch(
          new RegExp(
            `^${site.replaceAll(".", "\\.")} \\{\\n\\tbind unix//run/ekklesia-routing/routing\\.sock\\|0220\\n\\ttls /etc/caddy/routing/routing\\.crt /etc/caddy/routing/routing\\.key\\n\\theader Ekklesia-Server [0-9a-f]{32}\\n`,
            "u",
          ),
        );
      }
      // Never world-writable, no ACME, no administration endpoint, and client addresses from the socket.
      expect(config).not.toContain("|0222");
      expect(config).toContain("\tauto_https off\n");
      expect(config).toContain("\tadmin off\n");
      expect(config).toContain("\t\ttrusted_proxies_unix\n");
      expect(config).not.toMatch(/trusted_proxies static/u);
      expect(config).not.toContain("{$");
      expect(config).not.toContain("acme");
      // The routes are the example's: the forwarding rules, and object storage verified by the CA.
      expect(config).toContain("header_up X-Forwarded-For {client_ip}");
      expect(config).toContain("tls_trust_pool file /etc/caddy/ekklesia-ca.crt");
    }
  });

  it("says with each answer which server it came from, the same on every run, and nothing that tells more", async () => {
    const said = async (host: string, instance = "main") => {
      const result = await withInstaller(
        `${otherSetup("same")}\nhost_identity() { echo ${host}; }\ninstance=${instance}\nrouting_caddyfile_content`,
      );
      expect(result.code, result.output).toBe(0);
      return [...result.output.matchAll(/^\theader Ekklesia-Server (\S+)$/gmu)].map(
        (one) => one[1],
      );
    };
    const here = await said("sha256:one");
    expect(here).toHaveLength(2);
    expect(new Set(here).size).toBe(1);
    expect(await said("sha256:one")).toEqual(here);
    expect("sha256:one").not.toContain(here[0]);
    // Another server, also one with everything of this one restored, and another installation on this one.
    expect((await said("sha256:two"))[0]).not.toBe(here[0]);
    expect((await said("sha256:one", "chapel"))[0]).not.toBe(here[0]);
    // No answer claims a server that can't be told from others.
    expect(await said("unstable")).toEqual([]);
  });

  it("records the group only for PROXY=other, and resolves PROXY_GROUP to its number", async () => {
    const network = await withInstaller(
      [
        otherSetup("same"),
        'mkdir -p "$etc_directory"',
        "write_if_changed() { printf '%s\\n' \"$4\"; }",
        "write_network 10.249.225.0/24",
        "answers[PROXY]=existing; write_network 10.249.225.0/24",
      ].join("\n"),
    );
    expect(network.code, network.output).toBe(0);
    const [other, existing] = network.output.split("proxy=").slice(1);
    expect(other).toContain("ingress-subnet=10.249.225.0/24\nproxy-group=4242\n");
    expect(existing).not.toContain("proxy-group");

    const groups = await withInstaller(
      [
        "getent() { [[ \"$1 $2\" == 'group www-data' ]] && echo 'www-data:x:33:'; }",
        "group_id www-data; group_id 0042; group_id nobody-here || echo none",
      ].join("\n"),
    );
    expect(groups).toEqual({ code: 0, output: "33\n42\nnone\n" });
  });

  it("refuses root's group, another recorded group, and a socket path too long for a Unix socket", async () => {
    const base = [
      otherSetup("same"),
      'mkdir -p "$etc_directory"',
      "getent() { case \"$2\" in www-data) echo 'www-data:x:33:' ;; root) echo 'root:x:0:' ;; esac; }",
      "operator_input=0",
    ].join("\n");
    const root = await withInstaller(`${base}\nanswers[PROXY_GROUP]=root; resolve_routing_group`);
    expect(root.code).toBe(1);
    expect(root.output).toContain("PROXY_GROUP cannot be root's group");
    const changed = await withInstaller(
      `${base}\nprintf 'proxy-group=44\\n' >"$etc_directory/network"\nanswers[PROXY_GROUP]=www-data; resolve_routing_group`,
    );
    expect(changed.code).toBe(1);
    expect(changed.output).toContain(
      "PROXY_GROUP differs from what instance main was installed with (group 44)",
    );
    const recorded = await withInstaller(
      `${base}\nprintf 'proxy-group=44\\n' >"$etc_directory/network"\nresolve_routing_group; echo "$routing_gid"`,
    );
    expect(recorded).toEqual({ code: 0, output: "44\n" });
    const long = await withInstaller(
      [
        base,
        `state_root="/${"s".repeat(80)}"`,
        "answers[PROXY_GROUP]=www-data; answers[ORIGINS]=same; answers[PRIVATE]=yes",
        "resolve_network_answers",
      ].join("\n"),
    );
    expect(long.code).toBe(1);
    expect(long.output).toContain("more than a Unix socket's path may hold");
  });

  /** A `stat` stand-in: everything root's, mode 755, but for the names in FOREIGN (uid 1000) and LOOSE (777). */
  const statStub = [
    "stat() {",
    '  [[ "$1" == -c ]] || { command stat "$@"; return; }',
    '  local format="$2" path="${@: -1}" owner=0 mode=755 name',
    '  name="${path##*/}"; [[ -n "$name" ]] || name=/',
    '  [[ " ${FOREIGN:-} " != *" ${name} "* ]] || owner=1000',
    '  [[ " ${LOOSE:-} " != *" ${name} "* ]] || mode=777',
    '  [[ " ${STICKY:-} " != *" ${name} "* ]] || mode=1777',
    '  case "$format" in',
    "    '%u') echo \"$owner\" ;;",
    "    '%u %a') echo \"$owner $mode\" ;;",
    '    *) command stat "$@" ;;',
    "  esac",
    "}",
  ].join("\n");

  it("refuses an endpoint holding anything but root's marker, CA and socket, or under a directory others can write", async () => {
    const check = (extra: string) =>
      withInstaller(
        [
          statStub,
          'directory="$WORK/endpoint"; mkdir -p "$directory"',
          'touch "$directory/$MARKER_NAME" "$directory/ca.crt"',
          extra,
          'routing_endpoint_foreign "$directory"; routing_endpoint_entries_allowed "$directory" && echo allowed || echo refused',
        ].join("\n"),
      );
    expect((await check("")).output).toBe("allowed\n");
    expect((await check('touch "$directory/notes.txt"')).output).toMatch(
      /notes\.txt is not the installation's\nrefused\n$/u,
    );
    expect((await check('ln -s /etc/passwd "$directory/routing.sock"')).output).toMatch(
      /refused\n$/u,
    );
    expect(
      (await check('rm "$directory/ca.crt"; ln -s /etc/hosts "$directory/ca.crt"')).output,
    ).toMatch(/refused\n$/u);
    // A regular file where the socket goes is not a socket.
    expect((await check('touch "$directory/routing.sock"')).output).toMatch(/refused\n$/u);
    // Another owner's entry is foreign, and so is the directory itself, or one above it others can write.
    expect((await check("FOREIGN=ca.crt")).output).toMatch(
      /ca\.crt is not a file of root's\nrefused\n$/u,
    );
    expect((await check("FOREIGN=endpoint")).output).toMatch(/endpoint is not root's\nrefused\n$/u);
    const loose = await check('LOOSE="${WORK##*/}"');
    expect(loose.output).toMatch(
      /a directory above .* is not root's alone, or is a link\nrefused\n$/u,
    );
    // A directory with the sticky bit (as /tmp) is safe above it: no one else can replace root's entries.
    expect((await check('STICKY="${WORK##*/}"')).output).toBe("allowed\n");
  });

  it("fences the routing service before refusing an unsafe directory above the endpoint", async () => {
    const run = (setup: string) =>
      withInstaller(
        [
          statStub,
          'state_root="$WORK/state"; instance=main; mkdir -p "$state_root/.routing/main"',
          "fence_routing_service() { echo fenced; }",
          setup,
          'ensure_routing_endpoint; echo "not refused"',
        ].join("\n"),
      );
    // `.routing` writable by others: fenced first, then refused, with nothing changed.
    const loose = await run("LOOSE=.routing");
    expect(loose.code).toBe(1);
    expect(loose.output).toMatch(
      /^fenced\n.*\.routing, or a directory above it, is not root's alone/u,
    );
    expect(loose.output).toContain("the routing service is stopped");
    // The state root itself another user's: the same.
    const foreign = await run("FOREIGN=state");
    expect(foreign.code).toBe(1);
    expect(foreign.output).toMatch(/^fenced\n/u);
    // A missing `.routing` under an unsafe directory: fenced too, and nothing made.
    const missing = await run('rm -r "$state_root/.routing"; LOOSE=state');
    expect(missing.code).toBe(1);
    expect(missing.output).toMatch(/^fenced\n.*a directory above .*\.routing is not root's alone/u);
  });

  it("needs a Docker daemon on this host, with this host's ids, shown through a bind mount", async () => {
    const run = (seen: string, kernel = "") =>
      withInstaller(
        [
          `checkout=${JSON.stringify(repositoryRoot)}; etc_root="$WORK"; instance=main; routing_gid=4242`,
          "chgrp() { :; }",
          // The daemon's kernel, from a container without the probe; with it, the daemon's view of the
          // probe: its owner and group, then its content.
          `docker() { printf '%s\\n' "$*" >>"$WORK/runs"; local a mount=""; for a in "$@"; do [[ "$a" != type=bind,source=*,target=/probe,readonly ]] || { mount="\${a#type=bind,source=}"; mount="\${mount%,target=*}"; }; done; if [[ -z "$mount" ]]; then ${kernel ? `printf '%s\\n' ${JSON.stringify(kernel)}` : "cat /proc/sys/kernel/random/boot_id"}; else printf '%s\\n' ${JSON.stringify(seen)}; cat "$mount/nonce"; fi; }`,
          "require_local_docker && echo local",
          'ls -A "$WORK" | grep -c docker-probe || true',
          'grep -c -- "--pull missing --network none --read-only --cap-drop ALL --security-opt no-new-privileges --label org.ekklesia.install.instance=main " "$WORK/runs"',
        ].join("\n"),
      );
    // Both probe containers: the kernel's, then the file's, each pulling the pinned image if missing.
    expect(await run("0:4242")).toEqual({ code: 0, output: "local\n0\n2\n" });
    // Another group across the boundary, or another owner (ids remapped): refused, and the probe removed.
    for (const seen of ["0:0", "100000:4242"]) {
      const refused = await run(seen);
      expect(refused.code, seen).toBe(1);
      expect(refused.output).toContain(
        "PROXY=other needs the Docker daemon on this host, with this host's user and group ids: a file this run wrote did not read back the same",
      );
    }
    // Another kernel: refused before any file is written for it.
    const remote = await run("0:4242", "0b5e1c4a-3f2d-4e6b-9a8c-7d6e5f4a3b2c");
    expect(remote.code).toBe(1);
    expect(remote.output).toContain("it runs on another kernel (a remote daemon)");
  });

  it("refuses, in private mode, a proxy on this host listening on a public address: TCP or UDP, on 80, 443 or PROXY_PORTS", async () => {
    const lines = (listeners: string) =>
      listeners
        .split(",")
        .filter(Boolean)
        .map((l) => JSON.stringify(`UNCONN 0 4096 ${l} 0.0.0.0:*`))
        .join(" ");
    const run = (tcp: string, udp: string, addresses: string, ports = "") =>
      withInstaller(
        [
          `ss() { case "$1" in -Hltn) printf '%s\\n' ${lines(tcp)} ;; -Hlun) printf '%s\\n' ${lines(udp)} ;; esac; }`,
          `ip() { printf '%s\\n' ${addresses
            .split(" ")
            .map((a, i) => JSON.stringify(`${i + 1}: eth${i} inet ${a}/24 scope global`))
            .join(" ")}; }`,
          `proxy_ports=${JSON.stringify(ports)}`,
          "refuse_public_host_listeners && echo private",
        ].join("\n"),
      );
    expect(await run("127.0.0.1:443,192.168.1.5:80", "192.168.1.5:443", "203.0.113.5")).toEqual({
      code: 0,
      output: "private\n",
    });
    // A port neither 80, 443 nor named is not inspected (the run says so).
    expect(await run("203.0.113.5:8443", "", "203.0.113.5")).toEqual({
      code: 0,
      output: "private\n",
    });
    const tcp = await run("203.0.113.5:443", "", "203.0.113.5 192.168.1.5");
    expect(tcp.code).toBe(1);
    expect(tcp.output).toContain(
      "PRIVATE=yes, but this host listens on a public address: 203.0.113.5:443 (TCP or UDP, on 80, 443 or PROXY_PORTS).",
    );
    // HTTP/3: UDP 443.
    const udp = await run("", "203.0.113.5:443", "203.0.113.5 192.168.1.5");
    expect(udp.code).toBe(1);
    expect(udp.output).toContain("public address: 203.0.113.5:443");
    // A port the operator named.
    const named = await run("[2001:db8::5]:8443", "", "192.168.1.5", "8443");
    expect(named.code).toBe(1);
    expect(named.output).toContain("public address: 2001:db8::5:8443");
    // Bound to every address: private only when every address of the host is.
    expect(await run("0.0.0.0:443,[::]:443", "*:443", "127.0.0.1 192.168.1.10")).toEqual({
      code: 0,
      output: "private\n",
    });
    const wildcard = await run("*:80", "", "192.168.1.10 203.0.113.5");
    expect(wildcard.code).toBe(1);
    expect(wildcard.output).toContain("on a public address: 203.0.113.5 (");
  });
});

describe("starting services on a slow server", () => {
  // Each `compose up` and each wait is one line of $WORK/calls; `up` succeeds once $WORK/well exists.
  const start = (looks: string) =>
    withInstaller(
      [
        'state_directory="$WORK"; mkdir "$WORK/logs"; require_data_volumes() { :; }',
        'without_lock() { "$@"; }; sleep() { echo "wait $*" >>"$WORK/calls"; }',
        `compose() { case "$1" in up) echo up >>"$WORK/calls"; [[ -f "$WORK/well" ]] || { echo "container api is unhealthy" >&2; return 1; } ;; ps) ${looks} ;; esac; }`,
        'compose_up services && echo started || echo "not started"; cat "$WORK/calls"',
      ].join("\n"),
    );

  it("gives a container that missed its first health checks the time to pass one", async () => {
    const result = await start(
      'if (( $(grep -c wait "$WORK/calls") < 3 )); then printf "healthy\\nunhealthy\\n"; else touch "$WORK/well"; printf "healthy\\nhealthy\\n"; fi',
    );
    expect(result.output).toBe("started\nup\nwait 5\nwait 5\nwait 5\nup\n");
  });

  it("tries again at once when nothing runs, and gives up a minute later on what stays unhealthy", async () => {
    const nothing = await start(":");
    expect(nothing.output).toBe("not started\nup\nwait 5\nup\ncontainer api is unhealthy\n");
    const never = await start("echo unhealthy");
    expect(never.output).toBe(
      `not started\nup\n${"wait 5\n".repeat(13)}up\ncontainer api is unhealthy\n`,
    );
  });
});

describe("the image builder's memory: BUILD_MEMORY, with no swap, as the kernel applies it (#68)", () => {
  const BUILDER =
    "BUILD_MEMORY=256M; BUILD_CPUS=2; answers[BUILD_MEMORY]=256M; answers[BUILD_CPUS]=2; builder_name=b";

  it("asks Docker for no swap, and records and checks it with the other limits", async () => {
    const code = await installerCode();
    const ensure = code.slice(
      code.indexOf("ensure_builder() {"),
      code.indexOf("builder_oom_kills() {"),
    );
    // Refused before any builder is made or replaced where Docker can't limit swap.
    expect(ensure.indexOf("{{.SwapLimit}}")).toBeGreaterThan(0);
    expect(ensure.indexOf("{{.SwapLimit}}")).toBeLessThan(ensure.indexOf("builder_state"));
    // Docker's record, then the kernel's, once the builder runs.
    expect(code).toContain(
      "{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.CpuQuota}}",
    );
    expect(code).toContain(
      '"$(builder_memory_bytes) $(builder_memory_bytes) $(builder_cpu_quota) 100000"',
    );
    // The kernel's, after a restart when it no longer holds them, last.
    expect(ensure).toMatch(
      /docker buildx inspect --bootstrap "\$builder_name"[^\n]*\n(\s*#[^\n]*\n)*\s*if ! builder_effective_limits_match; then\n[^\n]*\n\s*docker restart "\$\(builder_container\)"[^\n]*\n\s*docker buildx inspect --bootstrap "\$builder_name"[^\n]*\n\s*fi\n\s*builder_effective_limits_hold\n\}/u,
    );
    // Never the host's swap: the installer changes no swap setting.
    expect(code).not.toMatch(/swapoff|swapon|vm\.swappiness/u);
  });

  it("reads memory, swap beyond it, and CPU from cgroup v2 and v1, and says when swap isn't counted", async () => {
    const result = await withInstaller(
      [
        'v2="$WORK/v2"; mkdir -p "$v2"',
        'printf "268435456\\n" >"$v2/memory.max"; printf "0\\n" >"$v2/memory.swap.max"; printf "200000 100000\\n" >"$v2/cpu.max"',
        'sh -c "$BUILDER_LIMITS_PROBE" probe "$v2"',
        'printf "268435456\\n" >"$v2/memory.swap.max"; sh -c "$BUILDER_LIMITS_PROBE" probe "$v2"',
        'rm "$v2/memory.swap.max"; sh -c "$BUILDER_LIMITS_PROBE" probe "$v2"',
        'v1="$WORK/v1"; mkdir -p "$v1/memory" "$v1/cpu"',
        'printf "268435456\\n" >"$v1/memory/memory.limit_in_bytes"; printf "268435456\\n" >"$v1/memory/memory.memsw.limit_in_bytes"',
        'printf "200000\\n" >"$v1/cpu/cpu.cfs_quota_us"; printf "100000\\n" >"$v1/cpu/cpu.cfs_period_us"',
        'sh -c "$BUILDER_LIMITS_PROBE" probe "$v1"',
        'printf "536870912\\n" >"$v1/memory/memory.memsw.limit_in_bytes"; sh -c "$BUILDER_LIMITS_PROBE" probe "$v1"',
        'rm "$v1/memory/memory.memsw.limit_in_bytes"; sh -c "$BUILDER_LIMITS_PROBE" probe "$v1"',
        'sh -c "$BUILDER_LIMITS_PROBE" probe "$WORK/none" || echo unreadable',
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    expect(result.output.split("\n").filter((line) => !line.startsWith("cat:"))).toEqual([
      "268435456 0 200000 100000",
      "268435456 268435456 200000 100000",
      "268435456 unaccounted 200000 100000",
      "268435456 0 200000 100000",
      "268435456 268435456 200000 100000",
      "268435456 unaccounted 200000 100000",
      "unreadable",
      "",
    ]);
  });

  it("restarts a builder the kernel no longer holds to its limits once, and builds only if it then does", async () => {
    // Each `docker exec` answers with the next line of $WORK/probes; restarts are logged.
    const run = (probes: string[]) =>
      withInstaller(
        [
          BUILDER,
          `printf '%s\\n' ${probes.map((probe) => `'${probe}'`).join(" ")} >"$WORK/probes"`,
          'etc_root="$WORK/etc"; mkdir -p "$etc_root/.buildx"',
          "builder_lock_fd=9; builder_state() { echo ours; }; builder_limits_hold() { :; }",
          'docker() { case "$1" in',
          "  info) echo true ;;",
          '  exec) n=$(($(cat "$WORK/probed" 2>/dev/null || echo 0) + 1)); echo "$n" >"$WORK/probed"; line="$(sed -n "${n}p" "$WORK/probes")"; [[ "$line" != fail ]] && echo "$line" ;;',
          '  restart) echo "restart $2" >>"$WORK/restarts" ;;',
          "  buildx) : ;;",
          "  *) return 1 ;;",
          "esac; }",
          'ensure_builder && echo built; cat "$WORK/restarts" 2>/dev/null || echo "no restart"',
        ].join("\n"),
      );
    const held = await run(["268435456 0 200000 100000", "268435456 0 200000 100000"]);
    expect(held.output).toBe("built\nno restart\n");
    // A reload of systemd took its swap limit away: a restart gives it back.
    const restored = await run([
      "268435456 max 200000 100000",
      "268435456 0 200000 100000",
      "268435456 0 200000 100000",
    ]);
    expect(restored.output).toContain(
      "The kernel no longer holds the builder to its limits: restarting it, so that they apply again.",
    );
    expect(restored.output).toContain("built\nrestart buildx_buildkit_b0\n");
    // Still not held after the restart: refused, never restarted again.
    for (const after of ["268435456 max 200000 100000", "fail"]) {
      const refused = await run(["268435456 max 200000 100000", after]);
      expect(refused.code, after).toBe(1);
      expect(refused.output).not.toMatch(/^built$/mu);
      expect(refused.output.match(/restarting it/gu)).toHaveLength(1);
    }
  });

  it.each([
    "instances",
    "activity",
  ])("makes a builder again after a power cut left buildx's record of it empty (%s)", async (record) => {
    // As buildx does: with an empty record, nothing about that builder works, its removal included.
    const run = (made: string) =>
      withInstaller(
        [
          BUILDER,
          `etc_root="$WORK/etc" made=${made}; mkdir -p "$etc_root/.buildx/${record}"`,
          `: >"$etc_root/.buildx/${record}/b"; echo '{}' >"$etc_root/.buildx/${record}/another"`,
          'builder_lock_fd=9; builder_state() { [[ -f "$WORK/made" ]] && echo ours || echo "$made"; }',
          "builder_limits_hold() { :; }; builder_effective_limits_match() { :; }; builder_effective_limits_hold() { :; }",
          'docker() { case "$1 ${2-}" in',
          '  "info "*) echo true ;;',
          '  "buildx "*)',
          `    [[ ! -e "$BUILDX_CONFIG/${record}/b" || -s "$BUILDX_CONFIG/${record}/b" ]] || { echo "ERROR: unexpected end of JSON input"; return 1; }`,
          '    case "$2" in',
          '    create) echo "{}" >"$BUILDX_CONFIG/instances/b" || return 1; : >"$WORK/made" ;;',
          '    inspect) [[ -f "$BUILDX_CONFIG/instances/b" ]] ;;',
          "    esac ;;",
          "  *) return 1 ;;",
          "esac; }",
          'mkdir -p "$etc_root/.buildx/instances"',
          `ensure_builder && echo built; cat "$etc_root/.buildx/${record}/another"`,
        ].join("\n"),
      );
    for (const container of ["absent", "ours"]) {
      expect(await run(container), container).toEqual({ code: 0, output: "built\n{}\n" });
    }
  });

  it("says why Docker made no builder", async () => {
    const result = await withInstaller(
      [
        BUILDER,
        'builder_lock_fd=9; etc_root="$WORK/etc"; mkdir -p "$etc_root/.buildx"; builder_state() { echo absent; }',
        'docker() { [[ "$1" != info ]] || { echo true; return; }; echo "ERROR: no space left on device" >&2; return 1; }',
        "ensure_builder",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toBe(
      "ERROR: no space left on device\nekklesia-install: the builder could not be created.\n",
    );
  });

  it("builds only when the kernel applies exactly BUILD_MEMORY, no swap and BUILD_CPUS", async () => {
    // docker exec answers with what the probe would print; anything else Docker is asked fails.
    const judge = (effective: string) =>
      withInstaller(
        [
          BUILDER,
          `docker() { [[ "$1" == exec ]] && ${effective}; }`,
          "builder_effective_limits_hold && echo held",
        ].join("\n"),
      );
    expect(await judge("echo 268435456 0 200000 100000")).toEqual({ code: 0, output: "held\n" });
    const swap = await judge("echo 268435456 268435456 200000 100000");
    expect(swap.code).toBe(1);
    expect(swap.output).toContain(
      "the kernel lets the builder use 268435456 bytes of swap beyond BUILD_MEMORY=256M; nothing was built.",
    );
    const uncounted = await judge("echo 268435456 unaccounted 200000 100000");
    expect(uncounted.code).toBe(1);
    expect(uncounted.output).toContain(
      "this host's kernel keeps no count of the builder's swap, so BUILD_MEMORY=256M could not hold the build; nothing was built.",
    );
    const memory = await judge("echo 536870912 0 200000 100000");
    expect(memory.code).toBe(1);
    expect(memory.output).toContain(
      "the kernel does not hold the builder to BUILD_MEMORY=256M and BUILD_CPUS=2 (it applies 536870912 bytes of memory, and 200000 of every 100000 microseconds of CPU); nothing was built.",
    );
    const cpu = await judge("echo 268435456 0 max 100000");
    expect(cpu.code).toBe(1);
    expect(cpu.output).toContain(
      "and max of every 100000 microseconds of CPU); nothing was built.",
    );
    const unreadable = await judge("false");
    expect(unreadable.code).toBe(1);
    expect(unreadable.output).toContain(
      "the builder's limits could not be read from its container; nothing was built.",
    );
  });

  it("refuses before any builder is made where Docker can't limit a container's swap", async () => {
    const result = await withInstaller(
      [
        BUILDER,
        'builder_lock_fd=9; etc_root="$WORK/etc"',
        'docker() { echo "docker $*" >>"$WORK/calls"; [[ "$1" == info ]] && echo false; }',
        "status=0; (ensure_builder) || status=$?",
        'cat "$WORK/calls"; echo "exit $status"',
      ].join("\n"),
    );
    expect(result.output).toContain(
      "Docker on this host cannot limit a container's swap, so BUILD_MEMORY=256M could not hold the build; nothing was built.",
    );
    // Only the question was asked: no builder listed, created, replaced or removed.
    expect(result.output).toContain("docker info --format {{.SwapLimit}}\nexit 1");
    expect(result.output).not.toMatch(/docker (ps|buildx|rm|volume|inspect)/u);
  });
});
