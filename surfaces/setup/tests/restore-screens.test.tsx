// @vitest-environment happy-dom
import { recoveryKitLine, type SetupState } from "@ekklesia/setup-link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restoreProgressAt } from "../src/progress.js";
import { When, when } from "../src/when.js";
import {
  alerts,
  asked,
  button,
  choose,
  container,
  drop,
  goBack,
  heading,
  input,
  KIT,
  leave,
  press,
  server,
  show,
  step,
  steps,
  text,
  type,
} from "./screens.js";

/** Bringing an installation back, from its recovery kit and its backups (ADR 0135 §8). */
const NOW = new Date(2026, 11, 25, 9, 0);
/** A backup that was made on this day, at half past two. */
const at = (day: number): string =>
  new Date(2026, 11, day, 2, 30).toISOString().replace(".000", "");
const FOUND: SetupState = {
  address: "https://grace.local",
  backup: at(25),
  old: "off",
  place: "church-nas",
  reach: "church",
  stage: "found",
};
const PLACE = {
  folder: "backups/ekklesia",
  password: 'maple, orbit "tin"',
  server: "192.168.1.40",
  username: "CHURCH\\keeper",
};
/** Another kit, made later or before. */
const OTHER_CODE = "OO47WRQL3JXOVMSOIQTHXY3QGF3UW272";
const file = (content: string) => new File([content], "kit.pdf", { type: "application/pdf" });
const page = (kit = KIT) => file(`%PDF-1.4\n${recoveryKitLine(kit)}\n%%EOF\n`);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function restore(): Promise<void> {
  await show({ stage: "start" });
  await press("Restore a backupFor a move, or a lost server");
}

