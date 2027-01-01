import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import { OverviewPage } from "../src/browser/OverviewPage.js";
import { SystemSettingsPage } from "../src/browser/SystemSettingsPage.js";
import { backupNowWords } from "../src/browser/system-copy.js";
import type { SystemBackupNow, SystemBackups } from "../src/installation-protocol.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

/**
 * "Back up now" (ADR 0167 §13), on Settings → System and on the Overview: what is offered when, what is
 * said until it is done, and that the button never outlives the reason for it.
 */

const apiBaseUrl = "https://ekklesia.example.test";
const NOW = new Date("2026-12-20T06:15:00Z");
const BEFORE = "2026-12-18T03:15:00Z";
const ASKED = "2026-12-20T06:14:58Z";
const BACK = { href: "/settings", label: "Back to Settings", onBack: () => undefined };
const FAILED: SystemBackups = { lastSuccessAt: BEFORE, problem: "backup", state: "failed" };
const GOOD: SystemBackups = { lastSuccessAt: BEFORE, state: "backed-up" };
const DONE: SystemBackups = { lastSuccessAt: "2026-12-20T06:14:59Z", state: "backed-up" };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  beginSteps();
  vi.useFakeTimers();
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
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const query = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const button = () => query("backup-now");
const words = () => query("backup-now-words")?.textContent;
const done = () => query("backup-done")?.textContent;

/** The server: what it says now, and what it answers when it is asked for a backup. */
function server(backups: SystemBackups, backupNow: SystemBackupNow = { offered: true }) {
  const it = {
    asked: 0,
    backupNow,
    backups,
    onAsk: (): Response | Promise<Response> => {
      it.backupNow = { offered: true, waitingSince: ASKED };
      return Response.json({ state: "waiting" }, { status: 202 });
    },
    reads: 0,
    system: (): Response =>
      Response.json({
        backupNow: it.backupNow,
        backups: it.backups,
        certificates: { state: "ok" },
        channel: "release",
        modules: [],
        setup: false,
        version: "0.2.15",
      }),
  };
  const config = {
    apiBaseUrl,
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      if (pathname === "/api/v1/installation/backup") {
        expect(init?.method).toBe("POST");
        expect(init?.credentials).toBe("include");
        expect(init?.body).toBeUndefined();
        it.asked += 1;
        return it.onAsk();
      }
      expect(pathname).toBe("/api/v1/installation/system");
      it.reads += 1;
      return it.system();
    }) as unknown as typeof fetch,
  };
  return Object.assign(it, { config });
}

const PAGES = {
  Overview: (config: ReturnType<typeof server>["config"]) => (
    <OverviewPage
      config={config}
      history={createMemoryHostHistory("/")}
      now={() => NOW}
      offerDiscover={false}
      presentation={{ logo: null, name: "Grace Community Church" }}
      sections={["system"]}
    />
  ),
  System: (config: ReturnType<typeof server>["config"]) => (
    <SystemSettingsPage back={BACK} config={config} now={() => NOW} />
  ),
};

async function open(page: keyof typeof PAGES, it: ReturnType<typeof server>): Promise<void> {
  await act(async () => root.render(PAGES[page](it.config)));
  await settle();
}

async function press(): Promise<void> {
  await act(async () => button()?.click());
  await settle();
}

describe.each(["System", "Overview"] as const)("Back up now on %s", (page) => {
  it("asks once, follows it until it is done, and then stops asking", async () => {
    const it = server(FAILED);
    await open(page, it);
    expect(button()?.textContent).toBe("Try again");
    expect(words()).toBe("");
    button()?.focus();
    await press();
    expect(it.asked).toBe(1);
    expect(button()).toBeNull();
    expect(words()).toBe("Waiting to start");
    // The button is gone, and whoever pressed it is still at the same place.
    expect(document.activeElement).toBe(query("backup-now-words"));

    it.backupNow = { offered: true };
    it.backups = { ...FAILED, runningSince: ASKED };
    await pass(2_500);
    expect(words()).toBe("Backup running");
    expect(button()).toBeNull();
    // A backup that isn't done changes nothing about how well the church is protected.
    expect(container.textContent).toContain("Backup failed");
    expect(done()).toBe("");

    it.backups = DONE;
    await pass(10_000);
    expect(container.textContent).not.toContain("Backup failed");
    expect(container.textContent).not.toContain("Backup running");
    expect(done()).toBe("Backup done");
    const { reads } = it;
    await pass(600_000);
    expect(it.reads).toBe(reads);
    expect(it.asked).toBe(1);
    // On the Overview the notice has gone with it, and they go on from where that was.
    expect(document.activeElement).toBe(
      query(page === "Overview" ? "backup-done" : "backup-now-words"),
    );
  });

  it("offers it again when that backup fails, and doesn't say that it is done", async () => {
    const it = server(FAILED);
    await open(page, it);
    await press();
    it.backupNow = { offered: true };
    await pass(2_500);
    expect(button()?.textContent).toBe("Try again");
    expect(words()).toBe("");
    expect(done()).toBe("");
  });

  it("says nothing newer than the server does while it is being asked", async () => {
    const it = server(FAILED);
    let answer: (response: Response) => void = () => undefined;
    it.onAsk = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    await open(page, it);
    await press();
    expect(button()).toBeNull();
    expect(words()).toBe("Waiting to start");
    // The server took it, and can't be read for a moment: nothing to press a second time.
    it.system = () => Response.json({ code: "UNAVAILABLE" }, { status: 503 });
    await act(async () => answer(Response.json({ state: "waiting" }, { status: 202 })));
    await settle();
    expect(button()).toBeNull();
    expect(it.asked).toBe(1);
  });

  it("says when the server couldn't be asked, and lets it be tried again", async () => {
    const it = server({ ...FAILED, state: "overdue" });
    const { onAsk } = it;
    for (const failing of [
      () => Response.json({ code: "BACKUP_REQUEST_FAILED" }, { status: 503 }),
      () => {
        throw new TypeError("network");
      },
      () => Response.json({ state: "something new" }, { status: 202 }),
    ]) {
      it.onAsk = failing;
      await open(page, it);
      await press();
      expect(words()).toBe("The server couldn't be asked.");
      expect(button()?.textContent).toBe("Try again");
      expect(container.textContent).not.toContain("BACKUP_REQUEST_FAILED");
    }
    it.onAsk = onAsk;
    await press();
    expect(words()).toBe("Waiting to start");
    expect(it.asked).toBe(4);
  });

  it("goes when this server takes no requests, or no longer does", async () => {
    const it = server(FAILED);
    it.onAsk = () => {
      it.backupNow = { offered: false };
      return Response.json({ code: "BACKUP_UNAVAILABLE" }, { status: 409 });
    };
    await open(page, it);
    await press();
    expect(button()).toBeNull();
    expect(query("backup-now-words")).toBeNull();
    expect(container.textContent).toContain("Backup failed");
  });

  it("isn't the answer to a check that failed", async () => {
    await open(page, server({ ...FAILED, problem: "check" }));
    expect(container.textContent).toContain("Backup check failed");
    // On the Backups card it is always there; the Overview offers only what helps.
    expect(button()?.textContent).toBe(page === "System" ? "Back up now" : undefined);
  });
});

