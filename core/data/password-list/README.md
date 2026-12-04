# The bundled common-password list

The list of common passwords that the password policy refuses
([ADR 0101](../../../docs/architecture/decisions/0101-password-security-policy.md) §4, decisions A1
and B). Core reads it with `core/src/password-list/password-list.ts`; how the policy uses it is in
[identity.md](../../../docs/development/identity.md#the-password-policy-adr-0101).

- **`common-passwords.bin`:** 1,000,000 entries of 8 bytes, 8,000,000 bytes in all. Each entry is the
  first 8 bytes of a password's SHA-1 hash. They are sorted ascending as unsigned bytes, with no
  duplicates.
- **`manifest.json`:** how this version was made: the source, the walk, the selection, the encoding,
  and the file's SHA-256.
- **The pin:** `PASSWORD_LIST_PIN` in `core/src/password-list/password-list.ts` holds the same SHA-256 and
  entry count. Core refuses to use any other file, so a damaged or substituted list stops every
  password from being set rather than weakening the check.

## The source, and its terms

**Pwned Passwords**, from Have I Been Pwned, through its range API
(`https://api.pwnedpasswords.com/range/{prefix}`, SHA-1 mode). The source publishes only hashes and
how often each was seen, never a password.

**The terms,** read on 2026-11-30:
- **Have I Been Pwned's terms of use** (last updated 27 October 2026): "Pwned Passwords (including the
  range API and downloadable hash sets) … may be used for any lawful purpose, including within
  commercial products and for the benefit of third parties", and "Attribution isn't required for
  Pwned Passwords".
- **Its API documentation:** "there is no licencing or attribution requirements on the Pwned
  Passwords API, although it is welcomed".