describe("the kit that is given", () => {
  it("is its file, which has all that is asked", async () => {
    await restore();
    expect(heading()).toBe("Your recovery kit");
    expect(steps()).toEqual(["Recovery kit", "Backup", "Web address", "Restoring"]);
    await drop(page());
    expect(asked).toEqual([{ ...PLACE, ask: "find", code: KIT.code, label: "192.168.1.40" }]);
    await show({ job: "find", place: "192.168.1.40", stage: "working" });
    expect(heading()).toBe("Looking for your backup");
    expect(step()).toBe("Backup");
    // Coming back to it, or loading the page again, is coming to what was found.
    await show(FOUND);
    expect(heading()).toBe("Found your backup");
  });

  it("is nothing else than a kit", async () => {
    await restore();
    await drop(file("%PDF-1.4\n%%EOF\n"));
    expect(alerts()).toBe("That isn't a recovery kit. Choose the PDF, or type the code.");
    await drop(file("x".repeat(1024 * 1024 + 1)));
    expect(alerts()).toContain("That isn't a recovery kit.");
    expect(asked).toEqual([]);
    server.answer = { ok: false, problem: "busy" };
    await drop(page());
    expect(alerts()).toContain("still busy");
    expect(heading()).toBe("Your recovery kit");
  });

  it("can be put right when its place has changed since, and only what has", async () => {
    await restore();
    server.answers = {
      find: { ok: false, problem: "login" },
      storage: { ok: true, storage: [{ address: "192.168.1.40", name: "church-nas" }] },
    };
    await drop(page());
    expect(heading()).toBe("Where are the backups?");
    expect(step()).toBe("Backup");
    expect(input("Folder")?.value).toBe(PLACE.folder);
    expect(input("User name")?.value).toBe(PLACE.username);
    expect(alerts()).toContain("Write the new one on your kit too.");
    expect(button("Skip for now")).toBeUndefined();
    await type("Password", "a new one");
    expect(alerts()).toBe("");
    server.answers.find = { ok: false, problem: "login" };
    await press("Continue");
    expect(asked.at(-1)).toEqual({
      ...PLACE,
      ask: "find",
      code: KIT.code,
      label: "church-nas",
      password: "a new one",
    });
    expect(alerts()).toContain("The user name or password isn't right.");
  });

  it("says that a place has no backups, or none that this kit opens", async () => {
    await restore();
    server.answers.find = { ok: false, problem: "empty" };
    await drop(page());
    expect(alerts()).toContain("There are no backups in this folder");
    expect(button("Use another kit")).toBeUndefined();
    server.answers.find = { ok: false, problem: "kit" };
    await press("Try again");
    expect(alerts()).toContain("This kit doesn't open the backups there");
  });

  it("takes another kit when the one given opens nothing there, as an old one doesn't", async () => {
    await restore();
    server.answers.find = { ok: false, problem: "kit" };
    await drop(page());
    await press("Use another kit");
    expect(heading()).toBe("Your recovery kit");
    server.answers.find = { ok: true };
    await drop(page({ ...KIT, code: OTHER_CODE }));
    expect(asked.at(-1)).toMatchObject({ ...PLACE, ask: "find", code: OTHER_CODE });
    expect(alerts()).toBe("");
  });

  it("asks where the backups are when its file says something this server can't use", async () => {
    await restore();
    await drop(page({ ...KIT, share: "//[fe80::1]/backups" }));
    expect(asked).toEqual([{ ask: "storage" }]);
    expect(heading()).toBe("Where are the backups?");
  });

  it("can be typed from paper, a group at a time, and says which one was read wrong", async () => {
    await restore();
    await press("Type it from paper");
    expect(heading()).toBe("Type the code");
    const groups = KIT.code.match(/.{4}/gu) ?? [];
    await type("Group 1", "abc");
    expect(alerts()).toBe("");
    expect(button("Continue")?.disabled).toBe(true);
    await type("Group 1", "abca");
    expect(document.activeElement).toBe(input("Group 2"));
    // On into the next box, for somebody who looks at the paper and not at the page.
    await type("Group 2", `${groups[1]}G`);
    expect(input("Group 3")?.value).toBe("G");
    for (const [index, group] of groups.entries()) {
      await type(
        `Group ${index + 1}`,
        index === 5 || index === 1 ? `${group.slice(0, 3)}A` : group,
      );
    }
    expect(alerts()).toBe("Check the 2nd and 6th groups");
    expect(input("Group 6")?.getAttribute("aria-invalid")).toBe("true");
    await type("Group 2", groups[1] ?? "");
    expect(alerts()).toBe("Check the 6th group");
    expect(button("Continue")?.disabled).toBe(true);
    // A box that is full takes nothing from the one before it.
    await type("Group 6", `${groups[5]}Z`);
    expect(input("Group 7")?.value).toBe(groups[6]);
    expect(alerts()).toBe("");
    await press("Continue");
    expect(heading()).toBe("Where are the backups?");
    expect(input("User name")?.value).toBe("");
    // Its code is nowhere but in the page's own memory.
    expect(JSON.stringify(window.history.state)).toBe('{"setup":"place"}');
    await type("Storage", "\\\\nas\\backups");
    await type("User name", "keeper");
    await type("Password", "maple");
    await press("Continue");
    expect(asked.at(-1)).toEqual({
      ask: "find",
      code: KIT.code,
      folder: "backups",
      label: "nas",
      password: "maple",
      server: "nas",
      username: "keeper",
    });
    await goBack("paper");
    expect(input("Group 8")?.value).toBe(groups[7]);
  });

  it("can be pasted whole", async () => {
    await restore();
    await press("Type it from paper");
    await type("Group 1", (KIT.code.match(/.{4}/gu) ?? []).join("-").toLowerCase());
    expect(input("Group 8")?.value).toBe(KIT.code.slice(-4));
    expect(button("Continue")?.disabled).toBe(false);
  });

  it("is asked for again when the page was loaded again and has forgotten it", async () => {
    window.history.replaceState({ setup: "place" }, "");
    await show({ stage: "start" });
    expect(heading()).toBe("Your recovery kit");
  });
});

