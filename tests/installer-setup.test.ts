import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kitCode, kitRecord } from "./recovery-kit-support.js";

/**
 * The installer's side of the guided setup (`deploy/ekklesia-setup`, ADR 0135 §3): what a request does,
 * what the page is told, and what is left when setup has closed. Docker and systemd are faked: the
 * request reader is the real program without its container, a unit is a line in a file, and the
 * installer is a script that says what a test tells it to.
 */
const checkout = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KIT = "ABCADEFDGHI3JKL2MNOGPQR7STUJVWXH";
const PASSWORD = "seven quiet 'lanterns' $(id) \\ ü";
let work: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-installer-setup-"));
  await mkdir(path.join(work, "run", "door"), { recursive: true });
  await mkdir(path.join(work, "home"));
  await mkdir(path.join(work, "units"));
  await mkdir(path.join(work, "system"));
  await writeFile(path.join(work, "home", "address"), "192.168.1.20\n");
  await writeFile(path.join(work, "home", "image"), "ekklesia-setup:test\n");
  await writeFile(path.join(work, "home", "release"), "0.2.12\n");
  await state("stage=start");
  await installer("exit 3");
});
afterEach(() => rm(work, { force: true, recursive: true }));

const state = (...lines: string[]) =>
  writeFile(path.join(work, "home", "state"), `${lines.join("\n")}\n`);

/** What the installer does this time. Its arguments and its standard input are kept. */
async function installer(...lines: string[]): Promise<void> {
  const file = path.join(work, "ekklesia-install");
  await writeFile(
    file,
    [
      "#!/bin/bash",
      `printf '%s\\n' "$*" >"${work}/installer-arguments"`,
      `cat >"${work}/installer-input"`,
      ...lines,
      "",
    ].join("\n"),
  );
  await chmod(file, 0o755);
}

const FAKES = `
setup_run="$WORK/run" setup_home="$WORK/home" setup_units="$WORK/units" setup_system_units="$WORK/system"
setup_restarts="$WORK/restarts"
setup_states="$WORK"
setup_installer="$WORK/ekklesia-install"
setup_restores_since=0.2.12
require_root() { :; }
chown() { :; }
# Only root may give a directory to another group, and these tests need not run as root.
install() {
  local given=()
  while (($#)); do
    if [[ "$1" == -g ]]; then
      printf '%s\\n' "$2 \${*: -1}" >>"$WORK/groups"
      shift 2
    else
      given+=("$1")
      shift
    fi
  done
  command install "\${given[@]}"
}
sync() { :; }
docker() {
  local all="$*"
  case "$*" in
  *cloudflare-key.mjs*)
    cat >"$WORK/cloudflare-heard"
    printf '%s\\n' "\${all##*cloudflare-key.mjs }" >>"$WORK/cloudflare-asked"
    if [[ "$*" == *" taken "* ]]; then cat "$WORK/cloudflare-taken" 2>/dev/null || true; else cat "$WORK/cloudflare"; fi
    return ;;
  *public-names.mjs*) printf '%s\\n' "\${all##*public-names.mjs }" >"$WORK/names-asked"; cat "$WORK/public-names"; return ;;
  "image inspect "*) [[ ! -f "$WORK/no-image" ]]; return ;;
  # A download takes until the test says that it is done.
  "pull "*) echo x >>"$WORK/downloads"; until [[ -f "$WORK/downloaded" || ! -d "$WORK" ]]; do sleep 0.05; done; return ;;
  # One container with that name at a time, like Docker's.
  "run --detach"*)
    [[ ! -f "$WORK/ports-used" && ! -f "$WORK/container" ]] || return 125
    all="$(grep -o 'files[.][a-z.]*' "$WORK/run/trial/caddy.json" | head -n 1)"
    cp "$WORK/run/trial/caddy.json" "$WORK/caddy.json"
    printf '%s\\n' "$*" >"$WORK/trial"
    printf 'starts %s\\n' "$all" >>"$WORK/trials"
    printf '%s\\n' "$all" | tee "$WORK/container"
    return ;;
  "logs files."*) [[ "$2" == "$(cat "$WORK/container" 2>/dev/null)" ]] && cat "$WORK/caddy-log"; return ;;
  "rm --force "*ekklesia-setup-trial)
    [[ ! -f "$WORK/container" ]] || { printf 'ends %s\\n' "$(cat "$WORK/container")" >>"$WORK/trials"; rm "$WORK/container"; }
    return ;;
  "ps --filter publish=443 "*) cat "$WORK/web-container" 2>/dev/null; return 0 ;;
  "inspect "*compose.service*) cat "$WORK/web-service" 2>/dev/null; return 0 ;;
  "inspect "*compose.project.working_dir*) cat "$WORK/web-folder" 2>/dev/null; return 0 ;;
  "exec "*" caddy version") echo "v2.11.4 h1:4c5="; return 0 ;;
  "inspect "*Config.User*) cat "$WORK/web-user" 2>/dev/null; return 0 ;;
  esac
  case "$1 \${*: -1}" in
  run*/read-request.js) node "$checkout/apps/setup/src/read-request.ts" ;;
  # The kit's page is a list of its values here, in place of a PDF.
  run*/write-kit.js) node -e '
    const words = require("node:fs").readFileSync(0, "utf8").split("\\0").slice(0, -1);
    const pdf = Buffer.from(JSON.stringify(words)).toString("base64");
    console.log(JSON.stringify({ byHand: [], number: Number(words[words.indexOf("number") + 1]), pdf }));' ;;
  *) : ;;
  esac
}
systemctl() {
  case "$1" in
  show) cat "$WORK/work-unit" 2>/dev/null || echo inactive ;;
  *) printf 'systemctl %s\\n' "$*" >>"$WORK/did" ;;
  esac
}
systemd-run() { printf 'systemd-run %s\\n' "$*" >>"$WORK/did"; }
# The installation these tests have: what its records say, in one file. Or the ones a test has put there.
eval "real_$(declare -f resolve_setup_instance)"
resolve_setup_instance() {
  if [[ -d "$WORK/here" ]]; then
    setup_installations="$WORK/here/etc" setup_states="$WORK/here/state"
    answers[ETC_ROOT]="$setup_installations" answers[STATE_ROOT]="$setup_states"
    real_resolve_setup_instance
  else
    etc_directory="$WORK/etc" state_directory="$WORK/state" instance=main lock_file="$WORK/lock" state_root=/var/lib/ekklesia
  fi
}
recorded_network() { marker_get "$WORK/network" "$1"; }
# Where this installation's keys and its kits' records are, on the backup share.
keys_directory() { printf '%s/share-keys' "$WORK"; }
# What the church's network answers when it is asked for names.
names_on_network() {
  printf '%s\\n' "$*" >"$WORK/names-asked"
  [[ ! -f "$WORK/no-network" ]] || return 1
  [[ ! -f "$WORK/names" ]] || cat "$WORK/names"
}
storage_on_network() { cat "$WORK/storage"; }
# A backup place. It is a directory here, and \`mount-says\` is what the real mount says when it fails.
unshare() { setup_command=; "command_$3" "\${@:4}"; }
readlink() { echo "$1"; }
getent() {
  if [[ "$1" == group ]]; then
    grep "^$2:" "$WORK/groups"
  elif ! [[ "$2" == *.example.org || "$2" =~ ^[0-9.]+$ ]]; then
    # As the system does: without one of its own, a name's IPv6 address is its IPv4 address.
    if [[ "$1" == ahostsv6 ]]; then
      grep "^$2 .*:" "$WORK/church-dns" || sed -n "s/^$2 /&::ffff:/p" "$WORK/church-dns"
    else
      grep "^$2 [0-9.]*$" "$WORK/church-dns"
    fi | sed "s/^$2 //"
  fi
}
host_identity() { cat "$WORK/host" 2>/dev/null || echo this-server; }
groupadd() { printf '%s:x:996:\\n' "\${*: -1}" >>"$WORK/groups"; }
host_ipv4_addresses() { printf 'eth0 192.168.1.20/24 192.168.1.255\\ntailscale0 100.90.1.2/32 -\\n'; }
# The church's own web server: what listens, whose it is, and what Docker publishes.
ss() { cat "$WORK/listens" 2>/dev/null; }
ps() { cat "$WORK/web-users"; }
caddy() { cat "$WORK/caddy-version" 2>/dev/null; }
refuse_public_proxy() { [[ ! -f "$WORK/web-public" ]] || die "it is public."; }
tunnel_check() { cat "$WORK/connector" 2>/dev/null; }
timeout() {
  [[ "$1" != -k ]] || shift 2
  shift
  if [[ "$1" == bash ]]; then
    printf '%s\n' "$5" >"$WORK/knocked"
    [[ ! -f "$WORK/no-answer" ]]
  else
    "$@"
  fi
}
mount() {
  printf '%s\n' "$*" >"$WORK/mounted"
  cp "$WORK/run/share.credentials" "$WORK/login"
  [[ ! -f "$WORK/mount-says" ]] || { cat "$WORK/mount-says" >&2; return 32; }
  [[ ! -d "$WORK/backups" ]] || cp -a "$WORK/backups" "\${*: -1}/ekklesia-backups"
  printf '1 1 0:1 / %s rw - cifs %s rw,vers=3.1.1,%s\n' "\${*: -1}" "\${*: -2:1}" \
    "$(cat "$WORK/transport" 2>/dev/null || echo seal,x)" >"$WORK/mountinfo"
}
umount() { ls -A -- "$2" >"$WORK/left"; rm -r "$WORK/mountinfo" "\${2:?}"; }
# Which of the addresses it is asked for an installation answers at.
curl() {
  printf '%s\n' "$*" >>"$WORK/curl"
  if [[ "$*" == *--dump-header* ]]; then
    # What the church's web server says at the two names, and for which its certificate is not good.
    set -- "$*" "\${*: -1}"
    # Nobody gets to this network's own address on the internet from inside.
    [[ "$1" != *--resolve* || ! -f "$WORK/no-way-around" ]] || return 7
    # What one address alone has: nothing at all, or a server of somebody else's.
    ! [[ "$1" =~ ":443:"([^ ]+)" " && -f "$WORK/at-\${BASH_REMATCH[1]}" ]] || { grep . "$WORK/at-\${BASH_REMATCH[1]}" || return 7; return 0; }
    [[ "$1" == *--insecure* ]] || ! grep -qxF -- "$2" "$WORK/bad-certificate" 2>/dev/null || return 60
    [[ "$1" != *OPTIONS* ]] || { cat "$WORK/files-say" 2>/dev/null || return 7; return 0; }
    cat "$WORK/page-says" 2>/dev/null || return 7
    return 0
  fi
  if [[ -f "$WORK/answers" ]] && grep -qxF -- "\${*: -2:1} \${*: -1}" "$WORK/answers"; then printf 200; else printf 000; fi
}
# The claims on the backup place (ADR 0136), where a test has put some.
claims_open() {
  printf '%s\n' "$*" >"$WORK/claims-asked"
  # The installer's own notes the share in its table of answers, which no local variable may hide.
  (answers[BACKUP_SHARE]="$1") || return 1
  [[ -d "$WORK/share" ]] && claims_root="$WORK/share"
}
claims_close() { :; }
df() { printf 'x\nx %s x %s\n' 9000000 "$(cat "$WORK/free" 2>/dev/null || echo 5000000)"; }
mountinfo_file="$WORK/mountinfo"
exec {operator_input}<&0 </dev/null
`;

/** Runs one of the program's own commands. */
function run(command: string, input = ""): Promise<{ code: number; err: string; out: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      "bash",
      [
        "-c",
        // The installer keeps nothing of its caller's environment but what it knows.
        `source "${checkout}/deploy/ekklesia-setup"\nWORK="${work}"\n${FAKES}\nresolve_setup_instance\n${command}`,
      ],
      { env: { HOME: work, PATH: process.env.PATH, TMPDIR: work } },
      (error, out, err) => resolve({ code: Number(error?.code ?? 0), err, out }),
    );
    child.stdin?.end(input);
  });
}

async function ask(request: unknown): Promise<unknown> {
  const line = typeof request === "string" ? request : JSON.stringify(request);
  const { err, out } = await run("command_request", `${line}\n`);
  expect(out.split("\n").length, err).toBe(2);
  return JSON.parse(out);
}
const read = (file: string) => readFile(path.join(work, file), "utf8").catch(() => "");
const shown = async () => JSON.parse(await read("run/door/state.json"));
const did = async () => (await read("did")).trim().split("\n").filter(Boolean);

/** Setup of a development build, which alone may open an address from anywhere (ADR 0160 §3). */
const development = () => rm(path.join(work, "home", "release"));

/** What setup keeps on the disk, beside what it was opened with. */
const kept = async () =>
  (await readdir(path.join(work, "home")))
    .filter((name) => !["address", "checkout", "image", "release", "spare", "used"].includes(name))
    .sort();

/** Every file there is, with what it holds. */
async function everything(): Promise<string> {
  const names = await readdir(work, { recursive: true });
  const texts = await Promise.all(names.map((name) => read(name)));
  return names.map((name, index) => `${name}\n${texts[index]}`).join("\n");
}

const CHURCH = { ask: "reach", name: "grace", reach: "church" };
const PLACE = {
  ask: "backups",
  folder: "backups",
  label: "Büro NAS",
  password: PASSWORD,
  server: "192.168.1.40",
  username: "keeper",
};
const TRIAL = { ask: "reach", reach: "trial" };
const KEY = "TEST-ONLY-key-0123456789abcdef";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const ZONE = "00112233445566778899aabbccddeeff";
const ROUTER = { address: "app.gracechurch.example", ask: "router" };
const START = "systemctl start --no-block ekklesia-setup-work.service";

