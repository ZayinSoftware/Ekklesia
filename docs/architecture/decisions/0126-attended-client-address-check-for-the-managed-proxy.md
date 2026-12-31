# 0126: Attended client-address check for the managed proxy

- Status: **Accepted** (2026-12-20, 09:41 UTC, when the maintainer accepted this ADR). Proposed
  2026-12-20 in the pull request that builds it (#293). It records the maintainer's decisions:
  - **2026-12-15, 14:27 UTC:** the attended client-address check for the managed proxy's listener
    is its own slice, before S11, with its design brought to the maintainer first.
  - **2026-12-20, 00:11 UTC:** of the design's three options, a one-time check address beside the
    live sites (option B, recommended), not a verify-only configuration that takes the sites down
    (A), and not a check before `publish` alone (C).
  - **Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md)
    (2026-12-29; §4, §6), once it is built:** for a public address the server checks by itself how visitors are seen. This
    check stays for the church's own network.
- Date: 2026-12-20
- **Amends [0112](0112-certificate-management-managed-proxy-and-dns-01.md) §2** (client addresses):
  how the attended second-machine check runs against this listener, where its result is kept, what
  makes it stale, and what a passed check changes. Everything else in §2 stands.
- **Builds on:** [0114](0114-remote-proxy-source-check-and-verification.md) §3 (the remote proxy's
  attended check, which this follows where the listener allows) and its decision V1 (what keeps a
  verification, and what does not).
- **Related:** [0125](0125-address-only-trial-installations.md) §6 (a trial stays a warning in
  Doctor whatever its check says).

## Context

With `PROXY=caddy` every visitor reaches the routing service through Docker's port publication on
`LISTEN_ADDRESS`, and the routing service trusts no forwarding header, so the client address the API
records is the TCP peer's. ADR 0114 found that a local connection through a published port arrives
from a Docker gateway's address. A visitor from another machine is expected to keep their own address,
but only a request from another machine can show it. Until that is shown, 0112 §2 keeps the listener
open and has every run and Doctor say "client addresses unverified: audit attribution reduced",
pointing at "the attended second-machine check (ADR 0114 §3's procedure, run against this listener)".

That procedure does not fit this listener as it stands:
- ADR 0114's check swaps in a verify-only configuration. Its listener is closed until the check has
  passed, so nothing is lost. The managed proxy's listener is open and serves the church's sites:
  the same swap would take them down while the operator walks to the second machine, and again
  after every Docker upgrade.
- ADR 0114's check identifies the second machine by a client certificate. Visitors to the managed
  proxy present none, and the check must see what a browser's request sees.
- Before `publish` nothing may answer on 443 (0112 §2), so a check run then would need an exception,
  and could not be run again later without one.

## Decision

### 1. The command

`ekklesia-install verify-client-addresses [--answers FILE] [--instance NAME]`, run by root at the
server's terminal, with a second machine on the server's network at hand.
- **Only once published.** It refuses, changing nothing, before `publish`, while the routing service
  is not running healthy with the installer's current configuration, and on an installation that does
  not use the managed proxy. It holds the instance's lock, as every command does, and refuses a fenced
  instance, an upgrade under way and a rotation under way.
- **Attended.** The operator presses Enter once the second machine's request has answered, then types
  that machine's own IPv4 address, never a bare `yes`.

### 2. A one-time check address, beside the live sites

- **The route.** A token of 128 random bits is made for each run. The routing service is started
  again with one more route, first in the main site's block (`HOSTNAME`'s; an address-only trial's
  address): `https://<host>/.well-known/ekklesia-client-address/<token>`. It answers
  `peer <the address the listener saw>`, and nothing else.
- **Everything else is the published configuration as written.** The route's configuration is that
  Caddyfile with the route inserted, in a file of its own beside it
  (`<ETC_ROOT>/<instance>/managed-proxy/client-check`), which the routing service's command chooses
  while it exists. No other route, certificate, header rule, rate limit or listener setting differs.
- **Only the check is logged.** That path alone is written to the routing service's output, with no
  request headers, no TLS details and no response headers. Nothing else of any visitor is logged.
