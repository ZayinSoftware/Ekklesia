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
  readonly test?: () => Response | Promise<Response>;
  /** What `GET` answers instead of the view. */
  readonly read?: () => Response;
  /**
   * What happens to the answer of a save, removal, or discard the server has already made: lost on
   * the way (the request fails), malformed, a server error, or a proxy's own page.
   */
  readonly afterCommit?: "lost" | "malformed" | "server-error" | "proxy";
}

/** An answer to a change the server has already made, as `afterCommit` says it arrives. */
function committedAnswer(how: ServerOptions["afterCommit"], body: unknown): Response {
  switch (how) {
    case "lost":
      throw new TypeError("Failed to fetch");
    case "malformed":
      return new Response("<html>OK</html>", { status: 200 });
    case "server-error":
      return json({ code: "INTERNAL_ERROR" }, 500);
    case "proxy":
      return new Response("<html>504 Gateway Time-out</html>", { status: 504 });
    default:
      return json(body);
  }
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
  let held: Promise<void> | undefined;
  let readsFail = false;
  let readsLost = false;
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
      if (held) await held;
      if (readsFail) return json({ code: "INTERNAL_ERROR" }, 500);
      if (readsLost) throw new TypeError("Failed to fetch");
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
      return committedAnswer(options.afterCommit, view());
    }
    if (path === "/api/v1/installation/mail" && method === "DELETE") {
      const change = JSON.parse(body ?? "{}") as { revision?: unknown };
      if (change.revision !== revision) return json({ code: "MAIL_REVISION_STALE" }, 409);
      stored = undefined;
      revision = null;
      status = undefined;
      return committedAnswer(options.afterCommit, view());
    }
    if (path === "/api/v1/installation/mail/discard" && method === "POST") {
      pending = undefined;
      status = undefined;
      return committedAnswer(options.afterCommit, view());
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
    /** Holds every read until the returned function is called. */
    holdReads(): () => void {
      let release: () => void = () => undefined;
      held = new Promise<void>((resolve) => {
        release = () => {
          held = undefined;
          resolve();
        };
      });
      return release;
    },
    /** Makes every read fail (a server error) until called with `false`. */
    failReads(fail: boolean) {
      readsFail = fail;
    },
    /** Makes every read's answer lost on the way (the request fails) until called with `false`. */
    loseReads(lose: boolean) {
      readsLost = lose;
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

/** Nothing on the page can change the settings, or send a test with them. */
function nothingToChange(): boolean {
  return (
    query("mail-form") === null &&
    query("mail-remove") === null &&
    query("mail-discard") === null &&
    query("mail-test-send") === null
  );
}

describe("Settings → Email: when it isn't known whether a change was made", () => {
  const WAYS = ["lost", "malformed", "server-error", "proxy"] as const;

  it.each(
    WAYS,
  )("a save whose answer is %s says so, reads the settings again, and offers nothing to change meanwhile", async (how) => {
    const platform = await renderPage({ afterCommit: how, stored: SAVED });

    await type("host", "relay.example.net");
    const release = platform.holdReads();
    await save();

    const outcome = required("mail-outcome").textContent ?? "";
    expect(outcome).toContain("It isn't known whether your change was saved");
    expect(outcome).toContain("may have been made");
    expect(outcome.toLowerCase()).not.toContain("nothing changed");
    expect(outcome.toLowerCase()).not.toContain("nothing was changed");
    expect(query("mail-action-failure")).toBeNull();
    // Until the settings are read again, nothing can be changed or tested on what the page showed.
    expect(nothingToChange()).toBe(true);
    expect(platform.writes()).toHaveLength(1);

    await act(async () => {
      release();
      await settle();
    });
    // The server's settings, as they are: here, the change was made.
    await eventually(() => query("mail-form") !== null);
    expect(input("host").value).toBe("relay.example.net");
    expect(query("mail-test-send")).not.toBeNull();
    expect(required("mail-action-uncertain").textContent).toContain("Check them");
    expect(platform.writes()).toHaveLength(1);
  });

  it.each(
    WAYS,
  )("a removal whose answer is %s says so and reads the settings again", async (how) => {
    const platform = await renderPage({ afterCommit: how, stored: SAVED });

    const release = platform.holdReads();
    await click("mail-remove");
    await confirm("mail-remove-dialog", "Remove email settings");

    const outcome = required("mail-outcome").textContent ?? "";
    expect(outcome).toContain("It isn't known whether the email settings were removed");
    expect(outcome.toLowerCase()).not.toContain("nothing");
    expect(query("mail-removed")).toBeNull();
    expect(nothingToChange()).toBe(true);

    await act(async () => {
      release();
      await settle();
    });
    await eventually(() => query("mail-form") !== null);
    expect(required("settings-section-email").textContent).toContain("Set up email");
    expect(platform.writes()).toHaveLength(1);
  });

  it.each(
    WAYS,
  )("a discard whose answer is %s says so and reads the settings again", async (how) => {
    const platform = await renderPage({
      afterCommit: how,
      pending: { changeId: CHANGE, state: "unresolved" },
      status: "pending",
      stored: SAVED,
    });

    const release = platform.holdReads();
    await click("mail-discard");
    await confirm("mail-discard-dialog", "Discard the change");

    const outcome = required("mail-outcome").textContent ?? "";
    expect(outcome).toContain("It isn't known whether the change was discarded");
    expect(outcome.toLowerCase()).not.toContain("nothing");
    expect(query("mail-discarded")).toBeNull();
    expect(nothingToChange()).toBe(true);

    await act(async () => {
      release();
      await settle();
    });
    await eventually(() => query("mail-form") !== null);
    expect(query("mail-status-unresolved")).toBeNull();
    expect(platform.writes()).toHaveLength(1);
  });

  it("offers only Retry when the settings can't be read again, and nothing to change until they are", async () => {
    const platform = await renderPage({ afterCommit: "lost", stored: SAVED });

    platform.failReads(true);
    await type("host", "relay.example.net");
    await save();

    expect(required("mail-outcome").textContent).toContain(
      "It isn't known whether your change was saved",
    );
    await eventually(() => query("mail-retry") !== null);
    expect(nothingToChange()).toBe(true);

    platform.failReads(false);
    await click("mail-retry");
    await eventually(() => query("mail-form") !== null);
    expect(input("host").value).toBe("relay.example.net");
    expect(platform.writes()).toHaveLength(1);
  });

  it("still says nothing changed when the server itself refused, before changing anything", async () => {
    for (const refusal of [
      { code: "MAIL_WRITE_FAILED", status: 503 },
      { code: "MAIL_AUDIT_UNAVAILABLE", status: 503 },
      { code: "INVALID_REQUEST", status: 400 },
    ]) {
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderPage({ saveRefusal: refusal, stored: SAVED });

      await type("host", "relay.example.net");
      await save();
      expect(required("mail-save-failure").textContent, refusal.code).toContain("nothing changed");
      // The form stays, with what was typed, to try again.
      expect(input("host").value).toBe("relay.example.net");
      expect(query("mail-action-uncertain")).toBeNull();
    }
  });

  it("doesn't say a test message wasn't sent when its answer is lost", async () => {
    for (const test of [
      () => {
        throw new TypeError("Failed to fetch");
      },
      () => new Response("<html>502 Bad Gateway</html>", { status: 502 }),
      () => new Response("<html>OK</html>", { status: 200 }),
      () => json({ code: "INTERNAL_ERROR" }, 500),
    ]) {
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderPage({ stored: SAVED, test });

      await click("mail-test-send");
      const outcome = required("mail-test-outcome").textContent ?? "";
      expect(outcome).toContain("It isn't known whether the test message was sent");
      expect(outcome).toContain("Check your inbox before sending another");
      expect(outcome).not.toContain("Nothing was sent");
    }
  });
});

describe("Settings → Email: a test message's result belongs to the settings it was sent with", () => {
  it("clears the last result when the settings change", async () => {
    await renderPage({ stored: SAVED });

    await click("mail-test-send");
    expect(required("mail-test-outcome").textContent).toContain("accepted");

    await type("host", "relay.example.net");
    await save();
    expect(required("mail-saved").textContent).toContain("Send a test message");
    expect(required("mail-test-outcome").textContent).toBe("");
  });

  it("never shows a late answer about earlier settings beside the ones saved since", async () => {
    let answer: (response: Response) => void = () => undefined;
    const platform = await renderPage({
      stored: SAVED,
      test: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });

    await click("mail-test-send");
    expect(required("mail-test-send").textContent).toBe("Sending…");
    await type("host", "relay.example.net");
    await save();
    expect(required("mail-saved")).not.toBeNull();

    await act(async () => {
      answer(json({ attempt: CHANGE, result: "accepted" }));
      await settle();
    });
    expect(required("mail-test-outcome").textContent).toBe("");
    expect(container.textContent).not.toContain("accepted the test message");
    expect(required("mail-test-send").textContent).toBe("Send test message");
    expect(platform.writes().map((write) => write.method)).toEqual(["POST", "PUT"]);
  });

  it("doesn't show an answer as being about settings that changed elsewhere while it was sent", async () => {
    let platform: ReturnType<typeof server> | undefined;
    platform = await renderPage({
      stored: SAVED,
      test: () => {
        platform?.changeElsewhere({ ...SAVED, host: "relay.example.net" });
        return json({ attempt: CHANGE, result: "accepted" });
      },
    });

    await click("mail-test-send");
    await eventually(() => query("mail-test-superseded") !== null);
    expect(required("mail-test-superseded").textContent).toContain("may be about the earlier");
    expect(container.textContent).not.toContain("accepted the test message");
    expect(required("mail-test-outcome").textContent).toBe("");
    // The page now shows the settings as they are.
    expect(input("host").value).toBe("relay.example.net");
  });

  it("doesn't show an answer it can't tie to the settings, when they can't be read again", async () => {
    for (const reread of ["server-error", "lost"] as const) {
      await act(async () => root.unmount());
      root = createRoot(container);
      let platform: ReturnType<typeof server> | undefined;
      platform = await renderPage({
        stored: SAVED,
        test: () => {
          // The page's read right after the answer fails, one way or the other.
          if (reread === "server-error") platform?.failReads(true);
          else platform?.loseReads(true);
          return json({ attempt: CHANGE, result: "accepted" });
        },
      });

      await click("mail-test-send");
      await eventually(() => query("mail-test-unconfirmed") !== null);
      expect(required("mail-test-unconfirmed").textContent, reread).toContain(
        "couldn't be read again",
      );
      expect(query("mail-test-accepted")).toBeNull();
      expect(container.textContent).not.toContain("accepted the test message");
      expect(query("mail-test-send")).not.toBeNull();
      const test = platform.requests.findIndex((request) => request.method === "POST");
      expect(platform.requests.slice(test + 1).map((request) => request.method)).toEqual(["GET"]);
    }
  });

  it("shows an answer once the settings, read again, are still the ones it was sent with", async () => {
    const platform = await renderPage({ stored: SAVED });

    await click("mail-test-send");
    expect(required("mail-test-accepted")).not.toBeNull();
    const test = platform.requests.findIndex((request) => request.method === "POST");
    expect(platform.requests.slice(test + 1).map((request) => request.method)).toEqual(["GET"]);
  });
});
