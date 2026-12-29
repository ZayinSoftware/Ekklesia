// @vitest-environment happy-dom
import type { SetupState } from "@ekklesia/setup-link";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { SETUP_LINE } from "../src/copy.js";
import { cancelProgressAt, moveProgressAt } from "../src/progress.js";
import {
  alerts,
  asked,
  button,
  container,
  goBack,
  heading,
  input,
  KIT,
  press,
  server,
  show,
  steps,
  text,
  type,
} from "./screens.js";

const HERE = { address: "https://church.local", reach: "church" } as const;
const SERVER: SetupState = { ...HERE, backups: true, stage: "server" };
const MOVED: SetupState = { ...HERE, stage: "moved" };
const labelled = (name: string) => container.querySelector(`button[aria-label="${name}"]`);

async function signIn(email = "pat@example.org", password = "seven quiet lanterns") {
  await type("Email", email);
  await type("Password", password);
  await press("Continue");
}
async function typeKit(): Promise<void> {
  await press("Use the recovery kit");
  await press("Type it from paper");
  await typeCode();
}
async function typeCode(): Promise<void> {
  for (const [index, group] of (KIT.code.match(/.{4}/gu) ?? []).entries()) {
    await type(`Group ${index + 1}`, group);
  }
  await press("Continue");
}

describe("a server that has its installation", () => {
  it("moves only for an owner, who is asked who they are first", async () => {
    await show(SERVER);
    expect(heading()).toBe("This server");
    await press("Move to a new server");
    expect(heading()).toBe("Confirm it's you");
    expect(asked).toEqual([]);

    await press("Continue");
    expect(text()).toContain("Check the email address.");
    expect(text()).toContain("Enter the password.");
    expect(asked).toEqual([]);

    server.answers.owner = { ok: false, problem: "login" };
    await signIn();
    expect(asked).toEqual([
      { ask: "owner", email: "pat@example.org", password: "seven quiet lanterns", what: "move" },
    ]);
    expect(text()).toContain("The email or password isn't right.");
    expect(heading()).toBe("Confirm it's you");

    server.answers.owner = { ok: false, problem: "tries" };
    await press("Continue");
    expect(text()).toContain("Wait 15 minutes.");
    expect(text()).not.toContain("The email or password isn't right.");
  });

  it("takes the recovery kit in place of the password, and sends its code alone", async () => {
    await show(SERVER);
    await press("Move to a new server");
    await typeKit();
    expect(asked).toEqual([{ ask: "owner-kit", code: KIT.code, what: "move" }]);
  });

  it("says that a kit is not this installation's", async () => {
    server.answers["owner-kit"] = { ok: false, problem: "kit" };
    await show(SERVER);
    await press("Move to a new server");
    await typeKit();
    expect(alerts()).not.toBe("");
    expect(heading()).not.toBe("This server");
  });

  it("does not come back to the question once it was answered", async () => {
    await show(SERVER);
    await press("Move to a new server");
    await signIn();
    expect(window.history.state?.setup).toBeUndefined();
    await show({ ...HERE, job: "plan", stage: "working" });
    expect(text()).toContain("Checking this server");
    // Right after setup, the first backup comes before it.
    await show({ ...HERE, job: "plan", stage: "working", waits: true });
    expect(text()).toContain("still busy with something else.");
    await show({ ...HERE, job: "move", stage: "working", waits: true });
    expect(text()).toContain("still busy with something else.");
    await show(SERVER);
    expect(heading()).toBe("This server");
  });

  it("says why it asks again when what was planned was never begun", async () => {
    await show({ ...HERE, minutes: 35, stage: "plan" });
    server.answers.move = { ok: false, problem: "owner" };
    await press("Back up and take offline");
    expect(asked).toEqual([{ ask: "move" }]);
    for (const [state, open] of [
      [SERVER, "Move to a new server"],
      [MOVED, "Cancel the move"],
    ] as const) {
      await show({ ...state, problem: "owner" });
      expect(alerts()).toContain("Confirm it's you again.");
      await press(open);
      expect(heading()).toBe("Confirm it's you");
      await goBack();
      await show(state);
      expect(alerts()).toBe("");
    }
  });

  it("asks for a recovery kit before a move, and leaves the server as it is", async () => {
    await show({ ...HERE, job: "plan", problem: "no-kit", stage: "stopped" });
    expect(text()).toContain("There is no recovery kit yet");
    await press("Back");
    expect(asked).toEqual([{ ask: "home" }]);
  });

  it("goes back from the question with the browser's own Back", async () => {
    await show(SERVER);
    await press("Move to a new server");
    await goBack();
    expect(heading()).toBe("This server");
  });
});

