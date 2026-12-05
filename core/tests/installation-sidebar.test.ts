import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  INSTALLATION_SIDEBAR_CHOICES,
  InstallationStoreError,
  isInstallationSidebar,
} from "../src/installation/index.js";

/**
 * How the sidebar shows the church (ADR 0102 §9, with the maintainer's decision of 2026-12-04): the
 * name, the logo, both, or hidden, with the name as the default. The store, migration 0025 and its
 * snapshot must agree on exactly these.
 */

const migration = readFileSync(
  new URL("../drizzle/0025_installation_identity_branding.sql", import.meta.url),
  "utf8",
);
const snapshot = readFileSync(
  new URL("../drizzle/meta/0025_snapshot.json", import.meta.url),
  "utf8",
);

/** The values a check constraint's `"sidebar" in (…)` allows. */
function allowed(text: string): string[] {
  const list = /\\?"sidebar\\?" in \(([^)]*)\)/u.exec(text)?.[1] ?? "";
  return [...list.matchAll(/'([^']*)'/gu)].map((match) => match[1] ?? "");
}

describe("the sidebar's choices", () => {
  it("are the name, the logo, both, and hidden", () => {
    expect(INSTALLATION_SIDEBAR_CHOICES).toEqual(["name", "logo", "both", "hidden"]);
  });

  it("accept exactly those, as written", () => {
    for (const choice of INSTALLATION_SIDEBAR_CHOICES) {
      expect(isInstallationSidebar(choice)).toBe(true);
    }
    for (const value of ["neither", "none", "Hidden", " hidden", "", null, undefined, 3]) {
      expect(isInstallationSidebar(value)).toBe(false);
    }
  });

  it("are each named in the message for a choice the store refuses", () => {
    const { message } = new InstallationStoreError("INSTALLATION_SIDEBAR_INVALID");
    expect(message).toBe("Choose name only, logo only, name and logo, or hidden.");
    for (const label of ["name only", "logo only", "name and logo", "hidden"]) {
      expect(message).toContain(label);
    }
  });

  it("are what migration 0025 and its snapshot allow, with the name as the default", () => {
    expect(allowed(migration)).toEqual([...INSTALLATION_SIDEBAR_CHOICES]);
    expect(allowed(snapshot)).toEqual([...INSTALLATION_SIDEBAR_CHOICES]);
    expect(migration).toMatch(/"sidebar" text DEFAULT 'name' NOT NULL/u);
  });
});
