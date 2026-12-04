# 0104: The installer's networking: proxy paths, an installation's own ingress network, host names of its own, and explicit public exposure

- Status: **Proposed** (2026-12-03), in the pull request for ADR 0102 slice S3a, part 1.
  - It records the maintainer's decisions on S3 of 2026-12-03 (§1–§3, §6–§10). It also records the
    design S3a's first part implements, for review (§4, §5, §11).
- Date: 2026-12-03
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

S3a is built in two parts:
- **Part 1:** the foundation, `PROXY=none` and `PROXY=existing` (§11).
- **Part 2:** `PROXY=other` and C1. Each waits on a decision named in §11.

### 2. Answers (maintainer: the names)

| Answer | Values | Default |
| --- | --- | --- |
| `PROXY` | `none`, `existing`, `other`, `tunnel` (C1), `caddy` (S3b) | `none`: nothing published, as before S3a |
| `ORIGINS` | `same`, `split` (ADR 0045), with `DASHBOARD_HOSTNAME` for `split` | `same` |
| `PRIVATE` | `yes`, `no` | `yes`: never public unless chosen |
| `PUBLIC_HOSTNAMES` | exactly the installation's host names | none; required for a public path (§6) |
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

**Part 2 waits on two decisions:**
- **What `PROXY=other` is.** In particular, whether anything is published on the host for a
  terminator elsewhere. Today nothing is published.
- **C1's origin hop.** It is likely a routing proxy without ACME, made from the same Caddyfile
  examples, which overlaps S3b. A hop is needed because storage CORS, the forwarding-header rules and
  the split topology's per-host-name paths are the proxy's (#357's network boundary applies too).

## Consequences

- An operator with a reverse proxy of their own gets the following. The installation's services never
  meet unrelated containers.
  - written routes;
  - one command that connects their proxy;
  - a readiness report that says what was verified and what could not be.
- The `ingress` step joins the install steps (16 in all). It re-checks publication on every run.
- The deployment README's "Behind an existing reverse proxy" changes from joining the operator's
  network to connecting the operator's proxy to the installation's (#357).
- An installation made before S3a is unchanged by S3a's installer until it chooses a proxy.

## Alternatives considered

- **Attaching `api` and `object-storage` to the operator's proxy network, as the README did.**
  Rejected: object storage's master, filer and admin endpoints answer any peer (#357).
- **Trusting the whole ingress subnet as proxies.** Rejected: one fixed address keeps "only the proxy"
  expressible, as `compose.proxy.yaml` does.
- **Checking only that no tunnel runs, for private mode.** Rejected by the maintainer: bindings and
  publication are verified.
- **Reading readiness from the proxy's process or health endpoint.** Rejected: only the application's
  own answers over verified HTTPS count.
