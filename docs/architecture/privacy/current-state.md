# What exists today

Read from `main` at `2a463c0e` on 2026-12-28, its accepted ADRs, its open pull requests and issues, and looked through
again at `3f0dd699`: what merged in between adds decisions, which are named below, and changes nothing else here. The latest
release is 0.2.13, a pre-release. **No church uses Ekklesia for its people's information**, and production
refuses to hold any (ADR 0083).

**In short:** permissions and the security audit are strong and largely built. Encryption, deletion and
retention are decided, and partly written. The person's side is missing: nobody can find out who opened their
information, ask for a copy, or be erased. No accepted decision asks for the first of these.

- **Built**: on `main`, with tests.
- **Written**: the code exists on a branch or in an open pull request.
- **Decided**: in an accepted ADR, without code.
- **Missing**: neither.

## What people's information Ekklesia holds now

| What | Where | Protection today |
| --- | --- | --- |
| An Account's name, email, password hash | `ekklesia_core_user`, `ekklesia_core_account` (`core/src/identity/schema.ts`) | Readable in the database. Sign-in needs that, and ADR 0081 §1 lists it as an exception. Passwords are hashed |
| Sign-in sessions, with the **full** network address and browser text | `ekklesia_core_session.ip_address`, `.user_agent` (`schema.ts:34-35`) | Readable. ADR 0081 §1 decided to reduce both and to delete expired sessions daily. **Not built** (Stage 2 task 56a) |
| Who did what as an administrator | `ekklesia_core_security_audit` | Account ids, a shortened network (`/24`, `/56`) and a browser family. No names, no content |
| Preferences, screens, branding | Core's tables | Nothing private about a person |
| **What people write and upload** in Signage, Announcements and Calendar | Titles, messages, notes, places, names of files, pictures | Readable. **No records about people:** none of the three has a field for a person or stores an account's id (checked in their tables). **But people can be in it:** a name, a face, a phone number, a prayer request. Drafts and uploads are behind permissions. What is published is public. Nobody can say from the database whom it is about ([0154 §3](../decisions/0154-privacy-is-a-property-of-the-platform.md)) |

People, giving, groups, chat, check-in and rosters don't exist yet. So most of what follows can be done
**before** there is anything to repair.

## What is there, by subject

### Who may see what

| | State | Evidence |
| --- | --- | --- |
| Permissions, roles, scopes, expiry, and an explanation for each | Built | ADRs 0076, 0088 to 0092, `core/src/authorization/` |
| Administration gives no access to protected content | Decided. **Not yet true:** the platform owner still passes every check | ADR 0078; `OWNER_BYPASS_IN_FORCE` in `evaluator.ts:199`, until Stage 2 task 27. Doctor says so, and protected permission levels are refused until then |
| Asking for access, emergency access, several people responsible | Decided | ADR 0078 §3 to §6, tasks 37 to 42 |
| An administrator can't give themselves access to people's information | **Only where there is a second person.** Ordinary permissions, such as the directory, they can. A church's only administrator can also reach `sensitive` information, by emergency access or after 72 hours, and `safeguarding` with a command on the server and 72 hours | ADR 0077 §4, 0078 §5 and §6 |
| A household or a shared address gives no authority | Decided | PRINCIPLES §17, ADR 0078. The full design is in pull request #202 |
| One module can't read another's tables | **Decided, not yet true.** All modules still share one database role | ADR 0153, for 0.2.15. A process for each module is issue #400, after 1.0 |

### What is recorded

| | State | Evidence |
| --- | --- | --- |
| One audit that is only added to, sealed in a chain, signed by a key the API doesn't have, and checkable outside Ekklesia | Built | ADR 0080, `core/src/audit/`, `pnpm audit:verify`, `pnpm audit:export` |
| Hashes of it kept off the server | Built, where backups are set up. Copied every 5 minutes, after a signature every 15. **Whoever is `root` on the server can delete them,** unless the storage prevents it | ADR 0102 §13, §14 |
| The entries themselves kept off the server | **Only in the nightly backup.** A server that dies takes the entries since then with it | ADR 0102 §11 |
| Finding a history that was cut or rewritten, also after a restore | Built | `core/src/audit/restore-check.ts`, ADR 0102 §15, 0122 |
| Reading the Account list or looking up an Account is saved **before** it is answered, or it isn't answered | Built | `core/src/account/directory.ts`, `ACCOUNT_DIRECTORY_NOT_RECORDED`. The pattern for everything else. A list doesn't say *which* Accounts it returned |
| Opening protected information | **Decided against,** for ordinary use | ADR 0078 §9: "not logged per request"; ADR 0081 §10: "not audited one value at a time" |
| Modules writing their own entries | Decided | Task 46 |
| Reading the audit in the Dashboard, hiding protected parts from most readers | Decided | ADR 0080 §9, tasks 44 and 45. Today it is a command on the server |
| Entries end by class and age | Decided. A church could shorten some periods for what is already there, and one custodian could dispose of old safeguarding records | ADR 0080 §8, 0081 §10, task 43. Today nothing is ever removed |
| A person sees who opened their information | **Missing** | No decision asks for it |

