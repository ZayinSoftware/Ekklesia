/**
 * The design-token contract: what a semantic token is, what makes one valid, and how a validated
 * registry is built from a declaration list.
 *
 * This package has **no dependencies at all**, exactly like `@ekklesia/module-ui-sdk` and for the
 * same reason (ADR 0024): it is imported by browser programs — the Dashboard shell, a module's own
 * UI artifact, a contributed renderer — and a design contract that dragged a backend type graph
 * behind it would put Node's global declarations back into every one of them. Nothing here reads
 * `process`, touches a filesystem, or imports a platform contract.
 */

/**
 * The closed set of token families. A token's category is **derived from the first segment of its
 * name** rather than declared separately, so a token can never claim one category while being named
 * for another, and a future theme editor can group the registry without a second source of truth.
 */
export const DESIGN_TOKEN_CATEGORIES = [
  "background",
  "text",
  "accent",
  "border",
  "status",
  "state",
  "typography",
  "spacing",
  "radius",
  "shadow",
  "control",
  "motion",
  "layer",
] as const;

export type DesignTokenCategory = (typeof DESIGN_TOKEN_CATEGORIES)[number];

const categories: ReadonlySet<string> = new Set(DESIGN_TOKEN_CATEGORIES);

/** The one prefix every Ekklesia global theme variable uses. A module may reference these and may
 * define its own differently-prefixed private aliases; it may never define one of these. */
export const DESIGN_TOKEN_VARIABLE_PREFIX = "--ekklesia-";

/**
 * Dotted, lowercase, kebab-cased segments with at least two segments — `background.page`, not
 * `page`. The first segment is the category, so a one-segment name has no family to belong to.
 */
const TOKEN_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/u;

/** The CSS custom-property identifier grammar this package will emit, checked against the derived
 * name rather than trusted. A value that cannot pass this can never reach a stylesheet. */
