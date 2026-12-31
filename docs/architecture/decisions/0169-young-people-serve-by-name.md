# 0169: Young people can serve by name, and the roster never says who is young

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built.
- Date: 2026-12-30
- Records the maintainer's directions of 2026-12-30 (UTC):
  - **04:42:** a church has young people who serve beside adults. They have to be on the roster by name before a church uses it, without waiting for
    the whole safeguarding design, and without weakening privacy. Being in People, being on a team, being on a date, having an Account, getting
    messages, and being named on a roster stay apart;
  - **07:00:** the design is approved: this decision, which of the conditions for real use apply (§11), real use from 0.2.23 on, and ten years for
    every entry that names people on a roster (§10);
  - **12:53:** many people look the roster up on their church's website and in its app during the month. That has to stay, and may get better (§6);
  - **13:27:** a parent can answer for their child through a link in an email that works for about a week, and everybody else can choose for
    themselves in the same way (§3, §5);
  - **14:06:** the revised design is approved, the guardian's answers by link included, with the conditions of 0171 §7a: the mailbox is checked first,
    answers are never shown again, every step is on record, and the security review and the safeguarding conditions stay (§11);
  - **14:41:** the email with a guardian's questions keeps the young person's first name and the team, as in the approved picture, before the code
    (§5);
  - **2026-12-31, 17:38:** other modules, such as emails, will use a church's ministries, and perhaps its teams. **That teams belong to People (§8) is
    proposed for this.** The maintainer hasn't confirmed it yet.
- **"Team" here is what the approved pictures call a ministry:** those who serve together, such as Media. A ministry with leaders, people and a
  calendar of its own is something else, and gets a decision of its own.
- §3, §5 and §6 amended by [0174](0174-a-published-roster-can-have-a-public-page.md) (2026-12-30), once it is built: a setting *on the website*, and a
  guardian's yes for exactly that.
- **Amends,** for young people who serve and for nothing else about children, each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0078](0078-protected-content-and-emergency-access.md) §1, §11 | The name, team, duty and time of a young person who serves are `personal`, like an adult's. Whatever says that they are young stays `sensitive` (§2) |
  | [0081](0081-encryption-keys-deletion-and-retention.md) §8 | "Guardian of" is a link that stands readable there. Here it is sealed, under a key of its own record (§2) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §10 | Entries that name people on a roster stay for 10 years, for everybody (§10) |
  | [0080](0080-security-audit.md) §9 | The same entries are redacted for whoever reads the audit without the permission for protected ones, for everybody (§10) |
  | [0156](0156-modules-say-what-they-know-about-people.md) §2, §3, §4, §8 | `children: true` stays refused now that the safeguarding design is accepted, until a decision that builds a part of it (§3). `children` gets a third value, `"serving"`, and with it a way out needs a setting (§6). Core's search may cover such records if it leaves out whoever isn't to be found (§7). The review shows it |
  | The [privacy plan](../privacy/implementation-plan.md)'s gate D | A row of its own for young people who serve (§11) |
  | The approved design of People | "Adults only" becomes adults, and young people who serve. People also keeps the teams (§8) |
  | The approved design of Roster | Teams, and who is on them, move to People. Its pages stay as they are (§8) |
  | The [roadmap](../../product/ROADMAP.md) §3.4 | People owns teams, not Scheduling |

- [0150](0150-what-a-message-is-for-decides-how-it-may-be-sent.md) is still proposed. What this needs from its §3 and §7 is in §9, and is written into
  it before it is accepted.
- **Leaves unchanged:** everything else about children. The safeguarding design ([DESIGN](../../product/DESIGN.md) §20A,
  [0119](0119-church-configured-safeguarding-rules.md)) was accepted on 2026-12-31, after this was written, and nothing of it is built. So `children:
  true` stays refused until a decision that builds a part of that design allows it for that part. This one doesn't need it, and fits it: authorities
  are recorded one by one, by the office, and living together proves nothing there either.

## Context

In many churches somebody of thirteen runs a camera or helps at the door. Their name stands on the printed roster today, between the adults'. With
0156 as it is, a module can't hold them at all: records about children are refused. The safeguarding design is about much more: Accounts for children,
messages, check-in, custody, incidents. Building it will take its time.

