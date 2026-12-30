# 0074: An Account is a login identity, and a Person belongs to People

- Status: Accepted
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: a keyholder is a person who is known to Core and isn't an
  Account.
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  Core keeps another owner's id as an opaque string in one more place, to say whom an entry is about.
- Cross-reference (2026-11-27): [0100](0100-exact-account-identifiers.md) (Accepted, #273, merged as
  `3cb1294`) defines `EkklesiaUserId`'s validation as exact and non-transforming (step 273b, in
  review). This ADR's text is unchanged.
- Date: 2026-11-08
- Identifier boundary refined by: [0096](0096-relationship-grants-in-the-module-transaction.md) §5: `relationship_grantable` names a kind of grant, not a
  relationship between people, and is an allowed identifier fragment.
- Refines: [0010](0010-core-identity-and-better-auth-adoption.md) (the "future person/profile module
  or Core extension" it left open is the People module, never a Core extension)
- Extends: [0011](0011-identity-http-transport-and-public-enrollment.md),
  [0062](0062-account-area-and-synced-appearance-preferences.md)

> **Update — see [ADR 0088](0088-account-status-and-account-information.md).** Account
> status is built in its own Core table (`ekklesia_core_account_status`, one row per deactivated
> Account), not on `ekklesia_core_user`, as this ADR requires (Stage 2 implementation plan, task 15).

## Context

Stage 2 of the roadmap finishes the platform's account, authorization, and security foundations
before People and other modules start storing real member data. The roadmap is explicit that Stage 2
must not become a partial People implementation: Core owns the login identity, and the People module
(Stage 4) owns the church's real-world record of a human.

The code already leans that way. [ADR 0010](0010-core-identity-and-better-auth-adoption.md) forbids
adding profile fields to Better Auth's `user` table, and
[ADR 0011](0011-identity-http-transport-and-public-enrollment.md) says a registered account is not a
membership record. But neither says **who** owns person data. ADR 0010 left it as "a future
person/profile module or Core extension", and that "or" is exactly the opening through which a
second people database grows inside Core. Every Stage 2 decision still to come (invitations,
registration, roles, protection tiers, deletion) needs one stable answer first.

There is also a vocabulary collision. The roadmap and the product say **Account** for the login
identity, which Core stores in `ekklesia_core_user`. Better Auth calls something else an `account`:
its `ekklesia_core_account` table holds one row per *sign-in method*, such as a password credential.
Left unstated, "delete the account" or "link an account" means two different things depending on who
is reading.

## Decision

### Two records with two owners

- An **Account** is a login identity. It answers "who is signed in", and nothing more. **Core** owns it.
- A **Person** is the church's record of a human being. It answers "who is this, and how do we reach
  and care for them". The **People module** owns it.

They are different records, with different owners and different lifecycles. Neither one is a view of
the other.

### What an Account consists of — the complete list

| Account data | Where it lives today |
| --- | --- |
| Account identifier | `ekklesia_core_user.id`, the `EkklesiaUserId` contract |
| Display name: one name the platform shows for this login | `ekklesia_core_user.name` |
| Sign-in email: exactly one address, used to sign in and to recover access | `ekklesia_core_user.email` |
| Email verification state | `ekklesia_core_user.email_verified` |
| Sign-in methods and credentials | `ekklesia_core_account`, Better Auth's own table |
| Sessions | `ekklesia_core_session` |
| Verification and recovery tokens | `ekklesia_core_verification`, Better Auth's own table ([ADR 0038](0038-email-verification-and-password-recovery.md)) |
| Account preferences | `ekklesia_core_user_preference` ([ADR 0062](0062-account-area-and-synced-appearance-preferences.md)) |
| Account status (for example active or deactivated) | Not stored yet. When added, it goes in its own Core table, not as a column on `ekklesia_core_user` (ADR 0010). |
| Authorization held by the Account | Authorization tables only (`ekklesia_core_grant` and later work), never on the Account row |

The table describes the Account today. It does not freeze it. Core may add Core-owned account data
through its own decisions, account status first. That data goes in Core tables keyed by the Account
identifier, not in new columns on Better Auth's tables (ADR 0010). `image` exists only because the
schema mirrors Better Auth's generator output. Ekklesia writes nothing to it and does not treat it as a
profile photo. A person's photo belongs to People, and a separate account avatar would need its own
decision.

The display name is not a legal or structured name. First name, last name, and preferred name are
Person data. The sign-in email is not a contact list: additional addresses, a "primary email"
choice, and the verification of contact methods are Person data too.

The boundary is about **kinds** of data, not a column count. Core-owned account and security state
(status, sign-in methods, session and authentication facts) may grow as later decisions require. Data
that describes the human rather than the login belongs to People and is never added to the Account,
whatever it is called. Exposing any Account field to modules is a separate, deliberate contract
decision (ADR 0010, and the module contracts below).

### What People owns and Core never stores

Core stores none of the following, in any table, contract, configuration, or cache:

- structured or alternative names, dates of birth, gender, and other demographic fields;
- phone numbers, postal addresses, and additional or contact email addresses, including
  primary-email selection and contact-method verification;
- households, relationships, guardianship, and emergency contacts;
- photos and church-defined custom person fields;
- directory imports, import mappings, duplicate detection, matching, merges, and merge provenance;
- **the link between an Account and a Person.**

Core holds no Person identifier, no link row, and no "has a person" flag. Person identifiers are
defined by People, and Core treats them as opaque.

### Either record can exist without the other

- A **Person without an Account** is normal: children, people who never sign in, imported directory
  records, and anyone who only receives email. Nothing a downstream module does with a Person may
  require an Account.
- An **Account without a Person** is legitimate: a staff or service login, an installation without
  People, an account created before People was installed, or one an administrator deliberately leaves
  unlinked. Core never requires a link, and no Core behavior depends on whether one exists.

### People owns the link, and refers to an Account only by its identifier

People keeps the Account↔Person link in its own table. That table refers to an Account by
`EkklesiaUserId` stored as plain text, **with no foreign key**: a module may not hold foreign keys to
tables it does not own ([ADR 0007](0007-module-owned-drizzle-schemas.md),
[ADR 0050](0050-module-database-abi-v1.md)). Linking, unlinking, and relinking are People
operations, decided by People's own rules (Stage 4), and never written into Core.

Because nothing in the database ties the link to the Account, People cannot learn from referential
integrity that an Account was deactivated, deleted, or had its email changed. It also has no defined
way to take part in registration after Core has verified an email address. Core will therefore
provide two contracts, named here and designed in a later Stage 2 decision:

1. **Account lifecycle notifications** that a module can receive.
2. **A registration extension point**, which a module such as People can use to participate after
   Core has verified an email address.

> **Update — see [ADR 0075](0075-account-contracts-for-modules.md).** Both contracts are designed
> there: durable account lifecycle events delivered through a platform event log, with
> reconciliation, and post-registration steps that cannot block Account creation. The same ADR adds
> the permission-gated display-name and account-status lookups.

Until those contracts exist, the only Account information a module receives is the principal's
`userId`, exactly as today.

### The Account identifier is unchanged

`EkklesiaUserId` stays the Account identifier in every contract, route, and table. In prose,
"Account ID" means `EkklesiaUserId`. No type, table, column, route, or wire field is renamed. A
rename would break every published module contract and every stored reference for no change in
meaning.

### Vocabulary

| Term | Meaning | Not to be confused with |
| --- | --- | --- |
| **Account** | A login identity: one `ekklesia_core_user` row and the state listed above | A Person, or Better Auth's `account` table |
| **Account identifier** | `EkklesiaUserId`, opaque | A Person identifier |
| **Sign-in method** (or credential) | One `ekklesia_core_account` row, such as a password, or later a linked social provider | An Account |
| **Session** | One signed-in browser, an `ekklesia_core_session` row | A device credential ([ADR 0036](0036-managed-device-identity-and-pairing.md)) |
| **Principal** | Who a request acts as: anonymous, an Account, or a paired device | An Account record |
| **Person** | People's record of a human | An Account |
| **Account↔Person link** | People's record that an Account belongs to a Person | Anything Core stores |

In documentation and code comments, "account" means Account. Better Auth's table is called a sign-in
method or credential. In user-facing UI, the Account is "Your account" (roadmap §3.1, ADR 0062).

### An Account carries no authority of its own

Being an Account confers only the baseline any signed-in principal receives. Nothing else follows
from an Account's existence, from **when** it was created (including being the first account on an
installation), or from **how** it was created: by a setup command, an invitation, or registration.
Any authority an Account holds comes from authorization records about that Account, kept in
authorization tables.

