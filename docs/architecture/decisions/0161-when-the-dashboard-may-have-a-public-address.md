# 0161: When the Dashboard may have a public address

- Status: Accepted on the maintainer's approval of the pull request that adds it. Nothing built on it merges
  before that.
  It records the maintainer's decisions of 2026-12-29, 12:38 UTC, on the design:
  - it is approved as a whole;
  - once a release fixes a finding, an installation that hasn't updated keeps its public address for up to
    72 hours, with the exceptions in §4. This changes 0160 §3, where the address closes at once.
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
    closed path: one that these checks closed opens again when they pass, §6);
  - [0112](0112-certificate-management-managed-proxy-and-dns-01.md) §3a (one certificate mode for an
    installation: the inside address and the public one may each have their own), and 0112 §2 with
    [0126](0126-attended-client-address-check-for-the-managed-proxy.md) §4 and §6 (the listener stays open
    whether or not visitors' addresses are known: not for visitors from outside);
  - [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §6 (what *Anywhere* means, and which ways
    it has);
  - [0130](0130-settings-system-reads-the-installation-report.md) §3 (System also says where the installation is
    reached);
  - [0031](0031-direct-object-delivery.md) and
    [0045](0045-split-dashboard-and-api-origins.md) (one address each for the API and for files: an
    installation with a public address has two, §1).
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

What a router or another program opens on its own, Ekklesia can't see. The managed proxy closes a connection from
outside unless the public address is open, whatever a router forwards. Only the checks that a certificate needs
get an answer.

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
| **Stage 2.5a's open checks** | Those shown once, with published releases, are recorded in the repository before the release that ends 0160's refusal. The two that belong to one server are looked at there: Doctor finds the server's disk encrypted, or somebody's record that it is (0103 §3), and the nightly backup off the server works and was restored once to check it (0135 §9) | Asked when the address is opened. A backup that fails later is a warning, and doesn't close it |
| **Doctor's required checks** (0109 §6, 0113 §1), and database users that are separate | Doctor | Each hour |

**What applies later** changes with the platform owner. When 0077's administrators take the owner's place
(task 27b), the condition about two-step sign-in is about every administrator, and the one about a single Account
ends. What a staff Account needs for a public address is decided before the release that brings that, not here.

### 4. How an installation learns that its version isn't fit for a public address

- **One list,** a file on `main` that only the maintainer approves (indicatively
  `.github/not-public.json`). An entry says: the platform or a module, below which version, and from when. It
  gives no reason, and names no finding.
- **Each release carries the list as it was,** and an installation with a public address reads the newest one
  each hour. It is a plain file, fetched like any visitor of the page would. The installation sends nothing about
  itself.
- **The list can only close.** It can't open an address, name a file, or run anything. Somebody who could change
  it on the way could close a public address, and no more. An entry that was read once counts until the installed
  version is past it, whatever a later list says.
- **When it can't be read,** System says so after a day. After seven days without it the address closes, because
  nobody could tell the installation any more.
- **When an entry is made:**

| | What the entry says |
| --- | --- |
| A new finding could apply | It is looked at the day it is found. Until somebody has written down why it doesn't apply, it counts (0160 §3) |
| It lets somebody in without a sign-in, or it is being used | Closed at once, whether or not a fix exists |
| Any other that applies | Closed at once while there is no fix. With the release that has the fix, installations that haven't updated get **up to 72 hours**, so that an owner who isn't in the building can still update from outside. Then it closes |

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
  whose certificates can't be tried without end, and always after Docker or the way in changed.
- **In between, each request decides for itself.** One that comes through a public way and doesn't say who the
  visitor is gets refused, as today (0017).
- **No visitor can choose the answer.** The address is taken from Ekklesia's own gate or proxy alone.
- **A limit counts a visitor's network:** one IPv4 address, or an IPv6 network as a whole, because one household
  has very many IPv6 addresses.

### 6. Opening, closing, and opening again

**Nothing is open without a permit that ends.** The permit is a small file of root's that says until when. The
installer writes it when every check passes, for six hours, and the hourly task renews it. The tunnel's gate and
the proxy each look at it by themselves and let nobody in from outside without a valid one. So if the task, the
database or the installer stops working, the address closes by itself within six hours. A check that says *no*
takes the permit away at once.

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
| The owner pressed *Close* | At once. No password: closing is never the dangerous direction | Only when the owner opens it, with the sign-in asked for again |
| A restore or a move | It comes back closed. The new server passes every check itself, and the way in is bound to it (0123, 0136) | When the owner opens it in setup, at the names the backup had |
| It was removed | For good, at Cloudflare too (0109 §8) | Set up again |

- **What stays when it is closed:** every setting, the certificate and its renewal, the tunnel at Cloudflare, and
  the inside address with everybody's sign-in there.
- **What a visitor sees:** Cloudflare's own page that the address doesn't answer, or nothing at all. Nothing says
  why.
- **What the owner sees:** System names both addresses, says *Open* or *Closed*, and gives the reason in one
  sentence with what to do. An email says the same when it closes or opens by itself, if mail is set up. Both
  are in the audit history.
- **While an update runs,** 0152's waiting page answers at both addresses. The permit outlasts an update, and is
  renewed after it by the new release's own checks.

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

## Consequences

- An owner who isn't in the building can lose the way in when the address closes, and then somebody has to be
  there. The 72 hours in §4, the email and the terminal's way remain.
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
- **The permit:** missing, ended, unreadable, too long, or of another installation closes both kinds of way. With
  the hourly task stopped, the address closes by itself. With the server's clock set back, it isn't open longer
  than a valid permit allows.
- **The list:** an entry for the platform, for a module, with a later time, with no fix; a list that can't be
  read, is damaged, or no longer has an entry that was seen.
- **Visitors:** two visitors from two networks are two, on every way. A made-up address in a header changes
  nothing. A hidden address stops the opening.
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
  says what is missing.
- **One that is public through its own web server** closes (§2). The maintainer said on 2026-12-29 that no public
  installation exists.

## Order of the work

**Tried first,** because the design rests on them and they are read from documentation so far:

- the pinned Caddy looks at the permit's end at each request, and lets nobody in when it can't read it;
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
   record and the permit hold a list of public names, though there is only one now. A second one, for a page
   that isn't the Dashboard, takes a decision of its own and stands behind the same gate, checks and list.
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
- **Install the fixing release by itself instead of closing.** Not chosen here: nothing updates without the
  owner's approval (0152). It could be offered later as a setting.
- **A sign-in page of Cloudflare's in front of the Dashboard.** Not required: it ties Ekklesia to one company, and
  no condition counts it. A church can add it by itself.

## Sources

- [Caddy's placeholders](https://caddyserver.com/docs/conventions), read on 2026-12-29: a file's content and the
  present time can be read at each request, so the proxy can look at the permit's end by itself. To be proved
  with the pinned version when it is built.
- [Cloudflare's request headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/), read on
  2026-12-29: which header names the visitor, and that an account can remove or replace it.
- [What Cloudflare's own certificates cover](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/),
  read on 2026-12-30: the domain and names one level below it.
  [More than that](https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/) is a
  paid addition on every plan.
- Core `dc369c33`: `deploy/ekklesia-install`, `apps/api/src/`, `core/src/diagnostics/`.
