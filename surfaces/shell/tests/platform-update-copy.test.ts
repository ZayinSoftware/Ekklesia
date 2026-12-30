import { describe, expect, it } from "vitest";
import {
  aboutMinutes,
  ago,
  askProblem,
  nightLine,
  othersLine,
  pastLines,
  type UpdateCard,
  updateCard,
  updatedLine,
} from "../src/browser/platform-update-copy.js";
import type { PlatformUpdateView } from "../src/platform-update-protocol.js";

/**
 * What Settings → System says of an update of the platform (ADR 0152 §3, §13): one line for the state and one
 * button at most.
 */

const NOW = new Date(2026, 11, 30, 15, 0, 0);
const at = (hour: number, minute = 0, day = 30): string =>
  new Date(2026, 11, day, hour, minute).toISOString();
const HERE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

const READY: PlatformUpdateView = {
  available: true,
  blockedBy: [],
  completeAt: at(3, 10),
  history: [],
  installed: "0.2.15",
  last: null,
  lookedAt: at(3, 10),
  offer: {
    digest: "d".repeat(64),
    migrations: 2,
    repository: "https://github.com/example-org/platform",
    seconds: 330,
  },
  oldProxy: false,
  others: 0,
  plan: null,
  running: null,
  state: "ready",
  version: "0.2.16",
};
const BLOCKED: PlatformUpdateView = { ...READY, offer: null, state: "blocked" };
const last = (result: "installed" | "undone" | "missed", reason: string | null, when: string) => ({
  at: when,
  reason,
  result,
  version: "0.2.16",
});

/** The card as someone reads it: its title, its line, and its button. */
function read(
  view: PlatformUpdateView,
  options: {
    readonly updates?: readonly string[];
    readonly leaving?: boolean;
    readonly now?: Date;
  } = {},
): readonly (string | undefined)[] | undefined {
  const card: UpdateCard | undefined = updateCard(view, options.now ?? NOW, {
    hasUpdate: (id) => options.updates?.includes(id) ?? false,
    leaving: options.leaving ?? false,
    locale: "en-US",
    timeZone: HERE,
  });
  return card && [card.title, card.text, card.action?.label];
}

