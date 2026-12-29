import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  await writeFile(path.join(work, "run", "address"), "192.168.1.20\n");
  await writeFile(path.join(work, "run", "image"), "ekklesia-setup:test\n");
  await writeFile(path.join(work, "run", "release"), "0.2.12\n");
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
setup_run="$WORK/run" setup_home="$WORK/home" setup_units="$WORK/units"
setup_installer="$WORK/ekklesia-install"
require_root() { :; }
chown() { :; }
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
  esac
  case "$1 \${*: -1}" in
  run*/read-request.js) node "$checkout/apps/setup/src/read-request.ts" ;;
  # The kit's page is a list of its values here, in place of a PDF.
  run*/write-kit.js) node -e '
    const words = require("node:fs").readFileSync(0, "utf8").split("\\0").slice(0, -1);
    const pdf = Buffer.from(JSON.stringify(words)).toString("base64");
    console.log(JSON.stringify({ byHand: [], number: 1, pdf }));' ;;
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
# The installation these tests have: what its records say, in one file.
resolve_setup_instance() { etc_directory="$WORK/etc" state_directory="$WORK/state" instance=main lock_file="$WORK/lock"; }
recorded_network() { marker_get "$WORK/network" "$1"; }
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
getent() { [[ "$2" == *.example.org || "$2" =~ ^[0-9.]+$ ]]; }
timeout() {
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
  printf '1 1 0:1 / %s rw - cifs %s rw,vers=3.1.1,%s\n' "\${*: -1}" "\${*: -2:1}" \
    "$(cat "$WORK/transport" 2>/dev/null || echo seal,x)" >"$WORK/mountinfo"
}
umount() { rm "$WORK/mountinfo"; }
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
    expect(await readdir(path.join(work, "home"))).toEqual(["state"]);
    expect(await did()).toEqual([]);
  });

  describe("to be opened from anywhere through Cloudflare", () => {
    const OPENS = `zone gracechurch.example ${ZONE} ${ACCOUNT}\nzone other-church.example ${"f".repeat(32)} ${ACCOUNT}\n`;
    const APP = { ask: "reach", name: "app", reach: "cloudflare", zone: "gracechurch.example" };
    const says = (what: string, file = "cloudflare") => writeFile(path.join(work, file), what);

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
        "COMPOSITION=release",
        "CONFIRM_MIGRATIONS=yes",
        "HOSTNAME=app.gracechurch.example",
        "INSTANCE=main",
        "OWNER_EMAIL=later",
        "PASSWORD_BREACH_CHECK=off",
        "PRIVATE=no",
        "PROXY=tunnel",
        "PUBLIC_HOSTNAMES=app.gracechurch.example app-files.gracechurch.example",
        "RELEASE=0.2.12",
        "STORAGE_HOSTNAME=app-files.gracechurch.example",
        "TUNNEL=managed",
      ]);
      expect(await shown()).toEqual({
        address: "https://app.gracechurch.example",
        reach: "cloudflare",
        stage: "backups",
      });
      // Another choice forgets the key.
      expect(await ask(CHURCH)).toEqual({ ok: true });
      expect((await readdir(path.join(work, "home"))).sort()).toEqual(["answers", "state"]);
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
      expect((await readdir(path.join(work, "home"))).sort()).toEqual(["answers", "logs", "state"]);
      expect(await read("home/answers")).not.toContain("CLOUDFLARE_API_TOKEN_FILE");
    });
  });

  describe("to be opened from anywhere through the church's router", () => {
    const PORTS = { ...ROUTER, ask: "ports" };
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
        await writeFile(path.join(work, "run", "address"), "192.168.1.20\n");
        await writeFile(path.join(work, "run", "image"), "ekklesia-setup:test\n");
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
        "COMPOSITION=release",
        "CONFIRM_MIGRATIONS=yes",
        "HOSTNAME=app.gracechurch.example",
        "INSTANCE=main",
        "LISTEN_ADDRESS=192.168.1.20",
        "OWNER_EMAIL=later",
        "PASSWORD_BREACH_CHECK=off",
        "PRIVATE=no",
        "PROXY=caddy",
        `PUBLIC_HOSTNAMES=app.gracechurch.example ${FILES}`,
        "RELEASE=0.2.12",
        `STORAGE_HOSTNAME=${FILES}`,
      ]);
      expect(await shown()).toMatchObject({ reach: "router", stage: "backups" });
    });
  });

  it("is refused when it is not the time for it, and changes nothing", async () => {
    const account = { ask: "account", email: "pat@example.org", password: PASSWORD };
    const all = [
      ...[TRIAL, CHURCH, { ask: "storage" }, PLACE, { ask: "no-backups" }, account, { ask: "kit" }],
      ...[{ ask: "kept", last: "AAAA" }, { ask: "code", code: KIT }, { ask: "again" }],
      ...[{ ask: "certificate" }, { ask: "leave" }],
      ...[{ ask: "cloudflare", key: KEY }, ROUTER, { ...ROUTER, ask: "ports" }],
    ];
    for (const [stage, taken] of [
      ["start", ["reach", "cloudflare", "router", "ports"]],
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
    expect(await readdir(path.join(work, "home"))).toEqual(["state"]);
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
    expect(await readdir(path.join(work, "run", "share"))).toEqual([]);
    expect(await read("mountinfo")).toBe("");
    await rm(path.join(work, "login"));
    expect((await everything()).split(PASSWORD)).toHaveLength(2);
    expect(await shown()).toMatchObject({ job: "install", place: "Büro NAS", stage: "working" });
    expect(await did()).toContain(START);
  });

  it("keeps nothing of a place that doesn't work, and says why in a word", async () => {
    await ask(CHURCH);
    const answers = await read("home/answers");
    const says = (text: string) => writeFile(path.join(work, "mount-says"), text);
    const refused = async (problem: string, more = {}) => {
      expect(await ask(PLACE), problem).toEqual({ ok: false, problem, ...more });
      expect(await readdir(path.join(work, "home"))).toEqual(["answers", "state"]);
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
    expect(await readdir(path.join(work, "home"))).toEqual(["answers", "state"]);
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
    expect(await readdir(path.join(work, "home"))).not.toContain("share.credentials");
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
      `(exec {held}>>"$lock_file"; flock "$held"; touch "$WORK/held"; sleep 1; touch "$WORK/task-done") &
       until [[ -e "$WORK/held" ]]; do sleep 0.05; done
       command_work; wait`,
    );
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
      "systemctl daemon-reload",
    ]);
    expect((await readdir(path.join(work, "home"))).sort()).toEqual(["answers", "state"]);
    expect(await readdir(work)).not.toContain("run");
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
    expect(await readdir(path.join(work, "home"))).toEqual(["state"]);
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
    const used = path.join(work, "run", "used");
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
    const used = path.join(work, "run", "used");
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
    const names = Array.from(list.matchAll(/^ {2}"?([a-z-]+)"?: \{/gmu), (match) => match[1]);
    expect(names).toContain("reach");
    expect((await run('printf "%s" "$REQUESTS"')).out.split(" ").sort()).toEqual(names.sort());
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
