// The installer suite's disposable Cloudflare API (ADR 0109 §10; slice S3c part 2), TEST-ONLY: the fake
// of cloudflare-fake.mjs served over HTTPS in a container of its own, and a control endpoint on the
// container's loopback through which the suite injects outcomes, changes things "outside the
// installation" and reads what the fake holds. Nothing here is ever part of an installation.
//
//   node cloudflare-fake-server.mjs serve --tls DIRECTORY --token-file FILE --accounts JSON
//       [--port 8443] [--control 8080]
//     Waits for DIRECTORY/server.key and DIRECTORY/server.crt (the suite makes them once it knows the
//     container's address, from a TEST-ONLY CA), then serves the API on every address and the control
//     endpoint on 127.0.0.1.
//   node cloudflare-fake-server.mjs control COMMAND [JSON] [--control 8080]
//     One control request, from inside the container (docker exec); prints the answer as JSON.
//
// Control commands: state, requests, inject {action, match}, land-late, add-tunnel {account, name,
// configSource, createdAt}, change-tunnel {id, changes}, delete-tunnel {id}, set-configuration {id,
// config}, tunnel {id}, connect {id, connector, originIp}, disconnect {id, connector}, records {zone},
// add-record {zone, record}, change-record {zone, id, changes}, delete-record {zone, id}.

import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { createCloudflareFake } from "./cloudflare-fake.mjs";

function options(argv) {
  const out = { positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (argument.startsWith("--")) {
      out[argument.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      out.positional.push(argument);
    }
  }
  return out;
}

async function waitFor(files, limitMs = 120_000) {
  const until = Date.now() + limitMs;
  for (;;) {
    const present = await Promise.all(
      files.map((file) =>
        stat(file).then(
          (status) => status.size > 0,
          () => false,
        ),
      ),
    );
    if (present.every(Boolean)) return;
    if (Date.now() > until) throw new Error(`waited too long for ${files.join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function matchOf(match = {}) {
  const out = { ...match };
  if (match.path && typeof match.path === "object" && typeof match.path.regex === "string") {
    out.path = new RegExp(match.path.regex, "u");
  }
  return out;
}

function controller(fake) {
  const commands = {
    state: () => ({
      tunnels: fake.tunnels(),
      requests: fake.requests.length,
      changes: fake.requests.filter((request) => request.method !== "GET").length,
    }),
    requests: () => fake.requests,
    inject: ({ action, match }) => {
      fake.inject(action, matchOf(match));
      return { injected: true };
    },
    "land-late": () => ({ landed: fake.landLate() }),
    "add-tunnel": ({ account, name, configSource, createdAt }) =>
      fake.addTunnel({
        account,
        name,
        configSource,
        createdAt: createdAt ? new Date(createdAt) : undefined,
      }),
    "change-tunnel": ({ id, changes }) => {
      fake.changeTunnel(id, changes);
      return { changed: id };
    },
    "delete-tunnel": ({ id }) => {
      fake.deleteTunnel(id);
      return { deleted: id };
    },
    "set-configuration": ({ id, config }) => {
      fake.setConfiguration(id, config);
      return { configured: id };
    },
    tunnel: ({ id }) => {
      const tunnel = fake.tunnel(id);
      return { config: tunnel.config, version: tunnel.version, token: tunnel.token };
    },
    connect: ({ id, connector, originIp }) => ({
      connector: fake.connect(id, { connector, originIp }),
    }),
    disconnect: ({ id, connector }) => {
      fake.disconnect(id, connector);
      return { disconnected: id };
    },
    records: ({ zone }) => fake.records(zone),
    "add-record": ({ zone, record }) => fake.addRecord(zone, record),
    "change-record": ({ zone, id, changes }) => {
      fake.changeRecord(zone, id, changes);
      return { changed: id };
    },
    "delete-record": ({ zone, id }) => {
      fake.deleteRecord(zone, id);
      return { deleted: id };
    },
  };
  return createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const command = commands[(request.url ?? "/").slice(1)];
      let status = 200;
      let body;
      try {
        if (!command) throw new Error("no such command");
        const input = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        body = command(input);
      } catch (error) {
        status = 400;
        body = { error: String(error?.message ?? error) };
      }
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
}

async function serve(given) {
  const directory = given.tls;
  const key = path.join(directory, "server.key");
  const cert = path.join(directory, "server.crt");
  await waitFor([key, cert]);
  const token = (await readFile(given["token-file"], "utf8")).trim();
  const fake = createCloudflareFake({ token, accounts: JSON.parse(given.accounts) });
  await fake.serve({
    key: await readFile(key),
    cert: await readFile(cert),
    port: Number(given.port ?? 8443),
    host: "0.0.0.0",
  });
  await new Promise((resolve) =>
    controller(fake).listen(Number(given.control ?? 8080), "127.0.0.1", resolve),
  );
  process.stdout.write("cloudflare fake: serving\n");
}

async function control(given) {
  const [command, json] = given.positional;
  const response = await fetch(`http://127.0.0.1:${Number(given.control ?? 8080)}/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: json ?? "{}",
  });
  process.stdout.write(`${await response.text()}\n`);
  return response.ok ? 0 : 1;
}

const [mode, ...rest] = process.argv.slice(2);
const given = options(rest);
if (mode === "serve") {
  await serve(given);
} else if (mode === "control") {
  process.exitCode = await control(given);
} else {
  process.stderr.write("usage: cloudflare-fake-server.mjs serve|control ...\n");
  process.exitCode = 2;
}
