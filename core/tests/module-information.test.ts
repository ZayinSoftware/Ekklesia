import { type ModuleManifest, parseModuleManifest } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import { CORE_SECURITY_AUDIT_ACTIONS } from "../src/audit/index.js";
import {
  agreedChanges,
  describeModule,
  INFORMATION_CHANGES,
  type InformationChange,
  MODULE_PEOPLE_PARTS,
  modulePeopleStatement,
  parseModuleOffer,
  reviewModulePeople,
} from "../src/modules/index.js";

// biome-ignore lint/suspicious/noExplicitAny: each test changes a manifest in one place.
type Draft = any;

const permission = (id: string) => ({
  id: `teams.${id}`,
  label: id,
  access: "read",
  baseline: "restricted",
  description: `See ${id}.`,
  protection: "internal",
});

/** An invented module that knows who is on a team, and sends a newsletter. */
const manifest = (): Draft => ({
  manifestVersion: 12,
  id: "teams",
  name: "Teams",
  version: "0.1.0",
  compatibility: { platform: ">=0.2.17 <0.3.0", moduleSdk: ">=0.2.17 <0.3.0" },
  database: { abi: 1 },
  dependencies: { modules: { required: { people: "^1.0.0" }, optional: {} } },
  entrypoints: { server: "./dist/server/index.js" },
  permissions: [permission("view"), permission("phone.view")],
  externalConnections: [
    {
      id: "example-mail",
      name: "Example Mail",
      purpose: "Sends the newsletter",
      receives: ["team"],
      countries: ["CH"],
      keeps: "30 days",
      optional: true,
    },
  ],
  dataReadableBy: [],
  content: [
    { id: "posts", name: "Posts", where: "Teams → Posts", notFor: "Anything about health" },
  ],
  data: {
    kinds: [
      {
        id: "team",
        name: "Team",
        dataClass: "personal",
        purpose: "So that everyone knows who serves",
        optional: true,
        readPermission: "teams.view",
        recordClass: "membership",
      },
    ],
    passesOn: ["people:name"],
    tasks: [
      { id: "see-team", name: "See a team", kinds: ["team"], effect: "show" },
      {
        id: "send-newsletter",
        name: "Send the newsletter",
        kinds: ["team"],
        effect: { service: "example-mail" },
      },
    ],
    subjects: [{ type: "person", is: "person-in-people" }],
    recordClasses: [
      {
        id: "membership",
        description: "Who is on which team.",
        basis: "operational",
        subjects: "single",
        children: false,
        deletionMode: "delete",
        retention: { defaultDays: 365, minimumDays: 30, maximumDays: null },
        tables: [
          {
            table: "teams_member",
            recordIdColumn: "id",
            about: [{ subject: "person", column: "person_id", kind: "team" }],
            columns: [{ column: "team_id", kind: "team", name: "Which team" }],
          },
        ],
      },
    ],
    aboutNobody: ["teams_team"],
    fields: [
      {
        id: "member.note",
        name: "Note",
        kind: "team",
        keyScope: "subject:person",
        storedIn: [{ table: "teams_member", column: "note" }],
      },
    ],
  },
});

function parsed(change: (draft: Draft) => void = () => undefined): ModuleManifest {
  const draft = manifest();
  change(draft);
  return parseModuleManifest(draft);
}

function statement(change?: (draft: Draft) => void) {
  const said = modulePeopleStatement(parsed(change));
  if (said === undefined) throw new Error("Expected it to say something.");
  return said;
}

/** What is new in an update, as `part id change`. */
const updated = (change: (draft: Draft) => void) => {
  const review = reviewModulePeople(statement(change), statement());
  return {
    changes: agreedChanges(review).map((one) => `${one.part} ${one.id} ${one.change}`),
    noticeChanges: review.noticeChanges,
  };
};

