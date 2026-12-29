import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * ANNOUNCE=yes, this server answering for the installation's `.local` names on its own network (ADR 0135
 * §6), with Docker stubbed: the answer and what it needs; names another device has; the `announce`
 * service, the one container that uses the host's network, and what it may not have beside that; and what
 * an install run and status say of the names. The program itself is tested by announce-names.test.ts, and
 * the whole path, asked from another machine, by scripts/test-installer.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK. */
async function withInstaller(script: string): Promise<{ code: number; output: string }> {
  const work = await mkdtemp(path.join(tmpdir(), "ekklesia-announce-"));
  scratch.push(work);
  const functions = path.join(work, "installer.sh");
  const lines = (await readFile(installerFile, "utf8")).split("\n");
  while (lines.at(-1) === "") lines.pop();
  expect(lines.at(-1)).toBe('main "$@"');
  await writeFile(functions, `${lines.slice(0, -1).join("\n")}\n`);
  try {
    const { stdout, stderr } = await execFileAsync(
      "bash",
      ["-c", `source ${JSON.stringify(functions)}\nWORK=${JSON.stringify(work)}\n${script}`],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: failure.code ?? 1,
      output: (failure.stdout ?? "") + (failure.stderr ?? ""),
    };
  }
}

const hex = (value: number) => value.toString(16).padStart(2, "0").toUpperCase();

const RECORDED = [
  "proxy=caddy",
  "origins=same",
  "private=yes",
  "hostnames=church-files.local church.local",
  "ingress-subnet=10.249.221.0/24",
  "certificates=private-ca",
  "listen-address=192.168.1.10",
  "public-subnet=10.249.222.0/24",
].join("\\n");

/** `found` is who answers on the network; `recorded` an installation that is there already. */
const base = ({ found = "", recorded = "" } = {}) =>
  `
exec {operator_input}</dev/null
checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"
instance=main; project=ekklesia-main; install_id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b; source_revision=rev
etc_directory="$WORK/etc"; state_directory="$WORK/state"; mkdir -p "$etc_directory" "$state_directory"
chown() { :; }
docker_security() { printf 'rootless=no userns=no\\n'; }
host_ipv4_addresses() { printf 'eth0 192.168.1.10/24 192.168.1.255\\n'; }
docker_ipv4_networks() { printf '172.17.0.0/16 172.17.0.1\\n'; }
ss() { :; }
docker() {
  printf 'docker %s\\n' "$*" >>"$WORK/docker"
  [[ "$1" == run ]] || return 1
  printf '%b' ${JSON.stringify(found)}
}
${recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : ""}
answers[PROXY]=caddy; answers[ORIGINS]=same; answers[PRIVATE]=yes; answers[CERTIFICATES]=private-ca
answers[LISTEN_ADDRESS]=192.168.1.10; answers[HOSTNAME]=church.local; answers[STORAGE_HOSTNAME]=church-files.local
`;
const RESOLVE = 'resolve_managed_answers && printf "ANNOUNCE=%s\\n" "${answers[ANNOUNCE]}"';