### Encryption and keys

| | State | Evidence |
| --- | --- | --- |
| Encrypted connections from browser to server | Built | ADRs 0104, 0112, 0125. With a Cloudflare Tunnel, Cloudflare sees the traffic in clear (0109) |
| Is the server's disk encrypted? | Built as a check and a confirmation by the operator | ADR 0102 §16, 0103 |
| Encrypted fields, with keys per installation, purpose, person and record | Written, switched off | ADR 0081; pull request #381 (task 50, on hold), and tasks 51 and 53 on branches |
| Encrypted files | Decided | Task 54 |
| Protected information refused until encryption is activated | Built as a refusal | ADR 0083; Doctor: "Encryption not activated" |
| Keys kept apart from backups, a recovery kit | Built for backups; decided for the encryption key | ADR 0102 §11, 0135, 0081 §9 |
| **No universal key, account or back door** | True of the code | Looked for and not found. Owner recovery needs a command on the server (0117). No test guards it |

### Ending things

| | State | Evidence |
| --- | --- | --- |
| Deleting an Account | Decided | ADR 0075 §5, 0081 §8, task 48. Until then nobody can delete one in the product |
| Retention for each kind of record, legal holds | Decided | ADR 0081 §8, task 47 |
| Destroying a person's key, and a ledger so that a restore can't bring it back | Written | ADR 0081 §9, 0083; task 51 |
| "Deleted" and "erased" said apart, with evidence | Decided | ADR 0081 §8, §9 |
| A restore repeats deletions of **readable** data | **Missing.** ADR 0081 §9 names the problem and leaves it to Stage 2.5 | |
| Deleting what a removed module left behind | **Missing.** ADR 0143 §8 keeps the data and says that deleting it isn't part of that decision | Core keeps no record of what a removed module held (`inventory-schema.ts` deletes its row) |

### A person's rights

| | State |
| --- | --- |
| A copy of one's information, in one go | **Missing.** Protected exports (0081 §10, task 55) are for staff |
| Correcting, restricting, objecting, following a request | **Missing** |
| People without an Account | **Missing** for requests. ADR 0074 makes it possible: a Person doesn't need an Account |
| Consent for messages, with the words that were shown | Proposed: ADR 0150, pull request #403 |
| A privacy notice put together from what is really installed | Designed: pull request #202, DESIGN §20A.11, on hold |

### What leaves the server