describe("what an update can't do quietly (ADR 0156 §8)", () => {
  it("says nothing when nothing is new, nor that it keeps something for less long", () => {
    expect(updated(() => undefined)).toEqual({ changes: [], noticeChanges: false });
    expect(
      updated(({ data }) => {
        data.recordClasses[0].retention = { defaultDays: 30, minimumDays: 0, maximumDays: 60 };
      }),
    ).toEqual({ changes: [], noticeChanges: false });
  });

  const kind = ({ data }: Draft) => data.kinds[0];
  const retention = ({ data }: Draft) => data.recordClasses[0].retention;
  const NOTICE = true;
  it.each<[string, (draft: Draft) => void, readonly string[], boolean?]>([
    [
      "a new kind",
      ({ data }) => {
        data.kinds.push({ ...data.kinds[0], id: "phone", name: "Phone number" });
        data.fields[0].kind = "phone";
      },
      ["kinds phone new"],
      NOTICE,
    ],
    [
      "another purpose",
      (draft) => {
        kind(draft).purpose = "So that we can plan";
      },
      ["kinds team purpose"],
      NOTICE,
    ],
    [
      "another class",
      (draft) => {
        kind(draft).dataClass = "sensitive";
        draft.permissions[0].protection = "sensitive";
        delete draft.data.recordClasses[0].tables[0].columns;
        draft.data.recordClasses[0].tables[0].about = [
          { subject: "person", field: "member.person", kind: "team" },
        ];
        draft.data.fields.push({
          id: "member.person",
          name: "Whose it is",
          kind: "team",
          keyScope: "subject:person",
          equalityLookup: true,
          storedIn: [{ table: "teams_member", column: "person", tokenColumn: "person_token" }],
        });
      },
      // Its link and its columns may not stand readable any more.
      ["kinds team class", "readable teams_member.team_id ended"],
    ],
    [
      "another permission for reading",
      (draft) => {
        kind(draft).readPermission = "teams.phone.view";
      },
      ["kinds team permission"],
    ],
    [
      "a kind the person can't leave out any more",
      (draft) => {
        kind(draft).optional = false;
      },
      ["kinds team required"],
    ],
    [
      "a copy of another module's",
      (draft) => {
        kind(draft).copyOf = "people:name";
      },
      ["kinds team copy"],
    ],
    [
      "a longer period",
      (draft) => {
        retention(draft).defaultDays = 400;
      },
      ["kinds team period"],
    ],
    [
      "a history that is kept longer",
      ({ data }) => {
        data.kinds[0].recordedLike = "sensitive";
      },
      ["kinds team history"],
    ],
    [
      "a period without an end",
      (draft) => {
        retention(draft).defaultDays = null;
      },
      ["kinds team period"],
    ],
    [
      "a longer shortest period",
      (draft) => {
        retention(draft).minimumDays = 90;
      },
      ["kinds team period"],
    ],
    // Another module isn't a recipient: none of these three changes the privacy notice.
    [
      "another module's kind",
      ({ data }) => data.passesOn.push("people:email"),
      ["passesOn people:email new"],
    ],
    [
      "another module's kind that it no longer shows",
      ({ data }) => {
        data.passesOn = [];
      },
      ["passesOn people:name ended"],
    ],
    [
      "one of another module's kinds in place of another",
      ({ data }) => {
        data.passesOn = ["people:email"];
      },
      ["passesOn people:email new", "passesOn people:name ended"],
    ],
    [
      "another module's kind that is now sent to a service in place of another",
      ({ data, externalConnections }) => {
        data.passesOn = ["people:email"];
        externalConnections[0].receives.push("people:email");
        data.tasks[1].kinds.push("people:email");
      },
      [
        "passesOn people:email new",
        "passesOn people:name ended",
        "tasks send-newsletter kinds",
        "services example-mail receives",
      ],
      NOTICE,
    ],
    [
      "a task that gives a kind to another module",
      ({ data }) =>
        data.tasks.push({ id: "tell", name: "Tell", kinds: ["team"], effect: "module" }),
      ["tasks tell new"],
    ],
    [
      "a new task",
      ({ data }) =>
        data.tasks.push({ id: "print-team", name: "Print", kinds: ["team"], effect: "print" }),
      ["tasks print-team new"],
    ],
    [
      "another effect",
      ({ data }) => {
        data.tasks[0].effect = "export";
      },
      ["tasks see-team effect"],
    ],
    [
      "a new service, though it gets nothing about anybody",
      ({ externalConnections }) =>
        externalConnections.push({
          id: "maps",
          name: "Maps",
          purpose: "Shows where",
          receives: [],
        }),
      ["services maps new"],
    ],
    [
      "more kinds in one task, and a service that receives more",
      ({ data, externalConnections }) => {
        externalConnections[0].receives.push("people:name");
        data.tasks[1].kinds.push("people:name");
      },
      ["tasks send-newsletter kinds", "services example-mail receives"],
      NOTICE,
    ],
    [
      "a service that receives less",
      ({ data, externalConnections }) => {
        externalConnections[0].receives = [];
        data.tasks.pop();
      },
      ["tasks send-newsletter ended", "services example-mail receives"],
      NOTICE,
    ],
    [
      "a service under another name",
      ({ externalConnections }) => {
        externalConnections[0].name = "Other Mail";
      },
      ["services example-mail terms"],
      NOTICE,
    ],
    [
      "a service that it no longer connects to",
      ({ data, externalConnections }) => {
        externalConnections.pop();
        data.tasks.pop();
      },
      ["tasks send-newsletter ended", "services example-mail ended"],
      NOTICE,
    ],
    [
      "a kind that it no longer keeps",
      (draft) => {
        draft.data = { passesOn: ["people:name"], tasks: [] };
        draft.externalConnections[0].receives = [];
      },
      [
        "kinds team ended",
        "tasks see-team ended",
        "tasks send-newsletter ended",
        "services example-mail receives",
        "readable teams_member.team_id ended",
        "aboutNobody teams_team ended",
      ],
      NOTICE,
    ],
    ["content that is gone", ({ content }) => content.pop(), ["content posts ended"]],
    [
      "a service that the module now needs",
      ({ externalConnections }) => {
        externalConnections[0].optional = false;
      },
      ["services example-mail required"],
    ],
    [
      "a service in another country, or that keeps it for longer",
      ({ externalConnections }) => {
        externalConnections[0].countries = ["CH", "US"];
        externalConnections[0].keeps = "unknown";
      },
      ["services example-mail terms"],
      NOTICE,
    ],
    [
      "more that is searched",
      ({ data }) => {
        data.fields[0].search = true;
      },
      ["searched member.note new"],
    ],
    [
      "more that stands readable",
      ({ data }) =>
        data.recordClasses[0].tables[0].columns.push({
          column: "since",
          kind: "team",
          name: "Since",
        }),
      ["readable teams_member.since new"],
    ],
    [
      "a field that asks to stand readable",
      ({ data }) => {
        data.encryptionExceptions = [
          {
            field: "member.note",
            required: false,
            reason: "So that notes can be sorted by the database.",
            risk: "A stolen backup would show every note.",
            controls: "Only people who lead a team can write one.",
          },
        ];
      },
      ["readable member.note new"],
    ],
    [
      "another place where people can appear",
      ({ content }) =>
        content.push({ id: "photos", name: "Photos", where: "Teams → Photos", notFor: "Children" }),
      ["content photos new"],
    ],
    [
      "the same content in another place",
      ({ content }) => {
        content[0].where = "Teams → Public page";
      },
      ["content posts where"],
    ],
    [
      "a table that it says is about nobody",
      ({ data }) => data.aboutNobody.push("teams_log"),
      ["aboutNobody teams_log new"],
    ],
  ])("shows %s", (_what, change, changes, noticeChanges = false) => {
    expect(updated(change)).toEqual({ changes, noticeChanges });
  });
});

