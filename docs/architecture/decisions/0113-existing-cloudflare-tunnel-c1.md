# 0113: An existing Cloudflare Tunnel (C1) behind the exposure gate: when it opens, its token, and closing it without an administrative credential

- Status: **Accepted** (2026-12-07, when the maintainer approved the pull request that implements it,
  S3a part 2b, #132). Proposed 2026-12-06 in that pull request. It records the maintainer's decisions
  C1-1 to C1-3 of 2026-12-06, approved with the clarifications below.
  - **Amended by [0136](0136-one-installation-in-charge-move-cancel-and-return.md) (2026-12-25):** a
    cancelled move lifts the fence that it made itself.
  - **Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md)
    (2026-12-29; §4), once it is built:** a path that its checks closed opens again when they pass.
- Date: 2026-12-06
- **Amends [0104](0104-installer-networking-proxy-paths-and-exposure.md):**
  - §2: the answer `TUNNEL_TOKEN_FILE`;
  - §6: when C1 is public;
  - §12: C1's networks. Its sentence "C1 (part 2b) puts cloudflared on a network it shares with the
    routing service alone" is superseded by §5 below, which puts ADR 0109 §8's exposure gate between
    them.
- **Amends [0109](0109-api-managed-cloudflare-tunnel.md):**
  - §6: the steps `tunnel` and `publish` serve C1 too;
  - §7: the guard and host binding, for C1;
  - §8: closing, removal and reprovisioning, for C1, which never has an administrative token.
- Leaves unchanged: ADR 0109's design for C2, and every bound, proof and requirement it sets for the
  gate and the guard.

## Context

ADR 0109 designed the exposure gate, the guard and its lease for C1 and C2 together, and left C1's
parts to S3a part 2 (0109 §7, §12). Its removal and reprovisioning commands assume the administrative
token, which C2 has and C1 never does. C1 connects a tunnel the operator made in Cloudflare's
dashboard, whose routes are already live there. So nothing at Cloudflare can hold C1's application
closed: only the installation's own gate can.

## Decision

### 1. C1 opens only at `publish` (maintainer, C1-1)

- **Public exposure happens only through the final, explicit `publish` step,** after Doctor's
  required checks pass and the initial owner has been created and verified. This is E4's rule
  (0109 §6), applied to C1.
- **Before that,** the exposure gate stays closed:
  - no clearance is written;
  - the guard hands the connector no token;
  - the connector does not connect.
- **With the owner pending,** the run exits 3, as today, and the gate stays closed.

### 2. The connector's token (maintainer, C1-2)

- **The answer:** `TUNNEL_TOKEN_FILE`.
- **The source is validated** as 0109 §3 validates a token file. The file is opened once and checked
  through the opened descriptor: a regular file, owned by root, mode 600 or stricter, one link, the
  same device and inode as its path, and the path not a link.
- **Copied securely** to `<etc>/tunnel/connector/token`: written to a temporary name, synced, renamed,
  the directory synced. Root's, mode 400, in a root-only directory that only the guard mounts.
- **The guard** gives the connector a copy, in a memory-only volume, readable by the connector's user
  alone (0109 §7).
- **Never exposed.** The value never appears in an argument, the environment, a log, an answers
  file, a record or a diagnostic.
- **The operator's original is never deleted.** The run and the README tell the operator they may
  delete it.
- **When it is accepted:**
  - the first install;
  - `tunnel-provision` (§4).

  An ordinary run given a token file whose content differs from the stored token is refused before
  anything changes, naming `tunnel-provision`. The same token is accepted, and changes nothing.
- **C1 never requires a Cloudflare administrative credential,** for any operation.

### 3. Removal is strictly local (maintainer, C1-3)

**`ekklesia-install tunnel-remove`,** for C1:
1. **Needs** the instance's name, typed as a confirmation. No credential.
2. **Closes locally,** exactly as 0109 §8 step 1 does:
   - writes the fence;
   - removes the clearance;
   - enters `closing` in the journal;
   - empties the token volume and stops the connector;
   - reads the path back.

   The gate ends every established connection within its bound.
3. **Deletes the stored token.**
4. **Keeps the fence.** A removed installation stays closed until `tunnel-provision`.
5. **Never contacts Cloudflare,** and never deletes or changes the remote tunnel or its routes. The
   run says they remain in the operator's account, to delete or rotate there.

**Discard** does the same closing first, then removes the services, networks, volumes and
`<etc>/tunnel/`. It too never touches Cloudflare.

### 4. Replacing the token, and reopening (maintainer, C1-3)

**`ekklesia-install tunnel-provision`,** for C1, is the only way to replace the token or reopen a
removed installation. It needs:
- `TUNNEL_TOKEN_FILE`;
- `PUBLIC_HOSTNAMES`, naming exactly the installation's host names (0104 §6);
- a typed confirmation.

**In order:**
1. **Close exposure first,** as §3 step 2, unless it is already closed. Every established connection
   is ended.
