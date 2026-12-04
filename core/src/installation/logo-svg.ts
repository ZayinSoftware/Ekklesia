import { DOMParser } from "@xmldom/xmldom";
import {
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogoCheck,
  type InstallationLogoRefusal,
  LOGO_ACCEPTED,
  refuseLogo,
} from "./logo-checks.js";

/**
 * An SVG logo's check (ADR 0102 §9). A well-formed XML document is not necessarily a safe image, so
 * the parse only proves the document is XML; what decides is a strict allowlist of namespaces,
 * elements, attributes, references and CSS that a static logo needs and nothing more.
 *
 * **Parsing.** `@xmldom/xmldom` parses the file with every warning and error made fatal, after the
 * file is decoded as strict UTF-8 (the only encoding accepted) and checked for size and markup count
 * so the parser's own work is bounded. A document type declaration of any kind is refused before
 * parsing and again after it, so no DTD, internal or external entity, or external subset is ever
 * read; the parser never fetches anything in any case. Processing instructions other than the XML
 * declaration (`<?xml-stylesheet …?>`) are refused.
 *
 * **What a logo may contain.** The root is `<svg>` in the SVG namespace; every element is in the SVG
 * namespace and on {@link ALLOWED_ELEMENTS}; every attribute is on {@link ALLOWED_ATTRIBUTES} (or is
 * `data-*`, `aria-*`, `xlink:href`, `xml:space`, `xml:lang`, or a namespace declaration for SVG or
 * XLink). That excludes script, event handlers, `foreignObject`, links, embedded and external
 * images, and every animation element (which can change references after a check). References are
 * same-document only: `href` and `xlink:href` are `#fragment`, and `url()` is `url(#fragment)`.
 * CSS, in a `style` attribute or a `<style>` element, has no at-rules, no escapes, a property
 * allowlist, and only colour and same-document `url()` functions.
 *
 * **Bounds.** At most {@link SVG_MAX_DEPTH} levels and {@link SVG_MAX_NODES} nodes, at most
 * {@link SVG_MAX_USES} `<use>` elements, none of which may point at anything containing a `<use>`,
 * and at most {@link SVG_MAX_FILTER_PRIMITIVES} filter primitives, from a set without the costly or
 * referencing ones (`feImage`, `feTurbulence`, convolution, lighting, displacement).
 *
 * **References.** Every id is unique, so a reference names exactly one element. What a logo draws
 * is then measured through every kind of reference, not only `<use>`: a `<use>` draws a copy of its
 * target, a fill or stroke draws its pattern's content, a marker is drawn at each vertex of every
 * shape that inherits it, and a clip path, mask or filter is drawn for each element that uses it,
 * and any of them may reference more. Counting each copy, a logo draws at most
 * {@link SVG_MAX_RENDERED_ELEMENTS} elements, through chains of at most
 * {@link SVG_MAX_REFERENCE_DEPTH} references, and no reference leads back to itself. The measure
 * is an upper bound: a style sheet rule is matched by its last compound's type, classes and id only,
 * an inherited reference counts on every descendant it could reach even where a nearer declaration
 * replaces it, and a reference to a missing element counts as one. SVG 2's context paint
 * (`context-fill`, `context-stroke`), which paints a marker or a `<use>` copy with whatever
 * references it, is refused.
 *
 * The same check runs when a logo is uploaded and again before it is delivered, so a row written
 * outside the API is never served unchecked. Delivery also keeps `Content-Security-Policy:
 * default-src 'none'; style-src 'unsafe-inline'; sandbox` and `nosniff`, and the Dashboard renders
 * the logo only as an image; this check is one of those layers, not a replacement for them.
 */

/** The most nested levels an accepted SVG may have. */
export const SVG_MAX_DEPTH = 64;
/** The most nodes (elements, text, comments) an accepted SVG may have. */
export const SVG_MAX_NODES = 10_000;
/** The most `<use>` elements an accepted SVG may have. */
export const SVG_MAX_USES = 64;
/** The most filter primitives an accepted SVG may have. */
export const SVG_MAX_FILTER_PRIMITIVES = 32;
/** The most elements an accepted SVG may draw, counting each copy a reference makes. */
export const SVG_MAX_RENDERED_ELEMENTS = 50_000;
/**
 * The longest chain of references an accepted SVG may have. A shape filled with a pattern whose
 * content is masked by a mask whose content is filled with a gradient is a chain of three.
 */
export const SVG_MAX_REFERENCE_DEPTH = 16;
/** The most style sheet rules that may carry a reference. */
export const SVG_MAX_STYLE_REFERENCE_RULES = 256;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/";

/** Namespaces a declaration (`xmlns`, `xmlns:prefix`) may name. */
const DECLARABLE_NAMESPACES = new Set([SVG_NAMESPACE, XLINK_NAMESPACE]);

