// The managed tunnel's work at Cloudflare (ADR 0109 §2, §4, §6, §7; slice S3c part 1), one phase per
// run of a short-lived container of the installation's own image. The installer starts it, passes
// the administrative token on standard input and nothing else secret, and does every local part
// itself: the fence and the clearance, the gate's configuration, the connector.
//
//   node cloudflare-tunnel.mjs <phase> --installation ID --account ID --zone ID --generation N
//       --ledger FILE [--staging DIRECTORY] [--new] [--fault POINT] [--] HOST_NAME...
//
//   check       read only: the zone belongs to the account, and every host name is in the zone (§2).
//   provision   check, then the generation's primary tunnel (§4, §7), its closed ingress, the catch-all
//               rule alone (§6 step 3), and the connector's token, written to the staging directory
//               (§3), for the installer to store.
//
// It prints one line per fact, in fixed words, and never a token, a response body or a header value.
// Exit 0 when the phase is done, 1 when it stopped (a refusal, drift, an ambiguous or unresolved
// outcome, a damaged ledger), 2 when it could not start (its arguments, its environment, the token).
//
// Every creation is recorded in the ledger before it is sent, and its id after it lands. A creation
// whose outcome is not known is never presumed absent: it stays unresolved, and is looked up again by
// every later run (ADR 0109 §7). Once a generation's primary tunnel is selected it never changes.

import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CloudflareError,
  createClient,
  forbiddenEnvironment,
  isAccountId,
  isHostName,
  isTunnelId,
  isZoneId,
  parseToken,
  sameRules,
  TOKEN_MAX_BYTES,
} from "./cloudflare-api.mjs";
import { API_PATH, ORIGIN, TRUST } from "./cloudflare-endpoint.mjs";
import {
  emptyGeneration,
  emptyLedger,
  isLedgerError,
  newNonce,
  readLedger,
  tunnelName,
  writeLedger,
} from "./cloudflare-ledger.mjs";

/** At most this many creation attempts per resource in one run (ADR 0109 §7). */
export const ATTEMPTS_PER_RUN = 3;
/** After an ambiguous creation, how many lookups, how far apart, before another attempt. */
export const LOOKUP_ROUNDS = 3;
export const LOOKUP_INTERVAL_MS = 2_000;
/**
 * A resource counts as created after its attempt's intent when Cloudflare's creation time is no
 * earlier than the intent, by the host's clock, less this allowance for the two clocks differing.
 */
export const CLOCK_SKEW_MS = 600_000;
/** The closed ingress: the catch-all alone, so nothing of the application is reachable (§6). */
export const CLOSED_RULES = Object.freeze([Object.freeze({ service: "http_status:404" })]);

/** A stop: the phase ends here, saying why in fixed words, having changed nothing it cannot record. */
export class Stop extends Error {
  constructor(message, kind = "stopped") {
    super(message);
    this.name = "Stop";
    this.kind = kind;
  }
}

function stopFrom(error) {
  if (error instanceof CloudflareError) return new Stop(error.message, error.kind);
  return error;
}

const moment = (date) => date.toISOString();

function createdAfter(createdAt, intended) {
  return Date.parse(createdAt) >= Date.parse(intended) - CLOCK_SKEW_MS;
}

/** A tunnel as an attempt expects it: its name, remotely managed, not deleted, made after its intent. */
function expectedTunnel(tunnel, attempt) {
  return (
    tunnel.name === attempt.name &&
    tunnel.configSource === "cloudflare" &&
    tunnel.deletedAt === null &&
    createdAfter(tunnel.createdAt, attempt.intended)
  );
}

// --- The zone (§2) -----------------------------------------------------------------------------------

/**
 * inZone <host name> <zone name>: judged label by label: the host name's last labels equal the zone's.
 * A string suffix is not enough: `evilexample.org` is not in `example.org`.
 */
export function inZone(hostname, zoneName) {
  const host = hostname.split(".");
  const zone = zoneName.split(".");
  if (host.length < zone.length) return false;
  return zone.every((label, i) => host[host.length - zone.length + i] === label);
}

/** checkZone: read only. The zone is the account's, and every host name is in it. */
export async function checkZone(client, { account, zone, hostnames }) {
  let found;
  try {
    found = await client.getZone(zone);
  } catch (error) {
    throw stopFrom(error);
  }
  if (found.id !== zone)
    throw new Stop("Cloudflare answered for another zone than the one asked.", "zone");
  if (found.account !== account) {
    throw new Stop(
      "the zone CLOUDFLARE_ZONE_ID names belongs to another account than CLOUDFLARE_ACCOUNT_ID.",
      "zone",
    );
  }
  if (!isHostName(found.name)) {
    throw new Stop("the zone's name is not a canonical host name.", "zone");
  }
  const outside = hostnames.filter((hostname) => !inZone(hostname, found.name));
  if (outside.length > 0) {
    throw new Stop(`not in the zone ${found.name}: ${outside.join(", ")}.`, "zone");
  }
  return { name: found.name };
}

