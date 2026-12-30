import { type ReactElement, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DevicesSettingsPage } from "../src/browser/DevicesSettingsPage.js";
import { createMemoryHostHistory, type HostHistory } from "../src/browser/host-history.js";
import { parseDashboardPath } from "../src/dashboard-routes.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Settings → Devices (ADR 0138 §1 to §3): the devices under their rooms, the rooms themselves, adding
 * a screen, and a device's own page.
 */

const apiBaseUrl = "https://ekklesia.example.test";
const NOW = new Date("2026-10-15T12:00:00.000Z");

/** A screen that asked from Signage's own display page. */
const MODULE_CODE = "123456";
/** A screen that asked from the platform's `/display/setup`, with no module. */
const PLATFORM_CODE = "654321";
/** A screen whose code runs out between being found and being added. */
const EXPIRING_CODE = "111111";

const id = (kind: "a" | "b", index: number): string =>
  `${kind.repeat(8)}-0000-4000-8000-${String(index).padStart(12, "0")}`;
const FOYER_TV = id("a", 1);
const STAGE = id("a", 2);
const WELCOME = id("a", 3);
const SANCTUARY = id("b", 1);
const FOYER = id("b", 2);
const YOUTH = id("b", 3);

const SIGNAGE = { moduleId: "signage", name: "Signage", permissionId: "signage.display" };
const BULLETIN = { moduleId: "bulletin", name: "Bulletin", permissionId: "bulletin.display" };

interface Room {
  id: string;
  name: string;
}

interface Device {
  id: string;
  name: string;
  kind: "screen";
  createdAt: string;
  lastSeenAt?: string;
  needsNewName: boolean;
  permissions: string[];
  revoked: boolean;
  roomId: string | null;
}

function device(change: Partial<Device> & Pick<Device, "id" | "name">): Device {
  return {
    createdAt: "2026-10-01T09:00:00.000Z",
    kind: "screen",
    lastSeenAt: "2026-10-15T11:50:00.000Z",
    needsNewName: false,
    permissions: [],
    revoked: false,
    roomId: null,
    ...change,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  beginSteps();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await endSteps(() => root.unmount());
  container.remove();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });
}

interface ServerOptions {
  readonly devices?: Device[];
  readonly rooms?: Room[];
  readonly denied?: boolean;
  /** What `GET /api/v1/devices/display-modules` answers. */
  readonly modules?: (typeof SIGNAGE)[] | "fails";
}

/**
 * A fake API that behaves like the real one where it matters: names are unique among devices that are
 * not removed, a removed room's devices are in none, and an approved screen does not exist until it
 * collects its credential, which here happens a couple of list requests later.
 */
