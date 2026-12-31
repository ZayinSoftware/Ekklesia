# 0125: Address-only trial installations

- Status: **Accepted** (2026-12-19, 20:49 UTC, when the maintainer accepted this ADR). Proposed
  2026-12-19 in the pull request that builds it (#291). It records the maintainer's decisions:
  - **2026-12-18, 22:38 UTC:** before 0.2.11, add a fully local installation reached only by the
    server's local address: no Cloudflare, and no host names. It is above all for someone who wants
    to try Ekklesia from the public repository.
  - **2026-12-19, 13:12 UTC:** HTTPS from the installation's own site CA, locked to that address, not
    plain HTTP on the network.
  - **2026-12-19, 13:13 UTC:** such installations are marked as trials, not for a church's real data.
  - **2026-12-19, 13:13 UTC:** accepted for 0.2.11 by CI, plus one attended check at S11 on a laptop
    and an iPhone.

  Adding it to 0.2.11 changes none of the release's other gates.
- Date: 2026-12-19
- **Amends [0102](0102-stage-2-5a-installation-and-operational-setup.md):**
  - §3: the installer asks for host names, or, for a trial, for the address alone;
  - §7: a fifth way in, beside the four paths and private mode;
  - the slice table's S3 row: what S3 is accepted on.
- **Amends [0104](0104-installer-networking-proxy-paths-and-exposure.md):**
  - §2: the answers `ADDRESS_ONLY` and `STORAGE_PORT`;
  - §9: the publication check's expected set for a trial;
  - §11: a trial's address stands where host names stand in the registry.
- **Amends [0112](0112-certificate-management-managed-proxy-and-dns-01.md):**
  - §2: a trial's listener publishes a third port, for object storage;
  - §3a: the site CA and the site certificate name an address instead of host names.
- **Builds on:** [0031](0031-direct-object-delivery.md) (the browser's delivery origin is a signing
  input), [0045](0045-split-dashboard-and-api-origins.md) (same origin), and 0112 §8 (renewal and
  rotation).
- **Related:** Ekklesia-Security #23 and #290 (the site CA excludes every IP address when it permits
  host names); #289 (removing an installation once it has an owner).

## Context

The repository is public, and people outside the project have started to find it. The quickest way
for one of them to look at Ekklesia is on a spare machine on their own network. Today that needs two
host names, a line in each device's hosts file (or the network's DNS), and the site CA trusted on
each device. A newcomer has none of that ready. What they do have is the server's address.

What the platform already requires shaped the design:
- **HTTPS stays.** Core refuses an `http://` base URL, Dashboard origin, trusted origin or storage
  delivery origin in production (`core/src/identity/config.ts`, `core/src/storage/config.ts`).
  Browsers give an HTTP page on a local address none of what they keep for secure pages: the
  display's offline cache (a service worker), and the clipboard. Chrome also refuses a service worker
  on a page with a certificate error, so a self-signed certificate clicked through is no answer.
- **Object storage needs an origin of its own (0031).** Browsers fetch files straight from storage
  with signed links. The signature covers the host and the path, so storage cannot be moved under a
  path of the Dashboard's origin.
- **Passkeys need a domain name.** WebAuthn refuses an IP address as the relying party. Stage 2.5b's
  governance keyholders enroll with passkeys or security keys (ROADMAP, *First-run setup*), so an
  installation reached by address alone cannot grow into a church's real one.
- **The address is the certificate's name.** If the router hands the server another address, the
  certificate no longer matches, and an install run never changes how an installation is reached
  (0104 §2).

## Decision

### 1. The answers (0104 §2)

