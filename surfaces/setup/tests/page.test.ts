import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const packageDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(path.join(tmpdir(), "setup-page-"));
const build = (page: string, out: string) =>
  spawnSync(
    process.execPath,
    [path.join(packageDirectory, "scripts", "build-page.mjs"), "--out", out],
    {
      encoding: "utf8",
      env: { ...process.env, SETUP_PAGE: page },
    },
  );
const files = (directory: string): string[] =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
    .sort();

let html = "";
let style = "";
const out = path.join(work, "main");

beforeAll(() => {
  expect(build("main", out).status).toBe(0);
  html = readFileSync(path.join(out, "index.html"), "utf8");
  const read = (pattern: RegExp) =>
    readFileSync(path.join(out, pattern.exec(html)?.[1] ?? ""), "utf8");
  style = read(/href="\.\/(setup-[0-9a-f]{16}\.css)"/);
}, 60_000);
afterAll(() => rmSync(work, { force: true, recursive: true }));

describe("the published page", () => {
  it("is only its own files", () => {
    expect(files(out).map((file) => file.replace(/-[0-9a-f]{16}\./, "-*."))).toEqual([
      "app-*.js",
      "fonts/OFL.txt",
      "fonts/roboto-latin-ext.woff2",
      "fonts/roboto-latin.woff2",
      "index.html",
      "setup-*.css",
    ]);
  });

  it("allows itself nothing but its own files and the pairing exchange", () => {
    const policy = /content="(default-src[^"]*)"\s+http-equiv="Content-Security-Policy"/.exec(html);
    const directives = policy?.[1]?.split("; ") ?? [];
    expect(directives.sort()).toEqual([
      "base-uri 'none'",
      "connect-src 'none'",
      "default-src 'none'",
      "font-src 'self'",
      "form-action 'none'",
      "img-src 'self' data:",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self'",
    ]);
    // It has to be there before anything it governs.
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<link"));
  });

  it("names no other site, and no address from the root of this one", () => {
    expect(html).not.toMatch(/(?:src|href)="(?!\.\/|data:,)/);
    expect(style).not.toMatch(/@import|url\((?!"\.\/fonts\/)/);
  });

  it("has no inline script or style", () => {
    expect(html).not.toMatch(/<style|style="|<script(?![^>]*src=)|\son[a-z]+=/);
  });

  it("is made for one server's version, which nothing else can name", () => {
    const release = path.join(work, "release");
    expect(build("0.2.12", release).status).toBe(0);
    const app = files(release).find((file) => file.startsWith("app-")) ?? "";
    expect(readFileSync(path.join(release, app), "utf8")).toContain('"0.2.12"');
    for (const page of ["../main", "v0.2.12", "0.2.12-rc.1", "0.2"]) {
      expect(build(page, path.join(work, "refused")).status).not.toBe(0);
    }
  }, 60_000);
});
