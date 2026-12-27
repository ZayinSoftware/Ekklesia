import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  EXTERNAL_CONNECTION_NAME_MAX_LENGTH,
  EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH,
  isClassifiedManifest,
  MODULE_DEVELOPMENT_VERSION,
  MODULE_MANIFEST_VERSION,
  moduleManifestIssueCode,
  PERMISSION_LABEL_MAX_LENGTH,
  parseModuleManifest,
  parseModuleManifestV11,
  safeParseModuleManifest,
  safeParseModuleManifestV11,
} from "../src/index.js";

type Json = Record<string, unknown>;

const permission = (id: string, label: string, access: string, extra: Json = {}): Json => ({
  id: `calendar.${id}`,
  label,
  access,
  baseline: "restricted",
  description: `May ${access} ${label}.`,
  protection: "internal",
  ...extra,
});

function manifest(change: Json = {}): Json {
  return {
    manifestVersion: 11,
    id: "calendar",
    name: "Calendar",
    version: "0.4.0",
    compatibility: { platform: ">=0.2.13 <0.3.0", moduleSdk: ">=0.2.13 <0.3.0" },
    permissions: [
      permission("events.read", "Events", "read"),
      permission("events.write", "Events", "write", { implies: ["calendar.events.read"] }),
      permission("events.publish", "Publishing", "write", { implies: ["calendar.events.write"] }),
    ],
    externalConnections: [
      { id: "maps", name: "OpenStreetMap", purpose: "Shows where an event is." },
    ],
    dataReadableBy: ["0.3.0", "0.3.1"],
    entrypoints: { server: "./dist/server/index.js" },
    ...change,
  };
}

/** Each refusal once: its code, or `shape` for a rule without one, and the field it names. */
function refusals(input: unknown): string[] {
  const result = safeParseModuleManifestV11(input);
  // Loading must never be looser than the contract.
  expect(safeParseModuleManifest(input).success).toBe(result.success);
  const issues = result.success ? [] : result.error.issues;
  return [
    ...new Set(
      issues.map((issue) => `${moduleManifestIssueCode(issue) ?? "shape"} ${issue.path.join(".")}`),
    ),
  ];
}

