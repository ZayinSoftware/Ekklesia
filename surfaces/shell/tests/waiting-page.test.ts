// @vitest-environment node
import { readFile } from "node:fs/promises";
import { designToken, ekklesiaDesignTokens } from "@ekklesia/design-tokens";
import { describe, expect, it } from "vitest";
import {
  parseWaitingState,
  WAITING_STATE_UNKNOWN,
  WAITING_STYLESHEET,
  type WaitingLook,
  type WaitingState,
  waitingCard,
  waitingPage,
} from "../src/waiting/index.js";

const file = (value: Record<string, unknown>): string =>
  JSON.stringify({ format: "ekklesia-waiting", version: 1, ...value });
const since = "2026-12-30T09:00:00Z";
const began = Date.parse(since);
const look = { hasLogo: false, name: "Grace Community Church" };
const text = (html: string): string =>
  html
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

describe("what the installer says", () => {
  it("is read when it is exactly what an installer writes", () => {
    expect(
      parseWaitingState(file({ state: "updating", stage: "installing", since, seconds: 240 })),
    ).toEqual({ name: "updating", readyAt: began + 240_000, stage: "installing" });
    expect(
      parseWaitingState(file({ state: "updating", stage: "backup", since, seconds: null })),
    ).toEqual({ name: "updating", readyAt: null, stage: "backup" });
    expect(parseWaitingState(file({ state: "undoing", stage: "putting-back" }))).toEqual({
      name: "undoing",
      stage: "putting-back",
    });
    expect(parseWaitingState(file({ state: "stuck" }))).toEqual({ name: "stuck" });
    expect(parseWaitingState(file({ state: "restarting", since, seconds: 60 }))).toEqual({
      name: "restarting",
      readyAt: began + 60_000,
    });
  });

  it("is each of the files that the installer's own test had it write", async () => {
    const told = await readFile(new URL("fixtures/waiting-states.jsonl", import.meta.url), "utf8");
    const ready = { readyAt: began + 120_000 };
    expect(told.trimEnd().split("\n").map(parseWaitingState)).toEqual([
      { name: "updating", stage: "backup", ...ready },
      { name: "updating", stage: "installing", ...ready },
      { name: "updated", ...ready },
      { name: "updating", stage: "checking", ...ready },
      { name: "undoing", stage: "stopping" },
      { name: "undoing", stage: "putting-back" },
      { name: "undoing", stage: "checking" },
      { name: "undone" },
      { name: "stuck" },
      { name: "restarting", ...ready },
      { name: "updating", stage: "backup", readyAt: null },
    ]);
  });

  it.each([
    ["nothing", ""],
    ["half a file", '{"format":"ekklesia-waiting","ver'],
    ["no object", "[]"],
    ["null", "null"],
    ["another format", JSON.stringify({ format: "other", state: "stuck", version: 1 })],
    ["another version", JSON.stringify({ format: "ekklesia-waiting", state: "stuck", version: 2 })],
    ["another state", file({ state: "<b>hacked</b>" })],
    ["another stage", file({ state: "updating", stage: "stopping", since, seconds: 1 })],
    ["no stage", file({ state: "undoing" })],
    ["no moment", file({ state: "updating", stage: "backup", since: "soon", seconds: 1 })],
    [
      "a moment that isn't",
      file({ state: "restarting", since: "2026-13-41T99:99:99Z", seconds: 1 }),
    ],
    ["no time at all", file({ state: "updating", stage: "backup", since, seconds: 0 })],
    ["half a second", file({ state: "updating", stage: "backup", since, seconds: 0.5 })],
    ["two days", file({ state: "updating", stage: "backup", since, seconds: 172_800 })],
    ["words for a time", file({ state: "updating", stage: "backup", since, seconds: "240" })],
  ])("is no state when it is %s", (_name, content) => {
    expect(parseWaitingState(content)).toBe(WAITING_STATE_UNKNOWN);
  });
});

