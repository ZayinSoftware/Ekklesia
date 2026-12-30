// What a key from Cloudflare opens (ADR 0135 §6), asked while the person is still choosing the web
// address. Read only: it changes nothing at Cloudflare. The setup runs it in a short-lived container,
// with the key on standard input and nothing else secret, before the installer's own client
// (cloudflare-tunnel.mjs) is given the same key.
//
//   node cloudflare-key.mjs zones
//       The web addresses the key can set up: active ones, in an account whose tunnels it may use.
//   node cloudflare-key.mjs taken <zone id> <host name>...
//       The host names that something at Cloudflare already uses.
//
// One line for each it found, `zone <name> <zone id> <account id>` or `taken <host name>`, or one line
// for why it can't say, never with the key or an answer's text:
//   problem key          Cloudflare doesn't accept the key;
//   problem permission   it does, and the key may not do what this needs;
//   problem zones        the key opens no web address;
//   problem cloudflare   Cloudflare could not be asked.
// Exit 0 either way, and 2 when it could not start.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CloudflareError,
  createClient,
  forbiddenEnvironment,
  isHostName,
  isZoneId,
  parseToken,
  TOKEN_MAX_BYTES,
} from "./cloudflare-api.mjs";
import { API_PATH, ORIGIN, TRUST } from "./cloudflare-endpoint.mjs";

// Any name does: only whether Cloudflare answers is looked at.
const ANY_TUNNEL = "ekklesia";

const refused = (error) => error instanceof CloudflareError && error.kind === "refused";

/** usableZones <client>: the active web addresses, in the accounts whose tunnels the key may use. */
export async function usableZones(client) {
  let zones;
  try {
    zones = (await client.listZones()).filter(
      (zone) => zone.status === "active" && isHostName(zone.name),
    );
  } catch (error) {
    if (refused(error)) return { problem: "key" };
    throw error;
  }
  if (zones.length === 0) return { problem: "zones" };
  const accounts = new Set();
  for (const id of new Set(zones.map((zone) => zone.account))) {
    try {
      await client.listTunnels(id, ANY_TUNNEL);
      accounts.add(id);
    } catch (error) {
      if (!refused(error)) throw error;
    }
  }
  const usable = zones.filter((zone) => accounts.has(zone.account));
  return usable.length === 0
    ? { problem: "permission" }
    : { zones: usable.map(({ account, id, name }) => ({ account, id, name })) };
}

/** takenNames <client> <zone> <names>: those with a record of any type. */
export async function takenNames(client, zone, names) {
  const taken = [];
  try {
    for (const name of names) {
      const records = await client.listRecords(zone, name);
      if (records.some((record) => record.name === name)) taken.push(name);
    }
  } catch (error) {
    if (refused(error)) return { problem: "permission" };
    throw error;
  }
  return { taken };
}

async function readStandardInput(limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > limit) return Buffer.alloc(0);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function main([command, zone, ...names]) {
  const taking = command === "taken" && isZoneId(zone) && names.length > 0;
  if (
    forbiddenEnvironment(process.env).length > 0 ||
    !(taking ? names.every(isHostName) : command === "zones" && zone === undefined)
  ) {
    console.error("The key could not be tried: its arguments or its environment are not right.");
    return 2;
  }
  const token = parseToken(await readStandardInput(TOKEN_MAX_BYTES + 1));
  let found = { problem: "key" };
  if (token !== null) {
    const client = createClient({ token, origin: ORIGIN, apiPath: API_PATH, trust: TRUST });
    try {
      found = taking ? await takenNames(client, zone, names) : await usableZones(client);
    } catch {
      found = { problem: "cloudflare" };
    }
  }
  if (found.problem) console.log(`problem ${found.problem}`);
  for (const { account, id, name } of found.zones ?? [])
    console.log(`zone ${name} ${id} ${account}`);
  for (const name of found.taken ?? []) console.log(`taken ${name}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
