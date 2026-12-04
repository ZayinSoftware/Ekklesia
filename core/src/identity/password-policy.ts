/**
 * The password policy (ADR 0101): one function decides every newly set password, wherever it is set.
 *
 * The Better Auth seam (`password-enforcement.ts`) is the enforcement: every Core Better Auth
 * instance evaluates a password with this function before it hashes it. A host command may call it
 * too, for early feedback, and the seam then decides again. Nothing else reimplements or relaxes
 * it.
 *
 * What it checks (ADR 0101 §3 and §5), on exactly the form Better Auth hashes, `NFKC`:
 *
 * - **Length:** 15 to 128 Unicode code points. Nothing is trimmed, case-changed, or truncated.
 * - **Predictable passwords:** the sign-in address or its local part, and any password made entirely
 *   of context words (the Account's name and email, the church's name, the installation's domains,
 *   the product's name), with a bounded decoration and substitutions. Never because of a substring.
 * - **Expected constructions:** nothing but whitespace and separators, one unit repeated, or one run
 *   along the alphabet, the digits, or the keyboard's rows.
 *
 * - **Common passwords:** the bundled list (§4, `password-list.ts`), on the whole password. It is
 *   checked before anything else, so a missing or damaged list refuses every password, and looked up
 *   last, so it only ever adds refusals to the rules above.
 *
 * - **Compromised passwords (§6, optional):** when the operator turns it on, the breach check runs
 *   after every local check has passed, so a password the local checks refuse never causes an
 *   outbound request. It fails open: a degraded check leaves the password to the local checks, and
 *   is reported. The local checks always run.
 *
 * Fixed in code, the same in every environment: there is no setting that weakens any of it.
 * Nothing about a candidate is ever logged, kept, or put in an error.
 */

import { createPasswordHandoff } from "../password-breach/handoff.js";
import {
  type PasswordBreachCheckDegradedCause,
  type PasswordBreachChecker,
  type PasswordBreachOutcome,
  type PasswordHandoff,
  takePasswordHandoff,
} from "../password-breach/index.js";
import { loadPasswordList } from "../password-list/index.js";

/** ADR 0101 §3: the policy's bounds, in Unicode code points of the NFKC form. */
export const PASSWORD_MIN_CODE_POINTS = 15;
export const PASSWORD_MAX_CODE_POINTS = 128;

/** Why a password was refused: the reason classes of ADR 0101 §7. */
export type PasswordRefusalReason = "length" | "common" | "predictable" | "compromised";

/** The stable error codes of ADR 0101 §8. */
export type PasswordRefusalCode =
  | "PASSWORD_TOO_SHORT"
  | "PASSWORD_TOO_LONG"
  | "PASSWORD_COMMON"
  | "PASSWORD_PREDICTABLE"
  | "PASSWORD_COMPROMISED";

/** ADR 0101 §8's short messages. Each states its reason; none shows the list or a score. */
export const PASSWORD_REFUSAL_MESSAGES: Readonly<Record<PasswordRefusalCode, string>> =
  Object.freeze({
    PASSWORD_TOO_SHORT: "Use at least 15 characters.",
    PASSWORD_TOO_LONG: "Use at most 128 characters.",
    PASSWORD_COMMON: "This password is commonly used. Choose another.",
    PASSWORD_PREDICTABLE:
      "This password is too easy to guess from your name, email, or church. Choose another.",
    PASSWORD_COMPROMISED: "This password has appeared in a data breach. Choose another.",
  });

/** ADR 0101 §8's guidance, offered on demand. */
export const PASSWORD_GUIDANCE = "A few unrelated words make a strong password you can remember.";

const REASON_OF: Readonly<Record<PasswordRefusalCode, PasswordRefusalReason>> = Object.freeze({
  PASSWORD_TOO_SHORT: "length",
  PASSWORD_TOO_LONG: "length",
  PASSWORD_COMMON: "common",
  PASSWORD_PREDICTABLE: "predictable",
  PASSWORD_COMPROMISED: "compromised",
});

/** The Account a password is for (ADR 0101 §2a), resolved from the path's authoritative source. */
export interface PasswordAccountContext {
  /** The sign-in email, as the identity system stores it. */
  readonly email: string;
  /** The display name. An empty name is the Account's real state and adds no words. */
  readonly name: string;
}

