# 0114: A proxy on another machine: the source check at the handshake, IPv4 only, and an attended check of client addresses before it opens

- Status: **Accepted** (2026-12-08, by the maintainer, in the review of the pull request that
  implements it, S3a part 2c, #140). Proposed 2026-12-06 in that pull request. It records the
  maintainer's decisions R6, R7 and V1 of 2026-12-06, and his decisions of 2026-12-08 on the
  implementation (§4).
- Date: 2026-12-06
- **Amends [0104](0104-installer-networking-proxy-paths-and-exposure.md) §13:**
  - the table of checks on the listener;
  - `PROXY_LISTEN`'s address families, and `PROXY_CLIENTS`' entries;
  - revocation's step 5;
  - when the listener may open for the first time.
- Leaves unchanged: every other part of §13, including:
  - the dedicated client CA, the exact leaf pins and revocation;
  - the exposure gate, with its enforcer, guard and lease;
  - the 3-second bound, the verification container and the probe;
  - restore's attended `confirm`.

## Context

§13 required nine mechanisms of the pinned Caddy to be validated before implementation. They were
validated on 2026-12-06, on a Docker host of the supported kind. Seven held as designed. Two findings
changed the design.

**F1, the source check's place.**
- §13 put it at HTTP, before any route.
- In the pinned Caddy, directives in a site run in Caddy's own order, which puts `handle` before
  `abort`. An address check written beside a `handle` block let an unlisted address reach that block.
  It holds only as the first entry of one explicit `route`.
- Even then, on HTTP/2 it resets the request's stream, and does not close the connection.
- A TLS connection policy that matches the peer's address refuses an unlisted address during the
  handshake, before any certificate or HTTP is exchanged.

**F2, the client address.**
- Every connection made to a published port from the same host arrived from the bridge's gateway
  address, not from its own. That covers the host itself, and containers on the same and on another
  network.
- A connection from another machine normally keeps its address through Docker's publication rules.
  §13 relies on that, and nothing run on one host can show it.
- A Docker configuration that relays published connections would make every client appear the same.
  The source check would then admit everyone or no one.

**Also learned, and binding on the implementation:**
- **The pins.** The leaf verifier's folder loader reads only `*.pem` files, and ignores any other
  name. The generator writes `.pem`, and a test proves a pinned certificate is accepted, so an empty
  pin set is never mistaken for a working one.
- **Session resumption.** With client authentication configured, Caddy offered no session resumption
  at TLS 1.3 or 1.2. A test holds that, so an upgrade that changes it is caught.
- **When pins take effect.** Pins are read when Caddy starts, so revocation restarts it, as §13
  already does.
- **TLS policies.** Caddy adds a catch-all TLS policy without client authentication. The listener's
  configuration is generated so that no policy lacks client authentication.
- **HTTP/3.** Caddy opens an HTTP/3 listener by default. The listener serves HTTP/1.1 and HTTP/2
  only.
- **Reading the configuration back.** With the administration endpoint off, Caddy offers no
  read-back of its running configuration. The guard starts Caddy from a copy in the container's
  memory-only `/run`, and records that copy's digest. That copy is what verification reads back.

## Decision

### 1. The source is checked at the handshake, and again at HTTP (maintainer, R6)

| Layer | Check | On failure |
| --- | --- | --- |
| TLS, at the handshake | The peer's address must be in `PROXY_CLIENTS`: every TLS connection policy matches it. No policy exists without it | The handshake fails before any certificate is exchanged |
| TLS | A client certificate is required, and must chain to the installation's client CA alone | The handshake fails |
| TLS | The leaf must be an active pin (exact leaf) | The handshake fails |
| HTTP, the first entry of the one route | The peer's address must be in `PROXY_CLIENTS` (defense in depth) | The request is aborted |
| HTTP | `X-Forwarded-For` is trusted only from `PROXY_CLIENTS` peers on this listener, rightmost entry | — |

- **The source is the TCP peer's address alone.** A forwarded header is never evidence of where a
  connection comes from. It names the client only after every check above has passed.
- **Kept unchanged:**
  - the dedicated client CA's verification;
  - exact leaf pinning;
  - revocation, with the restart that ends established connections;
  - the independent exposure gate and its bound.
- **The local self-test** (§13's readiness probe) runs only in the separate verification container,
  whose own generated configuration admits the probe's internal address and pin. The real listener
  never gains an exception for it.
- **Revocation's step 5** checks that the listener answers on `PROXY_LISTEN` and refuses a
  connection from this host at the handshake. This host is never in `PROXY_CLIENTS` (§2). The
  certificate it serves is checked in the verification container.

### 2. IPv4 only, and no ambiguous allowlist entry (maintainer, R7)

- **`PROXY_LISTEN` is an IPv4 address and port** in this implementation.
  - The `[<IPv6>]:<port>` form is **deferred, not removed**. It is refused with a message saying so,
    until a reviewed amendment shows the client address survives IPv6 publication on the supported
    configuration.
  - §13's IPv6 text stays, marked deferred.
- **`PROXY_CLIENTS` holds exact IPv4 addresses, no ranges.** Each one is refused if it is:
  - loopback, unspecified, link-local, multicast or broadcast;
  - one of this host's own addresses;
  - inside any Docker network's subnet, or a Docker gateway's address;
  - `PROXY_LISTEN`'s own address.
- **The supported Docker configuration** is Docker's default publication through its own packet
  filter rules, as root.
  - A rootless daemon, and a daemon that remaps user ids, are refused before anything is made.
  - Any other configuration that relays connections is caught by §3's attended check, because the
    address the listener reports would not be the remote machine's own.
- **No override.** Nothing in production bypasses the source check, or treats an unverified source
  as verified.

### 3. The listener opens only after an attended check from another machine (maintainer, R7)

**The gate record gains a third state.** Alongside `closed` and `open <digest>`, it can hold
`verify <digest>`. In it, the real listener runs with exactly its operational checks (§1), but with
one route only, which answers with:
- the peer address it saw;
- the client certificate's fingerprint.

No application route runs.

**`ekklesia-install proxy-client verify-source`** (attended):
1. Writes `verify <digest>`, and issues a **verification certificate**:
   - from the client CA, valid for one hour;
   - pinned as `verify`, and present only in the `verify` configuration, never in an `open` one;
   - its key written root-only, to be carried to the test machines, then deleted. The command
     deletes it when it ends.
2. Prints the commands to run:
   - **from an authorized proxy machine,** with its own certificate, and with the verification
     certificate: each must succeed, and show the machine's own address;
   - **from a machine not in `PROXY_CLIENTS`,** with the verification certificate, a valid one: it
     must be refused at the handshake.
3. **Shows what the listener saw:** every accepted connection's peer address, and the certificate it
   presented (its serial and the proxy's name). It fails if any accepted connection came from an
   address not in `PROXY_CLIENTS`, or if no connection with the verification certificate, or with an
   authorized proxy's own certificate, was seen.
4. **The operator confirms, by typing,** that:
   - the authorized machine's reported address is its own;
   - the unauthorized machine was refused.
5. **Records the result, for the configuration the probes ran against.** That configuration is read
   once the verify listener runs and before any probe, and again after the confirmation. Either read
   must succeed, with `PROXY_LISTEN`'s interface found and the binding exactly `PROXY_LISTEN`.
   The two must agree on everything the comparison below uses: the answers, that interface, the
   binding, the daemon's state and Docker's version. Otherwise nothing is recorded, and the listener
   stays closed. The result goes in `<ETC_ROOT>/<instance>/routing/source-verified`:
   - the date;
   - the addresses seen;
   - the Docker engine's version;
   - the networking configuration the result depends on:
     - `PROXY_LISTEN` and `PROXY_CLIENTS`;
     - the host's addresses, and the interface holding `PROXY_LISTEN`;
     - the daemon's rootless and user-namespace state;
     - the subnets and gateways of every Docker network;
     - the published binding.

   It then writes `closed`, and revokes the verification pin.

**Opening requires that record.**
- `open <digest>`, by any path (first opening, revocation's reopening, restore's `confirm`), is
  written only when the record exists and names the current `PROXY_LISTEN` and `PROXY_CLIENTS`.
- **And it waits for the install run's `publish` step.** The listener opens for the first time only
  at that final step, after Doctor's required checks and the initial owner, as C1 does
  ([0113](0113-existing-cloudflare-tunnel-c1.md) §1). No `proxy-client` command opens it before an
  install run has reached that step once.
- Without it, every run reports **"remote client address: unverified; the listener stays closed"**,
  and names `verify-source`.

**A restore** keeps the record only together with the attended `confirm` of §13. The record holds no
secret.

**After verification: what keeps it, and what closes the listener** (the maintainer's decision V1,
2026-12-06). Every install run, `status` and Doctor compare the recorded configuration with the
current one:
- **An ordinary restart never invalidates the verification:** of the container, Docker or the host.
- **A Docker engine version change** keeps the listener operational.
  - The verification is marked as needing revalidation.
  - The change is reported by every run and by Doctor, and the attended `verify-source` is
    recommended again.
  - A new version never counts, silently, as a newly verified configuration. The record keeps the
    version it was verified under until `verify-source` passes again.
- **A networking or security configuration change** that invalidates the verified source-address
  assumptions, or any required security guarantee, closes the listener (`closed`). Revalidation is
  required before it reopens. Among those changes:
  - `PROXY_LISTEN` no longer an address of this host, or on another interface;
  - the daemon now rootless, or remapping user ids;
  - a `PROXY_CLIENTS` address that has become this host's own, or falls inside a Docker network or
    gateway;
  - a published binding other than the verified one.
- **A detected enforcement failure closes it immediately.** That covers:
  - the publication check finding another binding;
  - a running configuration read back without the handshake source check, client authentication or
    the exact pins;
  - Caddy running without a current lease;
  - a gate record that cannot be read or validated.
- **Doctor's report.** Doctor runs inside the installation and cannot see Docker. The installer
  writes the comparison's result to a record Doctor reads, so Doctor reports the revalidation state
  and the last check's time.
- **The initial attended verification stays mandatory,** including the refusal of an unlisted source
  that holds an otherwise valid client certificate.

**Acceptance of the feature for operational use** needs this attended check to have passed on the
maintainer's real machines (S11, or earlier with his authorization).

### 4. The implementation's choices (maintainer, 2026-12-08)

The maintainer accepted all six choices the implementing pull request (#140) put to him:

1. **The listener opens for the first time only at the install run's `publish` step,** after
   Doctor's required checks and the initial owner, as C1 does (§3, "Opening requires that record").
2. **The test stand-in proxies hold documentation addresses** (192.0.2.0/24) as ordinary
   `PROXY_CLIENTS` answers, inside the test's own containers. No production path admits a refused
   address (Consequences).
3. **`verify-source` shows each accepted connection's certificate as its serial and proxy name**
   (§3, step 3). The verify route still answers with the certificate's fingerprint.
4. **`<project>_remote` is not an `internal` network,** because Docker publishes a port only from a
   non-internal network. Restricting the outbound access this leaves `routing-remote`, without
   breaking the published listener, is a tracked follow-up (#168).
5. **`PROXY_LISTEN` and `PROXY_CLIENTS` stay fixed after install,** like the installation's other
   networking answers. A supported path to reconfigure networking answers is to come later (#169).
6. **The verification container is not yet found by the CI sweeper** (`scripts/ci-sweep.sh`). The
   installer and the installer suite remove it themselves. Covering it in the sweeper is a tracked
   follow-up (#170).

The attended check from a second machine (§3) stays mandatory before operational use.

## Consequences

- **An unlisted address learns nothing,** not even the server's certificate.
- **One more attended step** before a remote proxy carries traffic, and a stated limit: only a second
  machine can prove the property the source check rests on.
- **The tests in CI and the suite** prove the checks against the routing-remote container directly,
  from clients with their own addresses on the listener's network.
  - The stand-in proxies are containers of the test's own, holding documentation addresses
    (192.0.2.0/24, RFC 5737). Those addresses are ordinary `PROXY_CLIENTS` answers that pass every
    production check of §2.
  - The routes they need are added by the test, inside the test's containers and routing-remote's
    network namespace.
  - **No production answer, variable or code path admits an address §2 refuses,** or relaxes any
    check for a test.
  - Through the published port they prove: exactly one binding, nothing else published, and this
    host refused at the handshake.
  - They do not prove that a remote client's address survives publication; §3 does.
- **IPv6 remote proxies wait** for their own amendment.

## Alternatives considered

- **HTTP only, as §13 first said:** superseded by R6. The handshake check comes first, and the HTTP
  check stays as defense in depth.
- **Allowing this host, or a Docker gateway, in `PROXY_CLIENTS`** so the host can test the live
  listener: rejected (R7). Every locally relayed connection would carry that address.
- **Trusting a forwarded header for the source check:** rejected (R7).
- **Opening before the attended check, with a warning:** rejected (R7). Exposure stays closed until
  it succeeds.
