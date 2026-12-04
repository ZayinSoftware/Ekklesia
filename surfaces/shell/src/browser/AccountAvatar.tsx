import { designToken } from "@ekklesia/design-tokens";
import type { ReactElement } from "react";
import type { HostAccount } from "../host-protocol.js";

/** The first user-perceived character of a word, so an accented letter or an emoji is never cut in
 * half. */
function firstCharacter(word: string): string {
  if (typeof Intl.Segmenter === "function") {
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      word,
    )) {
      return segment;
    }
    return "";
  }
  return Array.from(word)[0] ?? "";
}

/**
 * A person's initials, from the name they signed up with: the first letter of the first and last
 * words (`Ada King Lovelace` → `AL`), one letter for a one-word name, and the email's first letter
 * when the name is blank.
 */
export function accountInitials(account: Pick<HostAccount, "email" | "name">): string {
  const words = account.name
    .trim()
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  const first = words[0];
  const last = words.length > 1 ? words.at(-1) : undefined;
  if (first === undefined) {
    return firstCharacter(account.email.trim()).toLocaleUpperCase();
  }
  return `${firstCharacter(first)}${last === undefined ? "" : firstCharacter(last)}`.toLocaleUpperCase();
}

/** The name to show for a person: what they signed up with, or their email if that is blank. */
export function accountDisplayName(account: Pick<HostAccount, "email" | "name">): string {
  const name = account.name.trim();
  return name.length > 0 ? name : account.email;
}

/**
 * A person's initials in a circle (DESIGN.md §4.5).
 *
 * Initials rather than the account's `image`: that is an arbitrary URL the platform has never
 * vetted, and loading it would send every Dashboard visit to whatever host it names (ADR 0062).
 * Decorative — the person's name is always beside it or in the control's accessible name — so it is
 * hidden from assistive technology. Text on the subtle accent is a contrast-tested pair in both
 * schemes (`@ekklesia/design-tokens` `tests/contrast.test.ts`).
 */
export function AccountAvatar(props: {
  readonly account: Pick<HostAccount, "email" | "name">;
  readonly size?: "md" | "lg";
}): ReactElement {
  const size = props.size === "lg" ? "3rem" : "1.75rem";
  return (
    <span
      aria-hidden="true"
      className="ek-shell-avatar"
      data-testid="account-avatar"
      style={{
        alignItems: "center",
        background: designToken("accent.subtle"),
        borderRadius: designToken("radius.pill"),
        color: designToken("text.primary"),
        display: "inline-flex",
        flex: "0 0 auto",
        fontSize:
          props.size === "lg"
            ? designToken("typography.size-lg")
            : designToken("typography.size-xs"),
        fontWeight: designToken("typography.weight-bold"),
        height: size,
        justifyContent: "center",
        lineHeight: 1,
        width: size,
      }}
    >
      {accountInitials(props.account)}
    </span>
  );
}
