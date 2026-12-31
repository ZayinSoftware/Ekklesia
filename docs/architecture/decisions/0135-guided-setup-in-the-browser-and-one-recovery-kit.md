# 0135: Guided setup in the browser, and one recovery kit

- Status: Accepted on the maintainer's approval of the pull request that adds it. Nothing built on it
  merged before that. It records the maintainer's direction of 2026-12-25:
  - **15:54 UTC**, during the attended 0.2.11 test: recovery asks for far too much typing, and the
    names and order of the keys at restore are not those at setup (#328).
  - **16:14 UTC:** the installer was meant to be guided by the product, in the browser, so that a
    person without technical knowledge can do it alone.
  - **16:41 UTC:** the screens' look, simplicity and flow are kept, with nine sections of
    requirements. [guided-setup-plan.md](../../development/guided-setup-plan.md) lists every one of
    them, with what exists, what changes and which slice does it.
  - **17:12 UTC:** the screens are approved. Six points come first: access without Cloudflare or a
    domain as a path of its own, pairing that never asks anyone to pass a certificate warning, the
    kit's wording, six backup states with a reminder that stays, the design kept, and every changed
    decision named. §3 to §7, §9 and §12 answer them.
  - **Amended by [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) (2026-12-28):**
    until ADR 0161 is built, setup doesn't offer *Anywhere* to a new installation (§6). One that is
    public already keeps its address until then (0160 §3).
  - **Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md)
    (2026-12-29; §6), once it is built:** *Anywhere* adds a public address to the inside one, in three ways, and a church's
    own web server isn't one of them for now.
  - **Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) (2026-12-30), once it is
    built:** the Dashboard also says up to when changes are backed up, and has *Back up now* (§9), and a restore
    offers the newest point first (§10). The one recovery kit doesn't change.
  - **Amended by [0179](0179-a-copy-outside-the-building-follows-through-the-day.md) (2026-12-31), once it is
    built:** setup asks whether the backup storage is a separate device, a seventh state says when it is in the same
    machine (§9), and a restore can begin with the copy outside the building (§10).
  - **Amended by [0178](0178-one-devices-install-for-every-managed-computer.md) (2026-12-31), once it is built:** the
    kit's code also opens the copies of apps on the church's computers (§7).
- §7 and §8 amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: a new recovery kit takes the old kit's code, or
  two keyholders. An owner's password alone no longer makes one.
