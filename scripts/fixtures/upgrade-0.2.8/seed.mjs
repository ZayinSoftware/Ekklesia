// The part of the upgrade fixture no 0.2.8 HTTP route can make, made by 0.2.8's own authorization
// store (generate.sh runs this inside the 0.2.8 image, with the API stopped):
//
//   - a platform owner who was revoked (granted, then revoked, by the store's own owner functions);
//   - a relationship grant, which only a module's business logic creates;
//   - a scoped grant (0.2.8's grants API takes no scope);
//   - a grant that has expired.
//
// It then asks 0.2.8's own evaluator for every account's, every display's, and the anonymous
// principal's decision on every Core and Signage permission, so the upgrade test can require the
// code under test to decide exactly the same. Reads the driver's JSON on standard input and writes
// the fixture description on standard output.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const core = "/opt/ekklesia/core";
const requireFromCore = createRequire(`${core}/package.json`);
const { Pool } = requireFromCore("pg");
// The same contracts package 0.2.8 Core is linked against.
const contracts = await import("/opt/ekklesia/packages/contracts/dist/index.js");
const authorization = await import(`${core}/dist/authorization/index.js`);
const devices = await import(`${core}/dist/devices/index.js`);

const driver = JSON.parse(readFileSync(0, "utf8"));
const databaseUrl = process.env.DATABASE_URL;
const handle = authorization.createAuthorizationDrizzleDatabase(databaseUrl);
const store = authorization.createAuthorizationStore(handle.db);
const pool = new Pool({ connectionString: databaseUrl });
const deviceStore = devices.createDeviceStore(devices.createDeviceDrizzleView(pool));
const userId = (key) => contracts.parseEkklesiaUserId(driver.accounts[key].userId);

// A platform owner, then not.
await store.grantPlatformOwner(userId("formerOwner"), contracts.SYSTEM_ACTOR);
await store.revokePlatformOwner(userId("formerOwner"), contracts.SYSTEM_ACTOR);

// A relationship grant, as a module's own business logic records one.
const relationship = await store.createGrant({
  actor: contracts.SYSTEM_ACTOR,
  permission: contracts.parsePermissionId("signage.view"),
  sourceKind: "relationship",
  sourceRef: "signage:viewer-team",
  userId: userId("relationship"),
});
driver.grants.push({
  id: relationship.id,
  subject: "relationship",
  permission: "signage.view",
  source: "relationship",
  sourceRef: "signage:viewer-team",
});

// A scoped grant: 0.2.8's HTTP API grants unscoped only, so the store makes it, as a module would.
const scoped = await store.createGrant({
  actor: contracts.SYSTEM_ACTOR,
  permission: contracts.parsePermissionId("signage.view"),
  scope: contracts.parseAuthorizationScope("channel-group:main-hall"),
  sourceKind: "explicit",
  userId: userId("member"),
});
driver.grants.push({
  id: scoped.id,
  subject: "member",
  permission: "signage.view",
  scope: "channel-group:main-hall",
  source: "explicit",
});

// A grant that expires two seconds from now, then has.
const expiring = await store.createGrant({
  actor: contracts.SYSTEM_ACTOR,
  expiresAt: new Date(Date.now() + 2_000),
  permission: contracts.parsePermissionId("signage.view"),
  sourceKind: "explicit",
  userId: userId("expired"),
});
driver.grants.push({
  id: expiring.id,
  subject: "expired",
  permission: "signage.view",
  source: "explicit",
  expired: true,
});
await new Promise((resolve) => setTimeout(resolve, 3_000));

// 0.2.8's own decisions, from its own evaluator over this database.
const evaluator = authorization.createAuthorizationEvaluator({
  devices: deviceStore,
  grants: store,
  platformOwners: store,
});
const signageManifest = JSON.parse(readFileSync("/modules/signage/ekklesia.module.json", "utf8"));
const permissions = [
  ...authorization.CORE_PERMISSION_DECLARATIONS.map(({ id, baseline }) => ({ id, baseline })),
  ...signageManifest.permissions.map(({ id, baseline }) => ({ id, baseline })),
];
const principals = [
  ...Object.keys(driver.accounts).map((key) => ({
    key,
    principal: contracts.createAuthenticatedPrincipal(driver.accounts[key].userId),
  })),
  ...Object.entries(driver.devices).map(([key, device]) => ({
    key: `device:${key}`,
    principal: contracts.createDevicePrincipal(device.deviceId),
  })),
  { key: "anonymous", principal: contracts.ANONYMOUS_PRINCIPAL },
];
const decisions = [];
for (const { key, principal } of principals) {
  for (const { id, baseline } of permissions) {
    const unscoped = await evaluator.authorize({ baseline, permission: id, principal });
    decisions.push({ principal: key, permission: id, baseline, allowed: unscoped.allowed });
  }
  // The one scoped grant: decided at its scope and at another.
  for (const scope of ["channel-group:main-hall", "channel-group:elsewhere"]) {
    const scoped = await evaluator.authorize({
      baseline: "restricted",
      permission: "signage.view",
      principal,
      scope,
    });
    decisions.push({
      principal: key,
      permission: "signage.view",
      baseline: "restricted",
      scope,
      allowed: scoped.allowed,
    });
  }
}

// The stored facts the test compares directly in PostgreSQL.
const sessions = {};
for (const [key, cookie] of Object.entries(driver.sessions)) {
  const token = decodeURIComponent(cookie).split(".")[0];
  const row = await pool.query("select expires_at from ekklesia_core_session where token = $1", [
    token,
  ]);
  sessions[key] = { cookieValue: cookie, token, expiresAt: row.rows[0]?.expires_at?.toISOString() };
}
const tables = {};
const tableNames = await pool.query(
  "select schemaname, tablename from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1, 2",
);
for (const { schemaname, tablename } of tableNames.rows) {
  const count = await pool.query(`select count(*)::int as n from "${schemaname}"."${tablename}"`);
  tables[`${schemaname}.${tablename}`] = count.rows[0].n;
}

const fixture = {
  _purpose:
    "The frozen 0.2.8 upgrade fixture (Stage 2 implementation plan, task 1). Every value is synthetic and test-only.",
  identitySecret: "upgrade-fixture-0.2.8-identity-secret-not-for-production",
  accounts: driver.accounts,
  sessions,
  grants: driver.grants,
  platformOwners: { current: ["owner"], revoked: ["formerOwner"] },
  devices: driver.devices,
  signage: driver.signage,
  navigationGroup: driver.navigationGroup,
  ownerNavigation: driver.ownerNavigation,
  memberAccount: driver.memberAccount,
  settings: driver.settings,
  moduleConfiguration: { signage: { timezone: "Europe/London", crossfadeMilliseconds: 750 } },
  decisions,
  tables,
};
await handle.close();
await pool.end();
process.stdout.write(`${JSON.stringify(fixture, null, 2)}\n`);
