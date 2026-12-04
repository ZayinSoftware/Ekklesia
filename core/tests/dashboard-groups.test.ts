import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODULE_NAVIGATION_ICONS } from "@ekklesia/contracts";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  DASHBOARD_GROUP_ICONS,
  DASHBOARD_GROUP_LABEL_MAX_LENGTH,
  DASHBOARD_GROUPS_MAX,
  DASHBOARD_LAYOUT_MODULES_MAX,
  dashboardGroupLabelKey,
  ekklesiaCoreDashboardGroup,
  isDashboardGroupIcon,
  isValidDashboardLayout,
  normalizeDashboardGroupLabel,
} from "../src/dashboard/index.js";

/**
 * Administrator-owned navigation groups (ADR 0067): the rules a group's name, its icon, and a whole
 * arrangement are held to, and the one additive migration that gives a group its icon. The store
 * applies these rules for every caller; the live suite proves it does against PostgreSQL.
 */
const migrationsDirectory = path.join(
  path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  "drizzle",
);

describe("a group's name", () => {
  it("is trimmed and Unicode-composed, so what is stored is what was meant", () => {
    expect(normalizeDashboardGroupLabel("  Presentation  ")).toBe("Presentation");
    // "é" typed as e + combining acute is stored composed, as a phone keyboard may not send it.
    expect(normalizeDashboardGroupLabel("Cafe\u0301")).toBe("Café");
  });

  it("is between one and the longest length, counted in characters", () => {
    expect(normalizeDashboardGroupLabel("")).toBeUndefined();
    expect(normalizeDashboardGroupLabel("   ")).toBeUndefined();
    expect(normalizeDashboardGroupLabel("x".repeat(DASHBOARD_GROUP_LABEL_MAX_LENGTH))).toBe(
      "x".repeat(DASHBOARD_GROUP_LABEL_MAX_LENGTH),
    );
    expect(
      normalizeDashboardGroupLabel("x".repeat(DASHBOARD_GROUP_LABEL_MAX_LENGTH + 1)),
    ).toBeUndefined();
    // Sixty emoji are sixty characters, not a hundred and twenty UTF-16 units.
    expect(
      normalizeDashboardGroupLabel("🎵".repeat(DASHBOARD_GROUP_LABEL_MAX_LENGTH)),
    ).toBeDefined();
  });

  it("is one line of plain text: no control, line-separator, or direction-override character", () => {
    for (const label of [
      "Line\nbreak",
      "Carriage\rreturn",
      "Tab\there",
      "Bell\u0007",
      "Delete\u007f",
      "C1\u0085",
      "Line\u2028separator",
      "Paragraph\u2029separator",
      "Spoof\u202eevil",
      "Isolate\u2066evil",
    ]) {
      expect(normalizeDashboardGroupLabel(label), JSON.stringify(label)).toBeUndefined();
    }
  });

  it("may use any script, punctuation, and symbol a church would name something with", () => {
    for (const label of [
      "People & Ministry",
      "Ministère",
      "子どもミニストリー",
      "Music 🎵",
      "K–12",
    ]) {
      expect(normalizeDashboardGroupLabel(label), label).toBe(label);
    }
  });

  it("is not a string of anything else", () => {
    for (const value of [undefined, null, 7, {}, ["Media"]]) {
      expect(normalizeDashboardGroupLabel(value)).toBeUndefined();
    }
  });

  it("collides with another that would look the same in the sidebar", () => {
    const key = dashboardGroupLabelKey("Media");
    for (const same of ["media", "MEDIA", "Media ", "Ｍｅｄｉａ"]) {
      expect(dashboardGroupLabelKey(same), same).toBe(key);
    }
    expect(dashboardGroupLabelKey("People  &  Ministry")).toBe(
      dashboardGroupLabelKey("people & ministry"),
    );
    expect(dashboardGroupLabelKey("Media 2")).not.toBe(key);
  });
});

