import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrandingSettingsPage } from "../src/browser/BrandingSettingsPage.js";
import { ForgotPasswordForm } from "../src/browser/ForgotPasswordForm.js";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import type { SharedIdentity } from "../src/browser/identity-settings.js";
import { LoginForm } from "../src/browser/LoginForm.js";
import { ResetPasswordForm } from "../src/browser/ResetPasswordForm.js";
import { ShellBrand } from "../src/browser/ShellNavigation.js";
import { SidebarChoiceSection } from "../src/browser/SidebarChoiceSection.js";
import {
  ResetLinkInvalid,
  VerificationNotice,
  VerificationResult,
} from "../src/browser/VerificationScreens.js";
import { NEUTRAL_PRESENTATION, SIDEBAR_CHOICES } from "../src/installation-protocol.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

/**
 * No person-facing screen names the product of its own accord (ADR 0046, ADR 0102 §9). The product's
 * name and icon stand in for the church's in the Dashboard until the church sets its own (ADR 0144),
 * and that one rule lives in `branding.ts`; no screen writes the name itself. A screen that isn't
 * given a name uses neutral wording: "Sign in", not "Sign in to" the product.
 *
 * The guard has two parts:
 *
 * 1. A scan of every source file the shell builds, and its two HTML pages, for the product's name
 *    in anything a person could read. Two kinds of text are developer-facing and stay allowed, as
 *    the repository's rules allow names in diagnostics and logs: an `Error` thrown with a literal
 *    message when the page's own markup is missing, and a `console` line. Identifiers, package
 *    names, test ids, class names, storage keys and asset paths are code, and the scan does not
 *    read them as words.
 * 2. Each screen a person can reach before they sign in, rendered with no name given to it.
 */

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const PRODUCT_NAME = "Ekklesia";

const shellRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * The product's name as a word, in any case. Not when it is part of a longer identifier
 * (`EkklesiaHostConfig`, `isEkklesiaUserId`), a package or path (`@ekklesia/ui`,
 * `/assets/ekklesia-dashboard/`), a hyphenated key (`ekklesia-login-heading`), a CSS variable
 * (`--ekklesia-text-primary`), or a dotted or colon-separated name (`ekklesia.module.json`): those
 * are code, never read by a person.
 */
const NAME_AS_A_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}_$@#/.\\-])${PRODUCT_NAME}(?![\\p{L}\\p{N}_\\-]|[./:][\\p{L}\\p{N}])`,
  "iu",
);

/** The developer-facing text the rule leaves alone; see the file comment. */
const DEVELOPER_TEXT = [
  /throw\s+new\s+(?:Type)?Error\(\s*(?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`)\s*\)/gu,
  /console\.(?:debug|error|info|log|warn)\((?:[^()\n]|\([^()\n]*\))*\)/gu,
];

/** Blanks out what is not text, keeping every line where it was, so a finding names the right line. */
function blank(text: string): string {
  return text.replace(/[^\n]/gu, " ");
}

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, blank).replace(/(^|[^:\\])\/\/.*$/gmu, "$1");
}

/** Lines of a source file where a person could read the product's name. */
function scanSource(source: string): number[] {
  let code = withoutComments(source);
  for (const pattern of DEVELOPER_TEXT) {
    code = code.replace(pattern, blank);
  }
  return code.split("\n").flatMap((line, index) => (NAME_AS_A_WORD.test(line) ? [index + 1] : []));
}

/** What a person can read in an HTML page: its text, and the attributes a browser shows. */
function readableHtml(html: string): string[] {
  const page = html
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<script\b[\s\S]*?<\/script>/giu, "")
    .replace(/<style\b[\s\S]*?<\/style>/giu, "");
  const attributes = [
    ...page.matchAll(/\b(?:alt|aria-label|content|placeholder|title)\s*=\s*"([^"]*)"/giu),
  ].map((match) => match[1] ?? "");
  const text = page
    .replace(/<[^>]*>/gu, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return [...text, ...attributes];
}

async function sourceFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFiles(full)));
    } else if (/\.(?:ts|tsx)$/u.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe("the scan for the product's name", () => {
  it("finds it in anything a person reads", () => {
    for (const line of [
      `<AuthCard heading="Sign in to ${PRODUCT_NAME}" />`,
      `<p>Use your existing ${PRODUCT_NAME} account.</p>`,
      `HOST_REQUEST_FAILED: "${PRODUCT_NAME} could not be reached.",`,
      `const message = \`Welcome to ${PRODUCT_NAME}\`;`,
      `title: "${PRODUCT_NAME.toLowerCase()}",`,
      `<span>${PRODUCT_NAME}</span>`,
      `label: "Return to ${PRODUCT_NAME}.",`,
      `setError(new Error("${PRODUCT_NAME} is busy"));`,
    ]) {
      expect(scanSource(line), line).toEqual([1]);
    }
  });

  it("names the line it is on, past a comment that spans lines", () => {
    const source = ["/**", " * A comment.", " */", "const a = 1;", `<p>${PRODUCT_NAME}</p>`];
    expect(scanSource(source.join("\n"))).toEqual([5]);
  });

  it("leaves code, comments, logs and markup errors alone", () => {
    for (const line of [
      `import { ${PRODUCT_NAME}UiStyles } from "@${PRODUCT_NAME.toLowerCase()}/ui";`,
      `const config: ${PRODUCT_NAME}HostConfig = load();`,
      `if (is${PRODUCT_NAME}UserId(value)) {}`,
      `<h1 id="${PRODUCT_NAME.toLowerCase()}-login-heading">Sign in</h1>`,
      `background: var(--${PRODUCT_NAME.toLowerCase()}-background-page);`,
      `src: "/assets/${PRODUCT_NAME.toLowerCase()}-dashboard/appearance.js",`,
      `const manifest = "${PRODUCT_NAME.toLowerCase()}.module.json";`,
      `// The ${PRODUCT_NAME} shell owns this.`,
      `/** What ${PRODUCT_NAME} does here. */`,
      `console.error("[${PRODUCT_NAME.toLowerCase()}] host bootstrap failed", error);`,
      `throw new Error("The ${PRODUCT_NAME} shell requires a #${PRODUCT_NAME.toLowerCase()}-host element.");`,
      `throw new TypeError("${PRODUCT_NAME} display request was not handled.");`,
    ]) {
      expect(scanSource(line), line).toEqual([]);
    }
  });

  it("reads an HTML page's text and shown attributes, not its comments, scripts or styles", () => {
    const html = [
      "<!doctype html>",
      `<html><head><!-- ${PRODUCT_NAME} -->`,
      `<script src="/assets/${PRODUCT_NAME.toLowerCase()}-dashboard/a.js"></script>`,
      `<style>body { font-family: "${PRODUCT_NAME}"; }</style>`,
      `<meta content="${PRODUCT_NAME} Dashboard" name="application-name" />`,
      `<title>${PRODUCT_NAME}</title></head></html>`,
    ].join("\n");

    expect(readableHtml(html).filter((text) => NAME_AS_A_WORD.test(text))).toEqual([
      PRODUCT_NAME,
      `${PRODUCT_NAME} Dashboard`,
    ]);
  });
});

