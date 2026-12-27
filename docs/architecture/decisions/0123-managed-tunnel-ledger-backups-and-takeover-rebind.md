# 0123: The managed Cloudflare tunnel's ledger, its backups, and binding a restored tunnel to its new host

- Status: Accepted on the maintainer's approval of the pull request that accepts it (#333). Proposed
  2026-12-15 in S3c part 1's pull request (#253). It records the maintainer's decisions:
  - **2026-12-15:** C2-1, C2-2 and C2-3, each approved as recommended (option A) in the S3c plan.
  - **2026-12-25:** C2-2 changed. Release 0.2.11 may go out before the attended run against the real
    Cloudflare API. Its release notes say that the tunnel is untried on a real account, and the run is
    due before anyone relies on it (§7).

  S3c implements it: #253, #262, #265, #266, #268 and #286.
  - **Amended by [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md)** (2026-12-25;
    §4: a restore at another web address may use another Cloudflare account or zone, or no tunnel).
- Date: 2026-12-15
- **Amends [0109](0109-api-managed-cloudflare-tunnel.md):**
  - §5: what the journal holds. C2's record of what it made at Cloudflare moves to a second file, the
    ledger (C2-3);
  - §6's table: the row "Host binding mismatch", for an installation a takeover restored;
  - §7: what a backup holds, what a takeover puts back, and the rebind of a managed tunnel, which
    `tunnel-provision` performs (C2-1);
  - §8: the discard of an installation restored or cloned onto another host;
  - §10: the proof against the real Cloudflare API, attended, before a managed tunnel is relied on
    (C2-2).
- Leaves unchanged: ADR 0109's trust model, its credentials, its provisioning, publication and removal
  orders, and every bound, proof and requirement it sets for the exposure gate, the guard and its
  lease. ADR [0113](0113-existing-cloudflare-tunnel-c1.md)'s design for C1, whose journal is not
  backed up.

## Context

- **ADR 0109 §5 keeps everything in one journal.** C1 (ADR 0113) built that journal as the file the
  guard reads every 2 seconds, strictly, within 1 KiB: the maintainer's bounded-resources requirement
  on #95. C2 adds a list of attempts, ids and records that can grow.
- **ADR 0109 §7 only proposes backing up the journal** (for S6), and leaves the rebind of a restored
  installation to S12. Backups left `<etc>/tunnel/` out entirely, and a restore takes `PROXY=none`.
  That works for C1: the operator rotates the tunnel's token in Cloudflare's dashboard.
- **A managed tunnel is different.** The old host's DNS records still sit at the installation's host
  names, and §6 refuses to create a record wherever one exists. Without the ledger, a new host cannot
  tell those records are the installation's own, and the operator would have to find and delete them
  in the dashboard in the middle of a disaster.
- **§7's rule for a host that does not match its binding** stops every run (exit 1). A takeover's
  install run gives the live `PROXY` and records it as it leaves isolation (ADR 0102 §15), and
  `tunnel-provision` needs that record. A journal restored with its old binding would stop that run
  before it is written.
- **The fake API proves Ekklesia's own logic, not Cloudflare's behaviour.** §10 leaves four facts "to
  be confirmed" that only the real service settles.

## Decision

### 1. The ledger, beside the journal (C2-3)

- **The journal stays as ADR 0113 made it:** its eleven keys, within 1 KiB, `kind=managed` for C2.
  The guard reads it, and nothing else of C2.
- **What C2 made at Cloudflare is in the ledger,** `<etc>/tunnel/cloudflare/ledger`:
  - root-only, mode 600, in a root-only directory, under the same instance lock as the journal;
  - written atomically (a temporary file, synced, renamed, the directory synced);
  - validated on every read: its format and version, and that it is this installation's, account's
    and zone's. A ledger that is missing, damaged or another's stops every remote operation, and the
    run changes nothing at Cloudflare;
  - it holds the account and zone ids and, per generation, each attempt (its name, nonce, intent time,
    state and the id it produced), the primary tunnel and its spares, the ingress writes and each DNS
    record. It never holds a token.