// --- The primary tunnel (§4, §7) ---------------------------------------------------------------------

/**
 * A ledger held in memory for one phase, saved (atomically, synced) at every step that must be
 * recorded before the next one is taken.
 */
export function ledgerStore(file, ledger) {
  return {
    ledger,
    save: () => writeLedger(file, ledger),
  };
}

function currentGeneration(ledger, number) {
  const latest = ledger.generations.at(-1);
  if (latest && latest.generation === number) return { generation: latest, added: false };
  if (latest && latest.generation > number) {
    throw new Stop("the ledger records a later generation than the journal.", "ledger");
  }
  const generation = emptyGeneration(number);
  ledger.generations.push(generation);
  return { generation, added: true };
}

async function readBack(client, account, attempt) {
  try {
    return await client.getTunnel(account, attempt.id);
  } catch (error) {
    if (error instanceof CloudflareError && error.notFound) return null;
    throw stopFrom(error);
  }
}

/**
 * confirm: an attempt with an id, read back by that id. It must have the attempt's properties;
 * otherwise it is drift, which stops the run and is never repaired.
 */
async function confirm(client, store, account, attempt) {
  const remote = await readBack(client, account, attempt);
  if (remote === null || remote.id !== attempt.id || !expectedTunnel(remote, attempt)) {
    throw new Stop(
      `the tunnel ${attempt.id} (${attempt.name}) is gone or no longer as the installation made it: drift, which is never repaired or replaced.`,
      "drift",
    );
  }
  if (attempt.state !== "confirmed") {
    attempt.state = "confirmed";
    await store.save();
  }
}

/**
 * lookUp: an attempt whose outcome is not established, looked up by its exact name (ADR 0109 §7's
 * table). One match with the expected properties binds it, by id; none leaves it unresolved; more
 * than one is ambiguous and stops the run, selecting nothing. A match whose properties differ is
 * foreign, and never touched. Returns what it found, for the report.
 */
async function lookUp(client, store, { account, generation }, attempt) {
  let listed;
  try {
    listed = await client.listTunnels(account, attempt.name);
  } catch (error) {
    throw stopFrom(error);
  }
  const named = listed.filter((tunnel) => tunnel.name === attempt.name);
  const expected = named.filter((tunnel) => expectedTunnel(tunnel, attempt));
  const foreign = named.filter((tunnel) => !expectedTunnel(tunnel, attempt)).map((t) => t.id);
  if (expected.length > 1) {
    throw new Stop(
      `more than one tunnel carries the attempt ${attempt.name}'s marker (${expected.map((t) => t.id).join(", ")}): nothing is selected, adopted or deleted.`,
      "ambiguous",
    );
  }
  if (expected.length === 0) {
    if (attempt.state !== "unresolved") {
      attempt.state = "unresolved";
      await store.save();
    }
    return { found: false, foreign };
  }
  const [tunnel] = expected;
  const recorded = generation.tunnels.find((other) => other.id === tunnel.id);
  if (recorded && recorded !== attempt) {
    throw new Stop(`the tunnel ${tunnel.id} is already recorded for another attempt.`, "ambiguous");
  }
  attempt.id = tunnel.id;
  attempt.state = "created";
  await store.save();
  await confirm(client, store, account, attempt);
  return { found: true, foreign };
}

/** The earliest confirmed attempt becomes the primary, recorded before anything is done with it. */
async function selectPrimary(store, generation) {
  if (generation.primary !== null) return;
  const earliest = generation.tunnels.find((attempt) => attempt.state === "confirmed");
  if (!earliest) return;
  generation.primary = earliest.nonce;
  await store.save();
}

function outstanding(attempt) {
  return (
    attempt.state === "intended" || attempt.state === "unresolved" || attempt.state === "created"
  );
}