| | State | Evidence |
| --- | --- | --- |
| Usage statistics, crash reports, tracking | **None** | No such library in Core. The file store's own is switched off (`-master.telemetry=false`, tested in `tests/deploy.test.ts`), and the build tool's (`TURBO_TELEMETRY_DISABLED`). The sign-in library brings a telemetry package that sends nothing unless it is asked to, and Core keeps it from being asked (`core/src/identity/telemetry.ts`, tested in `core/tests/identity-telemetry.test.ts`) |
| A list of every outside connection | **Missing** as one list | [Below](#outside-connections) |
| What a module connects to | Written, as a statement by the module | Manifest 11, `externalConnections` |
| Logs and errors without personal information | Built | `CLAUDE.md`, `core/src/migrations/runner.ts`, request ids |
| Remote help by Ekklesia | Doesn't exist | |

## Outside connections

Found in Core and its installer. The proposed register starts from this list.

| To | For | What it learns | Optional? |
| --- | --- | --- | --- |
| GitHub and its package registry | Releases, their proofs, module updates once a day (ADR 0143) | The server's address, which version it asks for | Needed to install and update |
| Docker's registry and archive | The images; Docker itself, when the setup line installs it (ADR 0135 §2) | The server's address, what it asks for | Needed to install and update |
| GitHub Pages | The setup page (ADR 0135) | The browser's address during setup | During setup |
| Public DNS servers of Cloudflare, Google and OpenDNS | Whether the web address leads to this server yet, during setup (ADR 0135 §6) | The server's address, the web address | Only with the church's own router |
| Let's Encrypt, and the DNS provider | Certificates, and a try of the router's ports during setup | The host name | Yes: own certificates or a private authority |
| Cloudflare | The tunnel, where chosen | **All traffic in clear**, at its edge | Yes |
| The mail provider | Account mail, later all mail | Recipients, subjects and contents | Needed for password resets |
| Have I Been Pwned, or an own server | Checking a new password (ADR 0101 §6) | Five characters of a hash | Off by default |
| The backup place | Backups | Encrypted data and its size | The church's own choice |

## What supports this work, and what has to change

**Supports it, unchanged:** 0074 and 0075 (Account and Person apart), 0076 and 0077 (authority), 0083 (nothing
before activation), 0084 (honest about modules), 0101 (little about passwords leaves), 0103 (four honest states),
0106 (how work runs in parallel), 0122 and 0123 (evidence after a restore).

| Has to change | Why | By |
| --- | --- | --- |
| 0078 §9, 0081 §10 | They leave ordinary openings unrecorded | 0155 |
| 0077 §4, 0078 §5, §5a and §6 | An administrator can give themselves ordinary access to people's information, and a church's only administrator the rest too | 0154 |
| 0080 §6 | Links keep a record's id, class and times for good | 0155 |
| 0080 §8, 0081 §10 | Periods can be shortened for what exists, and one person can dispose of old records | 0155 |
| 0080 §2, §4, §8, §9 | An entry can't say whom it is about if that isn't an Account, and nobody but auditors may read it | 0155 |
| 0081 §5 | Opening a value names no task and no person | 0155 |
| 0097 §2 | A list names nobody it returned | 0155 |
| 0102 §13 to §15 | Only hashes are kept off the server, where `root` can reach them. A restore proves a loss, and can't fill it | 0155, 0157 |
| 0083 and Stage 2.5b's conditions | Activation doesn't ask for the entries' copy | 0155 |
| 0081 §9 | Repeating deletions after a restore is left open | 0157 |
| 0143 §8 | A removed module's data stays, and nobody can answer for it or delete it | 0157 |
| Manifest 11 and task 53's `data` | No purpose, no tasks, no "can export and erase" | 0156 |

**Decisions of others that must fit:** 0148 to 0151 (communications, Proposed), 0119 with DESIGN §20A (safeguarding,
#202, not merged), 0152 (updates from the Dashboard) and 0153 (a database user for each module), both Accepted. The
[design](design-and-threat-model.md#16-how-it-fits-with-work-under-way) says how.

## What can't be guaranteed

These are true today, and most stay true when everything here is built:

1. **A module can read everything the API can.** It runs in the same process. A review and a trusted
   publisher are the protection, not the software.
2. **Whoever runs the server can read everything on it,** encrypted or not, as long as the key is there too.
3. **Whoever controls the server and all copies can destroy the history.** What is kept elsewhere shows that
   something is missing.
4. **Someone with the runtime's database access can write a false entry.** It would be sealed as if genuine
   (`security-audit.md`, *What remains open*).
5. **What was given out can't be called back:** a printout, an email, a screenshot.
6. **Deleting reaches a backup only when that backup expires,** or its key is gone.
7. **A module's statement about itself is a statement,** wherever Core can't check it.
8. **Whoever has the whole database can compare times.** What is written about people, and whom a sensitive link is about, can't be read in it.
   But where a readable row and an entry have the same minute, it can be worked out for some people *that* something sensitive is kept about
   them, and from the names of kinds, tables and groups also what kind of thing, such as belonging to a recovery group. What a note says can't
   ([0156 §3](../decisions/0156-modules-say-what-they-know-about-people.md)).

## Defects found

None that isn't known already. Two known gaps need none of the decisions here, and are approved for 0.2.15 as two
pull requests of their own:

- **Task 56a:** full network addresses and browser texts are kept, and expired sessions stay. The plan allows it
  "at any milestone".
- **The guard on the sign-in library's telemetry: built.** Nothing checked that it stays off, as something does for the
  file store. No sending was found: this was a missing guard, not a leak.
