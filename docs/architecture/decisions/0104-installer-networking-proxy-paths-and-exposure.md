# 0104: The installer's networking: proxy paths, an installation's own ingress network, host names of its own, and explicit public exposure

- Status: **Proposed** (2026-12-03), in the pull request for ADR 0102 slice S3a, part 1, and amended
  in the pull request for part 2a.
  - It records the maintainer's decisions on S3 of 2026-12-03 (§1–§3, §6–§10), and of 2026-12-04 on
    `PROXY=other`, the routing service and the tunnel's origin (§12).
  - It also records the design S3a implements, for review (§4, §5, §11, §12).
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
    access enforced. That is an exception to §9's rule that nothing is published, so it is designed
    and reviewed separately before anything is built.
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
