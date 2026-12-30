// What an owner does in the Dashboard with a module that is really released: finds it in Discover,
// installs it, uses it, removes it, and installs it again. scripts/try-module-release.sh runs it.
//
//   node try-module-release.mjs <address> <directory for pictures>     (the password on standard input)

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)(process.env.PLAYWRIGHT_NAME ?? "playwright-core");
const [address, pictures] = process.argv.slice(2);
const password = readFileSync(0, "utf8").split("\n")[0];
const EVENT = "Youth Night";
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const browser = await chromium.launch(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {});
const context = await browser.newContext({ deviceScaleFactor: 2, ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(30_000);
// What the page was told, for when something doesn't appear.
const told = [];
const tell = (line) => told.push(`[${new Date().toISOString().slice(11, 23)}] ${line}`);
page.on("response", async (response) => {
  const { pathname } = new URL(response.url());
  if (!pathname.startsWith("/api/") || (pathname.includes("/requests/") && response.ok())) return;
  const body = await response.json().catch(() => undefined);
  tell(`${response.status()} ${response.request().method()} ${pathname}${body?.found === undefined ? "" : ` found: ${body.found.map((module) => `${module.id} ${module.state}`).join(", ")}; installed: ${body.installed.map((module) => module.id).join(", ")}; open: ${JSON.stringify(body.open)}; looked: ${body.lookedAt}`}`);
});
page.on("requestfailed", (request) => tell(`failed ${request.method()} ${new URL(request.url()).pathname} ${request.failure()?.errorText}`));
page.on("framenavigated", (frame) => frame === page.mainFrame() && tell(`opened ${frame.url()}`));
page.on("console", (message) => ["error", "warning"].includes(message.type()) && tell(`${message.type()} ${message.text().slice(0, 200)}`));
page.on("pageerror", (error) => check(false, `the page has no error of its own (${error.message.slice(0, 200)})`));
const shot = async (name, of = page) => {
  await of.waitForTimeout(500);
  await of.screenshot({ path: `${pictures}/${name}.png` });
};
const id = (name) => page.getByTestId(name);

/** Follows a change to its end, naming each step and how long the Dashboard was away. */
const follow = async (what) => {
  const from = Date.now();
  const step = id("module-changing-step");
  let last;
  for (;;) {
    const said = await step.textContent({ timeout: 200 }).catch(() => undefined);
    if (said !== undefined && said !== last) {
      console.log(`     ${((Date.now() - from) / 1000).toFixed(1)} s  ${said}`);
      last = said;
    }
    if (said === undefined && last !== undefined) break;
    if (Date.now() - from > 600_000) throw new Error(`${what}: no end after ten minutes`);
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(500);
  const failed = await id("module-change-failed").count();
  check(failed === 0, `${what}, in ${((Date.now() - from) / 1000).toFixed(0)} seconds`);
  if (failed !== 0) {
    await shot("failed");
    throw new Error(await id("module-change-failed").innerText());
  }
};

const install = async (name, module, title) => {
  // After a change the server looks at what there is now, which takes it some seconds.
  await page.goto(`${address}/settings/discover`);
  const opened = Date.now();
  await id(`install-${module}`).waitFor({ timeout: 60_000 });
  console.log(`     Discover offers ${title} ${((Date.now() - opened) / 1000).toFixed(1)} s after it was opened`);
  if (name === "first") await shot(`1-discover-${module}`);
  await id(`install-${module}`).click();
  await id("module-change-install").waitFor();
  await page.locator('[role="dialog"] summary').click();
  await shot(`2-window-${module}-${name}`);
  console.log(`     ${(await id("module-change-install").innerText()).replace(/\s*\n\s*/g, " / ")}`);
  await id("module-change-confirm").click();
  await follow(`${title} is installed (${name})`);
  await id("module-ready").waitFor();
  await shot(`3-ready-${module}-${name}`);
  await id("module-ready-open").click();
  await id("module-container").waitFor();
  await page.waitForTimeout(2500);
  check((await id("module-error").count()) === 0, `${title}'s page opens`);
};

const remove = async () => {
  await page.goto(`${address}/settings/discover/installed`);
  await id("installed-actions-calendar").click();
  await id("remove-calendar").click();
  await id("module-change-remove").waitFor();
  await shot("5-remove");
  await id("module-change-confirm").click();
  await follow("Calendar is removed");
};

try {
  await page.goto(`${address}/settings/discover`);
  await page.fill('input[type="email"]', "owner@example.org");
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await id("settings-discover-browse").waitFor();
  const { found } = await (await context.request.get(`${address}/api/v1/module-installer`)).json();
  check(["calendar", "signage"].every((id) => found.some((module) => module.id === id && module.state === "ready")), `Discover offers ${found.map((module) => `${module.id} ${module.version} (${module.state})`).join(", ")}`);

  await install("first", "calendar", "Calendar");
  await page.getByRole("button", { name: "New event" }).click();
  await page.getByLabel("Event name").fill(EVENT);
  await page.getByRole("button", { name: "Publish" }).first().click();
  await page.waitForTimeout(2500);
  await page.goto(`${address}/calendar`);
  check(await page.getByText(EVENT).first().waitFor().then(() => true, () => false), "an event is made, published, and stands in the month");
  await shot("4-calendar");

  await remove();
  check((await (await context.request.get(`${address}/api/v1/modules/calendar/church`)).status()) === 404, "nothing answers for Calendar any more");

  await install("again", "calendar", "Calendar");
  check(await page.getByText(EVENT).first().waitFor().then(() => true, () => false), "the event is still there after Calendar was removed and installed again");

  for (let round = 1; round <= 4; round += 1) {
    await remove();
    await install(`round ${round}`, "calendar", "Calendar");
  }
  await page.goto(`${address}/calendar`);
  check(await page.getByText(EVENT).first().waitFor().then(() => true, () => false), "the event is still there after four more rounds");

  await install("first", "signage", "Signage");
  console.log(`     Signage: ${page.url()} / ${(await page.locator("nav").first().innerText()).replace(/\s*\n\s*/g, " / ")}`);
  await shot("5b-signage");
  const { installed } = await (await context.request.get(`${address}/api/v1/module-installer`)).json();
  check(installed.map((module) => `${module.id} ${module.version} ${module.on}`).sort().join(", ") === "calendar 0.1.0 true, signage 0.4.1 true", `Installed says ${installed.map((module) => `${module.id} ${module.version}`).join(", ")}`);
  await page.goto(`${address}/calendar`);
  check(await page.getByText(EVENT).first().waitFor().then(() => true, () => false), "the event is still there beside Signage");

  const phone = await browser.newContext({ deviceScaleFactor: 2, hasTouch: true, ignoreHTTPSErrors: true, isMobile: true, storageState: await context.storageState(), viewport: { width: 390, height: 844 } });
  const small = await phone.newPage();
  await small.goto(`${address}/calendar`);
  await small.getByText(EVENT).first().waitFor();
  await shot("6-phone", small);
  await small.goto(`${address}/settings/discover/installed`);
  await small.getByTestId("installed-modules").waitFor();
  await shot("7-phone-installed", small);
} catch (error) {
  await shot("stopped").catch(() => {});
  check(false, error.message.slice(0, 1000));
  console.log(`What the page says, at ${new Date().toISOString()}, ${page.url()}:\n${(await page.locator("body").innerText().catch(String)).slice(0, 2500)}`);
  const now = await context.request.get(`${address}/api/v1/module-installer`);
  console.log(`What the server says now: ${now.status()} ${(await now.text()).slice(0, 4000)}`);
  console.log(`What the page was told:\n${told.slice(-80).join("\n")}`);
}
await browser.close();
if (failures.length > 0) process.exitCode = 1;