describe("Back up now on the Backups card", () => {
  it("is offered when all is well, and shows one that the server started by itself", async () => {
    const it = server(GOOD);
    await open("System", it);
    expect(button()?.textContent).toBe("Back up now");
    // Nothing is under way, so the page reads once.
    await pass(600_000);
    expect(it.reads).toBe(1);

    await act(async () => root.render(null));
    it.backups = { ...GOOD, runningSince: ASKED };
    await open("System", it);
    expect(button()).toBeNull();
    expect(words()).toBe("Backup running");
    expect(query("system-backups-status")?.textContent).toContain("Backed up");
  });

  it("keeps what it shows when it can't be read again, and goes on asking", async () => {
    const it = server(GOOD, { offered: true, waitingSince: ASKED });
    await open("System", it);
    const { system } = it;
    it.system = () => Response.json({ code: "UNAVAILABLE" }, { status: 503 });
    await pass(2_500);
    expect(words()).toBe("Waiting to start");
    expect(query("system-load-failed")).toBeNull();
    it.system = system;
    it.backupNow = { offered: true };
    it.backups = DONE;
    await pass(10_000);
    expect(button()?.textContent).toBe("Back up now");
    expect(done()).toBe("Backup done");
  });

  it("goes with the rest of the page for someone it isn't for any more", async () => {
    const it = server(GOOD, { offered: true, waitingSince: ASKED });
    await open("System", it);
    it.system = () => Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    await pass(2_500);
    expect(container.textContent).toContain("System isn't available to you");
    expect(query("system-backups")).toBeNull();
    const { reads } = it;
    await pass(600_000);
    expect(it.reads).toBe(reads);
  });
});

describe("what is said about a backup that was asked for", () => {
  const said = (backups: SystemBackups, backupNow: SystemBackupNow = { offered: true }) =>
    backupNowWords({ backupNow, backups }, NOW);

  it("is offered wherever this server has a place for backups and says how they are", () => {
    for (const state of ["place-set", "first-running", "backed-up"] as const) {
      expect(said({ state })).toEqual({ press: "Back up now" });
    }
    for (const state of ["not-set-up", "not-reported", "unreadable"] as const) {
      expect(said({ state })).toEqual({});
      expect(said({ state }, { offered: false })).toEqual({});
    }
    expect(said(GOOD, { offered: false })).toEqual({});
  });

  it("doesn't repeat what the badge says of the first one", () => {
    expect(said({ runningSince: ASKED, state: "first-running" })).toEqual({ moving: "running" });
    expect(said({ ...GOOD, runningSince: ASKED, state: "first-running" })).toEqual({
      moving: "running",
      words: "Backup running",
    });
  });

  it("says where the reason is when it waits for long", () => {
    expect(said(GOOD, { offered: true, waitingSince: "2026-12-20T05:46:00Z" })).toEqual({
      moving: "waiting",
      words: "Waiting to start",
    });
    expect(said(GOOD, { offered: true, waitingSince: "2026-12-20T05:44:00Z" })).toEqual({
      moving: "waiting",
      words: "Still waiting to start. The server's status shows why.",
    });
  });

  it("says why this server refused, and lets it be tried again", () => {
    expect(
      (["elsewhere", "unfinished", "no-kit"] as const).map((refused) =>
        said(FAILED, { offered: true, refused }),
      ),
    ).toEqual([
      { press: "Try again", words: "Not started. Another server has taken over." },
      {
        press: "Try again",
        words: "Not started. Something else isn't finished. The server's status shows why.",
      },
      { press: "Try again", words: "Not started. Make a recovery kit first." },
    ]);
  });
});
