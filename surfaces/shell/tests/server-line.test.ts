import { describe, expect, it } from "vitest";
import { readingOf, type ServerLineFacts, serverLine } from "../src/browser/server-line.js";

/** The one line at the foot of every page about the server (ADR 0143 §5, ADR 0152 §10). */

const HERE: ServerLineFacts = {
  away: null,
  changes: "none",
  newer: false,
  plannedHere: false,
  state: "here",
  updating: false,
};
const words = (facts: Partial<ServerLineFacts>) => {
  const line = serverLine({ ...HERE, ...facts });
  return line === undefined ? undefined : [line.title, line.detail].filter(Boolean);
};

describe("the line about the server", () => {
  it.each<[string, Partial<ServerLineFacts>, string[] | undefined]>([
    ["nothing to say", {}, undefined],
    [
      "soon",
      { away: { inSeconds: 120, seconds: 330 } },
      ["The Dashboard goes away in 2 minutes", "For about 6 minutes"],
    ],
    [
      "a part of a minute",
      { away: { inSeconds: 61, seconds: null } },
      ["The Dashboard goes away in 2 minutes"],
    ],
    [
      "the last minute",
      { away: { inSeconds: 60, seconds: 45 } },
      ["The Dashboard goes away in a minute", "For about a minute"],
    ],
    ["now", { away: { inSeconds: 0, seconds: null } }, ["The Dashboard goes away now"]],
    [
      "said on the page itself",
      { away: { inSeconds: 120, seconds: 330 }, plannedHere: true },
      undefined,
    ],
    ["a change of the modules", { state: "away" }, ["Back in a moment"]],
    ["an update", { state: "away", updating: true }, ["Back in a few minutes"]],
    [
      "a change without an answer",
      { changes: "unsaved", state: "away", updating: true },
      ["Back in a few minutes", "Not saved yet. Keep this page open."],
    ],
    [
      "one its page takes care of",
      { changes: "trying", state: "away", updating: true },
      ["Back in a few minutes", "Not saved yet. Keep this page open."],
    ],
    ["too long", { state: "late", updating: true }, ["Can’t reach the server. Still trying."]],
    [
      "back, and nobody knows",
      { changes: "unsaved" },
      ["Check your last change", "It may not be saved."],
    ],
    ["back, and its page finds out", { changes: "trying", newer: true }, undefined],
    ["back, and it is there", { changes: "saved", newer: true }, ["Back, and saved"]],
    ["a newer Dashboard", { newer: true }, ["There’s a new version"]],
    [
      "going away again comes first",
      { away: { inSeconds: 900, seconds: 330 }, changes: "unsaved", newer: true },
      ["The Dashboard goes away in 15 minutes", "For about 6 minutes"],
    ],
  ])("%s", (_, facts, said) => {
    expect(words(facts)).toEqual(said);
  });

  it("is read aloud a few times on the way, and not every minute", () => {
    const readings = new Set<string>();
    for (let inSeconds = 900; inSeconds >= 0; inSeconds -= 5) {
      const away = { inSeconds, seconds: 330 };
      readings.add(readingOf(serverLine({ ...HERE, away }), away));
    }
    expect(readings.size).toBe(6);
    expect(readingOf(undefined, null)).toBe("");
    const line = serverLine({ ...HERE, newer: true });
    expect(readingOf(line, null)).not.toBe(readingOf(serverLine({ ...HERE, state: "away" }), null));
  });
});
