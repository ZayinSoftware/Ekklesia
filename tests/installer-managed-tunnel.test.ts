import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { emptyLedger, tunnelName } from "../deploy/scripts/cloudflare-ledger.mjs";

/**
 * PROXY=tunnel with TUNNEL=managed (ADR 0109 §2, §3, §6; slice S3c part 2), with Docker and the host
 * stubbed: the answers and their refusals, the administrative token's file, how the API client's
 * container is started, what a run without the token does (exit 4), how the connector token Cloudflare
 * gives is stored, removal, reprovisioning and discard, and the backup and takeover path (ADR 0123).
 * The client itself is proved by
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

/** Docker stubbed to run the real Cloudflare client's ledger-only phases with node, its mounts mapped. */
const realClient = [
  "docker() {",
  '  local client="" ledger="" argument arguments=()',
  "  while (($#)); do",
  '    case "$1" in',
  '    -v) case "$2" in',
  '        *:/client/cloudflare-tunnel.mjs:ro) client="${2%:/client/cloudflare-tunnel.mjs:ro}" ;;',
  '        *:/cloudflare:ro) ledger="${2%:/cloudflare:ro}/ledger" ;;',
  "        esac",
  "        shift 2 ;;",
  "    /client/cloudflare-tunnel.mjs) shift; break ;;",
  "    *) shift ;;",
  "    esac",
  "  done",
  '  for argument in "$@"; do [[ "$argument" == /cloudflare/ledger ]] && argument="$ledger"; arguments+=("$argument"); done',
  '  node "$client" "${arguments[@]}"',
  "}",
].join("\n");

/** A real ledger, as the client writes it: one generation, its primary confirmed, its routes closed. */
function ledgerJson({ generation = 1, installation = INSTALLATION } = {}): string {
  const nonce = "0123456789abcdef0123456789abcdef";
  const ledger = emptyLedger({ installation, account: ACCOUNT, zone: ZONE });
  ledger.generations.push({
    generation,
    primary: nonce,
    tunnels: [
      {
        nonce,
        name: tunnelName(installation, nonce),
        intended: "2026-12-15T12:00:00.000Z",
        state: "confirmed",
        id: "3f1c2a1b-0000-4000-8000-000000000001",
      },
    ],
    ingress: {
      state: "confirmed",
      rules: [{ service: "http_status:404" }],
      previous: null,
      version: 1,
    },
    records: [],
  });
  return JSON.stringify(ledger);
}

