# 0101: One server-side password policy, enforced where Better Auth hashes a new password, for every path that sets one

- Status: **Accepted** (#271).
  - **Approved by the maintainer on 2026-11-30,** on independent review of `e983b7d` in the
    documentation mirror (PR #307). The approval covers:
    - decisions A–G as recommended, with the items stated alongside them (the first review);
    - the amendments for the five review points (`649af61`, `e983b7d`);
    - the choices first proposed at `e983b7d`:
      - the `/reset-password` limiter rule;
      - `PASSWORD_CHECK_FAILED` and its `503`;
      - the `busy` cause;
      - the single-use, in-process handoff;
      - hook-based reporting under ADR 0080's flood bounds;
      - every numeric limit.
  - **One clarification recorded on acceptance,** at the maintainer's direction: the
    generated-passphrase measurement (§4) is empirical evidence, not a guarantee.
  - **No further architectural revision,** unless implementation exposes a concrete problem.
  - **Merged** as `c038769` (PR #307, 2026-11-30); post-merge CI on `main` (run 847) passed.
  - **Clarified on review of pull request 1** (PR #308, 2026-11-30), at the maintainer's direction.
    The approved decisions and corrections are written into §3, §5 and §7, each marked *(review of
    #308)*:
    - neither of Better Auth's outer bounds writes a refusal record; the guards stay (§3, §7);
    - `@` stands for `a`, and still also reads as nothing, so nothing refused before is accepted now
      (§5);
    - the decoration is counted at the two ends together, and never removed only in part; a
      character at a context word's edge stays the word's (§5);
    - an empty comparison form, nothing but whitespace and separators, is refused (§5);
    - expected constructions are refused as `PASSWORD_COMMON` (§5).
  - **Decided on review of pull request 2** (PR #312, 2026-11-30), at the maintainer's direction.
    Written into §4 and §8, each marked *(review of #312)*:
    - the list holds 1,000,000 entries, the ceiling of decision B, as the measurement justified (§4);
    - a missing, unreadable, or damaged list is refused with `PASSWORD_CHECK_FAILED`'s `503`, the same
      code as §2a's failures (§4, §8);
    - a list failure lasts until the process restarts (§4);
    - Doctor reports a failed list as a failure, so the installation reads as not ready (§4);
    - the list's loader is its own Core module, `core/src/password-list/`, outside
      `core/src/identity/`, and identity's boundary tests are unchanged (§4);
    - no further rule for passwords of separators and one or two characters (§4, §5);
    - the low offline coverage measured is empirical, and does not establish the strength of the
      passwords that pass (§4).
  - **Decided and corrected on review of pull request 3** (PR #316, 2026-11-30), at the
    maintainer's direction. Written into §6 and §7, each marked *(review of #316)*:
    - a malformed breach-check setting stops the API and the initial-owner command, naming only the
      variable, and Doctor fails it (§6);
    - a degraded check is recorded with outcome `failed`, and its cause as the reason (§7);
    - the budget is all or nothing: an evaluation that needs two requests, with one left, sends
      neither (§6);
    - a `503` is `invalid-response` (§6);
    - Doctor: off passes, an unreachable service warns, a malformed setting fails (§6);
    - a measured padded answer, recorded as a sample, not every answer's size; the 1 MiB cap stands
      (§6);
    - the client connects directly over HTTPS, with no forward-proxy support (§6);
    - the installer's question waits for the Stage 2.5a installer (§6);
    - two concurrency corrections, made before merge: the breaker's transitions, and the budget
      counted from when each request is sent (§6);
    - task 24a is complete, and #271 is closed, only after PR #316 merges and CI on `main` passes.

    Approved for merge at `ed52db1`, with both concurrency corrections and the further §6 amendments
    on them accepted, to remain in this ADR.
  - **Implementation: complete** (2026-11-30). All three pull requests (*Implementation*) are merged,
    each with post-merge CI on `main` passing, so task 24a is complete and #271 is closed.
    - **Pull request 1** (the policy and its paths) merged as `6be6897` (PR #308, 2026-11-30);
      post-merge CI on `main` (run 851) passed.
    - **Pull request 2** (the bundled list and its update tooling) merged as `a090ab4` (PR #312,
      2026-11-30); post-merge CI on `main` (run 855) passed.
    - **Pull request 3** (the optional breach check) merged as `b13b903` (PR #316, 2026-11-30);
      post-merge CI on `main` (run 858) passed.
    - **Still to come, in Stage 2.5a:** its scope's "installer's question". The Stage 2.5a installer,
      not started, must ask the operator whether to turn on the optional breach check, off unless the
      operator chooses it (§6, decision D). Pull request 3 provides the setting it will set (decided
      on review of #316).
  - **Amended by [0117](0117-owner-password-reset-at-the-terminal.md) (2026-12-11):** §2, §8 and §12
    gain one more caller of the `/reset-password` path, in process: the host operator's terminal reset
    of a platform owner's password, which reads the new password only at a terminal, never from a
    pipe.
- Date: 2026-11-30
- Implements: the Stage 2 plan's
  [D8](../../development/stage-2-implementation-plan.md#d8-password-security-policy) and task 24a
  (#271), scheduled as the first item of Stage 2.5a (#303).
- Amends:
  - [0079](0079-invitations-and-email-first-registration.md) §1 *Passwords*:
    - its "no external breach service" (§6);
    - the list's source (§4);
    - how length is counted, and Better Auth's own bounds (§3);
    - the paths covered (§12).

  Everything else in 0079 stands.
  - [0035](0035-initial-platform-owner-bootstrap.md): the initial-owner command looks up the address
    before it asks for a password, and checks the password before asking for confirmation (§8). Its
    8–128 bounds give way to this policy. Its shape, adoption, and "never an argument, a variable, or
    an echo" are unchanged.
  - [0080](0080-security-audit.md) §3 (decision E, approved): two `authentication` actions added
    (§7).
  - [0038](0038-email-verification-and-password-recovery.md): its abuse controls gain one limiter rule,
    for `/reset-password` (§7). The reset flow itself is unchanged: a refused reset neither spends its
    token nor revokes a session.
- Related:
  - [0035](0035-initial-platform-owner-bootstrap.md): the initial-owner command and its separate Better
    Auth instance;
  - [0011](0011-identity-http-transport-and-public-enrollment.md) and
    [0017](0017-public-request-perimeter-hardening.md): password-first sign-up, development and test
    only;
  - [0077](0077-administrative-authority-without-a-permanent-owner.md): `admin:enroll-initial`, which
    keeps ADR 0035's password handling, and its Core library function for the Stage 2.5 installer;
  - [0080](0080-security-audit.md): the audit catalogue;
  - [0046](0046-installation-owned-branding.md): the church's configured name.
- Standards read on 2026-11-30, not from memory:
  - **NIST SP 800-63B-4** (final, published 31 July 2025), §3.1.1 and Appendix A;
  - **OWASP ASVS 5.0** chapter V6, §6.2, read from the `master` branch of `OWASP/ASVS` rather than a
    tagged release;
  - **the OWASP Authentication Cheat Sheet.**

## Context

**The product decision** (D8, maintainer, 2026-11-26) requires:
- one mandatory server-side policy on every path that sets or changes a password;
- a bundled, offline, versioned, integrity-checked common-password list;
- rejection of passwords derived from the church's name, its domain, and the Account's name and
  email;
- an optional, privacy-preserving compromised-password check;
- at least 15 characters, with no composition rules and no rotation, and password managers
  working;
- existing Accounts untouched;
- no password material anywhere.

It leaves seven questions for this ADR. ADR 0079 already fixed 15 to 128 characters, a list of about
100,000 common passwords, and an address check, and it said "No external breach service is used".

**What the code does today** (Better Auth 1.7.19, read from its source):
- **Bounds:** every Better Auth instance Core builds (`core/src/identity/runtime.ts`,
  `core/src/identity/bootstrap-identity.ts`) pins `minPasswordLength: 8` and `maxPasswordLength: 128`.
  The shell mirrors them for form feedback (`surfaces/shell/src/auth-protocol.ts`).
- **Normalization and counting:** Better Auth hashes `password.normalize("NFKC")` with scrypt. Its
  length bounds, though, count UTF-16 code units of the raw input. It checks the maximum at sign-in
  too.
- **The one funnel:** every endpoint that sets a password calls the instance's `password.hash`:
  `/sign-up/email`, `/reset-password`, `/change-password`, and the server-only `setPassword`.
- **Hashing for timing only:** two calls hash a password that is never stored, to equalize timing.
  One is sign-in for an unknown address or an Account without a credential. The other is sign-up for
  an address that already exists.
- **Better Auth's own Have I Been Pwned plugin** wraps `password.hash`, filtered by endpoint path for
  exactly that reason. It fails **closed**: if the service is unreachable, no password can be set.
- **The HTTP surface:** only `/sign-up/email` (refused unless `publicSignupEnabled`, never in
  production) and `/reset-password` set passwords (`apps/api/src/auth-endpoints.ts`).
- **The initial-owner command** creates its Account through the separate in-process instance of
  ADR 0035:
  - It reads the password **before** it knows whether it will create an Account.
  - For an address that already has one, it grants ownership and leaves that Account's password
    unchanged.
  - It runs in the reference deployment's `migrate` service. That service has the installation's env
    file (with `EKKLESIA_IDENTITY_BASE_URL` and the origins) and the `egress` network.
- **Truncation in the shell:** the reset form's new-password fields carry `maxLength={128}`. In the
  smoke's pinned Chromium, inserting 174 characters into such a field kept 128 of them, silently. A
  password manager would save all 174, and sign-in would then fail.
- **No church name is stored yet.** ADR 0046 is Proposed. Stage 2.5a configures the church's identity
  in the Dashboard **after** the first owner signs in.

**What the standards say:**
- **NIST SP 800-63B-4 §3.1.1.2:**
  - at least 15 characters for a password used alone, and at least 8 when used only within
    multi-factor authentication;
  - SHOULD permit at least 64;
  - each Unicode code point counts as one character, and NFC normalization SHOULD be applied before
    hashing;
  - new and changed passwords SHALL be compared with a blocklist of commonly used, expected, or
    compromised values, including context-specific words, with "the entire password" compared,
    "not substrings or words that might be contained therein";
  - on rejection, the verifier SHALL give the reason, and SHALL offer guidance;
  - no other composition rules, and no periodic change. A change SHALL be forced on evidence of
    compromise;
  - password managers and autofill SHALL work, paste SHOULD, and showing the password SHOULD be
    offered;
  - Appendix A: the list need only hold entries that meet the minimum length.
- **OWASP ASVS 5.0:**
  - 6.2.1: at least 8, with 15 "strongly recommended";
  - 6.2.4: check against at least the top 3,000 common passwords;
  - 6.2.8: verify the password exactly as received, without truncation or case transformation;
  - 6.2.9: permit at least 64;
  - 6.2.11 and 6.1.2: a documented list of context-specific words;
  - 6.2.12: a breached-password check.

**The candidate list, measured:**
- **Size:** the NCSC 100k list in SecLists has 99,839 entries, about 835 KB. Only **331** entries
  (0.33%) have 15 or more characters, and the first is at rank 1,088. Of those 331, 26 are a single
  repeated unit or one run along a keyboard row, the alphabet, or the digits.
- **Licence chain not established:**
  - SecLists is MIT-licensed by its author.
  - The NCSC's original post and file are withdrawn: the post shows a removal notice, the file
    returns 404, and the archived copies could not be reached from this environment.
  - NCSC content is Crown copyright under the Open Government Licence v3.0, with attribution, and that
    licence excludes third-party material. The list is reported to derive from Have I Been Pwned's
    breach data, which could not be confirmed here.
- **The alternative's terms:** Have I Been Pwned's terms (clause 1.3) let Pwned Passwords, "including
  the range API and downloadable hash sets", be used for any lawful purpose, including in commercial
  products, without attribution.

## Decision

### 1. One policy, in Core, with nothing that weakens it

- **One function** (in `core/src/identity/`, name indicative) decides every newly set password:
  `evaluateNewPassword(candidate, context)`. It answers *accepted*, or *refused* with one reason:
  length, common, predictable, or compromised.
- **Every caller uses that same function; none reimplements or relaxes it.**
  - The Better Auth seam (§2) is the enforcement.
  - The host commands (§8) call it for early feedback.
  - The shell mirrors only the length bound, for live feedback (DESIGN §7.6), and a test keeps the
    two equal.
- **Fixed in code, the same in development, test and production:** the minimum, the maximum, the
  list, and the predictable-password rules. The only setting is the optional breach check (§6), and
  turning it off never removes a local check. Tests inject a stub breach checker. No configuration
  can weaken the policy, which meets the roadmap's rule that development and test installations
  "cannot weaken production governance or password policy".
- **The Stage 2.5a installer validates no password itself.** It runs
  `identity:create-initial-owner`, handing it the terminal or a pipe (§8). Or it calls the Core
  library function behind the command, as ADR 0077 plans for enrollment. Either way the policy runs
  inside Core, so there is no installer-side validation to drift, and the installer never stores or
  logs the password (ADR 0077).

### 2. Enforcement: Better Auth's password-hashing seam, on every instance Core builds (question 1)

**How it works:**
- Core sets Better Auth's documented `emailAndPassword.password.hash` option to a function that
  classifies the call by its endpoint path, evaluates the policy where a password is being set, and
  then calls Better Auth's own default hash.
- The stored format and `verify` are unchanged, so every existing hash still verifies.

| Endpoint path | What the hash call is | Policy |
| --- | --- | --- |
| `/sign-up/email` | A new Account: development and test sign-up over HTTP, and every in-process creation (the initial owner, the installer's owner, recovery's new Account (25), `admin:enroll-initial` (27a), enrollment (30), invitations (32), registration (34)) | Evaluated, with the Account context of §2a |
| `/reset-password` | A reset (ADR 0038), after Better Auth has validated the token and found the Account | Evaluated, with the Account context of §2a |
| `/change-password` | Not exposed over HTTP today; any later authenticated change | Evaluated, with the Account context of §2a |
| `/sign-in/email` | Timing only: an unknown address, or no credential | Not evaluated; hashed exactly as now |
| No path (the server-only `setPassword`), or any other | Unknown | **Refused** with the generic failure, never hashed unchecked |

- **No enumeration through sign-up.** A sign-up for an address that already exists is evaluated
  too, so a refused password is refused whether or not the address exists.
  - **The condition:** this holds because Better Auth hashes for an existing address only when it
    gives its generic duplicate response, which it does whenever `autoSignIn` is false.
  - **Core's instances qualify:** every one sets `autoSignIn: false`, and a test keeps that so.
- **A refused reset leaves the token unspent.** The seam refuses before Better Auth writes or
  consumes anything, so the person can try again.

**Proven, and still to prove:**
- **Proven in the lab on the pinned release** (its memory adapter):
  - the seam sees the path and body for an in-process `auth.api.signUpEmail`, including for an
    existing address;
  - it sees them for `/reset-password`, in process and over HTTP;
  - it sees `/sign-in/email` for the timing hash;
  - it resolves §2a's context: on `/reset-password`, through Better Auth's own adapter, from the
    token to the Account; on `/change-password`, from the resolved session to the Account row.
- **Mandatory proofs for the implementation**, on Drizzle and PostgreSQL, before anything relies on
  them:
  1. the same classification for every row of the table;
  2. the same for ADR 0079's transaction-bound sign-up instance;
  3. no evaluation, and no hash, when the endpoint context is missing;
  4. §2a's context resolution: the reset's two lookups through Better Auth's adapter in the same
     request, and the resolved session on `/change-password`.

  If any fails, the fallback is to evaluate in every Core caller before it reaches Better Auth, keep
  the seam as a backstop that refuses any setting path without a fresh evaluation, and record that
  in this ADR before merging.

**Guards against drift:**
- **One options builder.** Every Better Auth instance Core constructs takes its `emailAndPassword`
  options from one Core builder, and a test fails on any `betterAuth(` call that doesn't.
- **An upgrade test.** It enumerates the pinned release's `password.hash(` call sites and their
  paths, and fails when an upgrade changes them, as `auth-endpoints.test.ts` does for routes.

### 2a. Account context: resolved authoritatively, or the evaluation fails closed

The predictable rule (§5) needs the Account's sign-in email and display name. The seam resolves
them for each evaluation, from the source that is authoritative for that path:

| Path | Authoritative source | Resolved by |
| --- | --- | --- |
| A reset (`/reset-password`) | The Account the reset token names | The token is taken from the request exactly as Better Auth takes it (body, then query). The seam repeats Better Auth's own two lookups in the same request, through the same adapter: the verification row `reset-password:<token>`, which gives the Account id, then the Account. The email and name come from that Account row |
| An authenticated change (`/change-password`) | The session's Account, as stored | The Account id comes from the session Better Auth resolved for the request. The email and name are re-read from the Account row by that id, never taken from a cached session copy |
| In-process creation and development sign-up (`/sign-up/email`) | The Account being created | The request body's email and name: exactly what Better Auth will store, with the email lower-cased as Better Auth does |

- **Unexpected failures fail closed.** These include:
  - a lookup that throws;
  - a token or session that no longer resolves;
  - a body without a string email;
  - an Account row that can't be read.

  Any of them fails the evaluation, and so the request, with a sanitized failure,
  `PASSWORD_CHECK_FAILED` (§8). Nothing is written, and a reset token stays unspent.
- **Never a fallback.** The predictable rule is never skipped, run with partial context, or run
  with context from another source.
- **Unexpected, not adversarial.** Better Auth has just made the same lookups successfully, so a
  failure here means an outage or a concurrent change, never a normal case.
- **These failures are not refusals.** They carry none of §7's reason classes, and are logged as an
  outcome class only, through the existing sanitized logger.
- **Empty is not absent.** An Account with an empty display name contributes no name words. That is
  the Account's real state, not a resolution failure.
- **The installation's context is different** (§10). An installation may not have a church name or
  origins yet, by design, and that absence is explicit, never inferred from an error.

### 3. Length and normalization (question 2)

- **What is checked is exactly what is hashed:** the NFKC form Better Auth hashes.
  - Length is counted in **Unicode code points** of that form.
  - Nothing is trimmed, case-changed, or truncated: the password is hashed as received, after Better
    Auth's NFKC (ASVS 6.2.8).
  - Any character is allowed, including spaces, Unicode, and emoji.
- **Bounds:** at least **15** and at most **128** code points for every newly set password. These are
  ADR 0079's numbers, now counted in code points. NIST asks that at least 64 be allowed.
- **Better Auth's own bounds become outer guards:** minimum **15** and maximum **512** UTF-16 code
  units, on every instance.
  - **The floor is defense in depth.** If the seam were ever missing from an instance, Better Auth
    alone would still require 15, never fewer than today's 8.
  - **Its one cost:** a password whose NFKC form is longer than the raw input (compatibility
    ligatures, for example) must also be 15 code units as typed. That is rare, and stricter, never
    weaker.
  - **The maximum fits every existing password.** At sign-in, where Better Auth also applies its
    maximum, every existing password (at most 128 code units under today's rule) still fits.
  - **Otherwise the policy decides,** counting code points.
  - **Neither guard writes a refusal record** *(review of #308)*. Better Auth checks both bounds
    before it calls the seam, so a password under 15 or over 512 code units is refused with
    `PASSWORD_TOO_SHORT` or `PASSWORD_TOO_LONG` and no `auth.password.refused` record (§7). Both
    guards stay as they are.
- **A stated deviation:** NIST recommends NFC, but Better Auth applies NFKC before hashing, and every
  existing hash depends on it, so NFKC stays.
- **ADR 0079's password tests become:**
  - 14 code points refused, and 15 and 128 accepted;
  - 129 refused;
  - a password whose code units and code points differ (emoji, combining marks), judged by code
    points.

### 4. Common passwords: the bundled list (question 3)

**Fixed, whatever the source:**
- **Where it ships:** in the image, not in the published `@ekklesia/*` packages (`@ekklesia/core` is
  private).
- **Versioning and integrity:**
  - A manifest records the source, version, date, selection parameters, entry count, and SHA-256.
  - At load, the file is checked against a digest pinned in Core's source.
  - It is loaded once, kept in memory, and looked up without any network.
- **Matching:** on the **whole password** (NIST), compared case-insensitively, as received, as its
  NFKC form, and as that form lower-cased.
- **Reproducible updates:**
  - One script in the repository rebuilds a version from the named source with the recorded
    parameters.
  - An update is a reviewed pull request.
  - An update never touches an existing password (§9).
- **If the integrity check fails:** setting a password is refused with a sanitized failure until the
  file is fixed. Sign-in is unaffected, and Doctor reports it. The list is never silently skipped.
  - *(review of #312)* The sanitized failure is `PASSWORD_CHECK_FAILED`'s `503` (§8). It lasts
    until the process restarts. Doctor reports it as a failure, so the installation reads as not
    ready.
  - *(review of #312)* The loader is its own Core module, `core/src/password-list/`: it hashes
    passwords to look them up, which identity's boundary tests forbid inside `core/src/identity/`,
    and those tests stay as they are.

**The source: decision A (approved: A1).**
- **A1, approved: derived from Pwned Passwords' downloadable hash sets.** The N most prevalent
  SHA-1 hashes, stored truncated to 8 bytes and searched in memory.
  - **For it:**
    - Its licence is explicit: any lawful use, including commercial, with no attribution.
    - The NCSC list is reported to have been built from this corpus, which is here taken directly.
    - Entries can be spot-checked afterwards against the range API. That is a check, not a proof:
      Have I Been Pwned may change or remove data (its terms, clause 9.1.4).
  - **Its costs:**
    - Hashes can't be filtered by length, so most of the top N will be shorter than 15 and already
      refused by length.
    - Case variants are covered only by hashing the candidate's variants.
    - The corpus keeps changing, so a version is reproducible from its recorded procedure, but not bit
      for bit from a later corpus.
    - The corpus's size and update cadence are unconfirmed. The list's pull request measures them.
- **A2, not chosen: the NCSC 100k list from SecLists**, as D8 named it.
  - **For it:** plaintext and small, so it can be filtered by length, case-folded, and reviewed by a
    person.
  - **Against it:**
    - Only 331 entries are 15 characters or longer.
    - Its licence chain is not established.
    - Choosing it needs the maintainer to confirm the chain, or to accept the risk, and to add OGL
      attribution to the image's notices.
- **Either way the long tail isn't the list's job.** A list of the most prevalent passwords holds few
  long ones at any size, and the breach check (§6) covers the long tail.

**The size: decision B (approved).** For A1, up to **1,000,000 entries (8 MB)**. The list's pull
request measures memory and load time, and may choose fewer. Each update adds that file to the
repository's history.

**The effectiveness measurement, required in the list's pull request.**
- **A separate evaluation sample:**
  - plaintext passwords of at least 15 NFKC code points, each confirmed compromised (present in the
    downloaded Pwned Passwords corpus with a count of at least 1);
  - drawn from a source independent of the list's selection, such as a public breach wordlist;
  - deduplicated;
  - and, for the false-refusal rate, a set of at least 10,000 randomly generated passphrases of at
    least 15 code points.
- **What is measured:**
  - the share of the sample the bundled list refuses, through its candidate variants;
  - the same at each size considered (for example 100,000, 250,000, 500,000, and 1,000,000), and by
    prevalence band (a count of 1, 2–9, 10–99, and 100 or more);
  - the share the predictable and expected rules (§5) refuse on their own;
  - the false-refusal rate on the generated passphrases, which is expected to be 0 for the list. Any
    refusal is investigated and reported.
    - **This is empirical evidence** about that sample, not a guarantee that no strong password is
      ever refused. A passphrase that is itself in a breach corpus is refused by design, and a
      truncated hash can, in principle, collide.
  - memory and load time.
- **What is recorded:**
  - in the pull request and in the list's documentation, beside its manifest;
  - the sample's sources, licences, selection, date, and size, and the results;
  - **never the sample's passwords**, which stay local to the measurement and are never committed.
- **Limitations, stated with the results:**
  - public wordlists over-represent older, English-language breaches;
  - a password's prevalence in the corpus is not an attacker's guessing order;
  - a hash-only list can't be filtered by length;
  - the corpus keeps changing;
  - and the sample measures only how many known-compromised long passwords are caught, not how strong
    the passwords that pass are.
- **The chosen size** is the one the results justify, within the ceiling. The breach check (§6), when
  enabled, covers the long tail.
  - *(review of #312)* **1,000,000 entries.** Every size measured added refusals, with no false
    refusals at any of them.
  - *(review of #312)* **The low offline coverage is empirical.** The list caught 0.26% of the
    sample's long compromised passwords, and §5 0.84%. That describes this sample only, and does not
    establish the strength of the passwords that pass, which no list can.
  - *(review of #312)* **No further rule** for passwords of separators and one or two characters:
    they were 3 of the 448,873 measured that §5 and the list both passed.

### 5. Predictable passwords (question 2's bounded rules)

**The context words:**
- the church's configured name, once one is stored (§10);
- the installation's domains: the host names of its base URL, Dashboard origin, and trusted origins,
  each label, and the registrable name;
- the Account's display name, and the local part and domain labels of its sign-in email;
- the product's own name.

Each value counts whole (separators removed) and as its parts (split at anything that isn't a letter
or a digit). Words shorter than 3 characters are dropped, and the set is capped at 32 words, so
evaluation stays bounded.

**Two checks, both on the whole password:**
1. **The address rule (ADR 0079 §1).** Refused when the password, in NFKC, lower-cased, with
   whitespace removed, equals the sign-in address or its local part.
2. **The derived rule.**
   - **The comparison form:** NFKC, lower-cased, with whitespace and `.`, `-`, `_`, `@` removed.
   - **The decoration:** at most 6 digits and at most 3 symbols, at either end.
   - **Refused** when the comparison form, or that form with its decoration removed, **consists
     entirely of context words:** any number of them, in any order, repeats included.
   - **Substitutions:** a character matches a context word's letter when it is that letter, or one of
     a fixed set of substitutions for it (`@` and `4` for a, `0` for o, `1` for i or l, `3` for e, `5`
     and `$` for s, `7` for t). So digits inside a context word, such as an address's, still match
     themselves.
   - **`@`** *(review of #308)*: it reads as nothing, as the comparison form removes it, and it may
     also stand for an `a`.
     - So `Gr@ceChurch2015!` is refused.
     - Every password the comparison form alone refuses is still refused, including an address's
       `@` between two context words (`PatSmith@GraceChurch`).
   - **The decoration** *(review of #308)*: counted at the two ends together, at most 6 digits and 3
     symbols in all. An `@` there reads as nothing and isn't counted.
     - **Every character is accounted for:** it is either part of a context word or decoration within
       that allowance. The decoration is never removed only in part, so `GraceChurch1234567` (7
       digits) is accepted.
     - **A character at a context word's edge is the word's,** not decoration: a substitution (`3` in
       `3kklesia2015`) or a word's own digits (`John1985John1985!` for `john1985@…`). Both are
       refused.
   - **Bounded:** at most 128 code points are matched against at most 32 words, in one left-to-right
     segmentation for each way of beginning (at most 10: no leading decoration, or each of its up to
     9 counted characters).

**What the rule refuses, and what it never refuses:**
- **Refused,** with the church named "Grace Church" and the address `pat@gracechurch.org`:
  - `GraceChurch2015!` (the decoration removed, two context words);
  - `Gr4c3Church2015`;
  - `pat@gracechurch.org`.
- **Never refused because of a substring.** A passphrase that holds a context word among other words
  passes: "grace church choir sings at dawn" is accepted.

**Expected constructions: decision C (approved)**, an addition to D8's four sources. Also refuse:
- a comparison form that is one unit repeated, such as `passwordpassword`;
- one run along the alphabet, the digits, or a keyboard row, forwards or backwards;
- an empty comparison form, a password of nothing but whitespace and separators, repeating or not
  *(review of #308)*.

They are refused as `PASSWORD_COMMON`, with its message *(review of #308)*:
`PASSWORD_PREDICTABLE`'s message names the person's name, email, or church, which none of these is
derived from.

These are NIST's "expected" passwords. They are bounded and whole-password, and they reject no
passphrase.

### 6. Compromised passwords: the optional breach check (question 4)

**What is checked.** Have I Been Pwned's range API, with k-anonymity, or a locally hosted server
speaking the same protocol (built, for example, with Have I Been Pwned's downloader).
- **The variants:** one evaluation has at most **two**: the SHA-1 of the UTF-8 NFKC form, and of the
  form as received when that differs. Two variants with the same 5-character prefix share one
  request. So an evaluation makes **at most two requests, sent together**.
- **What is sent:** only the 5-character prefix, with `Add-Padding: true`. The padding entries, whose
  count is 0, are discarded.
- **Refused** when any variant's suffix appears with a count of at least 1. A positive answer counts
  even if the other variant's request failed.
- **Never sent:** the password, a complete hash, the Account, or the church's name. The User-Agent
  names the product, never the installation.
- **The order:** the breach check runs only after every local check has passed. A password the local
  checks refuse never causes an outbound request.

**One deadline per evaluation.**
- **Two seconds, in total,** shared by every variant's request, including any wait for a request
  slot (below).
- **One attempt** for each request, and no retry.
- **When the deadline passes,** every outstanding request is cancelled, and the evaluation completes
  on what it has. If no variant was found and at least one was not answered, the check is
  **degraded**, and the password is judged by the local checks alone.

**Bounded requests.**
- **HTTPS only,** to the configured origin, and **no redirect is followed.** A redirect is an invalid
  answer.
- **The response is read to at most 1 MiB.** With padding an answer holds 800 to 1,000 records, by
  Have I Been Pwned's documentation, so roughly 30 to 45 KB (an estimate from the record format, not a
  measurement). Anything larger, any line that isn't `<35 hex>:<count>`, or a status other
  than 200, is an invalid answer.
  - *(review of #316)* **A measured sample.** One live answer, for prefix `00000` on 2026-11-30, was
    about 105 KB in 2,686 lines, more than the estimate above. It is a single sample, not the size of
    every answer: other ranges may be larger or smaller. The 1 MiB cap stands, about ten times that
    sample.
  - *(review of #316)* **A `503` is `invalid-response`,** like every status other than 200.
    `unavailable` is a network failure: refused, reset, TLS, or DNS.
- **At most 4 requests in flight** in a process. An evaluation that can't get a slot before its
  deadline is degraded with cause `busy`, and sends nothing.
  - *(review of #316)* An evaluation's slots are released only after its outcome has reached the
    breaker, so the next evaluation in line sees the breaker as that outcome left it.
- **A budget of at most 60 requests a minute** in a process. Beyond it, an evaluation is degraded
  (`busy`) without a request.
  - *(review of #316)* **All or nothing.** An evaluation that needs two requests, with one left,
    sends neither, and is `busy`.
  - *(review of #316)* **Counted from when each request is sent.** An evaluation reserves its
    capacity atomically when it begins, so evaluations running together can't overrun the budget,
    and a reservation that sends nothing is returned. Reserved capacity is kept apart from the
    times requests were actually sent, and a request counts from the moment it is sent. So at most
    60 requests are sent in any rolling 60 seconds, including those that waited for a slot.
- **An outage breaker.** After 3 consecutive degraded checks (timeout, unavailable, or invalid),
  requests stop for 60 seconds, and evaluations are degraded (`unavailable`) without a request. Then
  one evaluation's request probes the service again.
  - *(review of #316)* **Its transitions, with evaluations running together:**
    - an evaluation rechecks the breaker once it holds its slots, just before it sends. If the
      breaker opened while it waited, it sends nothing, and is degraded (`unavailable`);
    - once the 60 seconds pass, one evaluation is designated the probe. While the probe is out,
      every other evaluation is degraded (`unavailable`) without a request;
    - only the probe's result closes the breaker, or opens it for another 60 seconds;
    - a result from an evaluation that began before the breaker last opened or closed is stale. It
      neither closes the breaker, nor extends it, nor counts toward opening it again;
    - `busy` is the process's own limit, not the service's health: it neither counts toward
      opening the breaker nor resets the count.
- **What exhausting the budget allows.** To use up the budget, someone has to make passwords pass
  the local checks at that rate, and within the reset rate rule (§7). Every path that sets a password
  needs a valid reset token, a session, or host access, apart from development and test sign-up.
  - **The most it achieves:** passwords set meanwhile are checked locally only.
  - **It stays visible:** each such check is recorded as degraded (§7).
  - **The local checks always run.**

**Not repeated for the same password (the host commands' early check, §8).**
- **The handoff.** When a caller evaluates a candidate before creating the Account (the host
  commands' early check, or a caller that checks before opening a transaction), the evaluation
  returns a **handoff**: an in-memory object holding that candidate's breach outcome.
- **How it reaches the seam.** The caller then creates the Account inside a scope that carries the
  handoff in its async context.
- **What the seam reuses.** The seam **re-runs every local check**, and reuses the breach outcome
  only when all of these hold:
  - the handoff is in the current async context;
  - it is for the identical candidate;
  - it is unexpired (5 minutes);
  - it is unused. It is consumed on use.
- **What is reused:** whatever the outcome was, *found*, *not found*, or *degraded*. A found password
  stays refused, and a degraded check isn't retried.
- **Only Core code can supply one.**
  - A handoff is created only by Core's own call to the policy, and travels only in that code's
    async context.
  - Nothing in a request can create, name, or supply one: not its body, headers, query, or cookies.
  - So a caller that is itself serving an HTTP request (ADR 0079's enrollment) passes only the
    handoff it made, for the candidate it was given.
  - A handoff is never persisted.
- **So the range service is asked only by the early check,** and not again at creation.
  - Final enforcement is unchanged: the seam still decides, and still runs every local rule.
  - The request no longer runs inside the creating transaction.
- **Where there is no handoff,** the seam checks itself. The 2-second deadline then bounds how long a
  creating transaction is held open (the initial-owner command's advisory-lock transaction, or
  ADR 0079's enrollment transaction).

**Failure fails open (approved).**
- **Every degradation is the same:** a timeout, a network error, an invalid answer, `busy`, or an
  open breaker. The password is judged by the local checks alone, and the degraded check is recorded
  (§7).
  - So recovery, and every other path, never fails because the service is down.
  - Better Auth's plugin, which fails closed, is not used.

**No prefix-bearing URL in logs or telemetry.**
- **The client.** The request is made by a dedicated client that never logs or reports its URL, its
  headers, or the response body.
- **Errors are reduced at the client.** Every error becomes one cause class inside the client, and
  only that class leaves it. A raw error or its cause is never rethrown or logged.
- **No observer.** No HTTP instrumentation observes this client. If telemetry is ever added, the
  client is excluded, and a test asserts that no captured log line or report contains the requested
  path.
- **On the wire.** The client speaks HTTPS, so an ordinary forward proxy sees only the host name. A
  TLS-intercepting proxy is the operator's own infrastructure.
  - *(review of #316)* **No forward proxy.** The client connects directly to the configured origin,
    and ignores the proxy environment variables. A host that reaches the internet only through a
    forward proxy runs its own range server.
- **A local range server's access logs** are the operator's too. The documentation says to keep
  request paths out of them.

**No cache of range responses.** A prefix is derived from a password, so no answer is kept. The only
reuse is the single-use, in-process handoff above.

**Configuration:** one setting, either *off*, *Have I Been Pwned*, or *a local range server's HTTPS
address*. The API and the host commands read it from the same env file.
- *(review of #316)* **A malformed value stops the API and the initial-owner command** at startup,
  as every other malformed setting does. The error names only the variable
  (`PASSWORD_BREACH_CHECK_INVALID`), never its value.
- *(review of #316)* **Doctor's `identity.breach-check`:** off passes, so a default installation
  reads as before; a service it can't reach warns, not fails, because the check fails open; and a
  malformed setting fails.

**The default: decision D (approved).** **Off**, and enabled only by the operator's explicit choice,
which the Stage 2.5a installer asks for.
- *(review of #316)* That question belongs to the Stage 2.5a installer, and waits for it. Pull
  request 3 provides the setting the installer will set.
- Ekklesia doesn't contact a third party about its users' passwords unless the operator chose it.
- Offline installations are first-class.

### 7. Audit and logs (question 5)

- **Already recorded, unchanged:** a password actually set (the account table's trigger,
  `auth.password.changed`), and the Account's creation.
- **Decision E (approved):** two new boundary actions in ADR 0080's catalogue (§3 there).
  - **`auth.password.refused`:**
    - metadata `reason`: one of `length`, `common`, `predictable`, `compromised`;
    - the subject Account when the path names one (reset, change);
    - `failure-detail` retention.
  - **`auth.password.check.degraded`:**
    - metadata `cause`: one of `timeout`, `unavailable`, `invalid-response`, `busy`;
    - *(review of #316)* outcome `failed`, with the cause as its reason: the check failed, not the
      password;
    - the subject Account when the path names one;
    - `failure-detail` retention.
  - **The reason is derived from the password.** It is one of four values, never the password, a
    hash, a prefix, or a matched entry.
  - **The host commands print** their refusals and degraded checks to the operator, who is present,
    and don't audit them.

**How outcomes reach the recorder.**
- **Through a hook.** The seam hands each refusal and each degraded check to the process's boundary
  recorder, through a hook injected into the identity runtime, with the subject Account and the
  request's client network.
- **Never a response field.** A refused password's response carries only its error code, as today.
  An accepted password's response carries nothing about the check.
- **The API's response-based recorder** (`apps/api/src/auth-audit.ts`) does not derive these two
  actions as well, so nothing is recorded twice.
- **Only what the seam decides is recorded** *(review of #308)*.
  - A password refused by Better Auth's own outer bounds (§3), under 15 or over 512 code units, never
    reaches the seam, so it writes no `auth.password.refused`, and none is derived from its response.
  - Such a refusal is still counted by the `/reset-password` limiter below, and still answered with
    its error code.

**Once per attempt.**
- **An early check reports nothing itself.**
  - If it refuses, its caller ends the attempt and reports that refusal once, through the same hook.
  - If it accepts, the seam's final evaluation reports, including a degraded outcome reused from a
    handoff, once.
- **The host commands have no hook.** They print.

**Bounded recording.**
- **One record per evaluation,** never per variant or per rule.
  - A refusal writes one `auth.password.refused`.
  - An accepted password whose breach check degraded writes one `auth.password.check.degraded`.
  - A refusal is never also recorded as degraded. A password the local checks refuse makes no
    request, and a variant that is found refuses the password even if the other variant's request
    failed.
- **ADR 0080's flood bounds apply** (its §5): at most 20 records per (action, client network) per
  10 minutes from a process, and 1,000 per action per hour for the installation. Beyond that the
  process counts, and writes one `audit.records.suppressed` record per window.
  - So repeated refusals, or a long outage, can't fill the store, and the volume stays visible to the
    alerts (ADR 0080 §10).
- **Off the timing path.** Boundary records are written after the response, so recording never
  changes the response or its timing.
- **An outage,** while the breaker is open, still writes a degraded record for each password set.
  That volume is bounded by how many passwords are set, and by the flood bounds. Doctor also probes
  reachability itself, with a fixed prefix and no password-derived data.

**Bounded repetition.**
- **Better Auth's limiter gains a rule for `/reset-password`,** in production: 5 requests a minute
  for each client. This extends ADR 0038's abuse controls.
  - **Why:** today only the global 100 per 10 seconds applies, and a refused reset leaves its token
    usable, so retries must be bounded.
  - **What it counts:** Better Auth's key is the client address and the path, and it counts every
    request, accepted or refused. So people behind one address share the 5, as they already share
    ADR 0038's limits.
  - **What it doesn't count:** only the final new-password submission, never reset requests or the
    emailed link.
  - **Its scope:** the limiter is in memory and per process, as ADR 0038 says.
- **The outbound bounds of §6** (local checks first, the in-flight limit, the budget, and the breaker)
  cap requests to the range service, whatever the rate of refusals or degradations.

**Logs and errors.**
- **Nothing about a candidate** is ever logged or put in an error: only the outcome classes above,
  and §2a's sanitized failure.
- **Better Auth's logger** stays disabled or sanitized, as today.
- **A refused password** goes through exactly the same handling as an accepted one.

### 8. Messages, forms, and the host commands (question 6)

**Errors and messages:**
- **Codes:** a refusal is a Better Auth `400`, with one of:
  - `PASSWORD_TOO_SHORT` and `PASSWORD_TOO_LONG`, which keep their names and are now the policy's;
  - `PASSWORD_COMMON`;
  - `PASSWORD_PREDICTABLE`;
  - `PASSWORD_COMPROMISED`.
- **`PASSWORD_CHECK_FAILED`** is not a refusal: a `503` for §2a's context-resolution failures.
  - *(review of #312)* It is also the answer when the common-password list is missing, unreadable, or
    damaged (§4).
  - **Message:** "The password couldn't be checked. Try again."
  - **The shell** shows it as a retryable error, and keeps the form.
  - **The host commands** print it and exit non-zero, with "No changes were made."
  - It carries no reason class and writes no refusal record.
- **Messages:** short, and each states its reason (NIST; DESIGN §2.9):
  - "Use at least 15 characters."
  - "This password is commonly used. Choose another."
  - "This password is too easy to guess from your name, email, or church. Choose another."
  - "This password has appeared in a data breach. Choose another."
- **Guidance on demand:** "A few unrelated words make a strong password you can remember." The list
  and any score are never shown.

**The shell's forms:**
- **New-password fields:**
  - `autocomplete="new-password"`, with paste allowed;
  - a show-password control;
  - live length feedback;
  - **no `maxLength`,** because it silently truncates inserted text. A password that is too long gets
    the server's message instead.
- **Sign-in fields** have no length rule at all.

**The host commands** (the initial owner today; recovery and `admin:enroll-initial` later):
- **Address first.** They look up the address first, and ask for a password only when they will
  create the Account. For an existing Account they ask for none. Today the initial-owner command
  asks, then ignores the password, so a password that is never set is never judged.
- **On a terminal:** each entry is checked with the policy straight away. A refused entry is asked
  for again with its short reason, up to 3 attempts, and then confirmed.
- **From a pipe:** one read. A refused password exits non-zero with its reason and "No changes were
  made."
- **The seam checks again** when the Account is created.
  - It re-runs every local check.
  - It reuses the early check's breach outcome through §6's handoff, so the range service is asked only by the early check.
- **The installer runs the command.** It never reads, stores, or checks a password itself.

### 9. New passwords and existing passwords (compatibility)

| | A newly established password (every path, §12) | An existing password |
| --- | --- | --- |
| 15 to 128 code points | Required | Not checked: 8- to 14-character passwords keep signing in |
| List, predictable rules, breach check | Checked when it is set | Never re-checked: no forced reset, no deactivation, no session ended, and a list update has no effect |
| Sign-in | — | Unchanged. Better Auth's outer maximum (512 code units) admits every existing password |
| An existing Account adopted by a host command | No password is asked for | Unchanged |

- **Remediating existing compromised passwords is not decided here,** as D8 says. NIST requires a
  forced change "if there is evidence that the authenticator has been compromised". Nothing in this
  ADR looks for that evidence at sign-in, and a later decision owns it.
- **Upgrade proof:** an Account with an 8-character password, created on the previous release, signs
  in after the upgrade. This uses task 1's harness and the Stage 2.5a interim-installation fixture.

### 10. Installation context: present, intentionally absent, or a failure

Each installation source is resolved to one of exactly two states, **present** (with its value) or
**not configured**. There is no third, "unknown" state. A resolution that can't decide between the
two fails the evaluation closed, with §2a's sanitized failure, exactly as for the Account.

| Source | Present | Not configured (intentionally absent) | A failure (fails closed) |
| --- | --- | --- | --- |
| The church's name | Its stored value, once Stage 2.5a's identity and branding work stores one | No store yet, or no value stored | The store exists, and reading it throws or returns an unreadable value |
| The domains | The host names of the configured base URL, Dashboard origin, and trusted origins | None configured. ADR 0035's command may run before DNS or any origin exists | A configured value that isn't a valid origin. The API refuses to start, as today, and a host command stops with a configuration error **before it asks for a password** |
| The product's name | Always present | — | — |

- **Absence changes only which words exist.** An absent source contributes no context words, and the
  rest of the predictable rule still runs. Absence is a state of the installation, read from its
  configuration, never inferred from an error.
- **Decision F (approved).** The first owner, created before the church's identity is configured (as
  the roadmap orders it), is checked without the church's name.
- **The host commands** read the origin variables from the env file the `migrate` service already
  receives.

### 11. Multi-factor authentication (question 7)

**Decision G (approved):** 15 code points stays the minimum for every newly set password, with or
without MFA, until the ADR that introduces MFA decides otherwise. NIST permits 8 only for passwords
used solely within multi-factor authentication. Ekklesia's passwords remain usable on their own.

### 12. Every path

| Path | When | How it is covered |
| --- | --- | --- |
| Password reset, `POST /api/auth/reset-password` (ADR 0038) | Today, wired in 24a | The seam |
| Public sign-up, `POST /api/auth/sign-up/email` (development and test) | Today, wired in 24a | The seam |
| `identity:create-initial-owner` (ADR 0035), and so the 2.5a installer | Today, wired in 24a | The seam, plus §8's early check |
| Recovery's new Account (25), governance flows (26b, 26c), `admin:enroll-initial` (27a) | M4, each after 24a | The seam, through the shared sign-up instance; each task's tests prove it |
| Enrollment (30), invitation acceptance (32), public registration (34) | M5 | The seam |
| An authenticated password change, when one is added | Later | `/change-password` through the seam |
| Stage 2.5b's first-run setup | Later | The seam |

## Traceability: D8 and the plan, to this ADR

| Requirement | Where |
| --- | --- |
| A mandatory Core feature, one authoritative server-side policy on every path, CLI and HTTP alike | §1, §2, §12 |
| Client-side feedback helps and never replaces it | §1, §8 |
| A bundled, versioned, integrity-checked, offline list, with reproducible updates; the NCSC list evaluated, or a licensed alternative | §4 (decisions A and B) |
| Installation-specific predictable passwords, by bounded rules that spare passphrases | §5 (decision C), §10 (decision F) |
| ADR 0079: not the address or its local part | §5, check 1 |
| An optional, privacy-preserving breach check, with an explicit timeout, failure, caching, privacy, and availability policy; independent of the list; never failing recovery | §6 (decision D) |
| 15 characters for new password-only credentials, a reasonable maximum, no composition rules, no rotation | §3, §11 |
| Password managers, generated passwords, autofill, and paste | §3, §8 |
| Short rejection messages; never the list or a score | §8 |
| Existing Accounts compatible; no forced reset, deactivation, or session loss; remediation deferred | §9 |
| No password material in logs, telemetry, audit, URLs, or errors; only non-sensitive outcomes audited | §6, §7 (decision E) |
| Question 1: the enforcement boundary, including the CLI's instance | §2 |
| Question 2: normalization and the matching rules | §3, §4, §5 |
| Question 3: the list's size, memory, and load time | §4 |
| Question 4: the breach check's padding, caching, and default | §6 |
| Question 5: configuration, offline defaults, and audited outcomes | §1, §6, §7 |
| Question 6: the CLI's prompts | §8 |
| Question 7: the minimum once MFA exists | §11 |
| Acceptance criteria: common, predictable, and compromised refused; passphrases accepted | Tests, below |
| Acceptance criteria: every path from its first version; CLI and HTTP identical | §2, §12; tests |
| Acceptance criteria: service failure handled; fully offline; list integrity and updates proven | §4, §6; tests |
| Acceptance criteria: existing Accounts compatible; no credential material in logs | §7, §9; tests |
| The installer uses the policy from its first version, with no separate validation | §1, §8 |
| Review, 2026-11-30, point 1: one deadline across variants; no repeated request for the CLI's early check; bounded size, redirects, and concurrency; no prefix-bearing URL in logs or telemetry | §6 |
| Review point 2: authoritative Account context for reset, change, and creation; failures fail closed; absent installation context distinguished from failure | §2a, §10 |
| Review point 3: bounded audit and outbound behaviour for repeated refusals and degraded checks | §6, §7 |
| Review point 4: the list's effectiveness measured on a separate sample of long compromised passwords | §4; Implementation, PR 2 |
| Review point 5: 24a and its mandatory offline policy complete only when all three PRs merge | Implementation |

## Consequences

- **One answer for a password, everywhere.** A password is judged by one function, wherever it is
  set. A new path that sets a password through Better Auth is covered without being wired, and an
  unclassified one is refused rather than allowed.
- **Existing Accounts are untouched.** No sign-in, session, or Account changes because of this
  policy or a list update.
- **The minimum rises from 8 to 15 when a password is set.** People resetting a short password must
  choose a longer one. Messages say why.
- **Test fixtures** that set passwords must use compliant ones. No switch relaxes the policy for tests.
- **The image grows** by the list (up to 8 MB under decision B), and so does the repository, by each
  version.
- **With the breach check on,** an installation makes at most two outbound HTTPS requests per
  evaluation, and usually one. A failure never blocks.
- **The initial-owner command no longer asks for a password** when it adopts an existing Account.
- **A reset can be retried at most 5 times a minute from one client** (§7). Someone whose new passwords keep being refused waits a moment.
- **With the breach check on, outages and floods cost little.** A degraded check never blocks, and the bounds of §6 cap outbound requests, so neither turns into an outbound flood.

## Alternatives considered

- **Better Auth's `haveIBeenPwned` plugin.** Rejected: it fails closed and has no local list.
- **`hooks.before` on each password route.** Rejected: context still has to be resolved per route,
  in-process calls and plugin routes need their own wiring, and a missed route ships the old rule.
  The hash seam is the one funnel every setting path passes.
- **A check in each Core caller only.** Rejected: one missed caller (the reset route, a later
  plugin) sets passwords unchecked. It stays the named fallback if a proof in §2 fails.
- **Re-checking existing passwords at sign-in, or forcing resets.** Rejected by D8. Remediation gets
  its own decision.
- **NFC, as NIST recommends.** Rejected: existing hashes are of the NFKC form.
- **A strength meter or score.** Not adopted. The rules are explicit, and DESIGN §2.9 keeps security
  messages brief.
- **Caching range responses.** Rejected: a cached prefix is a stored, password-derived value.
- **Shipping the list to the browser** for live checks. Rejected: it would be megabytes, and the
  server decides anyway.

## Decisions (approved by the maintainer, 2026-11-30)

| | Decision | Approved |
| --- | --- | --- |
| A | The list's source (§4) | A1: Pwned Passwords' downloadable hash sets; A2 (NCSC via SecLists) only if its licence chain is confirmed |
| B | The list's size (§4) | Up to 1,000,000 entries (8 MB), measured in the list's pull request |
| C | Refuse repeated units and keyboard or sequence runs (§5) | Yes |
| D | The breach check's default (§6) | Off; enabled only by the operator's explicit choice |
| E | Audit refusals with their reason class, and degraded checks (§7) | Yes |
| F | The first owner before a church name is stored (§10) | Checked without the church's name |
| G | The minimum once MFA exists (§11) | Stays 15 until the MFA ADR decides |

Also approved:
- Better Auth's outer bounds of 15 and 512 code units (§3);
- NFKC rather than NIST's NFC (§3);
- fail-open for the breach check (§6), within the bounds stated there;
- the initial-owner command asking for a password only when it will create the Account (§8, amending
  ADR 0035).

**Approved on final review (2026-11-30):**
- **A production limiter rule for `/reset-password`:** 5 requests a minute for each client address,
  shared by everyone behind one address, extending ADR 0038 (§7).
- **`PASSWORD_CHECK_FAILED`:** a `503` for context-resolution failures, failing closed (§2a, §8).
- **The `busy` cause** for a degraded check (§6, §7).
- **The handoff:** single-use and in-process, reusing an early check's breach outcome at the seam
  (§6).
- **Reporting through a hook,** once per attempt (§7).
- **The constants:**
  - 2 seconds per evaluation, and at most 2 variants;
  - 1 MiB per response;
  - 4 requests in flight and 60 a minute;
  - the breaker: 3 degraded checks, then 60 seconds off;
  - 5 minutes for a handoff.

  Implementation may tune a constant only through a reviewed change to this ADR.

## Implementation (each its own pull request; all three merged)

1. **The policy and its paths.**
   - **Scope:**
     - the policy function, with length and the predictable rules;
     - the seam and its classification, the options builder, and the two drift guards;
     - the mandatory proofs of §2;
     - the error codes, the shell's forms (no `maxLength`, a show-password control, the 15 mirror),
       and the host commands' prompts (address first, re-asking).
   - **Tests:**
     - **length:** 14 refused, 15 accepted; 128 accepted, 129 refused; code points rather than code
       units;
     - **predictable:** passwords made of context words refused, passphrases containing them
       accepted;
     - **the same answer everywhere:** the same refusal over HTTP reset, development sign-up, and the
       initial-owner command;
     - **sign-up enumeration:** a sign-up for an existing address is refused for a weak password
       exactly as for a new one;
     - **reset:** a refused reset leaves its token usable;
     - **the timing hash:** sign-in's hash is never evaluated;
     - **unknown paths:** an unknown path is refused;
     - **context resolution (§2a):**
       - each path's context comes from its authoritative source;
       - a forced lookup failure, a vanished token or session, and an unreadable Account row each
         fail closed with `PASSWORD_CHECK_FAILED`, leaving the token unspent;
       - an absent church name or origin still runs the rest of the rule;
       - an invalid origin stops a host command before it asks for a password;
     - **bounded repetition:** the `/reset-password` rate rule;
     - **`PASSWORD_CHECK_FAILED`:** a `503`, shown as retryable, and the host commands' exit;
     - **audit (§7):**
       - refusals reported through the hook, once per attempt, and not derived from the response as
         well;
       - one record per evaluation;
       - the flood bounds and the suppression record for refusals;
     - **existing Accounts:** an 8-character Account still signs in, and an adopted Account is never
       asked for a password;
     - **privacy:** nothing about a candidate in logs, errors, or audit.
   - **The mandatory proofs of §2 run on PostgreSQL:**
     - every path's classification;
     - ADR 0079's transaction-bound instance;
     - no evaluation and no hash without an endpoint context;
     - an unknown or path-less password-setting call is refused.
2. **The bundled list and its update tooling.**
   - **Scope:**
     - the chosen source and size;
     - the build script, manifest, pinned digest, and integrity check;
     - Doctor's report;
     - the image's notices, if the source requires them.
   - **Tests:**
     - listed entries are refused, case variants included;
     - a tampered file refuses password setting and leaves sign-in working;
     - the rebuild reproduces the manifest's parameters;
     - startup and lookup need no network.
   - **The effectiveness measurement of §4,** recorded in the pull request and in the list's
     documentation:
     - the separate sample of long compromised passwords, at each size considered and by prevalence
       band;
     - the false-refusal rate on generated passphrases;
     - memory and load time;
     - the limitations.

     The chosen size follows from it.
3. **The optional breach check.**
   - **Scope:**
     - the client: the variants, one deadline, padding, the bounds, the breaker, and fail-open;
     - the handoff;
     - the setting, and the installer's question;
     - Doctor's reachability probe, with a fixed prefix and no password-derived data;
     - the degraded record.
   - **Tests:**
     - **refusal:** a compromised password is refused through a stub range server, by either variant;
     - **only the prefix leaves:** only 5 characters leave the process;
     - **one deadline:** two variants share one 2-second deadline, including a slow first answer;
     - **degradation:** a timeout, a `503`, a redirect, an oversized or malformed answer, `busy`, and
       an open breaker each accept on the local checks and record the degradation;
     - **the bounds:** the in-flight limit, the budget, and the breaker's reopening probe hold;
     - **no repeated request:** a host command's early check makes the only requests (at most two),
       and its creation makes none;
     - **degraded once:** a degraded outcome reused from a handoff is recorded once, by the seam;
     - **the handoff:**
       - a handoff for a different candidate, an expired one, or a used one is ignored;
       - nothing in a request can supply one;
       - the seam still runs every local check;
     - **no prefix escapes:** no log line, error, or audit record contains a requested path;
     - **recovery:** recovery succeeds while the service is down;
     - **offline:** fully offline, the policy still works.

**Completion.** Task 24a is complete only when **all three pull requests are merged.**
- **What each PR alone is.** PR 1 alone is the length, predictable, and expected rules, enforced on
  every path. It is **not** the mandatory offline policy, which also needs PR 2's bundled list. PR 3
  completes the task's scope, though its check is off unless the operator enables it.
- **Until all three merge,** the plan, the roadmap's Stage 2.5a gate, and this ADR treat 24a as
  incomplete, and no interim state is described as the policy.
- **Everything that depends on 24a waits for all three.**
  - **Task 25,** which 24a still precedes.
  - **The Stage 2.5a installer's first version,** which uses PR 3's setting and asks its question.
