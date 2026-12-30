# 0174: A published roster can have a public page

- Status: Accepted on the maintainer's approval of the pull request that adds it. Not built.
- Date: 2026-12-30
- Records the maintainer's directions of 2026-12-30 (UTC):
  - **12:53:** the printed roster is on the pilot church's website and in its app today, as a picture, and many people look things up there during the
    month. It has to stay, and a better version is welcome;
  - **13:15:** the design is approved, and one should also be able to see the whole month. Once Ekklesia's own app is out and people are signed in
    there, that church no longer needs the page.
- **Amends,** each once the part it belongs to is built:

  | Decision | What changes |
  | --- | --- |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §3, §7 | A new way out: a page that anybody can open. Its entry comes first, with everybody on it. The finished page is kept on the server and shown again and again without a new entry, and whoever looks isn't recorded (§5) |
  | [0156](0156-modules-say-what-they-know-about-people.md) §2, §5 | A task can have the effect `public`, and an answer says `as: "public"`. Kinds of class `personal` only (§4) |
  | [0161](0161-when-the-dashboard-may-have-a-public-address.md) §7, with [0171](0171-links-in-emails-without-an-account.md) §9 | One more entry on the list of what answers without a sign-in, at the public name of the links in emails. It is the only page there that another website may show in a box (§7). 0161 says that nothing on its list tells what is installed. This page does, as the pages behind links do: one sees that the church has a roster, and who is on it |
  | [0169](0169-young-people-serve-by-name.md) §3, §5, §6 | A setting *on the website*, which 0169 §6 asked for, and one more question for a guardian (§3) |
  | [0172](0172-a-printout-can-be-saved-as-an-open-pdf.md) §1, §2 | A second kind of printout, for a website. The one for the team says that it isn't (§9) |

- **Leaves unchanged:** no module's route answers without a sign-in (0161 §7). Nothing `sensitive` or `safeguarding` gets such a page, and nothing
  about children except what 0169 allows.
- Waits for 0161 and for 0169 to 0172, which are in review.

## Context

Volunteers get their dates by email, and later in the month they look for that email. So churches also put the roster where everybody finds it: on
their website or in their app. Today that is usually a picture or a PDF of the printed page. It is hard to read on a phone, somebody has to replace it
by hand after each change, and it shows whatever stands on paper.

It works because it is easy: no sign-in, and an address that people know. Taking it away would send them back to asking around. Volunteers don't have
an Account yet, and Ekklesia's app comes much later (ROADMAP Stage 10).

**But a website isn't an email.** An email and a sheet on the wall reach people who serve. A website reaches everybody: search engines, collectors of
names, and somebody who shouldn't learn where a person will be on Sunday. That somebody serves in a church also says something about their faith. So
the page shows less than the email does, and nobody is on it without having been told.

The people in the examples are made up: Karen Lund; Theo Fields, who is 13; and Naomi, his mother.

## Decision

### 1. What it is

**A page of Core's that shows a published month, for reading only.** It has a plain address at the church's public name (0171 §9), such as
`go.example.org/roster`, and can stand in a box on the church's own website (§7). So the address that people know stays the church's.

| On it | Not on it |
| --- | --- |
| Dates, with the event's name and the time that the church announces | A person's own time, a room, a note |
| Ministries, positions, and names in a short form (§2) | A phone number, an address, a picture, a way to write to somebody |
| When it was last changed | Drafts, spots that are still open, who can't come, who planned it |

- **One date, or the whole month.** On a phone the reader chooses. A wide screen has the month.
- **The whole month includes the dates that are over,** in gray. When the month ends, by the church's own time zone, it goes by itself, also if no job
  runs. There are no older months. The next one stands beside it from the moment it is published there.
- **"Find your name"** picks out one person's dates. That happens in the reader's browser, and nothing is sent.
- **Nothing can be answered here.** The page says that whoever can't make it uses the link in their email.

### 2. How names read

- **One form for everybody: "Karen L."** The first name, and the first letter of the family name. Nobody can be set apart by the form, so it says
  nothing about age.
- **Two that would read the same get more letters,** as many as needed and three at most. That is reckoned from the names on the page alone, so it
  never tells that somebody else is hidden. If three don't tell them apart, they read the same, and finding shows both.
- **Somebody with one name** has that one. Which part is the family name, People says, not Core.
- **"Covered"** stands for whoever isn't named (§3). It is one word for every reason: said no, wasn't told yet, or has a limit.
- **A position can say what a name doesn't.** "Junior helper" says "young" beside any name, and Ekklesia can't recognise that. So whoever puts a
  roster on the website sees it first as it will read, and a guardian sees the very line (§3).

