import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * What the installer does about Docker after this server's power failed while Docker was at work. The
 * installer's functions are sourced; Docker and containerd are faked, and answer as Docker 29 and
 * containerd 2.2 did when both were killed in the middle of a download and the newest layers' folders
 * were taken away: "failed to stat parent", however often it was tried again.
 */
const checkout = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BUILDKIT = /^readonly BUILDKIT_IMAGE="(.*)"$/mu;
/** When this server started, and a minute before and after that. */
const BOOT = 1_800_000_000;
const at = (seconds: number) =>
  new Date((BOOT + seconds) * 1000).toISOString().replace(/\.\d+Z$/u, "Z");
const INSTALLATION = "0123456789abcdef0123456789abcdef";
let work: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-installer-power-cut-"));
  await Promise.all(
    ["bin", "etc", "state/main/steps"].map((at) => mkdir(path.join(work, at), { recursive: true })),
  );
  await writeFile(path.join(work, "boot"), "this-start\n");
  await writeFile(
    path.join(work, "bin", "ctr"),
    [
      "#!/bin/bash",
      `cd "${work}/containerd" 2>/dev/null || exit 1`,
      '[[ "$1 $2" == "--namespace moby" ]] || exit 1',
      'case "$3 $4" in',
      '"leases ls") echo "ID CREATED AT LABELS"; cat leases ;;',
      // What begins once everything was looked at, before anything is let go.
      '"content ls") echo "DIGEST SIZE AGE LABELS"; cat content 2>/dev/null; [[ ! -f afterwards ]] || cat afterwards >>leases ;;',
      '"content get") cat "blobs/$5" ;;',
      // containerd removes every layer that no hold, no image and no other layer needs, and no other.
      '"leases delete") [[ "$5" == --sync ]] || exit 1',
      `  printf 'ctr %s\\n' "\${*:3}" >>"${work}/did"`,
      '  for hold in "${@:6}"; do grep -v "^$hold " leases >left; mv left leases; done',
      '  while read -r hold rest; do cat "holds/$hold" 2>/dev/null; done <leases >needed',
      '  while more="$(while read -r name; do cat "layers/$name" 2>/dev/null; done <needed | grep -vxF -f needed)"; do echo "$more" >>needed; done',
      '  for name in $(ls layers); do grep -qxF "$name" needed || rm "layers/$name"; done ;;',
      `*) printf 'ctr %s\\n' "$*" >>"${work}/did"; exit 1 ;;`,
      "esac",
      "",
    ].join("\n"),
  );
  await chmod(path.join(work, "bin", "ctr"), 0o755);
});
afterEach(() => rm(work, { force: true, recursive: true }));

const FAKES = `
export PATH="$WORK/bin:$PATH"
boot_id_file="$WORK/boot"
lock_file="$WORK/.main.lock"
etc_root="$WORK/etc" state_directory="$WORK/state/main" instance=main image_tag=ekklesia-main:release-1
install_id=${INSTALLATION}
checkout="$CHECKOUT"
sed() { if [[ "\${*: -1}" == /proc/stat ]]; then echo ${BOOT}; else command sed "$@"; fi; }
sync() { printf 'sync %s\\n' "$*" >>"$WORK/did"; }
builder_state() { echo absent; }
dns_image_tag() { return 1; }
# Docker has the images that are named in a file, each with when it came, and those of them that are labelled
# as this installation's or its setup's in another. A container has its two labels and its image. Looking for
# one is no work.
docker() {
  local found
  case "$1 \${2-}" in
  "image inspect")
    found="$(NAME="\${!#}" awk '$1 == ENVIRON["NAME"] { print; found = 1 } END { exit !found }' "$WORK/images" 2>/dev/null)" || return 1
    case "$*" in *LastTagTime*) echo "\${found#* }" ;; *RepoTags*) echo "\${found%% *} " ;; esac
    return ;;
  "version "*) return 0 ;;
  "image ls")
    [[ "$*" != *--filter* ]] || { cat "$WORK/labelled" 2>/dev/null; return 0; }
    awk '{ print $1 }' "$WORK/images"; return ;;
  "ps --all") [[ ! -f "$WORK/containers" ]] || awk '{ print $1 }' "$WORK/containers"; return ;;
  "container inspect")
    found="$(grep -- "^\${!#} " "$WORK/containers")" || return 1
    read -r _ installation build image <<<"$found"
    if [[ "$*" == *Config.Image* ]]; then echo "$image"; else echo "\${installation#-} \${build#-}"; fi
    return ;;
  esac
  printf 'docker %s\\n' "$*" >>"$WORK/did"
}
`;

