import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readRecoveryKitFile } from "@ekklesia/setup-link";
import { chromium, firefox, webkit } from "playwright";

/**
 * Proves the setup page with a real browser and the real connector (ADR 0135 §4), over this
 * computer's own network address:
 *
 *   node scripts/browser-proof.mjs --browser chromium|firefox|webkit [--image <connector image>]
 *                                  [--screenshots <directory>]
 *
 * Without `--image` the connector runs as a process of this checkout's build. With it, it runs as the
 * installer will run it: unprivileged, read-only, without capabilities, behind one published port. The
 * installer itself is played by this script, which answers on the connector's socket.
 * `BROWSER_SERVER` is the address of a Playwright server on this computer whose browsers to use (CI's
 * come from Playwright's own image), and `BROWSER_PATH` names an installed browser.
 */
const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repository = path.dirname(path.dirname(here));
const { values: options } = parseArgs({
  options: {
    browser: { default: "chromium", type: "string" },
    image: { type: "string" },
    screenshots: { type: "string" },
  },
});
const CODE = "R3HNV6EC";
/** The first screen of a browser that has paired. */
const PAIRED = "Set up this server";
const RELEASE = "0.2.12";
const address = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
const work = await mkdtemp(path.join(tmpdir(), "setup-proof-"));
const cleanups = [() => rm(work, { force: true, recursive: true })];
let failures = 0;

function expect(what, good, detail = "") {
  console.log(`${good ? "✓" : "✗"} ${what}${good || detail === "" ? "" : `: ${detail}`}`);
  failures += good ? 0 : 1;
}

/** The pages as GitHub Pages serves them: `main`'s in the project's directory, a release's below it. */
async function servePages() {
  const pages = { "": path.join(here, "dist", "page"), [RELEASE]: path.join(work, "release") };
  const built = spawnSync(
    process.execPath,
    [path.join(here, "scripts", "build-page.mjs"), "--out", pages[RELEASE]],
    { env: { ...process.env, SETUP_PAGE: RELEASE }, stdio: ["ignore", "ignore", "inherit"] },
  );
  if (built.status !== 0) {
    throw new Error("The release's page did not build.");
  }
  const types = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript" };
  const answer = async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const match = /^\/Ekklesia\/(?:(\d+\.\d+\.\d+)\/)?([a-z0-9./-]*)$/.exec(pathname);
    if (pathname === "/framed") {
      response.setHeader("content-type", "text/html");
      response.end(`<iframe src="/Ekklesia/#${address}" width="400" height="400"></iframe>`);
      return;
    }
    try {
      const file = path.join(pages[match?.[1] ?? ""], match?.[2] || "index.html");
      const content = await readFile(file);
      response.setHeader("content-type", types[path.extname(file)] ?? "font/woff2");
      response.end(content);
    } catch {
      response.statusCode = 404;
      response.end();
    }
  };
  const listening = (host, port) =>
    new Promise((resolve) => {
      const site = http.createServer(answer);
      site.once("error", () => resolve(undefined));
      site.listen(port, host, () => {
        cleanups.push(() => site.close());
        resolve(site.address().port);
      });
    });
  const port = await listening("127.0.0.1", 0);
  const port6 = await listening("::1", 0);
  return {
    site: `http://127.0.0.1:${port}`,
    // A computer without IPv6 has no such address.
    site6: port6 === undefined ? undefined : `http://[::1]:${port6}`,
  };
}

/**
 * The installer's side of one connector: what it was asked, and how far it says setup is. It has
 * `anywhere` in a development build, which alone can be opened from anywhere yet (ADR 0160 §3).
 */