Without a decision a church would have two bad ways. It could enter young people as if they were adults, so that nothing protects them and nobody
notices. Or it could keep them off the roster, so that the roster is wrong. Both are worse than a narrow rule.

**The narrow case is really narrow.** What is needed is a name, a team, a duty and a date. Not an address, not an allergy, not who may collect
somebody. But a roster also says where a child is, and when. So who may read the name is the question, and who decides that.

The example in this text is Theo Fields, 13, and his mother Naomi. Both are made up.

## Decision

### 1. Six things that stay apart

None of them brings another with it.

| Theo … | Who decides | What it doesn't bring |
| --- | --- | --- |
| is in People | The church office, with a permission only for this (§5) | Nobody finds him by searching the church. He is on no team |
| is on a team | His guardian agrees to that team (§5), then its leader adds him | No dates yet |
| gets a date | Whoever plans that team and may plan young volunteers | No Account, and no message to him |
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
| **On which teams** they may serve: in any, or in those named, 20 at most | Any | None. Then the ones agreed to |
| **Who may plan them:** whoever plans the team, or only whom the office has given the permission for it (§5) | Whoever plans | Only them |
| **Found in the whole church:** by searching, and in every list, picker and file that covers the whole church, in People too | Yes | No, and it stays so while the agreement holds |
| **The name appears** to whoever reads that team's roster in the Dashboard | Yes | Yes. This belongs to the agreement for the team. With a yes to the safety question of §5, no |
| **… in the email,** which means to everybody who gets it, also those who serve with them, and on the page that the email leads to (0171), which also shows later changes | Yes | No |
| **… on paper,** and in a PDF (0172) | Yes | No |

- **Whoever plans the team always sees the name.** Otherwise nobody could plan.
- **Any adult can have any of these limits,** for a reason or none, such as "please don't print my name". This is what keeps a limit from meaning
  "young". If only young people had limits, a limit would say it.
- **Everybody chooses for themselves where their name appears.** Whoever serves gets one email the first time, with a link to their own choices (0171
  §7). It works for seven days and needs no Account. Whoever does nothing keeps the usual. Staff can set each limit in People too, and don't ask why.
  A choice moves only inside what the church allows, here and for how much of the roster somebody gets by email (0171 §7).
- **What staff have limited, only staff lift.** What somebody chose and what staff have set are kept apart, and the narrower of the two holds. A link
  changes only the first. Otherwise somebody who reads another person's mailbox could show where that person is.
- **Each change is on record,** for everybody: who or which link, when, and that where the name appears was changed. People keeps beside the settings,
  sealed like them, what it was and what it became, and not by whose link. It ends with the entry about it, and goes with the person. For a young
  person the entry is the sealed agreement's (0171 §7a), so that no ordinary one names the guardian.
- **A new way out is "no" until somebody agrees to it,** for everybody who has a limit. That holds when a module or a release adds one.
- **An update, an import, or a merge of two records never widens a setting.** Where two records differ, the narrower one stays.

### 4. What a module that plans gets to know

