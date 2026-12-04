import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EMPTY_MODULE_NAVIGATION,
  isModuleNavigationIcon,
  isModuleNavigationPagePath,
  MODULE_NAVIGATION_ICONS,
  MODULE_NAVIGATION_PAGES_MAX,
  moduleManifestNavigation,
  parseModuleManifest,
  safeParseModuleManifest,
} from "../src/index.js";

/**
 * Manifest v9's Dashboard navigation (ADR 0063), and the guarantee that released manifest v8
 * modules keep working unchanged.
 */

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function v9Manifest(navigation?: unknown): Record<string, unknown> {
  return {
    manifestVersion: 9,
    id: "signage",
    name: "Signage",
    version: "0.2.0",
    compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
    entrypoints: { server: "./dist/server/index.js", ui: "./dist/ui/index.js" },
    ...(navigation === undefined ? {} : { navigation }),
  };
}

const pages = [
  { id: "playback", label: "Playback", path: "playback" },
  { id: "timelines", label: "Timelines", path: "timelines" },
  { id: "media", label: "Media", path: "media" },
];

function issues(input: unknown): string[] {
  const parsed = safeParseModuleManifest(input);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("manifest v9 navigation", () => {
  it("accepts a single-page v9 module with no navigation at all: the generic icon, one root page", () => {
    const manifest = parseModuleManifest(v9Manifest());
    expect(manifest.manifestVersion).toBe(9);
    expect(moduleManifestNavigation(manifest)).toEqual({ pages: [] });
    expect(moduleManifestNavigation(manifest).icon).toBeUndefined();
  });

  it("accepts a multi-page module with a Lucide icon, keeping pages in declared order", () => {
    const manifest = parseModuleManifest(v9Manifest({ icon: "monitor-play", pages }));
    const navigation = moduleManifestNavigation(manifest);
    expect(navigation.icon).toBe("monitor-play");
    expect(navigation.pages.map((page) => page.id)).toEqual(["playback", "timelines", "media"]);
    // Reversed in the manifest, reversed in the result: order is the author's, never re-sorted.
    const reversed = moduleManifestNavigation(
      parseModuleManifest(v9Manifest({ pages: [...pages].reverse() })),
    );
    expect(reversed.pages.map((page) => page.id)).toEqual(["media", "timelines", "playback"]);
  });

  it("accepts an icon on its own, and pages on their own", () => {
    expect(moduleManifestNavigation(parseModuleManifest(v9Manifest({ icon: "calendar" })))).toEqual(
      {
        icon: "calendar",
        pages: [],
      },
    );
    expect(
      moduleManifestNavigation(parseModuleManifest(v9Manifest({ pages }))).icon,
    ).toBeUndefined();
  });

  it("accepts multi-segment page paths", () => {
    expect(
      issues(v9Manifest({ pages: [{ id: "library", label: "Library", path: "media/library" }] })),
    ).toEqual([]);
  });

  it.each([
    ["an unknown icon", { icon: "not-an-icon" }],
    ["a PascalCase component name", { icon: "MonitorPlay" }],
    ["an icon as markup", { icon: "<svg onload=alert(1)>" }],
    ["an icon as a URL", { icon: "https://cdn.example.test/icon.svg" }],
    ["an icon as an object", { icon: { svg: "<path/>" } }],
  ])("refuses %s", (_label, navigation) => {
    expect(issues(v9Manifest(navigation))).not.toEqual([]);
  });

  it.each([
    ["an empty path", ""],
    ["the root as a page", "/"],
    ["a leading slash", "/timelines"],
    ["a trailing slash", "timelines/"],
    ["an empty segment", "media//library"],
    ["traversal", "../calendar"],
    ["an inner traversal", "media/../../calendar"],
    ["a dot segment", "./timelines"],
    ["an absolute URL", "https://evil.example.test/x"],
    ["a protocol-relative URL", "//evil.example.test"],
    ["a scheme", "javascript:alert(1)"],
    ["a query", "timelines?x=1"],
    ["a fragment", "timelines#top"],
    ["percent-encoding", "media%2Flibrary"],
    ["a backslash", "media\\library"],
    ["uppercase", "Timelines"],
    ["whitespace", "time lines"],
    ["too many segments", "a/b/c/d/e"],
  ])("refuses a page path with %s", (_label, pagePath) => {
    expect(isModuleNavigationPagePath(pagePath)).toBe(false);
    expect(
      issues(v9Manifest({ pages: [{ id: "page", label: "Page", path: pagePath }] })),
    ).not.toEqual([]);
  });

  it.each([
    ["an uppercase id", { id: "Playback", label: "Playback", path: "playback" }],
    ["an id with a slash", { id: "media/library", label: "Library", path: "library" }],
    ["an empty label", { id: "playback", label: "   ", path: "playback" }],
    ["an overlong label", { id: "playback", label: "x".repeat(61), path: "playback" }],
    [
      "a control character in a label",
      { id: "playback", label: "Play\u0007back", path: "playback" },
    ],
    ["a line separator in a label", { id: "playback", label: "Play\u2028back", path: "playback" }],
    ["an unknown page key", { id: "playback", label: "Playback", path: "playback", badge: "new" }],
    ["an executable field", { id: "playback", label: "Playback", path: "playback", onClick: "x" }],
  ])("refuses a page with %s", (_label, page) => {
    expect(issues(v9Manifest({ pages: [page] }))).not.toEqual([]);
  });

  it("refuses duplicate page ids and duplicate page paths, naming the duplicate", () => {
    expect(
      issues(
        v9Manifest({
          pages: [
            { id: "media", label: "Media", path: "media" },
            { id: "media", label: "More media", path: "more-media" },
          ],
        }),
      ),
    ).toEqual(["navigation.pages.1.id: media is declared more than once."]);
    expect(
      issues(
        v9Manifest({
          pages: [
            { id: "media", label: "Media", path: "media" },
            { id: "library", label: "Library", path: "media" },
          ],
        }),
      ),
    ).toEqual(["navigation.pages.1.path: Two pages must not declare the same path."]);
  });

  it("refuses a page beneath another page, which would make the open page ambiguous", () => {
    expect(
      issues(
        v9Manifest({
          pages: [
            { id: "media", label: "Media", path: "media" },
            { id: "library", label: "Library", path: "media/library" },
          ],
        }),
      ),
    ).toEqual([
      "navigation.pages.1.path: A page path must not lie beneath another declared page's path.",
    ]);
    // A shared prefix that is not a parent segment is unrelated.
    expect(
      issues(
        v9Manifest({
          pages: [
            { id: "media", label: "Media", path: "media" },
            { id: "media-library", label: "Library", path: "media-library" },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it("bounds the number of pages", () => {
    const many = Array.from({ length: MODULE_NAVIGATION_PAGES_MAX + 1 }, (_, index) => ({
      id: `page-${index}`,
      label: `Page ${index}`,
      path: `page-${index}`,
    }));
    expect(issues(v9Manifest({ pages: many }))).not.toEqual([]);
    expect(issues(v9Manifest({ pages: many.slice(0, MODULE_NAVIGATION_PAGES_MAX) }))).toEqual([]);
  });

  it("refuses navigation for a module with no primary UI, and unknown navigation keys", () => {
    const noUi = {
      ...v9Manifest({ icon: "calendar" }),
      entrypoints: { server: "./dist/server/index.js" },
    };
    expect(issues(noUi)).toEqual([
      "navigation: Navigation can only be declared by a module with a primary UI (entrypoints.ui).",
    ]);
    expect(issues(v9Manifest({ groups: ["media"] }))).not.toEqual([]);
    expect(issues(v9Manifest({ widgets: [] }))).not.toEqual([]);
  });

  it("offers a curated, sorted, duplicate-free set of Lucide names, all in Lucide's kebab-case form", () => {
    expect([...MODULE_NAVIGATION_ICONS]).toEqual([...MODULE_NAVIGATION_ICONS].sort());
    expect(new Set(MODULE_NAVIGATION_ICONS).size).toBe(MODULE_NAVIGATION_ICONS.length);
    for (const icon of MODULE_NAVIGATION_ICONS) {
      expect(icon).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u);
      expect(isModuleNavigationIcon(icon)).toBe(true);
    }
    expect(isModuleNavigationIcon("signage")).toBe(false);
    expect(Object.isFrozen(MODULE_NAVIGATION_ICONS)).toBe(true);
  });
});

describe("manifest v9 landing-page label (ADR 0069)", () => {
  it("is optional: a v9 module that omits it validates, and reads back with no label", () => {
    const manifest = parseModuleManifest(v9Manifest({ icon: "monitor-play", pages }));
    expect(moduleManifestNavigation(manifest).landingLabel).toBeUndefined();
    expect("landingLabel" in moduleManifestNavigation(manifest)).toBe(false);
  });

  it("is read back as declared, trimmed, beside the pages it labels the root of", () => {
    const manifest = parseModuleManifest(v9Manifest({ landingLabel: "  Playback  ", pages }));
    const navigation = moduleManifestNavigation(manifest);
    expect(navigation.landingLabel).toBe("Playback");
    // It names the root; it adds no page and no route.
    expect(navigation.pages.map((page) => page.path)).toEqual(["playback", "timelines", "media"]);
  });

  it("is accepted on its own, and with an empty page list (the host then ignores it)", () => {
    expect(issues(v9Manifest({ landingLabel: "Home" }))).toEqual([]);
    expect(issues(v9Manifest({ landingLabel: "Home", pages: [] }))).toEqual([]);
  });

  it("has no generic default in the contract: omitted, the host uses the module's own name", async () => {
    const contracts = await import("../src/index.js");
    expect(Object.keys(contracts).filter((name) => /LANDING/u.test(name))).toEqual([]);
  });

  it.each([
    ["an empty label", ""],
    ["a blank label", "   "],
    ["an overlong label", "x".repeat(61)],
    ["a control character", "Play\u0007back"],
    ["a line separator", "Play\u2028back"],
    ["a non-string", 7],
    ["markup-as-object", { text: "Home" }],
  ])("validates it like a page label: refuses %s", (_label, landingLabel) => {
    expect(issues(v9Manifest({ landingLabel, pages }))).not.toEqual([]);
  });

  it("accepts the longest label a page may have", () => {
    expect(issues(v9Manifest({ landingLabel: "x".repeat(60), pages }))).toEqual([]);
  });

  it("does not turn a landing label into a route: no path, id, or icon can be given with it", () => {
    expect(
      issues(v9Manifest({ landingLabel: { label: "Home", path: "home" }, pages })),
    ).not.toEqual([]);
    expect(issues(v9Manifest({ landingPath: "home", pages }))).not.toEqual([]);
  });

  it("keeps the other navigation rules around it: page limits and route validation still apply", () => {
    const many = Array.from({ length: MODULE_NAVIGATION_PAGES_MAX + 1 }, (_, index) => ({
      id: `page-${index}`,
      label: `Page ${index}`,
      path: `page-${index}`,
    }));
    expect(issues(v9Manifest({ landingLabel: "Home", pages: many }))).not.toEqual([]);
    expect(
      issues(
        v9Manifest({
          landingLabel: "Home",
          pages: [{ id: "bad", label: "Bad", path: "../settings" }],
        }),
      ),
    ).not.toEqual([]);
  });

  it("is not a manifest major version: it is manifest v9, and a v8 document that names it is refused", () => {
    expect(parseModuleManifest(v9Manifest({ landingLabel: "Home", pages })).manifestVersion).toBe(
      9,
    );
    const v8 = { ...v9Manifest({ landingLabel: "Home" }), manifestVersion: 8 };
    expect(safeParseModuleManifest(v8).success).toBe(false);
  });
});

describe("manifest v9 entry icons (ADR 0069)", () => {
  it("accepts a curated icon on the landing entry and on each page, reading them back", () => {
    const manifest = parseModuleManifest(
      v9Manifest({
        icon: "monitor-play",
        landingIcon: "play",
        landingLabel: "Playback",
        pages: [
          { icon: "calendar", id: "timelines", label: "Timelines", path: "timelines" },
          { id: "images", label: "Images", path: "images" },
          { icon: "plug", id: "providers", label: "Providers", path: "providers" },
        ],
      }),
    );
    const navigation = moduleManifestNavigation(manifest);
    expect(navigation.icon).toBe("monitor-play");
    expect(navigation.landingIcon).toBe("play");
    expect(navigation.pages.map((page) => page.icon)).toEqual(["calendar", undefined, "plug"]);
  });

  it("is optional everywhere: a manifest without any icon reads back with none", () => {
    const navigation = moduleManifestNavigation(parseModuleManifest(v9Manifest({ pages })));
    expect(navigation.landingIcon).toBeUndefined();
    expect(navigation.pages.map((page) => page.icon)).toEqual([undefined, undefined, undefined]);
    expect("icon" in (navigation.pages[0] ?? {})).toBe(false);
  });

  it("draws entry icons from the one curated registry the module's own icon uses", () => {
    for (const icon of ["play", "plug", "calendar", "image", "monitor"]) {
      expect(isModuleNavigationIcon(icon), icon).toBe(true);
      expect(
        issues(v9Manifest({ landingIcon: icon, pages: [{ ...pages[0], icon }] })),
        icon,
      ).toEqual([]);
    }
  });

  it.each([
    ["an unknown icon", "not-an-icon"],
    ["a PascalCase component name", "Play"],
    ["markup", "<svg onload=alert(1)>"],
    ["a URL", "https://cdn.example.test/icon.svg"],
    ["a data URI", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="],
    ["an object", { svg: "<path/>" }],
    ["an empty string", ""],
    ["a number", 7],
    ["null", null],
  ])("refuses %s as a landing icon and as a page icon", (_label, icon) => {
    expect(issues(v9Manifest({ landingIcon: icon, pages }))).not.toEqual([]);
    expect(issues(v9Manifest({ pages: [{ ...pages[0], icon }] }))).not.toEqual([]);
  });

  it("keeps the page limit, path rules, and strictness around the new fields", () => {
    expect(
      issues(v9Manifest({ pages: [{ ...pages[0], icon: "tv", path: "../settings" }] })),
    ).not.toEqual([]);
    expect(issues(v9Manifest({ pages: [{ ...pages[0], icon: "tv", onClick: "x" }] }))).not.toEqual(
      [],
    );
    expect(issues(v9Manifest({ landingIcon: "tv", landingPath: "home", pages }))).not.toEqual([]);
  });

  it("is still manifest v9, and a v8 document that names an entry icon is refused", () => {
    expect(parseModuleManifest(v9Manifest({ landingIcon: "play", pages })).manifestVersion).toBe(9);
    const v8 = { ...v9Manifest({ landingIcon: "play" }), manifestVersion: 8 };
    expect(safeParseModuleManifest(v8).success).toBe(false);
  });
});

describe("released manifest v9 modules", () => {
  it("still accepts the released Signage 0.2.0 manifest exactly as published, with no label", async () => {
    const published = JSON.parse(
      await readFile(path.join(fixtures, "released-v9-signage-0.2.0.module.json"), "utf8"),
    ) as Record<string, unknown>;
    const manifest = parseModuleManifest(published);

    expect(manifest.manifestVersion).toBe(9);
    const navigation = moduleManifestNavigation(manifest);
    expect(navigation.icon).toBe("monitor-play");
    expect(navigation.pages.map((page) => page.path)).toEqual([
      "timelines",
      "images",
      "displays",
      "providers",
    ]);
    // It never labelled its landing view or drew icons: the host calls the landing entry "Signage" and
    // draws text, until a later Signage release declares a label and icons.
    expect(navigation.landingLabel).toBeUndefined();
    expect(navigation.landingIcon).toBeUndefined();
    expect(navigation.pages.every((page) => page.icon === undefined)).toBe(true);
  });
});

describe("released manifest v8 modules", () => {
  it("still accepts the released Signage 0.1.5 manifest exactly as published", async () => {
    const published = JSON.parse(
      await readFile(path.join(fixtures, "released-v8-signage-0.1.5.module.json"), "utf8"),
    ) as Record<string, unknown>;
    const manifest = parseModuleManifest(published);

    expect(manifest.manifestVersion).toBe(8);
    expect(manifest.id).toBe("signage");
    // The settings Signage declares are what Settings reads (ADR 0061), unchanged by v9.
    expect(manifest.configuration.length).toBeGreaterThan(0);
    // A v8 module declares no navigation: the generic icon and one root page.
    expect(moduleManifestNavigation(manifest)).toBe(EMPTY_MODULE_NAVIGATION);
    expect("navigation" in manifest).toBe(false);
  });

  it("never reads navigation into a version 8 document: one that names it is refused, not upgraded", () => {
    const v8WithNavigation = { ...v9Manifest({ icon: "tv" }), manifestVersion: 8 };
    expect(safeParseModuleManifest(v8WithNavigation).success).toBe(false);
  });
});
