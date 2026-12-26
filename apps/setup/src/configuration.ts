import { networkInterfaces } from "node:os";
import {
  isPairingCode,
  isServerAddress,
  isSetupPage,
  readWayBack,
  SETUP_PORT,
  type WayBack,
} from "@ekklesia/setup-link";

/** Where the installer mounts that directory. */
const DOOR = "/run/setup";

/** What the installer hands this process on its standard input, once. */
export interface SetupConfiguration {
  readonly address: string;
  /** The way back of a browser that paired before this process was started again. */
  readonly back?: WayBack;
  /** Without one, only that browser can come. */
  readonly code?: string;
  /** The directory shared with the installer (`door.ts`). */
  readonly door: string;
  readonly page: string;
  readonly port: number;
}

export class SetupConfigurationError extends Error {}

/** The one IPv4 address this container has, or the first of this host's when it has several. */
function ownAddress(): string | undefined {
  return Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
}

/**
 * Reads the configuration. It comes on standard input and not as an argument or in the environment,
 * which other users and `docker inspect` can read, because it holds the pairing code or a way back. A
 * message never repeats a value.
 */
export function readConfiguration(
  text: string,
  defaultAddress: () => string | undefined = ownAddress,
): SetupConfiguration {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SetupConfigurationError("The setup configuration is not JSON.");
  }
  const fields = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const { address = defaultAddress(), code, door = DOOR, page, port = SETUP_PORT } = fields;
  if (typeof address !== "string" || !isServerAddress(address)) {
    throw new SetupConfigurationError("The setup configuration has no usable address.");
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new SetupConfigurationError("The setup configuration's port is not a port.");
  }
  const back = readWayBack(fields.back);
  if (fields.back !== undefined && !back) {
    throw new SetupConfigurationError("The setup configuration's way back is not one.");
  }
  if (code === undefined ? !back : typeof code !== "string" || !isPairingCode(code)) {
    throw new SetupConfigurationError("The setup configuration has no pairing code.");
  }
  if (!isSetupPage(page)) {
    throw new SetupConfigurationError("The setup configuration names no page.");
  }
  if (typeof door !== "string" || !door.startsWith("/")) {
    throw new SetupConfigurationError("The setup configuration's door is not a directory.");
  }
  return {
    address,
    ...(back ? { back } : {}),
    ...(typeof code === "string" ? { code } : {}),
    door,
    page,
    port,
  };
}
