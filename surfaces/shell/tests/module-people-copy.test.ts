import { describe, expect, it } from "vitest";
import { PEOPLE_COPY, type PeopleCopy, peopleCopy } from "../src/browser/module-people-copy.js";
import type { ModulePeople, PeoplePart } from "../src/module-installer-protocol.js";
import { PEOPLE } from "./support/module-installer.js";

/** How the window words what a module says about people (ADR 0156 §8). */

const people = PEOPLE as unknown as ModulePeople;

type Parts = Pick<
  ModulePeople,
  "aboutNobody" | "content" | "kinds" | "passesOn" | "readable" | "searched" | "services" | "tasks"
>;
/** The same version again, or one whose `part` changed as `changes` says. */
function updated(part?: keyof Parts, change: object = {}): ModulePeople {
  const quiet = Object.fromEntries(
    Object.entries(people).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.map((item) => ({ ...item, changes: [] })) : value,
    ]),
  ) as unknown as ModulePeople;
  const given = { ...quiet, compared: true, noticeChanges: false };
  if (part === undefined) return given;
  const [first, ...rest] = given[part];
  return { ...given, [part]: [{ ...first, ...change }, ...rest] };
}

/** `heading: badge title | note | note` */
const lines = (sections: PeopleCopy["sections"]) =>
  sections.flatMap(({ heading, lines }) =>
    lines.map(
      ({ badge, notes, title }) =>
        `${heading}: ${[badge === undefined ? title : `[${badge}] ${title}`, ...notes].join(" | ")}`,
    ),
  );

describe("before a first install", () => {
  it("says what it knows, who gets it and where people can appear, and folds the rest away", () => {
    const copy = peopleCopy(people, false);
    expect(copy.summary).toBeUndefined();
    expect(lines(copy.sections)).toEqual([
      "It knows about people: Team | So that everyone knows who serves | Kept for 3 years",
      "It knows about people: Health notes | So that leaders can help | Sensitive · Kept until someone deletes it · Copied from People",
      "It connects to: Example Mail | Sends the newsletter | Gets: Team and Name (People) | In Switzerland and United States · Keeps it: 30 days | Also learns: When somebody opens the message",
      "It connects to: Maps | Shows the way | Gets nothing about people.",
      "People can appear in: Posts | Teams → Posts",
    ]);
    expect(lines(copy.more)).toEqual([
      "What it does with it: See a team | Team | Shown",
      "What it does with it: Send the newsletter | Team and Name (People) | Sent to Example Mail",
      "It also shows, from other modules: Name (People)",
      "Used to find people: Role | A match shows: Team",
      "Stored without encryption: Which team",
      "Stored without encryption: Since when | Only if you allow it.",
      "Tables that it says are about nobody: teams_team",
    ]);
    expect(copy.word).toBe(PEOPLE_COPY.wordAndChildren);
    expect(peopleCopy({ ...people, children: true }, false).word).toBe(PEOPLE_COPY.word);
    expect(copy.notice).toBe(
      "Say this in your privacy notice before you use it, so that people know first.",
    );
  });

  it("never says that an older module knows nothing, only that it doesn't say", () => {
    for (const updates of [false, true]) {
      expect(peopleCopy(null, updates)).toEqual({
        more: [],
        notice: undefined,
        sections: [],
        summary: PEOPLE_COPY.unsaid,
        word: undefined,
      });
    }
  });

  it("says as the module's word that it keeps no records about people, and where they can still be", () => {
    const nothing = {
      kinds: [],
      passesOn: [],
      readable: [],
      searched: [],
      services: [],
      tasks: [],
    };
    const copy = peopleCopy({ ...people, ...nothing, noticeChanges: false }, false);
    expect(copy.summary).toBe("It says that it keeps no records about people.");
    expect(lines(copy.sections)).toEqual(["People can appear in: Posts | Teams → Posts"]);
    expect([copy.word, copy.notice]).toEqual([undefined, undefined]);
  });

  it("says so when the module doesn't know where a service keeps it", () => {
    const [mail] = people.services;
    if (mail === undefined) throw new Error("Expected a service.");
    const services = [{ ...mail, alsoLearns: null, countries: null, keeps: "unknown" }];
    expect(lines(peopleCopy({ ...people, services }, false).sections)).toContain(
      "It connects to: Example Mail | Sends the newsletter | Gets: Team and Name (People) | Country unknown · How long it keeps it is unknown",
    );
  });
});

