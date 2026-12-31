# 0112: Certificate management, the managed proxy and DNS-01 (S3b)

- Status: **Accepted** (2026-12-09, when the maintainer approved the pull request that records it,
  S3b part 1, #135). Proposed 2026-12-06. It records the maintainer's decisions D1–D8 of 2026-12-06,
  which approved this design with the clarifications quoted in each section. It also records his
  clarification of D2 the same day: a private CA for browsers (§3a), whose setting name,
  `CERTIFICATES=private-ca`, he approved on 2026-12-07.
  - D4 of 2026-12-05 gave certificate management and DNS-01 an ADR of their own, outside ADR 0104.
  - Design only. No certificate request to a real CA, and no DNS change.
  - **Amended by [0125](0125-address-only-trial-installations.md)** (2026-12-19; §2, §3a: a trial's
    listener publishes a third port, for object storage, and its site CA and site certificate name
    an address instead of host names).
  - **Amended by [0126](0126-attended-client-address-check-for-the-managed-proxy.md)** (2026-12-20;
    §2: how the attended second-machine check runs against this listener, where its result is kept,
    what makes it stale, and what a passed check changes).
  - **Amended by [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md)** (2026-12-25;
    §2, §3a, §7: in private mode the managed proxy refuses visitors whose address is not private, the
    setup page also offers the site CA's certificate, and a restore at another web address makes a new
    one).
  - **Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md)**
    (2026-12-29; §2, §3a, once it is built: the inside and the public address may each have their own certificate mode, and
    nobody from outside is let in while visitors' addresses aren't known. 0109's gate stands in front of the listener and hands
    on the visitor's address).
- Date: 2026-12-06
- **Amends [0104](0104-installer-networking-proxy-paths-and-exposure.md):**
  - §2, the answers for `PROXY=caddy`;
  - §9, the publication check's expected set for the managed proxy;
  - §12, the routing service gains certificate issuance and renewal, as D2 foresaw;
  - its line "Leaves unchanged: database and object-storage TLS", for their certificates' lifecycle
    alone (§8).
- **Amends [0044](0044-self-hosted-reference-deployment.md):** `init-tls.sh`'s rule that an existing
  certificate is never reissued (§8).
- **Amends [0102](0102-stage-2-5a-installation-and-operational-setup.md) §7:** private mode's
  "publicly trusted certificates through DNS-01" becomes one of two modes the operator chooses (§3a).
- **Builds on:**
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §7: the managed proxy, the pinned
    DNS build, private mode;
  - [0103](0103-backup-responsibility-boundary.md): what a backup holds;
  - [0109](0109-api-managed-cloudflare-tunnel.md) §3 and §10: the credential file's checks, and test
    isolation (E3);
  - [0113](0113-existing-cloudflare-tunnel-c1.md): the publication gate's rule;
  - [0114](0114-remote-proxy-source-check-and-verification.md): what Docker's publication does to
    client addresses, and the remote proxy's trust state.
- **Related:**
  - #126: internal certificates expire and the installer then advises a discard. It is tracked
    separately until its correction is verified.
  - S6 (backup), S8 (restore), S11 (the attended proof), S12 (recovery).

## Context

S3b is the last proxy path of ADR 0102 §7: an installation that terminates public TLS itself, with
certificates from a public CA. ADR 0104 §1 gives it HTTP-01 and DNS-01, renewal, and private HTTPS.
D2 (2026-12-04) requires it to extend the installation's routing service (§12) rather than add a
routing layer of its own.

**What changes outside Ekklesia, and shapes the design:**
- **Lifetimes are shrinking.** Let's Encrypt's default lifetime drops from 90 to 64 days on
  2027-02-10, and to 45 days on 2028-02-16. Authorization reuse drops from 30 days to 10, then to 7
  hours.
  - **Its guidance:** renew at about two thirds of a certificate's lifetime, never on a fixed interval,
    and use ACME Renewal Information (ARI, RFC 9773).
  - **Rate limits:** renewals coordinated through ARI are exempt from them.
- **No expiry emails.** Let's Encrypt ended them on 2025-06-04, and no longer keeps an account's
  contact address. Nothing outside the installation warns of a failed renewal.
- **Caddy's default issuers:** with none configured, Let's Encrypt, with ZeroSSL as a documented
  fallback. An explicitly configured issuer replaces both.
- **DNS-01 needs another Caddy build.** The stock image has no DNS provider module.
  `caddy-dns/cloudflare` (latest tag v0.2.4, 2026-03-23) recommends one token with `Zone.Zone:Read`
  and `Zone.DNS:Edit`. Its split-token mode is deprecated.

**What exists inside Ekklesia:**
- **The installation CA.** `init-tls.sh` makes it for 3650 days, and issues the `postgres` and
  `object-storage` server certificates for 825 days. No certificate it made is ever renewed (#126).
  - About 27 months after an install, database and storage TLS fail closed (`verify-full`, HTTPS).
  - The `tls` step checks the material with `openssl verify`, which also rejects an expired
    certificate. From then on every run stops with "TLS material … missing or damaged … discard this
    instance and install again": wrong and destructive advice.
- **The routing certificate** (0104 §12) is renewed today, with less than 30 days left, from `ca.key`.
  The installation therefore keeps that key.
- **The installation CA is trusted by every private hop:**
  - the API's database connection, and object storage;
  - the routing service's socket and tunnel listener;
  - the tunnel's connector (its CA pool);
  - an operator's proxy with `PROXY=existing` or `other`, through the copy of `ca.crt` beside its
    routes or socket.
- **ADR 0114's remote proxy** has a client CA of its own, for its client certificates.

## Decision

### 1. Decided earlier, and recorded here unchanged

- **The answers** `PROXY=caddy`, `CERTIFICATES=http-01|dns-01` and `DNS_PROVIDER` (0104 §2; the
  maintainer, 2026-12-03). Cloudflare is the first reviewed DNS provider (0104 §3, C3).
- **The DNS build.** DNS-01 uses a Caddy build with the provider's module, from a pinned Dockerfile,
  recorded in the composition (0102 §7).
- **Private mode.** HTTP-01 on a public path is refused in private mode (0102 §7, 0104 §9). 0102 §7
  gave private mode publicly trusted certificates through DNS-01. The maintainer's clarification of
  D2 adds a second, explicitly chosen mode (§3a).
- **The DNS-01 credential.** It is a protected file, retained for renewal, and readable only by the
  service that uses it. It is kept apart from the tunnel's credentials, and never in an answer,
  argument, environment variable, record or log (0104 §8).
- **No second routing layer** (D2).
- **Every public path needs `PUBLIC_HOSTNAMES`,** naming exactly the host names (0104 §6).

### 2. The public HTTPS listener (maintainer, D1)

> "Approve the explicitly selected IPv4 address and ports. Before publication, allow only the
> certificate challenge traffic necessary for issuance. No application routes may become accessible.
> When client-address verification is unavailable, retain the listener but use conservative rate
> limiting and accurately report the reduced audit attribution. Never trust arbitrary forwarded
> headers or silently disable rate limiting."

With `PROXY=caddy`, the routing service (0104 §12) also serves the installation's host names on the
host.

- **Where.** On one IPv4 address of this host, named by a new answer, `LISTEN_ADDRESS`.
  - Never `0.0.0.0`, and never a host name.
  - IPv6 is deferred, as ADR 0114 defers it.
  - With `PRIVATE=yes` it must be a private address. With `PRIVATE=no` a private address is allowed,
    for a host behind its router's port forwarding.
- **What is published.** TCP 443, and TCP 80.
  - With HTTP-01, port 80 serves the challenges and, once published, redirects to HTTPS.
  - With DNS-01, port 80 only redirects, after publication.
  - No UDP: `protocols h1 h2`.
- **The publication check (amends 0104 §9).** Its expected set is exactly these bindings, from the
  routing service. Anything else published still fails the run.
- **Before `publish`, only challenge traffic.**
  - The routing service manages the host names' certificates without serving any site: Caddy's
    certificate automation for named subjects, not site blocks.
  - With HTTP-01, it answers only `/.well-known/acme-challenge/` on port 80, and nothing else. With
    DNS-01, it answers nothing at all.
  - No application route is reachable, and nothing answers on 443.
  - The run checks the obtained certificate from the routing service's own storage.
  - At `publish` the full sites are configured, and the certificate is checked again through the
    listener.
- **Conflicts.** A first install is refused if anything already listens on `LISTEN_ADDRESS` port 80 or
  443. The address is claimed under the root's lock, like the host names (0104 §11).
- **Unchanged:**
  - no administration endpoint, and `persist_config off`;
  - the read-only container, beside its one data volume (§7), with no capability beyond the one its
    binary carries.
- **Client addresses.** Every visitor arrives through Docker's publication.
  - ADR 0114 found that local connections arrive from a bridge gateway's address, and that a remote
    visitor is expected, but not yet shown, to keep their own.
  - Until the attended second-machine check (ADR 0114 §3's procedure, run against this listener) has
    passed, the listener stays, and:
    - **Rate limiting stays on, conservatively:** never disabled, and never loosened because
      addresses may be shared.
    - **Every run and Doctor report** "client addresses unverified: audit attribution reduced".
    - **No forwarding header is trusted** from any peer on this listener. The peer's address is the
      client's.

### 3. One public CA, explicitly (maintainer, D2)

> "Approve Let's Encrypt only for publicly trusted certificates. No silent issuer fallback. Preserve
> installation-issued certificates for private HTTPS."

- **Let's Encrypt's production directory** is the only issuer of publicly trusted certificates,
  configured explicitly (`cert_issuer acme`).
  - In the pinned Caddy, that form adapts to exactly one `acme` issuer. At runtime the first attempt
    went to Let's Encrypt's directory.
  - Caddy's documented ZeroSSL fallback is therefore off. Another CA is a later, reviewed amendment.
- **No contact address** is sent; Let's Encrypt no longer keeps one. Renewal is watched by the
  installation (§6).
- **Installation-issued certificates stay** wherever Ekklesia's private HTTPS uses them:
  - the routing service's socket, tunnel listener and remote listener;
  - the database;
  - object storage.

  Their lifecycle is §8. Public issuance never replaces them.

### 3a. Private HTTPS from an installation-managed CA (maintainer, D2 clarification)

> "Yes, I intended installation-issued certificates to also be an available option for
> browser-facing private HTTPS. Support both: Let's Encrypt through DNS-01 for private installations
> with a public domain. An installation-managed CA for private installations without public DNS or
> external certificate services. The operator explicitly chooses the certificate mode. Document how to
> securely obtain and trust the installation's public CA certificate on client devices. Never
> distribute the CA's private key, disable certificate verification or silently fall back between
> certificate modes. Internal service certificates remain separate from browser-facing public
> certificates."

**The mode, chosen explicitly.** `CERTIFICATES` takes a third value, **`private-ca`**, the name the
maintainer approved on 2026-12-07.
- It is valid only with `PRIVATE=yes`. A public path keeps publicly trusted certificates.
- Like every networking answer it is recorded, and a run that names another mode is refused.
- There is no fallback between modes in either direction. An unreachable CA or DNS provider never
  turns `dns-01` into `private-ca`, and nothing turns `private-ca` into anything else.

**A CA for browsers, separate from the internal one.** The browser-facing CA, the **site CA**, is a
CA of its own, never the installation CA that signs the database's, object storage's and the routing
hops' certificates. Internal service certificates stay separate from browser-facing ones, as the
maintainer requires.
- **Name-constrained.** Its certificate carries a critical X.509 Name Constraints extension
  permitting exactly the installation's host names. A device that trusts it then trusts it for those
  names alone, so a stolen key could not impersonate any other site to the church's devices.
  - Clients that do not enforce the constraint are listed in the README.
  - Each platform's enforcement for a user-installed root is to be confirmed. Checked on 2026-12-06:
    OpenSSL 3 and Node 24 refuse a certificate the constraint excludes.
- **Its key** is made on the host, root-only, in `<etc>/routing/site-ca/`. It is used only by the
  installer to issue the site certificate. It is never mounted into a container, never exported,
  never printed, and never distributed.
- **The site certificate** is for exactly the installation's host names. It is valid for at most 397
  days, within every major platform's limit for a user-trusted root's server certificate.
  - It is renewed by §8's leaf renewal in the last third of its life.
  - The routing service serves it on `LISTEN_ADDRESS`, as it serves an ACME certificate in the other
    modes.
- **The site CA's lifecycle is §8's:** its end date reported from 12 months ahead, and rotation with
  overlapping trust. Its external verifiers are the members' devices, so the overlap is long, and the
  README covers re-trusting.
- **Backups** keep the site CA, as trust state (§7). Losing it would mean re-trusting every device.

**Getting the CA onto devices, securely.**
- **`ekklesia-install site-ca export --out <path>`** writes the CA's **public certificate** alone,
  and prints its SHA-256 fingerprint on the server's terminal.
- **The README gives, for each common platform** (Windows, macOS, iOS and iPadOS profiles, Android,
  ChromeOS, Linux, and Firefox's own store):
  - how to install it as trusted for websites;
  - how to check its fingerprint against the one the server printed before trusting it;
  - how to remove it.

  It also covers distribution by a device-management service, and the displays Signage runs.
- **The README warns:**
  - never to trust a certificate whose fingerprint was not checked against the server's;
  - never to install the CA's key anywhere;
  - that every device trusting it must be re-trusted when it rotates.
- **No unauthenticated download** of the CA is offered in this slice. One may follow by a reviewed
  amendment.

**Unchanged in this mode:**
- certificate verification is never disabled or bypassed;
- §4's publication gate;
- §6's monitoring, on the site certificate and the site CA;
- the client-address rules of §2.

### 4. The application opens at `publish` (maintainer, D3)

> "Approve. Preserve the explicit publication gate, required Doctor checks and initial-owner
> requirement."

- `publish` (ADR 0113's step) configures the application's sites, after Doctor's required checks pass
  and the initial owner has been created and verified.
- Before then, §2's challenge-only configuration applies. Every Ekklesia-managed public path, C1,
  C2 and the managed proxy, opens at that one point.

### 5. The DNS-01 credential (maintainer, D4)

> "Approve file-based token input and replacement during an ordinary installation run when explicitly
> supplied by the operator. Replacement must be atomic and validated. An invalid replacement must not
> unnecessarily destroy a working configuration. Require least-privilege, zone-scoped credentials.
> Support and document challenge-only DNS delegation where practical. Never expose credentials in
> environment variables, command arguments, logs, diagnostics or backup staging. Verify the pinned
> DNS provider implementation supports the required handling."

- **The answer: `DNS_TOKEN_FILE`.**
  - Checked as 0109 §3 checks a token file: opened once; a regular file, root's, mode 600 or
    stricter, one link, the same inode as the path, no link.
  - Checked for form: not empty, one line, the provider's token characters and length.
- **Replacement on an ordinary run,** when the operator supplies a file.
  - The new token is validated as above **before** anything changes.
  - It is written atomically: temporary name, synced, renamed over `<etc>/routing/dns/token`
    (root, 400), the directory synced.
  - An invalid file is refused, and the stored token, the certificates and the running service stay
    exactly as they were.
  - A token that passes these checks but that the provider refuses leaves the current certificates
    serving. The failure is reported at once (§6), and the operator supplies a corrected token. There
    is no automatic return to an older token.
- **Least privilege.**
  - The README asks for a token scoped to one zone, with `Zone.Zone:Read` and `Zone.DNS:Edit` there
    alone.
  - Broader scopes cannot always be detected without an API call. The run reports what it could not
    check.
- **Challenge-only delegation.** An optional answer, `DNS_CHALLENGE_DOMAIN`, is supported and
  documented.
  - The operator adds `_acme-challenge.<host>` → `_acme-challenge.<host>.<challenge domain>` as a
    CNAME for each host name.
  - The token is scoped to the challenge zone alone, so a stolen token cannot change the church's main
    zone.
  - Caddy follows the CNAME (`dns_challenge_override_domain`). Its behaviour in the pinned version is
    to be verified.
- **Never exposed:** not in the environment, an argument, a log, a diagnostic, a record, or a backup's
  staging area (§7).
- **How Caddy reads it:** the runtime placeholder `{file./run/ekklesia-dns/token}`, from a directory
  mounted read-only into the routing service alone.
  - The pinned Caddy resolves `{file.*}` at runtime, and leaves it unresolved in the adapted
    configuration (checked 2026-12-06).
  - **To be verified with the built image:** that the module resolves it in its token field.
  - **If it does not,** the environment is not a fallback. The container's entrypoint writes the
    configuration, with the token, into its memory-only `/run`, readable by Caddy alone.

### 6. Renewal and its monitoring (maintainer, D5)

> "Approve. Report renewal failures when they occur, rather than waiting until the expiry warning
> threshold is reached. An approaching expiry must not unnecessarily stop a functioning service.
> Expired certificates must never cause a fallback to plaintext or disabled TLS verification."

- **Caddy renews,** in the routing service, using ARI where the CA offers it, and otherwise its own
  window. Ekklesia never hard-codes a lifetime or an interval.
- **What is checked.** Every install run, `ekklesia-install status` and a new Doctor `certificates`
  check read each certificate: the one the listener serves (or, before `publish`, the one in its
  storage). For each:
  - the names, exactly;
  - the chain, to the public roots;
  - the issuer;
  - the end date.
- **The thresholds,** relative to each certificate's own lifetime, so they hold at 90, 64 and 45 days:
  - a warning when less than a third of the lifetime remains;
  - an error under 7 days, or expired.
- **Renewal failures are reported when they occur, not at a threshold.** A maintenance task on S6's
  schedule (the maintainer's B4) runs hourly, and reads the routing service's certificate events
  since its last cursor: failed obtains and renewals. It reports each one through S6's warning path
  at once.
  - The same daily task runs §8's internal checks and renewals.
- **Nothing stops a working service** because a certificate is near its end. Warnings and errors
  report. They never stop the routing service, the API, the database or storage.
- **Expiry never weakens TLS.** No path falls back to plaintext, to unverified TLS, or to a
  self-signed certificate. An expired public certificate is served as it is, and reported, until a
  renewal succeeds.

### 7. Backups: replaceable credentials out, trust state in (maintainer, D6)

> "Approve excluding public ACME certificate private keys, ACME account credentials and DNS tokens.
> Distinguish these replaceable credentials from internal CA material, remote-proxy trust
> configuration and client-certificate revocation state. Do not apply a blanket certificate-file
> exclusion that compromises restoration. Restore must either recover required internal trust safely
> or explicitly regenerate it and re-establish trust relationships. Never silently reauthorize revoked
> clients. Public certificate issuance on a restored installation requires the normal exposure
> authorization. Proof restores must not contact real ACME or DNS providers."

**Excluded from backups, by exact path,** never by a pattern over certificate files. They are kept out
of a backup's staging area too:
- Caddy's ACME state, a named volume of its own mounted at `/data` (the routing service's only
  writable path): the ACME account key, the public certificates and their keys, and the locks;
- the DNS token (`<etc>/routing/dns/`);
- the tunnel connector's token (ADR 0109's proposal, ADR 0113).

**Backed up, because restoring them is what keeps trust intact:**
- the installation CA: its key and certificate;
- the internal server certificates;
- with `private-ca`, the site CA and its certificate (§3a);
- the remote proxy's client CA, its certificates, the pin list and its revocation state, and the
  `source-verified` record (ADR 0114).

**On restore (S8):**
- **Internal trust is recovered from the backup,** verified against the CA, and renewed if near its
  end (§8). If it is missing or damaged, it is regenerated only by an explicit, attended step that
  re-establishes every trust relationship of §8's rotation. Never silently.
- **The remote proxy's listener stays closed** until `proxy-client confirm` (ADR 0104 §13). A revoked
  client is never silently authorized again.
- **No public certificate exists yet.** Issuing one needs the normal exposure authorization again:
  `PUBLIC_HOSTNAMES`, and the `publish` gate.
- **The DNS token is asked for again** before any DNS-01 issuance.
- **A proof restore never contacts a real ACME CA or DNS provider.** Its routing service runs without
  issuance.
- **S12's compromise steps** (0102 §11) gain "the DNS-01 token, at the DNS provider".

### 8. The internal certificates' lifecycle, the CA included (maintainer, D7)

> "Approve automatic renewal of database and object-storage certificates. Include internal CA expiry
> and eventual CA rotation in the lifecycle design. Renewing leaf certificates alone must not simply
> postpone the same failure. Preserve hostname and chain verification throughout renewal. Use safe,
> atomic replacement, with controlled reloads or restarts where necessary. Test interrupted renewal,
> failed renewal, expired certificates and overlapping trust during CA rotation."

**Leaf renewal, automatic.** `postgres`, `object-storage` and the routing certificates are renewed by
the `tls` step and by the daily task (§6):
- **when** less than a third of their lifetime remains, or their key or the CA no longer matches;
- **from** `ca.key`, for exactly the same names;
- **atomically:** the new key and certificate are written to temporary names, synced and renamed, and
  the owning service is restarted, or reloaded where it can be, in a controlled order;
- **then verified:** the database's `verify-full` connection and object storage's HTTPS, by name and
  chain, before the renewal counts as done; and every other listener that serves the same
  certificate (the routing certificate's remote-proxy listener, ADR 0114) holding it, healthy. That
  listener refuses the host's own handshake by design, so what it holds is read from inside it by the
  digests of the files it loaded, not by a handshake; a configured one that is not running never
  counts as serving it.
- **Pending until verified.** A renewal that cannot be verified yet (its clients' vantage is not
  running), or that a listener does not serve yet, is not done: the previous pair is kept to put back,
  it is reported at once as a failure is, and every run verifies it again. No other renewal of that
  certificate begins, and a rotation neither reissues nor finishes, while one is pending.
- **An interrupted renewal** leaves either the old pair or the new one, never a mix. The next run
  finishes it.
- **A failed renewal** keeps the old pair in service and reports it at once.

**The invariant changes (amends 0044).**
- Today: "Once recorded, the CA and keys … are never made again" (`act_tls`), and the installer
  suite's "Committed material is never made again".
- It becomes: **the CA is never replaced except by §8's rotation; a server certificate is reissued
  only by renewal, from the CA in use.**
- The `tls` step tells an expired, renewable certificate apart from missing or damaged material.
  Only the latter stops the run. It never advises a discard while `ca.key` can renew or rotate (#126).

**Leaves never outlive their CA.** A leaf is never issued past its CA's end date. Once the CA has
less than a leaf's normal lifetime left, leaves are issued only up to its end, and rotation becomes
due. Renewing leaves therefore never postpones the CA's own expiry.

**The CA's expiry, reported.** Every run, `status`, Doctor and the daily task report the CA's end
date:
- a warning from 12 months before it;
- an error from 3 months before it.

**CA rotation, with overlapping trust.** Rotation is attended, because verifiers outside the
installation trust the CA too: an operator's proxy, and the tunnel's CA pool in the operator's
dashboard settings. `ekklesia-install ca-rotate`:
1. **Begin.** Makes the new CA, and publishes a **trust bundle** of old + new to every verifier the
   installation controls:
   - the API's database CA;
   - object storage's and the routing service's CA copies;
   - the connector's CA pool file.

   It writes the same bundle where operators' proxies read `ca.crt`, and lists every external
   verifier that must take it.
2. **Confirm.** The operator confirms, by typing, that every external verifier listed now uses the
   bundle.
3. **Reissue.** Every server certificate is reissued from the new CA, as leaf renewal does, verified
   by name and chain.
4. **Finish.** After a stated overlap, and once every running server verifies against the new CA
   alone again, removes the old CA from every bundle, then archives it, root-only.

**Rules for rotation:**
- **One mechanism for every CA:** the installation CA, the site CA (§3a) and, later, the remote
  proxy's client CA. Each has its own verifiers and its own overlap.
  - The site CA's verifiers are the members' devices. Its "Begin" phase publishes the new CA by
    `site-ca export`, and its overlap lasts until the operator confirms the devices trust it.
- **Interruption:** each step can be interrupted and resumed. Trust is never narrowed before the
  certificates that need the new CA exist, and never widened beyond old + new.
- **Separate:** the remote proxy's client CA (ADR 0114) has its own expiry report and rotation, which
  re-issues every proxy's certificate, as S12's recovery already says.
- **Compromise:** rotation after a compromise is S12's, and uses the same mechanism without the
  overlap.

### 9. Tests (maintainer, D8)

> "Approve isolated test CA and DNS-provider infrastructure in CI. Real Cloudflare and Let's Encrypt
> verification remains part of the attended S11 acceptance. CI must never require production
> credentials or modify real DNS records."

**Isolated infrastructure:**
- **The ACME server is Pebble,** pinned by digest, in the suite only. Its directory and root reach
  Caddy only through the test source, never through an answer, environment variable or file a
  production run reads (E3's isolation).
- **DNS-01 in CI** uses a test-only provider module in a test-only build, against a test DNS server
  that Pebble resolves through. No production credential is needed, and no real record is changed.
- **The production DNS image** is also built in CI from the pinned Dockerfile. CI checks:
  - its module list;
  - its recorded identity;
  - token isolation;
  - the `{file.*}` handling (§5), with a dummy token and the API unreachable.
- **Real Cloudflare and Let's Encrypt** are proved at S11, attended.

**What the tests prove:**
- **Issuance:**
  - HTTP-01 and DNS-01 reach `READY`;
  - before `publish`, only challenge traffic is answered, and nothing on 443.
- **Renewal:** observed without a restart, with short-lived Pebble certificates. A failure is reported
  when it happens.
- **Expiry never weakens TLS** (§6).
- **Refusals:** HTTP-01 in private mode; a public `LISTEN_ADDRESS` in private mode; a wildcard, a host
  name, an IPv6 address, or an address not this host's; an address or port already taken; each
  token-file check.
- **Token replacement:** atomic; an invalid file changes nothing; credential isolation everywhere,
  backup staging included.
- **`private-ca` (§3a):**
  - refused without `PRIVATE=yes`, and when a run names another mode;
  - the site CA's Name Constraints present and critical, and a certificate for another name from that
    CA refused by the verifiers the suite has (OpenSSL, Node, and the suite's Chromium);
  - the CA key absent from every container, configuration and log;
  - `site-ca export` writing the public certificate alone;
  - the site certificate renewed;
  - nothing ever falling back to another mode.
- **The internal lifecycle (§8),** on short-lived certificates made through the test source:
  - renewal;
  - an interrupted renewal and a failed renewal;
  - an expired certificate renewed, never answered with "discard";
  - CA rotation, its overlapping trust held at each interrupted step, and verification by name and
    chain throughout.
- **Backups (§7):** exactly the excluded paths are absent, the trust state is present, and a proof
  restore contacts no ACME or DNS provider.
- **Repeat installs, interrupted runs, and the transition from an installation made by current
  `main`,** under the golden rules.

## Consequences

- **An operator gets** a single-host public or private HTTPS installation with publicly trusted
  certificates. Caddy renews them; every run and the scheduled tasks check them; and failures are
  reported when they happen.
- **Private mode's host names become public.** Publicly trusted certificates are logged in
  Certificate Transparency, so a private installation's names are visible there, though nothing on
  them is reachable. The README says so.
- **`PROXY=caddy` publishes ports:** the one change to 0104 §9's "nothing is published", bounded to
  `LISTEN_ADDRESS` and the routing service.
- **DNS-01 adds a build:** a pinned Dockerfile in the limited builder, recorded in the composition,
  only when chosen.
- **The routing service gains a writable volume,** for ACME state alone. It is excluded from backups.
- **Internal certificates stop expiring:**
  - leaves are renewed in the last third of their lifetime;
  - the CA's end is reported a year ahead, and rotated with overlapping trust.

  This closes #126's failure, and its message advising a discard.
- **A private installation without public DNS** can serve HTTPS from its own name-constrained CA. Each
  device trusts that CA once, after checking its fingerprint, and again when it rotates.
- **New answers and values:** `LISTEN_ADDRESS`, `DNS_TOKEN_FILE`, `DNS_CHALLENGE_DOMAIN`, and
  `CERTIFICATES=private-ca`.
- **New commands:** `ekklesia-install ca-rotate`, and `ekklesia-install site-ca export`.

## Alternatives considered

- **A separate edge proxy:** ruled out by D2 (§2).
- **Caddy's default issuers:** not chosen (D2): no silent fallback.
- **The internal installation CA for browsers:** not chosen. Internal service certificates stay
  separate from browser-facing ones (D2 clarification), and a CA every device trusts is limited by
  Name Constraints to the installation's host names (§3a).
- **Serving the site CA for download over an unauthenticated connection:** not in this design (§3a).
- **Wildcard certificates:** not offered. 0104 §6 authorizes exact host names. A wildcard key covers
  names the installation never claimed.
- **Backing up ACME state and the DNS token:** not chosen (D6).
- **A blanket exclusion of certificate files from backups:** rejected (D6). It would lose the trust
  state a restore needs.
- **The DNS token in an environment file,** as the manual reference proxy does: ruled out by 0104 §8.
- **Renewing leaves only:** rejected (D7). It postpones the CA's own expiry.

## To be confirmed when implementing

- That `caddy-dns/cloudflare` resolves `{file.*}` in its token field (§5).
- That `dns_challenge_override_domain` behaves as documented in the pinned version (§5).
- That the pinned Caddy manages certificates for subjects without serving a site, and answers
  HTTP-01 on port 80 with no other route (§2).
- That ARI is used against Let's Encrypt in the pinned Caddy (§6).
- How the routing service's certificate events are read with the administration endpoint off: its
  log, with a cursor (§6).
- The exact Pebble and test-DNS images and their pins (§9).
- Each platform's enforcement of Name Constraints on a user-installed root, and its lifetime limit
  for that root's server certificates (§3a).
- The issuance rate limits at the time of implementation.

## Sources

- [Let's Encrypt: from 90 to 45 days](https://letsencrypt.org/2025/12/02/from-90-to-45/), and
  [64-day certificates](https://letsencrypt.org/2026/10/07/64-day-certs/): the schedule, the
  two-thirds renewal guidance, and authorization reuse.
- [Let's Encrypt: ACME Renewal Information](https://letsencrypt.org/2026/03/17/acme-renewal-information-ari/),
  and [RFC 9773](https://datatracker.ietf.org/doc/html/rfc9773).
- [Let's Encrypt: the expiry email service has ended](https://letsencrypt.org/2025/06/26/expiration-notification-service-has-ended/).
- [Let's Encrypt: rate limits](https://letsencrypt.org/docs/rate-limits/).
- [Caddy: automatic HTTPS](https://caddyserver.com/docs/automatic-https), and
  [the tls directive](https://caddyserver.com/docs/caddyfile/directives/tls): issuers,
  `dns_challenge_override_domain`.
- [caddy-dns/cloudflare](https://github.com/caddy-dns/cloudflare): the token's permissions, and its
  tags.
