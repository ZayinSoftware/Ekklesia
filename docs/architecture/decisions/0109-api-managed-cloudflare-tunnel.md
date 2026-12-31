# 0109: A dedicated Cloudflare Tunnel, provisioned through Cloudflare's API (C2)

- Status: **Accepted** (2026-12-04). S3c's detailed design (ADR 0104 §1).
  - **Accepted by the maintainer on 2026-12-04,** after an independent review found the previous
    findings resolved: the primary tunnel, kept once selected (§4, §7), and closing as a local
    exposure state enforced on the routing path (§8). The positive-clearance mechanism was approved.
  - **Acceptance requires these proofs** in the implementation's tests (§10): the fence ends
    WebSocket and streaming connections already established, refuses access whenever its state
    cannot be reliably determined, and holds across service restarts; and a failed guard, even with
    the installer interrupted too, closes the path and ends established connections within a defined
    interval, with no installer run. §8 says how the design meets each: the exposure gate on the
    routing path, the guard's health lease, and a state that is validated, not merely found to exist.
  - **Earlier the same day:** approved in principle with decisions E1–E5 and the corrections this
    ADR incorporates, then revised for the primary tunnel and the enforced fence.
  - **The routing hop and its TLS are decided** (the maintainer, 2026-12-04: D2 and D2.1, §12).
    Implementation waits for S3a's routing foundation. This ADR is design only: no code, and no
    Cloudflare change.
  - **Amended by [0123](0123-managed-tunnel-ledger-backups-and-takeover-rebind.md):** §5, §6's table,
    §7, §8, and §10's proof against the real Cloudflare API.
  - **Amended by [0136](0136-one-installation-in-charge-move-cancel-and-return.md) (2026-12-25):** a
    cancelled move lifts the fence that it made itself (§8).
  - **Amended by [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) (2026-12-28):**
    until ADR 0161 is built, no supported installation opens a new public path to the Dashboard. One
    that is public already keeps its own until then (0160 §3).
  - **Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md)
    (2026-12-29; §8), once it is built:** a path that its checks closed opens again when they pass, the clearance
    has an end and says what runs, and the gate also stands in front of the managed proxy and chooses among three
    entrances behind it.
- Date: 2026-12-04
- Builds on [0104](0104-installer-networking-proxy-paths-and-exposure.md):
  - §3, C2 as its own capability;
  - §6, the public-exposure authorization;
  - §7, the tunnel's origin;
  - §8, the credentials;
  - §9, the networking boundaries;
  - §10, the maintainer's C2 recovery and ownership rules, which this ADR makes concrete.
- Builds on [0102](0102-stage-2-5a-installation-and-operational-setup.md):
  - §5, install, re-run and discard;
  - §7, the Cloudflare Tunnel path.
- **Amends 0102's S3 slice.** C2 is in Stage 2.5a's release scope, as an optional installation
  capability (maintainer, 2026-12-04).

## Context

C1 connects a tunnel the operator made by hand in Cloudflare's dashboard. The installer only receives
the connector's token. C2 makes the tunnel itself, from one short-lived administrative token:
- the tunnel;
- its ingress rules;
- the connector's credential;
- the DNS records that point the installation's host names at it.

**What Cloudflare documents** (sources at the end):

| Operation | Endpoint | Permission |
| --- | --- | --- |
| Create a remotely managed tunnel | `POST /accounts/{account}/cfd_tunnel`, with `name` and `config_src: "cloudflare"` | Account: Cloudflare Tunnel, Edit |
| List tunnels | `GET /accounts/{account}/cfd_tunnel`, filtered by `name`, `uuid` and `is_deleted` | the same |
| Read or replace the ingress | `GET` and `PUT /accounts/{account}/cfd_tunnel/{id}/configurations`. `config.ingress[]` has `hostname`, `service` and `originRequest` (`originServerName`, `caPool`, `noTLSVerify`), with a catch-all rule last | the same |
| Get the connector's token | `GET /accounts/{account}/cfd_tunnel/{id}/token` | the same |
| List the tunnel's connectors | `GET /accounts/{account}/cfd_tunnel/{id}/connections`: each connector's id, version, origin IP and connections. The `connections` field was removed from the tunnel list and get responses on 2026-10-05 (the maintainer; the reference marks it deprecated), so this endpoint is the only source | the same |
| Disconnect connectors | `DELETE …/connections`, all, or one by `client_id` | the same. **Never called by Ekklesia** (§8) |
| Delete a tunnel | `DELETE /accounts/{account}/cfd_tunnel/{id}`. It deletes "permanently", and only a tunnel with no active connections | the same |
| Read the zone | `GET /zones/{zone}`. It returns the zone's name and `account.id` | DNS or Zone, Read |
| DNS records | `/zones/{zone}/dns_records`: create, list by name and type, read, delete. A proxied CNAME to `<tunnel id>.cfargotunnel.com` routes a host name to the tunnel | Zone: DNS, Edit |

**DNS facts this design relies on:**
- A CNAME is refused at a name that already has an A, AAAA or CNAME record. An A or AAAA record is
  refused at a name that has a CNAME.
- An exact record takes precedence over a wildcard. A wildcard (`*`, first label only) answers only
  for names with no record of their own.
- Every plan has record comments: one per record, 100 characters on Free and 500 on paid plans, and
  no line breaks. Tags need a paid plan.

