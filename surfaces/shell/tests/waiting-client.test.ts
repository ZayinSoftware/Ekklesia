import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type WaitingState, waitingCard, waitingPage } from "../src/waiting/index.js";

const began = Date.parse("2026-12-30T09:00:00Z");
const updating: WaitingState = { name: "updating", readyAt: null, stage: "installing" };

type Answer = () => Response | Promise<Response>;
const away: Answer = () => new Response("away", { status: 502 });
const card =
  (state: WaitingState): Answer =>
  () =>
    new Response(waitingCard(state, began), { headers: { "Ekklesia-Waiting": "page" } });
const home: Answer = () => Response.json({ logo: null, name: null });

/** The page with `client.ts` running in it, and what answers it from then on. */
async function open(state: WaitingState, pathname = "/") {
  const page = waitingPage({ look: { hasLogo: false, name: null }, now: began, script: "", state });
  document.head.innerHTML = '<meta content="light dark" name="color-scheme" />';
  document.body.innerHTML = /<body>(.*)<\/body>/su.exec(page)?.[1] ?? "";
  const answers = { api: away, now: card(state) };
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, pathname, reload });
  const asked = vi.fn(async (address: string) =>
    address.startsWith("/api/") ? answers.api() : answers.now(),
  );
  vi.stubGlobal("fetch", asked);
  vi.resetModules();
  await import("../src/waiting/client.js");
  const main = document.querySelector("main") as HTMLElement;
  return {
    answers,
    asked,
    reload,
    said: () => document.querySelector('[role="status"]')?.textContent,
    title: () => main.querySelector("h1")?.textContent,
    main,
  };
}

describe("the waiting page, open in a browser", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: began });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-ekklesia-appearance");
  });

  it("follows what the server does, and tells a screen reader each new stage", async () => {
    const page = await open(updating);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.said()).toBe("");
    page.answers.now = card({ name: "updating", readyAt: null, stage: "checking" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.said()).toBe("Updating. Checking");
    page.answers.now = card({ name: "undoing", stage: "stopping" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.title()).toBe("Putting the old version back");
    expect(document.title).toBe("Putting the old version back");
    expect(page.reload).not.toHaveBeenCalled();
  });

  it("stays as it is while a proxy answers for a server that is away, or nothing does", async () => {
    const page = await open(updating);
    page.answers.now = away;
    await vi.advanceTimersByTimeAsync(6_000);
    page.answers.now = () => Promise.reject(new TypeError("offline"));
    page.answers.api = () => Promise.reject(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.title()).toBe("Updating");
    expect(page.reload).not.toHaveBeenCalled();
  });

  it("says that it is done once the installer said so, and goes on by itself to the address it stands at", async () => {
    const page = await open(updating);
    page.answers.now = card({ name: "updated", readyAt: null });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.said()).toBe("All done. Back in a moment.");
    // The API answers for the page's own address, too: with an error, or with a page of its own.
    page.answers.now = () => new Response("<!doctype html>", { status: 200 });
    page.answers.api = home;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.title()).toBe("All done");
    expect(page.said()).toBe("All done. Opening the Dashboard.");
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(page.reload).toHaveBeenCalledTimes(1);
    const asked = page.asked.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.asked.mock.calls.length).toBe(asked);
  });

  it("says that the update didn't work, until somebody goes on or a minute has passed", async () => {
    const page = await open({ name: "stuck" });
    page.answers.now = card({ name: "undone" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.title()).toBe("The update didn’t work");
    // Nothing to press while nobody is answered.
    expect(page.main.querySelector("button")).toBeNull();
    page.answers.now = away;
    page.answers.api = home;
    await vi.advanceTimersByTimeAsync(2_000);
    page.main.querySelector<HTMLButtonElement>("button")?.click();
    expect(page.reload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.reload).toHaveBeenCalledTimes(2);
  });

  it("goes on at once on a screen, however the update ended: nobody there presses a button", async () => {
    for (const state of [{ name: "updated", readyAt: null }, { name: "undone" }] as const) {
      const page = await open(state, "/display/setup");
      page.answers.now = away;
      page.answers.api = home;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(page.reload).toHaveBeenCalledTimes(1);
      vi.clearAllTimers();
    }
  });

  it.each<[string, WaitingState]>([
    // It may have been undone since, all of it between two looks.
    ["was being checked", { name: "updating", readyAt: null, stage: "checking" }],
    ["was being put back", { name: "undoing", stage: "checking" }],
    // Whatever brought the server back meanwhile.
    ["needed help", { name: "stuck" }],
  ])("guesses nothing when the server is back and the update %s", async (_, state) => {
    const page = await open(state);
    const before = page.main.innerHTML;
    page.answers.now = away;
    page.answers.api = home;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.main.innerHTML).toBe(before);
    expect(page.said()).toBe("");
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("guesses nothing from an end that it saw long ago: that may be another update's", async () => {
    const page = await open({ name: "updated", readyAt: null });
    page.answers.now = () => Promise.reject(new TypeError("offline"));
    page.answers.api = () => Promise.reject(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(20_000);
    page.answers.api = home;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.said()).toBe("");
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("goes on at once after a change of the modules", async () => {
    const page = await open({ name: "restarting", readyAt: null });
    page.answers.now = away;
    page.answers.api = home;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("isn't misled by a page in the API's place that a proxy or a hotel network shows", async () => {
    const page = await open(updating);
    page.answers.now = () => new Response("<h1>Sign in to the network</h1>", { status: 200 });
    page.answers.api = () =>
      new Response("<h1>Sign in to the network</h1>", { headers: { "Content-Type": "text/html" } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.title()).toBe("Updating");
    expect(page.reload).not.toHaveBeenCalled();
  });

  it("keeps what to do open while the page is brought up to date", async () => {
    const page = await open({ name: "stuck" });
    const details = page.main.querySelector("details") as HTMLDetailsElement;
    details.open = true;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(page.main.querySelector("details")?.open).toBe(true);
  });

  it("is light or dark as this browser last had the Dashboard", async () => {
    window.localStorage.setItem("ekklesia.dashboard.appearance", "dark reduce");
    await open(updating);
    expect(document.documentElement.getAttribute("data-ekklesia-appearance")).toBe("dark");
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")).toBe(
      "dark",
    );
  });
});
