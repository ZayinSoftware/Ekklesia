import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { INSTALLATION_LOGO_MAX_BYTES } from "../src/installation/logo-checks.js";
import {
  checkSvgLogo,
  SVG_MAX_DEPTH,
  SVG_MAX_FILTER_PRIMITIVES,
  SVG_MAX_NODES,
  SVG_MAX_USES,
} from "../src/installation/logo-svg.js";

/**
 * ADR 0102 §9 and the S4 approval: a well-formed XML document is not necessarily a safe SVG. The
 * check is an allowlist of namespaces, elements, attributes, references and CSS, with no DTD and
 * bounded parser work. Each refusal below changes one thing about an otherwise accepted logo.
 */

const SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">';

function svg(body: string, open = SVG_OPEN): Buffer {
  return Buffer.from(`${open}${body}</svg>`, "utf8");
}

function verdict(bytes: Uint8Array): string {
  const result = checkSvgLogo(bytes);
  return result.ok ? "accepted" : `${result.code} ${result.reason}`;
}

function code(bytes: Uint8Array): string {
  const result = checkSvgLogo(bytes);
  return result.ok ? "accepted" : result.code;
}

describe("logos real editors write", () => {
  it("accepts each fixture, written in the style of a common editor's export", () => {
    const directory = new URL("fixtures/installation-logo/", import.meta.url);
    const files = readdirSync(directory).filter((name) => name.endsWith(".svg"));
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const name of files) {
      expect([name, verdict(readFileSync(new URL(name, directory)))]).toEqual([name, "accepted"]);
    }
  });

  it("accepts a leading byte-order mark and an XML declaration", () => {
    const body = `<?xml version="1.0" encoding="UTF-8"?>${SVG_OPEN}<rect width="1" height="1"/></svg>`;
    expect(verdict(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body)]))).toBe(
      "accepted",
    );
  });

  it("accepts international text, comments and CDATA in a style sheet", () => {
    expect(
      verdict(
        svg(
          '<!-- note --><style><![CDATA[ .a { fill: #123456 } /* a comment */ ]]></style><text class="a">Iglesia Bíblica · كنيسة · 教会</text>',
        ),
      ),
    ).toBe("accepted");
  });
});