**To be confirmed when implementing,** each marked where it is used:
- whether the configuration response carries a version (§4);
- whether DNS edit alone allows reading the zone (§3);
- that the pinned cloudflared reports its connector id locally (§9);
- whether the list filter by `name` is exact. The client compares names itself either way.

**What is not documented,** so the design never relies on it:
- whether tunnel names are unique in an account;
- a limit on a tunnel's name;
- whether creation can be made idempotent;
- any conditional mutation, such as compare-and-swap or `If-Match`, on tunnels, configurations or
  records.

## Decision

### 1. The trust model

**What Ekklesia assumes.** Cloudflare, and everyone with administrative access to the account, are
trusted not to act against the installation. Ekklesia's own records are its only knowledge of what it
made. Within that model:
- **Names and comments are correlation markers,** never proof of ownership. Anyone with access to the
  account could copy one.
- **Once a resource's id is recorded,** every later operation is bound to:
  - that id;
  - the account and the zone;
  - the properties the resource is expected to have (§4).

  A resource that no longer has them is drift (§6).
- **What the installation knows at Cloudflare** is reported in three groups, never as a footprint that
  is simply known:
  - **confirmed:** recorded by id, and read back with the expected properties;
  - **known:** recorded, but not read back in this run;
  - **unresolved:** a creation attempt whose outcome is not established. It may still exist, or appear
    later.

### 2. Answers (E1, approved)

| Answer | Values | Notes |
| --- | --- | --- |
| `PROXY` | `tunnel` | C1 and C2 are both `PROXY=tunnel` |
| `TUNNEL` | `existing` (C1), `managed` (C2) | Recorded in the `network` file. A change is refused, like every networking answer |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` | Cloudflare's identifiers | Recorded. Given explicitly, never discovered |
| `CLOUDFLARE_API_TOKEN_FILE` | A path | The administrative token (§3). Read for the run only |

`TUNNEL=managed` needs `PRIVATE=no`, and `PUBLIC_HOSTNAMES` naming exactly the installation's host names
(ADR 0104 §6).

**Refused before anything is made, locally or remotely:**
- `TUNNEL=managed` with `PRIVATE=yes`;
- a missing or mismatched `PUBLIC_HOSTNAMES`;
- a token file that fails §3's checks.

**Checked first, read only, before any remote change:**
- **The zone belongs to the account.** `GET /zones/{zone}` must return the given account's id.
- **Every host name is in the zone.** Host names are canonical: lower case, no trailing dot, and ASCII
  letters, digits and hyphens, as the installer already requires. Membership is judged label by label:
  the host name's last labels must equal the zone's labels. A string suffix is not enough:
  `evilexample.org` is not in `example.org`.

### 3. Credentials (E5, approved: one short-lived administrative token)

**The administrative token.**
- **Scope,** as documented for the operator:
  - Account: Cloudflare Tunnel, Edit, on the one account;
  - Zone: DNS, Edit, and Zone, Read, on the one zone. The read permission is what lets the client
    confirm the zone's name and account (§2). Whether DNS edit alone already allows that is to be
    confirmed; if it does, the documented scope drops Zone, Read.

  It is never the connector's credential or the DNS-01 token (C3), and is never stored where either is
  kept.
- **Never retained by Ekklesia.** The operator is told plainly, in the README and in the run's last
  lines, to delete the original file and revoke the token once it is no longer needed. Giving it an
  expiry is recommended.
- **Checked through the opened file.** The installer opens the file once. It refuses it unless the
  opened file, checked through `/proc/self/fd`, is:
  - a regular file;
  - owned by root;
  - of mode 600 or stricter;
  - with exactly one link;
  - the same file, by device and inode, as the path names, the path not being a link.
- **Handed to the client on standard input only.** It is never mounted, never passed as an argument or
  in the environment, and never written to a file.

**The API client** runs, for one operation at a time, in a short-lived container of the installation's
own image, as `ingress-check.mjs` does. Its code, and the endpoint module (§10), are mounted read-only
from the installation's source: the verified release, for a release composition. The container has:
- **no database credentials,** no Docker socket and no other installation secret;
- **a read-only root,** all capabilities dropped and `no-new-privileges`;
- **outbound network access for its HTTPS calls,** on no network of the installation's services;
- **a fixed environment.** The installer passes only the variables the client needs. It never passes
  `NODE_OPTIONS`, `NODE_EXTRA_CA_CERTS`, `NODE_TLS_REJECT_UNAUTHORIZED`, `SSL_CERT_FILE`,
  `SSL_CERT_DIR`, or any proxy variable. The client refuses to start if one is set, so that nothing
  in the image or the call can change its trust or route.

Its HTTP rules:
- **Origin and trust are fixed:** `https://api.cloudflare.com`, verified against the image's public
  trust store. No answer, environment variable or file changes either (§10).
- **Redirects are refused.** The `Authorization` header is never sent anywhere but the fixed origin.
- **Bounded:**
  - every request's duration;
  - the run's total time;
  - each response's size;
  - the pages read;
  - retries, and the wait any `Retry-After` may ask for.
- **Success is recorded only when** the HTTP status is 2xx, Cloudflare's envelope says `success: true`,
  and the result has the expected shape.
- **Errors are sanitized.** They name the operation, the HTTP status and Cloudflare's numeric error
  codes. Raw response bodies are never logged or printed.

**The connector's token** is fetched from the token endpoint and written atomically: to a root-only
staging directory, synced, then renamed to C1's token file, with C1's connector-only owner and mode. It
never passes through a shell variable, standard output or a log. Rotation is §9.