async function startInstaller(anywhere) {
  const directory = await mkdtemp(path.join(work, "door-"));
  // The connector's container has a user of its own, which has to get in.
  await chmod(directory, 0o755);
  const asked = [];
  const say = async (state) => {
    const file = path.join(directory, "state.json");
    const whole = anywhere ? { ...state, anywhere } : state;
    await writeFile(`${file}.next`, JSON.stringify(whole), { mode: 0o644 });
    await rename(`${file}.next`, file);
  };
  // What was chosen, which every state repeats.
  let chosen = {};
  // How often the web address was looked at.
  let looks = 0;
  const now = (state) => say({ ...chosen, ...state });
  const later = (ms, state) => setTimeout(() => void now(state), ms);
  const answers = {
    account: async ({ password }) => {
      await now({ job: "account", stage: "working" });
      later(
        1500,
        password.startsWith("password")
          ? { problem: "password", stage: "account" }
          : { stage: chosen.place ? "kit" : "ready" },
      );
      return { ok: true };
    },
    again: async () => {
      await now({ job: "install", stage: "working", step: "migrations" });
      later(1500, { stage: "account" });
      return { ok: true };
    },
    backups: async ({ folder, label, password }) => {
      if (password !== "maple orbit tin") {
        return { ok: false, problem: "login" };
      }
      if (folder === "backups") {
        return { ok: false, problem: "folder" };
      }
      chosen = { ...chosen, place: label };
      await now({ job: "install", stage: "working", step: "backup-repositories" });
      later(1500, { stage: "account" });
      return { ok: true };
    },
    // Any certificate: this one is published with the connector.
    certificate: async () => ({
      certificate: await readFile(
        path.join(repository, "apps", "setup", "transport", "transport.crt"),
        "utf8",
      ),
      ok: true,
    }),
    cloudflare: async ({ key }) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return key.endsWith("-wrong")
        ? { ok: false, problem: "key" }
        : { ok: true, zones: ["gracechurch.example"] };
    },
    kept: async ({ last }) => {
      if (last !== KIT.slice(-4)) {
        return { ok: false, problem: "kit" };
      }
      await now({ job: "kit", stage: "working" });
      later(1500, { stage: "ready" });
      return { ok: true };
    },
    kit: async () => ({ kit: kitPage(), ok: true }),
    leave: async () => ({ ok: true }),
    "no-backups": async () => {
      await now({ job: "install", stage: "working", step: "image" });
      later(1500, { stage: "account" });
      return { ok: true };
    },
    paired: async () => ({ ok: true }),
    // The first look finds nothing, the second one name, and the third all of it.
    ports: async () => {
      looks += 1;
      return { ok: true, ports: { 443: looks > 3 ? "ready" : "waiting", 80: "ready" } };
    },
    reach: async ({ address: typed, name, reach, zone }) => {
      if (name === "church") {
        return { ok: false, problem: "name" };
      }
      const names = {
        church: `${name}.local`,
        cloudflare: `${name}.${zone}`,
        router: typed,
        trial: address,
      };
      chosen = { address: `https://${names[reach]}`, reach };
      if (reach !== "trial") {
        await now({ stage: "backups" });
        return { ok: true };
      }
      await now({ job: "install", stage: "working", step: "image" });
      later(1500, { details: "No answer.", job: "install", problem: "download", stage: "stopped" });
      return { ok: true };
    },
    router: async ({ address: typed }) => {
      looks += 1;
      return {
        names: {
          names: [
            { name: typed, state: looks > 1 ? "ready" : "missing" },
            { name: `files.${typed}`, state: looks > 1 ? "ready" : "missing" },
          ],
          public: "203.0.113.7",
          server: "192.168.1.20",
          zone: "gracechurch.example",
        },
        ok: true,
      };
    },
    storage: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { ok: true, storage: [{ address: "192.0.2.40", name: "church-nas" }] };
    },
  };
  const server = net.createServer((socket) => {
    socket.once("data", async (line) => {
      const request = JSON.parse(line);
      // How the browser that paired comes back is the connector's own to ask.
      if (request.ask !== "paired") {
        asked.push(request);
      }
      socket.end(`${JSON.stringify(await answers[request.ask](request))}\n`);
    });
    socket.on("error", () => undefined);
  });
  const socketPath = path.join(directory, "requests.sock");
  await new Promise((resolve) => server.listen(socketPath, resolve));
  await chmod(socketPath, 0o666);
  cleanups.push(() => server.close());
  await say({ stage: "start" });
  return { asked, directory, say };
}

const KIT = "ABCADEFDGHI3JKL2MNOGPQR7STUJVWXH";
/** A kit's page as the installer gets it, from the connector's own program, in its image if there is one. */
const kitPage = () => {
  const [command, ...before] =
    options.image === undefined
      ? [process.execPath, path.join(repository, "apps", "setup", "dist", "write-kit.js")]
      : [
          ...["docker", "run", "--rm", "--interactive", "--network", "none", options.image],
          ...["node", "apps/setup/dist/write-kit.js"],
        ];
  const input = Object.entries({
    address: "https://grace.local",
    code: KIT,
    computer: "grace-ab2c",
    made: "2026-12-25",
    number: "1",
    password: "maple orbit tin",
    share: "//192.0.2.40/ekklesia",
    username: "keeper",
  })
    .map(([name, value]) => `${name}\0${value}\0`)
    .join("");
  return JSON.parse(execFileSync(command, before, { input }).toString());
};