describe("before an update", () => {
  it("shows nothing but that nothing is new, and folds all of it away", () => {
    const copy = peopleCopy(updated(), true);
    expect(copy.summary).toBe("Nothing new about people.");
    expect(copy.sections).toEqual([]);
    expect(lines(copy.more)).toHaveLength(12);
    expect(copy.notice).toBeUndefined();
  });

  const team = "Team | So that everyone knows who serves";
  it.each<[string, keyof Parts, object, string]>([
    [
      "a new kind, which nobody can see yet",
      "kinds",
      { changes: ["new"] },
      `It knows about people: [New] ${team} | Kept for 3 years | Nobody can see it until you give someone access.`,
    ],
    [
      "another permission, with who has it",
      "kinds",
      { changes: ["permission"], readBy: { everyone: false, people: 12 } },
      `It knows about people: [Changed] ${team} | Kept for 3 years | 12 people can see it now.`,
    ],
    [
      "another permission that one person has",
      "kinds",
      { changes: ["permission"], readBy: { everyone: false, people: 1 } },
      `It knows about people: [Changed] ${team} | Kept for 3 years | One person can see it now.`,
    ],
    [
      "another permission that only owners have",
      "kinds",
      { changes: ["permission"], readBy: { everyone: false, people: 0 } },
      `It knows about people: [Changed] ${team} | Kept for 3 years | Only owners can see it now.`,
    ],
    [
      "another permission that everyone has",
      "kinds",
      { changes: ["permission"], readBy: { everyone: true, people: 3 } },
      `It knows about people: [Changed] ${team} | Kept for 3 years | Everyone who signs in can see it.`,
    ],
    [
      "another purpose",
      "kinds",
      { changes: ["purpose"], purpose: "So that we can plan" },
      "It knows about people: [Changed] Team | New purpose: So that we can plan | Kept for 3 years",
    ],
    [
      "another class and a longer period",
      "kinds",
      { changes: ["class", "period"], dataClass: "sensitive", days: 400 },
      `It knows about people: [Changed] ${team} | Now sensitive · Now kept for 400 days`,
    ],
    [
      "a longer history",
      "kinds",
      { changes: ["history"], recordedLike: "sensitive" },
      `It knows about people: [Changed] ${team} | Kept for 3 years | New: who opens it stays on record longer.`,
    ],
    [
      "a shorter history",
      "kinds",
      { changes: ["history"] },
      `It knows about people: [Changed] ${team} | Kept for 3 years | Now shorter: how long who opens it stays on record.`,
    ],
    [
      "a class that says less",
      "kinds",
      { changes: ["class"] },
      `It knows about people: [Changed] ${team} | Now ordinary · Kept for 3 years`,
    ],
    [
      "a copy, that nobody can leave out any more",
      "kinds",
      { changes: ["required", "copy"], copyOf: { module: "People", name: "Name" }, days: 365 },
      `It knows about people: [Changed] ${team} | Kept for one year · Now copied from People | People can’t leave it out any more.`,
    ],
    [
      "a task with another effect",
      "tasks",
      { changes: ["effect"], effect: "export" },
      "What it does with it: [Changed] See a team | Team | New: Saved as a file",
    ],
    [
      "a service that gets more, and that it now needs",
      "services",
      { alsoLearns: null, changes: ["receives", "required"] },
      "It connects to: [Changed] Example Mail | Sends the newsletter | Now gets: Team and Name (People) | In Switzerland and United States · Keeps it: 30 days | The module no longer works without it.",
    ],
    [
      "more to search",
      "searched",
      { changes: ["new"] },
      "Used to find people: [New] Role | A match shows: Team",
    ],
    [
      "a table about nobody",
      "aboutNobody",
      { changes: ["new"] },
      "Tables that it says are about nobody: [New] teams_team",
    ],
  ])("shows %s, without unfolding anything", (_what, part, change, expected) => {
    const copy = peopleCopy(updated(part, change), true);
    expect(copy.summary).toBeUndefined();
    expect(lines(copy.sections)).toEqual([expected]);
    expect(lines(copy.more)).toHaveLength(11);
    expect(copy.word).toBe(PEOPLE_COPY.wordAndChildren);
  });

  it("shows content in another place", () => {
    const copy = peopleCopy(
      updated("content", { changes: ["where"], where: "Teams → News" }),
      true,
    );
    expect(lines(copy.sections)).toEqual([
      "People can appear in: [Changed] Posts | Now: Teams → News",
    ]);
  });

  it("shows what is gone beside what it knows and connects to, also when nothing is left", () => {
    const gone = (part: PeoplePart, name: string, module: string | null = null) => ({
      changes: ["ended"],
      id: name,
      module,
      name,
      part,
    });
    const ended = [
      gone("kinds", "Phone number"),
      gone("passesOn", "Email", "People"),
      gone("services", "Example Texts"),
    ];
    const shown = [
      "It knows about people: [No longer] Phone number",
      "It connects to: [No longer] Example Texts",
      "It also shows, from other modules: [No longer] Email (People)",
    ];
    const copy = peopleCopy({ ...updated(), ended, noticeChanges: true }, true);
    expect(copy.summary).toBeUndefined();
    expect(lines(copy.sections)).toEqual(shown);
    expect(lines(copy.more)).toHaveLength(12);
    expect(copy.notice).toContain("before you update");

    const nothing = { ...updated(), ended, kinds: [], services: [] };
    expect(peopleCopy(nothing, true).summary).toBe(PEOPLE_COPY.none);
    expect(lines(peopleCopy(nothing, true).sections)).toEqual(shown);
  });

  it("marks nothing as new when the version before didn't say anything, but tells who sees it", () => {
    const readBy = { everyone: false, people: 4 };
    const kinds = people.kinds.map((kind) => ({ ...kind, readBy }));
    const copy = peopleCopy({ ...people, kinds }, true);
    expect(copy.summary).toBe(PEOPLE_COPY.notSaidBefore);
    expect(lines(copy.sections)[0]).toBe(
      `It knows about people: ${team} | Kept for 3 years | 4 people can see it now.`,
    );
    expect(lines([...copy.sections, ...copy.more]).join()).not.toContain("[");
    expect(copy.notice).toBe(
      "Say this in your privacy notice before you update, so that people know first.",
    );
  });
});