describe("a request", () => {
  it("for a trial keeps the answers, starts the work, and shows it", async () => {
    expect(await ask(TRIAL)).toEqual({ ok: true });
    expect((await read("home/answers")).trim().split("\n").sort()).toEqual([
      "ADDRESS_ONLY=yes",
      "BACKUP_SHARE=later",
      "COMPOSITION=release",
      "CONFIRM_MIGRATIONS=yes",
      "INSTANCE=main",
      "LISTEN_ADDRESS=192.168.1.20",
      "OWNER_EMAIL=later",
      "PASSWORD_BREACH_CHECK=off",
      "PRERELEASE=yes",
      "RELEASE=0.2.12",
    ]);
    expect(await did()).toEqual(["systemctl reset-failed ekklesia-setup-work.service", START]);
    expect(await read("run/job")).toBe("install\n");
    expect(await shown()).toEqual({
      address: "https://192.168.1.20",
      job: "install",
      reach: "trial",
      stage: "working",
    });
  });

  it("to be opened only at church makes its two names, private and with no domain", async () => {
    expect(await ask(CHURCH)).toEqual({ ok: true });
    expect((await read("home/answers")).trim().split("\n").sort()).toEqual([
      "ANNOUNCE=yes",
      "BACKUP_SHARE=later",
      "CERTIFICATES=private-ca",
      "COMPOSITION=release",
      "CONFIRM_MIGRATIONS=yes",
      "HOSTNAME=grace.local",
      "INSTANCE=main",
      "LISTEN_ADDRESS=192.168.1.20",
      "OWNER_EMAIL=later",
      "PASSWORD_BREACH_CHECK=off",
      "PRERELEASE=yes",
      "PRIVATE=yes",
      "PROXY=caddy",
      "RELEASE=0.2.12",
      "STORAGE_HOSTNAME=grace-files.local",
    ]);
    expect(await shown()).toMatchObject({
      address: "https://grace.local",
      reach: "church",
      stage: "backups",
    });
    // Where backups go is asked first, and until then either choice can be made again.
    expect(await did()).toEqual([]);
    expect(await read("names-asked")).toBe(
      "ekklesia-setup:test 192.168.1.20 grace.local grace-files.local\n",
    );
    expect(await ask({ ...CHURCH, name: "hope" })).toEqual({ ok: true });
    expect(await read("home/answers")).toContain("\nHOSTNAME=hope.local\n");
    expect(await ask(TRIAL)).toEqual({ ok: true });
    expect(await read("home/answers")).not.toContain("hope");
  });

  it("with a name another device has asks for another, and has started nothing", async () => {
    const church = { ask: "reach", name: "church", reach: "church" };
    await writeFile(path.join(work, "names"), "church-files.local 192.168.1.44\n");
    expect(await ask(church)).toEqual({ ok: false, problem: "name" });
    await writeFile(path.join(work, "no-network"), "");
    expect(await ask(church)).toEqual({ ok: false, problem: "server" });
    expect(await kept()).toEqual(["state"]);
    expect(await did()).toEqual([]);
  });

  describe("to be opened from anywhere through Cloudflare", () => {
    const OPENS = `zone gracechurch.example ${ZONE} ${ACCOUNT}\nzone other-church.example ${"f".repeat(32)} ${ACCOUNT}\n`;
    const APP = { ask: "reach", name: "app", reach: "cloudflare", zone: "gracechurch.example" };
    const says = (what: string, file = "cloudflare") => writeFile(path.join(work, file), what);
    beforeEach(development);

    it("tries the key, and shows the web addresses it opens", async () => {
      await says(OPENS);
      expect(await ask({ ask: "cloudflare", key: KEY })).toEqual({
        ok: true,
        zones: ["gracechurch.example", "other-church.example"],
      });
      expect(await read("cloudflare-heard")).toBe(`${KEY}\n`);
      expect(await read("cloudflare-asked")).toBe("zones\n");
      const { mode } = await stat(path.join(work, "home", "cloudflare.key"));
      expect(mode & 0o777).toBe(0o600);
      // It is in that file alone, and not in what the page or a log is told.
      const files = (await everything()).split(KEY).length - 1;
      expect(files).toBe(2); // the file, and what this test's Cloudflare heard
    });

    it("keeps no key that doesn't work, and says why in a word", async () => {
      for (const problem of ["key", "permission", "zones", "cloudflare"]) {
        await says(`problem ${problem}\n`);
        expect(await ask({ ask: "cloudflare", key: KEY })).toEqual({ ok: false, problem });
      }
      await rm(path.join(work, "cloudflare"));
      expect(await ask({ ask: "cloudflare", key: KEY })).toEqual({ ok: false, problem: "server" });
      await rm(path.join(work, "cloudflare-heard"));
      expect(await everything()).not.toContain(KEY);
    });

    it("makes two names beside each other, public, with the installer's own tunnel", async () => {
      await says(OPENS);
      await ask({ ask: "cloudflare", key: KEY });
      expect(await ask(APP)).toEqual({ ok: true });
      expect((await read("cloudflare-asked")).trim().split("\n").at(-1)).toBe(
        `taken ${ZONE} app.gracechurch.example app-files.gracechurch.example`,
      );
      expect((await read("home/answers")).trim().split("\n").sort()).toEqual([
        "BACKUP_SHARE=later",
        `CLOUDFLARE_ACCOUNT_ID=${ACCOUNT}`,
        `CLOUDFLARE_API_TOKEN_FILE=${work}/home/cloudflare.key`,
        `CLOUDFLARE_ZONE_ID=${ZONE}`,
        "COMPOSITION=development",
        "CONFIRM_MIGRATIONS=yes",
        "HOSTNAME=app.gracechurch.example",
        "INSTANCE=main",
        "OWNER_EMAIL=later",
        "PASSWORD_BREACH_CHECK=off",
        "PRIVATE=no",
        "PROXY=tunnel",
        "PUBLIC_HOSTNAMES=app.gracechurch.example app-files.gracechurch.example",
        "STORAGE_HOSTNAME=app-files.gracechurch.example",
        "TUNNEL=managed",
      ]);
      expect(await shown()).toEqual({
        address: "https://app.gracechurch.example",
        anywhere: true,
        reach: "cloudflare",
        stage: "backups",
      });
      // Another choice forgets the key.
      expect(await ask(CHURCH)).toEqual({ ok: true });
      expect(await kept()).toEqual(["answers", "state"]);
    });

    it("asks for another name when one is used, and only knows the addresses the key opened", async () => {
      expect(await ask(APP)).toEqual({ ok: false, problem: "stage" });
      await says(OPENS);
      await ask({ ask: "cloudflare", key: KEY });
      expect(await ask({ ...APP, zone: "gracechurchXexample.org" })).toMatchObject({ ok: false });
      expect(await ask({ ...APP, zone: "elsewhere.example" })).toEqual({
        ok: false,
        problem: "stage",
      });
      await says("taken app-files.gracechurch.example\n", "cloudflare-taken");
      expect(await ask(APP)).toEqual({ ok: false, problem: "name" });
      await says("problem cloudflare\n", "cloudflare-taken");
      expect(await ask(APP)).toEqual({ ok: false, problem: "cloudflare" });
      expect(await read("home/state")).toBe("stage=start\n");
    });

    it("forgets the key once it can be opened, and takes another when it stopped there", async () => {
      await says(OPENS);
      await ask({ ask: "cloudflare", key: KEY });
      await ask(APP);
      await ask({ ask: "no-backups" });
      const owner = (email: string) =>
        `mkdir -p "${work}/etc"; echo owner-email=${email} >"${work}/etc/first-use"`;
      await installer(owner("later"), "exit 3");
      await run("command_work");
      // It is needed again, to open the web address once there is an account.
      expect((await shown()).stage).toBe("account");
      expect(await read("home/cloudflare.key")).toBe(`${KEY}\n`);

      await ask({ ask: "account", email: "pat@example.org", password: PASSWORD });
      await installer(
        owner("pat@example.org"),
        'echo "==> [24/24] publish: opening the path"',
        'echo "ekklesia-install: stopped at Cloudflare." >&2',
        "exit 1",
      );
      await run("command_work");
      // The account is there, so what is left needs no password.
      expect(await shown()).toMatchObject({
        job: "install",
        problem: "cloudflare",
        stage: "stopped",
      });

      const another = `${KEY}-another`;
      await says(`zone other-church.example ${"f".repeat(32)} ${ACCOUNT}\n`);
      expect(await ask({ ask: "cloudflare", key: another })).toEqual({
        ok: false,
        problem: "permission",
      });
      expect(await read("home/cloudflare.key")).toBe(`${KEY}\n`);
      await says(OPENS);
      expect(await ask({ ask: "cloudflare", key: another })).toEqual({ ok: true });
      expect(await read("home/cloudflare.key")).toBe(`${another}\n`);
      expect(await read("run/job")).toBe("install\n");

      await installer("exit 0");
      await run("command_work");
      expect((await shown()).stage).toBe("ready");
      expect(await kept()).toEqual(["answers", "logs", "state"]);
      expect(await read("home/answers")).not.toContain("CLOUDFLARE_API_TOKEN_FILE");
    });
  });

  describe("to be opened from anywhere through the church's router", () => {
    const PORTS = { ...ROUTER, ask: "ports" };
    beforeEach(development);
    const event = (name: string, msg: string, rest = {}) =>
      JSON.stringify({
        level: "info",
        ts: 1797300000.5,
        logger: "tls.obtain",
        msg,
        identifier: name,
        ...rest,
      });
    const failed = (name: string, error: string) =>
      event(name, "could not get certificate from issuer", {
        error: `HTTP 400 urn:ietf:params:acme:error:${error} - no`,
      });
    const got = (name: string) => event(name, "certificate obtained successfully");
    const FILES = "files.app.gracechurch.example";
    const log = (...lines: string[]) =>
      writeFile(path.join(work, "caddy-log"), `${lines.join("\n")}\n`);

    it("says what to add, and what is there", async () => {
      await writeFile(
        path.join(work, "public-names"),
        [
          "public 203.0.113.7",
          "zone gracechurch.example",
          "name app.gracechurch.example ready",
          `name ${FILES} elsewhere 198.51.100.9`,
          "",
        ].join("\n"),
      );
      expect(await ask(ROUTER)).toEqual({
        names: {
          names: [
            { name: "app.gracechurch.example", state: "ready" },
            { at: "198.51.100.9", name: FILES, state: "elsewhere" },
          ],
          public: "203.0.113.7",
          server: "192.168.1.20",
          zone: "gracechurch.example",
        },
        ok: true,
      });
      expect(await read("names-asked")).toBe(
        `1.1.1.1,8.8.8.8 A:myip.opendns.com@208.67.222.222,TXT:o-o.myaddr.l.google.com@216.239.32.10 app.gracechurch.example ${FILES}\n`,
      );
      await writeFile(path.join(work, "public-names"), `name ${ROUTER.address} unknown\n`);
      expect(await ask(ROUTER)).toEqual({
        names: { names: [{ name: ROUTER.address, state: "unknown" }], server: "192.168.1.20" },
        ok: true,
      });
    });

    it("tries both ports from outside, with a certificate that is thrown away", async () => {
      await log(got(ROUTER.address), got(FILES));
      expect(await ask(PORTS)).toEqual({ ok: true, ports: { "443": "ready", "80": "ready" } });
      const trial = await read("trial");
      expect(trial).toContain("--publish 192.168.1.20:80:80 --publish 192.168.1.20:443:443");
      const { apps } = JSON.parse(await read("caddy.json"));
      const policies = apps.tls.automation.policies.map(
        ({
          issuers,
          subjects,
        }: {
          issuers: { ca: string; challenges: unknown }[];
          subjects: string[];
        }) => ({
          ca: issuers[0]?.ca,
          challenges: issuers[0]?.challenges,
          subjects,
        }),
      );
      const ca = "https://acme-staging-v02.api.letsencrypt.org/directory";
      expect(policies).toEqual([
        { ca, challenges: { "tls-alpn": { disabled: true } }, subjects: [ROUTER.address] },
        { ca, challenges: { http: { disabled: true } }, subjects: [FILES] },
      ]);
      expect(await read("trials")).toBe(`starts ${FILES}\nends ${FILES}\n`);
      expect(await readdir(path.join(work, "run"))).not.toContain("trial.now");
      await log(failed(ROUTER.address, "connection"), failed(FILES, "unauthorized"));
      expect(await ask(PORTS)).toEqual({ ok: true, ports: { "443": "waiting", "80": "waiting" } });
      await log(got(ROUTER.address), failed(FILES, "rateLimited"));
      expect(await ask(PORTS)).toEqual({ ok: true, ports: { "443": "unknown", "80": "ready" } });
      await writeFile(path.join(work, "ports-used"), "");
      expect(await ask(PORTS)).toEqual({ ok: false, problem: "address" });
    });

    describe("while an earlier try of the ports is still under way", () => {
      const NEXT = { address: "app.grace.example", ask: "ports" };
      const NEXT_FILES = "files.app.grace.example";
      const until = (file: string, text: string) =>
        vi.waitFor(async () => expect(await read(file)).toContain(text), { timeout: 5_000 });
      const over = { ok: false, problem: "stage" };

      /** A try that is still downloading. What it answers comes once `arrives` was called. */
      async function delayed() {
        await writeFile(path.join(work, "no-image"), "");
        const answer = ask(PORTS);
        await until("downloads", "x");
        await rm(path.join(work, "no-image"));
        return { answer, arrives: () => writeFile(path.join(work, "downloaded"), "") };
      }

      it("tries another address, which the late one neither ends nor answers for", async () => {
        const first = await delayed();
        await log();
        const second = ask(NEXT);
        await until("trials", `starts ${NEXT_FILES}`);
        await first.arrives();
        expect(await first.answer).toEqual(over);
        // Still there, and still the one whose log is read.
        expect(await read("trials")).toBe(`starts ${NEXT_FILES}\n`);
        await log(got(NEXT.address), got(NEXT_FILES));
        expect(await second).toEqual({ ok: true, ports: { "443": "ready", "80": "ready" } });
        expect(await read("trials")).toBe(`starts ${NEXT_FILES}\nends ${NEXT_FILES}\n`);
      });

      it("ends one that is waiting for its certificates when another address is tried", async () => {
        await log();
        const first = ask(PORTS);
        await until("trials", `starts ${FILES}`);
        const second = ask(NEXT);
        await until("trials", `starts ${NEXT_FILES}`);
        expect(await first).toEqual(over);
        await log(got(NEXT.address), got(NEXT_FILES));
        expect(await second).toEqual({ ok: true, ports: { "443": "ready", "80": "ready" } });
        expect(await read("trials")).toBe(
          `starts ${FILES}\nends ${FILES}\nstarts ${NEXT_FILES}\nends ${NEXT_FILES}\n`,
        );
      });

      it("takes another way in at once, and the installation starts with the ports free", async () => {
        const first = await delayed();
        expect(await ask(CHURCH)).toEqual({ ok: true });
        await first.arrives();
        expect(await first.answer).toEqual(over);
        expect(await read("trials")).toBe("");

        // Back once more, and on from there without a word to the try.
        await log();
        const second = ask(PORTS);
        await until("trials", `starts ${FILES}`);
        expect(await ask({ ask: "no-backups" })).toEqual({ ok: true });
        expect(await read("trials")).toBe(`starts ${FILES}\nends ${FILES}\n`);
        expect(await second).toEqual(over);
        expect(await did()).toContain(START);
        expect(await shown()).toMatchObject({ reach: "church", stage: "working" });
      });

      it("starts nothing once the installation has started", async () => {
        const first = await delayed();
        expect(await ask(TRIAL)).toEqual({ ok: true });
        await first.arrives();
        expect(await first.answer).toEqual(over);
        expect(await read("trials")).toBe("");
      });

      it.each(["downloading", "waiting"])("closes setup while it is %s", async (at) => {
        await log();
        const first = at === "downloading" ? await delayed() : undefined;
        const answer = first?.answer ?? ask(PORTS);
        await (first ?? until("trials", `starts ${FILES}`));
        expect((await run("command_close")).code).toBe(0);
        expect(await readdir(work)).not.toContain("run");
        await first?.arrives();
        expect(await answer).toEqual(over);
        // It brings nothing back.
        expect(await readdir(work)).not.toContain("run");
        expect(await read("trials")).toBe(first ? "" : `starts ${FILES}\nends ${FILES}\n`);
      });

      it("leaves alone what is there when setup was opened again", async () => {
        const first = await delayed();
        expect((await run("command_close")).code).toBe(0);
        await mkdir(path.join(work, "run", "door"), { recursive: true });
        await log();
        const second = ask(NEXT);
        await until("trials", `starts ${NEXT_FILES}`);
        await first.arrives();
        expect(await first.answer).toEqual(over);
        await log(got(NEXT.address), got(NEXT_FILES));
        expect(await second).toEqual({ ok: true, ports: { "443": "ready", "80": "ready" } });
        expect(await read("trials")).toBe(`starts ${NEXT_FILES}\nends ${NEXT_FILES}\n`);
      });
    });

    it("makes the address and one for its files, with certificates of its own", async () => {
      expect(await ask({ address: ROUTER.address, ask: "reach", reach: "router" })).toEqual({
        ok: true,
      });
      expect((await read("home/answers")).trim().split("\n").sort()).toEqual([
        "BACKUP_SHARE=later",
        "CERTIFICATES=http-01",
        "COMPOSITION=development",
        "CONFIRM_MIGRATIONS=yes",
        "HOSTNAME=app.gracechurch.example",
        "INSTANCE=main",
        "LISTEN_ADDRESS=192.168.1.20",
        "OWNER_EMAIL=later",
        "PASSWORD_BREACH_CHECK=off",
        "PRIVATE=no",
        "PROXY=caddy",
        `PUBLIC_HOSTNAMES=app.gracechurch.example ${FILES}`,
        `STORAGE_HOSTNAME=${FILES}`,
      ]);
      expect(await shown()).toMatchObject({ reach: "router", stage: "backups" });
    });
  });

  describe("for what the church already has", () => {
    const says = (file: string, ...lines: string[]) =>
      writeFile(path.join(work, file), lines.map((line) => `${line}\n`).join(""));
    const answers = async () => (await read("home/answers")).trim().split("\n").sort();
    const TOKEN = `eyJhIjoiVEVTVC1PTkxZIiwidCI6${"a1B2".repeat(12)}`;
    const APP = "app.gracechurch.example";
    const FILES = "app-files.gracechurch.example";
    const SERVER = { address: APP, ask: "reach", open: "church", reach: "server" };
    const LISTENS = 'LISTEN 0 4096 *:443 *:* users:(("caddy",pid=812,fd=7))';
    const SOCKET = "/var/lib/ekklesia/.routing/main";
    const found = (page: string, files: string) => [
      { name: APP, state: page },
      { name: FILES, state: files },
    ];
    const SAME = [
      "BACKUP_SHARE=later",
      "COMPOSITION=development",
      "CONFIRM_MIGRATIONS=yes",
      "INSTANCE=main",
      "OWNER_EMAIL=later",
      "PASSWORD_BREACH_CHECK=off",
    ];
    beforeEach(async () => {
      await development();
      await says("public-names", "zone gracechurch.example", `name ${APP} missing`);
    });

    it("takes names on its own network once both lead to this server, there or over its VPN", async () => {
      const lan = { address: "app.grace.lan", ask: "network" };
      const reach = { ...lan, ask: "reach", reach: "network" };
      const both = ["app.grace.lan", "files.app.grace.lan"];
      await says("church-dns", "app.grace.lan 192.168.1.9");
      expect(await ask(lan)).toEqual({
        names: {
          names: [
            { at: "192.168.1.9", name: both[0], state: "elsewhere" },
            { name: both[1], state: "missing" },
          ],
          server: "192.168.1.20",
        },
        ok: true,
      });
      // Each at an address of this server's own, and not the same.
      await says("church-dns", `${both[0]} 192.168.1.20`, `${both[1]} 100.90.1.2`);
      expect(await ask(reach)).toEqual({ ok: false, problem: "name" });
      await says("church-dns", ...both.map((name) => `${name} 100.90.1.2`));
      expect(await ask(lan)).toMatchObject({
        names: { names: both.map((name) => ({ name, state: "ready" })) },
      });
      // A second address beside it, another server's or this one's: a device takes either.
      for (const [beside, at] of [
        ["192.168.1.9", "192.168.1.9"],
        ["2001:db8::9", "2001:db8::9"],
        ["192.168.1.20", "100.90.1.2"],
      ] as const) {
        for (const order of [
          ["100.90.1.2", beside],
          [beside, "100.90.1.2"],
        ]) {
          const two = order.map((address) => `${both[0]} ${address}`);
          await says("church-dns", ...two, `${both[1]} 100.90.1.2`);
          const names = [
            { at, name: both[0], state: "elsewhere" },
            { name: both[1], state: "ready" },
          ];
          expect(await ask(lan)).toMatchObject({ names: { names } });
          expect(await ask(reach)).toEqual({ ok: false, problem: "name" });
        }
      }
      await says("church-dns", `${both[0]} 2001:db8::9`, `${both[1]} 100.90.1.2`);
      expect(await ask(lan)).toMatchObject({
        names: { names: [{ at: "2001:db8::9", state: "elsewhere" }, { state: "ready" }] },
      });
      await says("church-dns", ...both.map((name) => `${name} 100.90.1.2`));
      expect(await kept()).toEqual(["state"]);
      expect(await ask(reach)).toEqual({ ok: true });
      expect(await answers()).toEqual(
        [
          ...SAME,
          "CERTIFICATES=private-ca",
          "HOSTNAME=app.grace.lan",
          "LISTEN_ADDRESS=100.90.1.2",
          "PRIVATE=yes",
          "PROXY=caddy",
          "STORAGE_HOSTNAME=files.app.grace.lan",
        ].sort(),
      );
      expect(await shown()).toMatchObject({ address: "https://app.grace.lan", reach: "network" });
    });

    it("gives its web server a way in of its own, for its network or for everybody", async () => {
      await says("listens", LISTENS);
      await says("web-users", "root", "caddy");
      expect(await ask(SERVER)).toEqual({ ok: true });
      const its = [
        ...SAME,
        `HOSTNAME=${APP}`,
        "PROXY=other",
        "PROXY_GROUP=ekklesia-web",
        `STORAGE_HOSTNAME=${FILES}`,
      ];
      expect(await answers()).toEqual([...its, "PRIVATE=yes"].sort());
      expect(await read("groups")).toBe("ekklesia-web:x:996:\n");
      expect(await ask({ ...SERVER, open: "anywhere" })).toEqual({ ok: true });
      expect(await answers()).toEqual(
        [...its, "PRIVATE=no", `PUBLIC_HOSTNAMES=${APP} ${FILES}`].sort(),
      );
      expect(await read("groups")).toBe("ekklesia-web:x:996:\n");
      expect(await shown()).toMatchObject({ address: `https://${APP}`, stage: "backups" });
    });

    it("names the files beside the address, and before a domain that has no more", async () => {
      await says("listens", LISTENS);
      await says("web-users", "caddy");
      await ask({ ...SERVER, address: "gracechurch.example" });
      expect(await answers()).toContain("STORAGE_HOSTNAME=files.gracechurch.example");
      // One that the internet knows nothing of: what its domain is can't be told.
      await says("public-names", "name grace.lan missing");
      await ask({ ...SERVER, address: "grace.lan" });
      expect(await answers()).toContain("STORAGE_HOSTNAME=files.grace.lan");
    });

    it("takes only a web server it can write for, and one that keeps to the network", async () => {
      expect(await ask(SERVER)).toEqual({ ok: false, problem: "web" });
      await says("listens", LISTENS.replace("caddy", "haproxy"));
      await says("web-users", "haproxy");
      expect(await ask(SERVER)).toEqual({ ok: false, problem: "web" });
      expect(await ask({ ...SERVER, open: "anywhere" })).toEqual({ ok: false, problem: "web" });
      expect(await read("groups")).toBe("");
      await says("web-container", "proxy traefik:v3");
      expect(await ask(SERVER)).toEqual({ ok: false, problem: "web" });
      await says("web-container", "proxy caddy:2");
      await says("web-public", "");
      expect(await ask(SERVER)).toEqual({ ok: false, problem: "public" });
      expect(await kept()).toEqual(["state"]);
      expect(await ask({ ...SERVER, open: "anywhere" })).toEqual({ ok: true });
    });

    it("says what to add to the web server, and when both names lead here", async () => {
      await says("listens", LISTENS);
      await says("web-users", "root", "caddy");
      await ask(SERVER);
      expect(await ask({ ask: "own" })).toEqual({ ok: false, problem: "stage" });
      await state("stage=ready", "reach=server", `address=https://${APP}`);
      const caddyfile = [
        `${APP}, ${FILES} {`,
        `  reverse_proxy unix/${SOCKET}/routing.sock {`,
        "    header_up Host {http.request.host}",
        "    transport http {",
        "      tls",
        `      tls_trust_pool file ${SOCKET}/ca.crt`,
        "      tls_server_name {http.request.host}",
        "    }",
        "  }",
        "}",
      ];
      const add = [
        { lines: ["sudo usermod -aG ekklesia-web caddy"], what: "allow" },
        { lines: caddyfile, what: "caddyfile" },
        { lines: ["sudo systemctl restart caddy"], what: "restart" },
      ];
      expect(await ask({ ask: "own" })).toEqual({
        ok: true,
        own: { add, names: found("missing", "missing") },
      });

      // Ubuntu 24.04's own Caddy is older, and says it in its own way.
      await says("caddy-version", "2.6.2");
      const older = caddyfile.with(5, `      tls_trusted_ca_certs ${SOCKET}/ca.crt`);
      expect(await ask({ ask: "own" })).toMatchObject({ own: { add: [{}, { lines: older }, {}] } });

      // The same in Docker, whose container is given the way in.
      await says("web-container", "web-1 caddy:2.10");
      await says("web-service", "web");
      const compose = ["services:", "  web:", "    volumes:", `      - ${SOCKET}:${SOCKET}:ro`];
      expect(await ask({ ask: "own" })).toMatchObject({
        own: {
          add: [
            { lines: compose, what: "compose" },
            { lines: caddyfile, what: "caddyfile" },
          ],
        },
      });
      await says("web-folder", "/srv/the web");
      await says("web-user", "1000:1000");
      const again = ["cd '/srv/the web'", "sudo docker compose up --detach --force-recreate web"];
      expect(await ask({ ask: "own" })).toMatchObject({
        own: {
          add: [
            { lines: [...compose, '    group_add: ["996"]'] },
            {},
            { lines: again, what: "restart" },
          ],
        },
      });
      await says("web-service", "");
      expect(await ask({ ask: "own" })).toMatchObject({
        own: {
          add: [
            { lines: [`--volume ${SOCKET}:${SOCKET}:ro --group-add 996`], what: "container" },
            {},
          ],
        },
      });
    });

    it("takes both names for ready only when this very server answers there, with certificates that are good", async () => {
      await says("listens", LISTENS);
      await says("web-users", "root", "caddy");
      await ask({ ...SERVER, open: "anywhere" });
      await state("stage=ready", "reach=server", `address=https://${APP}`);
      const names = async (): Promise<unknown> => {
        const answer = (await ask({ ask: "own" })) as { own: { names: { state: string }[] } };
        return answer.own.names.map((one) => one.state);
      };
      const here = (await run("routing_server")).out;
      expect(here).toMatch(/^[0-9a-f]{32}\n$/);
      const from = `Ekklesia-Server: ${here.trim()}\r`;
      // In public DNS both lead to whatever stands before the church's web server.
      await says(
        "public-names",
        ...[APP, FILES].flatMap((name) => [
          `name ${name} elsewhere 198.51.100.9`,
          `leads ${name} 198.51.100.9,[2001:4860::9]`,
        ]),
      );
      const files = ["HTTP/2 204\r", `Access-Control-Allow-Origin: https://${APP}\r`];

      // The page is one thing, and the church's files another.
      await says("page-says", "HTTP/2 200 \r", from);
      expect(await names()).toEqual(["ready", "missing"]);
      await says("files-say", ...files, from);
      expect(await names()).toEqual(["ready", "ready"]);
      for (const address of ["198.51.100.9", "[2001:4860::9]"]) {
        expect(await read("curl")).toContain(` --resolve ${FILES}:443:${address} `);
      }

      // Another server of the same name, such as the one before it: it has the same names, data and keys.
      await writeFile(path.join(work, "host"), "the-old-server");
      const there = `Ekklesia-Server: ${(await run("routing_server")).out.trim()}\r`;
      await rm(path.join(work, "host"));
      expect(there).not.toBe(from);
      await says("files-say", ...files, there);
      expect(await names()).toEqual(["ready", "elsewhere"]);
      await says("files-say", ...files, from);
      await says("page-says", "HTTP/2 200 \r", there);
      expect(await names()).toEqual(["elsewhere", "ready"]);
      // One of a release that doesn't say it, and the web server's own page.
      await says("page-says", "HTTP/2 200 \r");
      expect(await names()).toEqual(["elsewhere", "ready"]);
      // This one, whose API is away, or whose files another address may send.
      await says("page-says", "HTTP/2 502 \r", from);
      expect(await names()).toEqual(["missing", "ready"]);
      await says("page-says", "HTTP/2 200 \r", from);
      await says("files-say", ...files.slice(0, 1), `${files[1]?.trim()}.other\r`, from);
      expect(await names()).toEqual(["ready", "missing"]);
      await says("files-say", ...files, from);

      // Its certificate is expired, for another name, or of an authority that nobody knows.
      await says("bad-certificate", `https://${APP}/api/v1/health/live`);
      expect(await names()).toEqual(["certificate", "ready"]);
      await says("bad-certificate", `https://${FILES}/`);
      expect(await names()).toEqual(["ready", "certificate"]);
      await says("files-say", ...files, there);
      expect(await names()).toEqual(["ready", "elsewhere"]);
      await says("files-say", ...files, from);
      // On the church's network only its own devices can say. It isn't called good.
      await says("public-names", "zone gracechurch.example");
      await ask(CHURCH);
      await state("stage=start");
      await ask(SERVER);
      await state("stage=ready", "reach=server", `address=https://${APP}`);
      expect(await names()).toEqual(["ready", "unknown"]);
      // Without a stable identity, no answer is known to be this server's.
      await writeFile(path.join(work, "host"), "unstable");
      expect(await names()).toEqual(["elsewhere", "elsewhere"]);
    });

    it("goes by what the internet finds, and not by a shorter way of the church's own network", async () => {
      await says("listens", LISTENS);
      await says("web-users", "root", "caddy");
      await ask({ ...SERVER, open: "anywhere" });
      await state("stage=ready", "reach=server", `address=https://${APP}`);
      const names = async (): Promise<unknown> => {
        const answer = (await ask({ ask: "own" })) as { own: { names: { state: string }[] } };
        return answer.own.names.map((one) => one.state);
      };
      const here = `Ekklesia-Server: ${(await run("routing_server")).out.trim()}\r`;
      // From inside everything is right: this server's own DNS leads here, and the certificates are good.
      await says("page-says", "HTTP/2 200 \r", here);
      await says(
        "files-say",
        "HTTP/2 204\r",
        `Access-Control-Allow-Origin: https://${APP}\r`,
        here,
      );
      const internet = (...lines: string[]) => says("public-names", ...lines);
      await internet(`name ${APP} missing`, `name ${FILES} missing`);
      expect(await names()).toEqual(["missing", "missing"]);
      // An address of the church's own network is none that a visitor gets to.
      await internet(`name ${APP} elsewhere 192.168.1.20`, `name ${FILES} missing`);
      expect(await names()).toEqual(["elsewhere", "missing"]);
      expect(await read("curl")).not.toContain("--dump-header");
      // Of several addresses, a visitor can come to any. Each has to have it.
      const both = [APP, FILES].flatMap((name) => [
        `name ${name} elsewhere 198.51.100.9`,
        `leads ${name} 198.51.100.9,[2001:4860::9]`,
      ]);
      await internet(...both);
      expect(await names()).toEqual(["ready", "ready"]);
      for (const address of ["198.51.100.9", "[2001:4860::9]"]) {
        await says(`at-${address}`, "HTTP/2 200 \r", "Server: somebody-else\r");
        expect(await names()).toEqual(["elsewhere", "elsewhere"]);
        // Nothing at one, such as an IPv6 address on a network that has no IPv6, isn't known to be right.
        await says(`at-${address}`, "");
        expect(await names()).toEqual(["unseen", "unseen"]);
        await rm(path.join(work, `at-${address}`));
      }
      // Nor are the ones that public DNS didn't say.
      await internet(...both, `doubt ${FILES}`);
      expect(await names()).toEqual(["ready", "unseen"]);
      // They lead to this network, and whether its router lets anybody in can't be told from inside.
      await internet(
        ...[APP, FILES].flatMap((name) => [`name ${name} ready`, `leads ${name} 203.0.113.7`]),
      );
      await says("no-way-around", "");
      expect(await names()).toEqual(["unseen", "unseen"]);
      // Nobody on the internet answered.
      await internet(`name ${APP} unknown`, `name ${FILES} unknown`);
      expect(await names()).toEqual(["unseen", "unseen"]);
      // What is wrong inside is wrong everywhere.
      await rm(path.join(work, "files-say"));
      expect(await names()).toEqual(["unseen", "missing"]);
    });

    it("writes for nginx too, and for one it brings back says what another has to do", async () => {
      await says("listens", LISTENS.replace("caddy", "nginx"));
      await says("web-users", "root", "www-data");
      await ask(SERVER);
      await state("stage=ready", "reach=server");
      const side = JSON.stringify(await ask({ ask: "own" }));
      expect(side).toContain("sudo usermod -aG ekklesia-web www-data");
      expect(side).toContain(`server unix:${SOCKET}/routing.sock;`);
      expect(side).toContain("proxy_set_header X-Forwarded-For $remote_addr;");
      await says("listens", LISTENS.replace("caddy", "haproxy"));
      expect(await ask({ ask: "own" })).toMatchObject({
        own: {
          add: [
            { what: "allow" },
            { lines: [`${SOCKET}/routing.sock`], what: "socket" },
            { lines: [`${SOCKET}/ca.crt`], what: "ca" },
          ],
        },
      });
    });

    it("connects its own tunnel with its token, which is gone once the installer has it", async () => {
      const tunnel = { address: APP, ask: "reach", reach: "tunnel", token: TOKEN };
      expect(await ask(tunnel)).toEqual({ ok: true });
      expect(await answers()).toEqual(
        [
          ...SAME,
          `HOSTNAME=${APP}`,
          "PRIVATE=no",
          "PROXY=tunnel",
          `PUBLIC_HOSTNAMES=${APP} ${FILES}`,
          `STORAGE_HOSTNAME=${FILES}`,
          "TUNNEL=existing",
          `TUNNEL_TOKEN_FILE=${work}/home/tunnel.token`,
        ].sort(),
      );
      expect(await read("home/tunnel.token")).toBe(`${TOKEN}\n`);
      expect((await stat(path.join(work, "home/tunnel.token"))).mode & 0o777).toBe(0o600);
      expect((await everything()).split(TOKEN).length - 1).toBe(1);
      // Another choice forgets it.
      await ask(CHURCH);
      expect(await kept()).toEqual(["answers", "state"]);
      await ask(tunnel);
      await writeFile(path.join(work, "run/job"), "install\n");
      await run("command_work");
      expect(await everything()).not.toContain(TOKEN);
      expect(await read("home/answers")).not.toContain("TUNNEL_TOKEN_FILE");
    });

    it("says what to add to the tunnel, and takes another token for it", async () => {
      await ask({ address: APP, ask: "reach", reach: "tunnel", token: TOKEN });
      await state("stage=ready", "reach=tunnel");
      const add = [
        { lines: [APP], what: "name" },
        { lines: [FILES], what: "name" },
        { lines: ["https://tunnel-gate:8443"], what: "service" },
        { lines: ["/etc/ekklesia/ca.crt"], what: "ca" },
      ];
      const own = { ask: "own" };
      expect(await ask(own)).toEqual({
        ok: true,
        own: { add, connected: false, names: found("missing", "missing") },
      });
      await says("connector", "ok 4 connections");
      expect(await ask(own)).toMatchObject({ own: { connected: true } });
      expect(await ask({ ask: "token", token: `${TOKEN}x` })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ job: "tunnel", stage: "working" });
      await installer("echo 'ekklesia-install: the tunnel did not open.' >&2", "exit 1");
      await run("command_work");
      expect(await read("installer-arguments")).toBe(
        `tunnel-provision --answers ${work}/home/answers --confirm main\n`,
      );
      expect(await shown()).toMatchObject({ job: "tunnel", stage: "stopped" });
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
      await installer("exit 0");
      await writeFile(path.join(work, "network"), "certificates=\n");
      await run("command_work");
      expect(await everything()).not.toContain(TOKEN);
    });
  });

  it("for an address that opens from anywhere is refused in a release, whichever way it is asked", async () => {
    const all = [
      { ask: "cloudflare", key: KEY },
      { ask: "reach", name: "app", reach: "cloudflare", zone: "gracechurch.example" },
      ...[ROUTER, { ...ROUTER, ask: "ports" }, { ...ROUTER, ask: "reach", reach: "router" }],
      { ...ROUTER, ask: "reach", open: "anywhere", reach: "server" },
      { ...ROUTER, ask: "reach", reach: "tunnel", token: `eyJ${"a1B2".repeat(12)}` },
    ];
    await writeFile(path.join(work, "cloudflare"), `zone gracechurch.example ${ZONE} ${ACCOUNT}\n`);
    for (const stage of ["start", "backups"]) {
      await state(`stage=${stage}`);
      for (const request of all) {
        expect(await ask(request), request.ask).toEqual({ ok: false, problem: "request" });
      }
    }
    expect(await did()).toEqual([]);
    expect(await kept()).toEqual(["state"]);
    expect(await everything()).not.toContain(KEY);
    // The page is told what it may offer, and nothing about it in a release.
    await ask(CHURCH);
    expect(await shown()).not.toHaveProperty("anywhere");
    await development();
    await ask(CHURCH);
    expect(await shown()).toMatchObject({ anywhere: true, reach: "church" });
  });

  it("is refused when it is not the time for it, and changes nothing", async () => {
    await development();
    const account = { ask: "account", email: "pat@example.org", password: PASSWORD };
    const all = [
      ...[TRIAL, CHURCH, { ask: "storage" }, PLACE, { ask: "no-backups" }, account, { ask: "kit" }],
      ...[{ ask: "kept", last: "AAAA" }, { ask: "code", code: KIT }, { ask: "again" }],
      ...[{ ask: "certificate" }, { ask: "leave" }],
      ...[{ ask: "cloudflare", key: KEY }, ROUTER, { ...ROUTER, ask: "ports" }],
    ];
    for (const [stage, taken] of [
      ["start", ["reach", "cloudflare", "router", "ports", "storage"]],
      ["backups", ["reach", "cloudflare", "router", "ports", "storage", "backups", "no-backups"]],
      ["working", []],
      ["stopped", ["again"]],
      ["account", ["account"]],
      ["kit", ["kit", "kept"]],
      ["code", ["code"]],
      ["ready", ["certificate", "leave"]],
    ] as const) {
      await state(`stage=${stage}`);
      for (const request of all) {
        if ((taken as readonly string[]).includes(request.ask)) {
          continue;
        }
        expect(await ask(request), `${stage} ${request.ask}`).toEqual({
          ok: false,
          problem: "stage",
        });
      }
    }
    expect(await did()).toEqual([]);
    expect(await kept()).toEqual(["state"]);
  });

  it("waits for work that is still under way", async () => {
    await state("stage=stopped", "job=install");
    await writeFile(path.join(work, "work-unit"), "deactivating\n");
    expect(await ask({ ask: "again" })).toEqual({ ok: false, problem: "busy" });
    expect(await did()).toEqual([]);
  });

  it("that is not one is refused, and nothing it says is run or repeated", async () => {
    for (const line of [
      "",
      "{",
      "null",
      '{"ask":"run","command":"touch /tmp/x"}',
      '{"ask":"open"}',
      '{"ask":"reach","reach":"trial","INSTANCE":"other"}',
      '{"ask":"reach","reach":"$(id)"}',
      '{"ask":"reach","reach":"church"}',
      '{"ask":"reach","reach":"church","name":"$(id)"}',
      '{"ask":"reach","reach":"church","name":"church.local"}',
      `{"ask":"account","email":"pat@example.org","password":"a\\nOWNER_EMAIL=other@example.org"}`,
    ]) {
      const { out } = await run("command_request", `${line}\n`);
      expect(out, line).toBe('{"ok":false,"problem":"request"}\n');
    }
    expect((await run("command_request")).out).toBe("");
    expect(await did()).toEqual([]);
  });

  it("for storage lists what the network has, and nothing that isn't a list", async () => {
    await state("stage=backups");
    await writeFile(path.join(work, "storage"), '[{"address":"192.168.1.40","name":"nas"}]\n');
    expect(await ask({ ask: "storage" })).toEqual({
      ok: true,
      storage: [{ address: "192.168.1.40", name: "nas" }],
    });
    await writeFile(path.join(work, "storage"), "192.168.1.20 is no address of this host.\n");
    expect(await ask({ ask: "storage" })).toEqual({ ok: false, problem: "server" });
  });

  it("for backups tries the place as the installer uses it, and starts with it", async () => {
    await ask(CHURCH);
    expect(await ask({ ...PLACE, username: "CHURCH\\keeper" })).toEqual({ ok: true });
    expect(await read("mounted")).toBe(
      `-t cifs -o credentials=${work}/run/share.credentials,vers=3,seal,uid=0,gid=0,forceuid,forcegid,file_mode=0600,dir_mode=0700,nosuid,nodev,noexec -- //192.168.1.40/backups ${work}/run/share\n`,
    );
    const login = `username=keeper\npassword=${PASSWORD}\ndomain=CHURCH\n`;
    expect(await read("login")).toBe(login);
    const answers = await read("home/answers");
    expect(answers).toMatch(/^BACKUP_SHARE=\/\/192\.168\.1\.40\/backups$/mu);
    expect(answers).toMatch(/^BACKUP_COMPUTER=[a-z][a-z0-9-]*-[a-z2-7]{4}$/mu);
    expect(answers).toContain(`BACKUP_SHARE_CREDENTIALS=${work}/home/share.credentials\n`);
    expect(await read("home/share.credentials")).toBe(login);
    expect((await stat(path.join(work, "home", "share.credentials"))).mode & 0o777).toBe(0o600);
    // Nothing of the try is left, on the storage or here, and the password is nowhere else.
    expect(await read("left")).toBe("");
    expect(await read("mountinfo")).toBe("");
    await rm(path.join(work, "login"));
    expect((await everything()).split(PASSWORD)).toHaveLength(2);
    expect(await shown()).toMatchObject({ job: "install", place: "Büro NAS", stage: "working" });
    expect(await read("home/places")).toBe("//192.168.1.40/backups=Büro NAS\n");
    expect(await did()).toContain(START);
  });

  it("keeps nothing of a place that doesn't work, and says why in a word", async () => {
    await ask(CHURCH);
    const answers = await read("home/answers");
    const says = (text: string) => writeFile(path.join(work, "mount-says"), text);
    const refused = async (problem: string, more = {}) => {
      expect(await ask(PLACE), problem).toEqual({ ok: false, problem, ...more });
      expect(await kept()).toEqual(["answers", "state"]);
      expect(await readdir(path.join(work, "run"))).not.toContain("share.credentials");
      expect(await read("home/answers")).toBe(answers);
    };
    for (const [code, problem] of [
      [13, "login"],
      [127, "login"],
      [2, "folder"],
      [95, "encryption"],
      [112, "encryption"],
      [113, "unreachable"],
      [5, "server"],
    ] as const) {
      await says(`mount error(${code}): Something\nRefer to the mount.cifs(8) manual page\n`);
      await refused(problem);
    }
    await says("mount: unknown filesystem type 'cifs'.\n");
    await refused("server");
    await rm(path.join(work, "mount-says"));
    await writeFile(path.join(work, "transport"), "x");
    await refused("encryption");
    await rm(path.join(work, "transport"));
    await writeFile(path.join(work, "free"), "307200");
    await refused("space", { free: "300 MB", needed: "1 GB" });
    // A place that doesn't say how much room it has isn't refused for it.
    await writeFile(path.join(work, "free"), "-");
    expect(await ask({ ...PLACE, folder: "backups/ekklesia" })).toEqual({ ok: true });
    await state("stage=backups");
    await writeFile(path.join(work, "no-answer"), "");
    expect(await ask(PLACE)).toEqual({ ok: false, problem: "unreachable" });
    expect((await did()).filter((line) => line === START)).toHaveLength(1);
  });

  it("refuses a place where this login can't write", async () => {
    await ask(CHURCH);
    const command = "backup_share_write_check() { return 1; }; command_request";
    const { out } = await run(command, `${JSON.stringify(PLACE)}\n`);
    expect(JSON.parse(out)).toEqual({ ok: false, problem: "readonly" });
    expect(await read("mountinfo")).toBe("");
  });

  it("says that a place has no space when it has none left for this login", async () => {
    await ask(CHURCH);
    const command = "backup_share_write_check() { echo full; }; command_request";
    const { out } = await run(command, `${JSON.stringify(PLACE)}\n`);
    expect(JSON.parse(out)).toEqual({ free: "0 MB", needed: "1 GB", ok: false, problem: "space" });
    expect(await read("mountinfo")).toBe("");
  });

  it("finds storage by the name people know, where only the church's network does", async () => {
    await ask(CHURCH);
    await writeFile(path.join(work, "names"), "church-nas.local 192.168.1.40\n");
    expect(await ask({ ...PLACE, server: "church-nas" })).toEqual({ ok: true });
    expect(await read("home/answers")).toContain("\nBACKUP_SHARE=//192.168.1.40/backups\n");
    await state("stage=backups");
    // A name that a DNS server has stays a name.
    expect(await ask({ ...PLACE, server: "nas.example.org" })).toEqual({ ok: true });
    expect(await read("home/answers")).toContain("\nBACKUP_SHARE=//nas.example.org/backups\n");
    await state("stage=backups");
    await writeFile(path.join(work, "names"), "");
    expect(await ask({ ...PLACE, server: "church-nsa" })).toEqual({
      ok: false,
      problem: "unreachable",
    });
  });

  it("takes a name of the network's only with one address, whatever answers first", async () => {
    await ask(CHURCH);
    const named = async (...addresses: string[]) => {
      const answers = addresses.map((address) => `church-nas.local ${address}\n`).join("");
      await writeFile(path.join(work, "names"), answers);
      await state("stage=backups");
      return ask({ ...PLACE, server: "church-nas" });
    };
    // Two devices, or one with two addresses: nothing is tried, and no login leaves this server.
    for (const both of [
      ["192.168.1.40", "192.168.1.41"],
      ["192.168.1.41", "192.168.1.40"],
      ["fe80::40", "192.168.1.41", "192.168.1.40"],
    ]) {
      expect(await named(...both)).toEqual({ ok: false, problem: "several" });
    }
    expect(await named("fe80::40")).toEqual({ ok: false, problem: "unreachable" });
    expect(await read("knocked")).toBe("");
    expect(await read("mounted")).toBe("");
    expect(await read("home/share.credentials")).toBe("");
    // Its IPv6 address may come first, and the same answer twice.
    expect(await named("fe80::40", "192.168.1.40", "192.168.1.40")).toEqual({ ok: true });
    expect(await read("home/answers")).toContain("\nBACKUP_SHARE=//192.168.1.40/backups\n");
  });

  it("without backups starts too, also after a place was chosen", async () => {
    await ask(CHURCH);
    await ask(PLACE);
    await state("stage=stopped", "job=install", "problem=place", "place=nas");
    expect(await ask({ ask: "no-backups" })).toEqual({ ok: true });
    const answers = await read("home/answers");
    expect(answers.match(/^BACKUP.*$/gmu)).toEqual(["BACKUP_SHARE=later"]);
    expect(await kept()).toEqual(["answers", "state"]);
    expect(await shown()).toEqual({ job: "install", stage: "working" });
  });

  it("for the first account keeps the password in memory alone", async () => {
    await ask(TRIAL);
    await state("stage=account");
    expect(await ask({ ask: "account", email: "pat@example", password: PASSWORD })).toEqual({
      ok: false,
      problem: "email",
    });
    expect(await ask({ ask: "account", email: "later", password: PASSWORD })).toEqual({
      ok: false,
      problem: "email",
    });
    expect(await ask({ ask: "account", email: "Pat@Example.org", password: PASSWORD })).toEqual({
      ok: true,
    });
    expect((await read("home/answers")).match(/^OWNER_EMAIL=.*$/gmu)).toEqual([
      "OWNER_EMAIL=pat@example.org",
    ]);
    expect(await read("run/password")).toBe(PASSWORD);
    expect((await stat(path.join(work, "run", "password"))).mode & 0o777).toBe(0o600);
    expect((await everything()).split(PASSWORD)).toHaveLength(2);
    expect(await read("run/job")).toBe("account\n");
  });

  describe("for the recovery kit", () => {
    const kitOf = async (): Promise<Record<string, string>> => {
      const { kit, ok } = (await ask({ ask: "kit" })) as { kit: { pdf: string }; ok: boolean };
      expect(ok).toBe(true);
      const words = JSON.parse(Buffer.from(kit.pdf, "base64").toString()) as string[];
      return Object.fromEntries(
        words.flatMap((word, at) => (at % 2 === 0 ? [[word, words[at + 1] ?? ""]] : [])),
      );
    };
    beforeEach(async () => {
      await mkdir(path.join(work, "etc", "backup"), { recursive: true });
      const backup = (file: string, text: string) =>
        writeFile(path.join(work, "etc", "backup", file), text);
      await backup("destination", "share=//192.168.1.40/backups\n");
      await backup("repositories", "computer=grace-ab2c\n");
      await backup("share.credentials", `username=keeper\npassword=${PASSWORD}\ndomain=CHURCH\n`);
      await writeFile(path.join(work, "etc", "first-use"), "owner-email=pat@example.org\n");
      await state("stage=kit", "address=https://grace.local", "reach=church", "place=nas");
    });

    it("makes one, once, and brings its page with all it needs", async () => {
      const kit = await kitOf();
      expect(kit).toEqual({
        address: "https://grace.local",
        code: expect.stringMatching(/^[A-Z2-7]{32}$/u),
        computer: "grace-ab2c",
        domain: "CHURCH",
        made: new Date().toISOString().slice(0, 10),
        number: "1",
        password: PASSWORD,
        share: "//192.168.1.40/backups",
        username: "keeper",
      });
      expect(await kitOf()).toEqual(kit);
      expect((await stat(path.join(work, "run", "kit"))).mode & 0o777).toBe(0o600);
      expect((await everything()).split(kit.code ?? "")).toHaveLength(2);
      expect(await did()).toEqual([]);
    });

    it("gives it to the installer once its last group came back from a copy", async () => {
      expect(await ask({ ask: "kept", last: "AAAA" })).toEqual({ ok: false, problem: "kit" });
      const { code = "", made } = await kitOf();
      const other = code.endsWith("AAAA") ? "BBBB" : "AAAA";
      expect(await ask({ ask: "kept", last: other })).toEqual({ ok: false, problem: "kit" });
      expect(await did()).toEqual([]);
      expect(await ask({ ask: "kept", last: code.slice(-4) })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ job: "kit", stage: "working" });

      await installer(
        `cat "$5" >"${work}/given"`,
        `echo kit=1 >"${work}/etc/backup/recovery"`,
        "exit 0",
      );
      await run("command_work");
      expect(await read("installer-arguments")).toBe(
        `install --answers ${work}/home/answers --kit ${work}/run/kit\n`,
      );
      expect(await read("given")).toBe(`code=${code}\nmade=${made}\n`);
      await rm(path.join(work, "given"));
      expect(await shown()).toMatchObject({ stage: "ready" });
      expect(await everything()).not.toContain(code);
    });

    it("goes on after the server forgot it, with the code from the copy", async () => {
      const { code = "" } = await kitOf();
      await ask({ ask: "kept", last: code.slice(-4) });
      await installer("exit 1");
      await run("command_work");
      expect(await shown()).toMatchObject({ job: "kit", stage: "stopped" });
      // Tried again, it is still there.
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ job: "kit", stage: "working" });

      await state("stage=stopped", "job=kit", "problem=interrupted");
      await rm(path.join(work, "run", "kit"));
      const check = (await run(`recovery_check ${code}`)).out.trim();
      await writeFile(
        path.join(work, "etc", "backup", "recovery.pending"),
        `made=2026-12-24\nkit=1\nkit-check=${check}\n`,
      );
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ stage: "code" });
      expect(await ask({ ask: "code", code: KIT })).toEqual({ ok: false, problem: "kit" });
      expect(await ask({ ask: "code", code })).toEqual({ ok: true });
      expect(await read("run/kit")).toBe(`code=${code}\nmade=2026-12-24\n`);
      expect(await read("run/job")).toBe("kit\n");
    });

    it("makes another when the first was never confirmed", async () => {
      const { code } = await kitOf();
      await state("stage=stopped", "job=kit", "problem=interrupted");
      await rm(path.join(work, "run", "kit"));
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ stage: "kit" });
      expect((await kitOf()).code).not.toBe(code);
    });
  });

  it("for the certificate brings the public one, whole, and only where there is one", async () => {
    const PEM = await new Promise<string>((resolve) =>
      execFile(
        "openssl",
        [
          ..."req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=site -days 1".split(
            " ",
          ),
          "-keyout",
          path.join(work, "ca.key"),
        ],
        (_error, out) => resolve(out),
      ),
    );
    expect(PEM).toMatch(/^-----BEGIN CERTIFICATE-----/u);
    await writeFile(path.join(work, "ca.crt"), PEM);
    await state("stage=ready");
    const command = 'site_ca_to_trust() { printf "%s" "$WORK/ca.crt"; }; command_request';
    const certificate = async () => JSON.parse((await run(command, '{"ask":"certificate"}\n')).out);
    expect(await certificate()).toEqual({ ok: false, problem: "stage" });
    await writeFile(path.join(work, "network"), "certificates=private-ca\n");
    expect(await certificate()).toEqual({ certificate: PEM, ok: true });
    await writeFile(path.join(work, "ca.crt"), "damaged");
    expect(await certificate()).toEqual({ ok: false, problem: "server" });
  });

  it("to leave closes setup after its answer", async () => {
    await state("stage=ready");
    expect(await ask({ ask: "leave" })).toEqual({ ok: true });
    expect(await did()).toEqual([
      `systemd-run --quiet --collect --on-active=2 --timer-property=AccuracySec=100ms ${checkout}/deploy/ekklesia-setup close`,
    ]);
  });
});

