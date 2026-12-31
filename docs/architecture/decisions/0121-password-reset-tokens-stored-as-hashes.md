# 0121: A password-reset link is stored only as a hash

- Status: **Proposed** (2026-12-14).
- Date: 2026-12-14
- Amends:
  - [0038](0038-email-verification-and-password-recovery.md): one exception to "Ekklesia implements
    no token hashing". Core gives Better Auth the function that turns a reset identifier into the form
    it stores, through Better Auth's own option. Better Auth still makes, expires, finds, consumes and
    deletes every token.
  - [0081](0081-encryption-keys-deletion-and-retention.md) §1: the register's
    `ekklesia_core_verification.identifier` row no longer holds a reset link in usable form.
  - [0080](0080-security-audit.md) §5: the capture trigger for reset rows also recognizes their new
    stored form.

  The texts of 0038, 0080 and 0081 are unchanged.

## Context

**Better Auth stores a reset link as it was sent.** A password reset writes one row to
`ekklesia_core_verification`. Its `identifier` is `reset-password:` followed by the token in the
emailed link, and its `value` is the Account. The link works for one hour (`RESET_PASSWORD_TOKEN_TTL_SECONDS`)
and is consumed when used. A stored secret that is only ever compared doesn't need to be kept in usable
form, and Ekklesia keeps none that way where it has a choice.

**The pinned Better Auth (1.7.19) can store it hashed.** Its `verification.storeIdentifier` option is
`"plain"`, `"hashed"`, `{ hash }`, or a default with overrides chosen by identifier prefix. With a
non-plain option, Better Auth hashes the identifier it writes, and it hashes the identifier it is
given before every lookup, consumption and deletion. When nothing matches, it looks the identifier up
as given, so rows written before the option was set still work.

**Its built-in `"hashed"` drops the prefix, and Ekklesia depends on the prefix.**
- 0080 §5's capture trigger records `auth.password.reset.request` for a verification row whose
  identifier starts `reset-password:`, and nothing else.
- [0117](0117-owner-password-reset-at-the-terminal.md) §6's terminal reset ends an owner's other reset
  links by deleting their rows by that prefix.
- `"hashed"` stores a bare base64url SHA-256, which neither can recognize.

**A stored form that still starts `reset-password:` would not be safe.** Better Auth's fallback looks
up `reset-password:` followed by the token as presented, and it accepts any string as a token. Whoever
could read a stored `reset-password:<x>` could present `x` and reach that row.

**0038 leaves token hashing to Better Auth.** A structural test holds Core's identity code to no
`createHash` at all.

## Decision

1. **The stored form.** A reset row's identifier is stored as `reset-password-sha256:` followed by the
   unpadded base64url SHA-256 of `reset-password:<token>`. Better Auth's
   `verification.storeIdentifier` is `{ default: "plain", overrides: { "reset-password:": { hash } } }`.
   Every Better Auth instance in Core takes its `verification` options from one function, and a
   structural test holds each instance to it, so no path writes or looks up a reset row another way.
   Every other verification identifier is stored as before. The stored form never starts `reset-password:`, so no
   presented token can reach it through the plain fallback.
2. **Core's one hash.** That `hash` function is in one file and is the only token hashing in Core: the
   exception to 0038 that this ADR makes. The structural test names that file and nothing else. Core
   still never compares a token. Better Auth still generates, expires, looks up, consumes and deletes
   it. An unkeyed hash is enough: the token is 24 random characters (about 143 bits), which no one can
   search for from its hash.
3. **The audit.** The capture trigger fires for both prefixes and records what it records now: the
   Account and the purpose, never the identifier. A migration replaces the trigger's condition, and
   the integrity check expects the new definition.
4. **Ending reset links.** Whatever deletes reset rows by prefix deletes both forms. Today that is
   0117 §6's terminal reset. Account recovery deletes every verification row, which already covers
   both.
5. **Rows stored before the upgrade.** The migration leaves them alone. A link sent before the upgrade
   still works through Better Auth's fallback until it expires, within the hour. Better Auth's sweep
   of expired rows then removes it. Nothing is deleted at upgrade, and the migration needs no
   operator approval.
6. **Tests**, through the paths that really run:
   - a reset row is stored only in the new form, and the emailed link still resets the password once;
   - the stored identifier, presented as a token, and its tail after the prefix are both refused;
   - the capture trigger records `auth.password.reset.request` for a new row, without the identifier;
   - a link stored the old way before the upgrade still works, once, until it expires;
   - 0117's terminal reset ends both forms;
   - the integrity check accepts the new trigger and fails a changed one;
   - the identity upgrade test from 0.2.8 carries a pending old-form link across the upgrade.

## Consequences

- After the upgrade, no reset link written since can be read back from the table, or from a copy of
  it, in usable form.
- Links written before the upgrade stay readable until they expire, within the hour.
- A Better Auth upgrade that changes `storeIdentifier`, its prefix matching, or its fallback fails
  these tests, under 0079's upgrade tripwire.
- Changing the stored form again, such as to a keyed hash, needs a new ADR.

## Alternatives not taken

- **Better Auth's built-in `"hashed"`.** It keeps 0038 whole, but the stored rows lose their prefix.
  Reset requests would then have to be recorded at Core's API boundary instead of by the table trigger
  (a deeper change to 0080 §5). A boundary record misses a reset row written by another path, which is
  why 0080 records Better Auth's writes at the table.
- **Deleting old-form rows at upgrade.** Anyone halfway through a reset would need a new email, and the
  migration would be destructive and need operator approval. That's a lot to give up for a window of at
  most an hour.
- **A keyed hash (HMAC).** It would add a key to keep and rotate. With a 143-bit random token, it buys
  nothing.