### 4. What the installation records, and the properties it expects

**The tunnel.**
- **Each creation attempt** gets its own name, `ekklesia-<installation id>-<nonce>`. The nonce is 128
  random bits, 32 hex characters, which makes the name 78 characters. Cloudflare documents no limit on
  names. If one is found, the nonce stays as long as it allows, and never under 96 bits.
- **The expected properties:** that name, `config_src: cloudflare`, the account, not deleted, and
  created after the attempt's intent was recorded.
- **The primary tunnel.** Each generation has one primary: the tunnel that is configured, given a
  connector and published. It is selected once, and the selection is recorded in the journal, and
  synced, before the tunnel is configured or its connector's token is fetched. From then on every
  operation on the generation's tunnel is bound to the primary's recorded id, and the selection never
  changes within the generation. Every other tunnel bound to one of the generation's attempts is a
  spare (§7).

**Each DNS record.**
- A proxied CNAME from one host name to `<tunnel id>.cfargotunnel.com`.
- Its comment is `ekklesia:<installation id>:<nonce>`, 78 characters, within Free's 100. The nonce is
  new for each attempt.
- **The expected properties:** the name, the type, the target, `proxied: true` and the comment.

**The ingress configuration.** It is the exact set of rules the installation last wrote, with the
version Cloudflare returned for it, if the response carries one (to be confirmed; without it, the
rules alone are compared).

**What is never adopted:**
- an existing tunnel, ingress rule or DNS record;
- anything that matches a recorded marker only in part.

### 5. The journal

**Where and how it is kept.**
- **Location:** `<etc>/tunnel/journal`. Root-only, mode 600, in a root-only directory.
- **Written atomically:** to a temporary file, which is synced, renamed, and then the directory is
  synced.
- **Validated on every read** against its schema version. A journal that is missing, corrupt or fails
  validation stops every remote operation: the run reports it and changes nothing at Cloudflare.

**It holds:**
- the installation id, the account and zone ids, and the host binding (§7);
- the current **generation**, and its primary tunnel once selected (§4), and its spares;
- the exposure state (§8): when the clearance was written, and when the fence was written and the
  clearance removed;
- each operation, with its state: intended, sent, confirmed, ambiguous, removed, unresolved;
- each attempt's name, nonce and intent time, and the id it produced.

It never holds a token.

**One installation-wide lock covers it.** The installer's existing instance lock is taken by every
command that can touch the journal or Cloudflare: `install`, `tunnel-remove`, `tunnel-provision` and
`discard`. A second command is refused, not queued.

### 6. Provisioning and publication

**The application is closed until the last step.** This does not rest on DNS records being absent:
until publication, the tunnel's only ingress rule is the catch-all `http_status:404`.

**Step `tunnel`,** after `ingress`. Nothing is public. Its remote parts run only when the
administrative token is given; what a run without it does is below.
1. **The checks in §2,** then the state of any earlier generation's records:
   - drift is refused;
   - unresolved attempts are looked up again (below).
2. **The tunnel:**
   1. record the attempt;
   2. create the tunnel;
   3. record its id;
   4. read it back;
   5. record it as the generation's primary (§4).

   A run that finds a primary already recorded makes no new attempt. It reads the primary back, and
   goes on with it.
3. **The closed configuration,** on the primary: write only the catch-all rule, then read it back.
4. **The connector's token,** written as §3 says, then the exposure gate's configuration for this
   generation, then the generation's clearance (§8), so the guard can hand the connector its token.
5. **The connector,** started with C1's authorization.
6. **Connector readiness:** the local connector reports itself ready. The connections endpoint shows
   exactly the expected connector (§9).
7. **Local readiness,** through the exposure gate and the routing hop, checked on its own, as C1's is.

**Then `doctor`, then `owner`.**
- With the owner pending, the run exits 3, as today. The application routes stay closed and no record
  is made.

**Step `publish`,** the last step (E4, decided: after Doctor's required checks pass, and after the
initial owner has been created and verified).
1. **The administrative token is required.** Without it, see "Runs without the token", below.
2. **Revalidate:**
   - `PUBLIC_HOSTNAMES` against the host names;
   - the zone checks in §2;
   - the tunnel and its configuration against their records;
   - the exposure checks below.
3. **Open the application ingress.** Replace the configuration with one rule per host name, then the
   catch-all, and read it back.
   - Each rule points at the routing hop, through the exposure gate (§8), over verified HTTPS (D2.1),
     with `originServerName` set to the host name and `noTLSVerify` false. The gate passes TLS
     through, so the connector verifies the hop itself.
   - `caPool` is the installation's own internal CA (ADR 0104 §7), mounted read-only into the
     connector.
4. **Create the records, one host name at a time:** record the attempt, create, record the id, read
   back.
5. **Verify**, as §11 says.

**Exposure checks,** before step 3 and again before each record:
- **Every record type at the exact host name** is listed, not only CNAMEs. Any record there, of any
  type, is refused. It is never overwritten or adopted.
- **A wildcard that covers the host name** is reported. The name already resolves through it, and will
  again once the installation's record is removed. The installation's exact record takes precedence for
  that one name, and the wildcard itself is never changed.
- **Other routing.** Cloudflare can also route a host name through Workers routes, Load Balancing and
  Spectrum. The token cannot read those, so the README states it as the operator's to check. Through the
  tunnel itself, the application is reachable only by the host names its own ingress lists.

