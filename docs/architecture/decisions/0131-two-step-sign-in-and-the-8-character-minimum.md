# 0131: Two-step sign-in with passkeys and authenticator-app codes, and an 8-character password minimum while it is on

- Status: Accepted on the maintainer's approval of the pull request that adds 0161 and 0165, which also
  brought this text up to date (§1, §3 to §5, §9, §10, §13). Nothing built on it merges before that.
  Proposed 2026-12-20. It records the maintainer's decisions of 2026-12-20:
  - **19:59 UTC:** plan a lower password minimum of 8 characters for Accounts protected by two-step
    sign-in. Email and text-message delivery are becoming provider modules
    ([#301](https://github.com/ZayinSoftware/Ekklesia/issues/301),
    [#307](https://github.com/ZayinSoftware/Ekklesia/issues/307)), so two-step sign-in uses passkeys
    and authenticator-app codes, which need neither.
  - **20:35 UTC:** the plan in [#309](https://github.com/ZayinSoftware/Ekklesia/issues/309), as
    recommended: 8 applies per Account, and only while that Account has two-step on; turning it off
    needs a 15-character password; one-time recovery codes; built in Stage 2, Track A, after 0.2.11.
- §8 amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: two keyholders agree before the second step of an
  administrator or a protected account is removed. Everybody else's is an administrator's, as here. What such an
  Account can open about people, and what it can give, rests afterwards until it is shown to be the same person (0162 §3c).
- Date: 2026-12-20
- Tracking: [#309](https://github.com/ZayinSoftware/Ekklesia/issues/309)
- Amends:
  - [0101](0101-password-security-policy.md):
    - §11 (decision G), the minimum once multi-factor authentication exists (§2 below);
    - §3, Better Auth's outer minimum (§2 below);
    - §2 and §2a, the seam's context and classification (§2 below).

    Everything else in 0101 stands: the list, the predictable rules, the optional breach check, the
    maximum, and counting in code points after NFKC.
  - [0079](0079-invitations-and-email-first-registration.md) §1, which allows the minimum to be
    revisited for Accounts protected by multi-factor authentication. This ADR revisits it.
  - [0117](0117-owner-password-reset-at-the-terminal.md) §8, which leaves to this ADR how the terminal
    reset treats a second factor (§9 below).
  - [0080](0080-security-audit.md) §3: its catalogue gains the actions of two-step sign-in (§12
    below). 0080 left multi-factor authentication to a later decision.
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §15: rotating the identity secret
    keeps app codes working, and compromise recovery removes every second step (§11 below).

  The texts of those ADRs are unchanged.
- Related: [0078](0078-protected-content-and-emergency-access.md) §5 (step-up),
  [0125](0125-address-only-trial-installations.md) (address-only trials),
  [0046](0046-installation-owned-branding.md) (the church's name), D7 and task 21a
  ([#40](https://github.com/ZayinSoftware/Ekklesia/issues/40)),
  [#310](https://github.com/ZayinSoftware/Ekklesia/issues/310) (signed-in devices),
  [#312](https://github.com/ZayinSoftware/Ekklesia/issues/312) (Ekklesia as a sign-in provider),
  [#314](https://github.com/ZayinSoftware/Ekklesia/issues/314) (sign in with Google or Apple).
- Read on 2026-12-20, not from memory:
  - **NIST SP 800-63B-4**, its authenticator requirements: passwords, look-up secrets, out-of-band
    devices, OTP authenticators, and syncable authenticators;
  - **Better Auth 1.7.19**'s `two-factor` plugin and **`@better-auth/passkey` 1.7.19**, from their
    published packages.

## Context

**Why every password needs 15 characters today.** ADR 0101 §3 asks for at least 15 code points for
every newly set password. §11 (decision G) keeps 15 "with or without MFA, until the ADR that
introduces MFA decides otherwise": NIST permits 8 only for a password used solely within multi-factor
authentication, and Ekklesia's passwords are usable on their own. The maintainer found 15 a lot to ask
of church staff and members.

**What NIST SP 800-63B-4 says:**
- **Passwords:** at least 15 characters when used on their own, at least 8 when used only as part of
  multi-factor authentication.
- **Email** SHALL NOT be used for out-of-band authentication. **Text messages and voice** (the PSTN)
  are *restricted*: a verifier that offers them must also offer an unrestricted alternative, and tell
  subscribers the risk.
- **Look-up secrets** (recovery codes): random, each usable once, and stored hashed, with a salt of at
  least 32 bits when a secret is shorter than 112 bits.
- **OTP authenticators** (app codes): each code accepted only once while it is valid; failed attempts
  rate-limited; the shared secret protected.
- **Syncable authenticators** (synced passkeys) are cryptographic authenticators whose keys can be
  exported through their sync service, acceptable up to AAL2.

**Delivery is becoming modules.** Core will relay `email.send` and `sms.send` to an installed provider
module, and a church may install neither (#301, #307, ROADMAP §3.3 in pull request #308). A second step
that needs delivery would fail exactly where no provider is installed, and NIST bars email anyway.

**What the pinned Better Auth (1.7.19) offers:**
- **The `two-factor` plugin,** in `better-auth/plugins`:
  - TOTP (6 digits, 30-second steps, one step either side accepted); codes sent through a callback,
    which this ADR does not use; and backup codes (10 of 10 characters);
  - a lockout after 5 failed second steps, and a per-path rate limit;
  - "trust this device" for 30 days;
  - password sign-in answers `twoFactorRedirect` when the Account has `twoFactorEnabled`.
- **Its gaps against NIST and Ekklesia:**
  - nothing records an accepted TOTP code, so one code works more than once inside its window;
  - backup codes are stored encrypted (`storeBackupCodes: "encrypted"`), not hashed, and compared after
    decrypting;
  - the TOTP secret and the backup codes are encrypted with Better Auth's secret, which is Core's
    identity secret (`EKKLESIA_IDENTITY_SECRET`). 1.7.19 also accepts versioned `secrets`, and decrypts
    by the version in each envelope;
  - it asks for the second step only after `/sign-in/email`, `/sign-in/username` and
    `/sign-in/phone-number` (`signInPaths`). Every other sign-in method, such as a passkey, a social
    provider or a magic link, skips it.
- **`@better-auth/passkey` 1.7.19,** a separate package on `@simplewebauthn/server` 13:
  - the relying party is the base URL's host name;
  - user verification defaults to `preferred`;
  - a passkey is a sign-in of its own: the two-factor plugin has no passkey method.
- **Neither is configured today.** `core/tests/password-enforcement.test.ts` already notes that the
  two-factor plugin's timing hash is on paths 0101 §2 does not classify.

**Passkeys need a domain name.** WebAuthn needs a secure context and refuses an IP address as the
relying party, so an address-only trial (0125) can't use them. A passkey is bound to the domain it was
made for.

**What already waits on this ADR:**
- 0117 §8: how the terminal reset treats a second factor, and how a second factor is recovered;
- 0078 §5: "Once MFA exists, a second factor is required" for an emergency-access step-up;
- 0080 §3: the audit of multi-factor authentication.

## Decision

### 1. Two-step sign-in, and what counts as a second step

- **Optional, per Account.** The person turns it on and off in **Your account → Security**.
- **Not optional for the platform owner while the Dashboard has a public address**
  ([0161](0161-when-the-dashboard-may-have-a-public-address.md) §3). The address can't open before the
  owner has a confirmed second step, and Core refuses to end two-step while it is open.
- **App codes and recovery codes are built first** (§13). Until passkeys exist, "second step" below means
  an app code.
- **The second steps** are an **authenticator-app code** (TOTP) and a **passkey**. Recovery codes (§5)
  are a fallback, never a second step on their own.
- **Never an email or text-message code,** and nothing else that needs a delivery provider module.
- **Two-step is on** for an Account when password sign-in to it cannot complete without one of its
  second steps.
- **A passkey after a password.** A passkey answers the second step after a password, as an app code
  does. Better Auth's two-factor plugin has no passkey method, so the implementation must first prove,
  through Better Auth's public plugin API and without copying its internals, that a passkey assertion
  with user verification completes the pending two-step sign-in. If it cannot, the second step after a
  password is an app code, a passkey stays a sign-in of its own (§6), and this ADR is amended before
  that pull request merges.
- **The issuer the authenticator app shows** is the church's configured name (0046), or the
  installation's host name when none is set. Never a hard-coded product name.
- **An address-only trial (0125)** offers app codes only.
- **"Trust this device" is not offered.** Every password sign-in asks for the second step. Offering it
  later needs an amending ADR.

### 2. The minimum follows the Account's state when the password is set

- **A password set while the Account has two-step on needs at least 8 code points.** Otherwise 15. The
  maximum stays 128.
- **Every other check in 0101 applies at 8 as at 15:** the common-password list, the predictable rules,
  the optional breach check, NFKC, and counting in code points.
- **Not a setting.** The two minimums are fixed in code, the same in development, test and production
  (0101 §1). Only the Account's own state chooses between them.
- **The seam reads that state authoritatively** (0101 §2a), from the same source as the rest of the
  Account's context:
  - a reset: the Account the token names;
  - an authenticated change: the session's Account, re-read from its row;
  - creation: an Account being created has no second step yet, so it needs 15. If M5's enrollment
    design sets up a second step before the first password, that password may be 8; the enrollment
    task decides and tests it.

  A failure to read the state fails closed, with `PASSWORD_CHECK_FAILED`, and never falls back to 8.
- **Better Auth's outer minimum** (0101 §3) becomes **8** UTF-16 code units. It is one static bound
  for every instance, and 8-character passwords must be possible. So if the seam were ever missing
  from an instance, Better Auth alone would allow 8, not 15. 0101 §2's guards keep the seam on every
  instance (one options builder, and any unclassified path refused), and a test proves a 14-character
  password refused for an Account without two-step on every path.
- **The two-factor plugin's own password checks** (turning two-step on or off) verify a password and
  never set one. Any `password.hash` call they make is timing only, classified like `/sign-in/email`,
  and 0101 §2's upgrade test lists them.
- **The shell's live hint** shows the minimum for the signed-in Account. The reset page has no
  session, so it states both ("At least 15 characters, or 8 with two-step sign-in", wording decided in
  the implementation), and the server decides.
- **Existing passwords are untouched** (0101 §9). Turning two-step on never forces a change.

### 3. A short password never stands alone

**No Account ever has a password shorter than 15 code points while password sign-in to it can
complete without a second step.** Every path that ends two-step keeps this:

- **The person turns two-step off, or removes their last second step.** They give their password and
  a second step, both in that request, each time. An answer that
  [0165](0165-the-sign-in-is-asked-for-again-before-critical-changes.md) still counts doesn't replace it.
  The server measures the password it has just
  been given. If it is shorter than 15, the person chooses a new password that meets the 15 rule in the
  same operation, and two-step ends only when it is set. No password length is ever stored.
- **Someone else removes it:** an administrator (§8), the host operator (§9), or compromise recovery
  (§11). They have no password in hand to measure, so the same operation invalidates the password
  credential, unless it also sets a new password that meets the 15 rule.
- **Turning two-step off and setting a password are serialized per Account,** so no interleaving of
  the two leaves a short password standing alone.
- **No other sign-in method skips the second step** (§7).

### 4. App codes

- **Setting up:** the person gives their password. Better Auth makes the secret. It is shown once, as a QR
  code and as text, and two-step is on only after the person enters a code from their app.
- **Another app,** for a new phone, replaces the one before. 0165 asks for a code of the old one first. A
  person who has lost it and signed in with a recovery code may use another recovery code for this one
  replacement, and for nothing else. The new app takes the old one's place in one step, which ends every other
  sign-in of the Account (0165 §3).
- **Stored** encrypted with the identity secret, as Better Auth does (§11 for rotation and compromise).
- **Each code is accepted once.** Core refuses a code already accepted for that Account while it is
  still valid. The mechanism, for example a short-lived record of accepted codes checked before Better
  Auth verifies, is the implementation's.
- **Rate limits:** Better Auth's lockout after failed second steps stays, with Core's request limits on
  the new paths.
- **The clock:** a wrong server clock makes every code fail, so Doctor reports whether the host's
  clock is synchronized.

### 5. Recovery codes

- **Ten codes, each usable once,** made when two-step is turned on and shown once. The person can make
  a new set at any time, once 0165 has asked for the sign-in again, and a new set voids the old one.
- **Stored only as salted hashes,** as NIST asks for look-up secrets: never in a form that gives the
  codes back. The implementation chooses the hash, at least NIST's (a salt of 32 bits or more), and how
  it plugs into Better Auth (its `storeBackupCodes` encode option, with the presented code hashed the
  same way before Better Auth compares it). If Better Auth's options and hooks can't do it, Core
  verifies recovery codes itself, and this ADR is amended before that pull request merges.
- **A second exception to 0038's "no token hashing in Core",** beside 0121's, in one file that the
  structural test names.
- **Using one** completes a pending sign-in once, and spends it. The person is then asked to check
  their second steps.
- **Recovery codes alone are not two-step.** Removing the last app or passkey ends two-step (§3) and
  voids the codes.

### 6. Passkeys

- **Through `@better-auth/passkey`.** Hardware security keys work the same way: both are WebAuthn.
- **The server requires user verification on every passkey use,** so every use proves the device and
  the person's fingerprint, face or device PIN:
  - adding a passkey;
  - a passkey sign-in on its own;
  - a passkey as the second step after a password (§1);
  - a passkey answering a step-up (§10).

  The server refuses any registration or assertion whose authenticator data lacks the user-verified
  flag. Asking the browser for user verification is not enough on its own. In 1.7.19 one option,
  `authenticatorSelection.userVerification: "required"`, sets both what the browser is asked for and
  the server's `requireUserVerification`, at registration and at sign-in. Core's own checks for the
  second step (§1) and step-up (§10) require the flag themselves.
- **A test for each of those four uses** presents a response without the user-verified flag and
  expects a refusal, so a library default or an upgrade can't weaken the requirement unnoticed.
- **The relying party** is the installation's public host name. An address-only trial has none, so it
  offers no passkeys.
- **A passkey sign-in on its own,** without a password, is allowed for any Account that has one,
  whether two-step is on or off. With user verification it is already two factors, and Better Auth
  does not ask a passkey sign-in for a second step.
- **A changed domain** makes every passkey stop working. Whatever changes the installation's public
  host name warns of it first. People then sign in with a password and an app code or a recovery code,
  and add their passkeys again.
- **One WebAuthn library.** Two-step's passkeys and task 21a's governance credentials use the same
  library. 21a's review confirms `@better-auth/passkey` (on SimpleWebAuthn), or names the one both use.

### 7. No sign-in method skips the second step

- **After any sign-in method other than a passkey,** an Account with two-step on completes its second
  step before it gets a session.
- **Better Auth 1.7.19 does that only for its three password paths.** So no other sign-in method is
  offered to an Account with two-step on until that method asks for the second step too. A social
  sign-in (#314) for such an Account is refused until then.
- **A tripwire test** lists every sign-in path the configured plugins expose, and fails when one is
  neither covered by the second step nor a passkey sign-in. A Better Auth upgrade or a new plugin can't
  add a way around two-step unnoticed.
- **Signing in to another app through Ekklesia** (#312) is decided there.

### 8. Losing the second step

- **First, a recovery code** (§5).
- **An emailed password reset (0038) never changes two-step.** A reset link alone signs nobody in: the
  next sign-in still asks for the second step. The new password may be 8 or more, because two-step
  stays on.
- **Device and recovery codes both lost:** an administrator removes the Account's two-step, after
  confirming who the person is outside Ekklesia, for example in person.
  - A new administrative action, under the permission that manages Accounts (task 21). For a protected
    Account it is a protected operation, whose approval task 21a decides.
  - **Only where the person can then set a password.** The removal needs a **recovery route** for that
    Account: a password reset it can receive without the administrator. That is either:
    - mail (Core's own, ADR 0107, or an installed email provider module) to the Account's verified
      address; or
    - the reset that works without any delivery provider, which the delivery-provider decision is to
      add (#307, ROADMAP §3.3 in pull request #308).

    Without a route, the removal is refused before anything changes, and the administrator is told
    why. It never removes a person's second steps and leaves them unable to set a password.
  - **The recovery path is committed with the change; delivering it comes after.** A credential
    change and an outside mail server can't be committed together, so the two are kept apart:
    - **One transaction** checks the route, removes every second step and recovery code, ends every
      session, invalidates the password (§3), and creates the Account's password-reset token, through
      the same reset path as ADR 0038's, stored as every reset token is. When it commits, a usable
      reset already exists. If any part fails, nothing changes.
    - **Delivery follows the commit.** The administrator sees whether the mail server accepted the
      reset, and the audit record of the removal says so. A failure loses only the message, never the
      path.
    - **Retrying is explicit, never a silent loop.** Core has no durable mail outbox (0038 leaves one
      to later), and this ADR adds none. While the Account has no usable password, the administrator's
      view of it offers **Send reset again**, which issues a new link through the same path. The person
      can also ask for a reset from the sign-in page at any time, as for a forgotten password, because
      the route is mail to their own verified address. A link that was never delivered expires within
      the hour, as every reset link does.
    - **So nobody is stranded by a failed delivery.** The Account stays recoverable through either
      retry for as long as the route exists, like any Account whose password is forgotten.
    - **Through the provider-independent reset,** the same transaction commits that reset, and its
      decision says how it reaches the person and how it is retried.
  - The person then sets a new password, of 15 or more, through that reset.
  - The administrator never sees or sets the person's password or second step.
- **This is a dependency.** On an installation with neither mail nor the provider-independent reset, a
  person other than a platform owner who has lost both their device and their recovery codes can't be
  recovered in the product until one exists. Turning two-step on there says so, and asks the person to
  keep their recovery codes safe.
- **A platform owner** can also be recovered at the server's terminal (§9).

### 9. ADR 0117's terminal reset

- **By default it never touches a second step,** as 0117 §8 requires. It changes only the owner's
  password, sessions and reset tokens. The new password follows §2: 8 or more if two-step is on.
- **A separate, explicit option** (indicatively `--remove-two-step`), with its own confirmation, also
  removes every second step and recovery code of that owner. The new password entered at the terminal
  must then meet the 15 rule. It is audited as the operator's action. A reset never implies it. While the
  Dashboard has a public address, the option closes that first, and says so (0161 §3).

### 10. Step-up (0078 §5)

This is the strict form, for emergency access and approvals. Ordinary critical changes, such as installing a
module, ask as 0165 decides: for an app code alone where two-step is on.

- **For an Account with two-step on,** step-up also asks for one of its second steps: an app code or a
  passkey, never a recovery code.
- **0078 §5 stands:** emergency access needs a second factor once multi-factor authentication exists.
  So once this is built, an Account without two-step can't complete that step-up.
- **Governance approvals** use what task 21a decides.

### 11. The identity secret, backups, and compromise

- **A planned rotation** of the identity secret (0102 §15, S12's `rotate`) keeps app codes working:
  every app-code secret is re-encrypted under the new secret before the old one is discarded. How
  (Better Auth's versioned `secrets`, or Core re-encrypting) is the implementation's choice. The
  rotation still invalidates every signed cookie, as 0102 §15 requires. Recovery codes are hashed, so
  rotation doesn't touch them.
- **A restore** brings back the identity secret with the data (0102 §11), so app codes keep working.
  The restore test signs in with an app code on the new machine.
- **Compromise recovery** (0102 §15) already invalidates every password credential. Once two-step
  exists, it also removes every app-code secret, recovery code, and passkey: a compromised database and
  identity secret expose the first two, and whoever could write the database could have added a
  passkey. People set them up again after their reset.
- **No new plaintext personal field** (0081 §1's register is closed). The app-code secret is
  encrypted, and recovery codes are hashed. A passkey row holds a public key, a credential id and
  counters. Core gives a passkey no free-text name: it is shown by the kind of authenticator and when
  it was added.

### 12. Audit, and sessions

- **New `authentication` actions** in the one registry (`core/src/audit/actions.ts`), names
  indicative:
  - `auth.two-step.enabled` and `auth.two-step.disabled`, by the person;
  - `auth.two-step.removed`, by an administrator or the operator, attributed to them;
  - `auth.passkey.added` and `auth.passkey.removed`;
  - `auth.recovery-codes.created` and `auth.recovery-code.used`;
  - a failed second step, recorded as `auth.signin.failed` is, with its own reason.
- **Never recorded:** a code, a secret, a recovery code, or passkey key material.
- **Security notices** to the person about these changes come with M7's alerts (task 45), where a mail
  provider is installed.
- **Other devices:** turning two-step on, and changing the password, offer to sign out the person's
  other devices (#310).

### 13. When it is built

- **Stage 2, Track A, task 26d, in three parts** ([0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md)):
  1. **App codes, recovery codes, the minimum and §3,** and the terminal's option (§9). They need neither
     task 21a nor recovery (task 25). They come in 0.2.16, with the first part of step-up (0165), because the
     owner needs them before the Dashboard can have a public address.
  2. **The administrator's removal** (§8), with recovery, in 0.2.18, before staff get Accounts.
  3. **Passkeys** (§6), after task 21a has chosen the WebAuthn library, in 0.2.19.
- **Invitations and registration** (tasks 29–34) need the first two parts, not passkeys, so they can offer
  two-step from their first version. People (Stage 4) stores no real member's data before them.
- **It joins Stage 2's exit criteria,** and so the 0.3.0 gates.
- **Each part is a pull request of its own,** or several.

### 14. Tests

Through the paths that really run:
- with two-step on, 8 code points accepted and 7 refused; without it, 14 refused; on reset, change, and
  creation;
- a failure to read the two-step state fails closed;
- while the Dashboard has a public address, the owner can't end two-step, on any path, and the terminal's
  option closes the address first;
- a recovery code sets up a new app after a sign-in with another one, and does nothing else;
- turning two-step off with a password shorter than 15 needs a new password of 15 or more in the same
  operation, and with one of 15 or more does not; removing the last second step does the same;
- turning two-step off and setting a password concurrently never leaves a short password alone;
- an app code works once, and is refused the second time inside its window;
- recovery codes are stored only as salted hashes, each works once, and a new set voids the old;
- an emailed reset leaves two-step on, and the next sign-in asks for it;
- the terminal reset keeps the second step, and the explicit option removes it and needs 15;
- an administrator's removal ends every session and invalidates the password;
- on an installation with no recovery route, the administrator's removal is refused and changes
  nothing; with mail and a verified address, it sends a reset, and the person sets a password of 15 or
  more and signs in; and once the provider-independent reset exists, its decision adds the same test
  without mail;
- the removal's transaction commits a usable reset token with the credential change, and a failure
  inside it changes nothing;
- delivery failing after the removal commits: the administrator is told it wasn't sent, the audit
  record says so, and both **Send reset again** and the person's own reset request from the sign-in
  page deliver a working link, through which the person sets a password of 15 or more;
- the server refuses a passkey response without the user-verified flag, for adding a passkey, a
  passkey sign-in, a passkey as the second step, and a step-up;
- the sign-in path tripwire (§7);
- an address-only trial offers no passkeys;
- a rotation keeps app codes working, and compromise recovery removes every second step;
- the audit records, without any secret.

## Consequences

- A person who turns on two-step may use a password of 8 or more, and their Account is safer than with
  a 15-character password alone.
- Two-step sign-in works with no email or text provider module installed.
- Better Auth's outer minimum drops to 8, so the seam is all that stands between an Account without
  two-step and an 8-character password. 0101 §2's guards carry that.
- 0101's single policy holds: the minimums are fixed in code, and only the Account's state chooses.
- Once built, emergency access (0078 §5) needs two-step on.
- A domain change costs everyone their passkeys.
- Losing both the device and the recovery codes needs an administrator and a recovery route (§8).
  Until the provider-independent reset exists, an installation without mail can't recover a non-owner
  that way, and says so when two-step is turned on.
- Core takes on what Better Auth 1.7.19 lacks: single-use app codes, hashed recovery codes, a passkey
  as a second step, and the sign-in path tripwire. Each has a test that fails when a Better Auth
  upgrade changes what it relies on.

## Alternatives not taken

- **8 only when the church requires two-step for everyone.** Offered to the maintainer and not chosen:
  it helps nobody until a church requires it.
- **15 for everyone, with or without two-step.** Offered and not chosen.
- **Email or text-message codes.** NIST bars email and restricts text messages, and both need a
  provider module a church may not install.
- **Storing whether a password is shorter than 15,** to decide when two-step is turned off. It records
  something about the password and isn't needed: the server measures the password it is given then.
- **Always asking for a new password when two-step is turned off.** Needless for a password that
  already meets 15.
- **"Trust this device for 30 days."** Not in the first version (§1).

## Left to later decisions

- Requiring two-step for administrators once there is no platform owner, for a role, for everybody who can open
  people's information, or for everyone. For the platform owner 0161 decides it.
- What an Account that signs in to another app through Ekklesia needs (#312).
