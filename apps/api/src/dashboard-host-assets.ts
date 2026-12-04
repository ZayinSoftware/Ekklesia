import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dashboardHostAssetUrls } from "@ekklesia/shell/dashboard-assets";

/**
 * The immutable, platform-owned files that make up the built Ekklesia Dashboard (ADR 0044): the page,
 * its application script, the small pre-paint appearance script the page loads in `<head>`
 * (ADR 0062), and the two Roboto files of the interface typeface (ADR 0073).
 *
 * Exactly the model `./display-host-assets.js` uses: read once, before the HTTP listener is bound,
 * from the exact URLs the surface package exports. Request input is never involved in this read, the
 * package is never exposed as a static directory, and the source map beside the script is never
 * read. Text rather than a mutable `Buffer` keeps the frozen snapshot a genuinely immutable value
 * every response can reuse.
 */
export interface DashboardHostAssets {
  readonly html: string;
  readonly htmlEtag: string;
  readonly script: string;
  readonly scriptEtag: string;
  readonly appearanceScript: string;
  readonly appearanceScriptEtag: string;
  readonly robotoLatin: DashboardHostFont;
  readonly robotoLatinExt: DashboardHostFont;
}

/** A font file, kept as base64 text so the snapshot stays an immutable value (a `Buffer` is not),
 * with a strong validator computed from its bytes. */
export interface DashboardHostFont {
  readonly base64: string;
  readonly etag: string;
}

/** The bytes of the two Roboto files, as read from the shell's build. */
export interface DashboardHostFontFiles {
  readonly robotoLatin: Uint8Array;
  readonly robotoLatinExt: Uint8Array;
}

/** A startup failure with a fixed, non-secret shape. The originating filesystem exception, package
 * location, and machine path are intentionally not retained or surfaced. */
export class DashboardHostAssetError extends Error {
  readonly code = "DASHBOARD_HOST_ASSET_UNAVAILABLE" as const;

  constructor() {
    super("The Dashboard host browser assets are unavailable.");
    this.name = "DashboardHostAssetError";
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

function strongEtag(content: string | Uint8Array): string {
  return `"${createHash("sha256").update(content).digest("base64url")}"`;
}

/** Every WOFF2 file starts with this signature; anything else is not the font the shell built. */
const WOFF2_SIGNATURE = [0x77, 0x4f, 0x46, 0x32];

function fontSnapshot(bytes: Uint8Array): DashboardHostFont {
  if (
    bytes.length <= WOFF2_SIGNATURE.length ||
    WOFF2_SIGNATURE.some((byte, i) => bytes[i] !== byte)
  ) {
    throw new DashboardHostAssetError();
  }
  return Object.freeze({ base64: Buffer.from(bytes).toString("base64"), etag: strongEtag(bytes) });
}

/**
 * Captures one immutable, internally consistent Dashboard asset snapshot.
 *
 * Each strong validator is derived from the exact text in the same snapshot, so bytes from one build
 * can never be paired with an ETag from another. Empty output is a failed shell build rather than a
 * valid page that can never render anything.
 */
export function createDashboardHostAssets(
  html: string,
  script: string,
  appearanceScript: string,
  fonts: DashboardHostFontFiles,
): DashboardHostAssets {
  if (
    html.trim().length === 0 ||
    script.trim().length === 0 ||
    appearanceScript.trim().length === 0
  ) {
    throw new DashboardHostAssetError();
  }
  return Object.freeze({
    appearanceScript,
    appearanceScriptEtag: strongEtag(appearanceScript),
    html,
    htmlEtag: strongEtag(html),
    robotoLatin: fontSnapshot(fonts.robotoLatin),
    robotoLatinExt: fontSnapshot(fonts.robotoLatinExt),
    script,
    scriptEtag: strongEtag(script),
  });
}

/**
 * The exact element the built Dashboard page carries for its API origin (ADR 0045), empty. The shell
 * reads the filled-in value at run time; empty means the page's own origin.
 */
export const DASHBOARD_API_ORIGIN_PLACEHOLDER = '<meta content="" name="ekklesia-api-origin" />';

function isCanonicalHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
  } catch {
    return false;
  }
}

/**
 * Writes the API's own origin into the Dashboard page, once, before the page's `ETag` is computed.
 *
 * The origin is the identity base URL's, which is where `/api` lives in either topology: the page's
 * own origin when the Dashboard and the API share one, the API hostname when they are split. The
 * built page must carry exactly one empty placeholder; anything else is a shell build this API does
 * not understand, and startup fails rather than serving a page that might send credentials somewhere
 * unintended. The value is escaped for an attribute even though a canonical origin cannot contain
 * any character that needs it.
 */
export function renderDashboardPage(html: string, apiOrigin: string): string {
  const parts = html.split(DASHBOARD_API_ORIGIN_PLACEHOLDER);
  if (parts.length !== 2 || !isCanonicalHttpOrigin(apiOrigin)) {
    throw new DashboardHostAssetError();
  }
  const escaped = apiOrigin
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return parts.join(`<meta content="${escaped}" name="ekklesia-api-origin" />`);
}

/** Loads only the surface-declared files, and renders the API origin into the page. A missing,
 * unreadable, or incompatible build fails startup rather than leaving an API whose own origin answers
 * `/` with a 404 or a page that cannot find its API. */
export async function loadDashboardHostAssets(apiOrigin: string): Promise<DashboardHostAssets> {
  try {
    // Sequential deliberately, as for the display host: diagnostics stay deterministic and no
    // rejected sibling read is left running after this function has already failed.
    const html = await readFile(new URL(dashboardHostAssetUrls.html), "utf8");
    const script = await readFile(new URL(dashboardHostAssetUrls.script), "utf8");
    const appearanceScript = await readFile(new URL(dashboardHostAssetUrls.appearance), "utf8");
    const robotoLatin = await readFile(new URL(dashboardHostAssetUrls.robotoLatin));
    const robotoLatinExt = await readFile(new URL(dashboardHostAssetUrls.robotoLatinExt));
    return createDashboardHostAssets(
      renderDashboardPage(html, apiOrigin),
      script,
      appearanceScript,
      { robotoLatin, robotoLatinExt },
    );
  } catch {
    throw new DashboardHostAssetError();
  }
}
