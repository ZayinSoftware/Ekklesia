/**
 * The recovery kit (ADR 0135 §7), as the page takes it back: its code as a person types it, and the
 * line in its file that carries the same values. The installer draws the code and derives the keys;
 * nothing here can. It holds the same rules as the installer's kit_group_check and kit_split.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const KIT_GROUPS = 8;
const GROUP_LENGTH = 4;
const LOOKALIKES: Readonly<Record<string, string>> = { "0": "O", "1": "I", "8": "B" };

export interface RecoveryKit {
  /** 32 characters, without the hyphens. */
  readonly code: string;
  readonly number: number;
  /** The day it was made, `YYYY-MM-DD`. */
  readonly made: string;
  /** The installation's address, where it has one a browser opens. */
  readonly address?: string;
  /** Where the backups are, `//storage/share`. */
  readonly share: string;
  /** The server's name in the backups. */
  readonly computer: string;
  /** The login for that place. */
  readonly username: string;
  readonly password: string;
  readonly domain?: string;
}

/** A group's fourth character: 8a + 4b + 2c + its place, over GF(32) (x^5 + x^2 + 1). */
function groupCheck(group: string, place: number): string | undefined {
  let value = 0;
  for (const character of group.slice(0, GROUP_LENGTH - 1)) {
    value = (value ^ ALPHABET.indexOf(character)) << 1;
    if (value > 31) {
      value ^= 37;
    }
  }
  return ALPHABET[value ^ place];
}

/** Whether a group is as a kit writes it, at its place (0 to 7). */
export function isKitGroup(group: string, place: number): boolean {
  return /^[A-Z2-7]{4}$/.test(group) && groupCheck(group, place) === group[GROUP_LENGTH - 1];
}

/** What a person typed into one group: capitals, no spaces or hyphens, the lookalikes put right. */
export function readKitGroup(typed: string): string {
  return [...typed.toUpperCase().replace(/[\s-]/g, "")].map((c) => LOOKALIKES[c] ?? c).join("");
}

/**
 * A whole code as typed or pasted, in its groups: at its hyphens and spaces when they make as many
 * groups as a kit has, so a character left out of one doesn't move the others; otherwise in fours.
 */
export function readKitGroups(typed: string): string[] {
  const words = typed.split(/[\s-]+/).filter((word) => word !== "");
  return words.length === KIT_GROUPS
    ? words.map(readKitGroup)
    : (readKitGroup(typed).match(/.{1,4}/gu) ?? []);
}

/** The places (0 to 7) whose group is not as a kit writes it. */
export function wrongKitGroups(groups: readonly string[]): number[] {
  return Array.from({ length: KIT_GROUPS }, (_, place) => place).filter(
    (place) => !isKitGroup(groups[place] ?? "", place),
  );
}

export const isKitCode = (code: string): boolean =>
  code.length === KIT_GROUPS * GROUP_LENGTH &&
  wrongKitGroups(code.match(/.{4}/gu) ?? []).length === 0;

// A PDF's comment, so no program that shows the page shows it.
const KIT_LINE = "%recovery-kit-v1 ";
/** A kit's file is a few kilobytes; one this large is something else. */
export const LARGEST_KIT_FILE = 1024 * 1024;

/** One line of text: a login's file holds one value a line. */
const text = (value: unknown, longest: number): value is string =>
  typeof value === "string" &&
  value !== "" &&
  value.length <= longest &&
  [...value].every((character) => character >= " " && character !== "\x7f");

function isRecoveryKit(value: unknown): value is RecoveryKit {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const kit = value as Record<keyof RecoveryKit, unknown>;
  return (
    text(kit.code, 32) &&
    isKitCode(kit.code) &&
    Number.isSafeInteger(kit.number) &&
    (kit.number as number) > 0 &&
    text(kit.made, 10) &&
    /^\d{4}-\d{2}-\d{2}$/.test(kit.made) &&
    (kit.address === undefined || text(kit.address, 253)) &&
    text(kit.share, 1024) &&
    /^\/\/[^/]+\/[^/]/.test(kit.share) &&
    text(kit.computer, 253) &&
    text(kit.username, 512) &&
    text(kit.password, 512) &&
    (kit.domain === undefined || text(kit.domain, 253))
  );
}

/** The line a kit's file carries, with the values printed on it. */
export function recoveryKitLine(kit: RecoveryKit): string {
  const { address, code, computer, domain, made, number, password, share, username } = kit;
  const value = { address, code, computer, domain, made, number, password, share, username };
  if (!isRecoveryKit(value)) {
    throw new Error("The recovery kit's values are not as a kit holds them.");
  }
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return `${KIT_LINE}${btoa(String.fromCharCode(...bytes))}`;
}

/**
 * The kit in a file a person chose, or undefined when the file holds none: a photo, a scan, or a page
 * another program saved again. The values are checked, not trusted: the installer checks them again.
 */
export function readRecoveryKitFile(file: Uint8Array): RecoveryKit | undefined {
  if (file.length > LARGEST_KIT_FILE) {
    return undefined;
  }
  const content = new TextDecoder("latin1").decode(file);
  const [, encoded] = /^%recovery-kit-v1 ([A-Za-z0-9+/]+={0,2})\r?$/m.exec(content) ?? [];
  if (encoded === undefined) {
    return undefined;
  }
  try {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return isRecoveryKit(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
