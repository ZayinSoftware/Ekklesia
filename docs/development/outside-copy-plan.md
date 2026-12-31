# Plan: a copy outside the building, and a warning about a backup in the same machine

Builds [ADR 0179](../architecture/decisions/0179-a-copy-outside-the-building-follows-through-the-day.md). Written 2026-12-31. Nothing of it is built yet.
Each release is started and approved by the maintainer. This plan approves none.

**The rule:** what the card calls outside up to a time can be restored up to that time when the server and the backup storage are both gone, with only the drive and the
recovery kit. A counterexample blocks the release.

## 1. What comes when

| Release | What a church gets |
| --- | --- |
| **0.2.16** | The warning: Ekklesia says when the backup storage is in the same machine, and asks once where it can't tell (#472). It comes with the new Backups card (slice 16-9 of the [plan for ADR 0167](continuous-backup-plan.md)) |
| **0.2.18 at the earliest** | The copy outside, with Google Drive (#473). After 0.2.17, when files are copied as they come. It moves to a later release if anything in §2 isn't there by then |

Nothing else waits for the copy outside. If its first step fails, only §7 of the ADR goes back to the maintainer. The warning doesn't depend on it.

## 2. What has to be there first

| Needs | Why | Where |
| --- | --- | --- |
| The continuous copy and its card are published | The sender takes its times, ends and hashes from the copier, and the line is on that card | 0.2.16 |
| Files are copied as they come | Otherwise the line for files would always say "last night" | 0.2.17 |
| An hour of the maintainer's, with a Google Workspace | O-1 below. A drive for trying, with invented data only | Before O-2 |
| 0136 §8's question whether the old server is off, on the restore page | O-6 asks it. It is there today | Before O-6 |
| What 0162 §10 and ADR 0177 (not accepted yet) say about a restore | What may open about people after a fire, and who agrees | Built with Stage 2.5b, 0.2.20 today. **Until then the copy outside isn't used with real people's information,** which no installation has before 0.2.22 anyway (ADR 0160 §1). O-6 is tried again with it, and that joins the conditions in the Stage 2 plan's §5 |

## 3. The pull requests

| # | What | Owns | Proof beside the usual |
| --- | --- | --- | --- |
| **W-1** (0.2.16) | **The same machine:** the look, the question in setup and on the card, the seventh state, the condition for a public address, Doctor | `deploy/ekklesia-install` (the backup destination and its report), `core/src/diagnostics/backup-state.ts`, `surfaces/shell/src/browser/system-copy.ts`, the setup page | W1 to W6. At the terminal it is one answer in the file, and left out it is *Not known*. A picture for the maintainer before it is built |
| **O-1** | **Try Google for real, with throwaway code:** both logins, the role, a file up, its hash, a second one with the same reserved name, one that was cut off, the trash, the list, 5,000 small files, speed, **two that make a file under one number at the same moment, 10,000 times, also with one in the trash,** whether the end of one login can be seen by the other, and whether Google copies a folder within the drive, so that a new generation needn't be sent again. The results go into the ADR | Documents only | The five properties of the ADR's §7 and what §12 rests on, each shown or not |
| **O-2** | **The four calls,** with Google behind them and a stand-in for tests that is slow, breaks off, answers twice, says a wrong hash, is full, or no longer accepts the login | `core/src/backup/outside/provider*` | G1 to G4 |
| **O-3** | **The sender:** the order, the proof, its state. The copier's state says how far each file counts, with the hash | `core/src/backup/outside/sender*`, `core/src/backup/changes/copier-state.ts`, `deploy/compose.yaml` | T1 to T9, T11 to T13 |
| **O-4** | **The server's part:** the service, its orders, the login's file, the generation's number, the names of the key's files, what a prune removed | `deploy/ekklesia-install` | T10, K1 to K3, L1, L6 |
| **O-5** | **What goes, and when,** and its place in the inventory | `core/src/backup/outside/`, `deploy/ekklesia-install` | K4 to K10, L2 to L5, L7 to L13 |
| **O-6** | **The way back,** from the page and the terminal, the weekly check that uses it, and the proof of a whole run | `deploy/ekklesia-install`, the setup page | B1 to B7, W7, W8 |
| **O-7** | **The page:** setting up, the line on the card, ending it, the audit | `apps/api`, `surfaces/shell` | S1 to S4. Pictures on a phone and a computer, for the maintainer, before it is built |
| **O-8** | **The whole of it,** with a real drive, a slow line and a week's run. Turns the line on | `scripts/test-outside-copy*.sh` | All |

O-2 and O-3 can be built at the same time. O-4 to O-6 share a file and follow one another. O-3, O-5 and O-6 are reviewed by somebody who built none of it, with two
questions: *how can this say "outside" and be wrong,* and *how can this remove something that is needed?*

## 4. The tests

*Where:* **P** every pull request, **N** every night on virtual servers, **H** by hand with a real drive. A test marked **✗** also runs once against a version that does it wrong on purpose, and
has to fail there. Google itself is never part of P or N: a test that needs somebody else's service fails for reasons that aren't ours.

**The same machine**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| W1 | The share is on this server: by its address, by a second address, by a name, over IPv6 | *In this machine,* whatever anybody answered | P ✗ (comparing only names) |
| W2 | The share is in a container on this server | The page asks more plainly, and the answer counts | P |
| W3 | The share is on another device, and nobody has answered | *Not known,* with the question. Never "another device" | P |
| W4 | Somebody answered *Yes,* and then the storage is changed, or the installation is moved or restored | The question is there again | P |
| W5 | Every state, on the card, the Overview and in Doctor | The three agree. "Backed up" alone never stands beside a storage in this machine without a copy outside | P ✗ |
| W6 | A public address, with each of the three answers | Only *another device* counts, or a copy outside with a whole nightly run that was fetched and proven in time | P ✗ |
| W7 | The storage is in this machine. The database outside is healthy and was restored this week, but one file that the nightly run needs is missing, was never sent, or was only never fetched | The copy outside doesn't count, and the public address stays closed | P ✗ (the weekly check as the proof) |
| W8 | The address is open because of the copy outside, and something it needs is found missing or damaged | It closes at once, and opens again only after a whole new proof | P ✗ |

**The provider**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| G1 | An upload breaks off at each point, and is tried again, also after a restart | One file, whole | P ✗ (without a reserved name) |
| G2 | The provider answers with a wrong size or hash, or none | It doesn't count, and it is sent again | P ✗ |
| G3 | The login ended, the drive is full, too many requests, no internet for days | Waiting, with the right words. It goes on by itself where that is possible | P |
| G4 | Two files with one name, equal and different | Equal: either counts. Different: neither | P |

**Sending**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| T1 | People save without a pause. The sender is cut off at 1,000 random moments, and what is outside is restored each time | It comes back at least up to the time that was said | N ✗ (a time read after the amount) |
| T2 | The storage loses its power while the sender reads, and the copier goes on in a new file | Only confirmed bytes are outside, and the chain can be restored | N ✗ (sending as much as the file has) |
| T3 | A byte is damaged on the storage before it is sent | It isn't sent as good, and the page says it | P ✗ (without comparing hashes) |
| T4 | The sender loses its state | It finds what is outside again from the book, says there that it begins again, and sends nothing twice | P |
| T5 | A new starting point is half outside | The older section counts, with the same time | P |
| T6 | A nightly run is half outside | It isn't called outside | P ✗ (the snapshot first) |
| T7 | The storage hangs, or is away | The sender can be stopped within seconds, an update isn't held up, the time stands still | P |
| T8 | A line of 2 Mbit/s, with a livestream on it | The stream doesn't break off, and the changes still go within the hour | H |
| T9 | A look at what the service has | Nothing readable, no key, no database, only read access to the storage | P |
| T10 | The files that hold the stream's key aren't outside | Nothing is called outside | P ✗ |
| T11 | **Something that was already called outside is gone or damaged there, and the backup storage no longer has it:** a slice in the middle, a starting point, the key's files. Found by the list, by a fetch, by a restore | The time goes back in that moment, to the newest point that is whole without it, which the test then restores. "Backed up" (§3), the seventh state and the public address go back with it. A new starting point is taken, and the missing hours stay named | P ✗ (keeping the older time) |
| T12 | The same, and the storage still has it | The time goes back all the same, and returns after it was sent again and fetched | P ✗ |
| T13 | Google, the internet or the storage is only away | The time stays, with since when nobody could look | P |

**What goes**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| K1 | Everything is deleted on the backup storage | Nothing goes outside, and the card says how much is missing at home | P ✗ (a copy that mirrors) |
| K2 | An operator prunes, and it is cut off in the middle | Nothing goes before the prune ended and all that is left is outside | P |
| K3 | The login is looked for in backups, logs and the kit | It is nowhere | P |
| K4 | A week goes by (with the clock set) | Exactly what is too old goes. What stays can be restored, each section | N |
| K5 | A new section is outside but damaged there | The older one stays | P ✗ |
| K6 | **Every row of the ADR's §8,** each held before and after each of its four steps, while another server with the same number, login and memory writes the next entry, objects, or places a hold | Under each deciding number stands one file, an objection or *given up*. Only what was given up goes, by its exact numbers. What the other relies on, and every hold, is still there | P ✗ (a look at the newest entry; a look for marks before giving up; without the day) |
| K10 | A server that isn't in charge wants to remove | It removes nothing | P ✗ |
| K7 | Somebody needs a section: a restore, a check, a hold | It stays | P |
| K8 | Other files lie in the drive | They are never touched | P |
| K9 | Something is erased | *Pending* until the copy outside has ended as declared, also if the trash's time isn't known | P ✗ |

**Generations**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| L1 | Two restores from the same copy onto two new storages, at the same time, with the same claim number. Both go on and send | Two folders. Neither changes or removes anything of the other or of the old one, and each can be restored | P ✗ (folders by claim number) |
| L2 | The old sender is held before each of its calls. Meanwhile somebody restores. It goes on at once, and weeks later | It adds only to its own folder. What the restore read, and the new folder, are as they were | P ✗ |
| L3 | The same with a removal that was announced before the restore, and with one that was given up before it | The announced one can't go on: the restore objected to it. The one that was given up reaches only its own files, which the restore had counted as gone | P ✗ |
| L4 | A server and its storage are copied as whole machines, at each step and with their memory, and both run. **One is held between being allowed to do something and doing it,** while the other writes entries, objects, or places a hold | One goes on, the other stops within an hour, and both say so. Nothing more is given up until a person has chosen. What either had called outside can still be restored, and every hold stands | P ✗ (as K6) |
| L10 | **The copy is made after the day,** right before *given up,* and right after it. And in the middle of writing an entry, so that both try the same one again | The same files are given up, once. Both find the same entry as their own, and only one can write the next | P |
| L11 | **A late mark:** it comes after *given up* and before the call for the trash | The call reaches those files and no others. Nothing else is given up. The page names the time up to which something can still go | P ✗ (a page that says everything has stopped) |
| L12 | **A call for the trash is held, and somebody restores** from this folder. It goes on in the middle of the fetching, after it, and weeks later | The restore had counted those files as gone, and ends whole. The call reaches nothing that it read, and nothing in the new folder | P ✗ (a restore that only reads) |
| L13 | A hold ends on one of two copies | Nothing goes by itself. A person who asks for it reads that another copy would lose it too | P ✗ |
| L7 | The model of all orders (ADR, *What was tried*), with the real calls' names | None wrong, and each wrong version is found | P ✗ |
| L8 | A copied server was without internet for longer than a day | It stops at its first try, its time goes back to what is still whole, and it names what isn't there | P |
| L9 | The provider makes two files under one number | It is noticed, and nothing is removed by itself any more | P ✗ |
| L5 | Somebody asks to remove the earlier folder: before the new one is whole, before its proof, while the old login works, when its end can't be seen | Refused each time, with the reason | P ✗ (a person's word) |
| L6 | A nightly run is searched, and restored on another machine | No generation number and no login in it. The machine sends nothing until somebody sets it up | P |