describe("the waiting page", () => {
  const at = (stage: "backup" | "installing" | "checking"): WaitingState => ({
    name: "updating",
    readyAt: began + 240_000,
    stage,
  });

  it("says what is done now, what was, and what comes", () => {
    expect(text(waitingCard(at("backup"), began))).toBe(
      "Updating Back in about 4 minutes. You can close this page. Making a backup : Now Installing : Next Checking : Next",
    );
    expect(text(waitingCard(at("installing"), began))).toContain(
      "Making a backup : Done Installing : Now Checking : Next",
    );
    expect(waitingCard(at("checking"), began).match(/aria-current="step"/gu)).toHaveLength(1);
  });

  it("calls an estimate one, and never counts below zero", () => {
    const words = (after: number): string => text(waitingCard(at("installing"), began + after));
    expect(words(1)).toContain("Back in about 4 minutes.");
    expect(words(60_000)).toContain("Back in about 3 minutes.");
    expect(words(180_000)).toContain("Back in about a minute.");
    expect(words(239_999)).toContain("Back in about a minute.");
    for (const late of [240_000, 10_000_000]) {
      expect(words(late)).toContain("This is taking longer than usual.");
      expect(words(late)).not.toMatch(/minute|\d/u);
    }
    expect(text(waitingCard({ name: "updating", readyAt: null, stage: "backup" }, began))).toMatch(
      /^Updating You can close this page\./u,
    );
  });

  it("says that an update didn't work, what is done about it, and that nothing is lost", () => {
    expect(text(waitingCard({ name: "undoing", stage: "putting-back" }, began))).toBe(
      "Putting the old version back The update didn’t work. Everything saved is still there. Stopping : Done Putting back : Now Checking : Next",
    );
  });

  it("says how an update ended while the server isn't back yet, with nothing to press", () => {
    const updated = (now: number) =>
      text(waitingCard({ name: "updated", readyAt: began + 60_000 }, now));
    expect(updated(began)).toBe(
      "All done Back in a moment. Making a backup : Done Installing : Done Checking : Done",
    );
    expect(updated(began + 60_000)).toContain("All done This is taking longer than usual.");
    const undone = waitingCard({ name: "undone" }, began);
    expect(text(undone)).toBe(
      "The update didn’t work The old version is back. Everything saved is still there.",
    );
    expect(undone).not.toContain("<button");
  });

  it("says what an owner can do when the old version isn't back either", () => {
    const words = text(waitingCard({ name: "stuck" }, began));
    expect(words).toContain("The server needs help");
    expect(words).toContain("Your backup is safe.");
    expect(words).toContain("What to do");
    expect(words).toContain("recovery kit");
  });

  it("says no more than that the server is starting again while its modules change", () => {
    expect(text(waitingCard({ name: "restarting", readyAt: began + 60_000 }, began))).toBe(
      "Back in a moment The server is starting again.",
    );
    expect(text(waitingCard({ name: "restarting", readyAt: began }, began))).toBe(
      "Back in a moment This is taking longer than usual.",
    );
  });

  const page = (given: WaitingLook = look): string =>
    waitingPage({ look: given, now: began, script: "void 0;", state: at("backup") });

  it("tells a screen reader another stage, and not another minute", () => {
    const said = (state: WaitingState, now: number): string | undefined =>
      /data-said="([^"]*)"/u.exec(waitingCard(state, now))?.[1];
    expect(said(at("installing"), began)).toBe("Updating. Installing");
    expect(said(at("installing"), began + 120_000)).toBe(said(at("installing"), began));
    expect(said(at("checking"), began)).not.toBe(said(at("installing"), began));
    expect(page()).toContain('role="status"');
  });

  it("shows the church's name as text, and its logo when there is one", () => {
    expect(page()).toContain("<span>Grace Community Church</span>");
    expect(page()).not.toContain("<img");
    expect(page({ hasLogo: true, name: null })).toContain('src="/assets/ekklesia-waiting/logo"');
    expect(page({ hasLogo: false, name: `<img src=x onerror="a('b')">&` })).toContain(
      "<span>&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;</span>",
    );
    expect(page({ hasLogo: false, name: null })).not.toContain("<header");
  });

  it("names no product, no version and no address, in none of its states", () => {
    const states: readonly WaitingState[] = [
      at("backup"),
      { name: "undoing", stage: "checking" },
      { name: "stuck" },
      { name: "updated", readyAt: null },
      { name: "undone" },
      WAITING_STATE_UNKNOWN,
    ];
    for (const state of states) {
      const words = text(
        waitingPage({
          look: { hasLogo: false, name: null },
          now: began,
          script: "",
          state,
        }).replace(/<style>.*<\/style>/su, ""),
      );
      expect(words).not.toMatch(/ekklesia|\d+\.\d+|https?:|\//iu);
    }
  });

  it("loads itself again without scripts, and asks to be kept nowhere", () => {
    expect(page()).toContain('<noscript><meta content="10" http-equiv="refresh" /></noscript>');
    expect(page()).toContain('<meta content="noindex" name="robots" />');
  });

  it("takes its colours from the shared tokens alone", () => {
    const own = WAITING_STYLESHEET.replace(ekklesiaDesignTokens.stylesheet("root"), "");
    expect(own.length).toBeLessThan(WAITING_STYLESHEET.length);
    expect(own).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/iu);
    expect(own).toContain(designToken("background.page"));
  });
});