describe("ANNOUNCE", () => {
  it("is no unless it is asked for, and then nothing is asked of the network", async () => {
    const { output } = await withInstaller(`${base()}\n${RESOLVE}\ncat "$WORK/docker"`);
    expect(output).toContain("ANNOUNCE=no");
    expect(output).not.toContain("docker run");
  });

  it("asks the network first whether the names are free, with nothing but the network", async () => {
    const { output } = await withInstaller(
      `${base()}\nanswers[ANNOUNCE]=yes\n${RESOLVE}\ncat "$WORK/docker"`,
    );
    expect(output).toContain("ANNOUNCE=yes");
    const run = output.split("\n").find((line) => line.startsWith("docker run")) ?? "";
    for (const part of [
      "--network host --read-only --cap-drop ALL --security-opt no-new-privileges:true",
      "--user 65534:65534",
      "ask 192.168.1.10 church-files.local church.local",
    ]) {
      expect(run).toContain(part);
    }
  });

  it("refuses a name another device answers for, before anything is made", async () => {
    const { code, output } = await withInstaller(
      `${base({ found: "church.local 192.168.1.44\\n" })}\nanswers[ANNOUNCE]=yes\n${RESOLVE}`,
    );
    expect(code).not.toBe(0);
    expect(output).toContain("already answers for a name: church.local at 192.168.1.44.");
    expect(output).toContain("Nothing was changed.");
  });

  it("leaves a takeover's names to the server it is from, until that one has stopped", async () => {
    const taking = (claim: string, then: string) =>
      withInstaller(
        `${base({ found: "church.local 192.168.1.44\\n" })}
printf 'mode=takeover\\nclaim=%s\\nresult=verified\\n' '${claim}' >"$state_directory/restore"
answers[ANNOUNCE]=yes\n${then}`,
      );
    const runs = "2 running old-server 2026-12-26T00:00:00Z -";
    const before = await taking(runs, RESOLVE);
    expect(before.code, before.output).toBe(0);
    expect(before.output).toContain("ANNOUNCE=yes");
    // Not for one that had stopped when the restore began: whoever answers now is another device.
    const off = await taking(runs.replace("running", "off"), RESOLVE);
    expect(off.code).not.toBe(0);
    expect(off.output).toContain("Choose another. Nothing was changed.");
    // Nor for a device that still answers once that server has stopped.
    const after = await taking(
      runs,
      `${RESOLVE}\nrefuse_taken_names "Turn it off." "The instance is still isolated."`,
    );
    expect(after.code).not.toBe(0);
    expect(after.output).toContain(
      "already answers for a name: church.local at 192.168.1.44. Turn it off. The instance is still isolated.",
    );
  });

  it("is for names of one word and .local, with the site CA, and no other way to be reached", async () => {
    const refused = async (change: string) => {
      const { code, output } = await withInstaller(
        `${base()}\nanswers[ANNOUNCE]=yes; ${change}\n${RESOLVE}`,
      );
      expect(code, change).not.toBe(0);
      expect(output, change).not.toContain("ANNOUNCE=yes\n");
      return output;
    };
    for (const name of ["church.example.org", "files.church.local", "church.lan"]) {
      expect(await refused(`answers[STORAGE_HOSTNAME]=${name}`)).toContain(
        `one word and .local, such as church.local and church-files.local: ${name} is not`,
      );
    }
    expect(await refused("answers[CERTIFICATES]=http-01; answers[PRIVATE]=no")).toContain(
      "needs CERTIFICATES=private-ca",
    );
    expect(await refused("answers[ADDRESS_ONLY]=yes; answers[STORAGE_PORT]=8443")).toContain(
      "refused with ADDRESS_ONLY=yes",
    );
    expect(await refused("answers[ANNOUNCE]=maybe")).toContain("ANNOUNCE must be yes or no");
  });

  it("is kept by every later run, which asks nothing, and is never changed by one", async () => {
    const kept = await withInstaller(
      `${base({ recorded: `${RECORDED}\\nannounce=yes` })}\n${RESOLVE}\nwrite_network 10.249.221.0/24 "" "" 10.249.222.0/24; cat "$etc_directory/network"; cat "$WORK/docker"`,
    );
    expect(kept.output).toContain("ANNOUNCE=yes");
    expect(kept.output).toContain("\nannounce=yes\n");
    expect(kept.output).not.toContain("docker run");
    const before = await withInstaller(
      `${base({ recorded: RECORDED })}\n${RESOLVE}\nwrite_network 10.249.221.0/24 "" "" 10.249.222.0/24; cat "$etc_directory/network"`,
    );
    expect(before.output).toContain("ANNOUNCE=no");
    expect(before.output).not.toContain("announce=");
    for (const [recorded, given] of [
      [RECORDED, "yes"],
      [`${RECORDED}\\nannounce=yes`, "no"],
    ] as const) {
      const { code, output } = await withInstaller(
        `${base({ recorded })}\nanswers[ANNOUNCE]=${given}\n${RESOLVE}`,
      );
      expect(code).not.toBe(0);
      expect(output).toContain("ANNOUNCE differs from what instance main was installed with");
    }
  });
});

