import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import { OverviewPage } from "../src/browser/OverviewPage.js";
import type { SettingsSection } from "../src/dashboard-routes.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

/**
 * The Overview (ADR 0135 §9): what setup has left to do and what is wrong with the backups, for as
 * long as it is so, and only to whoever may do something about it.
 */

const apiBaseUrl = "https://ekklesia.example.test";
const NOW = new Date("2026-12-20T06:15:00Z");
const OWNER: readonly SettingsSection[] = ["branding", "email", "displays", "discover", "system"];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  beginSteps();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.useRealTimers();
  await endSteps(() => root.unmount());
  container.remove();
});

const settle = () =>
  act(async () => {
    for (let index = 0; index < 20; index += 1) {
      await Promise.resolve();
    }
  });
const query = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
const text = () => container.textContent ?? "";
const left = () =>
  [...container.querySelectorAll('[data-testid^="overview-left-"]')].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);

const LOGO = { mediaType: "image/png", url: `${apiBaseUrl}/api/v1/installation/logo/a` } as const;
const ICON = { mediaType: "image/png", url: `${apiBaseUrl}/api/v1/installation/logo/b` } as const;
/** An installation that has everything. */
const DONE = {
  backups: { lastSuccessAt: "2026-12-20T03:15:00Z", state: "backed-up" } as Record<string, unknown>,
  devices: [{ id: "device-1", name: "Foyer TV", permissions: [], revoked: false }],
  compactLogo: null as typeof ICON | null,
  logo: LOGO as typeof LOGO | null,
  mail: { source: "dashboard", status: "ready" },
  modules: [
    { id: "signage", name: "Signage", restartRequired: false, state: "running", version: "0.3.0" },
  ],
  name: "Grace Community Church" as string | null,
  setup: false,
};
const NEW = {
  ...DONE,
  devices: [],
  logo: null,
  mail: { source: "dashboard", status: "not-configured" },
  modules: [],
  name: null,
};

async function render(
  has: Partial<typeof DONE> = {},
  sections: readonly SettingsSection[] = OWNER,
  offerDiscover = false,
) {
  const it = { ...DONE, ...has };
  const calls: string[] = [];
  const answers: Record<string, () => Response> = {
    "/api/v1/devices": () => Response.json({ devices: it.devices }),
    "/api/v1/installation/mail": () =>
      Response.json({ editable: true, revision: null, settings: null, ...it.mail }),
    "/api/v1/installation/system": () =>
      Response.json({
        backups: it.backups,
        certificates: { state: "ok" },
        channel: "release",
        modules: it.modules,
        setup: it.setup,
        version: "0.2.12",
      }),
  };
  const config = {
    apiBaseUrl,
    fetch: vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input));
      calls.push(pathname);
      return answers[pathname]?.() ?? Response.json({ code: "NOT_FOUND" }, { status: 404 });
    }) as unknown as typeof fetch,
  };
  await act(async () => {
    root.render(
      <OverviewPage
        config={config}
        history={createMemoryHostHistory("/")}
        now={() => NOW}
        offerDiscover={offerDiscover}
        presentation={it}
        sections={sections}
      />,
    );
  });
  await settle();
  return { answers, calls, has: it };
}