const FILTER_PRIMITIVES = new Set([
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feDropShadow",
  "feFlood",
  "feGaussianBlur",
  "feMerge",
  "feOffset",
]);

/** Elements whose only content is text (or nothing), never child elements. */
const TEXT_ONLY_ELEMENTS = new Set(["desc", "metadata", "style", "title"]);

/** Elements whose text is shown or used. Elsewhere, only white space is accepted. */
const TEXT_ELEMENTS = new Set([...TEXT_ONLY_ELEMENTS, "text", "textPath", "tspan"]);

/** Elements drawn only where something references them, never where they stand. */
const REFERENCED_ONLY_ELEMENTS = new Set([
  "clipPath",
  "defs",
  "filter",
  "linearGradient",
  "marker",
  "mask",
  "pattern",
  "radialGradient",
  "symbol",
]);

/** Elements a fill or stroke paints. */
const PAINTED_ELEMENTS = new Set([
  "circle",
  "ellipse",
  "line",
  "path",
  "polygon",
  "polyline",
  "rect",
  "text",
  "textPath",
  "tspan",
]);

/** Elements a marker is drawn on, at their vertices. */
const MARKED_ELEMENTS = new Set(["line", "path", "polygon", "polyline"]);

/** Inherited properties that reference a paint server, such as a pattern. */
const PAINT_PROPERTIES = new Set(["fill", "stroke"]);

/** Inherited properties that reference a marker. */
const MARKER_PROPERTIES = new Set(["marker", "marker-end", "marker-mid", "marker-start"]);

const ALLOWED_ELEMENTS = new Set([
  "circle",
  "clipPath",
  "defs",
  "desc",
  "ellipse",
  "feFuncA",
  "feFuncB",
  "feFuncG",
  "feFuncR",
  "feMergeNode",
  "filter",
  "g",
  "line",
  "linearGradient",
  "marker",
  "mask",
  "metadata",
  "path",
  "pattern",
  "polygon",
  "polyline",
  "radialGradient",
  "rect",
  "stop",
  "style",
  "svg",
  "symbol",
  "text",
  "textPath",
  "title",
  "tspan",
  "use",
  ...FILTER_PRIMITIVES,
]);

/**
 * CSS properties (and the presentation attributes of the same name) a logo may set. None of them
 * can load anything, animate, or run anything; those that take `url()` are held to `url(#id)`.
 */
const ALLOWED_PROPERTIES = new Set([
  "alignment-baseline",
  "baseline-shift",
  "clip",
  "clip-path",
  "clip-rule",
  "color",
  "color-interpolation",
  "color-interpolation-filters",
  "color-rendering",
  "direction",
  "display",
  "dominant-baseline",
  "enable-background",
  "fill",
  "fill-opacity",
  "fill-rule",
  "filter",
  "flood-color",
  "flood-opacity",
  "font",
  "font-family",
  "font-feature-settings",
  "font-kerning",
  "font-size",
  "font-size-adjust",
  "font-stretch",
  "font-style",
  "font-variant",
  "font-weight",
  "image-rendering",
  "isolation",
  "letter-spacing",
  "lighting-color",
  "line-height",
  "marker",
  "marker-end",
  "marker-mid",
  "marker-start",
  "mask",
  "mask-type",
  "mix-blend-mode",
  "opacity",
  "overflow",
  "paint-order",
  "shape-rendering",
  "stop-color",
  "stop-opacity",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-width",
  "text-anchor",
  "text-decoration",
  "text-rendering",
  "transform",
  "transform-box",
  "transform-origin",
  "unicode-bidi",
  "vector-effect",
  "visibility",
  "white-space",
  "word-spacing",
  "writing-mode",
]);

/** Unprefixed attributes a logo may carry, beyond {@link ALLOWED_PROPERTIES}. */
const ALLOWED_ATTRIBUTES = new Set([
  ...ALLOWED_PROPERTIES,
  "amplitude",
  "baseProfile",
  "class",
  "clipPathUnits",
  "cx",
  "cy",
  "d",
  "dx",
  "dy",
  "edgeMode",
  "exponent",
  "filterUnits",
  "fr",
  "fx",
  "fy",
  "gradientTransform",
  "gradientUnits",
  "height",
  "href",
  "id",
  "in",
  "in2",
  "intercept",
  "k1",
  "k2",
  "k3",
  "k4",
  "lang",
  "lengthAdjust",
  "markerHeight",
  "markerUnits",
  "markerWidth",
  "maskContentUnits",
  "maskUnits",
  "method",
  "mode",
  "offset",
  "operator",
  "orient",
  "pathLength",
  "patternContentUnits",
  "patternTransform",
  "patternUnits",
  "points",
  "preserveAspectRatio",
  "primitiveUnits",
  "r",
  "refX",
  "refY",
  "result",
  "role",
  "rotate",
  "rx",
  "ry",
  "side",
  "slope",
  "spacing",
  "spreadMethod",
  "startOffset",
  "stdDeviation",
  "style",
  "tableValues",
  "textLength",
  "type",
  "values",
  "version",
  "viewBox",
  "width",
  "x",
  "x1",
  "x2",
  "y",
  "y1",
  "y2",
]);

