// The published module releases every change to Ekklesia has to keep working (ADR 0175):
// .github/released-modules.json. scripts/smoke-deploy.sh runs them (EKKLESIA_SMOKE_SCENARIO=released),
// tests/released-modules.test.ts holds the list itself.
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
    if (!/^\/[a-z0-9/-]+$/u.test(stores?.path ?? "") || typeof stores?.body !== "object") {
      refuse(`what is stored through ${module}`);
    }
  }
  return list.modules;
}

export function packageUrl({ repository, version, package: file }) {
  return `https://github.com/${repository}/releases/download/v${version}/${file}`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const modules = parseReleasedModules(readFileSync(process.argv[2], "utf8"));
  for (const entry of modules) {
    console.log(
      [entry.module, entry.version, entry.package, entry.sha256, packageUrl(entry)].join(" "),
    );
  }
}