describe("what an update drops", () => {
  it("is shown for every part that it can say something in, by its id and name", () => {
    const silent = statement((draft) => {
      draft.content = [];
      draft.data = undefined;
      draft.externalConnections = [];
    });
    const before = statement((draft) => {
      draft.data.fields[0].search = true;
    });
    const { ended } = reviewModulePeople(silent, before);
    expect(new Set(ended.map(({ part }) => part))).toEqual(new Set(MODULE_PEOPLE_PARTS));
    expect(ended).toContainEqual({
      changes: ["ended"],
      id: "member.note",
      name: "Note",
      part: "searched",
    });
  });
});

describe("a service that never got anything about people", () => {
  const maps = (more: object = {}) => ({
    id: "maps",
    name: "Maps",
    purpose: "Shows where",
    receives: [],
    ...more,
  });
  const review = (after: readonly object[]) =>
    reviewModulePeople(
      statement((draft) => {
        draft.externalConnections.push(...after);
      }),
      statement((draft) => {
        draft.externalConnections.push(maps());
      }),
    );

  it("is shown when it changes or goes, and asks nothing of the privacy notice", () => {
    const changed = review([maps({ purpose: "Shows the way" })]);
    expect(agreedChanges(changed)).toEqual([{ change: "terms", id: "maps", part: "services" }]);
    const gone = review([]);
    expect(gone.ended).toEqual([
      { changes: ["ended"], id: "maps", name: "Maps", part: "services" },
    ]);
    expect(agreedChanges(gone)).toEqual([{ change: "ended", id: "maps", part: "services" }]);
    expect([changed.noticeChanges, gone.noticeChanges]).toEqual([false, false]);
  });
});

