# 0150: What a message is for decides how it may be sent, and Core enforces it on every path

- Status: **Proposed.** The maintainer approved the direction and then the revised plan on 2026-12-27,
  with points for this ADR to settle: the recipient's handle and what changes after an approval (§3), one
  last check on every path (§4), and a real way to collect consent for texts (§5). It is accepted only by
  its own later approval, and nothing here is built before that.
- Date: 2026-12-27. **Revised on 2026-12-30, still Proposed,** for the first email a module will send:
  one email for people who share an address, what a personal link needs from People, and what a test holds
  (§3), and the entry that is saved before each email (§4).
- Records the maintainer's decisions of 2026-12-27: every path to the outside follows the platform's
  rules, also a module that sends without Communications; account security is not a label a module can
  pick; consent and opt-outs survive a change of provider; and Core gets no directory of the church
  through its delivery records. And of 2026-12-30, with the design of Roster's monthly email: people who
  share an address get one email with a part for each, and no module and no preview says who does.
- **Would amend, once accepted:**
  - [0074](0074-account-and-person-boundary.md), "What People owns and Core never stores", and
    [0075](0075-account-contracts-for-modules.md) §1. Both stay true: Core stores no address, number, or
    Person identifier. This adds what Core may hold instead (§3, §5) and that it may hold an address in
    memory while it sends.
  - [0081](0081-encryption-keys-deletion-and-retention.md) §12, "An email, push message, or display never
    carries a protected value". Taken literally, it forbids a volunteer's own name and assignments in an
    email to them. §7 below says which personal values a message may carry. And §8: the mark of someone
    who asked not to be contacted outlives the deletion of their record (§5).
  - [0080](0080-security-audit.md) §3: new actions (§6).
- **Needs beside it:** [0148](0148-messages-are-delivered-through-core-routes.md) (routes, states, queue).
- **Changes the approved People design,** where People itself fills in the address and sends. Here People
  answers Core's question for the address at the moment of sending, says which messages go to the same one,
  and gives a reference for a personal link (§3). People's own ADR records its part.