function server(options: ServerOptions = {}) {
  const state = {
    devices: options.devices ?? [device({ id: FOYER_TV, name: "Foyer TV" })],
    /** Requests, by `METHOD path`, that fail while listed here. */
    failing: new Set<string>(),
    /** Requests the server carries out while listed here, whose answer never arrives. */
    unanswered: new Set<string>(),
    rooms: options.rooms ?? [],
  };
  const modules = options.modules === "fails" ? [] : (options.modules ?? [SIGNAGE]);
  let pending: { device: Device; listsUntilClaimed: number } | undefined;
  const requests: { path: string; method: string; body: unknown }[] = [];
  const conflict = (code: string) => json({ code }, 409);
  const missing = () => json({ code: "NOT_FOUND" }, 404);
  const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
  const nameTaken = (name: string, except?: string) =>
    state.devices.some((other) => !other.revoked && other.id !== except && same(other.name, name));
  const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    requests.push({ body, method, path });
    if (state.failing.has(`${method} ${path}`)) {
      return json({ code: "DEVICE_LOOKUP_UNAVAILABLE" }, 503);
    }
    if (path === "/api/v1/devices/display-modules") {
      return options.modules === "fails"
        ? json({ code: "DEVICE_LOOKUP_UNAVAILABLE" }, 503)
        : json({ modules });
    }
    if (path === "/api/v1/devices") {
      if (options.denied) {
        return json({ code: "AUTHORIZATION_DENIED" }, 403);
      }
      if (pending !== undefined) {
        pending.listsUntilClaimed -= 1;
        if (pending.listsUntilClaimed <= 0) {
          state.devices.push(pending.device);
          pending = undefined;
        }
      }
      return json({ devices: state.devices, rooms: state.rooms });
    }
    const [, target, what] = /^\/api\/v1\/devices\/([^/]+)\/([a-z]+)$/u.exec(path) ?? [];
    if (target !== undefined) {
      const found = state.devices.find((other) => other.id === target && !other.revoked);
      if (found === undefined) {
        return what === "revoke" ? new Response(null, { status: 204 }) : missing();
      }
      if (what === "revoke") {
        found.revoked = true;
        found.permissions = [];
        return new Response(null, { status: 204 });
      }
      if (what === "display") {
        const module = modules.find((candidate) => candidate.moduleId === body.moduleId);
        found.permissions = module ? [module.permissionId] : [];
        return json({ moduleId: body.moduleId });
      }
      if (what === "name") {
        if (nameTaken(body.name, found.id)) {
          return conflict("DEVICE_NAME_TAKEN");
        }
        found.name = body.name;
        found.needsNewName = false;
        return json({ name: body.name });
      }
      if (what === "room") {
        if (body.roomId !== null && !state.rooms.some((room) => room.id === body.roomId)) {
          return conflict("ROOM_NOT_FOUND");
        }
        found.roomId = body.roomId;
        return json({ roomId: body.roomId });
      }
    }
    if (path === "/api/v1/rooms") {
      if (state.rooms.some((room) => same(room.name, body.name))) {
        return conflict("ROOM_NAME_TAKEN");
      }
      const room = { id: id("b", 10 + state.rooms.length), name: body.name };
      state.rooms = [...state.rooms, room];
      return json({ room }, 201);
    }
    if (path === "/api/v1/rooms/order") {
      const order = body.roomIds as string[];
      if (order.length !== state.rooms.length) {
        return conflict("ROOM_ORDER_STALE");
      }
      state.rooms = order.map((roomId) => {
        const room = state.rooms.find((candidate) => candidate.id === roomId);
        if (room === undefined) {
          throw new Error("unknown room");
        }
        return room;
      });
      return new Response(null, { status: 204 });
    }
    const [, roomId, change] = /^\/api\/v1\/rooms\/([^/]+)\/([a-z]+)$/u.exec(path) ?? [];
    if (roomId !== undefined) {
      const room = state.rooms.find((candidate) => candidate.id === roomId);
      if (room === undefined) {
        return missing();
      }
      if (change === "name") {
        room.name = body.name;
        return json({ name: body.name });
      }
      state.rooms = state.rooms.filter((candidate) => candidate !== room);
      for (const other of state.devices) {
        other.roomId = other.roomId === roomId ? null : other.roomId;
      }
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/device-pairing/lookups") {
      if (![MODULE_CODE, PLATFORM_CODE, EXPIRING_CODE].includes(body.code)) {
        return json({ code: "DEVICE_PAIRING_NOT_FOUND" }, 404);
      }
      const module = body.code === MODULE_CODE;
      return json({
        expiresAt: "2026-10-15T12:10:00.000Z",
        moduleId: module ? "signage" : null,
        permissionId: module ? "signage.display" : null,
        requestedAt: "2026-10-15T11:59:00.000Z",
      });
    }
    if (path === "/api/v1/device-pairing/approvals") {
      if (body.code === EXPIRING_CODE) {
        return json({ code: "DEVICE_PAIRING_NOT_FOUND" }, 404);
      }
      if (nameTaken(body.deviceName)) {
        return conflict("DEVICE_NAME_TAKEN");
      }
      if (
        body.roomId !== undefined &&
        !state.rooms.some((candidate) => candidate.id === body.roomId)
      ) {
        return conflict("ROOM_NOT_FOUND");
      }
      const shows = body.code === MODULE_CODE ? "signage" : body.moduleId;
      const module = modules.find((candidate) => candidate.moduleId === shows);
      const added = device({
        createdAt: "2026-10-15T12:00:00.000Z",
        id: id("a", 10 + state.devices.length),
        name: body.deviceName,
        permissions: module ? [module.permissionId] : [],
        roomId: body.roomId ?? null,
      });
      delete added.lastSeenAt;
      pending = { device: added, listsUntilClaimed: 2 };
      return json({ moduleId: shows ?? null, permissionId: module?.permissionId ?? null });
    }
    return missing();
  };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await answer(input, init);
    if (state.unanswered.has(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`)) {
      throw new TypeError("Failed to fetch");
    }
    return response;
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests, state };
}

type Platform = ReturnType<typeof server>;

function changes(platform: Platform): readonly [string, unknown][] {
  return platform.requests
    .filter((request) => request.method !== "GET")
    .map((request) => [`${request.method} ${request.path}`, request.body]);
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function required(testId: string): HTMLElement {
  const element = query(testId);
  if (!element) {
    throw new Error(`missing ${testId}`);
  }
  return element;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Waits, in real time, for something the page does on its own (a revalidation). */
async function eventually(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("timed out");
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function click(target: string | HTMLElement): Promise<void> {
  await act(async () => {
    (typeof target === "string" ? required(target) : target).click();
    await settle();
  });
}

async function type(testId: string, value: string): Promise<void> {
  const input = required(testId) as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(testId: string): Promise<void> {
  const { form } = required(testId) as HTMLButtonElement | HTMLInputElement;
  await act(async () => {
    form?.requestSubmit();
    await settle();
  });
}

async function key(testId: string, name: string): Promise<void> {
  await act(async () => {
    required(testId).dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name }),
    );
    await settle();
  });
}

/** Opens a SelectMenu and chooses an option by its label, as a pointer would. */
async function choose(testId: string, label: string): Promise<void> {
  await click(testId);
  const listId = required(testId).getAttribute("aria-controls") ?? "";
  const option = [...(container.querySelector(`#${CSS.escape(listId)}`)?.children ?? [])].find(
    (candidate) => candidate.textContent === label,
  ) as HTMLElement | undefined;
  if (!option) {
    throw new Error(`no option ${label}`);
  }
  await click(option);
}

/** The confirming button of a product confirmation: its form's submit. */
function confirmButton(testId: string): HTMLButtonElement {
  const button = required(testId).querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!button) {
    throw new Error(`no confirmation in ${testId}`);
  }
  return button;
}

/** The page as the shell opens it: the address says whether it is the list or a device. */
function Page(props: { readonly history: HostHistory; readonly platform: Platform }): ReactElement {
  const path = useSyncExternalStore(props.history.subscribe, props.history.pathname);
  const route = parseDashboardPath(path);
  return (
    <DevicesSettingsPage
      back={{ href: "/settings", label: "Back to Settings", onBack: () => undefined }}
      config={{ apiBaseUrl, fetch: props.platform.fetch }}
      deviceId={route.kind === "device" ? route.deviceId : undefined}
      history={props.history}
      moduleName={(moduleId) => (moduleId === "signage" ? "Signage" : undefined)}
      now={() => NOW}
      pollMs={5}
      refreshMs={0}
    />
  );
}

async function renderPage(options: ServerOptions = {}, path = "/settings/devices") {
  const platform = server(options);
  const history = createMemoryHostHistory(path);
  await act(async () => {
    root.render(<Page history={history} platform={platform} />);
    await settle();
  });
  return { ...platform, history };
}

const ROOMS = (): Room[] => [
  { id: SANCTUARY, name: "Sanctuary" },
  { id: FOYER, name: "Foyer" },
  { id: YOUTH, name: "Youth room" },
];

/** What a person reads down the page: each heading, and each device's name beneath it. */
function groups(): readonly [string | null, readonly (string | null)[]][] {
  return [...container.querySelectorAll('[data-testid="device-list"] > section')].map((section) => [
    section.querySelector("h2")?.textContent ?? null,
    [...section.querySelectorAll(".ek-shell-row__name")].map((name) => name.textContent),
  ]);
}