- Date: 2026-12-25
- **Amends:**
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) **§3** (a terminal or an answers
    file: a setup page too), **§5** (`discard` refuses once there is an owner or any Account: a
    takeover restore's copy that never left isolation is discarded too, §10), **§15** (a takeover moves
    the installation's host name to the new host: it may be given another, §10), **§12** (two printed
    records with four keys: one kit with one code) and the maintainer's two decisions of 2026-12-06
    under **B3** (the record is split in two; it is shown only on the terminal, and typed back from
    two copies);
  - [0104](0104-installer-networking-proxy-paths-and-exposure.md) **§2** (one new answer,
    `ANNOUNCE`) and **§9** (nothing publishes a port or uses the host's network: setup's one UDP port
    while it is open, one short discovery container, and the one container that answers for a name on
    the local network, the only one that stays on the host's network);
  - [0112](0112-certificate-management-managed-proxy-and-dns-01.md) **§2** (in private mode the
    managed proxy also refuses a visitor whose address is not a private one) and **§3a** (the site
    CA's public certificate is had from the terminal, and its fingerprint compared by hand: the setup
    page also offers it, over the paired connection, which has already proved the server) and **§7**
    (a restore brings the site CA back: not one at another web address, §10);
  - [0123](0123-managed-tunnel-ledger-backups-and-takeover-rebind.md) **§4** (a takeover refuses any
    Cloudflare account or zone but the restored ledger's: at another web address it may be another, or
    no tunnel, §10);
  - [0035](0035-initial-platform-owner-bootstrap.md) (the first owner's password is typed at a
    terminal: it may be typed into the setup page, and reaches the same command on its standard
    input);
  - [0130](0130-settings-system-reads-the-installation-report.md) **§1 and §3** (System's Backups card
    says "Backed up", "Needs attention", "Not set up" or "Not reported": §9's six states take the
    place of the first three, in the card and in the route's `state`);
  - [0108](0108-github-native-releases-and-npm-staged-publishing.md) **§11** (the installer reads one
    release, by its tag, and takes a pre-release only when the operator writes `PRERELEASE=yes`: the
    setup line also reads GitHub's list to find the newest, and gives that consent itself until there is
    a full release, §2);
  - [0103](0103-backup-responsibility-boundary.md) **§1 and §3** (capacity is the
    operator's, and Ekklesia adds no probe into the storage: §9 also reads the free space, as the
    server's own mount reports it, when a backup place is set up).
- **Builds on:** [0112](0112-certificate-management-managed-proxy-and-dns-01.md),
  [0109](0109-api-managed-cloudflare-tunnel.md), [0123](0123-managed-tunnel-ledger-backups-and-takeover-rebind.md),
  [0125](0125-address-only-trial-installations.md) (the networking paths; 0125's trial and its limits
  stay as they are),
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
- **Until there is a full release, it takes the newest pre-release.** Every release before 1.0 is one
  unless the maintainer says otherwise (0108 §7), so without this the line would find nothing. GitHub
  says which releases are full and which one is the newest, and that chooses the version, no more: the
  signed manifest still says what it is, and once there is a full release a pre-release is refused, as
  today. The line gives the installer the consent it asks for (`PRERELEASE=yes`) and says "an early
  version". A restore gives it for the release that made the backup, which the church ran already.
- **It opens setup** and shows a QR code, a link and the pairing code (§4).
- **Run again, it carries on.** On an installed server it opens the page's other side: make a new
  recovery kit, move to a new server (0136).

### 3. Three parts, with the power on one side

| | The page | The connector | The installer's side |
| --- | --- | --- | --- |
| Runs as | Static files from this repository, in the person's browser (§4) | A container of an image of its own, built on the server from the release's commit on the pinned Node base: not root, no capabilities, read-only, no Docker socket, no mount but the socket below and the progress file, read-only | Root, on the host, started by systemd for each request |
| Does | Shows the screens | Proves the pairing code, keeps the encrypted connection, passes requests on | Checks and carries out one request |
| Can ask for | What the connector passes on | **A fixed list of typed requests**, one per connection, over a Unix socket only its user can open | — |
| Trusts | Only a server that proved it knows the code. What it receives is shown as text, never run | Nothing from the browser | Nothing from the connector: it checks every value again |

- **There is no request that carries a command, a path or an option.** Each request's fields are
  checked by a helper in the Node image with no network, as the installer already does for what it
  reads from elsewhere (`backup-runs.mjs`, `release-authorization.mjs`).
- **Long work is a unit of its own,** so closing the browser, losing the network or a crash of the
  connector never stops it. The page shows what the progress file says.
- **Authorization is checked by the installer's side, never by the page or the connector** (§8).
- **Secrets cross only on the encrypted connection, on that socket and in pipes.** They are never an
  argument, an environment variable, a URL, a log line, the progress file or a saved answer. What
  must outlast one request is kept in root's memory-only directory under `/run`. Two are on the disk
  instead, in files only root can read, because work that was cut off could not go on without them:
  the login of the backup place, until the installer has its own copy, and the key from Cloudflare,
  until the installation can be opened (§6).
- **The ordinary API gets no power over the server:** no root and neither socket. It can only ask for
  setup to be opened (§8).
- **Pairing stands apart from the platform.** The page (`surfaces/setup`), the connector (`apps/setup`)
  and the messages between them (`@ekklesia/setup-link`) are packages that use none of Core, the API
  or the shell, and nothing of the platform uses them. Only the page may use the shared design
  packages. `pnpm boundaries` refuses anything else, and none of the three is in the platform image.
- **The connector gets its settings on standard input,** the pairing code among them, so neither its
  arguments, its environment nor `docker inspect` holds it.

### 4. Pairing, without a certificate warning

A server without a name has no certificate a browser knows. Teaching people to click through that
warning teaches them to accept an impersonator as well. So **the browser never opens a page from the
new server.** Nothing on it answers HTTP or HTTPS during setup, and there is no warning to pass.

**Where the page comes from.** The QR code and the link open the setup page on **GitHub Pages, published
from this repository's `main`** by a workflow. That is the same source as the line the person just
ran, over HTTPS that every browser already trusts. No new party is trusted, and nothing of a church's
goes there:
- The page is static files. It has no analytics, loads nothing from anywhere else and says so in its
  content policy. It runs only code from its own address, never code from a server it is paired with.
- The page for each release is built from that release's tag, beside the one for `main`. A server
  says which it needs after pairing, so the screens always match its installer. `main`'s page pairs
  with every release's connector, so the messages up to that point never change.
- It refuses to run inside another page's frame.

**How the page reaches the server.** Over a WebRTC data channel, straight to the server's address on
the church's network, on one UDP port. Every current browser has it, it needs no certificate that a
browser would judge, and no third server takes part. The server's transport certificate is a fixed,
published one and proves nothing. The pairing code does.

**How each side knows the other.** With OPAQUE (RFC 9807), a password-authenticated key exchange, from
a reviewed library, never code of our own. The pairing code is the password.
- The browser and the server each prove that they know the code, and neither sends it.
- Someone in between, or a server that only claims to be the church's, learns nothing to test codes
  against later. It has one guess for each time a person enters the code, and the page then says that
  the code doesn't match and sends nothing more.
- Everything after that is encrypted with keys only the two sides have (AES-256-GCM, one key and
  counter for each direction), inside WebRTC's own encryption.

**The code.** 8 characters (40 random bits).
- **By QR code:** the server's address and the code are in the link's fragment, which a browser never
  sends to anyone. The page takes it out of the address bar at once.
- **By hand:** the printed link has only the server's address in its fragment, and the person types the
  code.
- **It works for 60 minutes, for five wrong tries and for one browser.** A try counts when it starts,
  and is given back only if it succeeds. Tries are taken one at a time. Then the line has to be run
  again, which makes a new code and ends the first browser's access.
- **That browser can come back** after it was closed or lost the network, with a random 256-bit key it
  got over the encrypted connection, used through the same exchange. Setup's end makes the key worthless.
  The code is used up only once the browser says that it kept the key, so a connection lost in between
  strands nobody. A second tab takes over from the first, which says so and stops.
- **The pairing code and the kit's code are independent:** two separate draws from the kernel's
  random source, never derived from each other, and the pairing code opens no backup.

**What is open on the server.**
- Nothing until root ran the line. Then one UDP port, on one address of the server, never on every
  address. Before a valid exchange the connector says nothing about the server, keeps at most a few
  connections, eight in all and three from one address, and drops each one after 15 seconds. To anyone
  who has not paired it says only that it is busy or that the code has ended.
- A server that has only a public address may be set up as well, since the exchange doesn't depend on
  the network being private. The terminal says that it is reachable from the internet until setup
  ends.
- **It ends when setup ends.** The connector, its socket, its units and every pairing key are removed,
  and the run checks that nothing listens on the port before it reports the end. Unfinished, it
  closes after a day without use, and the line opens it again where it stopped.

**When the server restarts,** setup comes back only if a browser had paired, and for that browser alone.

| What | Where it is kept | After the restart |
| --- | --- | --- |
| How far setup is, and the answers so far (no secret) | On the disk, root's alone | It goes on from there. Work that was cut off starts again by itself, unless it needs one of the secrets below |
| The record that recognizes the paired browser: OPAQUE's registration of its return key | On the disk, root's alone. It is not the key, and nobody can connect with it | The same browser comes back with the key it kept. A new session key is made, as on every connection |
| The pairing code | In the connector's memory | Gone. One that nobody had used yet is over, and setup with it: the line is run again |
| The backup place's login, and the key from Cloudflare | On the disk, root's alone (§3) | Still there |
| The first account's password, and the kit's code | In memory | Gone. The page asks again for the one it needs, and the kit's code has to be the same one |
| That someone proved to be an owner, or has the kit (§8) | Nowhere | What was begun with it goes on. Anything else asks again, restart or not |

- **The way back expires a day after the browser last used it, restarts included.** The time of the last
  use is on the disk, and a restart does not count as one. A server that was off for longer closes
  setup when it starts, and nothing goes on until the line is run again.
- **It is revoked at once** when setup ends, and when the line is run again, which makes a new code. Both
  delete the record before anything else is opened, so a restart finds nothing to come back for.

**Its limits,** which the page explains where they apply:
- The phone or computer needs the internet once, to load the page, and must reach the server: the
  same network, or a VPN into it. Many guest networks keep devices apart.
- **A link can lie about the server.** Someone could send a church our real page with their own
  server's address and code in the link. When the address is not a private one, the page shows it and
  asks "Is this your server?" before it sends anything.
- Chrome asks before a page may reach devices on the local network, and plans to do so for WebRTC too.
  Chrome 159 to 161 do not ask yet. The page says what to answer when connecting takes long.
- A browser with WebRTC turned off (some privacy browsers, Apple's Lockdown Mode) can't pair. Any
  other device can.
- Whoever controls this repository's `main` controls the page, as they already control the line.
- Anyone on the network can use up the five tries, which only means running the line again.
- Where none of this works, the terminal still does (§1).

**Shown on 2026-12-25,** the browser and the server on one machine each time:
- With a prototype on GitHub's machines, the right code paired, a wrong one was refused by the page
  before it sent anything, and the browser came back: in Chromium 161, Firefox 162 and WebKit 27.2, in
  Safari 27.2 on macOS 15 and 26, and in Safari on simulated iPhones with iOS 18.5, 26.2 and 26.5.
- The slice's own page and connector, in its locked-down image behind one published UDP port, pass 27
  checks in each of Chromium 161, Firefox 162 and WebKit 27.2. CI repeats them on every change.
- **A page that came over IPv6 reaches a server on IPv4.** GitHub Pages answers on both. Firefox sends
  only from the kind of address its page came over, so there the page connects from an empty frame,
  which came over neither. Without that it does not get there.
- **Not shown yet:** a real phone, over a church's Wi-Fi, with the page from GitHub Pages. That needs
  Pages switched on, and is part of the acceptance.

### 5. Getting to the finished installation

- **The whole setup runs over the paired connection,** the first account's password and the kit
  included. The page never has to move to another address, so setup needs no temporary name anywhere.
- **Nothing is published before the first account exists** (0112 §4, 0104 §6), as today. ROADMAP says
  the account comes before networking. Here its password never depends on how the installation will be
  reached. ROADMAP's sentence is corrected in a pull request of its own.
- **At the end the page opens the installation at its own address,** which shows at once whether this
  device reaches it and trusts it. The page does not try that itself: browsers have begun to ask the
  person before a website may reach their network.

### 6. Three ways to be reached, asked as outcomes

Each choice is a path of its own, and asks only what that path needs. The first row of each is what
most churches need. What a church already runs is behind **We already have something for this.**

| The person chooses | What it asks | The installer's answers |
| --- | --- | --- |
| **Only at church** | Nothing. The name `church.local` can be changed | `PROXY=caddy`, `CERTIFICATES=private-ca`, `PRIVATE=yes`, `ANNOUNCE=yes` |
| … our network or VPN has its own names | The two names | The same, `ANNOUNCE=no` |
| … we have a web address at Cloudflare | Not on the page yet: in the terminal, as today (0112 §5) | `PROXY=caddy`, `CERTIFICATES=dns-01`, `PRIVATE=yes` |
| … our own web server handles it | The address | `PROXY=other`, `PRIVATE=yes` |
| **Anywhere** | How: Cloudflare, or the church's router | |
| … Cloudflare does it | The address and a key | `PROXY=tunnel`, `TUNNEL=managed` |
| … our router lets visitors in | The address. The page shows the two DNS records and the two ports to forward | `PROXY=caddy`, `CERTIFICATES=http-01`, `PRIVATE=no` |
| … our own web server or tunnel handles it | The address, and the tunnel's token | `PROXY=other` or `TUNNEL=existing`, `PRIVATE=no` |
| **Just trying it out** | Nothing | `ADDRESS_ONLY=yes` (0125) |

**Only at church needs no domain, no account and nothing on the internet.**
- **The name.** Phones and computers find names ending in `.local` by asking their own network
  (multicast DNS, RFC 6762): Apple's systems, Windows 10 and later, and Android since the end of 2021.
  With `ANNOUNCE=yes` the server answers for the installation's two names. It answers only on the
  network of `LISTEN_ADDRESS`, only while the installation is published, and never for a name another
  device already answers for: a first install refuses such a name before it makes anything.
- **Each name is one word and `.local`,** such as `church.local` and `church-files.local`. Many Linux
  computers never ask their network for one with more, such as `storage.church.local`.
- **A small container of ours answers, and it is the one exception to 0104 §9.** These questions are
  sent to the whole network at once and reach nothing behind Docker's own networks, so the container
  uses the host's. It has no root, no capability, nothing it can write and no secret. It holds no port
  but UDP 5353, which it shares with the server's own Avahi where there is one. The check on every run
  still refuses any other container on the host's network, and this one too unless it is made exactly
  so.
- **Why not the bare address.** Passkeys need a name (0125), so an installation reached by its address
  could never be a church's real one.
- **Over a VPN, `.local` names are not found.** A church with a VPN has a name there already, or gives
  the server one, and the page checks that it leads to this server.
- **The certificate.** No public authority can vouch for a name that exists only in one building. The
  installation's site CA does (0112 §3a), and **each phone, computer and display has to be told once to
  trust it.** The page offers its public certificate over the paired connection, with the steps for the
  device it is open on. The certificate can vouch for this installation's two names and nothing else.
  This is said when the choice is made, beside the way around it: a web address the church owns.

**What the church runs stays the church's.** With its own web server, tunnel, certificates or DNS, the
page shows what to add there, checks it, and changes nothing. Cloudflare is one choice among
others, and nothing else asks for it.
- **A web server on this server,** Caddy or nginx, or Caddy in Docker, reaches the installation through
  0104 §12's socket. Setup makes a group for it, `ekklesia-web`, and the page has the lines to add. In
  Docker the container is given that socket, and joins no network of the installation's. In private mode
  setup looks at the ports Docker publishes for it, which 0104 §9's check on the server itself can miss.
- **Another kind, or one on another machine,** is set up in the terminal, with the guide the page links
  to. One on another machine needs certificates of its own and an attended check (0114).
- **A tunnel the church made** is connected with its token alone (0104 §7). Setup forgets the token once
  the installer has its copy.
- **Names on the church's network or VPN** have to lead to an address of this server's own, which the
  installation then listens on.
- **The last screen waits** until the page and the files both answer at the church's names, asked from
  this server, or until the person leaves it for later.

Nothing that exists is overwritten (0104 §10, 0109).

**The key from Cloudflare** is 0109 §3's administrative token, used and never kept: it lies in a file
only root can read until the installation can be opened, and is then deleted. It is tried when it is
pasted, and the page shows the web addresses it opens.

**A web address has a second name, for files.** Through the church's router it is `files.` before the
address, such as `files.app.church.example`. Through Cloudflare it is `app-files.church.example`,
because Cloudflare's certificate covers one word before the church's domain and no more. The person
types one name; the page shows the other where they have to add it.

**The router is checked before anything is installed.** The page looks until both are right, and says
which name or port is not:
- **The names:** at the domain's own DNS servers, then at two public ones, so that a record just added
  is seen at once. The address they should lead to is this server's own as the internet sees it, asked
  over DNS from two services, and used only when both say the same.
- **The ports:** by the way that counts. The proxy the installation will use asks Let's Encrypt's
  staging service, which is made for trying, for one certificate through each port, and throws them
  away. Nothing else of the server answers meanwhile. The service allows a number of failed tries in an
  hour, and the page stays below it.
- **What can't be looked at** does not stop anyone: the page says so, and the installer finds out.

**The choice is enforced, and checked before setup says it is done:**

| | Only at church | Anywhere | Just trying it out |
| --- | --- | --- | --- |
| **Enforced** | One private address. No tunnel. The managed proxy closes a connection from any address that is not private (RFC 1918, 100.64.0.0/10 for VPNs, link-local), so a forwarded port on the router opens nothing | Only the host names authorized by name (0104 §6), and only through the chosen way | As *Only at church*, on the address alone |
| **Checked on the server** | Exactly the expected ports, and none from another container. With the church's own web server, that its listeners are private (0104 §9, §12) | The names lead here from public DNS, the certificate is publicly trusted, and the API answers through them (0104 §5) | Exactly the three expected ports |
| **Checked from the person's device** | The name is found and its certificate trusted | The same | The same, with the address |
| **Said, because it can't be checked** | Whether the church's own web server lets others in, and a router that hides where a visitor comes from: such a visitor looks local | Whether a firewall treats other visitors differently | — |

**Just trying it out says what it is** before it starts and at the end: for a look, not for a church's
real data; each device has to trust its certificate; no passkeys; it stops working if the router gives
the server another address; and it can't be turned into the real one, so a church installs again.

### 7. One recovery kit

**The kit is one page, marked confidential,** as a file and on paper. It holds one code, the
installation's address, where the backups are and the login for that place, a number and a date, and
three steps to restore.

**The kit and the backups are two things, and a restore needs both.** The kit says so first: "This kit
unlocks your encrypted backups. Keep two copies in secure locations away from this server." Beside the
backup place it says that the backups are kept there and not in the kit. The page says the same before
the kit is made. Without a backup place there is no kit yet, and nothing suggests that one protects
anything.

**The code** is 8 groups of 4 characters (A to Z, 2 to 7):
- 3 characters of each group are random and the fourth checks them: **120 random bits.** The check
  finds every single wrong character and every two swapped ones in a group. It depends on the group's
  place, so two swapped groups are found as well. The page names the group.
- **R, R′, K, the keys repository's password and the kit record's key are derived from it**
  (HKDF-SHA-256 of the code's 32 characters, one label each), in the format 0102 §12's keys have
  today. The repositories, their formats and what each key opens do not change. 120 random bits need no
  slow derivation, and restic applies its own.
- 0081 §4's root key is never derived from it, and it is never derived from that key.

**Making it:**
1. The installer's side draws the code and keeps it in memory only.
2. The page offers the kit to **download or print.** The PDF is made on the server, with nothing from
   outside. The code is not shown on the page itself.
3. The person enters **the last group from their copy.** It replaces typing every key twice.
4. Only then are the derived keys added to the repositories. Interrupted before that, the kit is
   worthless, and a new one is made.
5. The server keeps the keys' identifiers and the kit's number, never the code or a derived key.

**At the terminal** nothing can be downloaded, so the kit is shown there, alone, and written down
twice. The whole code is then typed back once. A group that is wrong is named, and only that one is
typed again. The code is never written to the output, a file or a log.

**The kit record.** Beside the keys repository on the backup place
(`ekklesia-backups/<computer>-keys/kits/kit-<number>`), one small file per kit holds its number and
date, the installation's identifier, which repositories it opens, and the audit signing key's
fingerprint. It is authenticated with a key only the kit gives, so a restore can trust the
fingerprint without anyone typing it. It holds no secret. If it is lost, the kit still opens the
backups: a restore then asks for the key's line, as today, and a server that still runs writes the
record again once the code is typed.

**Using it:** upload the PDF, which carries the same values in a line the page reads, or type the
code and the place's login from paper. Anything that asks for a key takes the code instead, once a run.

**A move or a restore keeps the kit.** The new server opens the same repositories, so the code stays
the same. Cutting the old server off changed the backup place's password, so the page offers the same
kit again with the new one, and at the terminal the new one is shown to be written on both copies.

**A new kit:**
- **While the server works, it can always make one,** from the page, after §8's check. The server's
  own unattended keys add the new kit's keys to the data and anchors repositories. The old kit is not
  asked for, so nothing depends on whether it is lost: a new keys repository is made, with the signing
  key the server has. At the terminal it is `ekklesia-install maintenance kit`.
- **The old kit keeps working until the new one is confirmed** and has opened every repository. Then
  its keys, its keys repository and its record are removed, and the page says that the old one can be
  destroyed. Interrupted, it goes on with the new kit's code, or with another new kit if that is lost.
- **Removing a key does not undo knowledge** (0102 §12's stated limit). If someone else may have the
  old kit, the page offers new repositories and asks for a new password on the backup place. The old
  repositories stay, readable with the old kit, until the person removes them.
- **Another login for the same place, or another address of it,** changes what the kit says about the
  place, so a new kit follows at once. The backups go on where they are, and the new kit opens all of
  them. The page knows that it is the same place by the installation's own repositories there.
- **Another backup place** starts new repositories there, with a new kit that has the next number.
  Nothing at the old place is changed or removed, and the old kit keeps opening it. The new place is
  tried, and the new kit confirmed, before the old place is left: until then every backup goes there.
  The installation is then not protected until its first backup at the new place is checked, and says
  so. The page lists which kit opens which backups, and until when they were made there, so an old
  backup is never dropped silently. At the terminal the two are `ekklesia-install maintenance share`
  and `maintenance leave-share`.
- **An installation from before the kit, with its two records,** makes a kit the same way. Its records keep
  working until then: every command that takes the code takes a record's key as well.

**A QR code on the kit** would hold the same line as the file, be read inside the page from a photo,
and never lead anywhere. It is left for later: it saves the typing for someone who has only paper,
and adds a camera library to the page.

### 8. Who may do what on an installed server

- **Opening the page is not enough.** Moving, cancelling a move, making a new kit, setting up backups
  that were left for later and changing the backup place each ask again for **a platform owner's
  password**, with whatever second step that account has, **or the recovery kit.** The installer's side
  checks it, for the one thing that was asked for, and after five wrong tries it waits 15 minutes.
  Either one is enough, so a church is not locked out when the person who installed it is away, and
  also not when only the paper is left. Bringing a server back asks for the kit, which it needs.
- **Making a new kit without the old one,** which another backup place ends with too, also needs the
  line on the server, never only the Dashboard: a kit opens more than an account does.
- **From the Dashboard,** an owner who enters the password again can have setup opened. The API can do
  that one thing, by leaving one fixed request in a directory made for it, as Dashboard mail has its
  own (0102 §10). It gets back the link with a new pairing code, and shows it to that owner alone. It
  cannot answer for the person: the page asks as above.

### 9. A backup place is not yet a backup

- **Finding it:** the page looks for network storage with a multicast DNS query from a short-lived
  container, for ten seconds at most. This is §9 of 0104's second exception. It can always be typed
  instead.
- **Checking it:** the login, SMB 3 with encryption (0103), that a file can be made, read back and
  removed, and **the free space** against what the installation needs. Only files the check made are
  touched, and only free space is read. Snapshots, redundancy, a second copy and keeping enough room
  over time stay the operator's, and are never tested (0103 §2 and §3). A place that reports no free
  space at all is taken as unknown, and named so. A place that fails is refused and never recorded, so
  another can be named at once. A place already in use is not checked again. **A recovery is never
  stopped by a full place,** since the old backups are what filled it: that is said, and it goes on.
- **The first backup runs right after the kit is confirmed, and is checked by restoring it** into a
  database of its own, as the weekly check does. It runs in the background, and a person can begin to
  use the installation meanwhile.
- **The Dashboard shows one of six states in words,** on System (0130) and on the Overview:

| State | When | On the Overview |
| --- | --- | --- |
| Backups not set up | Skipped, or chosen for later | **Not protected yet.** *Set up backups* |
| Backup place set | A place and a kit exist, and no backup has started | **Not protected yet.** The first backup starts by itself; *Start it now* if it is late |
| First backup running | It is being made, or checked | **Not protected yet,** with how far it is |
| Backed up | The newest backup was completed and is recent, one was restored to check it, with its time, and a signed audit checkpoint lies beside the backups | Nothing |
| Backup failed | The newest try failed. The last good backup's time stays | What went wrong, and *Try again* |
| Backups overdue | No good backup within the limit | Since when, and what to look at |

- **Only a checked backup counts as protection.** "Backed up" is never shown before a backup has been
  restored once to check it. A kit or a backup place alone never changes "Not protected yet".
- **The reminder stays until its cause is gone.** It can be folded away for the visit, never dismissed
  for good. It has one action, and it leaves by itself, because it is worked out from the state each
  time and never stored.
- **The words come from one function** that Doctor's checks feed (0130 §3), so System, the Overview and
  Doctor can't disagree. An installation without the installer's report still says "Not reported", and
  one whose report can't be read says "Not known", with what to do. Neither is one of the six states,
  because neither says anything about the backups.
- **"Backup failed" and "Backups overdue" say which of the two it is:** the backup, or the check of one.
  What a stopped run left on the server stays a warning of Doctor's alone, because the next run removes
  it and the backups are as good as before.

### 10. Restoring

The page restores with 0102 §15's steps and checks, unchanged. What it adds:
- **The kit is asked for once.** If the server restarts in the middle, it is asked for again, because
  it is never stored, and the restore goes on where it stopped.
- **The newest complete backup is chosen,** and older ones are a tap away. Backups that are not
  complete are not offered.
- **The release that made the backup is fetched, verified and used,** because a restore must match
  its database. The page and the older installer agree on a versioned set of requests from the first
  release that has the page. A backup from before that is restored at the terminal.
- **Another address:** the installation may be given a new one with the restore. It is chosen as a new
  installation's is (§6), before anything is made, and can't be changed until the restore is done.
  0102 §15 moves the old host name to the new host, and still does unless this is asked for:
  `restore --new-address`, never only an answer that differs. The page says what follows: people sign
  in again, displays are paired again, and passkeys of the old address stop working (0131). What
  belongs to the old address stays behind:
  - **its site CA** (0112 §3a), which can vouch for the old names alone. Where the new address needs
    one, a new one is made, which every device trusts once;
  - **a tunnel the installer made** (0109), unless the new address is in the same Cloudflare account and
    domain, where it is bound to this server as after any takeover (0123 §5). Otherwise the restore
    has no key for it. What is there is written down for its owner to delete, as `discard` writes it
    down (0109 §8), and nothing here acts on it again.

  An installation that was set up in a way the page does not offer (§6) can be brought back at an
  address the page can set up, or, at its own, in the terminal.
- **"Everything is back" appears only after Doctor's required checks and publication,** with the time
  of the backup it is from. If a later time was possible, the page says what may be missing.
- **A restore that stopped can be made again from another backup.** What it had put back is discarded
  first. This changes 0102 §5, which has `discard` refuse once there is an Account: a takeover's copy is
  the second exception, beside a proof's, until it begins to be the installation. Nobody has used it by
  then, and everything in it is in its backup.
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

- It uses the platform's design tokens (0039), in light and dark, and follows the device's own setting.
  It is built from React and the shared elements (`@ekklesia/ui`), as the Dashboard is, and served
  unminified, so anyone can read what runs. It never names the product where the church has a name
  (0046).
- With a phone's keyboard open, the field being typed in and the button that goes on stay visible.
- It is usable with a keyboard and a screen reader. Progress is announced as text, not only as a bar.
- The main path keeps the screens the maintainer approved. States are added to them, not screens.
- It is a surface of its own, `surfaces/setup`: it runs before any image, API or account exists, so it
  shares nothing with the shell but the tokens and elements (§3).

## What this gives up

- **Whoever has the kit and can reach the backup place can read everything,** and could sign false
  audit checkpoints. Until now that took both records.
- **A file can be copied** from a computer or a mailbox. A record shown only on the terminal could
  not.
- **One group typed back** proves that a copy exists, not that every character on it is legible. The
  check in every group finds that at the restore.
- **The browser's setup needs GitHub Pages to be up,** for as long as it takes to load a page. The
  install needs GitHub anyway. A running installation never does.
- **Two libraries join the installer:** one that speaks WebRTC in the connector, partly native code,
  which is why the connector has no privileges, and the one for the exchange.
- **Without a web address, every device needs the installation's certificate once.** Nothing can take
  that step away; a web address the church owns avoids it.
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
- **A page on the server with a certificate the browser doesn't know,** and a sentence about the warning.
  This was the first proposal. Nobody can tell a harmless warning from an impersonator, and whoever
  answered in the server's place would have got the Cloudflare key, the backup login and the kit.
- **Comparing a fingerprint, or a few words, by eye.** People don't, and an impersonator's page can say
  that they match.
- **Installing a certificate on the phone before setup.** Exactly the step an ordinary person should not
  have, and it would have to be downloaded over the connection it protects.
- **A public certificate for a shared name that leads to private addresses.** Its key would be in every
  installation, so anyone could use it, and its authority must revoke it.
- **A temporary public address through Cloudflare** without an account. It opens setup to the internet,
  shows Cloudflare what is typed, and has no promise of service.
- **WebTransport with a certificate's fingerprint in the link.** Older iPhones don't have it, and its
  server libraries still follow a changing draft.
- **A key exchange of our own.** The standard one has a reviewed library.
- **The distribution's own Avahi for the `.local` names.** This was the first proposal. Tried on a real
  server, it gave the names out on every one of Docker's networks as well as on the church's, and left
  a phone's question about a newer kind of address unanswered, which makes some devices wait. Limiting
  it means changing the server's own settings for everything else that uses it.
- **A setup service of ZayinSoftware's** that gives every church a trusted address. It would be a
  dependency of every church on one company, which the maintainer has refused.

## Tests

The plan has the slices and the acceptance scenarios, on running servers. Each slice also keeps:
- the request list closed: an unknown request, field or value is refused, and nothing runs;
- the connector unable to reach Docker, the host's files or another service, and still answering after
  damaged packets;
- pairing in Chromium, Firefox and Safari, and on simulated iPhones: the right code, a wrong one, the
  sixth try, an expired code, a second browser, coming back after closing, a server that doesn't know
  the code, and someone in between who changes, repeats or drops messages;
- each way of §6 installed for real, with what it must refuse: from a public address, by another name,
  through another port, and with the church's own proxy, records and tunnel compared before and after;
- each of the six backup states made by its real cause, and gone once the cause is;
- no secret in logs, progress, saved answers, arguments, environment or URLs, searched for by value
  after every scenario;
- the code's checks, exhaustively for single characters and swaps, and the derivation against fixed
  values;
- the port closed and the units gone at the end.
