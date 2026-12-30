# 0170: Core draws the church's emails, and their look is set once, in Branding

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built.
- Date: 2026-12-30
- Records the maintainer's directions of 2026-12-30 (UTC):
  - **05:48:** every email of the church has the church's look, in the approved visual direction. It is set in one place, for every module. A module
    hands over what the email says. What is previewed and tested is exactly what is sent;
  - **06:32:** nobody is ever told to answer to an address that nobody reads (§8);
  - **07:00:** the design is approved, with what a test holds (§6).
- **Amends,** each once it is built:

  | Decision | What changes |
  | --- | --- |
  | [0046](0046-installation-owned-branding.md), "How installations configure it" | Settings → Branding also has the look of emails (§4) |
  | [0037](0037-host-provided-outbound-email.md), "The contract is deliberately tiny" | An email can hold one picture, the church's logo. Only Core puts it there. A module that hands over blocks still can't attach anything (§5) |

- [0148](0148-messages-are-delivered-through-core-routes.md) and [0150](0150-what-a-message-is-for-decides-how-it-may-be-sent.md) are still proposed.
  What this needs from them is in §9.
- **Leaves unchanged:** routes, senders, limits and results (0148), who may be written to (0150), and the designer that Communications will have
  (DESIGN §18A.2).

## Context

Roster will send the first email that comes from a module: each volunteer's dates, once a month. Calendar, People and Communications follow. DESIGN
§18A.3 asks for the church's central branding in all of them. ADR 0148, as first proposed, lets a module hand over finished HTML. Then each module
would bring a design of its own, and test it, or not, in the many programs that show emails, each of which drops something else.

A module that brings HTML also decides what else is in it: a picture from another server that tells when somebody reads it, a link that looks like
another one, a color in which nobody can read.

This was tried with 47 example emails in a browser, for churches with a logo, with an icon, and with neither. **It hasn't been tried in a real mail
program yet.** That is the first step of building it (§10).

## Decision

### 1. Who does what

| | Does |
| --- | --- |
| **The module** | Says what is in the email, as blocks: headings, dates, names, a button. It has no setting for how anything looks |
| **Settings → Branding** | Holds the look, once for all emails |
| **Core** | Draws the email from both, for the preview, the test and the one that is sent. It adds what no module can leave out: who it is from, how to answer (§8), and the links to choose what to receive (0150 §5) |

### 2. The blocks

A small, closed set with a version number:

| Block | Holds | As plain text |
| --- | --- | --- |
| Heading | One line | The line, with space around it |
| Text | Paragraphs | The same |
| Groups | For each: a title, a line below it, and rows with one or two parts. A row can be marked as the reader's own or as new. A whole block can be marked as quieter than the rest | Title, line and rows |
| Table | Heads and rows, few columns | One line for each row, with the heads |
| Link, button | Words and where they lead: an HTTPS address, or the name of a link that Core makes while sending (0171) | Words and address |
| Divider | Nothing | A line |
| Empty | What to say when there is nothing | The same |

- **With the blocks the module says whose information they hold, and which kinds** (0155 §1). The entry for a preview rests on that, and so does the
  one that is saved before an email leaves (0150 §4).
- **No block has a color, a size, a typeface, or HTML.** Text is text: Core escapes it by where it stands.
- **Whatever Core doesn't know is refused,** at the preview and again at the handover, with a message that names the place. Nothing is left out in
  silence.
- **Each block has its plain text,** so every email has a readable text version. The set leaves room for a short form for texting later.
- **A personal part has two headings,** "Your January" and one with the person's name. Core takes the one that fits (0150 §3).
- **What is the same for everybody,** such as the whole schedule, is marked as that by the module. In an email with several parts it stands once,
  below them, if it is the same letter by letter apart from the marks for one's own rows. Those are then there for each reader. If it isn't the same,
  each part keeps its own.
- **A new block, or a new field, is a new version.** Core goes on drawing the versions before it for as long as it runs modules that use them.
- The blocks are part of `@ekklesia/contracts`. Roster's set was enough for all of its emails. The names are settled when it is built.

**No module hands over HTML.** Core refuses it, whatever a manifest says. The design that was approved had an exception: a finished message, for a
module that declares it. **It is put off** until Communications has a designer, and is part of that decision. It has to say how the promises of this
one hold there too: nothing loaded from elsewhere, no tracking, the church's look, and the preview that is what is sent. Until then every email of a
module comes from the blocks.

### 3. One function

Blocks and a look go in, HTML and plain text come out. There is one such function, it is Core's, and nothing else makes HTML for an email.

