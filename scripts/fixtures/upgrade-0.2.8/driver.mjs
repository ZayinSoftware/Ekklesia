// Drives the released 0.2.8 API to create the upgrade fixture's data (generate.sh runs it inside the
// 0.2.8 image). Everything here goes through 0.2.8's own HTTP routes, exactly as its Dashboard and its
// displays do. It prints what it created as JSON on standard output, and progress on standard error.
//
// Every password and name is a synthetic, test-only value.

const BASE = "http://api:3000";
const ORIGIN = BASE;

function log(message) {
  process.stderr.write(`     ${message}\n`);
}

/** One HTTP client with its own cookies: an account's browser, or a display. */
class Client {
  constructor(name) {
    this.name = name;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([key, value]) => `${key}=${value}`).join("; ");
  }

  async request(method, path, body, { expect = [200, 201, 204], retries = 8 } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const headers = { Origin: ORIGIN };
      if (this.cookies.size > 0) headers.Cookie = this.cookieHeader();
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const response = await fetch(`${BASE}${path}`, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
        method,
        redirect: "manual",
      });
      for (const line of response.headers.getSetCookie()) {
        const [pair, ...attributes] = line.split(";");
        const index = pair.indexOf("=");
        const key = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        const expired = attributes.some((attribute) => /max-age=0\b/iu.test(attribute.trim()));
        if (expired || value === "") this.cookies.delete(key);
        else this.cookies.set(key, value);
      }
      const text = await response.text();
      // Better Auth's in-memory sign-in limiter: wait it out, as a person would.
      if (response.status === 429 && attempt < retries) {
        log(`${this.name}: rate limited on ${path}; waiting`);
        await new Promise((resolve) => setTimeout(resolve, 11_000));
        continue;
      }
      if (!expect.includes(response.status)) {
        throw new Error(
          `${this.name} ${method} ${path} -> ${response.status} ${text.slice(0, 300)}`,
        );
      }
      return text === "" ? undefined : JSON.parse(text);
    }
  }
}

const SESSION_COOKIE = "better-auth.session_token";

const accounts = {
  owner: {
    email: "owner@upgrade-fixture.test",
    password: "Owner passphrase for the 0.2.8 fixture",
    name: "Fixture Owner",
  },
  formerOwner: {
    email: "former-owner@upgrade-fixture.test",
    password: "Former owner passphrase 0.2.8",
    name: "Former Owner",
  },
  // The legacy 8-character minimum 0.2.8 accepted.
  member: { email: "member@upgrade-fixture.test", password: "Pw0208ab", name: "Plain Member" },
  editor: {
    email: "signage-editor@upgrade-fixture.test",
    password: "Signage editor passphrase 0.2.8",
    name: "Signage Editor",
  },
  deviceManager: {
    email: "device-manager@upgrade-fixture.test",
    password: "Device manager passphrase 0.2.8",
    name: "Device Manager",
  },
  relationship: {
    email: "relationship@upgrade-fixture.test",
    password: "Relationship passphrase 0.2.8",
    name: "Relationship Viewer",
  },
  expired: {
    email: "expired-grant@upgrade-fixture.test",
    password: "Expired grant passphrase 0.2.8",
    name: "Expired Grant",
  },
  revoked: {
    email: "revoked-grant@upgrade-fixture.test",
    password: "Revoked grant passphrase 0.2.8",
    name: "Revoked Grant",
  },
};

const clients = Object.fromEntries(Object.keys(accounts).map((key) => [key, new Client(key)]));

async function signIn(key) {
  const { email, password } = accounts[key];
  await clients[key].request("POST", "/api/auth/sign-in/email", { email, password });
}

