/**
 * The church's name (ADR 0102 §9, ADR 0046): what the installation calls itself on every
 * person-facing screen and in every email, or nothing.
 *
 * **Every legitimate name is accepted.** Any script, any punctuation (quotes, apostrophes,
 * ampersands, slashes), combining marks, and the joiners some scripts need (ZWJ, ZWNJ) are all part
 * of real names. A name is refused only for what can never be part of one and can be used to
 * mislead:
 *
 * - control characters (a newline or tab would split a mail header or a page heading);
 * - the line and paragraph separators;
 * - the bidirectional embedding, override, and isolate controls, which reorder the text around a
 *   name in a subject line or a heading (the "Trojan Source" class). The ordinary direction marks
 *   (LRM, RLM, ALM) stay allowed: mixed-direction names use them;
 * - noncharacters and unpaired surrogates, which are not text.
 *
 * The name is normalized to NFC, so the same name typed two ways is stored once, and trimmed of
 * surrounding white space. It is at most {@link INSTALLATION_NAME_MAX_CODE_POINTS} code points.
 *
 * Nothing here escapes: a name is stored as text, and each place that shows it escapes it for its
 * own context (React for the Dashboard, `escapeHtml` for an email body, the mail transport for a
 * header). Being free of control characters is what makes that escaping sufficient everywhere.
 */

/** At most this many code points, counted after normalization and trimming. */
export const INSTALLATION_NAME_MAX_CODE_POINTS = 120;

export type InstallationNameRefusal =
  | "INSTALLATION_NAME_EMPTY"
  | "INSTALLATION_NAME_TOO_LONG"
  | "INSTALLATION_NAME_INVALID_CHARACTER";

export type ParsedInstallationName =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly code: InstallationNameRefusal };

/** Plain-language messages for each refusal, for the Dashboard. They never repeat the input. */
export const INSTALLATION_NAME_REFUSAL_MESSAGES: Readonly<Record<InstallationNameRefusal, string>> =
  Object.freeze({
    INSTALLATION_NAME_EMPTY: "Enter a name, or clear it to show no name.",
    INSTALLATION_NAME_INVALID_CHARACTER:
      "The name contains a character that can't be shown, such as a line break or a hidden text-direction control.",
    INSTALLATION_NAME_TOO_LONG: `The name can be at most ${INSTALLATION_NAME_MAX_CODE_POINTS} characters.`,
  });

/**
 * Control characters (Cc), the line and paragraph separators, the bidirectional embedding, override
 * and isolate controls (U+202A–U+202E, U+2066–U+2069), and every noncharacter.
 */
const REFUSED_CHARACTER =
  /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\p{Noncharacter_Code_Point}]/u;

function codePointLength(value: string): number {
  let count = 0;
  for (const _ of value) {
    count += 1;
  }
  return count;
}

/**
 * Parses a proposed church name. The result is the exact value to store and show: normalized and
 * trimmed. An empty string is refused here; a caller that means "no name" says so with `null`
 * rather than with an empty string.
 */
export function parseInstallationName(value: unknown): ParsedInstallationName {
  if (typeof value !== "string") {
    return Object.freeze({ code: "INSTALLATION_NAME_EMPTY", ok: false });
  }
  if (!value.isWellFormed()) {
    return Object.freeze({ code: "INSTALLATION_NAME_INVALID_CHARACTER", ok: false });
  }
  const normalized = value.normalize("NFC").trim();
  if (normalized.length === 0) {
    return Object.freeze({ code: "INSTALLATION_NAME_EMPTY", ok: false });
  }
  if (REFUSED_CHARACTER.test(normalized)) {
    return Object.freeze({ code: "INSTALLATION_NAME_INVALID_CHARACTER", ok: false });
  }
  if (codePointLength(normalized) > INSTALLATION_NAME_MAX_CODE_POINTS) {
    return Object.freeze({ code: "INSTALLATION_NAME_TOO_LONG", ok: false });
  }
  return Object.freeze({ ok: true, value: normalized });
}
