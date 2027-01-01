import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemSettingsPage } from "../src/browser/SystemSettingsPage.js";
import { backupsFact, systemLandingLine } from "../src/browser/system-copy.js";
import type { InstallationSystem } from "../src/installation-protocol.js";
import { PLATFORM_UPDATE_PATH } from "../src/platform-update-protocol.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Settings → System (ADR 0130): the version, the modules, and whether backups and certificates are
 * fine, each as one short line in plain words, and never a word of how the server works. Only the
 * church's time zone can be changed there (ADR 0142; `time-zone-card.test.tsx`). What an owner can ask
 * for from there is `backup-now.test.tsx`'s and `setup-dialog.test.tsx`'s.
 */

const apiBaseUrl = "https://ekklesia.example.test";
const NOW = new Date("2026-12-20T06:15:00Z");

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
  await endSteps(() => root.unmount());
  container.remove();
});

const RELEASE: InstallationSystem = {
  backupNow: { offered: false },
  backups: { lastSuccessAt: "2026-12-20T03:15:00Z", state: "backed-up" },
  certificates: { state: "ok", validUntil: "2027-03-01T00:00:00Z" },
  channel: "release",
  modules: [
    {
      id: "calendar",
      name: "Calendar",
      restartRequired: false,
      state: "disabled",
      version: "1.0.0",
    },
    { id: "signage", name: "Signage", restartRequired: true, state: "running", version: "0.3.0" },
    { id: "stream", name: "Stream", restartRequired: false, state: "blocked", version: "0.1.0" },
  ],
  setup: false,
  version: "0.2.11",
};

const BACK = { href: "/settings", label: "Back to Settings", onBack: () => undefined };

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function serve(...answers: (() => Response)[]) {
  const calls: string[] = [];
  let next = 0;
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/api/v1/installation/settings/time-zone") {
      return Response.json({ revision: 0, timeZone: null });
    }
    // The platform's own update is `platform-update-page.test.tsx`'s.
    if (pathname === PLATFORM_UPDATE_PATH) {
      return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    calls.push(pathname);
    const answer = answers[Math.min(next, answers.length - 1)];
    next += 1;
    if (answer === undefined) throw new Error("no answer");
    return answer();
  }) as unknown as typeof fetch;
  return { calls, config: { apiBaseUrl, fetch: fetchImplementation } };
}

async function render(...answers: (() => Response)[]): Promise<{ calls: string[] }> {
  const { calls, config } = serve(...answers);
  await act(async () => {
    root.render(
      <SystemSettingsPage back={BACK} config={config} now={() => NOW}>
        <p data-testid="review-card-slot">Review card</p>
      </SystemSettingsPage>,
    );
  });
  await settle();
  return { calls };
}

function required(testId: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (element === null) throw new Error(`Missing ${testId}`);
  return element;
}

/** What a screen reader says: the text without the badges' decorative symbols. */
function spoken(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent ?? "";
}

function said(testId: string): string {
  return spoken(required(testId));
}

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

