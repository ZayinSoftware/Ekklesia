import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailSettingsPage } from "../src/browser/EmailSettingsPage.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Settings → Email (ADR 0107, slice S5c): setting mail up, changing it against the revision read, a
 * write-only password, removing it, recovering from a change that couldn't be finished, the server's
 * own settings shown read-only, and a test message whose result is "accepted", never "delivered".
 */

const apiBaseUrl = "https://ekklesia.example.test";
const PASSWORD = "correct horse battery staple";
const CHANGE = "0b7c3a1e-8d2f-4e6a-a1b2-c3d4e5f60718";

let container: HTMLDivElement;
let root: Root;
let revisions = 0;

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
  vi.unstubAllGlobals();
});

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", ...headers },
    status,
  });
}

/** A fresh revision in the server's own form (a random UUID v4). */
function nextRevision(): string {
  revisions += 1;
  return `5f0c6c8e-3c1d-4b7a-9e2f-${revisions.toString(16).padStart(12, "0")}`;
}

interface Stored {
  host: string;
  port: number;
  security: string;
  username?: string;
  password?: string;
  fromAddress: string;
  fromName?: string;
  heloName?: string;
}

interface ServerOptions {
  readonly source?: "dashboard" | "host" | "none";
  readonly stored?: Stored;
  /** A status other than what the stored settings imply. */
  readonly status?: string;
  readonly pending?: { changeId: string | null; state: string };
  /** How many reads a change being finished takes to settle. */
  readonly settlesAfter?: number;
  readonly fault?: string;
  /** What a `PUT` answers instead of saving. */
  readonly saveRefusal?: { status: number; code: string };
  /** What the test message answers. */
  readonly test?: () => Response;
  /** What `GET` answers instead of the view. */
  readonly read?: () => Response;
}

/** A fake API that behaves like the real one where it matters: revisions, and a password no answer
 * ever carries. */
function server(options: ServerOptions = {}) {
  const source = options.source ?? "dashboard";
  let stored: Stored | undefined = options.stored;
  let revision: string | null = stored === undefined ? null : nextRevision();
  let status = options.status;
  let pending = options.pending;
  let reads = 0;
  const requests: { method: string; path: string; body: string | undefined }[] = [];

  const view = () => ({
    editable: source === "dashboard",
    revision: source === "dashboard" ? revision : null,
    settings:
      stored === undefined
        ? null
        : {
            fromAddress: stored.fromAddress,
            host: stored.host,
            passwordSet: stored.password !== undefined,
            port: stored.port,
            security: stored.security,
            ...(stored.username === undefined ? {} : { username: stored.username }),
            ...(stored.fromName === undefined ? {} : { fromName: stored.fromName }),
            ...(stored.heloName === undefined ? {} : { heloName: stored.heloName }),
          },
    source,
    status:
      source === "none"
        ? "unavailable"
        : (status ?? (pending ? "pending" : stored === undefined ? "not-configured" : "ready")),
    ...(options.fault === undefined ? {} : { fault: options.fault }),
    ...(pending === undefined ? {} : { pending }),
  });

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : String(init.body);
    requests.push({ body, method, path });
    if (path === "/api/v1/installation/mail" && method === "GET") {
      if (options.read) return options.read();
      reads += 1;
      if (pending?.state === "in-progress" && reads > (options.settlesAfter ?? 2)) {
        pending = undefined;
      }
      return json(view());
    }
    if (path === "/api/v1/installation/mail" && method === "PUT") {
      if (options.saveRefusal) {
        return json({ code: options.saveRefusal.code }, options.saveRefusal.status);
      }
      const change = JSON.parse(body ?? "{}") as Record<string, unknown>;
      if (change.revision !== revision) return json({ code: "MAIL_REVISION_STALE" }, 409);
      if (String(change.host).includes(" ")) return json({ code: "MAIL_HOST_INVALID" }, 400);
      const password =
        change.password === undefined
          ? stored?.password
          : change.password === null
            ? undefined
            : String(change.password);
      if (change.username !== undefined && password === undefined) {
        return json({ code: "MAIL_PASSWORD_MISSING" }, 400);
      }
      stored = {
        fromAddress: String(change.fromAddress),
        host: String(change.host),
        port: Number(change.port),
        security: String(change.security),
        ...(change.username === undefined ? {} : { username: String(change.username) }),
        ...(password === undefined ? {} : { password }),
        ...(change.fromName === undefined ? {} : { fromName: String(change.fromName) }),
        ...(change.heloName === undefined ? {} : { heloName: String(change.heloName) }),
      };
      revision = nextRevision();
      status = undefined;
      return json(view());
    }
    if (path === "/api/v1/installation/mail" && method === "DELETE") {
      const change = JSON.parse(body ?? "{}") as { revision?: unknown };
      if (change.revision !== revision) return json({ code: "MAIL_REVISION_STALE" }, 409);
      stored = undefined;
      revision = null;
      status = undefined;
      return json(view());
    }
    if (path === "/api/v1/installation/mail/discard" && method === "POST") {
      pending = undefined;
      status = undefined;
      return json(view());
    }
    if (path === "/api/v1/installation/mail/test" && method === "POST") {
      return options.test ? options.test() : json({ attempt: CHANGE, result: "accepted" });
    }
    return json({ code: "NOT_FOUND" }, 404);
  }) as unknown as typeof globalThis.fetch;

  return {
    fetch,
    requests,
    /** Someone else saves, in another tab. */
    changeElsewhere(next: Stored) {
      stored = next;
      revision = nextRevision();
    },
    writes: () => requests.filter((request) => request.method !== "GET"),
  };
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