**Runs without the token.** Ekklesia never keeps the administrative token, so an ordinary re-run or
upgrade has none. Such a run makes no remote call. In every state it checks the local parts: the hop,
the exposure gate and the guard's lease, the connector's local readiness, and the token file. It also reports what it could not check.

| State, from the journal | What a run without the token does | Exit status |
| --- | --- | --- |
| Not yet provisioned, or provisioning interrupted | Stops before any remote change, and says the token is needed | 4, "waiting for the administrative token" (new) |
| Provisioned, owner pending | Keeps the routes closed. The owner step runs as today | 3 |
| Provisioned, owner created, not yet published, or partly published | Stops before publication, and says which host names remain | 4 |
| Published | Reports local and connector readiness, and public DNS and TLS (§11). Says the remote state was not re-read | 0 |
| Removal begun (`closing`), or the fence present without it | Starts no connector and publishes nothing. Confirms the path is closed (§8): the guard gives the connector no token and renews no lease, and the exposure gate refuses every connection. Writes the fence again if it is missing. Names `tunnel-remove` | 4 |
| Removed | Starts no connector. The fence stays. Reports that the tunnel was removed | 0 |
| Host binding mismatch (§7) | Starts no connector, and makes no remote change | 1 |

With the token, a run in the published state also reads every recorded resource back, and the
connections endpoint: drift and unexpected replicas are found then.

**Partial publication** is a state of its own. If a run stops after some records exist:
- it is reported as "published: k of n host names", naming each one;
- the journal keeps every attempt;
- the next run with the token resumes.

A record that cannot be created, because a foreign record appeared, stops publication there, and is
reported.

**Configuration writes.**
- **A full replacement is sent only while** the remote configuration still equals what the journal
  expects. It is read just before.
- **When a write's outcome is ambiguous,** it is read back:
  - it equals the new configuration: the write took effect;
  - it equals the old one: it is written again;
  - anything else is drift. It is refused, never overwritten.

**Drift.** A recorded resource whose properties changed, or a configuration that differs from the
journal, stops the run. It is reported, and never repaired, overwritten or adopted.

**No conditional mutation.** Cloudflare offers none, so a check just before a change cannot rule out a
change made in between. Within the trust model (§1) that window is accepted, and narrowed: every
change is checked just before, read back just after, and re-checked on the next run.

### 7. Creation attempts, late creations, restores and clones

**Lost or late responses.** A timeout, a crash after a request, or an interrupted run leaves an attempt
recorded with no id. A request can still take effect after any number of lookups have found nothing.
- **Bounded:** a run makes at most three creation attempts per resource, and spends a bounded time
  reconciling. Then it stops, and reports what is unresolved.
- **A negative lookup is never conclusive.** An attempt stays unresolved, and is reported on every run,
  until a resource bound to it is found and confirmed. If it is found during or after removal, it is
  removed with the generation it belongs to (§8).

| What a lookup finds | What happens |
| --- | --- |
| **One** resource with the attempt's exact marker and the expected properties | Bound to that attempt, and recorded by id. For a tunnel: if the generation has no primary yet, it becomes the primary, recorded before anything else is done with it (§4). If the generation already has one, it is a spare, whatever attempt it came from, an earlier one included |
| **None** | The attempt stays unresolved. A new attempt, with a new nonce, is made only within the bound |
| **More than one** resource with one attempt's exact marker | Ambiguous. Nothing is selected, adopted or deleted. The run stops and names what it found |
| A resource whose marker matches only in part | Foreign. Never touched |

**The primary never changes within a generation.**
- **A late creation,** from any attempt, never replaces it. It is a spare.
- **Several found at once.** If one run confirms several tunnels while the generation has no primary,
  the earliest attempt's becomes the primary, and the others are spares.
- **A spare** is never configured, given a connector or a token, or published. It is reported on every
  run, and removed by `tunnel-remove`.
- **A primary that drifts or disappears** stops the run as drift (§6). It is never replaced by a spare.
  Only `tunnel-provision` selects another, in a new generation.

**Restores and clones** (coordinated with S6, S8 and S12).
- **The host binding.** The journal records the installation id and the host it runs on:
  - the host's machine id;
  - its hardware UUID, where readable, which hypervisors usually change on a clone;
  - the instance's state directory.
- **On another host,** a run whose host does not match:
  - starts no connector;
  - makes no remote change;
  - refuses `tunnel-remove` and `tunnel-provision`.

  This covers a restore onto a new machine, and a clone that changed either identifier. Only an
  explicit operation, which S12 designs, may rebind the installation: after it fences the old host,
  rotates the connector's credential, and confirms which deployment is live.
- **The connector checks the binding too, not only the installer.** Docker restarts containers at
  boot without any installer run, so a check made only by the installer would not stop a cloned
  disk's connector.
  - The connector never reads its token from where it is stored. A small guard service, from the
    installation's image, compares the host binding, checks that the path is open (§8: the
    clearance present, the fence absent), and only then copies the token into a memory-only volume
    shared with the connector alone.
  - That volume is empty after every boot. On a host whose binding does not match, the guard copies
    nothing, so the connector has no token and cannot connect.
  - The guard keeps running beside the connector, and renews a health lease that the exposure gate
    requires (§8). A guard that fails closes the path.
  - The same guard serves C1's connector. Its parts are coordinated with S3a part 2.
- **The limit.** A clone that keeps both identifiers cannot be told apart locally. Its connector then
  shows up as an unexpected replica (§9) on the next run with the token, and publication is refused.
  S12's procedure must not rely on local detection alone.