**The way back**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| B1 | A new server, a new storage, only the drive and the kit | Everything up to the time that the card had shown, with modules and files | N, and H once with a real drive |
| B2 | Slices are missing in the middle, at the end, or were swapped | It ends before the first gap and says so. A nightly run is one tap away | P |
| B3 | The download is cut off | It goes on where it was | P |
| B4 | The old server still runs, with its storage, and still sends | L1 to L3, through the real page. It shows when the old one last wrote. After the restore has closed the old book, nothing that the old server does there counts any more, whether its login has ended or not | N |
| B5 | A key was destroyed before the fire | It stays destroyed, by 0167 §10's rules | P |
| B6 | The church has no place for the history outside (0162 §10, ADR 0177) | The page says what stays closed before the restore begins | P |
| B7 | The weekly check fetches a section that doesn't restore | The line says so and isn't up to date. That section is sent again | P ✗ |

**What people see**

| | What happens | What must be true | |
| --- | --- | --- | --- |
| S1 | Every state of the line, also after the time went back, on the card, the Overview and in Doctor | The three agree, and nobody can read the database's line as the files' | P |
| S2 | Somebody who isn't the platform's owner, or hasn't signed in again, sets it up or ends it. With keyholders, one person ends it while the backup storage is in the same machine | Refused | P |
| S3 | It is ended | Nothing is sent any more. The page says what still lies there, and the inventory counts it | P |
| S4 | Real people's information is in the installation, and there is no place beside this copy | Setting up says what stays closed after a fire | P |

## 5. What is measured, and written down

Before the release, in the pull request of O-8: how old the line is on a normal day (half of all minutes, and the worst); slices and megabytes in a week; how long the first copy of 100 GB takes; how long a
church of 5 GB database and 100 GB files takes to come back on 100 Mbit/s; and how much memory and processor time the sender takes.

## 6. What the maintainer does

1. Approve the pull request with the ADR. Its three choices were made on 2026-12-31.
2. Look at the pictures of W-1 before it is built.
3. For O-1: an hour with a Google Workspace, step by step with somebody who guides it.
4. Look at the pictures of O-7 before it is built.
5. Before a church relies on it: bring an installation back once from the real drive (B1).
