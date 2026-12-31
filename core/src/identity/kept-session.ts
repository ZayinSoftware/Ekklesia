import { makeSignature } from "better-auth/crypto";
import { desc, gt } from "drizzle-orm";
import type { IdentityConfig } from "./config.js";
import type { IdentityDrizzleDatabase } from "./database.js";
import { createIdentityRuntime, sessionCookieNameFor } from "./runtime.js";
import { ekklesiaCoreSession } from "./schema.js";

/**
 * Whether people stay signed in through an update of the platform (ADR 0152 §5, step 6). Before it, the
 * installed release makes the cookie that somebody's browser holds; behind the closed door, the new
 * release has to know it. So a new secret, another cookie name, a changed table or a session that was
 * ended is seen before anybody meets it.
 *
 * Only the installer uses this, on the server, with the installation's own configuration. The cookie is a
 * way in, like the database it is made from: it is kept beside that database's copy, for root alone, and
 * goes with it.
 */

/** Longer than an update can take, so the session tried has not simply run out meanwhile. */
const SESSION_LEFT_MS = 3 * 60 * 60 * 1000;

/**
 * The cookie of the session that lasts longest; undefined when nobody is signed in. A deactivated Account
 * has no session (ADR 0088 §4).
 */
export async function takeKeptSession(
  db: IdentityDrizzleDatabase,
  config: IdentityConfig,
  now: Date = new Date(),
): Promise<string | undefined> {
  const [session] = await db
    .select({ token: ekklesiaCoreSession.token })
    .from(ekklesiaCoreSession)
    .where(gt(ekklesiaCoreSession.expiresAt, new Date(now.getTime() + SESSION_LEFT_MS)))
    .orderBy(desc(ekklesiaCoreSession.expiresAt))
    .limit(1);
  if (session === undefined) {
    return undefined;
  }
  const signature = await makeSignature(session.token, config.secret);
  return `${sessionCookieNameFor(config)}=${encodeURIComponent(`${session.token}.${signature}`)}`;
}

/** Ends the transaction below with everything in it undone. */
class NothingChanged extends Error {}

/**
 * Whether this release's own identity runtime signs its holder in with that cookie. Better Auth makes a
 * session it reads last longer, so all of it happens in a transaction that is undone.
 */
export async function isSessionKept(
  db: IdentityDrizzleDatabase,
  config: IdentityConfig,
  cookie: string,
): Promise<boolean> {
  let kept = false;
  await db
    .transaction(async (transaction) => {
      const runtime = createIdentityRuntime({
        config,
        db: transaction as unknown as IdentityDrizzleDatabase,
      });
      const principal = await runtime.resolvePrincipal(new Headers({ cookie }));
      kept = principal.kind === "authenticated";
      throw new NothingChanged();
    })
    .catch((error: unknown) => {
      if (!(error instanceof NothingChanged)) {
        throw error;
      }
    });
  return kept;
}
