# 0104: The installer's networking: proxy paths, an installation's own ingress network, host names of its own, and explicit public exposure

- Status: **Accepted** (2026-12-05, the maintainer's decision D4). Proposed 2026-12-03 in the pull
  request for ADR 0102 slice S3a, part 1, and amended in the pull requests for part 2a (#99) and for
  §13's exception (#100), each of which passed the maintainer's final review.
  - It records the maintainer's decisions on S3 of 2026-12-03 (§1–§3, §6–§10), and of 2026-12-04 on
    `PROXY=other`, the routing service and the tunnel's origin (§12), and on a proxy on another
    machine (§13).
  - Its design (§4, §5, §11, §12, §13) was reviewed and approved with those pull requests.
  - Acceptance marks no part of S3 complete, and waives no outstanding implementation, security
    verification or acceptance criterion. §13 was an accepted design, not yet built, at acceptance;
    S3a part 2c built it (PR #140, merged as `ff9eb79`).
  - Certificate management and DNS-01 (S3b) get an ADR of their own. Any later change to these
    decisions is made by a reviewed amending or superseding ADR.
  - **Amended by [0112](0112-certificate-management-managed-proxy-and-dns-01.md)** (§2, §9, §12:
    the managed proxy's answers, its publication check and certificates),
    **[0113](0113-existing-cloudflare-tunnel-c1.md)** (§2, §6, §12: the existing tunnel, C1),
    **[0114](0114-remote-proxy-source-check-and-verification.md)** (§13: the proxy on another
    machine) and **[0125](0125-address-only-trial-installations.md)** (§2, §9, §11: a trial reached
    by its address alone).
  - **Amended by [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md)** (2026-12-25;
    §2, §9: the answer `ANNOUNCE`, setup's one UDP port while it is open, a short discovery container,
    and one container that stays on the host's network, to answer for a `.local` name).
  - **Amended by [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) (2026-12-28;
    §6):** until ADR 0161 is built, no supported installation opens a new public path to the
    Dashboard. One that is public already keeps its own until then (0160 §3).
  - **Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md)
    (2026-12-29; §2, §6, §9), once it is built:** an installation is always reached from inside, and a public address is
    added to that, open only while its conditions are met.
- Date: 2026-12-03; amended 2026-12-04
- Amends [0102](0102-stage-2-5a-installation-and-operational-setup.md) §7: how its paths are offered,
  checked and reported, and the slicing of S3.
- Supersedes, in [0044](0044-self-hosted-reference-deployment.md), two statements about Cloudflare
  Tunnel (§7 below):
  - "a tunnel-only installation needs DNS-01 too";
  - the tunnel connector "connects to the proxy over HTTPS", as the only origin.
- Leaves unchanged: [0045](0045-split-dashboard-and-api-origins.md)'s origin and routing rules, which
  the installer reuses; database and object-storage TLS (0044, 0102 §7).
- Related: #138 (a host name of its own), #357 (object storage on a shared network), #303.

## Context

ADR 0102 §7 makes the installer offer the reference deployment's paths to browsers: the managed Caddy
proxy, an existing reverse proxy, Cloudflare Tunnel and another TLS-terminating proxy, plus "skip for
later". It covers same and split origins, a private mode, and a host name of its own. The maintainer
reviewed the S3 brief on 2026-12-03 and accepted it with the decisions below.

While designing the existing-proxy path, it turned out that object storage's own endpoints answer any
container on a network it joins (#357). The documented arrangement, which attaches `api` and
`object-storage` to the operator's proxy network, therefore exposes them to every unrelated container
there.

## Decision

### 1. Slicing (maintainer)

- **S3a, the networking foundation:**
  - existing and other proxies, and no proxy;
  - existing tunnels (C1);
  - the host name registry;
  - same and split origins;
  - private mode.
- **S3b:** the managed Caddy proxy, with HTTP-01 and DNS-01, including renewal and private HTTPS.
- **S3c:** a dedicated Cloudflare Tunnel provisioned through Cloudflare's API (C2). Its detailed design
  is reviewed before it is built.

S3a is built in parts:
- **Part 1:** the foundation, `PROXY=none` and `PROXY=existing` (§11).
- **Part 2a:** the installation's own routing service, and `PROXY=other` (§12).
- **Part 2b:** C1, an existing tunnel, whose connector reaches that same routing service (§12).

### 2. Answers (maintainer: the names)

| Answer | Values | Default |
| --- | --- | --- |
| `PROXY` | `none`, `existing`, `other`, `tunnel` (C1), `caddy` (S3b) | `none`: nothing published, as before S3a |
| `ORIGINS` | `same`, `split` (ADR 0045), with `DASHBOARD_HOSTNAME` for `split` | `same` |
| `PRIVATE` | `yes`, `no` | `yes`: never public unless chosen |
| `PUBLIC_HOSTNAMES` | exactly the installation's host names | none; required for a public path (§6) |
| `PROXY_GROUP` | the group whose members may open the routing socket of `PROXY=other` (§12) | none; required for `other` |
| `PROXY_PORTS` | the ports the operator's proxy listens on besides 80 and 443, for private mode's check (§12) | none |
| `CERTIFICATES`, `DNS_PROVIDER` | S3b | — |

- **Recorded.** The answers are kept in the instance's `network` file. An install run never changes
  them. A run that omits them uses the recorded values.
- **Unchanged for existing installations.** An installation made before S3a reads as `none`, `same`
  and `yes`. Its settings, step inputs and Compose arguments are exactly what they were. A
  golden-output test holds that.
- **Not offered yet.** A value whose part is not built is refused before anything is made, naming the
  slice it comes with.

### 3. Cloudflare: three independent capabilities (maintainer)

- **C1, an existing tunnel:** the operator's own, connected by its connector token.
- **C2, a dedicated tunnel provisioned through Cloudflare's API:** S3c.
- **C3, DNS-01 through Cloudflare:** S3b.

None implies another. Cloudflare is the first reviewed DNS provider.

### 4. An existing proxy uses an ingress network the installation owns (design, for review)

`api` and `object-storage` never join a network shared with unrelated containers (#357).

- **The network.** With `PROXY=existing` the installation keeps `<project>_ingress`:
  - an internal network;
  - a /24 the installer chooses, when the host names are claimed, from `10.249.220–249.0/24`. That
    range clears every Docker network and route on the host, the deploy smokes' `10.249.20–219`, and
    `compose.proxy.yaml`'s `edge`. The choice is recorded.
  - Docker hands out only its lower half.
- **Its members.** Only `api` and `object-storage` are on it, under per-installation names
  (`api.<project>`, `object-storage.<project>`; every DNS label within 63 characters), so that two installations' services never share a
  name.
- **The proxy.** The operator connects only their proxy, at the one fixed address outside the
  dynamic range: `docker network connect --ip <address> <project>_ingress <proxy>`. The API trusts
  that address alone to say who the client is.
- **The routes.** The installer writes them for the operator's Caddy from `Caddyfile.example` or
  `Caddyfile.split.example`, which stay the one definition of the routes:
  - without the managed proxy's global options;
  - with the installation's host names and service names;
  - beside a copy of the installation CA, which the routes to object storage verify against.

  Another proxy does what they do, as listed in the deployment README.
- **Discard.** It disconnects the operator's proxy from the ingress network, then removes the network.

### 5. Readiness: local, and externally verified (maintainer: the distinction; design, for review)

An install run reports two levels:
- **Local readiness.** It is checked through the operator's proxy, at its address on the ingress
  network, over HTTPS with the certificate verified. The Dashboard must name the API's origin, and the
  API must report itself ready, which includes its database.
- **External verification.** It is checked from the host, by the installation's host names, with
  public trust. When that cannot succeed from the host, it is reported as *not verified externally*:
  DNS and the path to an operator-managed proxy are the operator's.

Proxy or connector process health is never reported as readiness.

- **`PROXY_CA_FILE`** names a private CA the operator's proxy uses, for the local check. Verification
  is never turned off.
- **A proxy not yet connected** is reported as such, with the command that connects it.

### 6. Public exposure needs an explicit authorization naming the host names (maintainer)

Every public path needs `PUBLIC_HOSTNAMES` naming exactly the installation's host names, no more and no
fewer. A public path is a proxy with `PRIVATE=no`, and starting an existing tunnel's connector.

- **Checked on every run,** before anything starts. A change of host names would not match it.
- **Refused when nothing is public,** so a stale authorization is never kept.

### 7. Tunnels (maintainer: corrections; superseding two statements of ADR 0044)

- **DNS-01 is optional for a tunnel.** Cloudflare Tunnel can reach the installation through:
  - an isolated internal HTTP origin;
  - or a verified HTTPS origin. For a dashboard-managed route, `caPool` names a CA file mounted into
    the connector, so the installation's own CA can verify it.
- **Origin TLS verification is never disabled** (`noTLSVerify` stays off).
- **Database and object-storage TLS are preserved.**
- **The connector's token comes from a file** (`cloudflared tunnel run --token-file`, from
  cloudflared 2025.4.0; the deployment pins 2026.9.3). It is readable only by the connector.

### 8. Credentials (maintainer)

- **How they are given.** Protected credential files are preferred, with hidden terminal entry
  optional. A credential never appears in an answers file, an argument, the environment, a record or a
  log.
- **What is retained:** the connector's credentials and the DNS-01 credentials renewal needs. Each is
  kept separately and is readable only by the service that uses it. DNS and tunnel credentials are
  kept apart.
- **What is not retained:** the administrative API token used to provision a tunnel (C2) is not kept
  after provisioning succeeds. It is requested again for an administrative change or a deletion.

### 9. Networking boundaries (maintainer)

- **Private mode verifies listener bindings and port publication,** not merely that no tunnel exists:
  - **every path:** nothing of the installation publishes a port or uses the host's network. That is
    checked on every run, for every container of the project, stopped ones included.
  - **with `PROXY=existing` and `PRIVATE=yes`:** the connected proxy listens only on private
    addresses. A port bound to every address, or a proxy on the host's own network, passes only when
    every address of the host is private. Otherwise the run stops.
  - **refused before anything is made in private mode:** a tunnel, and (S3b) HTTP-01 on a public path.
- **Never published:** a database port, or an infrastructure or administrative endpoint.
- **ADR 0045's origin and routing rules are reused:**
  - same origin: the base URL and the trusted origin are the one origin;
  - split: the base URL is the API's origin, and the Dashboard's origin is both the trusted origin and
    `EKKLESIA_DASHBOARD_ORIGIN`.

### 10. C2 recovery and ownership, for S3c (maintainer)

- Creation intent is persisted before any remote change.
- A remote creation that succeeded, but whose response was lost before its identifier was recorded,
  is accounted for.
- Resources are reconciled only when ownership can be established. Ambiguous resources are refused,
  never adopted or duplicated.
- Unrelated DNS records and tunnel configurations are never overwritten. Existing tunnels remain the
  operator's.
- Deletion needs its own explicit confirmation and fresh credentials, and deletes only verified
  resources this installation created.
- Tests use a disposable fake API. No live Cloudflare change is made.

### 11. A host name of its own (maintainer: the registry; design, for review)

- **Scope.** The installations the installer knows of are those under the same configuration root:
  - every instance it made there, read from its `network` file, or, made before S3a, from its env
    file;
  - the manually configured deployment's env file at the root.

  Installations under other roots, or on other hosts, are not known. The registry does not claim to
  know them.
- **The check.** Before anything is made, every host name of the installation (API, storage,
  Dashboard), in any role, is compared with every host name those installations use, in any role.
  - The comparison is literal, after lower-casing and dropping a trailing dot.
  - A registry that cannot be read fails closed.
  - A link is never followed.
- **The claim.** The host names are claimed under a lock on the root, which is held from just before
  the directories step until the `network` file is written. Two installations started at once cannot
  both take a host name.
- **Release.** Discarding an installation removes its `network` file, and with it the claim.

**What part 1 implements:** §2 (`none`, `existing`, `same`, `split`, `PRIVATE`, `PUBLIC_HOSTNAMES`),
§4, §5, §6, §9 and §11.

**What part 2a implements:** §2's `other` and `PROXY_GROUP`, and §12.

### 12. The installation's own routing service, and `PROXY=other` (maintainer: D1, D2, D2.1; design, for review)

**The maintainer's decisions (2026-12-04):**
- **D1, `PROXY=other`.** A reverse proxy the operator manages outside the installation reaches it
  only through a dedicated, restricted routing endpoint, never through published API or object-storage
  ports.
  - **A proxy on this host:** a Unix socket (option A), restricted to an explicitly chosen group. No
    loopback TCP fallback.
  - **A proxy on another machine:** it needs an explicitly bound listener, with the authorized proxy's
    access enforced. That is an exception to §9's rule that nothing is published, designed in §13 and
    reviewed before anything is built.
  - Nothing binds every interface by default. Verified TLS and the forwarding-header trust boundary
    are kept.
- **D2, the routing service.** An Ekklesia-managed Caddy routing service, without ACME, serves C1 and
  C2 as well. S3a builds it as the reusable routing foundation. S3b extends it with certificate
  issuance and renewal rather than adding a routing layer of its own. C1 and C2 do not wait for all
  of S3b.
- **D2.1, the tunnel's origin.** cloudflared reaches the routing service over verified HTTPS, with
  the installation CA mounted read-only into the connector. Host-name verification stays on, and
  `noTLSVerify` is never set. DNS-01 stays independent and optional.

**The routing service** (design, for review):
- **The image.** The Caddy that `compose.proxy.yaml` pins, by digest: one pin for every Caddy.
- **Its configuration.** `Caddyfile.example` or `Caddyfile.split.example`, which stay the one
  definition of the routes. They are used without the managed proxy's global options, and with the
  installation's host names.
  - Its own global options: no administration endpoint, no automatic HTTPS, no persisted
    configuration.
  - A health listener on the container's own loopback.
- **Its certificate.** Issued by the installation CA for exactly the installation's host names
  (`issue-routing-certificate.sh`), and verified on every run: it must be for its key, and chain to
  the CA. It is renewed when fewer than 30 days remain. The installation CA's key is therefore needed
  on the host. Without it, the run says so and stops.
- **Its container.**
  - Read-only, with every capability dropped except the one its binary carries, and no new
    privileges.
  - On the installation's internal ingress network (§4), at the one address the API trusts to name
    clients, where an operator's proxy sits with `existing`.
  - A label carries the digest of its configuration and certificate, so a new one recreates the
    container.

**`PROXY=other`, a proxy on this host:**
- **The socket.** `<STATE_ROOT>/.routing/<instance>/routing.sock`, owned by root and `PROXY_GROUP`,
  mode 220: never writable by anyone outside the group.
  - Its directory is of the same owner and group, mode 2750. The set-group-ID bit gives the socket
    the group when the routing service makes it.
  - The directory holds only the socket, a copy of the installation CA, and the installation's
    marker.
  - It is made under a temporary name and renamed, so an interrupted run leaves nothing to adopt.
- **Checked on every run, on the host.**
  - The directory's, every entry's and the socket's owner, numeric group and mode. A container whose
    root is not the host's root (user-namespace remapping) would make the socket with another owner,
    and is refused.
  - Every directory above it is root's and writable by root alone, or has the sticky bit.
  - **Foreign** (anything else in the directory, a link, an entry not root's, an unsafe directory
    above): never trusted or changed. The routing service is fenced (stopped) and the run stops.
  - **Drifted** (root's, with another group or mode): fenced first, then set back, and the routing
    service starts again over a socket it makes anew.
- **A Docker daemon on this host,** shown rather than assumed. Before anything is made, a file the run
  writes, with `PROXY_GROUP`'s id as its group, must read back the same, owner and group included,
  through a bind mount. A remote daemon, or one remapping ids, is refused.
- **The group.** `PROXY_GROUP` is recorded by its number. Root's group is refused, and a run that
  names another is refused.
- **Trusted-proxy authority.** Membership in `PROXY_GROUP` is trusted-proxy authority. The routing
  service trusts `X-Forwarded-For` from the socket alone (`trusted_proxies_unix`, strict), takes its
  rightmost entry, and passes it to the API by `ekklesia_forwarding`'s rules. Peers on the ingress
  network are not trusted.
- **Nothing is published,** so the Docker version and the host's firewall play no part.
- **Private mode.** The operator's proxy runs on this host, so its listeners are the host's. With
  `PRIVATE=yes`, every TCP and UDP listener on ports 80 and 443 (UDP 443 is HTTP/3), and on the ports
  the operator names in `PROXY_PORTS`, must be on a private address. One bound to every address
  passes only when every address of the host is private.
  - **The limit, stated, in every run's report:** this verifies the local listeners on those ports
    alone. The proxy's other ports, and exposure beyond this host (a firewall, NAT, port forwarding),
    are the operator's. The run never claims more.
- **Readiness.**
  - **Local:** checked through the socket itself.
  - **External:** from the host by the installation's host names, as §5 says.
- **Discard** removes the routing service, the ingress network and the socket's directory.

**C1 (part 2b)** puts cloudflared on a network it shares with the routing service alone. The
connector verifies the routing service's certificate with the installation CA (D2.1).

**Tested** by the installer suite, with two installations on two groups:
- a member of an installation's group reaches it;
- another user, and the other installation's group, are refused;
- Caddy and nginx on the host reach it as group members;
- killed or restarted, the routing service serves a stale socket again;
- a re-run changes nothing, an interrupted run finishes, and discard leaves the other installation as
  it was.

### 13. A proxy on another machine: the exception to §9 (maintainer: R1–R5; design, for review)

**Not built.** This is the completed design of the exception D1 asked for, presented for review before
any of it is implemented (S3a part 2c, after part 2a).

**The maintainer's decisions (2026-12-04).**
- **R1:** a dedicated client CA, one for each installation.
- **R2:** an exact pin of each authorized leaf certificate, on top of normal certificate validation.
- **R3:** 397-day client certificates, renewed explicitly, with the old and new overlapping.
- **R4:** the names `PROXY_LISTEN`, `PROXY_CLIENTS` and `ekklesia-install proxy-client`.
- **R5:** the installer never changes the host's firewall.

**The requirements that came with them:**
- the client CA's private key is never mounted into the routing service;
- client keys are made on the remote proxy where practical, and issued from a certificate signing
  request (CSR);
- revocation also ends established connections and TLS session resumption;
- only the configured address and port are bound;
- forwarded headers are trusted only after client authentication;
- Docker's firewall interactions are documented, for IPv4 and IPv6, with how to verify the
  restriction from another machine;
- the private-mode and public-exposure boundaries are kept;
- a restore never silently authorizes a revoked client again.

**The exception.** §9's "nothing of the installation publishes a port" has one exception. A proxy on
another machine is added to `PROXY=other` by `PROXY_LISTEN` and `PROXY_CLIENTS`, and the routing
service may then publish one TCP port, under every one of these conditions:

1. **What publishes it:** the routing service alone. Never the API, object storage, the database, or
   an administrative endpoint.
2. **Where:** exactly `PROXY_LISTEN`, one address and one port, as `<IPv4>:<port>` or `[<IPv6>]:<port>`.
   - Never every address (`0.0.0.0`, `::`), and never a host name.
   - The address must be one of this host's own when the run starts.
   - With `PRIVATE=yes`: a private IPv4 address, or an IPv6 unique-local one.
   - Docker publishes the container's listener there and nowhere else.
3. **What it serves:** HTTPS only, with the routing service's certificate from the installation CA, to
   clients that pass every check below. The socket of §12 stays as it is.
   - **A container of its own, `routing-remote`:** the same pinned Caddy, serving the routes on the
     TCP listener alone. It is what Docker publishes, and the exposure gate below decides whether it
     exists at all. Closing the remote listener never touches the socket's routing service.
4. **How the publication check changes:** its expected set is exactly that one binding. Any other
   published port, or the same port on another address, still fails the run.
5. **Public exposure:** with `PRIVATE=no`, `PUBLIC_HOSTNAMES` still authorizes the installation (§6).
   The listener alone never makes it public.

**The checks on the listener.** Each one is enough to refuse.

| Layer | Check | On failure |
| --- | --- | --- |
| TLS | A client certificate is required, and must chain to the installation's client CA (`require_and_verify`, its trust pool holding that CA alone) | The handshake fails |
| TLS or HTTP, before any route | The leaf's SHA-256 fingerprint must be an active entry of the pin list | The connection is closed |
| HTTP, before any route | The connection's source address must be in `PROXY_CLIENTS`. A published port keeps a remote client's address | The connection is closed |
| HTTP | `X-Forwarded-For` is trusted only from `PROXY_CLIENTS` addresses, and only on this listener, so only after the first three checks passed. The rightmost entry is taken | — |

- **An authorized proxy has trusted client-address authority,** as a member of `PROXY_GROUP` has on
  the socket. The README says so.
- **The pin is applied at the TLS layer** if the pinned Caddy can pin exact leaves alongside its trust
  pool. Otherwise it is applied by a matcher on the client certificate's fingerprint, ahead of every
  route. To be confirmed before implementation.

**The client CA.**
- Made by the installer the first time `PROXY_LISTEN` is chosen, in
  `<ETC_ROOT>/<instance>/routing/client-ca/`. The directory and the key are root-only.
- Its key is used only by `ekklesia-install proxy-client`, on the host. It is never mounted into the
  routing service, which gets only the CA's certificate and the generated pin list.
- It is never the installation CA. The routing service's client trust pool holds it alone.

**Issuance:** `ekklesia-install proxy-client issue --name <proxy> --csr <file>`.
- **The preferred way.** The operator makes the key on the proxy's machine, and brings only the CSR.
  The installer accepts an EC P-256 or RSA (3072 bits or more) key. It ignores the CSR's subject and
  extensions, and issues a certificate for client authentication alone, named for the proxy, valid
  for 397 days.
- **Where a CSR is not practical,** `--generate-key` makes the key on this host instead. The key is
  written root-only beside the certificate, to be moved to the proxy's machine and then deleted.
  Neither is ever printed, nor passed as an argument.
- The certificate goes to `<ETC_ROOT>/<instance>/routing/clients/<proxy>/<serial>.crt`, and its pin
  enters the list as active. The command then regenerates the routing service's configuration and
  restarts it.

**Renewal:** `proxy-client renew --name <proxy> --csr <file>` (or `--generate-key`).
- It issues a second certificate. Both are active until the old one is revoked, so the proxy is never
  cut off while it changes.
- Every install run and `status` lists each active certificate's end date, and warns from 30 days
  before it.

**The exposure gate** (maintainer: an independently enforced gate, on ADR 0109's principles; second
and third reviews of #100). The listener is open only while a persisted gate record says so for
exactly the configuration on disk. Two mechanisms enforce that inside `routing-remote`, each
independent of the installer's next step and of the other, as ADR 0109 enforces its own: fail closed,
on every start, and never through one process alone.

- **The record and the configuration, through directory mounts.**
  - The record lives alone in `<ETC_ROOT>/<instance>/routing/gate/`, as `state`: either `closed`, or
    `open <digest>`, where the digest is that of the verified listener configuration and pin set.
  - The configuration and pin set live alone in `<ETC_ROOT>/<instance>/routing/remote/`.
  - Each is replaced atomically: written to a temporary name in the same directory, synced, renamed
    over the old one, and the directory synced.
  - Each **directory** is mounted read-only into `routing-remote`, never the file. A file mount would
    keep showing the inode it was made with after a rename. A directory mount shows each replacement
    the moment the rename is made.
- **Three processes, from the installation's source, mounted read-only.** None of the enforcement
  depends on the Docker daemon after the container starts. A Docker health check never counts as
  enforcement: it only reports (maintainer: fourth review of #100).
- **The enforcer is the container's init process (PID 1).** It starts the guard and, when the guard
  allows it, Caddy, both as its children. It does one thing, every half second: it reads a lease the
  guard renews in the container's memory-only `/run`, against the kernel's monotonic clock
  (`/proc/uptime`).
  - **If the lease is more than 2 seconds old, it kills Caddy (`KILL`, no grace).** That happens
    whatever the guard is doing: hung, stopped, blocked reading a mount, or dead.
  - It never reads the mounted directories, so a stalled mount cannot hold it up.
  - **If the enforcer itself dies, the kernel ends every process in the container's PID namespace,**
    Caddy included, because it is that namespace's init. Docker then restarts the container, and a
    fresh enforcer starts with no lease, so nothing listens until the guard renews one.
- **The guard** reads `state` and `remote/` every second, and on each pass:
  - **While `state` says `open`** with the digest it computes from `remote/`, it renews the lease, and
    asks the enforcer to start Caddy if Caddy is not running.
  - **Otherwise,** it stops renewing, and stops Caddy itself: `TERM`, then `KILL` two seconds later.
  - **A read that does not complete within half a second** counts as "not open": no renewal.
  - So every failure of the guard, or of the mount it reads, ends in a stale lease. A stale lease ends
    in the enforcer's `KILL`.
- **The health check reports, nothing more.** Docker runs it on its own schedule, and its timeout
  ends only the check, not Caddy. It shows the container unhealthy, to `status` and Doctor, when the
  lease is stale while Caddy runs, or when the guard has not passed for 3 seconds.
- **The bound, stated, without Docker's scheduling.** After `closed` is written:
  - **With a working guard:** within 1 second to its next pass, then 2 seconds of grace before
    `KILL`, so 3 seconds. Caddy's own `grace_period` is 1 second, inside that.
  - **Whatever the guard does:** its last renewal was at most 1 second before the write. The lease is
    2 seconds stale at most 2 seconds after the write, and the enforcer's next half-second check kills
    Caddy, so 2.5 seconds.
  - **So: at most 3 seconds,** after which nothing accepts on the listener and every established
    connection is closed. Killing Caddy closes its sockets at once.
  - **The one stated exception** is a stopped init process, which only the host's root can cause. It
    is outside this bound, and the health check reports it.
- **Closing is one write.** Writing `closed` is the commit point, within the bound above, whether or
  not the installer goes on.
- **Opening is one write, after everything else.** The published container may already exist, but
  nothing listens until `open <digest>` is written. An interruption before that write leaves nothing
  listening. One after it opens exactly the configuration that was verified.
- **A configuration changed on disk** without a matching record stops the listener too, so no edit,
  partial write or restore can reopen it.
- **Reboots and restarts** read the same record, so they cannot open what the record keeps closed.
- **The installer checks the bound.** After writing `closed`, `revoke` waits up to 10 seconds for
  nothing to accept on `PROXY_LISTEN`. If anything still accepts, it reports the gate as not
  enforced, leaves the record closed, and stops.
- **Tests, the failure paths included:**
  - both windows: an interruption right after `closed` is written, and one before `open` is written;
  - a hung guard (stopped with `SIGSTOP`), while connections are open: the enforcer kills Caddy, and
    the last connection ends within the bound, as measured;
  - a guard blocked reading a mount (a stalled read, simulated): the lease goes stale, and Caddy is
    killed within the bound;
  - the guard killed: the same;
  - the enforcer killed: every process in the container ends at once, and the container returns with
    nothing listening until the guard renews a lease;
  - the health check timing out: the container shows unhealthy, and no step treats that as the
    listener being closed;
  - a replacement by rename, seen through the directory mount: the guard acts on it;
  - the measured time from `closed` to the last connection's end, with a working guard and with a
    hung one, against the 3-second bound.

**Revocation:** `proxy-client revoke --name <proxy> [--serial <serial>]` (maintainer: approved in
principle, 2026-12-04; reviews of #100).
1. **Close:** write `closed`, then wait (bounded) until nothing accepts on `PROXY_LISTEN`. The
   socket's routing service, and its clients, are not interrupted. Remote proxies are, briefly, and the
   README says so.
2. **Persist the revocation:** mark the pin revoked in the pin list, never deleting it, and sync it.
3. **Regenerate** the listener's configuration and pin set from the persisted list.
4. **Verify,** in a separate verification container: the same image and configuration, unpublished,
   on the installation's internal network, never gated and always removed afterwards.
   - **The effective pin list:** the persisted list's active pins, recomputed, exclude the revoked one.
   - **The configuration it runs:** read back from inside the container, it equals the regenerated
     one, holds exactly the active pins, and has the digest the record will name.
   - **A real refused connection, where a key is at hand:** the test harness always has one. An
     operator who still has the revoked certificate's key can pass it (`--check-key <file>`). The
     remote proxy's key is never needed.
5. **Open:** write `open <digest>`. Then check, from the host, that `PROXY_LISTEN` answers with the
   routing service's certificate and refuses a connection without a client certificate.

**Fail closed.** If the command is interrupted, or any check fails, the record still says `closed`,
and the revocation, once written, is never undone. `proxy-client revoke` again, or `proxy-client
reopen`, finishes the steps from the persisted state. Nothing else opens the listener.

`proxy-client list` shows each certificate's proxy, serial, fingerprint, dates and state.

**The pin list:** `<ETC_ROOT>/<instance>/routing/clients.pins`.
- One line for each certificate ever issued: proxy name, serial, fingerprint, dates, and state
  (active, revoked, or probe; see Readiness). It holds no key.
- Written atomically, root-only. The routing service gets a copy of the active pins and the client
  CA's certificate, never the list's revoked history and never a key.

**Backup and restore** (coordinated with S6, S8 and S12):
- The client CA, the certificates and the pin list are installation configuration, backed up with
  `<ETC_ROOT>/<instance>`.
- **A restore may bring back a pin list older than a revocation made since.** So after any restore,
  the gate record is **closed**: a restore writes `closed` over whatever the backup held, and the
  socket's routing service serves as before (maintainer: approved in principle, 2026-12-04).
- **It reopens only after an attended review.** `proxy-client confirm` shows every restored pin. The
  operator removes outdated or revoked certificates (`revoke`) before confirming.
- **Nothing else reopens it.** Only `proxy-client confirm`, after the review, writes `open <digest>`.
  An `open` record restored from a backup is overwritten as part of the restore, and could only ever
  name its own configuration's digest. An ordinary install run, a container restart
  and a host reboot all keep it closed. A restore never silently authorizes a revoked client.
- S8 and S12 carry this rule. A recovery that rotates credentials (S12) issues a new client CA, and
  every proxy is issued a new certificate.

**The firewall** (R5, documented, never changed by the installer):
- **Docker and the firewall.** A port Docker publishes is reached through Docker's own NAT rules,
  ahead of the host's usual input rules, so a ufw or firewalld rule on the host does not restrict it.
  Docker's `DOCKER-USER` chain does, in iptables for IPv4, and in ip6tables for IPv6 when Docker's
  IPv6 support is enabled. The README shows rules that let only `PROXY_CLIENTS` reach the port in
  that chain. With nftables, the equivalent goes in Docker's own tables.
- **Verifying it from another machine.**
  - From a machine not in `PROXY_CLIENTS`, a connection to the port should be refused or time out
    (`nc -vz <address> <port>`).
  - From an authorized machine, without a certificate, the handshake must fail
    (`openssl s_client -connect <address>:<port>`).
  - With the proxy's certificate, an application request through the proxy succeeds.
- **A firewall is defense in depth.** The design relies on the client certificate and its pin, never
  on the firewall.

**Readiness** checks the application with a test certificate the installer issues to itself. Its
authority is bounded so that it can never outlive the check:
- **Never on the live listener.** The probe runs only against the verification container, which pins
  the probe certificate and is removed when the check ends. Removing it ends every connection the
  probe made. The published listener's configuration never contains a probe pin.
- **By its own lifetime.** It is valid for 10 minutes, so TLS validation itself refuses it afterwards.
- **By the pin list.** Its pin is recorded as `probe`, with that end time, and the generator leaves
  every probe pin out of the published configuration.
- **Cleanup.** The check revokes the probe pin and deletes its key when it ends. A run interrupted
  before then leaves a pin that has already lapsed, and a verification container that the next
  `proxy-client` command or install run removes, with the leftover key.
- **The live listener's own check** is the one in step 5 above: its certificate, and its refusal
  without a client certificate.

External verification stays as §5 says.

**Tests** (the installer suite):
- the listener on exactly `PROXY_LISTEN`. A wildcard, a host name, or an address not this host's is
  refused before anything is made, and so is a public address with `PRIVATE=yes`;
- no certificate, one from another CA, an unpinned one, and a revoked one, each refused;
- a pinned certificate from an address outside `PROXY_CLIENTS` refused;
- after revocation, an established connection closed, a resumed session refused, and the revoked
  certificate refused;
- the gate's two windows:
  - interrupted right after `closed` is written, the listener stops within its bound, with nothing
    more done;
  - interrupted before `open` is written, nothing listens, though the published container exists;
- revocation interrupted after the pin list is written, and during verification, and a verification
  that fails: each leaves the record `closed`, through install runs and a restart of Docker, and
  `revoke` again finishes it;
- a configuration edited on disk, or a record naming another digest: the listener stops;
- verification without the remote proxy's key: the effective pins and the running configuration
  alone, and with `--check-key`, a real refused connection;
- the socket's routing service and its clients are uninterrupted by a revocation;
- the probe certificate never accepted by the live listener; a probe connection ending with its
  verification container; a check interrupted with that container left: removed, and the probe
  lapsed, by the next run;
- renewal's overlap, then the old certificate's revocation;
- forwarded headers taken only from an authenticated, listed proxy, never a spoofed leftmost entry;
- the publication check passing for exactly the one binding;
- a restored installation's listener closed until `proxy-client confirm`, through install runs, a
  container restart and a restart of Docker;
- restoring a backup older than a revocation: the listener stays closed, the review shows the
  revoked certificate as active, and confirming after revoking it again refuses it;
- the client CA's key never in the routing service's container or configuration;
- interrupted issuance and revocation finishing on the next run, and discard removing it all.

**To be validated before implementation** (maintainer: required), in the pinned Caddy:
- exact-leaf pinning beside a trust pool, or the fingerprint matcher instead;
- that a Caddy process stopped and started again by the guard keeps no session-ticket key of the one
  before;
- that the guard, as the container's entrypoint, ends every established connection when it stops
  Caddy;
- that killing the container's init process ends Caddy at once, in the pinned image and the host's
  Docker;
- that the enforcer's half-second loop holds on the target hosts under load;
- that `grace_period` bounds Caddy's own shutdown in the pinned version;
- the TCP listener's own `trusted_proxies`, now in a container of its own;
- closing a connection from an unlisted address before any route runs;
- reading the running configuration back from inside the container, with the administration endpoint
  off.

## Consequences

- An operator with a reverse proxy of their own gets the following. The installation's services never
  meet unrelated containers.
  - written routes;
  - one command that connects their proxy;
  - a readiness report that says what was verified and what could not be.
- The `ingress` step joins the install steps (16 in all). It re-checks publication on every run.
- The deployment README's "Behind an existing reverse proxy" changes from joining the operator's
  network to connecting the operator's proxy to the installation's (#357).
- An installation made before S3a is unchanged by S3a's installer until it chooses a proxy. Neither
  is one made by part 1 with an existing proxy: a second golden-output test holds that.
- `PROXY=other` adds one answer, `PROXY_GROUP`, and no install step: the routing service's
  certificate is issued in the `tls` step, its files written in the `compose` step, and its endpoint
  checked in the `ingress` step.

## Alternatives considered

- **Attaching `api` and `object-storage` to the operator's proxy network, as the README did.**
  Rejected: object storage's master, filer and admin endpoints answer any peer (#357).
- **Trusting the whole ingress subnet as proxies.** Rejected: one fixed address keeps "only the proxy"
  expressible, as `compose.proxy.yaml` does.
- **Checking only that no tunnel runs, for private mode.** Rejected by the maintainer: bindings and
  publication are verified.
- **Reading readiness from the proxy's process or health endpoint.** Rejected: only the application's
  own answers over verified HTTPS count.
- **A TCP port on 127.0.0.1 for a proxy on this host.** Rejected by the maintainer:
  - before Docker 28, hosts on the same network segment can reach a port published to 127.0.0.1;
  - every local process could connect and name the client.
- **A world-writable socket in a group-only directory.** Rejected by the maintainer: the socket
  itself is never writable by anyone outside the group.
