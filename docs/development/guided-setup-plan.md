# Guided setup: implementation plan

- Status: the plan of [ADR 0135](../architecture/decisions/0135-guided-setup-in-the-browser-and-one-recovery-kit.md)
  (the setup page and one recovery kit) and
  [ADR 0136](../architecture/decisions/0136-one-installation-in-charge-move-cancel-and-return.md)
  (which server is in charge), and accepted with them. A slice marked **ADR** builds on what they decide,
  and merges after them. The others change nothing they decide.
- Each slice is reviewed on its own, in a pull request on top of the one it needs. The maintainer approves
  them in five parts, once every pull request of a part has passed its review, and a part merges on that
  approval (decided 2026-12-27): (1) the backup states and the one recovery kit; (2) setting up a server;
  (3) bringing a church back from a backup; (4) moving, cancelling and going back; (5) the Dashboard's side,
  another address, and the acceptance runs. ROADMAP's *Future installation experience* changes in a pull
  request of its own.

**The goal:** a church administrator or volunteer installs, keeps, restores and moves Ekklesia alone,
from the browser. A church never loses access because the person who installed it is away.

## 1. The requirements, one by one

The maintainer's nine sections of 2026-12-25, numbered. The second column is what `main` has at
`6f27f3c`.

- **Exists:** done today, and kept.
- **Reuse:** the installer does it at the terminal; the page puts it in the browser.
- **Change:** it exists and has to work differently.
- **New:** nothing does it yet.
- **Conflict:** an accepted decision says otherwise, and the ADR named changes it.

### Installation