A module asks People by calls that Core passes on. People gets from Core who asks, which module, and what the names are for: to show, for a message,
or to print (0153 §8, the task's effect in 0156 §2). The module fills in none of that. Whether a page is for planning or only for reading is the
module's word.

| Question | Answer |
| --- | --- |
| The names for these person ids, here, and for a date to come with the team | For each the name, or that it may not appear here. The module then writes **"Covered"**, as for a spot that somebody does who isn't named at all. Or that they aren't on this team any more. Then the spot is open (§8) |
| May these people serve on this team? | "Yes", or **"Ask the church office"**. It looks at who asks |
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

### 5. What the office records, and what a guardian answers

A page of People's, *Young volunteers*, with two permissions of level `sensitive`, `people.young-volunteers.read` and `.write`. It is the only place
that says who is young.

**The office begins.** It records:

1. **The young person was asked and wants to.** A no counts, and then nothing is sent and there is no agreement.
2. **Which teams** it is about.
3. **Who the guardian is, and that the address in People is this guardian's own.** That is *confirmed by* whoever records it. Ekklesia can't check
   either of the two. Nobody can put themselves on this list, on a page or through a link. **The confirmation belongs to this address.** When it
   changes, nothing about the young person goes to the new one, no dates, no link and no code, until somebody with `people.young-volunteers.write` has
   confirmed that one too.

**Then the guardian answers,** through a link in an email *(the maintainer, 2026-12-30, 13:27)* or in person, and then the office enters it. The
church can switch the link off (0171 §11). The questions are the same. Each has a name, and this text means them by it:

| Name | Question | Before the answer |
| --- | --- | --- |
| **Who she is** | "Are you Naomi Fields, and do you answer for Theo as his parent or guardian?" This comes before the others, and by itself | Open. With "No, this isn't for me" the link ends, nothing more is shown, and the office reads that the address is wrong |
| **Permission to serve** | "May Theo serve in Media?" For each team | Open. Without a yes there is no agreement, and nobody can plan him |
| **The safety question** | "Is there anyone who shouldn't learn when Theo serves?" | Open. Nothing is saved without an answer to it |
| **Where his name appears** | "Who may see his name?" Everyone who gets the email, with the page it leads to, and the printed roster, each by itself | No |
| **His date of birth** | She gives it with her answers, or the office adds it | Without it the agreement doesn't begin, because nobody would know when it ends (§12) |

- **Before the answer the guardian reads what it means:** his dates come to this address; what is printed or sent can't be called back; which company
  carries the email; and that others may guess why she gets the roster (§13). Beside the safety question stands: "The church office reads this. With a
  yes, we call you. If you ever said yes here, we call you before his name appears." So she can call somebody else, if it is about somebody who works
  there. No page or document says that a yes through a link is valid by law.
- **Two authorities, recorded apart:** agreeing that he serves, and getting his dates. A guardian can have one without the other, and two guardians
  can have one each. The office records which. The questions go only to the one whose agreement it is. If another guardian says no, the office ends
  the agreement. Ekklesia doesn't decide who is right.
- **Permission to serve and the safety question don't depend on each other.** Every combination counts by itself:

  | | Safety question: no | Safety question: yes |
  | --- | --- | --- |
  | **Permission: yes** | He can be planned, and his name is where she allowed it | He can be planned. Only those who plan that team see the name, and everyone else reads "Covered", whatever she chose under *where his name appears*. The office calls her |
  | **Permission: no** | There is no agreement, and nobody can plan him | The same, and the office calls her |

- **With a yes to the safety question, who it is, and why, isn't recorded.** It would be information about that person, in their own history too, and
  needs what isn't built (0155 §9). So the office is told to call the guardian, and makes sure itself that this person doesn't plan there.
- **The office hears that there is an answer,** never which: "There is something new on *Young volunteers*", in the same words each time.
- **Without an answer** the office sends the link again or asks in person. After a no it sees the no. Neither stays for long: until she says yes, this
  is information about a child that no guardian has agreed to. **It is deleted 30 days after the last email or the no, and at the latest 90 days after
  it was recorded, whatever was sent since.** Theo's record in People goes with it, and Naomi's too, each if the church keeps nothing else about them.

**The link** is the one exception of 0171 §7a: nothing else may take in `sensitive` answers through a link. **Core has the link** (making, checking
and ending it, and the entries), **People has the agreement** (the questions, the sealed answers, who may open them, and what follows), **and Roster
learns only the answers of §4.**

- **It works for seven days.** In that time she can answer again. Later, "Change your choices" in every roster email sends a new one, always to the
  address that People has.
- **A six-digit code comes before anything about Theo,** shown or asked. It counts for 30 minutes (0171 §7a). The email itself has his first name, the
  team and the question. It doesn't say his age. That she is asked for him, anybody who reads this email can see.
- **Nothing that was answered is shown again,** not on the page, not in an email. The page says "Your answers are saved", in the same words for every
  answer, and answering again begins empty. Somebody else may read that mailbox, and it may be the very person who shouldn't learn it.
- **What she answered she can change,** also what the office entered for her. What the office has limited on its own stays. The page has the same
  sentence as everybody's: "If the church has limited something, it stays. Ask the office" (0171 §7). It never says whether there is something.
- **A yes to the safety question ends only when the office has talked to her.** If another answer comes through a link meanwhile, it is saved, the
  page says what it always says, and the name stays hidden. A no to serving in between doesn't end it either, nor that the answers are deleted: his
  settings of §3 stay closed as long as he is in People, and only the office opens them.
- **A second email confirms each answer,** always in the same words: that answers were saved, when, and whom to call if that wasn't her.
- **What is kept,** in the sealed record: the words that were asked, in their version, the answers, when, and whether it was through the link or in
  person. An answer that replaces another doesn't erase it. The history says "agreed", "didn't agree", "changed", "taken back" or "ended", with when
  and "with the link sent to Naomi Fields" (0171 §8), and never that it was Naomi. The email with the questions and the page say that she answers for
  him, so each has its own entry first, about both of them (0171 §7a). None of these is saved without its entry, and the entries stay when the record
  is deleted (§10).

**Who may begin it, send it, or enter answers given in person.** Whoever does is neither the guardian nor in the guardian's household. People
compares, and refuses. So their Account has to be linked to their own record in People, which People can do before the first real agreement (ROADMAP
Stage 4). They confirm that they don't live with the young person either. This is a rule of the page, not a second approval: no keyholder is asked
(0162 §3).

**Who may plan them:** whoever holds `people.limited.plan`, "Plan people whom the office has to be asked about", **and** the module's own permission
to plan that team. It is an ordinary permission, it opens nothing on the page above, and an adult can have this limit too. So its name doesn't say
"young", and **that it was needed stands in no entry, no error and no answer.** It belongs to People and not to Roster, or Roster would have to know
for whom it needs it.

An administrator has none of the three by being one (0154 §5).

### 6. What the manifest says, and what Core refuses

A record class says `"children": "serving"` instead of `false`. It means: records here can be about a young person who serves, and the module keeps to
this decision. People's `person` says it, its class for who is on a team, its sealed class of §2, and Roster's class for who serves when.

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

What a hit says about the setting is true of everybody who was found, so the entry doesn't name it. A picker for one team isn't this search. It opens
the names of that team's people, by §4.

**One exception, for one mistake.** Somebody in the office doesn't find Theo and enters him again, as an adult without any limit. So the check for
duplicates does see him. It says to whoever may enter people: "Somebody with this name may be here already. Ask whoever looks after the settings." An
adult who can't be found gets the same words. They say that somebody is there, and not why.

### 8. Teams belong to People

People has to know on which teams somebody may serve. Other modules will use teams too, such as an email to one. So a team is People's, and Roster
builds on it.

| | Keeps |
| --- | --- |
| **People** | What a team is called, their order, whether one is still in use, and who is on it |
| **Roster** | A team's positions, the events it serves at, how often somebody would like to serve, the turns, and the months |

- **A role can be for one team,** in both modules together. `people.team` is a scope type of People's (0076 §2), and Roster needs People anyway, so
  Roster's permissions can be held at it. Roster has no scope type of its own.
- **Who changes a team is People's to decide.** `people.teams.read` and `people.teams.write` can be held for one team or for all, and only whoever has
  *write* searches the whole church (§7). A young person comes onto a team only with a guardian's yes for it. Otherwise the answer is "Ask the church
  office", as for anybody with a limit.
- **Roster's page of a team shows both parts.** It asks People who is on the team, and hands on a change. People checks the permission of whoever
  asks, and saves the change with its entry (0155 §2).
- **Leaving a team counts at once, everywhere.** From the transaction in which People takes somebody off a team, or holds that back (0177 §3), nobody
  can plan or publish them there, and their dates to come are open spots: in Roster, in every email that hasn't left (§9), on the pages behind links
  (0171), and in every other way out. Roster asks People each time, and what it holds itself never decides. Without an answer nobody is planned, sent
  or shown.
- **Cleaning up comes later, and nothing depends on it.** Roster deletes the turns and wishes that it still holds about them when it next asks, and
  within a day at the latest. Past months stay when somebody just leaves (§10). When a guardian takes an agreement back, or a limit gets tighter, the
  name goes from them too (§12).
- **Who is on a team is told only for somebody who holds `people.teams.read` for that team,** and only to a module that declares `"serving"` (§6).
  Both are needed, so whoever plans a team holds that one too, in the same role (0076 §3). That somebody may see what the team is called isn't enough,
  nor is a permission of Roster's. The answer is ids: the names come by §4, with each person's limits, and planning takes its own permissions (§5). A
  roster is read without that list, by the names of those who are on it.
- **Every other module gets three things at most:**
  - what a team is called, for whoever may see it (0095's labels);
  - whether the person who is signed in is on it;
  - a message to everybody on it, by People's handles (0150 §3). The module learns how many can be reached, and never who. A young person counts as
    somebody who can't be reached, and nothing goes to the guardian: she agreed to dates, not to other messages.
- **A team that is no longer used, or is deleted, counts as if everybody had left it,** at the same moment. Deleting also ends the agreements for it,
  in the same transaction, and they move to no other. **A deleted team is gone from past months too, for everybody:** if only Theo's name went from
  them, that would say who is young. The page says so before somebody deletes one, and offers "no longer used" instead. A new one with the same name
  is another team.
- **If Roster is removed,** People keeps the teams and the agreements. Nobody is planned meanwhile, and an agreement ends as §12 says.
- **A group whose list says something sensitive isn't a team,** such as a recovery group. That somebody is on a team is `personal`, and the roster
  shows it anyway. The other needs a sealed link (0156 §3), and the page for a new team says so.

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
  leaves. If somebody has left a team, none leaves that has them on a date to come there. The text isn't changed at that point: staff send again, and
  then the name is missing.
- **What an email holds is recorded before it leaves, and the address it goes to in an entry of its own** (0150 §4). So no entry says that Theo's
  dates went to Naomi.
- **What the guardian can answer** through the link in that email, 0171 says.
- **The email with the questions of §5** goes the same way, before there is an agreement: People makes the handle for the guardian whom the office has
  recorded, and sends it itself. Roster learns nothing of it. It is a service message (0150 §1), so a guardian who wants no emails from the church is
  asked in person. It is always an email of its own, for one young person.

0150 §7 says "nothing about a child". It gets one exception: the name, team, duty and time of a young person who serves, for the audience the setting
allows, and for the guardian their own dates and the questions of §5. **It also says "never a `sensitive` value".** The email with the questions says
by itself that whoever gets it answers for a young person, and that is one. It is the only such email: from People alone, in fixed words, with his
first name and the team and nothing else about him, and with an entry that says so before it leaves (0171 §7a).

### 10. How long, and who sees the history

- **Entries that name people on a roster stay for 10 years, for everybody** *(the maintainer, 2026-12-30)*. As `sensitive` they would have had ten
  years, and as `personal` three. A lower class never shortens the history without the maintainer's own yes (0162 §3), and a longer period only for
  young people would say who is young.
- **Nor does the lower class open the audit wider** (0162 §3). As `sensitive` these entries would have been redacted for administrators without the
  permission for protected ones (0080 §9), and so they are, for everybody. Such a reader sees that something was opened, when, by whom and how it
  ended. They don't see who was on it, which roster it was, nor with which permission. In their own history people read about themselves as before
  (0155 §8).
- **How:** Roster's kind for who serves when, and People's kinds for who is on a team and for the settings of §3, each say that their entries are
  treated like those about `sensitive` information. That is one mark for both, the ten years and the redaction (0162 §3, §13). Whenever People gives
  out names for a roster it also says whether each may appear, so a kind with the mark is always there, for everybody.
- **An entry has one period** (0157 §12). If the same step opens something that is kept for three years, that is an entry of its own, and the one of
  ten years still names everybody who was on the roster. **Every entry of a task that may open a kind with the mark is redacted,** whatever it opened
  this time (0157 §12), so the shorter one too. Otherwise it would show for three years what the other hides.
- **What stands in the sealed class** has ten years anyway.
- **Nobody gets a young person's history by themselves,** a guardian neither (0155 §8). In the audit the entries about their dates look like
  everybody's. Those that say who a guardian is are protected (0171 §8).

### 11. Before real use

Gate D of the privacy plan has conditions for "anything about children". For this case:

| Condition | Here | Why |
| --- | --- | --- |
| Somebody independent is named (0154 §5) | **Stays** | The sealed class is `sensitive` |
| Somebody who knows the law of the place has looked first (0166) | **Stays** | The church's insurer or denomination can be that. They also say whether a guardian's yes through a link is enough there. If not, the church switches it off and asks in person |
| Every use of a `sensitive` permission is recorded and shown (tasks 41, 42) | **Stays** | Comes with 0.2.23 |
| The independent security test, before anybody real (0160) | **Stays** | It looks at a guardian's link by name (0171 §7a), and what it finds about it is closed first |
| The safeguarding design is accepted (DESIGN §20A, 0119) | **Holds** since 2026-12-31. What that design still has to build isn't needed here: this decision stands in for it | For this case and nothing else |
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
| **The guardian takes it back,** through a new link or by telling the office, or the young person doesn't want to any more | At once, before any place outside the server has it (0177 §3): no roster, page or new email shows the name, past months included. Their next dates open up, and whoever plans sees an open spot. Pages behind links show nothing more at the next tap |
| **A team or a place for the name is taken back** | The same, for that one. With a team, People also takes them off it |
| **Somebody leaves a team, or it is deleted or no longer used** | At once their dates to come on it are open spots, everywhere (§8). Past months stay as they were, but a deleted team is gone from them too (§8). It is the same for everybody |
| **They turn 18** | What the guardian may do has ended: People looks at the date of birth each time it opens the agreement, and no job has to run on a birthday. **The settings stay as they are until the person decides.** A date never makes somebody more visible. The office's page says who has turned 18. The sealed record is deleted once the person has decided, and a year after the birthday at the latest: a guardian's yes about an adult has no purpose any more |
| **The guardian's address changes** | Nothing about the young person goes to the new one until the office has confirmed it (§5). Until then the guardian "can't be reached" for this |
| **Another guardian gets the dates from now on** | An email that was prepared before doesn't go to either of them. Staff send again (0150 §3) |
| **The guardian leaves People** | The agreement has ended with that record. As when it is taken back |
| **Somebody asks for him to be deleted, and calls it off** (0157 §5) | His record comes back. The agreement doesn't: the guardian answers again. The same when it was her own record. If the office had deleted one of them by mistake and brings it back, the agreement counts as before, but for what was taken back |
| **They stop serving** | The agreement is deleted when the last month that showed the name has ended, and their record in People with it, if the church keeps nothing else about them |

**After a restore** the old agreement would be there again, and the name with it. So an agreement that has ended since the backup stays ended, a
setting that became narrower stays narrow, and whoever was taken off a team, or was on one that was deleted or no longer used, isn't on it again. All
three are on the list of what is taken back again (0167 §11, 0177 §1), from the release that brings them. **For everything else it counts whether the
restore has all that was confirmed.** That nobody knows of a change doesn't show it (0155 §11). [0177](0177-a-withdrawal-outlives-the-server.md) says
how a restore finds that out by itself:

| | Agreements, and the settings of §3 |
| --- | --- |
| **All that was confirmed is back,** for example after a broken disk | They count as they were confirmed last, less what was taken back. Nobody is asked anything, but for a guardian whose last answer the database doesn't have (0171 §7a). One thing can be missing: what was only held back and never confirmed. That was decided by the maintainer on 2026-12-31 (below) |
| **In part:** everything up to a last sign, and nothing after it, for example after a fire | Anybody could have changed something in the last minute. So nothing about anybody is shown before they have answered, their name neither, and each agreement waits (below) |
| **Uncertain** | The same. Nothing is taken over from before, and each thing is given anew (0177 §5) |

- **What was never confirmed can be lost with a broken disk,** a guardian's no too, and then the earlier yes counts again. Whoever had asked has read
  that it isn't confirmed. After such a restore everybody reads for 30 days: "If you asked for something and got no confirmation, please ask again"
  (0177 §5). Whoever serves without an Account reads it on each page behind a link. If the old disk can still be read, nothing is missing, and nobody
  reads it.
- **After anything worse an agreement counts again with both:** the guardian's own answer, through a contact that was hers before, and the office,
  which confirms by name who the guardian is and the address (§5). Neither is enough alone. The office talks to her first, because what is missing can
  have been a yes to the safety question.
- **Everybody who serves answers for themselves,** on the recovery's own page with their things, their settings among them (0177 §5). They get there
  with a code to a contact that has long been theirs, or are recognised at the church (0157 §2). A link from a roster email or to one's choices (0171)
  isn't enough for it. No member of staff can answer for them. What staff have limited stays.
- **Until then the roster has a gap there,** for whoever plans too, in emails and on paper alike, and says nothing about whose it was. The date stays
  theirs, and they get no new one. It is the same for everybody who hasn't answered, so the waiting doesn't say who is young.
- **If all that is known is that she answered again** (0171 §7a), it can have been a no. Then his name is shown nowhere until both have spoken, also
  after a restore that has everything else. An adult who is held back (0157 §5) reads the same.
- **No day that passes and no confirmation shortens it.** Until 0177 is built, whatever the history's copy can't show is treated as uncertain.

The guardian can see, correct and have deleted what they agreed to. 0157 says how. The link never shows it. If they want to see it, they ask the
church, and are recognised as everybody is who asks for their own. They don't get what another guardian said.

### 13. What this can't promise

- **That nobody can tell who is young.** Whoever serves beside Theo knows him. Whoever has the whole database can work some of it out from times and
  numbers (0156 §3). What is promised is that no roster, email, page, printout or module says it. **One hint stays.** Whoever reads their own history
  can see "Opened with the link sent to Naomi Fields" (0171 §8). If she serves nowhere, they may guess why she gets the roster. It can't be left out,
  because the history must not say something untrue, and she is told before she agrees.
- **The name of a position can say it.** "Junior helper" says "young" beside any name, and Ekklesia can't recognise that. The page *Young volunteers*
  says so, and asks the office to look at the teams it is about.
- **It doesn't check that two adults are there, or anybody's background check.** Roster can't, because it doesn't know who is young. The church's own
  rules for that go on until the safeguarding design is taken up, and the page *Young volunteers* says so.
- **What was printed or sent stays where it is.**
- **That it was the guardian who answered.** A link shows that somebody could open that mailbox, and that can be the young person too. The code keeps
  out whoever only has the forwarded email, and the question *who she is* the honest stranger whose address was typed by mistake. Whoever runs the
  church's mail can read both, the link and the code. The email that confirms goes to the same mailbox. Whoever wants to be surer asks in person.
- **That the question about somebody who shouldn't learn it is answered rightly.** Ekklesia asks. It can't know.

## What has to be shown

- **Two made-up people on one team, one of them young, with the same settings.** Every answer to Roster, every entry of an opening, every error,
  email, page and printout is the same except for the name. The same for "can't be reached" and "Ask the church office".
- An agreement is taken back between preparing and sending: no email with the name leaves, neither the guardian's nor another's.
- Searching the whole church for the exact name finds nobody, with the same words, the same entry and the same "there are more" as for a name that
  doesn't exist. The same with a setting that can't be opened.
- The guardian's record is deleted: the name is gone from every view, past months included.
- A backup from before an agreement ended is restored: no view and no email shows the name. **Each row of §12's table about a restore:** where all
  that was confirmed is back, nobody is asked, and the other agreements go on. If a no was only held back and is lost with the disk, the yes from
  before counts, and the guardian's next page has the sentence about asking again, in the same words as everybody's. Otherwise nobody's name is
  anywhere before they have answered, and staff who try to answer for them are refused, as is somebody who has only an ordinary link. The guardian
  answers alone, the office confirms alone, and a year goes by: none of these opens an agreement. Whoever plans can't tell a young person whose
  agreement waits from an adult who hasn't answered.
- A deletion that the guardian asked for is called off: the record is there, and the name isn't, until she has answered again.
- Another module, which doesn't declare the value, asks for Theo, for an adult who can't be found, and for an id that doesn't exist: the same answer
  three times.
- Theo is entered a second time: the check says that somebody may be there, and nothing in it differs from an adult who can't be found.
- The clock passes the 18th birthday: the next email doesn't go to the guardian, and nothing else shows the name in more places.
- An administrator without the permission for protected entries looks in the audit at a roster with Theo on it and at one with adults only. Both read
  the same: no name, no month, no team, neither in the entry of ten years nor in one of three from the same opening. Both count as one there. A search
  for any of these people finds neither entry.
- A copy of the database, with 0156's test that follows every equal value: it finds nobody who is young, no guardian of anybody, and nobody who has a
  limit. No entry, error or explanation of access names `people.limited.plan` beside a person.
- The guardian, somebody of the guardian's household, and an Account without a link to a person try to begin an agreement, to send the link, and to
  enter answers: each is refused.
- **A guardian answers through the link,** with every combination of answers: the page, its errors and the email that confirms are the same each time.
  The page is opened again, on another device too, and an answer is given again: nothing shows what was answered before.
- **Permission and safety, each combination of the two:** yes and no, yes and yes, no and no, no and yes. Who can be planned follows the one, and who
  sees the name follows the other, in every email, page, printout and view. After a yes to the safety question the same link says no to it and yes to
  every place, and then no and yes to serving: the name stays hidden each time, until the office has recorded that it talked to her. The answers are
  deleted after 30 days, and it still does.
- Nobody answers, and the same with a no: Theo can't be planned, and after 30 days nothing of what the office recorded is left. The office sends again
  each week: after 90 days it is gone all the same.
- The guardian's address is changed by somebody without `people.young-volunteers.write`: no dates, no link and no code go to the new one.
- "No, this isn't for me": the link is dead, the team and the other questions were never shown, and the office reads that the address is wrong.
- An adult whose name staff have limited opens their own choices: no request through the link widens it, also one that isn't made by the page.
- For every refusal of §6 there is a manifest that Core refuses, with a message that names the place. A task with a way out that has no setting is
  refused, for a class with adults only as well.
- A printed roster, a PDF and an email about people with every combination of the settings, compared with a plain list.
- A team is deleted, and a new one gets its name: no agreement holds for it. Roster is removed and comes back: the agreements hold for the same teams
  as before, and for no other.
- A module that doesn't declare the value asks who is on a team: refused. It sends a message to that team: Theo and an adult without an address count
  alike, and nothing goes to Naomi.
- Whoever leads another team, whoever may only see what the team is called, and whoever has only Roster's permission for it: each tries to read who is
  on it and to add somebody, directly and through Roster's page. People refuses each time.
- **Somebody is taken off a team, and Roster hasn't asked or cleaned up since:** they can't be planned or published there, a prepared email with a
  date of theirs to come doesn't leave, and the page behind a link shows an open spot. The same when the team is no longer used or deleted, for
  everybody on it. A day later Roster holds nothing of them but past months, and of a deleted team nothing at all. Past months of such a team, one
  with Theo and one with adults only, look alike.
- A backup from before somebody was taken off a team, and one from before a team was deleted, is restored: they aren't on it, and no agreement for it
  holds.

## Consequences

- A church can put its real roster into Ekklesia, with everybody who serves, in the first release in which it may.
- Every church gets something for adults too: somebody can choose that their name isn't printed, and it holds everywhere.
- The office doesn't have to meet every parent. It still has to know who the parent is.
- Every roster page asks People for the names, and People opens two values for each person instead of one. Both are under the same key.
- The history keeps more: about ten years of roster openings instead of three. For an ordinary church that was estimated at 7 GB in all.
- A list of the whole church as a file, or names on a device, needs a setting of its own first, for everybody. Whoever builds it adds that.
- A team can be used without Roster, and Roster can be removed without losing the teams.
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
- **Teams in Roster,** which People would have known only by the scope's type and id. The first approved design. Changed by the maintainer: every
  other module would have had to ask Roster, also in a church that doesn't use it, and Core would have needed a list of places in which people serve.
- **A module of its own for teams.** Rejected: People needs them for the agreements, so it would have to depend on that module, and a church would
  have one more thing to install and update.
- **Ask every guardian in person.** The first approved design. Changed by the maintainer: a link is easier for everybody. In person stays as the other
  way.
- **Let people say themselves whose guardian they are.** Rejected: anybody could then answer for any child.
- **Let a parent begin or enter the agreement for their own child,** because in a small church the one who plans often is the parent. Rejected:
  somebody else has to know who the parent is. The parent answers through the link.
- **Leave the public roster out of this whole plan, or decide it here on the side.** Rejected, both: people rely on it, and on a page that anybody can
  open anybody could read where a child is, and when. It gets a decision of its own before real use (§6).
- **Send the dates to the young person as well.** Rejected: messages to children wait for their own rules.
- **Three years for these entries, as for other ordinary information.** Rejected by the maintainer.