describe("Settings → Devices", () => {
  it("lists each device under its room, in the rooms' order, with those in none last", async () => {
    await renderPage({
      devices: [
        device({ id: FOYER_TV, name: "Foyer TV 10", roomId: FOYER }),
        device({ id: STAGE, name: "Stage screen", roomId: SANCTUARY }),
        device({ id: WELCOME, name: "Spare" }),
        device({ id: id("a", 4), name: "Foyer TV 2", roomId: FOYER }),
      ],
      rooms: ROOMS(),
    });
    expect(groups()).toEqual([
      ["Sanctuary", ["Stage screen"]],
      // As a person counts, and a room with nothing in it is not on the page.
      ["Foyer", ["Foyer TV 2", "Foyer TV 10"]],
      ["No room", ["Spare"]],
    ]);
    expect(container.querySelector("h1")?.textContent).toBe("Devices");
  });

  it("needs no heading where there are no rooms", async () => {
    await renderPage();
    expect(groups()).toEqual([[null, ["Foyer TV"]]]);
  });

  it("says whether a device is online, what it shows, and opens its page from the whole row", async () => {
    const before = document.activeElement;
    const { history } = await renderPage({
      devices: [
        device({ id: FOYER_TV, name: "Foyer TV", permissions: ["signage.display"] }),
        device({ id: STAGE, lastSeenAt: "2026-10-15T09:30:00.000Z", name: "Stage screen" }),
        (() => {
          const never = device({ id: WELCOME, name: "Welcome desk" });
          delete never.lastSeenAt;
          return never;
        })(),
      ],
    });
    expect(required(`device-${FOYER_TV}`).textContent).toContain("Online");
    expect(required(`device-${FOYER_TV}-details`).textContent).toBe("Signage");
    expect(required(`device-${STAGE}`).textContent).toContain("Offline");
    expect(required(`device-${STAGE}-details`).textContent).toBe(
      "Nothing to show yet · Last seen 2 hours ago",
    );
    expect(required(`device-${WELCOME}`).textContent).toContain("Not connected yet");
    // Nothing is asked for, and nothing takes the focus, until someone acts.
    expect(container.querySelector("input")).toBeNull();
    expect(document.activeElement).toBe(before);

    const row = required(`open-device-${FOYER_TV}`);
    expect(row.getAttribute("href")).toBe(`/settings/devices/${FOYER_TV}`);
    // The name alone is the link, so it is announced by it; its row opens it too (shell-styles.ts).
    expect(row.textContent).toBe("Foyer TV");
    await click(row);
    expect(history.pathname()).toBe(`/settings/devices/${FOYER_TV}`);
    expect(container.querySelector("h1")?.textContent).toBe("Foyer TV");
  });

  it("shows only devices that are still paired: removed ones are history", async () => {
    await renderPage({
      devices: [
        device({ id: FOYER_TV, name: "Hall" }),
        device({ id: STAGE, name: "Old test screen", revoked: true }),
      ],
    });
    expect(query(`device-${FOYER_TV}`)).not.toBeNull();
    expect(query(`device-${STAGE}`)).toBeNull();
    // Removed devices are never described as "revoked" in the normal interface.
    expect(container.textContent).not.toMatch(/revok/iu);
  });

  it("says when nothing is paired yet, and when the list is not this person's to see", async () => {
    await renderPage({ devices: [] });
    expect(required("device-list-empty").textContent).toContain("No devices yet");

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderPage({ denied: true });
    expect(container.textContent).toContain("Devices aren't available to you");
    expect(query("add-device")).toBeNull();
    expect(query("open-rooms")).toBeNull();
  });

  it("offers to try again when the devices can't be read", async () => {
    const platform = server();
    platform.state.failing.add("GET /api/v1/devices");
    const history = createMemoryHostHistory("/settings/devices");
    await act(async () => {
      root.render(<Page history={history} platform={platform} />);
      await settle();
    });
    expect(container.textContent).toContain("The devices couldn't be loaded");
    platform.state.failing.clear();
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    );
    await click(retry as HTMLElement);
    expect(query(`device-${FOYER_TV}`)).not.toBeNull();
  });

  it("asks for a new name where another device had it first", async () => {
    const { requests, state } = await renderPage({
      devices: [
        device({ id: FOYER_TV, name: "Foyer TV" }),
        device({ id: STAGE, name: "Foyer TV", needsNewName: true }),
        device({ id: WELCOME, name: "foyer tv 2" }),
      ],
    });
    expect(query(`device-${FOYER_TV}-name-shared`)).toBeNull();
    expect(required(`device-${STAGE}-name-shared`).textContent).toBe(
      "Another device has this name",
    );

    await click(`open-device-${STAGE}`);
    const field = () => required("device-name").closest("form")?.textContent;
    // With one that is free, compared as people read names.
    expect(field()).toContain("Another device has this name. Try “Foyer TV 3”.");
    await type("device-name", "Coffee bar");
    await submit("device-name");
    expect(field()).not.toContain("Another device has this name");
    expect(required("device-name-saved").textContent).toContain("Saved");
    // The name it shared is another device's, so it can't be put back.
    expect(query("device-name-undo")).toBeNull();
    expect(state.devices[1]?.name).toBe("Coffee bar");
    expect(requests.filter((request) => request.method === "PUT")).toHaveLength(1);
  });
});