describe("a new recovery kit", () => {
  const KIT_STAGE = {
    ...HERE,
    home: true,
    installed: true,
    job: "renew",
    place: "10.0.0.9/backups",
    stage: "kit",
  } as const;

  it("is made for an owner, and kept like the first one", async () => {
    await show(SERVER);
    await press("Make a new recovery kit");
    await signIn();
    expect(asked).toEqual([expect.objectContaining({ ask: "owner", what: "kit" })]);

    server.answers.kit = { kit: { byHand: [], number: 2, pdf: btoa("%PDF-") }, ok: true };
    await show(KIT_STAGE);
    expect(heading()).toBe("Save your new recovery kit");
    expect(steps()).toEqual([]);
    expect(text()).toContain("Kit 2. Your backups are kept on 10.0.0.9/backups.");
    expect(text()).toContain("Your old kit works until you finish.");
    await type("Last four characters on your copy", KIT.code.slice(-4));
    await press("Finish");
    expect(asked.at(-1)).toEqual({ ask: "kept", last: KIT.code.slice(-4) });

    await show({ ...KIT_STAGE, stage: "working" });
    expect(heading()).toBe("Turning on the new kit");
    await show({ ...SERVER, job: "renew" });
    expect(text()).toContain("The new kit works. Destroy the old one.");
  });

  it("takes the old one when setup was opened from the Dashboard, or the line on the server", async () => {
    await show({ ...SERVER, dashboard: true });
    await press("Make a new recovery kit");
    expect(heading()).toBe("Your recovery kit");
    expect(text()).toContain(SETUP_LINE);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    await press("Type it from paper");
    expect(text()).toContain(SETUP_LINE);
    await typeCode();
    expect(asked).toEqual([{ ask: "owner-kit", code: KIT.code, what: "kit" }]);

    // The rest is an owner's as before.
    await goBack();
    await goBack();
    await press("Move to a new server");
    expect(heading()).toBe("Confirm it's you");
    expect(text()).not.toContain(SETUP_LINE);
  });

  it("can be left alone, since the old one works", async () => {
    await show(KIT_STAGE);
    await press("Cancel");
    expect(asked.at(-1)).toEqual({ ask: "home" });
    await show({ ...KIT_STAGE, problem: "backups", stage: "stopped" });
    expect(text()).toContain("Check that the backup place is on.");
    await press("Try again");
    await press("Cancel");
    expect(asked.slice(-2)).toEqual([{ ask: "again" }, { ask: "home" }]);
  });

  it("is asked for after a restart, or left for another", async () => {
    await show({ ...KIT_STAGE, stage: "code" });
    expect(text()).toContain("Give it the new kit.");
    expect(steps()).toEqual([]);
    await press("Cancel");
    expect(asked).toEqual([{ ask: "home" }]);
  });
});