let nextPort = 18_600;
/** A connector with its own port, as a process or in its container. */
async function startConnector({ anywhere = false, page = "main" } = {}) {
  nextPort += 1;
  const port = nextPort;
  const name = `setup-proof-${process.pid}-${port}`;
  const installer = await startInstaller(anywhere);
  const child = options.image
    ? spawn(
        "docker",
        [
          ...["run", "--rm", "--interactive", "--name", name, "--read-only", "--cap-drop=ALL"],
          ...["--security-opt=no-new-privileges", "--pids-limit=128", "--memory=512m"],
          ...["--publish", `${address}:${port}:${port}/udp`],
          ...["--volume", `${installer.directory}:/run/setup:ro`, options.image],
        ],
        { stdio: ["pipe", "pipe", "inherit"] },
      )
    : spawn(process.execPath, [path.join(repository, "apps", "setup", "dist", "main.js")], {
        stdio: ["pipe", "pipe", "inherit"],
      });
  const events = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => {
    events.push(
      ...text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).event),
    );
  });
  child.stdin.end(
    JSON.stringify({
      code: CODE,
      page,
      port,
      ...(options.image ? {} : { address, door: installer.directory }),
    }),
  );
  const stop = async () => {
    if (child.exitCode === null) {
      const ended = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await ended;
    }
  };
  cleanups.push(stop);
  await until(() => events.includes("listening") || child.exitCode !== null);
  return { asked: installer.asked, at: `${address}:${port}`, events, say: installer.say, stop };
}