### 3. Who is named

0169 §3 gets one more setting, *on the website*. People keeps it, like the others, and it counts for this page and its PDF (§9) only. Another public
page that names people needs a question of its own.

| Who | At first | Later |
| --- | --- | --- |
| **An adult without a limit** | "Covered" | Named seven days after they were told, unless they said no |
| **An adult with a limit of 0169 §3,** for whatever reason | "Covered" | Named only after a yes of their own to exactly this. Being told changes nothing |
| **A young person who serves** | "Covered" | Named only after a guardian's yes to exactly this |

**Adults are told before, not asked.** Once, before their name is public for the first time, in an email of its own: "From January 10 your name is on
our website, as Karen L., with the dates you serve. If you don't want that, choose No here."

- **Nobody has to answer.** What is kept is "told on January 3, hasn't said no". Ekklesia never writes "agreed" about somebody who only didn't answer.
- **The seven days begin when the email has left.** If it comes back, or if Ekklesia may not write to this person, they haven't been told.
- **The email also says whom to call or write to** (0148 §3). So a no doesn't hang on the link, which may be closed just then, or missing where a
  church has no public address.
- **Without an email address,** somebody from the church tells them and notes the day in People. It then says who noted it.
- **A church can tell everybody at once,** a week before its first month there. Then the page begins complete. Who is new later is told the same way:
  whoever has the permission of §4 is reminded, and starts it. Nothing is sent by itself.
- **No is always possible:** with the link in that email, or by telling somebody who looks after these settings. The link can take back only a no that
  was given with it. No update, import or merge ever turns a no into a yes (0169 §3).
- **It is People's own email and its own use of 0171.** The module that made the roster learns nothing of it. It isn't sent about a young person, or
  to somebody who has a limit.

**A guardian is asked in person,** by the office, together with the other questions of 0169 §5:

- The website is a question of its own, apart from the email and paper. It starts at no.
- **Naomi sees the line as it would stand there,** with date, ministry, position and "Theo F.", and reads: "Anybody can read this."
- **It isn't offered if somebody shouldn't learn when Theo serves** (0169 §5). Only the office's page says why.
- She takes it back by telling the office, and it ends with the agreement. When he turns 18 it stays as it is until he decides (0169 §12).

*This is the one place where the first approved design said "never" for a young person. The design of 13:15 has "no, until a guardian says yes to
exactly this".*

### 4. Who puts it there

- **It is off until the platform owner turns it on,** in Settings, *On the website*. That asks for the sign-in again (0165). The owner confirms that
  the church's volunteers know about it. It is shown as *confirmed by you*, never as checked.
- **A permission of its own,** apart from publishing in the Dashboard, sending and printing. It can be given for one ministry (0095), and nobody gives
  it to themselves (0154 §5).
- **Each ministry can stay off the website.** A new one starts off. Whoever has the permission for one ministry changes that ministry's part, and the
  others stay as they are.
- **From then on it belongs to publishing.** Whoever publishes a month and has the permission finds "On the website too" already chosen. If somebody
  without it publishes, the page keeps what it has, and whoever has the permission reads that there is something newer.
- **Whoever has the permission reads how many are "Covered", and not why.**

A module declares this as a task with the effect `public` (0156 §2). It can use another module's kinds, such as People's names, like the other ways
out. **Core refuses the task,** already when the module is installed, if one of its kinds isn't `personal`, or if the kind that holds the names
doesn't say which setting allows it (`onlyIf`, 0169 §6). The review before installing says **"Can put names on a page that anybody can open"**, and an
update that adds it is shown as new.

### 5. How the page is made

- **Core makes a finished copy.** The module says what stands where: dates, ministries, positions, and the ids of people. Core opens the names
  together with their setting, leaves out whoever's isn't "yes", shortens them, and draws the page in the church's look (0170). No code of a module
  runs in the page.
- **The entry comes first, with everybody on it** (0155 §7): "Your name was put on the church's website, until January 31". It is on disk before the
  copy can be seen. If it can't be saved, or openings have stopped (0155 §11), there is no new copy.
- **A copy is made whole, never edited.** A new one is made when a month is published there, when somebody's seven days are over, and after §6. Each
  has an entry of its own, and the one before is destroyed. In a person's history they are folded into one line: "On the church's website from January
  3 to 31". Taking it down is an entry too.