function input(name: string): HTMLInputElement {
  return required(`mail-field-${name}`) as HTMLInputElement;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function click(target: string | HTMLElement): Promise<void> {
  await act(async () => {
    (typeof target === "string" ? required(target) : target).click();
    await settle();
  });
}

async function type(name: string, value: string): Promise<void> {
  const field = input(name);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(name: string, value: string): Promise<void> {
  const select = required(`mail-field-${name}`) as HTMLSelectElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function save(): Promise<void> {
  await act(async () => {
    (required("mail-save") as HTMLButtonElement).form?.requestSubmit();
    await settle();
  });
}

/** Presses a button inside a confirmation dialog by its name. */
async function confirm(dialog: string, label: string): Promise<void> {
  const button = [...required(dialog).querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  );
  if (!button) {
    throw new Error(`no ${label} in ${dialog}`);
  }
  await click(button);
}

/** Waits, in real time, for something the page does on its own. */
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

async function renderPage(options: ServerOptions = {}) {
  const platform = server(options);
  await act(async () => {
    root.render(
      <EmailSettingsPage
        back={{ href: "/settings", label: "Back to Settings", onBack: () => undefined }}
        config={{ apiBaseUrl, fetch: platform.fetch }}
        pollMs={5}
      />,
    );
    await settle();
  });
  return platform;
}

const SAVED: Stored = {
  fromAddress: "office@example.org",
  host: "smtp.example.org",
  password: PASSWORD,
  port: 587,
  security: "starttls",
  username: "office",
};

describe("Settings → Email: setting it up", () => {
  it("offers the form with the usual defaults, and nothing to test or remove yet", async () => {
    await renderPage();

    const page = required("settings-section-email");
    expect(page.querySelector("h1")?.textContent).toBe("Email");
    expect(page.textContent).toContain("Set up email");
    expect(page.textContent).toContain("Not set up");
    expect(input("port").value).toBe("587");
    expect((required("mail-field-security") as HTMLSelectElement).value).toBe("starttls");
    expect(input("password").type).toBe("password");
    // Never the browser's saved sign-in password for this site.
    expect(input("password").autocomplete).toBe("new-password");
    expect(query("mail-test-send")).toBeNull();
    expect(query("mail-remove")).toBeNull();
  });

  it("saves against no revision, sends only what was given, and never shows the password again", async () => {
    const platform = await renderPage();

    await type("host", " smtp.example.org ");
    await type("username", "office");
    await type("password", PASSWORD);
    await type("fromAddress", "office@example.org");
    await save();

    const [write] = platform.writes();
    expect(write?.method).toBe("PUT");
    expect(JSON.parse(write?.body ?? "{}")).toEqual({
      fromAddress: "office@example.org",
      host: "smtp.example.org",
      password: PASSWORD,
      port: 587,
      revision: null,
      security: "starttls",
      username: "office",
    });
    expect(required("mail-outcome").textContent).toContain("Email settings saved");
    expect(required("mail-saved").textContent).toContain("Send a test message");
    // The form is the saved settings now, with the password field empty and saying one is saved.
    expect(input("host").value).toBe("smtp.example.org");
    expect(input("password").value).toBe("");
    expect(required("settings-section-email").textContent).toContain("A password is saved");
    expect(required("settings-section-email").textContent).not.toContain(PASSWORD);
    expect(query("mail-test-send")).not.toBeNull();
    expect(query("mail-remove")).not.toBeNull();
  });

  it("follows the security mode's usual port, unless another was typed", async () => {
    await renderPage();

    await choose("security", "implicit-tls");
    expect(input("port").value).toBe("465");
    await choose("security", "starttls");
    expect(input("port").value).toBe("587");
    await type("port", "2525");
    await choose("security", "implicit-tls");
    expect(input("port").value).toBe("2525");
  });

  it("names what's missing on its field, and asks the server nothing", async () => {
    const platform = await renderPage();

    await type("port", "70000");
    await save();

    const page = required("settings-section-email");
    expect(page.textContent).toContain("Enter the mail server's name");
    expect(page.textContent).toContain("Enter a port number from 1 to 65535.");
    expect(page.textContent).toContain("Enter the address email comes from.");
    expect(input("host").getAttribute("aria-invalid")).toBe("true");
    expect(platform.writes()).toEqual([]);
  });

  it("puts a value the server refuses on its field, keeping what was typed", async () => {
    await renderPage();

    await type("host", "smtp example");
    await type("fromAddress", "office@example.org");
    await save();

    expect(required("settings-section-email").textContent).toContain(
      "Enter just the server's name",
    );
    expect(input("host").getAttribute("aria-invalid")).toBe("true");
    expect(input("host").value).toBe("smtp example");

    await type("host", "smtp.example.org");
    await type("username", "office");
    await save();
    expect(input("password").getAttribute("aria-invalid")).toBe("true");
    expect(required("settings-section-email").textContent).toContain(
      "Enter the password that goes with the username.",
    );
  });
});

describe("Settings → Email: changing it", () => {
  it("keeps the saved password unless it is replaced or removed", async () => {
    const platform = await renderPage({ stored: SAVED });

    expect(input("username").value).toBe("office");
    expect(input("password").value).toBe("");
    await type("fromName", "Grace Fellowship");
    await save();
    expect(JSON.parse(platform.writes()[0]?.body ?? "{}")).not.toHaveProperty("password");

    await type("password", "a new one");
    await save();
    expect(JSON.parse(platform.writes()[1]?.body ?? "{}")).toMatchObject({ password: "a new one" });

    await click("mail-field-clear-password");
    expect(input("password").disabled).toBe(true);
    // A username can't stay without a password: said on the field, and nothing is asked.
    await save();
    expect(input("username").getAttribute("aria-invalid")).toBe("true");
    expect(platform.writes()).toHaveLength(2);
    await type("username", "");
    await save();
    const cleared = JSON.parse(platform.writes()[2]?.body ?? "{}") as Record<string, unknown>;
    expect(cleared.password).toBeNull();
    expect(cleared).not.toHaveProperty("username");
    expect(query("mail-field-clear-password")).toBeNull();
  });

  it("saves against the revision it read, and shows someone else's change instead of overwriting it", async () => {
    const platform = await renderPage({ stored: SAVED });

    platform.changeElsewhere({ ...SAVED, host: "relay.example.net" });
    await type("host", "mine.example.org");
    await save();

    expect(required("mail-action-failure").textContent).toContain("Someone changed these settings");
    await eventually(() => input("host").value === "relay.example.net");
    // Nothing of theirs was overwritten: only the one refused attempt was made.
    expect(platform.writes()).toHaveLength(1);
  });

  it("removes them only after an in-product confirmation, against the revision read", async () => {
    // Never a browser-native dialog: every one of them, stubbed, stays uncalled.
    const native = { alert: vi.fn(), confirm: vi.fn(() => true), prompt: vi.fn(() => null) };
    for (const [name, stub] of Object.entries(native)) {
      vi.stubGlobal(name, stub);
    }
    const platform = await renderPage({ stored: SAVED });

    await click("mail-remove");
    const dialog = required("mail-remove-dialog");
    expect(dialog.textContent).toContain("Remove email settings?");
    expect(dialog.textContent).toContain("password resets");
    await confirm("mail-remove-dialog", "Cancel");
    expect(platform.writes()).toEqual([]);

    await click("mail-remove");
    await confirm("mail-remove-dialog", "Remove email settings");
    const [removal] = platform.writes();
    expect(removal?.method).toBe("DELETE");
    expect(Object.keys(JSON.parse(removal?.body ?? "{}"))).toEqual(["revision"]);
    expect(required("mail-removed").textContent).toContain("doesn't send email");
    expect(required("settings-section-email").textContent).toContain("Set up email");
    for (const stub of Object.values(native)) {
      expect(stub).not.toHaveBeenCalled();
    }
  });

  it("asks a person to confirm settings that weren't confirmed after a restore", async () => {
    const platform = await renderPage({ status: "unconfirmed", stored: SAVED });

    expect(required("mail-status-unconfirmed").textContent).toContain("restored from a backup");
    expect(query("mail-test-send")).toBeNull();
    expect(required("mail-save").textContent).toBe("Confirm and save");
    await save();
    expect(platform.writes()[0]?.method).toBe("PUT");
    expect(query("mail-status-unconfirmed")).toBeNull();
    expect(query("mail-test-send")).not.toBeNull();
  });

  it("says the settings can't be read, and offers the form to enter them again", async () => {
    await renderPage({ status: "invalid" });

    expect(required("mail-status-invalid").textContent).toContain("Enter them again");
    expect(query("mail-form")).not.toBeNull();
  });

  it("says nothing changed when the database can't record a change durably", async () => {
    await renderPage({
      saveRefusal: { code: "MAIL_AUDIT_NOT_DURABLE", status: 503 },
      stored: SAVED,
    });

    await save();
    expect(required("mail-save-failure").textContent).toContain(
      "isn't set up to save changes safely",
    );
  });
});

describe("Settings → Email: a change that is unfinished", () => {
  it("checks again by itself while a change is being finished, then offers the form", async () => {
    await renderPage({
      pending: { changeId: CHANGE, state: "in-progress" },
      settlesAfter: 2,
      stored: SAVED,
    });

    expect(required("mail-status-settling").textContent).toContain("checks again by itself");
    expect(query("mail-form")).toBeNull();
    await eventually(() => query("mail-form") !== null);
    expect(query("mail-status-settling")).toBeNull();
  });

  it("lets the owner discard a change that couldn't be finished, after confirming", async () => {
    const platform = await renderPage({
      pending: { changeId: CHANGE, state: "unresolved" },
      status: "pending",
      stored: SAVED,
    });

    expect(required("mail-status-unresolved").textContent).toContain("isn't certain");
    expect(query("mail-form")).toBeNull();
    expect(query("mail-remove")).toBeNull();
    await click("mail-discard");
    await confirm("mail-discard-dialog", "Discard the change");

    const [discard] = platform.writes();
    expect(discard).toMatchObject({ method: "POST", path: "/api/v1/installation/mail/discard" });
    expect(JSON.parse(discard?.body ?? "{}")).toEqual({ changeId: CHANGE });
    expect(required("mail-discarded").textContent).toContain("never be used");
    expect(query("mail-form")).not.toBeNull();
  });
});

describe("Settings → Email: what the server decides", () => {
  it("shows the server's own settings read-only, with no password and no form", async () => {
    await renderPage({
      source: "host",
      stored: { ...SAVED, security: "implicit-tls", port: 465 },
    });

    const host = required("mail-source-host");
    expect(host.textContent).toContain("only be changed on the server");
    expect(required("mail-fact-host").textContent).toBe("smtp.example.org");
    expect(required("mail-fact-security").textContent).toBe("Secure from the start (SSL/TLS)");
    expect(required("mail-fact-password").textContent).toBe("Saved");
    expect(required("mail-fact-from-name").textContent).toBe("None");
    expect(container.querySelector("input, select, textarea, form")).toBeNull();
    expect(query("mail-remove")).toBeNull();
    expect(query("mail-test-send")).not.toBeNull();
    expect(container.textContent).not.toContain(PASSWORD);
  });

  it("says plainly when this server isn't set up for email", async () => {
    const platform = await renderPage({ source: "none" });

    expect(required("mail-source-none").textContent).toContain(
      "Email isn't available on this installation",
    );
    expect(query("mail-form")).toBeNull();
    expect(query("mail-test-send")).toBeNull();
    expect(platform.requests).toHaveLength(1);
  });

  it("says when the mail folder isn't prepared, or has a problem, without naming it", async () => {
    await renderPage({ status: "not-set-up" });
    expect(required("mail-status-not-set-up").textContent).toContain("hasn't been prepared");
    expect(query("mail-form")).toBeNull();

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderPage({ fault: "MAIL_FILE_MODE", status: "fault", stored: SAVED });
    expect(required("mail-status-fault").textContent).toContain("problem with the server's");
    expect(container.textContent).not.toContain("MAIL_FILE_MODE");
    expect(query("mail-form")).toBeNull();
  });

  it("says when the settings aren't this person's, and offers Retry when they can't be read", async () => {
    await renderPage({ read: () => json({ code: "AUTHORIZATION_DENIED" }, 403) });
    expect(required("settings-section-email").textContent).toContain(
      "Email settings aren't available to you",
    );

    await act(async () => root.unmount());
    root = createRoot(container);
    // An answer that carries a password is malformed, never shown.
    await renderPage({
      read: () =>
        json({
          editable: true,
          revision: null,
          settings: { ...SAVED, passwordSet: true },
          source: "dashboard",
          status: "ready",
        }),
    });
    expect(required("settings-section-email").textContent).toContain(
      "The email settings could not be loaded",
    );
    expect(container.textContent).not.toContain(PASSWORD);
    expect(query("mail-retry")).not.toBeNull();
  });
});

describe("Settings → Email: the test message", () => {
  it("says the mail server accepted it, never that it was delivered", async () => {
    const platform = await renderPage({ stored: SAVED });

    await click("mail-test-send");

    const [test] = platform.writes();
    expect(test).toMatchObject({ method: "POST", path: "/api/v1/installation/mail/test" });
    expect(test?.body).toBeUndefined();
    const outcome = required("mail-test-outcome").textContent ?? "";
    expect(outcome).toContain("The mail server accepted the test message");
    expect(outcome).toContain("Check your inbox");
    expect(outcome).toContain("not that it has arrived");
    expect(container.textContent?.toLowerCase()).not.toContain("delivered");
  });

  it("says when the hourly limit is reached, and how long to wait", async () => {
    await renderPage({
      stored: SAVED,
      test: () => json({ code: "MAIL_TEST_RATE_LIMITED" }, 429, { "retry-after": "1500" }),
    });

    await click("mail-test-send");
    expect(required("mail-test-refused").textContent).toContain("about 25 minutes");
    expect(required("mail-test-outcome").textContent).toContain(
      "You've sent 3 test messages in the last hour",
    );
  });

  it("tells each other result apart in plain words", async () => {
    const cases: readonly [Record<string, unknown>, string, string][] = [
      [
        { code: "MAIL_REJECTED", result: "rejected" },
        "mail-test-rejected",
        "Check the sender address",
      ],
      [
        { code: "MAIL_SETTINGS_CHANGED", result: "not-sent" },
        "mail-test-not-sent",
        "settings changed just before",
      ],
      [
        { code: "MAIL_PROVIDER_UNAVAILABLE", result: "not-sent" },
        "mail-test-not-sent",
        "couldn't be reached",
      ],
      [
        { code: "MAIL_SEND_FAILED", result: "unknown" },
        "mail-test-unknown",
        "Check your inbox before sending another",
      ],
    ];
    for (const [answer, testId, words] of cases) {
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderPage({ stored: SAVED, test: () => json({ attempt: CHANGE, ...answer }) });
      await click("mail-test-send");
      expect(required("mail-test-outcome").textContent).not.toContain("accepted");
      expect(required(testId).textContent, testId).toContain(words);
      expect(container.textContent).not.toContain(String(answer.code));
    }
  });

  it("says nothing was sent when the owner's own address isn't verified", async () => {
    await renderPage({
      stored: SAVED,
      test: () => json({ code: "MAIL_TEST_RECIPIENT_UNVERIFIED" }, 409),
    });

    await click("mail-test-send");
    expect(required("mail-test-refused").textContent).toContain("isn't verified yet");
  });
});