This ADR introduces no new concept of ownership. Words such as "owner" are not Account vocabulary:
the documentation says "the person who signs in with it", not "the account's owner". Administrative
authority, including how the account created during setup is treated today
([ADR 0013](0013-core-authorization-and-owner-bootstrap.md),
[ADR 0035](0035-initial-platform-owner-bootstrap.md)), is an authorization matter. Later Stage 2
decisions settle it. This ADR neither changes nor reinforces it.

### Removing an Account must not remove the church's data

Deleting an Account is not free of effects. What this ADR fixes is which effects are allowed.

**Never deleted along with an Account, whatever deletion mechanism is used:**

- a Person;
- a module's data;
- shared content;
- any other Account;
- the installation's configuration.

**Affected, and how today's schema behaves:**

- The Account's own identity state is deleted: its sessions, sign-in methods, and preferences.
- Authorization records **held by** the Account are deleted, so nothing continues to authorize a
  principal that no longer exists. Authorization audit history keeps the identifier (ADR 0019).
- Core records that outlive the Account lose their reference to it (device approval and revocation
  references are set to null).
- Grants the Account **issued** to other Accounts keep its identifier as their recorded issuer, and
  are not revoked as a side effect. Whether any authority should change when its issuer leaves is
  for the later authorization decisions, not for this one.

