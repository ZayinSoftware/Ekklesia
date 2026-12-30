# 0169: Young people can serve by name, and the roster never says who is young

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built.
- Date: 2026-12-30
- Records the maintainer's directions of 2026-12-30 (UTC):
  - **04:42:** a church has young people who serve beside adults. They have to be on the roster by name before a church uses it, without waiting for
    the whole safeguarding design, and without weakening privacy. Being in People, being in a ministry, being on a date, having an Account, getting
    messages, and being named on a roster stay apart;
  - **07:00:** the design is approved: this decision, which of the conditions for real use apply (§11), real use from 0.2.23 on, and ten years for
    every entry that names people on a roster (§10);
  - **12:53:** many people look the roster up on their church's website and in its app during the month. That has to stay, and may get better (§6).
- §3, §5 and §6 amended by [0174](0174-a-published-roster-can-have-a-public-page.md) (2026-12-30), once it is built: a setting *on the website*, and a
  guardian's yes for exactly that.
- **Amends,** for young people who serve and for nothing else about children, each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0078](0078-protected-content-and-emergency-access.md) §1, §11 | The name, ministry, duty and time of a young person who serves are `personal`, like an adult's. Whatever says that they are young stays `sensitive` (§2) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §8 | "Guardian of" is a link that stands readable there. Here it is sealed, under a key of its own record (§2) |
  | [0095](0095-scope-directory-and-scoped-delegation.md) §1 | A module's directory can also list the places in which people serve (§8) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §10 | Entries that name people on a roster stay for 10 years, for everybody (§10) |
  | [0156](0156-modules-say-what-they-know-about-people.md) §2, §3, §4, §8 | `children` gets a third value, `"serving"`, and with it a way out needs a setting (§6). Core's search may cover such records if it leaves out whoever isn't to be found (§7). The review shows it |
  | The [privacy plan](../privacy/implementation-plan.md)'s gate D | A row of its own for young people who serve (§11) |
  | The approved design of People | "Adults only" becomes adults, and young people who serve |

- [0150](0150-what-a-message-is-for-decides-how-it-may-be-sent.md) is still proposed. What this needs from its §3 and §7 is in §9, and is written into
  it before it is accepted.
