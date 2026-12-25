// @vitest-environment happy-dom
import type { SetupAnswer, SetupRequest, SetupState } from "@ekklesia/setup-link";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceKind, TRUST } from "../src/device.js";
import { progressAt } from "../src/progress.js";
import { SetupScreens } from "../src/SetupScreens.js";

let container: HTMLElement;
let root: Root;
let answer: SetupAnswer | undefined;
const asked: SetupRequest[] = [];
const leave = vi.fn();
const ask = async (request: SetupRequest): Promise<SetupAnswer | undefined> => {
  asked.push(request);
  return answer;
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  answer = { ok: true };
  asked.length = 0;
  leave.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const show = (state: SetupState) =>
  act(async () => root.render(<SetupScreens ask={ask} leave={leave} state={state} />));
const heading = () => container.querySelector("h1")?.textContent;
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(({ textContent }) => textContent === name) as
    | HTMLButtonElement
    | undefined;
const press = (name: string) => act(async () => button(name)?.click());
const alerts = () =>
  [...container.querySelectorAll("[role=alert]")].map(({ textContent }) => textContent).join("");
const input = (label: string) => {
  const found = [...container.querySelectorAll("label")].find(
    ({ textContent }) => textContent === label,
  );
  return container.querySelector(`[id="${found?.htmlFor}"]`) as HTMLInputElement;
};
const type = (label: string, value: string) =>
  act(async () => {
    const element = input(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
const step = () => container.querySelector("li[aria-current=step] .setup-rail__name")?.textContent;

describe("choosing", () => {
  const choose = (reach: string) =>
    act(async () => container.querySelector<HTMLElement>(`input[value="${reach}"]`)?.click());

  it("goes on with a choice, says what a trial is not, and starts it", async () => {
    await show({ stage: "start" });
    expect(heading()).toBe("Who can open it?");
    expect(button("Continue")?.disabled).toBe(true);
    await choose("trial");
    await press("Continue");
    expect(heading()).toBe("Just trying it out");
    expect(container.textContent).toContain("Not for your church's real data");
    expect(asked).toEqual([]);
    await press("Continue");
    expect(asked).toEqual([{ ask: "install", reach: "trial" }]);
  });

  it("asks only for the name at church, one its network can find", async () => {
    await show({ stage: "start" });
    await choose("church");
    await press("Continue");
    expect(heading()).toBe("Name at church");
    expect(input("Name").value).toBe("church");
    expect(container.textContent).toContain("Each phone and computer has to trust it once.");
    await type("Name", "grace church");
    await press("Continue");
    expect(alerts()).toBe("Use letters, numbers and dashes.");
    expect(asked).toEqual([]);
    await type("Name", " Grace-Church ");
    expect(alerts()).toBe("");
    answer = { ok: false, problem: "name" };
    await press("Continue");
    expect(asked).toEqual([{ ask: "install", name: "grace-church", reach: "church" }]);
    expect(alerts()).toBe("Another device already uses this name.");
    await type("Name", "grace");
    expect(alerts()).toBe("");
    answer = { ok: false, problem: "busy" };
    await press("Continue");
    expect(alerts()).toContain("still busy");
  });

  it("goes back with the browser's own Back", async () => {
    await show({ stage: "start" });
    await choose("trial");
    await press("Continue");
    await act(async () => {
      window.history.replaceState(null, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(heading()).toBe("Who can open it?");
  });

  it("says when the server did not take it, unless setup has already moved on", async () => {
    window.history.replaceState({ setup: "trial" }, "");
    await show({ stage: "start" });
    answer = { ok: false, problem: "busy" };
    await press("Continue");
    expect(alerts()).toContain("still busy");
    answer = { ok: false, problem: "stage" };
    await press("Continue");
    expect(alerts()).toBe("");
    answer = undefined;
    await press("Continue");
    expect(alerts()).toBe("");
  });
});

describe("setting up", () => {
  it("shows the part it is at, and how long it still takes", async () => {
    await show({ job: "install", stage: "working", step: "migrations" });
    expect(step()).toBe("Setting up");
    const parts = [...container.querySelectorAll(".setup-parts li")];
    expect(parts.map(({ textContent }) => textContent)).toEqual([
      "Download checked",
      "Database and files",
      "Web address",
    ]);
    expect(parts.findIndex((part) => part.hasAttribute("aria-current"))).toBe(1);
    const bar = container.querySelector("[role=progressbar]");
    expect(Number(bar?.getAttribute("aria-valuenow"))).toBeGreaterThan(50);
    expect(container.querySelector("[aria-live=polite]")?.textContent).toBe("Database and files");
    expect(container.textContent).toContain("You can close this page and come back.");
  });

  it("only ever goes forward, whatever the installer calls its steps", () => {
    const steps = ["directories", "image", "tls", "services", "ingress", "backup-job", "publish"];
    const shown = [undefined, ...steps].map((name) => progressAt(name));
    for (const [index, { at, percent }] of shown.entries()) {
      const before = shown[index - 1];
      expect(at).toBeGreaterThanOrEqual(before?.at ?? 0);
      expect(percent).toBeGreaterThanOrEqual(before?.percent ?? 0);
      expect(percent).toBeLessThan(100);
    }
    expect(progressAt("something-new")).toEqual(progressAt(undefined));
    expect(progressAt(undefined).left).toBe("About 6 minutes.");
    expect(progressAt("publish").left).toBe("About a minute.");
  });

  it("says why it stopped, with the installer's own words under Details, and tries again", async () => {
    const details = "the image could not be <b>built</b>";
    await show({ details, job: "install", problem: "download", stage: "stopped" });
    expect(alerts()).toContain("The download didn't finish");
    expect(container.querySelector("details")?.open).toBe(false);
    expect(container.querySelector(".setup-problem__details")?.textContent).toBe(details);
    await press("Try again");
    expect(asked).toEqual([{ ask: "again" }]);
    await show({ job: "install", problem: "interrupted", stage: "stopped" });
    expect(container.querySelector("details")).toBeNull();
    expect(button("Continue")).toBeDefined();
  });
});

describe("the first account", () => {
  it("is asked for only with an address and a password the server can take", async () => {
    await show({ stage: "account" });
    expect(container.textContent).toContain("At least 15 characters.");
    await press("Create account");
    expect(alerts()).toContain("Check the email address.");
    await type("Email", " pat@example.org ");
    await type("Password", "too short");
    await press("Create account");
    expect(asked).toEqual([]);
    await type("Password", "seven quiet lanterns");
    expect(container.textContent).toContain("Long enough");
    await press("Create account");
    expect(asked).toEqual([
      { ask: "account", email: "pat@example.org", password: "seven quiet lanterns" },
    ]);
  });

  it("shows the password only when asked to", async () => {
    await show({ stage: "account" });
    expect(input("Password").type).toBe("password");
    await act(async () =>
      container.querySelector<HTMLElement>("[aria-label='Show the password']")?.click(),
    );
    expect(input("Password").type).toBe("text");
  });

  it("asks for another password when that one was refused, and keeps the address", async () => {
    await show({ stage: "account" });
    await type("Email", "pat@example.org");
    await show({ job: "account", stage: "working" });
    expect(heading()).toBe("Creating your account");
    await show({ problem: "password", stage: "account" });
    expect(input("Email").value).toBe("pat@example.org");
    expect(input("Password").value).toBe("");
    expect(alerts()).toContain("Choose another password.");
    await type("Password", "s");
    expect(alerts()).toBe("");
  });

  it("says when it was something else that went wrong", async () => {
    await show({ details: "Doctor failed.", problem: "health", stage: "account" });
    expect(alerts()).toContain("The last check didn't pass");
  });
});

describe("the end", () => {
  const ready: SetupState = { address: "https://192.168.1.20", reach: "trial", stage: "ready" };

  it("gives this device the certificate, and then opens the installation", async () => {
    answer = { certificate: "PEM", ok: true };
    await show(ready);
    expect(asked).toEqual([{ ask: "certificate" }]);
    const [download, open] = [...container.querySelectorAll("a")];
    expect(download?.download).toBe("192.168.1.20.crt");
    expect(download?.href).toMatch(/^blob:/u);
    expect(open?.textContent).toBe("Open 192.168.1.20");
    expect(open?.getAttribute("href")).toBe("https://192.168.1.20");
    expect(open?.rel).toContain("noopener");
    open?.addEventListener("click", (event) => event.preventDefault());
    await act(async () => open?.click());
    expect(leave).toHaveBeenCalledOnce();
  });

  it("asks for the certificate again when it did not come", async () => {
    answer = undefined;
    await show(ready);
    expect(alerts()).toContain("Try again.");
    answer = { certificate: "PEM", ok: true };
    await press("Download");
    expect(alerts()).toBe("");
    expect(container.querySelector("a")?.download).toBe("192.168.1.20.crt");
  });

  it("knows what a person holds", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15";
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
    expect(deviceKind(iphone, 5)).toBe("ios");
    expect(deviceKind(mac, 5)).toBe("ios");
    expect(deviceKind(mac, 0)).toBe("mac");
    expect(deviceKind("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10)).toBe("windows");
    expect(deviceKind("Mozilla/5.0 (Linux; Android 16; Pixel 9)", 5)).toBe("android");
    expect(deviceKind("Mozilla/5.0 (X11; Linux x86_64)", 0)).toBe("linux");
    for (const { steps } of Object.values(TRUST)) {
      expect(steps[0]?.title).toBe("Download the certificate");
    }
  });
});