- **It is stored sealed,** under a key of its own, with the references of those on it. For as long as it can be seen, it is public. Afterwards it is
  `personal` again, and it also stands in backups. It is on Core's own list of what is about whom, so a request to erase finds it (0157).
- **A visitor's request opens nothing new.** Core answers it from the copy, and asks neither the module nor People.
- **Visitors aren't recorded.** There is nobody to name. The page sets no cookie, reads none, and loads nothing from anywhere else.
- **If openings have stopped,** the page that is there stays: its entry was made before. It can still be taken down.

### 6. Taking a name off

**First the page goes, then it comes back without the name.** That is the order for a no, a guardian who takes it back, an agreement that ended, a new
limit, a changed name, a merge, an erasure or a restriction (0157), and a ministry that is taken off the website:

1. **The copy can no longer be shown.** That commits together with the change itself, or neither does. No module has to remember it: Core does it
   whenever a name on the copy changes, or a setting that `onlyIf` names (§4).
2. Core makes a new copy, normally within seconds.
3. If it can't, **the page stays away.** It says "There is no roster here right now", and whoever has the permission is told.

A new roster is different: the copy that is there stays until the new one is ready.

**After a restore, a move, or going back to an earlier moment,** the page stays closed until somebody with the permission puts the roster there again,
and Core draws it anew. A backup may not know who said no since. So whoever's setting changed since then starts at no (0169 §12), and if the history's
copy can't show who that was, all adults count as not told. The public name itself opens again only by the owner (0161 §6).

### 7. The box on a website

**This is the one way in which another website shows something of Ekklesia's.** Public events (0.2.17) can use the same, for a page of their own that
their own decision describes.

- **Settings has a few lines to copy** into the church's website, once: a frame with the page's address, and a small script that fits its height.
  Where a website takes the script out, the box has a fixed height and scrolls.
- **The owner enters which websites may show it,** as exact `https` addresses, five at most and without a wildcard. Core sends them with the page as
  `frame-ancestors`. Without any, the page opens only at its own address. The older `X-Frame-Options`, which every other page also sends, has no way
  to name addresses, so this page doesn't send it. A browser checks every frame around the page and not only the nearest, and some website builders
  put such a box into a frame of their own. That is why it can be more than one address.
- **Only pages that are made for a box have this.** The pages behind links in emails, everything else at this name, and the Dashboard go on refusing
  every frame.
- **The page can't reach its neighbours.** For a browser all pages at one address belong together, and here that includes those behind links. So Core
  sends this one with `Content-Security-Policy: sandbox allow-scripts` and never `allow-same-origin`, with `connect-src 'none'` and `form-action
  'none'`. Its script then belongs to no address: it reads no cookie, opens no neighbour, and sends nothing. It is Core's own, the same for every
  church, allowed by its hash, and holds no name.
- **It works without the script too.** Then the whole month is there, without choosing a date or a name.
- **It tells the website around it one thing,** its height as a number.
- **It says `noindex` and `no-store`.** Search engines are asked to stay away, and nothing on the way keeps it. It has limits as 0161 §7 asks, and
  they have to allow a whole church behind one Wi-Fi on a Sunday.

### 8. When there is nothing to show

| What happened | In the box |
| --- | --- |
| The page was turned off or taken down, or no month is published there | "There is no roster here right now." It never says why |
| The page was never turned on | The address answers like any other unknown one, so nobody learns that there could be a roster |
| The public address is closed (0161 §6) | The box is empty, or shows a browser's or Cloudflare's own message. Settings and the Overview say so. The dates still stand in everybody's email |
| Something is being updated | The same for these minutes, because the waiting page (0152) refuses frames too. It then comes back by itself |
| The website isn't among those entered | The browser shows nothing. Settings says how to try it |

### 9. A PDF for the website

For a church without a public address, and in case a website or an app doesn't take the box. Somebody puts it there by hand, as today.

- **It is a printout by 0172,** with the names, the setting and the permission of this decision, and an entry of its own. It has the whole month, and
  says until when it holds.
- **Nobody can take it back.** So Core remembers, until that month ends, whom such a file names. If one of them is no longer to be named, whoever has
  the permission reads: "Somebody in the file of January 3 doesn't want to be there any more. Please replace it." It doesn't say who.
- **The team's printout says at the bottom that it isn't for the website,** on paper and as a PDF. A guardian who agreed to paper didn't agree to this
  (0169 §6).

### 10. It is a bridge, and stays small

The pilot church needs the page until its people are signed in in Ekklesia's app. So it does what stands here and no more: no answers, no comments, no
older months, no search across months. **One switch turns it off.** The copy is destroyed, and the box says that there is no roster here. A church
that wants to keep the page can.