describe("the work", () => {
  const start = async (job: string, ...lines: string[]) => {
    await ask(TRIAL);
    await writeFile(path.join(work, "run", "job"), `${job}\n`);
    await installer(...lines);
    const result = await run("command_work");
    expect(result.code, result.err).toBe(0);
    return shown();
  };

  it("follows the installer's steps, and asks for the account when only that is missing", async () => {
    const seen = `cp "${work}/run/door/state.json" "${work}/seen-$n"`;
    const after = await start(
      "install",
      `echo "==> [2/24] image: the release image"`,
      `sleep 0.3; n=1; ${seen}`,
      `echo "    ==> [3/24] modules: not a step, said by something else"`,
      `echo "==> [8/24] data-services: done, and verified again" >&2`,
      `sleep 0.3; n=2; ${seen}`,
      `mkdir -p "${work}/etc"; echo owner-email=later >"${work}/etc/first-use"`,
      "exit 3",
    );
    expect(JSON.parse(await read("seen-1")).step).toBe("image");
    expect(JSON.parse(await read("seen-2")).step).toBe("data-services");
    expect(after).toEqual({ address: "https://192.168.1.20", reach: "trial", stage: "account" });
    expect(await read("installer-arguments")).toBe(`install --answers ${work}/home/answers\n`);
  });

  it("says that this server's disk is full, now or when it stopped", async () => {
    const stops = ['echo "==> [8/24] data-services: x"', "exit 1"];
    expect(await start("install", ...stops)).toMatchObject({ problem: "database" });
    await writeFile(path.join(work, "free"), "900000\n");
    expect(await start("install", ...stops)).toMatchObject({ problem: "disk", stage: "stopped" });
    await rm(path.join(work, "free"));
    // A build leaves room again once it has failed.
    const full = 'echo "ERROR: write /layer: no space left on device" >&2';
    const after = await start("install", 'echo "==> [2/24] image: x"', full, "exit 1");
    expect(after).toMatchObject({ problem: "disk", step: "image" });
    // The installer wants more of it than nothing before it begins.
    const wants = "less than 1 GiB is free for";
    expect(await readFile(path.join(checkout, "deploy/ekklesia-install"), "utf8")).toContain(wants);
    const refused = `echo "ekklesia-install: ${wants} /etc/ekklesia." >&2`;
    expect(await start("install", refused, "exit 1")).toMatchObject({ problem: "disk" });
  });

  it("never has half of what it wrote down, whatever the disk has room for", async () => {
    await state("stage=working", "job=install", "step=image", "address=https://grace.local");
    const before = await read("home/state");
    // The step is noted where a failure stops nothing by itself.
    const half = 'cat() { (($# > 0)) || { head -c 9; return 1; }; command cat "$@"; }';
    await run(`${half}\nsetup_facts_set step modules || true`);
    expect(await read("home/state")).toBe(before);
    // What is kept free for it makes way.
    await run("setup_facts_set step modules");
    expect(await read("home/spare")).toHaveLength(65536);
    await run("head() { return 1; }; setup_facts_set step tls");
    expect(await readdir(path.join(work, "home"))).not.toContain("spare");
    expect(await read("home/state")).toContain("step=tls\n");
  });

  it("hands the account's password on, on standard input, and forgets it", async () => {
    await writeFile(path.join(work, "run", "password"), PASSWORD);
    const after = await start(
      "account",
      `mkdir -p "${work}/etc"; echo owner-email=pat@example.org >"${work}/etc/first-use"`,
      "exit 0",
    );
    expect(await read("installer-input")).toBe(PASSWORD);
    expect(await readdir(path.join(work, "run"))).not.toContain("password");
    expect(after.stage).toBe("ready");
  });

  it("asks for the kit once the account is made, and forgets the login it no longer needs", async () => {
    await mkdir(path.join(work, "etc", "backup"), { recursive: true });
    await writeFile(path.join(work, "home", "share.credentials"), "username=x\n");
    const owner = (email: string) => `echo owner-email=${email} >"${work}/etc/first-use"`;
    const place = `echo share=//nas.example.org/backups >"${work}/etc/backup/destination"`;
    expect((await start("install", owner("later"), place, "exit 3")).stage).toBe("account");
    expect(await kept()).not.toContain("share.credentials");
    await writeFile(path.join(work, "run", "password"), PASSWORD);
    await run("setup_facts_set stage account");
    expect(await ask({ ask: "account", email: "pat@example.org", password: PASSWORD })).toEqual({
      ok: true,
    });
    await installer(owner("pat@example.org"), "exit 3");
    await run("command_work");
    expect((await shown()).stage).toBe("kit");
  });

  it("waits for its turn: the server's own tasks work on the installation too", async () => {
    await writeFile(path.join(work, "lock"), "");
    await writeFile(path.join(work, "run", "password"), PASSWORD);
    await state("stage=working", "job=account");
    await writeFile(path.join(work, "run", "job"), "account\n");
    // A task has the lock when the work starts, and another one is first once more after that.
    await installer(
      `cat "${work}/installer-input" >>"${work}/given"`,
      `[[ -e "${work}/task-done" ]] || echo "too early" >>"${work}/given"`,
      `[[ -e "${work}/tried" ]] || { touch "${work}/tried"; echo "ekklesia-install: another run of the installer holds instance main's lock." >&2; exit 1; }`,
      `echo owner-email=pat@example.org >"${work}/etc/first-use"`,
      "exit 0",
    );
    await run(
      `(exec {held}>>"$lock_file"; flock "$held"; touch "$WORK/held"; until grep -s waits "$setup_run/door/state.json" >"$WORK/said"; do sleep 0.05; done; touch "$WORK/task-done") &
       until [[ -e "$WORK/held" ]]; do sleep 0.05; done
       command_work; wait`,
    );
    // What a person sees meanwhile, and no more once it goes on.
    expect(JSON.parse(await read("said"))).toMatchObject({ stage: "working", waits: "yes" });
    expect(await shown()).not.toHaveProperty("waits");
    expect(await read("given")).toBe(PASSWORD.repeat(2));
    expect(await shown()).toMatchObject({ stage: "ready" });
  });

  it("asks for the account again when its password was refused", async () => {
    await writeFile(path.join(work, "run", "password"), PASSWORD);
    const refused = [
      `mkdir -p "${work}/etc"; echo owner-email=later >"${work}/etc/first-use"`,
      `echo "==> [22/24] owner: the initial owner"`,
      `echo "This password is commonly used. Choose another."`,
      `echo "ekklesia-install: the initial owner was not created (see above)." >&2`,
      "exit 1",
    ];
    expect(await start("account", ...refused)).toMatchObject({
      problem: "password",
      stage: "account",
    });
    expect(await readdir(path.join(work, "run"))).not.toContain("password");
  });

  it.each([
    ["", "checks"],
    ["image", "download"],
    ["migrations", "database"],
    ["services", "health"],
    ["ingress", "address"],
    ["backup-destination", "place"],
    ["backup-repositories", "backups"],
    ["compose", "server"],
  ])("that stops at %s says so in a word the page knows (%s)", async (step, problem) => {
    const after = await start(
      "install",
      step === "" ? ":" : `echo "==> [2/24] ${step}: something"`,
      `echo "ekklesia-install: an earlier note"`,
      `echo 'ekklesia-install: //nas.church.example/backups at 192.168.1.40 said "no".' >&2`,
      "exit 1",
    );
    expect(after).toMatchObject({
      details: 'the backup place at this address said "no".',
      job: "install",
      problem,
      stage: "stopped",
    });
    // What the page is told is all of it: the rest is in root's own log.
    expect(await read("run/door/state.json")).not.toContain("nas.church");
  });

  it.each([
    [
      // What an install says of a name that is in use (resolve_announce).
      "another device on your network already answers for a name: hope.local at 192.168.1.44, hope-files.local at fd00:1:2::44. Choose another. Nothing was changed.",
      "another device on your network already answers for a name: this name at this address, this name at this address. Choose another. Nothing was changed.",
    ],
    [
      "https://www.hope.example.org/api at fe80::1c2d%eth0 is not files.hope.example.org.",
      "https://this name/api at this address is not this name.",
    ],
    [
      "the keys repository at /hall-7k2q-keys/ekklesia on //nas/backups holds nothing.",
      "the keys repository at /this name-keys/ekklesia on the backup place holds nothing.",
    ],
    [
      "server hall, in charge of this installation since 2026-12-24T08:31:40Z, is still running.",
      "the other server, in charge of this installation since 2026-12-24T08:31:40Z, is still running.",
    ],
    [
      "server hall-2 took charge of this installation just now. This server stays isolated.",
      "the other server took charge of this installation just now. This server stays isolated.",
    ],
    ["Printer.LAN and my-nas.home.arpa: no answer.", "this name and this name: no answer."],
    [
      // What a helper needs stays.
      "https://registry-1.docker.io/v2/ gave no answer at 12:30:45, for 0.2.14 by answers.env.",
      "https://registry-1.docker.io/v2/ gave no answer at 12:30:45, for 0.2.14 by answers.env.",
    ],
  ])("leaves the network's and the church's names out of the details: %s", async (said, details) => {
    const after = await start(
      "install",
      `printf '%s\\n' HOSTNAME=hope.example.org STORAGE_HOSTNAME=files.hope.example.org BACKUP_COMPUTER=hall-7k2q >"${work}/home/answers"`,
      `echo 'ekklesia-install: ${said}' >&2`,
      "exit 1",
    );
    expect(after.details).toBe(details);
    expect(await read("home/state")).toContain(`details=${details}\n`);
    for (const file of ["home/state", "run/door/state.json"]) {
      expect(await read(file)).not.toMatch(/hope|nas|hall|lan\b/iu);
    }
  });

  it("can go on after it was cut off", async () => {
    await ask(TRIAL);
    await run("command_stopped");
    expect(await shown()).toMatchObject({ problem: "interrupted", stage: "stopped" });
    expect(await ask({ ask: "again" })).toEqual({ ok: true });
    expect(await shown()).toEqual({
      address: "https://192.168.1.20",
      job: "install",
      reach: "trial",
      stage: "working",
    });
    // Once it has said how it went, its end changes nothing.
    await state("stage=account");
    await run("command_stopped");
    expect(await read("home/state")).toBe("stage=account\n");
  });

  it("shows only what can be shown", async () => {
    const text = 'a "quoted" \\ word\tand a bell\u0007';
    const result = await run(`setup_facts_set details '${text}'; setup_facts_set nonsense 1`);
    expect(result.code).toBe(1);
    expect((await shown()).details).toBe('a "quoted" \\ wordand a bell');
  });
});