describe("a group's icon", () => {
  it("comes from the platform's curated Lucide set — the one a module's own icon comes from", () => {
    expect(DASHBOARD_GROUP_ICONS).toEqual(MODULE_NAVIGATION_ICONS);
    expect(isDashboardGroupIcon("folder")).toBe(true);
    expect(isDashboardGroupIcon("monitor-play")).toBe(true);
  });

  it("is never an arbitrary name, markup, a URL, or a component", () => {
    for (const value of [
      "not-an-icon",
      "Folder",
      "<svg/>",
      "https://example.test/icon.svg",
      "data:image/svg+xml,<svg/>",
      { $$typeof: "react.element" },
      null,
      7,
    ]) {
      expect(isDashboardGroupIcon(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe("a whole arrangement", () => {
  it("names each group and each module at most once, by valid identifiers", () => {
    expect(
      isValidDashboardLayout({
        groups: [{ id: "presentation", modules: ["signage", "announcements"] }],
        ungrouped: ["media"],
      }),
    ).toBe(true);
    expect(isValidDashboardLayout({ groups: [], ungrouped: [] })).toBe(true);

    for (const layout of [
      { groups: [{ id: "a", modules: ["signage"] }], ungrouped: ["signage"] },
      {
        groups: [
          { id: "a", modules: ["signage"] },
          { id: "b", modules: ["signage"] },
        ],
        ungrouped: [],
      },
      {
        groups: [
          { id: "a", modules: [] },
          { id: "a", modules: [] },
        ],
        ungrouped: [],
      },
      { groups: [{ id: "Not Valid", modules: [] }], ungrouped: [] },
      { groups: [], ungrouped: ["../signage"] },
    ]) {
      expect(isValidDashboardLayout(layout), JSON.stringify(layout)).toBe(false);
    }
  });

  it("is bounded in groups and in modules", () => {
    const groups = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `group-${index}`, modules: [] }));
    const modules = (count: number) => Array.from({ length: count }, (_, index) => `m-${index}`);

    expect(isValidDashboardLayout({ groups: groups(DASHBOARD_GROUPS_MAX), ungrouped: [] })).toBe(
      true,
    );
    expect(
      isValidDashboardLayout({ groups: groups(DASHBOARD_GROUPS_MAX + 1), ungrouped: [] }),
    ).toBe(false);
    expect(
      isValidDashboardLayout({ groups: [], ungrouped: modules(DASHBOARD_LAYOUT_MODULES_MAX) }),
    ).toBe(true);
    expect(
      isValidDashboardLayout({ groups: [], ungrouped: modules(DASHBOARD_LAYOUT_MODULES_MAX + 1) }),
    ).toBe(false);
  });
});

describe("migration 0010_dashboard_group_icon", () => {
  it("gives a group an optional icon, checked only for its grammar", () => {
    const config = getTableConfig(ekklesiaCoreDashboardGroup);
    const icon = config.columns.find((column) => column.name === "icon");

    expect(icon?.notNull).toBe(false);
    expect(icon?.hasDefault).toBe(false);
    expect(config.checks.map((check) => check.name)).toContain(
      "ekklesia_core_dashboard_group_icon_check",
    );
  });

  it("adds one nullable column and its check, and nothing else", async () => {
    const sql = await readFile(
      path.join(migrationsDirectory, "0010_dashboard_group_icon.sql"),
      "utf8",
    );
    const statements = sql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);

    expect(statements).toEqual([
      'ALTER TABLE "ekklesia_core_dashboard_group" ADD COLUMN "icon" text;',
      `ALTER TABLE "ekklesia_core_dashboard_group" ADD CONSTRAINT "ekklesia_core_dashboard_group_icon_check" CHECK ("ekklesia_core_dashboard_group"."icon" is null or "ekklesia_core_dashboard_group"."icon" ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$');`,
    ]);
    // Every existing group has no icon, which the check accepts, so it applies to any installation
    // as it stands and every group keeps its name, order, and modules.
  });

  it("is a migration that destroys nothing", async () => {
    const metadata = JSON.parse(
      await readFile(path.join(migrationsDirectory, "meta", "_ekklesia.json"), "utf8"),
    ) as { entries: { tag: string; destructive: { mode: string } }[] };

    expect(metadata.entries.find((entry) => entry.tag === "0010_dashboard_group_icon")).toEqual({
      destructive: { mode: "none" },
      tag: "0010_dashboard_group_icon",
    });
  });
});
