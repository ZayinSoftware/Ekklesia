import { PROTECTED_PLACEHOLDER } from "./protected.js";

/**
 * Keeps envelopes out of the API's log (ADR 0081 §12). Core has no logger object: the API and every
 * module write lines with `console`, which reaches the process's two output streams. The guard sits
 * there, so it covers whoever wrote the line. A `Protected` value needs no help: it already prints as
 * `[protected]`.
 *
 * It matches the prefix and everything an envelope may hold after it, so a damaged or cut envelope is
 * replaced too.
 */
const envelopePattern = /ekx1\.[A-Za-z0-9._-]*/gu;

export function redactEnvelopes(text: string): string {
  return text.includes("ekx1.") ? text.replace(envelopePattern, PROTECTED_PLACEHOLDER) : text;
}

/** What `guardLogStream` needs of `process.stdout` and `process.stderr`. */
export interface LogStream {
  write: NodeJS.WriteStream["write"];
}

/**
 * Replaces every envelope in what `stream` writes from now on. Returns the function that puts the
 * stream's own `write` back.
 */
export function guardLogStream(stream: LogStream): () => void {
  const original = stream.write;
  const guarded = function (this: unknown, chunk: unknown, ...rest: unknown[]): boolean {
    let safe = chunk;
    if (typeof chunk === "string") {
      safe = redactEnvelopes(chunk);
    } else if (chunk instanceof Uint8Array) {
      const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      if (bytes.includes("ekx1.")) {
        safe = Buffer.from(redactEnvelopes(bytes.toString("utf8")), "utf8");
      }
    }
    return Reflect.apply(original, stream, [safe, ...rest]) as boolean;
  } as LogStream["write"];
  stream.write = guarded;
  return () => {
    if (stream.write === guarded) {
      stream.write = original;
    }
  };
}