describe("adding a screen (ADR 0065)", () => {
  it("shows it in its room without a page refresh, once it connects", async () => {
    const platform = await renderPage({ rooms: ROOMS() });

    await click("add-device");
    expect(document.activeElement).toBe(required("device-pairing-code-input"));
    // The setup address and every step are there, the steps folded away.
    expect(required("display-setup-url").textContent).toBe(`${apiBaseUrl}/display/setup`);
    expect((required("display-setup-steps") as HTMLDetailsElement).open).toBe(false);

    await type("device-pairing-code-input", "999999");
    await submit("device-pairing-lookup");
    expect(required("device-pairing-error").textContent).toContain("isn't waiting");
    expect(document.activeElement).toBe(required("device-pairing-code-input"));

    await type("device-pairing-code-input", MODULE_CODE);
    await submit("device-pairing-lookup");
    // It asked from Signage's own page, so what it shows is settled.
    expect(required("device-pairing-found").textContent).toContain("Signage");
    expect(query("device-pairing-shows")).toBeNull();
    expect(document.activeElement).toBe(required("device-pairing-name"));
    await type("device-pairing-name", "  Sanctuary   left ");
    await choose("device-pairing-room", "Sanctuary");
    await submit("device-pairing-approve");

    // The dialog closes and the row is there at once; the screen has not connected yet.
    expect(query("add-device-dialog")).toBeNull();
    expect(changes(platform).at(-1)).toEqual([
      "POST /api/v1/device-pairing/approvals",
      { code: MODULE_CODE, deviceName: "Sanctuary left", roomId: SANCTUARY },
    ]);
    expect(required(`devices-in-${SANCTUARY}`).textContent).toContain(
      "Sanctuary leftWaiting for the screen to connect…",
    );

    // The page checks again on its own until the device exists — no reload, and never twice.
    await eventually(() => query("device-awaiting") === null);
    expect(groups()[0]).toEqual(["Sanctuary", ["Sanctuary left"]]);
    expect(required("devices-announcement").textContent).toBe("Sanctuary left was added.");
    expect(document.activeElement).toBe(required("add-device"));
  });

  it("closes on Cancel without adding anything", async () => {
    const platform = await renderPage();
    await click("add-device");
    await click("add-device-cancel");
    expect(query("add-device-dialog")).toBeNull();
    expect(changes(platform)).toEqual([]);
    expect(document.activeElement).toBe(required("add-device"));
  });

  it("copies the setup address, and says so when the browser cannot", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await renderPage();
    await click("add-device");
    await click("display-setup-copy");
    expect(writeText).toHaveBeenCalledWith(`${apiBaseUrl}/display/setup`);
    expect(required("add-device-dialog").textContent).toContain("Link copied.");

    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: undefined });
    await click("display-setup-copy");
    expect(required("add-device-dialog").textContent).toContain("couldn't copy it");
  });

  it("adds a screen with no display module installed, and no rooms", async () => {
    const platform = await renderPage({ modules: [] });
    await click("add-device");
    await type("device-pairing-code-input", PLATFORM_CODE);
    await submit("device-pairing-lookup");
    expect(query("device-pairing-shows")).toBeNull();
    expect(query("device-pairing-room")).toBeNull();
    expect(required("device-pairing-no-modules").textContent).toContain(
      "Nothing can show on screens yet",
    );
    await type("device-pairing-name", "Foyer TV 2");
    await submit("device-pairing-approve");
    expect(changes(platform).at(-1)?.[1]).toEqual({
      code: PLATFORM_CODE,
      deviceName: "Foyer TV 2",
    });
    await eventually(() => groups()[0]?.[1].includes("Foyer TV 2") === true);
  });

  it("chooses what a new screen shows with the themed select, not a native one", async () => {
    const platform = await renderPage();
    await click("add-device");
    await type("device-pairing-code-input", PLATFORM_CODE);
    await submit("device-pairing-lookup");
    expect(required("add-device-dialog").querySelector("select")).toBeNull();
    const shows = required("device-pairing-shows");
    expect(shows.getAttribute("role")).toBe("combobox");
    expect(shows.textContent).toBe("Nothing yet");
    await choose("device-pairing-shows", "Signage");
    await type("device-pairing-name", "Lobby screen");
    await submit("device-pairing-approve");
    expect(changes(platform).at(-1)?.[1]).toEqual({
      code: PLATFORM_CODE,
      deviceName: "Lobby screen",
      moduleId: "signage",
    });
  });

  it("still adds a screen when the display modules cannot be read", async () => {
    const platform = await renderPage({ modules: "fails" });
    await click("add-device");
    await type("device-pairing-code-input", PLATFORM_CODE);
    await submit("device-pairing-lookup");
    expect(query("device-pairing-shows")).toBeNull();
    await type("device-pairing-name", "Hall");
    await submit("device-pairing-approve");
    expect(changes(platform).at(-1)?.[1]).toEqual({ code: PLATFORM_CODE, deviceName: "Hall" });
    // Without the module list a row doesn't guess what the screen shows, nor its page offer to
    // change it.
    expect(query(`device-${FOYER_TV}-details`)).toBeNull();
    await click(`open-device-${FOYER_TV}`);
    expect(query("device-shows")).toBeNull();
  });

  it("keeps what was typed when the name is taken, and suggests one that is free", async () => {
    const platform = await renderPage({ rooms: ROOMS() });
    await click("add-device");
    await type("device-pairing-code-input", PLATFORM_CODE);
    await submit("device-pairing-lookup");
    await type("device-pairing-name", "FOYER tv");
    await choose("device-pairing-room", "Foyer");
    await submit("device-pairing-approve");

    const dialog = required("add-device-dialog");
    expect(dialog.textContent).toContain("Another device has this name. Try “FOYER tv 2”.");
    expect((required("device-pairing-name") as HTMLInputElement).value).toBe("FOYER tv");
    expect(required("device-pairing-room").textContent).toBe("Foyer");
    expect(document.activeElement).toBe(required("device-pairing-name"));
    await type("device-pairing-name", "Foyer TV 2");
    expect(dialog.textContent).not.toContain("Another device has this name");
    await submit("device-pairing-approve");
    expect(query("add-device-dialog")).toBeNull();
    expect(changes(platform).at(-1)?.[1]).toMatchObject({ roomId: FOYER });
  });

  it("asks for the new code when the first one ran out, keeping the name", async () => {
    await renderPage();
    await click("add-device");
    await type("device-pairing-code-input", EXPIRING_CODE);
    await submit("device-pairing-lookup");
    await type("device-pairing-name", "Lobby screen");
    await submit("device-pairing-approve");
    expect(required("device-pairing-error").textContent).toContain("ran out");
    expect(document.activeElement).toBe(required("device-pairing-code-input"));
    await type("device-pairing-code-input", PLATFORM_CODE);
    await submit("device-pairing-lookup");
    expect((required("device-pairing-name") as HTMLInputElement).value).toBe("Lobby screen");
  });

  it("asks for another room when the chosen one was removed meanwhile", async () => {
    const platform = await renderPage({ rooms: ROOMS() });
    await click("add-device");
    await type("device-pairing-code-input", PLATFORM_CODE);
    await submit("device-pairing-lookup");
    await type("device-pairing-name", "Lobby screen");
    await choose("device-pairing-room", "Youth room");
    platform.state.rooms = platform.state.rooms.filter((room) => room.id !== YOUTH);
    await submit("device-pairing-approve");
    expect(required("device-pairing-error").textContent).toContain("That room was removed");
    expect(required("device-pairing-room").textContent).toBe("No room");
    await submit("device-pairing-approve");
    expect(query("add-device-dialog")).toBeNull();
  });
});

