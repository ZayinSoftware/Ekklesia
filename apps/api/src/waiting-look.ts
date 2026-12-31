import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  checkInstallationLogo,
  type InstallationLogoMediaType,
  isInstallationLogoMediaType,
  parseInstallationName,
} from "@ekklesia/core/installation/checks";
import {
  INSTALLATION_LOGO_PATH_PREFIX,
  INSTALLATION_PRESENTATION_PATH,
} from "./installation-paths.js";

/**
 * The church's name and logo for the waiting page (ADR 0152 §9): a copy of what the API answers everyone,
 * made while it still does. The installer runs this file in the API's own container, right before it stops
 * it, and keeps the one line of JSON that it prints:
 *
 *   docker exec <the API's container> node apps/api/dist/waiting-look.js
 *
 * The same release's waiting page reads that line again, and shows only what passes the checks that a new
 * name or logo has to pass.
 */
export const WAITING_LOOK_FORMAT = "ekklesia-look";
export const WAITING_LOOK_VERSION = 1;

/** A logo is at most 256 KiB, here in base64, beside a name. */
export const WAITING_LOOK_MAX_BYTES = 360 * 1024;

export interface WaitingLogo {
  readonly bytes: Buffer;
  readonly mediaType: InstallationLogoMediaType;
}

export interface WaitingLookFile {
  readonly name: string | null;
  readonly logo: WaitingLogo | null;
}

export const NO_LOOK: WaitingLookFile = Object.freeze({ logo: null, name: null });

export function serializeWaitingLook(look: WaitingLookFile): string {
  return JSON.stringify({
    format: WAITING_LOOK_FORMAT,
    version: WAITING_LOOK_VERSION,
    name: look.name,
    logo:
      look.logo === null
        ? null
        : { data: look.logo.bytes.toString("base64"), mediaType: look.logo.mediaType },
  });
}

function parseLogo(value: unknown): WaitingLogo | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { data, mediaType } = value as Record<string, unknown>;
  if (typeof data !== "string" || !isInstallationLogoMediaType(mediaType)) {
    return null;
  }
  const bytes = Buffer.from(data, "base64");
  return checkInstallationLogo(mediaType, bytes).ok ? { bytes, mediaType } : null;
}

/** Reads the copy. A name or a logo that isn't as it should be is left out. Never throws. */
export function parseWaitingLook(text: string): WaitingLookFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return NO_LOOK;
  }
  if (typeof value !== "object" || value === null) {
    return NO_LOOK;
  }
  const file = value as Record<string, unknown>;
  if (file.format !== WAITING_LOOK_FORMAT || file.version !== WAITING_LOOK_VERSION) {
    return NO_LOOK;
  }
  const name = parseInstallationName(file.name);
  return { logo: parseLogo(file.logo), name: name.ok ? name.value : null };
}

/** Asks the API at `origin` for what every visitor may see. Throws when it doesn't answer. */
export async function takeWaitingLook(
  origin: string,
  send: typeof fetch = fetch,
): Promise<WaitingLookFile> {
  const ask = async (address: string): Promise<Response> => {
    const response = await send(new URL(address, origin), {
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new Error("The API did not say what the church's look is.");
    }
    return response;
  };
  const presentation = (await (await ask(INSTALLATION_PRESENTATION_PATH)).json()) as Record<
    string,
    unknown
  >;
  const name = parseInstallationName(presentation.name);
  const logo = presentation.logo as { readonly url?: unknown; readonly mediaType?: unknown } | null;
  if (typeof logo?.url !== "string" || !logo.url.startsWith(INSTALLATION_LOGO_PATH_PREFIX)) {
    return { logo: null, name: name.ok ? name.value : null };
  }
  const bytes = Buffer.from(await (await ask(logo.url)).arrayBuffer());
  return {
    logo: isInstallationLogoMediaType(logo.mediaType) ? { bytes, mediaType: logo.mediaType } : null,
    name: name.ok ? name.value : null,
  };
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  takeWaitingLook(`http://127.0.0.1:${process.env.EKKLESIA_API_PORT || "3000"}`)
    .then((look) => console.log(serializeWaitingLook(look)))
    .catch(() => {
      // Never the caught value: nothing here says more than that it did not work.
      console.error("The church's name and logo could not be copied for the waiting page.");
      process.exitCode = 1;
    });
}
