# A security audit export written before #274

A real export, written by Ekklesia's own `audit:export` at `586380d` (the `main` before migration 0024),
before export lines escaped U+2028 and U+2029. It holds both **raw**, inside JSON strings, so a reader
that ends a line at them can't verify it. It is kept, never rewritten, to prove that every later
reader verifies an export written this way (#274).

| File | What it is | SHA-256 |
| --- | --- | --- |
| `export.jsonl` | The export, byte for byte as written | `36793c03cb71271c3a4cdb1a87fa5edaedac08fd6c5c0318ff552b55d98a8ffa` |
| `signing-key.pub` | The public half of the disposable key that signed its checkpoint | `8036cbccaa3b263f6a89f28560460e617c3451c3868edc6869e154feb45b6fe4` |

**What it holds:**
- **31 links and 31 records,** in one chain, and one checkpoint at 31, signed by that key, fingerprint
  `7cb5c1a607ce67f0526851b9a89d8ff4158701af1e29b49e213310c2f528d897`. The export names no signing key,
  so a verifier trusts it only through `signing-key.pub`.
- **Raw U+2028** in link 1 and link 31, and **raw U+2029** in link 30 and link 31: 4 of each.
  - Link 1 is the first record of the chain, so an anchor reader, which stops at the first link,
    meets one.
  - Link 1 is imported, by migration 0011, from the authorization audit of a 0.2.8 installation.
  - Links 30 and 31 are `account.created`, from the event capture.
- **Synthetic data only:** identifiers and times. No address, name, credential, or secret, as every
  record (ADR 0080 §4).

**How it was made** (2026-11-28, in a disposable lab; the repository holds only these files, and the
lab's database, private key, and credentials were deleted afterwards):

1. A disposable copy of the frozen 0.2.8 fixture (`../upgrade-0.2.8/database.sql`), loaded as its dump
   holds it.
2. The copy is given one more authorization-audit row, of the shape 0.2.8's bootstrap writes
   (`platform_owner.grant` by `authorization-bootstrap-cli`). It is dated earlier than every fixture
   row, and names a synthetic Account `lab[U+2028]owner`, inserted as an import would be.
3. Converted to the database roles and migrated through 0023 by `586380d`'s own code, as
   `apps/api/tests/database-roles-conversion.integration.ts` converts 0.2.8. Migration 0011 imports
   that row first.
4. Two more Accounts, `lab[U+2029]para` and `lab[U+2028][U+2029]both`, created through the capture.
   No release before migration 0024 has a creation rule, and 0024 now refuses both.
5. Sealed and checkpointed by `586380d`'s audit worker, with a key from its `audit:signing-key
   create`, then exported by its `audit:export`.

The private key was never in the repository. The installation exists only in this file.
