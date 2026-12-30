import type { RootKeyPrerequisite } from "./activation.js";

export type RootKeyCreationErrorCode =
  | "ENCRYPTION_ROOT_KEY_NOT_ALLOWED"
  | "ENCRYPTION_ROOT_KEY_ABSENT"
  | "ENCRYPTION_ROOT_KEY_EXISTS"
  | "ENCRYPTION_ROOT_KEY_FOUND_ANOTHER"
  | "ENCRYPTION_ROOT_KEY_UNRECORDED"
  | "ENCRYPTION_ROOT_KEY_UNUSABLE";

const messages: Readonly<Record<RootKeyCreationErrorCode, string>> = Object.freeze({
  ENCRYPTION_ROOT_KEY_ABSENT: "This installation has no root key to rotate.",
  ENCRYPTION_ROOT_KEY_EXISTS:
    "This installation already has a root key, and must keep it: another could not read what is encrypted. If its file is missing, put it back from its copy.",
  ENCRYPTION_ROOT_KEY_FOUND_ANOTHER:
    "The key directory holds a root key version this command did not expect. Nothing was changed.",
  ENCRYPTION_ROOT_KEY_NOT_ALLOWED: "This installation may not have a root key yet.",
  ENCRYPTION_ROOT_KEY_UNRECORDED:
    "The root key could not be recorded in the database. A key file already written was kept: run the command again to record that same key.",
  ENCRYPTION_ROOT_KEY_UNUSABLE:
    "The present root key does not open every domain key, so nothing was changed. Run Doctor.",
});

/** Why a root key was not created or rotated: a fixed code and message, never a path or a key. Apart from
 * `root-key.ts`, so that a command can print it without being able to make a root key. */
export class RootKeyCreationError extends Error {
  readonly code: RootKeyCreationErrorCode;
  /** What is missing, only on `ENCRYPTION_ROOT_KEY_NOT_ALLOWED`. */
  readonly missing: readonly RootKeyPrerequisite[];

  constructor(code: RootKeyCreationErrorCode, missing: readonly RootKeyPrerequisite[] = []) {
    super(messages[code]);
    this.name = "RootKeyCreationError";
    this.code = code;
    this.missing = Object.freeze([...missing]);
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}
