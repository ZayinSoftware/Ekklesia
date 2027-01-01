import { describe, expect, it } from "vitest";
import { changeRequest, createUnansweredChanges } from "../src/unanswered-changes.js";

/** What this page sent and got no answer to while the server was away (ADR 0152 §10). */

const EVENT = "POST /api/v1/modules/calendar/events";
const NAME = "PUT /api/v1/installation/settings/name";

function changes() {
  const store = createUnansweredChanges();
  const told: string[] = [];
  store.subscribe(() => told.push(store.state()));
  return { store, told };
}

describe("a change that got no answer", () => {
  it("isn't known to be saved until its page says so", () => {
    const { store, told } = changes();
    store.unanswered(NAME);
    store.claim(NAME)?.settle(true);
    expect(store.state()).toBe("saved");
    store.seen();
    expect(told).toEqual(["unsaved", "trying", "saved", "none"]);
  });

  it("is one of its own, with others at the same address", () => {
    const { store } = changes();
    store.unanswered(NAME);
    store.unanswered(NAME);
    const one = store.claim(NAME);
    expect(store.state()).toBe("unsaved");
    one?.settle(true);
    // Twice says no more than once: the other one is still open.
    one?.settle(true);
    expect(store.state()).toBe("unsaved");
    const other = store.claim(NAME);
    expect(store.claim(NAME)).toBeUndefined();
    expect(store.state()).toBe("trying");
    other?.settle(true);
    expect(store.state()).toBe("saved");
  });

  it.each([
    ["the last one", [true, false]],
    ["the first one", [false, true]],
  ])("is never called saved when %s isn't", (_, ends) => {
    const { store } = changes();
    store.unanswered(EVENT);
    store.unanswered(NAME);
    const both = [store.claim(EVENT), store.claim(NAME)];
    ends.forEach((saved, index) => {
      expect(store.state()).toBe("trying");
      both[index]?.settle(saved);
    });
    expect(store.state()).toBe("none");
    // That is over with them.
    store.unanswered(NAME);
    store.claim(NAME)?.settle(true);
    expect(store.state()).toBe("saved");
    // A new one makes "saved" untrue at once.
    store.unanswered(NAME);
    expect(store.state()).toBe("unsaved");
  });

  it("is left alone when its page takes care of it, and given up when the page is left", () => {
    const { store } = changes();
    expect(store.claim(NAME)).toBeUndefined();
    store.unanswered(NAME);
    const name = store.claim(NAME);
    store.unanswered(EVENT);
    expect(store.state()).toBe("unsaved");
    store.forget();
    expect(store.state()).toBe("trying");
    name?.settle(true);
    // Nobody knows of the one that was given up.
    expect(store.state()).toBe("none");
  });
});

describe("what counts as one", () => {
  const address = (path: string) => `https://api.example.test${path}`;
  it.each([
    ["put", "/api/v1/installation/settings/name", NAME],
    ["POST", "/api/v1/modules/calendar/events?draft=1", EVENT],
    ["DELETE", "/api/v1/roles/r1", "DELETE /api/v1/roles/r1"],
    ["PATCH", "/api/v1/account/preferences", "PATCH /api/v1/account/preferences"],
    ["POST", "/api/v1/accounts/u1/deactivate", "POST /api/v1/accounts/u1/deactivate"],
  ])("%s %s", (method, path, request) => {
    expect(changeRequest(method, address(path))).toBe(request);
  });
  it.each([
    [undefined, "/api/v1/roles"],
    ["get", "/api/v1/modules/calendar/events"],
    ["HEAD", "/api/v1/roles"],
    // Nothing anyone typed is lost with these.
    ["POST", "/api/auth/sign-in/email"],
    ["POST", "/api/v1/accounts/directory"],
    ["POST", "/api/v1/accounts/display-names"],
    ["POST", "/api/v1/accounts/lookup"],
    ["POST", "/api/v1/installation/mail/test"],
    ["POST", "/api/v1/installation/setup"],
    ["POST", "/api/v1/module-installer/changes"],
    ["POST", "/api/v1/platform-update/plan"],
  ])("not %s %s", (method, path) => {
    expect(changeRequest(method, address(path))).toBeUndefined();
  });
});