describe("Settings → System", () => {
  it("opens the guided setup for what is done with the server itself, where it can", async () => {
    await render(() => Response.json(RELEASE));
    expect(query("system-server")).toBeNull();
    await act(() => root.render(null));
    await render(() => Response.json({ ...RELEASE, setup: true }));
    expect(said("system-server")).toContain("Move to a new server, or make a new recovery kit.");
    await act(async () => required("system-server-setup").click());
    expect(query("setup-password")).not.toBeNull();
    await act(() => root.render(null));
    await render(() =>
      Response.json({ ...RELEASE, backups: { state: "not-set-up" }, setup: true }),
    );
    expect(said("system-server")).toContain("Set up backups.");
  });

  it("shows the version, backups, certificates and modules, and changes nothing", async () => {
    const { calls } = await render(() => Response.json(RELEASE));
    expect(calls).toEqual(["/api/v1/installation/system"]);

    const page = required("settings-section-system");
    expect(page.querySelector("h1")?.textContent).toBe("System");
    // The title says what the page is: no sub-header (DESIGN.md §2.9).
    expect(page.querySelector(".ek-page-header__description")).toBeNull();
    // Permission review's card stays on top.
    expect(page.firstElementChild?.nextElementSibling?.getAttribute("data-testid")).toBe(
      "review-card-slot",
    );

    expect(said("system-version-status")).toBe("0.2.11");
    expect(query("system-version-detail")).toBeNull();
    expect(said("system-backups-status")).toBe("Backed up");
    expect(said("system-backups-detail")).toBe("Last backup 3 hours ago");
    expect(said("system-certificates-status")).toBe("Valid");
    expect(said("system-certificates-detail")).toMatch(/^Valid until .*2027/u);
    expect(query("system-backups-hint")).toBeNull();

    const rows = [...required("system-modules").querySelectorAll("li")].map((row) =>
      [...row.children].map(spoken),
    );
    expect(rows).toEqual([
      ["Calendar", "1.0.0", "Off"],
      ["Signage", "0.3.0", "On", "Restart needed"],
      ["Stream", "0.1.0", "Can't start"],
    ]);

    // Read-only but for the time zone, on a server that takes no requests: nothing else to type, pick or
    // press but Back.
    expect(page.querySelector("input, select, textarea, form")).toBeNull();
    expect(
      [...page.querySelectorAll("button")].map((button) => button.getAttribute("data-testid")),
    ).toEqual(["system-time-zone-change"]);
  });

  it("says a development build is one, with its exact build beside it", async () => {
    await render(() =>
      Response.json({
        ...RELEASE,
        channel: "development",
        version: "0.2.0-development+0123456789ab",
      }),
    );
    expect(said("system-version-status")).toBe("Development build");
    expect(said("system-version-detail")).toBe("0.2.0-development+0123456789ab");
  });

  it("says what needs attention, and where the reason is, without naming how the server works", async () => {
    await render(() =>
      Response.json({
        ...RELEASE,
        backups: { problem: "backup", state: "failed" },
        certificates: { state: "attention", validUntil: "2026-12-27T00:00:00Z" },
      }),
    );
    expect(said("system-backups-status")).toBe("Backup failed");
    expect(said("system-backups-detail")).toBe("No backup yet");
    expect(said("system-backups-hint")).toBe("The server's status shows why.");
    expect(said("system-certificates-status")).toBe("Needs attention");
    expect(said("system-certificates-detail")).toMatch(/^Valid until /u);
    expect(said("system-certificates-hint")).toBe("The server's status shows why.");
    expect(container.textContent).not.toMatch(/doctor|report|restic|ACME|\bCA\b|installer/iu);
  });

  it("keeps the last good backup's date beside a backup that needs attention", async () => {
    await render(() =>
      Response.json({
        ...RELEASE,
        backups: { lastSuccessAt: "2026-12-12T03:15:00Z", problem: "backup", state: "overdue" },
      }),
    );
    expect(said("system-backups-status")).toBe("Backups overdue");
    expect(said("system-backups-detail")).toMatch(/^Last backup on .*2026/u);
  });

  it("says plainly when backups are not set up, or nothing is reported", async () => {
    await render(() =>
      Response.json({
        ...RELEASE,
        backups: { state: "not-set-up" },
        certificates: { state: "not-reported" },
        modules: [],
      }),
    );
    expect(said("system-backups-status")).toBe("Not set up");
    expect(said("system-backups-detail")).toBe("Not protected yet");
    expect(query("system-backups-hint")).toBeNull();
    expect(said("system-certificates-status")).toBe("Not reported");
    expect(said("system-certificates-detail")).toBe("This server doesn't report certificates.");
    expect(said("system-modules-none")).toBe("No modules installed");

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render(() => Response.json({ ...RELEASE, backups: { state: "not-reported" } }));
    expect(said("system-backups-status")).toBe("Not reported");
    expect(said("system-backups-detail")).toBe("This server doesn't report backups.");
  });

  it("says that a backup protects nothing until one was restored to check it", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const lastSuccessAt = "2026-12-20T03:15:00Z";
    const words = (backups: InstallationSystem["backups"]) => {
      const { attention, badge, detail } = backupsFact(backups, now, "en-US");
      return [badge.label, badge.tone, detail, attention];
    };
    expect(words({ state: "place-set" })).toEqual([
      "Backup place set",
      "warning",
      "Not protected yet. The first backup starts by itself.",
      undefined,
    ]);
    expect(words({ state: "first-running" })).toEqual([
      "First backup running",
      "warning",
      "Not protected yet",
      undefined,
    ]);
    expect(words({ lastSuccessAt, state: "first-running" })).toEqual([
      "Backup not checked yet",
      "warning",
      "Not protected yet",
      undefined,
    ]);
    expect(words({ lastSuccessAt, problem: "check", state: "failed" }).slice(0, 2)).toEqual([
      "Backup check failed",
      "warning",
    ]);
    expect(words({ lastSuccessAt, problem: "check", state: "overdue" }).slice(0, 2)).toEqual([
      "Backup check overdue",
      "warning",
    ]);
    expect(words({ lastSuccessAt, state: "backed-up" }).slice(0, 2)).toEqual([
      "Backed up",
      "success",
    ]);
  });

  it("tells someone it refuses that the page isn't theirs, and keeps the review card", async () => {
    await render(() => Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 }));
    expect(container.textContent).toContain("System isn't available to you");
    expect(query("review-card-slot")).not.toBeNull();
    expect(query("system-version")).toBeNull();
  });

  it("offers Retry when it could not be read, or the answer is not one it knows", async () => {
    const { calls } = await render(
      () => Response.json({ code: "INSTALLATION_SYSTEM_READ_FAILED" }, { status: 503 }),
      () => Response.json({ ...RELEASE, extra: "field" }),
      () => Response.json(RELEASE),
    );
    expect(query("system-load-failed")).not.toBeNull();
    expect(container.textContent).not.toContain("INSTALLATION_SYSTEM_READ_FAILED");

    await act(async () => {
      required("system-retry").click();
    });
    await settle();
    expect(query("system-load-failed")).not.toBeNull();

    await act(async () => {
      required("system-retry").click();
    });
    await settle();
    expect(query("system-load-failed")).toBeNull();
    expect(said("system-version-status")).toBe("0.2.11");
    expect(calls).toHaveLength(3);
  });
});

describe("System's line on the Settings landing page", () => {
  it("is the version, and names only what needs attention", () => {
    expect(systemLandingLine(RELEASE)).toBe("Version 0.2.11");
    expect(systemLandingLine({ ...RELEASE, backups: { problem: "check", state: "overdue" } })).toBe(
      "Version 0.2.11 · Backups need attention",
    );
    expect(
      systemLandingLine({
        ...RELEASE,
        backups: { state: "unreadable" },
        certificates: { state: "attention" },
      }),
    ).toBe("Version 0.2.11 · Backups and certificates need attention");
    expect(
      systemLandingLine({
        ...RELEASE,
        backups: { state: "not-set-up" },
        certificates: { state: "not-reported" },
      }),
    ).toBe("Version 0.2.11");
  });
});