describe("the backup that was found", () => {
  it("is not the last one when its server has gone on somewhere else, and says where", async () => {
    await show({ ...FOUND, newer: "//192.168.1.41/backups" });
    expect(alerts()).toContain("There are newer backups");
    expect(alerts()).toContain("They are on 192.168.1.41/backups, and open with a newer kit.");
    await press("Use another kit");
    expect(heading()).toBe("Your recovery kit");
    await goBack();
    await press("Restore");
    expect(asked.at(-1)).toEqual({ ask: "restore" });
    await show({ ...FOUND, newer: "-" });
    expect(alerts()).toContain("They are in another place");
    await show(FOUND);
    expect(alerts()).toBe("");
  });

  it("is brought back once the old server is known to be off", async () => {
    await show(FOUND);
    expect(steps()).toEqual(["Recovery kit", "Backup", "Restoring"]);
    expect(text()).toContain("Today, 2:30 AM");
    expect(text()).toContain("grace.local");
    expect(text()).toContain("The old server is off");
    await press("Restore");
    expect(asked).toEqual([{ ask: "restore" }]);
    expect(alerts()).toBe("");
    await show({ ...FOUND, job: "restore", stage: "working", step: "restore-objects" });
    expect(heading()).toBe("Restoring");
    expect(step()).toBe("Restoring");
    const parts = [...container.querySelectorAll(".setup-parts li")];
    expect(parts.map(({ textContent }) => textContent)).toEqual([
      "Backup opened and checked",
      "Accounts and settings",
      "Files",
      "Web address",
    ]);
    expect(parts[2]?.hasAttribute("aria-current")).toBe(true);
  });

  it("waits while the old server still answers", async () => {
    await show({ ...FOUND, old: "running" });
    expect(heading()).toBe("The old server is still running");
    expect(button("Restore")).toBeUndefined();
    await press("Check again");
    expect(asked).toEqual([{ ask: "old" }]);
    await show(FOUND);
    expect(heading()).toBe("Found your backup");
  });

  it("says how to lose nothing while the old server runs, and what is lost when it stops instead", async () => {
    await show({ ...FOUND, old: "stops" });
    expect(heading()).toBe("The old server is still running");
    expect(text()).toContain("Choose Move to a new server there, so nothing is lost.");
    await press("Check again");
    expect(text()).toContain("If you just turned it off, wait three minutes.");
    await press("Restore anyway");
    expect(heading()).toBe("Restore anyway?");
    expect(text()).toContain(
      "The old server will stop. Anything added since today, 2:30 AM will be lost.",
    );
    await press("Back");
    expect(heading()).toBe("The old server is still running");
    await press("Restore anyway");
    await press("Stop it and restore");
    expect(asked).toEqual([{ ask: "old" }, { ask: "anyway" }, { ask: "restore" }]);
    // The page opened again, before it was brought back.
    await show({ ...FOUND, old: "agreed" });
    expect(text()).toContain("The old server will stop");
    expect(button("Restore")).toBeDefined();
  });

  it("asks whether an old server that nothing is heard of is switched off", async () => {
    await show({ ...FOUND, heard: "2026-12-25T08:31:00Z", old: "silent" });
    expect(heading()).toBe("Is the old server switched off?");
    expect(text()).toContain("No sign of it since today, 8:31 AM, but it may still be running.");
    expect(text()).toContain("Switch it off and leave it off, so nothing is lost.");
    expect(button("Restore")).toBeUndefined();
    await press("It's switched off");
    expect(asked).toEqual([{ ask: "switched-off" }]);
    await show({ ...FOUND, old: "silent" });
    expect(text()).toContain("It doesn't answer, but it may still be running.");
    // It was to stop by itself, and fell silent.
    await show({ ...FOUND, job: "takeover", old: "silent", problem: "running", stage: "stopped" });
    expect(heading()).toBe("Is the old server switched off?");
    await show({ ...FOUND, old: "switched-off" });
    expect(heading()).toBe("Found your backup");
    expect(text()).toContain("The old server is off");
  });

  it("asks what else is needed before the old server stops", async () => {
    await show({
      ...FOUND,
      address: "https://app.gracechurch.example",
      old: "stops",
      reach: "cloudflare",
    });
    await press("Restore anyway");
    await press("Stop it and restore");
    expect(asked).toEqual([{ ask: "anyway" }]);
    expect(heading()).toBe("Web address");
  });

  it("asks that the router lets visitors in here now, at the address it always had", async () => {
    const address = "app.gracechurch.example";
    const names = [address, `files.${address}`].map((name) => ({ name, state: "ready" }) as const);
    server.answers = {
      ports: { ok: true, ports: { "443": "ready", "80": "ready" } },
      router: { names: { names, server: "192.168.1.20", zone: "gracechurch.example" }, ok: true },
    };
    vi.useFakeTimers({ now: NOW });
    await show({ ...FOUND, address: `https://${address}`, reach: "router" });
    await press("Continue");
    expect(heading()).toBe("Web address");
    expect(step()).toBe("Web address");
    expect(input("Address")).toBeNull();
    expect(text()).toContain(address);
    expect(button("Restore")?.disabled).toBe(true);
    await vi.waitFor(() => expect(text()).toContain("Both work"));
    await press("Restore");
    expect(asked).toEqual([
      { address, ask: "router" },
      { address, ask: "ports" },
      { ask: "restore" },
    ]);
  });

  it("asks for a key to Cloudflare, for the address it always had", async () => {
    const key = "TEST-ONLY-key-0123456789abcdef";
    await show({ ...FOUND, address: "https://app.gracechurch.example", reach: "cloudflare" });
    await press("Continue");
    expect(heading()).toBe("Web address");
    expect(text()).toContain("app.gracechurch.example");
    await press("Restore");
    expect(alerts()).toBe("Paste the key from Cloudflare.");
    server.answers.cloudflare = { ok: false, problem: "permission" };
    await type("Key from Cloudflare", key);
    expect(alerts()).toContain("Get a new one.");
    server.answers.cloudflare = { ok: true, zones: ["gracechurch.example"] };
    await type("Key from Cloudflare", `${key}-2`);
    expect(alerts()).toBe("");
    await press("Restore");
    expect(asked).toEqual([
      { ask: "cloudflare", key },
      { ask: "cloudflare", key: `${key}-2` },
      { ask: "restore" },
    ]);
  });

  it("is shown again when a later one was looked for, wherever this browser was", async () => {
    const before: SetupState = { ...FOUND, reach: "cloudflare" };
    await show(before);
    await press("Continue");
    expect(heading()).toBe("Web address");
    await show({ ...before, job: "find", stage: "working" });
    expect(heading()).toBe("Looking for your backup");
    await show({ ...before, backup: at(25).replace(":30:", ":45:") });
    expect(heading()).toBe("Found your backup");
    expect(text()).toContain("Today, 2:45 AM");
  });

  it("knows by itself that a key is for other addresses", async () => {
    await show({ ...FOUND, address: "https://app.gracechurch.example", reach: "cloudflare" });
    await press("Continue");
    server.answers.cloudflare = { ok: true, zones: ["church.example"] };
    await type("Key from Cloudflare", "TEST-ONLY-key-0123456789abcdef");
    expect(alerts()).toContain("Get a new one.");
  });

  it("can be an older one, with what that costs", async () => {
    const [newest = "", older = ""] = ["20261225T083000Z-4d4d4d4d", "20261224T083000Z-3c3c3c3c"];
    server.answers.older = {
      ok: true,
      older: [
        { at: at(25), run: newest },
        { at: at(24), run: older },
      ],
    };
    await show(FOUND);
    await press("Older");
    expect(heading()).toBe("Choose a backup");
    expect(text()).toContain("Today, 2:30 AMNewest");
    expect(text()).not.toContain("won't be there");
    expect(container.querySelector<HTMLInputElement>("input:checked")?.value).toBe(newest);
    await choose(older);
    expect(text()).toContain("Anything added after yesterday, 2:30 AM won't be there.");
    await press("Continue");
    expect(asked).toEqual([{ ask: "older" }, { ask: "run", run: older }]);
    await show({ job: "find", stage: "working" });
    await show({ ...FOUND, backup: at(24) });
    expect(heading()).toBe("Found your backup");
    expect(text()).toContain("Yesterday, 2:30 AM");
  });

  it("is none: why, and what else there is", async () => {
    const stopped: SetupState = { job: "find", problem: "place", stage: "stopped" };
    await show(stopped);
    expect(heading()).toBe("Looking for your backup");
    expect(alerts()).toContain("The backup place isn't ready");
    await press("Try again");
    expect(asked).toEqual([{ ask: "again" }]);
    await press("Use another kit");
    expect(heading()).toBe("Your recovery kit");
    // One that can't be brought back leaves the ones before it.
    await goBack();
    await show({ ...stopped, backup: at(25), problem: "backup" });
    expect(alerts()).toContain("Choose an older one.");
    server.answers.older = { ok: true, older: [{ at: at(24), run: "20261224T083000Z-3c3c3c3c" }] };
    await press("Choose another");
    expect(heading()).toBe("Choose a backup");
    expect(button("Continue")?.disabled).toBe(true);
  });
});