describe("another backup place", () => {
  /** Halfway from one place to the other, and whenever it can still be left as it is. */
  const HALFWAY = { ...HERE, installed: true, job: "place", place: "church-disk" } as const;
  const PLACE_STAGE = { ...HALFWAY, home: true } as const;
  const CHANGE = "Change the backup placeOr its user name and password";

  it("or another login for it, is an owner's to choose, and tried like the first one", async () => {
    await show(SERVER);
    await press(CHANGE);
    await signIn();
    expect(asked).toEqual([expect.objectContaining({ ask: "owner", what: "place" })]);

    server.answers.storage = { ok: true, storage: [{ address: "10.0.0.9", name: "church-nas" }] };
    server.answers.backups = { ok: false, problem: "already" };
    await show({ ...PLACE_STAGE, stage: "backups" });
    expect(heading()).toBe("Where should backups go?");
    expect(steps()).toEqual([]);
    expect(button("Skip for now")).toBeUndefined();
    await type("User name", "keeper");
    await type("Password", "maple");
    await press("Continue");
    expect(alerts()).toContain("Backups go to church-nas already");
    await press("Cancel");
    expect(asked.at(-1)).toEqual({ ask: "home" });
  });

  it("takes the old kit when setup was opened from the Dashboard", async () => {
    await show({ ...SERVER, dashboard: true });
    await press(CHANGE);
    expect(heading()).toBe("Your recovery kit");
    expect(text()).toContain(SETUP_LINE);
  });

  it("gets a new kit first, and says which one opens what", async () => {
    server.answers.kit = { kit: { byHand: [], number: 2, pdf: btoa("%PDF-") }, ok: true };
    await show({ ...PLACE_STAGE, change: "another", stage: "kit" });
    expect(heading()).toBe("Save your new recovery kit");
    expect(text()).toContain("Kit 2. Your backups are kept on church\u2011disk.");
    expect(text()).toContain("Keep your old kit too.");
    expect(button("Cancel")).toBeDefined();

    await show({ ...HALFWAY, change: "another", stage: "working", step: "backup-destination" });
    expect(heading()).toBe("Changing the backup place");
    expect(container.querySelector("li[aria-current=step]")?.textContent).toBe("Backups");
    const earlier = [
      { kit: 1, place: "church-nas/backups", until: "2026-12-26T18:00:00Z" },
      { place: "old-nas/backups", until: "2026-10-02T18:00:00Z" },
    ];
    await show({ ...SERVER, change: "another", earlier, job: "place" });
    expect(text()).toContain("Backups go to the new place");
    expect(text()).toContain(
      "Kit 1 opens the backups on church-nas/backups, made until December 26, 2026.",
    );
    expect(text()).toContain("Your two recovery records open the backups on old-nas/backups");
  });

  it("where only its login is new, takes the old kit's place", async () => {
    server.answers.kit = { kit: { byHand: [], number: 2, pdf: btoa("%PDF-") }, ok: true };
    await show({ ...PLACE_STAGE, change: "same", stage: "kit" });
    expect(text()).toContain("Your old kit works until you finish.");
    await show({ ...PLACE_STAGE, change: "same", stage: "working" });
    expect(text()).toContain("About a minute.");
    await show({ ...PLACE_STAGE, change: "same", stage: "working", waits: true });
    expect(text()).toContain("still busy with something else.");
    await show({ ...SERVER, change: "same", job: "place" });
    expect(text()).toContain("The new kit works. Destroy the old one.");
  });

  it("is told first by the one before, unless a person says that it is gone", async () => {
    await show({ ...PLACE_STAGE, change: "another", problem: "old-place", stage: "stopped" });
    expect(text()).toContain("The old backup place doesn't answer");
    await press("Try again");
    await press("It's gone for good");
    expect(asked).toEqual([{ ask: "again" }, { ask: "place-gone" }]);
    // Only for that: one that answers and takes no word has to be put right.
    await show({ ...PLACE_STAGE, change: "another", problem: "backups", stage: "stopped" });
    expect(button("It's gone for good")).toBeUndefined();
  });

  it("that isn't ready can be another one, and be left for later only when nothing is halfway", async () => {
    server.answers.storage = { ok: true, storage: [] };
    await show({ ...PLACE_STAGE, change: "another", problem: "place", stage: "stopped" });
    await press("Cancel");
    expect(asked.at(-1)).toEqual({ ask: "home" });
    await press("Choose another place");
    expect(heading()).toBe("Where should backups go?");
    await show({ ...HALFWAY, change: "another", problem: "backups", stage: "stopped" });
    expect(button("Try again")).toBeDefined();
    expect(button("Cancel")).toBeUndefined();
  });
});

