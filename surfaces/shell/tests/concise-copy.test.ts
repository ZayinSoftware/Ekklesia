import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DISCOVER_VIEW_COPY, SETTINGS_SECTION_COPY } from "../src/browser/settings-catalog.js";

/**
 * A page's sub-header is one short line, or nothing (DESIGN.md §2.9, *Concise by default*; the
 * maintainer's wording review of 2026-12-20, issue #299). Most pages need none: the title already
 * says what the page is. Where one is kept, it says something the title doesn't, in one sentence
 * that fits a phone's width. Longer help belongs behind a disclosure, never in the header.
 *
 * The check reads the source: every `description` a `<PageHeader>` is given as text, the same for
 * each section's own heading on a Settings page (`<SettingsSection>`), and the Settings catalog's own
 * descriptions, which pages and the Settings landing page show.
 */

/** About one line on a phone. */
const SUB_HEADER_MAX_CHARACTERS = 60;

const packageDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceDirectories = ["src/browser", "src/display"].map((directory) =>
  path.join(packageDirectory, directory),
);

/** The text literals inside a `description=` attribute: a quoted value, or every quoted string in
 * a `{…}` expression, such as each branch of a conditional. */
function descriptionLiterals(attribute: string): string[] {
  const literals: string[] = [];
  for (const match of attribute.matchAll(/"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/gu)) {
    literals.push(match[1] ?? match[2] ?? "");
  }
  return literals;
}

/** Each `<PageHeader>`'s and `<SettingsSection>`'s description text in one source file. Their
 * props are written in sorted order (Biome), so `description` always comes before `title`, and the
 * header's opening tag is cut at its `title`. */
function pageHeaderDescriptions(source: string): string[] {
  const found: string[] = [];
  for (const start of source.matchAll(/<(?:PageHeader|SettingsSection)\b/gu)) {
    const from = start.index ?? 0;
    const titleAt = source.indexOf("title=", from);
    const tag = source.slice(from, titleAt === -1 ? undefined : titleAt);
    const at = tag.indexOf("description=");
    if (at === -1) continue;
    found.push(...descriptionLiterals(tag.slice(at + "description=".length)));
  }
  return found;
}

async function sourceFiles(): Promise<{ file: string; source: string }[]> {
  const files: { file: string; source: string }[] = [];
  for (const directory of sourceDirectories) {
    for (const name of await readdir(directory)) {
      if (!name.endsWith(".tsx")) continue;
      files.push({ file: name, source: await readFile(path.join(directory, name), "utf8") });
    }
  }
  return files;
}

function problem(text: string): string | undefined {
  if (text.length > SUB_HEADER_MAX_CHARACTERS) {
    return `longer than ${SUB_HEADER_MAX_CHARACTERS} characters`;
  }
  if (/[.!?]\s+\S/u.test(text)) return "more than one sentence";
  return undefined;
}

describe("page sub-headers stay short (DESIGN.md §2.9)", () => {
  it("finds the page headers it checks", async () => {
    const descriptions = (await sourceFiles()).flatMap(({ source }) =>
      pageHeaderDescriptions(source),
    );
    // A guard against the scan quietly matching nothing.
    expect(descriptions.length).toBeGreaterThan(5);
    const sections = (await sourceFiles()).flatMap(({ source }) =>
      source.includes("<SettingsSection") ? pageHeaderDescriptions(source) : [],
    );
    expect(sections).toContain("Shown to everyone; sign-in shows the name and logo.");
  });

  it("gives every page header's description one short sentence", async () => {
    const problems: string[] = [];
    for (const { file, source } of await sourceFiles()) {
      for (const text of pageHeaderDescriptions(source)) {
        const found = problem(text);
        if (found !== undefined) problems.push(`${file}: "${text}" is ${found}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("keeps the Settings catalog's descriptions short", () => {
    const texts = [
      ...Object.values(SETTINGS_SECTION_COPY).map((copy) => copy.description),
      ...Object.values(DISCOVER_VIEW_COPY).map((copy) => copy.description),
    ];
    const problems = texts.flatMap((text) => {
      const found = problem(text);
      return found === undefined ? [] : [`"${text}" is ${found}`];
    });
    expect(problems).toEqual([]);
  });

  it("refuses a long or two-sentence sub-header", () => {
    expect(
      pageHeaderDescriptions(
        `<PageHeader description="The screens paired with this installation. Each has one name." title="Displays" />`,
      ).map(problem),
    ).toEqual(["longer than 60 characters"]);
    expect(problem("Paired screens. Each has a name.")).toBe("more than one sentence");
    expect(
      pageHeaderDescriptions(
        `<SettingsSection description="What the sidebar shows. Everyone sees the same." id={id} title="Sidebar">`,
      ).map(problem),
    ).toEqual(["more than one sentence"]);
    expect(
      pageHeaderDescriptions(
        `<PageHeader description={busy ? "Short." : "Also short."} title="T" />`,
      ).map(problem),
    ).toEqual([undefined, undefined]);
  });
});