describe("another web address", () => {
  const NEW = "This is a new address. Everyone signs in again, and screens are paired again.";
  const key = "TEST-ONLY-key-0123456789abcdef";
  async function pick(choice: string): Promise<void> {
    await choose(choice);
    await press("Continue");
  }

  it("is chosen as for a new installation, and then it is brought back there", async () => {
    const its = { address: "https://app.gracechurch.example", reach: "cloudflare" } as const;
    await show({ ...FOUND, ...its, anywhere: true });
    await press("Continue");
    await press("Use a different address");
    expect(heading()).toBe("Who can open it?");
    expect(step()).toBe("Web address");
    expect(text()).not.toContain("Just trying it out");
    await pick("cloudflare");
    server.answers.cloudflare = { ok: true, zones: ["gracechurch.example"] };
    await type("Key from Cloudflare", key);
    // The one it has is nothing new.
    expect(input("Address")?.value).toBe("app");
    expect(text()).not.toContain(NEW);
    await type("Address", "hope");
    expect(text()).toContain(NEW);
    server.answers.address = { ok: false, problem: "name" };
    await press("Restore");
    expect(alerts()).not.toBe("");
    expect(asked.at(-1)).toMatchObject({ ask: "address" });
    server.answers.address = { ok: true };
    await press("Restore");
    expect(asked.slice(-2)).toEqual([
      { ask: "address", name: "hope", reach: "cloudflare", zone: "gracechurch.example" },
      { ask: "restore" },
    ]);
  });

  it("opens at church alone, until the release that has anywhere (ADR 0160 §3)", async () => {
    await show({ ...FOUND, address: "https://app.gracechurch.example", reach: "router" });
    // The one it always had is its own still.
    await press("Continue");
    expect(heading()).toBe("Web address");
    await press("Use a different address");
    const anywhere = container.querySelector<HTMLInputElement>('input[value="cloudflare"]');
    expect(anywhere?.disabled).toBe(true);
    expect(anywhere?.closest("label")?.textContent).toBe("AnywhereComes later");
  });

  it("can be asked for where nothing else is asked", async () => {
    await show(FOUND);
    await press("Use a different address");
    await pick("church");
    expect(input("Name")?.value).toBe("church");
    expect(text()).toContain(NEW);
    await type("Name", "grace");
    expect(text()).not.toContain(NEW);
    await type("Name", "hope");
    await press("Restore");
    expect(asked).toEqual([{ ask: "address", name: "hope", reach: "church" }, { ask: "restore" }]);
    // The old server is on again: that comes first, and what was chosen stays.
    const chosen = { ...FOUND, address: "https://hope.local", was: "https://grace.local" };
    await show({ ...chosen, old: "running" });
    expect(heading()).toBe("The old server is still running");
    expect(text()).toContain("grace.local");
    await goBack("found");
    await show(chosen);
    expect(steps()).toEqual(["Recovery kit", "Backup", "Web address", "Restoring"]);
    expect(text()).toContain("hope.local");
    expect(text()).toContain(NEW);
    await press("Undo");
    expect(asked.at(-1)).toEqual({ ask: "same-address" });
    await press("Restore");
    expect(asked.at(-1)).toEqual({ ask: "restore" });
  });

  it.each(["off", "agreed", "switched-off"] as const)(
    "can be chosen once the old server is no danger (%s), also from the one it had",
    async (old) => {
      const its = { address: "https://app.gracechurch.example", reach: "network" } as const;
      await show({ ...FOUND, ...its, old });
      await press("Continue");
      expect(heading()).toBe("Web address");
      await press("Use a different address");
      expect(heading()).toBe("Who can open it?");
      await pick("church");
      await type("Name", "hope");
      await press("Restore");
      expect(asked.slice(-2)).toEqual([
        { ask: "address", name: "hope", reach: "church" },
        { ask: "restore" },
      ]);
    },
  );

  it("is what the church has itself, too", async () => {
    await show({ ...FOUND, anywhere: true });
    await press("Use a different address");
    await pick("cloudflare");
    await press("I don't use Cloudflare");
    await pick("anywhere-own");
    await pick("anywhere-server");
    await type("Address", "app.gracechurch.example");
    expect(text()).toContain(NEW);
    await press("Restore");
    expect(asked[0]).toEqual({
      address: "app.gracechurch.example",
      ask: "address",
      open: "anywhere",
      reach: "server",
    });
  });

  it("is what one gets that was opened in a way this page doesn't know", async () => {
    const { reach: _, ...unknown } = FOUND;
    await show(unknown);
    expect(alerts()).toContain("Its web address was set up by hand");
    expect(button("Restore")).toBeUndefined();
    await press("Choose an address");
    expect(heading()).toBe("Who can open it?");
  });

  it("needs its certificate on every device at the end, where it has one of its own", async () => {
    const done = { ...FOUND, stage: "ready", was: "https://grace.local" } as const;
    await show({ ...done, address: "https://hope.local" });
    expect(text()).toContain("Everyone signs in again, and screens are paired again.");
    expect(container.querySelector("a")).toBeNull();
    await press("Trust it on this computer");
    expect(container.querySelector("a[target]")?.getAttribute("href")).toBe("https://hope.local");
    await show({ ...done, address: "https://hope.example", reach: "router" });
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://hope.example");
  });
});

