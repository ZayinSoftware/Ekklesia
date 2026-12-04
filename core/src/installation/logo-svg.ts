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
 * {@link SVG_MAX_USES} `<use>` elements, none of which may point at anything containing a `<use>`
 * (so references cannot multiply), and at most {@link SVG_MAX_FILTER_PRIMITIVES} filter primitives,
 * from a set without the costly or referencing ones (`feImage`, `feTurbulence`, convolution,
 * lighting, displacement).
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
 * Replaces each CSS string with an empty one and drops each comment, so what remains can be read
 * without a string or a comment hiding a rule. A string's content can only matter inside `url()`,
 * which {@link URL_ARGUMENT} reads before this runs.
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
      output += `${character}${character}`;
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

/** Checks `name: value; …`, as in a `style` attribute or one rule's block. */
function checkDeclarations(block: string): void {
  for (const declaration of block.split(";")) {
    if (declaration.trim() === "") {
      continue;
    }
    const colon = declaration.indexOf(":");
    const property = (colon < 0 ? declaration : declaration.slice(0, colon)).trim().toLowerCase();
    if (colon < 0 || !ALLOWED_PROPERTIES.has(property)) {
      refuse("INSTALLATION_LOGO_UNSAFE", "svg-css-property");
    }
  }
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

function checkStyleAttribute(value: string): void {
  checkDeclarations(checkCssText(value));
}

/** Checks a `<style>` element's text: plain rules, `selector { declarations }`, nothing nested. */
function checkStyleSheet(css: string): void {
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
    checkDeclarations(block);
    rest = rest.slice(close + 1);
  }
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

function checkAttributes(element: SvgNode, onReference: (id: string) => void): void {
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
      onReference(value.slice(1));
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
      checkStyleAttribute(value);
    } else {
      checkCssValue(value);
    }
  }
}

function idOf(element: SvgNode): string | undefined {
  for (const attribute of Array.from(element.attributes ?? [])) {
    if (attribute.namespaceURI === null && attribute.name === "id") {
      return attribute.value;
    }
  }
  return undefined;
}

function containsUse(element: SvgNode): boolean {
  const stack: SvgNode[] = [element];
  while (stack.length > 0) {
    const node = stack.pop() as SvgNode;
    if (node.nodeType === ELEMENT_NODE && node.localName === "use") {
      return true;
    }
    stack.push(...Array.from(node.childNodes));
  }
  return false;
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

  const ids = new Map<string, SvgNode>();
  const references: string[] = [];
  const uses: string[] = [];
  let nodes = 0;
  let filterPrimitives = 0;
  const stack: { readonly node: SvgNode; readonly depth: number; readonly parent: string }[] = [
    { depth: 1, node: root, parent: "" },
  ];
  while (stack.length > 0) {
    const { node, depth, parent } = stack.pop() as (typeof stack)[number];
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
        if (TEXT_ONLY_ELEMENTS.has(parent)) {
          refuse("INSTALLATION_LOGO_UNSAFE", "svg-element");
        }
        if (FILTER_PRIMITIVES.has(name)) {
          filterPrimitives += 1;
          if (filterPrimitives > SVG_MAX_FILTER_PRIMITIVES) {
            refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-filter-count");
          }
        }
        checkAttributes(node, (id) => {
          references.push(id);
          if (name === "use") {
            uses.push(id);
          }
        });
        if (name === "use" && uses.length > SVG_MAX_USES) {
          refuse("INSTALLATION_LOGO_TOO_COMPLEX", "svg-use-count");
        }
        const id = idOf(node);
        if (id !== undefined) {
          ids.set(id, node);
        }
        if (name === "style") {
          // What a browser reads as the style sheet: the text and CDATA children, not comments.
          checkStyleSheet(
            Array.from(node.childNodes)
              .filter(
                (child) => child.nodeType === TEXT_NODE || child.nodeType === CDATA_SECTION_NODE,
              )
              .map((child) => child.nodeValue ?? "")
              .join(""),
          );
        }
        for (const child of Array.from(node.childNodes)) {
          stack.push({ depth: depth + 1, node: child, parent: name });
        }
        break;
      }
      case TEXT_NODE:
      case CDATA_SECTION_NODE:
        if (!TEXT_ELEMENTS.has(parent) && (node.nodeValue ?? "").trim() !== "") {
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