- Related: [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (openings are recorded, and when
  they stop), [0169](0169-young-people-serve-by-name.md) (young people who serve),
  [0171](0171-links-in-emails-without-an-account.md) (personal links);
  [0078](0078-protected-content-and-emergency-access.md) §6 and DESIGN §18.4 (safeguarding),
  [#300](https://github.com/ZayinSoftware/Ekklesia/issues/300) (roles with Read and Write).

## Context

Several modules will send: Roster its schedule, Communications a newsletter, Calendar a change to an
event. If each decides for itself whether someone may be written to, one of them will get it wrong, and
the church will write to somebody who asked it to stop.

Core is where every message passes. But Core knows no people. It must not learn who belongs to the
church by being the one that delivers.

A module could also call its newsletter an "account security message", because those reach everyone. The
rule has to make that impossible, not forbidden.

## Decision

### 1. Classes of messages

There are four, and Core's code holds the list:

| Class | For | Who can send it | What it may skip |
| --- | --- | --- | --- |
| **Account security** | Verification, password reset, invitation, a warning about one's own sign-in, and the warning mails of 0155 §11 | **Core only.** It is not in the module contract | The person's preferences. Nobody can switch off their own password reset |
| **Contact check** | The code that proves a number or address is someone's, or that somebody can still read the mailbox a personal link was sent to (ADR 0171) | The module that owns contact details, with Core's fixed text (ADR 0151). Core itself, for personal links and for the church's own contact (0148 §3) | Recorded consent, for that one message somebody just asked for |
| **Service** | Something the recipient takes part in or asked for: their own schedule, a change to an event they signed up for | A module, with an approved kind | Nothing |
| **Announcement** | What the church wants many to know: a newsletter, an invitation | A module, with an approved kind | Nothing |

**No class a module can choose skips an opt-out, a preference, a missing consent, a contact restriction,
or a limit.** So there is nothing to gain by choosing the wrong one. There is no "urgent" class: if a
church ever needs one, it is a decision of its own.

### 2. Kinds, senders, and who may send

- **A module declares its kinds of messages** in its manifest, each with a name people understand, a class,
  and which kinds of information about people its messages can hold, or none (0156): "Monthly schedule",
  service, names and duties. The review before installing shows them, and an update that adds one or changes it
  is asked about again.
- **In Settings → Email the owner sees every kind,** with its module, its sender, and how much was sent.
  The owner can switch a kind off, or treat a service kind as an announcement, never the other way round.
- **A sender is given to a module** by the owner (ADR 0148 §3).
- **Who may press Send is the module's own permission,** as Announcements and Calendar have one for
  publishing. Core records the Account that approved the message, or the standing rule the church switched
  on, and refuses a message without either.

### 3. Recipients: a handle, never a person

**The sending module works with people only through People,** by its public contract, and holds no
addresses. For each message People makes a **handle**. The module gives Core the handle, and at the moment
of sending Core asks People what it stands for, through functions People gives Core at `register`, as the
scope directory does (0095 §1).

| A handle | |
| --- | --- |
| What it is | A long random value without a meaning. Only People can tell what it stands for |
| When it is made | When the message is approved, for everyone it covers then. With a rule as its audience, people who are new get theirs when the rule is worked out before sending |
| What it is bound to | One person, one channel, one kind, one message by the module's key and its mailing (0148 §5), the module it was made for, and the address the person had at that moment |
| How long it is valid | Until the message's deadline. An approval that waits longer than 90 days needs new handles, and so a new look |
| What may be repeated | Core may ask again for **the same delivery,** as often as it tries. Nothing else |
| What is refused | A second delivery with it, by Core. Another module, kind, or channel, by People. "Send again" and "send it as a text instead" need a new one |
| When it ends | Core deletes it when the delivery leaves the queue. People deletes it when it is no longer valid |

- **Core names the module.** A capability isn't told which module calls it (0006), so a module can only
  say for itself whom a handle is for. When Core asks People, it passes the module it knows for certain,
  and People refuses a handle made for another. It passes `personal` (0148 §5) as well, for the table below.
- **People answers with the address, or says "don't"** with one of a few reasons: no address, address
  changed, asked not to, no consent, may not be contacted, no longer there. *May not be contacted* covers
  every safeguarding reason, and says no more than that to anyone. An unknown age is a reason too (DESIGN
  §18.4).
- **Core asks right before every submission, each repeat included.** An answer serves one try, within a
  minute, and is never kept. The address is in no table, log, error, or answer to the module.
- **No answer means not sent.** The message waits, until its deadline at most.
- **A handle isn't a directory.** Core can't list handles by person, compare two of them, or ask People
  about anyone it has no handle for.

**What changes between approval and sending.** A message was approved for a person at an address. If that
pair no longer holds, private content doesn't follow by itself:

| What happened | What Core gets, and does |
| --- | --- |
| Nothing | The address |
| The person has another address or number now | *Nothing personal in the message* (`personal: false`): the new one, where the person's choices allow it. *Personal content:* the new one only if the person confirmed it themselves. Otherwise "address changed" |
| Another phone number, for a text | As above, and only with consent recorded for **that** number |
| The address was removed, or now belongs to someone else | "Address changed". It never goes to the new holder |
| Several people share an address, as a household does | The address. That it is also someone else's isn't a change. In a mailing they get one email (below) |
| Consent or a preference was taken back, or the person may no longer be contacted | "Don't", from that moment |
| Somebody else gets the person's messages now, such as another guardian (ADR 0169) | "Address changed" |
| Two records of one person were merged | The address, if the remaining record has the same one. Otherwise as a changed address |
| The person was archived or deleted | "No longer there" |
| The person's **Account** was deactivated | No difference. An Account isn't a Person (0074), and Core passes nothing on about it |

"Address changed" is a reason that staff see. They look, and send again to those people with one action,
which makes new handles.

**A number or an address that got a new owner outside Ekklesia** can't be seen from here. Three things keep
the harm small: consent and confirmation are recorded with a date and belong to one number, not to the
person; a permanent failure marks the address (§5), and People then shows it as not working, until someone
has confirmed it again; and the new owner's STOP counts at once, for everyone's messages to that number.

**No duplicates.** One key makes one delivery (0148 §5), one handle serves one delivery, and Core repeats
nothing that may have gone out (0148 §6).

**People who share an address get one email,** with a part for each of them. A newsletter that is the same for
everybody arrives once.

- **People says so, not Core and not the module.** Core asks about one handle, as always. For a message of a
  mailing, People also names the other handles of that mailing that lead to the same address now, and answers
  for each of them. It gives the name to greet, and says which part is the reader's own. Core uses that for
  this one try and keeps it no longer than the address. It still compares nothing.
- **The sending module never learns it,** and neither do the staff who send it. For a young person whose dates go
  to their guardian, it would say who that is. What the module gets for them looks like everybody else's: a
  handle, or "can't be reached", and a result.
- **So the preview shows one person's part at a time** and greets that person, for everybody alike. It adds that
  people who share an address get one email.
- **Each part comes with two headings,** such as "Your January" and the person's name. Core takes the first when
  the part is the reader's own and the only one in the email, and the name otherwise. Every module hands over
  both, always, so it can't tell the cases apart.
- What joining does to the parts, their results, and Core's own records is in 0148 §6.

**A personal link outlives the handle.** The handle ends when the delivery leaves the queue, and the link in the
email works for longer (ADR 0171). So People gives Core a second reference with its answer, for this person,
this address, the module, and what the link is for. It ends with the link. Core asks People with it **each time
the link is used.** And People marks it as ended in the same transaction in which the person is deleted, the
address changes, or an agreement ends, through a function of Core's. So they are gone from the page at once. It is
no more a directory than a handle is. In a joined email each part has its own.

**Who the content is for.** Core can't check that a personal text belongs to the handle beside it: it
knows neither. The sending module makes a message and names its handle in one step, from the same
recipient, and Core seals the two together (0148 §5). Each sending module proves its half with a test.

The one other recipient is a staff member's own Account, for a test message to themselves. **It holds their own
details or a made-up person's, never somebody else's,** because it would put them into another mailbox. A link in
it opens an example. Accounts as recipients in general come with Notifications (Stage 10).

### 4. The check just before sending

There is one way out for a module's messages: the service of 0148 §5. So one check covers Communications,
Roster, and a module nobody has written yet. It runs before **every** submission, repeats included,
whatever was checked before:

| Check | Service and announcement | Contact check | Test to oneself | Account security |
| --- | --- | --- | --- | --- |
| 1. This installation may send (0148 §9), and the route is ready | Yes | Yes | Yes | Yes |
| 2. The module still runs, its kind is on, it still has the sender, and the contact and the links are as approved (0148 §3) | Yes | Yes | Yes | Core's own mail |
| 3. The deadline hasn't passed (0148 §7) | Yes | Sent at once or not at all | Yes | The link's own life |
| 4. The sending module says that the approval still holds (0148 §5) | Yes | No approval | No approval | No approval |
| 5. People says yes, with preferences, consent, and safeguarding as they are now | Yes | Yes, except consent. Not asked for the church's own contact, which is no person | The Account's own email | Doesn't depend on People |
| 6. The address carries no mark of Core's for this class (§5) | Yes | Yes | Yes | **A mark never stops it** |
| 7. No limit is reached | Yes | Its own (0151 §3) | Yes | Its own, never those of church mail (0148 §8) |
| 8. Openings aren't stopped (0155 §11), and this submission's entry is on disk (below) | Yes | Yes, except for the church's own contact | Yes | Goes on for a closed list, each with an entry of its own (below). Yes for an invitation |

- **A check can only take a recipient away or hold the message.** It never adds someone, and never changes
  the text. A question without an answer holds it, too.
- **Filling in isn't a check.** The greeting and a personal link go into the places that were approved for them,
  after all checks have passed. Setting parts for one address below one another changes none of them.
- **While openings are stopped, church mail waits,** until its deadline at most. Every email gives at least an
  address to an outside service, a newsletter too.
- **A mark doesn't stop account security,** because someone who unsubscribed from a newsletter must still
  be able to reset a password. Such mail leaves only when someone enters that address to sign in, to
  register, or to invite, or to warn its owner, and for the warning mails of 0155 §11.

**The entry comes first.** An email hands information about people to an outside service. So before each submission
Core saves who that is about, and waits until it is on disk, in the order of 0155 §2:

- **For what the message says,** the module hands over a cover with it, as 0155 §1 asks of every way out: whose
  information is in it, and which kinds. It is sealed with the content. A kind that the manifest doesn't declare,
  or a message without a cover, is refused at the handover.
- **For the recipient's address,** the cover comes with People's answer. It is an entry of its own, because one
  entry for both would say who a young person's guardian is.
- **Every part of a joined email has its own entry.** Exactly which parts are in it stands in the sealed record of
  the submission (0148 §6), saved before it as well. No entry names a delivery, or says which went together.
- **If an entry can't be saved, nothing is submitted.** The message waits.
- **It reads "Sent to", with the service's name** (0155 §7), and never "received". What became of the message is the
  delivery's state (0148 §6). A repeat has entries of its own.
- **A second entry says that nothing went out only where that is certain:** Core hadn't yet recorded that the
  submission begins, or the service answered that it didn't take it. If the process ended after that record and
  before an answer, nobody knows. Then the state is *We can't tell*, and no entry claims more.

**What goes on while openings are stopped** is what 0155 §11 names. For email that is a closed list in Core's code,
in Core's fixed words. It has two parts, each with its own type, fields, recipients and checks.

**First, signing in and one's own Account:** the link that confirms an address, the link to set a new password, and
the warnings about one's own sign-in, such as that the password was changed.

- **They hold only what belongs to this one Account or registration:** its address, the link and until when it
  works, when it was asked for, and the church's name. Nothing from People or another module, no other person's
  name, no text that somebody typed, and nothing `sensitive` or `safeguarding`. Their type has no field for it.
- **They have an entry too,** under that Account or registration, in the security audit: which of them, and
  "Sent to" with the service's name. If it can't be saved, the email doesn't leave.
- **Core looks again right before it submits one:** the Account or registration is still there and may use this link,
  the address is still its own, and the link still works.

**Second, the warning mails of 0155 §11,** that entries aren't being copied off the server. They are needed most once
openings have stopped, so they go on before the stop and after it.

- **They hold only** which warning it is, since when the oldest entry has waited, when openings stop or since when
  they have stopped, the church's name, the address of the page in Settings, and **the newest signed seal**: its
  number, its hash and its signature (0080 §6). Core reads the seal when it draws the mail, and it stands in every one,
  because 0155 §11 counts on it as an anchor outside the server. There is no name and no id of a person, not even the
  recipient's, nothing from a module, and no text that somebody typed. Their type has no field for it.
- **They go to exactly those whom 0155 §11 names for that warning:** the administrators, and from the one after 24
  hours on also those who may agree to access (0154 §5).
- **Core looks again right before it submits one, for each recipient:** this person is still one of those whom this
  warning is for, their Account is active, the address is still its own and confirmed, and the reason for the warning
  still holds. Whoever is no longer an administrator, or may no longer agree to access, gets nothing.
- **Each has its entry first,** in the security audit, under the Account it goes to: which warning, the seal's number,
  and "Sent to" with the service's name. If it can't be saved, the mail doesn't leave. The Overview and Doctor show
  the warning all the same.

**Nothing else is on the list.** Only a decision can add to it, and it names the fields, the recipients and the checks
in the same way. **An invitation is not on it:** it goes to somebody else, and can hold a personal message and what it
offers (0079 §3). While openings are stopped it isn't sent. Whoever invites is told, and sends it later. Nobody is
locked out by that.

### 5. Consent belongs to People, the opt-out mark to Core

**People keeps consent and preferences,** because they are about a person:

- For which channel and which kinds, for which number or address, when, and how it was given: a form on
  the web, on paper, spoken, by text, or imported. It keeps the words the person agreed to and who
  recorded it. This is also what carriers ask for when a church registers for texting.
- Nothing is overwritten. Taking consent back is a new entry.
- **Texts need recorded consent.** Having a number, having checked it (ADR 0151), or having it imported
  is not consent.
- **Consent for texts belongs to one number.** It ends when the number is taken from the person, and
  doesn't pass to their next number or to the next person with that number.

**Texting comes with a way to agree to it.** A church can't use texting that it has no consent for, so
the first release of texting (Stage 11A) has at least one practical way to collect consent that can be
shown to others. For the pilot church this is a **public form to sign up for texts:**

- **People owns the form and what it records:** the name and number typed, the exact words shown and their
  version, the kinds agreed to, when, and that it was this form. The words of an old version are kept as
  long as a consent refers to them.
- **It meets what carriers ask for.** Twilio wants to see a
  [form of its own, with the church's name, whose box isn't ticked beforehand](https://www.twilio.com/en-us/blog/insights/best-practices/improving-your-chances-of-toll-free-verification-approval),
  not hidden among other agreements. A reviewer must be able to
  [open it without signing in, and it has to work](https://www.twilio.com/docs/api/errors/30509).
- **So it opens before the first text can go out.** Sign-ups until then are kept as agreed, with the number
  not yet checked. The check by code (ADR 0151) follows once the church's number is registered.
- **Staff can record consent given on paper,** with the date and who recorded it. An installation without
  a public address has only this way, and the page says so. Spoken consent
  [isn't enough for promotion](https://www.twilio.com/en-us/blog/insights/best-practices/improving-your-chances-of-toll-free-verification-approval),
  and the page says that too.
- **The text route isn't *Ready* without a way to collect consent.** Its page leads there first, then to the
  registration.

Nothing of this is needed before Stage 11A, and it moves no stage.

**Core keeps a mark for an address that must not be written to,** because it has to work for every module
and every provider:

- It holds the channel, a token made from the address with a key (0081 §5), what it covers, the reason,
  and the time. No address, no name, no link to a person. The reason is one of: asked to stop, bounced
  for good, complained, blocked by the carrier.
- **Core sets it without having kept the address.** A report of the provider names the address, and the
  link for unsubscribing carries it, sealed so that only Core can read it.
- People can ask whether an address **it already holds** carries a mark, and shows it with the person's
  contact details. Core never lists marks.
- **What it covers:** STOP, a complaint and a permanent bounce cover every message on that channel. The
  unsubscribe link in a newsletter covers announcements, so that a volunteer who has had enough of the
  newsletter still gets the schedule. Its page also offers to stop everything. The choice of single
  kinds is a preference in People, not a mark.
- **It stays when the provider changes, and when the person's record is deleted.** That is why it is kept:
  so that the church doesn't write to them again. Because it can't be made again from anything else, its
  key isn't destroyed with a person's keys, and its backup goes with the other keys.
- A mark of someone who **asked** to stop is lifted only by that person: by START, or by consent they give
  again. Staff can lift a bounce after correcting the address.
- Where a provider's own list can be read (ADR 0148 §4), Core turns its entries into marks and keeps no
  addresses from it. When a provider has already answered STOP, Core doesn't answer again.

**Every announcement carries a working way to stop,** visible in the message and in the form that mail
programs show as their own button. It works without signing in. A service message carries a link to
choose what to receive. Core adds both, so no module can leave them out. The preview gets them from Core as
well, so what is approved already contains them. In a joined email that choice is for each person in it.

### 6. What Core records

| Recorded | Not recorded |
| --- | --- |
| Delivery id, mailing, module, kind, class, route, provider, sender, the states and their times to the minute, the reason, size or number of text segments, estimated cost | The address or number, a name, the person, the household, which messages went out as one (0148 §6), the subject, the text, whether the email was opened |

- **Who can connect it to a person:** only the sending module, which keeps "this delivery was for this
  person" with its own record and under its own permission. Core can't answer "what did this person get".
- **Who can see it:** the owner sees totals and problems in Settings → Email. A module sees its own
  deliveries.
- **The security audit** records what changes the rules: a route, a sender, the contact, the check and the owner's
  word that a mail service leaves messages alone (0148 §4), a kind switched, a limit, a message to many approved,
  and by whom. It holds counts, never recipients or text. Whose information went out is in the record of openings
  (§4), which doesn't say with which message.
- **How long:** a recommendation is below. After it, only counts for each day and kind stay.

### 7. What a message may contain

- **Personal details of the recipient,** and those that everyone in the message's audience may see in the
  module anyway, such as a team's schedule. The module that supplies a value decides that by its own
  permissions, for the staff member who prepares the message and for the recipient.
- **Never a `sensitive` or `safeguarding` value** (0078). The message says that there is something to
  read, and leads to it. One email is an exception, from People alone and in fixed words: the one that asks a
  guardian the questions of [0169](0169-young-people-serve-by-name.md) §5 (its §9, and 0171 §7a).
- **Nothing about a child** until the safeguarding design that DESIGN §18.4 asks for exists. 0169 §9 makes one
  exception, once it is built: the name, ministry, duty, and time of a young person who serves, for the audience
  that the church's setting allows, and for their guardian the young person's own dates and those questions.
- An email can be forwarded. That is why a personal link can be replaced and ended.

## What is approved, and what is not decided

**Approved by the maintainer:** rules on every path; account security outside the module contract;
consent and opt-outs kept across providers; the same last check on every path; a checked number is not
consent; no directory in Core; private content never follows a changed address in silence; a practical way to
collect consent in the first release of texting; two-way texts planned, not built. On 2026-12-30, with the Roster
design: one email for a shared address, a preview of one person at a time, and what a test holds.

**Not decided, with what is recommended:**

| Question | Recommended |
| --- | --- |
| How long delivery records stay | 13 months. The handle goes when the delivery leaves the queue |
| How long an approval may wait before its handles are made again | 90 days |
| When a person counts as having confirmed an address | They answered a check for that entry of their record (ADR 0151 §1), or changed it themselves while signed in. For People's design |
| Whether an old number is confirmed again before a personal text | Yes, after 18 months without a sign of life from it. US carriers give numbers to new people, and the caller [needs the new holder's consent](https://www.fcc.gov/reassigned-numbers-database) |
| Announcements by email: until someone says stop, or only after they agreed | The church chooses. Laws differ by country, and Ekklesia gives no legal advice |
| Someone who signs up on a public form and isn't in People | People keeps them as a contact waiting to be matched. For People's design |
| Who can see an opt-out reason | The staff who may see that person's contact details |
| How a church writes to people when People isn't installed | It can't at first, apart from tests |

## Consequences

- One place decides, and every module inherits it. A module that sends on its own is as safe as
  Communications.
- Without People, church mail has no recipients. Roster needs People already.
- Core can't tell a church whom it wrote to. That is on purpose. The module's history can.
- A module is trusted code (0084 §3). It could still misuse its kind, for example a newsletter sent as a
  schedule. The person still can stop it, the owner sees it by name, and nothing reaches anyone who opted
  out.

## How it would be proven

- A test sends from a module without Communications, once for each reason, and each time nothing leaves.
- Consent is taken back between approval and sending, and again between two tries: nothing leaves.
- Every row of the table in §3 is a test, with a personal message and with one that isn't.
- **Two invented people at one address, and two who have nothing to do with each other:** what the module gets, the
  preview, every error, and the results read the same. So do an adult and a young person whose guardian gets
  the email.
- People names a handle of another mailing or another module: Core doesn't use it.
- Openings are stopped: a schedule and a newsletter wait and leave when they go on, or end at their deadline.
- **The entry can't be saved,** at each step and for one part of two: nothing is submitted.
- The process is ended after the entry and before Core records that the submission begins: the message still waits,
  and a second entry says that nothing went out. It is ended at any moment after that record and before an answer:
  the message is *We can't tell*, and no entry says that nothing went out.
- While openings are stopped, the emails for a new password and for confirming an address, and a warning about one's own
  sign-in go out, each with its entry. An invitation doesn't. None of them can be made with a name, a typed text, or a
  value from a module. If the Account's address changes, or the Account is deleted, right before the submission,
  nothing leaves.
- The warning mail after 24 hours reaches the administrators and those who may agree to access, and nobody else. It
  carries the newest signed seal, and the audit's verifier takes number, hash and signature from it as an anchor. It
  can't be made without a seal's fields, or with a name, an id, a typed text or a value from a module.
- Right before a warning mail is submitted, somebody stops being an administrator, may no longer agree to access, is
  locked, or changes their address: nothing leaves for them or to the old address, and the others get theirs. Its
  entry can't be saved: it doesn't leave.
- After the stop, a warning mail still goes out with its entry and the newest seal, while a schedule, a newsletter, a
  contact check for a person and an invitation wait. Once every entry is copied and checked, a warning that was still
  waiting isn't sent any more.
- Every email is compared with its cover by 0155's test kit, with invented people who have values of their own. One
  name in it that the cover leaves out fails the module.
- A handle is used by another module, for another kind, for a second delivery, and after its deadline: each
  is refused, and nothing leaves.
- Someone with a mark for "complained" asks for a password reset, and gets it.
- A module that asks for account security doesn't compile, and is refused at runtime.
- Planted addresses and names are looked for in Core's tables, logs and backups. They are nowhere.
- The test that guards 0074 passes without a new exception.
- A provider is replaced: whoever opted out before gets nothing after.

## Alternatives considered

- **Communications enforces the rules.** Every module that sends without it would be outside them.
- **Core keeps consent.** Core would need to know the person it belongs to, which 0074 rules out.
- **People keeps the opt-out mark too.** Then it would be gone with the person's record, and couldn't
  protect a message that doesn't come from People.
- **Fix the address at approval.** The module or Core would then hold addresses, and mail would go to an
  address the person has since given up.
- **Core compares the addresses it gets.** It would have to hold many of them at once, and would find out by itself
  who lives with whom.
- **The module asks People who shares an address.** An earlier version of this ADR had that. For a young person
  it tells the module, and whoever plans with it, who the guardian is.
- **Always use the newest address.** Simpler, but a typing mistake or a wrong merge would then send
  somebody's private details to a stranger, and nobody would notice.
- **Core gets Person identifiers.** Rejected: its delivery records would become a history of who the
  church wrote to about what.
- **Rely on the provider's opt-out list.** It ends with the provider, and Twilio's applies to one sender's
  number, not to the church.