/** CSS and attribute functions a logo may use. `url` is further held to `url(#id)`. */
const ALLOWED_FUNCTIONS = new Set([
  "hsl",
  "hsla",
  "matrix",
  "rgb",
  "rgba",
  "rotate",
  "scale",
  "skewx",
  "skewy",
  "translate",
  "url",
]);

/** A same-document reference: `#` and an id, nothing that could leave the document. */
const FRAGMENT = /^#[\p{L}\p{N}_.:-]+$/u;
/** Any function call, in an attribute value or CSS. */
const FUNCTION_CALL = /([a-z][a-z0-9-]*)\s*\(/giu;
/** A `url(…)` argument: an unquoted, or single- or double-quoted, `#id`. */
const URL_ARGUMENT =
  /^url\(\s*(?:(#[\p{L}\p{N}_.:-]+)|"(#[\p{L}\p{N}_.:-]+)"|'(#[\p{L}\p{N}_.:-]+)')\s*\)/iu;
/** A CSS selector: type, class, id, universal, combinators and simple pseudo-classes. */
const SELECTOR = /^[\p{L}\p{N}_\-.#*,>+~:\s]+$/u;
/** Each part of a compound selector: a type or `*`, then `.class`, `#id` and `:pseudo` parts. */
const COMPOUND_PART = /(::?|[.#])?([^.#:]+)/gu;
/** Every `url(#id)` in a value; {@link checkFunctions} has already refused any other `url()`. */
const URL_REFERENCE =
  /url\(\s*(?:#([\p{L}\p{N}_.:-]+)|"#([\p{L}\p{N}_.:-]+)"|'#([\p{L}\p{N}_.:-]+)')\s*\)/giu;
/** SVG 2's context paint, which paints with whatever references the marker or `<use>`. */
const CONTEXT_PAINT = /context-(?:fill|stroke)/iu;
/** A number in path data or a list of points. */
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/giu;
/** A path data command. */
const PATH_COMMAND = /[achlmqstvz]/giu;
/** The XML declaration's encoding, when it names one. */
const DECLARED_ENCODING = /^<\?xml\s[^?]*?\bencoding\s*=\s*["']([^"']*)["']/u;

class SvgRefusal extends Error {
  constructor(
    readonly code: InstallationLogoRefusal,
    readonly reason: string,
  ) {
    super(reason);
  }
}

function refuse(code: InstallationLogoRefusal, reason: string): never {
  throw new SvgRefusal(code, reason);
}

/** Every function call in `value` is allowed, and every `url()` is same-document. */
function checkFunctions(value: string): void {
  for (const match of value.matchAll(FUNCTION_CALL)) {
    const name = (match[1] ?? "").toLowerCase();
    if (!ALLOWED_FUNCTIONS.has(name)) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-function");
    }
    if (name === "url" && !URL_ARGUMENT.test(value.slice(match.index))) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-external-reference");
    }
  }
}

/** Checks a value that CSS will read: an attribute's or a declaration's. */
function checkCssValue(value: string): void {
  // An escape can spell `url(` or a property name past any check that reads the text.
  if (value.includes("\\")) {
    refuse("INSTALLATION_LOGO_UNSAFE", "svg-css-escape");
  }
  checkFunctions(value);
}

/**
 * Empties each CSS string and drops each comment, so what remains can be read without a string or a
 * comment hiding a rule. A string's content can only matter inside `url()`, which
 * {@link URL_ARGUMENT} reads before this runs; a string that is exactly a `#fragment` is kept, so
 * the reference in `url("#id")` can be measured, and it can hold no `;`, brace, quote or comment.
 */
function stripCssStringsAndComments(css: string): string {
  let output = "";
  let index = 0;
  while (index < css.length) {
    const character = css[index];
    if (character === '"' || character === "'") {
      const end = css.indexOf(character, index + 1);
      if (end < 0 || /[\n\r\f]/u.test(css.slice(index + 1, end))) {
        refuse("INSTALLATION_LOGO_INVALID", "svg-css-string");
      }
      const content = css.slice(index + 1, end);
      output += FRAGMENT.test(content)
        ? `${character}${content}${character}`
        : `${character}${character}`;
      index = end + 1;
    } else if (character === "/" && css[index + 1] === "*") {
      const end = css.indexOf("*/", index + 2);
      if (end < 0) {
        refuse("INSTALLATION_LOGO_INVALID", "svg-css-comment");
      }
      output += " ";
      index = end + 2;
    } else {
      output += character;
      index += 1;
    }
  }
  return output;
}

/** One CSS declaration, its property lower-cased. */
type Declaration = { readonly property: string; readonly value: string };

/** One style sheet rule: its selector list and its declarations. */
type StyleRule = { readonly declarations: readonly Declaration[]; readonly selector: string };

/** Checks `name: value; …`, as in a `style` attribute or one rule's block. */
function checkDeclarations(block: string): Declaration[] {
  const declarations: Declaration[] = [];
  for (const declaration of block.split(";")) {
    if (declaration.trim() === "") {
      continue;
    }
    const colon = declaration.indexOf(":");
    const property = (colon < 0 ? declaration : declaration.slice(0, colon)).trim().toLowerCase();
    if (colon < 0 || !ALLOWED_PROPERTIES.has(property)) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-css-property");
    }
    declarations.push({ property, value: declaration.slice(colon + 1) });
  }
  return declarations;
}

/** Checks CSS before anything strips it: no at-rule, no escape, no markup, safe functions. */
function checkCssText(css: string): string {
  if (/[@\\<]/u.test(css)) {
    refuse("INSTALLATION_LOGO_UNSAFE", "svg-css-at-rule-or-escape");
  }
  // Functions are read with their strings, so `url("#a")` is checked as written.
  checkFunctions(css);
  return stripCssStringsAndComments(css);
}

function checkStyleAttribute(value: string): Declaration[] {
  return checkDeclarations(checkCssText(value));
}

/** Checks a `<style>` element's text: plain rules, `selector { declarations }`, nothing nested. */
function checkStyleSheet(css: string): StyleRule[] {
  const rules: StyleRule[] = [];
  const code = checkCssText(css);
  let rest = code;
  while (rest.trim() !== "") {
    const open = rest.indexOf("{");
    const close = rest.indexOf("}");
    if (open < 0 || close < open) {
      refuse("INSTALLATION_LOGO_INVALID", "svg-css-rule");
    }
    const selector = rest.slice(0, open).trim();
    const block = rest.slice(open + 1, close);
    if (selector === "" || !SELECTOR.test(selector) || block.includes("{")) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-css-selector");
    }
    rules.push({ declarations: checkDeclarations(block), selector });
    rest = rest.slice(close + 1);
  }
  return rules;
}

/** Element nodes only, for the narrow DOM surface this needs. */
type SvgNode = {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly nodeValue: string | null;
  readonly childNodes: ArrayLike<SvgNode>;
  readonly namespaceURI?: string | null;
  readonly localName?: string | null;
  readonly attributes?: ArrayLike<{
    readonly name: string;
    readonly localName: string | null;
    readonly namespaceURI: string | null;
    readonly value: string;
  }>;
  readonly data?: string;
};

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;
const PROCESSING_INSTRUCTION_NODE = 7;
const COMMENT_NODE = 8;
const DOCUMENT_TYPE_NODE = 10;

/** A same-document reference, by the property (or `href`) that makes it. */
type Reference = { readonly id: string; readonly property: string };

/** One element's or one rule's references, by how they reach what is drawn. */
type References = {
  /** Marker references, which descendants inherit. */
  readonly markers: Reference[];
  /** References that apply to the element alone: `href`, `clip-path`, `mask`, `filter`. */
  readonly own: Reference[];
  /** Fill and stroke references, which descendants inherit. */
  readonly paint: Reference[];
};

function noReferences(): References {
  return { markers: [], own: [], paint: [] };
}

function referenceCount(references: References): number {
  return references.markers.length + references.own.length + references.paint.length;
}

/** Records each `url(#id)` in one property's value, refusing context paint. */
function collectReferences(property: string, value: string, into: References): void {
  if (PAINT_PROPERTIES.has(property) && CONTEXT_PAINT.test(value)) {
    refuse("INSTALLATION_LOGO_UNSAFE", "svg-context-paint");
  }
  for (const match of value.matchAll(URL_REFERENCE)) {
    const reference = { id: match[1] ?? match[2] ?? match[3] ?? "", property };
    if (PAINT_PROPERTIES.has(property)) {
      into.paint.push(reference);
    } else if (MARKER_PROPERTIES.has(property)) {
      into.markers.push(reference);
    } else {
      into.own.push(reference);
    }
  }
}

function checkAttributes(element: SvgNode, references: References): void {
  for (const attribute of Array.from(element.attributes ?? [])) {
    const { localName, namespaceURI, value } = attribute;
    const name = localName ?? attribute.name;
    if (namespaceURI === XMLNS_NAMESPACE) {
      if (!DECLARABLE_NAMESPACES.has(value)) {
        refuse("INSTALLATION_LOGO_UNSAFE", "svg-namespace");
      }
      continue;
    }
    if (namespaceURI === XML_NAMESPACE) {
      if (name !== "space" && name !== "lang") {
        refuse("INSTALLATION_LOGO_UNSAFE", "svg-attribute");
      }
      continue;
    }
    const isHref =
      (namespaceURI === XLINK_NAMESPACE && name === "href") ||
      (namespaceURI === null && name === "href");
    if (isHref) {
      if (!FRAGMENT.test(value)) {
        refuse("INSTALLATION_LOGO_UNSAFE", "svg-external-reference");
      }
      references.own.push({ id: value.slice(1), property: "href" });
      continue;
    }
    if (namespaceURI !== null) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-attribute");
    }
    const isData = name.startsWith("data-") || name.startsWith("aria-");
    if (!isData && !ALLOWED_ATTRIBUTES.has(name)) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-attribute");
    }
    if (name === "style") {
      for (const declaration of checkStyleAttribute(value)) {
        collectReferences(declaration.property, declaration.value, references);
      }
    } else {
      checkCssValue(value);
      collectReferences(name, value, references);
    }
  }
}

function attributeValue(element: SvgNode, name: string): string | undefined {
  for (const attribute of Array.from(element.attributes ?? [])) {
    if (attribute.namespaceURI === null && attribute.name === name) {
      return attribute.value;
    }
  }
  return undefined;
}

function countMatches(value: string | undefined, pattern: RegExp): number {
  return value === undefined ? 0 : (value.match(pattern)?.length ?? 0);
}

/**
 * At most how many vertices a marker is drawn at on this element: every path segment ends at a
 * vertex and takes at least one number or is a close command, so numbers and commands bound them.
 * Zero for an element that takes no markers.
 */
function markerVertices(name: string, element: SvgNode): number {
  switch (name) {
    case "line":
      return 2;
    case "path": {
      const data = attributeValue(element, "d");
      return countMatches(data, NUMBER) + countMatches(data, PATH_COMMAND) + 1;
    }
    case "polygon":
    case "polyline":
      return countMatches(attributeValue(element, "points"), NUMBER) + 1;
    default:
      return 0;
  }
}

/** Reference groups in effect on an element: its own, then each ancestor's, nearest first. */
type Inherited = { readonly group: readonly Reference[]; readonly next: Inherited } | undefined;

function inherit(from: Inherited, groups: readonly (readonly Reference[])[]): Inherited {
  let inherited = from;
  for (const group of groups) {
    inherited = { group, next: inherited };
  }
  return inherited;
}

function* referencesIn(inherited: Inherited): Generator<Reference> {
  for (let link = inherited; link !== undefined; link = link.next) {
    yield* link.group;
  }
}

/** What the reference measure needs to know about one element. */
type LogoElement = {
  readonly children: LogoElement[];
  /** Lower-cased, for matching style sheet selectors. */
  readonly classes: readonly string[];
  /** Lower-cased, for matching style sheet selectors. */
  readonly selectorId: string | undefined;
  readonly name: string;
  readonly parent: LogoElement | undefined;
  /** At most how many vertices a marker is drawn at; zero if it takes none. */
  readonly vertices: number;
  /** Groups of references, one for the element's own attributes and one for each rule it matches. */
  readonly markers: (readonly Reference[])[];
  readonly own: (readonly Reference[])[];
  readonly paint: (readonly Reference[])[];
  inheritedMarkers: Inherited;
  inheritedPaint: Inherited;
};

function containsUse(element: LogoElement): boolean {
  const stack: LogoElement[] = [element];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (next.name === "use") {
      return true;
    }
    for (const child of next.children) {
      stack.push(child);
    }
  }
  return false;
}

/**
 * The part of one selector that decides which element it styles, read loosely: the last compound's
 * type, id and classes. Combinators and pseudo-classes only narrow a match, so leaving them out can
 * only match more elements, never fewer.
 */
type Subject = {
  readonly classes: readonly string[];
  readonly id: string | undefined;
  readonly type: string | undefined;
};

function subjectsOf(selectorList: string): Subject[] {
  const subjects = new Map<string, Subject>();
  for (const selector of selectorList.split(",")) {
    const compound =
      selector
        .trim()
        .split(/[\s>+~]+/u)
        .pop() ?? "";
    let type: string | undefined;
    let id: string | undefined;
    const classes: string[] = [];
    for (const [, prefix, part = ""] of compound.toLowerCase().matchAll(COMPOUND_PART)) {
      if (prefix === ".") {
        classes.push(part);
      } else if (prefix === "#") {
        id = part;
      } else if (prefix === undefined && !part.includes("*")) {
        type = part;
      }
    }
    classes.sort();
    subjects.set(`${type ?? "*"}#${id ?? ""}.${classes.join(".")}`, { classes, id, type });
  }
  return [...subjects.values()];
}

function matches(subject: Subject, element: LogoElement): boolean {
  return (
    (subject.type === undefined || subject.type === element.name.toLowerCase()) &&
    (subject.id === undefined || subject.id === element.selectorId) &&
    subject.classes.every((name) => element.classes.includes(name))
  );
}

/**
 * Adds each style sheet rule's references to every element it could match. A style sheet applies
 * to the whole document, wherever its `<style>` stands, so this runs after the walk.
 */
function applyStyleRules(rules: readonly StyleRule[], elements: readonly LogoElement[]): void {
  const referencing: { readonly references: References; readonly subjects: Subject[] }[] = [];
  for (const rule of rules) {
    const references = noReferences();
    for (const declaration of rule.declarations) {
      collectReferences(declaration.property, declaration.value, references);
    }
    if (referenceCount(references) > 0) {
      referencing.push({ references, subjects: subjectsOf(rule.selector) });
    }
  }
  if (referencing.length > SVG_MAX_STYLE_REFERENCE_RULES) {
    refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-style-reference-count");
  }
  if (referencing.length === 0) {
    return;
  }
  const index = new Map<string, LogoElement[]>();
  const add = (key: string, element: LogoElement): void => {
    const list = index.get(key);
    if (list === undefined) {
      index.set(key, [element]);
    } else {
      list.push(element);
    }
  };
  for (const element of elements) {
    add(`type ${element.name.toLowerCase()}`, element);
    if (element.selectorId !== undefined) {
      add(`id ${element.selectorId}`, element);
    }
    for (const name of element.classes) {
      add(`class ${name}`, element);
    }
  }
  // The fewest elements the subject could match: those with its id, or its rarest class or type.
  const candidates = (subject: Subject): readonly LogoElement[] => {
    if (subject.id !== undefined) {
      return index.get(`id ${subject.id}`) ?? [];
    }
    let fewest = subject.type === undefined ? undefined : (index.get(`type ${subject.type}`) ?? []);
    for (const name of subject.classes) {
      const list = index.get(`class ${name}`) ?? [];
      if (fewest === undefined || list.length < fewest.length) {
        fewest = list;
      }
    }
    return fewest ?? elements;
  };
  let applied = 0;
  for (const { references, subjects } of referencing) {
    const matched = new Set<LogoElement>();
    for (const subject of subjects) {
      for (const element of candidates(subject)) {
        if (matches(subject, element)) {
          matched.add(element);
        }
      }
    }
    for (const element of matched) {
      // Each application costs at least one drawn element wherever it takes effect.
      applied += 1;
      if (applied > SVG_MAX_RENDERED_ELEMENTS) {
        refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-reference-expansion");
      }
      if (references.markers.length > 0) {
        element.markers.push(references.markers);
      }
      if (references.own.length > 0) {
        element.own.push(references.own);
      }
      if (references.paint.length > 0) {
        element.paint.push(references.paint);
      }
    }
  }
}

/**
 * Measures what the root draws, following every reference, and refuses a logo that draws more
 * than {@link SVG_MAX_RENDERED_ELEMENTS} elements, has a chain of more than
 * {@link SVG_MAX_REFERENCE_DEPTH} references, or has a reference that leads back to itself. Each
 * element is measured once and the result reused wherever it is referenced again, so the work is
 * bounded by what an accepted logo may draw.
 */
function measureReferences(
  root: LogoElement,
  ids: ReadonlyMap<string, LogoElement>,
  mostVertices: number,
): void {
  const measured = new Map<LogoElement, { readonly depth: number; readonly drawn: number }>();
  const measuring = new Set<LogoElement>();
  let work = 0;

  const measure = (element: LogoElement, hops: number): { depth: number; drawn: number } => {
    const known = measured.get(element);
    if (known !== undefined) {
      return known;
    }
    if (measuring.has(element)) {
      refuse("INSTALLATION_LOGO_INVALID", "svg-reference-cycle");
    }
    measuring.add(element);
    let drawn = 1;
    let depth = 0;
    const count = (amount: number): void => {
      drawn += amount;
      // Every element measured is drawn at least once, so work beyond the bound means the logo is.
      work += 1;
      if (drawn > SVG_MAX_RENDERED_ELEMENTS || work > SVG_MAX_RENDERED_ELEMENTS) {
        refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-reference-expansion");
      }
    };
    const follow = (id: string, times: number): void => {
      if (times < 1) {
        return;
      }
      const target = ids.get(id);
      if (target === undefined) {
        count(times);
        return;
      }
      if (hops >= SVG_MAX_REFERENCE_DEPTH) {
        refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-reference-depth");
      }
      const result = measure(target, hops + 1);
      depth = Math.max(depth, result.depth + 1);
      if (depth > SVG_MAX_REFERENCE_DEPTH) {
        refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-reference-depth");
      }
      count(times * result.drawn);
    };

    for (const group of element.own) {
      for (const reference of group) {
        follow(reference.id, 1);
      }
    }
    if (PAINTED_ELEMENTS.has(element.name)) {
      for (const reference of referencesIn(element.inheritedPaint)) {
        follow(reference.id, 1);
      }
    }
    if (MARKED_ELEMENTS.has(element.name)) {
      for (const reference of referencesIn(element.inheritedMarkers)) {
        const once = reference.property === "marker-start" || reference.property === "marker-end";
        follow(reference.id, once ? 1 : element.vertices);
      }
    }
    if (element.name === "use") {
      // The copy inherits this element's fill, stroke and markers, on every element it draws.
      for (const group of element.own) {
        for (const reference of group) {
          const target = reference.property === "href" ? ids.get(reference.id) : undefined;
          if (target === undefined) {
            continue;
          }
          const copied = measure(target, hops + 1).drawn;
          for (const paint of referencesIn(element.inheritedPaint)) {
            follow(paint.id, copied);
          }
          for (const marker of referencesIn(element.inheritedMarkers)) {
            follow(marker.id, copied * mostVertices);
          }
        }
      }
    }
    for (const child of element.children) {
      if (REFERENCED_ONLY_ELEMENTS.has(child.name)) {
        count(1);
        continue;
      }
      const result = measure(child, hops);
      depth = Math.max(depth, result.depth);
      count(result.drawn);
    }

    measuring.delete(element);
    const result = { depth, drawn };
    measured.set(element, result);
    return result;
  };

  measure(root, 0);
}

/** Walks the parsed document once, iteratively, applying every rule above. */
function checkDocument(document: SvgNode): void {
  const children = Array.from(document.childNodes);
  let root: SvgNode | undefined;
  for (const [index, node] of children.entries()) {
    switch (node.nodeType) {
      case ELEMENT_NODE:
        if (root !== undefined) {
          refuse("INSTALLATION_LOGO_INVALID", "svg-root");
        }
        root = node;
        break;
      case PROCESSING_INSTRUCTION_NODE:
        // The XML declaration is reported as a processing instruction named `xml`, always first.
        if (node.nodeName !== "xml" || index !== 0) {
          refuse("INSTALLATION_LOGO_UNSAFE", "svg-processing-instruction");
        }
        break;
      case COMMENT_NODE:
        break;
      case TEXT_NODE:
        if ((node.nodeValue ?? "").trim() !== "") {
          refuse("INSTALLATION_LOGO_INVALID", "svg-root");
        }
        break;
      case DOCUMENT_TYPE_NODE:
        throw new SvgRefusal("INSTALLATION_LOGO_UNSAFE", "svg-doctype");
      default:
        refuse("INSTALLATION_LOGO_INVALID", "svg-root");
    }
  }
  if (root === undefined || root.namespaceURI !== SVG_NAMESPACE || root.localName !== "svg") {
    refuse("INSTALLATION_LOGO_UNSUPPORTED_TYPE", "svg-root");
  }

  const ids = new Map<string, LogoElement>();
  const elements: LogoElement[] = [];
  const styleRules: StyleRule[] = [];
  const uses: string[] = [];
  let mostVertices = 1;
  let nodes = 0;
  let filterPrimitives = 0;
  const stack: {
    readonly node: SvgNode;
    readonly depth: number;
    readonly parent: LogoElement | undefined;
  }[] = [{ depth: 1, node: root, parent: undefined }];
  while (stack.length > 0) {
    const { node, depth, parent } = stack.pop() as (typeof stack)[number];
    const parentName = parent?.name ?? "";
    nodes += 1;
    if (nodes > SVG_MAX_NODES) {
      refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-node-count");
    }
    switch (node.nodeType) {
      case ELEMENT_NODE: {
        const name = node.localName ?? "";
        if (depth > SVG_MAX_DEPTH) {
          refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-depth");
        }
        if (node.namespaceURI !== SVG_NAMESPACE) {
          refuse("INSTALLATION_LOGO_UNSAFE", "svg-namespace");
        }
        if (!ALLOWED_ELEMENTS.has(name)) {
          refuse("INSTALLATION_LOGO_UNSAFE", "svg-element");
        }
        if (TEXT_ONLY_ELEMENTS.has(parentName)) {
          refuse("INSTALLATION_LOGO_UNSAFE", "svg-element");
        }
        if (FILTER_PRIMITIVES.has(name)) {
          filterPrimitives += 1;
          if (filterPrimitives > SVG_MAX_FILTER_PRIMITIVES) {
            refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-filter-count");
          }
        }
        const references = noReferences();
        checkAttributes(node, references);
        if (name === "use") {
          for (const reference of references.own) {
            if (reference.property === "href") {
              uses.push(reference.id);
            }
          }
          if (uses.length > SVG_MAX_USES) {
            refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-use-count");
          }
        }
        const id = attributeValue(node, "id");
        const element: LogoElement = {
          children: [],
          classes: (attributeValue(node, "class") ?? "")
            .toLowerCase()
            .split(/\s+/u)
            .filter((part) => part !== ""),
          inheritedMarkers: undefined,
          inheritedPaint: undefined,
          markers: references.markers.length > 0 ? [references.markers] : [],
          name,
          own: references.own.length > 0 ? [references.own] : [],
          paint: references.paint.length > 0 ? [references.paint] : [],
          parent,
          selectorId: id?.toLowerCase(),
          vertices: markerVertices(name, node),
        };
        // A duplicate id makes a reference ambiguous: what is checked might not be what is drawn.
        if (id !== undefined && id !== "") {
          if (ids.has(id)) {
            refuse("INSTALLATION_LOGO_INVALID", "svg-duplicate-id");
          }
          ids.set(id, element);
        }
        parent?.children.push(element);
        elements.push(element);
        mostVertices = Math.max(mostVertices, element.vertices);
        if (name === "style") {
          // What a browser reads as the style sheet: the text and CDATA children, not comments.
          const css = Array.from(node.childNodes)
            .filter(
              (child) => child.nodeType === TEXT_NODE || child.nodeType === CDATA_SECTION_NODE,
            )
            .map((child) => child.nodeValue ?? "")
            .join("");
          for (const rule of checkStyleSheet(css)) {
            styleRules.push(rule);
          }
        }
        for (const child of Array.from(node.childNodes)) {
          stack.push({ depth: depth + 1, node: child, parent: element });
        }
        break;
      }
      case TEXT_NODE:
      case CDATA_SECTION_NODE:
        if (!TEXT_ELEMENTS.has(parentName) && (node.nodeValue ?? "").trim() !== "") {
          refuse("INSTALLATION_LOGO_INVALID", "svg-stray-text");
        }
        break;
      case COMMENT_NODE:
        break;
      case PROCESSING_INSTRUCTION_NODE:
        throw new SvgRefusal("INSTALLATION_LOGO_UNSAFE", "svg-processing-instruction");
      default:
        refuse("INSTALLATION_LOGO_INVALID", "svg-node");
    }
  }

  // A `<use>` copies what it points at; if that holds another `<use>`, copies multiply.
  for (const id of uses) {
    const target = ids.get(id);
    if (target !== undefined && containsUse(target)) {
      refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-nested-use");
    }
  }

  // Then every other kind of reference, which can multiply what is drawn just as well.
  applyStyleRules(styleRules, elements);
  // The walk reaches each parent before its children.
  for (const element of elements) {
    element.inheritedMarkers = inherit(element.parent?.inheritedMarkers, element.markers);
    element.inheritedPaint = inherit(element.parent?.inheritedPaint, element.paint);
  }
  const [rootElement] = elements;
  if (rootElement !== undefined) {
    measureReferences(rootElement, ids, mostVertices);
  }
}

/** Decodes the file as strict UTF-8, refusing any other declared encoding. */
function decode(bytes: Uint8Array): string {
  let text: string;
  try {
    // A leading byte-order mark is consumed by the decoder, as it is by the parser in a browser.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    refuse("INSTALLATION_LOGO_INVALID", "svg-encoding");
  }
  const encoding = DECLARED_ENCODING.exec(text)?.[1];
  if (encoding !== undefined && encoding.toLowerCase().replace("_", "-") !== "utf-8") {
    refuse("INSTALLATION_LOGO_INVALID", "svg-encoding");
  }
  return text;
}

/** Checks one SVG file. Never throws: anything unexpected is a refusal. */
export function checkSvgLogo(bytes: Uint8Array): InstallationLogoCheck {
  try {
    if (bytes.length === 0 || bytes.length > INSTALLATION_LOGO_MAX_BYTES) {
      refuse("INSTALLATION_LOGO_TOO_LARGE", "svg-size");
    }
    const text = decode(bytes);
    // Before the parser sees it: no document type or entity declaration anywhere, and no more markup
    // than an accepted file could have, so the parser's work is bounded too.
    if (/<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)/iu.test(text)) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-doctype");
    }
    let markup = 0;
    for (const character of text) {
      if (character === "<") {
        markup += 1;
        if (markup > SVG_MAX_NODES) {
          refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-node-count");
        }
      }
    }
    let document: unknown;
    try {
      document = new DOMParser({
        locator: false,
        onError: () => {
          throw new Error("refused");
        },
      }).parseFromString(text, "application/xml");
    } catch {
      refuse("INSTALLATION_LOGO_INVALID", "svg-xml");
    }
    checkDocument(document as SvgNode);
    return LOGO_ACCEPTED;
  } catch (error) {
    if (error instanceof SvgRefusal) {
      return refuseLogo(error.code, error.reason);
    }
    return refuseLogo("INSTALLATION_LOGO_INVALID", "svg-unexpected");
  }
}