- **Proposed for S6:** back up the journal, which holds no credential, but not the connector's token.
  A restored installation then gets a new connector credential through S12's operation, and never
  silently reuses the old one.

### 8. Removal, reprovisioning and discard

**`ekklesia-install tunnel-remove`** needs:
- the tunnel's name, typed as a confirmation;
- the administrative token, given again.

**In order:**
1. **Close locally,** as an enforced state, before any remote step: the exposure fence, below.
2. **Close the application ingress:** the catch-all only, read back.
3. **Delete the installation's confirmed DNS records.** Each is checked by id against the expected
   properties first. Deleting a record does not prove traffic has stopped: resolvers cache it, and
   other routing may exist. The report says so.
4. **Remove the connector's container,** which step 1 stopped, and delete its stored token file.
5. **Check the connectors.** The connections endpoint must show none, within a bounded wait after the
   connector stops. If any remain, including a replica the installation did not start, removal stops
   before deleting the tunnel and reports them. Ekklesia never disconnects a connector (§9).
6. **Delete the confirmed tunnels,** the primary and any spares.
7. **Look up the unresolved attempts again.** A resource found and confirmed is removed. One still
   unresolved stays in the journal.

**The exposure fence.** Closing is a local state that every part of the routing path enforces, not
only a journal entry that installer runs read. Docker restarts the connector, the guard, the gate and
the routing hop at boot, and after a crash, with no installer run, so a state only the installer reads
would not hold.

**Exposure needs positive evidence.** The state directory `<etc>/tunnel/`, root-only, is mounted
read-only into the guard and the exposure gate (below). It can hold two files, neither a credential:
- **the clearance,** `clear`: a small record in a fixed format, with a schema version, the
  installation id and the generation it clears, readable by the guard and the gate alone;
- **the fence,** `fence`.

**Evaluating the state.** The guard and the gate each evaluate it the same way. The path is **open**
only when all of these hold in one evaluation:
- **the directory** is read without error;
- **the clearance** is read and parsed without error, and names this installation and the current
  generation. The guard compares them with the journal. The gate compares them with its own
  configuration, which the installer writes at `tunnel` and `tunnel-provision`. The clearance's
  existence alone opens nothing;
- **the fence is genuinely absent:** looking it up reports that no such file exists. A fence that
  exists, or whose lookup fails in any other way (a permission or input/output error, a missing or
  stale mount), counts as present.

Anything else is **closed**. No error is ever read as an absent fence or a valid clearance.

**The exposure gate** enforces the state on the routing path, independently of the guard and of any
installer run.
- **It is a small service from the installation's image.** The connector reaches the routing hop only
  through it. The hop's tunnel listener is on an internal network the gate shares with the hop, and
  the connector is not on it.
- **It does no routing, and does not terminate TLS.** It forwards each connection's bytes, so D2.1's
  verified HTTPS runs from the connector to the hop unchanged.
- **It admits a new connection only while the path is open,** and only while the guard's lease is
  current (below). Otherwise it refuses the connection.
- **It evaluates the state and the lease again every second.** When the path stops being open, it
  ends every connection it carries: WebSockets, server-sent event streams, long downloads, and every
  other request in progress.
- **It fails closed.** It is on the data path, so if it stops, every connection through it ends. When
  it starts, it holds the path closed until it has evaluated the state and seen the lease renewed.
- **Coordinated with S3a's routing foundation (D2):** whether the gate runs as its own service or
  beside the hop. Either way it is a separate process from the guard, and the hop's tunnel listener
  is reachable only through it.

**The guard's health lease.** The guard (§7) keeps running beside the connector.
- **Renewal.** Every 2 seconds, while it has itself evaluated the path as open and the host binding
  matches, the guard renews a lease: a record of the installation id, the generation and a counter.
  The lease is in a memory-only volume that the guard writes and the gate alone reads.
- **Expiry.** The gate measures the lease by its own monotonic clock, from the last change of the
  counter it saw, so a change to the system clock never extends it. A lease more than 10 seconds old,
  or naming another installation or generation than the clearance and the gate's configuration,
  closes the path.
- **So a guard that fails closes the path,** with no installer run: a guard that crashes, hangs, is
  stopped, or cannot evaluate the state.
- **On a closed path,** the guard stops renewing, copies no token, and empties the connector's
  memory-only token volume, so a restart of the connector alone finds no token.

**The defined bounds.** The tests prove them, and they change only through an amendment of this ADR.
- **A closed state:** the fence written, the clearance removed or invalid, or the state unreadable.
  Every connection through the gate ends within 2 seconds, and every new one is refused.
- **A guard that stops renewing,** for any reason, at any point of an interrupted removal or with none:
  every connection ends within 12 seconds of the guard's last renewal.
- **A gate that stops:** every connection through it ends at once.

**Step 1, closing locally,** does, in order:
1. **Write the fence,** atomically and synced. Within the first bound every connection is ended, and
   every new one refused, whether or not the guard is healthy or this run continues.
2. **Remove the clearance,** synced. Neither file alone now opens the path.
3. **Enter `closing`** in the journal.
4. **Stop the connector,** after emptying its token volume. That also ends the tunnel's connections
   at Cloudflare's edge.
5. **Read the path back:** the connector stopped with no token, the gate holding no connection and
   refusing a new one, and the guard's lease not renewed.

