# 0148: Core delivers messages through routes, and a provider is a module that says what it can do

- Status: **Proposed.** The maintainer approved the direction and then the revised plan on 2026-12-27,
  with points for this ADR to settle: the handover (§5), deadlines (§7), and limits that can't lock
  anyone out (§8). This ADR turns them into a design. It is accepted only by its own later approval, and
  nothing here is built before that. No stage moves and no release waits for it.
- Date: 2026-12-27. **Revised on 2026-12-30, still Proposed,** for the first email a module will send:
  where people answer (§3), pictures and tracking (§4), what a message holds, its look, and mailings
  (§5), one email for people who share an address, and personal links (§6).
- Records these decisions of the maintainer:
  - **2026-12-20:** each channel has a contract of Core's, a provider is a module, and plain SMTP stays
    in Core for now (ROADMAP §3.3).
  - **2026-12-27:** account mail and church mail can go different ways. Twilio SendGrid is the first
    email API to be connected, beside SMTP and the guided Google connection
    ([#301](https://github.com/ZayinSoftware/Ekklesia/issues/301)), and nobody has to subscribe to it.
    A provider module keeps its own settings page. Core has no knowledge of any provider built in.
    An unknown result stays unknown. Opens and clicks are not tracked.
  - **2026-12-30,** with the design of Roster's monthly email: all church email has one look, which comes
    from Settings → Branding. People who share an address get one email with a part for each. An email
    names a contact that the church has confirmed, and never asks for an answer to the address it was sent
    from. It can carry a link that works without an Account.
- **Would amend, once accepted:**
  - [0037](0037-host-provided-outbound-email.md): "Core only, for now"; "There is no `from` field,
    anywhere" (§3 below: a module names an approved sender, never an address); the optional
    reply-to, which for a module's message Core sets from the contact (§3); and the durable queue, provider
    adapters and bulk mail it deferred. Its other message rules, its one provider seam and its tests against
    provider names in Core stay.
  - [0107](0107-dashboard-mail-settings.md) §1: what Settings → Email holds becomes the account route,
    and church mail's when the owner says so (§2). How those settings are stored and changed is unchanged.
  - [0050](0050-module-database-abi-v1.md) and [0096](0096-relationship-grants-in-the-module-transaction.md)
    §3: Core may also take a message into its queue inside a module's open transaction. It would be the
    third such service, after relationship grants and accepted uploads
    ([0139](0139-large-uploads-in-pieces.md) §4). Every rule of 0096 §3 stays, carried out as
    [0153](0153-a-database-user-for-each-module.md) §4 has it.
- **Builds on:** [0143](0143-modules-are-installed-from-the-dashboard.md) §6, which already holds a later
  service of Core's, "such as sending an e-mail", behind the door while a change of modules is tried;
  [0095](0095-scope-directory-and-scoped-delegation.md) §1 (a module gives Core functions at
  `register`); [0081](0081-encryption-keys-deletion-and-retention.md) (encryption);
  [0136](0136-one-installation-in-charge-move-cancel-and-return.md) (one installation is in charge).
- **Needs beside it:** [0149](0149-a-module-secret-can-be-typed-in-settings.md) (a provider's key) and
  [0150](0150-what-a-message-is-for-decides-how-it-may-be-sent.md) (who may send what to whom, and what
  is kept). [0170](0170-core-draws-the-churchs-emails.md) has the blocks of an email, the function that draws
  them, and their look in Branding, and [0171](0171-links-in-emails-without-an-account.md) has the personal
  links. This ADR says only what they need from the queue.
- **Read on 2026-12-27,** not from memory: the SendGrid and Twilio pages linked below. Those about
  tracking (§4) on 2026-12-30.

## Context

**What exists.** Core sends account email over SMTP: verification, password reset, and one test message.
Invitations are designed ([0079](0079-invitations-and-email-first-registration.md)). No module can send
anything. ADR 0037 kept it that way until a module needs it, and Roster will: its monthly schedule email
is the first real use (DESIGN §18A.9).

**What providers really do** decides what can be promised:

| | Plain SMTP, Google's relay included | Twilio SendGrid | Twilio Messaging |
| --- | --- | --- | --- |
| Accepts the same message twice if asked twice | Yes | Yes. Its [send API](https://www.twilio.com/docs/sendgrid/api-reference/mail-send.md) offers no key against it | Yes. Neither does [this one](https://www.twilio.com/docs/messaging/api/message-resource) |
| Reports delivery | No | By webhook: [retried for 24 hours, unordered, repeated, and sometimes lost](https://hookdeck.com/webhooks/sendgrid/guide-duplicates-ordering-retries-timeouts.md) | [By webhook](https://www.twilio.com/docs/messaging/guides/outbound-message-status-in-status-callbacks.md) |
| Can be asked later what happened | No | Only with [additional history that a church has to buy](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/getting-started-email-activity-api.md) | Yes, with the id it gave in its answer. Without that answer there is no id |
| Accepting means delivered | No | No: ["not guaranteed by the 202 response"](https://support.sendgrid.com/hc/en-us/articles/37945843123995) | No |
| Keeps trying after it has accepted | Often for days, as the server is set | [Up to 72 hours](https://www.twilio.com/docs/sendgrid/concepts/deliverability/deferrals) | In its own queue for 10 hours at most, [or less if asked](https://www.twilio.com/docs/messaging/api/message-resource) |
| Refuses people on a list of its own | Seldom | Yes, [for every kind of mail](https://www.twilio.com/docs/sendgrid/ui/sending-email/index-suppressions) unless a message asks to pass the list | Yes, after STOP |

So a lookup that finds nothing proves nothing: the history may not have been bought, may have passed its
age, or may be late. Anything built on "it isn't there, so send it again" will one day send a whole
church the same email twice.

The last row matters for signing in: someone who reports one newsletter as spam would get no password
reset through the same account any more.

## Decision

### 1. Who does what

| Owner | Owns |
| --- | --- |
| **Core** | Routes, sender identities, which provider a route uses, limits and spending, the queue, delivery states, readiness, and the policies of ADR 0150 |
| **A provider module** | Its settings page and guided connection, checking its settings, what it can do, registration rules of its service, talking to the service, and reading its reports |
| **The sending module** (Communications, Roster, …) | What the message says, who it is for, when it is due, its approval, and its own history |
| **People** | Addresses, numbers, preferences and consent (ADR 0150) |

Core must work with a provider nobody has thought of yet. It knows a provider by its module id, the name
in its manifest, its channel, its capabilities and its readiness. A test keeps every provider's name and
hostname out of Core, as ADR 0037's does today.

### 2. Routes

A **route** is a provider, a default sender, and limits. There is one for each kind of mail:

- **The account route** carries verification, resets, invitations and other mail about signing in. It
  **never depends on a module being installed or running,** Communications least of all.
  - It starts on Core's own SMTP settings, exactly as today, and is not queued.
  - The owner may choose a provider module for it. If that module isn't running, isn't ready, or
    certainly did not take the message, Core uses its own SMTP where it is set up. That provider then
    sees password-reset links, as a mail server does today, and the page says so when it is chosen.
  - Only a provider that can pass its own opt-out and bounce lists for this mail can be chosen (§4).
  - It still works with no email at all where it does today: the owner's reset at the server's terminal
    ([0117](0117-owner-password-reset-at-the-terminal.md)). The one-time reset an administrator hands
    over, for everyone else, is asked for in ROADMAP §3.3 and is work of its own.
- **The church route** carries everything modules send. It is off until the owner picks a provider, which
  may be the same SMTP settings.
- **Texts** get a route of their own when Stage 11A comes.

A provider is chosen, never guessed: installing a module changes no route.

### 3. Senders, and where people answer

- The owner approves **senders**: a name and an address, such as `news@` or `roster@`. The provider says
  whether it can send as that address.
- The owner says which modules may use which sender. A module asks for a sender by its id, and gets the
  route's default when it names none. It can't pass an address or a name of its own.
- Taking a sender away stops what is still queued with it. Those messages are *Not sent*, and staff see
  why (DESIGN §18A.6).

**People answer to the contact, never to the address an email was sent from.** Often nobody reads that one.

- The owner sets the **contact** in Settings → Email, for every module: a name, and a phone number, an email
  address, or both. A module can be given another one.
- **Only a confirmed one counts.** An address does once a code that Core sent to it was typed in (0150 §1, a
  contact check). Core can't check a phone number, so there the owner confirms that somebody answers it. After a
  change it is confirmed again.
- The number in the church's footer, the sending address, and an Account's own address are not a contact.
- Everyone who gets an email can read the contact. The page says so, before somebody enters a private number.
- **Replies go to the contact's address.** Without one, the email says that replies aren't read.
- If a message of Core's to that address comes back for good, it stops counting, and the Overview says so.
  Core can't see what happens to people's own replies.
- **A module asks before it sends** which contact its email would name, and whether it can hold personal
  links. If neither is there, its page warns the sender, who may send all the same. The email then names no
  way to answer.
- **The approval keeps both:** the contact as it stood in the email, and whether there are links. If either
  is changed or gone before the email leaves, it is *Not sent*, and staff look again.

### 4. What a provider module declares

A provider declares its channel in its manifest, and hands Core its functions at `register`. It
**declares every capability explicitly, as present or absent.** Core acts only on what is declared and
never assumes the rest:

| Capability | It means | Without it |
| --- | --- | --- |
| Repeat-safe submission | The service takes a repeated submission with the same key once, and for how long | An uncertain submission is never repeated |
| Delivery reports | It sends signed reports, which carry Core's id for the submission (§6), to a public address | The state stays *Sent* |
| Activity lookup | Past activity can be asked for; by what id, how far back, and whether it must be bought | No lookup |
| Reconciliation | What a found record proves. A missing record never proves anything | *Unknown* stays |
| Bounces and complaints | It reports them, by webhook or when asked | Core learns of none |
| Suppression list | Its own list can be read, added to, or removed from | Core's list alone decides (ADR 0150) |
| Passing its own list | It can deliver one message, a password reset, to someone on its list | It can't be the account route's provider |
| Scheduling | It can hold a message | Not used: §7 |
| Deadline | It stops trying after a time that Core gives | The deadline ends when the message is submitted: §7 |
| Replies | It can pass on what people answer | Only STOP, START and HELP are acted on, where they arrive (ADR 0150) |
| Pictures inside the message | It takes a small picture as part of the email, such as the logo | The church's name stands there in type |
| Leaves the message alone | It sends without counting opens or clicks, and without changing or adding anything, such as a footer | It can't be chosen for any route |
| Limits | Size, attachments, messages a minute, recipients a day | Core's own defaults |

A capability that depends on the church's plan with the provider is checked when the provider is
connected, not assumed from the provider's name.

**Opens and clicks are not tracked.** A service that counts them sends every link through an address of its own
and adds a picture that reports each opening. It then sees who opens what, gets every secret link first, and
changes what was approved. **So church mail goes out only through a service that was shown to leave it alone.**
The church route isn't *Ready* before that.

- **A provider's module switches it off on every message,** and doesn't rely on a setting in the church's
  account there. It declares the capability only after a real message has shown it. SendGrid's account setting
  ["rewrites all the links and URLs in your emails"](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/tracking.md),
  and [a single message can switch it off](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/smtp-filters.md).
  Its pages don't say which of the two wins, so that is tried first.
- **Plain SMTP can't tell us.** Behind it may be the church's own server, or a service that changes links. So
  before church mail goes out that way:
  - Core sends the owner a test email with a link. The owner copies the link's address out of that email into
    Settings → Email, and Core compares it. A service that counts clicks has changed it.
  - A service that only counts opens doesn't show that way. So the owner also confirms that it counts and adds
    nothing.
  - Other SMTP settings need both again.
- **Account mail over SMTP stays as it is today.** Settings → Email asks the same about it, and a missing answer
  stops no password reset.
- **A provider's module writes nothing of what it submits** into a log, a table, or an error.

**Submitting answers one of four things,** and nothing else: *taken*, with the provider's id; *refused*,
for good or for now; *not sent*, when it is certain that nothing reached the service; or *uncertain*.

**Readiness** is what the owner sees in one line: Ready, Needs attention with the reason, or Not
connected. The provider's page behind it is the module's, at `/settings/<module-id>` like every module's
(ADR 0061), and Settings → Email leads there. Core draws no provider's form.

### 5. Handing a message over

```ts
services.delivery.email.send(transaction, {
  key,            // the module's own key for this message: the same key is taken once
  mailing,        // optional: the module's own key for the mailing it belongs to
  kind,           // one of the kinds its manifest declares (ADR 0150)
  sender,         // optional: an approved sender's id
  contact,        // the contact the email names, as it was approved, or none (§3)
  recipient,      // a one-time handle, never an address (ADR 0150 §3)
  content,        // subject, and blocks that Core draws
  look,           // the id of the look that was approved
  cover,          // whose information it holds, and which kinds (0155 §1, 0150 §4)
  personal,       // whether the content holds details of this recipient (ADR 0150 §3)
  approval,       // the module's own reference to the exact version that was approved
  notBefore,      // optional: at most one hour ahead
  expiresAt,      // required: after this it must not go out (§7)
  approvedBy,     // the account, or the standing rule, that allows it
}): Promise<{ outcome: "taken", deliveryId, created }
          | { outcome: "refused", reason }
          | { outcome: "unavailable" }>;

services.delivery.email.closeMailing(transaction, {
  mailing,
  messages,       // how many it has: another number than Core's is refused
  notBefore,      // optional, as above: for a mailing it is given here
}): Promise<{ outcome: "closed" | "refused" | "unavailable" }>;
```

- **One message, one recipient.** Nobody ever sees another recipient's address, and each result is its
  own. When people share an address, their messages can arrive as one email (§6).
- **`key` ends duplicates on our side:** a module that repeats a call after a crash gets the same delivery
  back, with `created: false`. The same key with anything else in it is refused, so neither version is
  sent by mistake. It can do nothing about the provider's side (§6).
- **What was handed over can't be edited,** only cancelled while it waits, one message or a whole mailing.
  Core seals the content together with the delivery and its handle, so one person's text can't be paired with
  another's address in the queue.
- **A module hands over blocks, and Core draws them.** They say what the email says, such as a heading, groups
  with rows, and a button, and nothing about colors, sizes, or HTML. One function of Core's makes the preview,
  the test, and the email from them (ADR 0170).
- **HTML and attachments are not taken from a module yet,** whatever its manifest says. They come with the
  decision on Communications' designer, which has to keep every promise of this ADR and of 0170: no tracking,
  nothing loaded from elsewhere, and a preview that is what is sent.
- **The look is approved too.** The preview gives back an id for the church's branding and for the drawing
  function, each as it was. The approval keeps it, and the handover names it. If Core can't draw exactly that
  any more, it answers *refused*, and staff look again. How long it can is for ADR 0170.
- **Core draws a message when it takes it,** and seals the result. A new logo or an update of Ekklesia during
  the wait changes nothing in it. Open are only the places for what is filled in when it is sent: the
  greeting (0150 §3), a personal link (§6), and the link to stop (0150 §5).
- **A mailing is what was approved together,** such as January's schedule for everyone who serves. Core sends
  nothing of it until the module has closed it, because the last portion may hold a message for an address
  that is already in the first. A closed one takes nothing more. One that is never closed ends as *Not sent*
  at its deadlines, with that reason.
- **Core asks whether the approval still holds,** right before every submission and every repeat. A message
  can wait in the queue for days, and what it is about can change in that time. Watching and cancelling
  alone would leave a gap between the change and the moment the module notices it:
  - A module that sends gives Core a function for this at `register`, as People does (0150 §3). Core passes
    it the `approval` it was handed.
  - **The module answers from what is true now,** not from what it noticed last. It asks the module that
    owns the record whether the approved revision is still the current one, and compares what DESIGN §18A.6
    lists.
  - The answer is *holds*, or *ended* with a reason. *Ended* makes the message *Not sent*.
  - **Anything else is not a yes.** An error, a timeout, or a module that isn't running, the sending one or
    the one that owns the record, leaves the message waiting, until its deadline at most.
  - **An answer counts for one submission** and is never kept for the next, also not for a few seconds. A
    thousand emails are a thousand short questions inside Ekklesia, and the gap stays as small as it can be.
- **Where the line is.** Core records that a submission begins only after all checks, under a lock on that
  delivery. A change that was stored before Core asked stops the message. One stored after that doesn't, as
  with Undo. `cancel` takes the same lock and answers *cancelled* or *too late*, so a module always knows
  which it was.
- A module still cancels what waits as soon as it notices a change, so that staff see it at once.
- Core sends the queue from the API process, with a claim that one process holds, as the event log's
  delivery does ([0085](0085-account-event-trust-boundaries.md)).

**The handover and the database boundary.** Checked in the code on 2026-12-27:

- **It is atomic without a new mechanism.** The module calls the service with its own open Database ABI
  transaction. Core checks, draws, and seals the message, and writes its queue row on the same connection, in
  a savepoint of its own. Both commit, or neither does. Relationship grants already work this way
  (`runCoreWorkInModuleTransaction`), and accepted uploads are decided to (0139 §4).
- **The row is written by a database function of Core's,** which takes the module from the session, never from
  an argument (0153 §4). A module's own SQL can call that function too, but it can't seal. Core opens what it
  finds in the queue before it submits it, and what it didn't seal itself, for this module, delivery, and
  handle, never leaves.
- **No module reaches a table of Core's, and Core reaches none of the module's.** The module passes a
  transaction and gets a result. It never sees Core's SQL or session.
- **No two modules share a transaction, ever.** Only the module that sends and Core take part. What
  Roster tells Communications goes through a capability, and each writes in a transaction of its own,
  with the schedule and its version as the key, repeated until it is answered. Core asks People for an
  address (ADR 0150 §3) outside any transaction.
- **0096 §3 applies as it is:** only an open, idle, `read committed` read-write transaction that Core
  created for this module; bounded waits; `unavailable` as a result; behind the closed door of a change of
  modules the call waits (0143 §6). A module on the old database facade doesn't get the service.
- **Large sends go over in portions,** at most 100 messages in one transaction, in which the module also
  notes how far it got. No transaction stays open for a whole church, and a crash repeats one portion at
  most, which the keys make harmless.
- **Afterwards nothing is shared.** The module asks for the state of its own deliveries, by id or "what
  has changed since", with a marker it keeps itself. An answer it missed is there when it asks again. Core
  never calls a module to report a result, and a module can't read another's deliveries. Times are given to
  the minute (§6).
- **The contract doesn't depend on the shared transaction.** If a queue ever lives elsewhere, a module
  notes the key first, hands the message over, and repeats until it is answered. The keys already make
  that safe, so no module would change what it means.

### 6. States

| State | Staff see | It means |
| --- | --- | --- |
| `queued` | Waiting | Core has it. Nothing has left |
| `submitted` | Sent | The provider took it. This is not delivery |
| `delivered` | Delivered | The provider says the recipient's mail server or phone took it |
| `failed` | Not delivered | **Certain:** the service or the recipient's mail server refused it for good, with the reason |
| `suppressed` | Not sent | **Certain:** it never left. A rule of ADR 0150, its deadline, or a person stopped it, with the reason |
| `unknown` | We can't tell | It may or may not have gone out |

- **Before each submission Core records that it begins.** If the process ends before the answer is
  recorded, the message becomes `unknown`, not `queued`.
- **Core repeats a submission by itself only when it is certain that the message was not taken:** *not
  sent*, or *refused for now*. It waits longer each time, asks again each time about the approval (§5) and
  the recipient (ADR 0150 §3), and stops at `expiresAt`. That is a new submission with a new id, made from the
  answers of that moment.
- **An *uncertain* one is repeated only as exactly the same submission,** and only where the provider declares
  repeat-safe submission, within the time it states:
  - Core asks everything again, for every part. It submits again, under the same id, only if every answer is yes
    and the address, the parts, the greeting, and the content all come out as before. To compare, the
    submission's record holds a keyed fingerprint of them, sealed, and not the address. What Core adds itself,
    such as the date and the link to stop, comes from that record, so it is the same again.
  - **If anything differs, nothing is sent, and it stays `unknown`:** another address, somebody who isn't at that
    address any more, a consent taken back, an approval that ended, another name to greet. An id is never used
    again for something else, and no part of it goes out by itself under a new one. Somebody who is new at that
    address isn't part of it, and gets an email of their own.
  - With a personal link it always differs, because its secret isn't kept (below).
- **`unknown` ends only with evidence that it was taken:** a report or a found record that carries the id of
  that submission. **A lookup that finds nothing changes nothing.**
- **A person may send an `unknown` one again,** after reading that the recipient may get it twice. That is
  a new delivery, linked to the first.
- **Reports are taken in any order, more than once, or never.** A late "processed" never undoes
  "delivered"; a complaint after delivery is recorded beside it. When no report comes, *Sent* stays *Sent*.
- **Ekklesia does not promise exactly once,** in its text or its contract. It promises not to repeat
  anything by itself that may have gone out.

**One email for people who share an address.** People says which messages of a mailing go to the same one, and
whom to greet (0150 §3). Core then submits them as one email:

- **Each part stays a delivery of its own,** with its key, its handle, its checks, and its result. A part that
  a check takes out isn't in the email, and the others still go. A part that has to wait comes later, by
  itself. Core holds the lock of §5 on all of them when it records the submission.
- **Joining changes no part.** It sets parts that were approved one below another, the reader's own first,
  under one greeting. What is the same for several of them, such as the whole schedule, stands once, below
  them.
- **Only what fits together is joined:** messages of the same mailing with the same subject, opening text,
  sender, look, and contact, as long as the result isn't too large for one email (ADR 0170). Everything else
  goes as emails of its own. A newsletter that is the same for everybody is there once.
- **One submission has one answer,** which counts for every part. A provider that can stop in time gets the
  earliest of their deadlines.
- **Nothing that can be read in the database says which messages went out together.** It would say who lives
  with whom, and for a young person who the guardian is. A submission has an id of its own, which the provider
  and its reports get. The exact list of its parts is saved before it is submitted, sealed and padded, for every
  submission alike. A delivery records the size of its own part, never of the whole, and its states carry their
  time to the minute. In a mailing to a few people the times can still be a hint.

**A personal link is filled in at the last moment** (ADR 0171), when all checks have passed:

- Core makes its secret in memory, puts it into the email, and keeps only its hash. **The hash is saved in the
  same step that records that the submission begins.** So a crash can't leave somebody with an email whose
  link never worked.
- **A link ends with its try only if that try was certainly not taken.** The next try gets a new one. After an
  uncertain try the link stays valid, because the email may have arrived. Such a message is never repeated by
  itself, also not where the provider takes a repeat once: with another secret it is another submission.
- What was approved is where the link stands, what it allows, and until when. The module, the preview, and a
  test never have one that works.

### 7. Undo, schedules, and deadlines

- **Undo works before submission.** After Send, Core holds the message for a short time that the church
  can set, through `notBefore`. For a mailing this begins when it is closed. Cancel works while the state is
  `queued`. Afterwards there is no recall, and nothing in the product suggests one.
- **Core is not a scheduler.** The module that owns a message keeps its schedule, begins its work in
  `whenOpen` (0143), and hands the message over when it is due. Its approval and its details are then
  checked once more, close to sending (DESIGN §18A.6). No new platform service is needed for that.
- **A provider's own scheduling isn't used:** what waits at a provider can't be checked again, and
  SendGrid holds a message for 72 hours at most.

**Every message has a deadline.** "The food bank is closed today" must not arrive three days later,
because a limit was reset.

- The module gives it, and the person who approves the message sees it: "Not after Sunday, 9:00". Core
  refuses a message without one, or with one more than seven days after the handover.
- Core looks at it when it takes the message up, and again right before submission.
- **After it nothing is sent,** whatever held the message: a limit, an outage of the provider, People not
  answering, or a pause. When the obstacle is gone, only what is still in time goes out, the earliest
  deadline first.
- **It is never dropped in silence.** The state is *Not sent: its time had passed*, with what held it. The
  module shows it among the message's results, and Settings → Email shows the owner how many there were.
  To send it anyway is a new decision of a person, with a new deadline.
- **The deadline ends at our side.** Mail that was taken can still arrive later, because mail servers keep
  trying (*Context*). Where a provider can stop in time, its module passes the deadline on. A message
  that is only true for a day therefore says which day (DESIGN §18A.5).

### 8. Limits

**Church mail and texts**

- Ekklesia has no allowance of its own. The route's limits are the provider's, and those the owner sets:
  recipients a day, and for a paid provider an amount of money a month.
- **Reaching a limit holds messages until their deadline** (§7). Staff see what waits and until when.
- **A module can ask before sending** what a number of messages would meet: how many go now, how many
  wait until when, and how many would then be too late. So staff learn it before they press Send.
- A sudden large send, far above what the church normally sends, is held until a person confirms it.

**None of Ekklesia's own limits can lock out account mail.** Someone who can't reset a password can't fix a
limit either.

- **Nothing in Ekklesia that stops church mail stops account mail:** not a limit, an amount of money, a
  pause, a held send, a switched-off kind, or an opt-out mark of Core's (ADR 0150 §4). It isn't in the
  queue, so it waits behind nothing.
- **A quota shared at the provider is kept from running out.** When both routes use one provider or one
  mail server, church mail stops before the daily limit that the provider's module or the owner states,
  and the rest is left for account mail. If the provider refuses all the same, Core's own SMTP is used
  where it is set up (§2).
- **No total for the whole installation stops it.** Anyone can open the sign-in page, so such a total
  would let a stranger lock everybody out. Its limits against abuse are per visitor, as today (0038), and
  per account. An unusual total warns the owner and stops nothing.
- **What Ekklesia can't promise** is a provider's part. A provider that blocks a church for its newsletter
  blocks its password resets as well, when both routes use it. Settings → Email says so when the owner
  chooses the same one twice, and the owner decides.
- **So there are two ways out that don't depend on that provider:** Core's own SMTP, where it is set up as
  another service (§2), and recovery without any email: the owner's reset at the terminal (0117), and for
  everyone else the one-time reset that ROADMAP §3.3 asks for. Until that one is built, an installation
  whose only mail service is blocked can recover the owner's Account and no other.

### 9. Restores and moves

- A restore that only proves a backup never sends (0107 §6 says so for mail; this makes it a rule of the
  queue).
- **After a real restore, nothing that was waiting in the backup is sent by itself.** The backup can't
  know what went out after it was made. Those messages are held, and staff decide.
- During a move only the installation in charge (0136) sends or takes reports.

### 10. What is kept in the queue

A queued message holds a rendered text, which may be personal. It is encrypted (0081) and removed as soon
as the message is submitted, cancelled, or expired. What stays is the record of ADR 0150. Until encryption
is active (Stage 2.5b) no real person's data goes through the queue, as for People and Roster.

## What is approved, and what is not decided

**Approved by the maintainer:** the split of §1; separate routes; explicit capabilities; the six states;
no automatic repeat after an empty lookup; no promise of exactly once; undo before submission only; SMTP
kept; SendGrid as the first email API; no provider required; deadlines, with what expired reported as not
sent; bulk limits that never stop account recovery; and a handover without transactions or table access
between modules. On 2026-12-30, with the Roster design: the contact of §3, one email for a shared address, one
look from Branding that is fixed at approval, personal links, and no tracking. How §5 and §6 carry that out is
proposed here.

**Not decided, with what is recommended:**

| Question | Recommended |
| --- | --- |
| Does plain SMTP ever leave Core? ROADMAP §3.3 plans it (2026-12-20). The account route may not depend on a module (2026-12-27) | It stays in Core for good |
| The manifest version that adds the provider's and the sender's declarations | The one that is open when this is built |
| How long the undo time is, and how long a queue waits before a retry | 30 seconds; 1, 5, 15, then 60 minutes |
| The longest deadline | Seven days after the handover. A longer wait belongs in the module's schedule |
| How much of a shared daily quota is left for account mail | A tenth, and at least 100 messages |
| Whether the copied link and the owner's word are enough for plain SMTP (§4) | Yes. More can't be seen from here, and most churches will send this way |
| Reports without a public address, as in a local installation | Ask the provider now and then where it can be asked; otherwise *Sent* stays |
| What a normal and a sudden large send is | Decided with real use |
| Who gets a reply to a text, for a shared inbox later | Core passes it on, People says whose number it is, and Communications holds the inbox. A decision of its own, when it is built |

## Consequences

- Any module can send without knowing a provider, and a church can change providers without changing one.
- Church mail works on a church's own SMTP, with nothing bought. It then shows *Sent*, never *Delivered*.
- Some messages end as "We can't tell". That is less comfortable than a guess, and true.
- Core gains a queue, its worker, a few tables, and the church's contact. It gains no knowledge of people,
  content or providers.
- A church whose mail service counts opens or clicks switches that off there before church mail goes out through
  it. Account mail isn't held back by that.
- Installed modules are trusted code in the API's process (0084 §3). A module that opens a connection of
  its own can go around all this. The manifest's list of outside connections and review are what catch
  that, not this contract.

## How it would be proven

- A provider for tests that can be told to answer each of the four ways, to stop in between, and to send
  reports late, twice, in the wrong order, or never.
- The process is ended at every step around a submission: nothing is ever submitted twice.
- **The queue is paused, the record behind a waiting message is changed, and the queue is released before
  any watcher has run:** nothing leaves. The same with a message that waits for a repeat, with the owning
  module stopped, and with an answer that never comes.
- A cancellation and a submission at the same moment: either nothing leaves and the module is told
  *cancelled*, or it is told *too late*.
- The module's transaction is rolled back, and the process ended, at every step of a handover: there is
  never a module's record without its delivery, or the reverse. The same portion handed over twice makes one
  delivery each.
- **A mailing** is handed over in portions, and the process is ended between them: nothing leaves before it is
  closed. A wrong number of messages is refused.
- **A shared address:** one part's approval ends, one address changes, one person takes their consent back. The
  others go alone, and each part reads exactly as in its preview. A copy of the database is searched by following
  equal values from row to row: no two parts lead to each other.
- Between approval and sending, the logo is changed, the contact is changed, links are switched off, and
  Ekklesia is updated, each on its own: what leaves is what was approved, or nothing.
- A module's own SQL calls the queue's function with content that Core didn't seal: nothing leaves.
- **A joined submission is uncertain, and the provider takes a repeat once.** Before the repeat the address
  changes, one person leaves the shared address, one of two takes their consent back, one approval ends, the
  greeting's name changes, each on its own: none of its parts is submitted again, neither under the old id nor a
  new one, and it stays *We can't tell*. If nothing changed, it is submitted again, letter by letter as before. A
  third person who is new at the address gets an email of their own.
- A mail server for tests that rewrites links, and a provider for tests that can't leave messages alone: the church
  route never becomes *Ready*, nothing leaves, and a password reset over the same server does.
- A module hands over HTML or an attachment: it is refused.
- The process is ended at every step around a submission with a personal link: no email that arrived has a link
  that never worked, and none was repeated after an uncertain try.
- A planted secret and a planted name are looked for in the logs, tables, and errors of Core and of the provider
  for tests. They are nowhere.
- With no contact and no links, the email names no way to answer, and the sender was warned.
- A send that meets a limit, with a deadline before the limit resets: nothing goes out afterwards, and
  every message says why.
- Church mail has used up every limit, is paused, and has marked the owner's address: the owner's password
  reset still goes out.
- A restored backup with waiting messages sends none.
- With every module stopped, a password reset arrives.
- Core's source has no provider's name in it.

## Alternatives considered

- **Look a message up, and send it again when it isn't there.** Rejected by the maintainer, for the reason
  in *Context*.
- **Core draws the providers' settings.** Rejected by the maintainer: Core would have to know each one.
- **A handover by event or by polling the module's table.** The first needs an event service that modules
  don't have (0075), and the second makes Core read a module's table. The transaction of 0096 already does
  more with less.
- **Hold a message for as long as it takes.** Late news is worse than none, and nobody would know why it
  arrived then.
- **Each module talks to a provider itself.** Every module would have the keys, and nobody could enforce
  an opt-out.
- **Ask people to answer to the sending address.** Rejected by the maintainer on 2026-12-30, because often nobody
  reads it.
- **Keep an answer about an approval for ten seconds,** to ask less in a large send. It saves little, and lets a
  schedule go out that was changed in that time.
- **One submission for each person, always.** Simpler, but a family would get the same schedule three times.
- **One route for everything.** A newsletter that gets an address blocked would take password resets
  with it.
- **Use the provider's templates, schedules and lists.** The church's messages would live at the
  provider, and changing it would mean starting over.
