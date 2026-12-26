/**
 * The pairing code (ADR 0135 §4): 8 characters of RFC 4648 base32, 40 random bits, printed on the
 * server's screen and typed or scanned in the browser. The alphabet is the installer's, which has no
 * 0, 1, 8 or 9.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const PAIRING_CODE_LENGTH = 8;
const RANDOM_BYTES = (PAIRING_CODE_LENGTH * 5) / 8;

/** The characters the alphabet leaves out, as what a person who types one of them is looking at. */
const LOOKALIKES: Readonly<Record<string, string>> = { "0": "O", "1": "I", "8": "B" };

/** Whether a value is a pairing code, exactly as it is used: no space, no hyphen, capitals. */
export function isPairingCode(value: string): boolean {
  return value.length === PAIRING_CODE_LENGTH && [...value].every((c) => ALPHABET.includes(c));
}

/**
 * What a person typed or pasted, as a pairing code so far: capitals, no spaces or hyphens, the
 * lookalikes put right, anything else dropped, and never longer than a code.
 */
export function readPairingCode(typed: string): string {
  return [...typed.toUpperCase()]
    .map((c) => LOOKALIKES[c] ?? c)
    .filter((c) => ALPHABET.includes(c))
    .slice(0, PAIRING_CODE_LENGTH)
    .join("");
}

/** A code as it is printed and shown, `R3HN-V6EC`; one that is still being typed, as far as it goes. */
export function formatPairingCode(code: string): string {
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** A new code, from the kernel's random source by default. */
export function createPairingCode(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
): string {
  let bits = 0n;
  for (const byte of random(new Uint8Array(RANDOM_BYTES))) {
    bits = (bits << 8n) | BigInt(byte);
  }
  let code = "";
  for (let index = 0; index < PAIRING_CODE_LENGTH; index += 1) {
    code = `${ALPHABET[Number(bits & 31n)]}${code}`;
    bits >>= 5n;
  }
  return code;
}