describe("the document", () => {
  it("refuses a file that is not XML, and one that is not an SVG", () => {
    expect(code(Buffer.from("not xml"))).toBe("INSTALLATION_LOGO_INVALID");
    expect(code(svg('<rect width="1"'))).toBe("INSTALLATION_LOGO_INVALID");
    expect(verdict(Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"/>'))).toBe(
      "INSTALLATION_LOGO_UNSUPPORTED_TYPE svg-root",
    );
  });

  it("refuses an <svg> root without the SVG namespace", () => {
    // A browser reading `image/svg+xml` would not draw this as SVG; the check does not guess either.
    expect(verdict(Buffer.from("<svg><rect/></svg>"))).toBe(
      "INSTALLATION_LOGO_UNSUPPORTED_TYPE svg-root",
    );
  });

  it("refuses anything other than UTF-8", () => {
    expect(verdict(Buffer.from([0xff, 0xfe, 0x3c, 0x00]))).toBe(
      "INSTALLATION_LOGO_INVALID svg-encoding",
    );
    expect(
      verdict(Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?>${SVG_OPEN}</svg>`)),
    ).toBe("INSTALLATION_LOGO_INVALID svg-encoding");
  });

  it("refuses an empty file and one over the size limit", () => {
    expect(code(Buffer.alloc(0))).toBe("INSTALLATION_LOGO_TOO_LARGE");
    expect(code(svg(" ".repeat(INSTALLATION_LOGO_MAX_BYTES)))).toBe("INSTALLATION_LOGO_TOO_LARGE");
  });

  it("refuses an undeclared entity rather than guessing at it", () => {
    expect(verdict(svg("<text>&nbsp;</text>"))).toBe("INSTALLATION_LOGO_INVALID svg-xml");
  });
});

describe("DTDs, entities and processing instructions", () => {
  it("refuses an internal subset, an external entity and entity expansion", () => {
    for (const doctype of [
      '<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>',
      '<!DOCTYPE svg [<!ENTITY file SYSTEM "file:///etc/passwd">]>',
      '<!DOCTYPE svg [<!ENTITY % remote SYSTEM "https://example.com/x.dtd"> %remote;]>',
    ]) {
      expect(verdict(Buffer.from(`${doctype}${SVG_OPEN}<text>&b;</text></svg>`))).toBe(
        "INSTALLATION_LOGO_UNSAFE svg-doctype",
      );
    }
  });

  it("refuses even the standard SVG 1.1 document type, which is never read", () => {
    const doctype =
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">';
    expect(verdict(Buffer.from(`${doctype}${SVG_OPEN}</svg>`))).toBe(
      "INSTALLATION_LOGO_UNSAFE svg-doctype",
    );
    expect(verdict(Buffer.from(`<!doctype svg>${SVG_OPEN}</svg>`))).toBe(
      "INSTALLATION_LOGO_UNSAFE svg-doctype",
    );
  });

  it("refuses a style sheet processing instruction, and one inside the document", () => {
    expect(
      verdict(Buffer.from(`<?xml-stylesheet href="https://example.com/a.css"?>${SVG_OPEN}</svg>`)),
    ).toBe("INSTALLATION_LOGO_UNSAFE svg-processing-instruction");
    expect(verdict(svg("<?php echo 1; ?>"))).toBe(
      "INSTALLATION_LOGO_UNSAFE svg-processing-instruction",
    );
  });
});

describe("active content", () => {
  it.each([
    ["a script element", "<script>alert(1)</script>"],
    [
      "a namespaced script element",
      '<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>',
    ],
    [
      "foreignObject",
      '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>',
    ],
    ["a link", '<a href="#x"><rect/></a>'],
    ["an embedded image", '<image href="#x"/>'],
    ["animate", '<rect><animate attributeName="fill" to="red"/></rect>'],
    ["set", '<rect><set attributeName="href" to="https://example.com"/></rect>'],
    ["animateTransform", '<rect><animateTransform attributeName="transform"/></rect>'],
    ["animateMotion", "<rect><animateMotion/></rect>"],
    ["feImage", "<filter><feImage/></filter>"],
    ["feTurbulence", "<filter><feTurbulence/></filter>"],
    ["an iframe", "<iframe/>"],
  ])("refuses %s", (_label, body) => {
    expect(code(svg(body))).toBe("INSTALLATION_LOGO_UNSAFE");
  });

  it.each([
    ["an event handler", '<rect onload="alert(1)"/>'],
    [
      "an event handler on the root",
      "",
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">',
    ],
    ["an unknown attribute", '<rect formaction="x"/>'],
    ["xml:base", '<rect xml:base="https://example.com/"/>'],
    ["an attribute in another namespace", '<rect xmlns:e="urn:example" e:x="1"/>'],
    ["an element in another namespace", '<e:x xmlns:e="urn:example"/>'],
    ["an HTML element", '<div xmlns="http://www.w3.org/1999/xhtml"/>'],
    ["an editor's namespace", '<g xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"/>'],
  ])("refuses %s", (_label, body, open = SVG_OPEN) => {
    expect(code(svg(body, open))).toBe("INSTALLATION_LOGO_UNSAFE");
  });

  it("refuses child elements inside metadata, title and style", () => {
    expect(verdict(svg("<metadata><title/></metadata>"))).toBe(
      "INSTALLATION_LOGO_UNSAFE svg-element",
    );
    expect(verdict(svg("<title><rect/></title>"))).toBe("INSTALLATION_LOGO_UNSAFE svg-element");
  });

  it("refuses text outside the elements that show or hold it", () => {
    expect(verdict(svg("<g>stray</g>"))).toBe("INSTALLATION_LOGO_INVALID svg-stray-text");
  });
});

describe("references stay inside the document", () => {
  it.each([
    ['<use href="https://example.com/a.svg#x"/>'],
    ['<use xlink:href="data:image/svg+xml,&lt;svg/&gt;"/>'],
    ['<use href="other.svg#x"/>'],
    ['<use href="javascript:alert(1)"/>'],
    ['<linearGradient id="g" href="//example.com/g"/>'],
    ['<rect fill="url(https://example.com/a.svg#p)"/>'],
    ['<rect fill="url(&quot;https://example.com/a&quot;)"/>'],
    ['<rect filter="url(a.svg#f)"/>'],
    ['<rect style="fill:url(https://example.com/p)"/>'],
    ["<style>rect { fill: url('https://example.com/p') }</style>"],
  ])("refuses %s", (body) => {
    expect(verdict(svg(body))).toBe("INSTALLATION_LOGO_UNSAFE svg-external-reference");
  });

  it("accepts every form of same-document reference", () => {
    expect(
      verdict(
        svg(
          '<defs><linearGradient id="g"/><clipPath id="c"><rect/></clipPath></defs>' +
            '<rect fill="url(#g)" clip-path="url( \'#c\' )" style="stroke:url(&quot;#g&quot;)"/>' +
            '<style>.a { fill: URL(#g) }</style><use href="#c"/>',
        ),
      ),
    ).toBe("accepted");
  });
});

describe("CSS", () => {
  it.each([
    ["an @import", "<style>@import url(#a);</style>", "svg-css-at-rule-or-escape"],
    ["an @font-face", "<style>@font-face { src: url(#a) }</style>", "svg-css-at-rule-or-escape"],
    ["@keyframes", "<style>@keyframes k { to { fill: red } }</style>", "svg-css-at-rule-or-escape"],
    [
      "an escape in a style sheet",
      "<style>.a { fill: \\75 rl(https://example.com) }</style>",
      "svg-css-at-rule-or-escape",
    ],
    [
      "an escape in a style attribute",
      '<rect style="fill:\\75 rl(x)"/>',
      "svg-css-at-rule-or-escape",
    ],
    ["an escape in a presentation attribute", '<rect fill="\\75 rl(x)"/>', "svg-css-escape"],
    ["an animation property", '<rect style="animation: k 1s"/>', "svg-css-property"],
    ["a transition", "<style>.a { transition: fill 1s }</style>", "svg-css-property"],
    ["a cursor", '<rect style="cursor: url(#a), auto"/>', "svg-css-property"],
    ["a background image", '<rect style="background-image: url(#a)"/>', "svg-css-property"],
    ["an unknown function", '<rect style="fill: image(#a)"/>', "svg-function"],
    ["a vendor function", '<rect style="fill: -webkit-image-set(#a 1x)"/>', "svg-function"],
    ["var()", '<rect style="fill: var(--a)"/>', "svg-function"],
    ["a function in an attribute", '<rect fill="paint(worklet)"/>', "svg-function"],
    ["a selector with a function", "<style>rect:not(.a) { fill: red }</style>", "svg-function"],
    ["an attribute selector", '<style>rect[x="1"] { fill: red }</style>', "svg-css-selector"],
    ["a nested block", "<style>.a { .b { fill: red } }</style>", "svg-css-selector"],
    [
      "markup in a style sheet",
      "<style><![CDATA[</style><script>alert(1)</script>]]></style>",
      "svg-css-at-rule-or-escape",
    ],
  ])("refuses %s", (_label, body, reason) => {
    expect(verdict(svg(body))).toMatch(
      new RegExp(`^INSTALLATION_LOGO_(UNSAFE|INVALID) ${reason}$`, "u"),
    );
  });

  it("does not let a string or a comment hide a declaration", () => {
    // Read naively, the comment would swallow the second declaration; a CSS parser reads it.
    expect(verdict(svg('<style>.a { font-family: "/*"; animation: k 1s; } /* "*/</style>'))).toBe(
      "INSTALLATION_LOGO_UNSAFE svg-css-property",
    );
    expect(verdict(svg("<rect style=\"font-family:'a;b'; fill: red\"/>"))).toBe("accepted");
  });

  it("refuses an unterminated string or comment", () => {
    expect(verdict(svg('<style>.a { font-family: "x }</style>'))).toBe(
      "INSTALLATION_LOGO_INVALID svg-css-string",
    );
    expect(verdict(svg("<style>.a { fill: red } /* x</style>"))).toBe(
      "INSTALLATION_LOGO_INVALID svg-css-comment",
    );
  });
});

describe("bounds", () => {
  it("accepts the deepest nesting allowed and refuses one level more", () => {
    const nested = (levels: number) => svg(`${"<g>".repeat(levels)}${"</g>".repeat(levels)}`);
    expect(verdict(nested(SVG_MAX_DEPTH - 1))).toBe("accepted");
    expect(verdict(nested(SVG_MAX_DEPTH))).toBe("INSTALLATION_LOGO_TOO_COMPLEX svg-depth");
  });

  it("refuses more nodes than allowed, before the parser reads them", () => {
    expect(verdict(svg("<g/>".repeat(SVG_MAX_NODES)))).toBe(
      "INSTALLATION_LOGO_TOO_COMPLEX svg-node-count",
    );
  });

  it("refuses more nodes than allowed when text makes up the count", () => {
    expect(verdict(svg("<g/> ".repeat(SVG_MAX_NODES / 2 + 1)))).toBe(
      "INSTALLATION_LOGO_TOO_COMPLEX svg-node-count",
    );
  });

  it("refuses more uses than allowed", () => {
    const uses = '<use href="#r"/>'.repeat(SVG_MAX_USES + 1);
    expect(verdict(svg(`<rect id="r"/>${uses}`))).toBe(
      "INSTALLATION_LOGO_TOO_COMPLEX svg-use-count",
    );
    expect(verdict(svg(`<rect id="r"/>${'<use href="#r"/>'.repeat(SVG_MAX_USES)}`))).toBe(
      "accepted",
    );
  });

  it("refuses a use that points at another use, so copies cannot multiply", () => {
    const laughs =
      '<g id="a"><rect/><rect/></g>' +
      '<g id="b"><use href="#a"/><use href="#a"/></g>' +
      '<g id="c"><use href="#b"/><use href="#b"/></g>';
    expect(verdict(svg(laughs))).toBe("INSTALLATION_LOGO_TOO_COMPLEX svg-nested-use");
    expect(verdict(svg('<g id="self"><use href="#self"/></g>'))).toBe(
      "INSTALLATION_LOGO_TOO_COMPLEX svg-nested-use",
    );
  });

  it("refuses more filter primitives than allowed", () => {
    const primitives = '<feGaussianBlur stdDeviation="1"/>'.repeat(SVG_MAX_FILTER_PRIMITIVES + 1);
    expect(verdict(svg(`<filter id="f">${primitives}</filter>`))).toBe(
      "INSTALLATION_LOGO_TOO_COMPLEX svg-filter-count",
    );
  });

  it("finishes quickly on the largest file it could be given", () => {
    // One element with as many attributes as fit: the costliest shape for an XML parser here.
    const attributes = Array.from(
      { length: 21_000 },
      (_, index) => `data-${index.toString(36)}=""`,
    ).join(" ");
    const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}/>`);
    expect(bytes.length).toBeLessThan(INSTALLATION_LOGO_MAX_BYTES);
    const started = performance.now();
    expect(verdict(bytes)).toBe("accepted");
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("a refusal", () => {
  it("never throws, whatever the bytes", () => {
    const sample = readFileSync(
      new URL("fixtures/installation-logo/plain-export.svg", import.meta.url),
    );
    for (let length = 0; length < sample.length; length += 7) {
      expect(() => checkSvgLogo(sample.subarray(0, length))).not.toThrow();
    }
  });
});
