# 0079: Invitations and email-first registration

- Status: Accepted
- Cross-reference (2026-11-26): the maintainer's password security policy (Stage 2 plan
  [D8](../../development/stage-2-implementation-plan.md#d8-password-security-policy), task 24a,
  before task 25) plans an ADR that may amend §1's *Passwords*, including its "no external breach
  service". This ADR stands unchanged until that ADR is accepted.
- Cross-reference (2026-11-30): that ADR is [0101](0101-password-security-policy.md) (**Accepted**,
  #271). It amends §1's *Passwords*: the breach check, the list's source, length counted in code
  points, Better Auth's bounds, and the paths covered. 0101 is authoritative for them. This ADR's text
  is unchanged, and 0101 is implemented (task 24a, complete 2026-11-30).
- Date: 2026-11-10
- Builds on:
  - [0074](0074-account-and-person-boundary.md)
  - [0075](0075-account-contracts-for-modules.md): lifecycle events and post-registration steps
  - [0076](0076-roles-grants-and-effective-authorization.md)
  - [0077](0077-administrative-authority-without-a-permanent-owner.md)
  - [0078](0078-protected-content-and-emergency-access.md)
- Amends:
  - [0011](0011-identity-http-transport-and-public-enrollment.md) and
    [0017](0017-public-request-perimeter-hardening.md): public registration becomes email-first, and
    may be enabled in production once its prerequisites hold. Password-first sign-up stays disabled.
  - [0035](0035-initial-platform-owner-bootstrap.md): its in-process account creator is reused.
  - [0038](0038-email-verification-and-password-recovery.md): "Better Auth owns every token" is
    scoped to Better Auth's own flows. Enrollment credentials are Core-owned, and accounts created
    through them are created verified.
- Leaves to later decisions:
  - the security audit store (A7, issue #148);
  - People's matching and claim flow (Stage 4);
  - social sign-in (deferred);
  - the guided installer and setup UI (Stage 2.5);
  - the Settings UI for invitations.
- Implementation: **not started.** The sequence is at the end.

> **Update — see [Upgrading the Better Auth package itself](../../development/identity.md#upgrading-the-better-auth-package-itself).**
> The premise of §1 is now exercised on each installed release by
> `core/tests/identity-transaction-adapter.integration.ts`; the seven proofs of §1 still apply.

> **Update — see [ADR 0080](0080-security-audit.md).** §7's events, the keyed address hash, and
> audit retention are decided by the unified security audit.

> **Update — see [ADR 0081](0081-encryption-keys-deletion-and-retention.md).** Invitation and
> pending-registration addresses are stored encrypted, as `personal` data. §7's retention is
> unchanged.

> **Update — manifest version 10's contract.** §5's `registrationIdentity` is declared on a
> post-registration step (`account.postRegistrationSteps[].registrationIdentity`) in
> `@ekklesia/contracts` (Stage 2 implementation plan, task 4). Nothing issues the assertion yet.

## Context

**What exists** (`main` at `c38d0d4`):

- **Sign-up is password-first.** Better Auth's `POST /api/auth/sign-up/email` takes an email and a
  password together. It is **disabled** unless `IdentityConfig.publicSignupEnabled` is set, and
  production **refuses** to enable it (`PUBLIC_SIGNUP_UNSUPPORTED_IN_PRODUCTION`, ADR 0017),
  because nothing durable stops abuse.
- **The only way to create an account in production** is the operator command (ADR 0035, becoming
  ADR 0077's initial-administrator enrollment). It signs up through a **separate in-process Better
  Auth instance** (`createBootstrapIdentityCreator`), and marks the account verified.
- **Email verification and password reset** (ADR 0038) are Better Auth's. The verification token is
  a signed JWT, valid until it expires and **not single-use**. The reset token is a stored row and is
  consumed on use. Links are built from the configured `dashboardOrigin`, never from a request.
  Following a link never mints a session, and the mail adapter never throws.
- **Mail** (ADR 0037) is direct, one bounded attempt, with no retry.
- **Rate limiting** is Better Auth's in-memory, per-process limiter only (ADR 0011, 0017).
- **Missing entirely:** invitations, user administration, and any way for a module to take part in
  registration. ADR 0075 designed post-registration steps, but they are not built.

**The pinned Better Auth 1.6.23 offers plugins in this area. None fits as the foundation:**

| Plugin | Why not |
| --- | --- |
| `magic-link` | It stores tokens **in plain text by default**, and signs the person in when the link is followed. That contradicts ADR 0038's rule that following a link never mints a session. Its account creation is passwordless. |
| `email-otp` | It stores codes in plain text by default. Codes are a sign-in method, not an enrollment proof bound to an invitation. |
| `organization` (which includes invitations) | Invitations belong to Better Auth's own organization, member, and role model. That would be a **second authorization system** beside ADR 0076's. |
| `captcha`, `haveibeenpwned` | Each is an external provider. The maintainers asked for none to be mandatory without a demonstrated need. |

**Conflicts with the Stage 2 decisions:**

- **ADR 0011** calls public registration intentional, while ADRs 0017, 0035, and 0038 disable it.
- The roadmap requires **email-first** registration, and Better Auth's endpoint is password-first.
- Issue #147 requires **Core-owned, hashed, expiring, single-use** invitation credentials. ADR 0038
  says "Better Auth owns every token".
- Abuse controls are per-process, and the roadmap requires durable ones.

## Decision

### 1. One Core enrollment credential, for invitations and registration alike

Both flows rest on one Core-owned mechanism: an **enrollment credential**. It is the
single-use-token pattern already used for redemption tokens (ADR 0078, §7a) and setup links
(ADR 0077, §5), applied to enrollment.

**The credential:**

| Property | Rule |
| --- | --- |
| Value | 32 random bytes, base64url-encoded. It appears only in the email, never in a log, response, audit record, or error. |
| Storage | **Only a SHA-256 hash**, in a Core enrollment table. That table is not one of Better Auth's, and it lives outside `core/src/identity` (ADR 0038's structural test still holds for identity code). |
| Binding | One purpose (`invitation` or `registration`), one normalized email address, and, for an invitation, one invitation |
| Lifetime | `registration`: 60 minutes. `invitation`: as the invitation (§3). |
| Single use | **Consumed atomically.** A single conditional update — not consumed, not revoked, not expired — inside the transaction that does the enrolment's work. Of any concurrent attempts exactly one succeeds. A replay, an expired, a superseded, or a revoked credential is refused with one generic answer. |
| Superseding | Re-sending creates a **new** credential and revokes the previous one in the same transaction. Only the newest link works. |

**Links:**

- Every link is built from the configured `dashboardOrigin` (ADR 0038), never from the request.
- The credential travels in the URL **fragment**: `…/enroll#t=<credential>`. Browsers do not send
  fragments to servers, so it never reaches access logs, proxies, or `Referer` headers.
- **Opening a link changes nothing.** The page reads the fragment and shows what the link is for.
  Every effect requires an explicit `POST`, made by a person, carrying the credential in the body.
  Mail scanners and link prefetchers therefore cannot accept an invitation or complete a
  registration (ADR 0038).
- **Return addresses.** After completion, the browser is sent only to a **same-origin, relative**
  Dashboard path. A `returnTo` that is absolute, protocol-relative (`//`), contains a backslash, or
  falls outside the Dashboard is ignored, and the default landing page is used. There is no open
  redirect.

**Where accounts are created.** Every account created through an enrollment is created through
**Better Auth's own sign-up path, in the separate in-process instance** of ADR 0035, so hashing,
salting, normalization, and password bounds are Better Auth's. It is **created verified**, because
redeeming the credential proved control of that mailbox. This is the same "a stronger proof was
already given" reasoning as ADR 0038's bootstrap exception, now extended to enrollment credentials.

**Atomicity with Better Auth: what the pinned release does, and what Core requires.** The facts below
come from Better Auth 1.6.23's source, not from its documentation:

- **Every Core instance builds its Drizzle adapter without `transaction`** (`runtime.ts`,
  `bootstrap-identity.ts`), and the adapter's `transaction` option defaults to `false`.
  - The adapter factory then makes `adapter.transaction(cb)` a pass-through,
    `createAsIsTransaction`, which runs `cb` with **the same adapter**. No transaction is opened.
  - Sign-up wraps its work in `runWithTransaction(ctx.context.adapter, …)`, so today its user insert
    and its credential (`account`) insert are **separate autocommit statements**. They are not
    atomic even with each other, which is exactly ADR 0035's recorded "credential-less row" failure.
- **The adapter issues every statement on the Drizzle handle it was constructed with**
  (`createCustomAdapter(db)`). Better Auth's "current adapter" context (`getCurrentAdapter`) is a
  process-wide `AsyncLocalStorage`, which falls back to that instance's adapter when no Better Auth
  context is active.
- **Therefore**, a sign-up instance whose adapter is built over a **Drizzle transaction handle
  opened by Core** (`drizzleAdapter(tx, …)`, still with `transaction: false`) would put the user and
  credential inserts **inside Core's transaction**, on Core's connection. That transaction also holds:
  - the credential consumption;
  - the `emailVerified` update;
  - each grant;
  - each audit record;
  - ADR 0075's `core.account.created` event, appended by its trigger.

  Commit or rollback then covers everything.
- **Sign-up's other side effects are absent in that instance:**
  - no session, because `autoSignIn` is false;
  - no verification email, because no sender is configured, and none is needed since the account is
    marked verified in the same transaction;
  - no database hooks, so the post-commit hook queue stays empty.

  Password hashing is in-process computation.

**This is feasible by construction, but it is not proven, and this ADR does not assume it.**
Implementation step 2 must **prove** it before anything relies on it. The proof uses real PostgreSQL
and the pinned release, and these tests are mandatory:

1. A sign-up through the transaction-bound instance followed by a **forced rollback** leaves **no**
   user row, no credential row, no event, no grant, no audit row, and the enrollment credential
   **unconsumed**.
2. Every statement Better Auth issues runs on the transaction's own connection. The test checks this
   against PostgreSQL's view of backend activity, for example by holding the only connection, so a
   sign-up that tried to use another connection would deadlock and be detected.
3. **Crash simulation.** Killing the database session, and throwing at each step between
   consumption, sign-up, the verified flag, each grant, and audit, leaves nothing behind. Retrying
   with the same credential then succeeds once.
4. **Concurrent redemption.** Two completions of one credential, and a completion racing an
   invitation acceptance for the same address, produce exactly one account. The other caller gets
   the generic refusal.
5. **Partial failure.** A grant that fails mid-way (for example a revalidation that raises after the
   account insert) rolls back the account too. Per-item omission (§3) is decided **before** any
   write, so it never needs a partial rollback.
6. **No Better Auth context is active** when enrollment runs. Enrollment is a Core route, not
   `/api/auth/*`, and a test asserts this, so the global `AsyncLocalStorage` cannot hand sign-up a
   different adapter.
7. **A version guard.** A test pinned to the Better Auth version fails on upgrade if the adapter or
   sign-up path starts opening its own transaction or connection, so the proof is repeated on every
   upgrade.

**If the proof fails**, on this release or a later one, enrollment uses a **recoverable two-phase
path**. It never runs a silent non-atomic one:

1. In Core transaction A: **claim** the credential (consumed with an attempt id), and record the
   intended items.
2. Sign up through the ordinary separate instance, and record the new account's id against the
   attempt.
3. In Core transaction B: mark the account verified, grant the items that pass revalidation, write
   the audit records, and mark the attempt **finished**. This step is idempotent by attempt id.
4. **A reconciler** finishes claimed-but-unfinished attempts after a crash. It runs at startup and on
   a schedule:
   - if the account exists and has its credential, it completes step 3;
   - if Better Auth left a user row **without** a credential, it removes that row. This is safe only
     because the attempt record proves Core created it moments earlier, which is narrower than
     ADR 0035's "never delete" rule, and is audited;
   - if nothing was created, it releases the claim so the credential can be used again until its
     expiry.

The same crash, concurrency, and partial-failure tests then apply to the reconciler. Either way, the
person never sees a half-created account.

The server's public `POST /api/auth/sign-up/email` stays **disabled in every production
configuration, permanently**. Email-first registration does not use it.

**Passwords.** While authentication remains password-only, **every newly set password must be 15 to
128 characters.**

- That covers registration, a new account created by accepting an invitation, password reset, and
  password change.
- It is configured as Better Auth's `minPasswordLength: 15`, with `maxPasswordLength` staying 128.
  In the pinned release that minimum is enforced only where a password is **set**: sign-up, reset
  (`password.mjs`), and change or set (`update-user.mjs`). **Sign-in never checks it.**
- **Existing accounts therefore keep their passwords and keep signing in.** Nobody is forced to
  reset because of this rule. The next time they set a password, it must meet the new minimum.

The rest of the policy:

- **No composition rules.** No required digits, symbols, or mixed case, and no periodic expiry.
- **Any characters are allowed**, including spaces and Unicode. Characters are counted after
  Unicode normalization, so a passphrase is as good as anything else.
- **Password managers work.** Pasting is never blocked. Fields use `autocomplete="new-password"` or
  `"current-password"`, and nothing about the forms defeats generated or filled passwords.
- **Two local checks, with no network call:**
  - a **bundled list of common passwords** (on the order of the 100,000 most common);
  - a check that the password is not the address or its local part.
- No external breach service is used. Strength meters are only a UI aid.
- When multi-factor authentication exists (ADR 0038's deferral), this minimum may be revisited for
  accounts protected by it.

### 2. Public self-registration: email first

Public registration is a **per-installation setting**, `registration.public`: `off` or `open`.
**The default is `off`.** Invitations work regardless (§3).

**Enabling it in production requires three things.** `pnpm doctor` reports each, and the setting
refuses to turn on until all hold:

1. outbound mail is configured (ADR 0037), and a test send has succeeded;
2. the **durable rate limiter** (§6) is available;
3. a `dashboardOrigin` that is HTTPS and not loopback.

This replaces ADR 0017's blanket refusal, which existed precisely because these prerequisites did not.

**The flow:**

1. **Start.** The person enters an email address (`POST /api/v1/registration/start`). The response is
   always the same: *"If this address can be used, we've sent an email."* It does not depend on
   whether an account exists, whether mail succeeded, or whether a limit was reached.
2. **What is sent,** according to the address's state, which only the mailbox owner learns:

   | State | Email sent |
   | --- | --- |
   | No account, and no active registration | A registration link: a new credential and a pending registration |
   | A pending registration already exists | A fresh link; the old credential is superseded |
   | An account exists with that verified address | A *"you already have an account"* message, with sign-in and reset-password links. **No new account, no credential.** |
   | The address or domain is blocked by policy (§6) | Nothing |

3. **Verify.** The person opens the link. Nothing changes until they act.
4. **Complete** (`POST /api/v1/registration/complete`, with the credential, a display name, and a
   password). In one transaction:
   - consume the credential;
   - re-check that no account now exists for the address (an invitation may have created one
     meanwhile), and refuse with *"this address already has an account; sign in"* if one does;
   - create the account through §1's path, verified;
   - assign the baseline role, if one is configured (below);
   - write the audit records (§7).

   The `core.account.created` event is appended in the same transaction by ADR 0075's trigger.
5. **Sign in.** Having just typed the password, in the same browser, the person is signed in by
   Core calling Better Auth's sign-in with those credentials. This is an interactive `POST`, not a
   followed link, so ADR 0038's rule is respected.

**The resulting account has only the baseline:** the `authenticated` permissions, plus the optional
baseline role. **Never** administrative authority, protected content, or anything delegated.

**The optional baseline role** (off by default) lets a church give every self-registered member, say,
the member directory.

- It is set by an administrator who could grant every permission in it. It may contain **only
  classified `public` or `internal`, non-administrative** permissions, so never anything protected,
  unclassified, or administrative.
- Each registration assigns it with `source: registration-baseline` and that administrator as
  delegator, **revalidated at that moment** exactly like an invitation item (§3).
- If revalidation fails, the role is skipped, the account is still created, and administrators are
  told so they can reconfigure it.

**Abandoned registrations:**

- A pending registration whose link expires is purged, address included, 24 hours after expiry.
- Nothing is kept for an address that never completed, beyond identifier-only audit records.

**Delivery failures:**

- The person sees the same answer as always.
- The failure is reported out of band (ADR 0038's adapter) and shown to administrators in
  `pnpm doctor` and Settings.
- The person can ask again, within the limits.

**Concurrency:**

- At most one active pending registration exists per normalized address, enforced by a partial
  unique index and serialized by an advisory lock on the address's hash.
- Two completions race on the credential (§1), and exactly one wins.

### 3. Invitations

**Who may invite.** Anyone holding `core.authorization.roles.assign` or
`core.authorization.grants.manage` may create an invitation, at any scope (ADR 0076). What an
invitation may carry is exactly what that person could give directly.

**An invitation records:**

- the email address, normalized;
- the inviter;
- an optional personal message, in plain text and bounded;
- its expiry;
- the **access** it offers, any of:
  - role assignments: role, optional scope, and **assignment expiry**. An assignment expiry is either
    an absolute date, or a duration counted from acceptance;
  - direct grants: permission, optional scope, and expiry;
  - for `safeguarding`, the **purpose** (ADR 0078, §6);
- optional **module context** (§5): opaque hints for named modules, such as "this invitation is for
  Person *p* in People".

Ministry or team membership is a **module's** domain. Invitations do not assign it in Core. They pass
it to the owning module as context, and the module offers it in its own onboarding step.

**Two expiries, kept apart:**

- The **invitation** expires: 7 days by default, 30 at most. After that it cannot be accepted.
- An **assignment** carried by the invitation expires on its own terms, after acceptance.

An invitation that expires unused grants nothing, ever.

**Authorization when the invitation is created.** Every item must pass ADR 0076's granting test for
the inviter **as if granted directly**:

- delegable sources, scope coverage, and the `implies` closure;
- an assignment's expiry no later than the inviter's own sources, with a duration counted from the
  latest possible acceptance, which is the invitation's expiry;
- ADR 0077's module-access delegation for classified non-protected module permissions;
- ADR 0078's rules for protected levels: only a custodian through ordinary sources may invite into
  `sensitive` or `safeguarding` access, and `safeguarding` items need a purpose and a scope where the
  permission accepts one.

Access-request, emergency, recovery, and relationship sources never authorize an invitation item.

**Authorization when the invitation is accepted.** Every item is checked **again**, against the
inviter's authority **at that moment**, and against the permission's **current** protection level
and approved declaration (ADR 0076, §11; ADR 0078, §10).

- Items that still pass are granted. Items that fail are **not**: for example, the inviter lost the
  role, left, was deactivated, the permission became protected, or the module was removed.
- Failed items are listed to the new holder and to the inviter, and are audited.
- Accepting **never** fails because of an item. The account is still created or linked.
- An inviter whose own access was revoked therefore cannot have it re-created in someone else by an
  invitation they sent earlier.

**Administrative invitations.** An invitation may carry administrative authority (ADR 0077) only
when its inviter holds that authority unscoped and without expiry, under the peer-or-higher rule.
Creating **and** accepting one is announced to every active administrator. The initial
administrator, and ADR 0077's recovery, are **not** invitations, and invitations are not a way
around them.

**No self-invitation, and no second-identity route:**

- An invitation addressed to an inviter's own sign-in address is refused.
- An invitation carrying administrative or protected access to an address with **no existing
  account** is announced to every active administrator when created. Creating a second account for
  oneself is ADR 0077's "one person, two Accounts" identity problem. Making it visible is the
  defence that remains.

**Resending, cancelling, declining:**

- **Resend:** a new credential supersedes the old one. At most 5 resends per invitation, at least
  10 minutes apart. Resending never extends the invitation's expiry.
- **Cancel:** by the inviter, or by anyone who could have created it (ADR 0076's revoking rule
  applied to invitations).
- **Decline:** by the recipient, from the link. The inviter is notified.
- **Limits:**
  - each inviter may create at most 50 invitations per day (a church may lower this);
  - an address may have at most 3 pending invitations at once;
  - an invitation identical to a pending one (same address, same access) is refused, with the
    pending one shown.
- **Editing.** A pending invitation cannot be edited. A change means cancelling it and inviting
  again, so every credential matches exactly one immutable offer.

### 4. Accepting an invitation: new and existing accounts

Possessing the credential proves **control of the invited mailbox**. It does **not** prove which
account the person holds, and it is not a way to sign in. Knowing or typing an email address proves
nothing at all.

| Situation | What happens |
| --- | --- |
| **No account exists for the invited address** | The person chooses a display name and password. The account is created through §1's path, verified, and the items pass the acceptance check (§3), all in one transaction with the credential's consumption. |
| **An account exists for the invited address, and the person is not signed in** | They sign in to **that** account with its own credentials, or reset its password through ADR 0038. They then accept: credential plus authenticated session, with the session's verified sign-in address equal to the invited address. |
| **Signed in to an account with a different address** | **Refused for this account.** The page offers to sign out and continue as the invited address, or to ask the inviter to send the invitation to the signed-in address. Core never re-binds an invitation to another address, and never treats "this person also has that mailbox" as proof that the accounts are one person. |
| **The account's address changed before acceptance** | Acceptance compares the account's **current** verified sign-in address with the invited one. If they no longer match, the invitation must be re-sent. Email-change verification is itself later work (ADR 0038), and an address change never carries a pending invitation with it. |
| **The account already holds some or all of the access** | Already-effective equivalents (ADR 0019's equivalence) are **not duplicated**. They are recorded as "already held", including when their expiry differs. Only the missing items are granted, and the inviter sees the outcome. |
| **The account is deactivated** | Refused. An administrator must reactivate it first. |

**Step-up for elevated invitations.** Accepting an invitation that carries administrative or
protected access needs a **fresh authentication**: a password entered in the same request, or a
session created within 10 minutes (ADR 0078, §5). Accepting it from a long-lived session is refused.

**Never automatic merging.** Core never merges Accounts. People never links a Person based only on a
matching name or address (ADR 0074, §5).

### 5. People, modules, and onboarding

- **Account creation never depends on a module.**
  - Registration and acceptance commit the account first.
  - ADR 0075's durable `core.account.created` event tells modules, and modules that were away
    reconcile.
  - ADR 0075's **post-registration steps** let modules take part afterwards.
  - People being absent, failing, or unavailable never blocks or rolls back account creation.
- **Steps never block sign-in or other modules** (ADR 0075, §6). A module may require its own step
  before exposing **its own** features. That might be completing a profile, accepting a ministry
  membership, or confirming a Person.
- **Module context on invitations.**
  - An invitation may carry, for each named module, one **opaque context value** (at most 512 bytes),
    provided by that module when the invitation was created from its UI. One example is People's
    "Invite this person" action.
  - Core stores it, never interprets it, and hands it **only to that module's** post-registration
    step for the accepting Account.
  - A module that is not installed at acceptance gets nothing. Its context is kept with the
    invitation record until purged (§7), so a later step can still use it.
- **The registration identity assertion: a purpose-limited capability, not an email lookup.**
  ADR 0075, §2 gives modules no Account email, and requires any such access to be "its own decision
  and its own authorization". This is that decision, deliberately narrow:
  - **Declared and approved.** A module declares `registrationIdentity` in its manifest (version 10),
    together with the post-registration step that uses it. An administrator sees it before activation
    as "can read a new member's verified email address once, while they complete *this module's*
    sign-up step" (roadmap §3.5). Undeclared means no access.
  - **Only for the Account completing its own step.** Core delivers the assertion **only to that
    module's own pending step for that Account**, in a request whose principal **is** that Account,
    and only while the step is pending. There is no Account-id parameter, no list, and no lookup by
    another Account.
  - **Once, not repeatedly.**
    - The assertion carries the verified sign-in address and the time it was verified. It is issued
      **at most once per step instance**, with a short re-issue allowance for a reloaded page (3 per
      hour), and every issue is audited.
    - After the step is completed or dismissed, or the Account is deactivated, the capability is gone.
      A module that needs the address again needs ADR 0075's separately authorized contract, which
      does not yet exist.
  - **Its purpose, and what may be retained.**
    - The only purpose is finding and confirming a matching record in the module's own data during
      onboarding.
    - A module **must not keep the address as an Account attribute**, for example a cache or index of
      Accounts by email. People may record it **only** as a contact method on the Person the
      registrant confirms, and that is then People's data, under People's own classification
      (ADR 0078).
    - The module CI harness and review check the declared use. A trusted in-process module could
      still disregard the rule (ADR 0078, §8), so the issue audit is what makes misuse visible.
- **Linking an existing Person needs independently verified evidence or staff review**, never facts
  a stranger could look up. People's flow (Stage 4) must follow these Core-side rules:
  - **Sufficient for an automatic link**, after the registrant also confirms it is them:
    1. **An invitation created by authorized staff for that Person.** The invitation's People context
       names the Person, and redeeming it proves control of the invited mailbox. Staff vouched for the
       pairing, and the mailbox proves the person.
    2. **A contact method People had already verified for that Person,** such as an address People
       itself confirmed earlier by a code or link, that equals the registrant's verified sign-in
       address. Two independent verifications of one mailbox.
    3. **A one-time code sent to another contact method People has already verified for that
       Person,** such as a verified phone number, and entered by the registrant.
  - **Never sufficient alone:** a matching name, a matching unverified address, a birthday, a postal
    address, a phone number the registrant **types**, household members' names, or anything else
    discoverable from a directory, social media, or the church's public pages. Such facts may only
    **route** the case to staff.
  - **Everything else goes to staff review.** An authorized staff member (a People permission,
    classified at least `sensitive`) compares the records and decides. The registrant is told only
    "we'll connect your profile once someone at the church confirms it."
  - **The registrant never sees** a candidate Person's details, whether a candidate exists, or how
    many there are.
  - **Core never reads or writes People's tables.** People records the link in its own data, and Core
    holds none of it (ADR 0074).

### 6. Abuse prevention

**A durable rate limiter.** It replaces "in-memory only" for enrollment.

- A PostgreSQL-backed limiter (a Core table of windowed counters keyed by purpose and subject), shared
  by every API process and surviving restarts.
- Better Auth's in-memory limiter stays in front of its own endpoints as a first, cheap line.
- Client addresses come from the existing trusted client-address boundary (ADR 0017). They are
  aggregated to an IPv4 `/24` or an IPv6 `/56`, so one host cannot rotate within its own range.

| Limit | Default |
| --- | --- |
| Registration starts per address hash | 3 per hour, 10 per day |
| Registration starts per client network | 20 per hour |
| Registration starts per installation | 200 per day. **Reaching it pauses public registration and notifies administrators.** |
| Completion and acceptance attempts per client network | 20 per hour |
| Invitations created per inviter | 50 per day |
| Invitation resends | 5 per invitation, 10 minutes apart |
| Pending invitations per address | 3 |

Every limit can be **lowered** by a church. The limits answer with the same response as success
where an answer could reveal state, so a limited start still says "if this address can be used…".

**Cheap measures with no external provider:**

- a hidden form field that a person never fills;
- a minimum time between rendering the start form and submitting it;
- an optional **domain policy**, allow-list or block-list, for churches that want registration from
  known domains only.

**CAPTCHA** is a pluggable seam (a verification hook on the start step), **off by default and not
required.** It is enabled only if a church demonstrates abuse that the measures above do not stop.

**Enumeration resistance:**

- The start step answers identically for every address.
- Completing or accepting answers "this link can't be used" for unknown, expired, superseded,
  consumed, and revoked credentials alike.
- An inviter is not told whether the invited address already has an account. Acceptance resolves it.
- Response timing is padded to a constant floor on the start step.

### 7. Audit and privacy (requirements for A7)

**Events** carry identifiers only: invitation id, actor, Account id, permission, role, scope,
outcome, and the address as a **keyed hash** (so related events correlate without storing the
address). They never carry credentials, passwords, links, or message bodies.

| Area | Events |
| --- | --- |
| Invitations | `invitation.create` (items, levels, whether administrative or protected), `invitation.resend`, `invitation.cancel`, `invitation.decline`, `invitation.expire`, `invitation.accept` (the account, new or existing, and each item: granted, already held, or **failed revalidation** with its reason code) |
| Registration | `registration.start` (outcome class only), `registration.complete` (the account), `registration.paused` (installation limit) |
| Refusals worth reviewing | a credential presented after consumption, revocation, or supersession; acceptance with a mismatched signed-in address; acceptance from a stale session for an elevated invitation; repeated failed completions from one network |
| Elevated access | Already covered by ADR 0076's grant and assignment events, which also record the **invitation** as their source |

**Personal data:**

- An invitation keeps the invited address while it is pending, and for **90 days** after it reaches
  a final state (accepted, declined, cancelled, or expired), so an inviter can see what happened.
  After that the address is erased, and the record keeps only its keyed hash.
- A pending registration is purged as in §2.
- Audit retention is A7's decision.

**Transactions:**

- Consuming the credential, creating the account or binding the existing one, granting each item
  that passes, and writing the audit records happen in **one** transaction. ADR 0075's
  `core.account.created` event is appended in that transaction too.
- Better Auth's part joins that transaction only **as proven in implementation step 2** (§1,
  *Atomicity*). Otherwise the recoverable two-phase path applies.
- If any part fails, all of it rolls back, or is finished or undone by the reconciler, the credential
  stays unconsumed or is released, and the person may try again within the limits.
- Sending the email follows commit and never throws (ADR 0038).

### 8. Compatibility, rollout, and contracts

- **Existing accounts, sessions, and Signage are untouched.** No account changes, nobody is signed
  out, and displays and module access are unaffected.
- **`IdentityConfig.publicSignupEnabled`** keeps controlling only Better Auth's password-first
  endpoint, for development and test fixtures. Production still refuses it. Public registration is
  the new `registration.public` setting, held in Core's settings, not in environment variables, and
  defaulting to `off`.
- **The initial-administrator enrollment and recovery** (ADR 0077) are unchanged, and stay the only
  way to create the first account until Stage 2.5's setup link replaces the command line. Invitations
  need an administrator to exist.
- **Contracts for the Dashboard and the Stage 2.5 installer.** These are the HTTP shapes, settled in
  implementation:
  - invitations: create, list (paged), get, resend, cancel;
  - the public enrollment endpoints: describe a credential, accept, decline, register (start and
    complete);
  - registration settings and limits: read, and change with `core.settings.general.manage`;
  - a `pnpm doctor` **enrollment** check: mail, the limiter, the origin, the registration state, and
    paused or failed sends.

  The installer may offer to set `registration.public` and to send the first invitations after
  enrollment.
- **Social sign-in (Google, Apple)** remains deferred, under the roadmap's rule:
  - a provider identity **links** to an existing account only through an explicit action by someone
    already signed in to that account;
  - it never silently creates a duplicate account because the provider's address matches;
  - a provider-verified address may later satisfy an invitation's address check (§4) only when the
    provider asserts that it is verified.

  Nothing here depends on any provider.

## Scenarios

**A one-person church.** Pastor Dana is the only administrator.

- Dana invites Kim, the secretary, with the role "Office", which contains `internal` permissions
  (granted through module-access delegation) and Signage's permissions, which Dana holds.
- Kim opens the email, chooses a name and password, and is signed in with exactly those roles.
- Dana later turns `registration.public` on, after `pnpm doctor` confirms mail and the limiter. New
  members register email-first and receive only the baseline. People offers each of them a
  "find my household" step, which they may skip without losing anything else.

**Dana tries to invite Kim into pastoral notes.** Dana is not a custodian of `pastoral.notes.view`
(`sensitive`), so the item is refused when the invitation is created (ADR 0078). Dana can still
invite Kim with the other items.

**A church with several administrators.** Administrators Pat and Sam; Ana is safeguarding custodian.

- Pat invites Lee as an Administrator. Pat holds the administrative permissions unscoped, so this is
  allowed. Sam is told when it is created and again when it is accepted, and Lee's acceptance needs a
  fresh sign-in.
- Before Lee accepts, Sam revokes Pat's Administrator role. When Lee accepts, every administrative
  item **fails revalidation**. Lee's account is created with the baseline only. Pat and Sam see why,
  and Sam may send a fresh invitation.
- Ana invites Mia into `safeguarding.cases.view` for one case scope, with the purpose "case worker for
  case 41". Ana is a custodian, so this is allowed, and Mia's acceptance needs a fresh sign-in.

**An existing account, the wrong session.** Jo already has an account as `jo@home.example`, and is
invited at `jo@work.example`.

- Signed in as `jo@home.example`, Jo is told this invitation is for another address, and is offered
  to switch accounts or to ask for it to be re-sent.
- Core never attaches it to the home account, and never merges the two.

**An existing Person.** People holds a Person for Ruth, with no account.

- Staff use People's "Invite Ruth", and the invitation carries People's context.
- Ruth accepts, which creates an account. Staff chose the Person and Ruth controls the invited
  mailbox, so People's step links the account to Ruth's Person after Ruth confirms it is her.
- **Had Ruth registered publicly instead**, People's step would receive her verified address once,
  through the registration identity assertion.
  - If People had already verified that same address on her Person, or Ruth enters a code sent to the
    phone number People had already verified for her, the link is made.
  - Otherwise it goes to staff review, and Ruth sees only "we'll connect your profile once someone at
    the church confirms it". Knowing her own birthday and street, which anyone in her neighbourhood
    might, would not be enough.

## Alternatives

- **Better Auth's `magic-link` or `email-otp` for email-first registration.** Rejected. Their tokens
  are stored in plain text by default, `magic-link` mints a session when a link is followed, and
  neither binds a token to an invitation's offer.
- **Better Auth's `organization` invitations.** Rejected. They bring a second role model beside ADR
  0076's, and invitations would grant organization roles rather than Ekklesia's sources.
- **Using Better Auth's verification JWT as the registration proof.** Rejected: it is not single-use
  (ADR 0038), so a captured link could complete a registration twice, or after supersession.
- **Password-first registration, then verification** (enabling the existing endpoint). Rejected by
  the roadmap. It also creates unverified accounts that an attacker can squat on, using another
  person's address.
- **Granting invitation items as decided at creation, with no revalidation.** Rejected. A revoked
  inviter's earlier invitations would re-create their old authority in others.
- **All-or-nothing acceptance.** Not chosen. One stale item would deny a new member every other item,
  and their account. Granting per item, with the failures visible, is listed below for confirmation.
- **Binding an invitation to whichever account opens it.** Rejected. A forwarded email would let
  anyone claim the offered access.
- **A mandatory CAPTCHA provider.** Rejected without demonstrated need. It is a seam, off by default.

## Decisions confirmed in review

1. **Core-owned single-use enrollment credentials** for invitations **and** public registration.
2. **Per-item acceptance.** Items that fail revalidation are visibly omitted, while the account and
   the passing items proceed.
3. **An optional baseline role for public registration**: off by default, and limited to classified
   `public` or `internal`, non-administrative permissions.
4. **The proposed expiry, resend, and rate limits.**
5. **The password policy:** a 15-character minimum for newly set passwords while authentication is
   password-only, a maximum of 128, the common-password list, support for password managers, no
   composition rules, and existing passwords preserved with no forced reset.

Better Auth's participation in Core's transaction is **not** an open decision. It is a **mandatory
proof** in implementation step 2, with a defined fallback (§1).

## Implementation sequence (each its own pull request, none started)

Steps 3 onwards need ADR 0076's storage and evaluator. Steps 4 and 5 need ADR 0075's
post-registration-step contracts where they use module context.

1. **Enrollment credentials and the durable limiter.**
   - The Core tables, hashing and generation, atomic consumption, superseding, purging, and the
     windowed limiter.
   - *Tests:*
     - concurrent consumption leaves exactly one success;
     - replay, expired, superseded, and revoked credentials are refused identically;
     - nothing is logged or returned;
     - the limiter is shared across two API processes and survives a restart;
     - network aggregation.
2. **Account creation through the enrollment path, beginning with the atomicity proof.**
   - The ADR 0035 sign-up instance is reused, now built over Core's transaction handle. The account is
     created verified, the password checks run, and sign-in follows completion.
   - *Tests:*
     - **all seven atomicity proofs of §1** (rollback, a single connection, crash simulation,
       concurrent redemption, partial failure, no ambient Better Auth context, the version guard);
       **or, if any fails**, the two-phase path with its reconciler under the same crash,
       concurrency, and partial-failure tests;
     - the account is identical to a Better Auth sign-up apart from `emailVerified`;
     - the public `/sign-up/email` stays refused in production;
     - **passwords:**
       - 14 characters are refused and 15 accepted when set by registration, invitation, reset, or
         change;
       - 129 characters are refused;
       - common and address-derived passwords are refused;
       - pasting is allowed;
       - spaces and Unicode are accepted;
       - **an existing account with an 8-character password still signs in**, and is not asked to
         reset;
     - `core.account.created` is appended in the same transaction.
3. **Public registration.**
   - *Tests:*
     - identical responses for every address state, including mail failure and limits, with timing
       padded;
     - an existing verified account gets the "already have an account" mail and no credential;
     - one pending registration per address under concurrency;
     - a completion that finds an account created meanwhile is refused;
     - abandoned pending registrations are purged;
     - the prerequisites gate production enablement;
     - the installation limit pauses registration and notifies administrators;
     - redirects accept only relative Dashboard paths.
4. **Invitations: creation and lifecycle.**
   - *Tests:*
     - every item passes ADR 0076's granting test at creation;
     - access-request, emergency, recovery, and relationship sources are refused as authority;
     - protected items require a custodian, and safeguarding items a purpose and scope;
     - self-invitation is refused;
     - administrative and protected invitations to new addresses are announced;
     - the resend, cancel, and decline limits;
     - a duplicate pending invitation is refused;
     - a pending invitation is immutable.
5. **Acceptance.**
   - *Tests:*
     - new account and existing account;
     - mismatched signed-in address refused;
     - changed address refused;
     - deactivated account refused;
     - already-held items not duplicated;
     - **revalidation:**
       - the inviter revoked, deactivated, or deleted between creation and acceptance;
       - the permission raised to protected;
       - the module removed;
       - a classification lowering still pending;
     - each failed item is dropped and audited while the account proceeds;
     - step-up required for elevated invitations;
     - **concurrent acceptance** of one invitation by two browsers: exactly one succeeds;
     - acceptance racing a cancellation: exactly one outcome.
6. **Module context and onboarding.**
   - Opaque context delivered only to the named module's step, and the registration identity
     assertion.
   - *Tests:*
     - another module never receives the context;
     - the assertion is refused:
       - to an undeclared module;
       - for another Account;
       - without a pending step of that module;
       - after the step is completed or dismissed;
       - beyond its re-issue allowance;
     - every issue is audited, and no Account-id or list form exists (structural);
     - People's automatic link is accepted only with one of the three kinds of verified evidence, and
       routes to staff review otherwise. Typed knowledge facts are never sufficient;
     - an absent or failing People module does not affect account creation;
     - steps never block sign-in or other modules;
     - reconciliation after People was down.
7. **The `pnpm doctor` enrollment check, and the Settings and installer contracts.**
