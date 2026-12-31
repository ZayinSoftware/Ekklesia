import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

/**
 * CERTIFICATES=dns-01, the managed proxy's DNS-01 (ADR 0112 §1, §2, §5, §7; slice S3b-3), with Docker
 * stubbed: the pinned build of Caddy with the DNS provider's module (deploy/caddy-dns) and the
 * installer suite's test-only build beside it, the answers and their refusals, the token file's checks
 * and its atomic replacement, and the routing service's two configurations and overlay with and without
 * delegation. The whole path, with Pebble and a test DNS server, is proved by scripts/test-installer.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const buildDirectory = path.join(repositoryRoot, "deploy", "caddy-dns");
const testBuildDirectory = path.join(repositoryRoot, "tests", "fixtures", "caddy-dns-test");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-managed-dns-"));
  scratch.push(directory);
  return directory;
}

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
// Of the form a Cloudflare API token has; never a real one.
const TOKEN = "TESTONLYtokenTESTONLYtokenTESTONLY12345";
const OTHER_TOKEN = "cfut_TESTONLYotherTESTONLYotherTESTONLYother";

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK. */
async function withInstaller(script: string): Promise<{ code: number; output: string }> {
  const work = await temporary();
  const functions = path.join(work, "installer.sh");
  const lines = (await readFile(installerFile, "utf8")).split("\n");
  while (lines.at(-1) === "") lines.pop();
  expect(lines.at(-1)).toBe('main "$@"');
  await writeFile(functions, `${lines.slice(0, -1).join("\n")}\n`);
  try {
    const { stdout, stderr } = await execFileAsync(
      "bash",
      [
        "-c",
        `source ${JSON.stringify(functions)}\nexec {operator_input}</dev/null\nWORK=${JSON.stringify(work)}\n${script}`,
      ],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, output: (failure.stdout ?? "") + (failure.stderr ?? "") };
  }
}

const HOST = [
  "eth0 192.168.1.10/24 192.168.1.255",
  "lo 127.0.0.1/8 -",
  "eth2 198.51.100.5/24 198.51.100.255",
].join("\\n");

const stubs = [
  `docker_security() { printf 'rootless=no userns=no\\n'; }`,
  `host_ipv4_addresses() { printf '%b\\n' ${JSON.stringify(HOST)}; }`,
  `docker_ipv4_networks() { printf '172.17.0.0/16 172.17.0.1\\n'; }`,
  "ss() { :; }",
  // The commit's build directory, as git names its tree; the image as this installation built it.
  "dns_build_tree() { printf '0123456789abcdef0123456789abcdef01234567'; }",
  `docker() { case "$1 $2" in "image inspect") printf '%s 0123456789abcdef0123456789abcdef01234567\\n' "$install_id" ;; *) return 1 ;; esac; }`,
].join("\n");

const base = (recorded = "") =>
  [
    `checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"`,
    `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; source_revision=rev`,
    'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
    'mkdir -p "$etc_directory" "$state_directory/steps"',
    // Unprivileged, as CI runs it: ownership is the host's, never what these tests prove.
    "chown() { :; }",
    'ensure_directory() { mkdir -p -- "$3"; chmod "$1" -- "$3"; }',
    // stat's owner, as root would see the files these tests make: the first field that is this user's
    // id, at the start (`%u %a`) or between bars (the credential check's `%F|%u|…`).
    'stat() { command stat "$@" | sed -E "s/(^|[|])$(id -u)([ |])/\\10\\2/"; }',
    recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
  ].join("\n");

const answersFor = (extra: string) =>
  [
    "answers[PROXY]=caddy; answers[ORIGINS]=same; answers[PRIVATE]=no",
    "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
    "answers[LISTEN_ADDRESS]=192.168.1.10; answers[CERTIFICATES]=dns-01",
    extra,
  ].join("\n");

const RECORDED_DNS = [
  "proxy=caddy",
  "origins=same",
  "dashboard-hostname=",
  "private=no",
  "hostnames=ekklesia.example.org storage.example.org",
  "ingress-subnet=10.249.221.0/24",
  "certificates=dns-01",
  "listen-address=192.168.1.10",
  "public-subnet=10.249.222.0/24",
  "dns-provider=cloudflare",
].join("\\n");

/** A token file of the operator's: root's (as these tests' stat shows it) and 600. */
async function tokenFile(content: string, mode = 0o600): Promise<string> {
  const directory = await temporary();
  const file = path.join(directory, "token");
  await writeFile(file, content);
  await chmod(file, mode);
  return file;
}

// --- The build (ADR 0112 §1, §9) -------------------------------------------------------------------------

