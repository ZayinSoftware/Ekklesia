import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopyField } from "../src/index.js";
import { EKKLESIA_UI_STYLESHEET } from "../src/styles.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * `CopyField` (ADR 0097 design §12): a value shown exactly, copied only on a click, through the
 * clicked button's own window, and readable by hand when the clipboard is missing.
 */

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window.navigator, "clipboard");
});

function setClipboard(writeText: ((text: string) => Promise<void>) | undefined): void {
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: writeText === undefined ? undefined : { writeText },
  });
}

describe("CopyField", () => {
  it("shows the value as text, never markup, and names its button", () => {
    act(() =>
      root.render(<CopyField label="Account ID" value={'<img src=x onerror="alert(1)">'} />),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe('<img src=x onerror="alert(1)">');
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("Copy Account ID");
    const group = container.querySelector("fieldset");
    expect(document.getElementById(group?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(
      "Account ID",
    );
  });

  it("copies exactly the value on a click, and says so", async () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard(writeText);
    act(() => root.render(<CopyField label="Account ID" value="0f3c9a12-x" />));
    expect(writeText).not.toHaveBeenCalled();
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(writeText).toHaveBeenCalledWith("0f3c9a12-x");
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("Copied.");
  });

  it("says to copy by hand when the clipboard is missing or refuses", async () => {
    setClipboard(undefined);
    act(() => root.render(<CopyField label="Account ID" value="abc" />));
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
      "This browser couldn't copy it. Select the text and copy it instead.",
    );
    setClipboard(async () => {
      throw new Error("denied");
    });
    act(() => root.render(<CopyField copyLabel="Copy ID" label="Account ID" value="abc" />));
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.querySelector("button")?.textContent).toBe("Copy ID");
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toMatch(/couldn't copy/u);
  });

  it("is styled from tokens, wraps anywhere, and keeps a border in forced colours", () => {
    expect(EKKLESIA_UI_STYLESHEET).toContain(".ek-copy-field__value {");
    expect(EKKLESIA_UI_STYLESHEET).toMatch(
      /\.ek-copy-field__value \{[^}]*overflow-wrap: anywhere;/u,
    );
    expect(EKKLESIA_UI_STYLESHEET).toMatch(
      /@media \(forced-colors: active\) \{\s*\.ek-copy-field__value \{\s*border-color: CanvasText;/u,
    );
  });
});