- **The guard never reads it.** The API client's container is given that directory alone.
- **The account and zone are recorded with the network answers** as well (`cloudflare-account`,
  `cloudflare-zone`). They can be corrected only while no ledger exists.

### 2. A backup holds the journal and the ledger (C2-1)

- **A backup of an installation with a managed tunnel holds `tunnel/journal` and
  `tunnel/cloudflare/ledger`,** both or neither, once the journal is a valid managed one. Neither
  holds a credential.
- **Never in a backup,** checked again in the staged copy: the connector's token, the clearance, the
  fence, the gate's configuration and the client's staging (`tunnel/connector`, `tunnel/state`,
  `tunnel/gate`, `tunnel/cloudflare/staging`).
- **C1's journal is not backed up:** C1 has nothing at Cloudflare that the installation made.
- **The backup proves them usable before it completes.** With `TUNNEL=managed` and a journal, the run
  stops, its manifest unwritten, when the journal is damaged or not this installation's, when the
  ledger is missing (lost state, not an unprovisioned tunnel), or when the staged ledger is not one
  `tunnel-provision` can work from: exactly its format, this installation's in the account and zone of
  the network answers, recording the journal's generation or the one before it (a `tunnel-provision`
  stopped after it bound a new generation and before it recorded it). Read by the client's ledger-only
  `verify` phase, with no token and no remote call. A backup that left them out would be taken over as
  if nothing had been made at Cloudflare.

### 3. A takeover puts them back, bound to the host they came from

- **Only a takeover puts them back,** a compromise recovery included, at its `restore-configuration`
  step:
  - the fence first: only `tunnel-provision` reopens the path (§8);
  - the journal and the ledger, as the backup holds them;
  - a record of the account and zone the ledger was made in, from the backup's network answers:
    `<etc>/tunnel/cloudflare/restored`.
- **The takeover proves the ledger usable** with the same check, at its `restore-check` step, once
  the installation's image is there and before anything of the restore starts or it is recorded as
  verified. A ledger that fails it stops the restore.
- **A proof restore never puts them back.** It never leaves isolation, and its discard must not be
  held by resources it never made. An in-place restore keeps the live installation's own.
- **Never restored:** the clearance and the connector's token. A restore still never removes a fence
  the host has (§8).
- **The journal keeps the old host's binding,** so §7 holds on the new host unchanged: the guard gives
  the connector no token, no run starts a connector or makes a remote change, and `tunnel-remove` is
  refused.

### 4. The takeover's install run goes on with the tunnel closed (amends §6's table)

- **The install run that takes it over** gives `PROXY=tunnel` and `TUNNEL=managed`. Its
  `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_ZONE_ID` default to the restored ledger's, and any other
  value is refused before the run leaves isolation.
- **A host binding mismatch no longer stops that run,** nor any later run of the instance, while it
  carries the restore's record:
  - it starts no connector, makes no remote call, and publishes nothing;
  - every other step runs, and the takeover completes as any takeover does (ADR 0102 §15);
  - it names `tunnel-provision`, and exits 4.
- **Why:** stopping it would leave the instance isolated, or half taken over, without the network
  record `tunnel-provision` needs. A compromise recovery's owner step also comes after the tunnel step.
- **A clone, or any installation without that record,** is unchanged: exit 1, nothing changed.

### 5. `tunnel-provision` is §7's rebind for a managed tunnel (C2-1)