describe("backups that were left for later", () => {
  it("are all that a server without any offers, to an owner alone: there is no kit", async () => {
    await show({ ...HERE, stage: "server" });
    expect(text()).not.toContain("Move to a new server");
    expect(text()).not.toContain("Make a new recovery kit");
    await press("Set up backups");
    expect(button("Use the recovery kit")).toBeUndefined();
    await signIn();
    expect(asked).toEqual([expect.objectContaining({ ask: "owner", what: "backups" })]);
  });

  it("get their place as in setup, without its steps", async () => {
    server.answers.storage = { ok: true, storage: [] };
    await show({ ...HERE, installed: true, stage: "backups" });
    expect(heading()).toBe("Where should backups go?");
    expect(steps()).toEqual([]);
    expect(button("Skip for now")).toBeUndefined();
    await press("Cancel");
    expect(asked.at(-1)).toEqual({ ask: "home" });

    await show({ ...HERE, installed: true, job: "install", stage: "working", step: "services" });
    expect(heading()).toBe("Setting up backups");
    expect(container.querySelector("li[aria-current=step]")?.textContent).toBe(
      "This server checked",
    );
    await show({ ...HERE, installed: true, place: "nas", stage: "kit" });
    expect(heading()).toBe("Save your recovery kit");
    expect(steps()).toEqual([]);
    expect(button("Cancel")).toBeUndefined();
    await show({ ...SERVER, job: "kit" });
    expect(text()).toContain("Backups are set up");
    expect(button("Move to a new server")).toBeDefined();
  });
});

describe("moving", () => {
  it("says what it means and how long it takes before anything stops", async () => {
    await show({ ...HERE, minutes: 35, stage: "plan" });
    expect(heading()).toBe("Move to a new server");
    expect(text()).toContain("goes offline, for about 35 minutes in all");
    await press("Cancel");
    await press("Back up and take offline");
    expect(asked).toEqual([{ ask: "home" }, { ask: "move" }]);
  });

  it.each([
    ["no-backups", "There are no backups yet"],
    ["unchecked", "The first backup isn't checked yet"],
    ["busy", "This server is still stopping"],
  ] as const)("cannot start yet: %s", async (problem, said) => {
    await show({ ...HERE, job: "plan", problem, stage: "stopped" });
    expect(text()).toContain(said);
    await press("Try again");
    await press("Back");
    expect(asked).toEqual([{ ask: "again" }, { ask: "home" }]);
  });

  it("shows how far it is", async () => {
    await show({ ...HERE, job: "move", minutes: 40, stage: "working", step: "move-check" });
    expect(heading()).toBe("Moving to a new server");
    expect(container.querySelector("li[aria-current=step]")?.textContent).toBe("Backup checked");
  });

  it("can be left alone while this server still runs, and only then", async () => {
    await show({ ...HERE, job: "move", problem: "server", stage: "stopped", step: "move-check" });
    expect(text()).toContain("This server runs as before.");
    expect(button("Back")).toBeDefined();
    await show({ ...HERE, job: "move", problem: "server", stage: "stopped", step: "move-offline" });
    expect(text()).not.toContain("This server runs as before.");
    expect(button("Back")).toBeUndefined();
    expect(button("Try again")).toBeDefined();
  });

  it("gives the line for the new server", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await show(MOVED);
    expect(heading()).toBe("Ready to move");
    expect(text()).toContain(SETUP_LINE);
    await act(async () => (labelled("Copy: the line for the new server") as HTMLElement).click());
    expect(writeText).toHaveBeenCalledWith(SETUP_LINE);
    expect(button("Copied")).toBeDefined();
    vi.unstubAllGlobals();
  });
});

