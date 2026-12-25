# 0135: Guided setup in the browser, and one recovery kit

- Status: **Proposed** (2026-12-25). Nothing security-relevant in it is built before the maintainer
  accepts it. It records the maintainer's direction of 2026-12-25:
  - **15:54 UTC**, during the attended 0.2.11 test: recovery asks for far too much typing, and the
    names and order of the keys at restore are not those at setup (#328).
  - **16:14 UTC:** the installer was meant to be guided by the product, in the browser, so that a
    person without technical knowledge can do it alone.
  - **16:41 UTC:** the screens' look, simplicity and flow are kept, with nine sections of
    requirements. [guided-setup-plan.md](../../development/guided-setup-plan.md) lists every one of
    them, with what exists, what changes and which slice does it.
- Date: 2026-12-25
- **On acceptance it amends:**
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) **§3** (a terminal or an answers
    file: a setup page too), **§12** (two printed records with four keys: one kit with one code) and
    the maintainer's two decisions of 2026-12-06 under **B3** (the record is split in two; it is
    shown only on the terminal, and typed back from two copies);
  - [0104](0104-installer-networking-proxy-paths-and-exposure.md) **§9** (nothing publishes a port
    or uses the host's network: the setup page's one port while it is open, and one short discovery
    container);
  - [0035](0035-initial-platform-owner-bootstrap.md) (the first owner's password is typed at a
    terminal: it may be typed into the setup page, and reaches the same command on its standard
    input);
  - [0130](0130-settings-system-reads-the-installation-report.md) **§1 and §3** (System's Backups card
    says "Backed up", "Needs attention", "Not set up" or "Not reported": §9's five states take the
    place of the first three, in the card and in the route's `state`);
  - [0103](0103-ekklesia-and-operator-storage-responsibilities.md) **§1 and §3** (capacity is the
    operator's, and Ekklesia adds no probe into the storage: §9 also reads the free space, as the
    server's own mount reports it, when a backup place is set up).
- **Builds on:** [0112](0112-certificate-management-managed-proxy-and-dns-01.md),
  [0109](0109-api-managed-cloudflare-tunnel.md), [0123](0123-managed-tunnel-ledger-backups-and-takeover-rebind.md),
  [0125](0125-address-only-trial-installations.md) (the networking paths, unchanged),
  and [0108](0108-github-native-releases-and-npm-staged-publishing.md) §18 (verifying a release before
  installing it).
- **Leaves as they are:** [0077](0077-administrative-authority-without-a-permanent-owner.md) §5's
  one-time enrollment link, and [0081](0081-encryption-keys-deletion-and-retention.md) §4's root-key
  kit (Stage 2.5b).
- **With it:** [0136](0136-one-installation-in-charge-move-cancel-and-return.md), which decides which
  server is in charge when an installation moves.

## Context

`deploy/ekklesia-install` installs, backs up, restores and moves an installation, and each of its
steps can be interrupted and run again. A person has to know which answers to write, though:

- **An install** for real use needs an answers file of about 13 settings, because the proxy is never
  asked (#288) and backups are quietly left for later. Its two recovery records hold four keys of 40
  characters, each typed back from two copies.
- **A takeover** needs 14 of those keys typed, a key line and the installation's name. In the
  attended test on 2026-12-25 it worked underneath, and the person doing it could not finish it, even
  with help.
- **After an install with backups, no backup exists** until the next night. Nothing says so, and
  nothing measures the space on the share.

ROADMAP, *Future installation experience* (2026-12-03) already has the direction: the command-line
installer becomes the engine behind a browser setup, it stays one installation path, and the ordinary
API never gets root or Docker's socket.

## Decision

### 1. One engine, and a page in front of it

- **`deploy/ekklesia-install` stays the only thing that changes a server.** The setup page collects
  answers, passes them to it, and shows its progress. Every check, step, record, verification and
  Doctor gate is the installer's. There is no second installation path.
- **The terminal keeps working** with an answers file, for people who want it and for tests.
- **The page asks for outcomes:** who can open Ekklesia, at which address, where backups go, the
  first account. The installer works out the rest. Anything the page decides by itself is in the
  saved answers, as if it had been given.
- **What belongs in the Dashboard stays there:** name, logo, mail, displays and modules (0102 §2).

### 2. One line on the server

`curl -fsSL https://raw.githubusercontent.com/ZayinSoftware/Ekklesia/main/setup | sudo bash`

- **It checks the server** (a supported system, systemd, memory, free disk space, the clock) and
  installs what is missing from the distribution's own packages, and Docker from Docker's package
  repository, whose signing key is pinned. It never replaces a Docker that is there: one that is too
  old stops it, with the reason.
- **It verifies the newest release before any of its code runs,** with `main`'s installer and
  `verify-release`, exactly as `deploy/README.md` describes today. The trust root does not change: it
  is `main` on GitHub, over verified HTTPS. A failure leaves nothing installed.
- **It opens the setup page** and shows its address, a QR code and the pairing code.
- **Run again, it carries on.** On an installed server it opens the page's other side: make a new
  recovery kit, move to a new server (0136).

### 3. Two processes, with the power on one side

| | The page | The installer's side |
| --- | --- | --- |
| Runs as | A container of the pinned Node image: not root, no capabilities, read-only, no Docker socket, no mount but the socket below and the progress file, read-only | Root, on the host, started by systemd for each request |
| Does | Serves the page, holds the browser's session, passes requests on | Checks and carries out one request |
| Can ask for | **A fixed list of typed requests**, one per connection, over a Unix socket only its user can open | — |
| Trusts | Nothing from the browser | Nothing from the page: it checks every value again |

- **There is no request that carries a command, a path or an option.** Each request's fields are
  checked by a helper in the Node image with no network, as the installer already does for what it
  reads from elsewhere (`backup-runs.mjs`, `release-authorization.mjs`).
- **Long work is a unit of its own,** so closing the browser, losing the network or a crash of the
  page never stops it. The page shows what the progress file says.
- **Authorization is checked by the installer's side, never by the page** (§8).
- **Secrets cross only on that socket and in pipes.** They are never an argument, an environment
  variable, a URL, a log line, the progress file or a saved answer. What must outlast one request is
  kept in root's memory-only directory under `/run`.
- **The ordinary API gets no power over the server:** no root and neither socket. It can only ask for the
  page to be opened (§8).

### 4. Who can open the page

- **Nothing listens until root ran the line.** The page listens on one private address of the server,
  on port 8443, never on every address and never on a public one. A server with only a public address
  is refused, with the reason. This is the exception to 0104 §9.
- **Pairing.** The code is 8 characters (40 random bits), works for 60 minutes and five tries, and
  belongs to the first browser that enters it. That browser then has a session cookie (`Secure`,
  `HttpOnly`, `SameSite=Strict`). Before that the page says nothing about the server. Another browser
  needs the line again, which ends the first one's session.
- **In the QR code** the pairing code is in the address's fragment, which a browser never sends. The
  page takes it out of the address bar at once.
- **The pairing code and the kit's code are independent:** two separate draws from the kernel's
  random source, never derived from each other, and the pairing code opens no backup.
- **Every request** must name the page's own address (`Host`), and every change its own origin. The
  page loads nothing from anywhere else, and sends a policy that says so.
- **It ends when setup ends.** The page, its socket and its units are removed, its certificate and
  its temporary name (§5) too, and the run checks that nothing answers on the port before it reports
  the end. Unfinished, it closes after a day without use, and the line opens it again where it
  stopped. While an installation is being set up, a restart of the server brings the page back for
  the same browser.

### 5. The page's address, and when it is trusted

- **It starts with one browser warning,** because a server without a name has no certificate a
  browser knows. The terminal says so beforehand.
- **As soon as setup can get a certificate, the page moves to a trusted name,** before the account
  and the recovery kit:
  - **Only at church, with a Cloudflare key:** the installation's own name, on port 8443. It leads to
    the server's private address.
  - **Anywhere, with a Cloudflare key:** a temporary name of the page's own in the same domain,
    leading to the private address. The installation's own name leads to Cloudflare and stays closed
    until `publish`, as today. The temporary record is removed at the end.
  - The browser's session moves with a single-use token that is valid for one minute.
- **Where setup cannot get one** (the church's own proxy or tunnel, port forwarding, a trial by
  address), **or the browser cannot reach the name** (some routers refuse private addresses in public
  DNS), the page stays where it is and says so in one line. It never sends a person to an address
  that does not answer: the page tries the name from the browser first.
- **Nothing is published before the first account exists** (0112 §4, 0104 §6), as today. ROADMAP says
  the account comes before networking. Here it comes after the certificate and still before anything
  is reachable, so that its password is typed on a trusted address. ROADMAP's sentence is corrected
  when this is accepted.

### 6. Networking, asked as outcomes

| The person chooses | The installer's answers |
| --- | --- |
| Only at church, domain at Cloudflare | `PROXY=caddy`, `CERTIFICATES=dns-01`, `PRIVATE=yes` |
| Anywhere, domain at Cloudflare | `PROXY=tunnel`, `TUNNEL=managed` |
| My domain isn't at Cloudflare | One more question, about what the church already has: another web server on this machine (`PROXY=existing` or `other`), a tunnel (`TUNNEL=existing`), or a router that forwards ports (`PROXY=caddy`, `CERTIFICATES=http-01`) |
| Just trying it out | `ADDRESS_ONLY=yes` (0125) |

- **Cloudflare is never required,** and nothing that exists is overwritten: 0104 §10's and 0109's
  rules hold for the one new kind of record, the installation's name leading to a private address.
  It is made only where no record is, is recorded in a ledger as the tunnel's are, and is removed or
  changed only while it is still the one recorded.
- **One key from Cloudflare for each outcome.** For *Anywhere* it is 0109 §3's administrative token,
  used and never kept. For *Only at church* it is 0112 §5's credential, kept for renewals.

### 7. One recovery kit

**The kit is one page, marked confidential,** as a file and on paper. It holds one code, the
installation's address, where the backups are and the login for that place, a number and a date, and
three steps to restore. It is all a person needs with a new server and a reachable backup place.

**The code** is 8 groups of 4 characters (A to Z, 2 to 7):
- 3 characters of each group are random and the fourth checks them: **120 random bits.** The check
  finds every single wrong character and every two swapped ones in a group. It depends on the group's
  place, so two swapped groups are found as well. The page names the group.
- **R, R′, K, the keys repository's password and the kit record's key are derived from it**
  (HKDF-SHA-256, one label each), in the format 0102 §12's keys have today. The repositories, their
  formats and what each key opens do not change. 120 random bits need no slow derivation, and restic
  applies its own.
- 0081 §4's root key is never derived from it, and it is never derived from that key.

**Making it:**
1. The installer's side draws the code and keeps it in memory only.
2. The page offers the kit to **download or print.** The PDF is made on the server, with nothing from
   outside. The code is not shown on the page itself.
3. The person enters **the last group from their copy.** It replaces typing every key twice.
4. Only then are the derived keys added to the repositories. Interrupted before that, the kit is
   worthless, and a new one is made.
5. The server keeps the keys' identifiers and the kit's number, never the code or a derived key.

**The kit record.** Beside the repositories on the backup place, one small file per kit holds its
number and date, the installation's name, which repositories it opens, and the audit signing key's
fingerprint. It is authenticated with a key only the kit gives, so a restore can trust the
fingerprint without anyone typing it. It holds no secret.

**Using it:** upload the PDF, which carries the same values in a line the page reads, or type the
code and the place's login from paper.

**A new kit:**
- **While the server works, it can always make one,** from the page, after §8's check. The server's
  own unattended keys add the new kit's keys to the data and anchors repositories. If the old kit is
  there too, its keys repository goes on. If it is lost, a new keys repository is made, with the
  signing key the server has.
- **The old kit keeps working until the new one is confirmed** and has opened every repository. Then
  its keys are removed, and the page says that the old one can be destroyed.
- **Removing a key does not undo knowledge** (0102 §12's stated limit). If someone else may have the
  old kit, the page offers new repositories and asks for a new password on the backup place. The old
  repositories stay, readable with the old kit, until the person removes them.
- **Another backup place, or another login for it,** makes the printed kit wrong, so the change ends
  with a new kit, and the old one keeps opening what is at the old place. The page lists which kit
  opens which backups, from the kit records, and never drops an old backup silently.
- **An installation with the two records of 0.2.11** makes a kit the same way. Its records keep
  working until then.

**A QR code on the kit** would hold the same line as the file, be read inside the page from a photo,
and never lead anywhere. It is left for later: it saves the typing for someone who has only paper,
and adds a camera library to the page.

### 8. Who may do what on an installed server

- **Opening the page is not enough.** Moving, cancelling a move, bringing a server back, making a new
  kit and changing the backup place each ask again for **a platform owner's password**, with whatever
  second step that account has, **or the recovery kit.** The installer's side checks it. Either one is
  enough, so a church is not locked out when the person who installed it is away, and also not when
  only the paper is left.
- **Making a new kit without the old one** also needs the line on the server, never only the
  Dashboard: a kit opens more than an account does.
- **From the Dashboard,** an owner who enters the password again can have the setup page opened. The
  API can do that one thing, by leaving one fixed request in a directory made for it, as Dashboard
  mail has its own (0102 §10). It cannot answer for the person: the page asks as above.

### 9. A backup place is not yet a backup

- **Finding it:** the page looks for network storage with a multicast DNS query from a short-lived
  container, for ten seconds at most. This is §9 of 0104's second exception. It can always be typed
  instead.
- **Checking it:** the login, SMB 3 with encryption (0103), that a file can be made, read back and
  removed, and **the free space** against what the installation needs. Only files the check made are
  touched, and only free space is read. Snapshots, redundancy, a second copy and keeping enough room
  over time stay the operator's, and are never tested (0103 §2 and §3). A place that reports no free
  space at all is taken as unknown, and named so.
- **The first backup runs right after the kit is confirmed, and is checked by restoring it** into a
  database of its own, as the weekly check does. A person need not wait on the page.
- **The Dashboard shows the state in words,** on System (0130) and, until setup is finished, on the
  Overview:

| State | When |
| --- | --- |
| Not set up | Skipped, or chosen for later |
| First backup running | A place is set, and no backup has been checked yet |
| Backed up | The newest backup is checked and recent, with its time |
| Failed | The newest try failed. The last good backup's time stays |
| Overdue | No good backup within the limit |

  "Backed up" is never shown before a backup has been restored once to check it. The words still come
  from the one function that Doctor's checks feed (0130 §3), and an installation without the
  installer's report still says "Not reported".

### 10. Restoring

The page restores with 0102 §15's steps and checks, unchanged. What it adds:
- **The kit is asked for once.** If the server restarts in the middle, it is asked for again, because
  it is never stored, and the restore goes on where it stopped.
- **The newest complete backup is chosen,** and older ones are a tap away. Backups that are not
  complete are not offered.
- **The release that made the backup is fetched, verified and used,** because a restore must match
  its database. The page and the older installer agree on a versioned set of requests from the first
  release that has the page. A backup from before that is restored at the terminal.
- **Another address:** the restored installation may be given a new one before it leaves isolation.
  The page says what follows: people sign in again, displays are paired again, and passkeys of the
  old address stop working (0131).
- **"Everything is back" appears only after Doctor's required checks and publication,** with the time
  of the backup it is from. If a later time was possible, the page says what may be missing.
- **Another server may still be running the installation:** 0136 decides that.

### 11. When something goes wrong

- Every failure has a plain sentence, what to do next, and **Details**, which holds the installer's
  own sanitized message and the step's name for someone who helps. Details never hold a secret, a
  host name of the church's network, or raw output.
- What can be tried again has **Try again,** which runs the same step. What cannot says so, and says
  that nothing was changed or lost.
- The causes the page must tell apart: no internet, wrong code (which group) or a code of another
  installation, the backup place not reachable, its login refused, no encryption, no space there or
  here, a Cloudflare key that expired or lacks a permission, an address already in use, a backup that
  is damaged or from a newer release, a failed database step, and a failed health check.

### 12. The page's look, and its limits

- It uses the platform's design tokens (0039), in light and dark. It is plain HTML that works before
  its small script loads. It never names the product where the church has a name (0046).
- It is usable with a keyboard and a screen reader. Progress is announced as text, not only as a bar.
- The main path keeps the screens the maintainer approved. States are added to them, not screens.
- It lives with the installer in `deploy/`, not in a surface: it runs before any image, API or
  account exists, and imports nothing of the platform but the tokens, as a checked copy.

## What this gives up

- **Whoever has the kit and can reach the backup place can read everything,** and could sign false
  audit checkpoints. Until now that took both records.
- **A file can be copied** from a computer or a mailbox. A record shown only on the terminal could
  not.
- **One group typed back** proves that a copy exists, not that every character on it is legible. The
  check in every group finds that at the restore.
- **Until the page has a trusted address,** someone who can already tamper with the church's network
  could read what is typed: the pairing code, the Cloudflare key, the backup login, and at a restore
  the kit.
- **The setup line trusts GitHub,** as `deploy/README.md` does today, and installs Docker without
  asking when there is none.

## Alternatives considered

- **Only shorter terminal prompts.** Still a terminal, and still an answers file.
- **Setup inside the API or the Dashboard.** It would need root or Docker's socket, or an open door
  before an owner exists. ROADMAP refuses the first, and 0035 the second.
- **Keep two records, each with one code.** Two things to lose, and the same choice at the restore of
  which one is which. The separation protects the audit history from whoever finds one of them. The
  maintainer's requirement is one kit.
- **A password the person chooses.** Not random enough to protect backups anyone with the share can
  copy.
- **Keep the kit's code on the server,** so it can be printed again. Whoever copies the server would
  have it. A new kit is as easy.
- **A setup service of ZayinSoftware's** that gives every church a trusted address. It would be a
  dependency of every church on one company, which the maintainer has refused.

## Tests

The plan has the slices and the acceptance scenarios, on running servers. Each slice also keeps:
- the request list closed: an unknown request, field or value is refused, and nothing runs;
- the page's process unable to reach Docker, the host's files or another service;
- no secret in logs, progress, saved answers, arguments, environment or URLs, searched for by value
  after every scenario;
- the code's checks, exhaustively for single characters and swaps, and the derivation against fixed
  values;
- the port closed and the units gone at the end.
