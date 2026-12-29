import { createHash, X509Certificate } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { connect } from "node:tls";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readRecoveryKitFile } from "@ekklesia/setup-link";
import { chromium, devices } from "playwright";
import { readPaper } from "./paper.mjs";

/**
 * One person with a phone, in the guided setup's laboratory (scripts/test-setup-servers.sh, ADR 0135):
 *
 *   node scripts/person.mjs <what to do> --device <directory> [--link <link>] [--code <code>] ...
 *
 * It has what a person has: the link and the code that the server showed, the kit it saved, its own
 * account and the backup place's login. It answers whatever screen comes, so the same call goes on
 * after the server lost its power or the browser was closed. A screen it doesn't know, or a problem
 * that nobody caused, ends it.
 *
 * The page is this checkout's, answered at its real address, and everything it says to a server goes to
 * that server. `--device` keeps the browser's own memory between calls, so each device pairs once.
 */
const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PAGE = "https://zayinsoftware.github.io/Ekklesia/";
const text = { type: "string" };
const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  options: {
    /** Another kit: the one a new kit replaces, or the one a restore is given. */
    "old-kit": text,
    /** Brings it back although the other server still runs, which then stops by itself. */
    anyway: { type: "boolean", default: false },
    certificate: text,
    code: text,
    device: text,
    email: { ...text, default: "pat@example.org" },
    /** What the storage calls its folder, when it is not the one that was found. */
    folder: text,
    kit: text,
    link: text,
    login: { ...text, default: "keeper" },
    minutes: { ...text, default: "90" },
    name: text,
    "new-name": text,
    /** Which backup to bring back, counted from the newest, 0, or back from the oldest, -1. */
    older: text,
    /** Where the page is, with each release's own beside it. */
    pages: { ...text, default: path.join(here, "dist", "page") },
    /** All that is left of the kit: the text of its printed page (paper.mjs). */
    paper: text,
    password: { ...text, default: "seven quiet lanterns" },
    /** Only looks at what a move means, and leaves it. */
    look: { type: "boolean" },
    /** How often "The server was interrupted" may come: once for each time its power was cut. */
    interruptions: { ...text, default: "0" },
    /** Opens setup from Settings, where it is once there are backups. */
    settings: { type: "boolean" },
    /** How many problems may be answered with "Try again" before one ends this. */
    retries: { ...text, default: "0" },
    storage: text,
    /** What the page says when this is as far as it goes, where the job would go on. */
    until: text,
    "storage-password": { ...text, default: 'maple, orbit "tin"' },
  },
});
const [job = "", ...rest] = positionals;
const started = Date.now();
const deadline = started + Number(options.minutes) * 60_000;
const paper =
  options.paper === undefined ? undefined : readPaper(await readFile(options.paper, "utf8"));
const say = (...what) =>
  console.log(`${String(Math.round((Date.now() - started) / 1000)).padStart(6)}s`, ...what);

/** What a problem on the way is, when it isn't one this test made. */
class Stopped extends Error {}

function need(name) {
  const value = options[name];
  if (value === undefined) {
    throw new Stopped(`${job} needs --${name}`);
  }
  return value;
}

/**
 * The Dashboard's own key, checked with the certificate this device was given: the browser then trusts
 * exactly that key, as a phone that trusts the church's certificate would.
 */
async function trusted(name) {
  const ca = await readFile(need("certificate"));
  const key = await new Promise((resolve, reject) => {
    const socket = connect({ ca, host: name, port: 443, servername: name }, () => {
      resolve(new X509Certificate(socket.getPeerCertificate().raw).publicKey);
      socket.end();
    });
    socket.setTimeout(60_000, () => socket.destroy(new Error("it didn't answer")));
    socket.once("error", reject);
  });
  return createHash("sha256")
    .update(key.export({ format: "der", type: "spki" }))
    .digest("base64");
}