describe("a device's own page (ADR 0138 §1)", () => {
  const PATH = `/settings/devices/${FOYER_TV}`;

  it("saves a new name once it is complete, and puts it back with Undo", async () => {
    const platform = await renderPage({}, PATH);
    expect(required("device-facts").textContent).toBe(
      `Last seenWithin the last hourAdded${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date("2026-10-01T09:00:00.000Z"))}`,
    );
    await type("device-name", " Lobby  TV ");
    expect(changes(platform)).toEqual([]);
    await submit("device-name");
    expect(changes(platform)).toEqual([
      [`PUT /api/v1/devices/${FOYER_TV}/name`, { name: "Lobby TV" }],
    ]);
    expect(container.querySelector("h1")?.textContent).toBe("Lobby TV");
    expect(required("device-name-saved").textContent).toContain("Saved");
    await click("device-name-undo");
    expect(platform.state.devices[0]?.name).toBe("Foyer TV");
    expect(container.querySelector("h1")?.textContent).toBe("Foyer TV");
  });

  it("saves the name on leaving the field, never an empty one, and lets Escape put it back", async () => {
    const platform = await renderPage({}, PATH);
    const input = required("device-name") as HTMLInputElement;
    const leave = () =>
      act(async () => {
        input.focus();
        input.blur();
        await settle();
      });
    await type("device-name", "   ");
    expect(input.closest("form")?.textContent).toContain("Give it a name.");
    await leave();
    expect(input.value).toBe("Foyer TV");
    await type("device-name", "Something else");
    await key("device-name", "Escape");
    expect(input.value).toBe("Foyer TV");
    await leave();
    expect(changes(platform)).toEqual([]);
    await type("device-name", "Lobby TV");
    await leave();
    expect(platform.state.devices[0]?.name).toBe("Lobby TV");
  });

  it("explains a name another device has, and keeps it to be changed", async () => {
    const platform = await renderPage(
      {
        devices: [
          device({ id: FOYER_TV, name: "Foyer TV" }),
          device({ id: STAGE, name: "Hall 3" }),
        ],
      },
      PATH,
    );
    await type("device-name", "hall 3");
    await submit("device-name");
    expect(required("device-name").closest("form")?.textContent).toContain(
      "Another device has this name. Try “hall 4”.",
    );
    expect((required("device-name") as HTMLInputElement).value).toBe("hall 3");
    expect(query("device-name-saved")).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("Foyer TV");
    await key("device-name", "Escape");
    expect((required("device-name") as HTMLInputElement).value).toBe("Foyer TV");
    expect(platform.state.devices[0]?.name).toBe("Foyer TV");
  });

  it("moves it to a room and out again", async () => {
    const platform = await renderPage({ rooms: ROOMS() }, PATH);
    expect(required("device-room").textContent).toBe("No room");
    await choose("device-room", "Foyer");
    expect(required("device-room-saved").textContent).toContain("Saved");
    await choose("device-room", "No room");
    expect(changes(platform)).toEqual([
      [`PUT /api/v1/devices/${FOYER_TV}/room`, { roomId: FOYER }],
      [`PUT /api/v1/devices/${FOYER_TV}/room`, { roomId: null }],
    ]);
    await click("device-room-undo");
    expect(platform.state.devices[0]?.roomId).toBe(FOYER);
  });

  it("says when the chosen room was removed, and offers the rooms there are", async () => {
    const platform = await renderPage({ rooms: ROOMS() }, PATH);
    platform.state.rooms = platform.state.rooms.filter((room) => room.id !== YOUTH);
    await choose("device-room", "Youth room");
    expect(required("settings-device").textContent).toContain("That room was removed.");
    expect(required("device-room").textContent).toBe("No room");
    await click("device-room");
    expect(container.querySelector('[role="listbox"]')?.textContent).toBe("SanctuaryFoyerNo room");
  });

  it("changes what a screen shows, as the same device", async () => {
    const platform = await renderPage({ modules: [SIGNAGE, BULLETIN] }, PATH);
    expect(container.querySelector("select")).toBeNull();
    expect(required("device-shows").textContent).toBe("Nothing yet");
    await choose("device-shows", "Signage");
    await choose("device-shows", "Bulletin");
    await choose("device-shows", "Nothing yet");
    expect(changes(platform)).toEqual([
      [`PUT /api/v1/devices/${FOYER_TV}/display`, { moduleId: "signage" }],
      [`PUT /api/v1/devices/${FOYER_TV}/display`, { moduleId: "bulletin" }],
      [`PUT /api/v1/devices/${FOYER_TV}/display`, { moduleId: null }],
    ]);
    expect(platform.state.devices.map((each) => each.id)).toEqual([FOYER_TV]);
  });

  it("keeps a choice that couldn't be saved, with Retry", async () => {
    const platform = await renderPage({ rooms: ROOMS() }, PATH);
    platform.state.failing.add(`PUT /api/v1/devices/${FOYER_TV}/room`);
    await choose("device-room", "Foyer");
    expect(required("device-room-failed").textContent).toContain("Try again");
    expect(required("device-room").textContent).toBe("Foyer");
    platform.state.failing.clear();
    await click("device-room-retry");
    expect(required("device-room-saved").textContent).toContain("Saved");
    expect(platform.state.devices[0]?.roomId).toBe(FOYER);
  });

  describe("when a change is made but its answer never arrives", () => {
    const ROOM = `PUT /api/v1/devices/${FOYER_TV}/room`;
    const LIST = "GET /api/v1/devices";
    const inSanctuary = (): ServerOptions => ({
      devices: [device({ id: FOYER_TV, name: "Foyer TV", roomId: SANCTUARY })],
      rooms: ROOMS(),
    });
    const rooms = (platform: Platform) =>
      changes(platform).map(([, body]) => (body as { roomId: string | null }).roomId);

    it("reads what the server has, and says Saved, with Undo to what was there before", async () => {
      const platform = await renderPage(inSanctuary(), PATH);
      platform.state.unanswered.add(ROOM);
      await choose("device-room", "Foyer");
      expect(rooms(platform)).toEqual([FOYER]);
      expect(query("device-room-failed")).toBeNull();
      expect(required("device-room-saved").textContent).toContain("Saved");
      expect(required("device-room").textContent).toBe("Foyer");
      platform.state.unanswered.clear();
      await click("device-room-undo");
      expect(platform.state.devices[0]?.roomId).toBe(SANCTUARY);
      expect(required("device-room").textContent).toBe("Sanctuary");
    });

    it("sends the old choice again, chosen after it failed", async () => {
      const platform = await renderPage(inSanctuary(), PATH);
      platform.state.unanswered.add(ROOM).add(LIST);
      await choose("device-room", "Foyer");
      expect(required("device-room-failed").textContent).toContain("Try again");
      expect(platform.state.devices[0]?.roomId).toBe(FOYER);
      platform.state.unanswered.clear();
      await choose("device-room", "Sanctuary");
      expect(rooms(platform)).toEqual([FOYER, SANCTUARY]);
      expect(platform.state.devices[0]?.roomId).toBe(SANCTUARY);
      expect(required("device-room").textContent).toBe("Sanctuary");
      expect(query("device-room-failed")).toBeNull();
      // Known again: the same choice is not sent twice.
      await choose("device-room", "Sanctuary");
      expect(rooms(platform)).toHaveLength(2);
    });

    it("sends the old choice again, chosen while the lost change was on its way", async () => {
      const platform = server(inSanctuary());
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let first = true;
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const response = await platform.fetch(input, init);
        if (init?.method === "PUT" && first) {
          first = false;
          await held;
          throw new TypeError("Failed to fetch");
        }
        return response;
      };
      await act(async () => {
        root.render(
          <Page history={createMemoryHostHistory(PATH)} platform={{ ...platform, fetch }} />,
        );
        await settle();
      });
      await choose("device-room", "Foyer");
      await choose("device-room", "Sanctuary");
      expect(rooms(platform)).toEqual([FOYER]);
      expect(platform.state.devices[0]?.roomId).toBe(FOYER);
      await act(async () => {
        release();
        await settle();
      });
      expect(rooms(platform)).toEqual([FOYER, SANCTUARY]);
      expect(platform.state.devices[0]?.roomId).toBe(SANCTUARY);
      expect(required("device-room").textContent).toBe("Sanctuary");
    });

    it("sends the choice again on Retry, and Undo still leads to what was there before", async () => {
      const platform = await renderPage(inSanctuary(), PATH);
      platform.state.unanswered.add(ROOM).add(LIST);
      await choose("device-room", "Foyer");
      platform.state.unanswered.clear();
      await click("device-room-retry");
      expect(rooms(platform)).toEqual([FOYER, FOYER]);
      expect(required("device-room-saved").textContent).toContain("Saved");
      // Undone, and that answer lost as well.
      platform.state.unanswered.add(ROOM).add(LIST);
      await click("device-room-undo");
      expect(platform.state.devices[0]?.roomId).toBe(SANCTUARY);
      expect(required("device-room-failed").textContent).toContain("Try again");
      platform.state.unanswered.clear();
      await choose("device-room", "Foyer");
      expect(platform.state.devices[0]?.roomId).toBe(FOYER);
    });

    it("does the same for the name and for what a screen shows", async () => {
      const platform = await renderPage({ modules: [SIGNAGE, BULLETIN] }, PATH);
      const NAME = `PUT /api/v1/devices/${FOYER_TV}/name`;
      const SHOWS = `PUT /api/v1/devices/${FOYER_TV}/display`;
      platform.state.unanswered.add(NAME).add(SHOWS);
      await type("device-name", "Lobby TV");
      await submit("device-name");
      expect(required("device-name-saved").textContent).toContain("Saved");
      expect(container.querySelector("h1")?.textContent).toBe("Lobby TV");
      await choose("device-shows", "Signage");
      expect(required("device-shows-saved").textContent).toContain("Saved");

      platform.state.unanswered.add(LIST);
      await type("device-name", "Hall TV");
      await submit("device-name");
      await choose("device-shows", "Bulletin");
      platform.state.unanswered.clear();
      await type("device-name", "Lobby TV");
      await submit("device-name");
      await choose("device-shows", "Signage");
      expect(platform.state.devices[0]).toMatchObject({
        name: "Lobby TV",
        permissions: ["signage.display"],
      });
    });
  });

  it("keeps what is being typed when the list can't be read for a moment", async () => {
    const platform = server();
    const history = createMemoryHostHistory(PATH);
    await act(async () => {
      root.render(
        <DevicesSettingsPage
          back={{ href: "/settings", label: "Back to Settings", onBack: () => undefined }}
          config={{ apiBaseUrl, fetch: platform.fetch }}
          deviceId={FOYER_TV}
          history={history}
          moduleName={() => undefined}
          now={() => NOW}
          refreshMs={10}
        />,
      );
      await settle();
    });
    await type("device-name", "Half a na");
    platform.state.failing.add("GET /api/v1/devices");
    const asked = platform.requests.length;
    await eventually(() => platform.requests.length > asked + 3);
    expect((required("device-name") as HTMLInputElement).value).toBe("Half a na");
  });

  it("returns to the list as it was opened, with where that leads back to", async () => {
    const { history } = await renderPage({}, "/settings/devices?return=%2Fsignage");
    await click(`open-device-${FOYER_TV}`);
    const back = container.querySelector<HTMLAnchorElement>("header a");
    expect(back?.textContent).toContain("Back to Devices");
    await click(back as HTMLElement);
    expect(`${history.pathname()}${history.search()}`).toBe("/settings/devices?return=%2Fsignage");
  });

  it("says a device isn't there when it was removed, or never was", async () => {
    await renderPage(
      { devices: [device({ id: FOYER_TV, name: "Foyer TV", revoked: true })] },
      PATH,
    );
    expect(required("settings-device-missing").textContent).toContain("Device not found");
    expect(container.textContent).not.toContain("Foyer TV");
  });
});

