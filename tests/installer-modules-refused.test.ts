import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch } from "./backup-test-support.js";

/**
 * What the installer makes of the platform's own checks on a set of modules (ADR 0176 §5): which module an
 * update can go without, because it doesn't fit, and what refuses the whole set. The checks are the real ones
 * (`validate-modules`), on modules made here; only the container that they run in is a stand-in.
 */

afterAll(removeScratch);

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLED = ["calendar", "people", "signage"];
const IMAGE = "ekklesia-main-upgrade";

interface Shape {
  readonly directory?: string;
  readonly manifest?: Record<string, unknown>;
  readonly packageJson?: Record<string, unknown>;
  readonly server?: false;
  readonly schema?: string;
}

const fits = { platform: ">=0.2.0-0 <0.3.0", moduleSdk: ">=0.2.0-0 <0.3.0" };
const doesNotFit = { compatibility: { ...fits, platform: ">=9.0.0" } };
const requires = (
  modules: Readonly<Record<string, string>>,
  capabilities: Readonly<Record<string, string>> = {},
) => ({
  dependencies: {
    modules: { required: modules, optional: {} },
    capabilities: { required: capabilities, optional: {} },
  },
});

async function writeModule(set: string, id: string, shape: Shape): Promise<void> {
  const directory = path.join(set, shape.directory ?? id);
  await mkdir(path.join(directory, "dist"), { recursive: true });
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: `@test/${shape.directory ?? id}`,
      version: "0.1.0",
      type: "module",
      ekklesia: { layer: "module" },
      ...shape.packageJson,
    }),
    "ekklesia.module.json": JSON.stringify({
      manifestVersion: 8,
      id,
      name: id,
      version: "0.1.0",
      compatibility: fits,
      capabilities: [{ id: `${id}.records`, version: "1.0.0" }],
      permissions: [],
      entrypoints: {
        server: "./dist/server.js",
        ...(shape.schema === undefined ? {} : { schema: "./dist/schema.js" }),
      },
      ...shape.manifest,
    }),
    ...(shape.server === false
      ? {}
      : { "dist/server.js": `export default { id: "${id}", version: "0.1.0" };` }),
    ...(shape.schema === undefined ? {} : { "dist/schema.js": shape.schema }),
  };
  for (const [file, content] of Object.entries(files)) {
    await writeFile(path.join(directory, file), content);
  }
}

/** What the installer says of a set with these modules, and how the container of the checks was asked for. */
async function refused(
  modules: readonly (readonly [string, Shape])[],
): Promise<{ said: string[]; asked: string }> {
  const installation = await Installation.create();
  const set = path.join(installation.work, "set");
  await mkdir(set);
  await mkdir(path.join(installation.work, "state/logs"), { recursive: true });
  await writeFile(
    path.join(installation.work, "etc/modules"),
    INSTALLED.map((id) => `pin=${id} 0.1.0 any https://github.com/example-org/${id} sha\n`).join(
      "",
    ),
  );
  for (const [id, shape] of modules) {
    await writeModule(set, id, shape);
  }
  const { code, output } = await installation.run(
    [
      `docker() {
        printf '%s\\n' "$*" >"$WORK/asked"
        cd ${JSON.stringify(repositoryRoot)} &&
          env -i PATH="$PATH" EKKLESIA_MODULES_DIR="$WORK/set" ${JSON.stringify(process.execPath)} core/dist/cli/validate-modules.js
      }`,
      `modules_for "$WORK/kept" "$WORK/next" revision ${IMAGE}`,
      'modules_refused "$WORK/set" >"$WORK/said"',
    ].join("\n"),
    { answers: {} },
  );
  expect(code, output).toBe(0);
  return {
    said: await installation.lines("said"),
    asked: ((await installation.read("asked")) ?? "").replaceAll(installation.work, "$WORK").trim(),
  };
}

describe("what the platform's checks refuse of a set of modules", () => {
  it.each<[string, readonly (readonly [string, Shape])[], readonly string[]]>([
    [
      "nothing",
      [
        ["calendar", { manifest: requires({ people: "^0.1.0" }) }],
        ["people", {}],
      ],
      [],
    ],
    [
      "one made for another platform",
      [
        ["calendar", { manifest: doesNotFit }],
        ["people", {}],
      ],
      ["platform calendar"],
    ],
    [
      "one made with another module SDK",
      [["calendar", { manifest: { compatibility: { ...fits, moduleSdk: "^9.0.0" } } }]],
      ["platform calendar"],
    ],
    [
      "one that requires a module that isn't there",
      [["calendar", { manifest: requires({ people: "^0.1.0" }) }]],
      ["needs calendar people"],
    ],
    [
      "one that requires another version of a module, beside one that doesn't fit",
      [
        ["calendar", { manifest: requires({ people: "^0.2.0" }) }],
        ["people", {}],
        ["signage", { manifest: doesNotFit }],
      ],
      ["needs calendar people", "platform signage"],
    ],
    [
      "one that requires what a module can do, which isn't there or is another version",
      [
        ["calendar", { manifest: requires({}, { "people.records": "^2.0.0" }) }],
        ["people", {}],
        ["signage", { manifest: requires({}, { "rooms.records": "^1.0.0" }) }],
      ],
      ["needs calendar people", "needs signage rooms"],
    ],
  ])("names %s", async (_label, modules, expected) => {
    expect((await refused(modules)).said).toEqual(expected);
  });

  const incompatible = ["signage", { manifest: doesNotFit }] as const;
  it.each<[string, readonly (readonly [string, Shape])[]]>([
    ["a manifest that isn't one", [["calendar", { manifest: { name: 7 } }]]],
    ["a package without its server", [["calendar", { server: false }]]],
    [
      "a package that states another version",
      [["calendar", { packageJson: { version: "0.1.1" } }]],
    ],
    [
      "a module that is there twice",
      [
        ["calendar", {}],
        ["calendar", { directory: "people" }],
      ],
    ],
    [
      "modules in a circle",
      [
        ["calendar", { manifest: requires({ people: "^0.1.0" }) }],
        ["people", { manifest: requires({ calendar: "^0.1.0" }) }],
      ],
    ],
    [
      "one that nobody installed and that doesn't fit",
      [["calendar", { directory: "by-hand", manifest: doesNotFit }]],
    ],
  ])("says no module's name for %s, whatever else is refused", async (_label, modules) => {
    expect((await refused(modules)).said).toEqual(["unclear"]);
    // The one that doesn't fit isn't a reason to go without it, nor is what the broken one leaves unmet.
    const dependent = ["people", { manifest: requires({ calendar: "^0.1.0" }) }] as const;
    const beside = modules.some(([id, { directory }]) => (directory ?? id) === "people")
      ? [...modules, incompatible]
      : [...modules, incompatible, dependent];
    expect((await refused(beside)).said).toEqual(["unclear"]);
  });

  // They look at that only once every module fits, so of the set without the one that doesn't.
  it("says no module's name for tables that can't be read", async () => {
    const calendar = ["calendar", { schema: 'throw new Error("No.");' }] as const;
    expect((await refused([calendar])).said).toEqual(["unclear"]);
  });

  it("is asked in a container that holds the set and nothing of the installation", async () => {
    const { asked } = await refused([["calendar", {}]]);
    expect(asked).toBe(
      "run --rm --network none --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m " +
        "--cap-drop ALL --security-opt no-new-privileges " +
        "-e EKKLESIA_MODULES_DIR=/modules -v $WORK/set:/modules:ro " +
        `--entrypoint node ${IMAGE} core/dist/cli/validate-modules.js`,
    );
  });
});