describe("manifest version 11", () => {
  it("is the newest version, and is read as itself", () => {
    expect(MODULE_MANIFEST_VERSION).toBe(11);
    const parsed = parseModuleManifest(manifest());
    expect(parsed).toEqual(parseModuleManifestV11(manifest()));
    expect(isClassifiedManifest(parsed)).toBe(true);
  });

  it("is what the module development guide's own example declares", async () => {
    const guide = await readFile(
      new URL("../../../docs/module-development/README.md", import.meta.url),
      "utf8",
    );
    const example = /## Canonical manifest[\s\S]*?```json\n([\s\S]*?)\n```/u.exec(guide)?.[1];
    const parsed = safeParseModuleManifest(JSON.parse(example ?? "null"));
    expect(parsed.error?.issues).toBeUndefined();
    expect(parsed.data?.manifestVersion).toBe(MODULE_MANIFEST_VERSION);
  });

  it("requires each addition, so that an author has decided it", () => {
    for (const field of ["externalConnections", "dataReadableBy"]) {
      const { [field]: _omitted, ...rest } = manifest();
      expect(refusals(rest), field).toEqual([`shape ${field}`]);
      expect(refusals(manifest({ [field]: [] })), field).toEqual([]);
    }
    for (const field of ["label", "access"]) {
      const { [field]: _omitted, ...rest } = permission("events.read", "Events", "read");
      expect(refusals(manifest({ permissions: [rest] })), field).toEqual([
        `shape permissions.0.${field}`,
      ]);
    }
  });

  it("is never read into a version 10 manifest, and refuses a field it does not know", () => {
    expect(safeParseModuleManifest(manifest({ manifestVersion: 10 })).success).toBe(false);
    expect(refusals(manifest({ surprise: true }))).toEqual(["shape "]);
  });

  describe("permission rows (ADR 0128)", () => {
    it("keeps a label short and visible", () => {
      const named = (label: string) =>
        refusals(manifest({ permissions: [permission("events.read", label, "read")] }));
      expect(named("x".repeat(PERMISSION_LABEL_MAX_LENGTH))).toEqual([]);
      expect(named("Équipes et été")).toEqual([]);
      for (const label of [
        "",
        "   ",
        "x".repeat(PERMISSION_LABEL_MAX_LENGTH + 1),
        "a\nb",
        "a\u202eb",
      ]) {
        expect(named(label), JSON.stringify(label)).toEqual(["shape permissions.0.label"]);
      }
      expect(
        refusals(manifest({ permissions: [permission("events.read", "Events", "admin")] })),
      ).toEqual(["shape permissions.0.access"]);
    });

    it("gives a row at most one read and one write", () => {
      expect(
        refusals(
          manifest({
            permissions: [
              permission("events.read", "Events", "read"),
              permission("events.write", "Events", "write", { implies: ["calendar.events.read"] }),
              permission("events.list", " Events ", "read"),
              permission("events.edit", "Events", "write", { implies: ["calendar.events.read"] }),
            ],
          }),
        ),
      ).toEqual([
        "MANIFEST_PERMISSION_ROW_DUPLICATED permissions.2.access",
        "MANIFEST_PERMISSION_ROW_DUPLICATED permissions.3.access",
      ]);
    });

    it("makes a row's write imply its read directly, in either order", () => {
      const read = permission("events.read", "Events", "read");
      const missing = permission("events.write", "Events", "write");
      for (const [permissions, at] of [
        [[read, missing], 1],
        [[missing, read], 0],
      ] as const) {
        expect(refusals(manifest({ permissions }))).toEqual([
          `MANIFEST_PERMISSION_ROW_WRITE_MUST_IMPLY_READ permissions.${at}.implies`,
        ]);
      }
      // Reaching the read through another permission is not enough: the row says it for itself.
      expect(
        refusals(
          manifest({
            permissions: [
              read,
              permission("events.publish", "Publishing", "write", {
                implies: ["calendar.events.read"],
              }),
              permission("events.write", "Events", "write", {
                implies: ["calendar.events.publish"],
              }),
            ],
          }),
        ),
      ).toEqual(["MANIFEST_PERMISSION_ROW_WRITE_MUST_IMPLY_READ permissions.2.implies"]);
    });

    it("lets a row hold only one of them", () => {
      expect(
        refusals(manifest({ permissions: [permission("members.manage", "Members", "write")] })),
      ).toEqual([]);
    });
  });

  describe("outside services (ADR 0143)", () => {
    const connection = (change: Json) =>
      refusals(
        manifest({
          externalConnections: [
            { id: "maps", name: "OpenStreetMap", purpose: "Shows where an event is.", ...change },
          ],
        }),
      );

    it("names each once, in words the approval page can show", () => {
      expect(connection({ name: "x".repeat(EXTERNAL_CONNECTION_NAME_MAX_LENGTH) })).toEqual([]);
      expect(connection({ purpose: "x".repeat(EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH) })).toEqual(
        [],
      );
      for (const [field, values] of [
        ["id", ["", "Maps", "my_maps", "-maps", "maps.example", "x".repeat(65)]],
        ["name", ["", " ", "x".repeat(EXTERNAL_CONNECTION_NAME_MAX_LENGTH + 1), "Maps\nand more"]],
        [
          "purpose",
          ["", "x".repeat(EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH + 1), "Shows\u2028maps"],
        ],
      ] as const) {
        for (const value of values) {
          expect(connection({ [field]: value }), `${field} ${JSON.stringify(value)}`).toEqual([
            `shape externalConnections.0.${field}`,
          ]);
        }
      }
    });

    it("refuses one declared twice, and anything it could be mistaken to grant", () => {
      const maps = { id: "maps", name: "OpenStreetMap", purpose: "Shows where an event is." };
      expect(
        refusals(manifest({ externalConnections: [maps, { ...maps, name: "Other maps" }] })),
      ).toEqual(["MANIFEST_EXTERNAL_CONNECTION_DUPLICATED externalConnections.1.id"]);
      expect(connection({ allow: ["https://example.org"] })).toEqual([
        "shape externalConnections.0",
      ]);
    });
  });

  describe("earlier versions that can go on with this one's data (ADR 0143)", () => {
    const readableBy = (dataReadableBy: unknown[], version = "0.4.0") =>
      refusals(manifest({ dataReadableBy, version }));

    it("takes exact versions, never a range", () => {
      for (const version of ["^0.3.0", "0.3", "v0.3.0", "", ">=0.3.0"]) {
        expect(readableBy([version]), version).toEqual(["shape dataReadableBy.0"]);
      }
    });

    it("refuses one listed twice, this version, and a later one", () => {
      expect(readableBy(["0.3.0", "0.3.0"])).toEqual([
        "MANIFEST_DATA_READABLE_BY_DUPLICATED dataReadableBy.1",
      ]);
      expect(readableBy(["0.4.0", "0.10.0"])).toEqual([
        "MANIFEST_DATA_READABLE_BY_NOT_EARLIER dataReadableBy.0",
        "MANIFEST_DATA_READABLE_BY_NOT_EARLIER dataReadableBy.1",
      ]);
    });

    it("leaves the order to the release commit while the module states no released version", () => {
      expect(readableBy(["0.3.0", "0.3.1"], MODULE_DEVELOPMENT_VERSION)).toEqual([]);
      expect(readableBy(["0.3.0", "0.3.0"], MODULE_DEVELOPMENT_VERSION)).toEqual([
        "MANIFEST_DATA_READABLE_BY_DUPLICATED dataReadableBy.1",
      ]);
      // Only that one version: any other is held to the order.
      expect(readableBy(["0.3.0"], "0.1.0-development")).toEqual([
        "MANIFEST_DATA_READABLE_BY_NOT_EARLIER dataReadableBy.0",
      ]);
    });
  });
});