describe("cancelling a move", () => {
  it("is for an owner as well", async () => {
    await show(MOVED);
    await press("Cancel the move");
    expect(heading()).toBe("Confirm it's you");
    await signIn();
    expect(asked).toEqual([
      { ask: "owner", email: "pat@example.org", password: "seven quiet lanterns", what: "cancel" },
    ]);
  });

  it("keeps no password on the screen for the next question", async () => {
    await show(SERVER);
    await press("Move to a new server");
    await type("Password", "seven quiet lanterns");
    await show(MOVED);
    await press("Cancel the move");
    expect(input("Password")?.value).toBe("");
  });

  it("is finished once this server is on its way back", async () => {
    await show({ ...HERE, job: "cancel", problem: "server", stage: "stopped" });
    expect(button("Back")).toBeDefined();
    await show({ ...HERE, job: "cancel", problem: "server", stage: "stopped", step: "services" });
    expect(button("Back")).toBeUndefined();
  });

  it("says so once it is done", async () => {
    await show({ ...SERVER, job: "cancel" });
    expect(text()).toContain("The move was cancelled");
  });
});

it("says which server took over, and since when", async () => {
  await show({ ...HERE, since: "2026-12-25T22:10:00Z", stage: "replaced" });
  expect(heading()).toBe("Another server took over");
  expect(text()).toContain("It has run church.local since ");
  expect(text()).toContain("This one stays off.");
});

it("brings the installation back from its kit, which the restore's own screens go on with", async () => {
  const replaced: SetupState = { ...HERE, since: "2026-12-25T22:10:00Z", stage: "replaced" };
  await show(replaced);
  await press("Bring it back here");
  expect(heading()).toBe("Your recovery kit");
  expect(steps()).toEqual(["Recovery kit", "Backup", "Web address", "Restoring"]);
  await press("Type it from paper");
  await typeCode();
  await type("Storage", "192.168.1.40");
  await type("Folder", "backups");
  await type("User name", "keeper");
  await type("Password", KIT.password);
  await press("Continue");
  expect(asked.at(-1)).toMatchObject({ ask: "find", code: KIT.code, server: "192.168.1.40" });
  await show({ ...replaced, job: "find", stage: "working" });
  const found = { ...replaced, backup: "2026-12-26T08:30:00Z", stage: "found" } as const;
  await show({ ...found, old: "stops" });
  expect(heading()).toBe("The other server is still running");
  await press("Restore anyway");
  expect(text()).toContain("The other server will stop.");
  await show({ ...found, old: "agreed" });
  expect(heading()).toBe("Found your backup");
  expect(text()).toContain("The other server will stop");
  await show({ ...found, old: "off" });
  expect(text()).toContain("The other server is off");
  await goBack();
  expect(heading()).toBe("Found your backup");
  await show({ ...found, job: "restore", problem: "server", stage: "stopped" });
  expect(text()).toContain("Your backup is fine. The other server can also go back on.");
  await show(replaced);
  expect(heading()).toBe("Another server took over");
});

describe("how far it is", () => {
  it("goes one way, from the first step to the last", () => {
    const moved = ["move-backup", "move-check", "move-offline"].map((step) => moveProgressAt(step));
    expect(moved.map(({ at }) => at)).toEqual([0, 1, 2]);
    expect(moved[0]).toEqual(moveProgressAt(undefined));
    expect(moveProgressAt("move-backup", 40).left).toBe("About 21 minutes.");
    expect(moveProgressAt("move-offline", 40).left).toBe("About 3 minutes.");

    const back = ["directories", "image", "data-services", "ingress", "backup-job", "publish"].map(
      (step) => cancelProgressAt(step),
    );
    expect(back.map(({ at }) => at)).toEqual([0, 0, 0, 1, 2, 2]);
    expect(back.map(({ percent }) => percent)).toEqual(
      back.map(({ percent }) => percent).toSorted((a, b) => a - b),
    );
    expect(back[0]?.left).toBe("About 4 minutes.");
  });
});