/** The one place the product's name is written for a person to read: the stand-in (ADR 0144). */
const STAND_IN_SOURCE = path.join("src", "browser", "product-identity.tsx");

describe("the shell's own text never names the product", () => {
  it("in any source file the shell builds, but the stand-in's own", async () => {
    const files = await sourceFiles(path.join(shellRoot, "src"));
    expect(files.length).toBeGreaterThan(20);

    const findings: string[] = [];
    for (const file of files) {
      for (const line of scanSource(await readFile(file, "utf8"))) {
        findings.push(`${path.relative(shellRoot, file)}:${line}`);
      }
    }
    const standIn = findings.filter((finding) => finding.startsWith(`${STAND_IN_SOURCE}:`));
    expect(standIn).toHaveLength(1);
    expect(findings.filter((finding) => !standIn.includes(finding))).toEqual([]);
  });

  it("and only branding.ts reads the stand-in's name, so one rule decides where it shows", async () => {
    const readers: string[] = [];
    for (const file of await sourceFiles(path.join(shellRoot, "src"))) {
      if (/\bPRODUCT_NAME\b/u.test(await readFile(file, "utf8"))) {
        readers.push(path.relative(shellRoot, file));
      }
    }
    expect(readers.sort()).toEqual([path.join("src", "browser", "branding.ts"), STAND_IN_SOURCE]);
  });

  it("nor does the display's own code, which never uses the stand-in (ADR 0144)", async () => {
    for (const file of await sourceFiles(path.join(shellRoot, "src", "display"))) {
      expect(await readFile(file, "utf8"), file).not.toMatch(/product-identity|shownName/u);
    }
  });

  it("in the Dashboard's and the display's HTML pages, before any script runs", async () => {
    for (const page of ["index.html", "display.html"]) {
      const readable = readableHtml(await readFile(path.join(shellRoot, page), "utf8"));
      expect(readable.length, page).toBeGreaterThan(0);
      expect(
        readable.filter((text) => NAME_AS_A_WORD.test(text)),
        page,
      ).toEqual([]);
    }
  });

  it("gives the Dashboard page a neutral title until the shell sets the page's own", async () => {
    const html = await readFile(path.join(shellRoot, "index.html"), "utf8");
    expect(html.match(/<title>([^<]*)<\/title>/u)?.[1]).toBe("Dashboard");
  });
});