const CSS_VARIABLE_PATTERN = /^--ekklesia-[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * The bound on a token's default value.
 *
 * A design token is a small, declarative constant — a color, a length, a font stack, a shadow — and
 * every fragment rejected below is either an injection vector or a sign that arbitrary CSS is being
 * smuggled through the token registry into a `<style>` element. Rejecting them is what "no unbounded
 * arbitrary values" means concretely: the registry stays a value table rather than a second,
 * unreviewed stylesheet.
 */
export const DESIGN_TOKEN_VALUE_MAX_LENGTH = 160;

const FORBIDDEN_VALUE_FRAGMENTS = [
  ";",
  "{",
  "}",
  "<",
  ">",
  "/*",
  "*/",
  "@",
  "url(",
  "expression(",
  "!important",
] as const;

export const DESIGN_TOKEN_LABEL_MAX_LENGTH = 80;
export const DESIGN_TOKEN_DESCRIPTION_MAX_LENGTH = 240;

/** What a token declaration says. Everything else about a token is derived. */
export interface DesignTokenInput {
  /** `category.rest-of-name`, lowercase kebab-case segments. */
  readonly name: string;
  /** Short human-readable name, for a future theme editor's field label. */
  readonly label: string;
  /** What the token means and when to reach for it. Enumerable, never rendered by the platform. */
  readonly description: string;
  /** The default CSS value installed at a host root: the light value, for a colour. */
  readonly value: string;
  /**
   * The value in the dark colour scheme, when it differs (ADR 0060). A token without one keeps its
   * value in both schemes — a length, a weight, a font stack. Validated exactly like `value`.
   */
  readonly dark?: string;
  /**
   * The value when motion is reduced (ADR 0060), for a motion token: a duration of zero. A token
   * without one is unaffected by the motion preference. Validated exactly like `value`.
   */
  readonly reduced?: string;
}

/** A validated token: its declaration plus the two derived facts callers actually consume. */
export interface DesignToken extends DesignTokenInput {
  readonly category: DesignTokenCategory;
  /** `--ekklesia-<name with dots replaced by dashes>`. */
  readonly cssVariable: string;
}

export type DesignTokenErrorCode =
  | "DESIGN_TOKEN_NAME_INVALID"
  | "DESIGN_TOKEN_CATEGORY_UNKNOWN"
  | "DESIGN_TOKEN_VARIABLE_INVALID"
  | "DESIGN_TOKEN_LABEL_INVALID"
  | "DESIGN_TOKEN_DESCRIPTION_INVALID"
  | "DESIGN_TOKEN_VALUE_INVALID"
  | "DESIGN_TOKEN_DUPLICATE"
  | "DESIGN_TOKEN_UNKNOWN"
  | "DESIGN_TOKEN_SCOPE_INVALID";

const errorMessages: Readonly<Record<DesignTokenErrorCode, string>> = Object.freeze({
  DESIGN_TOKEN_NAME_INVALID:
    "A design token name must be at least two lowercase kebab-case segments separated by dots.",
  DESIGN_TOKEN_CATEGORY_UNKNOWN: "A design token's first name segment must be a known category.",
  DESIGN_TOKEN_VARIABLE_INVALID:
    "A design token must derive a valid --ekklesia- CSS custom property identifier.",
  DESIGN_TOKEN_LABEL_INVALID: "A design token must declare a bounded, non-empty label.",
  DESIGN_TOKEN_DESCRIPTION_INVALID: "A design token must declare a bounded, non-empty description.",
  DESIGN_TOKEN_VALUE_INVALID:
    "A design token value must be a bounded literal CSS value with no declaration, comment, at-rule, url(), or !important syntax.",
  DESIGN_TOKEN_DUPLICATE: "A design token name is declared more than once.",
  DESIGN_TOKEN_UNKNOWN: "That design token is not registered.",
  DESIGN_TOKEN_SCOPE_INVALID: 'A design token stylesheet scope must be "root" or "host".',
});

/**
 * Carries a stable code and a fixed message, never the offending token name or value — the same
 * sanitization rule every other Ekklesia error boundary follows. The rejected declaration is
 * visible to the developer who wrote it, in the source file that failed to load.
 */
export class DesignTokenError extends Error {
  readonly code: DesignTokenErrorCode;

  constructor(code: DesignTokenErrorCode) {
    super(errorMessages[code]);
    this.name = "DesignTokenError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

function isBoundedText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

/** Written as a code-point scan rather than a character-class regex: a regex spelling of this range
 * has to contain the control characters themselves, which is both unreadable and exactly the kind of
 * literal the linter refuses. */
function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || codePoint === 0x7f) {
      return true;
    }
  }
  return false;
}

function isTokenValue(value: unknown): value is string {
  if (!isBoundedText(value, DESIGN_TOKEN_VALUE_MAX_LENGTH)) {
    return false;
  }
  if (value !== value.trim() || containsControlCharacter(value)) {
    return false;
  }
  if (value.includes("\\")) {
    return false;
  }
  return !FORBIDDEN_VALUE_FRAGMENTS.some((fragment) => value.includes(fragment));
}

export function designTokenVariableName(name: string): string {
  return `${DESIGN_TOKEN_VARIABLE_PREFIX}${name.split(".").join("-")}`;
}

function validateToken(input: DesignTokenInput): DesignToken {
  if (typeof input.name !== "string" || !TOKEN_NAME_PATTERN.test(input.name)) {
    throw new DesignTokenError("DESIGN_TOKEN_NAME_INVALID");
  }
  const category = input.name.split(".")[0] as string;
  if (!categories.has(category)) {
    throw new DesignTokenError("DESIGN_TOKEN_CATEGORY_UNKNOWN");
  }
  const cssVariable = designTokenVariableName(input.name);
  if (!CSS_VARIABLE_PATTERN.test(cssVariable)) {
    throw new DesignTokenError("DESIGN_TOKEN_VARIABLE_INVALID");
  }
  if (!isBoundedText(input.label, DESIGN_TOKEN_LABEL_MAX_LENGTH)) {
    throw new DesignTokenError("DESIGN_TOKEN_LABEL_INVALID");
  }
  if (!isBoundedText(input.description, DESIGN_TOKEN_DESCRIPTION_MAX_LENGTH)) {
    throw new DesignTokenError("DESIGN_TOKEN_DESCRIPTION_INVALID");
  }
  if (!isTokenValue(input.value)) {
    throw new DesignTokenError("DESIGN_TOKEN_VALUE_INVALID");
  }
  if (input.dark !== undefined && !isTokenValue(input.dark)) {
    throw new DesignTokenError("DESIGN_TOKEN_VALUE_INVALID");
  }
  if (input.reduced !== undefined && !isTokenValue(input.reduced)) {
    throw new DesignTokenError("DESIGN_TOKEN_VALUE_INVALID");
  }
  return Object.freeze({
    category: category as DesignTokenCategory,
    cssVariable,
    description: input.description,
    label: input.label,
    name: input.name,
    value: input.value,
    ...(input.dark === undefined ? {} : { dark: input.dark }),
    ...(input.reduced === undefined ? {} : { reduced: input.reduced }),
  });
}