- **Leaves unchanged:** `children: true` stays refused, and so does everything else about children until the safeguarding design (pull request #202)
  is accepted. That design isn't needed for this, and can take this in later: authorities are recorded one by one, by the office, and living together
  proves nothing there either.

## Context

In many churches somebody of thirteen runs a camera or helps at the door. Their name stands on the printed roster today, between the adults'. With
0156 as it is, a module can't hold them at all: records about children are refused until the safeguarding design is accepted. That design is about
much more: Accounts for children, messages, check-in, custody, incidents. It will take its time.

Without a decision a church would have two bad ways. It could enter young people as if they were adults, so that nothing protects them and nobody
notices. Or it could keep them off the roster, so that the roster is wrong. Both are worse than a narrow rule.

**The narrow case is really narrow.** What is needed is a name, a ministry, a duty and a date. Not an address, not an allergy, not who may collect
somebody. But a roster also says where a child is, and when. So who may read the name is the question, and who decides that.

The example in this text is Theo Fields, 13, and his mother Naomi. Both are made up.

## Decision

### 1. Six things that stay apart

None of them brings another with it.

| Theo … | Who decides | What it doesn't bring |
| --- | --- | --- |
| is in People | The church office, with a permission only for this (§5) | Nobody finds him by searching the church. He is in no ministry |
| is in a ministry | His guardian agrees to that ministry, then its leader adds him | No dates yet |
| gets a date | Whoever plans that ministry and may plan young volunteers | No Account, and no message to him |
| has an Account | **Not part of this.** It waits for the safeguarding design | |
| gets messages | **Nobody can send him any.** His dates go to his guardian, if she wants them (§9) | The roster never learns that she is his guardian |
| is named on a roster | His guardian, for the email with the page it leads to, and for paper separately (§3) | Nothing that is public. A page that anybody can open needs a decision of its own, and another yes (§6). Never a screen |

### 2. Two places, and only one of them says why

| | Holds | Class | Who needs it |
| --- | --- | --- | --- |
| **The record that everybody in People has** | The name, and **for everybody** the settings of §3 | `personal` | Whoever plans or reads a roster |
| **A record class of its own,** sealed as a whole with its links (0156 §3) | That somebody is young and serves, the date of birth, who the guardian is, what each of them said, and when | `sensitive` | The church office only |

- **Whoever records an agreement writes both in one transaction:** the reason in the second, and its result in the first. Reading or planning a roster
  needs only the first. So nobody needs a `sensitive` permission for it, and nothing `sensitive` is opened.
- **The settings are sealed for everybody,** also where they are the usual ones, and every value has the same length before it is sealed. Otherwise a
  copied database would show who has a limit.
- **The second is under a key of its own record,** not of a person, because it is about two. When either of them leaves People, People ends the
  agreement and narrows the settings in the same transaction, and only then the key is destroyed (0081 §8). Afterwards nothing connects the two any
  more. An erasure that is repeated after a restore does the same (0157). It has one kind, "Agreement for a young volunteer", for its links and for
  every value in it.
- **People keeps nothing else about a young person who serves:** no address or number, no household, no photo, no note. People refuses it.
- **Why there is no second kind of person.** A kind has exactly one record class (0156 §3), and a module names the kinds that its answers hold (0156
  §5). With a kind "name of a young person" Roster would have to know for each person which of the two to ask for. It would learn who is young, and so
  would the history.

### 3. The settings that everybody has

| Setting | The usual | For a young person, at first |
| --- | --- | --- |
| **In which ministries** they may serve: in any, or in those named, 20 at most | Any | None. Then the ones agreed to |
| **Who may plan them:** whoever plans the ministry, or only whom the office has given the permission for it (§5) | Whoever plans | Only them |
| **Found in the whole church:** by searching, and in every list, picker and file that covers the whole church, in People too | Yes | No, and it stays so while the agreement holds |
| **The name appears** to whoever reads that ministry's roster in the Dashboard | Yes | Yes. This belongs to the agreement for the ministry. With a yes to the question in §5, no |
| **… in the email,** which means to everybody who gets it, also those who serve with them, and on the page that the email leads to (0171), which also shows later changes | Yes | No |
| **… on paper,** and in a PDF (0172) | Yes | No |

- **Whoever plans the ministry always sees the name.** Otherwise nobody could plan.
- **Any adult can have any of these limits,** for a reason or none, such as "please don't print my name". Staff set it in People, and nobody is asked
  why. This is what keeps a limit from meaning "young". If only young people had limits, a limit would say it.
- **A new way out is "no" until somebody agrees to it,** for everybody who has a limit. That holds when a module or a release adds one.
- **An update, an import, or a merge of two records never widens a setting.** Where two records differ, the narrower one stays.

### 4. What a module that plans gets to know

A module asks People by calls that Core passes on. People gets from Core who asks, which module, and what the names are for: to show, for a message,
or to print (0153 §8, the task's effect in 0156 §2). The module fills in none of that. Whether a page is for planning or only for reading is the
module's word.

| Question | Answer |
| --- | --- |
| The names for these person ids, here | For each the name, or that it may not appear here. The module then writes **"Covered"**, as for a spot that somebody does who isn't named at all |
| May these people serve in this ministry? | "Yes", or **"Ask the church office"**. It looks at who asks |
| Can a message reach them? | Yes or no, without a reason |
| Who is called this, in the whole church? | §7 |

- **The same four answers, in the same words, for every person.** Not an age, a date of birth, a guardian, an address, a reason, or that there is a
  limit because of something.
- **An answer never says "yes" where People couldn't look.** A setting that is missing or can't be opened counts as the narrowest one.
- **The module keeps the id only,** never a name. So whatever changes in People holds at once, also for past months.
- **Where a page or a printout would be about one person alone,** such as one volunteer's month, and the name may not appear there, it isn't made.
- **Only a module that declares it (§6) can make these calls.** Any other module gets a name only where that person can be found in the whole church
  (§3). About everybody else it gets one and the same answer, whatever the reason. People doesn't look into the sealed class for that, and an adult
  with this limit is answered like Theo. Otherwise the difference would say "young".

### 5. What the office records

A page of People's, *Young volunteers*, with two permissions of level `sensitive`, `people.young-volunteers.read` and `.write`. It is the only place
that says who is young. In this order:

1. **The young person was asked and wants to.** A no counts, and then there is no agreement.
2. **A guardian agrees, in person.** The page says before that what an agreement means: what is printed or sent can't be called back, which company
   carries the email, and that others may guess why she gets the roster (§13).
3. **Two authorities, recorded apart:** agreeing that he serves, and getting his dates. A guardian can have one without the other, and two guardians
   can have one each. If another guardian says no, the office ends the agreement. Ekklesia doesn't decide who is right.
4. **Which ministries.**
5. **"Is there anyone who shouldn't learn when he serves?"** The office has to answer, for each young person. With a yes only those who plan the
   ministry see the name, everyone else reads "Covered", and the two choices of 6 stay at no. **Who it is, and why, isn't recorded.** It would be
   information about that person, in their own history too, and needs what isn't built (0155 §9). The page therefore asks the office to make sure
   itself that this person doesn't plan there.
6. **Where the name appears:** in the email with its page, and on paper. Each starts at no.

**Who may record it.** Whoever does is neither the guardian nor in the guardian's household. People compares, and refuses. So their Account has to be
linked to their own record in People, which People can do before the first real agreement (ROADMAP Stage 4). They confirm that they don't live with
the young person either. This is a rule of the page, not a second approval: no keyholder is asked (0162 §3).

**Who may plan them:** whoever holds `people.limited.plan`, "Plan people whom the office has to be asked about", **and** the module's own permission
to plan that ministry. It is an ordinary permission, it opens nothing on the page above, and an adult can have this limit too. So its name doesn't say
"young", and **that it was needed stands in no entry, no error and no answer.** It belongs to People and not to Roster, or Roster would have to know
for whom it needs it.

An administrator has none of the three by being one (0154 §5).

### 6. What the manifest says, and what Core refuses

A record class says `"children": "serving"` instead of `false`. It means: records here can be about a young person who serves, and the module keeps to
this decision. People's `person` says it, its sealed class of §2, and Roster's classes for who is in a ministry and who serves when.

With it **Core refuses:**

- a kind of class `safeguarding` in that record class;
- **every way out that has no setting in §3.** Two have one: emails with the page behind their link (0148, 0171), and paper with its PDF (0172). For
  these, the record class that holds the names says which setting allows which (`onlyIf`, as in §7). Core opens the setting with the name and leaves
  out whoever's isn't "yes", before the entry. Somebody's own part of an email is the exception (§9);
- so any other export, a device, a screen, and a service, **for adults too:** Core can't know whose name in People is a young person's. A new way out
  needs a setting of its own first, which starts at "no" for whoever has a limit. A person's own copy goes to that person, and is 0157's;
- a link in an email that doesn't name the setting for emails. That it is about somebody's own serving is the module's word, and the review looks at
  it;
- the mark for somebody's safety after the limit (0155 §11);
- a way from this value to `true` or to `false`, once something is stored (0156 §8's rule for ids).

**A public roster is not part of this. It gets a decision of its own, 0174, before the first real use.** Churches put the printed roster on their
website today, and people rely on it. **They must not lose it when Roster is first used for real** *(the maintainer, 2026-12-30)*: there is a page by
then, or at least a PDF that is meant for the website and that staff put there as they do now. The PDF meant for paper can't be that one, because a
guardian who agreed to paper didn't agree to a website. Until 0174 is accepted, Core refuses a public way out like every other one. That decision has
to bring:

- a permission of its own for making a roster public;
- one way of showing names that is the same for everybody, and says nothing about age;
- a setting in §3 for it, which starts at "no" for whoever has a limit, and a guardian's yes for exactly that;
- what taking a name back can still reach, and what it can't;
- what is recorded when a roster is made public;
- and that a printout or PDF for the team says so, so that nobody uploads it by mistake.

`children: true` stays refused as it was. The review before an install or an update shows the value in words: **"Can hold young people who serve, by
name"**, and an update that adds it is shown as new (0156 §8).

### 7. The search of the whole church

0156 §4 lets Core search a field only if its records aren't about children. A `"serving"` record class may be searched too, under one more condition:

- it names the setting "found by searching" beside the field, as in `"search": { "onlyIf": "findable" }` (the exact form comes with task 53);
- Core opens that setting **together with the name, under the same key,** and leaves out whoever isn't to be found, before the entry, before the
  number of hits, and before the limit of 20. As with the name, a hit's setting is compared with the table before the entry is written (0155 §1), so a
  new "no" counts at once. Missing or unreadable means "don't find";
- **the answer for somebody who isn't to be found is the same as for a name that doesn't exist:** the same words, the same entry, and "there are more"
  never counts them.

What a hit says about the setting is true of everybody who was found, so the entry doesn't name it. A picker for one ministry isn't this search. It
opens the names of that ministry's people, by §4.

**One exception, for one mistake.** Somebody in the office doesn't find Theo and enters him again, as an adult without any limit. So the check for
duplicates does see him. It says to whoever may enter people: "Somebody with this name may be here already. Ask whoever looks after the settings." An
adult who can't be found gets the same words. They say that somebody is there, and not why.

### 8. A ministry is named without knowing the module

People records in which ministries somebody may serve. It must not depend on Roster for that, and another module could have ministries too.

- **A scope type (0076) can be marked in the manifest as a place in which people serve.** Its module's directory (0095 §1) then has one more function,
  which lists the ids of these places, a hundred at a time and within 0095's deadline. Their names come from `labels`, for whoever is looking, as
  everywhere. A module can hide one there, and the page then says "A ministry you can't see".
- **People keeps the scope's type and id,** never the name.
- **A module can ask "may they serve here?" only for its own scopes.** Core checks it.
- **If the ministry or its module is gone,** the agreement for it has no effect and moves to nothing else. The page says "A ministry that no longer
  exists".

### 9. Messages

- **Nothing is ever sent to a young person.** People has no address for them.
- **Their dates go to the guardian who gets them.** Roster asks for a handle for Theo's id, and People makes it for Naomi. Roster isn't told, and
  reads "can be reached". To find out whether somebody else gets the message, People looks in the sealed class by its token. If there is an agreement,
  it is opened to be used, with an entry.
- **Every personal part has two headings, for everybody:** "Your January", and one with the person's name. Core takes the first when the part is the
  reader's own and the only one in the email, and the second otherwise (0150 §3). So Roster always hands over the same thing.
- **In somebody's own part their name always stands,** whatever the settings say. It goes to them, or to whoever gets it for them. The module asks for
  it together with the handle, for the same person, and People gives both or neither.
- **One address, one email** (0150): People tells Core, never the module, which parts go to the same address, and whom to greet.
- **The name in other people's emails** is there if the setting allows it, and "Covered" if not. No email says that a name is left out for a reason.
- **A preview shows one person's own part and greets that person,** for everybody alike. It never shows a joined email of real people, because that
  would tell staff who a guardian is.
- **Before each email leaves, Roster is asked whether its approval still holds** (0148 §5). If an agreement ended in between, none that holds the name
  leaves. The text isn't changed at that point: staff send again, and then the name is missing.
- **What an email holds is recorded before it leaves, and the address it goes to in an entry of its own** (0150 §4). So no entry says that Theo's
  dates went to Naomi.
- **What the guardian can answer** through the link in that email, 0171 says.

0150 §7 says "nothing about a child". It gets one exception: the name, ministry, duty and time of a young person who serves, for the audience the
setting allows, and their own dates for the guardian who gets them.

### 10. How long, and who sees the history

- **Entries that name people on a roster stay for 10 years, for everybody** *(the maintainer, 2026-12-30)*. As `sensitive` they would have had ten
  years, and as `personal` three. A lower class never shortens the history without the maintainer's own yes (0162 §3), and a longer period only for
  young people would say who is young.
- **How:** Roster's kinds for who serves, and People's kind for the settings of §3, each say ten years (0162 §13). Whenever People gives out names for
  a roster it also says whether each may appear, so that kind is always among those the entry names, for everybody. Core takes the longest period.
- **What stands in the sealed class** has ten years anyway.
- **Nobody gets a young person's history by themselves,** a guardian neither (0155 §8). In the audit their entries look like everybody's.

### 11. Before real use

Gate D of the privacy plan has conditions for "anything about children". For this case:

| Condition | Here | Why |
| --- | --- | --- |
| Somebody independent is named (0154 §5) | **Stays** | The sealed class is `sensitive` |
| Somebody who knows the law of the place has looked first (0166) | **Stays** | The church's insurer or denomination can be that |
| Every use of a `sensitive` permission is recorded and shown (tasks 41, 42) | **Stays** | Comes with 0.2.23 |
| The safeguarding design (#202) is accepted | **This decision instead** | For this case and nothing else |
| Showing an entry can be restricted (0155 §9) | Not needed | Nothing is recorded about somebody who shouldn't learn it (§5) |
| The way for somebody's safety after the limit (0155 §11) | Not needed | Nobody's safety hangs on opening a roster, and the printed one is still there |
| Two people named to oversee | Not needed | They decide about the two rows above |
| **New:** 0174 is accepted, and one of its ways to a public roster is there (§6) | **Added** | Otherwise people lose what they use today, or the PDF for paper ends up on a website |

**The three that aren't needed fall away only because this leaves those things out.** If it ever takes one in, its condition comes back.

All other gates stay whole: activation, the church's own confirmation, and the independent security test. **Roster is used with real people's
information from 0.2.23 on at the earliest,** later than 0160 §1 has it for People, so that no young person's information goes in before that test.
The number opens nothing by itself. Until then everything is built and tried with made-up people.

### 12. When something changes

| What happens | What follows |
| --- | --- |
| **The guardian takes it back,** or the young person doesn't want to any more | At once: no roster, page or new email shows the name, past months included. Their next dates open up, and whoever plans sees an open spot. Pages behind links show nothing more at the next tap |
| **A ministry or a place for the name is taken back** | The same, for that one |
| **They turn 18** | What the guardian may do has ended: People looks at the date of birth each time it opens the agreement, and no job has to run on a birthday. **The settings stay as they are until the person decides.** A date never makes somebody more visible. The office's page says who has turned 18. The sealed record is deleted once the person has decided, and a year after the birthday at the latest: a guardian's yes about an adult has no purpose any more |
| **Another guardian gets the dates from now on** | An email that was prepared before doesn't go to either of them. Staff send again (0150 §3) |
| **The guardian leaves People** | The agreement has ended with that record. As when it is taken back |
| **They stop serving** | The agreement is deleted when the last month that showed the name has ended, and their record in People with it, if the church keeps nothing else about them |

**After a restore** the old agreement would be there again, and the name with it. 0155 §11 has the rule, and here it means: an agreement that has
ended since the backup stays ended. Whoever's settings changed since then has the narrowest ones until the office has looked. If the copy of the
history can't show what changed, every agreement waits for the office.

The guardian can see, correct and have deleted what they agreed to. 0157 says how. They don't get what another guardian said.

### 13. What this can't promise

- **That nobody can tell who is young.** Whoever serves beside Theo knows him. Whoever has the whole database can work some of it out from times and
  numbers (0156 §3). What is promised is that no roster, email, page, printout or module says it. **One hint stays.** Whoever reads their own history
  can see "Opened with the link sent to Naomi Fields" (0171 §8). If she serves nowhere, they may guess why she gets the roster. It can't be left out,
  because the history must not say something untrue, and she is told before she agrees.
- **It doesn't check that two adults are there, or anybody's background check.** Roster can't, because it doesn't know who is young. The church's own
  rules for that go on until the safeguarding design is taken up, and the page *Young volunteers* says so.
- **What was printed or sent stays where it is.**
- **That the office answers the question in §5 rightly.** Ekklesia asks. It can't know.

## What has to be shown

- **Two made-up people in one ministry, one of them young, with the same settings.** Every answer to Roster, every entry of an opening, every error,
  email, page and printout is the same except for the name. The same for "can't be reached" and "Ask the church office".
- An agreement is taken back between preparing and sending: no email with the name leaves, neither the guardian's nor another's.
- Searching the whole church for the exact name finds nobody, with the same words, the same entry and the same "there are more" as for a name that
  doesn't exist. The same with a setting that can't be opened.
- The guardian's record is deleted: the name is gone from every view, past months included.
- A backup from before an agreement ended is restored: no view and no email shows the name. The same without the history's copy.
- Another module, which doesn't declare the value, asks for Theo, for an adult who can't be found, and for an id that doesn't exist: the same answer
  three times.
- Theo is entered a second time: the check says that somebody may be there, and nothing in it differs from an adult who can't be found.
- The clock passes the 18th birthday: the next email doesn't go to the guardian, and nothing else shows the name in more places.
- A copy of the database, with 0156's test that follows every equal value: it finds nobody who is young, no guardian of anybody, and nobody who has a
  limit. No entry, error or explanation of access names `people.limited.plan` beside a person.
- The guardian, somebody of the guardian's household, and an Account without a link to a person try to record an agreement: each is refused.
- For every refusal of §6 there is a manifest that Core refuses, with a message that names the place. A task with a way out that has no setting is
  refused, for a class with adults only as well.
- A printed roster, a PDF and an email about people with every combination of the settings, compared with a plain list.
- A module with ministries is removed and comes back, and a ministry is deleted: no agreement holds for another ministry.

## Consequences

- A church can put its real roster into Ekklesia, with everybody who serves, in the first release in which it may.
- Every church gets something for adults too: somebody can ask that their name isn't printed, and it holds everywhere.
- Every roster page asks People for the names, and People opens two values for each person instead of one. Both are under the same key.
- The history keeps more: about ten years of roster openings instead of three. For an ordinary church that was estimated at 7 GB in all.
- A list of the whole church as a file, or names on a device, needs a setting of its own first, for everybody. Whoever builds it adds that.
- Whoever builds a module that plans people has to use these calls. That is a contract of People's, and its first release has it.
- `"serving"` is one more value that a module author has to understand. The template doesn't use it.

## Alternatives

- **Wait for the safeguarding design.** Rejected by the maintainer: churches would enter young people as adults meanwhile.
- **Allow `children: true` for Roster alone.** Rejected: Core would then refuse nothing of what §6 lists, and the next module would ask for it too.
- **A record class of their own for young people's names.** The first draft. Rejected: Roster would learn who is young (§2).
- **A mark "young" on the person, which Roster respects.** Rejected: then it stands in every answer, and each module decides what it means.
- **Initials, or "a young volunteer", instead of the name.** Rejected: it says that somebody is young, to everybody who reads it.
- **Limits only for young people.** Rejected: a limit would then mean "young".
- **Record who shouldn't learn it, and leave out only that person.** Rejected for now: it is information about them, and needs 0155 §9's restriction.
  It belongs to the safeguarding design's contact restrictions.
- **Let a parent record the agreement for their own child,** because in a small church the one who plans often is the parent. Rejected: nobody else
  would then have heard what was agreed to.
- **Leave the public roster out of this whole plan, or decide it here on the side.** Rejected, both: people rely on it, and on a page that anybody can
  open anybody could read where a child is, and when. It gets a decision of its own before real use (§6).
- **Send the dates to the young person as well.** Rejected: messages to children wait for their own rules.
- **Three years for these entries, as for other ordinary information.** Rejected by the maintainer.