describe("the routing service's DNS build", () => {
  it("is the pinned Caddy image of compose.proxy.yaml, its binary rebuilt with the provider's module and the same one capability", async () => {
    const dockerfile = await readFile(path.join(buildDirectory, "Dockerfile"), "utf8");
    const compose = await readFile(
      path.join(repositoryRoot, "deploy", "compose.proxy.yaml"),
      "utf8",
    );
    const pin = /image: (caddy:[^\s]+@sha256:[0-9a-f]{64})/u.exec(compose)?.[1];
    expect(pin).toBeDefined();
    const froms = dockerfile.split("\n").filter((line) => line.startsWith("FROM "));
    expect(froms).toEqual([
      expect.stringMatching(/^FROM golang:[0-9.]+-alpine@sha256:[0-9a-f]{64} AS build$/u),
      `FROM ${pin}`,
    ]);
    // No frontend pulled by name, and every Go module from the proxy, checked, as go.sum pins it.
    expect(dockerfile).not.toMatch(/^# syntax=/mu);
    expect(dockerfile).toContain(
      "ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-mod=readonly GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org",
    );
    expect(dockerfile).toContain("RUN go mod download && go mod verify");
    expect(dockerfile).toContain("COPY --from=build /out/caddy /usr/bin/caddy");
    expect(dockerfile).toContain("RUN setcap cap_net_bind_service=+ep /usr/bin/caddy");
  });

  it("is judged as recorded by a command that installs nothing, whatever the checkout it runs from holds", async () => {
    // status and maintenance have no commit: the build recorded, present as this installation built it,
    // and the one the routing service runs, is what they report. Docker: the image's labels and id, and
    // the routing service's container running the given image.
    const tree = "0123456789abcdef0123456789abcdef01234567";
    const words = (running: string) =>
      withInstaller(
        [
          base(RECORDED_DNS),
          "source_revision=''",
          'mkdir -p "$(managed_directory)"',
          `printf 'tag=ekklesia-main-routing-dns:0123456789ab\\ntree=${tree}\\nid=sha256:built\\n' >"$(dns_image_record)"`,
          "dns_token_stored() { :; }",
          'docker() { case "$1 $2" in',
          `  "image inspect") case "$4" in *Labels*) printf '%s ${tree}\\n' "$install_id" ;; *) printf 'sha256:built\\n' ;; esac ;;`,
          "  \"ps --all\") printf 'c1\\n' ;;",
          `  "inspect --format") printf '${running}\\n' ;;`,
          "  *) return 1 ;; esac; }",
          "dns_words",
        ].join("\n"),
      );
    const running = await words("sha256:built");
    expect(running.code, running.output).toBe(0);
    expect(running.output).toContain(
      "DNS-01 through cloudflare: the routing service runs its recorded build, ekklesia-main-routing-dns:0123456789ab;",
    );
    const other = await words("sha256:another");
    expect(other.output).toContain("the routing service does NOT run its recorded build");
  });

  it("lists the build's modules from its binary with that one capability, which it cannot run without", async () => {
    // Docker as it answers for a binary with a file capability (setcap) that the container may not hold:
    // it is not run at all. The real daemon, for the Dockerfile's build: "exec /usr/bin/caddy: operation
    // not permitted", status 255.
    const result = await withInstaller(
      [
        'instance=main; install_id=x; docker() { local all=0 bind=0; while (($#)); do case "$1" in --cap-drop) [[ "$2" == ALL ]] && all=1 ;; --cap-add) [[ "$2" == NET_BIND_SERVICE ]] && bind=1 ;; esac; shift; done',
        '  if ((all && !bind)); then echo "exec /usr/bin/caddy: operation not permitted" >&2; return 255; fi',
        "  printf 'dns.providers.cloudflare\\n\\n  Non-standard modules: 1\\n'; }",
        'echo "[$(dns_image_modules ekklesia-main-routing-dns:0123456789ab)]"',
      ].join("\n"),
    );
    expect(result).toEqual({ code: 0, output: "[dns.providers.cloudflare]\n" });
  });

  it("is built from the tree the commit installed holds at deploy/caddy-dns, and from nothing else", async () => {
    // A real repository: the tree git names for the directory, and a commit where it is a file or absent.
    const checkout = await temporary();
    const git = (...args: string[]) =>
      execFileAsync(
        "git",
        ["-c", "user.name=test", "-c", "user.email=test@example.org", "-C", checkout, ...args],
        { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
      ).then((result) => result.stdout.trim());
    await git("init", "--quiet");
    const commit = async (message: string) => {
      await git("add", "-A");
      await git("commit", "--quiet", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD");
    };
    await mkdir(path.join(checkout, "deploy", "caddy-dns"), { recursive: true });
    await writeFile(path.join(checkout, "deploy", "caddy-dns", "Dockerfile"), "FROM scratch\n");
    const withDirectory = await commit("the build directory");
    const tree = await git("rev-parse", `${withDirectory}:deploy/caddy-dns`);
    await rm(path.join(checkout, "deploy", "caddy-dns"), { recursive: true });
    await writeFile(path.join(checkout, "deploy", "caddy-dns"), "not a directory\n");
    const withFile = await commit("a file in its place");
    await rm(path.join(checkout, "deploy", "caddy-dns"));
    const without = await commit("none");
    const lookUp = (revision: string) =>
      withInstaller(
        `checkout=${JSON.stringify(checkout)}; source_revision=${revision}\ndns_build_tree && echo " found"`,
      );
    expect(await lookUp(withDirectory)).toEqual({ code: 0, output: `${tree} found\n` });
    expect((await lookUp(withFile)).code).toBe(1);
    expect((await lookUp(without)).code).toBe(1);
  });

  it("builds the Caddy version the image pins, with Cloudflare's module alone, every module in go.sum", async () => {
    const compose = await readFile(
      path.join(repositoryRoot, "deploy", "compose.proxy.yaml"),
      "utf8",
    );
    const version = /image: caddy:([0-9.]+)-alpine@/u.exec(compose)?.[1];
    const goMod = await readFile(path.join(buildDirectory, "go.mod"), "utf8");
    const goSum = await readFile(path.join(buildDirectory, "go.sum"), "utf8");
    expect(goMod).toMatch(new RegExp(`^\\tgithub\\.com/caddyserver/caddy/v2 v${version}$`, "mu"));
    expect(goMod).toMatch(/^\tgithub\.com\/caddy-dns\/cloudflare v0\.2\.4$/mu);
    for (const module of [
      `github.com/caddyserver/caddy/v2 v${version}`,
      "github.com/caddy-dns/cloudflare v0.2.4",
    ]) {
      expect(goSum).toContain(`${module} h1:`);
    }
    const main = await readFile(path.join(buildDirectory, "main.go"), "utf8");
    expect(
      [...main.matchAll(/^\t(?:_|caddycmd) "([^"]+)"$/gmu)].map((match) => match[1]).sort(),
    ).toEqual([
      "github.com/caddy-dns/cloudflare",
      "github.com/caddyserver/caddy/v2/cmd",
      "github.com/caddyserver/caddy/v2/modules/standard",
    ]);
    const modules = (await readFile(path.join(buildDirectory, "modules"), "utf8"))
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(modules).toEqual(["dns.providers.cloudflare"]);
  });

  it("stays out of the platform image's context, and the test-only build stays out of deploy/", async () => {
    expect(await readFile(path.join(repositoryRoot, ".dockerignore"), "utf8")).toMatch(
      /^\/deploy\/caddy-dns$/mu,
    );
    const testModules = await readFile(path.join(testBuildDirectory, "modules"), "utf8");
    expect(testModules).toContain("dns.providers.ekklesiatest");
    expect(testModules).toMatch(/TEST-ONLY/u);
    const installer = await readFile(installerFile, "utf8");
    expect(installer).not.toContain("ekklesiatest");
    expect(installer).not.toContain("caddy-dns-test");
    // The test build pins the same Caddy as the production one.
    const caddy = (file: string) =>
      /^\tgithub\.com\/caddyserver\/caddy\/v2 (v[0-9.]+)$/mu.exec(file)?.[1];
    expect(caddy(await readFile(path.join(testBuildDirectory, "go.mod"), "utf8"))).toBe(
      caddy(await readFile(path.join(buildDirectory, "go.mod"), "utf8")),
    );
  });

  it("is named by its tree, never adopted, and checked to list exactly its modules", async () => {
    const listed = (modules: string) =>
      withInstaller(
        [
          base(),
          "dns_build_tree() { printf '0123456789abcdef0123456789abcdef01234567'; }",
          `docker() { if [[ "$1" == run ]]; then printf '%b' ${JSON.stringify(modules)}; else printf '%s 0123456789abcdef0123456789abcdef01234567\\n' "$install_id"; fi; }`,
          'dns_image_tag; echo; dns_image_modules "$(dns_image_tag)" || true',
          '[[ "$(dns_image_modules "$(dns_image_tag)")" == "$(dns_build_modules | LC_ALL=C sort)" ]] && echo HOLDS || echo DIFFERS',
        ].join("\n"),
      );
    const exact = await listed("dns.providers.cloudflare\\n\\n  Non-standard modules: 1\\n");
    expect(exact.output).toContain("ekklesia-main-routing-dns:0123456789ab");
    expect(exact.output).toContain("HOLDS");
    expect((await listed("dns.providers.cloudflare\\ndns.providers.other\\n")).output).toContain(
      "DIFFERS",
    );
    expect((await listed("\\n  Non-standard modules: 0\\n")).output).toContain("DIFFERS");
    // Another installation's image of that name is never used.
    const foreign = await withInstaller(
      [
        base(),
        "dns_build_tree() { printf '0123456789abcdef0123456789abcdef01234567'; }",
        `docker() { [[ "$1 $2" == "image inspect" ]] && printf 'another 0123456789abcdef0123456789abcdef01234567\\n'; }`,
        "ensure_dns_image",
      ].join("\n"),
    );
    expect(foreign.code).not.toBe(0);
    expect(foreign.output).toContain("was not built by this installation");
  });
});

// --- Answers (ADR 0112 §1, §2, §5) ------------------------------------------------------------------------

describe("the DNS-01 answers", () => {
  const resolve = async (extra: string, recorded = "") =>
    withInstaller(
      [base(recorded), stubs, answersFor(extra), "resolve_managed_answers && echo RESOLVED"].join(
        "\n",
      ),
    );

  it("take a token file, and need one while none is stored", async () => {
    const file = await tokenFile(`${TOKEN}\n`);
    const resolved = await resolve(
      `answers[DNS_PROVIDER]=cloudflare; answers[DNS_TOKEN_FILE]=${file}`,
    );
    expect(resolved.output).toContain("RESOLVED");
    expect(resolved.output).not.toContain(TOKEN);
    const missing = await resolve("answers[DNS_PROVIDER]=cloudflare");
    expect(missing.code).not.toBe(0);
    expect(missing.output).toContain("DNS_TOKEN_FILE is required");
  });

  it("serve private mode, on a private address, which HTTP-01 cannot", async () => {
    const file = await tokenFile(`${TOKEN}\n`);
    const privateMode = await resolve(
      `answers[PRIVATE]=yes; answers[DNS_PROVIDER]=cloudflare; answers[DNS_TOKEN_FILE]=${file}`,
    );
    expect(privateMode.output).toContain("RESOLVED");
    const publicAddress = await resolve(
      `answers[PRIVATE]=yes; answers[LISTEN_ADDRESS]=198.51.100.5; answers[DNS_PROVIDER]=cloudflare; answers[DNS_TOKEN_FILE]=${file}`,
    );
    expect(publicAddress.output).toContain("with PRIVATE=yes it must be a private one");
    const http = await withInstaller(
      [
        base(),
        stubs,
        answersFor("answers[PRIVATE]=yes; answers[CERTIFICATES]=http-01"),
        "resolve_managed_answers",
      ].join("\n"),
    );
    expect(http.output).toContain("With PRIVATE=yes choose dns-01");
  });

  it("refuse another provider, a malformed challenge domain, and DNS answers with another mode", async () => {
    const file = await tokenFile(`${TOKEN}\n`);
    expect(
      (await resolve(`answers[DNS_PROVIDER]=route53; answers[DNS_TOKEN_FILE]=${file}`)).output,
    ).toContain("DNS_PROVIDER must be cloudflare");
    for (const domain of ["*.example.org", "Example.org", "example", "-x.example.org"]) {
      expect(
        (
          await resolve(
            `answers[DNS_PROVIDER]=cloudflare; answers[DNS_TOKEN_FILE]=${file}; answers[DNS_CHALLENGE_DOMAIN]=${JSON.stringify(domain)}`,
          )
        ).output,
      ).toContain("DNS_CHALLENGE_DOMAIN must be a DNS name");
    }
    const http = await withInstaller(
      [
        base(),
        stubs,
        answersFor(`answers[CERTIFICATES]=http-01; answers[DNS_TOKEN_FILE]=${file}`),
        "resolve_managed_answers",
      ].join("\n"),
    );
    expect(http.output).toContain("DNS_TOKEN_FILE is only for CERTIFICATES=dns-01");
  });

  it("never move the delegation on a later run", async () => {
    const recorded = `${RECORDED_DNS}\\ndns-challenge-domain=challenges.example.net`;
    const stored = [
      'mkdir -p "$etc_directory/routing/dns"',
      `printf '%s\\n' ${JSON.stringify(TOKEN)} >"$etc_directory/routing/dns/token"`,
    ].join("\n");
    const run = (extra: string, record = recorded) =>
      withInstaller(
        [
          base(record),
          stubs,
          stored,
          answersFor(extra),
          `resolve_managed_answers && echo RESOLVED; echo "[\${answers[DNS_CHALLENGE_DOMAIN]:-none}]"`,
        ].join("\n"),
      );
    const same = await run("answers[DNS_CHALLENGE_DOMAIN]=challenges.example.net");
    expect(same.output).toContain("RESOLVED");
    const kept = await run("");
    expect(kept.output).toContain("RESOLVED");
    expect(kept.output).toContain("[challenges.example.net]");
    expect((await run("answers[DNS_CHALLENGE_DOMAIN]=elsewhere.example.net")).output).toContain(
      "an install run never moves where its challenges are answered",
    );
    expect(
      (
        await run(
          "answers[DNS_CHALLENGE_DOMAIN]=challenges.example.net",
          `${RECORDED_DNS}\\ndns-challenge-domain=`,
        )
      ).output,
    ).toContain("(none)");
  });
});

// --- The token (ADR 0112 §5, ADR 0109 §3) ------------------------------------------------------------------

describe("DNS_TOKEN_FILE", () => {
  const check = async (file: string) =>
    withInstaller(
      [
        base(),
        `answers[DNS_TOKEN_FILE]=${JSON.stringify(file)}`,
        `with_credential_file ${JSON.stringify(file)} DNS_TOKEN_FILE check_dns_token && echo ACCEPTED`,
      ].join("\n"),
    );

  it("accepts one line holding a token of either form, with or without its newline", async () => {
    for (const content of [`${TOKEN}\n`, TOKEN, `${OTHER_TOKEN}\n`]) {
      expect((await check(await tokenFile(content))).output).toContain("ACCEPTED");
    }
  });

  it("takes a prefixed token of up to 256 characters after its prefix, and no longer", async () => {
    expect((await check(await tokenFile(`cfat_${"a".repeat(256)}\n`))).output).toContain(
      "ACCEPTED",
    );
    const longer = await check(await tokenFile(`cfat_${"a".repeat(257)}\n`));
    expect(longer.output).toContain("not one line holding a Cloudflare API token");
  });

  it("keeps every repeat count in its form within 255, as BusyBox's and musl's grep require", async () => {
    const installerSource = await readFile(installerFile, "utf8");
    // The installer suite's harness runs the installer with BusyBox grep, which refuses a larger one
    // ("Invalid contents of {}") and so refused every token.
    const form = /^readonly DNS_TOKEN_FORM='([^']+)'$/mu.exec(installerSource)?.[1] ?? "";
    expect(form).not.toBe("");
    for (const [, low, high] of form.matchAll(/\{(\d+)(?:,(\d*))?\}/gu)) {
      expect(Number(low)).toBeLessThanOrEqual(255);
      if (high) expect(Number(high)).toBeLessThanOrEqual(255);
    }
  });

  it("refuses anything else, and never says what the file held", async () => {
    const cases: [string, string][] = [
      ["", "the file is empty"],
      [`${TOKEN}\n${TOKEN}\n`, "not one line holding a Cloudflare API token"],
      [`\n${TOKEN}`, "not one line holding a Cloudflare API token"],
      [`${TOKEN} \n`, "not one line holding a Cloudflare API token"],
      [`${TOKEN}\r\n`, "not one line holding a Cloudflare API token"],
      ["TESTONLYshort\n", "not one line holding a Cloudflare API token"],
      [`"${TOKEN}"\n`, "not one line holding a Cloudflare API token"],
      [`${"x".repeat(600)}\n`, "larger than 512 bytes"],
    ];
    for (const [content, reason] of cases) {
      const result = await check(await tokenFile(content));
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(reason);
      if (content.length > 0) expect(result.output).not.toContain(content.trim().slice(0, 12));
    }
  });

  it("refuses a file others can read, or a link to one", async () => {
    expect((await check(await tokenFile(`${TOKEN}\n`, 0o644))).output).toContain(
      "must be 600 or stricter",
    );
    const target = await tokenFile(`${TOKEN}\n`);
    const link = path.join(path.dirname(target), "link");
    await symlink(target, link);
    expect((await check(link)).output).toContain("its path is a symbolic link");
  });
});

describe("the stored token", () => {
  const storeWith = (file: string, before = "") =>
    withInstaller(
      [
        base(RECORDED_DNS),
        before,
        `answers[DNS_TOKEN_FILE]=${JSON.stringify(file)}`,
        "store_dns_token && echo STORED",
        'printf "generation=%s\\n" "$(dns_generation)"',
        'stat -c "mode=%a" "$(dns_token_file)"',
        'cmp -s "$(dns_token_file)" "$DNS_EXPECTED" && echo SAME-AS-EXPECTED',
      ].join("\n"),
    );

  it("is written root's and 400 in its own 700 directory, with a generation that changes only with it", async () => {
    const file = await tokenFile(`${TOKEN}\n`);
    const first = await storeWith(file, `DNS_EXPECTED=${JSON.stringify(file)}`);
    expect(first.output).toContain("STORED");
    expect(first.output).toContain("mode=400");
    expect(first.output).toContain("SAME-AS-EXPECTED");
    expect(first.output).toMatch(/generation=[0-9a-f]{32}/u);
    expect(first.output).not.toContain(TOKEN);
    // The same token again: nothing written, the generation kept; another: replaced, a new generation.
    const again = await withInstaller(
      [
        base(RECORDED_DNS),
        `answers[DNS_TOKEN_FILE]=${JSON.stringify(file)}`,
        "store_dns_token; g1=$(dns_generation); store_dns_token; g2=$(dns_generation)",
        `printf '%s\\n' ${JSON.stringify(OTHER_TOKEN)} >"$WORK/other"; chmod 600 "$WORK/other"`,
        'answers[DNS_TOKEN_FILE]="$WORK/other"; store_dns_token; g3=$(dns_generation)',
        '[[ "$g1" == "$g2" ]] && echo KEPT; [[ "$g2" != "$g3" ]] && echo RENEWED',
        'cmp -s "$(dns_token_file)" "$WORK/other" && echo REPLACED',
      ].join("\n"),
    );
    expect(again.output).toContain("KEPT");
    expect(again.output).toContain("RENEWED");
    expect(again.output).toContain("REPLACED");
  });

  it("stays exactly as it was when a replacement is refused", async () => {
    const good = await tokenFile(`${TOKEN}\n`);
    const result = await withInstaller(
      [
        base(RECORDED_DNS),
        `answers[DNS_TOKEN_FILE]=${JSON.stringify(good)}`,
        'store_dns_token; g1=$(dns_generation); before=$(sha256sum <"$(dns_token_file)")',
        `printf 'not a token\\n' >"$WORK/bad"; chmod 600 "$WORK/bad"`,
        '( answers[DNS_TOKEN_FILE]="$WORK/bad"; store_dns_token ) || echo REFUSED',
        '[[ "$g1" == "$(dns_generation)" && "$before" == "$(sha256sum <"$(dns_token_file)")" ]] && echo UNCHANGED',
        'ls "$(dns_token_directory)"',
      ].join("\n"),
    );
    expect(result.output).toContain("REFUSED");
    expect(result.output).toContain("UNCHANGED");
    expect(result.output).not.toContain("token.next");
  });

  it("makes the compose step act again when another token file is given, and only then", async () => {
    const result = await withInstaller(
      [
        base(RECORDED_DNS),
        `printf '%s\\n' ${JSON.stringify(TOKEN)} >"$WORK/same"; printf '%s\\n' ${JSON.stringify(OTHER_TOKEN)} >"$WORK/other"`,
        'chmod 600 "$WORK/same" "$WORK/other"',
        'answers[DNS_TOKEN_FILE]="$WORK/same"; store_dns_token',
        "dns_token_given_stored && echo SAME-VERIFIES",
        'answers[DNS_TOKEN_FILE]="$WORK/other"; dns_token_given_stored || echo OTHER-ACTS',
        'unset "answers[DNS_TOKEN_FILE]"; dns_token_given_stored && echo NONE-VERIFIES',
      ].join("\n"),
    );
    expect(result.output).toContain("SAME-VERIFIES");
    expect(result.output).toContain("OTHER-ACTS");
    expect(result.output).toContain("NONE-VERIFIES");
    expect(result.output).not.toContain(TOKEN);
  });

  it("makes the services step start the routing service again once it is replaced, and only then", async () => {
    // The step's inputs are the same before and after (the generation is left out of them): what the
    // running service was made with decides.
    const result = await withInstaller(
      [
        base(RECORDED_DNS),
        "answers[PROXY]=caddy; answers[CERTIFICATES]=dns-01",
        'mkdir -p "$etc_directory/routing/dns"',
        `printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\n' >"$etc_directory/routing/dns/generation"`,
        "healthy() { :; }; service_container() { printf 'c0ffee\\n'; }",
        `docker() { [[ "$1 $2 $4" == "inspect --format c0ffee" ]] && printf '%s\\n' "$running"; }`,
        "inputs_services() { printf same; }; step_recorded_inputs() { printf same; }",
        'act_services() { echo SERVICES-STARTED; running="$(dns_generation)"; }',
        "mark_step() { :; }; write_record() { :; }; fault_point() { :; }",
        "running=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; step_number=0",
        "run_step services 'starting the services'",
        `printf 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\\n' >"$etc_directory/routing/dns/generation"`,
        "run_step services 'starting the services'",
        "run_step services 'starting the services'",
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    const lines = result.output.split("\n").filter((line) => line !== "");
    expect(lines).toEqual([
      expect.stringMatching(/services: done, and verified again$/u),
      expect.stringMatching(/services: starting the services$/u),
      "SERVICES-STARTED",
      expect.stringMatching(/services: done, and verified again$/u),
    ]);
  });

  it("is replaced so that a run cut off between its two writes still starts the routing service again, with the same file given", async () => {
    // A replacement writes the token and a new generation. The run is killed at the second of the two
    // writes, whichever comes first, and run again with the same replacement file: the routing service,
    // made with the first token's generation, must not count as reading the token stored.
    const result = await withInstaller(
      [
        base(RECORDED_DNS),
        `printf '%s\\n' ${JSON.stringify(TOKEN)} >"$WORK/first"; printf '%s\\n' ${JSON.stringify(OTHER_TOKEN)} >"$WORK/other"`,
        'chmod 600 "$WORK/first" "$WORK/other"',
        'answers[DNS_TOKEN_FILE]="$WORK/first"; store_dns_token >/dev/null',
        'running="$(dns_generation)"',
        "service_container() { printf 'c0ffee\\n'; }",
        `docker() { [[ "$1 $2 $4" == "inspect --format c0ffee" ]] && printf '%s\\n' "$running"; }`,
        "dns_token_running && echo RUNNING-FIRST",
        'eval "$(declare -f write_file | sed "1s/^write_file/written_file/")"',
        "write_file() {",
        '  case "$1" in',
        '    "$(dns_token_file)" | "$(dns_generation_file)")',
        '      printf x >>"$WORK/writes"',
        '      if [[ "$(cat "$WORK/writes")" == xx ]]; then kill -KILL "$run"; exit 1; fi ;;',
        "  esac",
        '  written_file "$@"',
        "}",
        '( run=$BASHPID; answers[DNS_TOKEN_FILE]="$WORK/other"; store_dns_token >/dev/null ) || echo CUT-OFF',
        'eval "$(declare -f written_file | sed "1s/^written_file/write_file/")"',
        'answers[DNS_TOKEN_FILE]="$WORK/other"; store_dns_token >/dev/null',
        'cmp -s "$(dns_token_file)" "$WORK/other" && echo REPLACED',
        "dns_token_running || echo STARTS-AGAIN",
      ].join("\n"),
    );
    expect(result.output).toContain("RUNNING-FIRST");
    expect(result.output).toContain("CUT-OFF");
    expect(result.output).toContain("REPLACED");
    expect(result.output).toContain("STARTS-AGAIN");
    expect(result.output).not.toContain(TOKEN);
    expect(result.output).not.toContain(OTHER_TOKEN);
  });

  it("is never in a backup", async () => {
    const installer = await readFile(installerFile, "utf8");
    expect(installer).toMatch(/^readonly BACKUP_NEVER=\(.*\brouting\/dns\b.*\)$/mu);
  });
});

/** The three files a configuration test prints: challenge.json, the Caddyfile, the overlay. */
function sections(output: string): [challenge: string, caddyfile: string, overlay: string] {
  const [challenge = "", caddyfile = "", overlay = ""] = output.split("====\n");
  return [challenge, caddyfile, overlay];
}

// --- Configuration (ADR 0112 §2, §5) ------------------------------------------------------------------------

describe("the routing service's configurations with DNS-01", () => {
  const configured = (record: string, extra = "") =>
    withInstaller(
      [
        base(record),
        stubs,
        "answers[PROXY]=caddy; answers[ORIGINS]=same; answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
        `mkdir -p "$etc_directory/routing/dns"; printf 'abcdef0123456789abcdef0123456789\\n' >"$etc_directory/routing/dns/generation"`,
        "ingress_address() { printf '10.249.221.2'; }",
        extra,
        'printf "%s\\n" "$(managed_challenge_content)" >"$WORK/challenge.json"',
        'managed_caddyfile_content >"$WORK/Caddyfile"',
        'managed_content >"$WORK/overlay.yaml"',
        'cat "$WORK/challenge.json"; echo ====; cat "$WORK/Caddyfile"; echo ====; cat "$WORK/overlay.yaml"',
      ].join("\n"),
    );

  it("answers nothing on port 80 before publish, and proves each name through the provider, its token by placeholder alone", async () => {
    const result = await configured(RECORDED_DNS);
    expect(result.code).toBe(0);
    const [challengeText, caddyfile, overlay] = sections(result.output);
    const challenge = JSON.parse(challengeText);
    expect(Object.keys(challenge.apps.http.servers)).toEqual(["health"]);
    expect(challenge.apps.tls.automation.policies).toEqual([
      {
        subjects: ["ekklesia.example.org", "storage.example.org"],
        issuers: [
          {
            module: "acme",
            ca: "https://acme-v02.api.letsencrypt.org/directory",
            challenges: {
              http: { disabled: true },
              "tls-alpn": { disabled: true },
              dns: {
                provider: { name: "cloudflare", api_token: "{file./run/ekklesia-dns/token}" },
              },
            },
          },
        ],
      },
    ]);
    expect(caddyfile).toContain(
      "\tcert_issuer acme https://acme-v02.api.letsencrypt.org/directory {\n\t\tdisable_http_challenge\n\t\tdisable_tlsalpn_challenge\n\t\tdns cloudflare {file./run/ekklesia-dns/token}\n\t}\n",
    );
    expect(caddyfile).toContain("DNS-01 is the one challenge.");
    expect(caddyfile).not.toContain("dns_challenge_override_domain");
    expect(overlay).toContain("    image: ekklesia-main-routing-dns:0123456789ab\n");
    expect(overlay).toMatch(
      /source: .*\/etc\/main\/routing\/dns\n {8}target: \/run\/ekklesia-dns\n {8}read_only: true\n/u,
    );
    expect(overlay).toContain(
      '      org.ekklesia.install.dns-token: "abcdef0123456789abcdef0123456789"\n',
    );
    // Only the routing service mounts it.
    expect(overlay.split("/run/ekklesia-dns").length - 1).toBe(1);
  });

  it("leaves the token's generation out of the compose step's inputs, which the overlay still names", async () => {
    const result = await withInstaller(
      [
        base(RECORDED_DNS),
        stubs,
        "answers[PROXY]=caddy; answers[ORIGINS]=same; answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
        "ingress_address() { printf '10.249.221.2'; }",
        'mkdir -p "$etc_directory/routing/dns"',
        `printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\n' >"$etc_directory/routing/dns/generation"; first="$(inputs_managed)"`,
        `printf 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\\n' >"$etc_directory/routing/dns/generation"; second="$(inputs_managed)"`,
        '[[ "$first" == "$second" ]] && echo INPUTS-KEPT',
        "grep -c 'dns-token: (generation)$' <<<\"$second\"",
        "managed_content | grep -c 'dns-token: \"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"'",
        "ingress_description",
      ].join("\n"),
    );
    expect(result.output).toContain("INPUTS-KEPT");
    expect(result.output).toMatch(/^1\n1\n/mu);
    expect(result.output).toContain(
      "the managed proxy, published on 192.168.1.10 ports 80 and 443 alone, answering nothing until publish (DNS-01)",
    );
  });

  it("with delegation, writes each host name's record in the challenge zone, through an issuer of its own", async () => {
    const result = await configured(
      `${RECORDED_DNS}\\ndns-challenge-domain=challenges.example.net`,
    );
    const [challengeText, caddyfile] = sections(result.output);
    const policies = JSON.parse(challengeText).apps.tls.automation.policies;
    expect(policies.map((policy: { subjects: string[] }) => policy.subjects)).toEqual([
      ["ekklesia.example.org"],
      ["storage.example.org"],
    ]);
    expect(
      policies.map(
        (policy: { issuers: { challenges: { dns: { override_domain: string } } }[] }) =>
          policy.issuers[0]?.challenges.dns.override_domain,
      ),
    ).toEqual([
      "_acme-challenge.ekklesia.example.org.challenges.example.net",
      "_acme-challenge.storage.example.org.challenges.example.net",
    ]);
    for (const host of ["ekklesia.example.org", "storage.example.org"]) {
      expect(caddyfile).toContain(
        `${host} {\n\ttls {\n\t\tissuer acme https://acme-v02.api.letsencrypt.org/directory {\n\t\t\tdisable_http_challenge\n\t\t\tdisable_tlsalpn_challenge\n\t\t\tdns cloudflare {file./run/ekklesia-dns/token}\n\t\t\tdns_challenge_override_domain _acme-challenge.${host}.challenges.example.net\n\t\t}\n\t}\n`,
      );
    }
  });

  it("names the test DNS server only when the test source's endpoint does", async () => {
    const checkout = await temporary();
    await mkdir(path.join(checkout, "deploy", "caddy-dns"), { recursive: true });
    for (const name of ["Caddyfile.example", "Caddyfile.split.example", "compose.proxy.yaml"]) {
      await writeFile(
        path.join(checkout, "deploy", name),
        await readFile(path.join(repositoryRoot, "deploy", name)),
      );
    }
    await writeFile(
      path.join(checkout, "deploy", "caddy-dns", "modules"),
      "dns.providers.ekklesiatest\n",
    );
    await writeFile(
      path.join(checkout, "deploy", "acme-endpoint.conf"),
      "directory=https://192.168.1.10:14000/dir\nissuer=CN=Pebble Intermediate CA*\ndns-resolvers=192.168.1.10:5353\n",
    );
    const result = await configured(RECORDED_DNS, `checkout=${JSON.stringify(checkout)}`);
    const [challengeText, caddyfile] = sections(result.output);
    expect(
      JSON.parse(challengeText).apps.tls.automation.policies[0].issuers[0].challenges.dns,
    ).toEqual({
      provider: { name: "ekklesiatest", api_token: "{file./run/ekklesia-dns/token}" },
      resolvers: ["192.168.1.10:5353"],
    });
    expect(caddyfile).toContain(
      "\t\tdns ekklesiatest {file./run/ekklesia-dns/token}\n\t\tresolvers 192.168.1.10:5353\n",
    );
    const refused = await withInstaller(
      [
        base(),
        `checkout=${JSON.stringify(checkout)}`,
        `printf 'directory=https://192.168.1.10:14000/dir\\nissuer=CN=x\\ndns-resolvers=resolver.example:53\\n' >"$checkout/deploy/acme-endpoint.conf"`,
        "acme_endpoint_valid && echo VALID || echo INVALID",
      ].join("\n"),
    );
    expect(refused.output).toContain("INVALID");
  });
});

// --- Events (ADR 0112 §6) -----------------------------------------------------------------------------------

describe("DNS-01's failed attempts", () => {
  it("are told apart: the provider, the zone, the record's propagation", async () => {
    const events = [
      '{"level":"error","ts":1.0,"logger":"tls.obtain","msg":"could not get certificate from issuer","identifier":"a.example.org","error":"[a.example.org] solving challenges: presenting for challenge: adding temporary record for zone \\"example.org.\\": got error status: HTTP 403"}',
      '{"level":"error","ts":2.0,"logger":"tls.obtain","msg":"could not get certificate from issuer","identifier":"b.example.org","error":"[b.example.org] solving challenges: presenting for challenge: could not determine zone for domain \\"_acme-challenge.b.example.org\\""}',
      '{"level":"error","ts":3.0,"logger":"tls.obtain","msg":"could not get certificate from issuer","identifier":"c.example.org","error":"[c.example.org] solving challenges: waiting for solver to be ready: timed out waiting for record to fully propagate"}',
    ].join("\n");
    const log = path.join(await temporary(), "certificate-events.log");
    await writeFile(log, `${events}\n`);
    const result = await withInstaller(
      [
        base(RECORDED_DNS),
        "volume_exists() { return 0; }",
        `managed_volume_read() { cat ${JSON.stringify(log)}; }`,
        "managed_events 0",
        'for reason in dns-provider dns-zone dns-propagation unauthorized; do managed_failure_words "$reason"; echo; done',
      ].join("\n"),
    );
    expect(result.output).toContain("1.0 a.example.org failed dns-provider");
    expect(result.output).toContain("2.0 b.example.org failed dns-zone");
    expect(result.output).toContain("3.0 c.example.org failed dns-propagation");
    expect(result.output).toContain("check the token (DNS_TOKEN_FILE)");
    expect(result.output).toContain("the CA did not find the challenge's TXT record");
  });

  it("never says the CA can't be reached when the CA answered", async () => {
    const failed = (host: string, error: string): string =>
      JSON.stringify({
        level: "error",
        ts: 1,
        msg: "could not get certificate from issuer",
        identifier: host,
        error,
      });
    const log = path.join(await temporary(), "events.log");
    await writeFile(
      log,
      `${[
        failed(
          "a.example.org",
          "HTTP 400 urn:ietf:params:acme:error:tls - 192.0.2.7: connection refused",
        ),
        failed(
          "b.example.org",
          "HTTP 400 urn:ietf:params:acme:error:connection - 192.0.2.7: Timeout during connect",
        ),
        failed("c.example.org", "dial tcp 192.0.2.9:443: connect: connection refused"),
      ].join("\n")}\n`,
    );
    const result = await withInstaller(`certificate_events <${JSON.stringify(log)}`);
    expect(result.output).toContain("1 a.example.org failed other");
    expect(result.output).toContain("1 b.example.org failed connection");
    expect(result.output).toContain("1 c.example.org failed ca-unreachable");
  });
});