/** Follows the verification link 0.2.8 emailed to this account, exactly as its owner would. */
async function verify(key) {
  const { email } = accounts[key];
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const messages = await (await fetch("http://mail:8025/")).json();
    const message = messages.find((entry) => entry.to.includes(email));
    if (message) {
      // Undo quoted-printable soft breaks and escapes before reading the link.
      const text = message.data.replace(/=\r?\n/gu, "").replace(/=3D/giu, "=");
      const link = text.match(/https?:\/\/api:3000\/api\/auth\/verify-email\?[^\s"<>]+/u)?.[0];
      if (!link) throw new Error(`no verification link for ${key}`);
      const url = new URL(link.replace(/&amp;/gu, "&"));
      await clients[key].request("GET", `${url.pathname}${url.search}`, undefined, {
        expect: [200, 302, 307],
      });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`no verification email for ${key}`);
}

async function principal(key) {
  const body = await clients[key].request("GET", "/api/v1/principal");
  return body;
}

const created = { accounts: {}, grants: [], devices: {}, signage: {}, sessions: {}, settings: {} };

// --- Accounts -------------------------------------------------------------------------------------
await signIn("owner");
const ownerPrincipal = await principal("owner");
created.accounts.owner = {
  ...accounts.owner,
  userId: ownerPrincipal.principal?.userId ?? ownerPrincipal.userId,
};
for (const key of Object.keys(accounts)) {
  if (key === "owner") continue;
  const { email, password, name } = accounts[key];
  await clients[key].request("POST", "/api/auth/sign-up/email", { email, password, name });
  await verify(key);
  if (!clients[key].cookies.has(SESSION_COOKIE)) await signIn(key);
  const body = await principal(key);
  created.accounts[key] = { ...accounts[key], userId: body.principal?.userId ?? body.userId };
  log(`account ${key} ${created.accounts[key].userId}`);
}

// --- Explicit grants (the owner, through /api/v1/grants) -----------------------------------------
async function grant(subject, permission, extra = {}) {
  const body = await clients.owner.request("POST", "/api/v1/grants", {
    permission,
    subjectUserId: created.accounts[subject].userId,
    ...extra,
  });
  const record = { id: body.grant.id, subject, permission, ...extra, source: "explicit" };
  created.grants.push(record);
  log(`grant ${permission} -> ${subject}${extra.scope ? ` (scope ${extra.scope})` : ""}`);
  return record;
}
for (const permission of [
  "signage.view",
  "signage.timelines.manage",
  "signage.playback.control",
  "signage.displays.manage",
]) {
  await grant("editor", permission);
}
await grant("editor", "signage.assets.manage", { expiresAt: "2099-01-01T00:00:00.000Z" });
await grant("deviceManager", "core.devices.manage");
const toRevoke = await grant("revoked", "signage.view");
await clients.owner.request("POST", `/api/v1/grants/${toRevoke.id}/revoke`, {});
toRevoke.revoked = true;
log("revoked the revoked-grant account's grant");

// --- Module configuration, navigation, preferences -----------------------------------------------
await clients.owner.request("PUT", "/api/v1/module-configuration/signage", {
  values: { timezone: "Europe/London", crossfadeMilliseconds: 750 },
});
const group = await clients.owner.request("POST", "/api/v1/dashboard/navigation/groups", {
  label: "Worship",
});
await clients.owner.request("PUT", "/api/v1/dashboard/navigation/placements/signage", {
  groupId: group.id,
  order: 0,
});
created.navigationGroup = group;
await clients.member.request("PATCH", "/api/v1/account/preferences", { appearance: "dark" });
// An explicit lifecycle decision, so the module state table holds a row (Signage stays enabled).
await clients.owner.request("PUT", "/api/v1/module-lifecycle/signage/enabled", { enabled: true });

// --- Signage content (the editor, through Signage's own routes) ----------------------------------
const timeline = await clients.editor.request("POST", "/api/v1/modules/signage/timelines", {
  name: "Upgrade fixture timeline",
  description: "Created by the 0.2.8 upgrade fixture generator.",
});
const channelGroup = await clients.editor.request(
  "POST",
  "/api/v1/modules/signage/channel-groups",
  {
    name: "Main hall",
  },
);
const groupId = channelGroup.id ?? channelGroup.group?.id;
await clients.editor.request("POST", `/api/v1/modules/signage/playback/${groupId}/activate`, {
  timelineId: timeline.id ?? timeline.timeline?.id,
});
created.signage = { timelineId: timeline.id ?? timeline.timeline?.id, channelGroupId: groupId };

// --- Displays: pairing exactly as a screen and an administrator do --------------------------------
async function pair(key, deviceName) {
  const display = new Client(key);
  const request = await display.request("POST", "/api/v1/device-pairing/requests", {
    moduleId: "signage",
  });
  await clients.owner.request("POST", "/api/v1/device-pairing/lookups", { code: request.code });
  await clients.owner.request("POST", "/api/v1/device-pairing/approvals", {
    code: request.code,
    deviceName,
  });
  const claim = await display.request("POST", "/api/v1/device-pairing/claims", {});
  if (claim.status !== "paired") throw new Error(`${key} was not paired: ${JSON.stringify(claim)}`);
  const self = await display.request("GET", "/api/v1/device-pairing/self");
  const listed = await clients.owner.request("GET", "/api/v1/devices");
  const device = (listed.devices ?? listed).find((entry) => entry.name === deviceName);
  if (!device) throw new Error(`${deviceName} is not in the device list`);
  return { display, self, deviceId: device.id, listed: device };
}
const foyer = await pair("foyer", "Foyer screen");
const viewer = await foyer.display.request("POST", "/api/v1/modules/signage/viewers/session", {
  viewerKey: "upgrade-fixture-foyer",
});
const displayState = await foyer.display.request(
  "GET",
  `/api/v1/modules/signage/viewers/${viewer.viewerId}/display-state`,
);
created.devices.foyer = {
  deviceId: foyer.deviceId,
  listed: foyer.listed,
  deviceName: "Foyer screen",
  self: foyer.self,
  sessionCookie: foyer.display.cookies.get("ekklesia_device_session"),
  viewer,
  displayState,
};
const lobby = await pair("lobby", "Old lobby screen");
await clients.owner.request("POST", `/api/v1/devices/${lobby.deviceId}/revoke`, {});
created.devices.lobby = {
  deviceId: lobby.deviceId,
  deviceName: "Old lobby screen",
  self: lobby.self,
  sessionCookie: lobby.display.cookies.get("ekklesia_device_session"),
  revoked: true,
};
log("paired the foyer display and revoked the lobby display");

// --- What each account sees, as 0.2.8 answers it --------------------------------------------------
for (const key of Object.keys(accounts)) {
  created.settings[key] = await clients[key].request(
    "GET",
    "/api/v1/dashboard/settings",
    undefined,
    {
      expect: [200, 403],
    },
  );
}
created.ownerNavigation = await clients.owner.request("GET", "/api/v1/dashboard/navigation");
created.memberAccount = await clients.member.request("GET", "/api/v1/account");

// --- Live sessions, last, so they are the newest -------------------------------------------------
for (const key of ["owner", "member", "editor"]) {
  created.sessions[key] = clients[key].cookies.get(SESSION_COOKIE);
}

process.stdout.write(`${JSON.stringify(created)}\n`);