describe("bringing an installation back", () => {
  const { ask: _, ...place } = PLACE;
  const FIND = { ...place, ask: "find", code: KIT };
  const RUN = "20261225T083000Z-4d4d4d4d";
  const OLDER = "20261224T083000Z-3c3c3c3c";
  const REVISION = "0123456789abcdef0123456789abcdef01234567";
  const BACKUP = {
    run: RUN,
    completed: "2026-12-25T08:31:40Z",
    composition: "release",
    version: "0.2.12",
    revision: REVISION,
    installation: "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
    anchors: "whole",
    hostname: "grace.local",
    "storage-hostname": "grace-files.local",
    "network-proxy": "caddy",
    "network-origins": "same",
    "network-private": "yes",
    "network-certificates": "private-ca",
    "network-listen-address": "192.168.1.10",
    "network-announce": "yes",
    "network-proxy-listen": "",
    "network-tunnel": "",
    "network-address-only": "no",
    other: `${OLDER} 2026-12-24T08:31:40Z`,
  };

  /** Backups of a computer on the storage, with a kit's record beside them. */
  async function backups(code = KIT, computer = "grace-ab2c"): Promise<void> {
    for (const name of [computer, `${computer}-keys`]) {
      await mkdir(path.join(work, "backups", name, "ekklesia"), { recursive: true });
      await writeFile(path.join(work, "backups", name, "ekklesia", "config"), "encrypted\n");
    }
    await mkdir(path.join(work, "backups", `${computer}-keys`, "kits"));
    const id = "1".repeat(64);
    const record = { anchors: id, computer, data: id, keys: id, kit: 1, made: "2026-12-05" };
    await writeFile(
      path.join(work, "backups", `${computer}-keys`, "kits", "kit-1"),
      kitRecord(code, { ...record, installation: BACKUP.installation, signingKey: id }),
    );
  }

  type Found = Partial<Record<keyof typeof BACKUP, string>>;
  /** The installer looks, and writes what it found. */
  async function looks(found: Found = {}, ...lines: string[]): Promise<unknown> {
    const facts = Object.entries({ ...BACKUP, ...found }).map(
      ([name, value]) => `${name}=${value}`,
    );
    await writeFile(path.join(work, "facts"), `${facts.join("\n")}\n`);
    await installer(
      ...lines,
      `while (($# > 1)); do [[ "$1" != --facts ]] || cp "${work}/facts" "$2"; shift; done`,
    );
    await run("command_work");
    return await shown();
  }
  /** The same, and the person says that an old server nothing is heard of is switched off. */
  async function finds(found?: Found, ...lines: string[]): Promise<unknown> {
    const { heard, old } = (await looks(found, ...lines)) as { heard?: string; old?: string };
    if (old === "silent") {
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
      expect(await ask({ ask: "switched-off" })).toEqual({ ok: true });
      expect(heard === undefined || Date.parse(heard) < Date.now()).toBe(true);
    }
    return await shown();
  }
  const FOUND = {
    address: "https://grace.local",
    backup: BACKUP.completed,
    old: "switched-off",
    place: "Büro NAS",
    reach: "church",
    stage: "found",
  };

  it("offers the storage on the network, for a kit that was typed from paper", async () => {
    const storage = [{ address: "192.168.1.40", name: "nas" }];
    await writeFile(path.join(work, "storage"), JSON.stringify(storage));
    for (const before of ["start", "found", "replaced", "stopped\njob=find"]) {
      await state(`stage=${before}`);
      expect(await ask({ ask: "storage" }), before).toEqual({ ok: true, storage });
    }
    for (const other of ["working\njob=restore", "stopped\njob=takeover", "home"]) {
      await state(`stage=${other}`);
      expect(await ask({ ask: "storage" }), other).toEqual({ ok: false, problem: "stage" });
    }
  });

  it("tries the place with the kit, and starts to look with what the kit opens there", async () => {
    await backups(kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA"), "another-x2y3");
    await backups();
    // Full storage is no reason to leave the backups that are there alone.
    await writeFile(path.join(work, "free"), "1000");
    expect(await ask(FIND)).toEqual({ ok: true });
    expect(await shown()).toEqual({ job: "find", place: "Büro NAS", stage: "working" });
    expect(await did()).toContain(START);
    expect((await read("home/restore.answers")).trim().split("\n")).toEqual([
      "INSTANCE=main",
      "RESTORE_SHARE=//192.168.1.40/backups",
      `RESTORE_SHARE_CREDENTIALS=${work}/home/share.credentials`,
      "RESTORE_COMPUTER=grace-ab2c",
    ]);
    expect(await read("home/share.credentials")).toBe(`username=keeper\npassword=${PASSWORD}\n`);
    expect(await read("run/kit")).toBe(`code=${KIT}\n`);
    expect((await stat(path.join(work, "run", "kit"))).mode & 0o777).toBe(0o600);
    expect((await everything()).split(KIT)).toHaveLength(2);
  });

  it("looks at a place its backups filled to the brim, and at none where this login can't write", async () => {
    await backups();
    const tried = async (check: string): Promise<unknown> => {
      const command = `backup_share_write_check() { ${check}; }; command_request`;
      return JSON.parse((await run(command, `${JSON.stringify(FIND)}\n`)).out);
    };
    expect(await tried("return 1")).toEqual({ ok: false, problem: "readonly" });
    expect(await tried("echo full")).toEqual({ ok: true });
  });

  it("keeps nothing of a kit or a place that doesn't fit, and says why in a word", async () => {
    expect(await ask(FIND)).toEqual({ ok: false, problem: "empty" });
    await backups(kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA"));
    expect(await ask(FIND)).toEqual({ ok: false, problem: "kit" });
    // A kit's record that was put beside another computer's backups.
    await rm(path.join(work, "backups"), { recursive: true });
    await backups();
    await rename(path.join(work, "backups/grace-ab2c-keys"), path.join(work, "backups/x-keys"));
    expect(await ask(FIND)).toEqual({ ok: false, problem: "kit" });
    await writeFile(path.join(work, "mount-says"), "mount error(13): Permission denied");
    expect(await ask(FIND)).toEqual({ ok: false, problem: "login" });
    expect(await read("home/state")).toBe("stage=start\n");
    expect(await did()).toEqual([]);
    expect(await kept()).toEqual(["state"]);
    expect(await everything()).not.toContain(KIT);
  });

  it("looks with the installer, which changes nothing, and shows what it found", async () => {
    await backups();
    await ask(FIND);
    expect(await finds()).toEqual(FOUND);
    expect(await read("installer-arguments")).toBe(
      `restore --mode takeover --plan --answers ${work}/home/restore.answers --kit ${work}/run/kit --facts ${work}/home/backup.found\n`,
    );
    // Any other of them, by its name alone.
    expect(await ask({ ask: "older" })).toEqual({
      ok: true,
      older: [
        { at: BACKUP.completed, run: RUN },
        { at: "2026-12-24T08:31:40Z", run: OLDER },
      ],
    });
    expect(await ask({ ask: "run", run: "20261223T083000Z-2b2b2b2b" })).toEqual({
      ok: false,
      problem: "request",
    });
    expect(await ask({ ask: "run", run: OLDER })).toEqual({ ok: true });
    await finds({
      completed: "2026-12-24T08:31:40Z",
      other: `${RUN} ${BACKUP.completed}`,
      run: OLDER,
    });
    expect(await read("installer-arguments")).toContain(` --run ${OLDER}\n`);
    expect(await shown()).toEqual({ ...FOUND, backup: "2026-12-24T08:31:40Z" });
  });

  it("knows the installer's reasons, and looks again or elsewhere", async () => {
    await backups();
    await ask(FIND);
    const source = await readFile(path.join(checkout, "deploy/ekklesia-install"), "utf8");
    for (const [sentence, problem] of [
      ["this recovery kit is not one for the backups of computer", "kit"],
      ["the share holds no recovery kit's record", "kit"],
      ["the repositories on the share are not the ones recovery kit", "kit"],
      ["the share holds no data repository for computer", "empty"],
      ["the data repository holds no run of computer", "empty"],
      ["the data repository holds no complete run of computer", "empty"],
      ["the backup share could not be mounted read-only", "place"],
      ["the data repository's snapshots could not be listed", "backup"],
    ]) {
      expect(source).toContain(sentence);
      await installer(
        `echo "ekklesia-install: ${sentence} at //192.168.1.40/backups" >&2`,
        "exit 1",
      );
      await run("command_work");
      expect(await shown(), sentence).toEqual({
        details: `${sentence} at the backup place`,
        job: "find",
        place: "Büro NAS",
        problem,
        stage: "stopped",
      });
    }
    expect(await ask({ ask: "older" })).toEqual({ ok: false, problem: "stage" });
    expect(await ask({ ask: "again" })).toEqual({ ok: true });
    await finds({ anchors: "missing" });
    expect(await shown()).toMatchObject({ problem: "backup", stage: "stopped" });
    // One that can't be brought back is no reason to leave the others.
    expect(await ask({ ask: "older" })).toMatchObject({ older: [{ run: RUN }, { run: OLDER }] });
    // Another place has others.
    expect(await ask(FIND)).toEqual({ ok: true });
    await installer("exit 1");
    await run("command_work");
    expect(await ask({ ask: "older" })).toEqual({ ok: false, problem: "stage" });
  });

  it("gives one that was opened another way an address of this setup's", async () => {
    await backups();
    for (const found of [
      {
        "network-certificates": "",
        "network-proxy": "other",
        "network-proxy-listen": "192.168.1.10:9443",
      },
      { "network-origins": "split" },
      { "network-certificates": "dns-01" },
      { "network-certificates": "", "network-proxy": "existing" },
    ]) {
      await state("stage=start");
      await ask(FIND);
      const { reach, ...unknown } = FOUND;
      expect(await finds(found), JSON.stringify(found)).toEqual(unknown);
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "reach" });
      expect(await ask({ ask: "address", name: "hope", reach })).toEqual({ ok: true });
      expect(await ask({ ask: "same-address" })).toEqual({ ok: true });
      expect(await shown()).toEqual(unknown);
      expect(await ask({ ask: "address", name: "hope", reach })).toEqual({ ok: true });
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    }
  });

  it("leaves the names of the installation that is here out of the details", async () => {
    await mkdir(path.join(work, "etc", "backup"), { recursive: true });
    await writeFile(path.join(work, "etc", "backup", "repositories"), "computer=hall-7k2q\n");
    await writeFile(path.join(work, "network"), "hostnames=files.example.net hope.example.org\n");
    const said = "hope.example.org and files.example.net: the backups of hall-7k2q are not there.";
    expect((await run(`setup_sanitized '${said}'`)).out).toBe(
      "this name and this name: the backups of this name are not there.\n",
    );
  });

  it("leaves the names of what it brings back out of the details", async () => {
    await writeFile(path.join(work, "home", "restore.answers"), "RESTORE_COMPUTER=hall-7k2q\n");
    await writeFile(
      path.join(work, "home", "backup"),
      "hostname=hope.example.org\nstorage-hostname=files.example.net\n",
    );
    const said =
      "the data repository holds no run of computer hall-7k2q for https://hope.example.org or files.example.net.";
    expect((await run(`setup_sanitized '${said}'`)).out).toBe(
      "the data repository holds no run of computer this name for https://this name or this name.\n",
    );
  });

  it("brings back only an installation, from the release that made it", async () => {
    await backups();
    for (const [found, problem] of [
      // A trial's address is its server's, and it has nothing to keep.
      [{ "network-address-only": "yes" }, "reach"],
      // A development build comes back with its own commit alone.
      [{ composition: "development", version: "0.2.0-development" }, "version"],
    ] as const) {
      await ask(FIND);
      expect(await finds(found), JSON.stringify(found)).toMatchObject({
        problem,
        stage: "stopped",
      });
    }
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "stage" });
  });

  it("does nothing while the old server still answers, by its name or at its address", async () => {
    await backups();
    await writeFile(path.join(work, "names"), "grace.local 192.168.1.10\n");
    await ask(FIND);
    expect(await finds()).toEqual({ ...FOUND, old: "running" });
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
    await rm(path.join(work, "names"));
    await writeFile(
      path.join(work, "answers"),
      "grace.local:443:192.168.1.10 https://grace.local/api/v1/health/live\n",
    );
    expect(await ask({ ask: "old" })).toEqual({ ok: true });
    expect(await shown()).toEqual({ ...FOUND, old: "running" });
    await rm(path.join(work, "answers"));
    // It may have made another backup until now.
    expect(await ask({ ask: "old" })).toEqual({ ok: true });
    expect(await shown()).toMatchObject({ job: "find", stage: "working" });
    expect(await finds()).toEqual(FOUND);
    // Its address may be this server's by now.
    await rm(path.join(work, "curl"));
    await writeFile(path.join(work, "home", "address"), "192.168.1.10\n");
    expect(await ask({ ask: "old" })).toEqual({ ok: true });
    expect(await read("curl")).toBe("");
    await writeFile(path.join(work, "no-network"), "");
    expect(await ask({ ask: "old" })).toEqual({ ok: false, problem: "server" });
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "server" });
    expect((await did()).filter((line) => line === START)).toHaveLength(2);
  });

  describe("to the server that another one took over from", () => {
    const SINCE = "2026-12-26T16:10:00Z";
    /** An installation on this server. */
    async function here(name: string, id = BACKUP.installation, fenced = ""): Promise<void> {
      await mkdir(path.join(work, "here/etc", name, "env"), { recursive: true });
      await mkdir(path.join(work, "here/state", name), { recursive: true });
      await writeFile(
        path.join(work, "here/etc", name, ".ekklesia-installation"),
        `instance=${name}\nid=${id}\n`,
      );
      await writeFile(
        path.join(work, "here/etc", name, "env/ekklesia.env"),
        "EKKLESIA_IDENTITY_BASE_URL=https://grace.local\n",
      );
      if (fenced !== "") {
        await writeFile(
          path.join(work, "here/state", name, "fenced"),
          `state=stopped\nmoved=yes\nserver=new\nname=new-server\nsince=${SINCE}\nclaim=${fenced}\n`,
        );
      }
    }
    const name = async (): Promise<string> => {
      const { err, out } = await run('echo "$instance"');
      expect(err).toBe("");
      return out.trim();
    };
    const open = async () => {
      const result = await run(`${FINISHED}\nsetup_opening R3HNV6EC`);
      expect(result.code, result.err).toBe(0);
      return shown();
    };
    const REPLACED = { address: "https://grace.local", since: SINCE, stage: "replaced" };

    beforeEach(async () => {
      await backups();
      await here("main", BACKUP.installation, "3");
      await state("stage=replaced", "address=https://grace.local", `since=${SINCE}`);
    });

    it("comes back beside what stayed here, under a name of its own", async () => {
      expect(await name()).toBe("main");
      expect(await ask(FIND)).toEqual({ ok: true });
      expect(await name()).toBe("main-2");
      expect(await read("home/restore.answers")).toMatch(/^INSTANCE=main-2\n/);
      expect(await finds()).toMatchObject({ ...FOUND, since: SINCE });
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      expect(await read("home/answers")).toMatch(/^INSTANCE=main-2\n/);
      await installer(`printf '%s\\n' "$*" >>"${work}/asked-for"`);
      await run("command_work");
      expect(await read("asked-for")).toMatch(/^restore .* --confirm main-2\ninstall /);

      // Whatever was here before has its name. What comes back is what is here from then on.
      await here("main-2");
      await rm(path.join(work, "home/returning"), { force: true });
      expect(await name()).toBe("main-2");
      await here("main-2", BACKUP.installation, "5");
      expect(await name()).toBe("main-2");
      await state("stage=replaced");
      expect(await ask(FIND)).toEqual({ ok: true });
      expect(await name()).toBe("main-3");
    });

    it("keeps its name until it is done, also when what came back is discarded for another backup", async () => {
      await ask(FIND);
      await finds();
      await ask({ ask: "restore" });
      await here("main-2");
      await writeFile(
        path.join(work, "here/state/main-2/restore"),
        "mode=takeover\nresult=in-progress\n",
      );
      await state("stage=stopped", "job=restore", "problem=restore");
      expect(await open()).toMatchObject({ job: "restore", stage: "stopped" });
      expect(await ask({ ask: "run", run: OLDER })).toEqual({ ok: true });
      await finds();
      await rm(path.join(work, "here/etc/main-2"), { recursive: true });
      await rm(path.join(work, "here/state/main-2"), { recursive: true });
      expect(await name()).toBe("main-2");
      await run(`${FINISHED}\nsetup_worked takeover 0`);
      expect(await kept()).not.toContain("returning");
    });

    it("begins again for whoever comes with a new code, without the kit of the one before", async () => {
      await ask(FIND);
      await finds();
      expect(await open()).toEqual(REPLACED);
      expect(await name()).toBe("main");
      expect(await everything()).not.toContain(KIT);
      expect(await kept()).toEqual(["logs", "state"]);
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "stage" });
    });

    it("takes no other installation's backup", async () => {
      await ask(FIND);
      expect(await finds({ installation: "11111111-2222-3333-4444-555555555555" })).toMatchObject({
        job: "find",
        problem: "kit",
        stage: "stopped",
      });
      expect(await ask({ ask: "older" })).toEqual({ ok: false, problem: "stage" });
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "stage" });
    });

    it("knows a copy that stayed from another installation", async () => {
      const installed = async () => (await run("setup_installed")).out.trim().split("\n").sort();
      expect(await installed()).toEqual(["main"]);
      await here("main-2");
      expect(await installed()).toEqual(["main-2"]);
      await here("other", "11111111-2222-3333-4444-555555555555");
      expect(await installed()).toEqual(["main-2", "other"]);
    });
  });

  it("takes no silence for an old server that is switched off", async () => {
    await backups();
    await ask(FIND);
    const silent = { ...FOUND, old: "silent" };
    expect(await looks()).toEqual(silent);
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
    // It answers after all, whatever the person says.
    await writeFile(path.join(work, "names"), "grace.local 192.168.1.10\n");
    expect(await ask({ ask: "switched-off" })).toEqual({ ok: true });
    expect(await shown()).toEqual({ ...FOUND, old: "running" });
    expect(await ask({ ask: "switched-off" })).toEqual({ ok: false, problem: "stage" });
    await rm(path.join(work, "names"));
    // It ran until now, so its newest backup is looked for again.
    expect(await ask({ ask: "old" })).toEqual({ ok: true });
    expect(await looks()).toEqual(silent);
    expect(await ask({ ask: "switched-off" })).toEqual({ ok: true });
    expect(await shown()).toEqual(FOUND);
    // The person's word holds until something is heard of it.
    expect(await ask({ ask: "old" })).toEqual({ ok: true });
    expect(await shown()).toEqual(FOUND);
    await writeFile(path.join(work, "names"), "grace.local 192.168.1.10\n");
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
    await rm(path.join(work, "names"));
    expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    expect(await shown()).toMatchObject({ job: "find", stage: "working" });
    expect(await looks()).toEqual(silent);
  });

  describe("from a server that would see this one take over", () => {
    const CLAIMS_KEY = "ab".repeat(32);
    /** The old server's claim on the backup place, and its sign of life, so many seconds ago. */
    async function claims(state: string, ago: number, reason = "backups"): Promise<void> {
      await mkdir(path.join(work, "share"), { recursive: true });
      const made = await run(
        [
          'mkdir -p "$state_directory"; claims_root="$WORK/share"',
          `claims_key_value=${CLAIMS_KEY}; install_id=${BACKUP.installation}`,
          `claims_read; claims_make ${state} ${reason}; claims_alive; claims_server >"$WORK/old-server"`,
          'rm -r "$state_directory"',
        ].join("\n"),
      );
      expect(made.code, made.err).toBe(0);
      const alive = path.join(
        work,
        "share/ekklesia-claims",
        BACKUP.installation,
        `${(await read("old-server")).trim()}.alive`,
      );
      const moment = new Date(Date.now() - ago * 1000);
      await utimes(alive, moment, moment);
    }
    const STOPS = { ...FOUND, old: "stops" };
    const seen = { "claims-key": CLAIMS_KEY } as Parameters<typeof finds>[0];

    it("asks to move, or to have it stop, and says so to the installer", async () => {
      await backups();
      await claims("in-charge", 20);
      await ask(FIND);
      expect(await finds(seen)).toEqual(STOPS);
      expect(await read("claims-asked")).toBe(
        `//192.168.1.40/backups ${work}/home/share.credentials\n`,
      );
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
      expect(await ask({ ask: "anyway" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ ...FOUND, old: "agreed" });
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      await restores();
      await run("command_work");
      expect((await read("asked")).trim().split("\n")).toEqual([
        `${ASKED.restore()} --even-if-running`,
        ASKED.install(),
      ]);
    });

    it("looks for the newest backup when that one is in charge again meanwhile", async () => {
      const source = await readFile(path.join(checkout, "deploy/ekklesia-install"), "utf8");
      for (const sentence of [
        `server \${name}, in charge of this installation since \${at}, is still running.`,
        `server \${claim[name]} has been in charge of this installation since \${claim[at]}, after this`,
        `server \${claim[name]}, in charge of this installation, is running again.`,
        `server \${claim[name]-another} took charge of this installation just now.`,
      ]) {
        expect(source).toContain(sentence);
        expect((await run(`setup_overtaken '${sentence}'`)).code, sentence).toBe(0);
      }
      await backups();
      await ask(FIND);
      await finds(seen);
      await ask({ ask: "run", run: OLDER });
      await finds(seen);
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      await installer(
        `mkdir -p "${work}/state"; printf 'mode=takeover\\nresult=verified\\n' >"${work}/state/restore"`,
        'echo "ekklesia-install: server old, in charge of this installation, is running again." >&2',
        "exit 1",
      );
      await run("command_work");
      expect(await shown()).toMatchObject({ job: "restore", problem: "running", stage: "stopped" });
      // The copy here stays until another is looked for, and then the newest one is.
      expect(await ask({ ask: "older" })).toMatchObject({ ok: true });
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
      expect(await read("home/run")).toBe("\n");
      await rm(path.join(work, "state"), { recursive: true });
      await claims("in-charge", 0);
      expect(await finds(seen)).toEqual(STOPS);
    });

    it("says nothing of the kind once this one has begun to be the installation", async () => {
      await backups();
      await ask(FIND);
      await finds(seen);
      await ask({ ask: "restore" });
      await installer(
        `mkdir -p "${work}/state"; printf 'mode=takeover\\nresult=taking-over\\n' >"${work}/state/restore"`,
        'echo "ekklesia-install: server old, in charge of this installation, is running again." >&2',
        '[[ "$1" == restore ]]',
      );
      await run("command_work");
      expect(await shown()).toMatchObject({ job: "takeover", problem: "checks", stage: "stopped" });
    });

    it("asks again when it falls silent before it has said that it stopped", async () => {
      await backups();
      await claims("in-charge", 20);
      await ask(FIND);
      await finds(seen);
      await ask({ ask: "anyway" });
      await ask({ ask: "restore" });
      await restores();
      await run("command_work");
      await writeFile(path.join(work, "asked"), "");
      const silent = { ...FOUND, job: "takeover", old: "silent", stage: "stopped" };
      await writeFile(path.join(work, "home/state"), "stage=working\njob=takeover\n");
      await writeFile(path.join(work, "run/job"), "takeover\n");
      await run(
        `setup_facts_set reach church address https://grace.local backup ${BACKUP.completed} place "Büro NAS" old agreed`,
      );
      await installer(
        `printf '%s\\n' "$*" >>"${work}/asked"; : >"${work}/state/claims-waiting"`,
        '[[ "$*" == *--old-server-off ]] || { echo "ekklesia-install: x gave no word that it has stopped, and may y." >&2; exit 1; }',
      );
      await run("command_work");
      expect(await shown()).toEqual({ ...silent, problem: "running" });
      // Only the person's word brings it further.
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
      await run("command_work");
      expect(await shown()).toEqual({ ...silent, problem: "running" });
      expect(await ask({ ask: "switched-off" })).toEqual({ ok: true });
      await run("command_work");
      expect(await shown()).toMatchObject({ old: "switched-off", stage: "ready" });
      const told = (await read("asked")).trim().split("\n");
      expect(told.map((line) => line.endsWith(" --old-server-off"))).toEqual([false, false, true]);
    });

    it("looks for the newest again once that one has stopped, or was moved from", async () => {
      const LATER = "20261225T093000Z-5e5e5e5e";
      const looking = { job: "find", stage: "working" };
      await backups();
      await claims("in-charge", 400);
      await ask(FIND);
      // Since when nothing was heard of it, by this server's clock.
      const { heard, ...found } = (await finds(seen)) as { heard: string };
      expect(found).toEqual(FOUND);
      expect(Math.abs(Date.now() - 400_000 - Date.parse(heard))).toBeLessThan(60_000);
      expect(await ask({ ask: "anyway" })).toEqual({ ok: false, problem: "stage" });
      await claims("in-charge", 0);
      expect(await ask({ ask: "old" })).toEqual({ ok: true });
      expect(await shown()).toEqual(STOPS);
      // It ran until now, so it may have made another one.
      await claims("in-charge", 400);
      expect(await ask({ ask: "old" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject(looking);
      expect(await finds(seen)).toMatchObject(FOUND);
      // It was turned on again and moved from, and this page still has the one from before that.
      await claims("released", 0, `move ${LATER}`);
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject(looking);
      const newest = { completed: "2026-12-25T09:31:40Z", run: LATER };
      // It said so itself, so nobody is asked.
      const last = { ...FOUND, backup: newest.completed, old: "off" };
      expect(await finds({ ...seen, ...newest })).toEqual(last);
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ ...last, job: "restore", stage: "working" });
    });

    it("looks again for the move's own backup, though another has a later name", async () => {
      const EARLIER = "20261224T220000Z-7a7a7a7a";
      await backups();
      await claims("released", 0, `move ${EARLIER}`);
      await ask(FIND);
      await writeFile(path.join(work, "looks"), "");
      const looks = `echo look >>"${work}/looks"`;
      expect(await finds({ ...seen, run: EARLIER }, looks)).toEqual({ ...FOUND, old: "off" });
      expect(await read("looks")).toBe("look\n");
      // It moved away only after that.
      await claims("released", 0, "move 20261223T220000Z-8b8b8b8b");
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ job: "find", stage: "working" });
    });

    it("looks once more when it was moved from meanwhile, and leaves an older one that was chosen", async () => {
      await backups();
      await claims("released", 0, "move 20261225T093000Z-5e5e5e5e");
      await ask(FIND);
      // Its last backup isn't there any more, which keeps nobody waiting.
      const looks = `echo look >>"${work}/looks"`;
      await writeFile(path.join(work, "looks"), "");
      await finds(seen, looks);
      expect(await shown()).toEqual({ ...FOUND, old: "off" });
      expect(await read("looks")).toBe("look\nlook\n");
      expect(await ask({ ask: "old" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ ...FOUND, old: "off" });
      await ask({ ask: "run", run: OLDER });
      await finds({ ...seen, run: OLDER });
      await claims("released", 0, "move 20261225T103000Z-6f6f6f6f");
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ job: "restore", stage: "working" });
    });

    it("says that there are newer backups once it has left this place for another", async () => {
      await backups();
      await claims("in-charge", 0, "left - //192.168.1.41/backups");
      await ask(FIND);
      expect(await finds(seen)).toEqual({ ...FOUND, newer: "//192.168.1.41/backups" });
      // The page has said so, and nothing here would make that server stop.
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      await restores();
      await run("command_work");
      expect((await read("asked")).split("\n")[0]).toBe(`${ASKED.restore()} --even-if-running`);
      await state("stage=found");
      await claims("in-charge", 0, "left");
      await ask(FIND);
      expect(await finds(seen)).toMatchObject({ newer: "-", old: "switched-off" });
      // While it runs, it is turned off first, as one that can't see the place.
      await writeFile(path.join(work, "names"), "grace.local 192.168.1.10\n");
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
    });

    it("has to be turned off when it can't see the backup place", async () => {
      await backups();
      await claims("in-charge", 400);
      await writeFile(path.join(work, "names"), "grace.local 192.168.1.10\n");
      await ask(FIND);
      expect(await finds(seen)).toEqual({ ...FOUND, old: "running" });
      expect(await ask({ ask: "anyway" })).toEqual({ ok: false, problem: "stage" });
      // Agreed while it could, and it can't any more.
      await claims("in-charge", 0);
      await ask({ ask: "old" });
      expect(await ask({ ask: "anyway" })).toEqual({ ok: true });
      await claims("in-charge", 400);
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
    });
  });

  /** An installer that keeps what it is asked, and records what a restore and an install run do. */
  const restores = (...lines: string[]) =>
    installer(
      `printf '%s\\n' "$*" >>"${work}/asked"`,
      ...lines,
      `mkdir -p "${work}/state" "${work}/etc/backup"`,
      'case "$1" in',
      `restore) echo "==> [3/19] image: x"; echo result=verified >"${work}/state/restore" ;;`,
      `install) echo "==> [14/24] ingress: x"; echo result=taken-over >"${work}/state/restore"`,
      `  echo share=//192.168.1.40/backups >"${work}/etc/backup/destination"; echo kit=1 >"${work}/etc/backup/recovery"`,
      `  echo owner-email=pat@example.org >"${work}/etc/first-use" ;;`,
      "esac",
    );
  const ASKED = {
    install: () => `install --answers ${work}/home/answers --kit ${work}/run/kit`,
    restore: () =>
      `restore --mode takeover --answers ${work}/home/restore.answers --kit ${work}/run/kit --run ${RUN} --confirm main`,
  };

  it("restores it, takes its address, and goes on with its backups and its kit", async () => {
    await backups();
    await ask(FIND);
    await finds();
    expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    expect(await shown()).toEqual({ ...FOUND, job: "restore", stage: "working" });
    // A backup of a pre-release is brought back by it: the church ran it already.
    const common = ["HOSTNAME=grace.local", "INSTANCE=main", "PRERELEASE=yes", "RELEASE=0.2.12"];
    expect((await read("home/restore.answers")).trim().split("\n").sort()).toEqual(
      [
        ...common,
        "COMPOSITION=release",
        "RESTORE_COMPUTER=grace-ab2c",
        "RESTORE_SHARE=//192.168.1.40/backups",
        `RESTORE_SHARE_CREDENTIALS=${work}/home/share.credentials`,
        "STORAGE_HOSTNAME=grace-files.local",
      ].sort(),
    );
    // The first account and the choice about passwords come back with it.
    expect((await read("home/answers")).trim().split("\n").sort()).toEqual(
      [
        ...common,
        "ANNOUNCE=yes",
        "BACKUP_COMPUTER=grace-ab2c",
        "BACKUP_SHARE=//192.168.1.40/backups",
        `BACKUP_SHARE_CREDENTIALS=${work}/home/share.credentials`,
        "CERTIFICATES=private-ca",
        "COMPOSITION=release",
        "CONFIRM_MIGRATIONS=yes",
        "LISTEN_ADDRESS=192.168.1.20",
        "PRIVATE=yes",
        "PROXY=caddy",
        "STORAGE_HOSTNAME=grace-files.local",
      ].sort(),
    );
    await restores();
    await run("command_work");
    expect((await read("asked")).trim().split("\n")).toEqual([ASKED.restore(), ASKED.install()]);
    expect(await shown()).toEqual({ ...FOUND, stage: "ready" });
    expect(await read("home/share.credentials")).toBe("");
    expect(await everything()).not.toContain(KIT);
  });

  it("makes a new tunnel at Cloudflare for this server, with a key for the address it has", async () => {
    const [ZONE, ACCOUNT, KEY] = ["1".repeat(32), "2".repeat(32), "TEST-ONLY-key-0123456789abcdef"];
    const says = (what: string) => writeFile(path.join(work, "cloudflare"), what);
    const names = { hostname: "app.grace.example", "storage-hostname": "app-files.grace.example" };
    const tunnel = {
      "network-certificates": "",
      "network-cloudflare-account": ACCOUNT,
      "network-cloudflare-zone": ZONE,
      "network-listen-address": "",
      "network-proxy": "tunnel",
      "network-tunnel": "managed",
    };
    await backups();
    await ask(FIND);
    const found = { ...FOUND, address: "https://app.grace.example", reach: "cloudflare" };
    expect(await finds({ ...names, ...tunnel })).toEqual(found);
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "key" });
    // Another church's address, or the same one in another account.
    for (const line of [`other.example ${"3".repeat(32)} ${ACCOUNT}`, `grace.example ${ZONE} 4`]) {
      await says(`zone ${line}\n`);
      // It may be for a new address, which the page knows.
      expect(await ask({ ask: "cloudflare", key: KEY })).toEqual({
        ok: true,
        zones: [line.split(" ")[0]],
      });
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "permission" });
    }
    await says(
      `zone other.example ${"3".repeat(32)} ${ACCOUNT}\nzone grace.example ${ZONE} ${ACCOUNT}\n`,
    );
    expect(await ask({ ask: "cloudflare", key: KEY })).toEqual({
      ok: true,
      zones: ["other.example", "grace.example"],
    });
    expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    const answers = await read("home/answers");
    for (const line of [
      `CLOUDFLARE_ACCOUNT_ID=${ACCOUNT}`,
      `CLOUDFLARE_API_TOKEN_FILE=${work}/home/cloudflare.key`,
      `CLOUDFLARE_ZONE_ID=${ZONE}`,
      "PRIVATE=no",
      "PROXY=tunnel",
      "PUBLIC_HOSTNAMES=app.grace.example app-files.grace.example",
      "TUNNEL=managed",
    ]) {
      expect(answers.split("\n")).toContain(line);
    }
    // The install run leaves the tunnel closed until it is this server's.
    await restores(
      `case "$1 $*" in`,
      `tunnel-provision*--confirm*) touch "${work}/provisioned"; exit 0 ;;`,
      `tunnel-provision*) echo "ekklesia-install: This deletes: it needs the tunnel's name ("tunnel name" above) typed: --confirm ekklesia-main-1f, or a terminal." >&2; exit 1 ;;`,
      `install*) [[ -f "${work}/provisioned" ]] || { echo result=taking-over >"${work}/state/restore"; exit 4; } ;;`,
      "esac",
    );
    await run("command_work");
    const provision = `tunnel-provision --answers ${work}/home/answers`;
    expect((await read("asked")).trim().split("\n")).toEqual([
      ASKED.restore(),
      ASKED.install(),
      provision,
      `${provision} --confirm ekklesia-main-1f`,
      `install --answers ${work}/home/answers`,
    ]);
    expect(await shown()).toEqual({ ...found, stage: "ready" });
    expect(await kept()).not.toContain("cloudflare.key");
  });

  describe("to another web address", () => {
    const names = { hostname: "app.grace.example", "storage-hostname": "app-files.grace.example" };
    const router = { "network-certificates": "http-01", "network-private": "no" };
    const was = "https://app.grace.example";
    beforeEach(async () => {
      await backups();
      await ask(FIND);
      expect(await finds({ ...names, ...router })).toMatchObject({ address: was, reach: "router" });
    });
    const answered = async (file: string) => (await read(`home/${file}`)).trim().split("\n");

    it("is chosen as for a new installation, and said to the installer", async () => {
      expect(await ask({ ask: "address", name: "hope", reach: "church" })).toEqual({ ok: true });
      const chosen = { ...FOUND, address: "https://hope.local", was };
      expect(await shown()).toEqual(chosen);
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      expect(await answered("restore.answers")).toEqual(
        expect.arrayContaining(["HOSTNAME=hope.local", "STORAGE_HOSTNAME=hope-files.local"]),
      );
      expect(await answered("restore.answers")).toContain("RESTORE_COMPUTER=grace-ab2c");
      const answers = await answered("answers");
      expect(answers).toEqual(
        expect.arrayContaining([
          "ANNOUNCE=yes",
          "BACKUP_COMPUTER=grace-ab2c",
          "CERTIFICATES=private-ca",
          "HOSTNAME=hope.local",
          "PRIVATE=yes",
          "RELEASE=0.2.12",
        ]),
      );
      expect(answers.filter((line) => line.startsWith("INSTANCE="))).toEqual(["INSTANCE=main"]);
      await restores();
      await run("command_work");
      expect((await read("asked")).trim().split("\n")).toEqual([
        `${ASKED.restore()} --new-address`,
        ASKED.install(),
      ]);
      expect(await shown()).toEqual({ ...chosen, stage: "ready" });
    });

    it("has the old server off at the old one, and is not taken by another device", async () => {
      await writeFile(path.join(work, "names"), "hope.local 192.168.1.30\n");
      expect(await ask({ ask: "address", name: "hope", reach: "church" })).toEqual({
        ok: false,
        problem: "name",
      });
      expect(await shown()).toMatchObject({ address: was });
      await rm(path.join(work, "names"));
      expect(await ask({ ask: "address", name: "grace", reach: "church" })).toEqual({ ok: true });
      await writeFile(
        path.join(work, "answers"),
        "app.grace.example:443:192.168.1.10 https://app.grace.example/api/v1/health/live\n",
      );
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "running" });
      expect(await shown()).toMatchObject({ address: "https://grace.local", old: "running", was });
    });

    it("is not, after all, or no more once another backup is chosen", async () => {
      const kept = { ...FOUND, address: was, reach: "router" };
      expect(await ask({ ask: "address", name: "hope", reach: "church" })).toEqual({ ok: true });
      expect(await ask({ ask: "same-address" })).toEqual({ ok: true });
      expect(await shown()).toEqual(kept);
      expect(await ask({ ask: "address", name: "hope", reach: "church" })).toEqual({ ok: true });
      expect(await ask({ ask: "run", run: OLDER })).toEqual({ ok: true });
      await finds({ ...names, ...router });
      expect(await shown()).toEqual(kept);
      expect(await ask({ ask: "restore" })).toEqual({ ok: true });
      expect(await answered("answers")).toContain("HOSTNAME=app.grace.example");
      await restores();
      await run("command_work");
      expect((await read("asked")).split("\n")[0]).toBe(ASKED.restore());
    });

    it("has no trial, and is for a backup alone", async () => {
      expect(await ask({ ask: "address", reach: "trial" })).toEqual({
        ok: false,
        problem: "request",
      });
      await state("stage=start");
      for (const one of [
        { ask: "address", name: "hope", reach: "church" },
        { ask: "same-address" },
      ]) {
        expect(await ask(one)).toEqual({ ok: false, problem: "stage" });
      }
    });
  });

  it("looks at the router for the address it had, and in a release for no other", async () => {
    await backups();
    await ask(FIND);
    // Its files have the name that somebody chose for them at a terminal.
    const files = "files.grace.example";
    const its = { hostname: "app.grace.example", "storage-hostname": files };
    const router = { "network-announce": "no", "network-certificates": "http-01" };
    expect(await finds({ ...its, ...router })).toMatchObject({ reach: "router", stage: "found" });
    await writeFile(path.join(work, "public-names"), "name app.grace.example missing\n");
    expect(await ask({ address: "app.grace.example", ask: "router" })).toMatchObject({
      names: { names: [{ name: "app.grace.example", state: "missing" }] },
      ok: true,
    });
    expect((await read("names-asked")).trim().split(" ").slice(2)).toEqual([
      "app.grace.example",
      files,
    ]);
    const got = (name: string) =>
      `${JSON.stringify({ identifier: name, level: "info", logger: "tls.obtain", msg: "certificate obtained successfully", ts: 1797300000.5 })}\n`;
    await writeFile(path.join(work, "caddy-log"), got("app.grace.example") + got(files));
    expect(await ask({ address: "app.grace.example", ask: "ports" })).toEqual({
      ok: true,
      ports: { "443": "ready", "80": "ready" },
    });
    expect(await read("trials")).toBe(`starts ${files}\nends ${files}\n`);
    for (const request of [
      { address: "app.other.example", ask: "router" },
      { address: "app.other.example", ask: "ports" },
      { address: files, ask: "router" },
      { address: "app.grace.example", ask: "reach", reach: "router" },
      { address: "app.other.example", ask: "address", reach: "router" },
      { address: "app.other.example", ask: "address", open: "anywhere", reach: "server" },
      { ask: "address", name: "app", reach: "cloudflare", zone: "other.example" },
      { address: "app.other.example", ask: "address", reach: "tunnel" },
    ]) {
      expect(await ask(request)).toEqual({ ok: false, problem: "request" });
    }
    expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    expect(await read("home/answers")).toContain(`\nPUBLIC_HOSTNAMES=app.grace.example ${files}\n`);
  });

  it("comes back to the names, the web server or the tunnel that the church has of its own", async () => {
    await backups();
    const names = { hostname: "app.grace.lan", "storage-hostname": "files.app.grace.lan" };
    const dns = (at: string) =>
      writeFile(path.join(work, "church-dns"), `app.grace.lan ${at}\nfiles.app.grace.lan ${at}\n`);
    const lines = async () => (await read("home/answers")).split("\n");
    await ask(FIND);
    expect(await finds({ ...names, "network-announce": "no" })).toMatchObject({ reach: "network" });
    await dns("192.168.1.10");
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "name" });
    await dns("192.168.1.20");
    expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    expect(await lines()).toEqual(
      expect.arrayContaining(["LISTEN_ADDRESS=192.168.1.20", "CERTIFICATES=private-ca"]),
    );

    const other = { "network-certificates": "", "network-listen-address": "" };
    await state("stage=start");
    await ask(FIND);
    expect(await finds({ ...names, ...other, "network-proxy": "other" })).toMatchObject({
      reach: "server",
    });
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "web" });
    await writeFile(path.join(work, "web-container"), "proxy caddy:2\n");
    expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    expect(await lines()).toEqual(
      expect.arrayContaining(["PRIVATE=yes", "PROXY=other", "PROXY_GROUP=ekklesia-web"]),
    );

    await state("stage=start");
    await ask(FIND);
    const tunnel = {
      "network-private": "no",
      "network-proxy": "tunnel",
      "network-tunnel": "existing",
    };
    const found = await finds({ ...names, ...other, ...tunnel });
    expect(found).toMatchObject({ reach: "tunnel", stage: "found" });
    expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "key" });
    const token = `eyJhIjoiVEVTVC1PTkxZIiwidCI6${"a1B2".repeat(12)}`;
    expect(await ask({ ask: "token", token })).toEqual({ ok: true });
    expect(await shown()).toEqual(found);
    expect(await ask({ ask: "restore" })).toEqual({ ok: true });
    await restores();
    await run("command_work");
    // It came back closed, and the token opens it on this server.
    expect((await read("asked")).trim().split("\n")).toEqual([
      ASKED.restore(),
      ASKED.install(),
      `tunnel-provision --answers ${work}/home/answers --confirm main`,
    ]);
    expect(await shown()).toMatchObject({ reach: "tunnel", stage: "ready" });
    expect(await everything()).not.toContain(token);
  });

  it("gets the release that made the backup, verified, and works with that one's installer", async () => {
    await backups();
    await ask(FIND);
    await finds({ version: "0.2.13" });
    await ask({ ask: "restore" });
    const releases = `setup_releases="${work}/releases"; command_work`;
    await installer("exit 1");
    await run(releases);
    expect(await read("installer-arguments")).toBe(
      `verify-release --release 0.2.13 --answers ${work}/home/verify.answers --into ${work}/releases/0.2.13\n`,
    );
    expect(await read("home/verify.answers")).toBe("PRERELEASE=yes\n");
    expect(await shown()).toMatchObject({ job: "restore", problem: "download", stage: "stopped" });
    await restores();
    await mkdir(path.join(work, "releases/0.2.13/deploy"), { recursive: true });
    await rename(
      path.join(work, "ekklesia-install"),
      path.join(work, "releases/0.2.13/deploy/ekklesia-install"),
    );
    expect(await ask({ ask: "again" })).toEqual({ ok: true });
    await run(releases);
    expect((await read("asked")).trim().split("\n")).toEqual([ASKED.restore(), ASKED.install()]);
    expect(await shown()).toMatchObject({ stage: "ready" });
  });

  it("leaves a backup from before setup in the browser to the terminal, and offers the others", async () => {
    await backups();
    await ask(FIND);
    // That release's own installer would have to bring it back, and knows none of what setup asks.
    for (const version of ["0.2.11", "0.2.9", "0.1.20"]) {
      expect(await finds({ version })).toMatchObject({ problem: "terminal", stage: "stopped" });
      expect(await ask({ ask: "restore" })).toEqual({ ok: false, problem: "stage" });
      expect(await ask({ ask: "older" })).toMatchObject({ older: [{ run: RUN }, { run: OLDER }] });
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
    }
    // An early version of a release that can is one that can.
    for (const version of ["0.2.12", "0.2.13-rc.1", "0.3.0", "0.10.0"]) {
      expect(await finds({ version })).toEqual(FOUND);
      await state("stage=working", "job=find", "place=Büro NAS");
    }
  });

  it("goes on after this server started again, with the kit's code once more, and restores nothing twice", async () => {
    await backups();
    await ask(FIND);
    await finds();
    await ask({ ask: "restore" });
    await restores('[[ "$1" == restore ]] || { echo "==> [2/24] image: x"; exit 1; }');
    await run("command_work");
    expect(await shown()).toMatchObject({ job: "takeover", problem: "download", stage: "stopped" });
    await rm(path.join(work, "run", "kit"));
    expect(await ask({ ask: "again" })).toEqual({ ok: true });
    expect(await shown()).toEqual({ ...FOUND, job: "takeover", stage: "code" });
    const other = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
    expect(await ask({ ask: "code", code: other })).toEqual({ ok: false, problem: "kit" });
    expect(await ask({ ask: "code", code: KIT })).toEqual({ ok: true });
    expect(await shown()).toEqual({ ...FOUND, job: "takeover", stage: "working" });
    await restores();
    await run("command_work");
    expect((await read("asked")).trim().split("\n")).toEqual([
      ASKED.restore(),
      ASKED.install(),
      ASKED.install(),
    ]);
    expect(await shown()).toEqual({ ...FOUND, stage: "ready" });
  });

  it("says what stopped, and takes a restore that was cut off further", async () => {
    await backups();
    await ask(FIND);
    await finds();
    await ask({ ask: "restore" });
    for (const [step, problem] of [
      ["restore-objects", "restore"],
      ["doctor", "restore"],
      ["restore-check", "history"],
      ["image", "download"],
    ]) {
      await installer(`echo "==> [5/19] ${step}: x"`, "exit 1");
      await run("command_work");
      expect(await shown(), step).toMatchObject({ job: "restore", problem, stage: "stopped" });
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
    }
    // What restic 0.20 says of a damaged pack, a missing one, a shortened one and a damaged index, and what
    // the installer says of files that are not whole. A place that went away is none of these.
    const pack = "197d20b6db27dc0ff2555ed4c9818bf2c6e65c6ac4601f89be7b1e01f67c51b7";
    const stop = "ekklesia-install: run 20261224T083000Z-3c3c3c3c's";
    const unread = "dump could not be restored as the owner role; it left the database empty.";
    for (const [said, problem] of [
      [
        `Fatal: cannot dump file: decrypting blob <data/528c4fde> from pack ${pack} failed: ciphertext verification failed`,
        "backup",
      ],
      [
        `    ignoring error for /database.dump: ReadFull(<data/197d20b6db>): open /r/data/19/${pack}: no such file or directory`,
        "backup",
      ],
      ["Fatal: cannot dump file: ReadFull(<data/197d20b6db>): file is too short", "backup"],
      ["LoadRaw(<index/290f95c56d>): invalid data returned", "backup"],
      [`${stop} site CA is not whole (its key is missing).`, "backup"],
      [`${stop} files part restored 7 files, not the 9 its manifest counted.`, "backup"],
      ["Fatal: unable to open config file: stat /r/config: host is down", "restore"],
      ["Load(<data/197d20b6db>, 16, 0) failed: input/output error", "restore"],
    ] as const) {
      const last = said.startsWith(stop) ? "" : `; echo "${stop} ${unread}" >&2`;
      const line = 'echo "==> [12/19] restore-database: x"';
      await installer(line, `echo "${said}" >&2${last}`, "exit 1");
      await run("command_work");
      expect(await shown(), said).toMatchObject({ job: "restore", problem, stage: "stopped" });
      expect(await ask({ ask: "again" })).toEqual({ ok: true });
    }
    // Another backup in its place: what is here of this one goes first.
    await run("command_work");
    await mkdir(path.join(work, "state"), { recursive: true });
    await writeFile(path.join(work, "state/restore"), "mode=takeover\nresult=stopped\n");
    expect(await ask({ ask: "older" })).toMatchObject({ ok: true });
    expect(await ask(CHURCH)).toEqual({ ok: false, problem: "stage" });
    expect(await ask({ ask: "run", run: OLDER })).toEqual({ ok: true });
    const looks = `printf '%s\\n' "$*" >>"${work}/asked"`;
    await installer(looks, 'echo "ekklesia-install: it could not be removed." >&2', "exit 1");
    await run("command_work");
    expect(await shown()).toMatchObject({ job: "find", problem: "server", stage: "stopped" });
    await ask({ ask: "again" });
    await installer(
      looks,
      `[[ "$1" != discard ]] || { rm "${work}/state/restore"; exit 0; }`,
      "exit 1",
    );
    await run("command_work");
    expect((await read("asked")).trim().split("\n")).toEqual([
      "discard --instance main --confirm main",
      "discard --instance main --confirm main",
      expect.stringMatching(new RegExp(`^restore --mode takeover --plan .* --run ${OLDER}$`, "u")),
    ]);
    // One that has begun to be the installation is no copy any more.
    await writeFile(path.join(work, "state/restore"), "mode=takeover\nresult=taking-over\n");
    await writeFile(path.join(work, "home/state"), "stage=stopped\njob=restore\n");
    expect(await ask({ ask: "run", run: OLDER })).toEqual({ ok: false, problem: "stage" });
    // Its backups stay where they are, whatever becomes of the place.
    expect((await run("setup_problem backup-destination takeover")).out).toBe("backups");
    expect((await run("setup_problem backup-destination install")).out).toBe("place");
  });

  it("is forgotten when a new installation is chosen instead", async () => {
    await backups();
    await ask(FIND);
    await finds();
    expect(await ask(CHURCH)).toEqual({ ok: true });
    expect(await shown()).toEqual({
      address: "https://grace.local",
      reach: "church",
      stage: "backups",
    });
    expect(await kept()).toEqual(["answers", "logs", "state"]);
    expect(await everything()).not.toContain(KIT);
  });
});

