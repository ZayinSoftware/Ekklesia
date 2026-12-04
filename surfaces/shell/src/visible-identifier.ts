/**
 * An Account identifier, shown so that nothing in it misleads the eye (ADR 0099 decision 7).
 *
 * An identifier is used exactly as it is: never trimmed, normalized, or escaped (ADR 0100). Showing
 * one raw is another matter. A leading U+00A0 looks like nothing, a right-to-left override reorders
 * what follows it, and a zero-width character hides between two that look adjacent. So wherever the
 * shell shows an identifier, every character that prints nothing, or that controls layout, is shown
 * as its code point (`U+00A0`) instead. That display is never the identifier: links, requests, and
 * copies use the identifier itself.
 *
 * Framework-free, so the router's tests and the pages share one rule.
 */

/**
 * The characters shown as their code points: controls (C0, DEL, C1), format characters (the
 * bidirectional controls, zero-width characters, U+FEFF), every space and line or paragraph
 * separator, private-use and unassigned code points, and every other default-ignorable character
 * (Hangul fillers, variation selectors). Ordinary letters, marks, digits, punctuation, and symbols
 * print as themselves.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Z}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]/u;

/** One piece of an identifier's display: text that prints as itself, or one hidden code point. */
export type VisibleIdentifierPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "hidden"; readonly codePoint: string };

/** `U+00A0`, `U+1F464`: a code point's conventional name, at least four hex digits. */
export function codePointLabel(character: string): string {
  const codePoint = character.codePointAt(0) ?? 0;
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** An identifier's display, piece by piece, in order. */
export function visibleIdentifierParts(value: string): readonly VisibleIdentifierPart[] {
  const parts: VisibleIdentifierPart[] = [];
  let text = "";
  for (const character of value) {
    if (HIDDEN.test(character)) {
      if (text !== "") {
        parts.push({ kind: "text", text });
        text = "";
      }
      parts.push({ codePoint: codePointLabel(character), kind: "hidden" });
    } else {
      text += character;
    }
  }
  if (text !== "") {
    parts.push({ kind: "text", text });
  }
  return parts;
}

/** Whether an identifier holds anything its display shows as a code point. */
export function hasHiddenCharacters(value: string): boolean {
  for (const character of value) {
    if (HIDDEN.test(character)) {
      return true;
    }
  }
  return false;
}

/** The display as one line of text, `[U+00A0]a`, for an accessible name or a short label. */
export function visibleIdentifierText(value: string): string {
  return visibleIdentifierParts(value)
    .map((part) => (part.kind === "text" ? part.text : `[${part.codePoint}]`))
    .join("");
}