describe("the card", () => {
  it("is there only when there is a newer version, or an update under way", () => {
    expect(read({ ...READY, offer: null, state: "current", version: null })).toBeUndefined();
    expect(read(READY)).toEqual(["Version 0.2.16 is ready", undefined, "Update"]);
    expect(read({ ...READY, state: "preparing" })).toEqual([
      "Version 0.2.16 is available",
      "Getting it ready",
      undefined,
    ]);
    expect(read({ ...READY, state: "available" })).toEqual([
      "Version 0.2.16 is available",
      undefined,
      undefined,
    ]);
  });

  it("says when a planned one is, and that it can be taken back until it begins", () => {
    const planned = (when: string) =>
      read({ ...READY, plan: { at: when, id: "a".repeat(32), version: "0.2.16" } });
    expect(planned(at(3, 0, 31))).toEqual(["Version 0.2.16", "Tonight at 3 AM", "Cancel"]);
    expect(planned(at(15, 2))).toEqual(["Version 0.2.16", "In 2 minutes", "Cancel"]);
    expect(planned(at(15, 1))).toEqual(["Version 0.2.16", "In a minute", "Cancel"]);
    expect(planned(at(15, 0))).toEqual(["Version 0.2.16", "Starting", "Cancel"]);
    expect(planned(at(14, 50))).toEqual([
      "Version 0.2.16",
      "As soon as the server is free",
      "Cancel",
    ]);
  });

  it("names the module in the way, and leads to its update when it has one", () => {
    const calendar = { id: "calendar", name: "Calendar" };
    const signage = { id: "signage", name: "Signage" };
    const inTheWay = (...modules: (typeof calendar)[]) => ({
      ...BLOCKED,
      blockedBy: [{ modules, reason: "MODULE" }],
    });
    const title = "Version 0.2.16 is available";
    expect(read(inTheWay(calendar), { updates: ["calendar"] })).toEqual([
      title,
      "Calendar needs its update first",
      "See Calendar’s update",
    ]);
    expect(read(inTheWay(calendar, signage), { updates: ["calendar", "signage"] })).toEqual([
      title,
      "Calendar and Signage need their updates first",
      "See their updates",
    ]);
    expect(read(inTheWay(calendar))).toEqual([
      title,
      "Calendar doesn’t work with it yet",
      undefined,
    ]);
    // An update of the one doesn't help while the other has none.
    expect(read(inTheWay(calendar, signage), { updates: ["calendar"] })).toEqual([
      title,
      "Signage doesn’t work with it yet",
      undefined,
    ]);
    expect(read(inTheWay(calendar, signage))?.[1]).toBe(
      "Calendar and Signage don’t work with it yet",
    );
  });

  it("says what else is in the way, the first of it alone", () => {
    const reasons = ["NO_SPACE", "BACKUP"].map((reason) => ({ modules: [], reason }));
    expect(read({ ...BLOCKED, blockedBy: reasons })).toEqual([
      "Version 0.2.16 is available",
      "The server needs more free space",
      "Check again",
    ]);
  });

  it.each([
    ["NO_BACKUPS", "Set up backups first", "Check again"],
    ["BACKUP", "The last backup isn’t good, or its place doesn’t answer", "Check again"],
    ["UNFINISHED", "The server has something else to finish first", "Check again"],
    ["ELSEWHERE", "Another server is in charge now", undefined],
    ["NOT_WELL", "The server needs attention first. Its status shows why.", "Check again"],
    ["ATTENDED", "Someone has to be at the server for this one", undefined],
    ["FAILED", "It couldn’t be made ready", "Check again"],
    ["SOMETHING_NEW", "It couldn’t be made ready", "Check again"],
  ])("has words for %s", (reason, text, button) => {
    expect(read({ ...BLOCKED, blockedBy: [{ modules: [], reason }] })?.slice(1)).toEqual([
      text,
      button,
    ]);
  });

  it("says that the last one didn't work, and that nothing was lost", () => {
    const failed = { ...READY, last: last("undone", "NOT_STARTED", at(3, 9)) };
    const lost = "You’re on 0.2.15. Everything saved is still there.";
    expect(read(failed)).toEqual(["Last night’s update didn’t work", lost, "Try again"]);
    expect(read({ ...failed, last: last("undone", "NOT_STARTED", at(14, 30)) })?.[0]).toBe(
      "The update didn’t work",
    );
    expect(read({ ...failed, last: last("undone", "TIME", at(3, 9, 28)) })?.[0]).toBe(
      "The update didn’t work",
    );
    // For an hour nothing is ready: the server looks again when it is asked to, and says when it is too soon.
    const waits = updateCard({ ...failed, offer: null, state: "available" }, NOW, {
      hasUpdate: () => false,
      timeZone: HERE,
    });
    expect(waits?.action).toEqual({ kind: "look", label: "Try again" });
    expect(waits?.attention).toBe(true);
    expect(read({ ...failed, offer: null, state: "preparing" })?.[2]).toBeUndefined();
    // Another version is another matter.
    expect(read({ ...failed, version: "0.2.17" })?.[0]).toBe("Version 0.2.17 is ready");
    // What is in the way now is more use than what went wrong then.
    expect(
      read({
        ...BLOCKED,
        blockedBy: [{ modules: [], reason: "NO_SPACE" }],
        last: failed.last,
      })?.[1],
    ).toBe("The server needs more free space");
  });

  it("says why a planned one didn't run", () => {
    expect(read({ ...READY, last: last("missed", "OFF", at(5)) })).toEqual([
      "Version 0.2.16 is ready",
      "It didn’t run last night. The server was off.",
      "Update",
    ]);
    expect(read({ ...READY, last: last("missed", "BUSY", at(13)) })?.[1]).toBe(
      "It didn’t run. The server was busy with something else.",
    );
  });

  it("follows one that is under way", () => {
    const step = (name: string) =>
      read({ ...READY, running: { since: at(15), step: name, version: "0.2.16" } });
    expect(step("copying")).toEqual(["Updating to 0.2.16", undefined, undefined]);
    expect(step("something new")).toEqual(["Updating to 0.2.16", undefined, undefined]);
    expect(step("undoing")?.[0]).toBe("Putting the old version back");
    expect(step("finishing")?.[0]).toBe("Version 0.2.16 is installed");
    expect(step("stuck")).toEqual([
      "The server needs help",
      "The last update didn’t work. Ask the person who looks after it.",
      undefined,
    ]);
    // Asked for here, and the server went off to do it before it could say so.
    expect(read(READY, { leaving: true })).toEqual(["Updating to 0.2.16", undefined, undefined]);
  });
});

describe("words about time and people", () => {
  it("round a time away up, to whole minutes", () => {
    expect([0, 45, 60, 61, 90, 330].map(aboutMinutes)).toEqual([
      "about a minute",
      "about a minute",
      "about a minute",
      "about 2 minutes",
      "about 2 minutes",
      "about 6 minutes",
    ]);
  });

  it("count the others", () => {
    expect(othersLine(1)).toBe("Someone else is using it. They get 2 minutes to finish.");
    expect(othersLine(3)).toBe("3 others are using it. They get 2 minutes to finish.");
  });

  it("name the place when it isn't the time here, and the day when it isn't tonight", () => {
    const there = HERE === "Asia/Tokyo" ? "America/Chicago" : "Asia/Tokyo";
    const night = new Date("2026-12-30T18:00:00Z");
    const now = new Date("2026-12-30T09:00:00Z");
    expect(nightLine(night, now, "Asia/Tokyo", "en-US")).toBe(
      there === "Asia/Tokyo" ? "Tonight at 3 AM in Tokyo" : "Tonight at 3 AM",
    );
    expect(nightLine(new Date("2027-01-01T18:00:00Z"), now, "Asia/Tokyo", "en-US")).toMatch(
      /^Saturday at 3 AM/u,
    );
  });

  it("say how long ago something was", () => {
    const said = (when: string) => ago(new Date(when), NOW, "en-US");
    expect(said(at(14, 58))).toBe("just now");
    expect(said(at(3, 6))).toMatch(/^today at 3:06.AM$/u);
    expect(said(at(19, 41, 29))).toMatch(/^yesterday at 7:41.PM$/u);
    expect(said(at(18, 15, 12))).toBe("on Dec 12, 2026");
  });

  it("have an answer for everything that can go wrong", () => {
    expect(askProblem("OFFER_CHANGED")).toBe("There’s a newer one now. Look again.");
    expect(askProblem("UNREACHABLE")).toMatch(/can’t tell/u);
    expect(askProblem("ANYTHING")).toBe("Something went wrong. Nothing was changed.");
  });
});

