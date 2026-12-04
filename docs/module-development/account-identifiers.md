# Account identifiers in a module

An Account identifier (`EkklesiaUserId`) is opaque and immutable. It names exactly one Account, and
it is never trimmed, normalized, case-folded, or otherwise transformed
([ADR 0100](../architecture/decisions/0100-exact-account-identifiers.md)). This page says what that
means for a module, what changed in the package train that carries #273 step 273b, and how an
installation upgrades safely. A character is written `U+XXXX` here, and `[U+00A0]a` is U+00A0
followed by `a`.

## The rules

1. **Validate with `isEkklesiaUserId`, and compare with `===`.** `@ekklesia/module-sdk` exports the
   predicate. A value is an Account identifier exactly when it is a string, well-formed (no lone
   surrogate), free of U+0000, and 1 to 128 **code points**.
   - `a`, `[U+00A0]a`, `[U+FEFF]a`, `Ab` and `ab`, and the composed and decomposed forms of one name
     are all **different** Accounts.
   - Never trim, change case, normalize, or replace a character, even to "clean up" input. A value
     that isn't an identifier is refused, not repaired.
2. **Store it exactly:**
   - in a `text` column, with the database's deterministic default collation;
   - never `citext`, a nondeterministic collation, or a `lower()` or `normalize()` index on it;
   - never as a foreign key to Core's tables (ADR 0074).
3. **Event handlers:**
   - use `event.payload.accountId` as delivered. Core delivers it exactly as stored;
   - don't re-parse it with a schema that could change it;
   - key your data by that exact value.
4. **Core's Account APIs answer exactly.** The status lookup, display names, and relationship grants
   match the identifier you pass, as given. A value that isn't an identifier is refused (a
   `TypeError` from the lookups, `MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID` from relationship
   grants), never answered `absent` or "no name".