| | Requirement | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| 1.1 | One command is the only terminal step | **Change.** Clone, verify, answers file, install, and a terminal again for the owner and the keys | One line opens the page (0135 §2) | A6 |
| 1.2 | Secrets, services, storage and migrations by themselves | **Exists.** 24 steps. A first install's migrations run as part of the install the person starts | Kept | — |
| 1.3 | Ask for outcomes | **New.** 13 settings in an answers file; the proxy is never asked (#288) | 0135 §6 maps three outcomes to them | A5 |
| 1.4 | Carries on after closing, network loss, restart | **Reuse.** Every step is checked and can be run again. A person has to run it | The page's work is a unit of its own (0135 §3) | A4b |
| 1.5 | Existing proxies, DNS and tunnels, never overwritten | **Exists** (0104, 0109, 0113) | Behind "We already have something for this". The page shows what to add there, checks it, and changes nothing | A5 |
| 1.6 | Cloudflare not required | **Exists** | Only one choice inside *Anywhere* asks for it (0135 §6) | A5 |
| 1.7 | Branding, mail, displays, modules in the Dashboard | **Exists** (0102 §2) | The Overview leads to them | A7 |
| 1.8 | The installer closes itself | **New** | Connector, socket, units, pairing keys and port gone, and checked (0135 §4) | A4b |

### Recovery kit

| | Requirement | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| 2.1 | Pairing code and recovery code independent, from secure randomness | **New** | Two separate draws (0135 §4, §7) | A3, A4a |
| 2.2 | Enough entropy, never in logs, telemetry, URLs, diagnostics | **Exists** for today's keys: 200 bits, terminal only | 120 bits, never in a URL. Searched for by value after every scenario. There is no telemetry | A3 |
| 2.3 | Enough to find and open backups without the server | **Change.** Two records and a printed key line | One kit | A3 |
| 2.4 | Marked confidential | **New** | On the page itself | A3 |
| 2.5 | Download or print | **Conflict** with the decision that it is shown only on the terminal | 0135 §7 | A3, A5 |
| 2.6 | Confirm it is kept | **Change.** Every key typed back from two copies | The last group from the copy | A3 |
| 2.7 | Make a new one, after signing in again | **New.** Keys can be added to the repositories; nothing makes a new record | 0135 §7 and §8 | A3, C3 |
| 2.8 | Changing place, login or keys never strands old backups | **New** | A new login ends with a new kit for the same backups. Another place ends with a new kit too, and the old place keeps opening with the old one | C5 |
| 2.9 | Say which backups need which kit | **New** | Kit numbers, and a record of what each opens | A3, C3 |
| 2.10 | QR on the kit, offline | **New** | Possible without any service. Later, as its own piece | Later |

### Backups

| | Requirement | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| 3.1 | Find network storage | **New** | Multicast DNS, ten seconds, from a short-lived container | A5 |
| 3.2 | Type it by hand | **Reuse** | Behind "Somewhere else" | A5 |
| 3.3 | Check connection, permission, space | **Change.** Login and encryption are checked. Space is not measured | A write test, and free space against need (0135 §9, amends 0103) | **A1b** |
| 3.4 | A first backup, checked, before "working" | **New.** The first one is the next night's | Runs after the kit, and is restored once to check it | **A1a** |
| 3.5 | Skipped, configured, successful, failed, overdue | **Change.** Failed, overdue and "never yet" are all "Needs attention" | Six states (0135 §9) | **A1b** |
| 3.6 | Skipped is never shown as good | **Exists** in the Dashboard ("Not set up"), and in Doctor | Kept, and on the Overview | A7 |
| 3.7 | Status stays visible | **Exists** in Settings → System (0130) | On the Overview too while something is open | A7 |

### Restoring

| | Requirement | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| 4.1 | Upload the kit | **New** | The PDF is read back | B3 |
| 4.2 | Type it from paper | **Reuse.** Up to 14 keys today | One code, and the place's login on the same page | B3 |
| 4.3 | Find typing mistakes | **Change.** One check code for a whole key | One check character in every group of four | A3 |
| 4.4 | Find the backup place | **New** | As 3.1, tried with the kit's place first | B3 |
| 4.5 | Type the place by hand | **Reuse** | As 3.2 | B3 |
| 4.6 | Newest good backup by default | **Exists** | Kept | — |
| 4.7 | Older ones | **Exists** (`--run`) | A list with times | B3 |
| 4.8 | Check integrity and compatibility first | **Exists:** manifests, anchors, the migration plan, the release's own checkout | The page fetches and verifies the right release itself | B2 |
| 4.9 | Another web address | **Conflict.** A takeover needs the run's own names, and no command changes them | Another address chosen with the restore, before anything is made (0135 §10) | B4 |
| 4.10 | Carry on after an interruption | **Reuse.** The same command, with the keys typed again | The page goes on. The kit is asked for again only after a restart | B2 |
| 4.11 | Everything the backup contract covers | **Exists** (0102 §11), with its tests | The acceptance data has one of each: people, roles, settings, files, a module's data, branding | B5 |
| 4.12 | No success before the checks passed | **Exists:** isolated until Doctor is ready | The page's last screen waits for it | B3 |
| 4.13 | Say what time the data is from | **Reuse** | On the choice, and at the end | B3 |

### Moving

| | Requirement | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| 5.1 | "Move to a new server" | **New.** `backup --quiesced`, then `fence`, then `restore`, by hand | One action (0136 §3) | C1, C4 |
| 5.2 | Say the downtime, check first | **New** | 0136 §3, step 1 | C1 |
| 5.3 | Stop new writes | **Exists** (quiesced backup) | Kept | C1 |
| 5.4 | Last backup, checked | **Exists**, as two commands | One step | C1 |
| 5.5 | Old server offline | **Change:** `fence` is for good | Offline, and it can come back | C1 |
| 5.6 | The same line on the new server | **New** | 0135 §2 | A6 |
| 5.7 | Restore, with the kit | **New** | As above | B3 |
| 5.8 | Restore and check | **Exists** | Kept | B2 |
| 5.9 | The new server is in charge | **Change.** Nothing records it | A claim (0136 §1) | B1 |
| 5.10 | Nothing deleted on the old one | **Exists** | Kept | C1 |
| 5.11 | Never two at once, with their jobs and mail | **Change.** Isolation covers the new one. Nothing covers an old one that starts again | 0136 §2 | B1 |
| 5.12 | Not only the person's answer, and say the limits | **Conflict.** Today it is the person's answer | 0136 §4, limits in §8 | B1, B3 |

### Cancelling, and going back

| | Requirement | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| 6.1 | Cancel and resume | **Conflict.** `fence` has no undo | 0136 §5 | C1 |
| 6.2 | Only while the new one is not in charge | **New** | Both need the same number, and only one gets it | B1, C1 |
| 6.3 | Never two dead servers | **New** | Cancel works until the new one is in charge | C1 |
| 6.4 | Later, only with its newer data in mind | **New** | 0136 §6 | C2 |
| 6.5 | Sign in again for such actions | **Change.** Root and a typed name | An owner's password or the kit, checked by the installer | A4b, C4 |

### Errors

| | Requirement | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| 7.1 | Power loss | **Exists** for install, upgrade, backup and restore, by stopping them at every step in CI | Real power cuts on running machines | A8, B5, C6 |
| 7.2 | Network interruptions | **Reuse** | A sentence and Try again | A5 |
| 7.3 | Backup place gone | **Exists** in Doctor and Settings | A sentence in the page | A5, B3 |
| 7.4 | Wrong code | **Change** | Which group, or "another installation's kit" | A3, B3 |
| 7.5 | Damaged or incompatible backup | **Exists:** refused | A sentence, and the next older backup offered | B3 |
| 7.6 | No space | **Change.** The server is checked, the share is not | Both, before anything starts | **A1b** |
| 7.7 | Expired Cloudflare key | **Reuse.** Renewal failures are watched (0112 §6) | The page takes a new key | A5, C4 |
| 7.8 | Failed migration | **Exists:** stops, and an upgrade rolls back | A sentence | A5 |
| 7.9 | Restore fails on the new server | **Change** | Try again, another backup, or cancel on the old one | B3, C1 |
| 7.10 | Try again safely, never an early success | **Exists** as the installer's rule | Kept | — |
| 7.11 | Plain words, details to open | **New** | 0135 §11 | A4b |

### Interface

| | Requirement | What happens | Slice |
| --- | --- | --- | --- |
| 8.1–8.5 | Same look, few decisions, phone, advanced hidden, no extra screens | The approved screens, with states added to them and no new step in the main path | A5, B3, C4 |
| 8.6 | Accessibility, keyboard, progress | Checked by a tool and by keyboard alone in every browser run | A5, B3, C4 |

### The six points of 17:12 UTC

The maintainer's second message, after approving the screens.

| | Point | Today | What happens | Slice |
| --- | --- | --- | --- | --- |
| R1.1 | Only at church: no domain, no Cloudflare, nothing on the internet | **Change.** Possible with `CERTIFICATES=private-ca`, but the names have to be typed into every device or a DNS server | `church.local`, which the server answers for itself, and a certificate each device trusts once | A2, A5 |
| R1.2 | Anywhere: Cloudflare, ordinary DNS and a router, or the church's own | **Exists** at the terminal, all of them | Three ways in the page, offered by a development build alone until the release that has the checks for a public address (0160 §3). *From that release (ADR 0161):* a public address beside the inside one, through Cloudflare or the router; the church's own web server not for now | A5 |
| R1.3 | A trial without a domain, its limits said | **Exists** (0125) | In the page, before it starts and at the end | A5 |
| R1.4 | Ask only what the choice needs | **New** | 0135 §6's table is the list of questions | A5 |
| R1.5 | What the church runs stays the church's | **Exists** (0104 §10, 0109) | Kept, and compared before and after in every run | A5, A8 |
| R1.6 | The choice is enforced and checked | **Change.** Ports and listeners are checked. A port forwarded by mistake would open a private installation | The managed proxy also refuses visitors from public addresses in private mode, and the person's own device tries the address | A2, A5 |
| R2 | Pairing that never passes a certificate warning | **New** | The page comes from GitHub Pages and reaches the server over an encrypted connection the code proves (0135 §4) | A4a |
| R3 | The kit's wording, kit and backups as two things | **New** | 0135 §7 | A3 |
| R4 | Six states, a reminder that stays and leaves by itself | **Change** | 0135 §9 | A1b, A7 |
| R5 | The approved design, dark and light by the device, keyboard open | **New** in code | 0135 §12, scenario 10 | A5, A7, B3 |

## 2. The slices

Each has its own tests. A release is useful without the next one.

### Release A: a new church server, from the browser

A4a also needs GitHub Pages switched on for this repository, which only the maintainer does.

| Slice | Delivers | Needs | ADR |
| --- | --- | --- | --- |
| **A0** | The two-server laboratory (§3), running today's terminal installer, so there is a baseline | — | — |
| **A1a** | The first backup and its restore check right after setup | — | — |
| **A1b** | A write test and the free space on the share; the six backup states in the report, Doctor and Settings → System | A1a | 0135 (amends 0103 and 0130) |
| **A2** | The installer's own additions for the page, each useful at the terminal too: a name on the local network (`ANNOUNCE`), private mode refusing public visitors, finding network storage | — | 0135 |
| **A3** | The kit: code, checks, derivation, PDF and reading it back; the kit record; one kit in place of two records, at the terminal too, for new and existing installations; a new kit in place of a lost one, at the terminal | — | 0135 |
| **A4a** | Pairing: the page's first screen and its publication on GitHub Pages, the connector, the code, its limits, coming back; tested in every browser | — | 0135 |
| **A4b** | The page's frame: the request list, the installer's side, progress, errors, closing | A4a | 0135 |
| **A5** | The page's install flow, with the three ways to be reached | A1a–A4b | 0135 |
| **A6** | The one line, and preparing the server | A4b | 0135 |
| **A7** | The Dashboard's Overview: what is left to set up, and the backup state | A1b | 0135 |
| **A8** | Acceptance: scenarios 1, 7 and 10 of §3; the deployment guide | A5–A7 | — |

Until release B a restore is still at the terminal, with the kit's one code in place of the keys.

### Release B: restoring from the browser

| Slice | Delivers | Needs | ADR |
| --- | --- | --- | --- |
| **B1** | Claims, the sign of life, the check every minute, the gate at the start | A0 | 0136 |
| **B2** | The restore and takeover without a terminal, from a kit; fetching the backup's own release; going on after a restart | A3 | 0135 |
| **B3** | The page's restore flow: upload, paper, finding the place, older backups, a server that is still running, errors | A5, B1, B2 | both |
| **B4** | Another web address | B2 | 0135 |
| **B5** | Acceptance: scenarios 2, 3, 4, 7, 8 and 10 | B3, B4 | — |

### Release C: moving, cancelling, a new kit

| Slice | Delivers | Needs | ADR |
| --- | --- | --- | --- |
| **C1** | `move` and `cancel` | B1 | 0136 |
| **C2** | Bringing the old server back later | C1 | 0136 |
| **C3** | A new kit from the page, and backups that were left for later | A3 | 0135 |
| **C4** | The page's side for an installed server, opened from the Dashboard | C1–C3 | both |
| **C5** | Another backup place or another login for it, and which kit opens what | C3, C4 | 0135 |
| **C6** | Acceptance: scenarios 5, 6, 8 and 9 | C5 | — |

**Later:** the QR code on the kit, a break-in's recovery in the browser, a
ready-made image to download instead of building it, a machine image that needs no
terminal, and *Only at church* with a web address at Cloudflare, whose certificate every device
trusts by itself (in the terminal until then).

**Shared files:** A1b and A7 touch Settings → System and the Overview; the shell's current work merges
first. The installer's file is changed by one slice at a time, and its suites grow in sections of
their own.

## 3. The acceptance runs

**What counts:** running servers, a real browser, real data, and a check of what is underneath. A
screen that says "done" proves nothing here.

**The laboratory (A0).** Three machines on one private network:
- two virtual servers with a fresh, unmodified Debian or Ubuntu, real systemd, their own Docker, and
  nothing installed for the test;
- one storage machine that offers an SMB 3 share with encryption, and announces itself as network
  storage does;
- the two test releases that the upgrade suite already makes, on its stand-in for GitHub, so that the
  one line, the verification and the download are the real ones. The stand-ins that exist for
  Cloudflare and for certificates are used the same way;
- a power cut is the virtual machine killed, never a clean stop.

It is started from the repository, by hand and every night, not on each pull request, and keeps
screenshots, the installer's output and the check's results. It needs a machine that can run virtual
ones. GitHub's Linux runners allow it without promising it, so A0 shows whether it holds. If it does
not, the two servers are systemd containers on the runner, as the backup suite does today for one,
and the power cuts are run on hardware the maintainer offers.

**The data.** One set, made once through the product: several people and roles, a changed setting, the
church's name and logo, uploaded files, a module with its own data, a paired display, audit history,
and entries made after the last backup. A comparison reads both sides through the API and the
database and lists every difference.

| | Scenario | It passes when |
| --- | --- | --- |
| 1 | **Fresh install** | From an empty server, one line, then only the browser. Once for each way of 0135 §6, with the church's own proxy, tunnel and records compared before and after. The first account signs in from another machine, and what the choice forbids is refused. Doctor is ready, a first backup was restored once, and nothing answers on setup's port |
| 2 | **Restore on a clean server** | The first server is destroyed. The second has everything the last backup had, and says its time |
| 3 | **Only paper** | As 2. The test gets only what is legible on the printed page, read from a picture of it |
| 4 | **An older backup** | What was added after it is absent, everything before it is there, and the page said so beforehand |
| 5 | **Move** | Nothing is missing, entries of the last minute included. The old server is offline and untouched |
| 6 | **A move that fails, then Cancel** | The new server fails in three ways: no space, a damaged download, power. The old one runs again with every entry, and the new one can't take over any more |
| 7 | **Interruptions** | Power cut in every step of install, first backup, restore and move, one run each, then carried on in the same browser, which is asked again for a password or a kit's code that was only in memory (0135 §4). The browser closed, and the network gone, in between. After a restart no other browser gets in, and nothing comes back for one whose way back has ended: setup closed, the line run again, or a day without use, the server off for part of it |
| 8 | **Both servers on** | The old one switched on after a restore, after a move, and with the share away at first. Within its limits (0136 §8) only one sends mail, runs jobs and writes backups. **The old one cut off from the share and still serving:** the new one refuses while it answers, asks for the person's word when it does not, and the old one stops within a minute of reading the share again. Cancel and takeover at the same moment, repeated, and with one of them held up or cut off between the steps of its claim (0136 §1) |
| 9 | **A new kit** | With and without the old one. Backups from before and after open as the page says, and the old kit stops where the page says |
| 10 | **Phone** | 1, 2 and 5 in a phone-sized browser with touch, in light and dark, with the keyboard of a phone taking its room. Nothing needs sideways scrolling, and the kit can be saved and found again |

Beside them, in every run: wrong and expired pairing codes, a server that doesn't know the code, wrong
kit codes, an expired Cloudflare key, a share that is full, read-only or
away, a damaged backup, no internet; a search of every log and file for the secrets that were used;
and an accessibility check with the keyboard alone.

**The last check is a person, alone.** Someone who has not seen the product, with one line of paper
that says "Set up this server for a church, then pretend it burned down and bring it back on the
other one." They get two servers, network storage, a domain and a phone, and no help from a person, a
guide or an assistant. Where they stop, the product is wrong, and it is fixed before the release. It
is one sitting, after every scenario above has passed.

## 4. To find out while building

- Whether Cloudflare's prefilled key page includes the tunnel's permission, on a real account. The page
  asks for it by its number, in the form for the keys of one account (0109 §3). If it isn't there,
  *Anywhere* takes one more click there.
- Pairing in Firefox, in Safari and on iPhones, first on GitHub's own runners, and at the end on real
  phones. Chromium works (0135 §4).
- Whether Chrome starts to ask before WebRTC reaches the local network, as it does for other
  connections, and how the page then says so.
- How often routers refuse a private address from public DNS, before a web address is offered for
  *Only at church*.
- Names ending in `.local` on the displays churches use, and whether those can be told to trust a
  certificate. Where they can't, the page recommends a web address.
- Making a file only where there is none, on the storage devices churches have, not only on Samba
  (0136 §1).
- How long the first install takes on a small computer, since the image is built on the server.
