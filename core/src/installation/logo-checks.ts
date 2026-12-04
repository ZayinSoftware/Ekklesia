/**
 * What every logo check shares (ADR 0102 §9): the size limit, the two media types, and the shape of
 * a refusal.
 *
 * A refusal carries a `code`, which the Dashboard turns into plain words, and a `reason`, a fixed
 * identifier that says which rule refused the file, for tests and diagnostics. Neither ever repeats
 * any of the file's content.
 */

/** At most 256 KiB (ADR 0102 §9), checked before anything else reads the bytes. */
export const INSTALLATION_LOGO_MAX_BYTES = 256 * 1024;

export const INSTALLATION_LOGO_MEDIA_TYPES = Object.freeze(["image/png", "image/svg+xml"] as const);
export type InstallationLogoMediaType = (typeof INSTALLATION_LOGO_MEDIA_TYPES)[number];

export function isInstallationLogoMediaType(value: unknown): value is InstallationLogoMediaType {
  return (INSTALLATION_LOGO_MEDIA_TYPES as readonly unknown[]).includes(value);
}

export type InstallationLogoRefusal =
  /** More than {@link INSTALLATION_LOGO_MAX_BYTES}, or empty. */
  | "INSTALLATION_LOGO_TOO_LARGE"
  /** Neither PNG nor SVG, or the bytes are not the type they were declared as. */
  | "INSTALLATION_LOGO_UNSUPPORTED_TYPE"
  /** Not a well-formed file of its type. */
  | "INSTALLATION_LOGO_INVALID"
  /** An SVG with something an image must not have: script, a link out, unsafe CSS, animation. */
  | "INSTALLATION_LOGO_UNSAFE"
  /** Too many pixels, elements, or levels, or something that would take too long to draw. */
  | "INSTALLATION_LOGO_TOO_COMPLEX";

export type InstallationLogoCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: InstallationLogoRefusal; readonly reason: string };

/** Plain-language messages for each refusal, for the Dashboard. */
export const INSTALLATION_LOGO_REFUSAL_MESSAGES: Readonly<Record<InstallationLogoRefusal, string>> =
  Object.freeze({
    INSTALLATION_LOGO_INVALID: "This file couldn't be read as a PNG or SVG image.",
    INSTALLATION_LOGO_TOO_COMPLEX:
      "This image is too large or too detailed to use as a logo. Try a smaller image.",
    INSTALLATION_LOGO_TOO_LARGE: "The logo must be a file of at most 256 KB.",
    INSTALLATION_LOGO_UNSAFE:
      "This SVG contains something a logo can't include, such as a script, a link to another file, or animation. Export it as a plain SVG, or use a PNG.",
    INSTALLATION_LOGO_UNSUPPORTED_TYPE: "The logo must be a PNG or SVG image.",
  });

export const LOGO_ACCEPTED: InstallationLogoCheck = Object.freeze({ ok: true });

export function refuseLogo(code: InstallationLogoRefusal, reason: string): InstallationLogoCheck {
  return Object.freeze({ code, ok: false, reason });
}