describe("what there was", () => {
  const history = [
    { at: at(3, 6), from: "0.2.15", reason: null, result: "installed", to: "0.2.16" },
    { at: at(3, 4, 29), from: "0.2.15", reason: "NOT_STARTED", result: "undone", to: "0.2.16" },
    { at: at(5, 0, 28), from: "0.2.15", reason: "OFF", result: "missed", to: "0.2.16" },
    {
      at: new Date(2025, 11, 12, 18, 15).toISOString(),
      from: "0.2.14",
      reason: null,
      result: "installed",
      to: "0.2.15",
    },
  ] as const;

  it("is each version, when, and how it ended", () => {
    const lines = pastLines({ ...READY, history }, NOW, "en-US");
    expect(lines.map(({ badge, text, version }) => [version, badge.label, text])).toEqual([
      ["0.2.16", "Installed", undefined],
      ["0.2.16", "Didn’t work", "It didn’t start. The old version came back."],
      ["0.2.16", "Didn’t run", "The server was off."],
      ["0.2.15", "Installed", undefined],
    ]);
    const whens = lines.map(({ when }) => when.replaceAll("\u202f", " "));
    expect(whens).toEqual([
      "Today, 3:06 AM",
      "Yesterday, 3:04 AM",
      "December 28, 5:00 AM",
      "December 12, 2025, 6:15 PM",
    ]);
    expect(new Set(lines.map(({ key }) => key)).size).toBe(4);
  });

  it("says why, in words of its own for each reason there is", () => {
    const why = (result: "missed" | "undone", reasons: readonly string[]) =>
      pastLines(
        {
          ...READY,
          history: reasons.map((reason) => ({ at: at(3), from: "a", reason, result, to: "b" })),
        },
        NOW,
      ).map(({ text }) => text);
    expect(
      why("missed", [
        "OFF",
        "BUSY",
        "CHANGED",
        "MODULE",
        "NO_SPACE",
        "BACKUP",
        "ELSEWHERE",
        "NOT_WELL",
        "ATTENDED",
        "FAILED",
      ]),
    ).toEqual([
      "The server was off.",
      "The server was busy with something else.",
      "Something changed after you planned it.",
      "A module didn’t work with it any more.",
      "The server was too full.",
      "The last backup wasn’t good, or its place didn’t answer.",
      "Another server is in charge now.",
      "The server needed attention first.",
      "Something was in the way.",
      "Something was in the way.",
    ]);
    const back = "The old version came back.";
    expect(
      why("undone", [
        "BACKUP",
        "COPY",
        "MIGRATIONS",
        "NOT_STARTED",
        "NOT_WELL",
        "TIME",
        "STOPPED",
        "INTERRUPTED",
        "FAILED",
      ]),
    ).toEqual([
      `The backup before it didn’t work. ${back}`,
      `The server couldn’t keep a copy first. ${back}`,
      `It couldn’t take over what’s saved. ${back}`,
      `It didn’t start. ${back}`,
      `It didn’t run as it should. ${back}`,
      `It took too long. ${back}`,
      `It was cut off. ${back}`,
      `It was cut off. ${back}`,
      `Something went wrong. ${back}`,
    ]);
  });

  it("has the one that isn't over on top", () => {
    const open = (step: string) =>
      pastLines(
        { ...READY, history, running: { since: at(14), step, version: "0.2.16" } },
        NOW,
        "en-US",
      )[0]?.badge.label;
    expect(open("finishing")).toBe("Installed, not finished yet");
    expect(open("stuck")).toBe("Needs help");
    expect(open("copying")).toBe("Installed");
  });

  it("says when the version that runs came, and nothing when that isn't known", () => {
    const now = { ...READY, history, installed: "0.2.16" };
    expect(updatedLine(now, NOW, "en-US")).toMatch(/^Updated today at 3:06.AM$/u);
    expect(updatedLine({ ...now, installed: "0.2.17" }, NOW)).toBeUndefined();
    expect(updatedLine({ ...now, history: [] }, NOW)).toBeUndefined();
  });
});
