import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { INFORMATION_CLASSES, type InformationClass } from "@ekklesia/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { discoverModules, ModuleDiscoveryError } from "../src/modules/index.js";

const PLATFORM = "0.2.17";
const PROTECTION = Object.freeze({
  personal: "internal",
  safeguarding: "safeguarding",
  sensitive: "sensitive",
});

/** An invented module that knows one kind about people, whose table is `<id>_member`. */
function moduleWith(
  id: string,
  kind: {
    readonly id: string;
    readonly copyOf?: string;
    readonly dataClass?: InformationClass;
    readonly recordedLike?: "sensitive";
  },
  more: Readonly<Record<string, unknown>> = {},
  passesOn: readonly string[] = [],
) {
  const dataClass = kind.dataClass ?? "personal";
  const sealed = dataClass !== "personal";
  return {
    manifestVersion: 12,
    id,
    name: id,
    version: "1.2.0",
    compatibility: { platform: ">=0.2.17 <0.3.0", moduleSdk: ">=0.2.17 <0.3.0" },
    database: { abi: 1 },
    entrypoints: { server: "./dist/server/index.js" },
    permissions: [
      {
        id: `${id}.view`,
        label: "See it",
        access: "read",
        baseline: "restricted",
        description: "See it.",
        protection: PROTECTION[dataClass],
      },
    ],
    externalConnections: [],
    dataReadableBy: [],
    content: [],
    data: {
      kinds: [
        {
          ...kind,
          dataClass,
          name: "Name",
          optional: false,
          purpose: "So that people are found",
          readPermission: `${id}.view`,
          recordClass: "member",
        },
      ],
      passesOn,
      subjects: [{ type: "person", is: "own-person" }],
      recordClasses: [
        {
          id: "member",
          description: "Who it knows.",
          basis: "operational",
          subjects: "single",
          children: false,
          deletionMode: "delete",
          retention: { defaultDays: 365 },
          tables: [
            {
              table: `${id}_member`,
              recordIdColumn: "id",
              about: [
                {
                  subject: "person",
                  kind: kind.id,
                  ...(sealed ? { field: "whose" } : { column: "person" }),
                },
              ],
            },
          ],
        },
      ],
      fields: sealed
        ? [
            {
              id: "whose",
              name: "Whose it is",
              kind: kind.id,
              keyScope: "record",
              equalityLookup: true,
              storedIn: [{ table: `${id}_member`, column: "whose", tokenColumn: "whose_token" }],
            },
          ]
        : [],
    },
    ...more,
  };
}

const worksWith = (how: "required" | "optional", range = "^1.0.0") => ({
  dependencies: { modules: { [how]: { people: range } } },
});
const PEOPLE = moduleWith("people", { id: "name" });

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((one) => rm(one, { recursive: true })));
});

/** What discovery says of these modules together: each issue's code, module, place and words. */
async function together(
  ...manifests: readonly { readonly id: string; readonly version: string }[]
) {
  const modulesDirectory = await mkdtemp(path.join(tmpdir(), "ekklesia-kinds-"));
  directories.push(modulesDirectory);
  for (const manifest of manifests) {
    const { id, version } = manifest;
    const directory = path.join(modulesDirectory, id);
    await mkdir(path.join(directory, "dist/server"), { recursive: true });
    const described = {
      name: `@test/${id}`,
      version,
      type: "module",
      ekklesia: { layer: "module" },
    };
    await writeFile(path.join(directory, "package.json"), JSON.stringify(described));
    await writeFile(path.join(directory, "ekklesia.module.json"), JSON.stringify(manifest));
    await writeFile(path.join(directory, "dist/server/index.js"), "export default {};");
  }
  try {
    await discoverModules({
      environment: "development",
      moduleSdkVersion: PLATFORM,
      modulesDirectory,
      platformVersion: PLATFORM,
    });
    return [];
  } catch (error) {
    if (!(error instanceof ModuleDiscoveryError)) throw error;
    // While owners pass every check, no module may name these levels yet. That isn't what is asked here.
    return error.issues.filter(({ code }) => code !== "MODULE_PROTECTION_LEVEL_UNAVAILABLE");
  }
}

