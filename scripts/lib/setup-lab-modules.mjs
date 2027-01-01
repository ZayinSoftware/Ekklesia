import { randomUUID } from "node:crypto";
import process from "node:process";
import { isDeepStrictEqual } from "node:util";

/**
 * What a person keeps in the published modules, and finds there again (scripts/test-setup-servers.sh, `back`):
 *
 *   node setup-lab-modules.mjs <the Dashboard's address> <what to add> [what is there already ...]
 *
 * Each module has exactly what is named, and gets the new one as well. This signs in as the owner and asks
 * what the Dashboard asks, through the installation's own proxy. LAB_OWNER_PASSWORD is the owner's.
 */
const [address, added, ...there] = process.argv.slice(2);
let cookie = "";

async function ask(method, path, body) {
  const response = await fetch(address + path, {
    body: body && JSON.stringify(body),
    headers: {
      origin: address,
      ...(cookie && { cookie }),
      ...(body && { "content-type": "application/json" }),
    },
    method,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 200)}`);
  return { answer: JSON.parse(text), headers: response.headers };
}

/** Where each module keeps them, how one is added there, and how the module says which it has. */
const modules = {
  announcements: {
    make: (title) => ({
      content: {
        layout: "beside",
        link: "",
        message: "Hello",
        pictureId: null,
        showFrom: null,
        showUntil: null,
        title,
      },
      id: randomUUID(),
    }),
    names: ({ announcements }) => announcements.map(({ work }) => work.draft.title),
    path: "/items",
  },
  calendar: {
    make: (name) => ({
      fields: {
        date: "2030-01-06",
        details: "",
        name,
        place: "Hall",
        rule: null,
        time: { allDay: false, minutes: 60, start: "10:00" },
        visibility: "internal",
      },
      id: randomUUID(),
    }),
    names: ({ drafts }) => drafts.map(({ fields }) => fields.name),
    path: "/drafts",
  },
  signage: {
    make: (name) => ({ name }),
    names: ({ folders }) => folders.map(({ name }) => name),
    path: "/image-folders",
  },
};

const owner = { email: "pat@example.org", password: process.env.LAB_OWNER_PASSWORD };
cookie = (await ask("POST", "/api/auth/sign-in/email", owner)).headers
  .getSetCookie()
  .map((value) => value.split(";")[0])
  .join("; ");

for (const [id, { make, names, path }] of Object.entries(modules)) {
  const at = `/api/v1/modules/${id}${path}`;
  const finds = async (expected) => {
    const found = names((await ask("GET", at)).answer).sort();
    if (!isDeepStrictEqual(found, expected.sort())) {
      throw new Error(`${id} has ${found.join(", ") || "nothing"}, not ${expected.join(", ")}`);
    }
  };
  await finds([...there]);
  await ask("POST", at, make(added));
  await finds([...there, added]);
  console.log(`${id} has ${[...there, added].join(", ")}`);
}
