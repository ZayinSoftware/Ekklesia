// @vitest-environment happy-dom
import type { PublicNames, SetupAnswer, SetupRequest, SetupState } from "@ekklesia/setup-link";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAddress } from "../src/RouterScreen.js";
import { SetupScreens } from "../src/SetupScreens.js";

/** A web address, for a church that is opened from anywhere (ADR 0135 §6). */
const KEY = "TEST-ONLY-key-0123456789abcdef";
const ADDRESS = "app.gracechurch.example";
const FILES = `files.${ADDRESS}`;

let container: HTMLElement;
let root: Root;
/** What the server answers now, by what is asked. */
let answers: Partial<Record<SetupRequest["ask"], SetupAnswer>>;
const asked: SetupRequest[] = [];
const ask = async (request: SetupRequest): Promise<SetupAnswer | undefined> => {
  asked.push(request);
  return answers[request.ask] ?? { ok: true };
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  window.history.replaceState(null, "");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  answers = {};
  asked.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const show = (state: SetupState) =>
  act(async () => root.render(<SetupScreens ask={ask} leave={() => undefined} state={state} />));
const heading = () => container.querySelector("h1")?.textContent;
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(({ textContent }) => textContent === name);
const press = (name: string) => act(async () => button(name)?.click());
const choose = (value: string) =>
  act(async () => container.querySelector<HTMLElement>(`input[value="${value}"]`)?.click());
const field = (label: string) => {
  const found = [...container.querySelectorAll("label")].find(
    ({ textContent }) => textContent === label,
  );
  return container.querySelector<HTMLInputElement>(`[id="${found?.htmlFor}"]`);
};
const type = (label: string, value: string) =>
  act(async () => {
    const element = field(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const text = () => container.textContent ?? "";

async function anywhere(): Promise<void> {
  await show({ anywhere: true, stage: "start" });
  await choose("cloudflare");
  await press("Continue");
}

describe("in a release that can't be opened from anywhere yet (ADR 0160 §3)", () => {
  const anywhereChoice = () =>
    container.querySelector<HTMLInputElement>('input[value="cloudflare"]') ?? undefined;

  it("says that it comes later, and can't be chosen", async () => {
    await show({ stage: "start" });
    expect(anywhereChoice()?.disabled).toBe(true);
    expect(anywhereChoice()?.closest("label")?.textContent).toBe("AnywhereComes later");
    await choose("cloudflare");
    expect(button("Continue")?.disabled).toBe(true);
    // The other two are as they were.
    await choose("church");
    await press("Continue");
    expect(heading()).toBe("Name at church");
  });

  it("is a choice like the others in a development build", async () => {
    await show({ anywhere: true, stage: "start" });
    expect(anywhereChoice()?.disabled).toBe(false);
    expect(text()).not.toContain("later");
  });
});

describe("through Cloudflare", () => {
  it("asks for a key, shows the web address it opens, and takes a name there", async () => {
    await anywhere();
    expect(heading()).toBe("Web address");
    expect(field("Address")).toBeNull();
    expect(text()).toContain("choose “Specified Domains” and only your web address");
    answers.cloudflare = { ok: true, zones: ["gracechurch.example"] };
    await type("Key from Cloudflare", ` ${KEY} `);
    expect(asked).toEqual([{ ask: "cloudflare", key: KEY }]);
    expect(text()).toContain(".gracechurch.example");
    expect(text()).not.toContain("Specified Domains");
    expect(field("Address")?.value).toBe("app");
    await type("Address", "Grace");
    await press("Continue");
    expect(asked.at(-1)).toEqual({
      ask: "reach",
      name: "grace",
      reach: "cloudflare",
      zone: "gracechurch.example",
    });
    // The server's news comes a moment after its answer.
    expect(heading()).toBe("Web address");
    await show({ address: "https://grace.gracechurch.example", stage: "backups" });
    expect(heading()).toBe("Where should backups go?");
  });

  it("asks Cloudflare for a key of one account, for the web address that is chosen there", async () => {
    await anywhere();
    const [link] = container.querySelectorAll("a");
    expect(link?.textContent).toBe("Get a key");
    // As Cloudflare writes it: the form of an account's own keys, which asks for the account.
    expect(link?.href).toMatch(
      /^https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/api-tokens&name=/,
    );
    const given = new URL(link?.href ?? "").searchParams;
    // Neither all accounts nor all web addresses, which the form for a person's own keys would need.
    expect([...given.keys()]).toEqual(["to", "name", "permissionGroupKeys"]);
    // Cloudflare Tunnel, Edit; DNS, Edit; Zone, Read (ADR 0109 §3).
    expect(JSON.parse(given.get("permissionGroupKeys") ?? "")).toEqual([
      { key: "c07321b023e944ff818fec44d8203567", type: "edit" },
      { key: "4755a26eedb94da69e1066d98aa820be", type: "edit" },
      { key: "c8fed203ed3043cba015a93ad1616f1f", type: "read" },
    ]);
  });

  it("has the choice of several, and says when a name is used", async () => {
    await anywhere();
    answers.cloudflare = { ok: true, zones: ["gracechurch.example", "grace.example"] };
    await type("Key from Cloudflare", KEY);
    await act(async () => container.querySelector<HTMLElement>("[role=combobox]")?.click());
    const other = [...container.querySelectorAll<HTMLElement>("[role=option]")].at(1);
    await act(async () => {
      other?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      other?.click();
    });
    answers.reach = { ok: false, problem: "name" };
    await press("Continue");
    expect(asked.at(-1)).toMatchObject({ name: "app", zone: "grace.example" });
    expect(text()).toContain("Something else already uses this address.");
    await type("Address", "app.two");
    await press("Continue");
    expect(text()).toContain("Use letters, numbers and dashes.");
  });

  it("says what is wrong with a key, until another is pasted", async () => {
    await anywhere();
    await press("Continue");
    expect(text()).toContain("Paste the key from Cloudflare.");
    expect(asked).toEqual([]);
    for (const [problem, says] of [
      ["key", "Cloudflare doesn't accept this key."],
      ["permission", "This key can't do everything that's needed. Get a new one."],
      ["zones", "This key opens no web address. Add one at Cloudflare first."],
      ["cloudflare", "Cloudflare didn't answer. Try again in a moment."],
    ] as const) {
      answers.cloudflare = { ok: false, problem };
      await type("Key from Cloudflare", `${KEY}-${problem}`);
      expect(text()).toContain(says);
      expect(field("Address")).toBeNull();
    }
    // The same key once more, when it was Cloudflare that didn't answer.
    answers.cloudflare = { ok: true, zones: ["gracechurch.example"] };
    await press("Continue");
    expect(field("Address")).not.toBeNull();
  });

  it("keeps what was typed on the way back, and is not the only way", async () => {
    await anywhere();
    answers.cloudflare = { ok: true, zones: ["gracechurch.example"] };
    await type("Key from Cloudflare", KEY);
    await press("I don't use Cloudflare");
    expect(heading()).toBe("How do people get in?");
    await choose("cloudflare");
    await press("Continue");
    expect(field("Key from Cloudflare")?.value).toBe(KEY);
    expect(field("Address")?.value).toBe("app");
  });

  it("takes another key when it stopped there, and says at the end that none is needed", async () => {
    await show({ job: "install", problem: "cloudflare", reach: "cloudflare", stage: "stopped" });
    expect(text()).toContain("Cloudflare didn't let it finish");
    await press("Use another key");
    expect(text()).toContain("only your web address");
    answers.cloudflare = { ok: false, problem: "permission" };
    await type("Key from Cloudflare", KEY);
    expect(asked).toEqual([]);
    await press("Continue");
    expect(asked).toEqual([{ ask: "cloudflare", key: KEY }]);
    expect(text()).toContain("This key can't do everything that's needed.");
    await show({ address: `https://${ADDRESS}`, reach: "cloudflare", stage: "ready" });
    expect(heading()).toBe("It's ready");
    expect([...container.querySelectorAll("a")].map(({ href }) => href)).toEqual([
      "https://dash.cloudflare.com/?to=/:account/api-tokens",
      `https://${ADDRESS}/`,
    ]);
    // No device has to be told to trust it.
    expect(asked).toHaveLength(1);
  });
});

describe("through the church's router", () => {
  const found = (
    first: Partial<PublicNames["names"][number]>,
    second: Partial<PublicNames["names"][number]>,
    rest: Partial<PublicNames> = {},
  ): SetupAnswer => ({
    names: {
      names: [
        { name: ADDRESS, state: "missing", ...first },
        { name: FILES, state: "missing", ...second },
      ],
      public: "203.0.113.7",
      server: "192.168.1.20",
      zone: "gracechurch.example",
      ...rest,
    },
    ok: true,
  });
  /** What is shown as checked, by its name. */
  const checked = () =>
    [...container.querySelectorAll(".setup-add li")]
      .filter((row) => row.querySelector(".setup-good"))
      .map((row) => row.querySelector(".setup-add__name")?.textContent);
  async function router(): Promise<void> {
    await anywhere();
    await press("I don't use Cloudflare");
    await choose("router");
    await press("Continue");
  }

  it("says what to add, waits for it, and goes on once both are there", async () => {
    await router();
    answers.router = found({}, {});
    await type("Address", "https://App.GraceChurch.example/");
    await wait(1000);
    expect(asked).toEqual([{ address: ADDRESS, ask: "router" }]);
    expect(text()).toContain(
      "Add at gracechurch.exampleapp203.0.113.7files.app203.0.113.7Forward on your router80 and 443192.168.1.20Waiting for both",
    );
    expect(button("Continue")?.disabled).toBe(true);

    answers.router = found({ state: "ready" }, { at: "198.51.100.9", state: "elsewhere" });
    await wait(5000);
    expect(text()).toContain("Leads to 198.51.100.9 now");
    expect(asked.some((request) => request.ask === "ports")).toBe(false);

    answers.router = found({ state: "ready" }, { state: "ready" });
    answers.ports = { ok: true, ports: { "443": "waiting", "80": "ready" } };
    await wait(5000);
    expect(asked.at(-1)).toEqual({ address: ADDRESS, ask: "ports" });
    expect(text()).toContain("Port 443 doesn't get here yet");
    expect(checked()).toEqual(["app", "files.app"]);
    expect(text()).toContain("Waiting for the ports");
    expect(button("Continue")?.disabled).toBe(true);

    // A certificate authority hears about each try, and takes only so many in an hour.
    const tries = (): number => asked.filter((request) => request.ask === "ports").length;
    answers.ports = { ok: true, ports: { "443": "ready", "80": "ready" } };
    await wait(10_000);
    expect(tries()).toBe(1);
    await wait(5000);
    expect(tries()).toBe(2);
    expect(text()).toContain("Both work");
    expect(checked()).toEqual(["app", "files.app", "80 and 443"]);
    const looked = asked.length;
    await wait(60_000);
    expect(asked).toHaveLength(looked);
    await press("Continue");
    expect(asked.at(-1)).toEqual({ address: ADDRESS, ask: "reach", reach: "router" });
  });

  it("does not stand in the way of what it can't look at", async () => {
    await router();
    answers.router = found({ state: "unknown" }, { state: "unknown" }, { zone: ADDRESS });
    answers.ports = { ok: true, ports: { "443": "unknown", "80": "unknown" } };
    await type("Address", ADDRESS);
    await wait(1000);
    expect(button("Continue")?.disabled).toBe(false);
    expect(text()).toContain("This can't be checked from here. You can go on.");
    expect(text()).not.toContain("Both work");
    expect(checked()).toEqual([]);
    // The address is the domain itself.
    expect(text()).toContain(`Add at ${ADDRESS}@203.0.113.7`);
  });

  it("shows as checked only what was, and lets the person go on", async () => {
    await router();
    const can = "This can't be checked from here. You can go on.";
    // This network's address isn't known, and both ports are.
    answers.router = found({ state: "unknown" }, { state: "ready" });
    answers.ports = { ok: true, ports: { "443": "ready", "80": "ready" } };
    await type("Address", ADDRESS);
    await wait(1000);
    expect(checked()).toEqual(["files.app", "80 and 443"]);
    expect(text()).toContain(can);
    expect(button("Continue")?.disabled).toBe(false);
    // Nobody could say whether one of the ports gets here.
    answers.router = found({ state: "ready" }, { state: "ready" });
    answers.ports = { ok: true, ports: { "443": "unknown", "80": "ready" } };
    await type("Address", "app");
    await type("Address", ADDRESS);
    await wait(1000);
    expect(checked()).toEqual(["app", "files.app"]);
    expect(text()).toContain(can);
    expect(text()).not.toContain("Both work");
    expect(button("Continue")?.disabled).toBe(false);
  });

  it("looks again when a look was ended by a later one, and calls that no problem", async () => {
    await router();
    answers.router = found({ state: "ready" }, { state: "ready" });
    answers.ports = { ok: false, problem: "stage" };
    await type("Address", ADDRESS);
    await wait(1000);
    expect(container.querySelector("[role=alert]")?.textContent).toBe("");
    expect(text()).toContain("Waiting for the ports");
    expect(button("Continue")?.disabled).toBe(true);
    answers.ports = { ok: true, ports: { "443": "ready", "80": "ready" } };
    await wait(15_000);
    expect(text()).toContain("Both work");
  });

  it("looks at the last address that was typed, and leaves the look behind with the screen", async () => {
    await router();
    answers.router = found({}, {});
    await type("Address", "app.gracechurch.exampl");
    await wait(300);
    await type("Address", ADDRESS);
    await wait(1000);
    expect(asked).toEqual([{ address: ADDRESS, ask: "router" }]);
    await type("Address", "church");
    await act(async () =>
      field("Address")?.dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
    );
    expect(text()).toContain("A web address, such as app.yourchurch.org.");
    expect(text()).not.toContain("Add at");
    await type("Address", ADDRESS);
    await wait(1000);
    const looked = asked.length;
    await show({ stage: "working" });
    await wait(60_000);
    expect(asked).toHaveLength(looked);
  });

  it("says when the ports are used by something else, and when a server has no router", async () => {
    await router();
    answers.router = found({ state: "ready" }, { state: "ready" }, { server: "203.0.113.7" });
    answers.ports = { ok: false, problem: "address" };
    await type("Address", ADDRESS);
    await wait(1000);
    expect(text()).toContain("Something else on this server uses the ports for websites.");
    expect(text()).toContain("Open on your firewall");
    expect(button("Continue")?.disabled).toBe(true);
    await show({ job: "install", problem: "router", reach: "router", stage: "stopped" });
    expect(text()).toContain("The web address doesn't lead here yet");
  });

  it("reads an address as people paste it", () => {
    expect(readAddress(" https://App.Example.org/ ")).toBe("app.example.org");
    expect(readAddress("app.example.org.")).toBe("app.example.org");
  });
});
