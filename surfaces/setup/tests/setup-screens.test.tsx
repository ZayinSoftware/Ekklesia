// @vitest-environment happy-dom
import { resolveObjectURL } from "node:buffer";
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
/** Answers of their own, for what a screen asks by itself. */
let answers: Partial<Record<SetupRequest["ask"], SetupAnswer>>;
const asked: SetupRequest[] = [];
const leave = vi.fn();
const ask = async (request: SetupRequest): Promise<SetupAnswer | undefined> => {
  asked.push(request);
  return answers[request.ask] ?? answer;
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  answer = { ok: true };
  answers = {};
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
const steps = () =>
  [...container.querySelectorAll(".setup-rail__name")].map(({ textContent }) => textContent);
const choose = (value: string) =>
  act(async () => container.querySelector<HTMLElement>(`input[value="${value}"]`)?.click());
const labels = () =>
  [...container.querySelectorAll(".setup-form .ek-field label")].map(
    ({ textContent }) => textContent,
  );

describe("choosing", () => {
  it("goes on with a choice, says what a trial is not, and starts it", async () => {
    await show({ stage: "start" });
    expect(heading()).toBe("Who can open it?");
    expect(button("Continue")?.disabled).toBe(true);
    await choose("trial");
    await press("Continue");
    expect(heading()).toBe("Just trying it out");
    expect(steps()).toEqual(["Address", "Setting up", "Account"]);
    expect(container.textContent).toContain("Not for your church's real data");
    expect(asked).toEqual([]);
    await press("Continue");
    expect(asked).toEqual([{ ask: "reach", reach: "trial" }]);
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
    expect(asked).toEqual([{ ask: "reach", name: "grace-church", reach: "church" }]);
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

describe("where backups go", () => {
  const nas = { address: "192.168.1.40", name: "church-nas" };
  const place = {
    ask: "backups",
    folder: "backups",
    label: "church-nas",
    password: "maple orbit tin",
    server: "192.168.1.40",
    username: "backups",
  };
  const login = async () => {
    await type("User name", " backups ");
    await type("Password", "maple orbit tin");
  };
  /** What was asked but for the search itself. */
  const wanted = () => asked.filter((request) => request.ask !== "storage");

  it("comes after the name at church, and the name can still be changed", async () => {
    window.history.replaceState({ setup: "church" }, "");
    await show({ stage: "start" });
    await type("Name", "grace");
    await press("Continue");
    answers.storage = { ok: true, storage: [nas] };
    const state: SetupState = {
      address: "https://grace.local",
      reach: "church",
      stage: "backups",
    };
    await show(state);
    expect(heading()).toBe("Where should backups go?");
    expect(step()).toBe("Backups");
    expect(steps()).toEqual(["Address", "Backups", "Setting up", "Account", "Recovery kit"]);
    await act(async () => {
      window.history.replaceState({ setup: "church" }, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(input("Name").value).toBe("grace");
  });

  it("is storage that was found, with only its login to type", async () => {
    answers.storage = { ok: true, storage: [nas] };
    await show({ stage: "backups" });
    expect(container.textContent).toContain("church-nasFound on your network");
    expect(container.querySelector<HTMLInputElement>("input:checked")?.value).toBe(nas.address);
    expect(labels()).toEqual(["User name", "Password"]);
    await press("Continue");
    expect(alerts()).toBe("Enter the user name.Enter the password.");
    expect(wanted()).toEqual([]);
    await login();
    expect(alerts()).toBe("");
    await press("Continue");
    expect(wanted()).toEqual([place]);
  });

  it("is chosen when there are several, and tells two of one name apart", async () => {
    answers.storage = { ok: true, storage: [nas, { ...nas, address: "192.168.1.41" }] };
    await show({ stage: "backups" });
    expect(container.querySelector("input:checked")).toBeNull();
    expect(button("Continue")?.disabled).toBe(true);
    expect(container.textContent).toContain("Found on your network at 192.168.1.41");
    await choose("192.168.1.41");
    await login();
    await press("Continue");
    expect(wanted()).toEqual([{ ...place, server: "192.168.1.41" }]);
  });

  it("can be typed, also as a computer shows it, and at once when nothing was found", async () => {
    answers.storage = { ok: true, storage: [] };
    await show({ stage: "backups" });
    expect(container.querySelector("fieldset")).toBeNull();
    expect(labels()).toEqual(["Storage", "Folder", "User name", "Password"]);
    expect(input("Folder").value).toBe("backups");
    await login();
    await press("Continue");
    expect(alerts()).toBe("Enter its name or address.");
    await type("Storage", String.raw`\\Church-NAS\Office\Ekklesia\ `);
    await act(async () =>
      input("Storage").dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
    );
    expect(input("Storage").value).toBe("church-nas");
    expect(input("Folder").value).toBe("Office/Ekklesia");
    await press("Continue");
    expect(wanted()).toEqual([{ ...place, folder: "Office/Ekklesia", server: "church-nas" }]);
    await type("Folder", "my backups");
    await press("Continue");
    expect(alerts()).toBe("Use letters, numbers, dots and dashes.");
  });

  it("doesn't wait for the search, and keeps what was chosen meanwhile", async () => {
    let found: (answer: SetupAnswer) => void = () => undefined;
    const search = new Promise<SetupAnswer>((resolve) => {
      found = resolve;
    });
    await act(async () =>
      root.render(<SetupScreens ask={() => search} leave={leave} state={{ stage: "backups" }} />),
    );
    expect(container.textContent).toContain("Looking on your network");
    await choose("elsewhere");
    expect(labels()).toContain("Storage");
    await act(async () => found({ ok: true, storage: [nas] }));
    expect(container.textContent).not.toContain("Looking on your network");
    expect(container.querySelector<HTMLInputElement>("input:checked")?.value).toBe("elsewhere");
  });

  it("says what is wrong beside what can be put right, until it is changed", async () => {
    answers.storage = { ok: true, storage: [nas] };
    await show({ stage: "backups" });
    await login();
    const refuse = async (refusal: object) => {
      answers.backups = { ok: false, ...refusal } as SetupAnswer;
      await press(button("Try again") ? "Try again" : "Continue");
      return alerts();
    };
    expect(await refuse({ problem: "login" })).toBe("The user name or password isn't right.");
    await type("Password", "maple orbit tim");
    expect(alerts()).toBe("");
    expect(await refuse({ problem: "space", free: "3.1 GB", needed: "20 GB" })).toBe(
      "church-nas doesn't have enough spaceIt has 3.1 GB free. Backups need 20 GB.",
    );
    expect(await refuse({ problem: "encryption" })).toContain("SMB 3 encryption");
    expect(await refuse({ problem: "readonly" })).toContain("can't save files on church-nas");
    expect(await refuse({ problem: "unreachable" })).toContain("church-nas didn't answer");
    expect(await refuse({ problem: "server" })).toContain("The server couldn't do that.");
    // Only now is there anything to ask about a folder.
    expect(labels()).toEqual(["User name", "Password"]);
    expect(await refuse({ problem: "folder" })).toContain("has no folder named backups.");
    await type("Folder", "ekklesia");
    expect(alerts()).toBe("");
    answers.backups = { ok: true };
    await press("Continue");
    expect(wanted().at(-1)).toEqual({
      ...place,
      folder: "ekklesia",
      password: "maple orbit tim",
    });
    await choose("elsewhere");
    await type("Storage", "church-nsa");
    expect(await refuse({ problem: "unreachable" })).toBe(
      "Nothing answered. Check the name or address.",
    );
    expect(await refuse({ problem: "several" })).toBe(
      "More than one device has this name. Enter its address.",
    );
  });

  it("can be left for later", async () => {
    answers.storage = { ok: true, storage: [] };
    await show({ stage: "backups" });
    await press("Skip for now");
    expect(wanted()).toEqual([{ ask: "no-backups" }]);
    await show({ job: "install", reach: "church", stage: "working" });
    expect(steps()).toEqual(["Address", "Backups", "Setting up", "Account"]);
  });

  it("can be another one when the installer could not use it", async () => {
    answers.storage = { ok: true, storage: [nas] };
    const state: SetupState = {
      job: "install",
      place: "church-nas",
      problem: "place",
      reach: "church",
      stage: "stopped",
    };
    await show(state);
    expect(step()).toBe("Setting up");
    expect(alerts()).toContain("The backup place isn't ready");
    await press("Choose another place");
    expect(heading()).toBe("Where should backups go?");
    await show({ ...state, problem: "backups" });
    expect(button("Choose another place")).toBeUndefined();
  });
});

describe("the recovery kit", () => {
  const state: SetupState = {
    address: "https://church.local",
    place: "church-nas",
    reach: "church",
    stage: "kit",
  };
  const kit = { byHand: [], number: 1, pdf: btoa("%PDF-") };
  const code = "ABCADEFDGHI3JKL2MNOGPQR7STUJVWXH";

  it("is a file to keep, and is done when its end comes back from a copy", async () => {
    answers.kit = { kit, ok: true };
    await show(state);
    expect(heading()).toBe("Save your recovery kit");
    expect(step()).toBe("Recovery kit");
    expect(container.textContent).toContain(
      // The name stays in one piece at the end of a line.
      "Kit 1. Your backups are kept on church\u2011nas. A restore needs both.",
    );
    const [download, print] = [...container.querySelectorAll("a")];
    expect(download?.download).toBe("recovery-kit-1.pdf");
    expect(download?.href).toMatch(/^blob:/u);
    expect([print?.textContent, print?.target, print?.href]).toEqual([
      "Print",
      "_blank",
      download?.href,
    ]);
    expect(await resolveObjectURL(download?.href ?? "")?.text()).toBe("%PDF-");
    await press("Finish");
    expect(alerts()).toBe("The last four characters of the code.");
    await type("Last four characters on your copy", "vwxa");
    await press("Finish");
    expect(alerts()).toBe("That's not how this kit ends. Check your copy.");
    expect(asked).toEqual([{ ask: "kit" }]);
    await type("Last four characters on your copy", "vwxh");
    expect(alerts()).toBe("");
    answers.kept = { ok: false, problem: "kit" };
    await press("Finish");
    expect(asked.at(-1)).toEqual({ ask: "kept", last: "VWXH" });
    expect(alerts()).toBe("That's not how this kit ends. Check your copy.");
    await show({ ...state, job: "kit", stage: "working" });
    expect(heading()).toBe("Turning on backups");
  });

  it("is asked for again when it did not come, and can't be finished without", async () => {
    answer = undefined;
    await show(state);
    expect(alerts()).toContain("Try again.");
    expect(button("Finish")?.disabled).toBe(true);
    answers.kit = { kit: { ...kit, byHand: ["username", "password"] }, ok: true };
    await press("Download");
    expect(alerts()).toBe("");
    expect(button("Finish")?.disabled).toBe(false);
    expect(container.textContent).toContain("Write your user name and password on the kit by hand");
  });

  it("goes on with the code on the copy when the server forgot it", async () => {
    await show({ ...state, stage: "code" });
    expect(heading()).toBe("Enter the code on your recovery kit");
    await type("Code", code.replace("DEFD", "DEFA").toLowerCase());
    await press("Continue");
    expect(alerts()).toBe("Check group 2.");
    await type("Code", "ABCA");
    await press("Continue");
    expect(alerts()).toBe("The code has 8 groups of 4.");
    expect(asked).toEqual([]);
    await type("Code", (code.match(/.{4}/gu) ?? []).join(" "));
    answers.code = { ok: false, problem: "kit" };
    await press("Continue");
    expect(asked).toEqual([{ ask: "code", code }]);
    expect(alerts()).toBe("That's the code of another kit.");
  });
});

describe("setting up", () => {
  it("counts backups as a part of it when there are any", async () => {
    await show({
      job: "install",
      place: "church-nas",
      reach: "church",
      stage: "working",
      step: "backup-repositories",
    });
    const parts = [...container.querySelectorAll(".setup-parts li")];
    expect(parts.map(({ textContent }) => textContent)).toEqual([
      "Download checked",
      "Database and files",
      "Web address",
      "Backups",
    ]);
    expect(parts.at(-1)?.hasAttribute("aria-current")).toBe(true);
  });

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