**Interrupted, restarted, fail closed.**
- **An interruption after the fence is written** leaves the path closed. The gate ends what is
  established within the first bound, whether or not the guard is healthy and whether or not an
  installer run comes next.
- **An interruption before the fence is written** leaves the path as it was. If the guard fails as
  well, the lease closes the path within the second bound.
- **A restart** of the gate, the guard, the hop, the connector, Docker or the host ends the
  connections it touches. What comes back finds the path closed until the state is open again and the
  lease is renewed.
- **A fence without `closing`,** from a run stopped between the writes, is read as `closing`.
- **A journal in `closing` without the fence,** whose fence was removed by hand, has the fence written
  again by the next run. Nothing reopens it.
- **Every later run,** with or without the token, confirms the path is closed before anything else
  (§6), and completes step 1's parts that are missing before any remote step.
- **A restore** (§7, coordinated with S6 and S8) never removes a fence the host has, brings back one
  the backup has, and never restores a clearance. S12's rebind writes a new one.

**Only `tunnel-provision` reopens the path** (below). Completing removal does not: a removed
installation stays fenced.

**Ambiguous outcomes.** A deletion whose outcome is ambiguous is read back by id. Gone, or deleted: it
is recorded as removed. Still present: it is retried within the bound.

**Before the confirmation,** the command lists everything it will delete: every tunnel, spares
included, and every record, each by id and name.

**Drift during removal.** A resource that no longer has its expected properties is not deleted.
Removal goes on with the confirmed ones, then reports it.

**The report.** Removal is reported complete only when every resource is confirmed removed, no
attempt is unresolved, and there was no ownership conflict. Otherwise it lists what remains, under §1's
three groups. Unresolved attempts are kept in the journal even after every known resource is gone.

**Reprovisioning** is its own command, `ekklesia-install tunnel-provision`. It needs:
- the same authorization, `PUBLIC_HOSTNAMES`;
- a typed confirmation;
- the token.

It starts a new journal generation. The earlier generation's records, and its unresolved attempts,
stay. Only once the new generation's primary exists with its closed configuration, and the new
connector token has replaced the old one, does it write the gate's configuration for the new
generation, then the new clearance, then remove the fence. The routes stay closed at Cloudflare until `publish`. An ordinary install run never reprovisions: after removal it makes no remote call, starts no
connector, and reports that the tunnel was removed.

**Discard** (E2, decided) never changes anything at Cloudflare.
- While the journal records resources not confirmed removed, or unresolved attempts, discard is
  refused and names `tunnel-remove`.
- It proceeds only with `LEAVE_CLOUDFLARE_RESOURCES=<tunnel name>`. It then writes a **cleanup
  record**, holding no credential, to a root-only file under the configuration root, outside the
  instance's own directories, so that it survives the discard. The record holds:
  - the account and zone ids;
  - every tunnel and record, by id and name, each with its last known state;
  - the unresolved attempts' names and comments, to search for.

  Its path is printed.

### 9. Connector credential and replicas

**Unexpected replicas.**
- **Expected:** exactly one connector on the tunnel, the installation's. It is identified by the
  connector id its local readiness endpoint reports, which must be the one connector the connections
  endpoint lists (to be confirmed: that the pinned cloudflared reports its id there). An origin IP
  alone cannot tell two hosts behind one NAT apart.
- **Anything else** is reported as an unexpected replica: another connector, or one with another
  origin IP. Publication is refused while one is present.
- **Never disconnected automatically.** The README gives the operator's options: Cloudflare's dashboard
  can disconnect replicas, and rotating the connector's credential invalidates a copy.

**Rotation** of the connector's credential is not designed here. It needs the administrative token,
and is followed by Cloudflare's recommended cleanup of stale connectors. It belongs with S12's
credential operations.

### 10. Tests: a disposable fake of the API (E3, approved, with isolation)

**The fake.** A disposable HTTPS server, test-only, implements the endpoints in the context table,
including the connections endpoint. It refuses records that conflict as Cloudflare documents. Its
certificate comes from a TEST-ONLY CA. It can inject:
- a lost response after a change is made;
- a creation that lands late, after an empty lookup, or during or after removal;
- 429 and 5xx answers, with `Retry-After`;
- a redirect;
- duplicate matches for one attempt;
- foreign and wildcard records;
- resources changed outside the installation;
- a connector that stays connected, or an unexpected replica.

**How the tests reach it, without a production switch.**
- **The API client's module** takes its origin, its trust and its HTTP function as parameters. Its
  unit and integration tests inject the fake, in-process.
- **One small endpoint module,** `deploy/scripts/cloudflare-endpoint.mjs`, holds the fixed origin and
  the image's public trust. It reads no environment variable, argument or file, which a test on `main`
  asserts.
- **The installer suite** installs with `COMPOSITION=development` from its staged test source. In that
  source it replaces the endpoint module with one that names the fake and the test CA.
- **Why production cannot activate this.** A production installation builds from a release tag,
  verified by S2's composition checks, whose endpoint module is the fixed one. No answer or
  environment variable can redirect the administrative token or add a trusted CA. A development
  composition builds whatever source the operator supplies: that is the operator running their own
  code, not a setting that changes a release's.

**The installer suite covers:**
- **Refusals:**
  - every refusal in §2, made with no remote call;
  - a zone of another account;
  - a host name that matches the zone only as a string;
  - each failure of the token file's checks.