/** What says that an installation is there and done: every step, its owner, and its backups. */
const FINISHED = `
step_recorded_inputs() { echo done; }; recorded_first_use() { echo pat@example.org; }
`;

describe("a server that has its installation", () => {
  const SINCE = "2026-12-26T16:10:00Z";
  /** The installation: whose sign-in is right, its database, and what is kept of its kit. */
  const HERE = `${FINISHED}
claims_server() { echo old; }
healthy() { [[ ! -f "$WORK/database-off" ]]; }
add_ingress_overlay() { :; }; add_backup_overlay() { :; }
compose() {
  printf 'compose %s\\n' "$*" >>"$WORK/did"
  case "$1" in
  run) cat >"$WORK/typed"; return "$(cat "$WORK/sign-in" 2>/dev/null || echo 0)" ;;
  esac
}
`;
  const OWNER = { ask: "owner", email: "pat@example.org", password: PASSWORD, what: "move" };
  /** An owner said who they are, so many seconds ago, for one thing. */
  const proved = (what: string, ago = 0) =>
    writeFile(
      path.join(work, "run", "proof"),
      `what=${what}\nat=${Math.floor(Date.now() / 1000) - ago}\n`,
    );
  const asks = async (request: unknown) => {
    const { err, out } = await run(`${HERE}\ncommand_request`, `${JSON.stringify(request)}\n`);
    expect(out.split("\n").length, err).toBe(2);
    return JSON.parse(out);
  };
  const works = async (job: string, before = "", ...facts: string[]) => {
    await writeFile(path.join(work, "run", "job"), `${job}\n`);
    await state("stage=working", `job=${job}`, ...facts);
    const result = await run(`${HERE}\n${before}\ncommand_work`);
    expect(result.code, result.err).toBe(0);
    return shown();
  };
  const opened = async (before = "") => {
    const result = await run(`${HERE}\n${before}\nsetup_opening R3HNV6EC`);
    expect(result.code, result.err).toBe(0);
    return shown();
  };
  const fenced = (...lines: string[]) =>
    writeFile(path.join(work, "state", "fenced"), `${lines.join("\n")}\n`);
  beforeEach(async () => {
    await mkdir(path.join(work, "etc", "env"), { recursive: true });
    await mkdir(path.join(work, "etc", "backup"));
    await mkdir(path.join(work, "state"));
    await writeFile(
      path.join(work, "etc", "env", "ekklesia.env"),
      "EKKLESIA_IDENTITY_BASE_URL=https://app.gracechurch.example\n",
    );
  });

  it("starts at what can be done with it, whatever was open before", async () => {
    const server = { address: "https://app.gracechurch.example", stage: "server" };
    for (const before of ["stage=ready\nbackup=2026-12-26T16:10:00Z", "stage=plan\nminutes=20"]) {
      await state(before);
      expect(await opened()).toEqual(server);
    }
    await rm(path.join(work, "home", "state"));
    expect(await opened()).toEqual(server);
    await state("stage=stopped", "job=move", "problem=backups");
    expect(await opened()).toEqual(server);
    // An installation that isn't done, or a restore that hasn't taken over, is setup's own to finish.
    await state("stage=ready");
    expect(await opened("step_recorded_inputs() { :; }")).toMatchObject({ stage: "ready" });
    await state("stage=stopped", "job=takeover");
    expect(await opened()).toMatchObject({ stage: "stopped" });
    // The browser that is there already comes back to where it was.
    await proved("move");
    await state("stage=plan", "minutes=20");
    await run(`${HERE}\nsetup_opening`);
    expect(await shown()).toEqual({ minutes: "20", stage: "plan" });
  });

  it("says that it was moved, or that another server is in charge by now", async () => {
    await state("stage=ready");
    await fenced("state=stopped", "moved=yes", "server=old", `since=${SINCE}`, "claim=2");
    expect(await opened("claims_open() { return 1; }")).toMatchObject({ stage: "moved" });
    const taken = `claims_open() { :; }; claims_read() {
  claim=([number]=3 [state]=in-charge [server]=new [name]=new-server [at]=${SINCE}); }`;
    expect(await opened(taken)).toEqual({
      address: "https://app.gracechurch.example",
      since: SINCE,
      stage: "replaced",
    });
    expect(await read("state/fenced")).toContain("\nserver=new\n");
  });

  it("takes an owner's password for it, asked of the installation, and nobody else's", async () => {
    await state("stage=server", "backups=yes");
    await writeFile(path.join(work, "sign-in"), "3");
    expect(await asks(OWNER)).toEqual({ ok: false, problem: "login" });
    expect(await read("home/state")).toBe("stage=server\nbackups=yes\n");
    await writeFile(path.join(work, "sign-in"), "1");
    expect(await asks(OWNER)).toEqual({ ok: false, problem: "server" });
    await rm(path.join(work, "sign-in"));
    expect(await asks(OWNER)).toEqual({ ok: true });
    expect(await read("typed")).toBe(`pat@example.org\0${PASSWORD}\0`);
    expect(await shown()).toMatchObject({ job: "plan", stage: "working" });
    expect((await did()).filter((line) => line.startsWith("compose"))).toEqual(
      Array(3).fill(
        "compose run --rm --no-deps -T migrate node core/dist/cli/verify-owner-sign-in.js",
      ),
    );
    await rm(path.join(work, "typed"));
    expect(await everything()).not.toContain(PASSWORD);
  });

  it("starts the database alone for that where it is off, and stops it again", async () => {
    await state("stage=moved");
    await writeFile(path.join(work, "database-off"), "");
    expect(await asks({ ...OWNER, what: "cancel" })).toEqual({ ok: true });
    expect((await did()).slice(0, 3)).toEqual([
      "compose up --detach --wait --wait-timeout 240 --no-deps postgres",
      "compose run --rm --no-deps -T migrate node core/dist/cli/verify-owner-sign-in.js",
      "compose stop postgres",
    ]);
    expect(await read("run/job")).toBe("cancel\n");
  });

  it("takes the recovery kit too, by what is kept of it", async () => {
    const kit = { ask: "owner-kit", code: KIT, what: "move" };
    await state("stage=server", "backups=yes");
    // An installation without a kit has nothing it could be.
    expect(await asks(kit)).toEqual({ ok: false, problem: "kit" });
    const check = (await run(`recovery_check ${KIT}`)).out.trim();
    await writeFile(path.join(work, "etc", "backup", "recovery"), "kit=1\nkit-check=AAAAAA\n");
    expect(await asks(kit)).toEqual({ ok: false, problem: "kit" });
    await writeFile(path.join(work, "etc", "backup", "recovery"), `kit=1\nkit-check=${check}\n`);
    expect(await asks(kit)).toEqual({ ok: true });
    expect(await shown()).toMatchObject({ job: "plan", stage: "working" });
  });

  it("lets nobody guess: after five that are wrong, the next waits a quarter of an hour", async () => {
    await state("stage=server", "backups=yes");
    await writeFile(path.join(work, "sign-in"), "3");
    for (let wrong = 0; wrong < 5; wrong += 1) {
      expect(await asks(OWNER)).toEqual({ ok: false, problem: "login" });
    }
    await rm(path.join(work, "sign-in"));
    expect(await asks(OWNER)).toEqual({ ok: false, problem: "tries" });
    expect((await did()).length).toBe(5);
    const earlier = Math.floor(Date.now() / 1000) - 901;
    await writeFile(path.join(work, "run", "tries"), `${earlier}\n`.repeat(5));
    expect(await asks(OWNER)).toEqual({ ok: true });
    expect(await read("run/tries")).toBe("");
  });

  it("does nothing out of its turn", async () => {
    for (const [stage, request] of [
      ["ready", OWNER],
      ["moved", OWNER],
      ["server", { ...OWNER, what: "cancel" }],
      ["server", { ask: "move" }],
      ["moved", { ask: "home" }],
      ["server", { ask: "again" }],
    ] as const) {
      await state(`stage=${stage}`, "backups=yes");
      expect(await asks(request), stage).toEqual({ ok: false, problem: "stage" });
    }
    expect(await did()).toEqual([]);
  });

  it("says how long a move takes, moves when that was seen, and can be left alone instead", async () => {
    await installer(
      `[[ "$*" != *--facts* ]] || printf 'minutes=25\\n' >"${work}/home/plan"`,
      'echo "It can."',
    );
    expect(await works("plan")).toEqual({ minutes: "25", stage: "plan" });
    expect(await read("installer-arguments")).toBe(
      `move --plan --facts ${work}/home/plan --instance main\n`,
    );
    expect(await asks({ ask: "home" })).toEqual({ ok: true });
    expect(await shown()).toEqual({ address: "https://app.gracechurch.example", stage: "server" });

    await proved("move");
    await state("stage=plan", "minutes=25");
    expect(await asks({ ask: "move" })).toEqual({ ok: true });
    await installer(
      "echo '==> [1/3] move-backup: one last backup'",
      `printf 'state=stopped\\nmoved=yes\\nserver=old\\n' >"${work}/state/fenced"`,
    );
    expect(await works("move")).toEqual({
      address: "https://app.gracechurch.example",
      stage: "moved",
    });
    expect(await read("installer-arguments")).toBe("move --instance main --confirm main\n");
  });

  describe("and gets a new recovery kit", () => {
    const MADE = "2026-12-26";
    const RENEWS = ["stage=kit", "job=renew", "installed=yes"];
    const server = {
      address: "https://app.gracechurch.example",
      backups: "yes",
      job: "renew",
      stage: "server",
    };
    const HAS = "backups_set_up() { :; }";
    const OTHER_KIT = kitCode("ZYXWVUTSRQPNMLKJHGFEDCBA");
    const checkOf = async (code: string) => (await run(`recovery_check ${code}`)).out.trim();
    const progress = async (number: number, code: string) =>
      writeFile(
        path.join(work, "etc", "backup", "recovery.new-kit"),
        `made=${MADE}\nkit=${number}\nkit-check=${await checkOf(code)}\n`,
      );
    beforeEach(async () => {
      await writeFile(
        path.join(work, "etc", "backup", "recovery"),
        `kit=1\nkit-check=AAAAAA\ndata-key=${"d".repeat(64)}\n`,
      );
      await writeFile(
        path.join(work, "etc", "backup", "destination"),
        "share=//nas.gracechurch.example/backups\n",
      );
      await writeFile(
        path.join(work, "etc", "backup", "share.credentials"),
        "username=keeper\npassword=maple\n",
      );
      await mkdir(path.join(work, "share-keys", "kits"), { recursive: true });
      await writeFile(path.join(work, "share-keys", "kits", "kit-1"), "");
    });

    it("numbered after every kit on the share, which has to be there", async () => {
      // A server that was lost while it made these left them, before this one took over with kit 1.
      await writeFile(path.join(work, "share-keys", "kits", "kit-4"), "");
      await mkdir(path.join(work, "share-keys", "ekklesia-5"));
      await state(...RENEWS);
      await proved("kit");
      expect(await asks({ ask: "kit" })).toMatchObject({ kit: { number: 6 }, ok: true });
      await rm(path.join(work, "share-keys"), { recursive: true });
      expect(await asks({ ask: "kit" })).toEqual({ ok: false, problem: "server" });
    });

    it("for an owner alone: with the next number, kept, and then in the old one's place", async () => {
      await state("stage=server", "backups=yes", "address=https://app.gracechurch.example");
      expect(await asks({ ...OWNER, what: "kit" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({
        installed: "yes",
        job: "renew",
        place: "nas.gracechurch.example/backups",
        stage: "kit",
      });
      // By the name it was given when it was chosen, where that is known.
      await writeFile(
        path.join(work, "home", "places"),
        "//192.168.1.41/church=church-disk\n//nas.gracechurch.example/backups=church-nas\n",
      );
      await state("stage=server", "backups=yes", "address=https://app.gracechurch.example");
      expect(await asks({ ...OWNER, what: "kit" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ job: "renew", place: "church-nas", stage: "kit" });
      const page = await asks({ ask: "kit" });
      expect(page).toMatchObject({ kit: { number: 2 }, ok: true });
      const code = (await read("run/kit")).match(/^code=(.*)$/mu)?.[1] ?? "";
      expect(await asks({ ask: "kept", last: "AAAA" })).toEqual({ ok: false, problem: "kit" });
      expect(await asks({ ask: "kept", last: code.slice(-4) })).toEqual({ ok: true });
      expect(await read("run/job")).toBe("renew\n");

      await installer("echo done");
      expect(await works("renew", HAS, "installed=yes")).toEqual(server);
      expect(await read("installer-arguments")).toBe(
        `maintenance kit --instance main --kit ${work}/run/kit\n`,
      );
      expect(await everything()).not.toContain(code);
    });

    it("says that it waits while a backup that was cut off still holds the backups", async () => {
      // What the page is told at each point, from the installer's own words.
      const told = (name: string, until: string) =>
        `until ${until} "${work}/run/door/state.json"; do sleep 0.05; done; cp "${work}/run/door/state.json" "${work}/${name}"`;
      await state(...RENEWS);
      await installer(
        "echo 'The data repository is still locked, by a backup that was cut off or by another computer. Waiting up to 35 minutes for it.'",
        told("during", "grep -qs waits"),
        "echo 'The data repository is free.'",
        told("after", "! grep -qs waits"),
      );
      await expect(works("renew", HAS, "installed=yes")).resolves.toEqual(server);
      expect(JSON.parse(await read("during"))).toMatchObject({ stage: "working", waits: "yes" });
      expect(JSON.parse(await read("after"))).toMatchObject({ stage: "working" });
    });

    it("or not, when that is left alone or doesn't work", async () => {
      await state(...RENEWS);
      await proved("kit");
      expect(await asks({ ask: "kit" })).toMatchObject({ ok: true });
      await installer("echo 'ekklesia-install: the backup share is locked.' >&2", "exit 1");
      await writeFile(path.join(work, "run", "job"), "renew\n");
      expect((await run(`${HERE}\ncommand_work`)).code).toBe(0);
      expect(await shown()).toMatchObject({
        details: "the backup share is locked.",
        home: "yes",
        job: "renew",
        problem: "backups",
        stage: "stopped",
      });
      // Tried again it is the same kit, which was printed already, with the number it was given.
      const code = (await read("run/kit")).match(/^code=(.*)$/mu)?.[1] ?? "";
      await progress(2, code);
      await state(...RENEWS);
      expect(await asks({ ask: "kit" })).toMatchObject({ kit: { number: 2 }, ok: true });
      await state("stage=stopped", "job=renew", "installed=yes");
      expect(await asks({ ask: "again" })).toEqual({ ok: true });
      expect(await read("run/job")).toBe("renew\n");
      await state("stage=stopped", "job=renew", "installed=yes");
      expect(await asks({ ask: "home" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ stage: "server" });
    });

    it("whose code is asked for once this server forgot it, or another is made", async () => {
      const stopped = ["stage=stopped", "job=renew", "installed=yes", "problem=interrupted"];
      await state(...stopped);
      await proved("kit");
      expect(await asks({ ask: "again" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ home: "yes", installed: "yes", job: "renew", stage: "kit" });

      await progress(2, KIT);
      await state(...stopped);
      expect(await asks({ ask: "again" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ home: "yes", installed: "yes", job: "renew", stage: "code" });
      expect(await asks({ ask: "code", code: OTHER_KIT })).toEqual({ ok: false, problem: "kit" });
      expect(await asks({ ask: "code", code: KIT })).toEqual({ ok: true });
      expect(await read("run/kit")).toBe(`code=${KIT}\nmade=${MADE}\n`);
      expect(await read("run/job")).toBe("renew\n");

      await rm(path.join(work, "run", "kit"));
      await state("stage=code", "job=renew", "installed=yes");
      expect(await asks({ ask: "home" })).toEqual({ ok: true });
      await state("stage=server", "backups=yes");
      expect(await asks({ ...OWNER, what: "kit" })).toEqual({ ok: true });
      expect(await asks({ ask: "kit" })).toMatchObject({ kit: { number: 3 }, ok: true });
    });
  });

  describe("and changes where its backups go", () => {
    const KEY_FILE = "d".repeat(64);
    const AT = "2026-12-26T08:00:00Z";
    const NEXT = { ...PLACE, label: "church-disk", server: "192.168.1.41" };
    const CHANGES = ["job=place", "installed=yes", "backups=yes"];
    const LEFT = `rm -rf "${"$"}{WORK:?}/etc/backup"; printf 'state=left\\nnext-kit=2\\n' >"$WORK/state/backup-share-left"
printf '${AT}\\t//192.168.1.40/backups\\tchurch-server\\t1\\n' >"$WORK/etc/backup-places"`;
    /** What the installer was run for, one line a run. */
    const ran = async () => (await read("ran")).trim().split("\n").filter(Boolean);
    const code = async () => (await read("run/kit")).match(/^code=(.*)$/mu)?.[1] ?? "";
    /** The installer, which does what each of its commands does here, or stops at one. */
    const installs = (stops = "") =>
      installer(
        `WORK="${work}"; echo "$*" >>"$WORK/ran"`,
        `[[ -z "${stops}" || "$*" != ${stops}* ]] || { echo "ekklesia-install: it stopped." >&2; exit 1; }`,
        `[[ "$*" != *leave-share* ]] || { ${LEFT}; }`,
        '[[ "$1" != install ]] || { echo "==> [16/24] backup-destination: the share"; mkdir -p "$WORK/etc/backup"; ' +
          `printf 'share=//192.168.1.41/backups\\n' >"$WORK/etc/backup/destination"; echo computer=new >"$WORK/etc/backup/repositories"; ` +
          `printf 'kit=2\\ndata-key=${"e".repeat(64)}\\n' >"$WORK/etc/backup/recovery"; }`,
      );
    beforeEach(async () => {
      for (const [name, content] of Object.entries({
        "home/answers": "INSTANCE=main\nBACKUP_SHARE=//192.168.1.40/backups\nPROXY=caddy\n",
        "etc/answers":
          "INSTANCE=main\nBACKUP_SHARE=//192.168.1.40/backups\nBACKUP_COMPUTER=church-server\nPROXY=caddy\n",
        "etc/backup/destination": "share=//192.168.1.40/backups\n",
        "etc/backup/recovery": `kit=1\nkit-check=AAAAAA\ndata-key=${KEY_FILE}\n`,
        "etc/backup/repositories": "computer=church-server\n",
        "etc/backup/share.credentials": "username=keeper\npassword=old\n",
      })) {
        await writeFile(path.join(work, name), content);
      }
      await mkdir(path.join(work, "share-keys", "kits"), { recursive: true });
      await writeFile(path.join(work, "share-keys", "kits", "kit-1"), "");
      await proved("place");
    });
    /** This installation's own backups are in the folder that is tried. */
    const ours = async () => {
      const keys = path.join(work, "backups", "church-server", "ekklesia", "keys");
      await mkdir(keys, { recursive: true });
      await writeFile(path.join(keys, KEY_FILE), "");
    };
    /** The new kit, and what is on its page once a copy of it is kept. */
    const kept = async (): Promise<Record<string, string>> => {
      const page = (await asks({ ask: "kit" })) as { kit: { number: number; pdf: string } };
      expect(page).toMatchObject({ kit: { number: 2 }, ok: true });
      expect(await asks({ ask: "kept", last: (await code()).slice(-4) })).toEqual({ ok: true });
      expect(await read("run/job")).toBe("place\n");
      const words: string[] = JSON.parse(Buffer.from(page.kit.pdf, "base64").toString());
      return Object.fromEntries(
        words.flatMap((name, at) => (at % 2 === 0 ? [[name, words[at + 1] ?? ""]] : [])),
      );
    };

    it("for an owner alone, and not from the Dashboard with a password", async () => {
      await state("stage=server", "backups=yes", "dashboard=yes");
      expect(await asks({ ...OWNER, what: "place" })).toEqual({ ok: false, problem: "stage" });
      await state("stage=server");
      expect(await asks({ ...OWNER, what: "place" })).toEqual({ ok: false, problem: "stage" });
      await state("stage=server", "backups=yes");
      expect(await asks({ ...OWNER, what: "place" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ home: "yes", job: "place", stage: "backups" });
      // It has backups: going on without them is no answer here.
      expect(await asks({ ask: "no-backups" })).toEqual({ ok: false, problem: "stage" });
      expect(await asks({ ask: "home" })).toEqual({ ok: true });
      expect(await shown()).toEqual({
        address: "https://app.gracechurch.example",
        backups: "yes",
        stage: "server",
      });
    });

    it("to another login for the same place: that first, then its new kit", async () => {
      await ours();
      // Backups are what fills it.
      await writeFile(path.join(work, "free"), "1000");
      await state("stage=backups", ...CHANGES);
      expect(await asks(PLACE)).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ change: "same", place: "Büro NAS", stage: "kit" });
      expect(await kept()).toMatchObject({
        computer: "church-server",
        password: PASSWORD,
        share: "//192.168.1.40/backups",
      });
      await installs();
      expect(await works("place", "", "installed=yes", "change=same")).toEqual({
        address: "https://app.gracechurch.example",
        backups: "yes",
        change: "same",
        job: "place",
        stage: "server",
      });
      expect(await ran()).toEqual([
        `maintenance share --answers ${work}/home/place.answers`,
        `maintenance kit --instance main --kit ${work}/run/kit`,
      ]);
      // Nothing keeps it but the installation, and here what this test's storage was given.
      await rm(path.join(work, "login"));
      expect(await everything()).not.toContain(PASSWORD);
      // With the login it has by now there is nothing to change.
      await writeFile(
        path.join(work, "etc", "backup", "share.credentials"),
        `username=keeper\npassword=${PASSWORD}\n`,
      );
      await proved("place");
      await state("stage=backups", ...CHANGES);
      expect(await asks(PLACE)).toEqual({ ok: false, problem: "already" });
    });

    it("to another login for the same place: numbered after every kit found there, with the old one gone", async () => {
      await ours();
      // A server that was lost while it made this one left it, before this one took over with kit 1.
      await writeFile(path.join(work, "share-keys", "kits", "kit-4"), "");
      await state("stage=backups", ...CHANGES);
      expect(await asks(PLACE)).toEqual({ ok: true });
      await rm(path.join(work, "share-keys"), { recursive: true });
      expect(await asks({ ask: "kit" })).toMatchObject({ kit: { number: 5 }, ok: true });
      // Another instead of that one, which was begun with, comes after it.
      const progress = path.join(work, "etc", "backup", "recovery.new-kit");
      await writeFile(progress, "made=2026-12-26\nkit=5\nkit-check=AAAAAA\n");
      expect(await asks({ ask: "kit" })).toMatchObject({ kit: { number: 6 }, ok: true });
    });

    it("to another place: the one before is left, and the next is set up with its own kit", async () => {
      await state("stage=backups", ...CHANGES);
      expect(await asks(NEXT)).toEqual({ ok: true });
      expect(await shown()).toMatchObject({
        change: "another",
        place: "church-disk",
        stage: "kit",
      });
      // Nothing has changed before a copy of the kit is kept.
      expect(await asks({ ask: "home" })).toEqual({ ok: true });
      await proved("place");
      await state("stage=backups", ...CHANGES);
      expect(await asks(NEXT)).toEqual({ ok: true });
      const values = await kept();
      expect(values).toMatchObject({ password: PASSWORD, share: "//192.168.1.41/backups" });
      expect(values.computer).not.toBe("church-server");
      await installs();
      expect(await works("place", "", "installed=yes", "change=another")).toEqual({
        address: "https://app.gracechurch.example",
        backups: "yes",
        change: "left",
        earlier: `1 ${AT} 192.168.1.40/backups`,
        job: "place",
        stage: "server",
      });
      expect(await ran()).toEqual([
        `maintenance leave-share --answers ${work}/home/place.answers --confirm main`,
        `install --answers ${work}/home/answers --kit ${work}/run/kit`,
      ]);
      // Nothing keeps it but the installation, and here what this test's storage was given.
      await rm(path.join(work, "login"));
      expect(await everything()).not.toContain(PASSWORD);
    });

    it("goes on without the one before only when a person says that it is gone", async () => {
      await state("stage=backups", ...CHANGES);
      expect(await asks(NEXT)).toEqual({ ok: true });
      expect(await asks({ ask: "place-gone" })).toEqual({ ok: false, problem: "stage" });
      await kept();
      const says = (words: string) =>
        installer(
          `echo "$*" >>"${work}/ran"`,
          `[[ "$*" != *leave-share* || "$*" == *--share-gone ]] || { echo "ekklesia-install: ${words}" >&2; exit 1; }`,
        );
      // One that answers and takes no word: nothing on the page goes round it.
      await says(
        "the backup share could not be told that the backups go elsewhere. It may be full.",
      );
      expect(await works("place", "", "installed=yes", "change=another")).toMatchObject({
        change: "another",
        problem: "backups",
        stage: "stopped",
      });
      expect(await asks({ ask: "place-gone" })).toEqual({ ok: false, problem: "stage" });
      const silent =
        "the backup share doesn't answer, so it can't be told that the backups go elsewhere, and more";
      await says(silent);
      expect(await works("place", "", "installed=yes", "change=another")).toMatchObject({
        change: "another",
        problem: "old-place",
        stage: "stopped",
      });
      await rm(path.join(work, "ran"));
      // Only an owner says so, and it is asked again when that is long ago.
      await rm(path.join(work, "run", "proof"));
      expect(await asks({ ask: "place-gone" })).toMatchObject({ ok: false, problem: "owner" });
      await proved("place");
      await state("stage=stopped", "problem=old-place", "change=another", ...CHANGES);
      expect(await asks({ ask: "place-gone" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ change: "gone", stage: "working" });
      expect(await works("place", "", "installed=yes", "change=gone")).toMatchObject({
        change: "left",
      });
      expect((await ran())[0]).toBe(
        `maintenance leave-share --answers ${work}/home/place.answers --confirm main --share-gone`,
      );
    });

    it("goes on where it stopped, and says when it can be left as it is", async () => {
      await state("stage=backups", ...CHANGES);
      expect(await asks(NEXT)).toEqual({ ok: true });
      await kept();
      await installs("*leave-share");
      expect(await works("place", "", "installed=yes", "change=another")).toMatchObject({
        change: "another",
        home: "yes",
        problem: "backups",
        stage: "stopped",
      });
      // Halfway out of the old place there is only one way.
      await writeFile(path.join(work, "state", "backup-share-left"), "state=leaving\n");
      expect((await run(`${HERE}\nsetup_show`)).code).toBe(0);
      expect(await shown()).not.toHaveProperty("home");
      expect(await asks({ ask: "home" })).toEqual({ ok: false, problem: "stage" });
      expect(await opened()).toMatchObject({ job: "place", stage: "stopped" });
      // Out of it, and the next one can't be had: another, or none for now.
      await rm(path.join(work, "ran"));
      await installs("install");
      expect(await works("place", "", "installed=yes", "change=another")).toMatchObject({
        change: "left",
        home: "yes",
        problem: "backups",
        stage: "stopped",
      });
      await state("stage=stopped", "problem=place", "change=left", ...CHANGES);
      expect(await asks({ ...NEXT, folder: "other" })).toEqual({ ok: true });
      expect(await shown()).toMatchObject({ change: "left", stage: "kit" });
      await kept();
      await rm(path.join(work, "ran"));
      await installs();
      await works("place", "", "installed=yes", "change=left");
      expect((await ran()).map((line) => line.split(" ")[0])).toEqual(["install"]);
    });

    it("asks an owner again while nothing of it has begun, and nobody once it has", async () => {
      const owner = { ok: false, problem: "owner" };
      const STOPPED = ["stage=stopped", "problem=place", ...CHANGES];
      const KIT_STAGE = ["stage=kit", "change=another", ...CHANGES];
      const left = path.join(work, "state", "backup-share-left");
      for (const [held, ask] of [
        [["stage=backups", ...CHANGES], NEXT],
        [KIT_STAGE, { ask: "kit" }],
        [KIT_STAGE, { ask: "kept", last: "AAAA" }],
        [[...STOPPED, "change=another"], NEXT],
        [[...STOPPED, "change=another"], { ask: "again" }],
      ] as const) {
        for (const [proof, ago] of [
          ["backups", 0],
          ["place", 1801],
        ] as const) {
          await state(...held);
          await proved(proof, ago);
          expect(await asks(ask), `${held[0]} ${proof}`).toEqual(owner);
          expect(await shown()).toMatchObject({ problem: "owner", stage: "server" });
          expect(await everything()).not.toContain(PASSWORD);
        }
      }
      // After a restart the page that comes back shows no place either.
      await state("stage=backups", ...CHANGES);
      expect(await opened()).toMatchObject({ stage: "server" });
      // Out of the old place, and the next one is still to be said: that is an owner's again.
      const old = path.join(work, "etc", "backup");
      await writeFile(left, "state=left\n");
      await rename(old, `${old}.away`);
      await state(...STOPPED, "change=left");
      expect(await asks(NEXT)).toEqual(owner);
      await rename(`${old}.away`, old);

      const goesOn = async (change: string) => {
        await state(...STOPPED, `change=${change}`);
        expect(await asks({ ask: "again" })).toEqual({ ok: true });
        expect(await shown()).toMatchObject({ job: "place", stage: "kit" });
        expect(await asks({ ask: "kit" })).toMatchObject({ ok: true });
        await rm(path.join(work, "run", "kit"));
      };
      // Halfway out of the old one.
      await writeFile(left, "state=leaving\n");
      await goesOn("another");
      expect(await opened()).toMatchObject({ job: "place", stage: "kit" });
      await rm(left);
      // With its new login, which the kit doesn't say yet.
      await ours();
      await proved("place");
      await state("stage=backups", ...CHANGES);
      expect(await asks(PLACE)).toEqual({ ok: true });
      await rm(path.join(work, "run", "proof"));
      await state(...STOPPED, "change=same");
      expect(await asks({ ask: "again" })).toEqual(owner);
      await proved("place");
      await state("stage=backups", ...CHANGES);
      expect(await asks(PLACE)).toEqual({ ok: true });
      await rm(path.join(work, "run", "proof"));
      await copyFile(
        path.join(work, "home", "share.credentials"),
        path.join(work, "etc", "backup", "share.credentials"),
      );
      await goesOn("same");
    });

    it("asks for the kit's code once this server forgot it, when it had begun with it", async () => {
      const again = async (...facts: string[]) => {
        await state("stage=stopped", "problem=interrupted", ...CHANGES, ...facts);
        expect(await asks({ ask: "again" })).toEqual({ ok: true });
        return shown();
      };
      expect(await again("change=another")).toMatchObject({ stage: "kit" });
      const check = (await run(`recovery_check ${KIT}`)).out.trim();
      // In the next place, where it is the first.
      await run(`${LEFT}; mkdir "$WORK/etc/backup"`);
      const progress = path.join(work, "etc", "backup", "recovery.pending");
      await writeFile(progress, `made=2026-12-26\nkit=2\nkit-check=${check}\n`);
      expect(await again("change=left")).toMatchObject({ stage: "code" });
      expect(await asks({ ask: "code", code: KIT })).toEqual({ ok: true });
      expect(await read("run/job")).toBe("place\n");
      // One that is there already isn't needed any more.
      await rm(path.join(work, "run", "kit"));
      await rm(progress);
      await writeFile(
        path.join(work, "etc", "backup", "recovery"),
        `kit=2\nkit-check=${check}\ndata-key=${KEY_FILE}\n`,
      );
      expect(await again("change=left")).toMatchObject({ stage: "working" });
      await installs();
      await works("place", "", "installed=yes", "change=left");
      expect(await ran()).toEqual([`install --answers ${work}/home/answers`]);
    });
  });

  describe("and is asked for in the Dashboard", () => {
    const ID = "0123456789abcdef0123456789abcdef";
    const asked = (name: string) => path.join(work, "state", "setup", "asked", name);
    const told = (name: string) => read(`state/setup/told/${name}`);
    /** The version this server runs: its setup is a script that says how it was opened. */
    const RELEASE = `root_alone() { [[ ! -f "$WORK/not-roots" ]]; }
resolve_instance() { resolve_setup_instance; state_directory="$WORK/\${answers[INSTANCE]/main/state}"; }
mkdir -p "$setup_home"; setup_releases="$WORK/opt" setup_installations="$WORK/installations"
printf 'kind=release\\nversion=0.2.13\\n' >"$etc_directory/composition"
`;
    const dashboard = (instance = "main") =>
      run(`${HERE}\n${RELEASE}\nsetup_main dashboard ${instance}`);
    beforeEach(async () => {
      await mkdir(path.join(work, "state", "setup", "asked"), { recursive: true });
      await mkdir(path.join(work, "state", "setup", "told"));
      await installer(
        `mkdir -p "\${*: -1}/deploy"; printf '#!/bin/bash\\necho "$*" >"${work}/opened"\\n' >"\${*: -1}/deploy/ekklesia-setup"`,
        `chmod +x "\${*: -1}/deploy/ekklesia-setup"`,
      );
    });

    it("opens with the version it runs, for the last one who asked", async () => {
      await writeFile(asked("f".repeat(32)), "");
      await utimes(asked("f".repeat(32)), new Date(), new Date(Date.now() - 30_000));
      await writeFile(asked(ID), "");
      const result = await dashboard();
      expect(result.code, result.err).toBe(0);
      expect(await read("opened")).toBe(`open --release 0.2.13 --tell ${ID}\n`);
      expect(await readdir(path.join(work, "state", "setup", "asked"))).toEqual([]);
      expect(await readdir(path.join(work, "state", "setup", "told"))).toEqual([]);
    });

    it("leaves one that comes meanwhile for the next time, which is at once", async () => {
      const later = "d".repeat(32);
      await writeFile(asked(ID), "");
      await writeFile(asked("not one\nof them"), "");
      // Another is asked right after this looked, before anything is taken away.
      const result = await run(
        `${HERE}\n${RELEASE}\nrm() { [[ "$*" != *setup/asked/* ]] || touch "$WORK/state/setup/asked/${later}"; command rm "$@"; }\nsetup_main dashboard main`,
      );
      expect(result.code, result.err).toBe(0);
      expect(await read("opened")).toBe(`open --release 0.2.13 --tell ${ID}\n`);
      expect(await readdir(path.join(work, "state", "setup", "asked"))).toEqual([later]);
      expect((await dashboard()).code).toBe(0);
      expect(await read("opened")).toBe(`open --release 0.2.13 --tell ${later}\n`);
      expect(await readdir(path.join(work, "state", "setup", "asked"))).toEqual([]);
    });

    it("opens on one that was installed at a terminal, which setup has never seen", async () => {
      await rm(path.join(work, "home"), { recursive: true });
      await writeFile(asked(ID), "");
      const result = await dashboard();
      expect(result.code, result.err).toBe(0);
      expect(await read("opened")).toBe(`open --release 0.2.13 --tell ${ID}\n`);
      expect(await opened("dashboard=yes")).toMatchObject({
        address: "https://app.gracechurch.example",
        dashboard: "yes",
        stage: "server",
      });
    });

    it("runs nothing that somebody other than root could have changed", async () => {
      await writeFile(path.join(work, "not-roots"), "");
      await writeFile(asked(ID), "");
      const result = await dashboard();
      expect(result.code, result.err).toBe(0);
      expect(await read("opened")).toBe("");
      expect(await told(ID)).toBe('{"problem":"server"}\n');
      const [log = ""] = await readdir(path.join(work, "home", "logs"));
      expect(await read(`home/logs/${log}`)).toContain("isn't root's alone");
      // With a person at the server it is theirs to run.
      const there = await run(`${HERE}\n${RELEASE}\nsetup_log=/dev/null\nsetup_open_finished`);
      expect(there.code, there.err).toBe(0);
      expect(await read("opened")).toBe("open --release 0.2.13\n");
    });

    it("answers for the installation that was asked, where a server has several", async () => {
      const others = path.join(work, "second", "setup");
      await mkdir(path.join(others, "asked"), { recursive: true });
      await mkdir(path.join(others, "told"));
      for (const name of ["main", "second"]) {
        await mkdir(path.join(work, "installations", name), { recursive: true });
        await writeFile(path.join(work, "installations", name, ".ekklesia-installation"), "");
      }
      await writeFile(asked("f".repeat(32)), "");
      await writeFile(path.join(others, "asked", ID), "");
      const result = await dashboard("second");
      expect(result.code, result.err).toBe(0);
      // Taken, or its unit would start again at once, and for ever.
      expect(await readdir(path.join(others, "asked"))).toEqual([]);
      expect(await read(`second/setup/told/${ID}`)).toBe('{"problem":"server"}\n');
      expect(await read("opened")).toBe("");
      expect(await readdir(path.join(work, "state", "setup", "asked"))).toHaveLength(1);
    });

    it("takes nothing but a new request's name, and never follows one", async () => {
      await writeFile(asked(ID), "");
      const before = new Date(Date.now() - 180_000);
      await utimes(asked(ID), before, before);
      await writeFile(asked("$(id)"), "");
      await writeFile(asked(`${ID}.old`), "");
      await mkdir(asked("a".repeat(32)));
      await writeFile(path.join(asked("a".repeat(32)), "more"), "");
      await symlink(path.join(work, "home", "release"), asked("b".repeat(32)));
      await symlink(path.join(work, "home"), asked("c".repeat(32)));
      const result = await dashboard();
      expect(result.code, result.err).toBe(0);
      expect(await read("opened")).toBe("");
      expect(await readdir(path.join(work, "state", "setup", "asked"))).toEqual([]);
      expect(await read("home/release")).toBe("0.2.12\n");
    });

    it("says that it couldn't, and keeps why for the server", async () => {
      await writeFile(asked(ID), "");
      await installer("echo 'the release is not what it was.' >&2", "exit 1");
      const result = await dashboard();
      expect(result.code, result.err).toBe(0);
      expect(await told(ID)).toBe('{"problem":"server"}\n');
      const [log = ""] = await readdir(path.join(work, "home", "logs"));
      expect(await read(`home/logs/${log}`)).toContain("could not be verified");
    });

    it("takes the old kit for a new one, since the account was all it needed so far", async () => {
      const kit = { ...OWNER, what: "kit" };
      const HAS = "backups_set_up() { :; }";
      await writeFile(path.join(work, "etc", "backup", "recovery"), "kit=1\nkit-check=AAAAAA\n");
      await state("stage=ready");
      expect(await opened(`${HAS}; dashboard=yes`)).toMatchObject({ dashboard: "yes" });
      expect(await asks(kit)).toEqual({ ok: false, problem: "stage" });
      expect(await read("typed")).toBe("");
      // Opened on the server itself again, a password is enough.
      expect(await opened(HAS)).not.toHaveProperty("dashboard");
      expect(await asks(kit)).toEqual({ ok: true });
    });
  });

  describe("and gets its backups later", () => {
    const saved = (...lines: string[]) =>
      writeFile(
        path.join(work, "etc", "answers"),
        `# Kept by its install run.\nINSTANCE=main\nETC_ROOT=/etc/ekklesia\nHOSTNAME=app.gracechurch.example\nBACKUP_SHARE=later\n${lines.join("\n")}\n`,
      );

    it("for an owner, with the answers it was last installed with and the place that is chosen", async () => {
      await saved("COMPOSITION=development");
      await state("stage=server");
      expect(await asks({ ...OWNER, what: "move" })).toEqual({ ok: false, problem: "stage" });
      expect(await asks({ ...OWNER, what: "kit" })).toEqual({ ok: false, problem: "stage" });
      expect(await asks({ ...OWNER, what: "backups" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ home: "yes", installed: "yes", stage: "backups" });
      expect(await asks(PLACE)).toEqual({ ok: true });
      const answers = (await read("home/answers")).trim().split("\n");
      expect(answers).toEqual(
        expect.arrayContaining([
          "INSTANCE=main",
          "HOSTNAME=app.gracechurch.example",
          "CONFIRM_MIGRATIONS=yes",
          `BACKUP_SHARE_CREDENTIALS=${work}/home/share.credentials`,
        ]),
      );
      expect(answers.filter((line) => line.startsWith("BACKUP_SHARE="))).toHaveLength(1);
      expect(answers).not.toContain("BACKUP_SHARE=later");
      expect(await read("run/job")).toBe("install\n");

      // Its kit is next, and then it is a server with an installation again.
      await installer("echo '==> [16/24] backup-destination: the share'");
      expect(await works("install", "backup_configured() { :; }", "installed=yes")).toMatchObject({
        installed: "yes",
        stage: "kit",
      });
      await writeFile(path.join(work, "etc", "backup", "recovery"), "kit=1\n");
      expect(
        await works("kit", "backup_configured() { :; }; backups_set_up() { :; }", "installed=yes"),
      ).toEqual({
        address: "https://app.gracechurch.example",
        backups: "yes",
        job: "kit",
        stage: "server",
      });
    });

    it("or later still", async () => {
      await saved();
      await state("stage=server");
      expect(await asks({ ...OWNER, what: "backups" })).toEqual({ ok: true });
      expect(await asks({ ask: "home" })).toEqual({ ok: true });
      expect(await shown()).toEqual({
        address: "https://app.gracechurch.example",
        stage: "server",
      });
      // Before an installation is there, that is no way out.
      await state("stage=backups");
      expect(await asks({ ask: "home" })).toEqual({ ok: false, problem: "stage" });
    });

    it("not without the answers it was installed with", async () => {
      await state("stage=server");
      expect(await asks({ ...OWNER, what: "backups" })).toEqual({ ok: false, problem: "server" });
      expect(await read("home/state")).toBe("stage=server\n");
    });

    it("from the release that it runs", async () => {
      await saved("COMPOSITION=release");
      await state("stage=server");
      const release = `recorded_composition() { case "$1" in kind) echo release ;; version) echo 0.3.0 ;; esac; }`;
      const { err } = await run(
        `${HERE}\n${release}\ncommand_request`,
        `${JSON.stringify({ ...OWNER, what: "backups" })}\n`,
      );
      expect(await read("home/answers"), err).toContain("\nRELEASE=0.3.0\nPRERELEASE=yes\n");
    });
  });

  it("asks again who they are before a move that was planned but not begun: after a restart, and after half an hour", async () => {
    const again = {
      address: "https://app.gracechurch.example",
      problem: "owner",
      stage: "server",
    };
    const restarted = async (...lines: string[]) => {
      await state(...lines);
      const result = await run(
        `${HERE}\nrm -f "$setup_run/proof"\nsetup_opening\n[[ "$(setup_fact stage) $(setup_fact problem)" != "stopped interrupted" ]] || request_again >/dev/null`,
      );
      expect(result.code, result.err).toBe(0);
      return shown();
    };
    // Whoever comes back after a restart sees no plan, and can't move with what the disk still says.
    await state("stage=server", "backups=yes");
    expect(await asks(OWNER)).toEqual({ ok: true });
    expect(await restarted("stage=plan", "minutes=25")).toEqual(again);
    expect(await asks({ ask: "move" })).toEqual({ ok: false, problem: "stage" });
    await state("stage=plan", "minutes=25");
    expect(await asks({ ask: "move" })).toEqual({ ok: false, problem: "owner" });
    expect(await shown()).toEqual(again);
    // A plan that the restart cut off is not made again by itself either.
    expect(await restarted("stage=working", "job=plan")).toEqual(again);
    // It holds for half an hour, and for that one thing.
    for (const [what, ago] of [
      ["move", 1801],
      ["cancel", 0],
    ] as const) {
      await proved(what, ago);
      await state("stage=plan", "minutes=25");
      expect(await asks({ ask: "move" })).toEqual({ ok: false, problem: "owner" });
      expect(await shown()).toEqual(again);
      expect(await readdir(path.join(work, "run"))).not.toContain("proof");
    }
    // One that stopped and left everything as it was is begun anew.
    for (const job of ["plan", "move"]) {
      await state("stage=stopped", `job=${job}`, "problem=backups");
      expect(await asks({ ask: "again" })).toEqual({ ok: false, problem: "owner" });
      expect(await shown()).toEqual(again);
    }
    expect((await did()).filter((line) => line.startsWith("systemctl start"))).toHaveLength(1);
    // With what they say again, it moves.
    await state("stage=server", "backups=yes");
    expect(await asks(OWNER)).toEqual({ ok: true });
    await state("stage=plan", "minutes=25");
    expect(await asks({ ask: "move" })).toEqual({ ok: true });
    expect(await shown()).toEqual({ job: "move", minutes: "25", stage: "working" });
  });

  it("goes on with a move or a cancel that was begun, without asking anyone", async () => {
    const resumed = async (...lines: string[]) => {
      await state(...lines);
      const result = await run(
        `${HERE}\nrm -f "$setup_run/proof"\nsetup_opening\n[[ "$(setup_fact stage) $(setup_fact problem)" != "stopped interrupted" ]] || request_again >/dev/null`,
      );
      expect(result.code, result.err).toBe(0);
      return shown();
    };
    for (const job of ["move", "cancel"]) {
      expect(await resumed("stage=working", `job=${job}`)).toEqual({ job, stage: "working" });
      expect(await read("run/job")).toBe(`${job}\n`);
    }
    // One that stopped after it had begun to let go, or to come back.
    for (const [job, begun] of [
      ["move", "releasing"],
      ["cancel", "cancelling"],
    ]) {
      await writeFile(path.join(work, "state", "move"), `state=${begun}\n`);
      await state("stage=stopped", `job=${job}`, "problem=backups");
      expect(await asks({ ask: "again" })).toEqual({ ok: true });
      expect(await shown()).toEqual({ job, stage: "working" });
    }
  });

  it("asks that again before a new kit is shown or backups are set up, too, while nothing of it has begun", async () => {
    const KIT_STAGE = ["stage=kit", "job=renew", "installed=yes"];
    const PLACES = ["stage=backups", "installed=yes"];
    const refused = { ok: false, problem: "owner" };
    await writeFile(path.join(work, "home", "answers"), "INSTANCE=main\n");
    await writeFile(path.join(work, "etc", "backup", "recovery"), "kit=1\nkit-check=AAAAAA\n");
    await mkdir(path.join(work, "share-keys", "kits"), { recursive: true });
    for (const [what, held, ask] of [
      ["kit", KIT_STAGE, { ask: "kit" }],
      ["kit", KIT_STAGE, { ask: "kept", last: "AAAA" }],
      [
        "kit",
        ["stage=stopped", "job=renew", "installed=yes", "problem=interrupted"],
        { ask: "again" },
      ],
      ["backups", PLACES, PLACE],
      ["backups", ["stage=stopped", "job=install", "installed=yes", "problem=place"], PLACE],
      [
        "backups",
        ["stage=stopped", "job=install", "installed=yes", "problem=interrupted"],
        { ask: "again" },
      ],
    ] as const) {
      for (const [proof, ago] of [
        ["", 0],
        ["move", 0],
        [what, 1801],
      ] as const) {
        await state(...held);
        await (proof === ""
          ? rm(path.join(work, "run", "proof"), { force: true })
          : proved(proof, ago));
        expect(await asks(ask), `${held[0]} ${proof}`).toEqual(refused);
        expect(await shown()).toMatchObject({ problem: "owner", stage: "server" });
      }
      await state(...held);
      await proved(what);
      expect(await asks(ask), String(held)).not.toEqual(refused);
    }
    // After a restart the page that comes back shows neither.
    for (const held of [KIT_STAGE, PLACES]) {
      await state(...held);
      const opened = await run(`${HERE}\nrm -f "$setup_run/proof"\nsetup_opening`);
      expect(opened.code, opened.err).toBe(0);
      expect(await shown()).toMatchObject({ problem: "owner", stage: "server" });
    }
    // A first installation that is still being made asks nobody: there is no owner yet.
    await state("stage=kit");
    expect(await asks({ ask: "kit" })).toMatchObject({ ok: true });
  });

  it("says why it can't move yet", async () => {
    await installer(
      'echo "ekklesia-install: the backup share cannot be reached, and a move goes through it." >&2',
      "exit 1",
    );
    const legacy = "backup_configured() { :; }; backups_set_up() { :; }";
    const backups = `${legacy}; recovery_kit_recorded() { :; }`;
    const checked = `printf 'last-pass=x\\n' >"$state_directory/backup-check-status"`;
    expect(await works("plan")).toMatchObject({ problem: "no-backups", stage: "stopped" });
    // Two recovery records from before the kit open nothing on the new server's page.
    expect(await works("plan", legacy)).toMatchObject({ problem: "no-kit", stage: "stopped" });
    expect(await works("plan", backups)).toMatchObject({ problem: "unchecked" });
    expect(await works("plan", `${backups}; ${checked}`)).toMatchObject({
      details: "the backup share cannot be reached, and a move goes through it.",
      problem: "backups",
    });
    const early = "there is no audit checkpoint of this server beside its backups yet, and more";
    await installer(`echo 'ekklesia-install: ${early}' >&2`, "exit 1");
    expect(await works("plan", `${backups}; ${checked}`)).toMatchObject({ problem: "unchecked" });
    await installer("echo 'ekklesia-install: something else.' >&2", "exit 1");
    expect(await works("plan", `${backups}; ${checked}`)).toMatchObject({ problem: "checks" });
    expect(await asks({ ask: "home" })).toEqual({ ok: true });
    expect(await shown()).toMatchObject({ stage: "server" });
  });

  it("comes back when the move is cancelled, unless another server was first", async () => {
    await fenced("state=stopped", "moved=yes", "server=old");
    await installer(`rm "${work}/state/fenced"`);
    expect(await works("cancel")).toEqual({
      address: "https://app.gracechurch.example",
      job: "cancel",
      stage: "server",
    });
    expect(await read("installer-arguments")).toBe(
      "move --cancel --instance main --confirm main\n",
    );
    await fenced("state=stopped", "moved=no", "server=new", `since=${SINCE}`);
    await installer("exit 1");
    expect(await works("cancel")).toMatchObject({ since: SINCE, stage: "replaced" });
    // One that has begun to come back is finished, not left.
    await rm(path.join(work, "state", "fenced"));
    await writeFile(path.join(work, "state", "move"), "state=cancelling\n");
    await installer("echo '==> [12/24] services: the services'", "exit 1");
    expect(await works("cancel")).toMatchObject({ problem: "health", stage: "stopped" });
    expect(await asks({ ask: "home" })).toEqual({ ok: false, problem: "stage" });
    expect(await opened()).toMatchObject({ job: "cancel", stage: "stopped" });
    expect(await asks({ ask: "again" })).toEqual({ ok: true });
  });
});

describe("the one line", () => {
  const DOCKER_PACKAGES =
    "docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin";
  const NEWEST = "https://github.com/ZayinSoftware/Ekklesia/releases/tag/v0.2.12";
  const LISTS = "update /var/lib/apt/lists/lock";
  const DOWNLOADS = "/var/cache/apt/archives/lock";
  /** The downloads are somebody else's until near the end, and then the packages are. */
  const ONE_LOCK_AFTER_ANOTHER = `install ${DOWNLOADS} 584\ninstall /var/lib/dpkg/lock-frontend 11\ninstall ${DOWNLOADS} 0\n`;
  /** What apt was told to wait at most, try by try. */
  const LEFT = ["600", "600", "11"];
  const waits = async () => (await read("waits")).trim().split("\n");
  /** Time that passes only while apt is tried, and between two tries. */
  const clock = () =>
    `unset SECONDS; SECONDS=0; sleep() { SECONDS=$((SECONDS + $1 + $(cat "${work}/took"))); }`;
  /** A server with everything but Docker, on which GitHub answers and apt adds what it is asked for. */
  const SERVER = `
PATH="$WORK/bin:$PATH"
setup_releases="$WORK/opt" setup_installations="$WORK/installations" setup_apt="$WORK/apt"
setup_os="$WORK/os-release" setup_memory="$WORK/meminfo"
existing_ancestor() { echo "$1"; }
dpkg() { cat "$WORK/architecture"; }
dpkg-query() { grep -qx "\${*: -1}" "$WORK/installed" && echo installed; }
type() { if [[ "$*" == "-P docker" ]]; then cat "$WORK/docker" 2>/dev/null; else builtin type "$@"; fi; }
docker() {
  case "$*" in
  "info") [[ ! -f "$WORK/docker-off" ]] ;;
  "compose version --short") cat "$WORK/compose" 2>/dev/null || echo 2.40.3 ;;
  "buildx version") [[ ! -f "$WORK/no-buildx" ]] ;;
  esac
}
curl() {
  [[ " $* " == *" --proto =https "* ]] || return 9
  case "$*" in
  *releases/latest) cat "$WORK/newest" ;;
  *"https://api.github.com/repos/ZayinSoftware/Ekklesia/releases?per_page=100") cat "$WORK/published" 2>/dev/null ;;
  *"--head https://github.com/") printf 'HTTP/2 200\\r\\ndate: %s\\r\\n\\r\\n' "$(cat "$WORK/date" 2>/dev/null || date -Ru)" ;;
  esac
}
`;
  beforeEach(async () => {
    for (const directory of ["apt/sources.list.d", "bin", "installations"]) {
      await mkdir(path.join(work, directory), { recursive: true });
    }
    await writeFile(
      path.join(work, "bin", "apt-get"),
      `#!/bin/bash
printf 'apt %s\\n' "\${*:3}" >>"${work}/did"
echo "\${2#DPkg::Lock::Timeout=}" >>"${work}/waits"
[[ ! -f "${work}/no-apt" ]] || { echo "E: no network" >&2; exit 100; }
# What a new server's own updates have, line by line: whom that stops, the lock, and how long the try took.
{ read -r command lock took <"${work}/updating"; } 2>/dev/null
[[ "\${command-}" == "$3" ]] || exit 0
sed -i 1d "${work}/updating"
echo "$took" >"${work}/took"
echo "E: Could not get lock \${lock}. It is held by process 864 (apt-get)" >&2
exit 100
`,
      { mode: 0o755 },
    );
    await writeFile(
      path.join(work, "bin", "sleep"),
      `#!/bin/bash\necho "sleep $*" >>"${work}/did"\n`,
      {
        mode: 0o755,
      },
    );
    await installer(
      `mkdir -p "\${*: -1}/deploy"; printf '#!/bin/bash\\necho "opened $*"\\n' >"\${*: -1}/deploy/ekklesia-setup"`,
      `chmod +x "\${*: -1}/deploy/ekklesia-setup"`,
    );
    await writeFile(path.join(work, "architecture"), "amd64\n");
    await writeFile(path.join(work, "free"), "13000000");
    await writeFile(
      path.join(work, "installed"),
      "ca-certificates\ncifs-utils\ncurl\ngit\niproute2\nopenssl\nutil-linux\n",
    );
    await writeFile(path.join(work, "meminfo"), "MemTotal:        6066176 kB\nMemFree: 1 kB\n");
    await writeFile(path.join(work, "newest"), NEWEST);
    await writeFile(
      path.join(work, "os-release"),
      'ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\nUBUNTU_CODENAME=noble\n',
    );
    for (const file of ["address", "image", "release"]) {
      await rm(path.join(work, "home", file));
    }
  });
  const start = (...options: string[]) => run(`${SERVER}\ncommand_start ${options.join(" ")}`);
  const refusal = async () => {
    const { code, err } = await start();
    expect(code).toBe(1);
    expect(await read("installer-arguments")).toBe("");
    return err.trim();
  };

  it("installs Docker from its own packages, verifies the newest release, and opens its setup", async () => {
    const result = await start();
    expect(result.err).toBe("");
    expect(result.out.split("\n")).toEqual([
      "Checking this server ... ready.",
      "Getting the newest version ... 0.2.12, verified.",
      "opened open --release 0.2.12",
      "",
    ]);
    expect(await did()).toEqual(["apt update", `apt install --yes --no-remove ${DOCKER_PACKAGES}`]);
    expect((await read("apt/sources.list.d/docker.sources")).split("\n")).toEqual([
      "Types: deb",
      "URIs: https://download.docker.com/linux/ubuntu",
      "Suites: noble",
      "Components: stable",
      "Architectures: amd64",
      `Signed-By: ${work}/apt/keyrings/docker.asc`,
      "",
    ]);
    expect(await read("installer-arguments")).toBe(
      `verify-release --release 0.2.12 --answers ${work}/home/verify.answers --into ${work}/opt/0.2.12\n`,
    );
    expect(await read("home/verify.answers")).toBe("PRERELEASE=no\n");
    // Run again before anything was begun, it takes what is there.
    await rm(path.join(work, "installer-arguments"));
    await writeFile(path.join(work, "docker"), "/usr/bin/docker\n");
    expect((await start()).out).toContain("opened open --release 0.2.12");
    expect(await read("installer-arguments")).toBe("");
    expect(await did()).toHaveLength(2);
  });

  it("takes the newest pre-release until there is a full one, and says that it is one", async () => {
    // GitHub's `latest` never names one: it leads to the list. The body is whatever its author wrote.
    await writeFile(
      path.join(work, "newest"),
      "https://github.com/ZayinSoftware/Ekklesia/releases",
    );
    await writeFile(
      path.join(work, "published"),
      JSON.stringify([
        { tag_name: "v0.2.9", prerelease: true, body: 'the "tag_name": "v9.9.9" of another' },
        { tag_name: "v0.2.13", prerelease: true, body: "" },
        { tag_name: "nightly", prerelease: true, body: "" },
        { tag_name: "v0.2.12", prerelease: true, body: "" },
      ]),
    );
    const { code, out } = await start();
    expect(code).toBe(0);
    expect(out).toContain("Getting the newest version ... 0.2.13, an early version, verified.\n");
    expect(out).toContain("opened open --release 0.2.13\n");
    expect(await read("installer-arguments")).toContain("verify-release --release 0.2.13 ");
    // The installer refuses one that nobody agreed to.
    expect(await read("home/verify.answers")).toBe("PRERELEASE=yes\n");
  });

  it("trusts Docker's own key for that, and no other", async () => {
    await start();
    const key = await read("apt/keyrings/docker.asc");
    expect(createHash("sha256").update(key).digest("hex")).toBe(
      "1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570",
    );
  });

  it("adds only what is missing, and leaves the Docker and the sources that are there", async () => {
    await writeFile(
      path.join(work, "installed"),
      "ca-certificates\ncurl\ngit\niproute2\nopenssl\n",
    );
    await writeFile(path.join(work, "docker"), "/usr/bin/docker\n");
    expect((await start()).out).toContain("ready.");
    expect(await did()).toEqual([
      "apt update",
      "apt install --yes --no-remove cifs-utils util-linux",
    ]);
    expect(await readdir(path.join(work, "apt", "sources.list.d"))).toEqual([]);

    await rm(path.join(work, "docker"));
    const list = "deb https://download.docker.com/linux/ubuntu noble stable\n";
    await writeFile(path.join(work, "apt", "sources.list.d", "docker.list"), list);
    await start();
    expect(await readdir(path.join(work, "apt", "sources.list.d"))).toEqual(["docker.list"]);
  });

  it("waits while a new server updates itself", async () => {
    await writeFile(path.join(work, "updating"), `${LISTS} 0\n${LISTS} 0\n`);
    const { err, out } = await start();
    expect(err).toBe("");
    expect(out).toContain("Checking this server ... it is updating itself ... ready.\n");
    expect(await did()).toEqual([
      "apt update",
      "sleep 5",
      "apt update",
      "sleep 5",
      "apt update",
      `apt install --yes --no-remove ${DOCKER_PACKAGES}`,
    ]);
  });

  it("waits 10 minutes for that and no longer, however many locks there are", async () => {
    await writeFile(path.join(work, "updating"), ONE_LOCK_AFTER_ANOTHER);
    const { code, err } = await run(`${SERVER}\n${clock()}\ncommand_start`);
    expect(code).toBe(1);
    expect(err).toMatch(/Docker could not be installed\. .*-start\.log says why/);
    const install = `apt install --yes --no-remove ${DOCKER_PACKAGES}`;
    expect(await did()).toEqual(["apt update", install, install]);
    expect(await waits()).toEqual(LEFT);
    const [log = ""] = await readdir(path.join(work, "home", "logs"));
    expect((await read(`home/logs/${log}`)).match(/^E: Could not get lock /gmu)).toHaveLength(2);
    // One that is free again in time is taken.
    await writeFile(path.join(work, "updating"), `install ${DOWNLOADS} 584\n`);
    expect((await run(`${SERVER}\n${clock()}\ncommand_start`)).out).toContain("ready.\n");
    expect((await waits()).slice(3)).toEqual(["600", "600", "11"]);
  });

  it.each([
    ["os-release", 'ID=ubuntu\nVERSION_ID="20.04"\n', /Ubuntu 22.04 or later, or Debian 12/],
    ["os-release", "ID=fedora\nVERSION_ID=43\n", /Ubuntu 22.04 or later, or Debian 12/],
    ["os-release", "ID=debian\n", /Ubuntu 22.04 or later, or Debian 12/],
    ["architecture", "armhf\n", /64-bit/],
    ["meminfo", "MemTotal: 4030000 kB\n", /too little memory. It needs 6 GB/],
    ["free", "12000000", /disk is too full. It needs 12 GB/],
    ["date", "Thu, 01 Jan 2026 00:00:00 GMT", /clock is wrong/],
    ["date", "", /GitHub can't be reached/],
    ["no-apt", "", /Docker could not be installed\. .*-start\.log says why/],
    ["newest", "https://github.com/ZayinSoftware/Ekklesia/releases", /no release yet/],
    ["newest", "https://github.com/ZayinSoftware/Ekklesia/releases/tag/v1.0;id", /no release yet/],
    ["newest", "https://github.example/ZayinSoftware/Ekklesia/releases/tag/v9.0.0", /no release/],
  ])("stops at what can't work, in one sentence (%s: %j)", async (file, text, sentence) => {
    await writeFile(path.join(work, file), text);
    expect(await refusal()).toMatch(sentence);
  });

  it("never replaces a Docker that can't be used", async () => {
    await writeFile(path.join(work, "docker"), "/snap/bin/docker\n");
    expect(await refusal()).toContain("the snap");
    await writeFile(path.join(work, "docker"), "/usr/bin/docker\n");
    await writeFile(path.join(work, "compose"), "2.20.2\n");
    expect(await refusal()).toContain("too old");
    await writeFile(path.join(work, "compose"), "2.40.3\n");
    await writeFile(path.join(work, "no-buildx"), "");
    expect(await refusal()).toContain("buildx");
    await writeFile(path.join(work, "docker-off"), "");
    expect(await refusal()).toContain("isn't running");
    expect(await did()).toEqual([]);
  });

  it("opens nothing of a release that did not verify", async () => {
    await installer('echo "ekklesia-install: release v0.2.12 was refused."', "exit 1");
    const { code, err, out } = await start();
    expect(code).toBe(1);
    expect(err).toContain("Version 0.2.12 could not be verified");
    expect(out).not.toContain("opened");
    const [log = ""] = await readdir(path.join(work, "home", "logs"));
    expect(await read(`home/logs/${log}`)).toContain("was refused");
  });

  it("goes on with the version a setup was begun with, without asking anything of the network", async () => {
    const before = path.join(work, "opt", "0.2.11", "deploy");
    await mkdir(before, { recursive: true });
    await writeFile(path.join(before, "ekklesia-setup"), '#!/bin/bash\necho "the old one: $*"\n', {
      mode: 0o755,
    });
    await writeFile(path.join(work, "home", "checkout"), `${path.dirname(before)}\n`);
    await writeFile(path.join(work, "home", "release"), "0.2.11\n");
    await mkdir(path.join(work, "installations", "main"));
    await writeFile(path.join(work, "installations", "main", ".ekklesia-installation"), "");
    await state("stage=account");
    expect((await start()).out).toBe("the old one: open --release 0.2.11\n");
    expect(await did()).toEqual([]);
    // Development builds have no version. What was only looked at goes to the newest.
    await rm(path.join(work, "home", "release"));
    expect((await start()).out).toBe("the old one: open --development\n");
    await rm(path.join(work, "installations", "main"), { recursive: true });
    await state("stage=start");
    expect((await start()).out).toContain("opened open --release 0.2.12");
  });

  describe("on a server that has its installation", () => {
    const has = async (name: string) => {
      await mkdir(path.join(work, "installations", name));
      await writeFile(path.join(work, "installations", name, ".ekklesia-installation"), "");
    };
    const done = (...composition: string[]) =>
      `${FINISHED}\nmkdir -p "$etc_directory"; printf '%s\\n' ${composition.join(" ")} >"$etc_directory/composition"\n`;

    it("leaves one alone that is not done, or is not the only one", async () => {
      await has("trial");
      expect(await refusal()).toContain("Finish it there");
      await has("main");
      expect(await refusal()).toContain("more than one installation");
      expect(await did()).toEqual([]);
    });

    it("opens one that is done with the version it runs, whoever installed it", async () => {
      await has("main");
      await writeFile(path.join(work, "home", "release"), "0.2.12\n");
      for (const stage of ["stage=ready", "stage=moved", "stage=stopped\njob=move"]) {
        await state(stage);
        await rm(path.join(work, "opt"), { force: true, recursive: true });
        const early = stage === "stage=ready";
        const opened = await run(
          `${SERVER}\n${done("kind=release", "version=0.2.13", `installed-as-prerelease=${early}`)}\ncommand_start`,
        );
        expect(opened.out, opened.err).toContain("opened open --release 0.2.13\n");
        expect(opened.out.includes("an early version")).toBe(early);
        expect(await read("installer-arguments")).toBe(
          `verify-release --release 0.2.13 --answers ${work}/home/verify.answers --into ${work}/opt/0.2.13\n`,
        );
        // One that was agreed to when it was installed, and no other.
        expect(await read("home/verify.answers")).toBe(`PRERELEASE=${early ? "yes" : "no"}\n`);
      }
      // Nothing of the server was looked at, or added to.
      expect(await did()).toEqual([]);
    });

    it("opens a development build from the checkout it was made from, and from no other", async () => {
      await has("main");
      const deploy = path.join(work, "source", "deploy");
      await mkdir(deploy, { recursive: true });
      await writeFile(path.join(deploy, "ekklesia-setup"), '#!/bin/bash\necho "its own: $*"\n', {
        mode: 0o755,
      });
      const from = `git() { echo 0123abcd; }; printf 'installer=%s\\n' "${deploy}/ekklesia-install" >"$etc_directory/installed-with"`;
      const opened = await run(
        `${SERVER}\n${done("kind=development", "revision=0123abcd")}\n${from}\ncommand_start`,
      );
      expect(opened.out, opened.err).toBe("its own: open --development\n");
      const other = await run(
        `${SERVER}\n${done("kind=development", "revision=99999999")}\n${from}\ncommand_start`,
      );
      expect(other.code).toBe(1);
      expect(other.err).toContain("the checkout it was made from isn't there any more");
      // For the Dashboard, only one that is root's alone, before anything in it is used, by Git too.
      const asked = (alone: string) =>
        run(
          `${SERVER}\n${done("kind=development", "revision=0123abcd")}\n${from}\ngit() { echo git >>"$WORK/used"; echo 0123abcd; }; root_alone() { [[ "$1" == "${path.dirname(deploy)}" ]] && ${alone}; }\nsetup_open_finished --tell x`,
        );
      expect((await asked("true")).out).toBe("its own: open --development --tell x\n");
      await rm(path.join(work, "used"));
      const refused = await asked("false");
      expect(refused.code).toBe(1);
      expect(refused.out).not.toContain("its own");
      expect(refused.err).toContain("isn't root's alone");
      expect(await read("used")).toBe("");
    });
  });

  it("is all there before any of it runs, and fetches main and nothing else", async () => {
    const line = await readFile(path.join(checkout, "setup"), "utf8");
    const said = (text: string) =>
      new Promise<string>((resolve) => {
        const child = execFile(
          "/bin/bash",
          ["-s"],
          { env: { PATH: path.join(work, "bin") } },
          (_error, out, err) => resolve(`${out}${err}`),
        );
        child.stdin?.end(text);
      });
    expect(await said(line)).toContain("Run this as root");
    // A download that was cut off, wherever that was, gets nowhere.
    const last = line.lastIndexOf('setup "$@"');
    const cuts = Array.from({ length: 24 }, (_, part) => line.slice(0, (last * (part + 1)) / 24));
    for (const words of await Promise.all(cuts.map(said))) {
      expect(words).not.toContain("Run this as root");
    }
    expect(line).toContain("-c protocol.allow=never -c protocol.https.allow=always");
    expect(line).toContain("from=https://github.com/ZayinSoftware/Ekklesia.git ");
    expect(await did()).toEqual([]);
  });

  it("gets Git first, and waits for that too while a new server updates itself", async () => {
    const line = (await readFile(path.join(checkout, "setup"), "utf8")).replace(
      "home=/opt/ekklesia ",
      `home=${work}/opt `,
    );
    for (const [name, does] of [
      ["id", "echo 0"],
      ["dpkg-query", `[[ "\${*: -1}" != git ]] && echo installed`],
      ["git", `mkdir "\${*: -1}/deploy"; cp "${work}/bin/start" "\${*: -1}/deploy/ekklesia-setup"`],
      ["start", 'echo "started: $*"'],
    ] as const) {
      await writeFile(path.join(work, "bin", name), `#!/bin/bash\n${does}\n`, { mode: 0o755 });
    }
    const paste = (before = "") =>
      new Promise<{ code: number; err: string; out: string }>((resolve) => {
        const child = execFile(
          "/bin/bash",
          ["-s", "--", "--development"],
          { env: { PATH: `${path.join(work, "bin")}:${process.env.PATH}` } },
          (error, out, err) => resolve({ code: error ? 1 : 0, err, out }),
        );
        child.stdin?.end(`${before}\n${line}`);
      });
    await writeFile(path.join(work, "updating"), `${LISTS} 0\n${LISTS} 0\n`);
    expect(await paste()).toEqual({
      code: 0,
      err: "",
      out: "This server is updating itself. Setup goes on after that.\nstarted: start --development\n",
    });
    expect(await did()).toEqual([
      "apt update",
      "sleep 5",
      "apt update",
      "sleep 5",
      "apt update",
      "apt install --yes --no-remove git",
    ]);
    // 10 minutes for the install, and no longer. The last thing that apt said is said.
    await rm(path.join(work, "waits"));
    await writeFile(path.join(work, "updating"), ONE_LOCK_AFTER_ANOTHER);
    expect(await paste(clock())).toEqual({
      code: 1,
      err: "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 864 (apt-get)\nWhat this server is missing could not be installed: git.\n",
      out: "This server is updating itself. Setup goes on after that.\n",
    });
    expect(await waits()).toEqual(LEFT);
    await rm(path.join(work, "did"));
    // What waiting doesn't help with is said at once.
    await writeFile(path.join(work, "no-apt"), "");
    expect(await paste()).toEqual({
      code: 1,
      err: "E: no network\nWhat this server is missing could not be installed: git.\n",
      out: "",
    });
    expect(await did()).toEqual(["apt update"]);
  });
});

describe("opening", () => {
  /** This server's own side, which these tests are not about. */
  const SERVER = `
setup_listening() { :; }
ip() { echo "192.0.2.1 via 192.168.1.1 dev eth0 src 192.168.1.20 uid 0"; }
git() { [[ "$*" != *rev-parse* ]] || echo 0123456789abcdef; }
`;
  const open = (...options: string[]) => run(`${SERVER}\ncommand_open ${options.join(" ")}`);

  it("says where, with a new code, and never leaves the code where others can read it", async () => {
    await rm(path.join(work, "home", "address"));
    const { err, out } = await open("--release", "0.2.12");
    expect(err).toBe("");
    const code = /^ {2}Code {2}([A-Z2-7]{4}-[A-Z2-7]{4})$/mu.exec(out)?.[1]?.replace("-", "") ?? "";
    expect(out.split("\n")).toEqual([
      "Opening setup ... done.",
      "",
      "Open this on a phone or computer here:",
      "",
      "  https://zayinsoftware.github.io/Ekklesia/#192.168.1.20",
      `  Code  ${code.slice(0, 4)}-${code.slice(4)}`,
      "",
      "Use a phone or computer on the church's network. The code works for 60 minutes.",
      "",
    ]);
    expect(JSON.parse(await read("run/connector.json"))).toEqual({ code, page: "0.2.12" });
    expect((await stat(path.join(work, "run", "connector.json"))).mode & 0o777).toBe(0o600);
    // The connector may reach the door, and list nothing in it.
    expect(await read("groups")).toBe(`60788 ${work}/run/door\n`);
    expect((await stat(path.join(work, "run", "door"))).mode & 0o777).toBe(0o710);
    // Until a browser has paired, one that fails stays down: each start would be five more tries.
    expect(await read("units/ekklesia-setup-connector.service")).not.toContain("Restart=");
    await rm(path.join(work, "run", "connector.json"));
    expect(await everything()).not.toContain(code);
    expect(await read("home/checkout")).toBe(`${checkout}\n`);
  });

  it("again ends the access of the browser before, and leaves work under way alone", async () => {
    await open("--release", "0.2.12");
    await ask(TRIAL);
    await ask({ ask: "paired", registration: "a-B_9", setup: "Zz0" });
    await writeFile(path.join(work, "work-unit"), "activating\n");
    expect((await open("--release", "0.2.12")).out).toContain("  Code  ");
    expect(await read("home/pairing")).toBe("");
    expect(await readdir(path.join(work, "system"))).toEqual([]);
    expect(await read("run/connector.json")).not.toContain("a-B_9");
    expect(await shown()).toMatchObject({ job: "install", stage: "working" });
    expect(await read("run/job")).toBe("install\n");
    // Another version's setup would answer for this one's work.
    await writeFile(path.join(work, "home", "checkout"), "/opt/ekklesia/0.2.11\n");
    expect(await open("--release", "0.2.12")).toMatchObject({ code: 1, out: "" });
  });

  it("for the Dashboard tells it the link and the code, until somebody has used them", async () => {
    const told = path.join(work, "state", "setup", "told");
    await mkdir(told, { recursive: true });
    await writeFile(path.join(told, "ready"), "yes\n");
    const id = "0123456789abcdef0123456789abcdef";
    const tell = async () => {
      const { err, out } = await open("--release", "0.2.12", "--tell", id);
      expect(err).toBe("");
      const { code } = JSON.parse(await read("run/connector.json"));
      // Its log is kept, so the code isn't in it.
      expect(out).toBe("Opening setup ... done.\n");
      expect(JSON.parse(await read(`state/setup/told/${id}`))).toEqual({
        address: "https://zayinsoftware.github.io/Ekklesia/#192.168.1.20",
        code,
      });
      expect((await stat(path.join(told, id))).mode & 0o777).toBe(0o640);
    };
    await tell();
    await ask({ ask: "paired", registration: "a-B_9", setup: "Zz0" });
    expect(await readdir(told)).toEqual(["ready"]);
    await tell();
    expect((await run("command_close")).code).toBe(0);
    expect(await readdir(told)).toEqual(["ready"]);
  });

  it("builds its program in a builder of its own, and leaves nothing of that", async () => {
    const own = `${SERVER}
docker() {
  case "$1 \${2-}" in
  # Each came a day before this server started.
  "image inspect")
    grep -qxF -- "\${!#}" "$WORK/images" 2>/dev/null || return 1
    [[ "$*" != *LastTagTime* ]] || echo "$(($(server_started) - 86400))"
    return ;;
  "version "*) return 0 ;;
  # Looking is no work, nor is finding out that this is the server's own.
  "volume ls") return 0 ;;
  "info "*) echo "the-docker-here $WORK/docker"; return ;;
  "volume create") mkdir -p "$WORK/docker/volumes/$3"; return ;;
  "volume rm") [[ "$3" != ekklesia-here-* ]] || { rmdir "$WORK/docker/volumes/$3"; return; } ;;
  esac
  printf 'docker %s\\n' "$*" >>"$WORK/did"
  # The name is written down by then, for whoever comes after a power cut.
  [[ "$1 $2" != "buildx create" ]] || cp "$WORK/home/builder" "$WORK/written"
  [[ "$1 $2" != "buildx build" ]] || { cat >/dev/null; [[ ! -f "$WORK/no-build" ]]; }
}
etc_root="$WORK/etc" image_tag=""
command_open --development`;
    const images = (...names: string[]) =>
      writeFile(path.join(work, "images"), names.map((name) => `${name}\n`).join(""));
    const builds = async () => {
      const lines = (await did()).filter((line) =>
        /^docker (?:buildx|rm|volume|image|builder)/u.test(line),
      );
      await rm(path.join(work, "did"), { force: true });
      return lines.filter((line) => !line.startsWith("docker rm --force ekklesia-setup"));
    };
    /** What is done with the builder that is written down. */
    const gone = (name: string) => [
      `docker rm --force buildx_buildkit_${name}0`,
      `docker volume rm buildx_buildkit_${name}0_state`,
    ];
    const image = "ekklesia-setup:0123456789ab";
    const { code, err, out } = await run(own);
    expect(code, err).toBe(0);
    expect(out).toMatch(/^Opening setup \.\.\. done\.\n/u);
    const name = (await read("written")).trim();
    expect(name).toMatch(/^ekklesia-setup-[0-9a-f]{16}$/u);
    const [create, build, ...after] = await builds();
    expect(create).toMatch(
      new RegExp(
        `^docker buildx create --name ${name} --driver docker-container --driver-opt image=moby/buildkit:\\S+@sha256:[0-9a-f]{64}$`,
        "u",
      ),
    );
    expect(build).toContain(`docker buildx build --builder ${name} --load `);
    expect(build).toContain(` --tag ${image} -`);
    expect(after).toEqual(gone(name));
    const home = () => readdir(path.join(work, "home"));
    const left = /^(?:docker-work|builder|buildx)$/u;
    expect((await home()).filter((file) => left.test(file))).toEqual([]);

    // It is there already.
    await images(image);
    expect((await run(own)).code).toBe(0);
    expect(await builds()).toEqual([]);

    // The power failed while it was built. Its image and its builder are made again, and what others have
    // there stays: Docker's own builder and what it keeps, and an image that nobody knows the owner of.
    const before = "ekklesia-setup-0123456789abcdef";
    await images(image, "somebody/website:latest", "postgres:18");
    await writeFile(
      path.join(work, "home", "docker-work"),
      `the-start-before 1800000000 the-docker-here\n${image}\n`,
    );
    await writeFile(path.join(work, "home", "builder"), `${before}\n`);
    expect((await run(own)).code).toBe(0);
    expect(await builds()).toEqual([...gone(before), `docker image rm ${image}`]);

    // One that can't be built leaves nothing either, and a name that setup didn't make is left alone.
    await images();
    await writeFile(path.join(work, "no-build"), "");
    await writeFile(path.join(work, "home", "builder"), "somebodys-builder\n");
    expect(await run(own)).toMatchObject({
      code: 1,
      err: expect.stringContaining("Setup could not be built."),
    });
    const last = (await read("written")).trim();
    expect(last).not.toBe(name);
    expect((await builds()).filter((line) => !line.startsWith("docker buildx"))).toEqual(
      gone(last),
    );
    expect((await home()).filter((file) => left.test(file))).toEqual([]);
  });

  it("is opened by one at a time: the next waits, and leaves the first one's builder alone", async () => {
    const script = `${SERVER}
say() { printf '%s\\n' "$*" | tee -a "$WORK/said"; }
docker() {
  case "$1 \${2-}" in
  "image inspect") grep -qxF -- "$3" "$WORK/images" 2>/dev/null; return ;;
  "version "* | "volume ls") return 0 ;;
  esac
  printf 'docker %s\\n' "$*" >>"$WORK/did"
  [[ "$1 $2" == "buildx build" ]] || return 0
  cat >/dev/null
  until [[ -f "$WORK/go" ]]; do sleep 0.05; done
  cp "$WORK/home/builder" "$WORK/written"
  echo "docker built" >>"$WORK/did"
  echo ekklesia-setup:0123456789ab >>"$WORK/images"
}
etc_root="$WORK/etc" image_tag=""
command_open --development`;
    const until = (text: string, file: string) =>
      expect.poll(() => read(file), { interval: 20, timeout: 20_000 }).toContain(text);
    const first = run(script);
    await until("buildx build", "did");
    const second = run(script);
    await until("Setup is being opened already.", "said");
    await writeFile(path.join(work, "go"), "");
    for (const { code, err } of await Promise.all([first, second])) expect(code, err).toBe(0);
    const name = (await read("written")).trim();
    const lines = (await did()).filter((line) =>
      /^docker (?:buildx|built|volume|rm .*buildx)/u.test(line),
    );
    expect(lines.map((line) => line.split(" --driver")[0]?.split(" --load")[0])).toEqual([
      `docker buildx create --name ${name}`,
      `docker buildx build --builder ${name}`,
      "docker built",
      `docker rm --force buildx_buildkit_${name}0`,
      `docker volume rm buildx_buildkit_${name}0_state`,
    ]);
  });

  it("is for a development build under the page of main", async () => {
    await open("--release", "0.2.12");
    expect(await shown()).toEqual({ stage: "start" });
    await open("--development");
    expect(JSON.parse(await read("run/connector.json")).page).toBe("main");
    expect(await read("home/release")).toBe("");
    expect(await shown()).toEqual({ anywhere: true, stage: "start" });
  });
});

describe("after this server started again", () => {
  const PAIRED = { ask: "paired", registration: "a-B_9", setup: "Zz0" };
  const BACK = '{"registration":"a-B_9","setup":"Zz0"}';
  const AGAIN = "ekklesia-setup-again.service";
  const unit = (name: string) => read(`units/${name}`);
  /** This server: its address is there, and the connector listens as soon as it is started. */
  const SERVER = `
setup_listening() { :; }
ip() { [[ "$*" == "-4 -oneline address show to 192.168.1.20" ]] && cat "$WORK/addresses" 2>/dev/null || echo eth0; }
sleep() { printf 'eth0\n' >"$WORK/addresses"; }
`;
  /** What a restart leaves: the disk. */
  const restart = async () => {
    await rm(path.join(work, "run"), { force: true, recursive: true });
    await rm(path.join(work, "units"), { force: true, recursive: true });
    await mkdir(path.join(work, "units"));
    await rm(path.join(work, "did"), { force: true });
    return run(`${SERVER}\ncommand_resume`);
  };

  it("keeps the paired browser's way back, and no code, and starts with the server", async () => {
    await writeFile(
      path.join(work, "run", "connector.json"),
      '{"code":"R3HNV6EC","page":"0.2.12"}\n',
    );
    expect(await ask(PAIRED)).toEqual({ ok: true });
    expect(await read("home/pairing")).toBe(`${BACK}\n`);
    expect((await stat(path.join(work, "home", "pairing"))).mode & 0o777).toBe(0o600);
    // Started again by itself from now on, which with a code would have been five more tries each time.
    expect(await read("run/connector.json")).toBe(`{"back":${BACK},"page":"0.2.12"}\n`);
    expect(await unit("ekklesia-setup-connector.service")).toContain("\nRestart=on-failure\n");
    expect(await read(`system/${AGAIN}`)).toContain(`/deploy/ekklesia-setup resume\n`);
    expect(await did()).toEqual(["systemctl daemon-reload", `systemctl --quiet enable ${AGAIN}`]);
    expect(await everything()).not.toContain("R3HNV6EC");
  });

  it("comes back for that browser alone, and goes on with the installation", async () => {
    await ask(PAIRED);
    await ask(TRIAL);
    const result = await restart();
    expect(result.code, result.err).toBe(0);
    expect(await read("run/connector.json")).toBe(`{"back":${BACK},"page":"0.2.12"}\n`);
    expect(await unit("ekklesia-setup-connector.service")).toContain(
      "--publish 192.168.1.20:8443:8443/udp",
    );
    expect(await did()).toEqual([
      "systemctl daemon-reload",
      "systemctl start ekklesia-setup.socket ekklesia-setup-connector.service ekklesia-setup-rest.timer",
      "systemctl reset-failed ekklesia-setup-work.service",
      START,
    ]);
    expect(await shown()).toMatchObject({ job: "install", stage: "working" });
    expect(await read("run/job")).toBe("install\n");
  });

  it("asks for the account's password again, unless the account is there", async () => {
    await ask(PAIRED);
    await mkdir(path.join(work, "etc"));
    await writeFile(path.join(work, "etc", "first-use"), "owner-email=later\n");
    await state("stage=working", "job=account");
    await restart();
    expect(await shown()).toEqual({ stage: "account" });
    expect(await did()).not.toContain(START);

    await writeFile(path.join(work, "etc", "first-use"), "owner-email=pat@example.org\n");
    await state("stage=working", "job=account");
    await restart();
    expect(await shown()).toEqual({ job: "install", stage: "working" });
    expect(await did()).toContain(START);
  });

  it("leaves what had stopped, and waits for the network", async () => {
    await ask(PAIRED);
    await state("stage=stopped", "job=install", "problem=place");
    await writeFile(path.join(work, "addresses"), "");
    expect((await restart()).code).toBe(0);
    expect(await shown()).toEqual({ job: "install", problem: "place", stage: "stopped" });
    expect(await did()).not.toContain(START);
  });

  it("stays closed when no browser had paired, and leaves an open one alone", async () => {
    await run("command_resume");
    expect(await did()).toEqual([]);
    expect((await restart()).code).toBe(0);
    expect(await did()).toEqual([]);
    expect(await readdir(work)).not.toContain("run");
  });

  it("ends a day after the browser's last use, however often the server restarts", async () => {
    await ask(PAIRED);
    await ask(TRIAL);
    const used = path.join(work, "home", "used");
    const hours = async () => (Date.now() - (await stat(used)).mtimeMs) / 3_600_000;
    const ago = (count: number) => new Date(Date.now() - count * 3_600_000);
    await utimes(used, ago(23), ago(23));
    expect((await restart()).code).toBe(0);
    expect(await did()).toContain(START);
    // Coming back was not a use.
    expect(await hours()).toBeGreaterThan(22);
    await utimes(used, ago(25), ago(25));
    const late = await restart();
    expect(late.code, late.err).toBe(0);
    expect(await did()).not.toContain(START);
    expect(await read("home/pairing")).toBe("");
    expect(await readdir(path.join(work, "system"))).toEqual([]);
    expect(await readdir(work)).not.toContain("run");
    // What was answered stays for whoever runs the line again.
    expect(await kept()).toEqual(["answers", "state"]);
  });

  it("is over once setup has closed", async () => {
    await ask(PAIRED);
    expect((await run("command_close")).code).toBe(0);
    expect(await readdir(path.join(work, "system"))).toEqual([]);
    expect(await read("home/pairing")).toBe("");
  });
});

describe("closing", () => {
  it("removes every unit and secret, and keeps an unfinished setup's answers", async () => {
    for (const unit of [
      "ekklesia-setup.socket",
      "ekklesia-setup@.service",
      "ekklesia-setup-connector.service",
      "ekklesia-setup-work.service",
      "ekklesia-setup-rest.timer",
      "ekklesia-setup-rest.service",
      "someone-elses.service",
    ]) {
      await writeFile(path.join(work, "units", unit), "");
    }
    await ask(TRIAL);
    const result = await run("command_close");
    expect(result.code, result.err).toBe(0);
    expect(await readdir(path.join(work, "units"))).toEqual(["someone-elses.service"]);
    expect((await did()).slice(2)).toEqual([
      "systemctl stop ekklesia-setup-connector.service ekklesia-setup.socket ekklesia-setup-rest.timer",
      "systemctl --quiet disable ekklesia-setup-again.service",
      "systemctl daemon-reload",
    ]);
    expect(await kept()).toEqual(["answers", "state"]);
    expect(await readdir(work)).not.toContain("run");
  });

  it("keeps the server's own updates from restarting its work, until it closes", async () => {
    // A server without Ubuntu's restarts after an update.
    expect((await run("setup_not_restarted")).code).toBe(0);
    expect(await readdir(work)).not.toContain("restarts");

    await mkdir(path.join(work, "restarts"));
    await writeFile(path.join(work, "restarts", "someone-elses.conf"), "");
    const result = await run("setup_not_restarted");
    expect(result.code, result.err).toBe(0);
    expect(await read("restarts/ekklesia-setup.conf")).toContain(
      "\n$nrconf{override_rc}{qr(^ekklesia-)} = 0;\n",
    );
    expect((await run("command_close")).code).toBe(0);
    expect(await readdir(path.join(work, "restarts"))).toEqual(["someone-elses.conf"]);
  });

  it("stops a request that takes its time, before anything is removed", async () => {
    // The lock is free only once the requests were stopped.
    const held = 'flock() { grep -q "ekklesia-setup@" "$WORK/did"; }';
    expect((await run(`${held}; command_close`)).code).toBe(0);
    expect(await did()).toContain("systemctl stop ekklesia-setup@*.service");
    expect(await readdir(work)).not.toContain("run");
    await mkdir(path.join(work, "run"));
    const stuck = await run("flock() { return 1; }; command_close");
    expect(stuck.code).toBe(1);
    expect(stuck.err).toContain("still at work");
    expect(await readdir(work)).toContain("run");
  });

  it("is the end of a request that waited for its turn meanwhile", async () => {
    const closed = 'flock() { rm -r "$WORK/run"; }';
    const { out } = await run(`${closed}; command_request`, `${JSON.stringify(TRIAL)}\n`);
    expect(JSON.parse(out)).toEqual({ ok: false, problem: "busy" });
    expect(await did()).toEqual([]);
    expect(await readdir(path.join(work, "home"))).not.toContain("answers");
    expect(await readdir(work)).not.toContain("run");
  });

  it("leaves work under way alone, and what it needs", async () => {
    await writeFile(path.join(work, "units", "ekklesia-setup-work.service"), "");
    await writeFile(path.join(work, "work-unit"), "activating\n");
    expect((await run("command_close")).code).toBe(0);
    expect(await readdir(path.join(work, "units"))).toHaveLength(1);
    expect(await readdir(work)).toContain("run");
  });

  it("happens by itself after a day without use, never sooner and never during work", async () => {
    const closed = async () => {
      expect((await run("command_rest")).code).toBe(0);
      return !(await readdir(work)).includes("run");
    };
    const used = path.join(work, "home", "used");
    await writeFile(used, "");
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
    await utimes(used, ago(23), ago(23));
    expect(await closed()).toBe(false);
    await utimes(used, ago(25), ago(25));
    await writeFile(path.join(work, "work-unit"), "active\n");
    expect(await closed()).toBe(false);
    await rm(path.join(work, "work-unit"));
    expect(await closed()).toBe(true);
  });

  it("starts over at a request, which is use", async () => {
    const used = path.join(work, "home", "used");
    const before = new Date(Date.now() - 90_000_000);
    await writeFile(used, "");
    await utimes(used, before, before);
    await ask(TRIAL);
    expect((await stat(used)).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe("what the installer takes from the page", () => {
  /** Whose address the first account has, over the runs of one installation. */
  const OWNER = `
umask 077; mkdir -p "$etc_directory"; answers[PASSWORD_BREACH_CHECK]=off
PATH="$WORK/bin:$PATH"
database_state() { cat "$WORK/bootstrap" 2>/dev/null || echo none; }
breach_check_notice() { :; }
exec {lock_fd}</dev/null
write_file() { cat >"$1"; }
owner_step() { answers[OWNER_EMAIL]="$1"; resolve_first_use; write_first_use; act_owner; printf 'pending=%s\\n' "$owner_pending"; }
`;
  beforeEach(async () => {
    await mkdir(path.join(work, "bin"));
    const account = `printf 'account %s\\n' "\${*: -1}" >>"${work}/did"`;
    await writeFile(
      path.join(work, "bin", "docker"),
      `#!/bin/bash\n${account}\nexit "$(cat "${work}/refuses" 2>/dev/null || echo 0)"\n`,
      { mode: 0o755 },
    );
  });
  const recorded = async () => /^owner-email=(.*)$/mu.exec(await read("etc/first-use"))?.[1];

  it("is the first account's address last of all, and only one that has its account", async () => {
    const first = await run(`${OWNER}\nowner_step later`);
    expect(first.out, first.err).toContain("pending=1");
    expect(await did()).toEqual([]);
    expect(await recorded()).toBe("later");

    // The password was refused, so there is no account: the address is not kept, and may change.
    await writeFile(path.join(work, "refuses"), "4");
    expect((await run(`${OWNER}\nowner_step pat@example.og`)).code).not.toBe(0);
    expect(await recorded()).toBe("later");
    await rm(path.join(work, "refuses"));
    const made = await run(`${OWNER}\nowner_step pat@example.org`);
    expect(made.out, made.err).toContain("pending=0");
    expect(await did()).toEqual(["account pat@example.og", "account pat@example.org"]);
    expect(await recorded()).toBe("pat@example.org");

    // From then on it is the record it always was.
    await writeFile(path.join(work, "bootstrap"), "completed");
    expect((await run(`${OWNER}\nowner_step later`)).code).toBe(0);
    expect(await recorded()).toBe("pat@example.org");
    const other = await run(`${OWNER}\nowner_step chris@example.org`);
    expect(other.code).not.toBe(0);
    expect(other.err).toContain("OWNER_EMAIL differs from the address");
  });

  it("records the address of an account made just before a run was stopped", async () => {
    await run(`${OWNER}\nowner_step later`);
    await writeFile(path.join(work, "bootstrap"), "completed");
    await run(`${OWNER}\nowner_step pat@example.org`);
    expect(await did()).toEqual([]);
    expect(await recorded()).toBe("pat@example.org");
  });

  it("knows the same requests as the page and the connector", async () => {
    const source = await readFile(
      path.join(checkout, "packages", "setup-link", "src", "requests.ts"),
      "utf8",
    );
    const list = /^const REQUESTS[^=]*= \{\n(.*?)^\};/msu.exec(source)?.[1] ?? "";
    const names = Array.from(
      list.matchAll(/^ {2}"?([a-z-]+)"?: (?:\{|[A-Z])/gmu),
      (match) => match[1],
    );
    expect(names).toContain("reach");
    // And one that no page can make: the connector's own.
    expect((await run('printf "%s" "$REQUESTS"')).out.split(" ").sort()).toEqual(
      ["paired", ...names].sort(),
    );
  });

  it("has a place in the page's progress for each of the installer's steps, in their order", async () => {
    const source = await readFile(
      path.join(checkout, "surfaces", "setup", "src", "progress.ts"),
      "utf8",
    );
    const list = /^const STEPS[^=]*= \[\n(.*?)^\];/msu.exec(source)?.[1] ?? "";
    const names = [...list.matchAll(/^ {2}\["([a-z-]+)", /gmu)].map(([, name]) => name);
    expect((await run('printf "%s" "${STEPS[*]}"')).out.split(" ")).toEqual(names);
  });

  it("is Docker Compose as Docker or Ubuntu packages it, from 2.24 on", async () => {
    const supported = async (version: string) =>
      (await run(`compose_version_supported "${version}"`)).code === 0;
    for (const version of ["2.24.0", "v2.40.3", "2.40.3+ds1-0ubuntu1~24.04.1", "5.0.0-rc.1"]) {
      expect(await supported(version), version).toBe(true);
    }
    for (const version of ["2.23.3", "1.29.2", "", "2.40.3; id", "~2.40.3"]) {
      expect(await supported(version), version).toBe(false);
    }
  });
});