/** Where a generated token stylesheet installs its declarations. `root` targets a document, `host`
 * targets the element a shadow root is attached to. There is deliberately no caller-chosen selector:
 * an arbitrary selector string is exactly the unbounded value this package refuses everywhere else. */
export type DesignTokenScope = "root" | "host";

/** The colour schemes a token can carry a value for. */
export type DesignTokenColorScheme = "light" | "dark";

/**
 * The attribute a host sets on its theme root to choose an appearance (ADR 0060): `light` or `dark`
 * forces that scheme; anything else, including its absence, follows `prefers-color-scheme`.
 */
export const DESIGN_TOKEN_APPEARANCE_ATTRIBUTE = "data-ekklesia-appearance";

/**
 * The attribute a host sets on its theme root to choose motion (ADR 0060): `reduce` forces reduced
 * motion; `allow` keeps full motion even when the system asks for less; anything else, including its
 * absence, follows `prefers-reduced-motion`.
 */
export const DESIGN_TOKEN_MOTION_ATTRIBUTE = "data-ekklesia-motion";

export interface DesignTokenRegistry<Name extends string = string> {
  /** Every token, in declaration order. Stable, frozen, and the enumeration a theme editor reads. */
  list(): readonly DesignToken[];
  /** Every token in one category, in declaration order. */
  listByCategory(category: DesignTokenCategory): readonly DesignToken[];
  has(name: unknown): boolean;
  /** The validated token, or `undefined`. Takes `unknown` so a lookup from untyped data fails
   * closed rather than assuming validation already happened. */
  get(name: unknown): DesignToken | undefined;
  /** `--ekklesia-…` for a registered token. Throws `DesignTokenError` for anything else. */
  variable(name: Name): string;
  /** `var(--ekklesia-…)` for a registered token — what component code actually writes. */
  reference(name: Name): string;
  /** The value of a registered token in one colour scheme. Throws `DesignTokenError` otherwise. */
  valueFor(name: Name, scheme: DesignTokenColorScheme): string;
  /**
   * The complete theme, ready to install at a host root: every default value, and — when the
   * registry has them — the dark values and the reduced-motion values, each selected by CSS alone
   * (ADR 0060). A registry with neither emits exactly one rule.
   */
  stylesheet(scope?: DesignTokenScope): string;
}

function declarationBlock(
  tokens: readonly DesignToken[],
  pick: (token: DesignToken) => string | undefined,
  extra: readonly string[] = [],
): string {
  const lines = tokens.flatMap((token) => {
    const value = pick(token);
    return value === undefined ? [] : [`  ${token.cssVariable}: ${value};`];
  });
  return [...extra.map((line) => `  ${line};`), ...lines].join("\n");
}

/**
 * The selectors one scope uses. `root` is a document; `host` is an isolated root with no inheriting
 * ancestor, whose host element carries the attributes. Fixed strings — never a caller's selector.
 */
