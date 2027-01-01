"""Turns a copy of the installer suite's own GitHub (scripts/lib/installer-github.ts) into the one of the attended test.

  python3 -I patch-github.py <copy of the checkout> <state directory> <modules directory>

Nothing here ever goes into the repository. What changes, in the copy alone:
- its releases of Ekklesia are 0.2.90 to 0.2.95, pre-releases as the real ones are;
- it also holds the modules in <modules directory>/{published,later}, each authorized by its own repository's signer;
- it keeps what it holds in <state directory>, so that it survives a power cut with the server it runs on.
"""
import pathlib
import sys

checkout, state, modules = (pathlib.Path(p) for p in sys.argv[1:4])


def change(path, *pairs):
    text = path.read_text()
    for old, new in pairs:
        assert text.count(old) == 1, (path.name, text.count(old), old)
        text = text.replace(old, new)
    path.write_text(text)


change(
    checkout / "scripts/lib/fake-github/server.ts",
    ('import { mkdtempSync, rmSync } from "node:fs";\n', 'import { mkdtempSync, rmSync } from "node:fs";\nimport { deserialize, serialize } from "node:v8";\n'),
    (
        "  // ---- Control: accounts and credentials",
        """  freeze(): Buffer {
    return serialize({
      numbers: [this.#nextId, this.#seq, this.#rulesetStamp, this.#eventStamp],
      maps: this.#kept().map((map) => [...map]),
      faults: this.#faults,
    });
  }
  thaw(bytes: Buffer): void {
    const kept = deserialize(bytes);
    [this.#nextId, this.#seq, this.#rulesetStamp, this.#eventStamp] = kept.numbers;
    this.#kept().forEach((map, index) => {
      for (const [key, value] of kept.maps[index]) (map as Map<unknown, unknown>).set(key, value);
    });
    this.#faults.push(...kept.faults);
  }
  #kept() {
    return [this.#workflowIds, this.#users, this.#apps, this.#owners, this.#repositories, this.#tokens];
  }
  drafts(): string {
    return JSON.stringify([...this.#repositories.values()].map((r) => r.releases.map((one) => one.draft)));
  }

  // ---- Control: accounts and credentials""",
    ),
)

change(
    checkout / "scripts/lib/installer-github.ts",
    ('import { mkdtemp, readFile, rename, writeFile } from "node:fs/promises";\n',
     'import { existsSync } from "node:fs";\nimport { mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";\n'),
    ("const github = new FakeGitHub({\n", f"""const KEPT = "{state}/github.state";
const github = new FakeGitHub({{
  root: "{state}/github",
"""),
    ("github.setAnonymousRateLimit(1_000_000);\n", """github.setAnonymousRateLimit(1_000_000);
const keep = async () => {
  await writeFile(`${KEPT}.incoming`, github.freeze());
  await rename(`${KEPT}.incoming`, KEPT);
};
if (existsSync(KEPT)) {
  github.thaw(await readFile(KEPT));
  process.stdout.write("ready again\\n");
  for (let drafts = github.drafts(); ; ) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (github.drafts() !== drafts) {
      drafts = github.drafts();
      await keep();
    }
  }
}
"""),
    ('  ["cli", "cli"],\n] as const) {\n', '  ["ZayinSoftware", "Calendar"],\n  ["ZayinSoftware", "Announcements"],\n  ["cli", "cli"],\n] as const) {\n'),
    ('  "0.9.30": {},\n  "0.9.31": { parent: "migration" },\n'
     '  "0.9.32": { parent: "services", refs: "branch", variation: updatedFrom("0.9.30", "0.9.31") },\n'
     '  "0.9.33": { parent: "broken", refs: "branch", variation: updatedFrom("0.9.32") },\n',
     '  "0.2.90": { prerelease: true },\n'
     '  "0.2.91": { parent: "services", prerelease: true, refs: "branch", variation: updatedFrom("0.2.90") },\n'
     '  "0.2.92": { parent: "broken", prerelease: true, refs: "branch", variation: updatedFrom("0.2.91") },\n'
     '  "0.2.93": { parent: "services", prerelease: true, refs: "branch", variation: updatedFrom("0.2.91") },\n'
     '  "0.2.94": { parent: "services", prerelease: true, refs: "branch", variation: updatedFrom("0.2.93") },\n'
     '  "0.2.95": { parent: "services", prerelease: true, refs: "branch", variation: updatedFrom("0.2.94") },\n'),
    # Each release's commit in a second of its own, as real ones are: a build passes over a file whose size and time it knows.
    ('  await git(releaseCheckout, "commit", "-q", "-a", "-m", `Release ${version}`);\n', '  await new Promise((resolve) => setTimeout(resolve, 1100));\n  await git(releaseCheckout, "commit", "-q", "-a", "-m", `Release ${version}`);\n'),
    ("// --- The pinned verifier's own release ----", f"""// --- The modules of the attended test ---------------------------------------------------------------

const MODULE_FILES = "{modules}";
const moduleReleases: Record<string, number> = {{}};
const sources: Record<string, {{ base: string; directory: string }}> = {{}};
for (const when of ["published", "later"]) {{
  for (const file of (await readdir(path.join(MODULE_FILES, when))).sort()) {{
    const [, id, version] = /^([a-z]+)-([0-9.]+)-[a-z0-9-]+\\.tar\\.gz$/u.exec(file) ?? [];
    if (id === undefined || version === undefined) continue;
    const repository = `ZayinSoftware/${{id.charAt(0).toUpperCase()}}${{id.slice(1)}}`;
    let source = sources[repository];
    if (source === undefined) {{
      const directory = await mkdtemp(path.join(tmpdir(), "module-"));
      await run("git", ["init", "-q", "--initial-branch=main", directory]);
      await writeFile(path.join(directory, "README.md"), "A module of the attended test.\\n");
      await git(directory, "add", "README.md");
      await git(directory, "commit", "-q", "-m", "Module base");
      source = {{ base: await git(directory, "rev-parse", "HEAD"), directory }};
      sources[repository] = source;
    }}
    const {{ base: from, directory }} = source;
    await git(directory, "checkout", "-q", from);
    await writeFile(path.join(directory, "VERSION"), `${{version}}\\n`);
    await git(directory, "add", "VERSION");
    await git(directory, "commit", "-q", "-m", `Release ${{version}}`);
    const commit = await git(directory, "rev-parse", "HEAD");
    await git(directory, "tag", "-a", `v${{version}}`, "-m", `Release ${{version}}`);
    await git(
      directory,
      "push",
      "-q",
      pushUrl(repository),
      `${{from}}:refs/heads/main`,
      `refs/tags/v${{version}}:refs/tags/v${{version}}`,
      `${{commit}}:refs/heads/release/v${{version}}`,
    );
    const asset = {{ bytes: await readFile(path.join(MODULE_FILES, when, file)), name: file }};
    moduleReleases[`${{id}} ${{version}}`] = await authorizedRelease(
      {{ base: from, commit, packages: [], prerelease: true, repository, sealed: [asset], version }},
      when === "later" ? {{ draft: true }} : {{}},
    );
  }}
}}

// --- The pinned verifier's own release ----"""),
    ("releases, side, token", "moduleReleases, releases, side, token"),
    ('await rename(`${out}.incoming`, out);\n', 'await rename(`${out}.incoming`, out);\nawait keep();\nlet drafts = github.drafts();\nsetInterval(() => {\n  if (github.drafts() === drafts) return;\n  drafts = github.drafts();\n  void keep();\n}, 500);\n'),
)