describe("the Overview", () => {
  it("leads to what is left to set up, and says how far the first backup is", async () => {
    await render({ ...NEW, backups: { state: "first-running" } });
    expect(text()).toContain("Finish setting up");
    expect(text()).toContain("Web address");
    expect(text()).toContain("Recovery kit");
    expect(text()).toContain("First backup running");
    expect(text()).toContain("Not protected until it is done and checked.");
    expect(left()).toEqual([
      ["Church name and logo", "/settings/branding"],
      ["Email", "/settings/email"],
      ["Displays", "/settings/displays"],
      ["Modules", "/settings/discover"],
    ]);
    expect(query("overview-backups")).toBeNull();
    expect(text()).not.toContain("Nothing to show yet");
  });

  it("has nothing to say once all of it is there", async () => {
    await render();
    expect(query("overview-finish")).toBeNull();
    expect(query("overview-backups")).toBeNull();
    expect(text()).toContain("Nothing to show yet");
  });

  it("doesn't ask for good for what a church may do without", async () => {
    await render({ devices: [], logo: null, modules: [] });
    expect(query("overview-finish")).toBeNull();
    // A server that can't send email has nothing to set up there.
    await render({ mail: { source: "none", status: "unavailable" } });
    expect(query("overview-finish")).toBeNull();
  });

  it("takes either logo as the church's logo: an Icon alone leaves nothing to do there", async () => {
    // Email still needs setting up, so the list of what is left is shown.
    const email = { mail: { source: "dashboard", status: "not-configured" } };
    await render({ ...email, compactLogo: ICON, logo: null });
    expect(left()).toEqual([["Email", "/settings/email"]]);
    await render({ ...email, compactLogo: null, logo: LOGO });
    expect(left()).toEqual([["Email", "/settings/email"]]);
    await render({ ...email, compactLogo: null, logo: null });
    expect(left()).toEqual([
      ["Church name and logo", "/settings/branding"],
      ["Email", "/settings/email"],
    ]);
  });

  it("says that nothing is protected while there are no backups, and names no kit", async () => {
    await render({ ...NEW, backups: { state: "not-set-up" } });
    expect(query("overview-backups")?.textContent).toContain("Not protected yet");
    expect(query("overview-backups")?.textContent).toContain("Nothing is backed up.");
    expect(query("overview-finish")?.textContent).not.toContain("Recovery kit");
    expect(query("overview-finish")?.textContent).not.toContain("Backup");
  });

  it("sets backups up in the guided setup, where the server can open it", async () => {
    await render({ backups: { state: "not-set-up" }, setup: true });
    const action = query("overview-backups-action") as HTMLButtonElement;
    expect(action.textContent).toBe("Set up backups");
    await act(async () => action.click());
    expect(query("setup-dialog")?.textContent).toContain("Set up backups");
    expect(query("setup-password")).not.toBeNull();
    // Backups that are there and fail are looked at first.
    await render({ backups: { problem: "backup", state: "failed" }, setup: true });
    expect(query("overview-backups-action")?.textContent).toBe("What to check");
  });

  it.each([
    [{ problem: "backup", state: "failed" }, "Backup failed", "No backup yet."],
    [
      { lastSuccessAt: "2026-12-20T03:15:00Z", problem: "check", state: "failed" },
      "Backup check failed",
      "Last backup 3 hours ago.",
    ],
    [
      { lastSuccessAt: "2026-12-18T06:15:00Z", problem: "backup", state: "overdue" },
      "Backups overdue",
      "Last backup 2 days ago.",
    ],
    [{ state: "unreadable" }, "Backups can't be checked", "The server's status shows why."],
    [
      { state: "not-reported" },
      "Backups not reported",
      "This server doesn't report backups. Check them on the server itself.",
    ],
  ])("says what is wrong with them, and where to look: %o", async (backups, title, detail) => {
    await render({ backups });
    expect(query("overview-backups")?.querySelector("h2")?.textContent).toBe(title);
    expect(query("overview-backups")?.textContent).toContain(detail);
    expect(query("overview-backups-action")?.getAttribute("href")).toBe("/settings/system");
    expect(query("overview-finish")).toBeNull();
  });

  it("looks again until the first backup is done and checked, and no longer", async () => {
    vi.useFakeTimers();
    const { calls, has } = await render({ backups: { state: "place-set" } });
    expect(text()).toContain("Your first backup");
    expect(text()).toContain("First backup starts by itself");
    const once = calls.length;
    has.backups = { lastSuccessAt: "2026-12-20T06:14:00Z", state: "first-running" };
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(text()).toContain("First backup being checked");
    expect(calls).toHaveLength(2 * once);
    has.backups = DONE.backups;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(text()).toContain("Nothing to show yet");
    await act(() => vi.advanceTimersByTimeAsync(600_000));
    expect(calls).toHaveLength(3 * once);
  });

  it.each([
    [{ state: "place-set" }, "First backup starts by itself"],
    [{ problem: "backup", state: "failed" }, "Backup failed"],
  ])("keeps asking when the server doesn't say how they are, after %o", async (backups, words) => {
    vi.useFakeTimers();
    const { answers, calls, has } = await render({ backups });
    expect(text()).toContain(words);
    const answer = answers["/api/v1/installation/system"] as () => Response;
    const asks = () => calls.filter((path) => path === "/api/v1/installation/system").length;
    const minute = () => act(() => vi.advanceTimersByTimeAsync(60_000));
    const unknown = (): void => {
      expect(query("overview-backups")?.querySelector("h2")?.textContent).toBe("Backups not known");
      expect(query("overview-backups")?.textContent).toContain("This page keeps asking.");
      expect(query("overview-backups-action")?.getAttribute("href")).toBe("/settings/system");
      expect(text()).not.toContain("Nothing to show yet");
      expect(text()).not.toContain(words);
      expect(query("overview-finish")?.textContent ?? "").not.toContain("Recovery kit");
    };
    // A failure, an answer it doesn't know, and none at all: none of them says that all is well.
    for (const failing of [
      () => Response.json({ code: "UNAVAILABLE" }, { status: 503 }),
      () => Response.json({ backups: { state: "a new one" } }),
      () => {
        throw new TypeError("network");
      },
    ]) {
      answers["/api/v1/installation/system"] = failing;
      await minute();
      unknown();
    }
    answers["/api/v1/installation/system"] = answer;
    has.backups = DONE.backups;
    const before = asks();
    await minute();
    expect(asks()).toBe(before + 1);
    expect(query("overview-backups")).toBeNull();
    expect(text()).toContain("Nothing to show yet");
    await act(() => vi.advanceTimersByTimeAsync(600_000));
    expect(asks()).toBe(before + 1);
  });

  it("asks for nothing that this person may not see, and leaves out what could not be read", async () => {
    const { calls } = await render({ ...NEW, backups: { state: "not-set-up" } }, []);
    expect(calls).toEqual([]);
    expect(text()).toContain("Nothing to show yet");
    const some = await render(NEW, ["branding", "discover"], true);
    expect(some.calls).toEqual([]);
    expect(left()).toEqual([
      ["Church name and logo", "/settings/branding"],
      ["Modules", "/settings/discover"],
    ]);

    // The backups are not left out: that would look as if they were well.
    await render({ backups: { state: "a new one" } });
    expect(query("overview-finish")).toBeNull();
    expect(query("overview-backups")?.textContent).toContain("Backups not known");
    expect(text()).not.toContain("Nothing to show yet");
  });
});
