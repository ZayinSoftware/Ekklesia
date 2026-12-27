import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { normalizeDeviceName, normalizeRoomName } from "../src/devices/index.js";
import { nameKeyOf } from "../src/devices/names.js";

const drizzle = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "drizzle");

describe("a device's or a room's name (ADR 0138 §2, §3)", () => {
  it("is kept as typed, with its outer spaces gone and each run of spaces made one", () => {
    for (const normalize of [normalizeDeviceName, normalizeRoomName]) {
      expect(normalize("  Foyer   TV ")).toBe("Foyer TV");
      expect(normalize("Fellowship\u00a0Hall")).toBe("Fellowship Hall");
      // Composed: the same letters typed on two keyboards are one name.
      expect(normalize("Cafe\u0301")).toBe("Caf\u00e9");
      expect(normalize("Zoë's Room 2")).toBe("Zoë's Room 2");
    }
  });

  it("is refused empty, or holding a character that could make it read as something else", () => {
    for (const normalize of [normalizeDeviceName, normalizeRoomName]) {
      for (const refused of [
        "",
        "   ",
        "Foyer\u0000TV",
        "Foyer\u001bTV",
        "Foyer\u202eVT",
        "Foyer\u2066TV",
        undefined,
        null,
        7,
        ["Foyer"],
      ]) {
        expect(normalize(refused), JSON.stringify(refused)).toBeUndefined();
      }
    }
  });

  it("is counted in characters, not in how they are stored", () => {
    expect(normalizeRoomName("\u{1f3a5}".repeat(80))).toBeDefined();
    expect(normalizeRoomName("a".repeat(81))).toBeUndefined();
    expect(normalizeDeviceName("\u{1f3a5}".repeat(128))).toBeDefined();
    expect(normalizeDeviceName("a".repeat(129))).toBeUndefined();
  });
});

describe("what two names are compared by", () => {
  it("is the same expression in the migration that keyed the devices there were", async () => {
    const migration = await readFile(path.join(drizzle, "0028_rooms_and_device_names.sql"), "utf8");
    const key = new PgDialect().sqlToQuery(nameKeyOf("Foyer TV"));
    expect(key.params).toEqual(["Foyer TV"]);
    expect(migration).toContain(key.sql.replace("$1::text", '"name"'));
  });
});
