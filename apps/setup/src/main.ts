import { text } from "node:stream/consumers";
import { readConfiguration, SetupConfigurationError } from "./configuration.js";
import { openDoor } from "./door.js";
import { listenForSetup } from "./listener.js";
import { PairingDesk } from "./pairing-desk.js";

/**
 * The connector (ADR 0135 §3): the only part of setup that the network can reach. It proves the
 * pairing code, keeps the encrypted connection, and passes requests on to the installer. It runs as nobody in particular, with no right to
 * change anything, and prints what happened as one JSON object on a line, never a secret.
 */
function report(event: "listening" | "paired" | "stopped"): void {
  process.stdout.write(`${JSON.stringify({ event })}\n`);
}

function stop(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

process.on("uncaughtException", () => stop("The setup connector stopped unexpectedly."));
process.on("unhandledRejection", () => stop("The setup connector stopped unexpectedly."));

try {
  const configuration = readConfiguration(await text(process.stdin));
  const { address, page, port } = configuration;
  const desk = await PairingDesk.open({ code: configuration.code });
  const door = await openDoor(configuration.door);
  const listener = listenForSetup({
    address,
    desk,
    door,
    page,
    paired: () => report("paired"),
    port,
  });
  report("listening");
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      listener.close();
      door.close();
      report("stopped");
      // The library's threads would keep the process; its connections were closed above.
      setTimeout(() => process.exit(0), 250);
    });
  }
} catch (error) {
  stop(
    error instanceof SetupConfigurationError
      ? error.message
      : "The setup connector could not start listening.",
  );
}