- **It reads nothing else:** not the time, not a setting, not the network. The same input always gives the same output, letter by letter. So a preview
  can be compared with what was sent.
- **Nothing in an email is loaded from elsewhere:** no picture, no typeface, no style sheet, and nothing that reports that somebody opened it.
- **It is safe where a mail program drops half of it.** Words stand on plain colors. The soft light of the church's look lies behind them, and only
  for programs that say whether they are light or dark. Without style rules, without pictures, recolored by the program, and at 320 pixels it stays
  readable and in order.
- **It can be read aloud:** the language is named, tables that are only layout say so, and the logo has the church's name as its text.
- **How it makes HTML inside is open.** DESIGN §18A.10 has MJML as a candidate that nobody has evaluated. This doesn't decide it by the way.

### 4. The look, in Settings → Branding

| Setting | What | If empty |
| --- | --- | --- |
| At the top | The logo, or the icon and the name, or the name | The name |
| At the bottom | The church's address, phone, website, and one line of its own | Left out |
| The color | Branding's own (#297), no second one | A calm gray |

- **That is all.** Designed headers and layouts belong to Communications. Where answers go isn't a matter of looks, and is in §8.
- **All colors are worked out from the church's one color** by one rule, so that every text has a contrast of at least 4.5 to 1. A test holds it for
  every color. In the trial with twelve colors, black, white and yellow among them, the lowest was 4.68.
- **A live example** stands beside the settings, light and dark, on a phone and a computer. It is drawn by the function of §3.
- It is stored with Branding's other settings, changed by whoever may change them, and recorded like them.
- **The church's name comes from Branding,** and nothing in an email names Ekklesia (0046). If the church has no name set, there is none.

### 5. The logo

- **It travels inside the email,** as a picture that belongs to the message. Many churches have no public address from which a mail program could load
  it, and a picture that is loaded tells the server who reads.
- **It is a PNG,** because mail programs don't show SVG. Core can't draw a picture, and a program on the server that opens church files to draw them
  would be a new risk. So **the browser makes the PNG** when a logo is uploaded in Branding, in the size that emails need, and Core checks it as it
  checks every PNG today (0102 §9). A logo from before gets one the next time somebody opens Branding.
- Whoever may upload a logo could send another picture as its PNG. They could as well upload that picture as the logo.
- **Where there is no PNG, or the route can't carry a picture, the name stands there in type.** It is there as text in any case.
- On a dark background the logo gets a light plate.

### 6. The preview, the test, and what is sent

- **The preview is the email itself.** The module asks Core to draw it, and shows what comes back. It is somebody's information, so it is opened with
  an entry like every other page (0155).
- **It returns an id for the look:** the revision of Branding's email settings and the version of the function. The approval keeps it, and the
  handover names it.
- **What was approved is what is sent** (DESIGN §18A.6). Core keeps each look that a preview named for 90 days, the longest an approval may wait (0150
  §3). So a new logo changes nothing that is approved already. If Core can't draw exactly that look any more, because an update changed the function,
  it refuses at the handover, and staff look again.
- **It is drawn at the handover** and waits sealed (0148 §10). An update meanwhile changes nothing.
- **What is filled in while sending** is only what the approval left open and named: the greeting's name, and the secret of a link (0171).
- **The preview shows one person's own part,** for everybody alike, and says that people who share an address get one email with all their parts. It
  never shows a joined email of real people: that would tell staff who a young person's guardian is (0169).
- **A test goes to one's own address only** (0150 §4). It holds the sender's own part, or a made-up person's if they have none. **Another person's
  email never goes to somebody else's mailbox.** Its button opens an example, never a link that works.

### 7. How long an email can be