/**
 * ensurePrimary: the generation's primary tunnel, made or found (ADR 0109 §6 step 2, §7).
 *   - A primary already recorded is read back by id; it must still be as made, or the run stops as
 *     drift. No new attempt is made, and no spare is ever promoted in its place.
 *   - Unresolved attempts are looked up again. Found, each is bound and confirmed: the earliest becomes
 *     the primary when there is none, and the others are spares.
 *   - Otherwise a new attempt: recorded, created, its id recorded, read back, selected. An ambiguous
 *     creation is looked up, within bounds, and stays unresolved if not found. At most
 *     ATTEMPTS_PER_RUN attempts in one run.
 * Returns the primary attempt, the spares, and the unresolved attempts and foreign tunnels seen.
 */
export async function ensurePrimary(
  client,
  store,
  {
    installation,
    account,
    generation: number,
    random,
    wallClock = () => new Date(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fault = () => {},
  },
) {
  const { generation, added } = currentGeneration(store.ledger, number);
  if (added) await store.save();
  const context = { account, generation };
  const foreign = new Set();
  const note = (result) => {
    for (const id of result.foreign) foreign.add(id);
  };

  // Whatever an earlier run left: ids recorded but not read back, and outcomes not established.
  for (const attempt of generation.tunnels) {
    if (attempt.state === "created") await confirm(client, store, account, attempt);
  }
  if (generation.primary !== null) {
    const primary = generation.tunnels.find((attempt) => attempt.nonce === generation.primary);
    if (primary.state === "removed") {
      throw new Stop(
        "this generation's tunnel was removed: only tunnel-provision makes another.",
        "removed",
      );
    }
    await confirm(client, store, account, primary);
  }
  for (const attempt of generation.tunnels) {
    if (attempt.state === "intended" || attempt.state === "unresolved") {
      note(await lookUp(client, store, context, attempt));
    }
  }
  await selectPrimary(store, generation);

  for (let made = 0; generation.primary === null && made < ATTEMPTS_PER_RUN; made += 1) {
    const nonce = newNonce(random);
    const attempt = {
      nonce,
      name: tunnelName(installation, nonce),
      intended: moment(wallClock()),
      state: "intended",
      id: null,
    };
    generation.tunnels.push(attempt);
    await store.save();
    fault("tunnel:intended");
    let created;
    try {
      created = await client.createTunnel(account, attempt.name);
    } catch (error) {
      if (!(error instanceof CloudflareError)) throw error;
      if (error.applied === "no") {
        attempt.state = "refused";
        await store.save();
        throw stopFrom(error);
      }
      attempt.state = "unresolved";
      await store.save();
      fault("tunnel:ambiguous");
      for (let round = 0; round < LOOKUP_ROUNDS && attempt.state === "unresolved"; round += 1) {
        await sleep(LOOKUP_INTERVAL_MS);
        note(await lookUp(client, store, context, attempt));
      }
      await selectPrimary(store, generation);
      continue;
    }
    fault("tunnel:answered");
    if (!isTunnelId(created.id) || generation.tunnels.some((other) => other.id === created.id)) {
      attempt.state = "unresolved";
      await store.save();
      throw new Stop(
        "Cloudflare's answer to the tunnel's creation named no new tunnel.",
        "ambiguous",
      );
    }
    attempt.id = created.id;
    attempt.state = "created";
    await store.save();
    fault("tunnel:created");
    await confirm(client, store, account, attempt);
    await selectPrimary(store, generation);
    fault("tunnel:primary");
  }

  const unresolved = generation.tunnels.filter(outstanding).map((attempt) => attempt.name);
  if (generation.primary === null) {
    throw new Stop(
      `no tunnel was made within ${ATTEMPTS_PER_RUN} attempts; unresolved: ${unresolved.join(", ") || "none"}. Run again: every unresolved attempt is looked up again.`,
      "unresolved",
    );
  }
  const primary = generation.tunnels.find((attempt) => attempt.nonce === generation.primary);
  const spares = generation.tunnels.filter(
    (attempt) => attempt.state === "confirmed" && attempt !== primary,
  );
  return { primary, spares, unresolved, foreign: [...foreign] };
}

// --- The ingress (§6) --------------------------------------------------------------------------------

/**
 * writeIngress: replaces the primary's ingress with the target rules, only while the remote
 * configuration still equals what the ledger expects, read just before (ADR 0109 §6). A write whose
 * outcome is not known is read back: the new rules mean it took effect; the old ones, that it is
 * written again; anything else is drift, refused and never overwritten.
 */
export async function writeIngress(
  client,
  store,
  { account, generation, target, fault = () => {} },
) {
  const primary = generation.tunnels.find((attempt) => attempt.nonce === generation.primary);
  if (primary?.state !== "confirmed") {
    throw new Stop("the generation has no primary tunnel to configure.", "stopped");
  }
  const read = async () => {
    try {
      const remote = await client.getConfiguration(account, primary.id);
      if (remote.otherSettings) {
        throw new Stop(
          "the tunnel's configuration holds settings the installation never wrote: drift, which is never overwritten.",
          "drift",
        );
      }
      return remote;
    } catch (error) {
      throw stopFrom(error);
    }
  };
  const drift = () =>
    new Stop(
      "the tunnel's ingress is not what the installation last wrote: drift, which is never overwritten.",
      "drift",
    );

  for (let round = 0; round < ATTEMPTS_PER_RUN; round += 1) {
    const remote = await read();
    const recorded = generation.ingress;
    let current = null;
    if (recorded !== null && recorded.state === "confirmed") {
      current = recorded.rules;
      if (
        recorded.version !== null &&
        remote.version !== null &&
        remote.version !== recorded.version
      ) {
        throw drift();
      }
    } else if (recorded !== null) {
      // An earlier write whose outcome was not established.
      if (sameRules(remote.rules, recorded.rules)) {
        generation.ingress = {
          state: "confirmed",
          rules: recorded.rules,
          previous: null,
          version: remote.version,
        };
        await store.save();
        current = recorded.rules;
      } else if (sameRules(remote.rules, recorded.previous)) {
        current = recorded.previous;
      } else {
        throw drift();
      }
    }
    if (!sameRules(remote.rules, current)) throw drift();
    if (generation.ingress?.state === "confirmed" && sameRules(current, target)) {
      return { changed: false, version: generation.ingress.version };
    }
    generation.ingress = {
      state: "intended",
      rules: structuredClone(target),
      previous: current === null ? null : structuredClone(current),
      version: null,
    };
    await store.save();
    fault("ingress:intended");
    try {
      await client.putConfiguration(account, primary.id, structuredClone(target));
    } catch (error) {
      if (!(error instanceof CloudflareError)) throw error;
      if (error.applied === "no") throw stopFrom(error);
      fault("ingress:ambiguous");
      continue; // read back in the next round
    }
    fault("ingress:answered");
    const back = await read();
    if (!sameRules(back.rules, target)) throw drift();
    generation.ingress = {
      state: "confirmed",
      rules: structuredClone(target),
      previous: null,
      version: back.version,
    };
    await store.save();
    return { changed: true, version: back.version };
  }
  throw new Stop(
    "the tunnel's ingress could not be written within its bound; run again.",
    "unresolved",
  );
}

// --- The connector's token (§3) ----------------------------------------------------------------------

/**
 * storeConnectorToken: fetched from the token endpoint and written atomically into the staging
 * directory (root-only, which this checks): a temporary name, mode 400, synced, renamed to `token`,
 * the directory synced. The installer then moves it to C1's token file. It never passes through
 * standard output, a log or an error.
 */
export async function storeConnectorToken(client, { account, tunnel, staging }) {
  const status = await fs.lstat(staging);
  if (!status.isDirectory() || (status.mode & 0o077) !== 0) {
    throw new Stop("the staging directory is not a directory of its owner's alone.", "stopped");
  }
  let token;
  try {
    token = await client.getConnectorToken(account, tunnel);
  } catch (error) {
    throw stopFrom(error);
  }
  const temporary = path.join(staging, "token.next");
  await fs.rm(temporary, { force: true });
  const handle = await fs.open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o400,
  );
  try {
    await handle.writeFile(`${token}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temporary, path.join(staging, "token"));
  const directory = await fs.open(staging, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

// --- The phases --------------------------------------------------------------------------------------

export const PHASES = Object.freeze(["check", "provision"]);

/** parseArguments: the phase and its options, or null when they are not exactly valid. */
export function parseArguments(argv) {
  const [phase, ...rest] = argv;
  if (!PHASES.includes(phase)) return null;
  const options = { phase, hostnames: [], fresh: false, fault: null, staging: null };
  for (let i = 0; i < rest.length; i += 1) {
    const argument = rest[i];
    if (argument === "--") {
      options.hostnames.push(...rest.slice(i + 1));
      break;
    }
    if (argument === "--new") {
      options.fresh = true;
      continue;
    }
    const value = rest[i + 1];
    if (value === undefined) return null;
    i += 1;
    switch (argument) {
      case "--installation":
        options.installation = value;
        break;
      case "--account":
        options.account = value;
        break;
      case "--zone":
        options.zone = value;
        break;
      case "--generation":
        options.generation = /^[1-9][0-9]{0,8}$/u.test(value) ? Number(value) : null;
        break;
      case "--ledger":
        options.ledger = value;
        break;
      case "--staging":
        options.staging = value;
        break;
      case "--fault":
        options.fault = value;
        break;
      default:
        return null;
    }
  }
  const valid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
      options.installation ?? "",
    ) &&
    isAccountId(options.account) &&
    isZoneId(options.zone) &&
    Number.isInteger(options.generation) &&
    typeof options.ledger === "string" &&
    path.isAbsolute(options.ledger) &&
    options.hostnames.length > 0 &&
    options.hostnames.every(isHostName) &&
    new Set(options.hostnames).size === options.hostnames.length &&
    (options.phase !== "provision" ||
      (typeof options.staging === "string" && path.isAbsolute(options.staging)));
  return valid ? options : null;
}

/** loadLedger: the phase's ledger, which must exist unless this run is told it may make it. */
export async function loadLedger(options) {
  const expected = {
    installation: options.installation,
    account: options.account,
    zone: options.zone,
  };
  let ledger;
  try {
    ledger = await readLedger(options.ledger, expected);
  } catch (error) {
    if (isLedgerError(error)) {
      throw new Stop(
        `the tunnel's Cloudflare ledger is damaged or not this installation's (${error.message}): nothing is changed at Cloudflare.`,
        "ledger",
      );
    }
    throw error;
  }
  if (ledger === null) {
    if (!options.fresh) {
      throw new Stop(
        "the tunnel's Cloudflare ledger is missing: nothing is changed at Cloudflare.",
        "ledger",
      );
    }
    ledger = emptyLedger(expected);
  }
  return ledgerStore(options.ledger, ledger);
}

/**
 * runPhase: one phase, against the given client. Prints its facts through `say`. Returns normally
 * when done; throws a Stop when it stopped.
 */
export async function runPhase(options, client, { say, ...hooks }) {
  const zone = await checkZone(client, options);
  say(`zone ${zone.name}: the account's, and every host name is in it`);
  if (options.phase === "check") return;

  const store = await loadLedger(options);
  const provisioned = await ensurePrimary(client, store, { ...options, ...hooks });
  say(`tunnel ${provisioned.primary.id} ${provisioned.primary.name}: the primary`);
  for (const spare of provisioned.spares) say(`tunnel ${spare.id} ${spare.name}: a spare`);
  for (const name of provisioned.unresolved) say(`attempt ${name}: unresolved`);
  for (const id of provisioned.foreign) say(`tunnel ${id}: foreign, never touched`);

  // Provisioning writes the closed ingress, and nothing else: an ingress that publication has opened,
  // or has begun to open, is only checked here, never closed or reopened by this phase.
  const generation = store.ledger.generations.at(-1);
  const opened = generation.ingress !== null && !sameRules(generation.ingress.rules, CLOSED_RULES);
  if (opened && generation.ingress.state === "confirmed") {
    await writeIngress(client, store, {
      account: options.account,
      generation,
      target: generation.ingress.rules,
      fault: hooks.fault,
    });
    say("ingress: opened at publish, as the installation wrote it");
  } else if (opened) {
    say("ingress: its opening at publish was interrupted, and is left for publish");
  } else {
    await writeIngress(client, store, {
      account: options.account,
      generation,
      target: CLOSED_RULES,
      fault: hooks.fault,
    });
    say("ingress: closed, the catch-all rule alone");
  }
  await storeConnectorToken(client, {
    account: options.account,
    tunnel: provisioned.primary.id,
    staging: options.staging,
  });
  say("connector token: written to the staging directory");
}

async function readStandardInput(limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function main(argv) {
  const say = (line) => process.stdout.write(`${line}\n`);
  const forbidden = forbiddenEnvironment(process.env);
  if (forbidden.length > 0) {
    say(
      `refused: ${forbidden.join(", ")} set in the environment, which could change where requests go or what they trust.`,
    );
    return 2;
  }
  const options = parseArguments(argv);
  if (options === null) {
    say("refused: the arguments are not exactly what this client takes.");
    return 2;
  }
  const token = parseToken(await readStandardInput(TOKEN_MAX_BYTES + 1));
  if (token === null) {
    say("refused: standard input did not hold one administrative token.");
    return 2;
  }
  const client = createClient({ token, origin: ORIGIN, apiPath: API_PATH, trust: TRUST });
  const fault = (point) => {
    if (options.fault === point) process.kill(process.pid, "SIGKILL");
  };
  try {
    await runPhase(options, client, { say, fault });
    return 0;
  } catch (error) {
    if (error instanceof Stop) {
      say(`stopped (${error.kind}): ${error.message}`);
      return 1;
    }
    say("stopped (failed): the client failed unexpectedly.");
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
