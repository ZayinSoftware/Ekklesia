# 0161: When the Dashboard may have a public address

- Status: Accepted on the maintainer's approval of the pull request that adds it. Nothing built on it merges
  before that.
  It records the maintainer's decisions of 2026-12-29, 12:38 UTC, on the design:
  - it is approved as a whole;
  - once a release fixes a finding, an installation that hasn't updated keeps its public address for up to
    72 hours, with the exceptions in §4. This changes 0160 §3, where the address closes at once.
- §1, §6 and §7 amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: a second public name, for the
  keyholders' page alone. It follows the Dashboard's entry in the list of names, and has entrances, a list of routes and limits of its own.
- Amended by [0179](0179-a-copy-outside-the-building-follows-through-the-day.md) §2 (2026-12-31), once it is built: §3, a backup storage in the
  same machine isn't off the server, and neither is one of which nobody knows it. A copy outside the building is,
  if a whole nightly run was fetched from it and proven, files included.
- Date: 2026-12-29
- Decides what [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §3 left to it: how Ekklesia
  checks the conditions for a public address, and what happens when one stops being true. It keeps every
  condition on 0160's list. It ends the refusal and the exception in 0160 §3 with the release that has it.
- Amends:
  - 0160 §3, "If one of them stops being true, the public address closes": in one case it closes only after
    time to update (§4);
  - [0104](0104-installer-networking-proxy-paths-and-exposure.md) §2 (an installation is either private or
    public: from now on it is always reached from inside, and a public address is added to that), §6 (naming the
    host names stays required, and is no longer enough) and §9 (what a private installation may have: a public
    address that was added this way);
  - [0109](0109-api-managed-cloudflare-tunnel.md) §8 and
    [0113](0113-existing-cloudflare-tunnel-c1.md) §4 (only `tunnel-provision` reopens a
    closed path: one that these checks closed opens again when they pass, §6), and 0109 §8's clearance, which gets
    an end and says what runs, and its gate, which also stands in front of the managed proxy and chooses among three
    entrances behind it (§6);
  - [0112](0112-certificate-management-managed-proxy-and-dns-01.md) §3a (one certificate mode for an
    installation: the inside address and the public one may each have their own), and 0112 §2 with
    [0126](0126-attended-client-address-check-for-the-managed-proxy.md) §4 and §6 (the listener stays open
    whether or not visitors' addresses are known: not for visitors from outside), and 0112 §2, "no forwarding
    header is trusted": the gate in front of the proxy hands on the visitor's address (§6);
  - [0143](0143-modules-are-installed-from-the-dashboard.md) §5 and
    [0152](0152-the-platform-is-updated-from-the-dashboard.md) §5: when the door opens after a change, the public
    address opens only once what runs then has passed the checks, and never if the owner had closed it (§6);
    0152 §9: at the public address the waiting page answers only if that was open (§6);
  - [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §6 (what *Anywhere* means, and which ways
    it has);
  - [0130](0130-settings-system-reads-the-installation-report.md) §3 (System also says where the installation is
    reached);
  - [0031](0031-direct-object-delivery.md) and
    [0045](0045-split-dashboard-and-api-origins.md) (one address each for the API and for files: an
    installation with a public address has two, §1).
- §1, §3, §6 and §7 amended by [0171](0171-links-in-emails-without-an-account.md) (2026-12-30), once it is built:
  one more public name, for the pages behind links in emails and nothing else. It has an entry of its own in the
  record and the permit, needs neither two-step sign-in nor a single Account, and its pages say what their link is
  about.
- §7 amended by [0174](0174-a-published-roster-can-have-a-public-page.md) (2026-12-30), once it is built: one more
  entry at that name, for the published roster, which a church's own website may show in a box.
- Related: [0131](0131-two-step-sign-in-and-the-8-character-minimum.md) (two-step sign-in),
  [0165](0165-the-sign-in-is-asked-for-again-before-critical-changes.md) (asking for the sign-in again),
  [0152](0152-the-platform-is-updated-from-the-dashboard.md) (updates).

## Context

A Dashboard on a church's own network is protected first by the building: whoever tries something has to be
there. With a public address everyone on the internet is at the door, at any hour, and nobody sees them.

0160 §3 lists what has to be true before that, and says that the address closes when it stops being true while
the Dashboard goes on working inside the building. Two things stand in the way today:

- **An installation has one way in.** One that opens through a tunnel has no address inside the building. If the
  tunnel closed, nothing would be left, screens in the foyer included.
- **What is required is checked once,** when the path opens: Doctor's required checks and the first owner. Nothing
  looks again.

What exists and stays: every host name has to be named before anything opens (0104 §6); the gate in front of the
tunnel, which ends every connection within two seconds of a closed state and stays closed on any error, even if
nothing else of the installation runs (0109 §8); and an hourly task of root's that already looks after backups
and certificates.

## Decision

### 1. An installation is always reached from inside. A public address is added to that

- **The inside address comes first and never depends on the internet.** It is what *Only at church* sets up
  (0135 §6): one private address of the server, through the managed proxy, and nothing from outside.
- **The public address is a second thing beside it,** with its own record. It can be added to an installation
  that has none, closed, opened and removed, and none of that touches the inside address, the data, the
  Accounts, or a screen that uses the inside address.
- **The two have names of their own.** Inside it is `church.local`, or a name that the church's own DNS answers
  (0135 §6). The public one is a web address that the church owns. While that is open, it works in the building
  too, so most people only ever need to know one.
- **`church.local` needs trust once** on each device that uses it (0112 §3a). That is the owner's computer, and the
  screens. A name in the church's own DNS with a publicly trusted certificate (0112 §5) needs nothing.
- **Both are the installation's own.** The API trusts exactly the two, a signed-in browser belongs to the one it
  signed in at, a picture's address is given for the name the request came to, and a link in an email leads to the
  name the person asked from.
- **Screens in the building** are paired at the inside address. Setup says so when a public address is added,
  because a screen paired at the web address gets nothing new while that is closed.
- **A trial that is reached by its address alone (0125)** can't have a public address.

### 2. Three ways to a public address

| Way | Whose | What stands in front |
| --- | --- | --- |
| A Cloudflare Tunnel that Ekklesia makes | The church's Cloudflare account (0109) | Ekklesia's own gate |
| A Cloudflare Tunnel that the church made | The church's, with its token alone (0113) | The same gate |
| The church's router | Two forwarded ports, and a certificate from Let's Encrypt (0112) | Ekklesia's own proxy |

In each of them the last thing before the application is Ekklesia's, so Ekklesia can close it by itself.

**Through Cloudflare, the web address is one level below the church's domain,** such as `ekklesia.example.org`.
The certificate that comes with every Cloudflare account covers nothing deeper, and the one that does costs
extra. Setup says so as soon as a deeper name is typed, before it makes anything, and goes on only if the
account has a certificate for it.

**A church's own web server or another proxy can't make it public for now.** Whether that closes, and whether it
tells the truth about who a visitor is, depends on a program that Ekklesia doesn't run. It stays possible for the
church's own network (0104 §12, §13). When a church needs it for a public address, that is a decision of its own.

What a router or another program opens on its own, Ekklesia can't see. The gate in front of the managed proxy (§6)
closes a connection from outside unless the public address is open, whatever a router forwards. Only the checks
that a certificate needs get an answer.

### 3. The conditions, and who answers for each

"Not known" counts as no. None of them can be waived, by an owner, a setting or an answers file. A development
installation (`COMPOSITION=development`) may open the paths without them, holds invented information only, and
can't become a release's.

| Condition (0160 §3) | How it is known | Kept true by |
| --- | --- | --- |
| **No open security finding that applies** | The installed platform and every installed module are not on the list of §4 | The list, each hour |
| **The owner's two-step sign-in is on** | The database: the owner has a confirmed second step | Core refuses to turn it off, or to remove the last one, while the address is open. The terminal's way of removing it closes the address first |
| **The owner's Account alone,** while the platform owner exists | The database: one active Account | Core refuses to make or activate another while a public address is set up, and says why. The address can't be added while there is another |
| **No module with people's information before that installation is ready** | Core doesn't start one before then (0160 §2), public address or not | The check confirms that none runs |
| **Each visitor's real address is known** | A trial of the way itself (§5) | Repeated each day or each week, and each request without one is refused |
| **Every route that answers without a sign-in is on one reviewed list, each with its limit** | The release: the API doesn't start with a route that has neither a gate nor an entry (§7) | A test in Core |
| **The server's disks are encrypted** (0160 §3, Stage 2.5a's checks) | Doctor looks at every place where Ekklesia's data lies (0102 §16). Each is *detected* as encrypted now, or *independently verified*: somebody's record for exactly this storage | Each hour. One place that is *not encrypted*, or *cannot be confirmed*, closes it. A record ends with the storage it was made for, and with a restore or a move |
| **The installation could be brought back from outside the server** (the same) | A backup off the server that is complete, was checked, and is at most seven days old; and one that was restored to check it (0135 §9), at most 15 days ago | Each hour. What only warns, and what closes, is below |
| **Stage 2.5a's other open checks** | They are shown once, with published releases, and recorded in the repository before the release that ends 0160's refusal | A later release that breaks one is a finding, and the list of §4 names it |
| **Doctor's required checks** (0109 §6, 0113 §1), and database users that are separate | Doctor | Each hour |

**A backup that fails isn't yet a loss.** The backup off the server is what remains when somebody has got in, so a
public address needs it all the time, and not only on the day it opens. One bad night doesn't take it away:

| What is known | The public address |
| --- | --- |
| A nightly run failed, or several did, or the place can't be reached. The newest good backup is at most seven days old | Stays open. System and an email say what is wrong, and from when on it closes |
| The newest good backup is older than seven days, or none was restored to check it for 15 days | Closes |
| A check finds the backups damaged, or the last try to restore one failed and none has worked since. The place was removed, or replaced and has no good backup yet. No confirmed recovery kit belongs to them | Closes at once |
| Doctor can't tell, for example because what the backup reports is missing or can't be read | Closes: not known counts as no |

**Only the nightly backup counts here** (0102 §11), with its own check. The copy of changes that ADR
[0167](0167-changes-reach-the-backup-within-seconds.md) adds beside it neither opens the address nor closes it
(0167 §13).

**What applies later** changes with the platform owner. When 0077's administrators take the owner's place
(task 27b), the condition about two-step sign-in is about every administrator, and the one about a single Account
ends. What a staff Account needs for a public address is decided before the release that brings that, not here.

### 4. How an installation learns that its version isn't fit for a public address

- **One list,** a file on `main` that only the maintainer approves (indicatively
  `.github/not-public.json`). It has a number, which goes up by one with each change. An entry has an id that is
  never used again, and says: the platform or a module, below which version, and the moment from which on it has
  to be closed. It gives no reason, and names no finding.
- **The list can only close.** It can't open an address, name a file, or run anything. Somebody who could change
  it on the way could close a public address, and no more. An entry that was read once counts until the installed
  version is past it, whatever a later list says.
- **Each release carries the list as it was.** Its number is the lowest that this release accepts.

**What counts as reading it.** Each hour, an installation with a public address asks GitHub over a verified
connection which commit `main` is at now, and reads the file at exactly that commit. So an older copy that is kept
somewhere on the way can't pass for the newest. It is fetched like any visitor of the page would, and the
installation sends nothing about itself. A reading is good only if

- both answers came whole and in the same run, from the repository that the installer knows for releases, by its
  number and not only by its name (0108 §18);
- the time in GitHub's answers and the server's own differ by ten minutes at most;
- the list's number isn't below the highest that this installation has seen, nor below its release's, and a list
  with a number it has seen is the same list, byte for byte;
- it understands all of it.

| | While the address is open | To open it: the first time, by the owner, or after a restore or a move |
| --- | --- | --- |
| **A good reading** | Its entries count at once | Needed from this same run. An earlier one, or the release's copy, isn't enough |
| **No good reading:** GitHub can't be reached, or one of the first three points above isn't met | The last good one goes on counting, until seven days after it was made and never longer. System says so after a day, and at once if something was wrong and not only missing. Then the address closes | Refused |
| **The list is genuine, and this version doesn't understand it** | Closes at once. It may say "close" in a way that this version doesn't know | Refused |

**When an entry closes:**

| | What the entry says |
| --- | --- |
| A new finding could apply | It is looked at the day it is found. Until somebody has written down why it doesn't apply, it counts (0160 §3) |
| It lets somebody in without a sign-in, or it is being used | Closed at once, whether or not a fix exists |
| Any other that applies | Closed at once while there is no fix. With the release that has the fix, installations that haven't updated get **up to 72 hours**, so that an owner who isn't in the building can still update from outside. Then it closes |

- **The 72 hours are one fixed moment for everybody.** They begin when the first release with the fix was
  published. The entry names their end as a date and time, and a check on its pull request compares that with the
  release. They never begin when an installation reads the entry: one that was switched off, or couldn't reach
  GitHub, has what is left, or nothing.
- **They are for updating, not for opening.** An address that is closed when the entry is read stays closed until
  the update.
- **The moment can come earlier, and never later.** For each id the earliest one that was seen counts. If a fix
  turns out not to be enough, the entry names the next version and closes at once. There is no second 72 hours for
  the same finding.
- **What the installation keeps,** in root's own record: the highest number and that list's digest, each entry
  with its earliest moment, when the last good reading was made, and the latest time that it has known. A restore
  or a move may bring back an older record. That is why the address then comes back closed and needs a good
  reading first.
- **A clock that was set back gives no time.** If the server's clock is more than ten minutes behind the latest
  time it has known, it doesn't know the time, and the address closes until the clock is right.
- **The owner is told** by email and in the Dashboard, with the time: "Update by Friday 8:00, or the web address
  closes." The Dashboard leads to the update (0152).
- **The maintainer's private register** stays the place where findings are described. Before each release somebody
  compares it with the list, and tells the maintainer what that shows.

### 5. Knowing who a visitor is

Limits count visitors, and the audit names where something came from. Both are worthless if everybody looks like
one tunnel.

- **Through Cloudflare:** the server asks for its own web address, out through the internet and back in through
  Cloudflare. It has to see itself with the public address it really has. This finds a tunnel that hides visitors
  and an account that removes their addresses.
- **Through the router:** the server asks Let's Encrypt's staging service, which is made for trying, to check
  both ports, as setup already does (0135 §6). The proxy has to see that request coming from a public address
  that isn't the server's, the router's or Docker's. So nobody needs a second computer or a terminal for it.
  0126's attended check stays for the church's own network.
- **When:** before the address opens, then once a day through Cloudflare and once a week through the router,
  whose certificates can't be tried without end, and always after Docker or the way in changed. The gate and the
  proxy answer it, not the application, so it can run while only the waiting page is there (§6).
- **If the address is closed,** a trial needs a way in for a moment. The installer writes a permit for the trial
  alone, for five minutes at most, to an entrance where nothing else is, not even the waiting page (§6):
  - only while the owner is opening the address, which root's record notes with the time when that ends, or while the
    record says *open* and no permit holds;
  - under the record's lock, and never beside or over another permit. A change of what runs (§6) waits until the
    trial's permit is gone;
  - a *Close* takes it away like any other and ends the opening. The address opens only if the record still notes the
    same opening, or still says *open*, when the result is there. So a trial that ends after a *Close* opens nothing.
- **In between, each request decides for itself.** One that comes through a public way and doesn't say who the
  visitor is gets refused, as today (0017).
- **No visitor can choose the answer.** The address is taken from Ekklesia's own gate or proxy alone.
- **A limit counts a visitor's network:** one IPv4 address, or an IPv6 network as a whole, because one household
  has very many IPv6 addresses.

### 6. Opening, closing, and opening again

**Nothing is open without a permit that ends.** The permit is a small file of root's. It names the installation,
the public address and its way in, **exactly what runs there** (the platform's release and every module that is on,
each with its version and digest), and from when until when it holds. The installer writes it when every check has
passed for exactly that: for six hours, or for less if §4 ends sooner. The hourly task renews it. So if the task,
the database or the installer stops working, the address closes by itself within six hours. A check that says *no*
takes the permit away at once.

**A permit never opens what somebody has closed.** Root's own record says what the address is meant to be. No check
changes that, and no update, undo, module change or restart:

| In the record | Set by | Ended by |
| --- | --- | --- |
| **Open** | The owner opening it, with the sign-in asked for again | One of the next three |
| **Closed by the owner** | *Close*, in System or on the server | Only the owner opening it |
| **Not opened yet** | The first setup, a restore, a move on the new server | Only the owner opening it |
| **Removed** | The first step of removing it, whether or not Cloudflare has confirmed the rest (0109 §8) | Only setting it up again |

- **The checks decide only about an address that is meant to be open.** The installer writes a permit, the waiting
  page's below included, only while the record says *open*. It reads the record in the same step, under the lock
  that every change of it takes. A record that is missing or can't be read doesn't say *open*. Only the trial's
  permit (§5) can also exist while the owner is opening the address.
- **It doesn't stand in the database,** so an undo that puts the database back can't bring an older answer back. The
  old server keeps its own record in a move, so a cancelled one (0136) finds there what the owner had chosen.
- **A *Close* waits for nothing.** The API answers nobody at the public address from that moment. The installer
  writes it into the record and takes away whichever permit is there, also in the middle of a change. If a change
  and a *Close* are both asked for, the *Close* is carried out first.

**Two look at it, each by itself:**

- **The gate, the same one for all three ways.** Today 0109 §8's gate stands in front of the tunnel. From now on it
  also stands in front of the managed proxy, for whatever comes from outside through the router, and hands on each
  visitor's address. Outside is every address that isn't a private one (0112 §2), and a router that hides where
  visitors come from is found by §5's trial. It looks every second. A permit that is missing, unreadable, another
  installation's, not yet begun or ended is none. It also counts by a clock of its own that nobody can set, so no
  permit holds longer than it says.

  The gate passes the encrypted connection on and can't read what is asked for (0109 §8). So it decides by
  entrance. Ekklesia's own proxy behind it, the managed one or the tunnel's routing service, has three for the public
  address, each at a place of its own that only the gate reaches:

  | Entrance | What is there |
  | --- | --- |
  | **Application** | The API with the Dashboard, the files, and §5's trial |
  | **Waiting page** | 0152's waiting page, and §5's trial |
  | **Trial** | §5's trial, for an address that is closed |

  What an entrance has is fixed when the proxy starts, and it refuses everything else. It doesn't look at the permit
  and has no mode that could be the wrong one. **The permit names exactly one entrance.** One that names none, another
  or several is no permit. When the entrance changes, the gate ends every connection that it carries, so none goes on
  through the one it had before.
- **The API.** It compares the permit with itself, and answers nobody at the public address unless the permit names
  exactly the release and the modules that it has started. So a change that somebody forgot to close for opens
  nothing.

**When the permit ends or is taken away, nothing stays connected.** Within two seconds (0109 §8's bound) the gate
refuses every new connection from outside and **ends each one that it carries:** pages, live updates, WebSockets,
downloads and uploads. Refusing the next request isn't enough, because a stream never asks again. That is the same
through the router and through both tunnels. If the gate itself stops, its connections end with it. Connections at
the inside address go on. After it opens again, nobody has an old connection back: each new one passes the gate, and
each request on it the sign-in.

**While what runs is being changed, an open address leads to the waiting page, and a closed one stays closed.**
That is every time the platform is updated or put back, and a module is installed, updated, taken back, turned on
or off, or removed:

1. Before the API stops, the installer replaces the permit, in one step, with one that leads to 0152's waiting page
   and to nothing else, by that page's own entrance: not to the API, and not to the file storage. **Only an address
   that is open at that moment gets it:** the record says *open*, and the permit that is replaced still holds and
   is one for the application, never a trial's. The new one ends when that one would have ended. Without one to
   replace there is none, whatever the reason: the owner closed or removed the address, a condition isn't met, an
   entry of §4's list closed it, its permit ended, or it wasn't opened since a restore. Then nobody gets an answer
   there the whole time, not even the waiting page.
2. The change is made, tried behind its closed door, and decided (0143 §5, 0152 §5). If the server was switched off
   in between, the change goes on with the permit that is there, and never writes another one for the waiting page.
3. What runs now passes every check itself, from inside, also after an undo. The last good reading of §4's list
   counts, looked up for the versions that run now. Only then, and only if the record still says *open*, does it get
   a permit of its own. One that was written for what ran before never counts again.
4. If a check says *no*, the change stays as it was decided, the public address stays closed, and System says why.

So a change can end a check's reason, and often that is what it is for: an address that was closed because of a
finding opens by itself after the update that fixes it. What the owner closed it never opens.

**To open it,** a platform owner opens setup, from the Dashboard with the sign-in asked for again (0165), or with
the line on the server. The page:

1. lists the conditions, each met or not, and leads to what is missing: turning on two-step, the backup place;
2. asks for the web address, and the key from Cloudflare or the two ports of the router;
3. names the exact addresses that will open and has the owner confirm them (0104 §6);
4. tries the way (§5), then opens it, and says that it is open only once it was reached from outside.

**When it closes:**

| What happened | Closes | Opens again |
| --- | --- | --- |
| A condition is no longer met | At once when the check sees it, at most an hour later. What Core itself could change is refused before it happens (§3) | By itself, when every check passes again |
| The checks couldn't run | Within six hours | By itself, when they run and pass |
| What runs is being changed | Before it stops. If it was open, only the waiting page answers | By itself, when what runs then has passed every check |
| The owner pressed *Close* | At once. No password: closing is never the dangerous direction | Only when the owner opens it, with the sign-in asked for again |
| A restore or a move | It comes back closed. The new server passes every check itself, and the way in is bound to it (0123, 0136) | When the owner opens it in setup, at the names the backup had |
| It was removed | For good, at Cloudflare too (0109 §8) | Set up again |

- **Several reasons can hold at once.** It opens by itself only when the record says *open* and no other reason is left.
- **What stays when it is closed:** every setting, the certificate and its renewal, the tunnel at Cloudflare, and
  the inside address with everybody's sign-in there.
- **What a visitor sees:** Cloudflare's own page that the address doesn't answer, or nothing at all. Nothing says
  why.
- **What the owner sees:** System names both addresses, says *Open* or *Closed*, and gives the reason in one
  sentence with what to do. An email says the same when it closes or opens by itself, if mail is set up. Both
  are in the audit history.
- **While an update runs,** 0152's waiting page answers at the inside address, and at the public one if that was open.
  Inside, the Dashboard comes back when the update is decided. At the public address it comes back a little later,
  after the checks.

### 7. What the internet may ask without a sign-in

- **One list in Core,** as data: each route, why it answers without a sign-in, what it tells, and its limits, one
  for a visitor's network and one for all together. The API takes them from the
  list. It refuses to start with a route that has neither a gate nor an entry, and a new entry is a reviewed
  change with a test.
- **What may be on it:** the sign-in and password-reset routes that Ekklesia supports (#193), the Dashboard's and
  the screens' own files, the church's name and logo, whether the server is up, and a new screen that asks to be
  paired. None of them says what is installed, who has an Account, or which version runs.
- **A paired screen** is not a visitor without a sign-in: it has its own credential.
- **No module route is on it.** While a public address is set up, Core answers nobody at a module's route without
  a sign-in or a screen's credential, whatever the module declares. No published module has such a route today.
  Public events are the first, and get their own decision (0160 §3).

### 8. What this does not protect against

- **Somebody who has the owner's password, the authenticator app and time.** Two-step sign-in and 0165 make that
  hard, and the audit shows it.
- **A module's own code.** It runs inside the platform (0084 §3) and could reach out by itself. That is why the
  list of §4 names modules too, and who may bring code in is 0163's.
- **Cloudflare, and whoever holds the church's Cloudflare account.** They see what passes through (0109 §1). The
  router's way has nobody in the middle.
- **A flood of requests.** Limits keep the installation working for others as far as the church's connection
  allows. They can't make a connection larger.
- **Up to seven days without the list.** Somebody who keeps an installation from reaching GitHub can keep a new
  entry from it for that long. System says so after a day, and the address closes at the end (§4).

## Consequences

- An owner who isn't in the building can lose the way in when the address closes, and then somebody has to be
  there. The 72 hours in §4, the email and the terminal's way remain.
- Backups off the server that fail for a week close it too, and so does a change after which a check says *no*. An
  owner who changes something from outside is told so before it starts.
- The Dashboard in the building no longer needs the internet, for any installation.
- An installation can start on the church's own network and get its public address later, without installing
  again.
- A person who turns on two-step sign-in needs an authenticator app and has to keep the recovery codes. For the
  owner of an installation with a public address it isn't optional.
- Ekklesia's maintainer can close the public addresses of all installations by adding an entry. That is a power
  over installations that aren't theirs. It is limited to closing, public for everybody to see, and leaves the
  building's own way untouched.
- Until the platform owner is gone, a church has either a public Dashboard or staff Accounts, as 0160 says.

## What proves it

- **For each condition:** an installation where only that one isn't met refuses to open, and an open one closes,
  keeps its settings, answers inside, and opens again when it is met. The refusals in Core are called directly,
  not only through the interface.
- **What stays true:** encryption that ends or can't be confirmed for one place; one nightly run that fails, then a
  newest good backup of seven days and one minute; a restore check that fails; a backup place that is removed; a
  report that is missing. Each does what §3 says, and the warning alone closes nothing.
- **The permit:** missing, ended, unreadable, too long, or of another installation closes all three ways. With
  the hourly task stopped, the address closes by itself. With the server's clock set back, it isn't open longer
  than a valid permit allows.
- **Connections really end.** On each of the three ways a page that loads slowly, a live update, a WebSocket, a
  download and an upload are open while the permit ends by its time, is taken away by a check, is replaced by the
  waiting page's, and can't be read any more. The test counts them at the visitor's end: all are gone within two
  seconds, new ones are refused or get only the waiting page, and one at the inside address goes on.
- **The permit belongs to what runs:** the API started with another release, another module, another digest of the
  same version, or one module more or less than the permit names answers nobody at the public address. During an
  update, an undo, and each kind of module change, every path at an open public address leads to the waiting page,
  the file storage's too, until the new checks passed. A check that fails afterwards leaves it closed. The server is
  switched off at each step, and nothing but the waiting page has answered in between.
- **What was closed stays closed.** The address is closed by the owner; removed; half removed, with Cloudflare not
  answering; not opened since a restore; closed by a condition; closed by an entry, with no fix and after its time;
  and closed because its permit ended. From each of these an update, an undo, each kind of module change and a
  restart are run on all three ways, and the server is switched off at each step.
  - During it, every path at the public address, the waiting page's and the file storage's included, answers nobody.
  - Afterwards all checks pass on purpose. The first four are still closed, and only the owner's own step opens the
    first and the fourth. The others open if, and only if, their own reason is gone and no other one is left.
  - A *Close* right before a change, at each step of one, and right before the new permit is written, holds
    afterwards, also when an undo puts back a database from before it. A record that can't be read opens nothing.
- **The list:** an entry for the platform, for a module, with a later time, with no fix, and one whose moment passed
  before it was first read. A lower number than one seen, and than the release's. The same number with other content.
  A commit that isn't `main`'s. Half an answer, another repository, an unknown format. An entry that is gone, and one
  whose moment was moved back. None of them opens an address or gives more time, and each does what §4's tables say.
- **Its times,** each one minute before and one after: a day and seven days after the last good reading, the end of
  the 72 hours, and ten minutes between the clocks. The clock is set back an hour, a week, and to before the permit
  began, and forward past its end.
- **The first opening,** and the one after a restore from a backup made before an entry: refused without a good
  reading from the same run, also when the release's own copy has no entry.
- **Visitors:** two visitors from two networks are two, on every way. A made-up address in a header changes
  nothing. A hidden address stops the opening.
- **The three entrances,** on each way in, with the API, the file storage and the waiting page all running: every path
  of the other two is refused at each. A permit that names none, two or an unknown one opens nothing, and so does a
  proxy that didn't start.
- **A trial at a closed address:** only the trial gets an answer, and its permit is gone after five minutes, also if the
  installer or the server was ended in between. A *Close* before its permit is written, while the trial's connection is
  open, and between its result and the opening: the connection ends within two seconds, the address stays closed, and
  the result opens nothing. An update asked for during a trial begins after it, and shows no waiting page outside.
- **Routes:** the API doesn't start with a route that isn't on the list and has no gate, and every entry's limits
  hold for one network and for many.
- **The inside address:** sign-in, pictures, a module and a paired screen work there with the public address
  closed, and with the server's internet connection cut.
- **For real, before the release that ends 0160's refusal is published:** each of the three ways with a real
  Cloudflare account and a publicly trusted certificate (0123 §7 is part of it). And, on virtual servers, an
  installation made public with 0.2.13 is updated, moved and restored: it gets an inside address, comes back at
  its own names where everything is met, and closes where it isn't.

## An installation that is public already

- **Its update to the release that has this** adds the inside address, takes over its names and way as the public
  address, and runs the checks. Where one isn't met the update still finishes, the address is closed, and System
  says what is missing. A way in that was removed, or whose removal has begun, stays removed (0109 §8). For any
  other the record starts with *open,* because its owner had opened it. That happens once, and never again without
  the owner's own step.
- **One that is public through its own web server** closes (§2). The maintainer said on 2026-12-29 that no public
  installation exists.

## Order of the work

**Tried first,** because the design rests on them and they are read from documentation so far:

- 0109's gate stands in front of the pinned Caddy too, hands on each visitor's address, which Caddy takes from the
  gate alone, leads to one of the proxy's three entrances, and ends every kind of connection within two seconds while
  those from inside go on;
- the server's own request to its web address comes back through Cloudflare with the server's public address;
- Let's Encrypt's staging check arrives through a real router with an address that is neither the router's nor
  Docker's.

If one doesn't work that way, its part of the design comes back to the maintainer before it is built.

Then, each a pull request of its own, or several. The refusal of 0160 §3 is taken out by the last one.

1. The list of routes that answer without a sign-in, with its limits (§7).
2. App codes and recovery codes (0131, the first part of task 26d).
3. Asking for the sign-in again (0165).
4. Core's side of the conditions: its checks in Doctor, the refusals of §3, the two names, and what System and the
   email say.
5. The installer's side: a public address beside the inside one, the permit, the hourly check, the list, and how
   visitors are known. This is the largest, because the installer has one way in for each installation today. Its
   record and the permit hold a list of public names, each opened and closed by itself, though there is only one
   now. A second one, for a page that isn't the Dashboard, takes a decision of its own and stands behind the same
   gate, checks and list. The gate can tell it apart by the name that a connection asks for before it is encrypted,
   and leads it to entrances of its own, where the proxy refuses a request for any other name.
6. Setup's pages for adding, opening and closing it, and the owner's *Close* and *Open* in System.
7. The runs for real, with the maintainer's Cloudflare account and on virtual servers.

## Privacy (PRINCIPLES §17B)

- **Which information:** no new kind. What is already on the installation can now be reached from outside by the
  one person who can reach it inside. Through Cloudflare, that company's machines handle every page and file that
  passes, unencrypted for a moment. Setup says so where the way is chosen, and names the router's way beside it.
- **Why:** so that an owner can look after events and announcements without being in the building.
- **Who can then open it:** the owner alone, as before. No module with people's information runs before that
  installation is ready, and what a public address means for such information is one more question for 0164.
- **Where the entry is made:** opening, closing and each answer to a check that changes something, in the audit
  history. A visitor's network address is kept there as it is today, and nowhere else.
- **When it ends:** the installation keeps no list of visitors. Audit entries end as they do today. The hourly
  look at the list of §4 tells GitHub the server's own address, as the daily look for updates does already.

## Alternatives considered

- **One name for inside and outside,** answered differently by the church's own DNS. Nicer where a church has such
  a DNS, and most don't. Left until a church needs it: nothing here is in its way.
- **Close the tunnel and leave no way in.** Not chosen: the church's own building and its screens would go dark
  because of a condition that is about the internet.
- **Leave it open, and show a warning.** Not chosen: 0160 decided that it closes. A warning is read by the person
  who isn't looking.
- **Tell inside from outside by the church's own internet address,** and let everybody through one tunnel. Not
  chosen: many providers give one address to several customers, it changes, and it needs the internet to work in
  the building.
- **Let the owner waive a condition.** Not chosen: each of them protects against something that the owner can't
  see at that moment, and a person who took over the owner's session would waive it first.
- **Check only when an address is opened.** Not chosen: that is today, and conditions change afterwards.
- **A signature on the list, made again each day** by a workflow. Not chosen: the signature would say that GitHub
  ran it for `main` (0108 §18), and what GitHub answers about `main` over a verified connection says the same. It
  would need a second workflow that may sign, and one that stops running would close every address.
- **Let the proxy look at the permit at each request.** Not chosen: a connection that is open already isn't asked
  again.
- **Keep the address open through an update,** with the old permit. Not chosen: it says something about a version
  that no longer runs.
- **Install the fixing release by itself instead of closing.** Not chosen here: nothing updates without the
  owner's approval (0152). It could be offered later as a setting.
- **A sign-in page of Cloudflare's in front of the Dashboard.** Not required: it ties Ekklesia to one company, and
  no condition counts it. A church can add it by itself.

## Sources

- [Caddy's options](https://caddyserver.com/docs/caddyfile/options), read on 2026-12-30: its listener can take a
  visitor's address from a program in front of it, only from the addresses that are named (`proxy_protocol`). By
  itself it doesn't end a connection that is in use when its settings change, which is why the gate does it. To be
  proved with the pinned version when it is built.
- [Cloudflare's request headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/), read on
  2026-12-29: which header names the visitor, and that an account can remove or replace it.
- [What Cloudflare's own certificates cover](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/),
  read on 2026-12-30: the domain and names one level below it.
  [More than that](https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/) is a
  paid addition on every plan.
- Core `dc369c33`: `deploy/ekklesia-install`, `apps/api/src/`, `core/src/diagnostics/`.