async function openBrowser(args, device = need("device")) {
  await mkdir(path.join(device, "screens"), { recursive: true });
  const context = await chromium.launchPersistentContext(path.join(device, "browser"), {
    ...devices["Pixel 7"],
    acceptDownloads: true,
    args,
    channel: "chromium",
  });
  context.setDefaultTimeout(180_000);
  await context.route(`${PAGE}**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const file = pathname.replace("/Ekklesia/", "").replace(/(?<=^|\/)$/u, "index.html");
    await route.fulfill({ path: path.join(options.pages, path.normalize(`/${file}`)) });
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = (name) =>
    page
      .screenshot({
        path: path.join(
          device,
          "screens",
          `${Date.now()}-${name.replace(/\W+/gu, "-").slice(0, 40)}.png`,
        ),
      })
      .catch(() => {});
  return { context, errors, page, shot };
}

/** The screen of a server that is set up. */
const HOME = "This server";
/** What is chosen at the start, or on a server that is set up. */
const DOORS = {
  back: "Bring it back here",
  backups: "Set up backups",
  cancel: "Cancel the move",
  install: /Start new/u,
  kit: "Make a new recovery kit",
  move: "Move to a new server",
  place: /Change the backup place/u,
  restore: /Restore a backup/u,
};

/** The setup page, and how a person answers each of its screens. */
function setupPage({ page, shot }) {
  const press = (name) =>
    page.getByRole("button", { exact: typeof name === "string", name }).click({ timeout: 30_000 });
  const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
  const read = (where) =>
    page
      .locator(where)
      .innerText({ timeout: 5_000 })
      .catch(() => "");
  const words = async () => (await read("body")).replace(/\n+/gu, " / ");
  const enter = () => press(DOORS[job]);
  const again = () => press("Try again");
  const answered = new Set();
  let interruptions = Number(options.interruptions);
  let patience = 10;
  let retries = Number(options.retries);
  let refusedKit = false;
  /** The kit that is asked for: the old one, if there is any, until that is refused. */
  const kitAtHand = () => (refusedKit ? undefined : options["old-kit"]) ?? need("kit");
  /** Whether the page says that the old one doesn't open the backups. Then it's the turn of the other. */
  const oldRefused = (at) =>
    at.includes("This kit doesn't open") && paper === undefined && kitAtHand() !== options.kit;
  const otherKit = async () => {
    refusedKit = true;
    await press("Use another kit");
    await page.getByRole("alert").waitFor({ state: "detached" });
  };

  async function download(file) {
    const link = page.getByRole("link", { name: "Download" });
    await link.waitFor();
    const [saved] = await Promise.all([page.waitForEvent("download"), link.click()]);
    await saved.saveAs(file);
    return saved.suggestedFilename();
  }
  const readKit = async (file) => {
    const kit = readRecoveryKitFile(await readFile(file));
    if (kit === undefined) {
      throw new Stopped(`${path.basename(file)} is not a recovery kit`);
    }
    return kit;
  };

  /** Until the other server is off, or has been moved from. */
  const stillRunning = async () => {
    const name = options.anyway ? "Restore anyway" : "Check again";
    // Not while the server is still looking.
    const button = page.getByRole("button", { exact: true, name });
    if (!(await button.isEnabled({ timeout: 2_000 }).catch(() => false))) {
      return false;
    }
    await press(name);
    await page.waitForTimeout(3_000);
    return options.anyway;
  };

  /** Chooses the storage that was found, or types it when its folder is not the usual one. */
  const place = async ({ folder, login, storage, "storage-password": password }) => {
    if (folder === undefined) {
      await page.getByRole("radio", { name: new RegExp(storage, "u") }).check();
    } else {
      const elsewhere = page.getByRole("radio", { name: "Somewhere else" });
      // With nothing found on the network, there is nothing to choose from.
      if (await elsewhere.isVisible()) {
        await elsewhere.check();
      }
      await fill("Storage", storage);
      await fill("Folder", folder);
    }
    await fill("User name", login);
    await fill("Password", password);
    await press("Continue");
  };

  /** Keeps the kit as a file, and shows with its end that there is a copy. */
  const saveKit = async () => {
    const file = need("kit");
    const name = await download(file);
    const kit = await readKit(file);
    if (kit.password !== options["storage-password"] || kit.username !== options.login) {
      throw new Stopped("the kit doesn't have the login that was typed");
    }
    say(`saved ${name}: number ${kit.number}, for ${kit.address}, with backups on ${kit.share}`);
    await fill("Last four characters on your copy", kit.code.slice(-4).toLowerCase());
    await press(/^(Finish|Continue)$/u);
  };

  /**
   * How each screen is answered, once each time it comes. One that has nothing to answer yet says
   * `false`, and is asked again.
   */
  const answers = {
    "Another server took over": enter,
    // While a server is off or still starting.
    "Can't reach the server": again,
    "Choose a backup": async () => {
      await page
        .getByRole("radio")
        .nth(Number(need("older")))
        .check();
      await press("Continue");
    },
    "Confirm it's you": async () => {
      // Who has no kit yet, from before there were any, signs in.
      if (options["old-kit"] !== undefined && (job === "kit" || job === "place")) {
        await press("Use the recovery kit");
        return;
      }
      await fill("Email", options.email);
      await fill("Password", options.password);
      await press("Continue");
    },
    "Create your account": async () => {
      await fill("Email", options.email);
      await fill("Password", options.password);
      await press("Create account");
    },
    "Enter the code": async () => {
      await fill("Code", need("code").toLowerCase());
      await press("Continue");
    },
    "Found your backup": async () => {
      if (options.older !== undefined && !answered.has("Choose a backup")) {
        await press("Older");
      } else if (options["new-name"] !== undefined && !answered.has("Name at church")) {
        // One that has something to check at its own address is asked there.
        await press(/^(?:Use a different address|Continue)$/u);
      } else {
        const restore = page.getByRole("button", { exact: true, name: "Restore" });
        // Agreeing that the old server stops was the answer: this shows until the server has it.
        if (!(await restore.isEnabled({ timeout: 2_000 }).catch(() => false))) {
          return false;
        }
        await restore.click();
      }
    },
    // Silence is no proof, so a person says it.
    "Is the old server switched off?": () => press("It's switched off"),
    "Is the other server switched off?": () => press("It's switched off"),
    "Move to a new server": async () => {
      const go = page.getByRole("button", { name: "Back up and take offline" });
      if (!(await go.isVisible())) {
        return false;
      }
      await (options.look ? press("Cancel") : go.click());
    },
    "Name at church": async () => {
      await fill("Name", options["new-name"] ?? need("name"));
      await press(options["new-name"] === undefined ? "Continue" : "Restore");
    },
    "Ready to move": enter,
    "Save your new recovery kit": saveKit,
    "Save your recovery kit": saveKit,
    "Set up this server": enter,
    "The connection was lost": again,
    "The old server is still running": stillRunning,
    "The other server is still running": stillRunning,
    "Restore anyway?": () => press("Stop it and restore"),
    [HOME]: enter,
    "Type the code": async () => {
      if (paper === undefined) {
        throw new Stopped("the code is asked for, and there is no paper to read it from");
      }
      for (const [place, group] of paper.groups.entries()) {
        await fill(`Group ${place + 1}`, group.toLowerCase());
      }
      await press("Continue");
    },
    // One that is brought back, at its own address or at another.
    "Web address": () =>
      press(options["new-name"] === undefined ? "Restore" : "Use a different address"),
    "Where are the backups?": async () => {
      // A kit's file says it by itself, so this is asked of somebody who types it all from the paper, or
      // when the kit doesn't open what is there.
      if (oldRefused(await words())) {
        await otherKit();
        return;
      }
      if (paper === undefined) {
        throw new Stopped("the storage is asked for, and there is no paper to read it from");
      }
      await place({ ...paper, "storage-password": paper.password });
    },
    "Where should backups go?": async () => {
      if (options.storage === undefined) {
        await press("Skip for now");
      } else {
        await place(options);
      }
    },
    "Who can open it?": async () => {
      await page.locator('input[value="church"]').check();
      await press("Continue");
    },
    "Your recovery kit": async () => {
      if (paper !== undefined) {
        await press("Type it from paper");
      } else {
        await page.locator('input[type="file"]').setInputFiles(kitAtHand());
      }
    },
  };

  /** Answers one screen after another, until one of `ends` comes. */
  async function until(ends) {
    let last = "";
    let answering = "";
    let refusedAt = 0;
    for (;;) {
      if (Date.now() > deadline) {
        throw new Stopped(`this took more than ${options.minutes} minutes`);
      }
      await page.waitForTimeout(500);
      const now = await read("h1:visible");
      const at = await words();
      if (at !== last) {
        last = at;
        say(at);
        await shot(now || "nothing");
      }
      // Some jobs end where they began, or go on with what was begun before.
      const begun = answered.has(HOME) || answered.has("Save your new recovery kit");
      if (ends.includes(now) && (now !== HOME || job === "cancel" || begun)) {
        if (options.until !== undefined) {
          throw new Stopped(`the page never said: ${options.until}`);
        }
        return;
      }
      if (options.until !== undefined && at.includes(options.until)) {
        return;
      }
      try {
        if (now !== answering && Object.hasOwn(answers, now)) {
          if ((await answers[now]()) !== false) {
            answering = now;
            answered.add(now);
            refusedAt = 0;
          }
          continue;
        }
        if (!Object.hasOwn(answers, now)) {
          answering = "";
        }
        const wrong = await page.getByRole("alert").filter({ hasText: /\w/u }).count();
        if (wrong === 0) {
          refusedAt = 0;
        } else if (at.includes("The server was interrupted") && interruptions > 0) {
          interruptions -= 1;
          // A server that started again goes on by itself, maybe before anybody presses.
          await press("Continue").catch(async (error) => {
            if ((await words()).includes("The server was interrupted")) throw error;
          });
          // Once is enough: the screen stays until the server has answered.
          await page.getByText("The server was interrupted").waitFor({ state: "detached" });
        } else if (oldRefused(at)) {
          await otherKit();
        } else if (at.includes("The other server is running again")) {
          await press("Look for its newest backup");
          await page.getByRole("alert").waitFor({ state: "detached" });
        } else if (at.includes("Try again in a moment.") && patience > 0) {
          patience -= 1;
          await page.waitForTimeout(10_000);
          answering = "";
        } else {
          refusedAt ||= Date.now();
          if (Date.now() - refusedAt > 3_000 && retries > 0) {
            retries -= 1;
            refusedAt = 0;
            await again();
            await page.getByRole("button", { name: "Try again" }).waitFor({ state: "detached" });
          } else if (Date.now() - refusedAt > 3_000) {
            await page
              .getByText("Details")
              .click({ timeout: 2_000 })
              .catch(() => {});
            await shot("stopped");
            throw new Stopped(await words());
          }
        }
      } catch (error) {
        // The page can go on by itself while somebody reaches for its button: an old server falls silent,
        // or this one is back. What it shows now is answered next.
        if (error.name !== "TimeoutError" || (await read("h1:visible")) === now) {
          throw error;
        }
        answering = "";
      }
    }
  }
  return { download, open: () => page.goto(need("link")), press, until };
}

/** The Dashboard, as somebody who has an account uses it. */
function dashboard({ context, page, shot }, name) {
  const at = `https://${name}`;
  /** Asks its API as the Dashboard itself does, signed in. */
  const ask = async (method, where, body, type = "application/json") => {
    const answer = await page.evaluate(
      async ([method, where, body, type]) => {
        // A picture comes as a `data:` address.
        const sent = body?.startsWith("data:") ? await (await fetch(body)).blob() : body;
        const response = await fetch(where, {
          method,
          ...(body === undefined ? {} : { body: sent, headers: { "content-type": type } }),
        });
        return { status: response.status, text: await response.text() };
      },
      [
        method,
        where,
        body === undefined || type !== "application/json" ? body : JSON.stringify(body),
        type,
      ],
    );
    if (answer.status >= 300) {
      throw new Stopped(`${method} ${where} was answered with ${answer.status}`);
    }
    return answer.text === "" ? undefined : JSON.parse(answer.text);
  };
  return {
    ask,
    async signIn() {
      const email = page.getByLabel(/^Email/u);
      const inside = page.getByTestId("mobile-navigation-trigger");
      if (job === "sign-in") {
        await context.clearCookies();
      }
      await page.goto(`${at}/`);
      await email.or(inside).first().waitFor();
      // Who has signed in on this device stays so.
      if (await email.isVisible()) {
        await email.fill(options.email);
        await page.getByLabel("Password", { exact: true }).fill(options.password);
        await page.getByRole("button", { name: /^Sign in/u }).click();
        await inside.waitFor();
      }
      await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
      await shot("dashboard");
      say(`signed in at ${name}`);
    },
    /** Opens setup from the Overview, or from Settings, and keeps what it shows: the link and the code. */
    async openSetup(file) {
      if (options.settings) {
        await page.goto(`${at}/settings/system`);
        await page.getByTestId("system-server-setup").click();
      } else {
        await page.getByTestId("overview-backups-action").click();
      }
      await page.getByTestId("setup-password").fill(options.password);
      await page.getByTestId("setup-continue").click();
      const link = page.getByTestId("setup-open");
      await link.waitFor({ timeout: 900_000 });
      // The dialog shows no code: its link carries it, as the one in a QR code does.
      const href = (await link.getAttribute("href")) ?? "";
      const [, first, second] = /\/([A-Z0-9]{4})-?([A-Z0-9]{4})$/u.exec(href) ?? [];
      if (second === undefined) {
        throw new Stopped("the Dashboard's link opens setup without its code");
      }
      await writeFile(file, `${href}\n${first}-${second}\n`);
    },
  };
}

const TRUST = /^Trust it on this /u;
/** Where each job in the setup page ends. */
const ENDS = {
  back: ["Everything is back"],
  backups: [HOME],
  cancel: [HOME],
  install: ["Trust it on this phone"],
  kit: [HOME],
  move: options.look ? [HOME] : ["Ready to move"],
  place: [HOME],
  restore: ["Everything is back"],
};

/** Trusts the church's certificate, and opens the Dashboard: that is where setup closes. */
async function leave({ context, page }, setup) {
  if (job !== "install") {
    await setup.press(TRUST);
  }
  say(`saved ${await setup.download(need("certificate"))}`);
  const open = page.getByRole("link", { name: /^Open /u });
  const address = await open.getAttribute("href");
  await Promise.all([context.waitForEvent("page"), open.click()]);
  // Setup is told, and closes.
  await page.waitForTimeout(3_000);
  say(`opened ${address}`);
}

const jobs = {
  /** Adds one of everything a church has, all of it named after the word that is given. */
  async add(browser, [word = "first"]) {
    const { ask, signIn } = dashboard(browser, need("name"));
    await signIn();
    const settings = "/api/v1/installation/settings";
    const { logoRevision, nameRevision } = await ask("GET", settings);
    await ask("PUT", `${settings}/name`, { name: `Hope Church, ${word}`, revision: nameRevision });
    const picture = await browser.page.evaluate((word) => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [320, 80];
      const pen = canvas.getContext("2d");
      pen.font = "48px sans-serif";
      pen.fillText(word, 10, 60);
      return canvas.toDataURL("image/png");
    }, word);
    await ask("PUT", `${settings}/logo?revision=${logoRevision}`, picture, "image/png");
    await ask("POST", "/api/v1/roles", { name: `Ushers, ${word}`, permissions: [] });
    await ask("POST", "/api/v1/dashboard/navigation/groups", {
      icon: null,
      label: `Teams ${word}`,
    });
    // A screen of its own, paired as people pair one.
    const screen = await openBrowser(await names(), `${need("device")}-screen-${word}`);
    await screen.page.goto(`https://${need("name")}/display/setup`);
    const code = await screen.page.getByTestId("display-pairing-code").textContent();
    await ask("POST", "/api/v1/device-pairing/approvals", {
      code: code.replace(/\D/gu, ""),
      deviceName: `Lobby ${word}`,
    });
    await screen.page.getByTestId("display-pairing-code").waitFor({ state: "detached" });
    await screen.shot("paired");
    await screen.context.close();
    say(`added a name, a logo, a role, a group and a screen: ${word}`);
  },
  /** Finds a module among those that are installed, and asks it for something of its own. */
  async module(browser, [id, where]) {
    const { ask, signIn } = dashboard(browser, need("name"));
    await signIn();
    await browser.page.goto(`https://${need("name")}/settings/discover/installed`);
    const row = browser.page.getByTestId(`installed-module-${id}`);
    await row.waitFor();
    await browser.shot("installed");
    await ask("GET", `/api/v1/modules/${id}/${where}`);
    say(`${await row.getByRole("heading").innerText()} is installed, and answers`);
  },
  /** Signs in, and opens setup from the Overview, for the file named. */
  async "open-setup"(browser, [file]) {
    const { openSetup, signIn } = dashboard(browser, need("name"));
    await signIn();
    await openSetup(file);
  },
  async "sign-in"(browser) {
    await dashboard(browser, need("name")).signIn();
  },
};

/** The flags of a browser that trusts what this device was given for the Dashboard. */
const names = async () => [`--ignore-certificate-errors-spki-list=${await trusted(need("name"))}`];

const browser = await openBrowser(Object.hasOwn(jobs, job) ? await names() : []);
try {
  if (Object.hasOwn(jobs, job)) {
    await jobs[job](browser, rest);
  } else if (Object.hasOwn(ENDS, job)) {
    const setup = setupPage(browser);
    await setup.open();
    await setup.until(ENDS[job]);
    // Whoever only waited for something to be said (`--until`) has nothing to leave yet.
    if (["install", "restore", "back"].includes(job) && options.until === undefined) {
      await leave(browser, setup);
    }
  } else {
    throw new Stopped("a person doesn't know how to do that");
  }
  if (browser.errors.length > 0) {
    throw new Stopped(`the page had errors: ${browser.errors.join("; ")}`);
  }
  say(`${job}: done`);
} catch (error) {
  await browser.shot("ended");
  console.error(`${job}: ${error instanceof Stopped ? error.message : error.stack}`);
  process.exitCode = 1;
} finally {
  await browser.context.close();
}