So the image needs no notice for it. The credit here is the welcome one: the data comes from
[Have I Been Pwned](https://haveibeenpwned.com/Passwords).

The terms also say the data may be changed or removed at any time. A version is reproducible from its
recorded procedure, not bit for bit from a later corpus.

## This version

| | |
| --- | --- |
| Walked | 2026-11-30, 17:39 to 18:20 UTC |
| Ranges | 1,048,576 (every prefix `00000` to `FFFFF`), each validated whole, each walked once; 53 failed requests retried |
| Corpus | 2,069,122,310 distinct hashes, seen 57,005,678,190 times |
| Selection | the 1,000,000 most prevalent: count descending, then hash ascending |
| Boundary | the 1,000,000th has a count of 4,430; 51 more with that count fall past the cut by hash order |
| Entries | 1,000,000, with no duplicates after truncation |
| SHA-256 | `424a7bda5fdad4a59ba8ac6eb1cb4e00e3ca437f1caf6f3d29ca397b2a41b587` |
| Selected from | the walk's snapshot of the 2,000,000 most prevalent, SHA-256 `6c29fc8dfe9faac5a3257259383486bc1f94b8d11ae3c30560525910b9388354` |

**Revalidated on review of PR #312:** the snapshot matches the digest its `walk.json` pins and keeps
every invariant `select` checks. `select`, with those checks, reproduces this file byte for byte, so
the source wasn't walked again.

**Checked independently,** with code separate from the build:
- 4,096 randomly chosen ranges were fetched again from the live source after the walk, holding
  8,081,992 hashes. None had changed since the walk.
- Every one of the 3,879 hashes above the boundary count is in the list.
- None of the 8,078,113 below it is.

**How often the corpus changes.** Each range's `ETag` appears to encode the time the range last
changed. That is how Azure Storage forms them; it is an inference, not documented. Decoded, the
ranges last changed between 2026-06-15 and 2026-11-24: 447,562 of them in June 2026, and 601,014 in
November 2026. No range's last change falls between those two months, so the corpus appears to be
updated in batches rather than continuously.

## Rebuilding it

```sh
node scripts/password-list.ts walk --work <dir> [--keep 2000000] [--parallel 48]
node scripts/password-list.ts select --work <dir> --size 1000000 --out core/data/password-list
```

**`walk`** fetches every range and validates each response whole:
- **Validation:** an empty, cut-off, out-of-order, or zero-count response is retried with backoff,
  and the walk stops rather than skip a range.
- **Resuming:** it writes one result per first hexadecimal digit, and resumes at the first one
  missing.
  - **Same parameters only.** Each result records the walk's parameters: the prefix length,
    `--keep`, and a digest of any `--count-hashes` file. A resume reuses a result only under exactly
    the same ones; anything else is refused, never re-ranked. A larger `--keep`, for example, would
    otherwise rank from hashes a smaller one never kept.
  - **Checked before reuse:** each reused result's snapshot must be the one its summary pins, and
    keep its invariants (below).
  - **Older results** that record no parameters are refused too. Use a new work directory.
- **What it keeps:** the `--keep` most prevalent hashes with their counts, in `<dir>`, and the
  parameters in `walk.json`.
- **Time:** about 41 minutes for this version, at 48 requests in flight.

**`select`** writes this file and its manifest from a finished walk, and only from one it has
checked first:
- **`walk.json`** must describe a whole walk: every range, and the hashes kept. Its parameters must
  agree with it when it records them. This version's walk ran before they were recorded, and its
  snapshot is checked in full all the same.
- **`snapshot.bin`** must be exactly the snapshot `walk.json` pins, by SHA-256.
- **The snapshot's invariants:**
  - whole records, as many as the walk kept;
  - every count positive;
  - ordered by count descending, then hash ascending;
  - no hash twice.
- **Anything else is refused,** and no list or manifest is written. The two files are written to
  temporary names and renamed only once both are complete. The manifest records the snapshot's
  digest.
- **Determinism:** the result depends only on the corpus, never on order, parallelism, or retries
  (`tests/password-list-build.test.ts`).
- **The work directory** holds hashes and counts only. It is never committed.

**An update** is a reviewed pull request. It replaces the file and its manifest, and updates
`PASSWORD_LIST_PIN` in the same commit (`core/tests/password-list-pin.test.ts` fails otherwise). An
update never touches an existing password (ADR 0101 §9). Each update adds an 8 MB file to the
repository's history.

## How effective it is (ADR 0101 §4's measurement)

**The sample:** long passwords that are known to be compromised, from a source independent of the
list's selection. It was assembled for this measurement on 2026-11-30 and kept local; its passwords
are never committed or quoted.
- **Sources:** two public breach wordlists from SecLists, a repository under the MIT licence; the
  leaked passwords in them carry no licence of their own.
  - **`rockyou.txt`:** the 2009 RockYou breach. 14,344,390 lines; 400,415 with 15 to 128 NFKC code
    points.
  - **`000webhost.txt`:** the 2015 000webhost breach, whose site required letters and digits.
    720,302 lines; 53,142 long enough.
- **Selection:** valid UTF-8, 15 to 128 code points of the NFKC form, deduplicated: 453,263
  passwords.
- **Confirmed compromised:** present in the walked corpus with a count of at least 1. That is
  448,873 of them; the other 4,390 are not in it.

**What these numbers are.** They are empirical: they describe how this list, and §5's rules, fared on
this sample. The low offline coverage they show doesn't establish the strength of any password that
passes. A password the list doesn't hold may still be weak, and the list was never meant to catch
the long tail (ADR 0101 §4, as decided on review of PR #312).

**What the list refuses,** through its three variants (as received, NFKC, NFKC lower-cased):

| Entries | Size | Refused | Of the sample | Count 1 | 2–9 | 10–99 | 100 or more |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100,000 | 0.8 MB | 230 | 0.05% | 9 of 308,501 | 4 of 52,814 | 7 of 65,520 | 210 of 22,038 |
| 250,000 | 2 MB | 405 | 0.09% | 11 | 5 | 12 | 377 |
| 500,000 | 4 MB | 725 | 0.16% | 17 | 11 | 21 | 676 |
| **1,000,000** | **8 MB** | **1,179** | **0.26%** | **21** | **20** | **45** | **1,093 (5.0%)** |
| 2,000,000 (past the ceiling, for comparison) | 16 MB | 1,913 | 0.43% | 32 | 34 | 82 | 1,765 |

- **The variants matter:** at 1,000,000 entries, 257 of the 1,179 are refused only through a variant,
  for example an upper-case form of a listed password. The few in the lowest bands are refused that
  way too.
- **By source, at 1,000,000:** 1,094 from rockyou, and 182 from 000webhost. A password in both
  counts once in the totals.
- **§5's rules on their own** (the predictable and expected rules, with a neutral Account) refuse
  3,766 of the sample, 0.84%. With the list at 1,000,000, the two together refuse 4,767, 1.06%.
- **False refusals:** none. Of 20,000 random passphrases (3 to 5 words from a 35,577-word dictionary,
  with spaces, hyphens, or capitals between them), the list refused none at any size, and neither
  did §5. This is evidence about that sample, not a guarantee. A passphrase that is itself in a
  breach is refused by design, and a truncated hash could in principle collide.
- **Memory and time:** about 8.2 MB of memory. Loading and checking the file takes about 18 ms, once
  per process. A lookup of the three variants takes about 3 µs.

**Why 1,000,000.**
- **Every step adds refusals,** with no knee: 175 more from 100,000 to 250,000, 320 more to 500,000,
  and 454 more to 1,000,000.
- **No false refusals** at any size.
- **The cost of the largest size** is 8 MB of memory and of image.
- **So the ceiling, decision B,** is what the results justify. They don't suggest anything smaller.

**Passwords of nothing but separators and one or two characters.** This is the review's question on
pull request 1, deferred to here.
- **How many:** 25 of the confirmed sample have a comparison form of 1 or 2 characters.
- **Caught:** §5 refuses 22, and the list 2 (of the same 22, or not).
- **Missed by both:** 3, a single letter or digit among underscores or dots.
- **The list can't catch these.** Each is too rare to be among the most prevalent. They are 3 in
  448,873, and no rule was added for them.

**Limitations:**
- **Older breaches:** public wordlists over-represent older, English-language breaches, here from
  2009 and 2015.
- **Prevalence isn't guessing order:** a password's count in the corpus is not an attacker's
  guessing order.
- **Hashes can't be filtered by length,** so the list can't hold only long passwords. Most of its
  entries are probably shorter than 15, which length already refuses; that is the likely reason it
  refuses so few long ones. It wasn't measured: the entries are hashes.
- **The corpus keeps changing** (here, changes in June and November 2026), so a later rebuild
  differs from this one.
- **Only what is caught:** the sample measures how many known-compromised long passwords are caught,
  not how strong the passwords that pass are.
- **The long tail isn't the list's job:** the optional breach check (pull request 3) covers it, when
  the operator enables it.
