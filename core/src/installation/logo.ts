import { createHash } from "node:crypto";
import {
  type InstallationLogoCheck,
  type InstallationLogoMediaType,
  isInstallationLogoMediaType,
  refuseLogo,
} from "./logo-checks.js";
import { checkPngLogo } from "./logo-png.js";
import { checkSvgLogo } from "./logo-svg.js";

/**
 * Checks a logo as the type it is declared to be (ADR 0102 §9). The bytes must be that type: a PNG
 * declared as SVG, or the reverse, is refused by the check for the declared type. Never throws.
 */
export function checkInstallationLogo(
  mediaType: unknown,
  bytes: Uint8Array,
): InstallationLogoCheck {
  if (!isInstallationLogoMediaType(mediaType)) {
    return refuseLogo("INSTALLATION_LOGO_UNSUPPORTED_TYPE", "media-type");
  }
  return mediaType === "image/png" ? checkPngLogo(bytes) : checkSvgLogo(bytes);
}

/** The logo's digest: the lowercase hexadecimal SHA-256 of its bytes, which names it in its URL. */
export function installationLogoDigest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A digest as {@link installationLogoDigest} writes it, and nothing else. */
export function isInstallationLogoDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

export type { InstallationLogoMediaType };
