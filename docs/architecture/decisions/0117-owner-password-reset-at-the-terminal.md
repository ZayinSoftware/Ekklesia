# 0117: The host operator resets a platform owner's password at the server's terminal, through Better Auth's own reset

- Status: **Accepted** (2026-12-11). On 2026-12-08 the maintainer chose this option, a terminal reset
  through the reset path, over an emailed reset alone and over writing a hash directly. He set the
  safeguards in §2 to §10 as this ADR's requirements. He approved this text with its implementation
  (pull request #177, merged 2026-12-11), and accepted it by approving its status change.
- Date: 2026-12-08
- Slice: [0102](0102-stage-2-5a-installation-and-operational-setup.md)'s S12, recovery procedures:
  part S12-1b.
- Amends:
  - [0101](0101-password-security-policy.md) §2, §8 and §12: one more caller of the `/reset-password`
    path, in process, and a host command that never reads a password from a pipe;
  - [0080](0080-security-audit.md) §3 and §5: one new action, two existing actions that a Core service
    now also writes, and one path whose Better Auth writes are attributed, to the operator;
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §15: in recovery, the owner can set a
    new password without mail.

  The texts of 0080, 0101 and 0102 are unchanged.

## Context

**Recovery needs the owner's password, and only mail can reset it today.**
- 0102 §15 has compromise recovery invalidate every password. Each Account then "sets a new password
  through reset", under 0101's policy.
- The only reset today is [0038](0038-email-verification-and-password-recovery.md)'s, by an emailed
  link.

**Mail may be the thing that is broken.** In a disaster or a compromise, the installation's mail may
be:
- unconfigured, as on a host restored before its mail settings are entered again;
- deliberately off, as on a restore proof (0102 §15);
- broken, or rotated because its credential was exposed (0102 §15's credential list).

Then an owner who has lost their password, or whose password recovery invalidated, can't sign in to an
installation that is otherwise whole. Nothing else can make them an owner again.

**0101 allows one way to set a password.**
- Every password goes through the seam on Better Auth's hash, classified by its endpoint path (§2).
- The server-only `setPassword`, which has no path, is refused.
- Writing a hash directly would be a second mechanism for setting passwords, outside the policy.

**The maintainer's choice (2026-12-08).** Three options were put to him:
- **A:** the emailed reset only;
- **B:** a reset at the server's terminal, through the reset path;
- **C:** a direct hash write.

He chose B. His reasons:
- an emailed reset alone makes disaster recovery depend on SMTP;
- if the mail configuration is broken or compromised, the owner could be locked out for good;
- B keeps the existing reset architecture, and adds no separate mechanism for writing passwords.

**Most importantly, an installation must be recoverable with no external service working, SMTP
included.**

## Decision

### 1. One host command resets a platform owner's password

```
pnpm accounts:reset-owner-password -- --email <address> --reason lost-access|compromise --operator <label>
```

On the reference deployment, from `deploy/`:

```
docker compose run --rm -it migrate node core/dist/cli/reset-owner-password.js \
  --email owner@example.org --reason lost-access --operator "<name>"
```

- **`--email`** is the owner's sign-in address, as the initial-owner command takes it (0035). It is
  matched as Better Auth matches a reset request's address.
- **`--reason`** says why: `lost-access` (a forgotten password, or mail that can't deliver a reset) or
  `compromise` (0102 §15). It is recorded (§7), and changes nothing else.
- **`--operator`** says who is acting. It is recorded as given, with the operating-system user, as the
  audit commands record them (0080 §2): unverified.
- Any other option, a repeated one, or a missing one is a usage error before anything connects.

### 2. Owner only

- **The Account must be a platform owner.** That is an unrevoked row of `ekklesia_core_platform_owner`,
  the owner gate's own source (0019, until 0077 replaces it).
- **Checked twice.** Once before a password is asked for, and again inside the reset's transaction,
  with the rows locked (§11).
- **Refused, with nothing changed:**
  - an address no Account has;
  - an Account that isn't an owner, or whose ownership was revoked;
  - a deactivated owner (0088). The operator reactivates it first with `accounts:reactivate`, so a
    status decision stays with the status command;
  - an owner with no password sign-in method: no password credential record, or one that holds no
    password (Better Auth's schema allows a null one, and signs in with neither a null nor an empty
    one). Ekklesia creates neither today. Better Auth's reset would add a password, and adding a
    sign-in method isn't this command's job.
- **No exception.** No option names another Account, and no flag lifts the rule.
- **Other Accounts** reset through the emailed link, as today. A later decision may give them a path
  that needs no mail.

### 3. Operator access

- **Server access only.** The command is an executable in the installation's image. It runs only for
  someone who can run the installation's containers on the server, and so holds its database
  credentials.
- **Nothing remote reaches it:**
  - no HTTP route, no API endpoint, and no Dashboard action;
  - nothing in `apps/api` imports it;
  - its Better Auth instance is in process and serves no route, as the initial owner's does (0035).
- **Its connection** is the one the initial-owner command uses: the `migrate` service's
  `DATABASE_URL`.
  - The reset needs no privilege beyond what the API's own reset uses.
  - The policy needs the installation's origins and its breach-check setting, which only that service
    receives (0101 §10). The `migrations` service's owner connection has neither.
  - A host operator with the owner role gains nothing here it didn't already have.

### 4. Better Auth's own reset, through the seam

In one database transaction:
1. The command builds a Better Auth instance in process, over that transaction, as 0079's
   transaction-bound instance is built.
   - **Its options:**
     - `emailAndPassword` from 0101's one options builder (`passwordPolicyEmailAndPasswordOptions`);
     - `revokeSessionsOnPasswordReset` and the reset token's lifetime, as the API sets them;
     - `autoSignIn: false`, and sign-up disabled;
     - an ephemeral secret, as the initial owner's instance has;
     - its logger off.
   - **One option differs:** `sendResetPassword` is an in-process callback that keeps the token. It
     never sends, prints, or stores it.
2. It calls Better Auth's `requestPasswordReset` for the owner's address. Better Auth makes its own
   reset token and row, as for an emailed reset, and hands the token to the callback.
3. It calls Better Auth's `resetPassword` with that token and the new password.
   - The seam evaluates the password on the `/reset-password` path, with 0101 §2a's Account context
     resolved from the token.
   - Better Auth hashes it, consumes the token, ends the sessions, and writes the password.
4. It checks that the Account Better Auth reset is the owner it locked. Anything else fails the whole
   transaction.

**No Core code writes a password, a hash, or a token.**
- The prompt's early check and the seam agree, through 0101 §6's handoff, so the range service is asked
  once.
- A password the seam refuses changes nothing. The transaction rolls back, and the token Better Auth
  made with it.

### 5. Secure password entry

- **An interactive terminal only.** If standard input isn't a terminal, the command refuses before a
  password is asked for.
- **Entered without echo.** It is checked by the policy straight away, up to three attempts with each
  refusal's short reason, and then confirmed (0101 §8).
- **Never from:**
  - an argument: `--password` is a usage error, like any unknown option;
  - an environment variable;
  - a file, or a pipe.

  This differs from the initial-owner command, which reads a pipe for the installer. This command has
  no unattended caller.
- **Never shown.** The password, its length, its hash, and the token are never printed, logged,
  recorded, or put in an error.

### 6. Sessions and reset tokens end

In the same transaction:
- **Every session of the owner is deleted,** by Better Auth's `revokeSessionsOnPasswordReset`.
- **Every outstanding password-reset token for the owner is deleted.** That covers the one the command
  made, which the reset consumes, and every emailed one not yet used.
- **The command reports both counts.** Other Accounts' sessions and tokens are untouched.
- **Better Auth's cleanup.** Better Auth's reset lookup deletes every expired verification row,
  whichever Account it belonged to, as it does on every reset over HTTP. An expired token was already
  unusable, so nothing that worked stops working.

### 7. Audited as the server operator

In the same transaction, three records. Each has:
- actor `operator` and authority `operator`;
- the operator's label and operating-system user;
- one correlation id.

| Action | Category | Describes |
| --- | --- | --- |
| `auth.password.reset.request` | authentication | Better Auth's reset row for the owner (0080 §5's verification capture) |
| `auth.password.changed` | authentication | Better Auth's password update for the owner (0080 §5's account capture) |
| `account.password.operator-reset` (new) | account, administrative | The reset: target and subject the owner; metadata `sessions` (the owner's sessions ended), `resetTokens` (the owner's outstanding reset tokens deleted), and `reason` (`lost-access` or `compromise`) |

**No record names the owner or an anonymous requester as the actor.**
- The first two describe Better Auth's writes by the actions the capture triggers already check (0080
  §5's described changes). The triggers stay silent about those two writes, and only those. No
  migration is needed.
- **Those two actions move from the table-only list to the writer's,** with the same schema and
  version. The triggers still write them, as before, for every reset over HTTP.
- **This amends 0080 §5,** which says Better Auth's reset writes are never attributed. This command's
  are, to the operator.
- **Session deletions are not captured** (0080 §5). The summary record counts them.
- **A refused or failed reset writes no record,** because nothing changed, as with `accounts:deactivate`.

### 8. Multi-factor authentication is never disabled silently

- **Ekklesia has no multi-factor authentication today.**
- **The command changes exactly:**
  - the owner's password credential;
  - the owner's sessions;
  - the owner's password-reset tokens.
- **It never touches:** another sign-in method, the Account's row, its address or verification state,
  roles, grants, or anything a module holds. A test proves that nothing else changes, apart from
  Better Auth's cleanup of expired verification rows (§6).
- **When MFA is introduced,** its ADR decides MFA recovery explicitly. It also decides how this command
  treats a second factor.
- **Until then,** this command must never remove, disable or bypass one. A change that would let it
  needs a new ADR.

### 9. No automatic sign-in

- **No session is created.** No cookie or session token is made or printed.
- **The owner then signs in normally,** on the sign-in page. That also proves the new password works.
- **An unverified owner address:** signing in sends a verification message first (0038). The command
  warns of that, and never marks the address verified.
  - Every owner the supported paths create is verified (0035).

### 10. No external service

- **The command needs only the database.** No mail, no SMTP relay, no running API, and no network
  beyond the database.
- **The optional breach check** (0101 §6), when it is on, is asked as for any new password.
  - If the range service can't be reached, the check degrades to the local rules.
  - The command says so and goes on. It never stops for it.
- **Where it works:**
  - on a host whose mail is broken, unconfigured or off;
  - on a restored host before mail is set up again;
  - with the API stopped.

### 11. Concurrency

**The lock order:**
1. The transaction takes the owner's user row `FOR UPDATE` first, as 0088 §4's status changes do.
2. Then it takes the owner's ownership row `FOR SHARE`.

So a concurrent deactivation or revocation of ownership either waits for the reset, or commits first
and is seen.

**A sign-in already in flight can survive the reset,** as with an emailed reset:
- the sign-in checked the old password before the reset committed;
- its session row is inserted after the commit.

**In a compromise,** the command therefore runs:
- with the API stopped, or before the installation is published, as 0102 §15's recovery runs;
- with `--reason compromise`.

The command and its documentation say so.

### 12. Where recovery uses it

- **Compromise (0102 §15).** After `accounts:invalidate-passwords`, the owner sets a new password with
  this command, `--reason compromise`.
  - Recovery doesn't wait for mail.
  - Other Accounts set theirs through the emailed reset once mail is configured again.
- **Lost access.** The owner forgot the password, or mail can't deliver a reset: `--reason
  lost-access`.
- **Planned move or disaster.** Passwords come back with the backup, so the command is needed only for
  lost access.

### What this amends

| ADR | Section | Change |
| --- | --- | --- |
| 0101 | §2 | The `/reset-password` row also covers this command's in-process reset. Its classification and §2a's context are unchanged |
| 0101 | §8 | This host command reads no pipe: a terminal only |
| 0101 | §12 | A new path: "The owner's terminal reset (ADR 0117) — now — the seam, plus §8's early check" |
| 0080 | §3 | `account.password.operator-reset` is added. `auth.password.changed` and `auth.password.reset.request` are also written by a Core service |
| 0080 | §5 | This command's Better Auth writes are attributed to the operator |
| 0102 | §15 | "Through reset" includes this command for an owner. Recovery needs no mail |

## Traceability: the maintainer's safeguards

| Safeguard (2026-12-08) | Section | Proved by |
| --- | --- | --- |
| Owner only | §2 | Refusals of a non-owner, a revoked owner, an unknown address, a deactivated owner and an owner whose password credential is missing, null or empty, with nothing changed |
| Operator access | §3 | No route or API import, checked by a test. The command connects to the database itself |
| Shared reset logic | §4 | The seam's `/reset-password` evaluation and refusal on real PostgreSQL. The options builder's guard lists the new instance |
| Secure password entry | §5 | Refusal of a pipe and of `--password`. No password in output or records |
| Session invalidation | §6 | Sessions and reset tokens gone, and other Accounts' kept |
| Auditing as the operator | §7 | Exactly the three operator records, and no trigger record for the reset |
| MFA preservation | §8 | Only the password, sessions and reset tokens change |
| No automatic login | §9 | No session after the reset. Sign-in with the new password works |
| No external service | §10 | Runs with mail unconfigured, and with the breach check degraded |

## Consequences

- **An owner can recover access with no mail at all,** and recovery under 0102 §15 no longer depends on
  SMTP.
- **Someone with the server's database credentials could already set any password.** Now the supported
  way leaves an audit record naming the operator, and applies the password policy.
- **The audit says who acted:** the operator, never the owner.
- **Two more actions are writable by Core's writer,** with the same schemas. Verification is unchanged.
- **A sign-in in flight can survive the reset,** as with the emailed reset. §11 says when to stop the
  API.
- **The future MFA ADR must decide** this command's treatment of a second factor.

## Alternatives considered

- **The emailed reset only (A).** It depends on SMTP during disaster recovery, and locks the owner out
  when mail is broken or compromised.
- **A direct hash write (C).** A second mechanism for setting passwords, outside the seam. 0101 §2
  refuses a path-less call for this reason.
- **Better Auth's server-only `setPassword`.** It needs the owner's session, and the seam refuses it
  because it has no path.
- **Printing a reset link at the terminal for the owner to open:**
  - it needs the API running and reachable;
  - it puts a bearer credential in a terminal's scrollback;
  - it still leaves the reset to an anonymous browser.

  Completing the reset in process needs nothing running.
- **Any Account, not only owners.** Refused by the maintainer's safeguard. Once signed in, an owner can
  help others through the normal reset.
- **The `migrations` service's owner connection,** as `accounts:deactivate` uses.
  - It protects nothing more, because the API's own reset uses the runtime role.
  - It lacks the origins and the breach-check setting the policy needs.
- **A migration adding the new action to the capture triggers.** It isn't needed: the existing
  described-change mechanism, with the actions the triggers already check, keeps exactly one record per
  write.

## Implementation

One pull request, S12-1b:
- **The code:**
  - Core's reset, `core/src/identity/owner-password-reset.ts`;
  - the command, `core/src/cli/reset-owner-password.ts`, and `pnpm accounts:reset-owner-password`;
  - the actions, in `core/src/audit/actions.ts`.
- **The tests:**
  - unit tests for the arguments and the prompt's terminal rule;
  - an integration test on real PostgreSQL, through the built command, for every row of the
    traceability table.
- **The documentation:** `docs/development/identity.md`, `docs/development/security-audit.md`,
  `deploy/README.md`'s command table, and the prepared release notes.
