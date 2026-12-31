# 0154: Privacy is a property of the platform

- Status: Accepted on the maintainer's approval of the pull request that accepts it, after two rounds of independent review of
  its text (#413) and a third of what that pull request adds to §5. Not built.
- §5 amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: who may agree to somebody's access is somebody with the right
  to give it, not everybody who has it, and not somebody who got that right from the one who asks. The 72 hours never get easier by that.
  And an administrator may help anybody but administrators and protected accounts with a lost sign-in. What that Account can open, give or agree
  to then rests, until it is shown to be the same person (0162 §3c).
- Date: 2026-12-28. Fourth version. The maintainer approved its direction at 21:40 UTC, with conditions that are in §5.
- Records the maintainer's direction of 2026-12-28 for a platform-wide privacy foundation, and the answer of 02:43 UTC on
  who may give access to people's information (§5).
- Amended by [0166](0166-ekklesia-names-no-law-as-its-measure.md) (2026-12-30): §1's second point ends, so that no law is named as the
  measure; §16 no. 3 asks for no lawyer, and no. 4 has the church confirm that it looked at its own law. The page on requirements that is
  named below is gone.
- Builds on, and does not change:
  - [0074](0074-account-and-person-boundary.md): an Account is a login, a Person belongs to People;
  - [0078](0078-protected-content-and-emergency-access.md): administration gives no access to content;
  - [0080](0080-security-audit.md): one sealed security audit;
  - [0081](0081-encryption-keys-deletion-and-retention.md) and
    [0083](0083-two-phase-key-destruction-and-rules-before-activation.md): encryption, deletion,
    retention, legal holds, and what must be true before protected data is accepted;
  - [0084](0084-database-roles-migration-authority-and-module-trust.md): installed modules are trusted
    code;
  - [0103](0103-backup-responsibility-boundary.md): what is verified, confirmed, missing, or unknown.
- **Amends,** once §5 below is built:
  - [0077](0077-administrative-authority-without-a-permanent-owner.md) §4: administrators can't give themselves access to
    `personal` information alone;
  - [0078](0078-protected-content-and-emergency-access.md) §5, §5a and §6: in a church with one administrator, waiting and
    a command on the server no longer open `sensitive` or `safeguarding` information. Somebody independent agrees, always.
- **Everything else it leaves to others.** Where a rule below goes further than an accepted decision, that
  decision stays in force until the ADR named beside the rule amends it:
  [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (accepted with this one),
  [0156](0156-modules-say-what-they-know-about-people.md), [0157](0157-a-person-asks-once-and-every-module-answers.md), and 0158, which is reserved and outlined in the
  [design report](../privacy/design-and-threat-model.md).
- Supporting documents, in [`docs/architecture/privacy/`](../privacy/README.md): what exists today, the
  threat model and design, the Swiss requirements, the plan, and the maintainer's decisions. They explain
  and may change. This ADR holds the rules.

## Context

Ekklesia will hold what people tell their church: where they live, who their children are, what they
struggle with, what they give. Much of the protection for that is decided already, and part of it is
built. But it is spread over many decisions, each about its own mechanism. Three things are
missing:

- **No decision says what every part of Ekklesia owes a person.** Each new module or feature works it out
  again.
- **Accountability stops at administration.** 0078 §9 and 0081 §10 record who was *allowed* to open the
  most protected content, and leave ordinary use unrecorded. A person can't find out who looked up their
  phone number, because nobody wrote it down.
- **Rights over personal information have pieces but no whole.** Deletion, retention and exports are
  decided for one module at a time. Nothing answers a person who asks, "What do you have about me?"

**In a church, almost every record about a person says something about their religion.** Being in the
membership list does. So does a volunteer schedule, an attendance count, or a prayer request. Swiss law
puts information about "religious … views or activities" among sensitive personal data (FADP Art. 5(c)
no. 1). The church's choice of a field name doesn't change that.

## Decision

These rules hold for Core, every first-party module, the contracts third-party modules use, every surface
and app, the installer, and any hosting Ekklesia offers.

### 1. One privacy model, everywhere

- There is one Ekklesia. It has no country selector, no privacy mode, and no compliance edition.
- **The Swiss Federal Act on Data Protection and its Ordinance are the minimum the design is measured
  against**, wherever a church is. The mapping says which provision each
  rule answers. Meeting this baseline is a design property. It is not legal compliance, for Switzerland or
  for anywhere else, and nothing in Ekklesia says that it is.
- Ekklesia goes further where it can do so without hurting a church's work, safeguarding, or someone
  else's privacy.

### 2. Protected from the moment it arrives

- Nonpublic personal information is encrypted before it is stored, as 0081 decides. Its exceptions stay
  named, justified and visible.
- **The safe setting is the default.** No protection waits for an administrator to find it. Turning one
  down, where that is possible at all, is a deliberate and recorded act.
- Production accepts protected information only after 0083's activation. Nothing here brings that forward.
- **What a piece of information says about somebody decides its class,** not the column it stands in or
  whether it is encrypted. A name on the public website is public. The same name in the member directory
  isn't.
- **A new place where nonpublic personal information is stored readable is an exception** under 0081, asked
  for by name, with its reason and its risk. That something has to be searched isn't enough of a reason.
- **Ekklesia's class names are not legal categories.** In 0081 a phone number is `personal`, not
  `sensitive`. In a church's records the law may still see it as sensitive. So the rules here cover
  everything from `personal` up, and don't leave the ordinary classes as "less important".

### 3. Every use has a stated purpose

- A module says which personal information it handles, why, for which tasks, where it sends it, and how long
  it keeps it. What can be checked is checked. What can't is shown as the module's own statement (0156).
- A field that isn't needed for the task isn't there, or is optional and says so.
- Information collected for one purpose isn't used for an unrelated one because it happens to be there.

**People also appear in what others write and upload.** A slide, an announcement or an event can hold a name, a
photo, a phone number or a prayer request, though the module has no field for a person. Ekklesia doesn't scan or
classify content, and doesn't pretend to know whom it is about. Instead:

| Kind | Example | Ekklesia | The church |
| --- | --- | --- | --- |
| Records about people | Directory, attendance, giving | Everything in this decision | Uses it for its purpose |
| Content that names people, not published yet | A draft, an uploaded photo | Only those with the permission see it. Publishing, changing and removing it are recorded. No history of who looked at it, because Ekklesia doesn't know who is in it | Asks before it uses somebody's picture or story |
| The same, published | A slide on a screen, the public calendar | Public from then on. It can be taken down. Copies elsewhere can't | Decides what everyone may see |
| What needs protection, in the wrong place | A prayer request with a diagnosis, a child's custody, on a slide or in an event's notes | Says in the module's description that it isn't made for this | Keeps it in a module that is |

- A module says in its manifest which of these it holds (0156). "No field about a person" isn't "no information about
  people".
- When somebody asks for their information, such content can't be found by itself. The request names these places, and
  a person looks (0157).

### 4. No entry, no opening

- **A supported operation gives out protected personal information only after the entry that accounts for it
  is saved.** If it can't be saved, the information isn't given out (0155). That holds for a list, a search and an
  export as for a single page, and doesn't depend on whether the information was stored encrypted.
- The entry says who, about whom, which kind of information, for what, when, and through which module. It
  never contains the information.
- It claims only what is known: that Ekklesia gave something out, not that it arrived or was looked at.
- An exception needs the maintainer's explicit decision, in an ADR.

### 5. Permission to act is never permission to hide it

- **Nobody is exempt**: not the platform owner, an administrator, a pastor, the person who runs the server
  when they use Ekklesia, a module, a support helper, or Ekklesia's own staff.
- There is no setting, permission, edition, environment variable or support procedure that turns mandatory
  recording off, pauses it, or hides an actor.
- An action is attributed to who really did it. "System" isn't an answer, and a job isn't put down to a person who
  didn't start it.

**And recording something doesn't make it right.** Who doesn't need information shouldn't be able to open it. These stay
apart, each with a permission of its own, and none includes another: running the system, giving out permissions, opening
people's information, opening sensitive and safeguarding information, reading the audit, restricting what a person sees
of it (0155 §9), and handling requests (0157).

**Looking after the technology gives no right to people's information** *(decided by the maintainer, 2026-12-28)*. Two
accepted rules still allow it. An administrator may give themselves any permission that isn't `sensitive` or
`safeguarding` (0077 §4), and the directory and contact details aren't (0081 §1). And where there is only one administrator,
0078 lets them reach `sensitive` information by emergency access, or by appointing themselves after 72 hours, and
`safeguarding` with a command on the server. In their place:

| Access for oneself to | Somebody independent exists | Nobody else exists | Before the first person's record is in |
| --- | --- | --- | --- |
| `personal` information | They agree | After **72 announced hours**, and only where it is certain that no keyholder was ever named (below). One permission, as narrow as it goes, with a reason, for 90 days at most | At once |
| `sensitive` information | They agree. Emergency access too | **Not possible** until somebody independent is named | At once, for setting up. It ends with the first record, unless somebody independent has agreed |
| `safeguarding` information | They agree, and 0078 §6's other conditions stay | **Not possible,** also not from the server's command line | The same |

**Time never stands in for a person** *(made explicit on the maintainer's word of 2026-12-28, 21:34 UTC)*

- Where somebody independent exists, only their yes counts. **No answer is not a yes,** however long it takes, and telling
  somebody isn't asking them.
- The 72 hours are for one case only: ordinary information, in a church where there has never been anybody to ask. **They end for
  good when the first keyholder is named.** Losing or removing a keyholder, restoring an older backup or going back to an
  older release doesn't bring them back. **After a restore they are over even if no keyholder is known,** because nobody can
  tell. Where keyholders have to be named before real people's information goes in, they never apply to it.
- **Getting back into administration is another matter,** and gives nobody access to people's information. What replaces 0077 §6
  once keyholders are named is decided with Governance & Recovery ([0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §4, and task 21a). What is said here holds after a recovery too.

**Who counts as independent**

- Somebody who already holds that access (0078 §3), another administrator, or **a keyholder**: the person the church names
  under Governance & Recovery (Stage 2 plan, D7, the maintainer's decision of 2026-11-26), who "need not be an
  administrator, an IT operator, or a regular user". A pastor or an elder can be that, and never sees a setting. One
  keyholder is enough here, because whoever asks is the other person.
- **Agreeing opens nothing for the one who agrees.** They see who asks, for what, how long, and why.
- Never the one who asks, their husband or wife, or anyone in their household, and one person's two Accounts count once, as
  #202 has it.
- How keyholders are named, confirmed, replaced and lost is for task 21a's ADR. What this decision asks of it: **no
  single person, with or without the server, gets through in the product,** and a church can name the first one before
  it has any `sensitive` information.

**No way around it.** Core compares what somebody could open before a change and after it, whichever way the change goes.
If the one who makes it could then open more, it is a grant to oneself:

| The way around | What holds |
| --- | --- |
| Adding the permission to a role one has, joining a role that has it, a wider scope, a longer time, an invitation to oneself | The same rule, by the comparison |
| A second Account of one's own, or one that was made up | A grant to somebody else works at once only when **another person** has confirmed whose Account it is. Until then it is treated as a grant to oneself |
| Removing whoever could refuse, or making them inactive | Ending access in an emergency always works. But whoever caused it can't use the 72 hours (0078 §5a's rule for who is responsible, now for `personal` too) |
| Naming a helper as the independent one | Naming, replacing and removing them needs the others already named. 21a decides how the first is named, with the person themselves there |
| Taking over the other's sign-in, by changing their address or password | An administrator alone can't change the sign-in of anyone who may agree |
| Installing or updating a module, or Ekklesia itself, with code that opens it | Installed code can reach everything on the server, whatever it declares (0084). So who may install and update follows from that reach, in a decision of its own (0163, being written). A module's own statement never makes it easier |
| Emptying a module, or removing it and installing it again, so that it counts as new | "Before the first record" is over for good with the first record. **Core keeps that mark itself,** for each module and class. It is written in one step with the first record, and into the audit, so it is in the copy off the server too (0155 §11). Neither removing the module nor erasing its information takes it away |
| Restoring a backup from before the first record, going back to an older release, or setting Ekklesia up again on the old data | **A restored installation is never new.** After each of these the exceptions for setup are over for every module, and so are the 72 hours. **Nothing proves the opposite.** That the copy off the server shows no first record and no keyholder isn't enough: just that entry may be the one that wasn't copied yet (0155 §11). Going back to an older release: below |
| Setting up a new, empty installation, giving oneself access, and then bringing the old information in | What one gave oneself at setup doesn't reach what comes in by an import. That can run at once. Seeing it waits for somebody independent, or for the 72 hours where they are possible |
| Giving oneself access at setup and using it later | `personal`: with the first record that is typed in it is announced like any other, goes on meanwhile, and ends after 90 days unless it is asked for again. The others: above |

- **Ekklesia doesn't go back to a release that doesn't know these marks,** once there is one: a first record, or a named keyholder. Such a
  release would take the installation for new. Each release says which marks it knows, and every supported way back, the undo of an update
  included, asks for that and refuses. No release from before the marks can be activated for real people's information, so this never
  stands in a church's way.
- **What that costs:** after a restore, a church's only administrator has to name somebody independent before they can give themselves access
  to anyone's information. That is so even if there really never was a record.
- During the 72 hours everyone who may agree, who is an administrator, or who already has that access is told, and each of
  them can stop it. Nobody can shorten it. A change to the request starts it again.
- Every step is recorded, and everyone who is told can see it later. **What can't be recorded doesn't happen,** at setup and in an
  emergency too (0155 §2).
- **What stays possible:** whoever controls the server can change the program or the database (0084, 0077 §6). And one
  person can invent another, if nobody looks. Ekklesia makes that slow and visible. It can't make it impossible, and says so.
- Giving a permission to somebody else stays an administrator's work. Everything else in 0076 to 0078 stays.

### 6. People can see who opened their information

- Every person can see that history, on demand, in words they understand, **with the name and the role of who it
  was.** It comes from the audit's own entries, never from guesses about what was on a screen.
- **Neither an Account nor a record in People is required.** Someone without one, such as a guest at one event, asks the
  church, and the church answers from the same history after checking who they are.
- **An entry exists, whether or not it can be shown to somebody now.** Showing it can be restricted for a narrow reason,
  by two people who have nothing to do with it, for a limited time, on the record. Never by the one who acted, never by
  an administrator as such, and never just because something is called safeguarding (0155 §9).
- A history shows what Ekklesia gave out, to whom. It never claims that somebody saw it, or that it shows
  everything a person learned.

### 7. History is only added to

- No supported operation edits, removes, reorders or replaces an entry. A correction is a new entry.
- Deleting an Account, a Person, a module, or the church's own records doesn't delete what was done with
  them. Nor does it make whoever acted anonymous before the entry ends.
- **Entries end only by age, by class, for everyone alike.** No one can choose which entry goes, and no change of a
  rule reaches back to what is already recorded (0155 §10).
- History is itself personal information. It isn't kept forever by default, and it holds references
  instead of names, so that erasing a person can cut the link without touching the entry. That makes it
  pseudonymous. It is never called anonymous.

### 8. A person asks once, and the whole installation answers

- A copy, a correction, a deletion, a restriction or an objection is one request. Core keeps track of it,
  and each module answers for the information it owns (0157).
- A request isn't finished while a module that holds information hasn't answered. That includes modules that
  are turned off or removed.
- **Removing a module asks whether its information goes or stays.** If it stays, Core keeps knowing what is there, whose
  it is, how long it may stay, and what holds it. It must be possible to answer for it without running the removed
  module's code again.
- **Deleting an Account is never treated as erasing a person**, or the other way around.
- A request never discloses someone else's private information just because it stands in the same record.

### 9. Nobody outside gets in

- Ekklesia has **no universal way in**: no support credential, vendor account, master key, recovery
  password, remote control, or hidden token. Installing Ekklesia gives its makers nothing.
- **Ekklesia sends no telemetry**: no usage statistics, crash reports, identifiers or tracking, not even
  optional ones. A church can make a support file, read it, and send it itself.
- **That isn't the same as "no connections".** An installation looks for updates, gets certificates, sends mail, and
  reaches what the church sets up. Every such connection is listed, with what it sends, why, and what the other
  side learns from it. A new one is a reviewed change.
- Remote help, if it is ever built, is an ordinary Account that the church lets in for a limited time. It
  gets no protected content, and everything it does is recorded like anybody else's use.
- Personal information isn't sold, mined, profiled, or used for anything but the church's own work.

### 10. Say who holds the keys

- For every way of running Ekklesia it is stated who could read what, and with which key.
- **A key on a machine is no protection from whoever runs that machine.** For a self-hosted church that is
  its own host administrator. For a hosted one it would be the hosting company.
- **No hosting by Ekklesia accepts protected information until 0158 is accepted** and its design has been tested and
  reviewed. The aim is that whoever hosts can't read it. A church's own key on Ekklesia's server doesn't reach that.
- Nobody may say "we can't read it" while they control one of these in a way that gets around it: the machine, the
  software that is delivered to it, the check that proves which software runs, or the release of the key.
- Recovery never relies on a key that opens more than the installation it belongs to. Where a lost key means
  lost data, Ekklesia says so before the data goes in, not after.

### 11. A restore doesn't undo what people were promised

- Restoring an older backup brings back neither an erased person nor a withdrawn choice, and doesn't make
  an older history the current one. Newer evidence is kept elsewhere, where the server can't delete it, and is
  brought back and shown (0155 §11, 0157).
- **That works before real people's information goes in,** not some time later (§16).
- Where that can't be established, the installation says so and doesn't pretend.

### 12. Ekklesia claims only what it can show

- Every statement about protection uses 0103's four states: verified, confirmed by the operator, known to
  be missing, or unknown. What only the church can do is shown as its own responsibility.
- There is no privacy score, badge, or "compliant" label.
- **These are never said**, in the product, the documents or on a website:

  | Never say | Because |
  | --- | --- |
  | Server-side encryption is "end-to-end" | The server holds the key |
  | Encryption protects against whoever holds its key | It doesn't |
  | Installed modules are "isolated" or "sandboxed" | They run inside Ekklesia's process (0084 §3) |
  | The history can't be destroyed | Whoever controls the server and every copy can destroy it. Changes to it can be detected (0080) |
  | Nothing is ever lost when a server dies | The last minute can be, or more where copying had failed (0155 §11) |
  | The history shows everything anybody saw | It shows what Ekklesia gave out |
  | It was delivered, it was read | Unless the other side says so. Then it is their word |
  | An entry without a name is anonymous | It is pseudonymous |
  | Ekklesia makes no outside connections | It makes those on its list |
  | Ekklesia is "compliant" with a law | Compliance is what a church does, judged by others |

### 13. Privacy is never for sale

- Ekklesia has no paid features. A church on its own computer can use the same software as one that pays for
  hosting. Paid services may charge for machines, storage, bandwidth, operation and help, and never for
  unlocking something.
- No protection here, and no code that enforces it, asks about a licence, a plan or a payment.

### 14. Who is responsible for what

| Who | Owns |
| --- | --- |
| **Core** | Permissions, encryption and keys, the audit and the history made from it, requests and their state, retention rules and holds, the list of modules' declarations and of outside connections, and refusing what isn't declared |
| **A module** | Its information, why it needs it, its screens, and answering requests about it. It uses Core's mechanisms and builds none of its own: no encryption, audit, consent store or export file of its own |
| **People** | Who is who: the Person, their household, their relationships, their consents, and which Account is theirs. Core still stores no Person data |
| **Surfaces** | Showing it plainly, keeping nothing they don't need, and claiming nothing Core doesn't report |
| **The church** | Being the controller: its reasons, its privacy notice, who gets which role, checking who asks, answering in time, reporting a breach, and choosing who runs its server |
| **Zayin Software** | The software, honest documentation, and nothing else for a self-hosted church. It would be a processor only for churches it hosts |

### 15. What happens when this and something else pull apart

- **Convenience, speed, cost or a deadline is not enough reason to weaken a rule here.** Weakening one takes
  a new ADR that names the rule and what people lose.
- **Safeguarding a child comes before one adult's wish to see an entry or erase a record.** It never becomes
  a reason to leave something unrecorded.
- Where the law of a church's own country asks for more, the church does more. Where it forbids something
  Ekklesia does, that is a defect or a decision for the maintainer, and never a hidden switch.

### 16. When real people's information may go in

0083 and Stage 2.5b already refuse it until keys, recovery kit and a tried restore exist. This adds what the promises
above need. All of these, not some:

1. 0154 to 0157 are accepted, and what they ask for is released;
2. the installation is activated. Activation also refuses without a tried copy of the history off the server (0155
   §11);
3. somebody has tried to break it, and an independent lawyer has looked at the open questions;
4. the church has told its staff and volunteers, and named who handles requests. Before `sensitive` or `safeguarding`
   information, it has also named somebody independent (§5).

Safeguarding modules, Check-In without a connection, and hosting each have a gate of their own. The
[plan](../privacy/implementation-plan.md#when-real-information-may-go-in) lists them, with who checks what. Building and
testing with invented people needs none of this.

## How it is applied

- [`PRINCIPLES.md` §17B](../../product/PRINCIPLES.md) states this for product work and says when a change
  needs a privacy review. `CLAUDE.md` and `CONTRIBUTING.md` point there and repeat nothing.
- Four decisions carry it out:

  | ADR | Decides | State |
  | --- | --- | --- |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) | What is recorded, in which order, and what a person can see | Accepted |
  | [0156](0156-modules-say-what-they-know-about-people.md) | What a module declares about personal information, and what Core checks | Accepted |
  | [0157](0157-a-person-asks-once-and-every-module-answers.md) | Requests, erasure across modules, and what a restore replays | Accepted |
  | 0158 | Keys and operators when Ekklesia hosts | Outlined, research first |

- **Ekklesia Lite** has no Accounts, so it can't know who opened something. It offers no history and no requests, says
  so, and refuses modules that hold records about people. **Signs, announcements and a calendar are welcome there,** also
  when they name somebody: that is content the church shows to everyone in the room. What isn't meant for everyone on that
  network doesn't belong in Lite, such as contact lists, prayer requests, or drafts about people. Ekklesia's promises aren't
  repeated for it.

## Consequences

- Reading protected information costs a write. 0155 has the numbers.
- A module can't be released with personal information it doesn't declare, or can't export and delete.
- Some things are refused that would have been easy: support that logs in, crash reports, a quick export
  that leaves no trace, hosting before its keys are designed.
- A church needs a place outside its server for the history's copy before it can use People.
- Staff learn that their use of people's information is recorded and visible to those people. The church has
  to tell them beforehand.
- It protects neither against a harmful module nor against whoever controls the server. The design report
  says for each threat whether it is prevented, restricted, detected, or still open.

## Alternatives

- **A privacy module.** Rejected: it could be left out, and it would need every other module's data.
- **A privacy mode, or settings by country.** Rejected by the maintainer's direction. It would also make the
  weakest setting the one most people have.
- **A separate privacy log.** Rejected: it would be a second authority beside 0080's audit, with weaker
  protection.
- **One large ADR with every mechanism.** Rejected: the rules are to last, and the mechanisms will be
  corrected as they are built.
- **Only principles, no ADR.** Rejected: principles guide a design. They don't say who owns what, or that a
  weaker design needs a decision.
- **Optional, anonymous telemetry.** Rejected: with few churches, little is anonymous, and one exception
  would make every other statement here harder to believe.
