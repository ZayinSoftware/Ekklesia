import { readFileSync } from "node:fs";

/**
 * Whether a host command's own arguments can name an Account exactly (ADR 0100 §2 and decision 7,
 * step 273a).
 *
 * A byte sequence that isn't valid UTF-8 doesn't reach a command as itself: Node gives it as U+FFFD
 * (ADR 0100's design, Appendix B), and `pnpm`, `npm` and Docker pass it on as U+FFFD's own valid
 * bytes before Node starts. An Account identifier typed that way would silently name another
 * Account, one whose identifier holds U+FFFD. So, by ADR 0100 decision 7:
 * - **an argument holding U+FFFD is refused**, whatever started the command, on every system, and
 *   whether or not the raw command line can be read. A genuine U+FFFD can't be named by a literal
 *   argument; 273c's encoded option names any Account with ASCII alone;
 * - **where the raw bytes can be read** (`/proc/self/cmdline`, on Linux), each argument must also be
 *   exactly those bytes, decoded strictly. This check doesn't depend on how the runtime decodes its
 *   command line; with today's Node it changes only which refusal a direct call reports.
 *
 * A substitution is caught when it arrives as U+FFFD, or when the raw bytes show it.
 */

const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The raw command line, split at its NUL separators, or `undefined` where it can't be read. */
export type RawCommandLineReader = () => readonly Uint8Array[] | undefined;

export const readProcCommandLine: RawCommandLineReader = () => {
  let raw: Buffer;
  try {
    raw = readFileSync("/proc/self/cmdline");
  } catch {
    return undefined;
  }
  const parts: Uint8Array[] = [];
  let start = 0;
  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] === 0) {
      parts.push(raw.subarray(start, index));
      start = index + 1;
    }
  }
  if (start < raw.length) {
    parts.push(raw.subarray(start));
  }
  return parts;
};

/**
 * Why a command's own arguments can, or can't, name an Account:
 * - `exact`: each is what was typed, and none holds U+FFFD;
 * - `substituted`: the raw bytes show one isn't what was typed;
 * - `holds-replacement`: one holds U+FFFD, refused by ADR 0100 decision 7.
 */
export type ArgumentExactness = "exact" | "substituted" | "holds-replacement";

/** Checks `args`, the command's own (`process.argv.slice(2)`). */
export function argumentExactness(
  args: readonly string[],
  readRaw: RawCommandLineReader = readProcCommandLine,
): ArgumentExactness {
  const raw = readRaw();
  // The command's own arguments are the last entries of the raw command line, after the runtime,
  // its flags, and the script.
  if (raw !== undefined && raw.length >= args.length) {
    const own = raw.slice(raw.length - args.length);
    const typed = args.every((argument, index) => {
      const bytes = own[index];
      if (bytes === undefined) return false;
      try {
        return strictUtf8.decode(bytes) === argument;
      } catch {
        return false;
      }
    });
    if (!typed) {
      return "substituted";
    }
  }
  return args.some((argument) => argument.includes(REPLACEMENT_CHARACTER))
    ? "holds-replacement"
    : "exact";
}

/** The refusal a command prints, naming what an argument can't name, or `undefined` when the
 * arguments can be used. */
export function argumentRefusal(
  exactness: ArgumentExactness,
  names: "an Account" | "a stream",
): string | undefined {
  switch (exactness) {
    case "exact":
      return undefined;
    case "substituted":
      return `An argument isn't valid UTF-8, so it can't name ${names} exactly. No changes were made.`;
    case "holds-replacement":
      return `An argument holds U+FFFD, the character a byte that isn't valid UTF-8 becomes, so it can't name ${names} exactly. No changes were made.`;
  }
}