**The page comes with 0.2.21, and the PDF for a website with task 55 in 0.2.22,** both before Roster is used for real in 0.2.23 (0169 §11). For that,
one of the two is enough. No release changes its number.

### 11. What this can't promise

- **What was public once can be kept.** A search engine that ignores the request, an archive, or somebody's screenshot can have a name after it is
  gone from the page. People and guardians are told so before.
- **A short name isn't anonymous.** Whoever knows the church knows who "Karen L." is, and a rare first name is recognised anywhere.
- **"Covered" can be guessed** by those who were there.
- **That a volunteer has read the email.** Ekklesia knows that it left, and whether it came back.

## What is tried first

Before anything is built on it, with an empty test page:

1. **The box on the pilot church's real website and in its app:** on a computer, an iPhone and an Android phone. Does it take the frame and the
   script? How many frames does it put around it? Does the app show the same? If it doesn't work, the PDF is the way, and the maintainer hears it
   first.
2. **The sandbox in the browsers that apps carry inside,** older iPhones included. Does choosing a date and a name work without an address of its own?

## What has to be shown

- **Who is named:** for every combination of settings, limits and days since the telling, the page is compared with a plain list. An email that came
  back counts as not told.
- **How names read:** two and three people who read the same, somebody with one name, other scripts. A hidden person with the same first name and
  letter changes nothing on the page.
- **What is on it:** the page is searched for everything else that Roster and People hold about these people. None of it is there, nor in its source.
- **Taking a name off:** at each step of §6 the process is ended, the database refuses, and openings are stopped. Once the change is saved, the name
  is never shown again. The same when two change something at once, and while a new copy is being made.
- **The entry can't be written:** no copy is shown. If it is written, it lists everybody on the page and nobody else.
- **A restore, a move, an earlier moment:** the page is closed. Put there again, it doesn't have a name that was taken off after the backup, also
  without the history's copy.
- **Neighbours:** a script that a test puts into the page reads no cookie, opens no page behind a link, and sends nothing. The Dashboard and every
  other path refuse to be framed, by an allowed website too. A website that isn't entered can't show the box.
- **The month ends** at midnight in the church's time zone, with the module and every job switched off, and when the clocks change.
- **Without the script** the whole month can be read. With a keyboard and a screen reader, a date, the month and a name can be chosen.
- **A thousand people behind one address** open the page within a minute, and each gets it. None of these requests asks for a person in the database.
- **Refused manifests:** a `sensitive` kind, and names without a setting.
- **The PDF** names the same people as the page, and the team's says that it isn't for the website.

## Consequences

- People keep the address they know. The page reads well on a phone, and follows each time a month is published.
- **It shows less than the picture did:** short names, and nobody who wasn't told.
- Before its first month there, a church sends one more email and waits a week.
- Core can now make something about people public. A module that wants it needs a setting to which people can say no.
- There is one way to put something of Ekklesia's into a church's website, with one rule for who may show it.
- What is published there is kept a second time, as a copy in Core. In return a visitor's request never reaches the module or People.

## Alternatives

- **No public roster until the app is there.** Rejected by the maintainer: people rely on it.
- **Go on uploading the printed roster.** Rejected as the lasting way: it has whole names, also of those who agreed only to paper, and is out of date
  after the first change. As a file made for the website it stays (§9).
- **Whole names.** Rejected: anybody can search for them, and the short form is enough to find oneself.
- **Never a young person.** The first design had it, and the maintainer could choose it. Rejected: "Covered" hides a no as well, so a guardian can
  decide.
- **Short names for young people only.** Rejected: the short name would then say who is young.
- **Name everybody without telling them.** Rejected: a website reaches everybody, and the safe setting has to be the one at first (0154 §2).
- **Wait for a yes from every adult.** Rejected: most never answer, and the page would stay empty. It holds for whoever has a limit.
- **One password for the page.** Rejected: after a month everybody knows it. Who should see more gets it in the email, after the code (0171).
- **Let each date disappear when it is over.** The first draft. The maintainer asked for the whole month.
- **A page of the module's own, or data that the website draws itself.** Rejected: 0161 §7, and names would leave without Core knowing whose.
- **A public name of its own for the box.** It would keep the neighbours apart without the sandbox. Rejected for now: each name needs its own
  certificate, checks and setup by the church. If the sandbox fails its trial, this is the way.
- **A plugin for each website builder.** Rejected: a frame works in most of them, and there would be many to keep up.