/**
 * One installation source (ADR 0101 §10): present with its value, or not configured. There is no
 * third state. A source that cannot be resolved fails the evaluation instead.
 */
export type PasswordInstallationSource<T> =
  | { readonly state: "present"; readonly value: T }
  | { readonly state: "not-configured" };

export interface PasswordInstallationContext {
  /** The church's configured name. Not stored anywhere yet (ADR 0101 §10, decision F). */
  readonly churchName: PasswordInstallationSource<string>;
  /** The host names of the installation's configured origins. */
  readonly domains: PasswordInstallationSource<readonly string[]>;
}

export interface PasswordEvaluationContext {
  readonly account: PasswordAccountContext;
  readonly installation: PasswordInstallationContext;
}

export type PasswordEvaluation =
  | {
      readonly accepted: true;
      /** Set when the breach check ran and degraded (ADR 0101 §6): judged by the local checks only. */
      readonly breachCheckDegraded?: PasswordBreachCheckDegradedCause;
    }
  | {
      readonly accepted: false;
      readonly code: PasswordRefusalCode;
      readonly reason: PasswordRefusalReason;
      readonly message: string;
    };

/** The product's own name, always a context word (ADR 0101 §5). */
const PRODUCT_NAME = "ekklesia";

/** At most this many context words, so evaluation stays bounded (ADR 0101 §5). */
const MAX_CONTEXT_WORDS = 32;
const MIN_CONTEXT_WORD_CODE_POINTS = 3;

/** The decoration a derived password may carry at its ends (ADR 0101 §5). */
const MAX_DECORATION_DIGITS = 6;
const MAX_DECORATION_SYMBOLS = 3;

/**
 * The fixed substitutions (ADR 0101 §5): a character in a password may stand for these letters of a
 * context word. A character always matches itself too.
 */
const SUBSTITUTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ["@", ["a"]],
  ["4", ["a"]],
  ["0", ["o"]],
  ["1", ["i", "l"]],
  ["3", ["e"]],
  ["5", ["s"]],
  ["$", ["s"]],
  ["7", ["t"]],
]);

/** The runs a password may not consist of (ADR 0101 §5, decision C): each read cyclically. */
const SEQUENCES: readonly string[] = Object.freeze([
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789",
  // The keyboard's rows in reading order: the digits row, then the three letter rows.
  "1234567890qwertyuiopasdfghjklzxcvbnm",
]);

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const DIGIT = /\p{Nd}/u;
const AT = "@";
/** Whitespace, and the separators the comparison form removes. */
const SEPARATORS = /[\s.\-_@]/gu;
/** The same, keeping `@`, which the derived rule reads as nothing or as `a`. */
const SEPARATORS_EXCEPT_AT = /[\s.\-_]/gu;

function refusal(code: PasswordRefusalCode): PasswordEvaluation {
  return Object.freeze({
    accepted: false,
    code,
    reason: REASON_OF[code],
    message: PASSWORD_REFUSAL_MESSAGES[code],
  });
}

const ACCEPTED: PasswordEvaluation = Object.freeze({ accepted: true });

function codePoints(value: string): string[] {
  return [...value];
}