- **For an hour at most, enforced by the routing service itself.** The route's matcher carries the
  moment its hour ends (Caddy's `expression` matcher on `{time.now.unix}`), so from then on the path
  answers 404, as any unknown path does, whether or not the command still runs and whether or not
  anything has removed the route. The operator's answers are waited for no longer either; then the
  check fails (§5).
- **Two restarts.** The routing service restarts once to add the route and once to remove it, each
  waited for until healthy. The sites are otherwise up throughout, and a connection open at a
  restart (a display's, say) reconnects.

### 3. What is judged, and how

1. **This host first.** The command requests the check address itself, from this host, through
   `LISTEN_ADDRESS` and the listener's certificate as a browser verifies it. The answer must come,
   and the address seen must be this host's own (loopback included) or Docker's (a network's gateway,
   or inside one). This shows the route works and that a local request is never taken for a
   visitor's.
2. **The second machine.** The command prints the request to make there:
   `curl --resolve <host>:443:<LISTEN_ADDRESS> https://<host>/.well-known/ekklesia-client-address/<token>`,
   with `--cacert` and the exported site CA under `CERTIFICATES=private-ca`. `--resolve` sends it to
   `LISTEN_ADDRESS` directly, so a router's loopback translation (hairpin NAT) cannot stand in for
   Docker's publication.
3. **What the listener saw** is read from the routing service's output, from just after step 1's
   request: each distinct IPv4 address that asked for exactly the check's path and was answered.
4. **It fails on its own** when nothing was seen, and when any address seen is this host's or
   Docker's: then the request was made on this server, or Docker's publication replaces visitors'
   addresses on this host. In that case any earlier result is removed too: it no longer stands.
5. **The operator confirms** by typing the second machine's own address, as that machine reports it.
   It must be one of the addresses seen.
6. **The configuration is read twice:** before the route is added and after the confirmation, and
   the fields the result depends on (§4) must agree, or nothing is recorded.

### 4. The record, and what makes it stale

- **Where.** `<ETC_ROOT>/<instance>/managed-proxy/client-addresses`, root's, mode 600, written
  atomically. It holds no secret.
- **What.** When the check passed; the addresses seen and the one typed; and the configuration read
  before the route: Docker's engine version; whether the daemon is rootless or remaps user ids;
  `LISTEN_ADDRESS` and the interface holding it; the routing service's published bindings; and, for
  the record only and never compared, this host's addresses and every Docker network's subnet and
  gateway.
- **No backup holds it.** It sits beside the `published` marker, in a directory backups do not
  take (0112 §7). A restore, in place or a takeover on a new host, starts unverified, and the check
  is run again once published.
- **Every install run, `status`, the hourly task and Doctor compare it with now,** as 0114's V1 does
  for the remote proxy:
  - **verified:** Docker's version, the daemon's mode, `LISTEN_ADDRESS`, its interface and the
    published bindings are all as recorded. An ordinary restart of the container, of Docker or of
    the host changes none of them.
  - **revalidate:** only Docker's version changed. The check is asked for again, and a new version
    never counts as verified on its own. The record keeps the version it passed under until the
    check passes again.
  - **unverified:** no record, or one of the other fields changed (`LISTEN_ADDRESS`, its interface,
    the daemon becoming rootless or remapping user ids, the published bindings), or the
    configuration could not be read. What changed is said.
- **No state closes the listener,** unlike the remote proxy's (0114 V1): 0112 §2 keeps this listener
  open whether or not client addresses are verified.

### 5. Failure and interruption

- **A failed check** (any step of §3, the hour running out, or the routing service not coming back
  healthy with the route) removes the route, records nothing, and keeps an earlier result, except as
  §3 step 4 says.
- **An interrupted check** leaves a marker, `<ETC_ROOT>/<instance>/managed-proxy/client-check-under-way`,
  written before the route. Its route already answers nothing past its hour (§2). The next
  `verify-client-addresses`, install run (before any step) or hourly task removes the route and
  restarts the routing service without it, and only then the marker. While the routing service is
  stopped, the route is removed without starting it, so it starts without it.
- **The marker goes only on confirmation:** Docker says the routing service is stopped (or it has no
  container), or it came back healthy without the route. When Docker cannot say its state, or it does
  not come back, the marker stays, the run says so, and the next one tries again.

### 6. What a passed check changes, and what it never changes

It changes the reports alone:
- the line every install run and `status` print: "client addresses verified on <date>, from
  <address>";
- the installation report's `managedProxy` section (§7), and so Doctor's `network.managed-proxy`
  check, which passes once published with client addresses verified.

It never changes:
- **forwarding headers:** none is trusted from any peer, before or after; the API receives the TCP
  peer's address, as it does now;
- **rate limiting:** it stays exactly as it is, in every state, and is never loosened;
- **the listener:** open in every state, never opened before `publish`;
- **the API's settings:** it keeps trusting the routing service, and only it, to name the client.

### 7. The installation report and Doctor

- **`managedProxy.clientAddresses`** takes `unverified`, `revalidate` or `verified`.
- **`clientAddressesCheckedAt`** (RFC 3339): when the recorded check passed. Present with `verified`
  and `revalidate`, and with `unverified` when a record exists but no longer holds.
- **`clientAddressesReason`:** why a recorded check does not count now. `docker-version` with
  `revalidate`, and with `unverified` one of `listen-address`, `daemon`, `listen-interface`,
  `binding` or `unreadable`. Never present with `verified`.
- **A report written before this ADR** (`unverified` alone) still reads. Any other combination makes
  the section unusable, as an unknown value does. The report never names an address.
- **Doctor:** a pass only when published, verified and not a trial; a warning otherwise, naming the
  command, and, for a check that no longer holds, what changed. A trial keeps its trial wording and
  stays a warning (0125 §6).

### 8. Tests and acceptance

- **Unit tests:** the route (exact insertion, split origins, a trial's address, refusal unless the
  main site is found once), the check script, each state of the comparison, the report contract and
  Doctor's wording, and every way the command fails or is interrupted.
- **The installer suite,** against a published installation whose certificates come from Pebble: its
  "second machine" is a container holding a TEST-ONLY documentation address that reaches the routing
  service directly, as 0114's suite does, never through the publication. It runs the check passing,
  seeing only this host, with a mistyped address, and cut off, its route then shown to stop
  answering at its end with nothing removing it; then a restart and the changes of §4.
- **Acceptance:** CI cannot show Docker's publication keeping a remote visitor's address. The
  maintainer's run from a real second machine against the real installation, at S11, is the evidence
  0112 §2 asks for, as 0114's check was for the remote proxy.

## Consequences

- An installation with the managed proxy can reach a passing `network.managed-proxy` check, once its
  check passes from another machine.
- The check can be repeated after every Docker upgrade without taking the sites down.
- For up to an hour, the live listener answers one extra path, behind a token nobody else knows, that
  tells whoever asks only their own address as the server saw it. Its end does not depend on the
  installer: the routing service stops answering it on its own.
- A router in front of the server is not checked. Port forwarding usually keeps a visitor's address,
  but a router's loopback path (people inside the building using the public name) may show them all as
  the router. The guide says so; the installer cannot see the router.
- IPv6 stays deferred, as 0112 and 0114 defer it.

## Alternatives considered

- **A verify-only configuration, as 0114 does (option A):** not chosen (the maintainer, 2026-12-20).
  The sites would be down for minutes at every check, so it would be run less often than Docker
  upgrades call for, and it would probe a configuration visitors never use.
- **Before `publish` only (option C):** not chosen. It would need 443 answering before `publish`,
  which 0112 §2 forbids, and could never be repeated after a Docker upgrade without a new design.
- **Confirming with `yes`:** not chosen. Typing the second machine's address keeps the answer
  deliberate and ties it to what the listener saw.
- **Trusting `X-Forwarded-For` from a router or another proxy:** ruled out by 0112 §2.
- **Backing up the record:** not chosen. A restored installation is another Docker, often another
  host, whose publication has not been shown.

## Sources

- The design brought to the maintainer before building: "Managed proxy: checking client addresses
  from another machine" (2026-12-19), and his choice of option B.
- ADR 0114's findings on Docker's publication, and its decision V1.