| Answer | Values | Default |
| --- | --- | --- |
| `ADDRESS_ONLY` | `yes`, `no` | `no` |
| `STORAGE_PORT` | 1024 to 65535 but 2020 (the routing service's health check); only with `ADDRESS_ONLY=yes` | `8443` |

- **`ADDRESS_ONLY=yes` chooses everything else.** It means `PROXY=caddy`, `CERTIFICATES=private-ca`,
  `PRIVATE=yes` and `ORIGINS=same`. A run that gives another value for any of them is refused before
  anything is made.
- **Refused with it, before anything is made:** `HOSTNAME`, `STORAGE_HOSTNAME`,
  `DASHBOARD_HOSTNAME`, `PUBLIC_HOSTNAMES`, a tunnel's, a remote proxy's and DNS-01's answers.
- **`LISTEN_ADDRESS` is required,** with 0112 §2's rules: one IPv4 address of this host, private,
  never `0.0.0.0` and never a host name.
- **Recorded** in the instance's `network` file, like every networking answer. An install run never
  changes them, and an installation made before this ADR reads as `ADDRESS_ONLY=no`.
- **Asked on a terminal:** with no host name given, the installer offers to reach the installation
  by this server's address alone, and says that this makes it a trial (§6).

### 2. The address stands where host names stand

- **The Dashboard and the API:** `https://<address>`.
- **Object storage:** `https://<address>:<STORAGE_PORT>`, its delivery origin (0031).
- **Recorded as the installation's host names:** `<address>` and `<address>:<STORAGE_PORT>`. The
  environment files, the routes, the readiness checks, the registry (0104 §11) and a restore's checks
  read them as they read host names.
  - Every host name another installation under the same root uses is still refused, and so is the
    address another installation listens on (0112 §2).
  - The value is the installer's own, never one the operator typed as a host name, so a host name's
    rules (a fully qualified name in lower case) do not apply to it.
- **Same origin only.** Split origins (0045) would need a third origin, and are refused.

### 3. The site CA and the site certificate, for an address (0112 §3a)

The site CA stays §3a's CA in every other way: its own key, root-only on the host, never in a
container, never exported or printed; `site-ca export` writes its public certificate and prints its
fingerprint; no download page.
- **Its Name Constraints, critical:**
  - permitted: the address alone, as an IP subtree with a 32-bit mask;
  - permitted: the host name `invalid` and names under it, which can never exist (RFC 6761), so it
    signs for no real host name.

  By RFC 5280 a name form with no subtree of its own is not constrained. Without the second entry
  the CA could sign for any host name.
- **The site certificate** names the address alone, as an IP subject alternative name. It lasts 397
  days, and 0112 §8 renews it.
- **Its common name is a fixed word, never the address.** OpenSSL, and Node through it, read a
  dotted common name as a host name and check it against the constraint, so a certificate whose
  common name is the address is refused. Browsers read only the subject alternative name.
- **Rotation** (`ca-rotate --site`, 0112 §8) makes the next site CA with the same constraint.
- **Checked on 2026-12-18 and 2026-12-19,** with a CA made this way:

  | The site CA signed a certificate for | OpenSSL 3.0.13 | Node 22 | Chromium (Playwright build 1243) |
  | --- | --- | --- | --- |
  | its own address | accepted | accepted | accepted |
  | another address | refused | refused | refused |
  | a host name | refused | refused | refused |

  Firefox, Safari, iOS and Android are confirmed at S11 (§7).

### 4. The listener (0112 §2, 0104 §9)

- **Published:** TCP 80, 443 and `STORAGE_PORT` on `LISTEN_ADDRESS`, by the routing service alone.
  The publication check's expected set is exactly those three bindings. Anything else published
  still fails the run.
- **Before `publish`,** nothing answers on any of them, as with every `private-ca` installation.
- **At `publish`,** port 443 serves the Dashboard and the API, `STORAGE_PORT` serves object storage,
  and port 80 redirects to `https://<address>/`.
- **A handshake with no server name is for the address.** A client sends no server name (SNI) for an
  address (RFC 6066 §3), and inside its container the routing service is reached on its own address,
  never the published one. So the routing service takes the address as the name of any handshake
  that has none (Caddy's `default_sni`). Without it, every such handshake fails.
- **Conflicts:** a first install is refused if anything already listens on any of the three.
- **Client addresses,** 0112 §2's rules unchanged: no forwarding header is trusted from any peer, and
  rate limiting stays on.

### 5. Object storage on a port of the same address

To a browser, a different port is a different origin, so a page on one cannot read the other. Cookies
ignore ports, though: the Dashboard's sign-in cookie would reach the storage port too. So the storage
site:
- **removes `Cookie`** before a request reaches storage, and **`Set-Cookie`** from its answers;
- **sends every answer with `Content-Security-Policy: sandbox` and `X-Content-Type-Options:
  nosniff`,** so nothing served there runs as a page with script. Images and video load in pages
  as before;
- **passes the `Host` header as the browser sent it, port included,** because the signature covers
  it;
- keeps the example's CORS: only `https://<address>` may read files with `fetch()`.

Checked on 2026-12-19 in the pinned Caddy and SeaweedFS: an upload and a signed link through
`https://<address>:8443` succeed, a link with its key edited is refused, the cookie never reaches
storage, and storage's own `Set-Cookie` never reaches the browser.

### 6. A trial, marked as one, with nothing relaxed

- **Recorded as a trial.** The end of every install run, `ekklesia-install status` and Doctor's
  managed-proxy check say: "Trial installation, reached by its address only: for trying Ekklesia,
  not for a church's real data."
- **Nothing is relaxed:** the owner and the password policy, Doctor's required checks, the `publish`
  step, backups, and every certificate and verification rule stay as they are for every
  installation.
- **Not moved, installed again.** A proof restore, or a takeover, of a trial's backup is refused
  once the run's recorded networking answers are read, before any instance is made. A restore run
  that gives `ADDRESS_ONLY=yes` is refused before anything is read. An upgrade's in-place restore
  (its rollback, 0102 §5) works as for any installation. A trial with an owner is removed as #289
  decides.

### 7. Acceptance: S3, CI and S11 (0102)

- **S3 is accepted when** each of the four paths, private mode **and an address-only trial** reach
  `READY`. A public path is refused in private mode, and a host name another installation uses is
  refused.
- **CI** (the installer suite):
  - an address-only trial installed, published, and checked through the listener against its site
    CA alone, by OpenSSL, curl and Node;
  - a signed link to an object, made by Core's own storage provider, fetched through the storage
    port with its sandbox, `nosniff` and no `Set-Cookie`, and refused once edited;
  - the site CA's constraint exact, and a certificate it signs for another address or any host
    name refused;
  - each refusal of §1, and the three bindings exactly.
- **S11, attended:** an address-only trial on the test machine, its site CA trusted on a laptop and
  an iPhone after checking its fingerprint, sign-in on both, and a certificate for another address
  refused. CI has no browser, so this is where a browser first uses a trial.

## Consequences

- Someone trying Ekklesia needs a machine with Docker, its address reserved on the router, a short
  answers file, and the site CA trusted on each device they use. No domain name, DNS change, tunnel
  or outside certificate authority is needed.
- A trial cannot become a church's real installation. Passkeys need a domain name, and how an
  installation is reached never changes. A church installs again with host names.
- If the router gives the server another address, the trial stops being reachable. The README asks
  for a reserved address first.
- `PROXY=caddy` may publish a third port, for a trial alone.

## Alternatives considered

- **Plain HTTP on the local network:** not chosen (the maintainer, 2026-12-19). Passwords and sign-in
  cookies would cross Wi-Fi unencrypted, Core's HTTPS-only rule would have to be weakened, and
  browsers turn off the display's offline cache on HTTP pages.
- **A site CA for the whole subnet,** so an address change would need only a new leaf: not chosen. A
  stolen key could then impersonate every device on the network, the router's admin page included.
- **Object storage on a second address of the server:** not chosen. It is router work a newcomer
  should not need. A port gives storage an origin of its own, and §5 covers what a port does not.
- **Object storage under a path of the Dashboard's origin:** impossible without breaking every signed
  link (0031).
- **A public wildcard DNS service that maps names to private addresses:** not chosen. It depends on
  an outside service, which the maintainer ruled out, and many routers block such answers.
- **Offering the site CA for download over plain HTTP:** not chosen. 0112 §3a kept it out, and a
  newcomer who skipped the fingerprint check could trust an attacker's unconstrained CA instead.
- **A normal, supported way to run a church:** not chosen (the maintainer, 2026-12-19). See the first
  consequence.