async function until(check, ms = 30_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

const type = { chromium, firefox, webkit }[options.browser];
if (!type) {
  throw new Error("--browser is chromium, firefox or webkit.");
}

try {
  if (!address) {
    throw new Error("This computer has no network address to test on.");
  }
  if (options.screenshots) {
    await mkdir(options.screenshots, { recursive: true });
  }
  const { site, site6 } = await servePages();
  const browser = process.env.BROWSER_SERVER
    ? await type.connect(process.env.BROWSER_SERVER)
    : await type.launch(
        process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {},
      );
  cleanups.push(() => browser.close());
  console.log(`${options.browser} ${browser.version()}, connector at ${address}`);

  /** A browser with its own storage. `local` is where a test address counts as a church's own. */
  async function open(url, settings = {}) {
    const context = settings.context ?? (await browser.newContext(settings));
    const page = await context.newPage();
    const problems = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        problems.push(message.text());
      }
    });
    page.on("pageerror", (error) => problems.push(String(error)));
    await page.goto(url);
    return {
      context, // The one that shows: a screen that waits for the connection to come back is still there.
      heading: page.locator("h1:visible"),
      page,
      problems,
    };
  }
  const shows = async (visit, title, ms) =>
    until(async () => (await visit.heading.textContent().catch(() => "")) === title, ms);
  const said = (visit) => visit.page.locator("body").innerText();
  const shoot = async (visit, name) => {
    if (options.screenshots) {
      await visit.page.screenshot({
        path: path.join(options.screenshots, `${options.browser}-${name}.png`),
      });
    }
  };
  /** A server that is not on a private address is confirmed first; a CI runner's address may be either. */
  const pass = async (visit) => {
    if (await shows(visit, "Is this your server?", 1500)) {
      await visit.page.getByRole("button", { name: "Continue" }).click();
    }
  };
  const startNew = async (visit) => {
    await shows(visit, PAIRED);
    await visit.page.getByRole("button", { name: "Start new" }).click();
    await shows(visit, "Who can open it?");
  };
  const phone = { deviceScaleFactor: 2, hasTouch: true, viewport: { height: 844, width: 390 } };

  {
    const connector = await startConnector();
    const typed = await open(`${site}/Ekklesia/#${connector.at}`, phone);
    await pass(typed);
    expect("the printed link asks for the code", await shows(typed, "Enter the code"));
    await shoot(typed, "1-code");
    await typed.page.getByRole("button", { name: "Continue" }).click();
    expect("a missing code is named", (await said(typed)).includes("The code has 8 characters."));
    const field = typed.page.getByLabel("Code");
    await field.pressSequentially("aaaaaaaa");
    expect("the code is grouped as it is typed", (await field.inputValue()) === "AAAA-AAAA");
    await field.press("Enter");
    expect(
      "a wrong code is told apart",
      await until(async () => (await said(typed)).includes("That code doesn't match.")),
      await said(typed),
    );
    await shoot(typed, "2-wrong-code");
    await typed.page.getByLabel("Code").fill("");
    await typed.page.getByLabel("Code").pressSequentially("r3hn v6ec");
    await typed.page.getByRole("button", { name: "Continue" }).click();
    expect("the right code pairs", await shows(typed, PAIRED), await said(typed));
    await shoot(typed, "3-connected");
    expect("the server knows", await until(() => connector.events.includes("paired")));

    const other = await open(`${site}/Ekklesia/#${connector.at}/${CODE}`);
    await pass(other);
    expect(
      "a second browser can't use the code",
      await until(async () => (await said(other)).includes("no longer works")),
      await said(other),
    );
    await other.context.close();

    await typed.page.reload();
    await pass(typed);
    expect("the browser that paired comes back after a reload", await shows(typed, PAIRED));

    const tab = await open(typed.page.url(), { context: typed.context });
    await pass(tab);
    expect("a second tab of it takes over", await shows(tab, PAIRED));
    expect("the first tab says so, and stays", await shows(typed, "Open in another tab"));
    await typed.page.getByRole("button", { name: "Use this one" }).click();
    await pass(typed);
    expect("the first tab can take it back", await shows(typed, PAIRED));
    expect("the second tab says so", await shows(tab, "Open in another tab"));
    await tab.page.close();

    await connector.stop();
    expect("a server that went away is noticed", await shows(typed, "Reconnecting", 60_000));
    expect("nothing went wrong on the page", typed.problems.length === 0, typed.problems.join(" "));
    await typed.context.close();
  }

  {
    const connector = await startConnector();
    const scanned = await open("about:blank", phone);
    await scanned.context.addInitScript(() => {
      const { createDataChannel } = RTCPeerConnection.prototype;
      RTCPeerConnection.prototype.createDataChannel = function create(...given) {
        const channel = createDataChannel.apply(this, given);
        window.lastChannel = channel;
        return channel;
      };
    });
    await scanned.page.goto(`${site}/Ekklesia/#${connector.at}/${CODE}`);
    await pass(scanned);
    expect("the QR code's link pairs without typing", await shows(scanned, PAIRED));
    expect(
      "the code is gone from the address",
      scanned.page.url() === `${site}/Ekklesia/#${connector.at}`,
      "it is still there",
    );
    const leaks = await scanned.page.evaluate(
      (code) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(code),
      CODE,
    );
    expect("the code is not kept in the browser", !leaks);
    const before = connector.events.filter((event) => event === "paired").length;
    // Firefox's is in the page's empty frame.
    for (const frame of scanned.page.frames()) {
      await frame.evaluate(() => window.lastChannel?.close());
    }
    expect(
      "a lost connection comes back by itself",
      (await until(() => connector.events.filter((event) => event === "paired").length > before)) &&
        (await shows(scanned, PAIRED)),
    );
    await scanned.context.close();
    await connector.stop();
  }

  {
    const connector = await startConnector();
    const visit = await open(`${site}/Ekklesia/#${connector.at}/${CODE}`, phone);
    const { page } = visit;
    const press = (name) => page.getByRole("button", { name }).click();
    await pass(visit);
    await startNew(visit);
    await page.getByText("Just trying it out").click();
    await press("Continue");
    expect("a trial says what it is not", await shows(visit, "Just trying it out"));
    await page.goBack();
    expect("the browser's Back goes back", await shows(visit, "Who can open it?"));
    await page.goForward();
    await shows(visit, "Just trying it out");
    await press("Continue");
    expect("it starts, and shows how far it is", await shows(visit, "Setting things up"));
    await shoot(visit, "8-working");
    const retry = page.getByRole("button", { name: "Try again" });
    await retry.waitFor();
    expect("what stopped it is said", (await said(visit)).includes("The download didn't finish"));
    await shoot(visit, "9-stopped");
    await retry.click();
    expect("the account comes last", await shows(visit, "Create your account"));
    const email = page.getByLabel("Email");
    const password = page.getByLabel("Password", { exact: true });
    await email.fill("pat@example.org");
    await password.fill("password password");
    await press("Create account");
    expect(
      "a refused password is asked for again",
      await until(async () => (await said(visit)).includes("Choose another password.")),
    );
    expect("and only that", (await email.inputValue()) === "pat@example.org");
    await password.fill("seven quiet lanterns");
    await shoot(visit, "10-account");
    await press("Create account");
    const link = page.getByRole("link", { name: `Open ${address}` });
    await link.waitFor();
    await shoot(visit, "11-ready");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Download" }).click(),
    ]);
    const saved = path.join(work, "site.crt");
    await download.saveAs(saved);
    expect(
      "the certificate is handed over, whole",
      (await readFile(saved, "utf8")).startsWith("-----BEGIN CERTIFICATE-----") &&
        download.suggestedFilename() === `${address}.crt`,
      download.suggestedFilename(),
    );
    // Nothing answers there: only that it is opened matters, and that this page stays.
    await Promise.all([visit.context.waitForEvent("page"), link.click()]);
    await until(() => connector.asked.some(({ ask }) => ask === "leave"));
    await connector.stop();
    await page.waitForTimeout(3000);
    expect(
      "the end is asked for, and the page stays",
      (await visit.heading.textContent())?.startsWith("Trust it on this"),
      await said(visit),
    );
    expect(
      "nothing was asked twice",
      connector.asked.map(({ ask }) => ask).join(" ") ===
        "reach again account account certificate leave",
      connector.asked.map(({ ask }) => ask).join(" "),
    );
    expect("nothing went wrong on it", visit.problems.length === 0, visit.problems.join(" "));
    await visit.context.close();
  }

  {
    const connector = await startConnector();
    const visit = await open(`${site}/Ekklesia/#${connector.at}/${CODE}`, phone);
    const { page } = visit;
    const go = () => page.getByRole("button", { name: "Continue" }).click();
    await pass(visit);
    await startNew(visit);
    expect(
      "an address that opens from anywhere comes later",
      (await page.getByRole("radio", { name: /Anywhere/ }).isDisabled()) &&
        (await said(visit)).includes("Comes later"),
      await said(visit),
    );
    await shoot(visit, "3-who");
    await page.getByText("Only at church").click();
    await go();
    expect("only at church asks for a name", await shows(visit, "Name at church"));
    const name = page.getByLabel("Name");
    expect("and suggests one", (await name.inputValue()) === "church");
    await shoot(visit, "4-name");
    await go();
    expect(
      "a name another device has is told apart",
      await until(async () => (await said(visit)).includes("Another device already uses this")),
      await said(visit),
    );
    await shoot(visit, "5-name-taken");
    await name.fill("Grace");
    await go();
    expect("another name leads to backups", await shows(visit, "Where should backups go?"));
    expect(
      "with that name, as it is found",
      connector.asked.flatMap(({ name: asked }) => asked ?? []).join(" ") === "church grace",
      JSON.stringify(connector.asked),
    );
    await page.goBack();
    expect("the browser's Back goes to the name", await shows(visit, "Name at church"));
    await page.goForward();
    await shows(visit, "Where should backups go?");
    expect(
      "the church's storage is found, and chosen",
      await until(() => page.getByRole("radio", { name: /church-nas/ }).isChecked()),
      await said(visit),
    );
    await page.getByLabel("User name").fill("keeper");
    const password = page.getByLabel("Password", { exact: true });
    await password.fill("maple orbit");
    await shoot(visit, "6-backups");
    await go();
    expect(
      "a login that is refused is said beside it",
      await until(async () => (await said(visit)).includes("password isn't right")),
      await said(visit),
    );
    await password.fill("maple orbit tin");
    await go();
    const folder = page.getByLabel("Folder");
    await folder.waitFor();
    expect("a folder is asked for when there is none", (await folder.inputValue()) === "backups");
    await shoot(visit, "7-backups-folder");
    await folder.fill("ekklesia");
    await go();
    expect("then it starts", await shows(visit, "Setting things up"));
    await shoot(visit, "8-working-backups");
    await shows(visit, "Create your account");
    await page.getByLabel("Email").fill("pat@example.org");
    await password.fill("seven quiet lanterns");
    await page.getByRole("button", { name: "Create account" }).click();
    expect("the kit comes last", await shows(visit, "Save your recovery kit"));
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Download" }).click(),
    ]);
    const saved = path.join(work, "kit.pdf");
    await download.saveAs(saved);
    expect(
      "it is a PDF with this kit",
      readRecoveryKitFile(await readFile(saved))?.code === KIT &&
        download.suggestedFilename() === "recovery-kit-1.pdf",
      download.suggestedFilename(),
    );
    const last = page.getByLabel("Last four characters on your copy");
    await last.fill("abca");
    await page.getByRole("button", { name: "Finish" }).click();
    expect(
      "another end is not taken",
      await until(async () => (await said(visit)).includes("not how this kit ends")),
      await said(visit),
    );
    await last.fill(KIT.slice(-4).toLowerCase());
    await shoot(visit, "11-kit");
    await page.getByRole("button", { name: "Finish" }).click();
    expect(
      "and the kit's own ends setup",
      await until(async () =>
        (await visit.heading.textContent().catch(() => ""))?.startsWith("Trust it on this"),
      ),
      await said(visit),
    );
    expect("nothing went wrong there", visit.problems.length === 0, visit.problems.join(" "));
    await visit.context.close();
    await connector.stop();
  }

  {
    const connector = await startConnector({ anywhere: true });
    const visit = await open(`${site}/Ekklesia/#${connector.at}/${CODE}`, phone);
    const { page } = visit;
    const go = () => page.getByRole("button", { name: "Continue" }).click();
    await pass(visit);
    await startNew(visit);
    await page.getByText("Anywhere").click();
    await go();
    expect("anywhere asks for a web address", await shows(visit, "Web address"));
    const key = page.getByLabel("Key from Cloudflare");
    await key.fill("TEST-ONLY-key-0123456789-wrong");
    expect(
      "a key that doesn't work is said beside it",
      await until(async () => (await said(visit)).includes("doesn't accept this key")),
      await said(visit),
    );
    await shoot(visit, "12-key-wrong");
    await key.fill("TEST-ONLY-key-0123456789-right");
    const name = page.getByLabel("Address");
    await name.waitFor();
    expect("a key shows its web address", (await said(visit)).includes(".gracechurch.example"));
    await shoot(visit, "13-cloudflare");
    await go();
    expect("and leads to backups", await shows(visit, "Where should backups go?"));
    await page.goBack();
    await shows(visit, "Web address");
    await page.getByRole("button", { name: "I don't use Cloudflare" }).click();
    expect("there is another way", await shows(visit, "How do people get in?"));
    await shoot(visit, "14-ways");
    await page.getByText("Through your router").click();
    await go();
    await shows(visit, "Web address");
    await name.fill("https://App.GraceChurch.example/");
    await name.blur();
    expect("an address can be pasted", (await name.inputValue()) === "app.gracechurch.example");
    const onward = page.getByRole("button", { name: "Continue" });
    expect(
      "it says what to add, and waits",
      await until(async () => (await said(visit)).includes("Waiting for both")),
      await said(visit),
    );
    await shoot(visit, "15-router");
    expect("with nothing to press", await onward.isDisabled());
    expect(
      "it sees what is there, and what is not",
      await until(async () => (await said(visit)).includes("Port 443 doesn't get here yet")),
      await said(visit),
    );
    await shoot(visit, "16-router-half");
    expect("both are enough", await until(async () => !(await onward.isDisabled())));
    await shoot(visit, "17-router-ready");
    await go();
    await shows(visit, "Where should backups go?");
    await page.getByRole("button", { name: "Skip for now" }).click();
    await shows(visit, "Create your account");
    await page.getByLabel("Email").fill("pat@example.org");
    await page.getByLabel("Password", { exact: true }).fill("seven quiet lanterns");
    await page.getByRole("button", { name: "Create account" }).click();
    expect("no device has to trust it", await shows(visit, "It's ready"));
    const link = page.getByRole("link", { name: "Open app.gracechurch.example" });
    expect(
      "it opens by its address",
      (await link.getAttribute("href")) === "https://app.gracechurch.example",
    );
    await shoot(visit, "18-ready-anywhere");
    expect("nothing went wrong on it", visit.problems.length === 0, visit.problems.join(" "));
    await visit.context.close();
    await connector.stop();
  }

  {
    const connector = await startConnector();
    const visit = await open(`${site}/Ekklesia/#${connector.at}/${CODE}`, phone);
    await pass(visit);
    await shows(visit, PAIRED);
    const there = { address: "https://grace.local", backups: "yes", reach: "church" };
    await connector.say({ ...there, stage: "server" });
    expect(
      "a server that has its installation says what can be done with it",
      (await shows(visit, "This server")) &&
        (await said(visit)).includes("Make a new recovery kit"),
      await said(visit),
    );
    await connector.say({ ...there, minutes: "35", stage: "plan" });
    expect(
      "and how long a move takes",
      (await shows(visit, "Move to a new server")) &&
        (await said(visit)).includes("about 35 minutes"),
      await said(visit),
    );
    await visit.context.close();
    await connector.stop();
  }

  {
    const connector = await startConnector({ page: RELEASE });
    const visit = await open(`${site}/Ekklesia/#${connector.at}/${CODE}`);
    await pass(visit);
    expect(
      "a release's server gets that release's page",
      await until(() => visit.page.url() === `${site}/Ekklesia/${RELEASE}/#${connector.at}`),
      new URL(visit.page.url()).pathname,
    );
    await pass(visit);
    expect("which comes back without the code", await shows(visit, PAIRED));
    await visit.context.close();
    await connector.stop();
  }

  {
    const connector = await startConnector();
    const visits = [];
    for (let time = 0; time < 5; time += 1) {
      const visit = await open(`${site}/Ekklesia/#${connector.at}/AAAAAAAA`);
      await pass(visit);
      await until(async () => (await said(visit)).includes("doesn't match"));
      visits.push(visit);
    }
    const late = await open(`${site}/Ekklesia/#${connector.at}/${CODE}`, phone);
    await pass(late);
    expect(
      "five wrong tries end the code, also for the right one",
      await until(async () => (await said(late)).includes("no longer works")),
      await said(late),
    );
    await shoot(late, "4-code-ended");
    for (const visit of [...visits, late]) {
      await visit.context.close();
    }
    await connector.stop();
  }

  {
    const nobody = await open(`${site}/Ekklesia/#${address}:18599/${CODE}`, phone);
    await pass(nobody);
    expect("connecting is shown", await shows(nobody, "Connecting"));
    await shoot(nobody, "5-connecting");
    expect("a server that isn't there is named", await shows(nobody, "Can't reach the server"));
    await shoot(nobody, "6-unreachable");
    await nobody.page.goto(`${site}/Ekklesia/#203.0.113.7/${CODE}`);
    expect("a server on the internet is confirmed", await shows(nobody, "Is this your server?"));
    await shoot(nobody, "7-confirm");
    await nobody.page.goto(`${site}/Ekklesia/#church.example`);
    expect("a link without a server says what to do", await shows(nobody, "Set up a server"));
    await nobody.context.close();

    const framed = await open(`${site}/framed`);
    await framed.page.waitForTimeout(1500);
    const inside = framed.page.frames()[1];
    expect(
      "the page does nothing inside another one",
      inside !== undefined && (await inside.locator("#setup").innerHTML()) === "",
    );
    await framed.context.close();
  }

  if (site6 === undefined) {
    console.log("- this computer has no IPv6, so a page that came over it was not tried");
  } else {
    // The server has an IPv4 address alone, as the installer gives it.
    const connector = await startConnector();
    const visit = await open(`${site6}/Ekklesia/#${connector.at}/${CODE}`, phone);
    await pass(visit);
    expect(
      "a page that came over IPv6 reaches the server",
      await shows(visit, PAIRED),
      await said(visit),
    );
    await visit.context.close();
    await connector.stop();
    if (options.browser === "firefox") {
      // Told that it is another browser, the page makes no frame (`createPeer`). Only said, not
      // required: once Firefox gets there without one, the frame can go.
      const next = await startConnector();
      const plain = await open(`${site6}/Ekklesia/#${next.at}/${CODE}`, { userAgent: "none" });
      await pass(plain);
      const there = await shows(plain, PAIRED, 10_000);
      console.log(`- without its empty frame, Firefox ${there ? "gets there too" : "does not"}`);
      await plain.context.close();
      await next.stop();
    }
  }
} finally {
  for (const cleanup of cleanups.reverse()) {
    await cleanup();
  }
}
console.log(failures === 0 ? "Everything passed." : `${failures} checks failed.`);
process.exit(failures === 0 ? 0 : 1);
