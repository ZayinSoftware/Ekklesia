import type { RecoveryKit, SetupAnswer, SetupRequest, SetupState } from "@ekklesia/setup-link";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import { SetupScreens } from "../src/SetupScreens.js";

/** The screens in a page of their own, for a server that answers what a test says. */
export const asked: SetupRequest[] = [];
export const leave = vi.fn();
export const server: {
  /** What it says to everything that has no answer of its own, which is nothing once it is gone. */
  answer: SetupAnswer | undefined;
  answers: Partial<Record<SetupRequest["ask"], SetupAnswer>>;
} = { answer: { ok: true }, answers: {} };
export let container: HTMLElement;
let root: Root;

const answered = async (request: SetupRequest): Promise<SetupAnswer | undefined> => {
  asked.push(request);
  return server.answers[request.ask] ?? server.answer;
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  server.answer = { ok: true };
  server.answers = {};
  asked.length = 0;
  leave.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

export const show = (state: SetupState, ask = answered) =>
  act(async () => root.render(<SetupScreens ask={ask} leave={leave} state={state} />));
/** As far as the first question of a new installation. */
export async function startNew(state: Partial<SetupState> = {}): Promise<void> {
  await show({ stage: "start", ...state });
  await press("Start new");
}
/** The browser's own Back, to a screen that was there before. */
export const goBack = (screen?: string) =>
  act(async () => {
    window.history.replaceState(screen === undefined ? null : { setup: screen }, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

export const heading = () => container.querySelector("h1")?.textContent;
export const text = () => container.textContent ?? "";
export const alerts = () =>
  [...container.querySelectorAll("[role=alert]")].map(({ textContent }) => textContent).join("");
export const step = () =>
  container.querySelector("li[aria-current=step] .setup-rail__name")?.textContent;
export const steps = () =>
  [...container.querySelectorAll(".setup-rail__name")].map(({ textContent }) => textContent);
export const labels = () =>
  [...container.querySelectorAll(".setup-form .ek-field label")].map(
    ({ textContent }) => textContent,
  );

export const button = (name: string) =>
  [...container.querySelectorAll("button")].find(({ textContent }) => textContent === name);
export const press = (name: string) => act(async () => button(name)?.click());
export const choose = (value: string) =>
  act(async () => container.querySelector<HTMLElement>(`input[value="${value}"]`)?.click());
export const input = (label: string): HTMLInputElement | null => {
  const found = [...container.querySelectorAll("label")].find(
    ({ textContent }) => textContent === label,
  );
  return container.querySelector(
    found?.htmlFor ? `[id="${found.htmlFor}"]` : `input[aria-label="${label}"]`,
  );
};
export const type = (label: string, value: string) =>
  act(async () => {
    const element = input(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element?.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** A file dropped on the page, whose name says nothing about what is in it. */
export async function drop(file: File): Promise<void> {
  const event = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
    dataTransfer: { files: [file] },
  });
  await act(async () => {
    container.querySelector("h1")?.dispatchEvent(event);
    await file.arrayBuffer();
  });
}

export const KIT: RecoveryKit = {
  address: "https://grace.local",
  code: "ABCADEFDGHI3JKL2MNOGPQR7STUJVWXH",
  computer: "grace-ab2c",
  domain: "CHURCH",
  made: "2026-12-05",
  number: 1,
  password: 'maple, orbit "tin"',
  share: "//192.168.1.40/backups/ekklesia",
  username: "keeper",
};
