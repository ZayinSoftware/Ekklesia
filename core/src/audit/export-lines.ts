import { SecurityAuditFormatError } from "./checkpoint-format.js";
import { SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES } from "./export-format.js";

/**
 * The lines of a security audit export (`./export-format.ts`), read from a byte stream for the
 * standalone verifier and for an export supplied as an anchor (#274). The one rule:
 *
 * - **LF (U+000A) ends a line, and nothing else does.** U+2028 and U+2029 are ordinary characters
 *   inside a JSON string: an export written before they were escaped holds them raw, and they never
 *   split a record. A CR directly before the LF (CRLF) is dropped, as is one ending the file's final
 *   line; **any other CR refuses the line** (`export-line-invalid`), so JSON never sees one as
 *   whitespace between tokens. An export never contains one: JSON escapes CR inside strings.
 * - **Bounded while streaming:** a line's bytes, its LF and a CRLF's CR apart, may not exceed
 *   `SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES` (`export-line-too-large`). The bound is enforced as bytes
 *   arrive, so a line holds no more than that and one CR, plus the unread rest of at most two chunks
 *   (a piece keeps its chunk alive): a file is never loaded whole, and a line that never ends is
 *   refused as soon as it is too long.
 * - **Strict UTF-8:** each line is decoded only once it is complete, so a character split across
 *   chunks is whole, and a malformed sequence refuses the line (`export-line-invalid`) rather than
 *   becoming U+FFFD. A byte-order mark is kept, never dropped, so JSON refuses it as before.
 * - **Lazy:** a line is decoded and yielded only when the reader asks for it. One that stops early
 *   (an export read as an anchor stops at its first link) reads and checks nothing after it.
 *
 * Empty lines are yielded as they are; each consumer skips a blank one. The final line needs no LF.
 * A stream's own error propagates unchanged, never as a format error. Returning or throwing out of
 * the loop closes the source.
 */
export async function* readSecurityAuditExportLines(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<string, void, undefined> {
  const limit = SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES;
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  for await (const chunk of source) {
    if (!(chunk instanceof Uint8Array)) {
      // A decoded string would already have substituted malformed bytes: never accepted.
      throw new TypeError("An export is read as bytes.");
    }
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(0x0a, start);
      const end = lf === -1 ? chunk.length : lf;
      // One byte more than the bound is room for a CRLF's CR, which is not counted.
      if (pendingBytes + (end - start) > limit + 1) {
        throw new SecurityAuditFormatError("export-line-too-large");
      }
      if (end > start) {
        pending.push(chunk.subarray(start, end));
        pendingBytes += end - start;
      }
      if (lf === -1) {
        break;
      }
      const line = joined(pending, pendingBytes);
      pending = [];
      pendingBytes = 0;
      start = lf + 1;
      yield decodedLine(line);
    }
  }
  if (pendingBytes > 0) {
    yield decodedLine(joined(pending, pendingBytes));
  }
}

function joined(pieces: readonly Uint8Array[], bytes: number): Uint8Array {
  if (pieces.length === 1) {
    return pieces[0] as Uint8Array;
  }
  const line = new Uint8Array(bytes);
  let offset = 0;
  for (const piece of pieces) {
    line.set(piece, offset);
    offset += piece.length;
  }
  return line;
}

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodedLine(bytes: Uint8Array): string {
  const content = bytes.at(-1) === 0x0d ? bytes.subarray(0, bytes.length - 1) : bytes;
  if (content.includes(0x0d)) {
    throw new SecurityAuditFormatError("export-line-invalid");
  }
  if (content.length > SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES) {
    throw new SecurityAuditFormatError("export-line-too-large");
  }
  try {
    return strict.decode(content);
  } catch {
    throw new SecurityAuditFormatError("export-line-invalid");
  }
}
