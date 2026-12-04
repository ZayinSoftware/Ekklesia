# The frozen 0.2.8 upgrade fixture

A database written by the **released Ekklesia 0.2.8** code, kept as the historical baseline every
later release is upgraded from ([Stage 2 implementation plan](../../../../docs/development/stage-2-implementation-plan.md),
task 1). How it is used, and what the tests prove with it:
[Testing → The upgrade path](../../../../docs/development/testing.md#the-upgrade-path).

| File | What it is |
| --- | --- |
| `database.sql` | `pg_dump --no-owner --no-privileges --column-inserts` from PostgreSQL 18.4 |
| `fixture.json` | What is in the database, with every test-only credential, 0.2.8's own authorization decisions, and the provenance |

## How it was made

Once, on 2026-11-10, by `scripts/fixtures/upgrade-0.2.8/generate.sh`. Everything that wrote data was the
released 0.2.8 code:

- **Its platform image,** built from the `v0.2.8` tag (`7412668c8257`) with that tag's own
  `deploy/Dockerfile`. The image id is in `fixture.json`.
- **Its own commands:** `apply-migrations` for Core and Signage, and `create-initial-owner` for the owner.
- **Its own HTTP API** (`driver.mjs`), as its Dashboard and its displays use it:
  - sign-up, with the email verification 0.2.8 requires, followed through a throwaway SMTP sink;
  - sign-in;
  - explicit grants, one of them expiring in 2099, and a revoked grant;
  - module configuration and lifecycle, a Dashboard group with Signage placed in it, and preferences;
  - Signage content, a timeline and a channel group with it active;
  - two displays paired exactly as a screen and an administrator pair one, one of them then revoked.
- **Its own authorization store** (`seed.mjs`), for what 0.2.8 had no route for: a platform owner
  granted and then revoked, a relationship grant, a scoped grant, and a grant that expired. Then
  0.2.8's own evaluator recorded its decision for every account, display, and anonymous visitor on
  every Core and Signage permission.
- **Signage** is the released 0.2.0 package, verified by 0.2.8's own verifier and pinned by digest
  (`scripts/fixtures/upgrade-0.2.8/signage-0.2.0.sha256`).

The stack ran 0.2.8 in development mode over plain HTTP on a private network. Development mode is what
lets 0.2.8 accept self sign-up, and the rows it writes are the same as in production. Better Auth was
1.6.23, the version 0.2.8 shipped.

## It is frozen

- **Never regenerate it, and never edit it.** Its value is that 0.2.8 wrote it. Running the generator
  again would produce a different database, with new ids and timestamps: that is a different fixture,
  not this one.
- `apps/api/tests/upgrade-fixture.test.ts` pins both files' SHA-256. Any change fails `pnpm verify`
  until the pin is changed too, and that change is visible in review. Never change the pin to make a
  test pass.
- The generator refuses to write into an existing directory.
- A later release that needs its own baseline (for example the owner cutover, R2a) gets a **new**
  directory beside this one, `upgrade-<version>`, made the same way by that release, and a test of its
  own. This one stays.
- Biome does not format these files (`biome.json`), so tooling cannot change their bytes.

## Credentials

Every value is synthetic and test-only:
- accounts on the reserved `.test` domain;
- passwords written in `fixture.json`;
- an identity secret named `…not-for-production`.

None protects anything but this fixture. Never use any of them on a real installation.
