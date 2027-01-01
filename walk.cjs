// walk.cjs <desktop|phone> <step>...: the Dashboard as J uses it, signed in from one call to the next.
// go:<path> click:<button or link> fill:<label>=<value> check:<label> wait:<text> gone:<text> shot:<name> say pause:<ms> key:<key> eval:<js>
const { chromium, devices } = require("playwright");
const fs = require("node:fs");
const [, , kind, ...steps] = process.argv;
const origin = process.env.ORIGIN ?? "https://10.254.7.21", home = process.env.KEPT ?? "/tmp/att", kept = `${home}/${kind}.session.json`;
(async () => {
  const browser = await chromium.launch({ args: [`--proxy-bypass-list=${new URL(origin).hostname}`] });
  const options = kind === "phone" ? { ...devices["iPhone 15"], defaultBrowserType: undefined } : { viewport: { width: 1280, height: 800 } };
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options, ...(fs.existsSync(kept) ? { storageState: kept } : {}) });
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && console.log("console:", m.text().slice(0, 200)));
  const scope = async () => ((await page.getByRole("dialog").count()) > 0 ? page.getByRole("dialog").last() : page);
  for (const step of steps) {
    const cut = step.indexOf(":"), what = cut < 0 ? step : step.slice(0, cut), value = cut < 0 ? "" : step.slice(cut + 1);
    try {
      if (what === "go") await page.goto(origin + value, { waitUntil: "load", timeout: 20000 }).then(() => page.waitForTimeout(900));
      else if (what === "click") { const at = await scope(); const named = (role) => at.getByRole(role, { name: value, exact: true }).filter({ visible: true }); const one = (await named("button").count()) ? named("button") : (await named("link").count()) ? named("link") : (await named("menuitem").count()) ? named("menuitem") : at.getByText(value, { exact: true }).filter({ visible: true }); await one.first().click({ timeout: 8000 }); await page.waitForTimeout(600); }
      else if (what === "fill") { const eq = value.indexOf("="); await (await scope()).getByLabel(value.slice(0, eq)).first().fill(value.slice(eq + 1), { timeout: 8000 }); }
      else if (what === "check") await (await scope()).getByLabel(value).first().check({ timeout: 8000 });
      else if (what === "wait") await page.getByText(value).filter({ visible: true }).first().waitFor({ timeout: Number(process.env.WAIT ?? 60000) });
      else if (what === "gone") await page.getByText(value).first().waitFor({ state: "hidden", timeout: Number(process.env.WAIT ?? 60000) });
      else if (what === "pause") await page.waitForTimeout(Number(value));
      else if (what === "key") await page.keyboard.press(value);
      else if (what === "eval") console.log(await page.evaluate(value));
      else if (what === "shot") await page.screenshot({ path: `${home}/shots/${value}-${kind}.png` });
      else if (what === "say") console.log(new Date().toISOString().slice(11, 19), (await (await scope()).locator(await page.getByRole("dialog").count() ? "xpath=." : "body").first().innerText()).replace(/\n+/g, " | ").slice(0, 1500));
    } catch (error) { console.log(`FAILED ${step}: ${error.message.split("\n")[0]}`); await page.screenshot({ path: `${home}/shots/failed-${kind}.png` }); break; }
  }
  await context.storageState({ path: kept });
  await browser.close();
})();