describe("the answers of TUNNEL=managed (ADR 0109 §2)", () => {
  const resolve = (answersScript: string, recorded = "") =>
    withInstaller(
      [
        `checkout=${JSON.stringify(repositoryRoot)}`,
        'instance=main; project=ekklesia-main; etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
        'mkdir -p "$etc_directory"',
        recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
        "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
        // A tunnel is a public path, which only a development build opens (ADR 0160 §3).
        "composition_kind=development",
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

  it("stops at publish with status 4 without the token, naming the host names that remain", async () => {
    const result = await run(
      [
        "fence_present() { return 1; }",
        "journal_get() { echo 1; }",
        "installation_hostnames() { printf '%s\\n' ekklesia.example.org storage.example.org; }",
        "cloudflare_status() { printf '%s\\n' 'tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned' 'ingress: closed' 'record ekklesia.example.org: not published' 'record storage.example.org: not published' 'published: 0 of 2 host names'; }",
      ].join("\n"),
      "act_publish",
    );
    expect(result.code).toBe(4);
    expect(result.output).toContain(
      "The tunnel's ledger records, for generation 1 (not re-read at Cloudflare):\n      tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned\n      ingress: closed\n",
    );
    expect(result.output).toContain(
      "Instance main's tunnel is provisioned but not published at Cloudflare: ekklesia.example.org storage.example.org still to publish, which needs Cloudflare's administrative token.",
    );
    expect(result.output).not.toContain("unexpected client");
  });
});

describe("a closed managed tunnel's runs (ADR 0109 §6's table): exit 4, naming tunnel-remove", () => {
  const finish = (closed: string, tunnel: string, prepare = "") =>
    withInstaller(
      [
        setup,
        prepare,
        `answers[TUNNEL]=${tunnel}; tunnel_closed=${closed}`,
        'mkdir -p "$etc_directory/tunnel/cloudflare"; echo "{}" >"$(cloudflare_ledger)"',
        "tunnel_journal_valid() { :; }; journal_get() { echo closing; }",
        "restore_taken_over() { :; }; write_saved_answers() { :; }; write_record() { :; }",
        "composition_description() { echo composition; }; report_readiness() { report_tunnel_readiness; }",
        "owner_pending=0; backup_recovery_pending=0; taken_over_now=0",
        'install_finish; echo "finished"',
      ].join("\n"),
    );

  it("exits 4 when its removal was begun or its fence was present, naming tunnel-remove", async () => {
    // Its removal begun: the routes closed at Cloudflare, one record still there.
    const result = await finish(
      "closed",
      "managed",
      "cloudflare_status() { printf '%s\\n' 'tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned' 'ingress: closed' 'record ekklesia.example.org: published' 'record storage.example.org: not published' 'published: 1 of 2 host names'; }",
    );
    expect(result.code).toBe(4);
    expect(result.output).toContain(
      "Finish its removal at\nCloudflare with ekklesia-install tunnel-remove and the administrative token",
    );
    // What is still at Cloudflare comes from the ledger: nothing reaches the installation, but the
    // record is not said to be gone.
    expect(result.output).toContain(
      "At Cloudflare, as the tunnel's ledger records (not re-read there):\n  tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned\n  ingress: closed\n  record ekklesia.example.org: published\n",
    );
    expect(result.output).not.toContain("nothing is published");
    expect(result.output).toContain("Cloudflare was not changed by this run.");
    expect(result.output).not.toContain("finished");

    const unreadable = await finish(
      "closed",
      "managed",
      "cloudflare_status() { echo 'stopped (ledger): the ledger is not JSON'; return 1; }",
    );
    expect(unreadable.code).toBe(4);
    expect(unreadable.output).toMatch(
      /What is at Cloudflare is unknown: the tunnel's ledger \(\S+\/tunnel\/cloudflare\/ledger\) could not be read\n\(stopped \(ledger\): the ledger is not JSON\)\.\n/u,
    );
  });

  it("says in status what a closed managed tunnel left at Cloudflare, from the ledger", async () => {
    const status = (
      lines: string[],
      exposure = "closing",
      bound = true,
      composition = "development",
    ) =>
      withInstaller(
        [
          setup,
          'mkdir -p "$etc_directory/tunnel"; : >"$etc_directory/tunnel/journal"',
          `echo kind=${composition} >"$etc_directory/composition"`,
          "tunnel_journal_valid() { :; }; fence_present() { :; }",
          `tunnel_binding_matches() { ${bound ? ":" : "return 1"}; }`,
          `journal_get() { case "$1" in kind) echo managed ;; generation) echo 1 ;; exposure) echo ${exposure} ;; esac; }`,
          `cloudflare_status() { printf '%s\\n' ${lines.map((l) => JSON.stringify(l)).join(" ")}; }`,
          "tunnel_status_words; echo",
        ].join("\n"),
      );
    const closed =
      "managed, generation 1: closed (closing); ekklesia-install tunnel-provision reopens it; ";
    const left = await status([
      "tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned",
      "ingress: closed",
      "record ekklesia.example.org: published",
      "record storage.example.org: not published",
      "published: 1 of 2 host names",
    ]);
    expect(left.output).toBe(
      `${closed}still at Cloudflare, as the tunnel's ledger records (1 of 2 host names published, ingress: closed; not re-read there): ekklesia-install tunnel-remove, with the administrative token, takes it down\n`,
    );
    const gone = [
      "tunnel 3f1c2a1b-0000-4000-8000-000000000001: removed",
      "ingress: closed",
      "record ekklesia.example.org: not published",
      "record storage.example.org: not published",
      "published: 0 of 2 host names",
    ];
    const removed = await status(gone, "removed");
    expect(removed.output).toBe(
      "managed, generation 1: closed (removed); ekklesia-install tunnel-provision reopens it; removed at Cloudflare, as the tunnel's ledger records (not re-read there)\n",
    );
    // An installation of a release never makes it again (ADR 0160 §3), so nothing says that it would.
    const forGood = await status(gone, "removed", true, "release");
    expect(forGood.output).toBe(
      "managed, generation 1: closed (removed); removed at Cloudflare, as the tunnel's ledger records (not re-read there)\n",
    );
    // Restored or cloned here: what the other host's generation published stays until the rebind.
    const elsewhere = await status(
      [
        "tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned",
        "ingress: open",
        "record ekklesia.example.org: published",
        "record storage.example.org: published",
        "published: 2 of 2 host names",
      ],
      "cleared",
      false,
    );
    expect(elsewhere.output).toBe(
      "managed, generation 1: bound to another host (restored or cloned here), so closed; ekklesia-install tunnel-provision binds it here; still at Cloudflare for the host it is bound to, as the tunnel's ledger records (2 of 2 host names published, ingress: open; not re-read there): tunnel-provision takes it down there when it binds the tunnel here\n",
    );
  });

  it("exits 0 once removed, and for an existing tunnel as ADR 0113 §6 says", async () => {
    for (const [closed, tunnel] of [
      ["removed", "managed"],
      ["closed", "existing"],
    ] as const) {
      const result = await finish(closed, tunnel);
      expect(result.code, `${closed} ${tunnel}`).toBe(0);
      expect(result.output).toContain("finished");
    }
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

describe("publication (ADR 0109 §6 publish, §9, §11): at Cloudflare, with the token", () => {
  const TUNNEL = "3f1c2a1b-0000-4000-8000-000000000001";
  const CONNECTOR_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  const ledgerLines = (...published: boolean[]) => {
    const hosts = ["ekklesia.example.org", "storage.example.org"];
    const count = published.filter(Boolean).length;
    return [
      `tunnel ${TUNNEL}: provisioned`,
      count > 0 ? "ingress: open" : "ingress: closed",
      ...hosts.map((h, i) => `record ${h}: ${published[i] ? "published" : "not published"}`),
      `published: ${count} of 2 host names`,
    ];
  };
  const statusStub = (lines: string[]) =>
    `cloudflare_status() { printf '%s\\n' ${lines.map((l) => JSON.stringify(l)).join(" ")}; }`;
  const base = [
    setup,
    "installation_hostnames() { printf '%s\\n' ekklesia.example.org storage.example.org; }",
    'journal_get() { case "$1" in generation) echo 1 ;; exposure) echo cleared ;; cleared-at) echo 2026-12-15T16:00:00Z ;; *) echo managed ;; esac; }',
    "without_lock() { :; }",
    "fence_present() { return 1; }",
  ].join("\n");

  it("reads the ledger's status in a container with no network and no token, the ledger read-only", async () => {
    const result = await withInstaller(
      [
        base,
        'docker() { printf "%s\\n" "$@" >"$WORK/docker-arguments"; cat >"$WORK/docker-input"; echo "published: 0 of 2 host names"; }',
        'cloudflare_status; echo "status $?"; echo ---; cat "$WORK/docker-arguments"; echo ---; cat "$WORK/docker-input"',
      ].join("\n"),
    );
    const [said, argumentsText, input] = result.output.split("---\n");
    expect(said).toBe("published: 0 of 2 host names\nstatus 0\n");
    const argv = (argumentsText ?? "").trim().split("\n");
    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));
    expect(argv.slice(0, 2)).toEqual(["run", "--rm"]);
    expect(argv).not.toContain("--interactive");
    expect(argv).toContain("--read-only");
    expect(pairs("--network")).toEqual(["none"]);
    expect(pairs("--cap-drop")).toEqual(["ALL"]);
    expect(pairs("--security-opt")).toEqual(["no-new-privileges:true"]);
    expect(pairs("-v").at(-1)).toMatch(/\/etc\/main\/tunnel\/cloudflare:\/cloudflare:ro$/u);
    expect(argv).toContain("status");
    expect(pairs("--generation")).toEqual(["1"]);
    expect(pairs("--ledger")).toEqual(["/cloudflare/ledger"]);
    expect(argv.slice(-3)).toEqual(["--", "ekklesia.example.org", "storage.example.org"]);
    expect(argv.some((a) => /^(-e|--env|--env-file|--privileged|--cap-add)$/u.test(a))).toBe(false);
    expect(input).toBe("");
  });

  it("names the host names that remain after a partial publication, and stops when the ledger is unreadable", async () => {
    const partial = await withInstaller(
      [base, statusStub(ledgerLines(true, false)), "act_publish"].join("\n"),
    );
    expect(partial.code).toBe(4);
    expect(partial.output).toContain("      record ekklesia.example.org: published\n");
    expect(partial.output).toContain("      published: 1 of 2 host names\n");
    expect(partial.output).toContain(
      "is provisioned but not published at Cloudflare: storage.example.org still to publish",
    );
    const damaged = await withInstaller(
      [
        base,
        "cloudflare_status() { echo 'stopped (ledger): the ledger is not JSON'; return 1; }",
        "act_publish",
      ].join("\n"),
    );
    expect(damaged.code).toBe(1);
    expect(damaged.output).toContain(
      "could not be read (stopped (ledger): the ledger is not JSON), so what is published at Cloudflare is unknown. This run publishes nothing, and nothing was changed at Cloudflare.",
    );
  });

  it("tells nothing published, published, partly published and unknown apart, by the ledger alone", async () => {
    const classify = (status: string[]) =>
      withInstaller(
        [base, statusStub(status), 'managed_publication "$(cloudflare_status)"'].join("\n"),
      );
    const cases: [string[], string][] = [
      [ledgerLines(false, false), "none"],
      [["tunnel: not provisioned"], "none"],
      [ledgerLines(true, true), "published"],
      [ledgerLines(true, false), "partial"],
      // Its routes still closed, one record made: what a run killed in an earlier publish leaves.
      [
        ledgerLines(true, false).map((l) => l.replace("ingress: open", "ingress: closed")),
        "partial",
      ],
      [
        [
          `tunnel ${TUNNEL}: provisioned`,
          "ingress: closed",
          "record ekklesia.example.org: its creation's outcome not known yet",
          "record storage.example.org: not published",
          "published: 0 of 2 host names",
        ],
        "partial",
      ],
      [
        ledgerLines(false, false).map((l) =>
          l.replace("ingress: closed", "ingress: its opening interrupted"),
        ),
        "partial",
      ],
    ];
    for (const [status, word] of cases) {
      expect((await classify(status)).output, status.join("; ")).toBe(`${word}\n`);
    }
  });

  it("says at the tunnel step what the ledger records, never that nothing is public after an earlier publication", async () => {
    const summary = (prepare: string) =>
      withInstaller([base, prepare, 'say_managed_publication "    "'].join("\n"));
    expect((await summary(statusStub(ledgerLines(false, false)))).output).toBe(
      "    Nothing is public: the tunnel's routes at Cloudflare hold the catch-all rule alone until publish.\n",
    );
    const partial = await summary(statusStub(ledgerLines(true, false)));
    expect(partial.output).toContain(
      "    Partly published at Cloudflare, by a run that did not finish. The tunnel's ledger records:\n      tunnel ",
    );
    expect(partial.output).toContain("      record storage.example.org: not published\n");
    expect(partial.output).toContain(
      "    A run with the administrative token finishes the publication at its publish step.\n",
    );
    expect(partial.output).not.toContain("Nothing is public");
    const published = await summary(statusStub(ledgerLines(true, true)));
    expect(published.output).toContain(
      "    Published at Cloudflare by an earlier run, as the tunnel's ledger records (published: 2 of 2 host names);",
    );
    expect(published.output).not.toContain("Nothing is public");
    const unreadable = await summary(
      "cloudflare_status() { echo 'stopped (ledger): the ledger is not JSON'; return 1; }",
    );
    expect(unreadable.code).toBe(0);
    expect(unreadable.output).toMatch(
      /^ {4}What is published at Cloudflare is unknown: the tunnel's ledger \(\S+\/etc\/main\/tunnel\/cloudflare\/ledger\) could not be read\n/u,
    );
    expect(unreadable.output).toContain("    (stopped (ledger): the ledger is not JSON).\n");
    expect(unreadable.output).not.toContain("Nothing is public");
  });

  it("says in status what the ledger records, whatever the install run's own records say", async () => {
    const status = (prepare: string) =>
      withInstaller(
        [
          base,
          'mkdir -p "$etc_directory/tunnel"; : >"$etc_directory/tunnel/journal"',
          "tunnel_journal_valid() { :; }; tunnel_binding_matches() { :; }",
          "clearance_valid() { :; }",
          prepare,
          "tunnel_status_words; echo",
        ].join("\n"),
      );
    const connected = "managed, generation 1: connected since 2026-12-15T16:00:00Z; ";
    // A completed publish step, recorded by an install run, yet the ledger records nothing published.
    const none = await status(
      `${statusStub(ledgerLines(false, false))}; step_recorded_inputs() { echo recorded; }`,
    );
    expect(none.output).toBe(
      `${connected}nothing published at Cloudflare, as the tunnel's ledger records (its routes the catch-all rule alone, no record made; not re-read there)\n`,
    );
    // No publish record (the run was killed part way), and one record made at Cloudflare.
    const partial = await status(
      `${statusStub(ledgerLines(true, false))}; step_recorded_inputs() { return 1; }`,
    );
    expect(partial.output).toBe(
      `${connected}PARTLY published at Cloudflare, as the tunnel's ledger records (1 of 2 host names published, ingress: open; not re-read there); still to publish: storage.example.org. An install run with the administrative token finishes it\n`,
    );
    const published = await status(statusStub(ledgerLines(true, true)));
    expect(published.output).toBe(
      `${connected}published at Cloudflare, as the tunnel's ledger records (published: 2 of 2 host names; not re-read there)\n`,
    );
    const unreadable = await status(
      "cloudflare_status() { printf 'a reason\\nstopped (ledger): the ledger is not JSON\\n'; return 1; }",
    );
    expect(unreadable.output).toBe(
      `${connected}what is published at Cloudflare is UNKNOWN: the tunnel's ledger could not be read (stopped (ledger): the ledger is not JSON)\n`,
    );
  });

  it("reads a missing ledger, or one whose latest generation is not the journal's, as unknown, never as nothing published", async () => {
    // The real client's status phase, run by node where the installer runs its container.
    const written = [
      'mkdir -p "$(cloudflare_directory)"',
      `printf '%s' '${ledgerJson()}' >"$(cloudflare_ledger)"`,
    ].join("\n");
    const run = (prepare: string, generation: number) =>
      withInstaller(
        [
          base,
          realClient,
          prepare,
          `journal_get() { case "$1" in generation) echo ${generation} ;; *) echo managed ;; esac; }`,
          'say_managed_publication "    "; echo ---; managed_tunnel_status_words; echo; echo ---; act_publish',
        ].join("\n"),
      );
    // Its own generation recorded, its routes closed and no record made: nothing published.
    const recorded = await run(written, 1);
    const [summary, words] = recorded.output.split("---\n");
    expect(summary).toBe(
      "    Nothing is public: the tunnel's routes at Cloudflare hold the catch-all rule alone until publish.\n",
    );
    expect(words).toBe(
      "nothing published at Cloudflare, as the tunnel's ledger records (its routes the catch-all rule alone, no record made; not re-read there)\n",
    );
    expect(recorded.code).toBe(4);
    const unknown = (reason: string) => ({
      summary: `    (stopped (ledger): ${reason}).\n`,
      words: `what is published at Cloudflare is UNKNOWN: the tunnel's ledger could not be read (stopped (ledger): ${reason})\n`,
      died: `could not be read (stopped (ledger): ${reason}), so what is published at Cloudflare is unknown. This run publishes nothing, and nothing was changed at Cloudflare.`,
    });
    const cases: [string, string, number, string][] = [
      [
        "a ledger without the journal's generation",
        written,
        2,
        "the ledger records generation 1 last, not generation 2, the journal's, so what this generation made at Cloudflare is not known.",
      ],
      [
        "a missing ledger",
        'mkdir -p "$(cloudflare_directory)"',
        1,
        "the tunnel's Cloudflare ledger is missing, so what was made at Cloudflare is not known: a missing ledger is lost state, not proof that nothing was made.",
      ],
      [
        "a damaged ledger",
        'mkdir -p "$(cloudflare_directory)"; printf "{" >"$(cloudflare_ledger)"',
        1,
        "the tunnel's Cloudflare ledger is damaged or not this installation's (the ledger is not JSON).",
      ],
    ];
    for (const [name, prepare, generation, reason] of cases) {
      const result = await run(prepare, generation);
      const [said, status, rest] = result.output.split("---\n");
      const expected = unknown(reason);
      expect(said, name).toMatch(
        /^ {4}What is published at Cloudflare is unknown: the tunnel's ledger \(\S+\/etc\/main\/tunnel\/cloudflare\/ledger\) could not be read\n/u,
      );
      expect(said, name).toContain(expected.summary);
      expect(status, name).toBe(expected.words);
      expect(result.code, name).toBe(1);
      expect(rest, name).toContain(expected.died);
      expect(result.output, name).not.toMatch(/Nothing is public|nothing published/u);
    }
  });

  it("reads the recorded host names, account and zone for status, which resolves no answers", async () => {
    const result = await withInstaller(
      [
        setup,
        "unset 'answers[HOSTNAME]' 'answers[STORAGE_HOSTNAME]' 'answers[CLOUDFLARE_ACCOUNT_ID]' 'answers[CLOUDFLARE_ZONE_ID]'",
        'mkdir -p "$etc_directory/env"',
        "printf 'EKKLESIA_IDENTITY_BASE_URL=https://ekklesia.example.org\\nS3_DELIVERY_ENDPOINT=https://storage.example.org\\n' >\"$etc_directory/env/ekklesia.env\"",
        "journal_get() { echo 1; }",
        'docker() { printf "%s\\n" "$@" >"$WORK/docker-arguments"; echo "published: 0 of 2 host names"; }',
        'managed_tunnel_status_words >/dev/null; cat "$WORK/docker-arguments"',
      ].join("\n"),
    );
    const argv = result.output.trim().split("\n");
    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));
    expect(pairs("--account")).toEqual([ACCOUNT]);
    expect(pairs("--zone")).toEqual([ZONE]);
    expect(argv.slice(-3)).toEqual(["--", "ekklesia.example.org", "storage.example.org"]);
  });

  // With the token: the path open here, the connector's own readiness, and the client stubbed.
  const withToken = [
    base,
    'answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"',
    "managed_path_open() { :; }",
    `cloudflare_client() { echo "client $*"; cat "/proc/self/fd/$2" >"$WORK/client-input"; return "\${CLIENT_STATUS:-0}"; }`,
  ].join("\n");

  it("publishes with the connector's own id, the token on standard input, and never restarts the connector", async () => {
    const result = await withInstaller(
      [
        withToken,
        `tunnel_check() { echo "ok 4 connection(s) to Cloudflare's edge ready, connector ${CONNECTOR_ID}"; }`,
        "restart_connector() { echo restarted; }",
        "write_clearance() { echo cleared; }",
        'act_publish; echo "status $? now ${cloudflare_published_now}"; cat "$WORK/client-input"',
      ].join("\n"),
    );
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toContain(
      `The connector is connected to Cloudflare's edge: 4 connection(s) to Cloudflare's edge ready, connector ${CONNECTOR_ID}.`,
    );
    expect(result.output).toMatch(
      new RegExp(
        `client publish [0-9]+ --generation 1 --ledger /cloudflare/ledger --connector ${CONNECTOR_ID}\\n`,
        "u",
      ),
    );
    expect(result.output).toContain("Published: Cloudflare routes each host name to the tunnel");
    expect(result.output).toContain(`status 0 now 1\n${ADMIN}\n`);
    expect(result.output).not.toContain("restarted");
    expect(result.output).not.toContain("cleared");
  });

  it.each([
    [
      "the path is not open here",
      "managed_path_open() { return 1; }",
      "the tunnel's path is not open here",
    ],
    [
      "the connector has no connection",
      'tunnel_check() { echo "failed no connection to Cloudflare\'s edge is ready"; return 1; }',
      "the tunnel's connector is not connected to Cloudflare, or did not say which connector it is (failed no connection to Cloudflare's edge is ready)",
    ],
    [
      "the connector gives no id",
      'tunnel_check() { echo "ok 2 connection(s) to Cloudflare\'s edge ready"; }',
      "did not say which connector it is (ok 2 connection(s) to Cloudflare's edge ready)",
    ],
  ])("publishes nothing when %s", async (_case, stub, message) => {
    const result = await withInstaller([withToken, stub, "act_publish"].join("\n"));
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).toMatch(/nothing was changed at Cloudflare/iu);
    expect(result.output).not.toContain("client publish");
  });

  it("ends the run when publication stops at Cloudflare, publishing nothing more", async () => {
    const result = await withInstaller(
      [
        withToken,
        `tunnel_check() { echo "ok 1 connection(s) to Cloudflare's edge ready, connector ${CONNECTOR_ID}"; }`,
        "CLIENT_STATUS=1",
        "act_publish",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the tunnel's publication stopped at Cloudflare (see above). Nothing more was changed there",
    );
    expect(result.output).not.toContain("Published:");
  });

  it("verifies publish by the ledger and the local path; with the token, only once this run has read Cloudflare back", async () => {
    const result = await withInstaller(
      [
        base,
        "managed_path_open() { :; }",
        "tunnel_service_ids() { echo connector-id; }",
        statusStub(ledgerLines(true, true)),
        'verify_publish && echo "published, no token: verified"',
        'answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"',
        'verify_publish || echo "with it, not read back: not verified"',
        "cloudflare_published_now=1",
        'verify_publish && echo "with it, read back: verified"',
        'unset "answers[CLOUDFLARE_API_TOKEN_FILE]"; cloudflare_published_now=0',
        statusStub(ledgerLines(true, false)),
        'verify_publish || echo "partly published: not verified"',
        statusStub(ledgerLines(true, true)),
        "managed_path_open() { return 1; }",
        'verify_publish || echo "path closed here: not verified"',
        "managed_path_open() { :; }",
        "cloudflare_status() { return 1; }",
        'verify_publish || echo "ledger unreadable: not verified"',
      ].join("\n"),
    );
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toBe(
      [
        "published, no token: verified",
        "with it, not read back: not verified",
        "with it, read back: verified",
        "partly published: not verified",
        "path closed here: not verified",
        "ledger unreadable: not verified",
        "",
      ].join("\n"),
    );
  });

  it("reports four lines, and says when Cloudflare was not re-read (ADR 0109 §11)", async () => {
    const report = (prepare: string) =>
      withInstaller(
        [
          base,
          "tunnel_ingress_check() { echo 'ok ready'; }",
          `tunnel_check() { if [[ "$2" == public ]]; then echo "failed $3 does not resolve"; return 1; fi; echo "ok 2 connection(s) to Cloudflare's edge ready, connector ${CONNECTOR_ID}"; }`,
          prepare,
          "report_managed_tunnel_readiness",
        ].join("\n"),
      );
    const unpublished = await report(statusStub(ledgerLines(false, false)));
    expect(unpublished.output).toContain(
      "Cloudflare's own list of the tunnel's connectors is read when it is published.",
    );
    expect(unpublished.output).toContain(
      "Public DNS and TLS: not checked: nothing is published yet.",
    );
    expect(unpublished.output).not.toContain("At Cloudflare:");

    // A partial publication: neither nothing published, nor published; the ledger's lines, and what remains.
    const partial = await report(statusStub(ledgerLines(true, false)));
    expect(partial.output).toContain(
      "Public DNS and TLS: not checked: the tunnel is only partly published at Cloudflare. Its ledger records (not re-read there):\n  tunnel ",
    );
    expect(partial.output).toContain("\n  published: 1 of 2 host names\n");
    expect(partial.output).toContain(
      "  Still to publish: storage.example.org; a run with the administrative token finishes it.\n",
    );
    expect(partial.output).not.toContain("nothing is published yet");
    expect(partial.output).not.toContain("catch-all rule alone");

    const unreadable = await report(
      "cloudflare_status() { echo 'stopped (ledger): the ledger is not JSON'; return 1; }",
    );
    expect(unreadable.output).toContain(
      "Public DNS and TLS: not checked: what is published at Cloudflare is unknown. The tunnel's ledger\n(",
    );
    expect(unreadable.output).toContain(
      "/tunnel/cloudflare/ledger) could not be read (stopped (ledger): the ledger is not JSON).\n",
    );
    expect(unreadable.output).not.toContain("nothing is published yet");

    const now = await report(`${statusStub(ledgerLines(true, true))}; cloudflare_published_now=1`);
    expect(now.output).toContain(
      "Cloudflare lists it as the tunnel's one connector (read back at publish, this run).",
    );
    expect(now.output).toContain(
      "Public DNS and TLS: not verified (which is not a failure of the installation):\n  failed ekklesia.example.org does not resolve\n",
    );
    expect(now.output).not.toContain("not re-read");

    const later = await report(statusStub(ledgerLines(true, true)));
    expect(later.output).toContain(
      "Cloudflare's list of the tunnel's connectors was not re-read: this run had no administrative token.",
    );
    expect(later.output).toContain("Public DNS and TLS: not verified");
    expect(later.output).toContain(
      "At Cloudflare: not re-read: this run had no administrative token. The tunnel's ledger records it published\n(published: 2 of 2 host names); a run with the token reads its routes, records and connectors back there.",
    );
    for (const run of [unpublished, partial, unreadable, now, later]) {
      expect(run.output).toContain("Local readiness: verified through the exposure gate");
      expect(run.output).toContain("Independent external accessibility: unverified.");
    }
  });
});

describe("removal, reprovisioning and discard (ADR 0109 §8; Joey's C2-1)", () => {
  const TUNNEL = "3f1c2a1b-0000-4000-8000-000000000001";
  const NAME = `ekklesia-${INSTALLATION}-0123456789abcdef0123456789abcdef`;
  const RECORD = "0123456789abcdef0123456789abcd01";
  const ATTEMPT = `ekklesia-${INSTALLATION}-fedcba9876543210fedcba9876543210`;
  const head = [`account ${ACCOUNT}`, `zone ${ZONE}`, `tunnel name ${NAME}`];
  const inventories = {
    listed: [
      ...head,
      `generation 1: tunnel ${TUNNEL} ${NAME} (primary, confirmed)`,
      `generation 1: record ${RECORD} ekklesia.example.org (confirmed)`,
    ],
    nothing: [...head, "nothing left at Cloudflare that the installation made"],
    unresolved: [
      ...head,
      `generation 1: tunnel attempt ${ATTEMPT} (unresolved: search for that name)`,
    ],
  };
  const files = Object.entries(inventories)
    .map(
      ([name, lines]) =>
        `printf '%s\\n' ${lines.map((l) => JSON.stringify(l)).join(" ")} >"$WORK/${name}"`,
    )
    .join("\n");
  // An installed managed tunnel, provisioned and published, with Docker, the journal's writer, the
  // local close and the client stubbed. The client's `remove` phase leaves the inventory named by AFTER.
  const base = [
    setup,
    files,
    'cp "$WORK/listed" "$WORK/inventory"',
    'mkdir -p "$etc_directory/tunnel/cloudflare" "$etc_directory/tunnel/connector" "$etc_directory/tunnel/state" "$etc_directory/tunnel/gate"',
    'echo "{}" >"$etc_directory/tunnel/cloudflare/ledger"',
    'echo token >"$etc_directory/tunnel/connector/token"',
    'touch "$etc_directory/tunnel/journal" "$etc_directory/tunnel/state/fence"',
    'answers[CLOUDFLARE_API_TOKEN_FILE]="$WORK/admin"',
    "tunnel_journal_valid() { :; }",
    `journal_get() { case "$1" in generation) cat "$WORK/generation" 2>/dev/null || echo 1 ;; exposure) echo "\${EXPOSURE:-cleared}" ;; installation) echo ${INSTALLATION} ;; kind) echo managed ;; *) echo - ;; esac; }`,
    'write_journal() { echo "journal $*"; echo "$1" >"$WORK/generation"; }',
    'tunnel_binding_matches() { [[ -z "${MOVED:-}" ]]; }',
    'fence_present() { [[ -n "${FENCED:-}" ]]; }',
    'close_tunnel() { echo "close_tunnel"; }',
    "tunnel_service_ids() { echo c0ffee; }",
    // Docker's calls on the script's own standard output (descriptor 3), even where the installer
    // sends a call's output elsewhere.
    "exec 3>&1",
    'docker() { echo "docker $*" >&3; }',
    'cloudflare_ledger_read() { echo "read $*" >>"$WORK/reads"; cat "$WORK/inventory"; }',
    `cloudflare_client() { local status="CLIENT_\${1}"; echo "client $1 \${*:3}"; cat "/proc/self/fd/$2" >"$WORK/client-input"; [[ "$1" != remove || -z "\${AFTER:-}" ]] || cp "$WORK/$AFTER" "$WORK/inventory"; return "\${!status:-0}"; }`,
  ].join("\n");
  const comesBefore = (output: string, first: string, second: string) => {
    expect(output).toContain(first);
    expect(output).toContain(second);
    expect(output.indexOf(first)).toBeLessThan(output.indexOf(second));
  };

  it("reads the inventory as it reads the status: no network, no token, the ledger read-only", async () => {
    const result = await withInstaller(
      [
        setup,
        'docker() { printf "%s\\n" "$@" >"$WORK/docker-arguments"; cat >"$WORK/docker-input"; echo "tunnel name x"; }',
        'read_managed_inventory "Nothing was changed."; echo "name ${managed_tunnel_name}"; echo ---; cat "$WORK/docker-arguments"; echo ---; cat "$WORK/docker-input"',
      ].join("\n"),
    );
    const [said, argumentsText, input] = result.output.split("---\n");
    expect(said).toBe("name x\n");
    const argv = (argumentsText ?? "").trim().split("\n");
    const pairs = (flag: string) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));
    expect(argv).not.toContain("--interactive");
    expect(pairs("--network")).toEqual(["none"]);
    expect(pairs("--cap-drop")).toEqual(["ALL"]);
    expect(pairs("-v").at(-1)).toMatch(/\/etc\/main\/tunnel\/cloudflare:\/cloudflare:ro$/u);
    expect(argv).toContain("inventory");
    // No journal: generation 1; the host names as recorded at install.
    expect(pairs("--generation")).toEqual(["1"]);
    expect(argv.slice(-3)).toEqual(["--", "ekklesia.example.org", "storage.example.org"]);
    expect(input).toBe("");
    const damaged = await withInstaller(
      [
        setup,
        "cloudflare_ledger_read() { echo 'stopped (ledger): the ledger is not JSON'; return 1; }",
        'read_managed_inventory "Nothing was changed."',
      ].join("\n"),
    );
    expect(damaged.code).toBe(1);
    expect(damaged.output).toContain(
      "could not be read (stopped (ledger): the ledger is not JSON). Nothing was changed.",
    );
  });

  it("takes the recorded account and zone for both commands, and refuses a connector token", async () => {
    const run = (answersScript: string) =>
      withInstaller(
        [
          setup,
          "unset 'answers[CLOUDFLARE_ACCOUNT_ID]' 'answers[CLOUDFLARE_ZONE_ID]'",
          answersScript,
          'managed_command_answers; echo "${answers[CLOUDFLARE_ACCOUNT_ID]} ${answers[CLOUDFLARE_ZONE_ID]}"',
        ].join("\n"),
      );
    expect((await run("")).output).toBe(`${ACCOUNT} ${ZONE}\n`);
    expect((await run(`answers[CLOUDFLARE_ZONE_ID]=${ZONE}`)).output).toBe(`${ACCOUNT} ${ZONE}\n`);
    const moved = await run(`answers[CLOUDFLARE_ZONE_ID]=${"f".repeat(32)}`);
    expect(moved.code).toBe(1);
    expect(moved.output).toContain(
      "CLOUDFLARE_ZONE_ID differs from what instance main was installed with",
    );
    const connector = await run('answers[TUNNEL_TOKEN_FILE]="$WORK/admin"');
    expect(connector.code).toBe(1);
    expect(connector.output).toContain("TUNNEL_TOKEN_FILE is only for TUNNEL=existing");
    const code = await installer();
    const setupCode = code.slice(
      code.indexOf("tunnel_command_setup() {"),
      code.indexOf("confirm_instance() {"),
    );
    expect(setupCode).toContain('[[ "${answers[TUNNEL]}" != managed ]] || managed_command_answers');
    for (const [command, managed] of [
      ["command_tunnel_remove() {", "remove_managed_tunnel"],
      ["command_tunnel_provision() {", "reprovision_managed_tunnel"],
    ] as const) {
      const body = code.slice(code.indexOf(command), code.indexOf("\n}\n", code.indexOf(command)));
      expect(body.indexOf("tunnel_command_setup")).toBeLessThan(body.indexOf(managed));
      expect(body.indexOf(managed)).toBeLessThan(body.indexOf("confirm_instance"));
    }
  });

  it("removes in §8's order, the tunnel's name typed after the listing, and records it removed", async () => {
    const result = await withInstaller(
      [base, `confirm_name=${NAME}`, "AFTER=nothing", "remove_managed_tunnel; echo done"].join(
        "\n",
      ),
    );
    expect(result.code).toBe(0);
    const { output } = result;
    comesBefore(output, "At Cloudflare, the tunnel's ledger records", `      tunnel name ${NAME}`);
    comesBefore(
      output,
      `      generation 1: record ${RECORD} ekklesia.example.org (confirmed)`,
      "close_tunnel",
    );
    comesBefore(
      output,
      "close_tunnel",
      "client unpublish --generation 1 --ledger /cloudflare/ledger",
    );
    comesBefore(output, "client unpublish", "docker rm --force c0ffee");
    comesBefore(
      output,
      "docker rm --force c0ffee",
      "client remove --generation 1 --ledger /cloudflare/ledger",
    );
    comesBefore(output, "client remove", "journal 1 removed - -");
    expect(output).toContain(
      "Removed: everything the installation made at Cloudflare is confirmed removed",
    );
    expect(output).toContain("Deleting a DNS record does not prove traffic has stopped");
    expect(output).toMatch(/done\n$/u);
    // The token reached the client through its descriptor alone; the stored connector token is gone.
    const check = await withInstaller(
      [
        base,
        `confirm_name=${NAME}`,
        "AFTER=nothing",
        "remove_managed_tunnel >/dev/null 3>/dev/null",
        'cat "$WORK/client-input"; ls "$etc_directory/tunnel/connector"',
      ].join("\n"),
    );
    expect(check.output).toBe(`${ADMIN}\n`);
  });

  it("changes nothing without the token, with another name typed, or on a host it is not bound to", async () => {
    for (const [script, expected] of [
      [
        "unset 'answers[CLOUDFLARE_API_TOKEN_FILE]'",
        "tunnel-remove needs Cloudflare's administrative token",
      ],
      [`confirm_name=${INSTALLATION}`, "the name typed does not match; nothing was changed."],
      ["confirm_name=main", "the name typed does not match; nothing was changed."],
      [`MOVED=1; confirm_name=${NAME}`, "removal is refused here (ADR 0109 §10)"],
      ['rm "$etc_directory/tunnel/cloudflare/ledger"', "the tunnel's Cloudflare ledger"],
    ] as const) {
      const result = await withInstaller([base, script, "remove_managed_tunnel"].join("\n"));
      expect(result.code).toBe(1);
      expect(result.output).toContain(expected);
      expect(result.output).not.toContain("close_tunnel");
      expect(result.output).not.toContain("client ");
    }
    // No journal: nothing at all, or an install that was interrupted while provisioning.
    const nothing = await withInstaller(
      [base, 'rm -r "$etc_directory/tunnel"', "remove_managed_tunnel"].join("\n"),
    );
    expect(nothing.output).toContain("Instance main has no tunnel set up yet; nothing to remove.");
    const interrupted = await withInstaller(
      [base, 'rm "$etc_directory/tunnel/journal"', "remove_managed_tunnel"].join("\n"),
    );
    expect(interrupted.code).toBe(1);
    expect(interrupted.output).toContain(
      "Run the installer again with CLOUDFLARE_API_TOKEN_FILE first",
    );
  });

  it("stays closing, listing what is left, when removal is not complete; a stop at unpublish removes nothing here", async () => {
    const incomplete = await withInstaller(
      [
        base,
        `confirm_name=${NAME}`,
        "AFTER=unresolved; CLIENT_remove=1",
        "remove_managed_tunnel",
      ].join("\n"),
    );
    expect(incomplete.code).toBe(1);
    expect(incomplete.output).not.toContain("journal 1 removed");
    comesBefore(
      incomplete.output,
      "Still recorded at Cloudflare:",
      `(unresolved: search for that name)`,
    );
    expect(incomplete.output).toContain("removal is not complete");
    expect(incomplete.output).toContain("The tunnel stays closed here (closing)");
    const stopped = await withInstaller(
      [base, `confirm_name=${NAME}`, "CLIENT_unpublish=1", "remove_managed_tunnel"].join("\n"),
    );
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain(
      "closing the tunnel's routes and deleting its DNS records stopped at Cloudflare",
    );
    expect(stopped.output).not.toContain("docker rm");
    expect(stopped.output).not.toContain("client remove");
    const killed = await withInstaller(
      [base, `confirm_name=${NAME}`, "CLIENT_remove=137", "remove_managed_tunnel"].join("\n"),
    );
    expect(killed.code).toBe(1);
    expect(killed.output).toContain("did not finish (status 137)");
  });

  it("confirms an already removed tunnel stays closed, with no token and no remote call", async () => {
    const result = await withInstaller(
      [
        base,
        'cp "$WORK/nothing" "$WORK/inventory"; rm "$etc_directory/tunnel/connector/token"',
        "unset 'answers[CLOUDFLARE_API_TOKEN_FILE]'",
        "EXPOSURE=removed FENCED=1 remove_managed_tunnel",
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    expect(result.output).toContain(
      "Instance main's tunnel was already removed. Confirming it stays closed:",
    );
    expect(result.output).toContain("close_tunnel");
    expect(result.output).toContain("Cloudflare was not asked again.");
    expect(result.output).not.toContain("client ");
  });

  // Reprovisioning: the steps after the take-down stubbed where they need the running installation.
  const reprovision = [
    base,
    'answers[PUBLIC_HOSTNAMES]="storage.example.org ekklesia.example.org"',
    "host_binding() { echo machine hardware state; }",
    `provision_managed_tunnel() { echo "client provision --generation $(journal_get generation)"; printf '%s\\n' ${JSON.stringify(CONNECTOR)} >"$(tunnel_token_file)"; chmod 400 "$(tunnel_token_file)"; }`,
    "check_tunnel_listener() { echo listener; }",
    'require_publication_conditions() { echo "doctor and owner"; }',
    'write_clearance() { echo "clearance $(journal_get generation)"; }',
    'open_tunnel_path() { echo "path open"; }',
    `confirm_name=${NAME}`,
  ].join("\n");

  it("reprovisions by taking every earlier generation down first, then a new generation, closed until publish", async () => {
    const result = await withInstaller(
      [
        reprovision,
        "AFTER=nothing",
        'reprovision_managed_tunnel; echo done; ls "$etc_directory/tunnel/state"',
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    const { output } = result;
    comesBefore(output, `      generation 1: tunnel ${TUNNEL}`, "close_tunnel");
    comesBefore(output, "close_tunnel", "client unpublish --generation 1");
    comesBefore(output, "client unpublish", "docker rm --force c0ffee");
    comesBefore(output, "docker rm --force c0ffee", "client remove --generation 1");
    comesBefore(
      output,
      "client remove --generation 1",
      "journal 2 closed - - machine hardware state",
    );
    comesBefore(output, "journal 2 closed", "client provision --generation 2");
    comesBefore(output, "client provision --generation 2", "listener");
    comesBefore(output, "listener", "doctor and owner");
    comesBefore(output, "doctor and owner", "clearance 2");
    comesBefore(output, "clearance 2", "path open");
    expect(output).toContain("Reprovisioned: generation 2 is open here.");
    expect(output).toContain("Its routes at Cloudflare hold the catch-all rule alone until");
    // The fence went last; the gate's configuration names the new generation.
    expect(output).toMatch(/done\n$/u);
    const gate = await withInstaller(
      [
        reprovision,
        "AFTER=nothing",
        'reprovision_managed_tunnel >/dev/null; cat "$(tunnel_gate_config)"',
      ].join("\n"),
    );
    expect(gate.output).toMatch(/generation=2/u);
  });

  it("makes no new generation while anything known is left; attempts whose outcome is unknown stay", async () => {
    const left = await withInstaller(
      [reprovision, "AFTER=listed; CLIENT_remove=1", "reprovision_managed_tunnel"].join("\n"),
    );
    expect(left.code).toBe(1);
    expect(left.output).toContain("the earlier generation is not taken down at Cloudflare");
    expect(left.output).not.toContain("journal 2");
    expect(left.output).not.toContain("client provision");
    const unresolved = await withInstaller(
      [reprovision, "AFTER=unresolved; CLIENT_remove=1", "reprovision_managed_tunnel"].join("\n"),
    );
    expect(unresolved.code).toBe(0);
    expect(unresolved.output).toContain(
      "The attempts whose outcome is not known stay in the ledger",
    );
    expect(unresolved.output).toContain("client provision --generation 2");
    for (const [script, expected] of [
      ["unset 'answers[PUBLIC_HOSTNAMES]'", "authorize it with PUBLIC_HOSTNAMES"],
      [
        "unset 'answers[CLOUDFLARE_API_TOKEN_FILE]'",
        "tunnel-provision needs Cloudflare's administrative token",
      ],
      ["confirm_name=main", "the name typed does not match"],
    ] as const) {
      const refused = await withInstaller(
        [reprovision, script, "reprovision_managed_tunnel"].join("\n"),
      );
      expect(refused.code).toBe(1);
      expect(refused.output).toContain(expected);
      expect(refused.output).not.toContain("close_tunnel");
    }
    const moved = await withInstaller(
      [reprovision, "MOVED=1 AFTER=nothing", "reprovision_managed_tunnel"].join("\n"),
    );
    expect(moved.code).toBe(0);
    comesBefore(
      moved.output,
      "tunnel-provision binds it to this host, taking its earlier generation down",
      "close_tunnel",
    );
  });

  it("binds a takeover's restored tunnel here: its record of the run goes once the journal is bound", async () => {
    const result = await withInstaller(
      [
        reprovision,
        "MOVED=1 AFTER=nothing",
        'printf "run=x\\naccount=%s\\nzone=%s\\n" a b >"$etc_directory/tunnel/cloudflare/restored"',
        'fault_point() { [[ "$1 $2" != "tunnel-provision generation" ]] || { echo "after the journal:"; ls "$etc_directory/tunnel/cloudflare"; }; }',
        "reprovision_managed_tunnel",
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    comesBefore(result.output, "client remove --generation 1", "journal 2 closed");
    // At the fault point right after the journal: the record is gone, the ledger stays.
    comesBefore(result.output, "journal 2 closed", "after the journal:\nledger\n");
    expect(result.output).not.toContain("restored\n");
  });

  // Discard: the check before anything is closed, and the cleanup record.
  const discard = 'managed_discard_check; echo "state ${managed_discard_state}"';

  it("refuses discard while something is left at Cloudflare, naming tunnel-remove, and lets it go once nothing is", async () => {
    const refused = await withInstaller([base, discard].join("\n"));
    expect(refused.code).toBe(1);
    comesBefore(
      refused.output,
      `      generation 1: tunnel ${TUNNEL}`,
      "remove it first with ekklesia-install tunnel-remove",
    );
    expect(refused.output).toContain("LEAVE_CLOUDFLARE_RESOURCES=<the tunnel's name>");
    const unresolved = await withInstaller(
      [base, 'cp "$WORK/unresolved" "$WORK/inventory"', discard].join("\n"),
    );
    expect(unresolved.code).toBe(1);
    const removed = await withInstaller(
      [base, 'cp "$WORK/nothing" "$WORK/inventory"', discard].join("\n"),
    );
    expect(removed.output).toBe("state removed\n");
    // Never provisioned: no journal, no ledger.
    const none = await withInstaller(
      [
        base,
        'rm "$etc_directory/tunnel/cloudflare/ledger" "$etc_directory/tunnel/journal"',
        discard,
      ].join("\n"),
    );
    expect(none.output).toBe("state \n");
    // The journal here and the ledger missing: lost state, never taken as nothing made.
    const lost = await withInstaller(
      [base, 'rm "$etc_directory/tunnel/cloudflare/ledger"', discard].join("\n"),
    );
    expect(lost.code).toBe(1);
    expect(lost.output).not.toMatch(/^state /mu);
    expect(lost.output).toMatch(
      /tunnel journal \(\S+\/tunnel\/journal\) is here, but its Cloudflare ledger \(\S+\/tunnel\/cloudflare\/ledger\) is missing, so what was made at Cloudflare cannot be known/u,
    );
    expect(lost.output).toContain("Nothing was removed.");
    const wrong = await withInstaller(
      [base, "answers[LEAVE_CLOUDFLARE_RESOURCES]=main", discard].join("\n"),
    );
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain(
      `LEAVE_CLOUDFLARE_RESOURCES must be the tunnel's name, ${NAME}.`,
    );
    const code = await installer();
    const body = code.slice(code.indexOf("command_discard() {"));
    expect(body.indexOf("managed_discard_check")).toBeGreaterThan(0);
    expect(body.indexOf("managed_discard_check")).toBeLessThan(
      body.indexOf("discarding needs the instance's name typed"),
    );
    expect(body.indexOf("write_cleanup_record")).toBeLessThan(body.indexOf("close_tunnel"));
  });

  it("leaves a restored or cloned copy's resources alone: they are the installation's it came from", async () => {
    const result = await withInstaller(
      [
        base,
        "MOVED=1",
        discard,
        "write_cleanup_record; say_discarded_cloudflare",
        'ls -a "$etc_root"',
      ].join("\n"),
    );
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toContain("state elsewhere\n");
    expect(result.output).toContain(
      "Cloudflare was not changed: what the tunnel's ledger lists there was made by the installation on the host this copy was restored or cloned from",
    );
    expect(result.output).not.toContain(".cloudflare-cleanup");
    expect(result.output).not.toContain("LEAVE_CLOUDFLARE_RESOURCES");
    // Its ledger missing too: still the other host's, never this copy's lost state.
    const noLedger = await withInstaller(
      [base, "MOVED=1", 'rm "$etc_directory/tunnel/cloudflare/ledger"', discard].join("\n"),
    );
    expect(noLedger.output).toBe("state elsewhere\n");
    expect(await readFile(installerFile, "utf8")).toContain(
      "bound to another host (restored or cloned here), so closed; ekklesia-install tunnel-provision binds it here",
    );
  });

  it("writes the cleanup record, root's and 600, outside the instance's directories, before anything is removed", async () => {
    const result = await withInstaller(
      [
        base,
        `answers[LEAVE_CLOUDFLARE_RESOURCES]=${NAME}`,
        "now_moment() { echo 2026-12-15T17:00:00Z; }",
        "managed_discard_check; write_cleanup_record; say_discarded_cloudflare",
        'echo ---; ls -a "$etc_root/.cloudflare-cleanup"; command stat -c "%a" "$etc_root/.cloudflare-cleanup" "$etc_root/.cloudflare-cleanup/main-' +
          INSTALLATION +
          '"; echo ---; cat "$etc_root/.cloudflare-cleanup/main-' +
          INSTALLATION +
          '"',
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    const [said, listing, record] = result.output.split("---\n");
    expect(said).toContain(`is recorded in ${"$WORK"}`.replace("$WORK", ""));
    expect(said).toContain(
      "Cloudflare was not changed: what the installation made there stays, recorded in",
    );
    expect(listing).toBe(`.\n..\nmain-${INSTALLATION}\n700\n600\n`);
    expect(record).toBe(
      [
        `# Left at Cloudflare by the discard of instance main (installation ${INSTALLATION}), 2026-12-15T17:00:00Z.`,
        "# Delete these in your Cloudflare account when they are no longer needed (deploy/README.md, Discard).",
        ...inventories.listed,
        "",
      ].join("\n"),
    );
    expect(record).not.toContain(ADMIN);
  });

  it("takes LEAVE_CLOUDFLARE_RESOURCES for discard alone", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-managed-leave-"));
    scratch.push(work);
    const answers = path.join(work, "answers");
    await writeFile(answers, `INSTANCE=main\nLEAVE_CLOUDFLARE_RESOURCES=${NAME}\n`);
    for (const command of ["install", "status", "tunnel-remove"]) {
      const refused = await execFileAsync("bash", [
        installerFile,
        command,
        "--answers",
        answers,
      ]).then(
        () => ({ code: 0, output: "" }),
        (error: { code?: number; stderr?: string }) => ({
          code: error.code ?? 1,
          output: error.stderr ?? "",
        }),
      );
      expect(refused.code).toBe(1);
      expect(refused.output).toContain(
        "LEAVE_CLOUDFLARE_RESOURCES is only for discard. Nothing was changed.",
      );
    }
  });
});

describe("backups and takeovers of a managed tunnel (ADR 0123; Joey's C2-1)", () => {
  const RUN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const BINDING = `sha256:${"a".repeat(64)} none 4242`;
  // A managed tunnel as an install leaves it: a real journal and ledger, beside what is never backed up.
  const installed = [
    setup,
    'mkdir -p "$etc_directory/tunnel/cloudflare/staging" "$etc_directory/tunnel/connector" "$etc_directory/tunnel/state" "$etc_directory/tunnel/gate"',
    `write_journal 1 cleared 2026-12-15T17:00:00Z - ${JSON.stringify(BINDING)}`,
    `printf '%s' '${ledgerJson()}' >"$etc_directory/tunnel/cloudflare/ledger"`,
    realClient,
    'echo token >"$etc_directory/tunnel/connector/token"',
    'echo staged >"$etc_directory/tunnel/cloudflare/staging/token"',
    'echo cleared >"$etc_directory/tunnel/state/clear"; echo fenced >"$etc_directory/tunnel/state/fence"',
    'echo generation=1 >"$etc_directory/tunnel/gate/config"',
    'echo "{}" >"$state_directory/installation.json"',
  ].join("\n");
  const stage = 'stage_configuration "$WORK/out"; (cd "$WORK/out" && find . -type f | sort)';

  it("backs up the journal and the ledger, both, and never the token, clearance, fence, gate or staging", async () => {
    const result = await withInstaller([installed, stage].join("\n"));
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output).toBe(
      [
        "./etc/network",
        "./etc/tunnel/cloudflare/ledger",
        "./etc/tunnel/journal",
        "./state/installation.json",
        "",
      ].join("\n"),
    );
    // C1's journal, and a managed tunnel not provisioned yet (no journal): nothing of it, and the run goes on.
    for (const change of [
      `sed -i "s/^tunnel=managed$/tunnel=existing/" "$etc_directory/network"; answers[TUNNEL]=existing; write_journal 1 cleared - - ${JSON.stringify(BINDING)}`,
      'rm "$etc_directory/tunnel/journal" "$etc_directory/tunnel/cloudflare/ledger"',
    ]) {
      const left = await withInstaller([installed, change, stage].join("\n"));
      expect(left, change).toMatchObject({ code: 0 });
      expect(left.output, change).not.toContain("tunnel/");
    }
    // The journal of tunnel-provision stopped after it bound generation 2, before the ledger recorded it.
    const bound = await withInstaller(
      [installed, `write_journal 2 closed - - ${JSON.stringify(BINDING)}`, stage].join("\n"),
    );
    expect(bound, bound.output).toMatchObject({ code: 0 });
    expect(bound.output).toContain("./etc/tunnel/cloudflare/ledger\n");
  });

  it("stops the run, its manifest unwritten, unless the staged journal and ledger are a usable recovery state", async () => {
    const lost = "is not one a takeover could work from (stopped (ledger): ";
    const foreign = "the tunnel's Cloudflare ledger is damaged or not this installation's";
    const cases: [string, string, string][] = [
      [
        "a damaged journal",
        'echo damaged >>"$etc_directory/tunnel/journal"',
        "tunnel journal (WORK/etc/main/tunnel/journal) is damaged, or not this installation's managed tunnel's, so its state at Cloudflare could not be backed up as a takeover needs it (ADR 0123 §2). The run is incomplete: no manifest was written.",
      ],
      [
        "a missing ledger",
        'rm "$etc_directory/tunnel/cloudflare/ledger"',
        "Cloudflare ledger (WORK/etc/main/tunnel/cloudflare/ledger) is missing: lost state, not proof that nothing was made.",
      ],
      [
        "a malformed ledger",
        'printf "{" >"$etc_directory/tunnel/cloudflare/ledger"',
        `${lost}${foreign} (the ledger is not JSON).)`,
      ],
      [
        "another installation's ledger",
        `printf '%s' '${ledgerJson({ installation: "11111111-2222-4333-8444-555555555555" })}' >"$etc_directory/tunnel/cloudflare/ledger"`,
        `${lost}${foreign} (the ledger's installation).)`,
      ],
      [
        "a ledger of another account",
        'sed -i "s/^cloudflare-account=.*/cloudflare-account=fedcba9876543210fedcba9876543210/" "$etc_directory/network"',
        `${lost}${foreign} (the ledger's account).)`,
      ],
      [
        "a ledger without the journal's generation",
        `write_journal 3 cleared 2026-12-15T17:00:00Z - ${JSON.stringify(BINDING)}`,
        `${lost}the ledger records generation 1 last, not the journal's generation 3 or the one before it.)`,
      ],
      [
        "a staged copy that is not what was checked",
        'cp() { command cp "$@"; [[ "${*: -1}" != */tunnel/cloudflare/ledger ]] || echo damaged >"${*: -1}"; }',
        `${lost}${foreign} (the ledger is not JSON).)`,
      ],
    ];
    for (const [name, change, message] of cases) {
      const refused = await withInstaller([installed, change, stage].join("\n"));
      expect(refused.code, name).toBe(1);
      expect(refused.output.replaceAll(/\/\S*\/(etc\/main)/gu, "WORK/$1"), name).toContain(message);
    }
    // Whatever puts them there, the token and the tunnel's state never stay in the staged copy.
    const guarded = await withInstaller(
      [
        installed,
        'rm() { [[ "$*" == *tunnel/connector* ]] || command rm "$@"; }',
        'stage_managed_tunnel() { mkdir -p "$1/tunnel/connector"; echo token >"$1/tunnel/connector/token"; }',
        'stage_configuration "$WORK/out"',
      ].join("\n"),
    );
    expect(guarded.code).toBe(1);
    expect(guarded.output).toContain("tunnel/connector would have been backed up; it never is");
  });

  // A takeover's restore-configuration step, with the run's configuration staged as a backup holds it.
  const staged = [
    installed,
    `${stage} >/dev/null`,
    'rm -r "$etc_directory/tunnel"',
    `restore_mode=takeover; restore_chosen[run]=${RUN}`,
    'restore_staged_etc() { echo "$WORK/out/etc"; }',
    "now_moment() { echo 2026-12-16T09:00:00Z; }",
  ].join("\n");

  it("puts them back on a takeover, the fence first, still bound to the host they came from", async () => {
    const result = await withInstaller(
      [
        staged,
        'restore_managed_tunnel "$WORK/out/etc"',
        "echo ---",
        '(cd "$etc_directory/tunnel" && find . -type f | sort)',
        'cat "$etc_directory/tunnel/state/fence"; echo; cat "$etc_directory/tunnel/cloudflare/restored"',
        'cmp "$WORK/out/etc/tunnel/journal" "$etc_directory/tunnel/journal" && echo journal-same',
        "restored_managed_tunnel_verified && echo verified",
        'echo changed >>"$etc_directory/tunnel/cloudflare/ledger"',
        "restored_managed_tunnel_verified || echo not-verified",
      ].join("\n"),
    );
    expect(result, result.output).toMatchObject({ code: 0 });
    expect(result.output.split("---\n")[1]).toBe(
      [
        "./cloudflare/ledger",
        "./cloudflare/restored",
        "./journal",
        "./state/fence",
        "fenced 2026-12-16T09:00:00Z",
        `run=${RUN}`,
        `account=${ACCOUNT}`,
        `zone=${ZONE}`,
        "journal-same",
        "verified",
        "not-verified",
        "",
      ].join("\n"),
    );
    // The fence is written before the journal and the ledger come back.
    const code = await installer();
    const body = code.slice(code.indexOf("restore_managed_tunnel() {"));
    const fence = body.indexOf("/fence");
    expect(fence).toBeGreaterThan(0);
    expect(fence).toBeLessThan(body.indexOf('"$(cloudflare_ledger)"'));
    expect(fence).toBeLessThan(body.indexOf('"$(tunnel_journal)"'));
    // A takeover alone: never a proof restore. An in-place restore has no restore-configuration step.
    const act = code.slice(code.indexOf("act_restore_configuration() {"));
    expect(act.slice(0, act.indexOf("\n}\n"))).toContain(
      '[[ "$restore_mode" != takeover ]] || restore_managed_tunnel "$etc"',
    );
    expect(code).toMatch(/readonly RESTORE_IN_PLACE_STEPS=\([^)]*\)/u);
    expect(code.match(/readonly RESTORE_IN_PLACE_STEPS=\([^)]*\)/u)?.[0]).not.toContain(
      "restore-configuration",
    );
  });

  it("puts back nothing a backup lacks, and stops on what does not add up", async () => {
    const none = await withInstaller(
      [
        staged,
        'rm -r "$WORK/out/etc/tunnel"',
        'restore_managed_tunnel "$WORK/out/etc"; ls "$etc_directory"',
      ].join("\n"),
    );
    expect(none.output).toBe("network\n");
    for (const [change, message] of [
      [
        'rm "$WORK/out/etc/tunnel/cloudflare/ledger"',
        "holds its tunnel's journal without its Cloudflare ledger",
      ],
      [
        'sed -i "/^cloudflare-/d" "$WORK/out/etc/network"',
        "came without the Cloudflare account and zone they were made in",
      ],
      [
        'sed -i "s/^installation=.*/installation=11111111-2222-4333-8444-555555555555/" "$WORK/out/etc/tunnel/journal"',
        "tunnel journal is damaged, or not this installation's managed tunnel's",
      ],
    ] as const) {
      const refused = await withInstaller(
        [staged, change, 'restore_managed_tunnel "$WORK/out/etc"'].join("\n"),
      );
      expect(refused.code, change).toBe(1);
      expect(refused.output).toContain(message);
    }
  });

  it("proves the ledger it put back usable at restore-check, before anything starts, or stops the restore", async () => {
    const check = (change: string) =>
      withInstaller(
        [
          staged,
          'restore_managed_tunnel "$WORK/out/etc" >/dev/null',
          change,
          "restored_ledger_check",
        ].join("\n"),
      );
    const usable = await check("");
    expect(usable, usable.output).toMatchObject({ code: 0 });
    expect(usable.output).toBe(
      `    The tunnel's ledger, put back with its journal: this installation's, its latest generation 1, the journal's 1; in the account and zone run ${RUN} was made in.\n`,
    );
    const foreign = "the tunnel's Cloudflare ledger is damaged or not this installation's";
    const cases: [string, string, string][] = [
      [
        "a malformed ledger",
        'printf "{" >"$(cloudflare_ledger)"',
        `${foreign} (the ledger is not JSON).`,
      ],
      [
        "another installation's ledger",
        `printf '%s' '${ledgerJson({ installation: "11111111-2222-4333-8444-555555555555" })}' >"$(cloudflare_ledger)"`,
        `${foreign} (the ledger's installation).`,
      ],
      [
        "a ledger of another zone than the run's",
        'sed -i "s/^zone=.*/zone=ffeeddccbbaa99887766554433221100/" "$(cloudflare_restored_file)"',
        `${foreign} (the ledger's zone).`,
      ],
      [
        "a ledger of a later generation than the journal's",
        `printf '%s' '${ledgerJson({ generation: 3 })}' >"$(cloudflare_ledger)"`,
        "the ledger records generation 3 last, not the journal's generation 1 or the one before it.",
      ],
    ];
    for (const [name, change, reason] of cases) {
      const refused = await check(change);
      expect(refused.code, name).toBe(1);
      expect(refused.output, name).toContain(
        `run ${RUN}'s tunnel ledger, put back with its journal, is not one tunnel-provision could work from (stopped (ledger): ${reason}), so the run cannot be taken over (ADR 0123 §3); nothing of the restore was started.`,
      );
    }
    // A takeover's restore-check runs it first; a proof or in-place restore has no ledger put back.
    const code = await installer();
    const act = code.slice(code.indexOf("act_restore_check() {"));
    const firstStep = act.slice(0, act.indexOf("restore_anchors_directory"));
    expect(firstStep).toContain(
      '[[ "$restore_mode" != takeover || ! -f "$(cloudflare_restored_file)" ]] || restored_ledger_check',
    );
  });

  // The takeover's install run: the restored record and the restore's own, the journal bound elsewhere.
  const restored = [
    staged,
    'restore_managed_tunnel "$WORK/out/etc" >/dev/null',
    `printf "mode=takeover\\nrun=%s\\nresult=verified\\n" ${RUN} >"$state_directory/restore"`,
    "tunnel_binding_matches() { [[ -n ${MATCHES:-} ]]; }",
    'close_tunnel() { echo "close_tunnel"; }',
  ].join("\n");

  it("takes the restored ledger's account and zone, refusing others, and TUNNEL=managed alone", async () => {
    const resolve = (answersScript: string) =>
      withInstaller(
        [
          restored,
          'rm "$etc_directory/network"',
          "unset 'answers[CLOUDFLARE_ACCOUNT_ID]' 'answers[CLOUDFLARE_ZONE_ID]' 'answers[TUNNEL]'",
          answersScript,
          'resolve_tunnel_answer && echo "${answers[CLOUDFLARE_ACCOUNT_ID]} ${answers[CLOUDFLARE_ZONE_ID]}"',
        ].join("\n"),
      );
    const taken = await resolve("answers[TUNNEL]=managed");
    expect(taken, taken.output).toMatchObject({ code: 0 });
    expect(taken.output).toBe(`${ACCOUNT} ${ZONE}\n`);
    const other = await resolve(
      "answers[TUNNEL]=managed; answers[CLOUDFLARE_ZONE_ID]=ffeeddccbbaa99887766554433221100",
    );
    expect(other.code).toBe(1);
    expect(other.output).toContain(
      `CLOUDFLARE_ZONE_ID differs from what instance main was installed with (${ZONE}), and its tunnel was made there`,
    );
    const existing = await resolve("answers[TUNNEL]=existing");
    expect(existing.code).toBe(1);
    expect(existing.output).toContain("it is taken over with TUNNEL=managed");
  });

  it("stays at Cloudflare, written down, when the installation gets another web address elsewhere", async () => {
    const other = "ffeeddccbbaa99887766554433221100";
    const answered = (script: string) =>
      withInstaller(
        [
          restored,
          'echo new-address=yes >>"$state_directory/restore"',
          'rm "$etc_directory/network"',
          "unset 'answers[CLOUDFLARE_ACCOUNT_ID]' 'answers[CLOUDFLARE_ZONE_ID]' 'answers[TUNNEL]'",
          "owned_directory() { :; }; sync() { :; }",
          script,
        ].join("\n"),
      );
    const take = [
      'echo "${answers[CLOUDFLARE_ZONE_ID]-}"; tunnel_preflight; echo "closed=${tunnel_closed}"',
      "restored_tunnel_forget; restored_tunnel_forget",
      '(cd "$etc_directory/tunnel" && find . -type f | sort)',
      "echo ---",
      'cat "$(cleanup_record)-old-address"',
    ].join("\n");
    // In another zone, or by another way: as if none had come back.
    for (const way of [
      `answers[TUNNEL]=managed; answers[CLOUDFLARE_ACCOUNT_ID]=${ACCOUNT}; answers[CLOUDFLARE_ZONE_ID]=${other}; resolve_tunnel_answer`,
      "answers[TUNNEL]=existing; resolve_tunnel_answer",
      "answers[PROXY]=caddy",
    ]) {
      const left = await answered([way, take].join("\n"));
      expect(left, `${way}\n${left.output}`).toMatchObject({ code: 0 });
      const [said, record] = left.output.split("---\n");
      expect(said).toContain("closed=\n");
      expect(said).toContain(
        "What the installation made at Cloudflare stays there, and is recorded in ",
      );
      expect(said).not.toContain("./");
      expect(record).toContain("# Left at Cloudflare by the new web address of instance main");
      expect(record).toContain(`account ${ACCOUNT}\nzone ${ZONE}\n`);
    }
    // A tunnel of the church's own needs its token here: what came back is not one of it.
    const token = await answered("answers[TUNNEL]=existing; resolve_tunnel_token");
    expect(token.code).toBe(1);
    expect(token.output).toContain("TUNNEL_TOKEN_FILE is required");
    // In the zone it was in, the tunnel is bound here, and its records for the old address go with it.
    const same = await answered(
      ["answers[TUNNEL]=managed; resolve_tunnel_answer", take.split("\n---")[0]].join("\n"),
    );
    expect(same.output).toContain(`${ZONE}\nclosed=restored\n`);
    expect(same.output).toContain("./cloudflare/ledger\n");
  });

  it("goes on with the tunnel closed in the takeover's runs; a clone still stops, changing nothing", async () => {
    const preflight =
      'tunnel_preflight; echo "closed=${tunnel_closed}"; ls "$etc_directory/tunnel/state"';
    const takeover = await withInstaller(
      [restored, 'rm "$etc_directory/tunnel/state/fence"', preflight].join("\n"),
    );
    expect(takeover, takeover.output).toMatchObject({ code: 0 });
    expect(takeover.output).toBe("closed=restored\nfence\n");
    // Its later runs too, while the record of the restore is there: until tunnel-provision binds it.
    const later = await withInstaller(
      [
        restored,
        'sed -i "s/^result=.*/result=taken-over/" "$state_directory/restore"',
        preflight,
      ].join("\n"),
    );
    expect(later.output).toBe("closed=restored\nfence\n");
    // A clone: no takeover restored it here.
    for (const change of [
      'rm "$state_directory/restore"',
      'rm "$etc_directory/tunnel/cloudflare/restored"',
      'sed -i "s/^mode=.*/mode=proof/" "$state_directory/restore"',
    ]) {
      const clone = await withInstaller([restored, change, preflight].join("\n"));
      expect(clone.code, change).toBe(1);
      expect(clone.output).toContain(
        "ekklesia-install tunnel-provision binds it here, with the administrative token",
      );
      expect(clone.output).not.toContain("closed=");
    }
    // Bound here: the restore's record no longer matters, and the fence is completed as any fence is.
    const bound = await withInstaller([restored, "MATCHES=1", preflight].join("\n"));
    expect(bound.output).toContain(
      "Completing the local close:\nclose_tunnel\nclosed=closed\nfence\n",
    );
  });

  it("makes no remote call, starts no connector, publishes nothing, and exits 4 naming tunnel-provision", async () => {
    const result = await withInstaller(
      [
        restored,
        "tunnel_closed=restored",
        "provision_managed_tunnel() { echo REMOTE; }; cloudflare_client() { echo REMOTE; }",
        // The restored ledger: the other host's generation, published there.
        "cloudflare_status() { printf '%s\\n' 'tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned' 'ingress: open' 'published: 2 of 2 host names'; }",
        "check_tunnel_listener() { echo listener; }",
        "act_tunnel; verify_tunnel && echo verified",
        "restore_taken_over() { echo taken-over; }; write_saved_answers() { :; }; write_record() { :; }",
        "composition_description() { echo composition; }; report_readiness() { report_tunnel_readiness; }",
        "owner_pending=0; backup_recovery_pending=0; taken_over_now=0",
        "install_finish; echo not-reached",
      ].join("\n"),
    );
    expect(result.code).toBe(4);
    expect(result.output).not.toContain("REMOTE");
    expect(result.output).not.toContain("not-reached");
    expect(result.output).toContain("verified\n");
    expect(result.output).toContain("taken-over\n");
    expect(result.output).toContain(
      `Its tunnel came back with the takeover from run ${RUN}, still bound to the host it ran on`,
    );
    expect(result.output).toContain("Bind it here with ekklesia-install tunnel-provision");
    // What the other host published is not said to be gone: the restored ledger's lines.
    expect(result.output).toContain(
      "What that host's generation made at Cloudflare, as the restored ledger records (not re-read there):\n  tunnel 3f1c2a1b-0000-4000-8000-000000000001: provisioned\n  ingress: open\n  published: 2 of 2 host names\n",
    );
    expect(result.output).not.toContain("nothing is published");
    // The connector is stopped, never started, and publish is skipped, as for any closed tunnel.
    const code = await installer();
    const body = (name: string) => {
      const from = code.slice(code.indexOf(`\n${name}() {`));
      return from.slice(0, from.indexOf("\n}\n"));
    };
    expect(body("act_tunnel_services")).toMatch(/\n {2}act_connector$/u);
    expect(body("act_connector")).toMatch(
      /if \[\[ -n "\$tunnel_closed" \]\]; then\n\s+stop_connector/u,
    );
    expect(code).toContain(
      'elif [[ -n "$tunnel_closed" ]]; then\n      skip_step "$step" "nothing: the tunnel is closed here',
    );
  });
});