/**
 * Removing a device (revoking its credential) strands that screen until someone pairs it again in
 * person, so the page explains the consequence in its own dialog first — never with a browser-native
 * confirm (DESIGN §8.1). The interface says "remove"; only the platform says "revoke".
 */
describe("removing a device", () => {
  const PATH = `/settings/devices/${FOYER_TV}`;

  it("asks in a product dialog before removing, and does nothing on cancel", async () => {
    const confirm = vi.fn(() => true);
    Object.assign(window, { confirm });
    const platform = await renderPage({}, PATH);
    await click("device-remove");
    const dialog = required("device-remove-dialog");
    expect(dialog.textContent).toContain("Remove Foyer TV?");
    expect(dialog.textContent).toContain("stops showing content");
    expect(dialog.textContent).toContain("pairing code");
    expect(dialog.textContent).toContain("can't be undone");
    expect(dialog.textContent).not.toMatch(/revok/iu);
    const cancel = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    expect(document.activeElement).toBe(cancel);
    await click(cancel as HTMLElement);
    expect(query("device-remove-dialog")).toBeNull();
    expect(changes(platform)).toEqual([]);
    expect(confirm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(required("device-remove"));
  });

  it("goes back to the list, where it no longer is, and says so aloud", async () => {
    const { history, ...platform } = await renderPage({}, PATH);
    await click("device-remove");
    await click(confirmButton("device-remove-dialog"));
    expect(changes(platform)).toEqual([[`POST /api/v1/devices/${FOYER_TV}/revoke`, {}]]);
    expect(platform.state.devices[0]?.revoked).toBe(true);
    expect(history.pathname()).toBe("/settings/devices");
    expect(query(`device-${FOYER_TV}`)).toBeNull();
    expect(required("devices-announcement").textContent).toBe("Foyer TV was removed.");
  });

  it("stays, and says so, when it couldn't be removed", async () => {
    const { history, ...platform } = await renderPage({}, PATH);
    platform.state.failing.add(`POST /api/v1/devices/${FOYER_TV}/revoke`);
    await click("device-remove");
    await click(confirmButton("device-remove-dialog"));
    expect(history.pathname()).toBe(PATH);
    expect(required("device-remove-error").textContent).toContain("couldn't be removed");
  });
});

describe("rooms (ADR 0138 §2)", () => {
  const order = () =>
    [...container.querySelectorAll('[data-testid="room-list"] .ek-shell-row__name')].map(
      (name) => name.textContent,
    );

  it("starts with the first room's name, and is ready for the next one after it", async () => {
    const platform = await renderPage();
    await click("open-rooms");
    expect(document.activeElement).toBe(required("room-name"));
    await type("room-name", " Main  hall ");
    await submit("room-name");
    await type("room-name", "main HALL");
    await submit("room-name");
    expect(required("room-name-error").textContent).toBe("Another room has this name.");
    expect((required("room-name") as HTMLInputElement).value).toBe("main HALL");
    await type("room-name", "Foyer");
    await submit("room-name");
    expect(order()).toEqual(["Main hall", "Foyer"]);
    expect((required("room-name") as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(required("room-name"));
    expect(changes(platform).map(([, body]) => body)).toEqual([
      { name: "Main hall" },
      { name: "main HALL" },
      { name: "Foyer" },
    ]);
    // Escape closes the field, then the dialog.
    await key("room-name", "Escape");
    expect(query("room-name")).toBeNull();
    expect(query("rooms-dialog")).not.toBeNull();
    expect(document.activeElement).toBe(required("room-add"));
    await click("rooms-done");
    expect(query("rooms-dialog")).toBeNull();
    expect(document.activeElement).toBe(required("open-rooms"));
  });

  it("renames a room in place", async () => {
    const platform = await renderPage({
      devices: [device({ id: FOYER_TV, name: "Foyer TV", roomId: FOYER })],
      rooms: ROOMS(),
    });
    await click("open-rooms");
    expect(required(`room-${FOYER}`).textContent).toContain("1 device");
    expect(required(`room-${YOUTH}`).textContent).toContain("0 devices");
    await click(`room-${FOYER}-actions`);
    await click(`room-${FOYER}-rename`);
    expect(document.activeElement).toBe(required("room-name"));
    expect((required("room-name") as HTMLInputElement).value).toBe("Foyer");
    await type("room-name", "Lobby");
    await submit("room-name");
    expect(order()).toEqual(["Sanctuary", "Lobby", "Youth room"]);
    expect(changes(platform)).toEqual([[`PUT /api/v1/rooms/${FOYER}/name`, { name: "Lobby" }]]);
    // The page behind follows.
    expect(groups()).toEqual([["Lobby", ["Foyer TV"]]]);
  });

  it("moves a room from its menu, keeping the focus on it", async () => {
    const platform = await renderPage({ rooms: ROOMS() });
    await click("open-rooms");
    await click(`room-${YOUTH}-actions`);
    expect(required(`room-${YOUTH}-down`).getAttribute("aria-disabled")).toBe("true");
    await click(`room-${YOUTH}-up`);
    expect(order()).toEqual(["Sanctuary", "Youth room", "Foyer"]);
    expect(changes(platform)).toEqual([
      ["PUT /api/v1/rooms/order", { roomIds: [SANCTUARY, YOUTH, FOYER] }],
    ]);
    expect(required("devices-announcement").textContent).toBe("Youth room is now 2 of 3.");
    expect(document.activeElement).toBe(required(`room-${YOUTH}-actions`));
  });

  it("drags a room by its handle, and Escape puts it back without closing the dialog", async () => {
    const platform = await renderPage({ rooms: ROOMS() });
    await click("open-rooms");
    const original = document.elementFromPoint;
    const pointer = async (kind: string, over: string, y: number) => {
      document.elementFromPoint = () => required(over);
      await act(async () => {
        required(`drag-room-${SANCTUARY}`).dispatchEvent(
          new PointerEvent(kind, { bubbles: true, button: 0, clientY: y, pointerId: 1 }),
        );
        await settle();
      });
    };
    try {
      await pointer("pointerdown", `room-${SANCTUARY}`, 1);
      await pointer("pointermove", `room-${YOUTH}`, 1);
      expect(query("room-drop-indicator")).not.toBeNull();
      await key("rooms-dialog", "Escape");
      expect(query("room-drop-indicator")).toBeNull();
      expect(query("rooms-dialog")).not.toBeNull();
      expect(changes(platform)).toEqual([]);

      await pointer("pointerdown", `room-${SANCTUARY}`, 1);
      await pointer("pointermove", `room-${YOUTH}`, 1);
      await pointer("pointerup", `room-${YOUTH}`, 1);
      expect(order()).toEqual(["Foyer", "Youth room", "Sanctuary"]);
      expect(platform.state.rooms.map((room) => room.name)).toEqual([
        "Foyer",
        "Youth room",
        "Sanctuary",
      ]);
    } finally {
      document.elementFromPoint = original;
    }
  });

  it("shows the rooms there are when the order was made from an older list", async () => {
    const platform = await renderPage({ rooms: ROOMS() });
    await click("open-rooms");
    platform.state.rooms = platform.state.rooms.filter((room) => room.id !== SANCTUARY);
    await click(`room-${YOUTH}-actions`);
    await click(`room-${YOUTH}-up`);
    expect(order()).toEqual(["Foyer", "Youth room"]);
    expect(required("rooms-problem").textContent).toContain("changed somewhere else");
  });

  it("goes by the rooms there are when a change's answer never arrives", async () => {
    const platform = await renderPage({ rooms: ROOMS() });
    const { unanswered } = platform.state;
    unanswered
      .add("POST /api/v1/rooms")
      .add("PUT /api/v1/rooms/order")
      .add(`PUT /api/v1/rooms/${FOYER}/name`)
      .add(`POST /api/v1/rooms/${YOUTH}/archive`);
    await click("open-rooms");
    await click("room-add");
    await type("room-name", "Kitchen");
    await submit("room-name");
    expect(query("room-name-error")).toBeNull();
    expect((required("room-name") as HTMLInputElement).value).toBe("");
    await key("room-name", "Escape");
    await click(`room-${FOYER}-actions`);
    await click(`room-${FOYER}-rename`);
    await type("room-name", "Lobby");
    await submit("room-name");
    expect(query("room-name")).toBeNull();
    await click(`room-${FOYER}-actions`);
    await click(`room-${FOYER}-up`);
    expect(required("devices-announcement").textContent).toBe("Lobby is now 1 of 4.");
    await click(`room-${YOUTH}-actions`);
    await click(`room-${YOUTH}-remove`);
    await click(confirmButton("room-remove-dialog"));
    expect(required("devices-announcement").textContent).toBe("Youth room was removed.");
    expect(query("rooms-problem")).toBeNull();
    expect(order()).toEqual(["Lobby", "Sanctuary", "Kitchen"]);
    expect(platform.state.rooms.map((room) => room.name)).toEqual(order());
  });

  it("keeps a room's typed name when it can't be saved", async () => {
    const platform = await renderPage({ rooms: ROOMS() });
    platform.state.failing.add(`PUT /api/v1/rooms/${FOYER}/name`);
    await click("open-rooms");
    await click(`room-${FOYER}-actions`);
    await click(`room-${FOYER}-rename`);
    await type("room-name", "Lobby");
    await submit("room-name");
    expect(required("room-name-error").textContent).toBe("It couldn't be saved. Try again.");
    expect((required("room-name") as HTMLInputElement).value).toBe("Lobby");
  });

  it("says what removing a room does to its devices first, and leaves them in none", async () => {
    const platform = await renderPage({
      devices: [
        device({ id: FOYER_TV, name: "Foyer TV", roomId: FOYER }),
        device({ id: WELCOME, name: "Welcome desk", roomId: FOYER }),
        device({ id: STAGE, name: "Stage screen", roomId: SANCTUARY }),
      ],
      rooms: ROOMS(),
    });
    await click("open-rooms");
    await click(`room-${FOYER}-actions`);
    await click(`room-${FOYER}-remove`);
    const dialog = required("room-remove-dialog");
    expect(dialog.textContent).toContain("Remove Foyer?");
    expect(dialog.textContent).toContain("Its 2 devices stay paired, in no room.");
    expect(changes(platform)).toEqual([]);
    await click(confirmButton("room-remove-dialog"));
    expect(changes(platform)).toEqual([[`POST /api/v1/rooms/${FOYER}/archive`, {}]]);
    expect(query("room-remove-dialog")).toBeNull();
    expect(order()).toEqual(["Sanctuary", "Youth room"]);
    expect(document.activeElement).toBe(required("room-add"));
    expect(groups()).toEqual([
      ["Sanctuary", ["Stage screen"]],
      ["No room", ["Foyer TV", "Welcome desk"]],
    ]);
  });
});