Gmail [hides the end of an email over about 102 KB](https://docs.bird.com/applications/content/email-templates/concepts/gmail-clipping-of-emails).
Core refuses to draw one over 90 KB of HTML, already at the preview, and tells the module so. What to leave out only the module can know. Roster then
offers the volunteer's ministries instead of the whole roster, and says so before anything is sent. If two parts for one address are only too large
together, they go as two emails (0148 §6). The examples had 8 to 35 KB.

### 8. Whom people can answer

The rules are 0148 §3's: a contact that the church has confirmed, for every module, in Settings → Email. **Nobody is ever asked to reply to the
address that an email was sent from.** For how an email looks, that means:

- **An email that asks something of its reader says how to answer,** by the link in it (0171), or with the contact's name and how to reach them. Core
  puts this there, in the same words for every module.
- **Without a contact it says that replies aren't read.** With neither a contact nor a link it promises nothing, and whoever sends was warned before.
- **The phone number at the bottom (§4) isn't a contact** by being there. It is part of the look, like the address.

### 9. What this needs from messages (0148 and 0150)

Both are still proposed. Their revision of 2026-12-30 has what this needs. It is accepted with them, not here, and the parts of this decision that
build on it wait for that:

| | Where |
| --- | --- |
| The contact, how it is confirmed, and that replies go to it | 0148 §3 |
| Pictures inside a message as a capability of the provider. Opens and clicks are not tracked, and church mail leaves only through a service that was shown to leave it alone | 0148 §4 |
| Blocks. The look's id at the handover. A mailing that is closed when it is complete | 0148 §5 |
| Several parts in one email. Each keeps its own delivery, its own last check and its own result, and joining changes none of them | 0148 §6 |
| People tells Core, never the module, who shares an address and whom to greet | 0150 §3 |
| Whose information each email holds is recorded before it leaves | 0150 §4 |

This decision adds to them how long an earlier look can still be drawn (§6), how large an email may be (§7), and how a module marks what is the same
for everybody (§2).

### 10. What comes first, and what comes later

1. **Real emails, before anything is built on this:** examples of every kind to Gmail, Outlook and Apple Mail, on a phone and a computer, light and
   dark, through a plain mail server and through SendGrid. SendGrid [takes pictures inside an
   email](https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send), and says itself that [webmail may not show
   them](https://www.twilio.com/en-us/blog/insights/embedding-images-emails-facts). What fails there is changed in the function, for everybody at
   once.
2. The blocks, the function, the look in Branding, and the contact, with the messages of 0148 (0.2.19). Roster is the first to use them.
3. **Core's own emails about accounts** take the same look later, in a step of their own. They never depend on it: if the look can't be read or drawn,
   they go out as text, as they are now.
4. **Communications** builds its designer beside this: columns, pictures, headers of its own. That is a second layer, and a decision of its own (§2).
   What Roster hands over can be put into it as a section, without a change in Roster.

## What has to be shown

- For the same person the preview, the test of one's own part, and the email that was sent are the same, letter by letter, except for the greeting's
  name and the secret of a link.
- Every example in light, dark, recolored, without pictures, without style rules, and at 320 pixels: nothing is cut off or overlaps, and the order
  stays. With no logo, a very long name, and nothing filled in.
- Every text has 4.5 to 1 or more, for colors from the whole range.
- A module hands over HTML instead of blocks, or inside a block's field: the first is refused, and the second arrives as the text that it is. A
  picture, a style, a script and a form can't come in by any field.
- Text that looks like HTML, like a link, or like a line of a mail's header arrives as text. A link that isn't HTTPS, an unknown block and an unknown
  field are refused.
- Nothing in any email names an address from which something would be loaded, except behind words that somebody taps.
- A church without a name, a logo or a color: a complete email that doesn't name Ekklesia.
- The logo is changed between approval and sending: the email goes out with the old one. The function is changed: the handover is refused.
- Two people at one address, one of whom drops out at the last check: the other's part arrives alone, with the right greeting, and each has a result
  of their own.
- Neither a link nor a contact: the sender is warned, and no email has words that promise a way to answer. A contact that isn't confirmed is never
  named.

## Consequences

- Each new module's emails look right from the first day, and Roster's first one doesn't wait for Communications.
- A module can't have an email that looks like nothing else. That is intended. Whoever needs that waits for Communications.
- What a mail program breaks is repaired once.
- Core gets a design to look after, with a version. Each change to it is looked at in the examples, as pictures.
- An email is a little larger, by the size of the logo.

## Alternatives

- **Each module draws its own,** from a shared set of styles. Rejected: the mistakes would be made once for each module, and "exactly what is sent"
  would be each one's own promise.
- **Wait for Communications' designer.** Rejected: Roster would wait for the largest part of another module. The maintainer decided on 2026-12-27 that
  it doesn't.
- **Take finished HTML from a module that declares it.** The approved design had it. Put off (§2): no module needs it before Communications, and it
  would need a second set of checks that keeps every promise of the first.
- **Let a church write the HTML of a template.** Rejected here: it belongs to the designer, with its checks.
- **Load the logo from the installation.** Rejected: many have no public address, and it would tell who reads when.
- **Make the PNG on the server.** Rejected: a new program that opens uploaded files, for a picture that the browser can already draw.
- **Send with whatever look is current.** Rejected: DESIGN §18A.6. What people get is what was approved.
- **Refuse whenever Branding was changed after the approval.** An earlier draft. Rejected: a new logo would hold up everything that is planned, though
  nothing in it is wrong.
- **Test emails with a chosen person's real part.** Rejected by the maintainer: somebody's dates would lie in another's mailbox.