describe("the end of a restore", () => {
  it("says from when everything is, and that the kit is still the one", async () => {
    await show({ ...FOUND, stage: "ready" });
    expect(heading()).toBe("Everything is back");
    expect(text()).toContain("As of today, 2:30 AM. Your recovery kit still works.");
    const open = container.querySelector("a");
    expect(open?.href).toBe("https://grace.local/");
    open?.addEventListener("click", (event) => event.preventDefault());
    open?.click();
    expect(leave).toHaveBeenCalledOnce();
    await press("Trust it on this computer");
    expect(heading()).toBe("Trust it on this computer");
  });

  it("says what is still safe when it stopped", async () => {
    await show({ ...FOUND, job: "restore", problem: "restore", stage: "stopped" });
    expect(heading()).toBe("The restore didn't finish");
    expect(alerts()).toContain("Your backup is fine. The old server can also go back on.");
    await press("Try again");
    expect(asked).toEqual([{ ask: "again" }]);
    // The other one is in charge again, and has newer backups by now.
    await show({ ...FOUND, job: "restore", problem: "running", stage: "stopped" });
    expect(alerts()).toContain("The other server is running again");
    expect(alerts()).toContain("So this one didn't take over. Nothing was lost.");
    await press("Look for its newest backup");
    expect(asked.at(-1)).toEqual({ ask: "again" });
    await show({ ...FOUND, job: "restore", problem: "disk", stage: "stopped" });
    expect(alerts()).toContain("This server's disk is full");
    expect(alerts()).toContain("Make some room on it, then try again.");
    expect(button("Try again")).toBeDefined();
    // A damaged one never comes back, however often it is tried.
    await show({ ...FOUND, job: "restore", problem: "backup", stage: "stopped" });
    expect(alerts()).toContain("This backup can't be brought back");
    expect(alerts()).toContain("Choose an older one.");
    expect(alerts()).not.toContain("Your backup is fine");
    expect(button("Try again")).toBeUndefined();
    expect(button("Choose another backup")).toBeDefined();
    // Nor does one that failed its check.
    await show({ ...FOUND, job: "restore", problem: "history", stage: "stopped" });
    expect(alerts()).toContain("Choose an older one.");
    expect(button("Try again")).toBeUndefined();
    server.answers.older = { ok: true, older: [{ at: at(24), run: "20261224T083000Z-3c3c3c3c" }] };
    await press("Choose another backup");
    expect(heading()).toBe("Choose a backup");
    // From here on it is this server that has the address.
    await show({ ...FOUND, job: "takeover", problem: "address", stage: "stopped" });
    expect(alerts()).toContain("Your backup is fine.");
    expect(alerts()).not.toContain("old server");
  });

  it("only ever goes forward, from the first of its steps to the last", () => {
    const shown = [
      ...["directories", "image", "restore-database", "restore-objects", "doctor"].map((name) =>
        restoreProgressAt(name),
      ),
      ...[undefined, "image", "services", "publish"].map((name) => restoreProgressAt(name, true)),
    ];
    for (const [index, { at: part, percent }] of shown.entries()) {
      expect(part).toBeGreaterThanOrEqual(shown[index - 1]?.at ?? 0);
      expect(percent).toBeGreaterThanOrEqual(shown[index - 1]?.percent ?? 0);
      expect(percent).toBeLessThan(100);
    }
    expect(shown.at(-1)).toMatchObject({ at: 3, left: "About a minute." });
  });
});

describe("when", () => {
  it("is a moment as a person says it", () => {
    expect(When(at(25))).toBe("Today, 2:30 AM");
    expect(when(at(24))).toBe("yesterday, 2:30 AM");
    expect(when(at(23))).toBe("Wednesday, 2:30 AM");
    expect(when(at(18))).toBe("December 18, 2:30 AM");
    expect(when("2025-12-24T12:00:00Z")).toContain("December 24, 2025, ");
  });
});
