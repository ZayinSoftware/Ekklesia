import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:tls";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The internal certificates' lifecycle (ADR 0112 §8, slice S3b-1), with real certificates and a real
 * CA: deploy/scripts/server-certificate.sh, which classifies, issues and atomically replaces a server
 * certificate, and the installer's renewal and CA rotation, sourced with Docker stubbed. A stubbed
 * service "serves" the pair on disk, and is verified as its clients verify it: by chain against the
 * trust it is given, by name, and in time. scripts/test-installer.sh proves the same against the real
 * services, restarts and connections (CI `installer`).
 *
 * The maintainer's D7 asks for interrupted renewal, failed renewal, expired certificates and
 * overlapping trust during rotation: each has its own describe block below.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const issuer = path.join(repositoryRoot, "deploy", "scripts", "server-certificate.sh");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

interface Run {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

function bash(script: string, env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    execFile(
      "bash",
      ["-c", script],
      {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const failure = error as (Error & { code?: number; signal?: string }) | null;
        resolve({
          code: failure === null ? 0 : typeof failure.code === "number" ? failure.code : null,
          signal: failure?.signal ?? null,
          stdout,
          stderr,
        });
      },
    );
  });
}

async function ok(script: string, env: Record<string, string> = {}): Promise<string> {
  const run = await bash(script, env);
  expect(run, run.stderr).toMatchObject({ code: 0 });
  return run.stdout;
}

const q = (value: string) => JSON.stringify(value);

async function directory(prefix: string): Promise<string> {
  const work = await mkdtemp(path.join(tmpdir(), `ekklesia-certificates-${prefix}-`));
  scratch.push(work);
  return work;
}

/** openssl's `ca` date, `days` from now (negative is in the past). */
function stamp(days: number): string {
  return `${new Date(Date.now() + days * 86_400_000)
    .toISOString()
    .slice(0, 19)
    .replace(/[-:T]/gu, "")}Z`;
}

/**
 * Plants a certificate with chosen dates, which `openssl x509 -days` cannot: a CA (signer `-`,
 * self-signed) or a leaf signed by the given CA certificate and key. The key is made when missing.
 */
const PLANT = `
plant() { # plant <signer crt|-> <signer key|-> <key> <crt> <start> <end> <authority|leaf> <cn> <host>...
  local signer=$1 signer_key=$2 key=$3 crt=$4 start=$5 end=$6 kind=$7 cn=$8 work sans="" host
  shift 8
  work=$(mktemp -d)
  mkdir -p "$work/new"; : >"$work/index"; echo 1000 >"$work/serial"
  for host in "$@"; do sans="\${sans:+$sans,}DNS:$host"; done
  {
    printf '[ ca ]\\ndefault_ca = local\\n[ local ]\\ndatabase = %s/index\\nnew_certs_dir = %s/new\\n' "$work" "$work"
    printf 'serial = %s/serial\\ndefault_md = sha256\\npolicy = any\\nunique_subject = no\\nemail_in_dn = no\\n' "$work"
    printf '[ any ]\\ncommonName = supplied\\n'
    printf '[ authority ]\\nbasicConstraints=critical,CA:TRUE,pathlen:0\\nkeyUsage=critical,keyCertSign,cRLSign\\nsubjectKeyIdentifier=hash\\n'
    printf '[ leaf ]\\nbasicConstraints=critical,CA:FALSE\\nkeyUsage=critical,digitalSignature\\nextendedKeyUsage=serverAuth\\n'
    printf 'subjectKeyIdentifier=hash\\nauthorityKeyIdentifier=keyid\\n'
    [ -z "$sans" ] || printf 'subjectAltName=%s\\n' "$sans"
  } >"$work/conf"
  [ -e "$key" ] || openssl ecparam -name prime256v1 -genkey -noout -out "$key"
  openssl req -new -key "$key" -subj "/CN=$cn" -out "$work/req" 2>/dev/null
  if [ "$signer" = - ]; then
    openssl ca -batch -config "$work/conf" -selfsign -keyfile "$key" -startdate "$start" -enddate "$end" \\
      -extensions "$kind" -in "$work/req" -out "$crt" -notext 2>/dev/null
  else
    openssl ca -batch -config "$work/conf" -cert "$signer" -keyfile "$signer_key" -startdate "$start" \\
      -enddate "$end" -extensions "$kind" -in "$work/req" -out "$crt" -notext 2>/dev/null
  fi
  chmod 600 "$key"
  rm -rf "$work"
}
fingerprint() { openssl x509 -noout -fingerprint -sha256 -in "$1" | sed 's/^[^=]*=//'; }
public_of_certificate() { openssl x509 -noout -pubkey -in "$1"; }
public_of_key() { openssl pkey -pubout -in "$1"; }
# matched <dir> <name>: the key and the certificate are one pair.
matched() { [ "$(public_of_certificate "$1/$2.crt")" = "$(public_of_key "$1/$2.key")" ]; }
issuer=${q(issuer)}
`;

/** A TLS directory with a CA valid from `from` to `to` days from now, and both server certificates,
 * issued through server-certificate.sh as init-tls.sh issues them. */
async function tlsDirectory(from = -30, to = 3650): Promise<string> {
  const work = await directory("tls");
  const tls = path.join(work, "tls");
  await ok(
    `${PLANT}
    set -e
    mkdir -p ${q(tls)}
    plant - - ${q(tls)}/ca.key ${q(tls)}/ca.crt ${stamp(from)} ${stamp(to)} authority "Test installation CA"
    for name in postgres object-storage; do
      sh "$issuer" stage ${q(tls)} ${q(tls)} "$name" "$(id -u)" 825 "$name" "$name" >/dev/null
      sh "$issuer" commit ${q(tls)} "$name"
      sh "$issuer" settle ${q(tls)} "$name"
    done`,
  );
  return tls;
}

/** Replaces a server certificate with one signed by the installation CA, with chosen dates. */
function plantLeaf(tls: string, name: string, from: number, to: number, hosts = [name]): string {
  return `rm -f ${q(tls)}/${name}.key; plant ${q(tls)}/ca.crt ${q(tls)}/ca.key ${q(tls)}/${name}.key ${q(tls)}/${name}.crt ${stamp(from)} ${stamp(to)} leaf ${name} ${hosts.join(" ")}`;
}

async function check(tls: string, name: string, hosts = [name]): Promise<string[]> {
  return (await ok(`sh ${q(issuer)} check ${q(tls)} ${q(tls)} ${name} ${hosts.join(" ")}`))
    .trim()
    .split(" ");
}

