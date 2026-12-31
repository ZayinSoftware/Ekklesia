# Decisions

Where each question stands after the maintainer's review and answers of 28 December 2026, what changed
because of them, and what is left. The ADRs hold the rules. This page only says who decided what.

- [Where each question stands](#where-each-question-stands)
- [The answers](#the-answers)
- [Still for the maintainer](#still-for-the-maintainer)
- [What came with the maintainer's approval](#what-came-with-the-maintainers-approval)
- [What changed after the independent review](#what-changed-after-the-independent-review)
- [What changed in the second version](#what-changed-in-the-second-version)

## Where each question stands

**Resolved:** decided by the maintainer, and written down. **In principle:** the direction is decided, its details come with the named design. **Later:** settled in the named design. **Open:** needs the maintainer.

| | Question | Stands | What was decided | What is left |
| --- | --- | --- | --- | --- |
| D1 | What is recorded? | **Resolved** | What is disclosed, not how it is stored. Lists, searches and pickers too, naming everyone in them. No watching of mouse or screen. 0155 §1 | The exact calls: with task 53 |
| D2 | Who does a person see? | **Resolved** | Name and role of that time. No church-wide switch to roles. A name can be left out for one person's safety. 0155 §5, §8, §9 | Nothing here |
| D3 | People who have left | **Resolved** | Still known until the entry ends, stored apart and encrypted. 0155 §5 | Nothing here |
| D4 | How long? | **Resolved.** What ends then changed with D16 | 3 years, `sensitive` 10. No clearing, no choosing, nothing reaches back. Legal holds come first. 0155 §10. *30 December:* 10 for contact details too, although they are ordinary information. A lower class never shortens a period (0162 §3) | Safeguarding: no end until its design |
| D5 | The copy off the server | **Resolved** | Yes, encrypted, where the server can't delete it, and tried **before** real information goes in. After 72 hours in which no place has everything, openings stop. Several places, by what each verifiably has. 0155 §11 | Later: [what may be opened for somebody's safety then](#still-for-the-maintainer) |
| D6 | Restricting what is shown | **In principle** | An entry is never deleted or hidden by a label. Two people without a part in it, a ground, an end. 0155 §9 | Later: screens and first confirmation, with #202 |
| D7 | Check-In without a connection | **In principle** | Yes, with the handing over and each opening recorded. 0155 §7 | Nothing opens on a tablet that can't record it, in an emergency either (21:40 UTC). Later: Check-In's design |
| D8 | A removed module's information | **Resolved** | Keep, unless two keyholders agree to delete it. Kept means still answered for, without the module's code. 0157 §7 | Nothing here |
| D14 | Requests, erasing, and what may stay | **Resolved** | Decided on 30 December 2026 with changes, which are in [0157's list](../decisions/0157-a-person-asks-once-and-every-module-answers.md#decided) | Nothing here |
| D15 | After losing a server | **Resolved** (30 December 2026, 22:42 and 23:51 UTC, 31 December, 03:04 UTC) | Whatever anybody read as done holds. What a storage can't show is said, and nothing is done for good on it. After a fire nothing about a person opens before they have answered, with a recovery page of its own. No old printed list lets anybody collect a child. Everything about people closes when a withdrawal can't be kept outside. Virtual servers count as real ones. After a dead disk, with every storage there, everything that was confirmed opens by itself, and Ekklesia says that a request that was never confirmed can be missing ([0177](../decisions/0177-a-withdrawal-outlives-the-server.md#for-the-maintainer)) | Trials with real machines and storages before anybody's real information |
| D16 | Does the history ever end? | **Resolved** (30 December 2026, 21:37, 22:42 and 23:51 UTC) | What happened stays for good, and the names end: by themselves under a fixed rule, never for one entry, not under a legal hold, with the event still verifiable, and with proof that they ended by the rule. [0157 §12](../decisions/0157-a-person-asks-once-and-every-module-answers.md#12-the-history-entries-stay-names-end) | Nothing here |
| D9 | Telemetry | **Resolved** | None, not even optional. Connections that are needed are listed and explained. 0154 §9 | The register and its tests: plan 0.4 |
| D10 | Hosting | **Resolved** for now | None with protected information before 0158. A sealed machine is one part, not the answer. Cloudflare's tunnel stays for a church's own server, explained. 0154 §10, design §11 | Later: 0158, after two trials |
| D11 | A lawyer | **Resolved** | **Changed on 30 December 2026** ([0166](../decisions/0166-ekklesia-names-no-law-as-its-measure.md)): only before Ekklesia hosts. Each church looks at its own law, and has somebody who knows it look before anything about children or safeguarding | Nothing here |
| D12 | Does task 53 wait? | **Resolved** | It did, until 0155 was accepted. Tasks 50 and 51, manifest 11 and 0153 never did. Plan, step 1 | Nothing here |
| D13 | The two known gaps | **Resolved** | Both in 0.2.15, as two pull requests of their own. Plan 0.2, 0.3 | Nothing here |

## The answers

### 1. When the history can't be copied: stop after 72 hours

- **Decided twice.** The maintainer named 72 hours at 02:42 UTC, asked at 21:34 for a justification, and approved them at 21:43 with it:
  for `personal` and `sensitive` information, as the shortest limit that always contains a working day
  ([0155 §11](../decisions/0155-every-opening-is-recorded-and-people-can-see-it.md#how-long-the-limit-is)). Safeguarding follows its own
  design.
- **It is a bound, not a guarantee.** It limits how long protected information is ordinarily opened while the history is on the server
  only. Recording goes on after it, so more than three days of other entries can be lost if the server is. It protects neither from the
  server's destruction nor from somebody hostile who controls it.
- **Several places,** one in the building and one outside as the recommendation, no cloud required. One takes over by what it verifiably
  has, not because it can be reached.
- **15 minutes, 24 hours, 48 hours:** warnings, each stronger. **72 hours:** no new disclosure of protected information. When
  everything that waited is copied and **checked**, it goes on by itself.
- **The storage may stand in the building.** Off the server doesn't mean off the premises. An internet outage changes nothing
  then.
- The time runs from the oldest entry without a checked copy. No restart, setting or person changes it.
- **After a restart, somebody else has to confirm the time:** the storage, or a time service. If entries are waiting and
  both are out of reach, nobody knows whether the limit has passed, and it stops at once.
- **Changed because of these rules:** a copy on a stick saves the entries, and no longer ends the stop. A stick can be wiped,
  and would then lengthen the time.
- **To know:** an ordinary shared folder on a network storage, as it is used for backups today, isn't enough, because the server can
  delete in it. The storage needs a write-once folder, or an append-only service of its own. Which one a church's storage can
  do has to be looked at there.
- 0155 §11.

### 2. How long: 3 years, sensitive 10

- **Counted from the end of the month** in which something was recorded, so that a month ends as a whole. An entry stays up to
  a month longer, never less.
- Safeguarding has no end until its own design. A legal hold comes before every period.
- **What stays for good names nobody.** *(Changed on 30 December 2026:)* what happened stays, with its month, whether it was `personal` or
  `sensitive`, how it ended, and whether it was about one person, up to ten, or more. Who did it, whom it was about, the exact time and the task go when
  the period ends. [0157 §12](../decisions/0157-a-person-asks-once-and-every-module-answers.md#12-the-history-entries-stay-names-end).
- 0155 §10.

### 3. Administrators giving themselves access: not alone

- **Who agrees needn't be an administrator.** The keyholders decided on in November (Governance & Recovery) fit: a pastor or
  an elder can agree, sees no settings, and gets no access by agreeing.
- Ordinary personal information, where nobody else exists and no keyholder was ever named: 72 announced hours, one narrow permission,
  90 days at most. Time never stands in for somebody who could be asked.
- **Sensitive and safeguarding information: never alone, however small the church.** *This changes an accepted decision.* 0078
  lets a church's only administrator open sensitive information, by emergency access or after 72 hours, and safeguarding
  with a command on the server and 72 hours. A church in which nobody else is named can't open such information at all.
- Before there are records, at once. Ways around it, such as roles, second Accounts or removing the other person, are closed one
  by one.
- 0154 §5.

### 4. A link that says something sensitive by itself: never readable

- "Is in the recovery group" says it all without any text, and [0081](../decisions/0081-encryption-keys-deletion-and-retention.md) leaves
  every link readable in the database. Such links are now sealed, without exceptions. It costs a pastoral or groups module some work.
- **Its limit:** somebody with the whole database can still work out for some people, by comparing times and names, that something sensitive is
  kept about them, and what kind of thing, such as that they are in that group. What a note says stays encrypted.
- Whatever stands beside such a link says that it exists. So a phone number there counts as sensitive too, and Core doesn't search there.
- Approved with [ADR 0156](../decisions/0156-modules-say-what-they-know-about-people.md), §3.

## Still for the maintainer

Nothing now. These come with their own designs:

| Question | Recommended | With |
| --- | --- | --- |
| What may be opened for somebody's safety after the limit without a copy? | Few named tasks, one person at a time, only by who may anyway, recorded, and looked at afterwards by somebody independent | Check-In, #202 |
| Must a church name two people to oversee before it uses safeguarding modules, one of them from outside if need be? | Yes | #202 |
| Do names in People have to be readable for searching? | No. Core searches encrypted names itself, and keeps them open in its memory meanwhile. That is an exception to 0081 §12, and accepting 0155 accepts it. Asked again only if it turns out too slow | People |
| How is the first independent person named, and what if all are lost? | **Answered on 30 December** by [ADR 0162](../decisions/0162-governance-protects-the-church.md) §5, §6 and §6a: together, each confirming the others, and nobody gets around it when they are lost | Task 21a, done |

## What came with the maintainer's approval

On 28 December the maintainer asked for the limit's reasons (21:34 UTC), approved the direction of 0154 and 0155 (21:40), and then
72 hours with several places (21:43). What was asked for in the three messages:

| Asked for | Now |
| --- | --- |
| Emergency access never gets around recording on the spot | It never did in Ekklesia itself. The one exception that was proposed, a tablet's emergency card without a journal, is gone. 0155 §2, §7 |
| The exceptions for setup can't be had again by installing anew or restoring | Core keeps the mark itself, a restored installation is never new, whatever the copy shows, and an import isn't setup. Ekklesia doesn't go back to a release that doesn't know the marks. 0154 §5. A restore doesn't bring back access that had ended either. 0155 §11 |
| Faster search doesn't weaken privacy | What no speed-up may do. 0155 §1 |
| A waiting period never replaces the second person | The 72 announced hours end for good with the first keyholder, and no answer is not a yes. 0154 §5 |
| Installing and updating are no way around | Who may do it follows from what installed code can reach. A decision of its own. 0154 §5 |
| Several places for the copy, taking over by what is verifiably there | The time runs from the first entry that no place has, together with everything before it. No place starts it again. 0155 §11 |
| The 72 hours called what they are | A bound on ordinary work without a copy. No guarantee against destruction or a hostile administrator of the server. 0155 §11 |
| Recording, sealing, keeping elsewhere, noticing and recovering are five things | Told apart, with what each guarantees and what can be lost meanwhile. 0155 §11 |
| The privacy work belongs into Stage 2 | [The plan](implementation-plan.md) says which task takes which step |

## What changed after the independent review

The review of 28 December supports the direction and asks for six rules to be exact. None changes an answer above.

| Point | Now |
| --- | --- |
| "Some entry" isn't enough for an answer | Each answer, and each piece of one, says which saved entry covers each person in it. Core checks that, and the test kit looks for whoever was left out. 0155 §1 |
| Being found is a disclosure | Core's search records every hit before the module gets it, also when nothing is opened afterwards. 0155 §1 |
| A guest without a record in People | Has a history like everyone, can ask for it, and can be linked later. Nobody is joined by a guess. 0155 §4 |
| Proof that an ended entry was due | A count for each class, sealed when a month closes. Whoever takes one out early leaves its group one short. 0155 §10 |
| One key for a month | Everything under a key ends together. What a legal hold covers is moved to a key of its own first. "Erased" waits for the backups. 0155 §11 |
| A clock nobody can trust after a restart | Something outside confirms the time, or nothing is opened. It is looked at for each release. 0155 §11 |

## What changed in the second version

| Change | Why |
| --- | --- |
| Lists, searches and pickers are recorded, with everyone in them | The review: a name found again and again tells something. How it is stored doesn't matter |
| Live updates carry nothing protected. An update's steps record everyone they open | Read against the code: the first can't wait for an entry, and the second would have named nobody |
| No readable names or households are assumed any more | No accepted decision allows households at all, and names only through a procedure (0081 §1, §5) |
| Core refuses an answer that should have an entry and has none | Otherwise lists would depend on every module's care |
| Each call is a record of its own. Outcomes are added, never changed | One request can open several things. "Prepared" isn't "delivered" |
| Safeguarding no longer hides by itself | It waits for somebody independent, and every wait is on a list |
| Rules for who can't decide, small churches, and orders by an authority | They were missing |
| The entry points to who acted, in the role of that time. An erased person's entries stay together | Otherwise leaving, or erasing someone, would cover up what was done |
| Periods can't be set by a church, and no change reaches back, for the whole audit | A shorter period would have been a way to delete |
| One custodian can't dispose of safeguarding records any more | The same, already in an accepted decision (0081 §10) |
| A random value in each entry, and links without id, class and time | Hashes that stay for good could otherwise be guessed, and the rest said more than the proof needs |
| The history's copy is a condition of activation, on a place the server can't delete from | It came after the first real people. And on today's setup, the server could have deleted it |
| An administrator doesn't give themselves access alone, and a church's only administrator no longer can | Recording a thing doesn't make it right |
| Removed modules: erasing and answering without their code | A harmful module must not be installed again for that |
| Signage, Announcements and Calendar: "no records about people" instead of "no information about people". Lite accordingly | Slides and events name people |