- **Provisioning:**
  - same and split origins;
  - the closed configuration;
  - connector and local readiness;
  - with the owner pending: exit 3, the routes closed and no record made;
  - a later publication run with the token, and one without it.
- **Publication:**
  - a partial publication, its report and its resumption;
  - a foreign record, or one of another type, refused;
  - a covering wildcard, reported.
- **Interruption:** a kill at every point of `tunnel`, `publish` and `tunnel-remove`, each followed by a
  converging run.
- **The fence ends established connections** (required by the maintainer's acceptance):
  - a WebSocket, a server-sent event stream and a long download, each open through the stand-in
    connector when `tunnel-remove` starts: each ends within the first bound (§8), no application data
    passes after it, and reconnecting is refused;
  - the same three with the run killed right after the fence is written, and no further run: the gate
    alone ends each within the first bound.
- **The state fails closed when it cannot be reliably determined** (required by the maintainer's
  acceptance). Each of these, with the three connections open:
  - the state directory missing, unmounted, unreadable, or failing with an injected input/output
    error;
  - the clearance missing, empty, corrupt, of another schema version, or naming another installation
    or generation, also while the file exists;
  - the fence's lookup failing with a permission error, an injected input/output error or a stale
    mount: treated as present, never as absent;
  - the lease naming another installation or generation.

  In each, the guard gives the connector no token, the gate refuses new connections, and the
  established ones end within the first bound.
- **A failed guard closes the path** (required by the maintainer's acceptance), with the path
  otherwise open and the three connections open, and no installer run:
  - the guard killed, hung (stopped without exiting), and unable to read the state: every connection
    ends within the second bound, and new ones are refused;
  - the system clock moved forward and back: the lease is never extended;
  - the gate restarted: it refuses every connection until it sees the lease renewed.
- **Guard failure combined with an interrupted installer** (required by the maintainer's acceptance).
  The installer killed at every point of `tunnel-remove`'s local close, from before the fence is
  written to before the connector stops, and at every point of `tunnel-provision`. At each, the guard
  is also killed or hung, before the installer and after it, with the three connections open and no
  further run. Every connection ends within the second bound, or the first where the fence was
  already written, and new ones are refused. Then the guard is restarted with no installer run: the
  path stays closed wherever the fence was written.
- **The fence holds across restarts** (required by the maintainer's acceptance): the gate, the hop,
  the guard and the connector restarted one at a time, Docker restarted, and the host rebooted, each
  at every point of the local close and after removal completes, with no installer run. The
  connector gets no token, or reaches only a gate that refuses it; and no connection established
  before the close comes back.
- **The fence's states:** a fence without `closing` read as `closing`; a deleted fence written again
  by the next run; the path reopened only by `tunnel-provision`, and kept closed once removal
  completes.
- **The routing path:** the connector cannot reach the hop's tunnel listener except through the gate.
- **Late and ambiguous outcomes:**
  - a creation that lands late after an empty lookup;
  - one that lands during removal, and one after it;
  - duplicate matches for one attempt, refused;
  - spare tunnels from separate attempts;
  - a late creation from an earlier attempt after the primary was recorded: a spare, the primary
    unchanged;
  - a kill between the primary's selection and its configuration: the next run goes on with the same
    primary, and makes no new attempt;
  - a primary deleted or changed outside the installation: drift, refused, no spare promoted;
  - ambiguous configuration writes and deletions.
- **Drift:** an externally modified tunnel, configuration or record, refused.
- **Connectors:** an unexpected replica, reported, with publication refused and nothing disconnected.
- **Concurrency:** `install` and `tunnel-remove` started together. One is refused.
- **Runs without the token,** in each state of the table in §6, with their exit statuses, making no
  remote call.
- **The guard:** with a mismatched host binding, the connector gets no token, also after a restart of
  Docker with no installer run.
- **The client's environment:** the installer passes none of the variables §3 forbids, and the client
  refuses to start with one set.
- **The journal:**
  - a corrupt journal, failing closed;
  - an installation restored onto another host, and a cloned one: no connector, no remote change, and
    removal refused;
  - discard refused, then its cleanup record written.
- **Credentials:**
  - neither token appears in any argument, environment, record, log or other container (the secret
    scan);
  - the administrative token's bytes appear in no file the installer wrote;
  - a redirect is refused, and no `Authorization` header follows it;
  - errors are sanitized.

The maintainer's proof against real Cloudflare needs its own authorization.

### 11. Readiness and verification, reported separately

A run reports four things, each on its own line. None is inferred from another.
1. **Local readiness:** through the exposure gate and the routing hop, as C1 checks it, with the
   guard's lease current.
2. **Connector readiness:** the local connector is ready, and Cloudflare's connections endpoint shows
   exactly the expected connector.
3. **Public DNS and TLS.** Each host name is resolved through a public resolver, queried directly so that
   split DNS cannot answer locally. Then an HTTPS application request goes to the address it returns,
   naming the host name, with public trust. A request from the host through its usual resolver is not
   evidence: split DNS can route it straight to the local origin.
4. **Independent external accessibility.** Without a vantage point outside the host and its network,
   which 2.5a does not have, it is reported as **unverified**.

### 12. Order and dependencies

- **The routing hop and its TLS are decided** (the maintainer, 2026-12-04):
  - **D2:** C1 and C2 route through an Ekklesia-managed Caddy routing service, without ACME. S3a
    establishes it as the reusable routing foundation. S3b extends it with certificate issuance and
    renewal, and is never a competing routing layer. C1 and C2 do not depend on completing S3b.
  - **D2.1:** cloudflared reaches the hop over verified HTTPS, with the installation's internal CA
    mounted read-only into the connector. Hostname verification stays, `noTLSVerify` is never set,
    and DNS-01 stays independent and optional.
  - This ADR does not decide `PROXY=other` (D1 belongs to ADR 0104).
- **It needs C1's local parts** from S3a part 2: the routing hop, the connector service and its token
  file, the guard, the exposure gate, and the stand-in connector the tests use. It needs neither S3b nor DNS-01.
- **Step order.** `STEPS` becomes:

  `… services ingress tunnel doctor owner publish`

  The installer's step-order assertion changes with it: `owner` is no longer last. `publish` follows
  it, for the exposure boundary.
- **Coordinated with other slices:**
  - S6, S8 and S12: §7's backup, restore and host binding, and §9's rotation;
  - S3a part 2: the guard (§7) and its health lease, the exposure gate and the hop's tunnel listener
    behind it (§8), the clearance for C1's connector, and the installer's step order.

## Consequences

- **An operator with a Cloudflare zone gets:**
  - a tunnel, its routes, its connector and its DNS records, from one token they can then revoke;
  - an application that stays closed until Doctor passes and an owner exists;
  - nothing of theirs changed or adopted.
- **The report keeps three groups apart:** what the installation has confirmed at Cloudflare, what it
  recorded but has not read back, and what is unresolved.
- **Three install steps** (`ingress`, which exists, `tunnel` and `publish`) now apply to C2
  installations. Every installation's step count changes.
- **Publication can take a second run** with the token, when the owner was pending.
- **A new exit status, 4,** means the run is waiting for the administrative token.
- **A guard service** stands between the stored connector token and the connector, for C1 and C2 alike.
- **Closing is enforced locally, on the routing path.** Exposure needs a validated clearance, a
  genuinely absent fence and a current guard lease. The exposure gate checks them on every connection
  and every second, and ends what is established within defined bounds, so neither an interrupted
  removal, a failed guard, a restart nor an unreadable state keeps the path open.
- **The guard is a liveness dependency of exposure.** If it fails, the path closes within 12 seconds,
  until Docker restarts it and it renews its lease. Every run, and Doctor, report it.
- **One more service, the exposure gate,** sits between the connector and the routing hop, for C1 and
  C2 alike.
- **A generation's primary tunnel is fixed** once selected. Late creations become spares.

## Alternatives considered

- **Keeping the administrative token, to verify and repair later.** Rejected by the maintainer (ADR
  0104 §8).
- **DNS records as the only exposure boundary.** Rejected by the maintainer: the ingress stays closed
  until publication.
- **Treating names or comments as proof of ownership.** Rejected: they are correlation markers. Ids,
  once recorded, bind every later operation.
- **Retrying a creation after one empty lookup.** Rejected: a request can land late. Attempts are
  bounded, recorded, and never presumed not to exist.
- **Disconnecting unexpected replicas.** Rejected: one may be the operator's live deployment.
- **Closing as a journal state only.** Rejected by the maintainer: Docker restarts the connector and
  the routing hop with no installer run, so only a state they enforce themselves holds.
- **A fence alone, open whenever it is absent.** Rejected: an unreadable or missing state directory
  also reads as absent. Exposure needs the clearance as positive evidence.
- **A check on each request alone.** Rejected: it never reaches a WebSocket or stream already
  established.
- **The routing hop checking the state with Caddy's `file` matcher.** Rejected: it tests existence
  only, and reports any error as a missing file, so it cannot validate the clearance or tell an
  absent fence from an unreadable one.
- **The guard ending established connections, through the hop's administration endpoint.** Rejected
  by the maintainer's acceptance condition: a guard that has failed ends nothing, and the guard would
  hold authority over the hop. The gate, on the data path, enforces it independently, and the lease
  makes a failed guard close the path.
- **Choosing the earliest bound attempt's tunnel on every run.** Rejected by the maintainer: a late
  creation from an earlier attempt would replace a tunnel already configured and published.
- **An environment variable or answer that redirects the API, or adds a trusted CA, for the tests.**
  Rejected by the maintainer: it would let an ordinary production setting send the administrative
  token elsewhere.
- **Tags as ownership markers.** Rejected: they need a paid plan.
- **Calling the API with `curl` from the host.** Rejected: the token would have to be kept out of the
  arguments, and response handling in shell is fragile.

## Sources

- [Create a tunnel (API)](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel-api/):
  the permissions, the create and configuration requests, the catch-all rule, and the DNS record.
- [Cloudflare Tunnel API reference](https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/):
  create, list filters, delete and the token endpoint.
- [Tunnel connections](https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/subresources/connections/):
  listing connectors, and the cleanup endpoint Ekklesia never calls.
- [Origin parameters](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/cloudflared-parameters/origin-parameters/):
  `caPool`, `originServerName` and `noTLSVerify`.
- [Records with the same name](https://developers.cloudflare.com/dns/manage-dns-records/troubleshooting/records-with-same-name/):
  CNAME conflicts.
- [Record attributes](https://developers.cloudflare.com/dns/manage-dns-records/reference/record-attributes/):
  comments and tags by plan.
- [Wildcard DNS records](https://developers.cloudflare.com/dns/manage-dns-records/reference/wildcard-dns-records/):
  precedence of exact records.
- [Zone details](https://developers.cloudflare.com/api/resources/zones/methods/get/): the zone's
  account.