- **For a managed tunnel bound to another host,** `tunnel-provision`, given the administrative token
  and the tunnel's name typed, binds it to this host:
  1. it closes the path here, ending every connection (§8);
  2. it takes every earlier generation down at Cloudflare, in §8's removal order: the routes to the
     catch-all rule, the records deleted by id, then the tunnels, each only once Cloudflare lists no
     connector of it. An old host still connected is reported, and never disconnected. While anything
     known is left, no new generation is made;
  3. it makes a new generation, bound to this host, with its own primary tunnel and connector
     credential;
  4. it requires the publication conditions again (Doctor's required checks and the initial owner),
     writes the clearance, and removes the fence, last.
- **This meets §7's three conditions for a rebind:**
  - the old host is fenced at Cloudflare: its routes are closed and its tunnel deleted;
  - the connector's credential is new: it belongs to a new tunnel;
  - which deployment is live is confirmed: Cloudflare lists no connector of the old tunnel, so the old
    host is stopped, and the operator typed the tunnel's name.
- **Attempts whose outcome is unknown** stay in the ledger, and every later removal looks them up
  again.
- **The record of §3 is removed** once the new generation is bound here.
- **§7's "refuses `tunnel-provision`"** stays true for a C1 or managed run that is not this explicit,
  confirmed operation.

### 6. The discard of an installation restored or cloned onto another host (amends §8)

- **Whose journal is bound to another host:** discard changes nothing at Cloudflare, needs no
  `LEAVE_CLOUDFLARE_RESOURCES`, and writes no cleanup record. What the ledger lists belongs to the
  installation on the host it came from, which may still be using it. A cleanup record telling the
  operator to delete it would be wrong.
- **Bound to this host:** §8 unchanged. Discard is refused while the ledger lists anything not
  confirmed removed, unless `LEAVE_CLOUDFLARE_RESOURCES` names the tunnel, and then its cleanup record
  is written first.

### 7. Cloudflare's own behaviour, proven attended before anyone relies on it (C2-2)

- **An attended run against the real API, part of S11,** before the first real church installation goes
  into use, and before any installation the maintainer looks after relies on a managed tunnel:
  - on the maintainer's account, with a spare host name in a zone the maintainer chooses;
  - with a short-lived token of the documented scope, which the maintainer creates and then revokes;
  - covering provision, publish, the four readiness lines, `tunnel-remove` and the cleanup check;
  - settling §10's four facts to be confirmed: whether the ingress answer carries a version, whether
    DNS Edit alone can read the zone, whether the list filter by name is exact, and the connections
    endpoint's shape.
- **Nothing touches a real Cloudflare account,** and no real token is used, until the maintainer
  authorizes that run on the day (§10).
- **Release 0.2.11 does not wait for that run** (the maintainer, 2026-12-25). Until the run is recorded
  on #50, every release's notes and `deploy/README.md` say that a tunnel the installer makes has not
  been tried on a real Cloudflare account.
- **Until then, the client depends on none of those facts:** the ingress is compared by its rules when
  no version is given, names are compared again by the client, Zone Read stays in the documented
  scope, and a listing is used only when Cloudflare's documented paging facts show it complete.

## Consequences

- The guard's bounded read is unchanged by C2. A ledger that grows never slows it.
- A takeover of a managed tunnel needs no work in Cloudflare's dashboard: `tunnel-provision` on the new
  host takes the old generation down, once the old host is stopped, and makes a new one.
- A backup now holds two more files of the tunnel, neither a credential.
- A takeover completes with its tunnel closed, exit 4, until `tunnel-provision` runs. Its other
  services are reachable as its `PROXY` allows: through the tunnel, nothing until then.
- A restored copy that is discarded leaves the original installation's resources alone. If the
  original host is lost too, the resources stay at Cloudflare until a later restore takes them down,
  or the operator deletes them; the backups keep the ledger that lists them.

## Alternatives considered

- **One journal, which the guard parses whole within a larger bound** (C2-3 B). Rejected: it ties the
  guard's bounded read to a record that grows.
- **Keep the tunnel out of backups, and clean up in Cloudflare's dashboard after a disaster** (C2-1 B).
  Rejected: manual work in the middle of a disaster, and a new generation cannot publish until it is
  done.
- **Restore the journal rebound to the new host, adopting the old tunnel.** Rejected: the old host's
  connector could still hold the old credential, and §7 requires a new one.
- **Stop a takeover's install run at the binding mismatch.** Rejected: it would block the network
  record `tunnel-provision` needs (§4).
- **Ship C2 in 0.2.11 proven only against the fake** (C2-2 B). Rejected by the maintainer on
  2026-12-15. On 2026-12-25 the maintainer chose to release before the run, with §7's conditions: the
  release says so, and the run stays due.
- **Hold 0.2.11 until the run is done.** Not chosen on 2026-12-25: the first real church installation
  won't use that release, and module work, which waits for it, needs nothing of the tunnel.