/** NFKC, then lower case: the form every comparison starts from. */
function folded(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

/** ADR 0101 §5's comparison form: folded, with whitespace and `.`, `-`, `_`, `@` removed. */
function comparisonForm(value: string): string {
  return folded(value).replace(SEPARATORS, "");
}

/**
 * The form the derived rule reads (ADR 0101 §5, as clarified on review of pull request 1): the
 * comparison form with its `@` kept, because an `@` may stand for an `a` as well as for nothing.
 */
function derivedForm(value: string): string {
  return folded(value).replace(SEPARATORS_EXCEPT_AT, "");
}

/**
 * The context words (ADR 0101 §5): each value whole, with separators removed, and as its parts,
 * split at anything that is not a letter or a digit. Shorter than 3 code points is dropped, and the
 * set is capped at 32, the Account's words first.
 */
export function passwordContextWords(context: PasswordEvaluationContext): readonly string[] {
  const values: string[] = [];
  const email = folded(context.account.email);
  const at = email.lastIndexOf("@");
  const localPart = at >= 0 ? email.slice(0, at) : email;
  const emailDomain = at >= 0 ? email.slice(at + 1) : "";
  values.push(localPart, context.account.name);
  if (context.installation.churchName.state === "present") {
    values.push(context.installation.churchName.value);
  }
  values.push(email);
  if (context.installation.domains.state === "present") {
    values.push(...context.installation.domains.value);
  }
  values.push(PRODUCT_NAME);
  if (emailDomain.length > 0) {
    values.push(emailDomain);
  }

  const words: string[] = [];
  const seen = new Set<string>();
  const add = (word: string): void => {
    if (codePoints(word).length >= MIN_CONTEXT_WORD_CODE_POINTS && !seen.has(word)) {
      seen.add(word);
      words.push(word);
    }
  };
  for (const value of values) {
    const form = folded(value);
    add(form.replace(SEPARATORS, ""));
    for (const part of form.split(/[^\p{L}\p{N}]+/u)) {
      add(part);
    }
  }
  return Object.freeze(words.slice(0, MAX_CONTEXT_WORDS));
}

/** Whether one password character can stand for one context-word character. */
function characterMatches(password: string, word: string): boolean {
  return password === word || (SUBSTITUTIONS.get(password)?.includes(word) ?? false);
}

/** What one character of the derived form can be at the password's ends (ADR 0101 §5). */
type DecorationKind = "digit" | "symbol" | "nothing";

function decorationKind(character: string): DecorationKind | undefined {
  if (character === AT) {
    // `@` reads as nothing, so it is never counted against the allowance.
    return "nothing";
  }
  if (DIGIT.test(character)) {
    return "digit";
  }
  return LETTER_OR_DIGIT.test(character) ? undefined : "symbol";
}

interface DecorationCount {
  readonly digits: number;
  readonly symbols: number;
}

function withinAllowance(digits: number, symbols: number): boolean {
  return digits <= MAX_DECORATION_DIGITS && symbols <= MAX_DECORATION_SYMBOLS;
}

/**
 * The derived rule's question (ADR 0101 §5, as clarified on review of pull request 1): can `form` be
 * read as a decoration, then one or more context words, then a decoration?
 *
 * - **Every character is accounted for:** each is part of a context word, or decoration within the
 *   allowance (at most 6 digits and 3 symbols at the two ends together). Decoration is never removed
 *   only in part, so a password with more than the allowance is not a decorated context word.
 * - **A word's own characters stay its own.** A digit or symbol at a word's edge may be the word's
 *   (`john1985`, or `3` standing for the `e` of `ekklesia`), not decoration.
 * - **`@` reads as nothing, or as `a`:** it is passed over anywhere, as the comparison form removes
 *   it, and it may also stand for an `a` in a context word. So every password the comparison form
 *   alone refuses is still refused, `Gr@ceChurch2015!` is too, and an address's `@` between two
 *   context words still joins them.
 *
 * Bounded: at most 10 ways to begin (the allowance's 9 characters, or none), each one left-to-right
 * pass over at most 128 code points and the states of at most 32 words.
 */
function isDecoratedContextWords(form: readonly string[], words: readonly string[][]): boolean {
  const usable = words.filter((word) => word.length > 0 && word.length <= form.length);
  if (form.length === 0 || usable.length === 0) {
    return false;
  }

  // The decoration each tail of the form would be, if it is one at all.
  const suffixes = new Array<DecorationCount | undefined>(form.length + 1);
  suffixes[form.length] = { digits: 0, symbols: 0 };
  for (let index = form.length - 1; index >= 0; index -= 1) {
    const kind = decorationKind(form[index] as string);
    const rest = suffixes[index + 1];
    if (kind === undefined || rest === undefined) {
      break;
    }
    const digits = rest.digits + (kind === "digit" ? 1 : 0);
    const symbols = rest.symbols + (kind === "symbol" ? 1 : 0);
    if (!withinAllowance(digits, symbols)) {
      break;
    }
    suffixes[index] = { digits, symbols };
  }

  // The ways to begin: after each leading decoration within the allowance, including none. A run of
  // `@` adds none, because the words' own boundary passes over it.
  const starts: { readonly at: number; readonly used: DecorationCount }[] = [
    { at: 0, used: { digits: 0, symbols: 0 } },
  ];
  for (let index = 0, digits = 0, symbols = 0; index < form.length; index += 1) {
    const kind = decorationKind(form[index] as string);
    if (kind === undefined) {
      break;
    }
    if (kind === "nothing") {
      continue;
    }
    digits += kind === "digit" ? 1 : 0;
    symbols += kind === "symbol" ? 1 : 0;
    if (!withinAllowance(digits, symbols)) {
      break;
    }
    starts.push({ at: index + 1, used: { digits, symbols } });
  }

  // The states: before any word, between words after at least one, and inside a word at an offset.
  const BEFORE = 0;
  const BETWEEN = 1;
  const offsetOf: number[] = [];
  let size = 2;
  for (const word of usable) {
    offsetOf.push(size - 1);
    size += word.length - 1;
  }

  for (const start of starts) {
    let current = new Uint8Array(size);
    current[BEFORE] = 1;
    for (let index = start.at; ; index += 1) {
      const suffix = suffixes[index];
      if (
        current[BETWEEN] === 1 &&
        suffix !== undefined &&
        withinAllowance(start.used.digits + suffix.digits, start.used.symbols + suffix.symbols)
      ) {
        return true;
      }
      if (index === form.length) {
        break;
      }
      const character = form[index] as string;
      const next = new Uint8Array(size);
      let alive = false;
      const reach = (state: number): void => {
        next[state] = 1;
        alive = true;
      };
      // `@` reads as nothing wherever it stands.
      if (character === AT) {
        for (let state = 0; state < size; state += 1) {
          if (current[state] === 1) {
            reach(state);
          }
        }
      }
      if (current[BEFORE] === 1 || current[BETWEEN] === 1) {
        usable.forEach((word, which) => {
          if (characterMatches(character, word[0] as string)) {
            reach(word.length === 1 ? BETWEEN : (offsetOf[which] as number) + 1);
          }
        });
      }
      usable.forEach((word, which) => {
        const base = offsetOf[which] as number;
        for (let offset = 1; offset < word.length; offset += 1) {
          if (current[base + offset] === 1 && characterMatches(character, word[offset] as string)) {
            reach(offset + 1 === word.length ? BETWEEN : base + offset + 1);
          }
        }
      });
      if (!alive) {
        break;
      }
      current = next;
    }
  }
  return false;
}

/** ADR 0101 §5: check 1, the address rule, and check 2, the derived rule. */
function isPredictable(candidate: string, context: PasswordEvaluationContext): boolean {
  const address = folded(context.account.email);
  const at = address.lastIndexOf("@");
  const localPart = at >= 0 ? address.slice(0, at) : address;
  const compact = folded(candidate).replace(/\s/gu, "");
  if (compact === address || (localPart.length > 0 && compact === localPart)) {
    return true;
  }

  const words = passwordContextWords(context).map((word) => codePoints(word));
  return isDecoratedContextWords(codePoints(derivedForm(candidate)), words);
}

/** One unit repeated at least twice, such as `passwordpassword` or fifteen spaces. */
function isRepeatedUnit(form: readonly string[]): boolean {
  const length = form.length;
  for (let unit = 1; unit <= length / 2; unit += 1) {
    if (length % unit !== 0) {
      continue;
    }
    let repeats = true;
    for (let index = unit; index < length; index += 1) {
      if (form[index] !== form[index - unit]) {
        repeats = false;
        break;
      }
    }
    if (repeats) {
      return true;
    }
  }
  return false;
}

/** One run along a sequence, read cyclically, forwards or backwards. */
function isSequenceRun(form: string): boolean {
  if (form.length < 3) {
    return false;
  }
  const reversed = [...form].reverse().join("");
  return SEQUENCES.some((sequence) => {
    const cycle = sequence.repeat(Math.ceil(form.length / sequence.length) + 1);
    return cycle.includes(form) || cycle.includes(reversed);
  });
}

/**
 * ADR 0101 §5's expected constructions (decision C), on the whole password. Refused as `common`,
 * with its message, since each is a commonly chosen pattern, not one derived from the Account or the
 * installation (approved on review of pull request 1):
 *
 * - nothing but whitespace and separators, so an empty comparison form;
 * - one unit repeated, in the whole password or in its comparison form;
 * - one run along a sequence, in the comparison form.
 */
function isExpectedConstruction(candidate: string): boolean {
  const comparison = comparisonForm(candidate);
  return (
    comparison.length === 0 ||
    isRepeatedUnit(codePoints(folded(candidate))) ||
    isRepeatedUnit(codePoints(comparison)) ||
    isSequenceRun(comparison)
  );
}

/** What a caller may give besides the password and its context. */
export interface PasswordEvaluationOptions {
  /** For tests only: the list file. Always held to the pinned digest (`password-list.ts`). */
  readonly passwordListLocation?: URL;
  /** The breach checker, when the operator turned the check on (ADR 0101 §6). Off when absent. */
  readonly breachChecker?: PasswordBreachChecker;
  /**
   * Whether a handoff in the current async context may stand in for the breach check. Only the
   * seam sets it; the handoff still has to be for this exact candidate, unexpired, and unused.
   */
  readonly useHandoff?: boolean;
}

/** The breach step: never throws, so it can never turn into a failure that stops a password. */
async function breachOutcome(
  candidate: string,
  options: PasswordEvaluationOptions,
): Promise<PasswordBreachOutcome | undefined> {
  try {
    if (options.useHandoff === true) {
      const handed = takePasswordHandoff(candidate);
      if (handed !== undefined) {
        return handed;
      }
    }
    if (options.breachChecker === undefined) {
      return undefined;
    }
    return await options.breachChecker.check(candidate);
  } catch {
    return Object.freeze({ cause: "unavailable", kind: "degraded" });
  }
}

/** Every check, in order, with the breach outcome it ended on, if the check ran. */
async function evaluate(
  candidate: string,
  context: PasswordEvaluationContext,
  options: PasswordEvaluationOptions,
): Promise<{ readonly evaluation: PasswordEvaluation; readonly breach?: PasswordBreachOutcome }> {
  const list = loadPasswordList(options.passwordListLocation);
  const length = codePoints(candidate.normalize("NFKC")).length;
  if (length < PASSWORD_MIN_CODE_POINTS) {
    return { evaluation: refusal("PASSWORD_TOO_SHORT") };
  }
  if (length > PASSWORD_MAX_CODE_POINTS) {
    return { evaluation: refusal("PASSWORD_TOO_LONG") };
  }
  if (isExpectedConstruction(candidate)) {
    return { evaluation: refusal("PASSWORD_COMMON") };
  }
  if (isPredictable(candidate, context)) {
    return { evaluation: refusal("PASSWORD_PREDICTABLE") };
  }
  if (list.includes(candidate)) {
    return { evaluation: refusal("PASSWORD_COMMON") };
  }
  // Only now, with every local check passed, may anything leave the process.
  const breach = await breachOutcome(candidate, options);
  if (breach === undefined) {
    return { evaluation: ACCEPTED };
  }
  if (breach.kind === "found") {
    return { breach, evaluation: refusal("PASSWORD_COMPROMISED") };
  }
  if (breach.kind === "degraded") {
    return {
      breach,
      evaluation: Object.freeze({ accepted: true, breachCheckDegraded: breach.cause }),
    };
  }
  return { breach, evaluation: ACCEPTED };
}

/**
 * Decides one newly set password (ADR 0101). The local checks are bounded and offline; the breach
 * check, when on, is bounded by its own 2-second deadline and fails open.
 *
 * Throws {@link PasswordListUnavailableError} when the common-password list is missing, unreadable,
 * or not the pinned list: no password is accepted or refused without it. The breach check never
 * throws.
 */
export async function evaluateNewPassword(
  candidate: string,
  context: PasswordEvaluationContext,
  options: PasswordEvaluationOptions = {},
): Promise<PasswordEvaluation> {
  return (await evaluate(candidate, context, options)).evaluation;
}

/**
 * An early check (ADR 0101 §6, §8): the same evaluation, before the Account is created, and for an
 * accepted password whose breach check ran, a handoff holding that outcome. The caller creates the
 * Account inside `runWithPasswordHandoff(handoff, …)`, so the seam re-runs every local check but
 * doesn't ask the range service again. Never uses an existing handoff itself.
 */
export async function evaluateNewPasswordForHandoff(
  candidate: string,
  context: PasswordEvaluationContext,
  options: Omit<PasswordEvaluationOptions, "useHandoff"> = {},
): Promise<{ readonly evaluation: PasswordEvaluation; readonly handoff?: PasswordHandoff }> {
  const { breach, evaluation } = await evaluate(candidate, context, {
    ...options,
    useHandoff: false,
  });
  if (!evaluation.accepted || breach === undefined) {
    return { evaluation };
  }
  return { evaluation, handoff: createPasswordHandoff(candidate, breach) };
}
