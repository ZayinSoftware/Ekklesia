import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  INSTALLATION_SIDEBAR_CHOICES,
  InstallationStoreError,
  isInstallationSidebar,
} from "../src/installation/index.js";

/**
 * How the sidebar shows the church (ADR 0102 §9, with the maintainer's decision of 2026-12-04, and
 * ADR 0133): the name, the compact logo alone, the full logo alone, the name and a logo, or hidden,
 * with the name as the default. The store, the newest migration that sets the check (0028) and its
 * snapshot must agree on exactly these; 0025, already shipped, keeps the four it had.
 */

function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const migration0025 = read("../drizzle/0025_installation_identity_branding.sql");
const migration = read("../drizzle/0028_installation_compact_logo.sql");
const snapshot = read("../drizzle/meta/0028_snapshot.json");

/** The values a check constraint's `"sidebar" in (…)` allows. */
function allowed(text: string): string[] {
  const list = /\\?"sidebar\\?" in \(([^)]*)\)/u.exec(text)?.[1] ?? "";
  return [...list.matchAll(/'([^']*)'/gu)].map((match) => match[1] ?? "");
}

describe("the sidebar's choices", () => {
  it("are the name, the compact logo, the full logo, both, and hidden, in the order they are offered", () => {
    expect(INSTALLATION_SIDEBAR_CHOICES).toEqual([
      "name",
      "compact-logo",
      "logo",
      "both",
      "hidden",
    ]);
  });

  it("accept exactly those, as written", () => {
    for (const choice of INSTALLATION_SIDEBAR_CHOICES) {
      expect(isInstallationSidebar(choice)).toBe(true);
    }
    for (const value of [
      "neither",
      "none",
      "Hidden",
      " hidden",
      "compact",
      "full-logo",
      "compactLogo",
      "",
      null,
      undefined,
      3,
    ]) {
      expect(isInstallationSidebar(value)).toBe(false);
    }
  });

  it("are each named in the message for a choice the store refuses", () => {
    const { message } = new InstallationStoreError("INSTALLATION_SIDEBAR_INVALID");
    expect(message).toBe(
      "Choose name only, compact logo only, full logo only, name and logo, or hidden.",
    );
    for (const label of [
      "name only",
      "compact logo only",
      "full logo only",
      "name and logo",
      "hidden",
    ]) {
      expect(message).toContain(label);
    }
  });

  it("are what migration 0028 and its snapshot allow, with the name as the default since 0025", () => {
    expect(allowed(migration)).toEqual([...INSTALLATION_SIDEBAR_CHOICES]);
    expect(allowed(snapshot)).toEqual([...INSTALLATION_SIDEBAR_CHOICES]);
    expect(migration0025).toMatch(/"sidebar" text DEFAULT 'name' NOT NULL/u);
  });

  it("keep every choice 0025 allowed, with its meaning: 0028 only adds the compact logo alone", () => {
    expect(allowed(migration0025)).toEqual(["name", "logo", "both", "hidden"]);
    for (const choice of allowed(migration0025)) {
      expect(INSTALLATION_SIDEBAR_CHOICES).toContain(choice);
    }
    // The check is replaced, not loosened by another: 0028 drops 0025's and adds its own.
    expect(migration).toMatch(
      /DROP CONSTRAINT "ekklesia_core_installation_branding_sidebar_check"/u,
    );
    expect(migration).not.toMatch(/UPDATE /u);
  });
});