function selectorsFor(scope: DesignTokenScope) {
  const appearance = DESIGN_TOKEN_APPEARANCE_ATTRIBUTE;
  const motion = DESIGN_TOKEN_MOTION_ATTRIBUTE;
  return scope === "root"
    ? {
        base: ":root",
        darkExplicit: `:root[${appearance}="dark"]`,
        darkSystem: `:root:not([${appearance}="light"])`,
        reducedExplicit: `:root[${motion}="reduce"]`,
        reducedSystem: `:root:not([${motion}="allow"])`,
      }
    : {
        base: ":host",
        darkExplicit: `:host([${appearance}="dark"])`,
        darkSystem: `:host(:not([${appearance}="light"]))`,
        reducedExplicit: `:host([${motion}="reduce"])`,
        reducedSystem: `:host(:not([${motion}="allow"]))`,
      };
}

/**
 * Validates a declaration list and returns the immutable registry built from it.
 *
 * Every rule is enforced here rather than at review time: an invalid name, an unknown category, a
 * malformed derived CSS identifier, an empty or overlong label or description, a value that is not
 * a bounded literal, and a duplicate name each throw. A registry that constructs is therefore a
 * registry that can be emitted as CSS without escaping, because nothing that needs escaping can be
 * in it.
 */
export function createDesignTokenRegistry<const Tokens extends readonly DesignTokenInput[]>(
  declarations: Tokens,
): DesignTokenRegistry<Tokens[number]["name"]> {
  const byName = new Map<string, DesignToken>();
  for (const declaration of declarations) {
    const token = validateToken(declaration);
    if (byName.has(token.name)) {
      throw new DesignTokenError("DESIGN_TOKEN_DUPLICATE");
    }
    byName.set(token.name, token);
  }

  const tokens = Object.freeze([...byName.values()]);
  const byCategory = new Map<DesignTokenCategory, readonly DesignToken[]>(
    DESIGN_TOKEN_CATEGORIES.map((category) => [
      category,
      Object.freeze(tokens.filter((token) => token.category === category)),
    ]),
  );

  function requireToken(name: unknown): DesignToken {
    const token = typeof name === "string" ? byName.get(name) : undefined;
    if (!token) {
      throw new DesignTokenError("DESIGN_TOKEN_UNKNOWN");
    }
    return token;
  }

  return Object.freeze({
    get: (name: unknown): DesignToken | undefined =>
      typeof name === "string" ? byName.get(name) : undefined,
    has: (name: unknown): boolean => typeof name === "string" && byName.has(name),
    list: (): readonly DesignToken[] => tokens,
    listByCategory: (category: DesignTokenCategory): readonly DesignToken[] =>
      byCategory.get(category) ?? Object.freeze([]),
    reference: (name: string): string => `var(${requireToken(name).cssVariable})`,
    stylesheet: (scope: DesignTokenScope = "root"): string => {
      if (scope !== "root" && scope !== "host") {
        throw new DesignTokenError("DESIGN_TOKEN_SCOPE_INVALID");
      }
      const selectors = selectorsFor(scope);
      const themed = tokens.some((token) => token.dark !== undefined);
      const moving = tokens.some((token) => token.reduced !== undefined);
      // `color-scheme` goes with the tokens, so native controls and scrollbars always match the
      // scheme the tokens are in — including inside an isolated root, which inherits it.
      const rules = [
        `${selectors.base} {\n${declarationBlock(
          tokens,
          (token) => token.value,
          themed ? ["color-scheme: light"] : [],
        )}\n}`,
      ];
      if (themed) {
        const dark = declarationBlock(tokens, (token) => token.dark, ["color-scheme: dark"]);
        rules.push(
          `@media (prefers-color-scheme: dark) {\n${selectors.darkSystem} {\n${dark}\n}\n}`,
          `${selectors.darkExplicit} {\n${dark}\n}`,
        );
      }
      if (moving) {
        const reduced = declarationBlock(tokens, (token) => token.reduced);
        rules.push(
          `@media (prefers-reduced-motion: reduce) {\n${selectors.reducedSystem} {\n${reduced}\n}\n}`,
          `${selectors.reducedExplicit} {\n${reduced}\n}`,
        );
      }
      return `${rules.join("\n")}\n`;
    },
    valueFor: (name: string, scheme: DesignTokenColorScheme): string => {
      const token = requireToken(name);
      return scheme === "dark" ? (token.dark ?? token.value) : token.value;
    },
    variable: (name: string): string => requireToken(name).cssVariable,
  });
}