5. **Your own URLs.** A valid identifier isn't thereby a safe URL path segment: `.` and `..` can't
   travel in a path at all, and some characters are read differently by browsers and proxies.
   - Carry an Account identifier in a JSON body where you can.
   - Where it must be in a URL, use the URL form Core uses (ADR 0100 §8, step 273c). A **plain**
     identifier (`[A-Za-z0-9_-]`, 1 to 128 of them, which every generated one is) travels as itself.
     **Every other** travels as canonical, unpadded base64url of its UTF-8 bytes, in a position of
     its own, never one a plain identifier uses: `.` is `Lg`, U+00A0 followed by `a` is `wqBh`.
     Never rely on percent-encoding alone.
   - The helpers are the same in `@ekklesia/module-sdk` (server) and `@ekklesia/module-ui-sdk` (UI):
     `ekklesiaUserIdReference(id)` gives an identifier's one URL form, `{ form: "plain" | "encoded",
     value }`; `isPlainEkklesiaUserId` tells the plain ones; `encodeEkklesiaUserId` encodes an
     identifier that isn't plain (and refuses a plain one, which has no encoded form); and
     `decodeEkklesiaUserId` decodes strictly, answering `undefined`, never another value, for anything
     that isn't one identifier's canonical encoded form. Decode once, where the value arrives, and pass
     only the identifier on: the encoded form is never stored, recorded, or shown as the identifier.
   - Let the position decide the form, never the text or a lookup: in a plain position, accept only
     plain text; in an encoded one, only a canonical encoded value. So a value means the same whichever
     Accounts exist.
   - A route parameter is decoded, untrusted input: validate it with `isEkklesiaUserId`
     ([Route parameters](README.md#route-parameters-are-decoded-untrusted-input--validate-them-yourself)).
6. **Never put an identifier in a shell command or a file name** you build. A valid identifier may
   hold spaces, controls, `/`, or a leading `-`.
7. **Never show one raw** where a control or bidirectional character could mislead: show each
   character that prints nothing, or controls layout, visibly (for example as `U+202E`), and copy the
   exact identifier, never the display (ADR 0099 decision 7). Core does this wherever it shows one:
   the shell's Account details, an Account's access, its older-link page, and the short "An Account"
   label, and the bootstrap and `events:list` lines; its future audit-reading interface will too
   (#267). Don't rely on Core to have shown an identifier safely for you.

`templates/module` is the worked example: its member routes validate the path's Account with
`isEkklesiaUserId` and key the membership by it exactly.

## Compatibility notes: the package train with step 273b

These go with the coordinated release that carries 273b (ADRs 0053 and 0070). Nothing here changes
module packaging, the manifest, or what `compatibility.moduleSdk` means, and Core enforces nothing new
from it.

**`@ekklesia/contracts`** (and the identifiers `@ekklesia/module-sdk` re-exports):
- **`ekklesiaUserIdSchema`, `parseEkklesiaUserId`, and `safeParseEkklesiaUserId` no longer trim.**
  The schema is a refinement, never a transform, so an accepted value comes back as the same string.
  - **A value they trimmed is now accepted unchanged, as its own identifier.** `[U+00A0]a` names
    `[U+00A0]a`, never `a`, and three spaces are an identifier, never refused as empty.
  - **A lone surrogate and U+0000 are now refused,** which they accepted.
  - **Identifiers of 65 to 128 astral characters are now accepted,** which they refused: the limit is
    128 code points, not 128 UTF-16 units.
- **`isEkklesiaUserId`** is new: the predicate itself, also exported by `@ekklesia/module-sdk`.
  `EKKLESIA_USER_ID_MAX_CODE_POINTS` (128) is new in `@ekklesia/contracts`.
- **The Account event payload schemas** (`accountEventPayloadSchemas`) use the exact contract. Event
  types, versions (all still version 1), and payload shapes are unchanged, and stored events are
  untouched. A payload's `accountId` is exactly the stored identifier.
- **`EkklesiaUserId`'s type and brand are unchanged,** and no module API changes shape. A module test
  that expected trimming now sees the value unchanged.

**Core's module APIs** (from the platform release with 273b):
- every Account event's `accountId` is delivered exactly as stored;
- the status lookup and display names refuse, with a `TypeError`, a value outside the contract,
  including one of more than 128 code points, which 273a still looked up;
- relationship grants refuse a value outside the contract, and take every valid one as given.

**An installed module keeps the contracts it bundled.** A module package bundles
`@ekklesia/contracts` with its backend (ADR 0049), so upgrading Core never replaces it. Until a module
is rebuilt against the new train, its own parsing still trims an identifier with whitespace at an end
to another identifier, and refuses one of 65 to 128 astral characters. Core still delivers the exact
identifier to it; only the module's own handling differs. **On an installation with no affected
identifier, an older build behaves exactly like a rebuilt one.**

**What a module author does:**
1. **Rebuild** against the train that carries 273b, and declare that train's version as
   `compatibility.moduleSdk`'s lowest.
2. **Remove any trimming or normalization** of Account identifiers, and validate with
   `isEkklesiaUserId`.
3. **Check your storage** (rule 2 above).
4. **Verify** with the identifiers in [Verifying a module](#verifying-a-module).

## Upgrading an installation that holds affected identifiers

**Affected identifiers** are the valid identifiers a module built before 273b trims or refuses:
whitespace at either end (by JavaScript's `trim()`), or 65 to 128 astral characters. None is expected
on any installation, since Better Auth's identifiers are 32 ASCII letters and digits. Only an
installation holding one needs this procedure. It uses the existing module lifecycle; nothing is
merged, rewritten, or repaired automatically.

1. **Find out, before upgrading.** On 273a's release, `pnpm doctor` reports
   `accounts.identifiers`: the number of Accounts its strict handling refuses, which are exactly the
   affected identifiers. If it passes, upgrade normally; nothing else here applies. From 273b, the
   same check reports them as Accounts that modules built before 273b mishandle.
2. **Prepare compatible module builds.** For every installed module that receives Account
   identifiers (Account events, module routes, realtime channels, or the Account APIs), obtain or
   prepare a build against the train that carries 273b. Verify each where you can
   ([Verifying a module](#verifying-a-module)).
3. **Turn off every incompatible or unverified module, before upgrading:**
   `pnpm modules:disable -- --module <id>`. A turned-off module's Account events wait for it;
   nothing is lost.
4. **Upgrade Core to the release with 273b,** and install the rebuilt modules
   ([deploy/README.md](../../deploy/README.md#installed-modules)).
5. **Turn each module back on once its compatibility is established:**
   `pnpm modules:enable -- --module <id>`.
6. **Check delivery.** `pnpm events:list` shows what is deferred.
   - A deferred stream that isn't parked is retried when its backoff ends, and delivered exactly.
   - A consumer 273a paused resumes on its own when its backoff ends.
   - A parked stream for any valid Account identifier can be retried or skipped, named by
     `--stream-account-encoded` when the identifier isn't plain. Before #267, one whose identifier held
     a character outside the audit writer's `[A-Za-z0-9._:@/-]` couldn't be: both failed with
     `SECURITY_AUDIT_RECORD_INVALID`, and the stream stayed parked.
7. **Review past effects.** Before 273a, a request naming an affected Account could have reached
   another Account (#273).
   - Core's records attribute what happened to the Account that was changed. Core can't tell those
     cases apart automatically, and changes nothing.
   - A module may have filed data under the trimmed identifier. Ask each module's owner.
   - Review the access of Accounts whose identifiers differ only by whitespace, case, or
     normalization in Settings → Accounts. 273d's Doctor diagnosis counts those groups.

**What stays blocked after 273b** (ADR 0100's order):
- **Until #267:** an operation that must be audited, on an Account whose identifier held a character
  outside the audit writer's `[A-Za-z0-9._:@/-]` (every non-ASCII one among them), failed closed,
  because the audit writer refused its record. A relationship grant your module made for such an
  Account failed with `MODULE_RELATIONSHIP_GRANT_FAILED`. #267 records every Account the contract
  accepts, exactly (ADR 0099).
- **Until 273c:** an identifier outside `[A-Za-z0-9_-]` has no reliable URL, `.` and `..` none at
  all, and a genuine U+FFFD can't be named by a literal host-command argument. 273c gives each its
  encoded URL and host-command option.
- **Before migration 0024 (273e):** migrations 0013's and 0019's capture checks used the cluster's
  own whitespace class, which differs by locale. Where it counted a character at an identifier's end
  as whitespace (the builtin `C.UTF-8` provider counts U+00A0), changing, deleting, or deactivating
  that Account was refused. Migration 0024 reconciles both checks with the contract. It also refuses
  any **new** identifier outside the creation rule in the database, so a module that creates Accounts
  directly can't create one; existing identifiers are untouched, and a module must still handle
  every valid one.

## Verifying a module

Run your module on a disposable installation with synthetic Accounts whose identifiers are:
- `a` and `[U+00A0]a`, and `a` and `[U+FEFF]a`;
- `Ab` and `ab`;
- the composed and decomposed forms of one name (`café` as U+00E9, and as `e` followed by U+0301);
- 128 astral characters;
- `.` and `..`;
- internal control and bidirectional characters (U+001B, U+202E);
- a literal U+FFFD.

For each, check that your module receives, stores, and answers with exactly that identifier, and that
no two of them ever share data. Build the identifiers from code points in your tests, never by typing
invisible characters.
