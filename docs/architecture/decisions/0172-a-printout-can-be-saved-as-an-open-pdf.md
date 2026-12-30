# 0172: A printout can be saved as a PDF that opens without a passphrase

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built.
- Date: 2026-12-30
- Records the maintainer's decision of 2026-12-30, 07:00 UTC, with the design of the Roster module: a PDF with names may open without a passphrase,
  for ordinary information only.
- §1 and §2 amended by [0174](0174-a-published-roster-can-have-a-public-page.md) (2026-12-30), once it is built: a printout for a website, and the one
  for the team says that it isn't.
- **Amends** [0081](0081-encryption-keys-deletion-and-retention.md) §10 and §12, once it is built: every export with protected information gets a
  passphrase, is stored, and can be downloaded once. A printout is the one exception. The rest of §10 holds for it too: one's own signed-in session,
  the permission checked again at that moment, no link to it, and `no-store`. **It amends** [0156](0156-modules-say-what-they-know-about-people.md) §2
  as well: a task with the effect `export` can say that it makes a printout.
- **Leaves unchanged:** every other export of 0081 §10, such as lists, the audit, and a person's own copy (0157). They keep the passphrase.
- Comes with task 55 of the [Stage 2 plan](../../development/stage-2-implementation-plan.md) (0.2.22).

## Context

A church hangs its roster on a wall and sends it around. The Dashboard can print it from the beginning. The dialog that prints can also save as a PDF,
in every browser. So a passphrase on Ekklesia's own PDF of the same page would protect nothing. It would be written into the email that the file is
attached to, or people would take the browser's way, and then the record says only "prepared to print".

For a file with everybody's address or giving that is different. Nobody hangs that on a wall, and it is made to be read by a program.

## Decision

### 1. What a printout is

**A page that is made to be read by people on paper,** such as the month's roster, one ministry, or one volunteer's dates. The same page can be
printed or saved as a PDF.

- **Only `personal` and lower.** Core refuses the task if one of its kinds is `sensitive` or `safeguarding`, already when the module is installed. The
  review before installing says "Can make a PDF with names that anybody can open".
- **Not a list of data.** A spreadsheet, a data file, or everything about somebody stays an export with a passphrase. Core can't measure whether a
  page is made for reading. So it is a PDF and nothing else, and reviewing a module looks at what is on it.
- **Young people who serve** can be on a roster's printout, as [0169](0169-young-people-serve-by-name.md) says, and on no other.

### 2. Who can make one, and what is on it

- **A permission of its own,** apart from reading and from sending. In Roster it is the one for printing, for paper and PDF alike.
- **Whoever may not be named on paper isn't on it.** The task names that setting, and Core leaves them out (0169 §3, §6). There it reads "Covered". A
  printout about one person who may not be named isn't made.
- **It holds what the module's page holds for this reader,** and never a draft.
- **The dialog says it** before the file is made: "38 people are on it. Anyone who has the file can read it."

### 3. How it is made

- **The module describes the pages, and Core makes the file,** the page to print and the PDF from the same description. No module writes a file with
  people's information (0081 §10).
- **The entry comes first, with everybody on it** (0155 §7): "Saved as a PDF with your name". It is on disk before the first byte leaves. If it can't
  be saved, or openings have stopped (0155 §11), there is no file.
- **Nothing is kept.** Core makes the file in memory and sends it in the same answer, `no-store`, as an attachment. There is no stored bundle, no link
  to it, and nothing to delete, so "downloadable once" has nothing to hold on to. If the connection breaks, it is made again, with a new entry.
- **The file says nothing on the side:** its name and its properties hold the month and the church's name, but no person, not who made it, and not
  that it comes from Ekklesia. It loads nothing and holds no script. On the page stands when the roster was published.
- **Ekklesia attaches it to no email.** That would be another way out, with rules of its own.

### 4. What it can't promise

**Once saved, it is a file like any other.** It can be copied and passed on, it doesn't change when the roster does, and nobody can call it back.
Whoever agrees for a young person is told so before (0169 §5). The record says that it was made and by whom, and nothing about where it went.

## What has to be shown

- A task for a printout with a `sensitive` kind is refused when the module is installed, and one with `children: true` as well.
- The PDF and the printed page of the same roster have the same names in the same places, for every combination of 0169 §3's settings, compared with a
  plain list.
- The entry can't be written: no byte leaves. It is written: everybody on the pages is in it, and nobody else.
- Nothing is left afterwards in the temporary directory, the object storage, the database or the logs, also when the process ends in the middle.
- Two at the same time, one with the permission just taken away: that one gets nothing.
- Names in other scripts and with accents, a very long name, and a full month: nothing is cut off, and no box stands for a letter.
- Every other export still needs its passphrase, and is still downloaded once.

## Consequences

- Staff get one tap for what they would do anyway, and the record knows about it more exactly.
- There are now two kinds of exports. Which one a module may use is in its manifest, and Core holds it to the class.
- Core needs a way to make a PDF without starting a browser on the server. Which one is decided in task 55, after a trial with names in many scripts.

## Alternatives

- **Keep the passphrase for every file.** Rejected by the maintainer: §Context.
- **No PDF, only the browser's.** It works until this is built. Rejected as the lasting answer: how it comes out differs from browser to browser, and
  on many phones it is hard to find.
- **Let whoever exports choose for any file whether it has a passphrase.** Rejected: under time pressure that is always no, also for the list with
  everybody's address.
- **A PDF with a passphrase that the church sets once.** Rejected: everybody would know it.
