import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupDialog } from "../src/browser/SetupDialog.js";
import { type } from "./support/access-dom.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

/**
 * Opening the guided setup from the Dashboard (ADR 0135 §8): only with the password again, and what the
 * server says then is a link to it, or the line that opens it on the server.
 */

const apiBaseUrl = "https://ekklesia.example.test";
const PATH = "/api/v1/installation/setup";
const ID = "0123456789abcdef0123456789abcdef";
const LINK = "https://setup.example.test/page/#192.168.1.5/ABCDEFGH";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  beginSteps();
  vi.useFakeTimers();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.useRealTimers();
  await endSteps(() => root.unmount());
  container.remove();
});

const passes = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const query = <T extends HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid="${testId}"]`);
const text = () => container.textContent ?? "";

/** The server: what each of its two routes answers next. */
async function render(asked: () => Response, told: () => Response = () => Response.error()) {
  const calls: { readonly body: unknown; readonly method: string; readonly path: string }[] = [];
  const dismissed = vi.fn();
  const answers = { asked, told };
  const config = {
    apiBaseUrl,
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      calls.push({
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        method: init?.method ?? "GET",
        path: pathname,
      });
      return pathname === PATH ? answers.asked() : answers.told();
    }) as unknown as typeof fetch,
  };
  await act(async () => {
    root.render(<SetupDialog config={config} onDismiss={dismissed} title="Set up backups" />);
  });
  return { answers, calls, dismissed };
}

async function give(password: string): Promise<void> {
  await type(query("setup-password"), password);
  await act(async () => {
    query("setup-dialog")?.querySelector("form")?.requestSubmit();
  });
  await passes();
}

const accepted = () => Response.json({ id: ID }, { status: 202 });
const refused = (code: string, status: number) => () => Response.json({ code }, { status });

describe("opening the guided setup", () => {
  it("asks for the password, waits for the server, and leads to it", async () => {
    const { answers, calls, dismissed } = await render(accepted, () =>
      Response.json({ state: "waiting" }),
    );
    expect(document.activeElement).toBe(query("setup-password"));
    expect(query<HTMLInputElement>("setup-password")?.autocomplete).toBe("current-password");
    await give("seven quiet lanterns");
    expect(calls).toEqual([
      { body: { password: "seven quiet lanterns" }, method: "POST", path: PATH },
      { body: undefined, method: "GET", path: `${PATH}/${ID}` },
    ]);
    expect(text()).toContain("Opening setup…");
    expect(query("setup-password")).toBeNull();

    // A moment without an answer is no answer.
    answers.told = refused("PRINCIPAL_RESOLUTION_FAILED", 503);
    await passes(1_500);
    expect(text()).toContain("Opening setup…");
    answers.told = () => Response.json({ code: "ABCDEFGH", link: LINK, state: "opened" });
    await passes(1_500);
    const link = query<HTMLAnchorElement>("setup-open");
    expect(link?.href).toBe(LINK);
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toBe("noopener noreferrer");
    expect(document.activeElement).toBe(link);
    expect(text()).toContain("church's network");
    const asked = calls.length;
    await passes(60_000);
    expect(calls).toHaveLength(asked);
    link?.addEventListener("click", (event) => event.preventDefault());
    await act(async () => link?.click());
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it("says when the password isn't right, and when it was tried too often", async () => {
    const { answers, calls } = await render(refused("PASSWORD_WRONG", 403));
    await give("");
    expect(text()).toContain("Enter your password.");
    expect(calls).toEqual([]);
    await give("wrong");
    expect(text()).toContain("That password isn't right.");
    await type(query("setup-password"), "wrong2");
    expect(text()).not.toContain("That password isn't right.");
    answers.asked = refused("TOO_MANY_TRIES", 429);
    await give("wrong3");
    expect(text()).toContain("Wait 15 minutes.");
  });

  it.each([
    ["can't be asked", refused("SETUP_UNAVAILABLE", 409), accepted],
    ["says it couldn't", accepted, () => Response.json({ state: "failed" })],
    ["was asked again since", accepted, refused("NOT_FOUND", 404)],
  ])("gives the line for the server when it %s", async (_, asked, told) => {
    await render(asked, told);
    await give("seven quiet lanterns");
    expect(query("setup-failed")?.querySelector("code")?.textContent).toContain("| sudo bash");
    expect(query("setup-open")).toBeNull();
  });

  it("doesn't wait for good, and not at all once it is closed", async () => {
    const { calls } = await render(accepted, () => Response.json({ state: "waiting" }));
    await give("seven quiet lanterns");
    await passes(16 * 60_000);
    expect(query("setup-failed")).not.toBeNull();
    const asked = calls.length;
    await passes(60_000);
    expect(calls).toHaveLength(asked);
  });

  it("never follows an answer that is no address of the web's", async () => {
    const { answers } = await render(accepted, () =>
      Response.json({ code: "ABCDEFGH", link: "javascript:alert(1)", state: "opened" }),
    );
    await give("seven quiet lanterns");
    expect(query("setup-open")).toBeNull();
    answers.told = () => Response.json({ state: "failed" });
    await passes(1_500);
    expect(query("setup-failed")).not.toBeNull();
  });
});