describe("server-certificate.sh: the CA", () => {
  it("makes a CA once, keeps an existing key, and never replaces its certificate", async () => {
    const work = await directory("authority");
    const output = await ok(
      `${PLANT}
      sh "$issuer" new-authority ${q(work)} "Test CA"
      sh "$issuer" authority ${q(work)}
      before=$(fingerprint ${q(work)}/ca.crt)
      if sh "$issuer" new-authority ${q(work)} "Test CA" 2>/dev/null; then echo replaced; fi
      [ "$before" = "$(fingerprint ${q(work)}/ca.crt)" ] && echo kept
      mkdir ${q(work)}/next && cp ${q(work)}/ca.key ${q(work)}/next/ca.key
      sh "$issuer" new-authority ${q(work)}/next "Test CA"
      [ "$(public_of_certificate ${q(work)}/next/ca.crt)" = "$(public_of_key ${q(work)}/ca.key)" ] && echo same-key`,
    );
    const [line, ...rest] = output.trim().split("\n");
    expect(line).toMatch(/^valid ok \S+Z \S+Z 1$/u);
    const [, , start, end] = (line as string).split(" ");
    const days = (Date.parse(end as string) - Date.parse(start as string)) / 86_400_000;
    expect(days).toBe(3650);
    expect(rest).toEqual(["kept", "same-key"]);
  });

  it("is generic over CAs: a CA constrained to names, and leaves of the lifetime asked for", async () => {
    const work = await directory("site");
    const output = await ok(
      `${PLANT}
      set -e
      sh "$issuer" new-authority ${q(work)} "Test site CA" church.example www.church.example
      openssl x509 -noout -ext nameConstraints -in ${q(work)}/ca.crt | sed -n 's/^ *//p'
      sh "$issuer" stage ${q(work)} ${q(work)}/leaves site "$(id -u)" 397 "Site" church.example www.church.example >/dev/null
      sh "$issuer" commit ${q(work)}/leaves site
      sh "$issuer" check ${q(work)} ${q(work)}/leaves site church.example www.church.example
      sh "$issuer" stage ${q(work)} ${q(work)}/leaves other "$(id -u)" 397 "Other" other.example >/dev/null
      openssl verify -CAfile ${q(work)}/ca.crt ${q(work)}/leaves/other.crt.next >/dev/null 2>&1 || echo "outside the constraint: refused"`,
    );
    const lines = output.trim().split("\n");
    // Every IP address is excluded: a name form with no subtree is not constrained at all (RFC 5280),
    // so without it the CA could sign for any address (Ekklesia-Security #23).
    expect(lines.slice(0, 7)).toEqual([
      "X509v3 Name Constraints: critical",
      "Permitted:",
      "DNS:church.example",
      "DNS:www.church.example",
      "Excluded:",
      "IP:0.0.0.0/0.0.0.0",
      "IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0",
    ]);
    const [state, , start, end] = (lines[7] as string).split(" ");
    expect(state).toBe("valid");
    expect((Date.parse(end as string) - Date.parse(start as string)) / 86_400_000).toBe(397);
    expect(lines[8]).toBe("outside the constraint: refused");
  });

  it("tells a CA that can sign from one whose key is elsewhere, and from damaged material", async () => {
    const tls = await tlsDirectory();
    const authority = async (setup: string) =>
      (await ok(`${PLANT}\n${setup}\nsh "$issuer" authority ${q(tls)}`))
        .trim()
        .split(" ")
        .slice(0, 2)
        .join(" ");
    expect(await authority(":")).toBe("valid ok");
    expect(await authority(`mv ${q(tls)}/ca.key ${q(tls)}/ca.key.offline`)).toBe(
      "keyless missing-key",
    );
    expect(
      await authority(
        `mv ${q(tls)}/ca.key.offline ${q(tls)}/ca.key.kept; openssl ecparam -name prime256v1 -genkey -noout -out ${q(tls)}/ca.key`,
      ),
    ).toBe("damaged key-mismatch");
    expect(await authority(`printf 'not a key\\n' >${q(tls)}/ca.key`)).toBe(
      "damaged unreadable-key",
    );
    expect(
      await authority(
        `mv ${q(tls)}/ca.key.kept ${q(tls)}/ca.key; cp ${q(tls)}/ca.crt ${q(tls)}/ca.crt.kept; printf 'garbage\\n' >${q(tls)}/ca.crt`,
      ),
    ).toBe("damaged unreadable-certificate");
    expect(await authority(`rm ${q(tls)}/ca.crt`)).toBe("damaged missing-certificate");
  });

  it("never issues a server certificate past the CA's end, and none from a CA that has ended", async () => {
    const long = await tlsDirectory(-10, 3000);
    expect((await ok(`sh ${q(issuer)} days ${q(long)} 825`)).trim()).toBe("825");
    const short = await tlsDirectory(-10, 100);
    const days = Number((await ok(`sh ${q(issuer)} days ${q(short)} 825`)).trim());
    expect(days).toBeGreaterThanOrEqual(98);
    expect(days).toBeLessThanOrEqual(99);
    // The leaves tlsDirectory issued end with the CA, not 825 days on.
    const [state, , , end] = await check(short, "postgres");
    expect(state).toBe("valid");
    const caEnd = (await ok(`sh ${q(issuer)} authority ${q(short)}`)).trim().split(" ")[3];
    expect(Date.parse(end as string)).toBeLessThanOrEqual(Date.parse(caEnd as string));

    const ended = await directory("ended");
    const tls = path.join(ended, "tls");
    const run = await bash(
      `${PLANT}
      mkdir -p ${q(tls)}
      plant - - ${q(tls)}/ca.key ${q(tls)}/ca.crt ${stamp(-400)} ${stamp(-1)} authority "Ended CA"
      sh "$issuer" days ${q(tls)} 825
      sh "$issuer" stage ${q(tls)} ${q(tls)} postgres "$(id -u)" 825 postgres postgres`,
    );
    expect(run.stdout.trim()).toBe("0");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("rotate it (ekklesia-install ca-rotate)");
  });
});

describe("server-certificate.sh: expired certificates and every other reason to renew (#126)", () => {
  it("reads a valid pair as valid, and each reason a pair is due as due, not damaged", async () => {
    const tls = await tlsDirectory();
    expect((await check(tls, "postgres"))[0]).toBe("valid");

    const due = async (setup: string, name = "postgres", hosts = [name]) => {
      await ok(`${PLANT}\nset -e\n${setup}`);
      return (await check(tls, name, hosts)).slice(0, 2).join(" ");
    };
    expect(await due(plantLeaf(tls, "postgres", -400, -1))).toBe("due expired");
    // 90 days long, 20 left: less than a third.
    expect(await due(plantLeaf(tls, "postgres", -70, 20))).toBe("due last-third");
    expect(await due(plantLeaf(tls, "postgres", -10, 80))).toBe("valid ok");
    expect(await due(plantLeaf(tls, "postgres", -10, 3700))).toBe("due beyond-authority");
    expect(await due(plantLeaf(tls, "postgres", -10, 80, ["database"]))).toBe("due names");
    expect(await due(`cp ${q(tls)}/object-storage.key ${q(tls)}/postgres.key`)).toBe(
      "due key-mismatch",
    );
    const other = await tlsDirectory();
    expect(await due(`cp ${q(other)}/postgres.key ${q(other)}/postgres.crt ${q(tls)}/`)).toBe(
      "due untrusted",
    );
  });

  it("reads missing or unreadable material as damaged, which renewal never replaces", async () => {
    const tls = await tlsDirectory();
    const damaged = async (setup: string) => {
      await ok(setup);
      return (await check(tls, "object-storage")).slice(0, 2).join(" ");
    };
    await ok(
      `cp ${q(tls)}/object-storage.key ${q(tls)}/kept.key; cp ${q(tls)}/object-storage.crt ${q(tls)}/kept.crt`,
    );
    expect(await damaged(`printf 'x\\n' >${q(tls)}/object-storage.crt`)).toBe(
      "damaged unreadable-certificate",
    );
    expect(await damaged(`rm ${q(tls)}/object-storage.crt`)).toBe("damaged missing-certificate");
    expect(await damaged(`printf 'x\\n' >${q(tls)}/object-storage.key`)).toBe(
      "damaged unreadable-key",
    );
    expect(await damaged(`rm ${q(tls)}/object-storage.key`)).toBe("damaged missing-key");
  });
});

