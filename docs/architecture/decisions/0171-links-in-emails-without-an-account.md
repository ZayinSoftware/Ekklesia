# 0171: A link in an email lets somebody see and answer one thing, without an Account

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built.
- Date: 2026-12-30
- Records the maintainer's directions of 2026-12-30 (UTC):
  - **06:01:** a volunteer opens their dates from the email and answers, without an Account. Only this recipient, only these actions, with an end,
    able to be ended early, on record, and for every module. Scanners and previews never act. Sharing an address never mixes two people up;
  - **06:32:** an answer can be for one task, a date, or several dates, and only those it concerns are told. **No change without its entry.** What an
    email says about who else serves, its page says too;
  - **07:00:** the design is approved, with a six-digit code before other people's names and a young person's dates, a public address that shows only
    these pages, and 0.2.20 as its release;
  - **13:27:** everybody chooses for themselves the first time through such a link, and a parent for their child. It works for about a week (§7);
  - **14:06:** the revised design is approved. What a guardian answers is **one narrow exception**, with Core, People and Roster each owning their
    part (§7a). What a volunteer chooses stays inside what the church allows (§7). The security review before real use stays (0169 §11).
- §9 amended by [0174](0174-a-published-roster-can-have-a-public-page.md) (2026-12-30), once it is built: this public name also answers with a
  published roster, the only page there that another website may show.
- **Amends,** each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0161](0161-when-the-dashboard-may-have-a-public-address.md) §1, §3, §6, §7 | One more public name, for pages without a sign-in. It has conditions of its own, stands behind the same gate with an entry of its own in the record and the permit, and has entries on the list of what answers without a sign-in (§9) |
  | [0156](0156-modules-say-what-they-know-about-people.md) §2, §5, §8 | A module can declare that something is reached by a link. Core gives it out without a permission of the reader's. `personal` information only, and the review shows it (§2). One use of Core's own takes in more, and no manifest can ask for it (§7a) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §5 | A new "who": somebody with the link that was sent to a certain person (§8) |
  | [0080](0080-security-audit.md) §9 | A redacted reader sees who acted. If it was somebody with a link to a roster or to their choices, they don't see whose link it was, an adult's neither (§8) |

- [0148](0148-messages-are-delivered-through-core-routes.md) and [0150](0150-what-a-message-is-for-decides-how-it-may-be-sent.md) are still proposed.
  What this needs from them is in §10.
- **Leaves unchanged:** how anybody signs in (0010, 0038, 0131), invitations (0079), and that no module route answers without a sign-in (0161 §7).
- Builds on [0169](0169-young-people-serve-by-name.md) (young people who serve) and [0170](0170-core-draws-the-churchs-emails.md) (the emails, and
  whom one can answer).

## Context

Most volunteers will never have an Account, and ROADMAP §10 doesn't ask for one. They still need two things: their dates as they are now, not as they
were when the email was sent, and a way to say that they can't come.

A link is the simplest way, and most products have it as a "magic link" that signs somebody in. That is what Ekklesia doesn't want: 0038 says that
following a link never makes a session. **A link proves that somebody has an email. It doesn't prove who they are.** Emails are forwarded, lie in old
mailboxes, and pass through programs that open every address in them. So a link may only open what is harmless in the hands of somebody who has the
email, and may only do what can be undone.

## Decision

### 1. What it is

**One page of Core's, for one email, that shows what this email was about.** It is no sign-in, and nothing leads from it to anything else.

| With | Somebody can |
| --- | --- |
| **The link** | See their own part as it is now, and what changed since the email. Answer, and take the answer back. Choose for themselves (§7) |
| **The link and a six-digit code** (§5) | See what names others, if the email had it too. See a young person's part, and answer for them |

**No link ever shows** a record in People, an address, a phone number, a draft, another month, or the Dashboard. And never anything `sensitive`, with
**one exception:** a guardian's questions (§7a) say for whom she answers, and take in answers that are never shown.

**An answer never changes who serves when.** It is a message to those who plan. They decide what happens. With the choices of §7 somebody decides only
where their own name stands, or their child's, and what they get by email.

### 2. What a module says, and what Core does

The link, the code, the page, the settings and the history are Core's. A module declares a **use** in its manifest:

```jsonc
"links": [{
  "id": "my-dates",
  "name": "See and answer one's own dates",      // read before installing, and in Settings
  "shows": ["duty"],                             // the reader's own part. Kinds of class personal only
  "showsOthers": ["duty", "people:name"],        // only after the code
  "answers": ["cannot-come"]                     // tasks of the module, each of which can be taken back
}]
```

