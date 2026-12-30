import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import esbuild from "esbuild";

/**
 * Builds the setup page into `dist/page/`, or `--out <directory>`: static files that work in any
 * directory of any web server, because every address in them is relative. GitHub Pages serves them
 * (ADR 0135 §4).
 *
 * `SETUP_PAGE` in the environment says which page this is: `main` (the default), or a release's exact
 * version, whose page is published in a directory of that name.
 */
const packageDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { values: options } = parseArgs({ options: { out: { type: "string" } } });
const outputDirectory = path.resolve(options.out ?? path.join(packageDirectory, "dist", "page"));
const page = process.env.SETUP_PAGE || "main";
if (!/^(?:main|\d{1,4}\.\d{1,4}\.\d{1,4})$/.test(page)) {
  throw new Error("SETUP_PAGE is neither main nor a release's version.");
}

/** @type {import("esbuild").BuildOptions} */
const shared = {
  absWorkingDir: packageDirectory,
  bundle: true,
  define: { "process.env.NODE_ENV": '"production"', SETUP_PAGE: JSON.stringify(page) },
  format: "esm",
  jsx: "automatic",
  legalComments: "eof",
  logLevel: "warning",
  target: "es2022",
};

await rm(outputDirectory, { force: true, recursive: true });
await mkdir(path.join(outputDirectory, "fonts"), { recursive: true });

// The stylesheet is built from the shared tokens, so it is run once here and written down.
const stylesheetModule = path.join(packageDirectory, "dist", `styles-${process.pid}.mjs`);
await esbuild.build({
  ...shared,
  entryPoints: [path.join(packageDirectory, "src", "styles.ts")],
  outfile: stylesheetModule,
  platform: "node",
});
const { SETUP_STYLESHEET } = await import(pathToFileURL(stylesheetModule).href);
await rm(stylesheetModule);

// Unminified, like everything else this repository serves: a person can read what the page does.
const { outputFiles } = await esbuild.build({
  ...shared,
  entryPoints: [path.join(packageDirectory, "src", "main.tsx")],
  platform: "browser",
  write: false,
});

/** A name that changes with the content, so a cached page never meets another version's files. */
async function writeNamed(name, extension, content) {
  const digest = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const file = `${name}-${digest}.${extension}`;
  await writeFile(path.join(outputDirectory, file), content);
  return file;
}
const app = await writeNamed("app", "js", outputFiles[0].contents);
const stylesheet = await writeNamed("setup", "css", SETUP_STYLESHEET);

let html = await readFile(path.join(packageDirectory, "index.html"), "utf8");
for (const [placeholder, file] of [
  ["./app.js", app],
  ["./setup.css", stylesheet],
]) {
  if (html.split(placeholder).length !== 2) {
    throw new Error(`index.html must name ${placeholder} exactly once.`);
  }
  html = html.replace(placeholder, `./${file}`);
}
await writeFile(path.join(outputDirectory, "index.html"), html);

// Roboto (ADR 0073), with the licence that must travel with it.
const roboto = path.join(packageDirectory, "node_modules", "@fontsource-variable", "roboto");
for (const [source, target] of [
  ["files/roboto-latin-wght-normal.woff2", "roboto-latin.woff2"],
  ["files/roboto-latin-ext-wght-normal.woff2", "roboto-latin-ext.woff2"],
  ["LICENSE", "OFL.txt"],
]) {
  await copyFile(path.join(roboto, source), path.join(outputDirectory, "fonts", target));
}
console.log(
  `Built the setup page (${page}) into ${path.relative(packageDirectory, outputDirectory)}`,
);