async function run(script: string): Promise<{ code: number; out: string }> {
  const installer = await readFile(path.join(checkout, "deploy", "ekklesia-install"), "utf8");
  const functions = path.join(work, "installer.sh");
  await writeFile(functions, installer.replace(/\nmain "\$@"\s*$/u, "\n"));
  return new Promise((resolve) => {
    execFile(
      "bash",
      [
        "-c",
        `source "${functions}"\nWORK=${JSON.stringify(work)} CHECKOUT=${JSON.stringify(checkout)}\n${FAKES}\n${script}`,
      ],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
      (error, out, err) =>
        resolve({ code: error === null ? 0 : Number(error.code ?? 1), out: out + err }),
    );
  });
}

const did = async () =>
  (await readFile(path.join(work, "did"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const removed = async () =>
  (await did()).flatMap((line) => /^docker image rm (.*)$/u.exec(line)?.[1] ?? []);
const FILE = ".main.docker-work";
/** An earlier start of the server had this work under way, and was without these images when it began. */
const cutOff = (...missing: string[]) =>
  writeFile(path.join(work, FILE), [`the-start-before ${BOOT - 600}`, ...missing, ""].join("\n"));
/** Docker's images, as they came at that second, or a minute before the power failed. */
const has = (...images: (string | [string, number])[]) =>
  writeFile(
    path.join(work, "images"),
    images
      .map((image) => (typeof image === "string" ? [image, -120] : image) as [string, number])
      .map(([image, made]) => `${image} ${at(made)}\n`)
      .join(""),
  );
/** Every image that the installation is made of. */
async function pinned(): Promise<string[]> {
  const compose = await Promise.all(
    ["compose.yaml", "compose.backup.yaml", "compose.proxy.yaml", "compose.tunnel.yaml"].map(
      (file) => readFile(path.join(checkout, "deploy", file), "utf8"),
    ),
  );
  const installer = await readFile(path.join(checkout, "deploy", "ekklesia-install"), "utf8");
  const images = Array.from(
    compose.join("\n").matchAll(/^\s*image: ([^$\s]\S*@sha256:[0-9a-f]{64})$/gmu),
    ([, image]) => image as string,
  );
  return [...new Set([...images, BUILDKIT.exec(installer)?.[1] as string])].sort();
}
/** What containerd has under Docker: each content with what it names, the layers, and who holds which. */
async function containerd({
  content = {},
  layers = {},
  holds,
  afterwards,
}: {
  content?: Record<string, { from?: string; labels?: Record<string, string>; names?: string[] }>;
  /** Each layer, and the one it stands on. */
  layers?: Record<string, string>;
  /** Each hold: when it began, whether it ends by itself, and the layers it holds. */
  holds: Record<string, { made?: number; ends?: boolean; layers?: string[] }>;
  /** One that begins once the installer has looked at everything. */
  afterwards?: { layers: string[] };
}): Promise<void> {
  const folder = path.join(work, "containerd");
  await Promise.all(
    ["blobs", "holds", "layers"].map((name) => mkdir(path.join(folder, name), { recursive: true })),
  );
  const line = (name: string, { made = -60, ends = true }) =>
    `${name} ${at(made)} ${ends ? `containerd.io/gc.expire=${at(made + 28_800)},moby/prune.images=true` : "-"}\n`;
  await writeFile(
    path.join(folder, "leases"),
    Object.entries(holds)
      .map(([name, hold]) => line(name, hold))
      .join(""),
  );
  if (afterwards !== undefined)
    await writeFile(path.join(folder, "afterwards"), line("afterwards", { made: 60 }));
  for (const [name, { layers: held = [] }] of Object.entries({
    ...holds,
    ...(afterwards && { afterwards }),
  }))
    await writeFile(path.join(folder, "holds", name), held.map((layer) => `${layer}\n`).join(""));
  for (const [name, on] of Object.entries(layers))
    await writeFile(path.join(folder, "layers", name), on === "" ? "" : `${on}\n`);
  for (const [name, { from, labels, names = [] }] of Object.entries(content)) {
    const about = [
      ...(from === undefined ? [] : [`containerd.io/distribution.source.docker.io=${from}`]),
      ...names.map((of, at) => `containerd.io/gc.ref.content.${at}=${of}`),
    ];
    await appendFile(
      path.join(folder, "content"),
      `${name}\t${labels ? "1.229kB" : "12.5MB"}\t39 seconds\t${about.join(",") || "-"}\n`,
    );
    if (labels)
      await writeFile(
        path.join(folder, "blobs", name),
        JSON.stringify({ config: { Labels: labels } }),
      );
  }
}
/** The layers that containerd still has. */
const layersLeft = async () => (await readdir(path.join(work, "containerd", "layers"))).sort();
const digest = (of: string) => `sha256:${createHash("sha256").update(of).digest("hex")}`;
/** What is said there, or nothing once that file is gone. */
const said = () => readFile(path.join(work, FILE), "utf8").catch(() => undefined);
/** The images that are said to be missing there. */
const missing = async () => ((await said()) ?? "").split("\n").slice(1).filter(Boolean).sort();
const OWN = "ekklesia-main:release-1";
const BEGIN = 'docker_work_begins "$(docker_work_file)"';

describe("Docker's work when the power failed", () => {
  it("is known by the start of the server it began in, until it is done", async () => {
    expect((await run(`${BEGIN}; ${BEGIN}`)).code).toBe(0);
    expect(await said()).toMatch(/^this-start \d+\n/u);
    expect(await removed()).toEqual([]);
    await run('docker_work_done "$(docker_work_file)"');
    expect(await said()).toBeUndefined();
    // Everything is on the disk before it counts as done.
    expect((await did()).at(-1)).toBe("sync ");
    // The server started again since, with nothing under way.
    await writeFile(path.join(work, "boot"), "another-start\n");
    await run(BEGIN);
    expect(await removed()).toEqual([]);
  });

  it("names the images it may make, and none that were there when it began", async () => {
    const [another, ...ours] = await pinned();
    expect(ours.length).toBeGreaterThan(5);
    // Nobody knows who had that one downloaded: another project may have, for a container of later.
    await has(another as string);
    await run(`${BEGIN} ekklesia-setup:1`);
    expect(await missing()).toEqual([...ours, OWN, "ekklesia-setup:1"].sort());
    // It was killed, in the same start of the server, once it had one more. What comes next adds its own.
    await has(another as string, ours[0] as string);
    await run(`${BEGIN} ekklesia-main:release-1-upgrade`);
    expect(new Set(await missing())).toEqual(
      new Set([...ours, OWN, "ekklesia-setup:1", "ekklesia-main:release-1-upgrade"]),
    );
  });

  it("names none while Docker can't say what it has", async () => {
    await run(`docker() { return 1; }; ${BEGIN}`);
    expect(await said()).toMatch(/^this-start \d+\n$/u);
  });

  it("is made again: every image it was without", async () => {
    const [another, half, ...others] = await pinned();
    await cutOff(half as string, OWN, "ekklesia-setup:1");
    await has(another as string, half as string, "postgres:18", "somebody/website:latest");
    const { code, out } = await run(`${BEGIN} ekklesia-setup:1`);
    expect(code, out).toBe(0);
    expect(out).toMatch(/^This server went off while Docker was at work.*\n$/u);
    expect((await removed()).sort()).toEqual([half, OWN, "ekklesia-setup:1"].sort());
    // Never by force: what a container uses was on the disk before the container was made.
    expect((await did()).join("\n")).not.toContain("image rm -");
    // Nothing that is everybody's: Docker's own builder's cache, and all images without a container.
    expect((await did()).join("\n")).not.toContain("prune");
    // This work begins with what is there now.
    expect(await said()).toMatch(/^this-start \d+\n/u);
    expect(await missing()).toEqual([...others, OWN, "ekklesia-setup:1"].sort());
  });

  it("leaves an image that came since the server's start", async () => {
    const [half, since] = (await pinned()) as [string, string];
    await cutOff(half, since);
    // Somebody else had the very same one downloaded: whole, and for a container that is still to come.
    await has([half, -60], [since, 60]);
    await run(BEGIN);
    expect(await removed()).toEqual([half]);
  });

  describe("and a download was cut off", () => {
    const by = (image: string) => image.replace(/:[^:@]*@/u, "@");
    const of = (image: string) => image.split("@")[1] as string;
    const LETS_GO = "ctr leases delete --sync cut";
    const ALONE = "Something else uses Docker on this server too";
    /** One of ours was being downloaded and one built when the power failed; Docker has another of ours. */
    async function ours(more: Partial<Parameters<typeof containerd>[0]> = {}) {
      const [half, whole] = (await pinned()) as [string, string];
      await cutOff(half, OWN);
      await has(by(whole), OWN);
      await writeFile(path.join(work, "labelled"), `${OWN}\n`);
      await writeFile(
        path.join(work, "containers"),
        `api ${INSTALLATION} release ${OWN}\nsetup - setup ekklesia-setup:1\n`,
      );
      await containerd({
        layers: { low: "", middle: "low", high: "middle", before: "", running: "" },
        ...more,
        holds: {
          before: { layers: ["before"], made: -660 },
          cut: { layers: ["high"] },
          // A container's, which doesn't end.
          api: { ends: false, layers: ["running"] },
          ...more.holds,
        },
        content: {
          [of(whole)]: { from: "library/whole", names: [digest("whole 1"), digest("not fetched")] },
          [digest("whole 1")]: { from: "library/whole", names: [digest("shared")] },
          [digest("shared")]: { from: "library/whole,library/half" },
          [of(half)]: { from: "library/half", names: [digest("half 1")] },
          [digest("half 1")]: { from: "library/half", names: [digest("shared")] },
          // What was built names nothing it came from, only whose it is.
          [digest("list")]: { names: [digest("built")] },
          [digest("built")]: { names: [digest("described"), digest("own layer")] },
          [digest("described")]: { labels: { "org.ekklesia.install.id": INSTALLATION } },
          [digest("own layer")]: {},
          [digest("page")]: { names: [digest("page described"), digest("own layer")] },
          [digest("page described")]: { labels: { "org.ekklesia.build": "setup" } },
          ...more.content,
        },
      });
      return { half, whole };
    }
    const add = (file: string, line: string) => appendFile(path.join(work, file), `${line}\n`);
    const asked = async () => (await did()).filter((line) => line.startsWith("ctr "));

    it("has Docker let go of it, where everything in Docker is ours", async () => {
      await ours();
      const { code, out } = await run(BEGIN);
      expect(code, out).toBe(0);
      expect(out).not.toContain(ALONE);
      expect(await asked()).toEqual([LETS_GO]);
      expect(await layersLeft()).toEqual(["before", "running"]);
    });

    it("leaves the same layer to somebody who takes it between the look and that", async () => {
      // Another program begins to download the very same image, and has its first layers already.
      await ours({ afterwards: { layers: ["middle"] } });
      const { code, out } = await run(BEGIN);
      expect(code, out).toBe(0);
      expect(await asked()).toEqual([LETS_GO]);
      // What it stands on too. No layer is taken away from here: containerd alone knows who has it.
      expect(await layersLeft()).toEqual(["before", "low", "middle", "running"]);
    });

    it("leaves it where somebody is downloading the same by now", async () => {
      await ours({ holds: { theirs: { layers: ["middle"], made: 5 } } });
      const { code, out } = await run(BEGIN);
      expect(code, out).toBe(0);
      expect(out).toContain(ALONE);
      expect(await asked()).toEqual([]);
    });

    it.each<[string, (images: { half: string; whole: string }) => Promise<void>]>([
      ["a container", () => add("containers", "web - - nginx:1")],
      [
        "another installation's container",
        () => add("containers", `api2 ${"f".repeat(32)} release x`),
      ],
      ["an image", () => add("images", `node:22-alpine ${at(-9000)}`)],
      [
        "one of ours by a name of their own",
        ({ whole }) => add("images", `mine/${whole.split(/[:@]/u)[0]}:1 ${at(-9000)}`),
      ],
    ])("leaves it where Docker has something of somebody else's: %s", async (_what, more) => {
      await more(await ours());
      const { code, out } = await run(BEGIN);
      expect(code, out).toBe(0);
      expect(out).toContain(ALONE);
      expect(await asked()).toEqual([]);
    });

    it.each<[string, NonNullable<Parameters<typeof containerd>[0]["content"]>]>([
      // Cut off in the very same seconds, so Docker has neither an image nor a container of it.
      ["another image's download", { [digest("theirs")]: { from: "library/node" } }],
      [
        "another one of the same name",
        { [digest("theirs")]: { from: "library/half", names: [digest("shared")] } },
      ],
      [
        "a build that shares a layer with ours",
        {
          [digest("theirs")]: { names: [digest("theirs described"), digest("own layer")] },
          [digest("theirs described")]: { labels: { "org.ekklesia.install.id": "f".repeat(32) } },
        },
      ],
      ["one that nobody can say anything of", { [digest("unknown")]: {} }],
    ])("leaves it where it can't be told from somebody else's: %s", async (_what, content) => {
      await ours({ content });
      const { code, out } = await run(BEGIN);
      expect(code, out).toBe(0);
      expect(out).toContain(ALONE);
      expect(await asked()).toEqual([]);
    });

    it.each([
      "ps",
      "container",
      "image",
    ])("leaves it while Docker can't say what it has (%s)", async (what) => {
      await ours();
      const { code, out } = await run(
        `eval "real_$(declare -f docker)"; docker() { [[ "$1" != ${what} || "$*" == *LastTagTime* ]] || return 1; real_docker "$@"; }; ${BEGIN}`,
      );
      expect(code, out).toBe(0);
      expect(await asked()).toEqual([]);
    });

    it("knows the images of the releases before, which Docker keeps", async () => {
      const { whole } = await ours();
      const old = `caddy:2.0-alpine@${digest("old")}`;
      const older = `postgres:17@${digest("older")}`;
      // One that a container had when work began, and one that this installer had downloaded.
      await writeFile(path.join(work, FILE), `this-start ${BOOT + 60}\n${older}\n`);
      await add("containers", `routing ${INSTALLATION} - ${old}`);
      await run(BEGIN);
      const record = path.join(work, ".main.docker-images");
      expect((await readFile(record, "utf8")).split("\n")).toEqual(
        expect.arrayContaining([old, older]),
      );
      expect(await readFile(record, "utf8")).not.toContain(OWN);
      await has(by(whole), OWN, by(old), by(older));
      await writeFile(path.join(work, "containers"), "");
      const [half] = (await pinned()) as [string];
      await cutOff(half);
      const { code, out } = await run(BEGIN);
      expect(code, out).toBe(0);
      expect(out).not.toContain(ALONE);
      expect(await asked()).toEqual([LETS_GO]);
    });
  });

  it("is still known after another run had the lock, which the server starts by itself", async () => {
    await cutOff(OWN);
    const { code, out } = await run(
      `( take_lock; note_lock_holder "$MODULES_RUN" )\ntake_lock\n${BEGIN}`,
    );
    expect(code, out).toBe(0);
    expect(out).toContain("This server went off while Docker was at work");
    expect(await removed()).toEqual([OWN]);
  });

  it("keeps the installation's own image once that is recorded as done", async () => {
    const [half] = await pinned();
    await cutOff(half as string, OWN);
    await writeFile(path.join(work, "state", "main", "steps", "image"), "inputs=abc\n");
    await run(BEGIN);
    expect(await removed()).toEqual([half]);
  });

  it.each([
    ["its own", "ours", BOOT - 9000, true],
    ["a cache it was only beginning with", "orphaned-cache", BOOT - 500, true],
    ["a cache from before", "orphaned-cache", BOOT - 700, false],
    ["another's", "foreign", BOOT - 500, false],
    ["another installation's", "another-root", BOOT - 500, false],
  ])("starts with a new builder, but leaves what it didn't make: %s", async (_what, state, made, goes) => {
    await cutOff();
    const created = new Date(made * 1000).toISOString();
    const { code, out } = await run(
      [
        `builder_state() { echo ${state}; }`,
        `docker() { printf 'docker %s\\n' "$*" >>"$WORK/did"; [[ "$1 \${2-}" != "volume inspect" ]] || echo ${created}; }`,
        BEGIN,
        // Another run may build again.
        "builder_name=ekklesia-install; try_builder_lock && echo free",
      ].join("\n"),
    );
    expect(code, out).toBe(0);
    expect(out).toContain("free\n");
    const volume = "docker volume rm buildx_buildkit_ekklesia-install0_state";
    const container = "docker rm --force buildx_buildkit_ekklesia-install0";
    expect((await did()).includes(volume)).toBe(goes);
    expect((await did()).includes(container)).toBe(state === "ours");
  });

  it("leaves a builder alone that another installation is building with", async () => {
    await cutOff();
    await run(
      `builder_state() { echo ours; }; exec 8>>"$WORK/etc/.builder.ekklesia-install.lock"; flock 8; ${BEGIN}`,
    );
    expect((await did()).join("\n")).not.toContain("buildx_buildkit");
  });

  it("goes on where Docker keeps its images another way, or answers nothing", async () => {
    await cutOff();
    await rm(path.join(work, "bin", "ctr"));
    expect((await run(`type() { return 1; }; docker() { return 1; }; ${BEGIN}`)).code).toBe(0);
  });
});

describe("a run that Docker was at work for", () => {
  const install = (end: string) =>
    run(
      [
        "require_root() { :; }; resolve_install_answers() { :; }; installation_id() { :; }; set_installation_id() { :; }",
        'for name in restored fenced upgrading rotating; do eval "refuse_${name}_instance() { :; }"; done',
        `install_finish() { :; }; install_run() { ${end}; }`,
        "command_install",
      ].join("\n"),
    );

  it.each([
    ["refused to go on", "die 'the plan was not applied.'"],
    ["met with an error", "set -e; false"],
  ])("leaves nothing said when it %s", async (_what, end) => {
    expect((await install(end)).code).toBe(1);
    expect(await said()).toBeUndefined();
    // Everything is on the disk first, as when it is done.
    expect((await did()).at(-1)).toBe("sync ");
    // So nothing is made again after a restart of the server that was not a power cut.
    await writeFile(path.join(work, "boot"), "another-start\n");
    await run(BEGIN);
    expect(await removed()).toEqual([]);
  });

  it.each(["KILL", "TERM"])("leaves it said when it is ended (%s)", async (signal) => {
    await install(`kill -${signal} $$; sleep 1`);
    expect(await said()).toMatch(/^this-start \d+\n/u);
  });

  it.each([
    ["with nothing there yet", ""],
    ["with everything of its own", "id"],
  ])("is over once the instance is discarded, %s", async (_what, id) => {
    await writeFile(path.join(work, FILE), `this-start ${BOOT + 60}\n`);
    const { code, out } = await run(
      [
        `state_root="$WORK/state"; etc_directory="$WORK/etc/main"; confirm_name=main; project=test`,
        `require_root() { :; }; installation_id() { echo "${id}"; }; set_installation_id() { install_id="$1"; }`,
        "for name in add_ingress_overlay add_backup_overlay refuse_foreign_directories refuse_foreign_resources managed_discard_check discard_backup_unit refuse_discard_with_backups volume_exists database_was_created write_cleanup_record recorded_network close_remote discard_remove_resources list_project_resources remove_maintenance_units remove_module_units remove_backup_service routing_endpoint_directory upgrade_image_tag previous_image_tag; do",
        '  eval "${name}() { :; }"',
        "done",
        "volume_exists() { return 1; }; database_was_created() { return 1; }; owned_directory() { return 0; }",
        id === "" ? 'rmdir "$state_directory/steps" "$state_directory"' : "",
        "command_discard",
      ].join("\n"),
    );
    expect(code, out).toBe(0);
    expect(await said()).toBeUndefined();
  });
});

describe("what a container is made from", () => {
  it("is on the disk first, while there may be something to download", async () => {
    await run(
      'compose() { docker compose "$@"; }; docker_at_work=1; images_on_disk compose --no-deps --force-recreate api audit',
    );
    expect(await did()).toEqual([
      "docker compose pull --quiet --policy missing --include-deps api audit",
      "sync ",
    ]);
  });

  it("holds up no start once the installation is there", async () => {
    await run('compose() { docker compose "$@"; }; images_on_disk compose api');
    expect(await did()).toEqual([]);
  });

  it("leaves it to the start to say what could not be downloaded", async () => {
    const { code } = await run(
      "compose() { return 18; }; docker_at_work=1; images_on_disk compose api",
    );
    expect(code).toBe(0);
    expect(await did()).toEqual([]);
  });
});

it("records a step once the disk has what it did", async () => {
  const { code, out } = await run(
    [
      'inputs_thing() { echo 1; }; verify_thing() { echo verified >>"$WORK/did"; }; act_thing() { echo done >>"$WORK/did"; }',
      'mark_step() { echo recorded >>"$WORK/did"; }; write_record() { :; }; upgrading=0 step_number=0 fault_at=""',
      'run_step thing "a step"',
    ].join("\n"),
  );
  expect(code, out).toBe(0);
  expect(await did()).toEqual(["done", "verified", "sync ", "recorded"]);
});