describe("every screen before sign-in, with no name given to it, and the identity's own Settings", () => {
  const apiBaseUrl = "https://church.example.test";
  let container: HTMLDivElement;
  let root: Root;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    beginSteps();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await endSteps(() => root.unmount());
    container.remove();
    consoleError.mockRestore();
  });

  async function show(element: ReactElement): Promise<string> {
    await act(async () => {
      root.render(element);
    });
    return container.textContent ?? "";
  }

  function expectNeutral(text: string): void {
    expect(text.trim()).not.toBe("");
    expect(text).not.toMatch(NAME_AS_A_WORD);
  }

  const nothing = (): void => undefined;
  const resolved = async (): Promise<void> => undefined;
  /** A page shown on its own: no shell around it, and so no change whose outcome is unknown. */
  const standalone: SharedIdentity = {
    check: { id: 0, state: undefined },
    latest: undefined,
    reconcile: nothing,
    seen: nothing,
  };

  it("the sign-in screen says Sign in", async () => {
    const text = await show(
      <LoginForm
        onAuthenticate={async () => undefined}
        onEmailNotVerified={nothing}
        onForgotPassword={nothing}
      />,
    );

    expectNeutral(text);
    expect(container.querySelector("h1, h2")?.textContent).toBe("Sign in");
  });

  it("password recovery, a password reset and an invalid reset link", async () => {
    expectNeutral(
      await show(<ForgotPasswordForm onRequestReset={resolved} onReturnToSignIn={nothing} />),
    );
    expectNeutral(
      await show(
        <ResetPasswordForm onResetPassword={resolved} onReturnToSignIn={nothing} token="t" />,
      ),
    );
    expectNeutral(await show(<ResetLinkInvalid onReturnToSignIn={nothing} />));
  });

  it("email verification: asked, confirmed, expired and unusable", async () => {
    expectNeutral(
      await show(
        <VerificationNotice
          email="a@example.test"
          onResend={resolved}
          onReturnToSignIn={nothing}
        />,
      ),
    );
    for (const outcome of [
      { kind: "verified" },
      { expired: true, kind: "failed" },
      { expired: false, kind: "failed" },
    ] as const) {
      expectNeutral(
        await show(<VerificationResult onReturnToSignIn={nothing} outcome={outcome} />),
      );
    }
  });

  it("the Dashboard while it loads, when it cannot reach the server, and its page title", async () => {
    const titles: string[] = [];
    const host = (fetcher: typeof fetch): ReactElement => (
      <HostApp
        config={{ apiBaseUrl, fetch: fetcher }}
        history={createMemoryHostHistory("/")}
        setDocumentTitle={(title) => titles.push(title)}
      />
    );

    expectNeutral(await show(host(() => new Promise<Response>(() => undefined))));
    expect(container.querySelector('[data-testid="host-loading"]')).not.toBeNull();
    await act(async () => {
      root.unmount();
    });

    root = createRoot(container);
    expectNeutral(await show(host(() => Promise.reject(new TypeError("offline")))));
    expect(container.querySelector('[data-testid="host-error"]')).not.toBeNull();
    await act(async () => {
      root.unmount();
    });

    root = createRoot(container);
    expectNeutral(await show(host(async () => Response.json({ kind: "anonymous" }) as Response)));
    expect(container.querySelector('[data-testid="host-login"]')).not.toBeNull();
    expect(titles).toContain("Sign in");
    expect(titles.filter((title) => NAME_AS_A_WORD.test(title))).toEqual([]);
  });

  it("Settings → Branding, before a name or a logo is set", async () => {
    const config = {
      apiBaseUrl,
      fetch: (async () =>
        Response.json({
          compactLogo: null,
          compactLogoRevision: 0,
          logo: null,
          logoRevision: 0,
          name: null,
          nameRevision: 0,
          sidebar: "name",
          sidebarRevision: 0,
        })) as unknown as typeof fetch,
    };
    const back = { href: "/settings", label: "Back to Settings", onBack: nothing };

    await show(<BrandingSettingsPage back={back} config={config} identity={standalone} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('[data-testid="branding-name"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="branding-logo-choose"]')).not.toBeNull();
    expectNeutral(container.textContent ?? "");
  });

  it("Settings → Navigation's sidebar choice, before a name or a logo is set", async () => {
    const config = {
      apiBaseUrl,
      fetch: (async () =>
        Response.json({
          compactLogo: null,
          compactLogoRevision: 0,
          logo: null,
          logoRevision: 0,
          name: null,
          nameRevision: 0,
          sidebar: "both",
          sidebarRevision: 0,
        })) as unknown as typeof fetch,
    };

    await show(<SidebarChoiceSection config={config} identity={standalone} modules={[]} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('[data-testid="sidebar-choice"]')).not.toBeNull();
    // The picture shows what stands in (ADR 0144), and the words say what's missing. Nothing else
    // names the product.
    const card = container.querySelector(".ek-shell-sidebar-preview .ek-shell-brand");
    expect(card?.textContent).toBe(PRODUCT_NAME);
    expect(container.querySelector('[data-testid="sidebar-choice-note"]')?.textContent).toBe(
      "No name or icon yet",
    );
    card?.remove();
    expectNeutral(container.textContent ?? "");
  });

  it("the sidebar shows no identity card, whatever its choice, until the server says what is set", async () => {
    for (const sidebar of SIDEBAR_CHOICES) {
      for (const collapsed of [false, true]) {
        await show(
          <ShellBrand collapsed={collapsed} presentation={{ ...NEUTRAL_PRESENTATION, sidebar }} />,
        );

        expect(container.querySelector('[data-testid="shell-brand"]'), sidebar).toBeNull();
        expect(container.textContent, sidebar).toBe("");
      }
    }
  });
});