describe("what a module says about people", () => {
  it("has a word in the audit for each part of it, and each change", () => {
    const { metadata } = CORE_SECURITY_AUDIT_ACTIONS["module.change.people"];
    expect(metadata.part).toEqual({ kind: "enum", values: MODULE_PEOPLE_PARTS });
    expect(metadata.change).toEqual({ kind: "enum", values: INFORMATION_CHANGES });
  });

  it("is all new where there was none, or where the version before didn't say anything", () => {
    const review = reviewModulePeople(statement());
    expect(
      agreedChanges(review).every(({ change }: { change: InformationChange }) => change === "new"),
    ).toBe(true);
    expect(agreedChanges(review).map(({ id, part }) => `${part} ${id}`)).toEqual([
      "kinds team",
      "passesOn people:name",
      "tasks see-team",
      "tasks send-newsletter",
      "services example-mail",
      "readable teams_member.team_id",
      "content posts",
      "aboutNobody teams_team",
    ]);
    expect(review.kinds[0]).toEqual({
      changes: ["new"],
      dataClass: "personal",
      days: 365,
      id: "team",
      name: "Team",
      optional: true,
      permission: "teams.view",
      purpose: "So that everyone knows who serves",
    });
    expect(review.noticeChanges).toBe(true);
  });

  it("says all that a search hit says: also that somebody has such a record", () => {
    const search = (draft: Draft) => {
      const { data } = draft;
      data.fields[0].search = true;
      data.tasks[0].kinds = ["team", "phone"];
      data.kinds.push({ ...data.kinds[0], id: "phone", name: "Phone number" });
      data.fields[0].kind = "phone";
    };
    const review = reviewModulePeople(statement(search));
    expect(review.searched).toEqual([
      { changes: ["new"], id: "member.note", kinds: ["phone", "team"], name: "Note" },
    ]);
    expect(review.children).toBe(false);

    // The same field, but a hit now says something else about somebody too.
    const before = statement((draft) => {
      search(draft);
      draft.data.fields[0].kind = "team";
      draft.data.kinds.pop();
      draft.data.tasks[0].kinds = ["team"];
    });
    expect(reviewModulePeople(statement(search), before).searched[0]?.changes).toEqual(["kinds"]);
  });

  it("tells one that keeps nothing about people from an older one that doesn't say", () => {
    const silent = statement((draft) => {
      draft.data = undefined;
      draft.externalConnections = [];
    });
    expect(reviewModulePeople(silent)).toMatchObject({ kinds: [], noticeChanges: false });
    const older = parsed((draft) => {
      draft.manifestVersion = 11;
      draft.externalConnections = [];
      delete draft.content;
      delete draft.data;
    });
    expect(modulePeopleStatement(older)).toBeUndefined();
    expect(describeModule(older, "any")).not.toHaveProperty("people");
  });

  it("goes along in an offer, and is read under the manifest's own rules", () => {
    const offer = {
      format: 1,
      migrations: [],
      module: describeModule(parsed(), "any"),
      prerelease: false,
      replaces: null,
      repository: "https://github.com/example-org/teams",
      returns: [],
      sha256: "ab".repeat(32),
    };
    const read = parseModuleOffer(JSON.stringify(offer));
    expect(read?.module.people).toEqual(statement());
    const broken: Draft = structuredClone(offer);
    broken.module.people.data.kinds[0].dataClass = "harmless";
    expect(parseModuleOffer(JSON.stringify(broken))).toBeUndefined();
    const more: Draft = structuredClone(offer);
    more.module.people.surprise = true;
    expect(parseModuleOffer(JSON.stringify(more))).toBeUndefined();
  });
});
