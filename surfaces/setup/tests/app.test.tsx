// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import type { SetupSession, SetupView } from "../src/setup-session.js";

const SERVER = { address: "192.168.1.20", port: 8443 };
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function show(view: SetupView) {
  const session = { confirm: vi.fn(), enter: vi.fn(), retry: vi.fn() };
  act(() =>
    root.render(
      <App
        session={
          {
            ...session,
            subscribe: () => () => undefined,
            view: () => view,
          } as unknown as SetupSession
        }
      />,
    ),
  );
  return session;
}

const heading = () => container.querySelector("h1")?.textContent;
const button = () => container.querySelector("button") as HTMLButtonElement;

function type(value: string): void {
  const input = container.querySelector("input") as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = () =>
  act(() => {
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

describe("the setup page's screens", () => {
  it("asks for the code, and hands on only a whole one", () => {
    const session = show({ kind: "code", server: SERVER });
    expect(heading()).toBe("Enter the code");
    submit();
    expect(container.querySelector("[role=alert]")?.textContent).toBe("The code has 8 characters.");
    type("r3hnv6");
    expect(container.querySelector("input")?.value).toBe("R3HN-V6");
    expect(container.querySelector("[role=alert]")).toBeNull();
    submit();
    expect(session.enter).not.toHaveBeenCalled();
    type("r3hnv6ec");
    submit();
    expect(session.enter).toHaveBeenCalledExactlyOnceWith("R3HNV6EC");
  });

  it("says what was wrong with the code until another one is typed", () => {
    show({ kind: "code", problem: "mismatch", server: SERVER });
    expect(container.querySelector("[role=alert]")?.textContent).toBe("That code doesn't match.");
    expect(container.querySelector("input")?.getAttribute("aria-invalid")).toBe("true");
    type("a");
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it("mentions the browser's question only when connecting takes long enough for one", () => {
    show({ again: false, kind: "connecting", server: SERVER });
    expect(heading()).toBe("Connecting");
    expect(container.textContent).not.toContain("your browser asks");
    act(() => vi.advanceTimersByTime(4000));
    expect(container.textContent).toContain("If your browser asks");
  });

  it("shows whose address it is before anything goes to the internet", () => {
    const session = show({ kind: "confirm", server: { address: "203.0.113.7", port: 8443 } });
    expect(container.textContent).toContain("203.0.113.7");
    act(() => button().click());
    expect(session.confirm).toHaveBeenCalledOnce();
  });

  it.each([
    ["busy", "Try again"],
    ["elsewhere", "Use this one"],
    ["lost", "Try again"],
    ["storage", "Try again"],
    ["unreachable", "Try again"],
    ["unsupported", "Try again"],
  ] as const)("gives trouble (%s) a name, one line of advice and one button", (problem, label) => {
    const session = show({ kind: "trouble", problem, server: SERVER });
    expect(heading()).not.toBe("");
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(button().textContent).toBe(label);
    act(() => button().click());
    expect(session.retry).toHaveBeenCalledOnce();
  });

  it("moves a screen reader to each new screen's heading", () => {
    show({ again: false, kind: "connecting", server: SERVER });
    show({ kind: "paired", server: SERVER });
    expect(heading()).toBe("Connected");
    expect(document.activeElement).toBe(container.querySelector("h1"));
  });
});
