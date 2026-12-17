// The managed tunnel's work at Cloudflare (ADR 0109 §2, §4, §6, §7; slice S3c part 1), one phase per
// run of a short-lived container of the installation's own image. The installer starts it, passes
// the administrative token on standard input and nothing else secret, and does every local part
// itself: the fence and the clearance, the gate's configuration, the connector.
//
//   node cloudflare-tunnel.mjs <phase> --installation ID --account ID --zone ID --generation N
//       --ledger FILE [--staging DIRECTORY] [--connector ID] [--new] [--fault POINT] [--] HOST_NAME...
//
//   check       read only: the zone belongs to the account, and every host name is in the zone (§2).
//   provision   check, then the generation's primary tunnel (§4, §7), its closed ingress, the catch-all
//               rule alone (§6 step 3), and the connector's token, written to the staging directory
//               (§3), for the installer to store. A new generation only once every earlier one's
//               tunnels and records are confirmed removed (§8, reprovisioning).
//   publish     check, then the primary read back, the connections endpoint showing exactly the
//               installation's connector (--connector, §9), the ingress opened, one rule per host name
//               then the catch-all (§6 publish step 3), and one proxied CNAME per host name, each after
//               the exposure checks (§6 publish step 4). Run again, it reads everything back.
//   status      the ledger alone, with no token and no remote call: what is made and published, for a
//               run without the token to report (§6, "Runs without the token").
//   unpublish   check, then §8's removal steps 2 and 3 for every generation the ledger records: each
//               primary's ingress closed to the catch-all rule, then every record the installation
//               made deleted by id, after reading it back. Once the installer has closed the path
//               locally (step 1); before it removes its connector (step 4).
//   remove      check, then §8's steps 5 to 7: no connector listed for any tunnel made (a bounded
//               wait; one that remains stops removal, and is never disconnected), every tunnel made
//               deleted by id, and every unresolved attempt looked up again. Done only when the ledger
//               holds nothing that is not confirmed removed.
//   inventory   the ledger alone, with no token and no remote call: everything made and not removed,
//               and every unresolved attempt, by id and name, with the latest primary's name, which
//               tunnel-remove, tunnel-provision and discard take as their confirmation: what they list
//               before it, and what discard's cleanup record holds (§8).
//   verify      the ledger alone, with no token, no remote call and no host name: whether it is one
//               tunnel-provision can work from with the journal's generation, for a backup to hold and
//               a takeover to put back (ADR 0123 §2, §3).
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
  recordComment,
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
  // A new generation is made only once every earlier one is taken down (ADR 0109 §8, reprovisioning;
  // Joey's C2-1): a tunnel or record made and not confirmed removed stops it. Unresolved attempts stay,
  // and every removal looks them up again.
  const left = ledger.generations.flatMap((earlier) =>
    [...earlier.tunnels, ...earlier.records].filter(
      (attempt) => attempt.state === "created" || attempt.state === "confirmed",
    ),
  );
  if (left.length > 0) {
    throw new Stop(
      `an earlier generation still has ${left.length} resource(s) at Cloudflare that are not confirmed removed: a new generation is made only once they are (tunnel-provision takes them down first).`,
      "earlier",
    );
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

// --- Publication (§6 step publish, §9) -----------------------------------------------------------------

/** Where each host name's rule points: the exposure gate, over verified HTTPS (D2.1, §8). */
export const GATE_SERVICE = "https://tunnel-gate:8443";
/** The installation's internal CA, mounted read-only into the connector (ADR 0104 §7). */
export const CA_POOL = "/etc/ekklesia/ca.crt";

/**
 * openRules <host names>: the published ingress: one rule per host name, to the gate, verifying the
 * routing hop's certificate for that name against the installation's CA, then the catch-all.
 */
export function openRules(hostnames) {
  return [
    ...hostnames.map((hostname) => ({
      hostname,
      service: GATE_SERVICE,
      originRequest: { originServerName: hostname, caPool: CA_POOL, noTLSVerify: false },
    })),
    ...CLOSED_RULES.map((rule) => ({ ...rule })),
  ];
}

/** The target of every record: the primary tunnel (§4). */
export const recordTarget = (tunnel) => `${tunnel}.cfargotunnel.com`;

function expectedRecord(record, attempt, target) {
  return (
    record.name === attempt.hostname &&
    record.type === "CNAME" &&
    record.content === target &&
    record.proxied === true &&
    record.comment === attempt.comment
  );
}

/** The generation's primary, read back: the tunnel step must have provisioned it. */
async function recordedPrimary(client, store, { account, generation: number }) {
  const generation = store.ledger.generations.at(-1);
  if (!generation || generation.generation !== number || generation.primary === null) {
    throw new Stop("this generation's tunnel is not provisioned: nothing is published.", "stopped");
  }
  if (store.ledger.generations.some((other) => other.generation > number)) {
    throw new Stop("the ledger records a later generation than the journal.", "ledger");
  }
  const primary = generation.tunnels.find((attempt) => attempt.nonce === generation.primary);
  if (primary.state === "removed") {
    throw new Stop(
      "this generation's tunnel was removed: only tunnel-provision makes another.",
      "removed",
    );
  }
  await confirm(client, store, account, primary);
  return { generation, primary };
}

/**
 * checkConnectors: Cloudflare's connections endpoint lists exactly the installation's connector, the
 * one its local readiness reports (§9). Another is an unexpected replica: publication is refused while
 * one is present, and it is never disconnected automatically.
 */
export async function checkConnectors(client, { account, tunnel, connector }) {
  let listed;
  try {
    listed = await client.listConnections(account, tunnel);
  } catch (error) {
    throw stopFrom(error);
  }
  const others = new Set(listed.filter((c) => c.id !== connector).map((c) => c.id));
  for (const listedConnector of listed) {
    for (const connection of listedConnector.connections) {
      if (connection.client !== null && connection.client !== connector)
        others.add(connection.client);
    }
  }
  if (others.size > 0) {
    throw new Stop(
      `another connector than the installation's is connected to the tunnel (${[...others].join(", ")}): an unexpected replica. Nothing is published while one is, and it is never disconnected automatically (deploy/README.md, "A tunnel the installer makes").`,
      "replica",
    );
  }
  if (!listed.some((c) => c.id === connector)) {
    throw new Stop(
      `the installation's connector (${connector}) is not connected to Cloudflare yet: nothing is published.`,
      "connector",
    );
  }
}

async function recordsAt(client, zone, name) {
  try {
    return (await client.listRecords(zone, name)).filter((record) => record.name === name);
  } catch (error) {
    throw stopFrom(error);
  }
}

/** Wildcards that cover the host name, within the zone: reported, never changed (§6). */
async function coveringWildcards(client, zone, zoneName, hostname) {
  const labels = hostname.split(".");
  const found = [];
  for (let i = 1; i < labels.length; i += 1) {
    const parent = labels.slice(i).join(".");
    if (!inZone(parent, zoneName)) break;
    for (const record of await recordsAt(client, zone, `*.${parent}`)) found.push(record.name);
  }
  return [...new Set(found)];
}

async function readRecord(client, zone, id) {
  try {
    return await client.getRecord(zone, id);
  } catch (error) {
    if (error instanceof CloudflareError && error.notFound) return null;
    throw stopFrom(error);
  }
}

async function confirmRecord(client, store, zone, attempt, target) {
  const remote = await readRecord(client, zone, attempt.id);
  if (remote === null || remote.id !== attempt.id || !expectedRecord(remote, attempt, target)) {
    throw new Stop(
      `the DNS record ${attempt.id} at ${attempt.hostname} is gone or no longer as the installation made it: drift, which is never repaired or replaced.`,
      "drift",
    );
  }
  if (attempt.state !== "confirmed") {
    attempt.state = "confirmed";
    await store.save();
  }
}

/**
 * exposure: every record at exactly the host name, of any type (§6's exposure checks). One that is an
 * outstanding attempt of the installation's, by its comment and every expected property, is bound to
 * it; anything else is refused, never overwritten or adopted. Returns the attempt bound, if any.
 */
async function exposure(client, store, { zone, hostname, generation, target }) {
  const outstanding = generation.records.filter(
    (attempt) =>
      attempt.hostname === hostname &&
      (attempt.state === "intended" || attempt.state === "unresolved"),
  );
  let bound = null;
  for (const record of await recordsAt(client, zone, hostname)) {
    const owners = outstanding.filter((attempt) => expectedRecord(record, attempt, target));
    const recorded = generation.records.some((attempt) => attempt.id === record.id);
    if (owners.length === 1 && !recorded && bound === null) {
      const [attempt] = owners;
      attempt.id = record.id;
      attempt.state = "created";
      await store.save();
      bound = attempt;
      continue;
    }
    throw new Stop(
      `a ${record.type} record already exists at ${hostname}, which the installation did not make: it is never overwritten or adopted. Nothing more is published.`,
      "exposure",
    );
  }
  return bound;
}

/**
 * publishRecord: one host name's record, made or found (§6 publish step 4, §7). A record the ledger
 * holds is read back. Otherwise the exposure checks run before each attempt; an attempt is recorded
 * before it is sent; an ambiguous one is looked up, within bounds, and stays unresolved if not found:
 * Cloudflare holds one CNAME per name, so another attempt cannot make a second record, and is refused
 * if the first lands in between, as anything at the name then is.
 */
async function publishRecord(client, store, context) {
  const { zone, hostname, generation, target, random, wallClock, sleep, fault } = context;
  const made = generation.records.find(
    (attempt) =>
      attempt.hostname === hostname &&
      (attempt.state === "created" || attempt.state === "confirmed"),
  );
  if (made) {
    await confirmRecord(client, store, zone, made, target);
    return;
  }
  for (let attempts = 0; attempts < ATTEMPTS_PER_RUN; attempts += 1) {
    const found = await exposure(client, store, context);
    if (found) {
      await confirmRecord(client, store, zone, found, target);
      return;
    }
    const nonce = newNonce(random);
    const attempt = {
      nonce,
      hostname,
      comment: recordComment(store.ledger.installation, nonce),
      intended: moment(wallClock()),
      state: "intended",
      id: null,
    };
    generation.records.push(attempt);
    await store.save();
    fault("record:intended");
    let created;
    try {
      created = await client.createRecord(zone, {
        name: hostname,
        type: "CNAME",
        content: target,
        proxied: true,
        comment: attempt.comment,
      });
    } catch (error) {
      if (!(error instanceof CloudflareError)) throw error;
      if (error.applied === "no") {
        attempt.state = "refused";
        await store.save();
        throw stopFrom(error);
      }
      attempt.state = "unresolved";
      await store.save();
      fault("record:ambiguous");
      for (let round = 0; round < LOOKUP_ROUNDS; round += 1) {
        await sleep(LOOKUP_INTERVAL_MS);
        const bound = await exposure(client, store, context);
        if (bound) {
          await confirmRecord(client, store, zone, bound, target);
          return;
        }
      }
      continue;
    }
    fault("record:answered");
    if (generation.records.some((other) => other.id === created.id)) {
      attempt.state = "unresolved";
      await store.save();
      throw new Stop(
        "Cloudflare's answer to the record's creation named no new record.",
        "ambiguous",
      );
    }
    attempt.id = created.id;
    attempt.state = "created";
    await store.save();
    fault("record:created");
    await confirmRecord(client, store, zone, attempt, target);
    return;
  }
  throw new Stop(
    `no record was made at ${hostname} within ${ATTEMPTS_PER_RUN} attempts; the next run looks each one up again.`,
    "unresolved",
  );
}

/**
 * publish: the publication of §6, after `provision`. Revalidated first: the zone (by runPhase), the
 * primary tunnel, its ingress, and the connectors. Then the ingress opened, and the records, one host
 * name at a time; each published host name is said as it is, so a stop leaves a partial publication
 * that is reported, and that the next run with the token resumes.
 */
export async function publish(client, store, options, { say, ...hooks }) {
  const { account, zone, hostnames, connector } = options;
  const { generation, primary } = await recordedPrimary(client, store, options);
  say(`tunnel ${primary.id} ${primary.name}: the primary, as made`);
  await checkConnectors(client, { account, tunnel: primary.id, connector });
  say(`connector ${connector}: the one connector Cloudflare lists`);
  const zoneName = options.zoneName;
  for (const hostname of hostnames) {
    for (const wildcard of await coveringWildcards(client, zone, zoneName, hostname)) {
      say(
        `wildcard ${wildcard}: covers ${hostname}, which resolves through it until the installation's own record exists, and again once it is removed; it is never changed`,
      );
    }
    const target = recordTarget(primary.id);
    if (!generation.records.some((a) => a.hostname === hostname && a.id !== null)) {
      await exposure(client, store, { zone, hostname, generation, target });
    }
  }
  const opened = await writeIngress(client, store, {
    account,
    generation,
    target: openRules(hostnames),
    fault: hooks.fault,
  });
  say(opened.changed ? "ingress: opened, one rule per host name" : "ingress: open, as written");
  let published = 0;
  for (const hostname of hostnames) {
    await publishRecord(client, store, {
      zone,
      hostname,
      generation,
      target: recordTarget(primary.id),
      random: hooks.random,
      wallClock: hooks.wallClock ?? (() => new Date()),
      sleep: hooks.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      fault: hooks.fault ?? (() => {}),
    });
    published += 1;
    say(`record ${hostname}: published (${published} of ${hostnames.length})`);
  }
  say(`published: ${published} of ${hostnames.length} host names`);
}

/**
 * status: what the ledger records for this generation, with no token and no remote call: whether the
 * tunnel is made, whether its ingress is open, and which host names have their record. A record that
 * was made (its id recorded) is published, whether or not a run read it back yet: it is public. One
 * whose creation's outcome is not known (sent, its answer lost or its run killed) may be: it is said
 * as such, never as absent, and counted as not published until a run with the token binds it.
 *
 * Only the ledger's own record of this generation says anything. A missing ledger is lost state, not
 * proof that nothing was made, and a ledger whose latest generation is another records nothing of this
 * one: both stop (ledger), and what is at Cloudflare is not known. `tunnel: not provisioned` is said
 * only when the ledger records this generation and no tunnel of it confirmed: nothing of it is routed.
 */
export function ledgerStatus(ledger, { generation: number, hostnames }) {
  if (ledger === null) {
    throw new Stop(
      "the tunnel's Cloudflare ledger is missing, so what was made at Cloudflare is not known: a missing ledger is lost state, not proof that nothing was made.",
      "ledger",
    );
  }
  const generation = ledger.generations.at(-1);
  if (!generation || generation.generation !== number) {
    const latest = generation ? `generation ${generation.generation} last` : "no generation";
    throw new Stop(
      `the ledger records ${latest}, not generation ${number}, the journal's, so what this generation made at Cloudflare is not known.`,
      "ledger",
    );
  }
  if (generation.primary === null) return ["tunnel: not provisioned"];
  const primary = generation.tunnels.find((attempt) => attempt.nonce === generation.primary);
  const lines = [
    `tunnel ${primary.id}: ${primary.state === "removed" ? "removed" : "provisioned"}`,
  ];
  const ingress = generation.ingress;
  if (ingress === null || sameRules(ingress.rules, CLOSED_RULES)) {
    lines.push("ingress: closed");
  } else {
    lines.push(
      ingress.state === "confirmed" ? "ingress: open" : "ingress: its opening interrupted",
    );
  }
  let published = 0;
  for (const hostname of hostnames) {
    const attempts = generation.records.filter((attempt) => attempt.hostname === hostname);
    if (attempts.some((a) => a.state === "created" || a.state === "confirmed")) {
      published += 1;
      lines.push(`record ${hostname}: published`);
    } else if (attempts.some((a) => a.state === "intended" || a.state === "unresolved")) {
      lines.push(`record ${hostname}: its creation's outcome not known yet`);
    } else {
      lines.push(`record ${hostname}: not published`);
    }
  }
  lines.push(`published: ${published} of ${hostnames.length} host names`);
  return lines;
}

// --- Removal (§8) -------------------------------------------------------------------------------------

/** How long `remove` waits for Cloudflare to list no connector, after the installer stopped its own. */
export const CONNECTORS_GONE_WAIT_MS = 30_000;
export const CONNECTORS_POLL_MS = 2_000;

/** What removal reports: confirmed removed, left (drift, refused), and still unresolved (§1, §8). */
function removalReport() {
  return { removed: [], remains: [], unresolved: [] };
}

function tunnelLabel(attempt) {
  return `tunnel ${attempt.id ?? "(no id)"} ${attempt.name}`;
}

function recordLabel(attempt) {
  return `record ${attempt.id ?? "(no id)"} at ${attempt.hostname}`;
}

/** The generation's primary attempt, when it has one. */
function primaryOf(generation) {
  if (generation.primary === null) return null;
  return generation.tunnels.find((attempt) => attempt.nonce === generation.primary) ?? null;
}

/**
 * deleteBounded: a deletion by id, of a resource just read back (`remote`). Every attempt is checked
 * first, the retries after a lost answer included: `drift(resource)` names why the resource read last
 * is no longer as the installation made it, or is null. Drift is never deleted (§8): the deletion stops
 * there, and the resource stays. Gone (or, for a tunnel, marked deleted) is removed; an answer that was
 * lost is read back, and the deletion retried within ATTEMPTS_PER_RUN (§8, "Ambiguous outcomes").
 * `read` returns null when the resource is gone. The outcome: `removed`, `drift` with its reason, or
 * `remains`, still there after every attempt.
 */
async function deleteBounded(store, attempt, { remote, read, remove, gone, drift, fault, point }) {
  let current = remote;
  for (let round = 0; round < ATTEMPTS_PER_RUN; round += 1) {
    const reason = await drift(current);
    if (reason !== null) return { outcome: "drift", reason };
    if (round === 0) fault(`${point}:intended`);
    try {
      await remove();
    } catch (error) {
      if (!(error instanceof CloudflareError)) throw error;
      if (error.notFound) {
        // Already gone: read back below.
      } else if (error.applied === "no") {
        throw stopFrom(error);
      }
    }
    fault(`${point}:answered`);
    current = await read();
    if (current === null || gone(current)) {
      attempt.state = "removed";
      await store.save();
      fault(`${point}:removed`);
      return { outcome: "removed" };
    }
  }
  return { outcome: "remains" };
}

/** reportDeletion: deleteBounded's outcome, in the report and said. */
function reportDeletion(report, say, label, { outcome, reason }) {
  if (outcome === "removed") {
    report.removed.push(label);
    say(`${label}: deleted`);
  } else if (outcome === "drift") {
    report.remains.push(`${label}: ${reason}, so it was not deleted`);
    say(`${label}: left as it is (drift)`);
  } else {
    report.remains.push(`${label}: still there after ${ATTEMPTS_PER_RUN} deletions`);
    say(`${label}: still there`);
  }
}

/** The reason a resource read back is not as the installation made it. */
const CHANGED = "no longer as the installation made it (drift)";

/**
 * unpublish: §8 steps 2 and 3, for every generation the ledger records: each primary's ingress closed
 * to the catch-all rule alone, read back; then every record the installation made deleted by id, each
 * first read back with its expected properties. A record whose creation's outcome is unknown is looked
 * up again by its comment, and deleted once bound. A resource no longer as the installation made it is
 * never deleted: removal goes on with the others, and reports it. An ingress left as it is (drift)
 * keeps its tunnel too: `remove` deletes a primary only once its ingress is confirmed closed (§8).
 * Nothing is ever disconnected.
 *
 * A primary already removed took its ingress with it, so only its ingress is skipped: the records made
 * for it can outlive it (one unresolved, or still there, when the tunnel was deleted), and every run
 * reconciles them again, by the primary's id the ledger keeps.
 */
export async function unpublish(client, store, options, { say, fault = () => {} }) {
  const { account, zone } = options;
  const report = removalReport();
  for (const generation of store.ledger.generations) {
    const primary = primaryOf(generation);
    // No primary, no record: a generation's records are made only for its primary (the ledger's check).
    if (primary === null) continue;
    // 2. The ingress closed, read back, while the primary is there.
    const opened =
      generation.ingress !== null && !sameRules(generation.ingress.rules, CLOSED_RULES);
    if (primary.state !== "removed" && (opened || generation.ingress?.state !== "confirmed")) {
      try {
        await confirm(client, store, account, primary);
        await writeIngress(client, store, {
          account,
          generation,
          target: CLOSED_RULES,
          fault,
        });
        say(`ingress of ${tunnelLabel(primary)}: closed, the catch-all rule alone`);
      } catch (error) {
        if (!(error instanceof Stop) || error.kind !== "drift") throw error;
        report.remains.push(
          `ingress of ${tunnelLabel(primary)}: ${error.message} The tunnel is kept, not deleted.`,
        );
        say(`ingress of ${tunnelLabel(primary)}: left as it is (drift)`);
      }
    }
    // 3. The records, by id.
    const target = recordTarget(primary.id);
    for (const attempt of generation.records) {
      if (attempt.state === "intended" || attempt.state === "unresolved") {
        const bound = await bindRecordAttempt(client, store, { zone, generation, attempt, target });
        if (!bound) {
          report.unresolved.push(`${recordLabel(attempt)} (comment ${attempt.comment})`);
          continue;
        }
      }
      if (attempt.state !== "created" && attempt.state !== "confirmed") continue;
      const remote = await readRecord(client, zone, attempt.id);
      if (remote === null) {
        attempt.state = "removed";
        await store.save();
        report.removed.push(`${recordLabel(attempt)} (already gone)`);
        say(`${recordLabel(attempt)}: already gone`);
        continue;
      }
      const outcome = await deleteBounded(store, attempt, {
        remote,
        read: () => readRecord(client, zone, attempt.id),
        remove: () => client.deleteRecord(zone, attempt.id),
        gone: () => false,
        drift: (record) => (expectedRecord(record, attempt, target) ? null : CHANGED),
        fault,
        point: "record-delete",
      });
      reportDeletion(report, say, recordLabel(attempt), outcome);
    }
  }
  return report;
}

/** bindRecordAttempt: an attempt whose outcome is unknown, looked up again by its exact marker. */
async function bindRecordAttempt(client, store, { zone, generation, attempt, target }) {
  const found = (await recordsAt(client, zone, attempt.hostname)).filter((record) =>
    expectedRecord(record, attempt, target),
  );
  if (found.length > 1) {
    throw new Stop(
      `more than one record carries the attempt at ${attempt.hostname}'s marker: nothing is selected, adopted or deleted.`,
      "ambiguous",
    );
  }
  if (found.length === 0) {
    if (attempt.state !== "unresolved") {
      attempt.state = "unresolved";
      await store.save();
    }
    return false;
  }
  const [record] = found;
  if (generation.records.some((other) => other !== attempt && other.id === record.id)) {
    throw new Stop(`the record ${record.id} is already recorded for another attempt.`, "ambiguous");
  }
  attempt.id = record.id;
  attempt.state = "created";
  await store.save();
  return true;
}

/**
 * ingressDrift: why a primary's ingress is not as `unpublish` leaves it, or null when it is: the
 * ledger's confirmed closed ingress, and the tunnel's configuration read back equal to it (the closed
 * rules, the version written, nothing else). A tunnel whose ingress drifted is kept, so the drift is
 * never deleted with it (§8), and removal stays incomplete until a later run closes it.
 */
async function ingressDrift(client, account, generation) {
  const recorded = generation.ingress;
  if (recorded?.state !== "confirmed" || !sameRules(recorded.rules, CLOSED_RULES)) {
    return "its ingress was not confirmed closed (drift, reported when the routes were closed)";
  }
  let remote;
  try {
    remote = await client.getConfiguration(account, primaryOf(generation).id);
  } catch (error) {
    throw stopFrom(error);
  }
  if (
    remote.otherSettings ||
    !sameRules(remote.rules, CLOSED_RULES) ||
    (recorded.version !== null && remote.version !== null && remote.version !== recorded.version)
  ) {
    return "its ingress is no longer the closed one the installation wrote (drift)";
  }
  return null;
}

/**
 * removeTunnels: §8 steps 5 to 7, once the installer stopped and removed its own connector. The
 * connections endpoint must list no connector for any tunnel the installation made, within a bounded
 * wait; one that remains, a replica the installation did not start included, stops removal before any
 * tunnel is deleted, and is reported, never disconnected. Then every tunnel made, the primaries and the
 * spares of every generation, deleted by id and read back, except one no longer as the installation
 * made it, or a primary whose ingress drifted (ingressDrift): those are kept, and reported. Then every
 * attempt still unresolved looked up again: found, it is removed too; otherwise it stays in the ledger,
 * and is reported.
 */
export async function removeTunnels(client, store, options, hooks) {
  const { account } = options;
  const { say, fault = () => {} } = hooks;
  const sleep = hooks.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = hooks.now ?? (() => Date.now());
  const report = removalReport();
  // Attempts whose outcome is unknown, looked up first: a tunnel found is deleted with the others.
  for (const generation of store.ledger.generations) {
    for (const attempt of generation.tunnels) {
      if (attempt.state !== "intended" && attempt.state !== "unresolved") continue;
      const { found } = await lookUp(client, store, { account, generation }, attempt);
      if (!found) report.unresolved.push(`tunnel attempt ${attempt.name}`);
    }
  }
  const generationOf = new Map();
  const made = store.ledger.generations.flatMap((generation) => {
    const tunnels = generation.tunnels.filter(
      (a) => a.state === "created" || a.state === "confirmed",
    );
    for (const attempt of tunnels) generationOf.set(attempt, generation);
    return tunnels;
  });
  // 5. No connector, within the bound.
  const deadline = now() + CONNECTORS_GONE_WAIT_MS;
  for (;;) {
    const connected = [];
    for (const attempt of made) {
      let listed;
      try {
        listed = await client.listConnections(account, attempt.id);
      } catch (error) {
        if (error instanceof CloudflareError && error.notFound) continue;
        throw stopFrom(error);
      }
      for (const connector of listed) connected.push(`${connector.id} on ${tunnelLabel(attempt)}`);
    }
    if (connected.length === 0) break;
    if (now() >= deadline) {
      throw new Stop(
        `connectors are still connected (${connected.join("; ")}): no tunnel is deleted while one is, and none is ever disconnected by the installation. Stop them where they run, then run tunnel-remove again.`,
        "connectors",
      );
    }
    await sleep(CONNECTORS_POLL_MS);
  }
  say("connectors: none connected");
  // 6. The tunnels, by id.
  for (const attempt of made) {
    const remote = await readBack(client, account, attempt);
    if (remote === null || remote.deletedAt !== null) {
      attempt.state = "removed";
      await store.save();
      report.removed.push(`${tunnelLabel(attempt)} (already gone)`);
      say(`${tunnelLabel(attempt)}: already gone`);
      continue;
    }
    const generation = generationOf.get(attempt);
    const primary = primaryOf(generation) === attempt;
    const outcome = await deleteBounded(store, attempt, {
      remote,
      read: () => readBack(client, account, attempt),
      remove: () => client.deleteTunnel(account, attempt.id),
      gone: (back) => back.deletedAt !== null,
      // The tunnel as made, and a primary's ingress as unpublish closed it, before every attempt.
      drift: async (tunnel) => {
        if (tunnel.id !== attempt.id || !expectedTunnel(tunnel, attempt)) return CHANGED;
        return primary ? await ingressDrift(client, account, generation) : null;
      },
      fault,
      point: "tunnel-delete",
    });
    reportDeletion(report, say, tunnelLabel(attempt), outcome);
  }
  return report;
}

/** sayFindings: what a removal phase left, and what is unresolved, each on its own line. */
function sayFindings(say, report) {
  for (const line of report.remains) say(`remains: ${line}`);
  for (const line of report.unresolved)
    say(`unresolved: ${line}, which may still exist or appear later`);
}

/**
 * removalVerdict: complete only when the ledger holds nothing made that is not confirmed removed, no
 * attempt whose outcome is unknown, and this run found nothing left as it is or unresolved (§8, "The
 * report"), whatever earlier phases or runs did. A Stop otherwise, so the installer keeps the tunnel
 * `closing`, and the next run with the token resumes.
 */
function removalVerdict(say, ledger, report) {
  const left = inventory(ledger).filter((line) => line.startsWith("generation "));
  const findings = report.remains.length + report.unresolved.length;
  if (left.length > 0 || findings > 0) {
    throw new Stop(
      `removal is not complete: ${left.length} resource(s) or attempt(s) remain in the ledger, and this run left ${findings} as they are or unresolved (above). Nothing was disconnected or overwritten; run tunnel-remove again with the token.`,
      "incomplete",
    );
  }
  say("removal: complete, everything the installation made at Cloudflare is confirmed removed");
}

/**
 * verify: whether the ledger is a recovery state the installation's commands can work from with the
 * journal's generation (ADR 0123 §2, §3), with no token and no remote call: present (a missing ledger
 * is lost state, not proof that nothing was made), exactly its format and this installation's in this
 * account and zone (readLedger), and recording the journal's generation as its latest, or the one
 * before it: tunnel-provision binds a new generation in the journal before it records it here, and
 * records every creation before it is sent, so nothing of a generation the ledger does not record yet
 * was made. Anything else stops (ledger).
 */
export function verifyLedger(ledger, { generation: number }) {
  if (ledger === null) {
    throw new Stop(
      "the tunnel's Cloudflare ledger is missing: a missing ledger is lost state, not proof that nothing was made.",
      "ledger",
    );
  }
  const latest = ledger.generations.at(-1);
  if (!latest || (latest.generation !== number && latest.generation !== number - 1)) {
    const recorded = latest ? `generation ${latest.generation} last` : "no generation";
    throw new Stop(
      `the ledger records ${recorded}, not the journal's generation ${number} or the one before it.`,
      "ledger",
    );
  }
  return [
    `ledger: this installation's, its latest generation ${latest.generation}, the journal's ${number}`,
  ];
}

/**
 * inventory: everything the ledger records that removal would delete, or that is unresolved, by id
 * and name, with no token and no remote call: what `tunnel-remove` lists before its confirmation, and
 * what discard's cleanup record holds (§8). Resources already removed are left out.
 */
export function inventory(ledger) {
  if (ledger === null) return ["nothing recorded at Cloudflare"];
  const lines = [`account ${ledger.account}`, `zone ${ledger.zone}`];
  // The name the commands that delete at Cloudflare take as their confirmation: the latest primary's.
  const latest = ledger.generations
    .map(primaryOf)
    .filter((primary) => primary !== null)
    .at(-1);
  if (latest !== undefined) lines.push(`tunnel name ${latest.name}`);
  for (const generation of ledger.generations) {
    const primary = primaryOf(generation);
    for (const attempt of generation.tunnels) {
      const role = attempt === primary ? "primary" : "spare";
      if (attempt.state === "created" || attempt.state === "confirmed") {
        lines.push(
          `generation ${generation.generation}: tunnel ${attempt.id} ${attempt.name} (${role}, ${attempt.state === "confirmed" ? "confirmed" : "known"})`,
        );
      } else if (attempt.state === "intended" || attempt.state === "unresolved") {
        lines.push(
          `generation ${generation.generation}: tunnel attempt ${attempt.name} (unresolved: search for that name)`,
        );
      }
    }
    for (const attempt of generation.records) {
      if (attempt.state === "created" || attempt.state === "confirmed") {
        lines.push(
          `generation ${generation.generation}: record ${attempt.id} ${attempt.hostname} (${attempt.state === "confirmed" ? "confirmed" : "known"})`,
        );
      } else if (attempt.state === "intended" || attempt.state === "unresolved") {
        lines.push(
          `generation ${generation.generation}: record attempt at ${attempt.hostname} (unresolved: search for the comment ${attempt.comment})`,
        );
      }
    }
  }
  if (!lines.some((line) => line.startsWith("generation "))) {
    lines.push("nothing left at Cloudflare that the installation made");
  }
  return lines;
}

// --- The phases --------------------------------------------------------------------------------------

export const PHASES = Object.freeze([
  "check",
  "provision",
  "publish",
  "status",
  "unpublish",
  "remove",
  "inventory",
  "verify",
]);

/** parseArguments: the phase and its options, or null when they are not exactly valid. */
export function parseArguments(argv) {
  const [phase, ...rest] = argv;
  if (!PHASES.includes(phase)) return null;
  const options = {
    phase,
    hostnames: [],
    fresh: false,
    fault: null,
    staging: null,
    connector: null,
  };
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
      case "--connector":
        options.connector = value;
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
    // verify takes no host name: the ledger alone is read. Every other phase takes them.
    (options.phase === "verify") === (options.hostnames.length === 0) &&
    options.hostnames.every(isHostName) &&
    new Set(options.hostnames).size === options.hostnames.length &&
    (options.phase !== "provision" ||
      (typeof options.staging === "string" && path.isAbsolute(options.staging))) &&
    (options.phase === "provision" || !options.fresh) &&
    (options.phase === "publish" ? isTunnelId(options.connector) : options.connector === null);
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
  if (options.phase === "publish") {
    const store = await loadLedger({ ...options, fresh: false });
    await publish(client, store, { ...options, zoneName: zone.name }, { say, ...hooks });
    return;
  }
  if (options.phase === "unpublish") {
    const store = await loadLedger({ ...options, fresh: false });
    sayFindings(say, await unpublish(client, store, options, { say, ...hooks }));
    return;
  }
  if (options.phase === "remove") {
    const store = await loadLedger({ ...options, fresh: false });
    const report = await removeTunnels(client, store, options, { say, ...hooks });
    sayFindings(say, report);
    removalVerdict(say, store.ledger, report);
    return;
  }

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
  if (options.phase === "status" || options.phase === "inventory" || options.phase === "verify") {
    // The ledger alone: no token is read, and nothing is asked of Cloudflare.
    try {
      const ledger = await readLedger(options.ledger, {
        installation: options.installation,
        account: options.account,
        zone: options.zone,
      });
      const read = { status: ledgerStatus, inventory, verify: verifyLedger }[options.phase];
      const lines = read(ledger, options);
      for (const line of lines) say(line);
      return 0;
    } catch (error) {
      if (error instanceof Stop) {
        say(`stopped (${error.kind}): ${error.message}`);
        return 1;
      }
      if (!isLedgerError(error)) throw error;
      say(
        `stopped (ledger): the tunnel's Cloudflare ledger is damaged or not this installation's (${error.message}).`,
      );
      return 1;
    }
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