describe("kinds of other modules are held against what those declare (ADR 0156 §1)", () => {
  it("takes a copy and a passed on kind that the other module has", async () => {
    const teams = moduleWith("teams", { copyOf: "people:name", id: "who" }, worksWith("required"), [
      "people:name",
    ]);
    expect(await together(PEOPLE, teams)).toEqual([]);
  });

  it.each([
    "required",
    "optional",
  ] as const)("refuses one that a %s module doesn't have, wherever it is named", async (how) => {
    const teams = moduleWith("teams", { copyOf: "people:phone", id: "who" }, worksWith(how), [
      "people:name",
      "people:email",
    ]);
    const issue = (reference: string, at: string) => ({
      code: "MODULE_KIND_MISSING",
      message: `teams 1.2.0 names ${reference}, and people 1.2.0 has no such kind of information.`,
      moduleDirectory: "teams",
      moduleId: "teams",
      path: at,
    });
    expect(await together(PEOPLE, teams)).toEqual([
      issue("people:phone", "data.kinds.0.copyOf"),
      issue("people:email", "data.passesOn.1"),
    ]);
  });

  it("refuses one of a version that doesn't say yet what it knows", async () => {
    const { content: _content, data: _data, ...older } = PEOPLE;
    const teams = moduleWith("teams", { copyOf: "people:name", id: "who" }, worksWith("required"));
    const found = await together({ ...older, manifestVersion: 11 } as typeof PEOPLE, teams);
    expect(found.map(({ code }) => code)).toEqual(["MODULE_KIND_MISSING"]);
  });

  it.each(
    INFORMATION_CLASSES.flatMap((original, theirs) =>
      INFORMATION_CLASSES.map((copy, own) => [copy, original, own < theirs] as const),
    ),
  )("a copy that is %s of what is %s is refused: %s", async (copy, original, refused) => {
    const people = moduleWith("people", { dataClass: original, id: "name" });
    const teams = moduleWith(
      "teams",
      { copyOf: "people:name", dataClass: copy, id: "who" },
      worksWith("optional"),
    );
    expect(await together(people, teams)).toEqual(
      refused
        ? [
            {
              code: "MODULE_KIND_INCOMPATIBLE",
              message: `teams 1.2.0 stores people:name as ${copy}, and in people 1.2.0 it is ${original}. A copy never has a lower class.`,
              moduleDirectory: "teams",
              moduleId: "teams",
              path: "data.kinds.0.copyOf",
            },
          ]
        : [],
    );
  });

  it("refuses a copy whose history would be shorter than the original's (ADR 0162 §3)", async () => {
    const people = moduleWith("people", { id: "phone", recordedLike: "sensitive" });
    const teams = (kind: Partial<Parameters<typeof moduleWith>[1]>) =>
      moduleWith("teams", { copyOf: "people:phone", id: "reach", ...kind }, worksWith("optional"));
    expect(await together(people, teams({}))).toEqual([
      {
        code: "MODULE_KIND_INCOMPATIBLE",
        message:
          "teams 1.2.0 stores people:phone, whose history people 1.2.0 keeps like that of sensitive information. A copy has to say recordedLike too.",
        moduleDirectory: "teams",
        moduleId: "teams",
        path: "data.kinds.0.copyOf",
      },
    ]);
    expect(await together(people, teams({ recordedLike: "sensitive" }))).toEqual([]);
    expect(await together(people, teams({ dataClass: "sensitive" }))).toEqual([]);
    // More than the original is no harm.
    const plain = moduleWith("people", { id: "phone" });
    expect(await together(plain, teams({ recordedLike: "sensitive" }))).toEqual([]);
    // It makes a personal copy of nothing that is sensitive itself.
    const health = moduleWith("people", { dataClass: "sensitive", id: "phone" });
    expect(await together(health, teams({ recordedLike: "sensitive" }))).toMatchObject([
      { message: expect.stringContaining("A copy never has a lower class.") },
    ]);
  });

  it("compares an optional module as soon as it is there, and only in a version that suits", async () => {
    const teams = (range?: string) =>
      moduleWith("teams", { copyOf: "people:phone", id: "who" }, worksWith("optional", range));
    expect(await together(teams())).toEqual([]);
    expect((await together(PEOPLE, teams())).map(({ code }) => code)).toEqual([
      "MODULE_KIND_MISSING",
    ]);
    expect((await together(PEOPLE, teams("^2.0.0"))).map(({ code }) => code)).toEqual([
      "MODULE_DEPENDENCY_INCOMPATIBLE",
    ]);
  });
});