**References held by modules are not resolved by Core.** A module that stores an Account identifier
(People's link, a "created by", an assignment) is left holding a reference that no longer resolves.
Core does not reach into module data to clean it up. The owning module decides what the reference
means once the Account is gone: unlink it, keep it as history, reassign it, or something else. Core's
obligation is to make sure the module finds out, through the lifecycle contract above, including a
module that was stopped or unavailable when the change happened. How that is delivered is decided
with that contract.

There is no Account deletion or deactivation flow in the product today. When those flows are built,
they arrive with that contract, not before it.

## Alternatives

- **Profile columns on the Account** ("just phone and address"). Rejected: ADR 0010 already forbids
  it. It would also make every profile field a Core migration coupled to Better Auth, and would put
  a second, incomplete people directory in Core.
- **A Core-owned Person table, or a "Core extension" for profiles** (ADR 0010's open alternative).
  Rejected: it divides one human's record between Core and People and makes Stage 2 the partial
  People implementation the roadmap rules out.
- **A Person identifier, or link column, on the Account.** Rejected: it makes Core depend on a
  module's identifiers. It also cannot represent People's need to link, unlink, and reverse merges
  on its own terms.
- **Renaming `EkklesiaUserId` to an Account-named type, or renaming tables.** Rejected: every module
  contract would break, and nothing would gain in meaning. The vocabulary table removes the
  ambiguity without a rename.
- **Waiting for Stage 4 to decide.** Rejected: invitations, registration, roles, and deletion
  (Stage 2) each need to know what an Account is and who owns the rest.

## Consequences

- This decision changes no schema, migration, route, public contract, or package version.
- A regression test (`core/tests/account-person-boundary.test.ts`) guards the boundary without
  freezing the Account. It fails:
  - if the Account loses its login-identity columns;
  - if any Core table, column, or migration names person data (people, households, phone numbers,
    postal addresses, relationships, and the like);
  - if the module-facing packages export a Person-shaped type;
  - if the principal given to every module handler starts carrying personal or identity data, such
    as a name or an email.
- Later Stage 2 decisions build on this one: account status, invitations, email-first registration,
  the lifecycle and registration-extension contracts, and module-readable account facts.
- People (Stage 4) owns all real-world person data and the Account↔Person link. Its records sit in
  the same database as Core's, under the shared trust model the
  [security model](../../development/security.md) describes: installed modules are trusted
  in-process code with the API's database role. Protecting Person data therefore depends on platform
  authorization and on the later data-protection decisions, not on database-level isolation.
