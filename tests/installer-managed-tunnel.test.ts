import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

/**
 * PROXY=tunnel with TUNNEL=managed (ADR 0109 §2, §3, §6; slice S3c part 2), with Docker and the host
 * stubbed: the answers and their refusals, the administrative token's file, how the API client's
 * container is started, what a run without the token does (exit 4), how the connector token Cloudflare
 * gives is stored, and what stays refused until later parts. The client itself is proved by
 * tests/cloudflare-api.test.ts and tests/cloudflare-tunnel.test.ts, and the whole path by the
 * installer suite's `managed` part (scripts/test-installer.sh).
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const ZONE = "00112233445566778899aabbccddeeff";
const ADMIN = "TEST-ONLY-cloudflare-admin-token-0001";
const CONNECTOR = "eyJhIjoiZmFrZS1hY2NvdW50IiwidCI6ImZha2UtdHVubmVsIiwicyI6ImZha2Utc2VjcmV0In0=";

const installer = () => readFile(installerFile, "utf8");

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK. */
async function withInstaller(script: string): Promise<{ code: number; output: string }> {
  const work = await mkdtemp(path.join(tmpdir(), "ekklesia-managed-installer-"));
  scratch.push(work);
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

// As root: a file the stubbed stat shows as root's; ownership changes and directories as root makes them.
const asRoot = [
  `stat() { local out; out="$(command stat "$@")" || return; if [[ "$*" == *'%F|%u|'* ]]; then local k u r; IFS='|' read -r k u r <<<"$out"; printf '%s|0|%s\\n' "$k" "$r"; elif [[ "$*" == *'%u %a'* ]]; then printf '0 %s\\n' "\${out#* }"; else printf '%s\\n' "$out"; fi; }`,
  "chown() { :; }",
  'install() { local last="${*: -1}"; mkdir -p -- "$last"; }',
].join("\n");

/** A managed tunnel's installation under $WORK, its network recorded. */
const setup = [
  `checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"`,
  `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; image_tag=ekklesia-main:development-0f3c2a1b`,
  'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
  'mkdir -p "$etc_directory" "$state_directory"',
  "answers[PROXY]=tunnel; answers[TUNNEL]=managed; answers[PRIVATE]=no; answers[ORIGINS]=same",
  "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
  `answers[CLOUDFLARE_ACCOUNT_ID]=${ACCOUNT}; answers[CLOUDFLARE_ZONE_ID]=${ZONE}`,
  `printf 'proxy=tunnel\\norigins=same\\ndashboard-hostname=\\nprivate=no\\nhostnames=ekklesia.example.org storage.example.org\\ningress-subnet=10.249.221.0/24\\ntunnel=managed\\ntunnel-subnet=10.249.222.0/24\\ncloudflare-account=${ACCOUNT}\\ncloudflare-zone=${ZONE}\\n' >"$etc_directory/network"`,
  `printf '%s\\n' ${JSON.stringify(ADMIN)} >"$WORK/admin"; chmod 600 "$WORK/admin"`,
  asRoot,
].join("\n");

describe("the answers of TUNNEL=managed (ADR 0109 §2)", () => {
  const resolve = (answersScript: string, recorded = "") =>
    withInstaller(
      [
        `checkout=${JSON.stringify(repositoryRoot)}`,
        'instance=main; project=ekklesia-main; etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
        'mkdir -p "$etc_directory"',
        recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
        "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
        `printf '%s\\n' ${JSON.stringify(ADMIN)} >"$WORK/admin"; chmod 600 "$WORK/admin"`,
        asRoot,
        'require_local_docker() { echo "local docker checked: $*"; }',
        answersScript,
        "resolve_network_answers && echo resolved",
      ].join("\n"),
    );
  const managed = `answers[PROXY]=tunnel; answers[TUNNEL]=managed; answers[PRIVATE]=no; answers[CLOUDFLARE_ACCOUNT_ID]=${ACCOUNT}; answers[CLOUDFLARE_ZONE_ID]=${ZONE}; answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"; answers[PUBLIC_HOSTNAMES]="ekklesia.example.org storage.example.org"`;

  it("accepts a managed tunnel with its account, zone and token file, and records the account and zone", async () => {
    const result = await resolve(managed);
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toBe("local docker checked: PROXY=tunnel 0\nresolved\n");
    const recorded = await withInstaller(
      [
        setup,
        "installation_hostnames() { printf '%s\\n' ekklesia.example.org storage.example.org; }",
        "write_if_changed() { printf '%s\\n' \"$4\"; }",
        "write_network 10.249.221.0/24 10.249.222.0/24",
      ].join("\n"),
    );
    expect(recorded.output).toContain(
      `\ntunnel=managed\ntunnel-subnet=10.249.222.0/24\ncloudflare-account=${ACCOUNT}\ncloudflare-zone=${ZONE}\n`,
    );
  });

  it("needs no token file: a run without it makes no remote call, which the tunnel step decides", async () => {
    const result = await resolve(`${managed}; unset 'answers[CLOUDFLARE_API_TOKEN_FILE]'`);
    expect(result, result.output).toMatchObject({ code: 0 });
  });

  it.each([
    [
      "a connector token file",
      `${managed}; answers[TUNNEL_TOKEN_FILE]="$WORK/admin"`,
      "TUNNEL_TOKEN_FILE is only for TUNNEL=existing: a managed tunnel's connector token comes from Cloudflare's API.",
    ],
    [
      "an account id that is not one",
      `${managed}; answers[CLOUDFLARE_ACCOUNT_ID]=ACCOUNT`,
      "CLOUDFLARE_ACCOUNT_ID must be Cloudflare's identifier for it: 32 lower-case hexadecimal characters",
    ],
    [
      "a zone id that is not one",
      `${managed}; answers[CLOUDFLARE_ZONE_ID]=${ZONE.toUpperCase()}`,
      "CLOUDFLARE_ZONE_ID must be Cloudflare's identifier for it",
    ],
    [
      "Cloudflare's answers with an existing tunnel",
      `${managed}; answers[TUNNEL]=existing; answers[TUNNEL_TOKEN_FILE]="$WORK/admin"`,
      "CLOUDFLARE_ACCOUNT_ID is only for TUNNEL=managed.",
    ],
    [
      "the token file with an existing tunnel",
      `answers[PROXY]=tunnel; answers[TUNNEL]=existing; answers[PRIVATE]=no; answers[TUNNEL_TOKEN_FILE]="$WORK/admin"; answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"`,
      "CLOUDFLARE_API_TOKEN_FILE is only for TUNNEL=managed.",
    ],
    [
      "Cloudflare's answers with no tunnel",
      `answers[PROXY]=none; answers[CLOUDFLARE_ZONE_ID]=${ZONE}`,
      "CLOUDFLARE_ZONE_ID is only for PROXY=tunnel with TUNNEL=managed.",
    ],
    [
      "private mode",
      `${managed}; answers[PRIVATE]=yes`,
      "PROXY=tunnel makes the installation public through Cloudflare, so it cannot be PRIVATE=yes",
    ],
    [
      "PUBLIC_HOSTNAMES naming fewer host names",
      `${managed}; answers[PUBLIC_HOSTNAMES]=ekklesia.example.org`,
      "PUBLIC_HOSTNAMES must name exactly this installation's host names",
    ],
  ])("refuses %s before anything is made", async (_what, script, message) => {
    const result = await resolve(script);
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("resolved");
    expect(result.output).not.toContain(ADMIN);
  });

  it("keeps the recorded account and zone: omitted, the recorded ones; changed, refused once a tunnel was made", async () => {
    const recorded = `proxy=tunnel\norigins=same\ndashboard-hostname=\nprivate=no\nhostnames=ekklesia.example.org storage.example.org\ningress-subnet=10.249.221.0/24\ntunnel=managed\ntunnel-subnet=10.249.222.0/24\ncloudflare-account=${ACCOUNT}\ncloudflare-zone=${ZONE}`;
    const omitted = await resolve(
      `${managed}; unset 'answers[CLOUDFLARE_ACCOUNT_ID]' 'answers[CLOUDFLARE_ZONE_ID]'; resolve_network_answers; echo "\${answers[CLOUDFLARE_ACCOUNT_ID]} \${answers[CLOUDFLARE_ZONE_ID]}"`,
      recorded,
    );
    expect(omitted.output).toContain(`${ACCOUNT} ${ZONE}`);
    // Before anything was made at Cloudflare, a mistyped id can be corrected; after, never.
    const corrected = await resolve(
      `${managed}; answers[CLOUDFLARE_ZONE_ID]=${"f".repeat(32)}`,
      recorded,
    );
    expect(corrected, corrected.output).toMatchObject({ code: 0 });
    const moved = await resolve(
      `${managed}; answers[CLOUDFLARE_ZONE_ID]=${"f".repeat(32)}; mkdir -p "$etc_directory/tunnel/cloudflare"; echo "{}" >"$etc_directory/tunnel/cloudflare/ledger"`,
      recorded,
    );
    expect(moved.code).toBe(1);
    expect(moved.output).toContain(
      `CLOUDFLARE_ZONE_ID differs from what instance main was installed with (${ZONE}), and its tunnel was made there; an install run never moves it to another account or zone.`,
    );
  });
});

describe("the administrative token's file (ADR 0109 §3): checked through the descriptor, never read", () => {
  const check = (content: string, prepare = "") =>
    withInstaller(
      [
        setup,
        `printf '%b' ${JSON.stringify(content)} >"$WORK/admin"; chmod 600 "$WORK/admin"`,
        prepare,
        'answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"; resolve_admin_token && echo accepted',
      ].join("\n"),
    );

  it("accepts one line of a token's characters, with or without its newline", async () => {
    expect((await check(`${ADMIN}\\n`)).output).toBe("accepted\n");
    expect((await check(ADMIN)).output).toBe("accepted\n");
  });

  it.each([
    ["an empty file", "", "", "the file is empty"],
    ["two lines", `${ADMIN}\\n${ADMIN}\\n`, "", "is not one line holding a Cloudflare API token"],
    ["a blank line first", `\\n${ADMIN}`, "", "is not one line holding a Cloudflare API token"],
    ["other characters", `${ADMIN}=\\n`, "", "is not one line holding a Cloudflare API token"],
    [
      "too short a token",
      "TEST-ONLY-short\\n",
      "",
      "is not one line holding a Cloudflare API token",
    ],
    ["more than 512 bytes", `${"a".repeat(600)}\\n`, "", "larger than 512 bytes"],
    ["a loose mode", `${ADMIN}\\n`, 'chmod 644 "$WORK/admin"', "its mode is 644"],
    [
      "a link",
      `${ADMIN}\\n`,
      'mv "$WORK/admin" "$WORK/real"; ln -s "$WORK/real" "$WORK/admin"',
      "its path is a symbolic link",
    ],
  ])("refuses %s, saying why and never what it holds", async (_what, content, prepare, reason) => {
    const result = await check(content, prepare);
    expect(result.code).toBe(1);
    expect(result.output).toContain(`CLOUDFLARE_API_TOKEN_FILE is refused`);
    expect(result.output).toContain(reason);
    expect(result.output).not.toContain(ADMIN);
  });

  it("never reads the token into the shell: only tools reading the descriptor see it", async () => {
    const code = await installer();
    const region = code.slice(
      code.indexOf("resolve_admin_token() {"),
      code.indexOf("# --- Provisioning a managed tunnel"),
    );
    expect(region).not.toMatch(/\$\(cat|read -r token|<<<|--env|-e "/u);
  });
});

describe("the API client's container (ADR 0109 §3)", () => {
  // A stub of Docker that writes its arguments and what reached its standard input.
  const docker =
    'docker() { printf "%s\\n" "$@" >"$WORK/docker-arguments"; cat >"$WORK/docker-input"; echo "zone example.org: the account\'s"; return "${DOCKER_STATUS:-0}"; }';

  it("runs it hardened, on the default bridge, with the token on standard input alone", async () => {
    const result = await withInstaller(
      [
        setup,
        docker,
        "installation_hostnames() { printf '%s\\n' ekklesia.example.org storage.example.org; }",
        'exec {fd}<"$WORK/admin"',
        'cloudflare_client provision "$fd" --generation 1 --ledger /cloudflare/ledger; echo "status $?"',
        'echo ---; cat "$WORK/docker-arguments"; echo ---; cat "$WORK/docker-input"',
      ].join("\n"),
    );
    const [said, argumentsText, input] = result.output.split("---\n");
    expect(said).toBe("      zone example.org: the account's\nstatus 0\n");
    const argv = (argumentsText ?? "").trim().split("\n");
    expect(argv.slice(0, 2)).toEqual(["run", "--rm"]);
    for (const option of [
      "--interactive",
      "--init",
      "--read-only",
      "--user",
      "0:0",
      "--entrypoint",
      "node",
      "/client/cloudflare-tunnel.mjs",
      "provision",
    ]) {
      expect(argv).toContain(option);
    }
    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));
    expect(pairs("--network")).toEqual(["bridge"]);
    expect(pairs("--pull")).toEqual(["never"]);
    expect(pairs("--cap-drop")).toEqual(["ALL"]);
    expect(pairs("--security-opt")).toEqual(["no-new-privileges:true"]);
    expect(pairs("--installation")).toEqual([INSTALLATION]);
    expect(pairs("--account")).toEqual([ACCOUNT]);
    expect(pairs("--zone")).toEqual([ZONE]);
    // Its four modules, read-only, from the installer's own source, and the ledger's directory.
    const mounts = pairs("-v");
    expect(mounts).toEqual([
      `${repositoryRoot}/deploy/scripts/cloudflare-tunnel.mjs:/client/cloudflare-tunnel.mjs:ro`,
      `${repositoryRoot}/deploy/scripts/cloudflare-api.mjs:/client/cloudflare-api.mjs:ro`,
      `${repositoryRoot}/deploy/scripts/cloudflare-ledger.mjs:/client/cloudflare-ledger.mjs:ro`,
      `${repositoryRoot}/deploy/scripts/cloudflare-endpoint.mjs:/client/cloudflare-endpoint.mjs:ro`,
      expect.stringMatching(/\/etc\/main\/tunnel\/cloudflare:\/cloudflare$/u),
    ]);
    // Nothing in its environment, no socket, and the token nowhere but its standard input.
    expect(argv.some((a) => /^(-e|--env|--env-file|--privileged|--cap-add)$/u.test(a))).toBe(false);
    expect(argv.join(" ")).not.toContain("docker.sock");
    expect(argv.join(" ")).not.toContain(ADMIN);
    expect(argv.slice(-3)).toEqual(["--", "ekklesia.example.org", "storage.example.org"]);
    expect(input).toBe(`${ADMIN}\n`);
  });

  it("passes a fault point of its own to it, for the tests alone", async () => {
    const result = await withInstaller(
      [
        setup,
        docker,
        'exec {fd}<"$WORK/admin"',
        'EKKLESIA_INSTALL_FAULT=cloudflare:tunnel:answered cloudflare_client provision "$fd" >/dev/null',
        'tr "\\n" " " <"$WORK/docker-arguments"',
      ].join("\n"),
    );
    expect(result.output).toContain("--fault tunnel:answered --");
  });

  it.each([
    [
      1,
      "the tunnel's provisioning stopped at Cloudflare (see above). Nothing more was changed there",
    ],
    [2, "the API client refused to start (see above). Nothing was changed at Cloudflare."],
    [137, "the API client did not finish (status 137). What it began is in the tunnel's ledger"],
  ])("ends the run when the client ends with status %i", async (status, message) => {
    const result = await withInstaller(
      [
        setup,
        docker,
        "installation_hostnames() { printf '%s\\n' ekklesia.example.org storage.example.org; }",
        `DOCKER_STATUS=${status}`,
        'answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"',
        'with_credential_file "$WORK/admin" CLOUDFLARE_API_TOKEN_FILE provision_managed_tunnel',
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("is stored");
  });
});

describe("provisioning (ADR 0109 §5, §6): the ledger made once, the token stored as C1 stores one", () => {
  // A stub of the client: records its options, and writes a connector token into the staging
  // directory as the real one does.
  const client = (token = CONNECTOR) =>
    `cloudflare_client() { shift 2; printf '%s ' "$@" >"$WORK/client-options"; printf '%s\\n' ${JSON.stringify(token)} >"$(cloudflare_staging)/token"; chmod 400 "$(cloudflare_staging)/token"; }`;
  const provision = (prepare: string, token = CONNECTOR) =>
    withInstaller(
      [
        setup,
        client(token),
        prepare,
        'with_credential_file "$WORK/admin" CLOUDFLARE_API_TOKEN_FILE provision_managed_tunnel',
        'echo; echo "options: $(cat "$WORK/client-options")"',
        'ls -A "$(cloudflare_staging)"; cat "$(tunnel_token_file)"; command stat -c "%a" "$(tunnel_token_file)" "$(cloudflare_directory)" "$(cloudflare_staging)"',
      ].join("\n"),
    );
  const directories = 'mkdir -p "$etc_directory/tunnel/connector" "$etc_directory/tunnel/state"';

  it("makes a new ledger only when neither it nor the journal exists, and stores the token root's, 400", async () => {
    const result = await provision(directories);
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toContain(
      "options: --generation 1 --ledger /cloudflare/ledger --staging /cloudflare/staging --new",
    );
    expect(result.output).toContain(
      "The connector token from Cloudflare is stored, root's and readable by root alone",
    );
    // The staged copy is gone; the stored one is the token, 400; the directories 700.
    expect(result.output).toContain(`${CONNECTOR}\n400\n700\n700\n`);
  });

  it("never makes a new ledger once either exists: the journal's generation, and a missing ledger stops", async () => {
    const withJournal = await provision(
      `${directories}; printf 'format=ekklesia-tunnel-journal\\nversion=1\\nkind=managed\\ninstallation=${INSTALLATION}\\ngeneration=3\\nbinding-machine=sha256:${"a".repeat(64)}\\nbinding-hardware=none\\nbinding-state=7\\nexposure=closed\\ncleared-at=-\\nfenced-at=-\\n' >"$etc_directory/tunnel/journal"`,
    );
    expect(withJournal.output).toContain(
      "options: --generation 3 --ledger /cloudflare/ledger --staging /cloudflare/staging \n",
    );
    const withLedger = await provision(
      `${directories}; mkdir -p "$etc_directory/tunnel/cloudflare"; echo '{}' >"$etc_directory/tunnel/cloudflare/ledger"`,
    );
    expect(withLedger.output).toContain(
      "options: --generation 1 --ledger /cloudflare/ledger --staging /cloudflare/staging \n",
    );
  });

  it("keeps the stored token, and refuses another one, naming tunnel-provision", async () => {
    const stored = `${directories}; printf '%s\\n' ${JSON.stringify(CONNECTOR)} >"$etc_directory/tunnel/connector/token"`;
    const same = await provision(stored);
    expect(same, same.output).toMatchObject({ code: 0 });
    expect(same.output).not.toContain("is stored");
    const other = await provision(stored, `${CONNECTOR.slice(0, -1)}x`);
    expect(other.code).toBe(1);
    expect(other.output).toContain(
      "Cloudflare gives this tunnel another connector token than the one stored: it was rotated outside the installation. An install run never replaces it: replace it with ekklesia-install tunnel-provision.",
    );
  });

  it("refuses a staged token that is not one, naming where it came from", async () => {
    const result = await provision(directories, "not a token at all");
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the connector token Cloudflare gave is refused: the file is not one line holding a connector token",
    );
  });
});

describe("runs without the administrative token (ADR 0109 §6): no remote call, exit 4 where it is needed", () => {
  const run = (prepare: string, act = "act_tunnel") =>
    withInstaller(
      [
        setup,
        'docker() { echo "docker $*" >>"$WORK/docker-calls"; return 1; }',
        "cloudflare_client() { echo unexpected client; return 1; }",
        "check_tunnel_listener() { echo listener; }",
        "open_tunnel_path() { echo opened; }",
        "write_clearance() { echo cleared; }",
        "host_binding() { echo 'sha256:aa none 7'; }",
        "write_journal() { echo journal; }",
        'mkdir -p "$etc_directory/tunnel"',
        prepare,
        `${act}; echo "status $?"`,
      ].join("\n"),
    );

  it("stops with status 4, changing nothing, when the tunnel was never provisioned", async () => {
    const result = await run("");
    expect(result.code).toBe(4);
    expect(result.output).toContain(
      "Instance main's tunnel is not provisioned at Cloudflare yet, or its provisioning was interrupted, which needs Cloudflare's administrative token.",
    );
    expect(result.output).not.toContain("unexpected client");
    expect(result.output).not.toContain("journal");
  });

  it("goes on with the local parts alone once provisioned, making no remote call", async () => {
    const result = await run(
      'mkdir -p "$etc_directory/tunnel/cloudflare" "$etc_directory/tunnel/connector"; echo "{}" >"$(cloudflare_ledger)"; : >"$(tunnel_journal)"; : >"$(tunnel_token_file)"; journal_get() { echo 1; }; write_if_changed() { :; }',
    );
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toContain(
      "Provisioned at Cloudflare by an earlier run. Not read back there",
    );
    expect(result.output).toContain("cleared\nopened\n");
    expect(result.output).not.toContain("unexpected client");
  });

  it("stops at publish with status 4 without the token, and refuses publication with it until a later part", async () => {
    const without = await run("fence_present() { return 1; }", "act_publish");
    expect(without.code).toBe(4);
    expect(without.output).toContain(
      "Instance main's tunnel is provisioned but not published: none of its host names is public yet, which needs Cloudflare's administrative token.",
    );
    const withToken = await run(
      'fence_present() { return 1; }; answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"',
      "act_publish",
    );
    expect(withToken.code).toBe(1);
    expect(withToken.output).toContain(
      "publishing a managed tunnel's host names at Cloudflare comes with a later part of the installer",
    );
  });
});

describe("runs with the administrative token (ADR 0109 §6): Cloudflare read back every time", () => {
  // A provisioned tunnel's local parts, all in order: the journal, the gate's configuration, the token.
  const provisioned = [
    setup,
    'mkdir -p "$etc_directory/tunnel/cloudflare" "$etc_directory/tunnel/connector" "$etc_directory/tunnel/gate"',
    'echo "{}" >"$(cloudflare_ledger)"; : >"$(tunnel_journal)"; echo gate >"$(tunnel_gate_config)"',
    'echo token >"$(tunnel_token_file)"; chmod 400 "$(tunnel_token_file)"',
    "tunnel_directories_ready() { :; }; tunnel_journal_valid() { :; }; gate_config_content() { echo gate; }",
    'journal_get() { case "$1" in installation) echo "$install_id" ;; kind) echo managed ;; exposure) echo cleared ;; *) echo 1 ;; esac; }',
    "check_tunnel_listener() { echo listener; }",
  ].join("\n");

  it("verifies the tunnel step only once this run has read the tunnel back at Cloudflare", async () => {
    const result = await withInstaller(
      [
        provisioned,
        "managed_path_open() { :; }",
        'verify_tunnel && echo "without the token: verified"',
        'answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"',
        'verify_tunnel || echo "with it, not read back: not verified"',
        "cloudflare_read_back=1",
        'verify_tunnel && echo "with it, read back: verified"',
      ].join("\n"),
    );
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toBe(
      "without the token: verified\nwith it, not read back: not verified\nwith it, read back: verified\n",
    );
  });

  it("reads Cloudflare back, and leaves a path an earlier run opened as it is: the connector is not restarted", async () => {
    const result = await withInstaller(
      [
        provisioned,
        'answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"',
        "provision_managed_tunnel() { echo read back; cloudflare_read_back=1; }",
        "managed_path_open() { :; }",
        "write_if_changed() { :; }",
        "open_tunnel_path() { echo opened; }",
        "write_clearance() { echo cleared; }",
        'act_tunnel && verify_tunnel && echo "verified"',
      ].join("\n"),
    );
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toContain("read back\n");
    expect(result.output).toContain("The path is open, as an earlier run opened it");
    expect(result.output).not.toContain("opened\n");
    expect(result.output).not.toContain("cleared\n");
    expect(result.output).toMatch(/verified\n$/u);
  });
});

describe("what stays refused until later parts of S3c", () => {
  it("refuses discard while the ledger records what is at Cloudflare, or is missing beside the journal, before anything is closed", async () => {
    const refused = await withInstaller(
      [
        setup,
        'mkdir -p "$etc_directory/tunnel/cloudflare"; echo "{}" >"$etc_directory/tunnel/cloudflare/ledger"',
        "refuse_managed_discard",
      ].join("\n"),
    );
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      "Discard never changes anything at Cloudflare, and never forgets it: remove the tunnel first with ekklesia-install tunnel-remove",
    );
    // Never provisioned: no journal, no ledger.
    const none = await withInstaller([setup, "refuse_managed_discard && echo allowed"].join("\n"));
    expect(none.output).toBe("allowed\n");
    // Its journal here and its ledger missing: lost state, never taken as nothing made.
    const lost = await withInstaller(
      [
        setup,
        'mkdir -p "$etc_directory/tunnel"; echo kind=managed >"$etc_directory/tunnel/journal"',
        "refuse_managed_discard && echo allowed",
      ].join("\n"),
    );
    expect(lost.code).toBe(1);
    expect(lost.output).not.toContain("allowed");
    expect(lost.output).toMatch(
      /tunnel journal \(\S+\/tunnel\/journal\) is here, but its Cloudflare ledger \(\S+\/tunnel\/cloudflare\/ledger\) is missing, so what was made at Cloudflare cannot be known/u,
    );
    expect(lost.output).toContain("Nothing was removed.");
    const code = await installer();
    const discard = code.slice(code.indexOf("command_discard() {"));
    expect(discard.indexOf("refuse_managed_discard")).toBeGreaterThan(0);
    expect(discard.indexOf("refuse_managed_discard")).toBeLessThan(discard.indexOf("close_tunnel"));
  });

  it("refuses tunnel-remove and tunnel-provision for a managed tunnel, changing nothing", async () => {
    const code = await installer();
    const setupCode = code.slice(
      code.indexOf("tunnel_command_setup() {"),
      code.indexOf("confirm_instance() {"),
    );
    expect(setupCode).toMatch(
      /\[\[ "\$\{answers\[TUNNEL\]\}" != managed \]\] \|\|\n\s+die "instance \$\{instance\}'s tunnel was made at Cloudflare by the installer/u,
    );
    expect(setupCode.indexOf("!= managed")).toBeLessThan(setupCode.indexOf("refuse_foreign"));
  });
});