2. **Start a new generation** in the journal.
3. **Store the new token** (§2), and write the gate's configuration for the new generation.
4. **Verify the new configuration:**
   - the gate's configuration and the journal agree;
   - the stored token is the one given;
   - the routing service's tunnel listener is ready.
5. **Require the normal publication conditions again:** Doctor's required checks pass, and the owner
   exists and is verified. Then, as `publish` does:
   - write the new clearance;
   - remove the fence, last.

If any step fails, or the command is interrupted, the path stays closed. Running the command again
finishes it.

### 5. Networks, mounts and services

- **Networks.**
  - The connector is on `<project>_tunnel`, with the gate alone, and on an egress network of its own.
  - The gate is on `<project>_tunnel` and `<project>_tunnel-origin`.
  - The routing service is on `<project>_tunnel-origin` and on the ingress network (0104 §4).
  - The connector never shares a network with the routing service.
- **The routing service's tunnel listener** binds its address on `<project>_tunnel-origin` alone. It
  serves the installation's sites with the routing certificate, over HTTP/1.1 and HTTP/2 (no HTTP/3
  listener). It trusts `CF-Connecting-IP` only from the gate's fixed address.
- **`<etc>/tunnel/`** (root-only) holds:
  - `journal`: 0109 §5's schema, kind `existing`, with the host binding of 0109 §7;
  - `state/`: `clear` and `fence` alone;
  - `connector/`: the token;
  - `gate/`: the gate's configuration.
- **Mounts.** Every file a running service must see replaced is mounted through its **directory**,
  read-only, never as a file. A file mount keeps the inode it was made with after an atomic rename.
- **The gate's watchdog** (the maintainer's requirement in the review of #95). The gate container's
  init process (PID 1) is an enforcer:
  - it reads a heartbeat the gate renews from its event loop, against `/proc/uptime`, every half
    second;
  - if the heartbeat is more than 2 seconds stale, it kills the gate and exits, so the kernel ends
    every connection in the container;
  - it never reads a mount.

  A Docker health check reports only. It is never counted as enforcement.
- **Bounded resources** in the gate and the guard:
  - a cap on concurrent and pending connections;
  - stream back-pressure;
  - an evaluation bound of 500 ms, beyond which the state counts as closed;
  - memory, CPU and process limits.
- **The guard renews its lease only from an evaluation that began after its previous renewal and
  finished within its bound.** A stale or delayed evaluation never renews it (the maintainer's rule
  for §13 of 0104, applied here too).

### 6. What a run reports for C1 (0109 §11)

Four lines, none inferred from another:
1. **Local readiness:** through the gate and the routing service, with the lease current.
2. **Connector readiness:** from the connector's own `/ready` (its ready connections and connector
   id). Cloudflare's connections endpoint is not read, because C1 has no administrative token. The
   line says so.
3. **Public DNS and TLS:** resolved through a public resolver queried directly, then an HTTPS request
   with public trust. A failure is "not verified".
4. **Independent external accessibility:** unverified.

**The route's origin settings live in the operator's Cloudflare dashboard,** and C1 cannot read them
back: the service URL, the origin server name, the CA pool, and *No TLS Verify* off. The run prints
the values to set, and never claims that origin verification is on.

| State | What a run does | Exit |
| --- | --- | --- |
| Not yet published (owner pending) | Gate closed | 3 |
| Not yet published (owner verified) | `publish` opens it | 0 |
| Published | The four lines | 0 |
| `closing`, or a fence without it | Completes §3's closing; starts no connector; names `tunnel-provision` | 0 |
| Removed | Starts no connector; the fence stays; reports it removed | 0 |
| Host binding mismatch (0109 §7) | Starts no connector; changes nothing | 1 |

### 7. The manual reference overlay

`deploy/compose.tunnel.yaml` reads the token with `--token-file`, from a root-owned file that only the
connector's user can read, mounted through its directory. Nothing goes in the environment.
`cloudflared` lets `TUNNEL_TOKEN` override `--token-file`, so the connector's environment never sets
it. The README gives the migration from `tunnel.env`.

## Consequences

- **C1 gets ADR 0109's enforcement:** the gate, the guard, the lease and the host binding, with the
  same bounds and proofs. S3c reuses all of it, and adds only what the administrative token allows.
- **A C1 installation is never public before its owner exists,** even though its routes are live at
  Cloudflare.
- **Replacing a token is attended, and closes the path first.** A token is never swapped silently by
  an ordinary run.
- **The operator keeps their original token file.** Deleting it is theirs.
- **Restore and clone** follow 0109 §7. The connector's token is not backed up (S6). A restored host
  has no token and no exposure until S12's rebind, or `tunnel-provision` with a token the operator
  rotated in the dashboard.

## Alternatives considered

- **Opening at the `tunnel` step,** before the owner exists. Rejected by the maintainer (C1-1).
- **Replacing the token on any run.** Rejected by the maintainer (C1-3): a different token can be a
  different tunnel, with different routes.
- **Deleting the operator's original token file.** Rejected by the maintainer (C1-2).
- **Removal that disconnects connectors or deletes the tunnel.** Rejected: C1 never holds an
  administrative credential, and the tunnel is the operator's.