describe("the service", () => {
  const overlay = async (announce: "no" | "yes") => {
    const { output } = await withInstaller(
      `${base({ recorded: RECORDED })}\nanswers[ANNOUNCE]=${announce}\nmanaged_content`,
    );
    return parse(output);
  };

  it("has the host's network and nothing else", async () => {
    const { announce, ...others } = (await overlay("yes")).services;
    expect(announce).toMatchObject({
      cap_drop: ["ALL"],
      image: "${EKKLESIA_IMAGE}",
      network_mode: "host",
      read_only: true,
      security_opt: ["no-new-privileges:true"],
      user: "65534:65534",
    });
    for (const none of ["cap_add", "devices", "env_file", "environment", "ports", "privileged"]) {
      expect(announce).not.toHaveProperty(none);
    }
    expect(announce.entrypoint).toEqual([
      "node",
      "/run/ekklesia-announce/announce-names.mjs",
      "serve",
      "192.168.1.10",
      "/run/ekklesia-announce/published",
      "church-files.local",
      "church.local",
    ]);
    // The group's address and port, as Linux lists a socket: 224.0.0.251 backwards, and 5353.
    expect(announce.healthcheck.test).toEqual([
      ...["CMD", "grep", "-q"],
      `${[224, 0, 0, 251].reverse().map(hex).join("")}:${hex(5353)}`,
      "/proc/net/udp",
    ]);
    // The managed proxy's directory, which has its two public configurations and publish's marker.
    expect(announce.volumes).toHaveLength(1);
    expect(announce.volumes[0]).toMatchObject({ read_only: true, type: "bind" });
    expect(announce.volumes[0].source).toMatch(/\/managed-proxy$/u);
    for (const [name, service] of Object.entries(others)) {
      expect(service, name).not.toHaveProperty("network_mode");
    }
    expect(Object.keys(others)).toEqual(Object.keys((await overlay("no")).services));
  });

  it("is the one container that may use the host's network, and only as it was made", async () => {
    const AS_MADE = '65534:65534 true false ["ALL"] null false ';
    const problems = async (service: string, made: string, announce = "yes") =>
      (
        await withInstaller(`${base({ recorded: RECORDED })}
answers[ANNOUNCE]=${announce}
docker() {
  case "$*" in
  "ps "*) [[ "$*" != *"${"${"}COMPOSE_PROJECT_LABEL}"* ]] || echo 0123456789abcdef ;;
  *CapDrop*) printf '%s\\n' ${JSON.stringify(made)} ;;
  inspect*) printf '/ekklesia-main-%s-1|host|{}|{}|%s||\\n' ${service} ${service} ;;
  esac
}
publication_problems`)
      ).output.trim();
    expect(await problems("announce", AS_MADE)).toBe("");
    const found = "uses the host's network";
    expect(await problems("api", AS_MADE)).toContain(found);
    expect(await problems("announce", AS_MADE, "no")).toContain(found);
    for (const changed of [
      AS_MADE.replace("65534:65534", ""),
      AS_MADE.replace("true false", "false false"),
      AS_MADE.replace("true false", "true true"),
      AS_MADE.replace('["ALL"] null', 'null ["NET_ADMIN"]'),
      AS_MADE.replace("null false ", "null true "),
    ]) {
      expect(await problems("announce", changed), changed).toContain(found);
    }
  });
});

describe("the site CA's name, which each device shows", () => {
  it("is the installation's own, though its files' name sorts before it", async () => {
    const { output } = await withInstaller(
      `${base({ recorded: RECORDED })}\nsite_ca_common_name; echo; unset "answers[HOSTNAME]"; site_ca_common_name`,
    );
    expect(output.trim().split("\n")).toEqual([
      "Site CA for church.local",
      "Site CA for church-files.local",
    ]);
  });
});

describe("what is said of the names", () => {
  const status = async (found: string, published = "yes") =>
    (
      await withInstaller(`${base({ found, recorded: `${RECORDED}\\nannounce=yes` })}
image_tag=ekklesia:test
managed_published() { [[ ${published} == yes ]]; }
announce_status`)
    ).output.trim();

  it("is whether each is found, and leads here alone", async () => {
    const here = "church.local 192.168.1.10\\nchurch-files.local 192.168.1.10\\n";
    expect(await status(here)).toBe(
      "Names on your network: church-files.local, church.local, found, and leading here",
    );
    expect(await status("church.local 192.168.1.10\\n")).toBe(
      "Names on your network: NOT all found: church-files.local is not found",
    );
    expect(await status(`${here}church.local 192.168.1.44\\n`)).toBe(
      "Names on your network: NOT all found: another device answers for church.local at 192.168.1.44",
    );
    expect(await status("", "no")).toContain("answered for from publish on");
  });

  it("needs no answers file, only what the installation recorded", async () => {
    const { output } = await withInstaller(`${base({
      found: "church.local 192.168.1.10\\nchurch-files.local 192.168.1.10\\n",
      recorded: `${RECORDED}\\nannounce=yes`,
    })}
image_tag=ekklesia:test
answers=()
managed_published() { return 0; }
announce_status`);
    expect(output.trim()).toBe(
      "Names on your network: church-files.local, church.local, found, and leading here",
    );
  });
});