describe("tls-check.mjs: the installer's check of what a server serves", () => {
  it("verifies an address by the server name it is given, and its chain, and prints the fingerprint", async () => {
    const tls = await tlsDirectory();
    const server = createServer({
      key: await readFile(path.join(tls, "postgres.key")),
      cert: await readFile(path.join(tls, "postgres.crt")),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const script = path.join(repositoryRoot, "deploy", "scripts", "tls-check.mjs");
      const run = await bash(
        `node ${q(script)} ${q(path.join(tls, "ca.crt"))} tls:127.0.0.1:${port}:postgres tls:127.0.0.1:${port}:object-storage; echo "[$?]"
        openssl x509 -noout -fingerprint -sha256 -in ${q(path.join(tls, "postgres.crt"))} | sed 's/^[^=]*=//'`,
      );
      const [served, misnamed, status, fingerprint] = run.stdout.trim().split("\n");
      expect(served).toBe(`ok tls:127.0.0.1:${port}:postgres ${fingerprint}`);
      expect(misnamed).toBe(
        `failed tls:127.0.0.1:${port}:object-storage ERR_TLS_CERT_ALTNAME_INVALID`,
      );
      expect(status).toBe("[1]");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("server-certificate.sh: interrupted renewal", () => {
  /** Stages and commits a new postgres pair with the fault given, then lets the next run resume it.
   * Prints which pair is in place (old or new) and whether its key and certificate match. */
  async function interrupted(
    fault: string,
    rollback = false,
  ): Promise<{ run: Run; after: string }> {
    const tls = await tlsDirectory();
    await ok(`cp ${q(tls)}/postgres.crt ${q(tls)}/old.pem`);
    const run = await bash(
      `sh ${q(issuer)} stage ${q(tls)} ${q(tls)} postgres "$(id -u)" 825 postgres postgres >/dev/null
       cp ${q(tls)}/postgres.crt.next ${q(tls)}/new.pem 2>/dev/null || true
       sh ${q(issuer)} commit ${q(tls)} postgres
       ${rollback ? `sh ${q(issuer)} rollback ${q(tls)} postgres` : ""}`,
      { EKKLESIA_INSTALL_FAULT: fault },
    );
    const after = await ok(
      `${PLANT}
      state=$(sh "$issuer" resume ${q(tls)} postgres)
      if [ "$(fingerprint ${q(tls)}/postgres.crt)" = "$(fingerprint ${q(tls)}/old.pem)" ]; then pair=old
      elif [ -e ${q(tls)}/new.pem ] && [ "$(fingerprint ${q(tls)}/postgres.crt)" = "$(fingerprint ${q(tls)}/new.pem)" ]; then pair=new
      else pair=other; fi
      matched ${q(tls)} postgres && match=matched || match=MIXED
      leftovers=$(ls ${q(tls)} | grep -c -e '\\.next$' || true)
      echo "$state $pair $match $leftovers"`,
    );
    return { run, after: after.trim() };
  }

  it("leaves the old pair when interrupted while staging", async () => {
    const { run, after } = await interrupted("certificates:stage");
    expect(run.signal ?? run.code).not.toBe(0);
    expect(after).toBe("none old matched 0");
  });

  it("finishes the new pair when interrupted after the journal says committed", async () => {
    const { run, after } = await interrupted("certificates:commit");
    expect(run.stderr).toContain("fault injected at certificates:commit");
    expect(after).toBe("installed new matched 0");
  });

  it("finishes the new pair when interrupted between the key and the certificate", async () => {
    const { run, after } = await interrupted("certificates:between");
    expect(run.stderr).toContain("fault injected at certificates:between");
    expect(after).toBe("installed new matched 0");
  });

  it("finishes putting the old pair back when interrupted while rolling back", async () => {
    const { run, after } = await interrupted("certificates:rollback", true);
    expect(run.stderr).toContain("fault injected at certificates:rollback");
    expect(after).toBe("rolled-back old matched 0");
  });

  it("puts the previous pair back on rollback, and settle leaves no journal or copy behind", async () => {
    const tls = await tlsDirectory();
    const output = await ok(
      `${PLANT}
      old=$(fingerprint ${q(tls)}/postgres.crt)
      sh "$issuer" stage ${q(tls)} ${q(tls)} postgres "$(id -u)" 825 postgres postgres >/dev/null
      sh "$issuer" commit ${q(tls)} postgres
      [ "$(fingerprint ${q(tls)}/postgres.crt)" != "$old" ] && echo replaced
      sh "$issuer" rollback ${q(tls)} postgres
      [ "$(fingerprint ${q(tls)}/postgres.crt)" = "$old" ] && matched ${q(tls)} postgres && echo restored
      sh "$issuer" settle ${q(tls)} postgres
      ls ${q(tls)} | grep -c -e renewal -e previous || true`,
    );
    expect(output.trim().split("\n")).toEqual(["replaced", "restored", "0"]);
  });

  it("refuses to stage without the CA's key, changing nothing", async () => {
    const tls = await tlsDirectory();
    const run = await bash(
      `${PLANT}
      before=$(fingerprint ${q(tls)}/postgres.crt)
      mv ${q(tls)}/ca.key ${q(tls)}/ca.key.offline
      sh "$issuer" stage ${q(tls)} ${q(tls)} postgres "$(id -u)" 825 postgres postgres || echo "refused $?"
      [ "$before" = "$(fingerprint ${q(tls)}/postgres.crt)" ] && echo unchanged
      ls ${q(tls)} | grep -c '\\.next$' || true`,
    );
    expect(run.stdout.trim().split("\n")).toEqual(["refused 1", "unchanged", "0"]);
    expect(run.stderr).toContain("(ca.key) is not in");
  });
});

/**
 * An installation whose installer is sourced with Docker stubbed. Each stubbed service "serves" the
 * pair on its disk: restarting it records the restart, and verifying it checks, as its clients do, the
 * certificate on disk against the trust given (by chain, name and time) and that its key is the one
 * beside it. `fake/` files make a step fail: `restart-fails-<service>`, `refuse-<name>` (the service
 * does not serve the renewed pair), `unverifiable-<name>` (it cannot be verified now: verify_served's
 * status 2, as when the API is not running), `stopped-<service>`.
 */
class Installation {
  private constructor(
    readonly work: string,
    readonly tls: string,
  ) {}

  static async create(proxy = "same-origin"): Promise<Installation> {
    const work = await directory("installation");
    const lines = (await readFile(installerFile, "utf8")).split("\n");
    while (lines.at(-1) === "") lines.pop();
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    for (const name of ["etc/env", "state/logs", "state/report", "scripts", "fake"]) {
      await mkdir(path.join(work, name), { recursive: true });
    }
    for (const script of ["server-certificate.sh", "init-tls.sh"]) {
      await copyFile(
        path.join(repositoryRoot, "deploy", "scripts", script),
        path.join(work, "scripts", script),
      );
    }
    await writeFile(path.join(work, "proxy"), proxy);
    const installation = new Installation(work, path.join(work, "etc", "tls"));
    await ok(
      `sh ${q(path.join(work, "scripts", "init-tls.sh"))} ${q(installation.tls)} >/dev/null 2>&1 || [ $? -eq 77 ]`,
    );
    for (const file of ["ekklesia", "audit", "migrations"]) {
      await installation.run(
        `printf 'EKKLESIA_DATABASE_CA=%s\\nOTHER=kept\\n' "$(database_ca_value)" >"$etc_directory/env/${file}.env"`,
      );
    }
    return installation;
  }

  async fake(name: string): Promise<void> {
    await writeFile(path.join(this.work, "fake", name), "");
  }

  async unfake(name: string): Promise<void> {
    await rm(path.join(this.work, "fake", name), { force: true });
  }

  /** The calls the stubs recorded since the last read. */
  async calls(): Promise<string[]> {
    const file = path.join(this.work, "calls");
    const content = await readFile(file, "utf8").catch(() => "");
    await rm(file, { force: true });
    return content.split("\n").filter((line) => line !== "");
  }

  run(script: string, fault = ""): Promise<Run> {
    const preamble = `
source ${q(path.join(this.work, "installer.sh"))}
WORK=${q(this.work)}
etc_root="$WORK"; etc_directory="$WORK/etc"; state_directory="$WORK/state"; state_root="$WORK/state-root"
instance=main; project=ekklesia-main; install_id=test-installation; image_tag=test; checkout="$WORK/checkout"
scripts_directory="$WORK/scripts"
export EKKLESIA_INSTALL_FAULT=${q(fault)}
exec {operator_input}</dev/null
chown() { :; }
install() {
  local arguments=()
  while (($#)); do case "$1" in -o | -g) shift 2 ;; *) arguments+=("$1"); shift ;; esac; done
  command install "\${arguments[@]}"
}
answers[PROXY]="$(cat "$WORK/proxy")"
answers[HOSTNAME]=church.example
installation_hostnames() { printf '%s\\n' church.example; }
recorded_network() { :; }
routes_directory() { printf '%s/routes' "$state_root"; }
record() { printf '%s\\n' "$*" >>"$WORK/calls"; }
service_container() { [[ -e "$WORK/fake/stopped-$1" ]] || printf 'container-%s\\n' "$1"; }
restart_service() { record "restart $1"; [[ ! -e "$WORK/fake/restart-fails-$1" ]]; }
compose_up() { shift; record "recreate $*"; }
verify_served() {
  local name="$1" trust="\${2:-$(tls_directory)/ca.crt}"
  leaf_spec "$name"
  record "verify $name against $(basename -- "$(dirname -- "$trust")")/$(basename -- "$trust")"
  [[ ! -e "$WORK/fake/unverifiable-$name" ]] || return 2
  [[ ! -e "$WORK/fake/refuse-$name" ]] || return 1
  openssl verify -CAfile "$trust" -verify_hostname "\${leaf_names[0]}" "$leaf_directory/$name.crt" >/dev/null 2>&1 &&
    [[ "$(openssl x509 -noout -pubkey -in "$leaf_directory/$name.crt")" == "$(openssl pkey -pubout -in "$leaf_directory/$name.key" 2>/dev/null)" ]]
}
`;
    return bash(`${preamble}\n${script}`);
  }

  async ok(script: string, fault = ""): Promise<string> {
    const run = await this.run(script, fault);
    expect(run, `${run.stdout}\n${run.stderr}`).toMatchObject({ code: 0 });
    return run.stdout;
  }
}

/** Shell lines, with the planting helpers, that print `<name> <state> <reason>` for each leaf and
 * whether its pair matches. */
const LEAVES = `${PLANT}
for name in $(internal_leaves); do
  leaf_spec "$name"
  read -r state reason _ <<<"$(leaf_check "$name")"
  if matched "$leaf_directory" "$name"; then match=matched; else match=MIXED; fi
  echo "$name $state $reason $match"
done`;

describe("the installer's renewal: expired certificates (#126) and ones due", () => {
  it("renews a due certificate, restarts its service and verifies it, and leaves a valid one alone", async () => {
    const installation = await Installation.create();
    const output = await installation.ok(`${PLANT}
      ${plantLeaf(installation.tls, "postgres", -400, -1)}
      before=$(fingerprint ${q(installation.tls)}/object-storage.crt)
      renew_due_certificates
      [ "$before" = "$(fingerprint ${q(installation.tls)}/object-storage.crt)" ] && echo object-storage-untouched
      ${LEAVES}
      ls "$etc_directory/tls" | grep -c -e renewal -e previous -e '\\.next$' || true
      [ ! -e "$(certificate_failure_file)" ] && echo no-failure`);
    expect(output).toContain("postgres: expired; renewing it from the installation CA.");
    expect(output).toContain(
      "postgres: renewed; postgres restarted and serves it, verified by name and chain.",
    );
    expect(output).toContain("object-storage-untouched");
    expect(output).toContain("postgres valid ok matched");
    expect(output).toContain("object-storage valid ok matched");
    expect(output).toMatch(/\n0\nno-failure\n$/u);
    expect(await installation.calls()).toEqual([
      "restart postgres",
      "verify postgres against tls/ca.crt",
    ]);
  });

  it("tells an expired or keyless installation from damaged material, and never advises a discard", async () => {
    const installation = await Installation.create();
    const expired = await installation.ok(`${PLANT}
      ${plantLeaf(installation.tls, "postgres", -400, -1)}
      ${plantLeaf(installation.tls, "object-storage", -400, -2)}
      damaged_material; echo "[$?]"
      mv "$etc_directory/tls/ca.key" "$WORK/ca.key.offline"
      damaged_material; echo "[$?]"
      mv "$WORK/ca.key.offline" "$etc_directory/tls/ca.key"`);
    expect(expired.trim().split("\n")).toEqual(["[0]", "[0]"]);

    const damaged = await installation.ok(`
      rm "$etc_directory/tls/postgres.key"
      damaged_material`);
    expect(damaged).toContain("postgres's certificate or key (");
    expect(damaged).toContain(
      "ekklesia-install maintenance certificates --instance main --reissue postgres",
    );
    // The tls step of an installation that recorded it stops on that, and says the same.
    const stopped = await installation.run(`
      step_recorded_inputs() { printf 'recorded'; }
      act_tls`);
    expect(stopped.code).toBe(1);
    expect(stopped.stderr).toContain("is never made again here");
    expect(stopped.stderr).toContain("--reissue postgres");

    const authority = await installation.ok(`
      cp "$etc_directory/tls/ca.crt" "$WORK/ca.crt.kept"
      openssl ecparam -name prime256v1 -genkey -noout -out "$etc_directory/tls/ca.key"
      damaged_material`);
    expect(authority).toContain("Restore this installation's own ca.key from a backup");
    for (const said of [damaged, stopped.stdout, stopped.stderr, authority]) {
      expect(said).not.toMatch(/discard/iu);
    }
  });

  it("issues the routing service's certificate again when it is missing, for the installation's names", async () => {
    const installation = await Installation.create("other");
    const output = await installation.ok(`
      mkdir -p "$(routing_directory)"
      renew_due_certificates
      ${LEAVES}`);
    expect(output).toContain(
      "routing: no usable certificate (missing-key); issuing one from the installation CA.",
    );
    expect(output).toContain("routing valid ok matched");
    expect(await installation.calls()).toEqual([
      "restart routing",
      "verify routing against tls/ca.crt",
    ]);
  });
  it("renews the routing service's certificate without changing its Compose overlay, so the steps that hold it verify again", async () => {
    const installation = await Installation.create("other");
    const output = await installation.ok(`${PLANT}
      checkout=${q(repositoryRoot)}; source_revision=rev; routing_gid=4242; project=ekklesia-main
      answers[ORIGINS]=same; answers[PRIVATE]=yes; answers[STORAGE_HOSTNAME]=storage.church.example
      recorded_network() { [[ "$1" != ingress-subnet ]] || printf '10.249.7.0/24'; }
      mkdir -p "$(routing_directory)"
      renew_due_certificates >/dev/null
      certificate="$(fingerprint "$(routing_directory)/routing.crt")"
      label="$(routing_digest)"; overlay="$(routing_content)"
      renew_leaf routing >/dev/null
      [ "$certificate" != "$(fingerprint "$(routing_directory)/routing.crt")" ] && echo renewed
      [ "$label" = "$(routing_digest)" ] && echo same-label
      [ "$overlay" = "$(routing_content)" ] && echo same-overlay`);
    // The overlay is among the compose, data-services and services steps' inputs (inputs_compose), and
    // verify_compose compares it with the file: a renewal that changed it would make each act again.
    expect(output.trim().split("\n")).toEqual(["renewed", "same-label", "same-overlay"]);
  });
});

describe("the installer's trust after a restore (ADR 0112 §7)", () => {
  it("finds restored trust whole, expired certificates included, and names what was not restored", async () => {
    const installation = await Installation.create("other");
    const output = await installation.ok(`${PLANT}
      mkdir -p "$(routing_directory)"
      renew_due_certificates >/dev/null
      ${plantLeaf(installation.tls, "postgres", -400, -1)}
      echo "[$(restored_trust_problems)]"
      cp "$etc_directory/tls/object-storage.key" "$etc_directory/tls/postgres.key"
      rm "$(routing_directory)/routing.crt"
      restored_trust_problems
      mv "$etc_directory/tls/ca.key" "$WORK/ca.key.offline"
      restored_trust_problems
      openssl ecparam -name prime256v1 -genkey -noout -out "$etc_directory/tls/ca.key"
      restored_trust_problems`);
    expect(output.trim().split("\n")).toEqual([
      "[]",
      "postgres's certificate was not restored whole (key-mismatch)",
      "routing's certificate was not restored whole (missing-certificate)",
      "the installation CA's key (ca.key) was not restored: no certificate can be renewed",
      "postgres's certificate was not restored whole (key-mismatch)",
      "routing's certificate was not restored whole (missing-certificate)",
      "the installation CA was not restored whole (key-mismatch)",
    ]);
  });
});

describe("the installer's renewal: failed renewal", () => {
  it("puts the previous pair back when the service does not serve the renewed one, and reports it at once", async () => {
    const installation = await Installation.create();
    await installation.fake("refuse-postgres");
    const output = await installation.ok(`${PLANT}
      ${plantLeaf(installation.tls, "postgres", -70, 20)}
      before=$(fingerprint "$etc_directory/tls/postgres.crt")
      renew_due_certificates
      [ "$before" = "$(fingerprint "$etc_directory/tls/postgres.crt")" ] && echo previous-in-service
      ${LEAVES}
      echo "problems=$certificate_problems"
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"
      ls "$etc_directory/tls" | grep -c -e renewal -e previous -e '\\.next$' || true
      report_certificates`);
    expect(output).toContain(
      "postgres: postgres did not serve the renewed certificate, verified by name and chain. The previous certificate is put back.",
    );
    expect(output).toContain("previous-in-service");
    expect(output).toContain("postgres due last-third matched");
    expect(output).toContain("problems=1\npostgres refused\n0\n");
    expect(output).toMatch(
      /WARNING: the last renewal of postgres's certificate failed at \S+ \(its service did not serve the renewed one, so the previous one was put back\); the certificate it had is still in use\./u,
    );
    expect(await installation.calls()).toEqual([
      "restart postgres",
      "verify postgres against tls/ca.crt",
      "restart postgres",
    ]);

    // The next renewal that succeeds clears the report.
    await installation.unfake("refuse-postgres");
    const next = await installation.ok(`renew_due_certificates
      [ -e "$(certificate_failure_file)" ] && echo failure-kept || echo failure-cleared`);
    expect(next).toContain("failure-cleared");
  });

  it("keeps the pair in use and reports it when the CA's key is not on the server", async () => {
    const installation = await Installation.create();
    const output = await installation.ok(`${PLANT}
      ${plantLeaf(installation.tls, "object-storage", -70, 20)}
      mv "$etc_directory/tls/ca.key" "$WORK/ca.key.offline"
      before=$(fingerprint "$etc_directory/tls/object-storage.crt")
      renew_due_certificates
      [ "$before" = "$(fingerprint "$etc_directory/tls/object-storage.crt")" ] && echo unchanged
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"
      authority_summary`);
    expect(output).toContain("object-storage's certificate could not be renewed:");
    expect(output).toContain("The certificate in use is unchanged.");
    expect(output).toContain("unchanged\nobject-storage authority-key\n");
    expect(output).toContain("warning The installation CA's key (ca.key) is not in");
    expect(await installation.calls()).toEqual([]);
  });

  it("restarts the audit worker after the database, so it takes its claims again at once", async () => {
    const installation = await Installation.create();
    const output = await installation.ok(`
      eval "$(sed -n '/^restart_service() {/,/^}/p' "$WORK/installer.sh")"
      compose() { record "compose $*"; }
      wait_healthy() { record "healthy $*"; }
      restart_service postgres && echo postgres-restarted
      restart_service object-storage && echo object-storage-restarted
      touch "$WORK/fake/stopped-audit"
      restart_service postgres && echo postgres-alone`);
    expect(output).toBe("postgres-restarted\nobject-storage-restarted\npostgres-alone\n");
    expect(await installation.calls()).toEqual([
      "compose restart --timeout 30 postgres",
      "healthy postgres",
      "compose restart --timeout 30 audit",
      "healthy audit",
      "compose restart --timeout 30 object-storage",
      "healthy object-storage",
      "compose restart --timeout 30 postgres",
      "healthy postgres",
    ]);
  });

  it("restarts nothing and reports nothing for a service that is not running", async () => {
    const installation = await Installation.create();
    await installation.fake("stopped-postgres");
    const output = await installation.ok(`${PLANT}
      ${plantLeaf(installation.tls, "postgres", -400, -1)}
      renew_due_certificates
      ${LEAVES}`);
    expect(output).toContain(
      "postgres: renewed. postgres is not running; it serves the new certificate when it starts.",
    );
    expect(output).toContain("postgres valid ok matched");
    expect(await installation.calls()).toEqual([]);
  });
});

/**
 * routing-remote, the listener for proxies on other machines (ADR 0114), stubbed: it holds the routing
 * certificate and the trust it bound when it last started, in `$WORK/held/`, and reports their digests
 * from inside, as `docker exec` does. `fake/` files: `restart-fails-routing-remote` (its restart fails,
 * and leaves its container not running: `stopped-routing-remote`), `stopped-routing-remote` (its
 * container is there, exited), `absent-routing-remote` (with `stopped-`: it has no container at all),
 * `stale-routing-remote` (it restarts, and still holds what it held), `unhealthy-routing-remote`.
 */
const REMOTE = `
recorded_network() { [[ "$1" != proxy-listen ]] || printf '192.0.2.10:8443'; }
hold() { mkdir -p "$WORK/held"; cp "$(routing_directory)/routing.crt" "$(tls_directory)/ca.crt" "$WORK/held/"; }
healthy() { [[ ! -e "$WORK/fake/unhealthy-$1" ]]; }
wait_healthy() { record "healthy $*"; healthy "$@"; }
compose() {
  record "compose $*"
  [[ "$*" == "restart --timeout 30 routing-remote" ]] || return 0
  if [[ -e "$WORK/fake/restart-fails-routing-remote" ]]; then
    touch "$WORK/fake/stopped-routing-remote"
    return 1
  fi
  [[ -e "$WORK/fake/stale-routing-remote" ]] || hold
}
compose_up() {
  shift
  record "recreate $*"
  [[ " $* " != *" routing-remote "* ]] || hold
}
docker() {
  case "$1" in
  ps) [[ -e "$WORK/fake/absent-routing-remote" ]] || printf 'exited\n' ;;
  exec) [[ "$3" == sha256sum ]] && sha256sum "$WORK/held/routing.crt" "$WORK/held/ca.crt" ;;
  *) return 1 ;;
  esac
}
`;

/** Shell lines that print the replacement files left beside a leaf's pair: its journal, the previous
 * pair, and its pending mark. */
const LEFT = (name: string) =>
  `leaf_spec ${name}; { ls "$leaf_directory" | grep -e "^${name}\\.renewal$" -e "^${name}\\..*\\.previous$" -e "^${name}\\.unverified$" || echo none; } | paste -sd ' ' -`;

describe("the installer's renewal: not done until verified everywhere it is served", () => {
  async function withListener(): Promise<Installation> {
    const installation = await Installation.create("other");
    await installation.ok(`mkdir -p "$(routing_directory)"
      renew_due_certificates >/dev/null`);
    await installation.calls();
    return installation;
  }

  it("puts routing-remote on the renewed certificate, and only then counts the renewal done (PROXY_LISTEN)", async () => {
    const installation = await withListener();
    const output = await installation.ok(`${PLANT}${REMOTE}
      hold
      renew_leaf routing && echo renewed
      cmp -s "$WORK/held/routing.crt" "$(routing_directory)/routing.crt" && echo remote-holds-it
      ${LEFT("routing")}
      [ ! -e "$(certificate_failure_file)" ] && echo no-failure`);
    expect(output).toContain(
      "routing: renewed; routing restarted and serves it, verified by name and chain.",
    );
    expect(output).toMatch(/renewed\nremote-holds-it\nnone\nno-failure\n$/u);
    expect(await installation.calls()).toEqual([
      "restart routing",
      "verify routing against tls/ca.crt",
      "compose restart --timeout 30 routing-remote",
      "healthy routing-remote",
    ]);
  });

  it.each([
    ["stale-routing-remote", "it still holds the previous certificate"],
    ["unhealthy-routing-remote", "it is not healthy"],
  ])("keeps the renewal pending, with the previous pair to put back, when routing-remote does not serve it: %s (%s)", async (fake) => {
    const installation = await withListener();
    await installation.fake(fake);
    const pending = await installation.ok(`${PLANT}${REMOTE}
      hold
      renew_leaf routing && echo done || echo "pending $?"
      leaf_unverified routing && echo unverified
      ${LEFT("routing")}
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"
      echo "problems=$certificate_problems"
      report_certificates
      # A later pass finds the certificate on disk valid; it is still not done.
      renew_due_certificates
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"`);
    expect(pending).toContain(
      `routing: the renewed certificate is in place, but routing-remote, the listener for proxies on other machines, ${fake === "stale-routing-remote" ? "holds another certificate or trust than the ones on disk" : "is not healthy"}`,
    );
    expect(pending).toContain(
      "pending 3\nunverified\nrouting.crt.previous routing.key.previous routing.renewal routing.unverified\nrouting unverified\nproblems=1\n",
    );
    expect(pending).toMatch(
      /WARNING: the renewal of routing's certificate at \S+ is not verified yet \(the renewed one is in place but not yet verified everywhere it is served; the previous one is kept to put back, and every run verifies it again\)\./u,
    );
    expect(pending).toMatch(/\nrouting unverified\n$/u);
    expect((await installation.calls()).filter((call) => call === "restart routing")).toEqual([
      "restart routing",
    ]);

    // The next run verifies it again, restarting only routing-remote, and then it is done.
    await installation.unfake(fake);
    const next = await installation.ok(`${REMOTE}
      resume_certificate_replacements
      cmp -s "$WORK/held/routing.crt" "$(routing_directory)/routing.crt" && echo remote-holds-it
      ${LEFT("routing")}
      [ ! -e "$(certificate_failure_file)" ] && echo no-failure`);
    expect(next).toContain("routing: verifying a renewal an earlier run could not verify.");
    expect(next).toContain(
      "routing: its renewal is verified now: routing serves it, verified by name and chain.",
    );
    expect(next).toMatch(/remote-holds-it\nnone\nno-failure\n$/u);
    // routing-remote is restarted again only where it does not hold the renewed certificate yet.
    const calls = await installation.calls();
    expect(calls).not.toContain("restart routing");
    expect(calls[0]).toBe("verify routing against tls/ca.crt");
    expect(calls.includes("compose restart --timeout 30 routing-remote")).toBe(
      fake !== "unhealthy-routing-remote",
    );
  });

  it("keeps the renewal pending while routing-remote is configured and not running, after its restart failed, and never starts it", async () => {
    const installation = await withListener();
    await installation.fake("restart-fails-routing-remote");
    const failed = await installation.ok(`${PLANT}${REMOTE}
      hold
      renew_leaf routing && echo done || echo "pending $?"
      ${LEFT("routing")}
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"`);
    expect(failed).toContain(
      "routing: the renewed certificate is in place, but routing-remote, the listener for proxies on other machines, is configured but its container is not running, so nothing shows what it would serve: start it, or see docker logs ekklesia-main-routing-remote-1.",
    );
    expect(failed).toMatch(
      /pending 3\nrouting\.crt\.previous routing\.key\.previous routing\.renewal routing\.unverified\nrouting unverified\n$/u,
    );
    expect(await installation.calls()).toEqual([
      "restart routing",
      "verify routing against tls/ca.crt",
      "compose restart --timeout 30 routing-remote",
    ]);

    // The next run: its container is still not running. Not absent, so not settled; not started here;
    // and the rotation's strict check, which guards the finish, fails on it too.
    await installation.unfake("restart-fails-routing-remote");
    const next = await installation.ok(`${REMOTE}
      resume_certificate_replacements
      ${LEFT("routing")}
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"
      echo "problems=$certificate_problems"
      verify_all_served installation "" strict && echo strict-passed || echo "strict-failed $?"`);
    expect(next).toContain("routing: verifying a renewal an earlier run could not verify.");
    expect(next).toMatch(
      /routing\.crt\.previous routing\.key\.previous routing\.renewal routing\.unverified\nrouting unverified\nproblems=1\n/u,
    );
    expect(next).toContain("routing: its last renewal is not verified yet.");
    expect(next).toMatch(/strict-failed 1\n$/u);
    expect(await installation.calls()).not.toContain("compose restart --timeout 30 routing-remote");

    // Started again (as Docker starts it, binding the files as they are now): verified, and done.
    await installation.unfake("stopped-routing-remote");
    const started = await installation.ok(`${REMOTE}
      hold
      resume_certificate_replacements
      ${LEFT("routing")}
      [ ! -e "$(certificate_failure_file)" ] && echo no-failure`);
    expect(started).toContain(
      "routing: its renewal is verified now: routing serves it, verified by name and chain.",
    );
    expect(started).toMatch(/none\nno-failure\n$/u);
  });

  it("counts a configured routing-remote with no container at all as holding nothing, so the renewal is done", async () => {
    const installation = await withListener();
    await installation.fake("stopped-routing-remote");
    await installation.fake("absent-routing-remote");
    const output = await installation.ok(`${PLANT}${REMOTE}
      renew_leaf routing && echo renewed
      ${LEFT("routing")}
      [ ! -e "$(certificate_failure_file)" ] && echo no-failure`);
    expect(output).toMatch(/renewed\nnone\nno-failure\n$/u);
    expect(await installation.calls()).toEqual([
      "restart routing",
      "verify routing against tls/ca.crt",
    ]);
  });

  it("keeps a renewal it cannot verify now pending, never settled, and verifies it on a later run", async () => {
    const installation = await Installation.create();
    await installation.fake("unverifiable-postgres");
    const pending = await installation.ok(`${PLANT}
      ${plantLeaf(installation.tls, "postgres", -400, -1)}
      renew_due_certificates
      ${LEFT("postgres")}
      cat "$(certificate_failure_file)" >"$WORK/failure.first"
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"
      echo "problems=$certificate_problems"
      ${LEAVES}`);
    expect(pending).toContain(
      "postgres: the renewed certificate is in place, but it cannot be verified from where its clients connect now (the API, the tunnel's exposure gate or the installation's image is not running or not there).",
    );
    expect(pending).toContain(
      "postgres.crt.previous postgres.key.previous postgres.renewal postgres.unverified\npostgres unverified\nproblems=1\n",
    );
    expect(pending).toContain("postgres valid ok matched");
    expect(await installation.calls()).toEqual([
      "restart postgres",
      "verify postgres against tls/ca.crt",
    ]);

    // Still not verifiable: still pending, reported since it first was, and not restarted again.
    const still = await installation.ok(`resume_certificate_replacements
      ${LEFT("postgres")}
      cmp -s "$(certificate_failure_file)" "$WORK/failure.first" && echo same-report
      echo "problems=$certificate_problems"`);
    expect(still).toContain("postgres: verifying a renewal an earlier run could not verify.");
    expect(still).toMatch(/postgres\.unverified\nsame-report\nproblems=1\n$/u);
    expect(await installation.calls()).toEqual(["verify postgres against tls/ca.crt"]);

    // Verifiable again: verified as it is served, without another restart, and done.
    await installation.unfake("unverifiable-postgres");
    const done = await installation.ok(`resume_certificate_replacements
      ${LEFT("postgres")}
      [ ! -e "$(certificate_failure_file)" ] && echo no-failure`);
    expect(done).toContain(
      "postgres: its renewal is verified now: postgres serves it, verified by name and chain.",
    );
    expect(done).toMatch(/none\nno-failure\n$/u);
    expect(await installation.calls()).toEqual(["verify postgres against tls/ca.crt"]);
  });

  it("puts the previous pair back when a pending renewal turns out to be refused", async () => {
    const installation = await Installation.create();
    await installation.fake("unverifiable-postgres");
    await installation.ok(`${PLANT}
      ${plantLeaf(installation.tls, "postgres", -70, 20)}
      fingerprint "$etc_directory/tls/postgres.crt" >"$WORK/before"
      renew_due_certificates`);
    await installation.calls();
    await installation.unfake("unverifiable-postgres");
    await installation.fake("refuse-postgres");
    const output = await installation.ok(`${PLANT}
      resume_certificate_replacements
      [ "$(cat "$WORK/before")" = "$(fingerprint "$etc_directory/tls/postgres.crt")" ] && echo previous-in-service
      ${LEFT("postgres")}
      cut -d ' ' -f 1,2 "$(certificate_failure_file)"`);
    expect(output).toContain(
      "postgres: postgres did not serve the renewed certificate, verified by name and chain. The previous certificate is put back.",
    );
    expect(output).toMatch(/previous-in-service\nnone\npostgres refused\n$/u);
    expect(await installation.calls()).toEqual([
      "verify postgres against tls/ca.crt",
      "restart postgres",
      "verify postgres against tls/ca.crt",
      "restart postgres",
    ]);
  });
});

describe("the daily certificate task, as a caller that holds the lock runs it (S6's schedule)", () => {
  it("returns, and says through certificate_problems whether someone is needed", async () => {
    // The sourced installer runs under its own set -Eeuo pipefail: the calls are plain, as S6 makes them.
    const installation = await Installation.create();
    const output = await installation.ok(`${PLANT}
      step_recorded_inputs() { printf 'recorded'; }
      maintenance_certificates >/dev/null 2>&1
      echo "valid $certificate_problems"
      ${plantLeaf(installation.tls, "object-storage", -70, 20)}
      mv "$etc_directory/tls/ca.key" "$WORK/ca.key.offline"
      maintenance_certificates >/dev/null 2>&1
      echo "keyless $certificate_problems"
      mv "$WORK/ca.key.offline" "$etc_directory/tls/ca.key"
      maintenance_certificates >/dev/null 2>&1
      echo "renewed $certificate_problems"
      step_recorded_inputs() { :; }
      maintenance_certificates >/dev/null 2>&1
      echo "not installed $certificate_problems"`);
    expect(output.trim().split("\n")).toEqual([
      "valid 0",
      "keyless 1",
      "renewed 0",
      "not installed 1",
    ]);
  });
});

describe("the installer's renewal: interrupted renewal", () => {
  it.each([
    ["certificates:stage", "none"],
    ["certificates:commit", "renewal"],
    ["certificates:between", "renewal"],
    ["certificates:restart", "renewal"],
  ])("finishes a renewal interrupted at %s on the next run, never leaving a mix", async (fault, kind) => {
    const installation = await Installation.create();
    await installation.ok(`${PLANT}\n${plantLeaf(installation.tls, "postgres", -400, -1)}`);
    const interrupted = await installation.run("renew_due_certificates", fault);
    expect(interrupted.signal).toBe("SIGKILL");
    // The certificate tool's own faults are in the renewal log, the installer's on its stderr.
    expect(
      interrupted.stderr +
        (await readFile(path.join(installation.work, "state/logs/certificates.log"), "utf8")),
    ).toContain(`fault injected at ${fault}`);
    await installation.calls();

    const output = await installation.ok(`resume_certificate_replacements
      ${LEAVES}
      ls "$etc_directory/tls" | grep -c -e renewal -e previous -e '\\.next$' || true`);
    if (kind === "renewal") {
      expect(output).toContain("postgres: finishing a renewal an earlier run began.");
      expect(output).toContain("postgres valid ok matched");
      expect(await installation.calls()).toEqual([
        "restart postgres",
        "verify postgres against tls/ca.crt",
      ]);
    } else {
      // Nothing was committed: the expired pair is still the one in use, whole, and is renewed next.
      expect(output).toContain("postgres due expired matched");
      expect(await installation.calls()).toEqual([]);
    }
    expect(output).toMatch(/\n0\n$/u);
  });
});

describe("the installer's CA rotation: overlapping trust", () => {
  /** Every server certificate in use verifies, by chain, name and time, against every copy of the
   * trust a verifier holds: tls/ca.crt, and the database CA in each service's settings. Prints the
   * number of CAs in the trust, `ok`, or what failed. */
  const TRUST = `${PLANT}
trust_holds() {
  local name failed="" env count
  for env in ekklesia audit migrations; do
    [[ "$(env_get "$etc_directory/env/$env.env" EKKLESIA_DATABASE_CA | sed 's/^"//; s/"$//; s/\\\\n/\\n/g')" == "$(cat "$(tls_directory)/ca.crt")" ]] ||
      failed+=" $env.env"
  done
  for name in $(internal_leaves); do
    leaf_spec "$name"
    openssl verify -CAfile "$(tls_directory)/ca.crt" -verify_hostname "\${leaf_names[0]}" "$leaf_directory/$name.crt" >/dev/null 2>&1 ||
      failed+=" $name"
  done
  count=$(grep -c 'BEGIN CERTIFICATE' "$(tls_directory)/ca.crt")
  echo "trust=$count \${failed:-ok}"
}`;

  async function rotating(): Promise<Installation> {
    const installation = await Installation.create("other");
    await installation.ok(`mkdir -p "$(routing_directory)" "$(routing_endpoint_directory)"
      renew_due_certificates >/dev/null
      cp "$(tls_directory)/ca.crt" "$(routing_endpoint_directory)/ca.crt"`);
    await installation.calls();
    return installation;
  }

  const command = (args: string) => `
    require_root() { :; }; take_lock() { :; }; owned_directory() { :; }
    installation_id() { printf '%s' "$install_id"; }; set_installation_id() { :; }
    step_recorded_inputs() { printf 'recorded'; }; add_ingress_overlay() { :; }
    write_certificates_report() { :; }
    rotate_confirm=""; rotate_finish=0; rotate_ca=installation
    ${args}
    command_ca_rotate`;

  it("keeps the secrets step's record current, so the next install run verifies it again", async () => {
    const installation = await rotating();
    // The secrets step's inputs hold the database CA; the step recorded them as an install run does.
    const SECRETS = `
      answers[STORAGE_HOSTNAME]=storage.church.example
      file_digest() { printf 'digest-of-%s\\n' "\${1##*/}"; }
      step_recorded_inputs() {
        if [[ "$1" == tls ]]; then printf recorded; else marker_get "$(step_marker "$1")" inputs; fi
      }`;
    const output = await installation.ok(`
      mkdir -p "$state_directory/steps"
      ${SECRETS}
      mark_step secrets "$(inputs_secrets)"
      before="$(inputs_secrets)"
      ${command(SECRETS)} >/dev/null
      [[ "$(step_recorded_inputs secrets)" == "$(inputs_secrets)" && "$before" != "$(inputs_secrets)" ]] && echo follows
      mark_step secrets stale
      ${command(`${SECRETS}; rotate_confirm=main`)} >/dev/null
      [[ "$(step_recorded_inputs secrets)" == stale ]] && echo stale-kept`);
    expect(output).toBe("follows\nstale-kept\n");
  });

  it("gives the tunnel's connector the bundle by restarting it, and verifies the routing service (PROXY=tunnel)", async () => {
    const installation = await Installation.create("tunnel");
    await installation.ok(`mkdir -p "$(routing_directory)"
      renew_due_certificates >/dev/null`);
    await installation.calls();
    const begin = await installation.ok(
      `${TRUST}\ncompose() { record "compose $*"; }\n${command("")}\ntrust_holds\nrotation_phase; echo`,
    );
    expect(begin).toContain("The tunnel's connector restarted, with the new trust.");
    expect(begin).toMatch(/trust=2 ok\nbegun\n$/u);
    expect(await installation.calls()).toEqual([
      "recreate --no-deps --force-recreate api audit routing",
      "compose restart --timeout 30 tunnel",
      "verify postgres against tls/ca.crt",
      "verify object-storage against tls/ca.crt",
      "verify routing against tls/ca.crt",
    ]);
    // No connector running (the tunnel removed): nothing to restart.
    await installation.fake("stopped-tunnel");
    await installation.ok(`${command("")}`);
    expect(await installation.calls()).not.toContain("compose restart --timeout 30 tunnel");
  });

  it("gives routing-remote the bundle and names each proxy on another machine among the verifiers (PROXY_LISTEN)", async () => {
    const installation = await rotating();
    const listener = `recorded_network() { [[ "$1" != proxy-listen ]] || printf '192.0.2.10:8443'; }`;
    const begin = await installation.ok(`${TRUST}\n${listener}\n${command("")}\ntrust_holds`);
    expect(begin).toContain(
      "each proxy on another machine, which verifies 192.0.2.10:8443 against the copy of",
    );
    expect(begin).toMatch(/trust=2 ok\n$/u);
    expect(await installation.calls()).toEqual([
      "recreate --no-deps --force-recreate api audit routing routing-remote",
      "verify postgres against tls/ca.crt",
      "verify object-storage against tls/ca.crt",
      "verify routing against tls/ca.crt",
    ]);
  });

  it("begins with old and new trusted everywhere, reissues from the new CA, and finishes only after the overlap", async () => {
    const installation = await rotating();
    const begin = await installation.ok(
      `${TRUST}\n${command("")}\ntrust_holds\nrotation_phase; echo`,
    );
    expect(begin).toContain(
      "The new CA is trusted beside the old one everywhere the installation controls",
    );
    expect(begin).toContain("your proxy on this host, which verifies the routing endpoint against");
    expect(begin).toMatch(/trust=2 ok\nbegun\n$/u);
    expect(await installation.calls()).toEqual([
      "recreate --no-deps --force-recreate api audit routing",
      "verify postgres against tls/ca.crt",
      "verify object-storage against tls/ca.crt",
      "verify routing against tls/ca.crt",
    ]);
    // The routing endpoint's copy, which the operator's proxy reads, is the bundle too.
    expect(
      await installation.ok(
        `cmp "$(tls_directory)/ca.crt" "$(routing_endpoint_directory)/ca.crt" && echo same`,
      ),
    ).toBe("same\n");

    // Finishing before the certificates are reissued is refused, and so is a confirmation of another name.
    const early = await installation.run(command("rotate_finish=1; rotate_confirm=main"));
    expect(early.code).toBe(1);
    expect(early.stderr).toContain("the rotation is not confirmed and reissued yet");
    const wrong = await installation.run(command("rotate_confirm=other"));
    expect(wrong.stderr).toContain("the name typed does not match the instance");

    const confirm = await installation.ok(
      `${TRUST}\n${command("rotate_confirm=main")}\ntrust_holds\nrotation_phase; echo\n${LEAVES}`,
    );
    expect(confirm).toContain("The new CA now signs.");
    expect(confirm).toMatch(/trust=2 ok\nreissued\n/u);
    for (const name of ["postgres", "object-storage", "routing"]) {
      expect(confirm).toContain(`${name} valid ok matched`);
    }
    const calls = await installation.calls();
    expect(calls.filter((call) => call.startsWith("restart"))).toEqual([
      "restart postgres",
      "restart object-storage",
      "restart routing",
    ]);
    // Verified against the new CA alone before the reissue counts as done.
    expect(calls.slice(-3)).toEqual([
      "verify postgres against rotation/ca.crt",
      "verify object-storage against rotation/ca.crt",
      "verify routing against rotation/ca.crt",
    ]);

    const tooSoon = await installation.run(command("rotate_finish=1; rotate_confirm=main"));
    expect(tooSoon.code).toBe(1);
    expect(tooSoon.stderr).toContain("the old CA stays trusted for 24 hours after the reissue");
    const unconfirmed = await installation.run(command("rotate_finish=1"));
    expect(unconfirmed.stderr).toContain("type the instance's name");

    // The overlap has passed.
    await installation.ok(
      `ca_spec installation; sed -i 's/^reissued=.*/reissued=2000-01-01T00:00:00Z/' "$(rotation_state_file)"`,
    );
    const finish = await installation.ok(
      `${TRUST}\n${command("rotate_finish=1; rotate_confirm=main")}\ntrust_holds\nrotation_phase; echo\nls "$(tls_directory)/archive"/*`,
    );
    expect(finish).toContain("The rotation is finished.");
    expect(finish).toMatch(/trust=1 ok\nnone\n/u);
    expect(finish).toContain("previous.crt");
    expect(finish).toContain("previous.key");
    expect(finish).not.toMatch(/archive\/[^/\n]+\/ca\.key\n/u);
    expect(
      await installation.ok(
        `cmp "$(tls_directory)/ca.crt" "$(routing_endpoint_directory)/ca.crt" && echo same`,
      ),
    ).toBe("same\n");
  });

  it("waits for a pending renewal before the new CA signs, and the old CA stays", async () => {
    const installation = await rotating();
    await installation.ok(command(""));
    await installation.fake("unverifiable-postgres");
    await installation.ok("renew_leaf postgres || true");
    const refused = await installation.run(`${TRUST}\n${command("rotate_confirm=main")}`);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(
      "the renewal of postgres is not verified yet (see above): the rotation waits until it is.",
    );
    const held = await installation.ok(`${TRUST}\ntrust_holds\nrotation_phase; echo
      ca_spec installation
      [[ "$(openssl pkey -pubout -in "$(tls_directory)/ca.key")" != "$(openssl pkey -pubout -in "$(rotation_directory)/ca.key")" ]] && echo old-ca-signs`);
    expect(held).toBe("trust=2 ok\nbegun\nold-ca-signs\n");

    await installation.unfake("unverifiable-postgres");
    const confirmed = await installation.ok(
      `${TRUST}\n${command("rotate_confirm=main")}\ntrust_holds\nrotation_phase; echo`,
    );
    expect(confirmed).toContain("postgres: its renewal is verified now");
    expect(confirmed).toMatch(/trust=2 ok\nreissued\n$/u);
  });

  it("keeps the old CA trusted until every server, routing-remote included, verifies against the new CA alone", async () => {
    const installation = await rotating();
    const listener = `${REMOTE}\n[[ -e "$WORK/held" ]] || hold`;
    await installation.ok(`${listener}\n${command("")}`);
    await installation.ok(`${listener}\n${command("rotate_confirm=main")}`);
    await installation.ok(
      `ca_spec installation; sed -i 's/^reissued=.*/reissued=2000-01-01T00:00:00Z/' "$(rotation_state_file)"`,
    );
    await installation.calls();

    // A server that cannot be verified now: the finish is refused, and nothing changes.
    await installation.fake("unverifiable-object-storage");
    const unverifiable = await installation.run(
      `${listener}\n${command("rotate_finish=1; rotate_confirm=main")}`,
    );
    expect(unverifiable.code).toBe(1);
    expect(unverifiable.stdout).toContain("object-storage: cannot be verified now");
    expect(unverifiable.stderr).toContain("so the old CA stays trusted");
    await installation.unfake("unverifiable-object-storage");

    // routing-remote configured, and its container not running: refused too.
    await installation.fake("stopped-routing-remote");
    const stopped = await installation.run(
      `${listener}\n${command("rotate_finish=1; rotate_confirm=main")}`,
    );
    expect(stopped.code).toBe(1);
    expect(stopped.stdout).toContain(
      "routing: routing-remote, the listener for proxies on other machines, is configured but its container is not running",
    );
    expect(stopped.stderr).toContain("so the old CA stays trusted");
    await installation.unfake("stopped-routing-remote");

    // routing-remote still holding a certificate other than the one on disk: refused too.
    await installation.ok(`printf 'stale\\n' >>"$WORK/held/routing.crt"`);
    const stale = await installation.run(
      `${listener}\n${command("rotate_finish=1; rotate_confirm=main")}`,
    );
    expect(stale.code).toBe(1);
    expect(stale.stdout).toContain(
      "routing: routing-remote, the listener for proxies on other machines, holds another certificate or trust than the ones on disk.",
    );
    expect(await installation.ok(`${TRUST}\ntrust_holds\nrotation_phase; echo`)).toBe(
      "trust=2 ok\nreissued\n",
    );
    await installation.calls();

    // Served as it must be everywhere: verified against the new CA alone, and then finished.
    const finish = await installation.ok(
      `${TRUST}\n${listener}\nhold\n${command("rotate_finish=1; rotate_confirm=main")}\ntrust_holds\nrotation_phase; echo`,
    );
    expect(finish).toContain("The rotation is finished.");
    expect(finish).toMatch(/trust=1 ok\nnone\n$/u);
    expect((await installation.calls()).slice(0, 3)).toEqual([
      "verify postgres against rotation/ca.crt",
      "verify object-storage against rotation/ca.crt",
      "verify routing against rotation/ca.crt",
    ]);
  });

  it.each([
    ["ca-rotate:published", "", "begun"],
    ["ca-rotate:signer", "rotate_confirm=main", "reissued"],
    ["certificates:between", "rotate_confirm=main", "reissued"],
    ["ca-rotate:narrowed", "rotate_finish=1; rotate_confirm=main", "none"],
  ])("holds the overlapping trust when interrupted at %s, and the same command finishes it", async (fault, args, phase) => {
    const installation = await rotating();
    if (args.includes("rotate_confirm")) await installation.ok(command(""));
    if (args.includes("rotate_finish")) {
      await installation.ok(command("rotate_confirm=main"));
      await installation.ok(
        `ca_spec installation; sed -i 's/^reissued=.*/reissued=2000-01-01T00:00:00Z/' "$(rotation_state_file)"`,
      );
    }
    const interrupted = await installation.run(command(args), fault);
    expect(interrupted.signal, `${interrupted.stdout}\n${interrupted.stderr}`).toBe("SIGKILL");
    // At the interruption, the trust every verifier in the installation holds is never wider than the
    // old CA and the new; and once the next run has finished a replacement the interruption cut
    // short, which is the first thing it does, every pair is whole.
    const held = await installation.ok(`${TRUST}
      trust_holds
      for name in $(internal_leaves); do leaf_spec "$name"; certificate_script resume "$leaf_directory" "$name" >/dev/null; done
      ${LEAVES}`);
    expect(held).toMatch(/trust=[12] ok\n/u);
    expect(held).not.toContain("MIXED");
    const finished = await installation.ok(
      `${TRUST}\n${command(args)}\ntrust_holds\nrotation_phase; echo`,
    );
    expect(finished).toMatch(
      new RegExp(`trust=${phase === "none" ? 1 : 2} ok\\n${phase}\\n$`, "u"),
    );
  });
});

describe("rotate: the installation CA replaced with ca-rotate's mechanism and no overlap (S12-4b)", () => {
  /** Every server certificate verifies against tls/ca.crt and every service's settings hold it. */
  const TRUST = `${PLANT}
trust_holds() {
  local name failed="" env count
  for env in ekklesia audit migrations; do
    [[ "$(env_get "$etc_directory/env/$env.env" EKKLESIA_DATABASE_CA | sed 's/^"//; s/"$//; s/\\\\n/\\n/g')" == "$(cat "$(tls_directory)/ca.crt")" ]] ||
      failed+=" $env.env"
  done
  for name in $(internal_leaves); do
    leaf_spec "$name"
    openssl verify -CAfile "$(tls_directory)/ca.crt" -verify_hostname "\${leaf_names[0]}" "$leaf_directory/$name.crt" >/dev/null 2>&1 ||
      failed+=" $name"
  done
  count=$(grep -c 'BEGIN CERTIFICATE' "$(tls_directory)/ca.crt")
  echo "trust=$count \${failed:-ok}"
}
staged_alone() {
  cmp -s "$(tls_directory)/ca.crt" "$(rotate_staging)/trust/installation/ca.crt" &&
    cmp -s "$(tls_directory)/ca.key" "$(rotate_staging)/trust/installation/ca.key" && echo staged-alone
}`;

  /** The staged set's new CA, and the journal that commits it, as command_rotate leaves them. */
  const STAGED = `mkdir -p "$(rotate_staging)/trust"
    sh "$scripts_directory/server-certificate.sh" new-authority "$(rotate_staging)/trust/installation" "Ekklesia installation CA staged" >/dev/null
    printf 'started=2026-12-14T17:00:00Z\\nstaged=sha256:x\\n' >"$state_directory/rotate"`;

  const command = (args: string) => `
    require_root() { :; }; take_lock() { :; }; owned_directory() { :; }
    installation_id() { printf '%s' "$install_id"; }; set_installation_id() { :; }
    step_recorded_inputs() { printf 'recorded'; }; add_ingress_overlay() { :; }
    write_certificates_report() { :; }
    rotate_confirm=""; rotate_finish=0; rotate_ca=installation
    ${args}
    command_ca_rotate`;

  async function inUse(): Promise<Installation> {
    const installation = await Installation.create("other");
    await installation.ok(`mkdir -p "$(routing_directory)" "$(routing_endpoint_directory)"
      renew_due_certificates >/dev/null
      cp "$(tls_directory)/ca.crt" "$(routing_endpoint_directory)/ca.crt"
      cp "$(tls_directory)/ca.crt" "$WORK/old-ca.crt"
      write_certificates_report() { :; }
      ${STAGED}`);
    await installation.calls();
    return installation;
  }

  const ROTATE = "write_certificates_report() { :; }\nrotate_authority installation";

  it("trusts the staged CA beside the old, reissues every server certificate from it, and leaves it alone trusted, in one run", async () => {
    const installation = await inUse();
    const output = await installation.ok(`${TRUST}\n${ROTATE}\ntrust_holds\nstaged_alone
      echo "phase=$(rotation_phase installation)"
      cmp -s "$(tls_directory)/ca.crt" "$(routing_endpoint_directory)/ca.crt" && echo endpoint-copy-current
      for name in $(internal_leaves); do
        leaf_spec "$name"
        openssl verify -CAfile "$WORK/old-ca.crt" "$leaf_directory/$name.crt" >/dev/null 2>&1 || echo "$name=refused-by-old"
      done
      archive=$(ls -d "$(tls_directory)"/archive/*/)
      cmp -s "$archive/previous.crt" "$WORK/old-ca.crt" && echo old-archived
      [[ -f "$archive/previous.key" && ! -e "$archive/ca.key" ]] && echo key-archived
      stat -c '%a' "$archive"`);
    expect(output).toContain("The new installation CA is in place beside the one in use.");
    expect(output).toContain("The new CA now signs.");
    expect(output).toMatch(
      /trust=1 ok\nstaged-alone\nphase=none\nendpoint-copy-current\npostgres=refused-by-old\nobject-storage=refused-by-old\nrouting=refused-by-old\nold-archived\nkey-archived\n700\n$/u,
    );
    // ca-rotate's phases, one after the other: the bundle given to every verifier the installation
    // controls; every server certificate reissued, then verified against the new CA alone; then the new
    // CA alone given to them.
    expect(await installation.calls()).toEqual([
      "recreate --no-deps --force-recreate api audit routing",
      "verify postgres against tls/ca.crt",
      "verify object-storage against tls/ca.crt",
      "verify routing against tls/ca.crt",
      "restart postgres",
      "verify postgres against tls/ca.crt",
      "restart object-storage",
      "verify object-storage against tls/ca.crt",
      "restart routing",
      "verify routing against tls/ca.crt",
      "verify postgres against rotation/ca.crt",
      "verify object-storage against rotation/ca.crt",
      "verify routing against rotation/ca.crt",
      "recreate --no-deps --force-recreate api audit routing",
      "verify postgres against tls/ca.crt",
      "verify object-storage against tls/ca.crt",
      "verify routing against tls/ca.crt",
    ]);
    // Done: run again, it changes nothing and restarts nothing.
    expect(await installation.ok(`${TRUST}\n${ROTATE}\ntrust_holds\nstaged_alone`)).toBe(
      "trust=1 ok\nstaged-alone\n",
    );
    expect(await installation.calls()).toEqual([]);
  });

  it.each([
    "ca-rotate:published",
    "ca-rotate:signer",
    "certificates:between",
    "ca-rotate:narrowed",
  ])("interrupted at %s, finishes with the same staged CA when run again", async (fault) => {
    const installation = await inUse();
    const interrupted = await installation.run(ROTATE, fault);
    expect(interrupted.signal, `${interrupted.stdout}\n${interrupted.stderr}`).toBe("SIGKILL");
    const held = await installation.ok(`${TRUST}
      trust_holds
      for name in $(internal_leaves); do leaf_spec "$name"; certificate_script resume "$leaf_directory" "$name" >/dev/null; done
      ${LEAVES}`);
    expect(held).toMatch(/trust=[12] ok\n/u);
    expect(held).not.toContain("MIXED");
    const finished = await installation.ok(
      `${TRUST}\n${ROTATE}\ntrust_holds\nstaged_alone\necho "phase=$(rotation_phase installation)"`,
    );
    expect(finished).toMatch(/trust=1 ok\nstaged-alone\nphase=none\n$/u);
  });

  it.each([
    ["begun", ""],
    ["reissued", "rotate_confirm=main"],
  ])("sets a ca-rotate %s aside, archived, since its new CA was on this host too", async (phase, confirm) => {
    const installation = await inUse();
    // A ca-rotate under way, begun before the rotation was staged.
    await installation.ok(`rm -f "$state_directory/rotate"\n${command("")}`);
    if (confirm) await installation.ok(command(confirm));
    const superseded = await installation.ok(
      `ca_spec installation; rotation_get next; cp "$(rotation_directory)/ca.crt" "$WORK/superseded.crt"
      printf 'started=2026-12-14T17:00:00Z\\nstaged=sha256:x\\n' >"$state_directory/rotate"
      echo "phase=$(rotation_phase installation)"`,
    );
    expect(superseded).toContain(`phase=${phase}`);
    await installation.calls();
    const output = await installation.ok(`${TRUST}\n${ROTATE}\ntrust_holds\nstaged_alone
      echo "phase=$(rotation_phase installation)"
      for name in $(internal_leaves); do
        leaf_spec "$name"
        openssl verify -CAfile "$WORK/superseded.crt" "$leaf_directory/$name.crt" >/dev/null 2>&1 || echo "$name=refused-by-superseded"
      done
      ls "$(tls_directory)/archive"`);
    expect(output).toContain(
      "The rotation of the installation CA that was under way is set aside, archived root-only in",
    );
    expect(output).toMatch(
      /trust=1 ok\nstaged-alone\nphase=none\npostgres=refused-by-superseded\nobject-storage=refused-by-superseded\nrouting=refused-by-superseded\n/u,
    );
    expect(output).toMatch(/\d{8}T\d{6}Z-superseded\n/u);
  });

  it("waits for a pending renewal, and says rotate, not ca-rotate, takes it on once it can be verified", async () => {
    const installation = await inUse();
    await installation.fake("unverifiable-postgres");
    await installation.ok("renew_leaf postgres || true");
    const refused = await installation.run(`${TRUST}\n${ROTATE}`);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(
      "the renewal of postgres is not verified yet (see above): the rotation waits until it is. Once its service is running and healthy, run ekklesia-install rotate --instance main again, which verifies it first.",
    );
    expect(refused.stderr).not.toContain("ca-rotate");
    // The old CA still signs, beside the new one in the trust.
    expect(
      await installation.ok(`${TRUST}\ntrust_holds\necho "phase=$(rotation_phase installation)"`),
    ).toBe("trust=2 ok\nphase=begun\n");
    // What the status says of it points to rotate as well.
    expect(await installation.ok('rotation_words "$(rotation_phase installation)"')).toContain(
      "run ekklesia-install rotate --instance <instance> again to finish it",
    );
    await installation.unfake("unverifiable-postgres");
    const finished = await installation.ok(`${TRUST}\n${ROTATE}\ntrust_holds\nstaged_alone`);
    expect(finished).toContain("postgres: its renewal is verified now");
    expect(finished).toMatch(/trust=1 ok\nstaged-alone\n$/u);
  });
});
