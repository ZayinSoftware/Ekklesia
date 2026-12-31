// The published module releases every change to Ekklesia has to keep working (ADR 0175):
// .github/released-modules.json, and what a real browser has to find of each. scripts/smoke-deploy.sh runs
// them (EKKLESIA_SMOKE_SCENARIO=released), and scripts/lib/deploy-smoke-browser.mjs drives the browser.
// tests/released-modules.test.ts shows that each kind of break is noticed.
//
//   node released-modules.mjs <list.json>
//
// prints one module a line: its id, version, package file, SHA-256, and address. Node.js alone, no
// dependency, so the image's own Node.js can run it.
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

const MODULE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const REPOSITORY = /^ZayinSoftware\/[A-Za-z0-9._-]+$/u;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
/** What a runner of ours (linux/amd64, Debian) can run: a package for it, or one for any computer. */
const PLATFORMS = ["any", "linux-x64-glibc"];

const isGood = (status) => status >= 200 && status < 300;
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export function parseReleasedModules(text) {
  const refuse = (reason) => {
    throw new Error(`The list of published modules is wrong: ${reason}.`);
  };
  const list = JSON.parse(text);
  if (list?.releasedModules !== 1 || !Array.isArray(list.modules) || list.modules.length === 0) {
    refuse('it needs "releasedModules": 1 and at least one module');
  }
  const seen = new Set();
  for (const entry of list.modules) {
    const { module, package: file, repository, sha256, stores, version } = entry;
    if (!MODULE_ID.test(module ?? "")) refuse("a module id");
    if (seen.has(module)) refuse(`${module} is there twice`);
    seen.add(module);
    if (!REPOSITORY.test(repository ?? "")) refuse(`${module}'s repository`);
    if (!VERSION.test(version ?? "")) refuse(`${module}'s version`);
    if (!PLATFORMS.some((platform) => file === `${module}-${version}-${platform}.tar.gz`)) {
      refuse(`${module}'s package file`);
    }
    if (!SHA256.test(sha256 ?? "")) refuse(`${module}'s sha256`);
    if (
      ![stores?.path, stores?.readFrom].every((path) => /^\/[a-z0-9/-]+$/u.test(path ?? "")) ||
      ![stores.body, stores.finds].every(
        (value) => isObject(value) && Object.keys(value).length > 0,
      )
    ) {
      refuse(`what is stored through ${module}`);
    }
  }
  return list.modules;
}

export function packageUrl({ repository, version, package: file }) {
  return `https://github.com/${repository}/releases/download/v${version}/${file}`;
}

/**
 * What a person can open of a module, read from its own published manifest. Never from what Core says the
 * module has: a page Core had lost would then be a page nobody looks for.
 */
export function declaredSurfaces(manifest) {
  const { entrypoints, id, navigation } = manifest;
  return {
    display: entrypoints.display === undefined ? null : `/display/${id}`,
    pages:
      entrypoints.ui === undefined
        ? []
        : [
            { id: null, path: `/${id}` },
            ...(navigation?.pages ?? []).map((page) => ({
              id: page.id,
              path: `/${id}/${page.path}`,
            })),
          ],
  };
}

/** Whether `answer` holds, at any depth, an object with everything `expected` has. */
export function holds(answer, expected) {
  if (typeof answer !== "object" || answer === null) return false;
  return (
    includes(answer, expected) || Object.values(answer).some((value) => holds(value, expected))
  );
}

function includes(actual, expected) {
  if (typeof expected !== "object" || expected === null) return actual === expected;
  return (
    typeof actual === "object" &&
    actual !== null &&
    Array.isArray(actual) === Array.isArray(expected) &&
    Object.entries(expected).every(([key, value]) => includes(actual[key], value))
  );
}

/**
 * Checks every module on the list against one running Ekklesia.
 *
 * - `manifests`: each module's own, from its verified package, by module id;
 * - `navigation`: what the Dashboard says is installed;
 * - `store`: whether to store something first. A later pass only reads it back;
 * - `ask(moduleId, method, path, body)`: one request to the module's API, as the signed-in owner;
 * - `open(moduleId, surface)`: opens a page or the display, and says whether it works;
 * - `check(condition, description)`: reports one result.
 */
export async function checkReleasedModules(core) {
  const { ask, check, manifests, modules, navigation, open, store } = core;
  const installed = [
    ...navigation.ungrouped,
    ...navigation.groups.flatMap((group) => group.modules),
  ];
  for (const { module: moduleId, stores, version } of modules) {
    const manifest = manifests[moduleId];
    if (manifest?.id !== moduleId || manifest.version !== version) {
      check(false, `the package of ${moduleId} ${version} says it is that module`);
      continue;
    }
    const entry = installed.find((candidate) => candidate.module.id === moduleId);
    check(entry !== undefined, `the Dashboard has the published ${moduleId} ${version}`);

    const kept = async () => {
      const { body, status } = await ask(moduleId, "GET", stores.readFrom);
      return isGood(status) && holds(body, stores.finds);
    };
    if (store) {
      check(!(await kept()), `${moduleId}: what is stored next isn't there yet`);
      const { status } = await ask(moduleId, "POST", stores.path, stores.body);
      check(isGood(status), `${moduleId}: it says it stored it (${status})`);
    }
    // A good answer to the request is not proof: the module has to give the same thing back.
    check(await kept(), `${moduleId}: it gives back what was stored, as it was stored`);

    const { display, pages } = declaredSurfaces(manifest);
    for (const page of pages) {
      const name = page.id ?? "its first page";
      if (page.id !== null) {
        const offered = entry?.navigation?.pages?.find((candidate) => candidate.id === page.id);
        check(
          offered !== undefined && `/${moduleId}/${offered.path}` === page.path,
          `${moduleId}: the Dashboard offers ${name}, as the package declares it`,
        );
      }
      check(
        await open(moduleId, { kind: "page", ...page }),
        `${moduleId}: ${name} opens, nothing it asks for is refused, and nothing throws`,
      );
    }
    if (display !== null) {
      check(
        entry?.module.display?.url === display,
        `${moduleId}: Ekklesia has its display, as the package declares it`,
      );
      check(
        await open(moduleId, { kind: "display", path: display }),
        `${moduleId}: its display opens, nothing it asks for is refused, and nothing throws`,
      );
    }
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const modules = parseReleasedModules(readFileSync(process.argv[2], "utf8"));
  for (const entry of modules) {
    console.log(
      [entry.module, entry.version, entry.package, entry.sha256, packageUrl(entry)].join(" "),
    );
  }
}