- **Core refuses** a use with a kind above `personal`, from every module, People included (the exception of §7a isn't in a manifest), with a kind that
  no task to `show` has, or with an effect other than showing: no export, no print, no device, no service. A use over a record class with `children:
  "serving"` has to name the setting for emails, and Core leaves out whoever's isn't "yes" (0169 §6). A link is a way out like the others of 0156 §2,
  so it may name another module's kind, such as People's names.
- **The review before an install or an update shows it:** "Can show this to people without an Account, by a link in an email". A new use, or one that
  shows more, is shown as new. The church can switch each use off (§11).
- **No module route is called.** Core's page asks the module by a function that it gives Core at `register`: this use, this person's id, what the
  email was about, and whether the reader's own part is wanted or also the others'. The module answers with blocks (0170) and with whose information
  is in them (0156 §5), and Core draws them. So no code of a module runs in the page.
- **The module never gets** the address, the network, the secret, whether there was a code, or that another part belongs to the same email.
- **Who allows it.** The reader has no permission. Whoever sent the email had the permission to give this information to this recipient, and that is
  what the link rests on. What the page may show is fixed when the email is sent, by what was chosen then. **It can never show more later,** and it
  shows less as soon as the church allows less (§7).
- **People is asked at every opening** whether this is still this person at this address, and where names may appear (0169 §4). If People can't
  answer, nothing opens. At an answer Core looks only whether the reference of §10 still holds, which opens nothing.
- **There is no field for text.** People would write about their health there. An answer is a choice among what the page offers. The one thing
  somebody types is a young person's date of birth, as a date (§7a).

### 3. The secret

- **256 random bits, a different one in every email.** The database holds only its hash.
- **It stands after the `#`** in the address, as 0079 has it for invitations. Browsers don't send that part along, so it isn't in the record of a
  server, a proxy or Cloudflare. The page takes it out of the address bar and sends it to Core in the body of a `POST`. So the page needs a browser
  that runs scripts, as every phone's does.
- **From then on a cookie is enough,** for this page and this link: `__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`, with a random value of its
  own. A sign-in to the Dashboard in the same browser is ignored, and the other way around.
- **Core makes it while the email leaves:** after the last check (0150 §4), and saves the hash in the same step in which it records that a submission
  begins (0148 §6). So a crash never leaves an email whose link is dead. A try that certainly failed loses its link, and the next one gets a new one.
  After an uncertain try the link stays valid, and that email is never repeated by itself.
- **The preview and a test never have one that works.** Otherwise somebody on staff could answer as a volunteer.
- **The mail provider and the mailbox do have it,** as with a password reset today. A provider's module must not log what it submits.
- Answers of the page say `no-store`, `no-referrer` and `noindex`, nothing is loaded from elsewhere, and a preview in a chat shows the church's name
  and nothing more.

### 4. When a link ends

| It ends | |
| --- | --- |
| **By its time** | The day after the last date that the email was about, and never more than 60 days after sending. A link to one's choices: after seven days |
| **By the recipient** | On the page: "This isn't for me", with two taps as in §7 |
| **By the church** | Whoever may send such an email ends one person's or those of one email. The owner ends all at once |
| **By itself** | The address in People changes, or the person leaves People. The email comes back as undeliverable. What it was about is withdrawn. The use, the module, or links altogether are switched off. An agreement for a young person ends, or the office withdraws the questions for one (0169) |
| **With every restore, move, and return to an earlier moment** (0136, 0167) | Each link carries a random value of the installation that each of these replaces. So nobody has to think of it, and a link that was ended after the backup doesn't come back |

- **Every ended or unknown link reads the same.** The page doesn't say which it was.
- **"Send me a new one"** goes only to the address that People has now, never to one that is typed in, and the page always says the same sentence.
  There is none if the recipient ended it, if the use is off, or if the time is over.
- The link's own record is deleted 30 days after its end. The entries in the history stay like all others.
- **What was decided through a link stays decided.** The list of 0167 §11 takes in an agreement that ended, a setting or a choice that became
  narrower, and the church's limit (§7) when it was lowered, each from the release that brings it. If a restore doesn't have all that was confirmed,
  everything stays off until the person has chosen again (0169 §12).
- **After a restore staff send the roster again,** because no link works any more. Where people have to answer first (0169 §12), it goes only to those
  who have, and no link gives anything back. If something can be missing that was never confirmed, each page behind a link says for 30 days: "If you
  asked for something and got no confirmation, please ask again" (0177 §5). "I can't make it" is an answer to those who plan, and not something that
  has to hold in spite of a restore: it comes back as far as the backup goes, and 0167 §11 says up to when that is.

### 5. The code

| Needed for | Not needed for |
| --- | --- |
| **Whatever names somebody else,** also only those who serve beside the reader | One's own part, and answering for oneself |
| **A young person's part,** also a guardian's answers about them. People tells Core so, and the module isn't told | One's own choices |

- **Six digits, valid for ten minutes, with five tries.** It goes to the same address, in an email of Core's with fixed words. It is remembered in
  that browser for that link, until the link ends and for 30 days at most (a guardian's answers: 30 minutes, §7a). So it is asked for once for each
  email on each phone, which is usually once a month.
- **Until then the page doesn't hold the other names,** not even hidden. It asks for them only when somebody taps. If the email had a young person's
  part, it says only that there is more in this email, not whose.
- **Why.** An email shows one moment. The page goes on showing every later change, to whoever has the email. For one's own dates that is a small risk.
  For forty other people, some of them young, it is where they will be, and when. The code reaches whoever can open that mailbox **now.** A forwarded
  email doesn't.
- The entry says which part asked for the code, and names no other part.
- It isn't a password, and signs nobody in.

**Six digits are few, so everything around them is strict:**

| | |
| --- | --- |
| **How it is made** | By the system's cryptographic random source, each of the million equally likely |
| **How it is kept** | Only as a keyed hash (HMAC-SHA-256) over the code, the link, the browser's session on this page and the code's end. The key is Core's, for this and nothing else, and stands sealed under the installation's root key (0081 §3), never readable in the database. With a plain hash, whoever copied the database could try all million at once |
| **Where it counts** | In the browser session that asked for it, for this link. A new code ends the one before |
| **How often it can be tried** | Core counts a try in one step before it compares, so tries at the same moment can't get around it. **A new code or another device doesn't begin the count again:** 15 wrong tries and ten codes a day for one link, over all browsers. After that there is no code until the next day. In a link's whole life that is a chance of less than one in a thousand. The limits for a network and for all together (§9) come on top |
| **How it is used up** | Once. The step that accepts it also ends it and makes the grant. Of two right answers at the same moment one gets it |
| **What it gives** | A grant for each part of this email, one by one: for that part, that browser session, and until its end. Nothing for another link, not even one to the same address. Each ends with its part |
| **What it says** | Wrong, too late, used up and ended by a new one all read the same |

Whoever has only the email can use up a day's tries. Then the volunteer still sees and answers their own part, and the other names wait until the next
day.

### 6. Looking

- **Own part:** as it is now. What changed since the email is said for both, before and now.
- **Others:** only who is new is marked. It isn't said that somebody is gone, or who was there before: a name may be gone because somebody has to be
  safe.
- **Opening changes nothing and uses nothing up,** however often it happens and whatever does it.
- **It looks like the email.** Core draws it from the same blocks, with one more for an answer: its question, and what takes it back.

### 7. Answering

- **Two taps,** by two calls. The question gives a ticket, good for one answer and for ten minutes. It belongs to one part, one browser session, one
  use, and exactly the choice that the question named. With anything else in the answer it is refused. The ticket gives no information out.
- **One answer can hold several things,** such as one task, a whole date, or three dates. All of it is saved, or nothing.
- **No change without its entry, and no entry without its change** *(the maintainer, 2026-12-30)*. Core opens the transaction as the module's database
  user (0153). In it the module writes the answer, and Core's own functions (0153 §4) use up the ticket and write the entry (0155 §2). All of it
  commits, or none. **Nothing is written later, there is no list of entries to catch up on, and no setting turns this off.** The same holds for taking
  an answer back, and for each way in which it ends.
- **Everything that allows the answer is checked again in that same transaction,** under a lock on the part, and not only when the page was opened:
  the part hasn't ended or run out, the installation's value is the current one (§4), this session's cookie holds, and for a young person's part its
  grant (§5), the module runs, and the use and this answer are on, People's reference hasn't ended (§10), and the ticket is unused and fits. If one of
  them isn't so, nothing is saved, and the page says what it says for every ended link.
- **Whatever ends a link takes the same lock.** People writes the end of its reference, by a function of Core's (0153 §4), in the very transaction in
  which the address changes, somebody leaves, or an agreement ends. Switching off a use or a module waits for answers that have the lock, and refuses
  those that come after. So one of the two is first, for certain: an end that was saved before the answer refuses it, and an answer that was saved
  before the end counts, with its entry.
- **"Saved" is said only when it is known.** If the connection breaks, the page asks again with the same ticket and learns what was saved. The same
  answer twice counts once.
- **If it can't be saved,** nobody is told anything, and the page says that it wasn't saved, and names the church's contact (0148 §3).

**What Roster does with it,** as the first use:

- The choice is "I can't make it", for one task, for a whole date, or for several dates at once. "The whole date" also counts for a task on it that is
  added later. A no to one task counts for that one only.
- **It ends in one of four ways:** taken back by the volunteer; replaced, when somebody else is published there; kept, when staff mark that the person
  does come; or fallen away, because the month was withdrawn, the service was canceled or the person left. A lock on the answer decides which one
  wins, and whoever came too late is told. Where Roster ends it by itself, the entry names Roster and the cause.
- **Only those who plan a ministry that it concerns are told,** and only about their own spots: those whom the ministry has named for it, if they may
  plan it. If there is nobody, whoever sent the email. One person gets one email for one answer. It names the volunteer only if their name may appear
  in emails, and otherwise says "Somebody can't make it", for adults alike.
- The volunteer gets a confirmation, with the way to take it back.
- The roster stays as it is until somebody changes it. Only the spots that are meant are marked.

**What People does with it,** as the second use: **one's own choices.**

- **Everybody who serves gets it once, the first time,** in an email of People's that staff send. Nothing is sent by itself. For somebody without an
  email address staff enter what they say. A young person reads like such a somebody to whoever sends it.
- **Somebody chooses for themselves:** where their name appears (0169 §3), and how much of the roster they get by email. Whoever does nothing keeps
  what stands there.
- **A guardian answers for a young person** by the exception of §7a.
- **It works for seven days,** and can be changed in that time. Later, "Change your choices" in every roster email leads to the page behind that
  email, and from there a new link goes to the address that People has.
- **A choice stays inside what the church allows.** It is a wish, and no permission: nothing that checks a permission reads it, and it opens no page,
  no draft and no other month. How much of the roster an email holds goes in steps: one's own dates; who serves with them; their ministries' month;
  the whole roster.
  - **The church sets the most that any roster email may hold,** in Settings → Email, beside that kind of email (0150 §1). It starts at "who serves
    with them". It counts for everybody who serves, whoever sends the email and whatever somebody chose. Letting it hold more has its entry.
  - **A second line of the same setting is for people whom the sender adds by name,** such as a church leader who doesn't serve that month: "People a
    sender adds by name can get", which starts at the whole roster. The church can set it lower, down to the first line. Such a person gets what the
    sender picks for them, up to that. Only a single name counts, picked for this email or kept in the module's list of others who get it, which its
    page shows by name: never a group, a ministry or everybody. Core shows them by name before sending, "3 people get more than usual", and the entry
    says that they were added by name. So a mistake of the module's is seen.
  - **Somebody gets what they chose, but never more** than the church allows, than whoever sends it may send, or than each name on it allows (0169
    §3). Whoever hasn't chosen gets what the sender picks. The sender reads before sending how many get which.
  - **The page offers only what the church allows.** A request for more, made without the page, is refused, and nothing is saved.
  - **If the church allows less later,** it holds from the next email on, and on the pages behind those already sent. Each larger choice is lowered
    with it and stays there. If the church then allows more again, nobody gets more until they choose it.
  - **People gives the module the step with the handle** (0150 §3), or that nothing was chosen. The module hands it over with each part, and Core
    refuses a part above the church's limit, or above the second line for somebody added by name. Nobody chooses the step for a young person, so their
    part reads like that of everybody who hasn't chosen.
- **What staff have limited stays, whatever is chosen here** (0169 §3), **and the page never says that something is limited.** It shows somebody their
  own choice, not what holds in the end. Whoever reads that mailbox may be the one who shouldn't know. So every such page has the same two sentences,
  whether they apply or not: "If the church has limited something, it stays. Ask the office." And, where somebody chooses for themselves: "If somebody
  shouldn't learn when you serve, please tell the office. Then nobody can change it with a link."
- **At an address that several people use** each has a part of their own. Somebody whom staff have limited has one that reads like the others: leaving
  it out would tell the household.
- **A guardian's questions come in an email of their own,** never with another part. So no value has to hide that two parts belong together.
- **It is saved like every answer:** with the ticket, with its entry in the same transaction, or not at all. Where a name goes away, it is gone from
  every page at the next tap, also while no place outside the server has the line about it yet (0177 §3): from that transaction on it is held back
  everywhere.
- **An email confirms it,** and says whom to call if it was somebody else.

### 7a. The one exception: what a guardian answers

A guardian's questions about a young person who serves (0169 §5) take in what is `sensitive`: that she answers for him, his date of birth, and whether
somebody shouldn't learn when he serves. Asking them says already that she answers for him. Everything else in this decision is about ordinary
information. **This one use may go beyond that** *(the maintainer, 2026-12-30, 14:06)*, **and nothing else gets it:**

- **No manifest can ask for it.** It stands in Core's own code, in a list with one entry: this use, for the module `people`, which a church's
  installation takes only from its own signed release (0141 §5). Every other module, every other use, and every other question for `sensitive`
  information through a link is refused, People's too. A second entry needs a decision of its own, and a test holds the list against this one.
- **The church can switch it off by itself** (§11), and then the office asks in person.

| | Owns | Never has |
| --- | --- | --- |
| **Core** | **The link:** making it, checking it, its end, ending it early. The code. The page. The entry for every step | What was answered. It passes the answers on inside the transaction and keeps none: they are in no table, entry, line, log or error of Core's |
| **People** | **The agreement:** who the guardian is, the questions, the sealed record of the answers, who may open it, and what follows from it, such as where his name appears and who may plan him | The secret, the code, the network, the device |
| **Roster** | Who serves when. It gets the four answers of 0169 §4, in the same words as for everybody: a name or "Covered", may serve or "Ask the church office", can be reached or not | That there is a guardian, an agreement, a question, an answer or a link. Nothing tells it that one of them changed |

- **The mailbox is checked before anything.** Until the code is given, the page says that a code is needed, and no more: no name, no ministry, no
  question. It takes in nothing either. Core checks that at each request, the one that saves included.
- **Here the code counts for 30 minutes** in that browser, and not until the link ends. Whoever answers again later shows again that they can open the
  mailbox.
- **The link and the code go only to the address that the office confirmed as hers** (0169 §5). A new address has neither until it is confirmed too.
- **Nothing that was answered can come back.** What People gives Core for this page is the questions, in one of their fixed versions, with the names
  and the ministries in them. It has no field for an answer, and Core refuses one. So a mistake in People can't show it. The ministries are always
  those that the office asks about, whatever she said before: one that was missing the second time would be an answer. The email that confirms has
  fixed words.
- **Nor can anything that follows give it away:** the page's words, its speed, or what it shows later.
  [0177](0177-a-withdrawal-outlives-the-server.md) carries out a withdrawal only once a line about it is in a place outside the server, and closes
  everything about people while no place takes that line. If only a no did this, whoever reads this mailbox could tell it from a yes. So **every
  answer leaves the same line, whatever it says,** also one that the office enters:
  - **It says one thing:** this agreement was answered again, so nothing from before counts any more. It has the reference of the sealed record and a
    number, and is as long as every other line. It has no answer, date of birth, ministry or name, and nothing that says whether something was taken
    back. It is neither a second answer nor a second entry: what counts is the one sealed answer in People, with its one entry (below).
  - **It can only close.** If a restore finds one that is newer than the database, the agreement waits until the guardian has answered again and the
    office has talked to her and confirmed her (0169 §12). It never says that there was a yes, and never brings one back: she gives it again.
  - **Saved, then written down outside, then it counts** (0177 §3). The answer, the used ticket, the entry and the line's number are one transaction.
    If any part is refused, there is no number and no line, and what stood before goes on counting. From that transaction on the agreement is held
    back: neither the old answer counts nor the new one. The new one counts when a place has the line. If the server stops in between, Core goes on
    there when it starts again.
  - **If no place takes it,** the agreement stays held back, and everything about people closes for everybody (0177 §4), after a yes just as after a
    no. The page says the same after both, and so does the next request through this link: the answer isn't confirmed yet, an email comes when it is,
    and without that email she should answer again.
- **The answers it takes are fixed too:** a choice among those shown, and one date. The ticket (§7) holds them only as a keyed hash, like the code
  (§5), and that goes as soon as the ticket is used or over: whoever also had the key could try every date.
- **What says that she answers for him is on record before anybody can read it, as what it is.** Two things say so: the email with the questions, in
  its approved words (0169 §5), and the page once the code is given. Both give out People's `sensitive` kind for that, about both of them. So Core
  saves an entry that names Theo and Naomi with this kind, and waits until it is on disk: "Sent to" with the service's name before the email is
  submitted (0150 §4), and the opening before the page has the first question (0155 §1). If it can't be saved, no email leaves and the page asks
  nothing. While openings are stopped, neither happens. The email with the code and the one that confirms say nothing of this. Their entries are about
  her address, with the mark of §8.
- **Every step is on record, or it didn't happen.** Agreeing, not agreeing, changing, taking back, ending, and each change of where the name appears:
  each commits together with its own entry (§7), by a link, in person or by itself. **One answer is one entry,** with the `sensitive` kind (§8). It
  says what became of the agreement, that where the name appears was changed if it was, when, and "with the link sent to Naomi Fields", and never what
  she answered to the other questions. There is no second entry beside it that everybody who reads the audit could see: that one would name her with
  Theo. "Changed" stays that vague, whatever was changed. The entry stays ten years (0169 §10), also when the agreement is long deleted, and goes to
  the copies off the server like every other.
- **Being built opens nothing.** Core refuses to send this link until this workflow is ready on that installation, as for everything `sensitive` (0160
  §2, and later 0164): the conditions of 0169 §11 are met and confirmed there. The independent security test looks at this use by name, and what it
  finds is closed first.

### 8. What the history says

- **"Opened with the link sent to Karen Lund",** never "Karen Lund opened". Nobody can know who held the phone. It adds: "This can also have been a
  program that checks emails." It says which mailing it was about, such as January's schedule, and who sent it. It never names the address or the
  delivery, and so not what else was in that email (0150 §4).
- **The recipient stands among those who acted** (0155 §5), with the newest known name. Otherwise erasing Karen would also remove whose link opened
  other people's dates.
- **Recorded:** made (in the step that saves the hash, after the entry "Sent to" of 0150 §4), opened, code asked for, code refused, answered, taken
  back, how the answer ended, ended. Unknown links are counted together, not one by one, or a stranger could fill the store.
- **What says who a guardian is, is protected in the audit,** and administrators without the permission for that see it redacted (0080 §9). There are
  two cases, and an entry says which it is:
  - **It was given out.** The email and the page with a guardian's questions say it (§7a). The entry names both people and People's `sensitive` kind
    for the agreement, because that is what was made available.
  - **Only the entry would tell it.** A link that opens a young person's dates shows those dates, which are `personal`, and nothing about a guardian.
    But "with the link sent to Naomi Fields" beside Theo's name says who she is. So Core puts the same kind on the entry **as a mark.** The entry goes
    on saying what was shown, Theo's dates, and that the mark is about the entry itself. It never claims that something `sensitive` was shown.
- **In both cases the recipient is hidden too** from a reader who sees it redacted, and whoever else it names: for the emails, opening, asking for a
  code, answering and the end they read "with a link in an email", and no name. Otherwise 0080 §9 would show who acted, and that would be a list of
  the guardians.
- **The same holds for every link to a roster or to somebody's choices,** an adult's too, for each of these steps. Entries about who serves are
  redacted for everybody (0169 §10). Each step has one name for all links, such as "Answered with a link". So a guardian's don't stand out among them.
- **In their own history each reads only about themselves** (0155 §8). Naomi reads that it was given out that she answers for a young person, and not
  for whom. Theo's goes to nobody by itself (0169 §10).
- **Of two adults at one address an entry names one,** never both. The first page makes one entry for each part, with that part's own person. What
  names others is opened through one part, and that person is named.

### 9. The page's own public name

- **A name such as `go.example.org`,** beside the Dashboard's or without one. It answers with these pages and nothing else: no Dashboard, no sign-in,
  no file storage. **A church can have links while its Dashboard stays private.**
- **One name for all public pages.** Public events (0.2.17) need the same. Whichever is built first brings it, and the other uses it. The keyholders'
  page has its own (0162 §8), which opens and closes with the Dashboard's. This one doesn't.
- **One level below the church's domain,** as 0161 §2 has it for Cloudflare.
- **It is a name of its own, as 0161 foresees** (its order of the work, step 5), with an entry of its own in the record and the permit. Everything
  that 0161 §5 and §6 say about the public address holds for each name by itself: the trial with its short permit, what opens it, and what closes it.
  So it can be open while the Dashboard's address is closed, and the other way around. When one closes, the same gate ends every connection to that
  name within two seconds, and those to the other names go on. It opens again by itself when its own checks pass, unless the church closed or removed
  it. After a restore or a move only the owner opens it.

| Condition of 0161 §3 | For this name |
| --- | --- |
| No open finding that applies, each visitor's real address, the reviewed list of routes with limits, encrypted disks, a backup off the server, Stage 2.5a's other open checks, Doctor's checks | All of them |
| No module with people's information before the installation is ready (0160 §2) | Yes. This page is about people |
| The owner's two-step sign-in, and one Account only | **Not needed.** Nobody can sign in there. So this name doesn't count where 0161 §3 refuses a second Account "while a public address is set up" |
| No module route answers without a sign-in (0161 §7) | Yes, also for a church that has only this name |

- 0160's rule for the Dashboard stays as it is: a public one with the owner's Account alone, or staff Accounts and a private one. **This name isn't
  the Dashboard,** as long as it really answers nothing else. So that is checked twice: Ekklesia's own proxy behind the gate refuses every other path
  at this name, and so does the API, which knows by which name a request came. The gate can't do it, because it passes the encrypted connection on and
  never reads it (0109 §8). It tells the names apart by the one that a connection asks for before it is encrypted, and leads each to entrances of its
  own: here one for these pages, one for the waiting page, and one for the trial (0161 §6). There the proxy refuses a request for any other name, so
  nobody reaches the Dashboard by asking for this name first.
- **One exception: the waiting page** (0152) answers here too while something is updated, if the name was open. When that is done, it loads the same
  address again, with the part after the `#`, which it neither sends nor keeps. It never names the Dashboard or leads there. If the name was closed,
  nobody gets an answer.
- **No cookie is made for the whole domain, and the Dashboard refuses requests that come from this name.** A browser counts the two as the same site.
- **On 0161 §7's list there are entries of Core's,** and they are the first that show what a church uses: open the page, look, ask for a code, give
  the code, ask, answer, a new link. Each has limits for one link, for one visitor's network, and for all together.
- **What passes through Cloudflare** can be read by that company's machines for a moment, names included. With the church's own router it can't. Setup
  says so where the church chooses. A public address means for this page's information what this decision says. For everything else the question stays
  with 0164.
- **Without a public name no email has a link.** It then says whom to call or write to (0148 §3). The dates themselves stand in every email, so that
  it makes sense when a link has ended, or while the name is closed.

### 10. What this needs from messages (0148 and 0150)

Both are still proposed. Their revision of 2026-12-30 has what this needs, and this waits until they are accepted:

- **A reference that lives as long as the link** (0150 §3). The handle for a message ends when it has left. With its answer for the address People
  gives Core a second one, for this person, this address, this module and this use. Core asks with it each time the page is opened. People marks it as
  ended when the person is deleted, the address changes, or an agreement ends. So they are gone from the page at once, also for an answer, where Core
  reads only that mark. Core still knows no person.
- **The hash is saved with "submission begins"** (0148 §6).
- **No link is rewritten** (0148 §4). A service that counts clicks would get every secret before the volunteer does. So church mail, with a link or
  without one, leaves only through a service that was shown to leave it alone, and a plain mail server is tried with a test email first.

This decision adds:

- **The most that a roster email may hold,** beside the kind in Settings → Email (0150 §1), and the step that somebody chose, with the handle (0150
  §3). §7 has the rule.
- **One email for a shared address has one link with several parts.** Each is checked, answered and ended by itself. **No value in the database joins
  two of them.** Otherwise a copied one would say who lives together, and who somebody's guardian is. So:

  | What would join them | Instead |
  | --- | --- |
  | The secret's hash | One for each part, made from the secret and the part's number |
  | The code, the browsers that gave it, the provider's id for the email, the number of the try to send it | Sealed, or kept once for the email, with nothing that leads to a part |
  | The number of a request, which entries of one request share (0155 §3) | The page asks for each part in a request of its own |
  | The recipient among those who acted (0155 §5) | A row for each part, with the name sealed in it |
  | The exact time | Whole minutes in everything readable. If all parts end together, only the day |
  | What counts the tries and limits for a link | Kept once for the email as well, under a value that stands nowhere else |
  | The order of the rows | Random ids (0156 §3) |

  In a small church the times still hint at it, as 0156 §3 says.
- **The email with the code** is Core's own. It is checked as 0150 checks a contact check: no consent is needed for a message that somebody has just
  asked for. It leaves at once or not at all, with its own entry saved before (0150 §4), and while openings are stopped there is none.

### 11. Settings

**Settings → Email → Links in emails:** the public name and whether it is open, each module's uses in words with a switch, a guardian's answers with a
switch of its own, how many links work now, and a button that ends them all. Ending never asks for the sign-in again. Switching on does (0165),
because it lets people see something without an Account, and so does allowing roster emails to hold more (§7).

### 12. When openings can't be recorded, or have stopped

0155 §11 stops openings when the history has had no complete copy for 72 hours, and goes on recording. So:

| | |
| --- | --- |
| Opening the page, and names after the code | Nothing is shown. "Your dates can't be shown right now", with the church's contact |
| **Answering on a page that is open already** | **Goes on,** if the answer's own entry can be saved with it. It gives nothing out, and the check before it opens nothing (§10) |
| The code, the emails to those who plan, and the confirmation to the volunteer | They give something out, so no code is sent, and the others wait like all church mail (0150 §4). The page says that the church may see it late, and asks the volunteer to call too |
| The answer's entry can't be saved either | Nothing is saved (§7) |

### 13. What this can't promise

- **Whoever has the email can open the link,** see that person's dates, and answer for them. That is why an answer never changes who serves when, can
  be taken back, and is confirmed by email. With somebody else's choices they could hide a name, or show again what that person had hidden through a
  link. What must stay hidden, staff set (0169 §3).
- **For a young person that isn't harmless.** Whoever can read the guardian's mailbox can answer in the guardian's place, the young person included.
  0169 §13 says what is done against it, and that in person is surer.
- **The email itself can't wait for a code.** The one with a guardian's questions has the young person's first name, the ministry, and that the church
  needs her answer. Who reads it learns that she answers for him. That is `sensitive`, and is recorded as such before the email leaves (§7a). It has
  nothing that was answered, and neither his family name nor his date of birth.
- **Some programs that check emails open pages as a person does,** and [run the scripts on
  them](https://berthub.eu/articles/posts/shifting-cyber-norms-microsoft-post/). They see one person's own dates. They get no other name, and an
  answer takes two taps on a page that says what they mean. A program that taps everything can't be ruled out.
- **A code protects against a forwarded email, and not against somebody who reads the mailbox.**

## What is tried first

Before anything is built on it:

1. Emails with such links to Microsoft's and Google's mail with their scanners on: does the part after the `#` arrive in place, and what do they open
   and tap?
2. Whether SendGrid's switch on one email wins over the setting on the account, which rewrites every link. 0148 §4 asks for it before any church mail.
3. The phone's own browsers inside mail apps: does the page work there, and does the device remember the code?

If the first fails, the design comes back to the maintainer. The secret doesn't move into the part that servers see without that.

## What has to be shown

- A program that opens the link with scripts on, and one that also taps the first button: no answer is recorded, and nobody else's name was given.
- A forwarded email shows that person's own part and nothing else. The code goes to the first mailbox.
- **Every other path at this name is refused,** by the proxy alone and by the API alone, also with a Dashboard cookie and with a paired screen's
  credential. The Dashboard refuses a request that a page at this name makes. A connection asks for this name before it is encrypted and for the
  Dashboard's inside it, and the other way around: refused. The same with the keyholders' name (0162), if there is one. One of the names is closed, by
  a check and by the owner, and one is tried while it is closed: the others stay as they are, with the connections they have, but for the keyholders',
  which closes with the Dashboard's.
- A link is opened while an update runs: the waiting page comes, and then the volunteer's page, without another tap in the email. The secret is in no
  request to the waiting page.
- No log of the server, the proxy or the tunnel holds a secret or a code. The whole database, searched for both, holds only hashes.
- The process is ended at each step of sending: no email has left whose link is dead, and no link works whose email certainly didn't leave.
- **The code:** with a copied database and without the key, trying all million finds nothing. A hundred wrong tries at the same moment count as a
  hundred. A new code, another browser and a second link don't begin a count again or open anything of the first. A used code, one from another
  session, and one that a newer one ended are refused.
- **An answer is on its way, and at each step** the link is ended by the volunteer, by the church and by its time; the address is changed; an
  agreement is taken back; the use and the module are switched off; the installation is restored. Each time there is either no answer and no entry, or
  both and the end after them. A ticket with another choice, part or session is refused.
- Each way of §4 to end a link, also while the page is open: the next tap shows nothing. All ended ones and an invented one answer the same, in words,
  status and about the same time.
- A backup is restored, a move is made, an earlier moment is brought back: no link from before works, also one that was ended after the backup.
- **The entry can't be written,** at each step, for an answer, for taking it back, and for each of the four ways it ends: nothing is saved, nobody is
  told, and the page doesn't say "saved". And the other way around: the module's write fails, and there is no entry.
- Openings have stopped: a new page shows nothing, one that is open can still answer, and the answer and its entry are both there.
- An answer is taken back while staff publish somebody else: one of them wins, and the other is told.
- Answers for one task, a date and several dates: only those who plan these ministries get an email, and it names no other ministry.
- Two people at one address, two adults, and a guardian with a young person: what Roster receives is the same as for two people with an address each.
  One part ends, and the other works. A copied database joins none of them, with 0156's test that follows equal values from row to row, times to the
  microsecond included.
- An agreement for a young person is taken back while the guardian's page is open: the next tap shows nothing more of them.
- **Choices:** a program that opens the link and taps everything once changes nothing. On the eighth day the link reads like every ended one. Somebody
  whom staff have limited chooses everything: it is saved, the page and the email read as for everybody, and nothing more of them is shown anywhere.
  Without the code no answer names the young person.
- **What somebody gets by email** is compared with a plain list, before and after the code, for every combination of what the church allows, what the
  sender may send and picks, what was chosen, and each name's setting. Somebody chooses "the whole roster" where the church allows less, also by a
  request that the page never makes: refused, and nothing is saved. The church allows less while a page is open: the next tap shows less. It allows
  more again: nobody gets more.
- **The exception (§7a):** another module, a package with the id `people` that People's own release didn't sign, and People with a second such use are
  each refused, when installed and when they call. A page asked for without the code, with one that is 31 minutes old, and with that of another link:
  no name, no question, and an answer sent all the same isn't saved. People is made to give an answer back with the questions: Core refuses the page.
- **Every combination of a guardian's answers leaves one line outside the server** (§7a), and two lines differ in their reference and number only. The
  places are opened and searched: no answer, date, ministry or name.
  - The answer is refused, its entry is refused, and the process is ended before the commit, right after it, and while the line is on its way.
    Afterwards there is no answer, no entry and no line, or exactly one of each, and the page never said "saved" in the first case. Until a place has
    the line, neither the old answer nor the new one counts.
  - No place answers, or one answers late: after a yes and after a no the same words come after the same wait, everything about people closes, and the
    next request reads the same, until a place has the line.
  - A database from before the answer is restored, once for each combination: the agreement waits every time. Neither the guardian's new answer alone
    nor the office alone opens it, also where the lost answer was a yes to the safety question.
- **The guardian's answers are nowhere but in People's sealed record:** the whole database, every log and every error are searched for them, for each
  combination. For each step there is exactly one entry, and with its entry refused, there is no step. **The email with the questions and the page
  that asks them:** each has an entry that names both people and the `sensitive` kind, on disk before the submission and before the first question.
  With it refused, or with openings stopped, no email leaves and nothing is asked. The entry for opening Theo's dates says that his dates were shown,
  and nowhere that something `sensitive` was. An administrator without the permission for protected entries searches the whole audit: no guardian's
  name, also not as the one who acted, and no difference between the entries of a guardian's link and of an adult's. Roster's calls and database are
  the same before and after, but for the name.
- **On an installation where a condition of 0169 §11 isn't met,** the server refuses to send the link, also without the page.
- A manifest with a use for a `sensitive` kind, an export or a device is refused. A module without a use can't get a link.

## Consequences

- A volunteer needs nothing but their email, for the first choices too. The church needs a public name, or it stays with calling.
- Every later module gets the same way: signing up for an event, agreeing to texts, answering an invitation to help. Each is a use of its own, seen by
  the church before it is installed.
- Core gets a page that everybody on the internet can reach. It is small, holds no code of a module, and has the limits, the gate and the closing of 0161.
- The page behind a link is one more place where a name appears. A guardian is told so before they agree (0169 §3).
- The code is one step more than a plain link. It is the price for showing who else is there.

## Alternatives

- **A magic link that signs somebody in,** as the sign-in library offers it. Rejected: 0038 and 0079. It would make every email a key to an Account.
- **An Account for every volunteer.** Rejected: most don't want one, and ROADMAP §10 doesn't ask for it. Whoever has one can sign in from 0.2.23 on.
- **The link alone, also for other people's names.** Simpler. Rejected by the maintainer's decision for the code (§5).
- **A code for everything.** Rejected: for one's own dates it protects little and costs everybody a step.
- **A link that works once.** Rejected: scanners would use it up, and people open an email more than once.
- **A link to one's choices that lasts as long as the others.** Rejected: it changes something, and nobody needs it for two months. A week gives
  people time.
- **A signed link without a record in the database.** Rejected: it couldn't be ended.
- **The secret in the path.** Rejected: it would be in every log on the way.
- **A page that the module draws.** Rejected: 0161 §7, and each module would have to get all of this right.
- **The page at the Dashboard's public address.** Rejected: a church would have to make its Dashboard public for it, and could then have no staff
  Accounts until the owner's bypass ends.
- **Answer by replying to the email.** Rejected: the address is often read by nobody, and what people write there would be kept.
- **An answer that takes the person off the roster at once.** Rejected: whoever has the email could empty a roster.
- **Let any module declare that a link takes in `sensitive` answers,** with a warning in the review. Rejected by the maintainer: the exception is for
  this one use.
- **Call a guardian's answers ordinary,** so that no exception is needed. Rejected: a child's date of birth and who shouldn't know where they are
  aren't.
- **An email that names neither the young person nor the ministry,** until the code. Rejected: "somebody has a question, tap here" is what a fraud
  looks like, and she couldn't tell that it is real.
- **Let volunteers choose freely how much of the roster they get.** The first draft. Rejected by the maintainer: a wish isn't a permission.
- **Write the entry shortly after the answer,** so that an answer is never lost. Rejected by the maintainer: no change without its entry.
