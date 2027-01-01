# Roster: the order of the work

- Status: goes with ADRs [0169](../architecture/decisions/0169-young-people-serve-by-name.md) to
  [0172](../architecture/decisions/0172-a-printout-can-be-saved-as-an-open-pdf.md) and
  [0174](../architecture/decisions/0174-a-published-roster-can-have-a-public-page.md). Nothing here is built, and nothing is built before they are
  accepted.
- **The ADRs hold the rules, and this holds the order:** what is built when, what it waits for, what has to be shown, and what a church needs before
  real use. Where the two disagree, the ADR counts.
- **It moves no release.** Which task stands in which release is in the [Stage 2 plan](stage-2-implementation-plan.md#the-releases-up-to-030), and the
  gates are in the [privacy plan](../architecture/privacy/implementation-plan.md#when-real-information-may-go-in).
- Roster and People are modules in repositories of their own, [`ZayinSoftware/Roster`](https://github.com/ZayinSoftware/Roster) and
  [`ZayinSoftware/People`](https://github.com/ZayinSoftware/People). Both exist since 2026-12-30 and hold no feature. Each is added to the first-party
  modules in one small pull request here (ADR 0141 §1).

## 1. What the maintainer approved

All on 2026-12-30 where no other day stands, times in UTC. This is the design. The decisions are accepted with the maintainer's approval of their pull
requests.

| Approved | When | Written in |
| --- | --- | --- |
| Young people serve by name, once a guardian has agreed. No roster, email or page says who is young | 07:00 | 0169 |
| Which safeguarding conditions hold for that case, and which one 0169 stands in for | 07:00 | 0169 §11, gate D |
| Real use from 0.2.23 on, after the independent security test | 07:00 | 0169 §11 |
| Entries that name people on a roster stay ten years, for everybody | 07:00 | 0169 §10 |
| Only whoever may change teams searches the whole church | 07:00 | 0169 §7 and §8 |
| One look for every email of the church, set in Branding. A test goes only to whoever asks for it | 07:00 | 0170 |
| The church's name and logos for modules (#377) | 07:00 | Release 0.2.19 |
| Links in emails without an Account, for every module, at a public name that shows only these pages, with 0.2.20 | 07:00 | 0171 |
| A six-digit code before other people's names and a young person's dates | 07:00 | 0171 §5 |
| A PDF without a passphrase, for ordinary information | 07:00 | 0172 |
| A public page for a published roster, one date or the whole month | 13:15, 14:06 | 0174 |
| Everybody chooses for themselves through a link that works for a week. A guardian answers for a child in the same way | 13:27, 14:06 | 0169 §3 and §5, 0171 §7 |
| **A guardian's answers are one narrow exception:** Core has the link, People the agreement, Roster the minimum. The mailbox first, nothing shown again, every step on record, for no other use and no other module | 14:06 | 0171 §7a |
| **A volunteer's choice stays inside what the church allows** | 14:06 | 0171 §7 |
| **The public page stays optional** for other churches when the app is there. Roster doesn't wait for the app | 14:06 | 0174 §10 |
| **The page may stay on the website while openings have stopped,** if its own entry is safe away from the server: the one exception to 0155 §11 | 14:41 | 0174 §5 |
| **The email with a guardian's questions names the young person's first name and the team,** before the code, as in the approved picture | 14:41 | 0169 §5 |
| **Teams, and who is on them, belong to People,** so that other modules can use them. Roster keeps positions, turns and months, and its pages stay as approved | 2026-12-31, 20:14 | 0169 §8 |

## 2. What is tried first

These need no release, and can begin as soon as the decisions are accepted. If one fails, its step waits, and the maintainer hears it before anything
is built around it.

| | What | Decides about |
| --- | --- | --- |
| **T1** | An email with a link, sent to Microsoft's and Google's mail with their scanners on: does the part after the `#` arrive, and what do they open and tap? | Steps 12 to 15 |
| **T2** | SendGrid's switch for one email against the setting of the account, which rewrites links | Steps 7 and 12 |
| **T3** | The browsers inside mail apps: does the page work, and does the phone remember the code? | Step 12 |
| **T4** | The drawn emails in the real Gmail, Outlook and Apple Mail, light and dark | Step 8 |
| **T5** | An empty test page in a box on the pilot church's real website and in its app. **Needs the maintainer** | Step 17 |
| **T6** | The same page's sandbox in older phones and in the browsers of apps | Step 17 |
| **T7** | A PDF made without a browser on the server, with names in many scripts | Step 18 |
| **T8** | Several public names on one way in, on each of 0161's three ways: the Dashboard's, the keyholders' (0162) and the one for links. Does the gate tell them apart, and does closing one leave the others' connections alone, but for the keyholders', which closes with the Dashboard's? | Step 12 |

## 3. The steps

Each is one or more small pull requests, released where its line says, and complete with its tests of §5. A module's step is released with or after
the Core release it names. Everything is built and shown with made-up people.

| | Where | What | Needs | Core release |
| --- | --- | --- | --- | --- |
| **1** | Core | Calls for protected information, the entry for every opening, and the manifest with kinds and tasks, its version 12 (53a to 53d) | 50, 51, 52 | 0.2.17 |
| **2** | Calendar | Published events, dates and times for other modules, and what is canceled or moved. Nothing says that a draft exists | — | 0.2.17 |
| **3** | People | People and households, **the settings that everybody has** (0169 §3), and the answers for a module that plans (0169 §4), both but for teams | 1 | 0.2.17 |
| **4** | Core, People | **Manifest version 13:** `"children": "serving"`, a setting for each way out, and what Core refuses (0169 §6). **Search in the whole church,** without whoever isn't to be found (53e, 0169 §7) | 1, 3 | 0.2.18 |
| **5** | People | **Teams:** who is on them, on which somebody may serve, the permissions for one or all, and what other modules may ask (0169 §8) | 3, 4 | 0.2.18 |
| **6** | People | *Young volunteers:* what the office records, and a guardian's agreement **in person** (0169 §5, §12) | 5 | 0.2.19 |
| **7** | Core, People | Messages from modules, handles, one email for a shared address, the church's contact (0148, 0150, 0169 §9) | 3 | 0.2.19 |
| **8** | Core | How the church's emails look, set in Branding (0170), and the church's name and logos for modules (#377) | 7 | 0.2.19 |
| **9** | Roster | Positions of the teams, the month as a draft, regular turns, warnings, publishing, one volunteer's month, days away | 2, 5 | 0.2.19 |
| **10** | Roster | The email, as blocks, with **the most that it may hold** (0171 §7) | 7, 8, 9 | 0.2.19 |
| **11** | Roster | The printed page | 8, 9 | 0.2.19 |
| **12** | Core | **Links:** the public name, the secret, the code, the page, the limits, how links end, and Settings (0171 §2 to §6, §8 to §12). Public events may bring the public name earlier (0.2.17) | 7, 8, 0161 built, T1 to T3, T8 | 0.2.20 |
| **13** | Core, Roster | **Answers:** the ticket, the answer with its entry, and "I can't make it", for one task, a date or several, with the spots marked and those told who plan (0171 §7) | 10, 12 | 0.2.20 |
| **14** | People | **One's own choices** through a link, inside what the church allows (0171 §7) | 3, 13 | 0.2.20 |
| **15** | Core, People | **A guardian's answers** through a link: the one exception, with its own switch (0171 §7a, 0169 §5) | 6, 14 | 0.2.21 |
| **16** | Core, People, Roster | **What both ways to a public roster need:** the setting *on the website*, telling people a week before, the guardian's question about it, the permission, and the words for positions (0174 §2 to §4) | 14, 15 | 0.2.21 |
| **17** | Core, Roster | **The public page** and the box, taking a name off, and what happens after a restore (0174) | 12, 16, T5, T6 | 0.2.21 |
| **18** | Core, Roster | The open PDF (0172), and **the one for a website** (0174 §9), with task 55 | 11, 16, 55, T7 | 0.2.22 |
| **19** | Core, People, Roster | Requests, export and erasure, also for what a guardian agreed to and for the way to a public roster (0157, 48, 48a) | 6, 9, 16, and **17 or 18,** whichever is there | 0.2.22 |
| **20** | Core | Every use of a `sensitive` permission recorded and shown (41, 42) | 6 | 0.2.23 |

Each line waits for the ones above it:

```text
0.2.17   1 ─► 3        2
0.2.18        └─► 4 ─► 5
0.2.19   6        7 ─► 8        9 ─► 10, 11
0.2.20   12 ─► 13 ─► 14
0.2.21   15 ─► 16 ─► 17
0.2.22   18       19       then the independent test
0.2.23   20       what the test found is closed, then real use, where §6 holds
```

- **In-person agreement comes first, the link later.** So Roster never waits for the guardian's link, and a church that switches it off loses nothing
  it needs.
- **What these decisions add to the manifest comes with the step that builds it,** never ahead of what Core does with it. Version 12 (0.2.17) has only
  the mark for ten years and redaction (0162 §3, 0169 §10). Version 13 comes with step 4. A use for a link (12, 0171), a public page (16, 0174) and an
  open PDF (18, 0172) come with their own steps, as the next version where 13 is out already. Until step 4 Core goes on refusing every record about
  children. The People of 0.2.17 then runs on unchanged (0175), and its next version, which uses 13, says that it needs 0.2.18.
- **If a later release is too full,** this gives way, in this order: 14 to 16 from 0.2.20 or 0.2.21 to the next one, then 12 and 13 to 0.2.21, then
  Roster itself (9 to 11, with 7 and 8) to 0.2.20. All of it is there by 0.2.22, so that the independent test has it. If the page (17) can't be, the
  PDF for the website (18) is enough for real use (0169 §11).
- **Nothing waits for the page.** No other step and no condition of §6 needs step 17 where the PDF for a website is there. A page that comes later
  brings its own share with it before anybody real is on it: its part of requests and erasure (19), its tests of §5, and the look of the independent
  test (S9). The same holds for the PDF, if the page is there first.
- **What somebody takes back stays taken back after a restore.** Each step that brings such a thing puts it on the list of 0167 §11, in the same
  release, or with 0.2.20, which brings that list: agreements that ended and settings made narrower (3, 6, 14, 15), whoever was taken off a team, or
  was on one that is no longer used or was deleted (5), the church's limit for an email (10), and a no to the website (16, 17). How much a restore can
  show, and who is asked again, comes with 0177, before real people's information. Until then the strictest row of 0169 §12 holds.
- **Changes to shared contracts have one owner each:** the manifest and the protection calls (1 and 4, and whichever step adds a field), messages (7),
  the email blocks (8), and links with the public name (12). The others wait for the release, and copy nothing.
- **Not part of this:** the native app, an Account for a volunteer (31 to 33 bring that with 0.2.23 by themselves), lists that take turns by
  themselves, reminders, a view for screens, other messages to or about children.

## 4. Before anything is built

1. ADRs 0169 to 0172 (pull request #452) and 0174 (#454) are accepted by the maintainer. What a restore means here (0169 §12, 0171 §4 and 0174 §6)
   rests on 0157 and 0177, which are accepted. 0148 and 0150 are on `main` as proposed, and steps 7, 10 and 12 begin only when they are accepted.
2. The repositories for People and Roster exist, made from the module template, with the same rules as the others. **Done.**
3. The tracking issue for this plan exists, with the steps of §3 as its list (Stage 2 plan, §9). Each step is then a pull request of its own, or a
   few.

## 5. What has to be shown

The full lists stand in the ADRs. These are the ones that decide whether a step is finished. **Core** and **module** mean the tests in that
repository's CI. **Real** means a real Ekklesia with the published packages, a real database and a real browser. **By hand** needs a person, and its
result is written into the pull request or the release's evidence. What a test says about step 17 is about the public page, and is shown when that
page comes.

### It works

| | Shown | Step | Where |
| --- | --- | --- | --- |
| **F1** | A month is filled, published, changed on a phone, emailed and printed, by somebody who may do it for one team only | 9 to 11 | Real |
| **F2** | A stand-in never changes a regular turn, checked against a plain list with random changes. A service moved or canceled in Calendar keeps or frees its people | 9 | Module |
| **F3** | The email holds what was approved, for somebody in three groups, two at one address, somebody who can't be reached, and after a pause | 10 | Core, module |
| **F4** | A volunteer without an Account opens the link, says no to one task, takes it back, and only those who plan it are told | 13 | Real |
| **F5** | A volunteer changes where their name appears and how much they get. The next email, the page, the printout and the website follow | 14, 16 | Real |
| **F6** | A guardian answers through the link, and in person. Theo is planned, his dates go to her, and his name is where she allowed it and nowhere else | 6, 15 | Real |
| **F7** | The public page in a box: one date, the whole month, "Find your name", by keyboard, by screen reader, without its script | 17 | Real, by hand |
| **F8** | The printed page and both PDFs name the same people as a plain list, for each setting | 11, 18 | Core, module |

### Nobody gets in

| | Shown | Step | Where |
| --- | --- | --- | --- |
| **S1** | A scanner that runs scripts and taps the first button changes nothing, and gets nobody else's name | 12, 13 | Real |
| **S2** | The secret and the code are in no log and no table. A copied database doesn't give the code. Tries count over all browsers, also a hundred at once | 12 | Core |
| **S3** | The public name answers nothing but its own pages, by the proxy alone and by the API alone, also with a Dashboard cookie | 12, 17 | Real |
| **S4** | **The exception belongs to one use:** another module, an unsigned package with the id `people`, and a second use of People's are refused, when installed and when they call | 15 | Core |
| **S5** | **The mailbox first:** without the code, with one that is 31 minutes old, and with another link's, the page names nobody, asks nothing and saves nothing | 15 | Core, real |
| **S6** | An answer and the end of its link at the same moment: one of them wins, at every step, and never half of it | 13, 15 | Core |
| **S7** | After a restore, a move and an earlier moment, no link from before works, and the public page is closed | 12, 17 | Core |
| **S8** | A script in the public page reads no cookie, opens no neighbour and sends nothing. No other page can be framed | 17 | Real |
| **S9** | The independent security test has looked at links, a guardian's answers and the way to a public roster that is there (17 or 18), **by name.** What it found is closed. The second look, at the fixes, takes in step 20 too | After 18, and 20 | By hand |

### Nobody learns what they shouldn't

| | Shown | Step | Where |
| --- | --- | --- | --- |
| **P1** | Two people with the same settings, one of them young: Roster's calls and tables, every entry of an opening, error, email, page and printout are the same but for the name | 3, 5, 6, 10, 13 | Core, module, real |
| **P2** | **What a guardian answered comes back nowhere:** not on the page, in an email, an error or a log. After a yes to the safety question (0169 §5), no link makes the name appear, whatever was answered about serving | 15 | Core, module |
| **P3** | **Nothing without its entry:** agreeing, not agreeing, changing, taking back, ending, a choice, a no to the website, and also the email with a guardian's questions and the page that asks them. The entry is refused at each step, and nothing is saved, sent or asked | 13 to 17 | Core |
| **P4** | **A choice gives nothing more:** every combination of what the church allows, what the sender may send, what was chosen, and each name's setting, against a plain list. Somebody the sender adds by name gets no more than the setting's second line, and a group is never a name. A request for more that the page never makes is refused | 10, 14 | Core, module |
| **P5** | What staff limited, no link widens. An update, an import, a merge and a restore widen nothing either | 3, 14 | Module |
| **P6** | An agreement is taken back: the name is gone from every roster, page and new email at the next tap, past months included, also while no storage outside answers (0177 §3). The same when the guardian leaves People, and after a restore, for each row of 0169 §12's table. A deletion that is called off brings neither the agreement nor a name on the website back. If a PDF for a website names him, whoever may put it there is asked to replace it | 6, 15, 17 or 18 | Real |
| **P7** | Without a yes, everything the office recorded is gone after 30 days, and after 90 at the latest | 6 | Module |
| **P8** | On the website nobody is named who wasn't told seven days before, who said no, or who has a limit without a yes of their own, neither on the page nor in the PDF | 16, 17 or 18 | Core, module |
| **P9** | A copy of the database tells nobody who is young, who is whose guardian, who has a limit, or who shares an address. Nor does the audit tell it to an administrator without the permission for protected entries, also not by who acted | 6, 7, 12, 15 | Core, module |
| **P10** | What a guardian agreed to can be asked for, corrected and erased | 19 | Real |
| **P11** | Whoever leads one team can't read or change another, also not through Roster's page. A module that doesn't plan people is never told who is on a team | 5, 9 | Module, real |
| **P12** | **A change in People counts before Roster has cleaned up.** With Roster's jobs stopped, somebody is taken off a team, a team is no longer used, one is deleted, and a guardian takes an agreement back. At once nobody can plan them, no prepared email with such a date leaves, the page behind a link shows an open spot, and the public page is gone. Its new copy, made from a Roster that still has the old turns, has them on no date to come. A young person whose agreement ended, and a deleted team, are on no past date either. A team with a new name stays off until somebody has looked at it. Whoever put a PDF for a website there is asked to replace it | 5, 9, 10, 13, 17 or 18 | Core, module, real |

## 6. Before a church uses it with real people

**A release opens nothing** (ADR 0160 §2). On that installation all of this holds, and "not known" counts as no:

| | What | Who says so |
| --- | --- | --- |
| **1** | Gates A and B: the privacy decisions are built, and the activation command accepts all its prerequisites, the drill, the copy of the history, and requests and erasure (step 19) included | The maintainer, the command |
| **2** | A rehearsal with made-up people (0.2.21). What came after it, steps 18 to 20 and whatever gave way, is rehearsed by itself on that installation. The independent security test (after 0.2.22), with its findings closed (0.2.23). Whatever changes after it in links, a guardian's answers, their sealed record or the way to a public roster is looked at again | The maintainer, from the evidence |
| **3** | Every use of a `sensitive` permission is recorded and shown (step 20). Everything that 0169 §6 refuses is refused | Its tests |
| **4** | Gate D: somebody independent is named and confirmed. Somebody who knows the law of the place has looked, also at whether a guardian's yes through a link is enough there. If not, that link is off, and the office asks in person | The church, *confirmed by you* |
| **5** | One way to a public roster is there: the page or the PDF for a website. The maintainer has seen that one on the church's real website and in its app, the page in its box (T5) or the PDF. Whether a church uses it is its own choice | The maintainer |
| **6** | Gate C: volunteers and staff were told, the privacy notice is published and names the website if it is used, and somebody handles requests | The church, *confirmed by you* |
| **7** | The church's mail leaves links alone, tried with a test email (0148 §4). The contact for answers is confirmed. The church has looked at how much of the roster an email may hold | The owner, in Settings |
| **8** | The office has recorded who each guardian is and confirmed the address, and each young person was asked. Each team's words for the website have been looked at | The office, on the pages that ask for it |

**The first month,** then: the choices email goes out at least a week before the first month is on the website. The old way of making the roster goes
on beside Roster for that month, so nobody is without one if something has to be closed.

**It can always be closed again,** each by itself: a guardian's link, all links, the public page, the public name. The dates still stand in
everybody's email and on paper.
