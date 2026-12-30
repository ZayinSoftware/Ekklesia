import { PROTECTED_PLACEHOLDER } from "./protected.js";

/**
 * Keeps envelopes, wrapped keys, and lookup tokens out of the API's log (ADR 0081 §12). Core has no
 * logger object: the API and every module write lines with `console`, which reaches the process's two
 * output streams. The guard sits there, so it covers whoever wrote the line. A `Protected` value needs no help: it already prints as
 * `[protected]`.
 *
 * It matches the prefix and everything that may follow it, so a damaged or cut one is replaced too.
 */
const PREFIXES: readonly string[] = Object.freeze(["ekx1.", "ekt1.", "ekw1."]);
const envelopePattern = /ek[twx]1\.[A-Za-z0-9._-]*/gu;
/** What may follow the prefix, from the start of a text on. */
const bodyPattern = /^[A-Za-z0-9._-]*/u;

export function redactEnvelopes(text: string): string {
  return PREFIXES.some((prefix) => text.includes(prefix))
    ? text.replace(envelopePattern, PROTECTED_PLACEHOLDER)
    : text;
}

/** Whether `text` ends within an envelope, which what is written next may then continue. */
function endsInEnvelope(text: string): boolean {
  return PREFIXES.some((prefix) => {
    const at = text.lastIndexOf(prefix);
    return at >= 0 && text.slice(at).replace(bodyPattern, "") === "";
  });
}

/** The start of a prefix that `text` ends with, or nothing. */
function begunPrefix(text: string): string {
  for (
    let length = Math.max(...PREFIXES.map((prefix) => prefix.length)) - 1;
    length > 0;
    length--
  ) {
    const end = text.slice(-length);
    if (end.length === length && PREFIXES.some((prefix) => prefix.startsWith(end))) return end;
  }
  return "";
}

/**
 * `redactEnvelopes` for text that is written in pieces, cut anywhere. One envelope is replaced once,
 * however many pieces it comes in.
 *
 * It holds nothing back, so nothing is lost when the process stops. When the prefix itself is cut, its
 * first characters are therefore already out (`ek[protected]`). They are the same in every envelope.
 */
export function createEnvelopeRedactor(): (piece: string) => string {
  let begun = "";
  let inside = false;
  return (piece) => {
    const rest = inside ? piece.replace(bodyPattern, "") : piece;
    if (rest === "") return "";
    const text = begun + rest;
    const redacted = redactEnvelopes(text);
    // What was begun has been written: it is not written again, unless as part of the placeholder.
    const completed = PREFIXES.some((prefix) => text.startsWith(prefix));
    const safe = completed ? redacted : redacted.slice(begun.length);
    inside = endsInEnvelope(text);
    begun = inside ? "" : begunPrefix(text);
    return safe;
  };
}

/** What `guardLogStream` needs of `process.stdout` and `process.stderr`. */
export interface LogStream {
  write: NodeJS.WriteStream["write"];
  end?: NodeJS.WriteStream["end"];
}

/**
 * Replaces every envelope in what `stream` writes from now on, also one that several writes, or the
 * last one in `end`, carry between them. Returns the function that puts the stream's own functions
 * back.
 */
export function guardLogStream(stream: LogStream): () => void {
  const originalWrite = stream.write;
  const originalEnd = stream.end;
  const redact = createEnvelopeRedactor();

  // Latin-1 gives every byte a character of its own, so a character cut between two writes stays whole.
  const redactBytes = (bytes: Uint8Array): Uint8Array => {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
    const safe = redact(text);
    return safe === text ? bytes : Buffer.from(safe, "latin1");
  };

  const write = (chunk: unknown, ...rest: unknown[]): boolean => {
    const [encoding, ...others] = rest;
    if (
      typeof chunk === "string" &&
      typeof encoding === "string" &&
      Buffer.isEncoding(encoding) &&
      !/^utf-?8$/iu.test(encoding)
    ) {
      // Text that stands for other bytes, such as hexadecimal: what counts is the bytes.
      const bytes = redactBytes(Buffer.from(chunk, encoding));
      return Reflect.apply(originalWrite, stream, [bytes, ...others]) as boolean;
    }
    const safe =
      typeof chunk === "string"
        ? redact(chunk)
        : chunk instanceof Uint8Array
          ? redactBytes(chunk)
          : chunk;
    return Reflect.apply(originalWrite, stream, [safe, ...rest]) as boolean;
  };
  const guardedWrite = write as LogStream["write"];
  stream.write = guardedWrite;

  let guardedEnd: LogStream["end"];
  if (originalEnd !== undefined) {
    // A stream writes what `end` is given without calling its own `write`.
    guardedEnd = ((...given: unknown[]) => {
      const [chunk, encoding] = given;
      if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) {
        return Reflect.apply(originalEnd, stream, given);
      }
      write(chunk, ...(typeof encoding === "string" ? [encoding] : []));
      return Reflect.apply(
        originalEnd,
        stream,
        given.filter((entry) => typeof entry === "function"),
      );
    }) as NonNullable<LogStream["end"]>;
    stream.end = guardedEnd;
  }

  return () => {
    if (stream.write === guardedWrite) stream.write = originalWrite;
    if (originalEnd !== undefined && stream.end === guardedEnd) stream.end = originalEnd;
  };
}
