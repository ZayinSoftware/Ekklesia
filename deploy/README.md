# Deployment

This directory holds Ekklesia's reference self-hosted deployment
([ADR 0044](../docs/architecture/decisions/0044-self-hosted-reference-deployment.md)): one Linux
host, one Docker Compose project, and the production container image it runs. Nothing here is
specific to one organization.

| File | What it is |
| --- | --- |
| [`compose.yaml`](compose.yaml) | The base: `api`, `postgres`, `object-storage`, and the operator-only `migrate`, `migrations`, and `provision`. Publishes no port. |
| [`compose.proxy.yaml`](compose.proxy.yaml) | Overlay: Caddy as the TLS proxy, the only service with published ports. |
| [`compose.tunnel.yaml`](compose.tunnel.yaml) | Overlay on top of the proxy: a Cloudflare Tunnel connector. |
| [`compose.backup.yaml`](compose.backup.yaml) | The backup service, a Compose project of its own that the installer runs: restic's REST server and its one-shot `restic` client ([The backup service](#the-backup-service)). Publishes no port. |
| [`Caddyfile.example`](Caddyfile.example) | The proxy's configuration for the default same-origin topology; copy to `Caddyfile`. |
| [`Caddyfile.split.example`](Caddyfile.split.example) | The proxy's configuration when the Dashboard and the API have separate hostnames ([Split Dashboard and API origins](#split-dashboard-and-api-origins)); copy to `Caddyfile` instead. |
| [`postgres/pg_hba.conf`](postgres/pg_hba.conf) | PostgreSQL client authentication: TLS only, SCRAM passwords. |
| [`env/`](env/) | Commented examples of every env file. No values. |
| [`scripts/init-tls.sh`](scripts/init-tls.sh) | Creates the installation-private CA and the `postgres` and `object-storage` server certificates. |
| [`scripts/server-certificate.sh`](scripts/server-certificate.sh) | Issues, checks and atomically replaces a server certificate from a CA the installation keeps; the installer renews through it ([Internal certificates](#internal-certificates)). |
| [`scripts/gen-secrets.sh`](scripts/gen-secrets.sh) | Prints freshly generated secrets to paste into the env files. Writes nothing. |
| [`scripts/provision-database.sh`](scripts/provision-database.sh) | Provisions the database's roles, and a login for each installed module ([Database roles](#database-roles)). Idempotent; runs no migration. |
| [`ekklesia-install`](ekklesia-install) | The installer: installs, reports on, and discards a named instance ([The installer](#the-installer)). Builds development builds only, for now. |
| [`scripts/isolate-cluster.sh`](scripts/isolate-cluster.sh) | On a dedicated cluster only: lets the installation's roles connect to its own database and no other. The installer runs it on the clusters it creates. |
| [`scripts/remove-superuser-password.sh`](scripts/remove-superuser-password.sh) | Removes the bootstrap superuser's network password; the socket still reaches it. |
| [`scripts/database-state.sh`](scripts/database-state.sh) | Read-only: the facts about the database that the installer checks. |
| [`scripts/restore-database.sh`](scripts/restore-database.sh) | A restore's: a backup run's dump into the empty database as the owner role, in one transaction that records which dump it was ([Restoring](#restoring)). |
| [`scripts/set-aside-database.sh`](scripts/set-aside-database.sh) | An in-place restore's: sets the installation's database aside under another name, accepting no connection, with a new, empty one in its place; puts it back; or removes it ([Restoring in place](#restoring-in-place)). |
| [`scripts/module-tables.sh`](scripts/module-tables.sh) | A change of modules': copies every module's tables before it, and puts them back when it is undone ([Modules from the Dashboard](#modules-from-the-dashboard)). |
| [`scripts/account-fence.sh`](scripts/account-fence.sh) | Read-only: says whether any Account or owner exists, and holds them still (no Account, owner, or migration can be added) until it is released. `discard` decides with it. |
| [`Dockerfile`](Dockerfile) | The one production image, for the API and every operator command ([The production image](#the-production-image)). |
| [`display-kiosk.md`](display-kiosk.md) | Setting up an unattended display screen: launch, pairing, and recovery. |

## The reference deployment

### Shape

```sh
cd deploy
# Base and proxy: the reference.
docker compose -f compose.yaml -f compose.proxy.yaml up -d
# Base, proxy, and Cloudflare Tunnel.
docker compose -f compose.yaml -f compose.proxy.yaml -f compose.tunnel.yaml up -d
# Base only, behind a reverse proxy the installation already runs.
docker compose -f compose.yaml -f compose.myproxy.yaml up -d
```

Pass the same `-f` files to every later `up`, `down`, `ps`, and `logs`. `migrate` commands need only
the base: `docker compose run --rm migrate …` from this directory uses `compose.yaml` by default.

| Network | Kind | Members |
| --- | --- | --- |
| `data` | internal | `postgres`, `api`, `migrate` |
| `storage` | internal | `object-storage`, `api`, `migrate` |
| `egress` | bridge | `api`, `migrate` (outbound only, for example an SMTP relay) |
| `edge` | bridge, fixed subnet (proxy overlay) | `proxy` (fixed address), `api`, `object-storage`, `tunnel` (fixed address) |

PostgreSQL is only ever on `data`, so no proxy and no tunnel can reach it. `internal` networks have
no route off the host. Object storage joins `edge` only when the proxy overlay attaches it.

TLS is everywhere, without any exception in Core:

- **Browsers to the proxy:** publicly trusted ACME certificates.
- **API to PostgreSQL:** `verify-full` against the installation-private CA, passed as PEM text in
  `EKKLESIA_DATABASE_CA`. PostgreSQL accepts only TLS 1.3 network connections.
- **API (and proxy) to object storage:** HTTPS on port 8443 with a certificate from the same CA.
  Production storage must be https (ADR 0030). Core's S3 client uses Node's default trust store, so
  Compose adds the CA with `NODE_EXTRA_CA_CERTS`.

### Where configuration and secrets live

| File (on the host) | Holds | Read by |
| --- | --- | --- |
| `deploy/.env` (from [`env/compose.env.example`](env/compose.env.example)) | Non-secret settings: the image, hostnames, paths, the edge subnet | Compose itself |
| `/etc/ekklesia/ekklesia.env` | Everything the API needs: `DATABASE_URL` (the runtime role), the S3 keys, the identity secret | `api`, `migrate`, `provision` |
| `/etc/ekklesia/migrations.env` | `EKKLESIA_MIGRATION_DATABASE_URL` (the owner role) and the database TLS settings | `migrations`, `provision` |
| `/etc/ekklesia/audit.env` | `EKKLESIA_SEALER_DATABASE_URL` (the sealer role, ADR 0084 P4) and the database TLS settings | `audit`, `provision` |
| `/etc/ekklesia/backup.env` | `EKKLESIA_BACKUP_DATABASE_URL` (the read-only backup role, ADR 0102 §6). Optional for an installation made before the backup role; one made by the installer always has it | `provision` |
| `/etc/ekklesia/module-database.env` | `EKKLESIA_MODULE_DATABASE_SECRET`: what each installed module's own database password is made from (ADR 0153). It is stored nowhere else, and losing it loses nothing: make a new one and provision again | `api`, `migrate`, `provision` |
| `/etc/ekklesia/postgres.env` | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`: the cluster's bootstrap superuser | `postgres` |
| `/etc/ekklesia/object-storage.env` | The S3 key pair | `object-storage` |
| `/etc/ekklesia/tunnel/token` | The tunnel's connector token: root's and group 65532's, mode 0440, in a directory of the same owner and group, mode 0750 ([Cloudflare Tunnel](#cloudflare-tunnel)) | `tunnel`, through its directory |
| `/etc/ekklesia/tls/` | The CA and server certificates and keys | mounted file by file |
| `/var/lib/ekklesia/modules/` | Installed modules ([Installed modules](#installed-modules)); not a secret | `api`, `migrate`, `migrations`, `provision`, read-only |

The secret files are owned by root with mode 600, one per service, so no container receives another
service's credentials. None is committed, and `deploy/.env` is ignored by Git. `EKKLESIA_ENV_DIR`
and `EKKLESIA_TLS_DIR` in `deploy/.env` move the directories.

### Database roles

The database has five identities (ADR 0084, ADR 0102 §6), and two more for each module (ADR 0153).
Each credential reaches only what uses it:

| Role | Credential in | Used by | Can |
| --- | --- | --- | --- |
| Bootstrap superuser (`POSTGRES_USER`) | `postgres.env` | `postgres` itself; provisioning, through the container's socket | Everything. No Ekklesia service ever receives it. |
| Owner, `<POSTGRES_DB>_owner` | `migrations.env` | `migrations` (and `provision`, which only prints SQL) | Own the schema and everything of Core's in it: apply migrations, grant. For a module's migrations it acts as the owner of that module's tables |
| Runtime, `<POSTGRES_DB>_runtime` | `ekklesia.env` | `api`, `migrate` | Read and write data, through exactly the privileges Core's manifest lists. No DDL, ownership, `TRUNCATE`, or server access. Appends audit records through the definer function only. |
| Sealer, `<POSTGRES_DB>_sealer` | `audit.env` | `audit` | Seal the audit and record checkpoints: insert links, move the sealer's progress, call the re-baseline and the checkpoint functions. Reads no identity or module table. |
| Backup, `<POSTGRES_DB>_backup` | `backup.env` | backups (slice S6); `provision` hashes its password | Read every table, through one membership of `pg_read_all_data`, which it inherits and can never `SET ROLE` to. It can change no table: it owns nothing, holds no grant but `CONNECT`, cannot create temporary objects, use a sequence, or run a privileged routine, and does not bypass row-level security. Like every role that can connect, it can still take advisory locks, send notifications, and create large objects; Doctor counts any large object it owns. It cannot read large objects, which `pg_read_all_data` does not cover: Ekklesia stores none, and Doctor fails while one exists, because `pg_dump` as this role would fail rather than leave it out. `pg_dump` works as it otherwise. The API refuses to start with its credential in its environment, so neither the API nor a module can hold it. Needs PostgreSQL 16 or later. |
| Each module's own, `<POSTGRES_DB>_module_<module id>` | Made from the secret in `module-database.env`, by `api` when a module connects and by `provision` | that module's part of `api` | Read and write that module's own tables, and call the functions Core offers to modules in a transaction. No other module's table, none of Core's, no DDL, no ownership. At most ten connections. |

- **No Ekklesia role is a superuser.** None can create a database, a role, a schema, or a temporary
  table.
- **`migrations` holds the owner credential and nothing else.** It loads no module code; it reads
  installed modules' migration files only.
- **`api` and `migrate` load module code**, so they never hold the owner credential: the API refuses
  to start with `EKKLESIA_MIGRATION_DATABASE_URL` in its environment.
- **The audit is separated from the API (ADR 0084 P2 and P4).** The runtime role appends audit
  records only through a definer function, and cannot insert or change a record, a link, a
  checkpoint, or the sealer's progress, directly or through a function. The `audit` service seals and
  signs as the sealer role; the API does not seal. The checkpoint **signing key** is out of the API's
  reach too: only `audit` mounts it (next section). Doctor's `database.privileges`,
  `audit.privileges`, and `audit.worker` checks say so on every run. Anything holding the runtime
  credential can still append a forged record through the function (ADR 0080 §11).

### The audit signing key and the audit directory

The `audit` service is the security audit's worker ([security-audit.md](../docs/development/security-audit.md#checkpoints-and-the-signing-key)):
it seals the chain, checkpoints it, signs each checkpoint with an Ed25519 key, and keeps a checkpoint
file. It is the only service the key is mounted into; it loads no module code and reads `audit.env`,
which holds the sealer role's connection and nothing else. Its health check is its readiness: it is
unhealthy while sealing or checkpoints have stopped (a changed protection, a restore gap waiting for
an acknowledgement), however alive the process is. Before the first `up`, and when upgrading to a
release that has it **before running any `migrate` or `migrations` command** (`migrate` mounts the
audit directory, and does not start without it):

1. Install `audit.env` from `env/audit.env.example` (root-owned, mode 600), with the sealer role's
   `EKKLESIA_SEALER_DATABASE_URL` (from `gen-secrets.sh`) and the same TLS lines as `ekklesia.env`.
   On an installation not yet converted to the database roles, put the one role's `DATABASE_URL`
   there instead: the worker then runs in single-role mode, beside the API's own sealer.
2. Create the audit directory, writable by the image's user:
   `sudo install -d -o 1000 -g 1000 -m 755 /var/lib/ekklesia/audit`
3. Create the key, inside a container with no network, into a directory only `audit` mounts:
   `sudo sh scripts/create-audit-key.sh /etc/ekklesia/audit-key "$EKKLESIA_IMAGE"`
   It prints the key's fingerprint and an `ekklesia-audit-key-v1 …` line. **Write that line down and
   keep it off this server**: it is how a verifier later trusts this key without trusting the server.
4. `docker compose up -d`. Doctor's `audit.checkpoints` passes once the first checkpoint is made.

Move either directory with `EKKLESIA_AUDIT_KEY_HOST_DIR` and `EKKLESIA_AUDIT_HOST_DIR` in `deploy/.env`.
To run without a key, set `EKKLESIA_AUDIT_SIGNING_KEY_FILE=` (empty) there: checkpoints are then
unsigned, prove nothing against anyone who can write the database, and Doctor says so. A configured key
that is missing, readable by others, or otherwise unusable stops the service from starting; it never
signs nothing silently. Rotation, escrow, and compromise response are not implemented yet (ADR 0081
§9).

**Neither directory belongs in a database backup.** The audit directory holds the evidence a restored
database is checked against, and a copy restored with the database proves nothing about it. Back the
key up as its own item, kept apart, and keep anchors of your own off this server:
`docker compose run --rm migrate node core/dist/cli/audit-checkpoint.js --print` on paper, or an
export (below).
- **Modules are not isolated from one another.** Every installed module runs in the API's process,
  with its credentials. A module's own database login stops a mistake or an SQL injection in it at
  its own tables. It does not stop a module written to do harm, which can read the process's
  credentials. Install only modules you trust (ADR 0084 §3).

`scripts/provision-database.sh` creates and repairs the roles. Run it after `postgres` is up, from
this directory, with the same Compose files as every other command. It is one transaction and
idempotent: a fresh database, an existing installation, and one provisioned before all end in the
same state. It never alters the superuser and never runs a migration.

**Run it again whenever a module is added or removed,** before the migrations (ADR 0153). It makes the
login of each module in module storage, and closes the login of one that is no longer there: it can't
sign in, and has no password. It also gives every module's tables to a role of that module's, which can't
sign in and which its migrations run as. Only provisioning does any of this. `apply-migrations.js` refuses
and changes nothing (`MIGRATION_MODULE_ROLES_MISSING`) while the roles and module storage don't agree,
a module's tables belong to somebody else, or the role its migrations run as may do more than it should,
and the API does not start a module that has no login of its own. With the installer, none of this is yours to
do.

**The backup role** is provisioned when `backup.env` exists, which the provision service reads only
if it is there: that optional `env_file` entry needs **Docker Compose 2.24 or later** (`docker
compose version`), as every Compose command reads the file. Without it, provisioning creates no
backup role, and Doctor's `database.roles` warns. A backup role that already exists is never dropped:
provisioning without `backup.env` leaves its password as it is and brings it back to its read-only
shape. Doctor fails `database.roles` for a backup role with anything more than that: another
membership, a settable or grantable one, an attribute such as `BYPASSRLS`, anything it owns, a
default privilege, or anything the catalogs say it may do beyond reading, a module's privileged
routine included.

It refuses, and changes nothing, when:

- `EKKLESIA_MODULE_DATABASE_SECRET` is missing, or is not 64 lowercase hexadecimal digits;
- a role with one of the derived names exists that it did not create;
- schema `public` holds an object that belongs to neither Core nor an installed or retained module;
- anything grants privileges to a role Ekklesia does not manage.

It names what it found; move or remove it, then run the script again. A reporting role can be a
member of `pg_read_all_data` instead of holding grants.


### Dashboard mail's directory

The owner can set outbound email up in **Settings → Email** instead of in `ekklesia.env`
([ADR 0107](../docs/architecture/decisions/0107-dashboard-mail-settings.md)). Those settings, the
relay's password included, live in one host directory, never in the database:
`/var/lib/ekklesia/mail` (move it with `EKKLESIA_MAIL_HOST_DIR` in `deploy/.env`). Compose mounts it
writable into `api` and read-only into `migrate` (Doctor), and into nothing else. The server's own
`EKKLESIA_SMTP_*` settings, when `EKKLESIA_SMTP_HOST` is set, always take precedence, and Settings then
shows mail as managed on the server.

- **Prepare it before the first `up`,** owned by the image's user with mode 700:
  `sudo install -d -o 1000 -g 1000 -m 700 /var/lib/ekklesia/mail`. The installer does this itself.
- **On an upgrade that skipped that step,** Compose creates the directory empty and root-owned. The
  API still starts, with Dashboard mail off, and Doctor reports *Dashboard mail not set up*.
  Host-configured mail is unaffected. Prepare the directory as above, while it is empty, to offer
  Settings → Email.
- **Unsafe files stop the API.** The directory may hold only `mail.json`, `mail.json.pending` and
  `.mail.json.next`, each a regular file owned by uid 1000 with mode 600 and one link. Anything else,
  a link, or a wrong owner or mode on the directory once it holds a file, stops the API with a fixed
  line naming the fault; Doctor fails with the same code. Nothing changes the owner or mode of a
  directory that holds files, and neither should you without first checking what is in it: it may hold
  the relay's password.
- **A change is recorded before it is used.** Dashboard mail sends only settings whose change the
  security audit recorded as applied. After restoring the files and the database from different
  moments, the settings show as *unconfirmed* until the owner reviews and saves them. A change that
  could not be confirmed keeps Dashboard mail off until the owner discards it in Settings → Email.
- **Keep it out of shared or synced folders.** Only `mail.json` belongs in a backup.
- **One API process.** Dashboard mail supports one API process per directory, as this Compose file
  runs.
- **The relay can't be the installation itself.** A relay whose address is the database's, object
  storage's, or on one of their networks, or a loopback, link-local, multicast or reserved address,
  is refused before connecting. A relay on the local network or on this server, reached through the
  `egress` network's gateway, is allowed. These are application-level restrictions, not network
  isolation: anything on this server listening on every address is reachable through that gateway, so
  bind host services that shouldn't be to loopback, or firewall the bridge.

### Setup in the browser

One line on a server with nothing on it, and the rest on a phone or computer (ADR 0135):

```sh
curl -fsSL https://raw.githubusercontent.com/ZayinSoftware/Ekklesia/main/setup | sudo bash
```

It needs Ubuntu 22.04 or later, or Debian 12 or later, on a 64-bit PC or ARM server with 6 GB of
memory and 12 GB of free disk space. In turn, it:
- fetches `main` from GitHub, checks the server and its clock, and installs what is missing with
  `apt-get`: a few of the system's own packages, and Docker from Docker's own repository, whose
  signing key is `deploy/docker.asc`. It only ever adds packages. A Docker that is there is used, or
  the reason why it can't be is given;
- finds the newest release, verifies it and checks it out in `/opt/ekklesia/<version>`, with
  [`verify-release`](#before-a-first-install), before any of that release's code runs. Until there is a
  full release, that is the newest pre-release: it says "an early version", and gives the installer the
  `PRERELEASE=yes` that one needs;
- opens setup on UDP port 8443 of the church's network, and shows a QR code, a link and the pairing
  code for it.

Everything the page does goes through the installer below, with the answers the page collected
(`/var/lib/ekklesia-setup/answers`, root's alone). What each run said is in
`/var/lib/ekklesia-setup/logs`.

**Run the line again** before it is finished to get a new code, for another phone or computer. The one
before loses its access, and an installation under way goes on. A setup that was begun goes on with the
version it was begun with. After a restart of the server, setup comes back by itself for the phone or
computer that was paired. It closes when it is finished, after a day without use, or with
`sudo /opt/ekklesia/<version>/deploy/ekklesia-setup close`, which never touches an installation.

**From the Dashboard,** a platform owner can open setup on an installation that is there: *Set up
backups* on the Overview, or *Open setup* on **Settings → System**, with their password again. The
Dashboard then shows the link and its code. A systemd path unit of its own,
`ekklesia-<instance>-<id>-setup`, waits for that request, in `/var/lib/ekklesia/<instance>/setup`. The
installer's step `module-requests` makes it, so an installation made or upgraded in the terminal has it
too, and `discard` removes it. No person is at the server then, so it only runs what nobody but root can
have changed: the installer's own copy, which opens the release's setup from `/opt/ekklesia/<version>`
once it is verified, or for a development build its checkout, when that is root's alone. An installation
under other roots than `/etc/ekklesia` and `/var/lib/ekklesia` has none: setup doesn't look there. The
Dashboard asks for nothing else of the server, and setup still asks for the
password or the kit for what it does. Opened this way, it makes a new recovery kit with the old one
only: without that, run the line on the server.

**A web server, a tunnel or names you already have** stay yours. *We already have something* on the page
makes the installation's own side, shows what to add on yours, and goes on once this very installation
answers at both names, with certificates that devices trust. Where only the church's network reaches it,
a certificate from an authority of your own is one the server can't judge: the page says so, and opening
it shows. It changes nothing of yours and asks for no key that could:
- **Caddy or nginx on this server, or Caddy in Docker on it:** the installation is reached through
  [its own socket](#behind-a-proxy-on-this-host), by the group `ekklesia-web` that setup makes for it.
  Another kind of web server, or one on another machine, is set up in the terminal
  ([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)).
- **A Cloudflare tunnel you made:** [its token alone](#an-existing-cloudflare-tunnel).
- **Names on your network or VPN:** two names that lead to one address of this server, and to no other
  address, with certificates from
  [the installation's own site CA](#certificates-from-the-installations-own-site-ca).

**To move to a new server,** run the line again on the old one. On a server that has its installation,
the page offers *Move to a new server*, to a platform owner only: it asks for an owner's email and
password, or the recovery kit, each time. After five wrong tries it waits 15 minutes. It then
[takes the installation off that server](#moving-to-another-server), says when to go on with the new
one, and brings it back there if the move is cancelled. Once another server has taken over, the page
offers *Bring it back here* instead: [back from its newest backup](#bringing-it-back-to-a-server-it-left).

**On the new server, or after one is lost,** begin the same way as the first time. On the page,
choose *Restore a backup* and give it the recovery kit: the file, or the code typed from paper. The
page finds the backups where the kit says they are, shows from when the newest one is, and brings it
back, with the version that made it. An older one is a tap away, and so is another web address, chosen
as for a new installation: then everyone signs in again and every screen is paired again. While the old
server still runs, the page asks to turn it off first, or to agree that it stops once this one takes
over. The kit is never kept on the server, so the page asks for it again when the server restarts
before the backup is in place. What runs is a [takeover restore](#taking-over) and then `install`.

With `| sudo bash -s -- --development` it installs `main` itself, as a
[development build](#development-builds).

### The installer

`deploy/ekklesia-install` sets up a named instance of this deployment on one host, doing what the
rest of this section describes doing by hand (ADR 0102 §3). The manual procedure stays the reference
for what it does.

It installs one of two compositions, chosen by `COMPOSITION`:
- **a release** ([Release compositions](#release-compositions)), from a clean checkout of a published
  release's commit, its release authorization verified on GitHub before anything is made
  ([Before a first install](#before-a-first-install) says how to check it out, verified, from `main`);
- **a development build** of a development line's checkout
  ([Development builds](#development-builds)), never presented as a release.

It also sets up first use (ADR 0102 §8): the password breach check, the first modules, and the
initial owner ([First use](#first-use-the-initial-owner-the-breach-check-and-first-modules)), and
how browsers reach the installation ([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)):
no proxy yet, publishing nothing, a reverse proxy you already run, on this host or
[on another machine](#a-proxy-on-another-machine), or a Cloudflare Tunnel you already made
([An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel)). Of backups, it sets up the
destination, an encrypted share ([The backup destination](#the-backup-destination)), and the backup
service and its repositories there ([The backup service](#the-backup-service)), makes a backup
on demand ([The backup job](#the-backup-job)), runs one every night
([The nightly backup](#the-nightly-backup)), and checks each week that the newest restores
([The weekly restore check](#the-weekly-restore-check)). It upgrades the installation to a newer
release, from a restore point, once you have read its plan and confirmed it
([Upgrading with the installer](#upgrading-with-the-installer)), and rolls back an upgrade that has
not ended ([Rolling an upgrade back](#rolling-an-upgrade-back)). It replaces the credentials it
generated ([Replacing credentials](#replacing-credentials)). And it is what changes modules
when the owner asks for it in the Dashboard
([Modules from the Dashboard](#modules-from-the-dashboard)).

```sh
sudo deploy/ekklesia-install install --answers answers.env               # asks for the owner's password
printf '%s' "$PASSWORD" | sudo deploy/ekklesia-install install --answers answers.env  # unattended
sudo deploy/ekklesia-install status --instance main
sudo deploy/ekklesia-install upgrade --plan --instance main   # what an upgrade would do; changes nothing
sudo deploy/ekklesia-install upgrade --instance main          # the plan, your confirmation, then the upgrade
sudo deploy/ekklesia-install configure --instance main --password-breach-check off
sudo deploy/ekklesia-install confirm storage-encryption --instance main --location data \
  --by "A. Operator" --how "Encryption at rest shown on in the hypervisor's console"
sudo deploy/ekklesia-install confirm backup-storage --instance main --protection redundancy \
  --state confirmed --by "A. Operator" --note "Two disks, mirrored"
sudo deploy/ekklesia-install maintenance certificates --instance main   # the daily task
sudo deploy/ekklesia-install maintenance modules --instance main        # what the Dashboard asked for
sudo deploy/ekklesia-install ca-rotate --instance main   # attended; see Internal certificates
sudo deploy/ekklesia-install rotate --instance main      # new credentials; see Replacing credentials
sudo deploy/ekklesia-install discard --instance main     # asks you to type the name
sudo deploy/ekklesia-install tunnel-remove --instance main             # PROXY=tunnel: close it here
sudo deploy/ekklesia-install tunnel-provision --answers provision.env  # PROXY=tunnel: a new token
sudo deploy/ekklesia-install tunnel-remove --answers remove.env        # TUNNEL=managed: at Cloudflare too
sudo deploy/ekklesia-install proxy-client issue --instance main --name edge1 --csr edge1.csr  # PROXY_LISTEN
sudo deploy/ekklesia-install proxy-client verify-source --instance main  # attended, from other machines
sudo deploy/ekklesia-install verify-client-addresses --instance main     # PROXY=caddy: attended, likewise
```

An install that leaves the installation healthy but its initial owner pending, because no password
was given, **exits 3**. A later run resumes from there.

It runs as root on the Docker host, and needs:
- Docker, with Compose 2.24 or later and the buildx plugin;
- OpenSSL;
- git;
- tar, timeout and flock;
- with a proxy (`PROXY=existing` or `PROXY=other`), iproute2: `ip`, and `ss` for `PROXY=other` with
  `PRIVATE=yes`;
- with a backup share (`BACKUP_SHARE`), systemd and cifs-utils. The backup service's images
  (`restic/rest-server`, `restic/restic`, pinned in `deploy/compose.backup.yaml`) are pulled.

Run it from a clean git checkout. A checkout with uncommitted changes is refused.

#### Before a first install

The installer is itself release code, so a release's own installer cannot vouch for that release (ADR
0108 §18). A first install starts from `main` instead. Clone `main` from GitHub, and let its installer
verify the release and check it out: `verify-release` verifies the release exactly as `install` does,
with the same pinned verifier, identity and checks, before any of the release's code is on the host.
Only then does it clone the release's tag into a new directory, at the commit it verified. Run the
install from that checkout, which verifies everything again.

**The trust root is `main` on GitHub,** as GitHub serves it over verified HTTPS: its installer, the
verifier's pin and the signer's numeric repository and owner IDs in
`deploy/scripts/release-authorization.mjs`, and the Node image `deploy/Dockerfile` pins. Nothing from
the release is trusted until that installer has verified it.

Every release so far is a pre-release, which needs `PRERELEASE=yes` in your answers file. Run this
beside that file, outside any checkout:

```sh
bash -euo pipefail <<'SCRIPT'
V=0.2.12                                   # the release to install
main="$(mktemp -d)"
# main, from GitHub over HTTPS only, following no redirect, with this host's Git configuration ignored.
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git -c http.followRedirects=false \
  -c protocol.allow=never -c protocol.https.allow=always \
  clone --quiet --depth 1 --branch main https://github.com/ZayinSoftware/Ekklesia.git "$main"
sudo "$main/deploy/ekklesia-install" verify-release --release "$V" --into "$PWD/ekklesia-$V" \
  --answers "$PWD/answers.env" </dev/null
SCRIPT
```

The block must succeed, and print `Release <version> verified:` and `Checked out at`. Otherwise stop,
install nothing, and report it. A refusal says why, leaves no checkout behind, and never says the
release verified. Another release repository, CA file or configuration root needs its answer in that
file too, as your install will. A full release needs no answers file here.
`verify-release` reads and keeps nothing of any installation. Its verifier and trust state are its
own, from the pinned verifier's embedded trust root, and are removed when it ends. Like the installer,
it needs root, Docker and git.

Then install from the checkout it made:

```sh
sudo "ekklesia-0.2.12/deploy/ekklesia-install" install --answers answers.env
```

The image is built locally from exactly that commit: an archive of it, never the working tree, so
nothing ignored or uncommitted can reach it. It is labelled with the commit. The build runs in a
buildx builder whose container carries `BUILD_CPUS` and `BUILD_MEMORY` (owner decision B1). Docker's
own builder could not enforce either. The builder:
- **has no swap** (#68): `BUILD_MEMORY` is all the memory a build has, and nothing beyond it is
  paged out to the host's disk. The host's own swap is left as it is. Before anything is built, the installer
  reads the limits back from the builder's own cgroup (v2, or v1's memory and CPU controllers) and
  stops unless the kernel applies exactly `BUILD_MEMORY`, no swap, and `BUILD_CPUS`. A host whose
  Docker cannot limit a container's swap (`docker info` reports no swap limit support) is refused
  before a builder is made, even if it has no swap today: turn on the kernel's swap accounting.
- is named `BUILDER` (`ekklesia-install` by default). It is shared by the instances under one
  configuration root (`ETC_ROOT`), so its build cache is too.
- **has a lock,** `<ETC_ROOT>/.builder.<name>.lock`. A run takes it before it creates or replaces
  the builder and holds it to the end of the build. Another installation's run then waits, for up to
  20 minutes, and never replaces or removes a builder in use. A waiting run says so.
  - **The build itself holds it too.** An installer interrupted mid-build leaves its build running,
    and the builder locked, until that build ends. Only then may another installation replace it.
  - **The instance's own lock is freed at once,** so the interrupted instance can be run again.
- carries a mark naming its configuration root, and is used only by that root's installations, so
  its lock covers every installation that can use it. Refused, so never adopted:
  - a builder of that name without the mark;
  - one marked for another root;
  - its build cache (the volume `buildx_buildkit_<name>0_state`) without its builder. Remove that
    volume with `docker volume rm` if it isn't needed. A run interrupted while it replaced the
    builder can leave one.
- is replaced if its container's limits differ from the answers (its cache goes with it). A builder
  made before #68 has as much swap again as its memory, so the next build replaces it, once;
- is created only after the composition has been verified;
- is kept by `discard`, like the image. Remove it when nothing needs its cache. The installer keeps
  its builders in a buildx configuration of its own, `<ETC_ROOT>/.buildx`, so a plain
  `docker buildx rm <name>` looks in your own configuration and finds nothing (#176). Remove it there,
  under the builder's lock, so it is never removed during an installation's build:

  ```sh
  sudo flock -n /etc/ekklesia/.builder.ekklesia-install.lock \
    env BUILDX_CONFIG=/etc/ekklesia/.buildx docker buildx rm ekklesia-install
  ```

  That is the default `ETC_ROOT` (`/etc/ekklesia`) and `BUILDER` (`ekklesia-install`): put yours in
  both paths and the name. If an installation is using the builder, `flock` refuses at once and
  nothing is removed; run it again once that build is done. Removing the builder also removes its
  cache volume, so the next build starts cold.

A build that runs out of memory is reported as such: raise `BUILD_MEMORY`. With no swap, it ends when
the kernel stops a build process for memory, instead of paging to disk first. A cold build measured a
peak of about 3.7 GiB within 4G.

Building needs the network: the Docker registry for the base and BuildKit images, and the npm registry
for packages. The buildx client fetches registry tokens itself, so the installer needs the network
too, not only the daemon. Published images, loaded instead of built, may come later; verifying the
composition is kept apart from getting its image so that they can.

**Preflight** also checks the free space: 1 GiB for each of the two roots, and in Docker's own storage
8 GiB before the first build and 2 GiB after it. Docker's storage is measured where the daemon keeps
it (`docker info`'s root directory), through a short-lived container of the pinned PostgreSQL image.

**Its environment.** It keeps only what says how to reach Docker and the terminal (`PATH`, `HOME`,
`DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG` and the like), and drops every other variable before
it runs anything. Compose would otherwise read settings such as `EKKLESIA_ENV_DIR`, `EKKLESIA_IMAGE`
or `COMPOSE_PROJECT_NAME` from the shell before the instance's own `compose.env`, so a shell set up
for another installation could point this one at that installation's files.

**Answers.** Each is asked on a terminal, or read from an answers file of `NAME=value` lines. The file
is read, never sourced, and every value must match its question's pattern, so no answer can hold a
secret.

| Answer | Meaning | Default |
| --- | --- | --- |
| `INSTANCE` | The instance's name: its Compose project is `ekklesia-<name>`, its directories `<ETC_ROOT>/<name>` and `<STATE_ROOT>/<name>` | asked |
| `HOSTNAME`, `STORAGE_HOSTNAME` | The installation's host name, which is the API's and, unless `ORIGINS=split`, the Dashboard's; and object storage's own. Each must be this installation's alone under the root. An install run never changes them | asked |
| `PROXY` | How browsers reach it: `none`, nothing published; `existing`, a reverse proxy you already run in Docker; `other`, a reverse proxy on this host, through the installation's own routing service ([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)); `tunnel`, a Cloudflare Tunnel ([An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel)); or `caddy`, the installation's own proxy, with certificates it obtains itself ([The managed proxy](#the-managed-proxy)). Recorded | `none` |
| `TUNNEL` | With `PROXY=tunnel`: `existing`, a tunnel you made in Cloudflare's dashboard; or `managed`, one the installer makes through Cloudflare's API ([A tunnel the installer makes](#a-tunnel-the-installer-makes)). Recorded | asked with `tunnel` |
| `TUNNEL_TOKEN_FILE` | With `PROXY=tunnel`: the path of a file holding the tunnel's connector token, root's, mode 600 or stricter, with one link, named directly (not through a link). Needed at the first install, and by `tunnel-provision`; a later install run needs none, and refuses another token. The installer copies it and never deletes your file | asked at the first install with `tunnel` |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` | With `TUNNEL=managed`: your Cloudflare account's id, and the id of the zone that holds every one of the installation's host names, 32 hexadecimal characters each, as Cloudflare's dashboard shows them. Given, never discovered. Recorded; an install run never changes them | asked with `managed` |
| `CLOUDFLARE_API_TOKEN_FILE` | With `TUNNEL=managed`: the path of a file holding Cloudflare's administrative token, checked as `TUNNEL_TOKEN_FILE` is. Read for the run alone, never kept: needed by every run that changes something at Cloudflare. A run without it makes no remote call | none |
| `LEAVE_CLOUDFLARE_RESOURCES` | For `discard` alone, with `TUNNEL=managed`: the tunnel's name, as discard lists it, to discard the installation while what it made at Cloudflare stays there, recorded in a cleanup record first ([A tunnel the installer makes](#a-tunnel-the-installer-makes)). Refused by every other command. Never kept | none |
| `ORIGINS` | `same`, or `split`: the Dashboard on an origin of its own, `DASHBOARD_HOSTNAME` ([Split Dashboard and API origins](#split-dashboard-and-api-origins)). Recorded | `same` |
| `DASHBOARD_HOSTNAME` | The Dashboard's own host name, with `ORIGINS=split` only. Recorded | asked with `split` |
| `PRIVATE` | `yes`: served on private networks only, and verified to be. `no`: public, which `PUBLIC_HOSTNAMES` must authorize. A tunnel is always public: `PROXY=tunnel` needs `no`. A new installation of a release has to be `yes` for now ([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)). Recorded | `yes` |
| `PUBLIC_HOSTNAMES` | For a public path only: exactly the installation's host names, separated by spaces. Checked on every run | none |
| `PROXY_CA_FILE` | With `PROXY=existing`: a PEM file of the CA your proxy's certificate chains to, only if that is a private CA, for the readiness check. Verification stays on | the system's CAs |
| `PROXY_GROUP` | With `PROXY=other`: the group, by name or number, whose members may open the installation's routing socket. Every member is trusted to name the client ([Behind a proxy on this host](#behind-a-proxy-on-this-host)). Recorded as its number; not root's group | asked with `other` |
| `PROXY_PORTS` | With `PROXY=other`: the ports your proxy listens on besides 80 and 443, separated by spaces, for private mode's check. Recorded; a run that gives it replaces the list | none |
| `PROXY_LISTEN` | With `PROXY=other`, for reverse proxies on other machines: `<IPv4 address>:<port>`, an address of this host's own, where the installation's one published listener answers ([A proxy on another machine](#a-proxy-on-another-machine)). With `PRIVATE=yes`, a private address. IPv6 is deferred. Recorded; an install run never changes it | none |
| `CERTIFICATES` | With `PROXY=caddy`: how its certificates are obtained, chosen explicitly. `http-01`: from Let's Encrypt, which reaches this host on port 80, so public only (`PRIVATE=no`). `dns-01`: from Let's Encrypt, through a TXT record the DNS provider's API writes, public or private ([Certificates through DNS-01](#certificates-through-dns-01)). `private-ca`: from the installation's own site CA, which each device trusts once, private only (`PRIVATE=yes`) ([Certificates from the installation's own site CA](#certificates-from-the-installations-own-site-ca)). Recorded; an install run never changes it | asked with `caddy` |
| `ANNOUNCE` | With `CERTIFICATES=private-ca`: `yes` makes this server answer for its own host names on its own network, so that they need no DNS. Each is then one word and `.local`, such as `church.local` ([Names on your own network](#names-on-your-own-network)). Recorded; an install run never changes it | `no` |
| `DNS_PROVIDER` | With `CERTIFICATES=dns-01`: the DNS provider whose API answers the challenges. `cloudflare`, the one reviewed. Recorded | asked with `dns-01` |
| `DNS_TOKEN_FILE` | With `CERTIFICATES=dns-01`: a file, root's and mode 600, holding the provider's API token alone on one line. Stored as a copy; a run that gives another replaces it. Never deleted by the installer | asked while none is stored |
| `DNS_CHALLENGE_DOMAIN` | With `CERTIFICATES=dns-01`, optional: a zone of its own where the challenges are answered, each host name's `_acme-challenge` a CNAME into it. Recorded with the first install; an install run never moves it | none |
| `LISTEN_ADDRESS` | With `PROXY=caddy`: the one IPv4 address of this host's own it listens on, TCP ports 80 and 443. Never `0.0.0.0` or a host name, never in a Docker network; with `PRIVATE=yes`, a private one. A private address is allowed with `PRIVATE=no`, for a host behind its router's port forwarding. IPv6 is deferred. Recorded; an install run never changes it | asked with `caddy` |
| `PROXY_CLIENTS` | With `PROXY_LISTEN`: those proxies' own IPv4 addresses, separated by commas, at most 16. Exact addresses only: never this host's, a Docker network's or a gateway's, nor a loopback, link-local, multicast or broadcast one. Recorded; an install run never changes it | asked with `PROXY_LISTEN` |
| `ETC_ROOT`, `STATE_ROOT` | Where the instances' directories go | `/etc/ekklesia`, `/var/lib/ekklesia` |
| `CONFIRM_MIGRATIONS` | `yes` applies the migration plan it has just shown; `no` stops there. Without it, it asks. | asked |
| `COMPOSITION` | `release` or `development`. An existing installation keeps its own; it never changes kind. | asked for a new installation |
| `RELEASE` | The release to install, such as `0.3.0` (a release composition only) | asked |
| `PRERELEASE` | `yes` to install a release whose signed release manifest classifies it as a prerelease. GitHub's editable flag is never read | `no` |
| `RELEASE_REPOSITORY` | The release repository on GitHub, exactly `https://github.com/<owner>/<repository>`: no other server is trusted. Part of the composition: never changed by a re-run | `https://github.com/ZayinSoftware/Ekklesia`, or the recorded one |
| `RELEASE_CA_FILE` | A PEM file of the CAs that sign GitHub's certificates, only where a private CA re-signs them (an inspecting proxy). Validation stays on: these CAs replace the system's, for GitHub alone, and for fetching the pinned verifier | the system's CAs |
| `BUILDER`, `BUILD_CPUS`, `BUILD_MEMORY` | The image builder's name and limits | `ekklesia-install`, `2`, `4G` |
| `OWNER_EMAIL` | The address the initial owner is bootstrapped with. Recorded as the bootstrap's setting, which an install run keeps; it places no restriction on the owner's Account email afterwards. `later` leaves the `owner` step pending until a run is given an address, which is recorded once its account exists | asked |
| `PASSWORD_BREACH_CHECK` | `off`, `haveibeenpwned`, or your range server's `https://` address ([The password breach check](#the-password-breach-check-optional)). Recorded; an install run never changes it, `configure` does | asked on a terminal, after saying what it sends; otherwise `off` |
| `MODULE_1` to `MODULE_9` | A first module's pin: `<id> <version> <target> <repository on GitHub, https://github.com/<owner>/<repository>> <SHA-256 of the package>`, and `prerelease` to accept one its signed release manifest classifies as a prerelease. Recorded once installed; from then on modules are added and removed in the Dashboard, and a pin in an install's answers is ignored | none |
| `MODULE_CA_FILE` | A PEM file of the CAs that sign GitHub's certificates, only where a private CA re-signs them, for the modules' releases. Validation stays on | the system's CAs |
| `LIMIT_<SERVICE>_CPUS`, `LIMIT_<SERVICE>_MEMORY` | One service's limits, such as `LIMIT_OBJECT_STORAGE_MEMORY=1G` ([below](#resource-limits)) | the defaults |
| `BACKUP_SHARE` | `later`, or the SMB 3 share backups go to, such as `//nas.example.org/backups` ([The backup destination](#the-backup-destination)). Recorded once mounted; an install run never changes it | `later` |
| `BACKUP_SHARE_CREDENTIALS` | With a share: the path of a file holding the share's own account, `username=`, `password=` and optionally `domain=` lines, root's alone (mode 600 or 400). Copied once; never shown | asked with a share |
| `BACKUP_COMPUTER` | With a share: this computer's name in the backup repositories' paths, such as `church-server`: lowercase letters, digits and single hyphens, at most 40, starting with a letter, not ending in `-anchors` or `-keys` ([The backup service](#the-backup-service)). Recorded with the repositories; an install run never changes it | asked with a share |
| `BACKUP_TIME` | With a share: when the nightly backup runs, `HH:MM` in 24 hours, in this host's local time ([The nightly backup](#the-nightly-backup)). Recorded; a later install run may change it | `02:30` |
| `BACKUP_CHECK` | With a share: when the weekly restore check runs, a day (`mon` to `sun`) and `HH:MM`, in this host's local time ([The weekly restore check](#the-weekly-restore-check)). Recorded; a later install run may change it | `sun 04:30` |
| `BACKUP_WARN_HOURS` | With a share: how old, in hours, the last successful backup may be before Doctor's `backup.recent` warns, 25 to 168. Recorded; a later install run may change it | `26` |
| `BACKUP_KEEP_DAILY` | With a share: for how many of the latest days with a backup an attended prune keeps the newest run, 1 to 400, in this host's local calendar ([Pruning](#pruning)). Recorded; a later install run may change it | `14` |
| `BACKUP_KEEP_WEEKLY` | With a share: the same for the latest weeks (ISO weeks, Monday to Sunday), 0 to 520 | `8` |
| `BACKUP_KEEP_MONTHLY` | With a share: the same for the latest months, 0 to 240 | `12` |
| `BACKUP_KEEP_UPGRADE_DAYS` | With a share: for how many days an attended prune keeps every upgrade's restore point, whatever else it removes, 0 to 3650 | `365` |
| `RESTORE_SHARE` | A restore only: the SMB 3 share the backups are on ([Planning a restore](#planning-a-restore)). In place, the instance's own, which it may repeat but never change | asked; in place, the recorded one |
| `RESTORE_SHARE_CREDENTIALS` | A restore only: the path of a file holding an account on that share, in `BACKUP_SHARE_CREDENTIALS`'s form, root's alone: the storage's read-only account where it has one | asked; in place, the instance's own copy |
| `RESTORE_COMPUTER` | A restore only: the name the backups were made under (the backed-up installation's `BACKUP_COMPUTER`). In place, the instance's own | asked; in place, the recorded one |
| `RECOVERY_OWNER_EMAIL` | Taking a compromise recovery over only: the address the platform owner signs in with now, whose password is set at the terminal ([Recovering from a compromise](#recovering-from-a-compromise)). It may differ from `OWNER_EMAIL`, which stays the bootstrap's record. Never kept | asked at the terminal, Enter for `OWNER_EMAIL` |

**What it does,** in this order. Each step is checked, done, and verified:

| Step | What | By hand |
| --- | --- | --- |
| `directories` | The instance's two directories, each created under a temporary name with its marker and then renamed | [First boot](#first-boot) 4–5 |
| (before any step) | The composition: for a release, its release authorization, tag, branch and history, verified on GitHub; for either, compared with the one recorded. Each first module's release, verified the same way, and its package fetched. The networking answers, and every host name against the root's other installations | — |
| (after `directories`) | The host names claimed under the root's lock, with the networking answers, in `<ETC_ROOT>/<instance>/network` | — |
| `image` | Built from an archive of the commit in the limited builder, labelled `org.ekklesia.build=<release or development>`, its commit and, for a release, its version; tagged `ekklesia-<instance>:<release or development>-<id>` | [Building](#building) |
| `modules` | The pinned first modules: each package's release authorization and SHA-256 (checked before anything was made), then the image's own verifier, then its identity from its own files, then installed into module storage. None pinned, nothing | [Installed modules](#installed-modules) |
| `tls` | `init-tls.sh`, then any server certificate that is due renewed ([Internal certificates](#internal-certificates)) | First boot 2 |
| `secrets` | `gen-secrets.sh`, run once: all seven env files, `backup.env` included, written together and put in place with one rename. On an installation from before `module-database.env`, that file alone is made, and provisioning runs again | First boot 3–4 |
| `audit-key` | `create-audit-key.sh`. It prints the public key line to keep off the server. | [The audit signing key](#the-audit-signing-key-and-the-audit-directory) |
| `compose` | A copy of `compose.yaml` and `postgres/pg_hba.conf`, the instance's `compose.env`, and `resources.yaml`: the limits, and labels naming the installation | `deploy/.env` |
| `data-services` | Starts `postgres` and `object-storage` | First boot 7 |
| `cluster-isolation` | `isolate-cluster.sh` | (installer only, below) |
| `provision` | `provision-database.sh`, each installed module's own login included, then checks the backup role exists | First boot 7 |
| `migrations` | Plans, shows the plan, asks, applies | First boot 7 |
| `superuser-password` | `remove-superuser-password.sh`, then removes `POSTGRES_PASSWORD` from `postgres.env` and recreates `postgres` | (installer only, below) |
| `services` | Starts everything | First boot 8 |
| `ingress` | Nothing of the installation publishes a port or uses the host's network, but for the managed proxy's ports and `ANNOUNCE=yes`'s one container: checked on every run. With `PROXY=existing`, your proxy's routes and the installation CA, in `<ETC_ROOT>/<instance>/routes/`. With `PROXY=other`, the routing endpoint's directory and socket, checked on every run. With `PROXY_LISTEN`, that one binding alone is published, and its listener's container is made with its gate closed; any other binding closes it | [Networking](#networking-a-proxy-host-names-of-their-own-and-exposure) |
| `tunnel` | With `PROXY=tunnel`: the connector token stored, the tunnel's journal and host binding, the exposure gate's configuration, and the routing service's tunnel listener checked from the gate. With `TUNNEL=existing`, prints your routes' origin settings, and nothing is opened. With `TUNNEL=managed`, first makes the tunnel at Cloudflare with its routes closed and fetches its connector token, then lets the connector connect: nothing is public. With any other `PROXY`, nothing | [An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel), [A tunnel the installer makes](#a-tunnel-the-installer-makes) |
| (before `doctor`) | The storage under each location inspected for encryption, and the installation report written: reported, never required ([Storage encryption](#storage-encryption)) | `storage-encryption.sh` |
| `backup-destination` | With `BACKUP_SHARE` a share: its mount, a systemd unit, mounted over SMB 3 with encryption required by the client and read back from the live mount; then the destination is recorded. With `later`, nothing | [The backup destination](#the-backup-destination) |
| `backup-service` | With a share: the backup service, restic's REST server in its own Compose project, append-only, TLS from its own CA, no published port, storing on the share; its credentials made once. Never started unless the share is mounted encrypted | [The backup service](#the-backup-service) |
| `backup-repositories` | With a share: the data and anchors repositories, made once and recorded by their identifiers. A repository there that this installation's key doesn't open is never touched | [The backup service](#the-backup-service) |
| `backup-job` | With a share: what the backup job needs. Object storage's read-only backup identity (`Read` and `List`), made once and given to object storage in a file of its own, restic's binary copied out of its pinned image, and the Compose overlay that starts object storage with the identity and defines the export. With `later`, nothing, and object storage is left as it is | [The backup job](#the-backup-job) |
| `backup-schedule` | With a share: the nightly backup's systemd timer and service, the path unit that starts the same service when an owner presses **Back up now** ([Back up now](#back-up-now)), and the off-host anchors' own pair ([Off-host anchors](#off-host-anchors)), each written once this installation's claim names them, enabled, and checked to load from its files alone; `BACKUP_TIME`, `BACKUP_WARN_HOURS`, `BACKUP_CHECK` and the retention (`BACKUP_KEEP_*`) recorded. A unit by those names that this installation did not write is never changed. With `later`, its own units removed | [The nightly backup](#the-nightly-backup) |
| `module-requests` | What adds, updates and removes modules when the owner asks in the Dashboard: a systemd path unit, a timer and their service, written once this installation's claim names them, enabled, and checked to load from its files alone. A unit by those names that this installation did not write is never changed. On a host without systemd, nothing, and the Dashboard says modules can't be added there. With them, the pair that opens [the guided setup](#setup-in-the-browser) for an owner, and for a release the two pairs that get an update ready and make it | [Modules from the Dashboard](#modules-from-the-dashboard), [Updating from the Dashboard](#updating-from-the-dashboard) |
| `doctor` | `doctor.js --require database.roles,database.privileges,database.owner-rights,audit.privileges,audit.worker`: each of those checks must pass | First boot 9 |
| `owner` | `create-initial-owner.js` for `OWNER_EMAIL`, only after Doctor's checks passed, the password from the terminal or standard input. Pending, with exit status 3, when none was given | [The initial owner](#the-initial-owner) |
| `backup-recovery` | With a share, at a terminal: the recovery kit, shown on the terminal alone and its code typed back, the recovery keys it gives, and the keys repository holding the audit signing key. Pending, with exit status 3, without a terminal; with `later`, nothing | [The recovery kit](#the-recovery-kit) |
| `publish` | With `PROXY=tunnel`, last, and only once Doctor's checks passed and the owner exists: the clearance that opens the tunnel's path, then a bounded wait for the connector's token and local readiness through the gate. With `TUNNEL=managed`, whose path opened at `tunnel`, the routes and DNS records at Cloudflare instead, with the administrative token. Never removes a fence. Skipped while the owner is pending. With `PROXY_LISTEN`, last and under the same conditions: the listener for proxies on other machines opens, once its attended check has passed ([A proxy on another machine](#a-proxy-on-another-machine)). With any other `PROXY`, nothing | [An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel), [A tunnel the installer makes](#a-tunnel-the-installer-makes) |

**Re-runs and interruptions.** Run it again after any failure or interruption:
- A step already done is verified again. One whose inputs changed, such as a limit, is done again.
- A lock stops two runs of one instance at once. No child process inherits it, so a run killed
  midway, even while Compose is still starting services, can be re-run at once.
- Every file is written under a temporary name, synced, and renamed.
- **A power cut can leave Docker with half of an image,** which it takes for a whole one. The run after
  one downloads again what the one before was without when it began, unless a container uses it, and
  builds again what wasn't recorded as done, in a new builder. The layers those images
  were cut off with go first, by what Docker says each layer is for: containerd keeps them for 8 hours
  otherwise, and the next download would build on them. What was there before stays, and so does all
  that others download or build on this server, unfinished or not.
- **It never makes again what it has committed.** Each of these is refused once it exists:
  - **Credentials.** They are generated once, as a set, in a staging directory. The installer records
    the set's digest, and then puts it in place with one rename. If it was interrupted before the
    record, it starts again. If it was interrupted after the record, it finishes the rename. Once
    recorded, a lost file or a lost `env/` directory is refused: restore it, or discard the instance
    and install again. A new credential would no longer match the database's roles, object storage,
    or the other files.
  - **The TLS material.** A new CA would no longer match the one the settings and services trust.
  - **The audit signing key.** Checkpoints signed with it would no longer verify.
  - **The two data volumes,** the database's and object storage's, once the data services have
    started. Before Compose starts anything, both must exist: otherwise it would quietly create an
    empty one in its place.
- **The commit it was built from is recorded** (`<ETC_ROOT>/<instance>/composition`) before the first
  build. A checkout at any other commit is refused, even when the image itself is gone: the image is
  rebuilt only from that commit. Changing a host name is refused too. Either is an upgrade, which
  this release does not do.

**It never adopts anything.** It refuses a directory, Compose project, volume or network it didn't
create, the backup service's own project (`ekklesia-<instance>_backup`) included. It labels
everything it creates with the installation's id (`org.ekklesia.install.id`), and checks that label
on every later run. Several instances can share a host. Each has its own
PostgreSQL cluster.

**What differs from an installation made by hand:**
- **The cluster is dedicated, and isolated.** PUBLIC's `CONNECT` on the cluster's `postgres` and
  `template1` databases is revoked (`isolate-cluster.sh`). The installation's roles connect only to
  its own database, so the backup role's `pg_read_all_data` reaches nothing else. This is never done
  to an installation the installer didn't create: on a shared cluster, another application may rely
  on it.
- **The superuser has no network password** (ADR 0102 §6, database trust boundaries §10.4). Only the
  `postgres` container's socket reaches it. [Recovery mode](#recovery-mode) says how to give it a
  temporary one, and how to remove it again.
- **The backup credential is mandatory.** `backup.env` always exists, the backup role is
  provisioned, and an installation without either is refused.
- **Every service has CPU and memory limits.**

#### Resource limits

The base `compose.yaml` sets no limit. The installer gives every service one (ADR 0102 §3, owner
decision B5), in `resources.yaml`.

The defaults are deliberately modest. Raise any of them with its answer. A service that reaches its
memory limit is stopped by the kernel: `docker inspect` shows `"OOMKilled": true`, and Compose
restarts it.

| Service | CPUs | Memory | Peak measured |
| --- | --- | --- | --- |
| `api` | 1.0 | 768M | 147 MiB |
| `audit` | 0.5 | 256M | 48 MiB |
| `postgres` | 1.0 | 1G | 66 MiB |
| `object-storage` | 1.0 | 512M | 146 MiB |
| `migrate` (operator commands) | 1.0 | 768M | 105 MiB, running Doctor |
| `migrations` (one-shot) | 1.0 | 512M | 52 MiB, planning |
| `provision` (one-shot) | 0.5 | 256M | 50 MiB, printing the provisioning SQL |

The peaks are the higher of two runs of the installer's test (`pnpm test:installer`), on a fresh
installation, after installing and running Doctor. That is a light load: measure yours under real
use, with
`docker exec <container> cat /sys/fs/cgroup/memory.peak`.

#### Its files

```text
<ETC_ROOT>/<instance>/        root, 700
  .ekklesia-installation      the marker: instance name and installation id
  env/                        the seven env files, root, 600
  tls/  audit-key/            as init-tls.sh and create-audit-key.sh make them
  compose/                    the copy of compose.yaml and postgres/pg_hba.conf
  compose.env  resources.yaml Compose's settings, and the limits and labels
  composition                 the commit it is a development build of
  answers  installed-with     the last finished install run's answers, and its installer, root, 600
                              (Upgrading with the installer)
  storage-encryption.verifications   recorded independent verifications, root, 600, when any
  modules                     which modules are installed: each one's pin and its package's identity
  module-requests/            what changes modules for the Dashboard: its copy of the
                              installed revision's deploy directory, and its claim on its units
<STATE_ROOT>/<instance>/      root, 700
  .ekklesia-installation
  installation.json           the record: paths, composition, limits, storage encryption, steps,
                              history; no secret
  storage-encryption.inspection      the last inspection, and when, root, 600
  storage-encryption.pending         only while the report is being changed, root, 600
  report/installation-report.json    what Doctor and Settings → System read, root, 644; mounted
                                     read-only into migrate and api (ADR 0130)
  steps/  logs/               what is done, and each step's output
  modules/  audit/            module storage, and the audit directory
  module-requests/asked/      what the Dashboard asks for: empty files, the API's to write
  module-requests/told/       what was found and done, root's to write, the API's to read
  backup-requests/asked/      "Back up now": an empty file for each request, the API's to write
  backup-requests/told/       that one waits, or why there is none, root's to write, the API's to read
  module-offers/              each module's newest release that suits, checked, root, 700
  module-access/              the access that comes back with a module that was removed, root, 700
  modules-left/               what an update left behind until the module has its own, root, 700
  module-back/                the version a module's last update replaced, while an owner can go
                              back to it, root, 700
  module-change.journal       only while a module is being installed, updated or removed: its journal,
  module-change/              root, 600, and what it needs to finish or to put everything back
  history                     each install and upgrade, and when, root, 600
  releases/<version>/         the checkout of the release it was upgraded to: its installer from then
                              on, root, 700 (Upgrading with the installer)
  upgrade  upgrade.answers    only while an upgrade is under way: its journal, and the answers file
                              it was given, root, 600
```

`status` prints the Compose command for running anything by hand: always pass all of its arguments.

#### Storage encryption

Every install run checks, on this host, whether the storage under each location that holds the
installation's data is encrypted (ADR 0102 §16). It runs just before Doctor. **It is reported, never
required:** nothing about it stops an install, and no installation is required to have it. (The
maintainer's own deployment does require it, as that deployment's gate, checked from a fresh report
at its exit proof: 0102 decision C1.)

| Location | What it covers |
| --- | --- |
| `docker` | Docker's data root, and the database's and object storage's volumes wherever they are |
| `configuration` | `<ETC_ROOT>/<instance>`: every secret, and the TLS keys |
| `data` | `<STATE_ROOT>/<instance>`: module storage, the audit directory, and later backup staging |
| `audit-key` | The audit signing key's directory |
| `swap` | All swap. Swap that is off counts as encrypted |
| `backup-share` | Never inspected from this host. It holds only restic's ciphertext; until backups exist, it is reported as not configured |

Each location gets one result:
- **detected:** the host sees encryption under every path, all the way down to every disk. That
  means dm-crypt with a real cipher, ZFS native encryption with its key loaded, or memory;
- **not encrypted:** a local disk with no encryption layer, on a host with no sign of a hypervisor;
- **cannot be confirmed:** anything else. This covers a disk inside a virtual machine (the hypervisor
  may encrypt beneath it), network storage, and anything unreadable or not understood. It also covers
  a check run inside a container, which can't see the host's storage.

A child is never taken to be encrypted because its parent is, and partial evidence is never
*detected*: a filesystem with a device missing is not judged by the devices that are there. The
summary is the weakest local result.

**Only this host's storage.** `DOCKER_HOST` or `DOCKER_CONTEXT` may name a Docker daemon on another
machine, whose paths mean nothing on this one, however alike they look. So before it inspects
anything, the installer starts short containers, with no network, no capabilities and nothing
writable, to check that the daemon runs on this host's kernel and sees the installation's
configuration and data directories as this host does. This is the same check `PROXY=other` makes
before it trusts the daemon (below), without the file that one writes. If it doesn't, or that can't
be found out, no location is inspected: each is reported as *cannot be confirmed*. Docker's own
storage is inspected only when both volumes use Docker's `local` driver with no options (options
would mount other storage there, such as NFS or a device), each lies under Docker's data root, and
a container sees exactly the directories this host does. Otherwise `docker` is reported as *cannot
be confirmed* and *not proven to be this host's storage*.

**Where it goes.** The installer keeps the inspection in
`<STATE_ROOT>/<instance>/storage-encryption.inspection`, with its time, the installation and this
host. It puts the results and that time in the record, and writes the installation report. The
report is a credential-free file holding results only: no path, device or storage identifier. It is
replaced whole on every run. While the installer changes what it says, the report says nothing of
storage encryption, and Doctor says so. If that change is interrupted, it stays that way, and
`status` says so, until the next install run, or `confirm`, completes one: an earlier result never
stands in for it. Only `migrate` mounts
it, read-only, through `resources.yaml`, so Doctor's `storage.encryption` lists each location. Doctor
never looks at the host itself: it says it is showing the last recorded inspection, and when that
was. It passes only when every local location is confirmed; otherwise it shows a warning, never a
failure. `status` shows each location too. A manual deployment has no report, so Doctor skips the
check there. To see the result on such a host, run `sudo bash deploy/scripts/storage-encryption.sh
--location data /var/lib/ekklesia`, with a `--location` for each path.

**Recording an independent verification.** Some encryption can't be seen from the host: a
hypervisor's encryption at rest, or a self-encrypting drive. Once you've verified it outside the
machine, record it:

```sh
sudo deploy/ekklesia-install confirm storage-encryption --instance main --location data \
  --by "A. Operator" --how "Encryption at rest shown on in the hypervisor's console"
sudo deploy/ekklesia-install confirm storage-encryption --instance main --location data \
  --by "A. Operator" --how "Checked again after the move" --replace
sudo deploy/ekklesia-install confirm storage-encryption --instance main --location data --revoke
```

- **It is your attestation; Ekklesia has not checked it.** Doctor shows the location as
  *operator-confirmed*, with who verified it, how and when.
- **Only this command records or removes one.** Nothing replays it, and an existing one is replaced
  only with `--replace`. `--by` and `--how` are one line of printable ASCII each, at most 120 and
  500 characters.
- **It first inspects the host again.** A verification is accepted only for a location the host
  judged and couldn't confirm, or found on a local disk with no layer. A location where encryption is
  detected doesn't need one. A location the host couldn't judge, for example from inside a container,
  or storage not proven to be this host's, can't take one.
- **It is bound to this installation, this host and the storage it was recorded against.** Each
  inspection identifies a location's storage by identifiers the storage itself carries: a
  filesystem's UUID, a device-mapper device's or RAID array's UUID, a partition's PARTUUID, a ZFS
  pool's GUID, a disk's WWID or serial. It never uses a kernel device name. It identifies the host by
  a digest of its machine-id (`/etc/machine-id`), never the machine-id itself. These survive a
  reboot. Moving the location, a new filesystem or disk under it, another host (a copied
  configuration, or a move), or another installation changes them, and the verification is then
  **void**. A location whose storage lacks any of those identifiers, or a host without a machine-id,
  can't take a verification.
- **A void verification is void for good.** It is kept as void, and never applies again, even when
  the earlier storage or host returns: only a new verification, recorded in person with
  `--replace`, does. A restore or a recovery voids every verification in the same way. Nor is one
  applied over an inspection that failed. It stays recorded, and `status` says why it doesn't
  apply, until you replace or revoke it. Verifications are kept in
  `<ETC_ROOT>/<instance>/storage-encryption.verifications`.

#### The backup destination

Backups go to a directory you provide off this host ([ADR 0103](../docs/architecture/decisions/0103-backup-responsibility-boundary.md)):
in 2.5a, an SMB 3 share this host mounts. The installer configures the mount; making the backups
themselves comes with the next parts of slice S6. `BACKUP_SHARE=later`, the default, configures
none, and Doctor's `backup.storage` warns until one is configured; a later install run with a share
configures it.

With a share, the host needs systemd and cifs-utils (`mount.cifs`). The installer:

- **copies the share account's credentials** from `BACKUP_SHARE_CREDENTIALS` into
  `<ETC_ROOT>/<instance>/backup/share.credentials`, root's, mode 600, once. Use the share's own
  account, never the storage's administrator: Ekklesia never asks for, keeps or records that
  credential. Your file may be removed afterwards;
- **writes a systemd mount unit** for `<STATE_ROOT>/.backup/<instance>` (outside the instance's
  directories, so discarding them can never reach into the share). It mounts with `vers=3,seal`, so
  the client requires SMB 3 encryption and refuses a server that won't encrypt, makes the share's
  files root's alone, and runs nothing from it. It waits for the network, and is enabled with the
  remote file systems, so it mounts at boot;
- **reads the encryption back from the live mount**, as the kernel reports it. A share found mounted
  without it is **refused** and unmounted, and nothing is recorded (ADR 0103 §4);
- **checks that a new share can hold backups** (ADR 0135 §9): it writes a small file of its own there
  (`.ekklesia-check-…`), reads it back and removes it, and reads the free space. A share that can't be
  written to, or whose files can't be removed, is refused the same way. So is one with less free than
  this installation holds now (its databases, files, module storage and configuration), with 1 GiB to
  spare. Below 10 GiB to spare, the run says so. A share that gives no sizes is taken as unknown, never
  as full, and so is an installation whose size could not be measured. A takeover is never refused for a
  full share, since the old backups are what filled it: the run says so and goes on. Only when not even a
  small file fits does it wait, with everything restored kept, before it adds this server's keys to the
  repositories there: free some room on the share, and run the installer again;
- **then records the destination** in `<ETC_ROOT>/<instance>/backup/destination`. From then on an
  install run never changes it: an answers file may repeat `BACKUP_SHARE` or leave it out
  ([Changing the backup place](#changing-the-backup-place) does). Until then, a corrected answer simply
  replaces a share that failed, and `later` removes what it left.

**It takes over nothing it did not make.** Before it writes the unit, it records the unit's name in
`<ETC_ROOT>/<instance>/backup/mount-unit`, and the unit's first line names the instance and the
installation; only a unit with both is the installation's. It refuses, and changes nothing, when a
unit by that name is already there (or systemd loads one from elsewhere, such as an `/etc/fstab`
line, or adds drop-ins to it), when the way to the mount point goes through a link, when something
it did not mount is mounted there, or when the empty mount point holds files. Such a unit or mount
is never stopped or removed, by `later` or by a discard either: remove it yourself, then run the
installer again. Each such refusal also voids the report's reading of the transport, so an earlier
run's *encrypted* never stands for a destination found changed. An interrupted run is picked up from
the recorded name.

Every install run verifies the unit and the live mount again, and records when it read it, also when
a run fails: a mount it is about to change is reported as unread first, and a failed mount or one it
could not unmount is reported as it is, never as the encrypted mount it was. The
record and the report carry a `backups` section. Doctor's `backup.storage` shows the transport as
*verified* (a share found mounted without encryption is a **failure**), and each protection below.
`status` shows the same, read from the live mount.

**The storage's protections are yours** (ADR 0103 §1): who can reach it, deletion protection,
redundancy, offsite retention, capacity over time and monitoring. Apart from the check of a new share
above, Ekklesia never probes the storage. Record what is in place, or known not to be, with your name
and a note:

```sh
sudo deploy/ekklesia-install confirm backup-storage --instance main --protection deletion-protection \
  --state confirmed --by "A. Operator" --note "Snapshots of the backup share the share's account cannot delete, kept 30 days"
sudo deploy/ekklesia-install confirm backup-storage --instance main --protection capacity \
  --state absent --by "A. Operator" --note "No quota on the backup's shared drive" --replace
sudo deploy/ekklesia-install confirm backup-storage --instance main --protection monitoring --revoke
```

- **`--protection`** is one of `storage-security` (who and what can reach the storage, its
  administrator credential, its physical security), `deletion-protection` (the backups survive a
  deletion or rewrite made with anything this host holds; scheduled snapshots alone are not that),
  `redundancy`, `offsite-retention` (an offsite copy keeps earlier versions long enough that a
  deletion isn't simply copied over), `capacity` and `monitoring`.
- **`--state confirmed`** is reported as *operator-confirmed*; **`absent`** as *known absent*. With
  no record, a protection is *unverified*. Doctor passes an operator-confirmed protection, labelled
  as yours and unchecked, and warns about the other two, naming which: never a failure.
- **A record names only the storage behind this installation's share,** so there must be one. It
  doesn't expire. When the storage changes, replace it (`--replace`); an existing record is never
  overwritten without it. `--by` and `--note` are one line of printable ASCII each, at most 120 and
  500 characters.

#### The backup service

Once the share is mounted, the installer runs the backup service on it (ADR 0102 §11): restic's
REST server, in a Compose project of its own, `ekklesia-<instance>_backup`, from
`deploy/compose.backup.yaml`. Upgrading or restoring the installation never touches it. It:

- **never starts unless the share is mounted with encryption required,** however it is started.
  The installer checks the live mount before it starts it, and the server's own entrypoint checks
  again on every start, including Docker's restarts and a reboot: it runs only when its own mount
  table shows its storage on the recorded share (`EKKLESIA_BACKUP_SHARE` in its `compose.env`),
  mounted over SMB 3 with `seal`. Otherwise it exits with status 78 and writes nothing, and Docker
  tries again, until the share is back. Its storage is a directory on the share, `ekklesia-backups`,
  which Compose never creates, so with the share unmounted it doesn't start at all, and a directory
  someone made on this host's own disk in its place is refused by that check;
- **is append-only:** what is written there can't be deleted or rewritten through it, by the backup
  job or by anything else this host holds. Removing old backups (pruning) is attended, and comes
  with a later slice;
- **speaks TLS 1.3 only,** with a certificate from its own CA (`<ETC_ROOT>/<instance>/backup/ca/`;
  the CA's key never leaves that directory). The certificate is issued again when it has less than
  30 days left, names anything but `backup`, or isn't the pair of the key beside it (a run interrupted
  between the two), and the server restarted; a CA whose key and certificate aren't one pair is made
  again, with a new server certificate. This CA is the backup service's alone, apart from the
  installation's own;
- **publishes no port:** it is reachable only on its internal network, from the one-shot `restic`
  clients the installer and the backup job run there;
- **confines each user to its own repository** (`--private-repos`), with bcrypt passwords.

`BACKUP_COMPUTER` names this computer in the repositories' paths, so several installations can share
one share: the **data** repository, `/<computer>/ekklesia`, and the **anchors** repository,
`/<computer>-anchors/ekklesia`, each with a REST user of its own. Their REST passwords and unattended
keys are generated once, in `<ETC_ROOT>/<instance>/backup/credentials/`, root's alone, and are never
an argument, an environment variable or output: each client run is given its repository's files
alone. The repositories are then made, and recorded by their identifiers in
`<ETC_ROOT>/<instance>/backup/repositories`, the record and `status`. From then on:

- an install run never changes `BACKUP_COMPUTER`, and never makes new credentials: new ones would
  open nothing. If they are lost, the run stops; restore them from a copy of this host's
  configuration;
- a repository at those paths that this installation's key doesn't open, another computer's or one
  whose credentials were lost, is **never touched**: the run stops and says so. Choose another
  `BACKUP_COMPUTER`;
- a recorded repository that is gone from the share is **never replaced:** the run stops. Find out
  what removed it first;
- a repository its credentials open but whose identifier isn't the recorded one (one put in the
  recorded one's place) is **never recorded:** the run stops, and the record of the original is
  kept.

Every repository is checked against the record before anything is made, and each one's identifier
is recorded as soon as it is made, so a run interrupted between them keeps what it made.

Every install run verifies the server again, through its CA, with each user. `status` shows whether
it is running and whether each repository opens. The repositories hold no backup until the backup
job's slice; the recovery kit you keep off this host, and the keys repository for the audit signing
key, come before it ([The recovery kit](#the-recovery-kit)).

#### The recovery kit

The keys this host holds open its backups only while this host exists. The `backup-recovery` step,
the last, makes what opens them without it (ADR 0102 §12, ADR 0135 §7), once, with you at a terminal:
**one recovery kit, with one code.** The kit shows the code, the backup place, its login and password,
and this computer's name there: all a restore on another server asks for. The backups are not in it.

The code is 8 groups of 4 letters and digits (A to Z and 2 to 7, so no 0, 1, 8 or 9 to mistake for a
letter), as `ABCD-EFGH-…`. The last character of each group checks the group and its place, so a
mistyped group is named, and only that group is asked for again.

**How it runs.** The installer shows the kit alone. Write it down twice, on paper, and press Enter.
The screen and its scrollback are cleared, and you type the code back, once, from what you wrote: that
is what is checked, not a code read off the screen. If a group doesn't match, the kit is shown again
so you can correct your copies, and only that group is asked for. After three showings it stops:
nothing was added, the kit is thrown away, and the next run makes a new one. Typing is forgiving:
lower case, spaces and hyphens are fine, and 0, 1 and 8 are read as O, I and B.

**In the browser setup** (`deploy/ekklesia-setup`) the kit is a page to download or print instead, and
the end of its code, typed from the copy, says that there is one. The installer then takes the code
from a file of root's in memory (`install --kit FILE`), and shows and asks nothing.

Keep the two copies in different places, and never on this computer. **Whoever holds the kit and
reaches the share can read everything the installation holds.**

**What the code gives.** Four values are derived from it (HKDF-SHA-256), and none is kept on this host:

- **R and R′,** the recovery keys of the data and anchors repositories, added beside the host's own
  unattended keys;
- **the keys repository's REST password and its key K.** That repository,
  `/<computer>-keys/ekklesia` on the share, with a REST user of its own, `<computer>-keys`, holds the
  audit signing key alone, backed up into it once. The server keeps only a bcrypt hash of the password,
  and nothing runs as that user unattended. A kit made in place of one there has a keys repository of its own
  beside it, `/<computer>-keys/ekklesia-<the kit's number>`.

**The kit's record** is a small file on the share, `ekklesia-backups/<computer>-keys/kits/kit-<number>`.
It names the installation, the repositories the kit opens, where its keys repository is and the audit
signing key's fingerprint, and only the kit can make or check one. It holds no secret. A restore reads
all of that there, so you never type the signing key's line. If it is lost or changed, `status` says so, and the next
install run at a terminal asks for the code and writes it again.

**Two recovery records in place of a kit.** An installation whose backups were set up before there was
a kit has two records on paper instead: record 1 with R and R′, record 2 with the keys repository's
REST password and K, each value 40 characters in groups of five. They go on working. Wherever a
command asks for the kit's code or a key by its name, it takes either: the code, once a run, or each
key as the record shows it.

**Where the kit goes, and where it doesn't.** The kit and the prompts are written to the terminal
itself (`/dev/tty`), never to standard output or standard error, so a run whose output is redirected,
piped through `tee`, or kept in a log has none of them. The code is never written to a file, an
argument, or the environment. The step runs only when its input is a terminal: without one,
as from a script, it makes nothing and stays **pending**; the run goes on, exits with status 3, and
`status` says so. Run the installer again at a terminal to finish it. It refuses to run with shell
tracing on (`bash -x`), which would write the code to its trace.

**What clearing the screen can't do.** It sends the terminal's clear-screen and clear-scrollback
sequences, which most terminal emulators honour; some keep their scrollback anyway. Clearing never
reaches anything that recorded the screen while the kit was on it:
- a terminal recorder (`script`, asciinema), or an SSH client's or terminal emulator's own session log;
- a terminal multiplexer's history: in tmux or screen, clear it afterwards (`tmux clear-history`) or
  close that window;
- a shared or recorded screen, or a remote console (a server's KVM or IPMI) that records;
- a camera.

Run the step where nothing records the screen, and close the terminal when it is done. The code you
type back appears on the screen as you type it, and is cleared with the rest.

**If it's interrupted.** Until the code is typed back, nothing was added: a run interrupted then makes
a new kit, and what you wrote down is worthless. Once it is confirmed, the host keeps a six-character
check code of it, never the code, in `<ETC_ROOT>/<instance>/backup/recovery.pending`, and `status`
says the step was interrupted. The next run at a terminal asks for the kit's code, checks it, and goes
on. A key an interrupted run already added is found, and recorded, never added again. Nothing
confirmed is ever replaced, so no repository is left with a recovery key that your kit doesn't give.
If you no longer have the kit of an interrupted run, don't remove anything: only that kit's code
finishes it. The keys repository's identifiers are kept
together, with the signing key's digest, or not at all: a run interrupted before they were kept writes
the keys repository again. A run interrupted after it wrote the final record, before it removed
`recovery.pending`, is finished by the next install run, which needs no code: it checks that the
record matches the progress file, then removes it.

**Afterwards.** Every install run verifies that R and R′ are still in their repositories, that the
keys repository's key and the signing key's backup are on the share, and that the signing key is the
one backed up. It stops if the signing key changed: key rotation comes in a later slice. `status` names any key in a repository that the installation's record
doesn't, such as one an interrupted run added before its kit was lost. Removing one is attended
maintenance.

**A new kit** ([Making a new recovery kit](#making-a-new-recovery-kit)) replaces a lost one, or the two
recovery records, while the server works.

**Reading the backups without this host or its server** (ADR 0102 §13). Mount the share read-only
on any computer with restic, and open a repository directly with its recovery key, which restic asks
for. A kit's code gives the keys on any computer with Python 3, without Ekklesia. Do it on one you
trust, where nobody reads the screen:

```sh
python3 -c '
import base64, hashlib, hmac
sha256 = hashlib.sha256
typed = input("Code: ").upper().translate(str.maketrans("018", "OIB", " -")).encode()
kit = hmac.new(b"ekklesia-recovery-kit-v1", typed, sha256).digest()
for name, label in (("R", b"data"), ("R\u2032", b"anchors"), ("K", b"keys")):
    print(name, base64.b32encode(hmac.new(kit, label + b"\1", sha256).digest()[:25]).decode())
'
```

Then, with the share mounted:

```bash
sudo mount -t cifs //nas.example.org/backups /mnt/backups -o ro,vers=3.1.1,seal,username=backup
restic --no-lock -r /mnt/backups/ekklesia-backups/<computer>/ekklesia snapshots           # R
restic --no-lock -r /mnt/backups/ekklesia-backups/<computer>-keys/ekklesia snapshots      # K
```

With a kit made in place of another there, the last one is
`<computer>-keys/ekklesia-<the kit's number>`, as the `keys-place` line of
`<computer>-keys/kits/kit-<number>` says.

#### Making a new recovery kit

While the server works, it can always make a new kit: when a copy was lost or seen by someone, or in
place of the two recovery records from before there was a kit. The old kit is not asked for. On the setup page it
is *Make a new recovery kit*. At a terminal:

```sh
sudo deploy/ekklesia-install maintenance kit --instance main
```

1. **The new kit is shown and typed back,** as the first one was. It has the next number, past
   any kit's on the share.
2. **Its keys are added** to the data and anchors repositories with this host's own keys, and the audit
   signing key is backed up with it in a new keys repository, beside the old one.
3. **It opens every repository, on the share itself,** and then its record is written there. That puts
   it in use: until then the old kit works as before, and from then on the new one does.
4. **What it replaces is removed,** only after that: the old recovery keys, the old kit's record and the
   old keys repository. A key neither kit names is left to `maintenance keys`. Destroy the old copies.

**If the server is lost meanwhile,** one of the two restores from the share alone, whenever that was. Try
the new kit first. If the restore refuses it, use what there was before. So keep both until the command
has said that the old one opens nothing any more.

Every backup made before opens with the new kit, since the repositories stay. **Removing a key doesn't
undo what was read with it:** someone who had the old kit and still reaches the share could keep reading
the backups. If that may be so, change the share account's password on its server too, and give it to
`rotate` ([Replacing credentials](#replacing-credentials)).

It runs under the instance's lock and refuses shell tracing. It is attended, unless `--kit FILE` names a
kit that was confirmed elsewhere, which is how the setup page has it done. Interrupted at any point, run
it again: it goes on with the new kit's code. If you no longer have that, press Enter, and
another kit is made that replaces it too. Its progress is `<ETC_ROOT>/<instance>/backup/recovery.new-kit`,
which holds a check code, never the code, and `status` says when one is unfinished.

#### Changing the backup place

On the setup page this is *Change the backup place*, for another place and for another login alike: it
finds out which of the two it is, and makes the new kit first. At a terminal they are two commands.

**The same place, with another login or address.** Give the new one, or both, in an answers file:

```sh
sudo deploy/ekklesia-install maintenance share --answers new-login.env   # BACKUP_SHARE, BACKUP_SHARE_CREDENTIALS
sudo deploy/ekklesia-install maintenance kit --instance main
```

The first tries them beside the mount in use, and changes nothing unless all of this installation's place
is there: each of its repositories, by its identity and with this host's keys, its newest backup, what its
recovery kit opens, its newest note of which server is in charge, and a login that can write. A share with
only a part of it, or an older copy, is refused by name, and the backups go on where they are. Then it
mounts the share with them and starts the backup service again. Backups go on in the same repositories, and
the recovery kit opens them as before. Its page still says the old login, so make a new kit.

**Another place, or this one is gone:**

```sh
sudo deploy/ekklesia-install maintenance leave-share --instance main     # asks for the instance's name
sudo deploy/ekklesia-install install --answers answers.env               # with the new BACKUP_SHARE and BACKUP_COMPUTER
```

- **Nothing on the old share is removed.** Its recovery kit keeps opening what is there: keep the kit for
  as long as you want those backups. Which kit opens which place is in
  `<ETC_ROOT>/<instance>/backup-places`, `status` shows it, and every later backup holds it.
- **What this host had for it goes:** its timers, the backup service, the mount, the share's login and
  the keys. Until the install run is through, nothing is backed up.
- **The next place starts anew,** with its own repositories, a new recovery kit with the next number, a
  first backup and its check. The protections recorded for the old storage are not the new one's: record
  them again (`confirm backup-storage`).
- **The old share is told first,** by a last claim there
  ([Which server is in charge](#which-server-is-in-charge)), so a restore from it later knows that there
  are newer backups elsewhere. Until that claim is known to count, nothing on this host changes: the share
  stays mounted, and this server keeps looking there for who is in charge. A share that answers but can't be
  told, because its claims can't be read, it is full or its login may not write, refuses the command until
  that is put right. If its claims say another server is in charge, this one stops for it.
- **A share that is gone for good can't be told.** While it doesn't answer, the command refuses too, since
  it may only be switched off. Add `--share-gone` when it is not coming back; on the setup page that is
  *It's gone for good*. The option changes nothing for a share that answers.

Either command runs under the instance's lock. Interrupted, run the same one again.

#### The backup job

`ekklesia-install backup` makes one **online backup run** into the data repository (ADR 0102 §11),
under the instance's lock, while the installation keeps serving. It runs only when backups are
configured, the recovery kit is made (so the backup can be read without this host), and the
share is mounted with encryption required; it starts the backup service if it isn't running. A run
has three parts, each a restic snapshot tagged `ekklesia-run=<run>` and `ekklesia-part=<part>`:

1. **The database:** `pg_dump` in custom format, as the backup role, over the database network's TLS
   (verified against the installation CA), **streamed into restic**: the dump is never written to a
   disk. The backup role's password is read from its env file into a file in the job container's
   memory, never an argument or an environment variable. The snapshot is then **read back whole**
   from the repository, and listed by `pg_restore --list`.
2. **The files:** every bucket under the installation's prefix, exported through object storage's
   **read-only backup identity** (it can list and read, and is refused anything that writes); the
   configuration, named file by file; and module storage, read-only. The snapshot's file count is
   checked against what was staged. Object storage's listing is read to its end: a page that says
   the listing continues without saying where stops the run.
3. **The manifest, last:** a small snapshot naming the run, its kind (`online`), each part's
   snapshot and checks, the composition, and when it completed. It is written only after
   `restic check` has checked the repository's structure with both parts in it, so a manifest on the
   share always marks a checked run, whatever this host still holds. **A run without a manifest is
   incomplete,** and is never a restore source: a run stopped or failed before it has none.

The result goes to
`<STATE_ROOT>/<instance>/backup-status`, a failed run's with its reason, including a run that could
not start (the share not mounted with encryption, the backup service down), and with the last
successful run carried forward. **A failed run never stops the installation.**

**What the configuration part holds** (`<ETC_ROOT>/<instance>/`): the env files (`ekklesia`,
`audit`, `backup`, `migrations`, `postgres`, `object-storage`), `compose.env`, `resources.yaml`,
the Compose files under `compose/`, the TLS material under `tls/` (the installation CA and the
certificates: trust state is backed up), the proxy's and routing's files (`ingress.yaml`,
`routing.yaml`, `routes/`, `routing/`), `network`, `composition`, `modules`, `first-use`, `claims.key`,
`backup-places`,
`storage-encryption.verifications` and the overlay; with a tunnel the installer made, its journal and
Cloudflare ledger (`tunnel/journal`, `tunnel/cloudflare/ledger`: neither holds a credential, ADR 0123),
the staged ledger proved one a takeover can work from, or the run stops with no manifest: a damaged
journal, a missing ledger (lost state, not an unprovisioned tunnel) or a ledger the Cloudflare client
refuses (not this installation's, account or zone, or not recording the journal's generation or the one
before it) would otherwise be taken over as if nothing had been made at Cloudflare; and from `<STATE_ROOT>/<instance>/`, the installation record and Dashboard mail's `mail/mail.json`
when no change of it is under way (ADR 0107 §6). **Never:** the audit signing key's directory
(`audit-key/`, which has its own repository), the backup's own credentials (`backup/`), the tunnel's
connector token (`env/tunnel.env`, `tunnel/connector/`), its clearance and fence (`tunnel/state/`), the
exposure gate's configuration (`tunnel/gate/`) and the Cloudflare client's staging
(`tunnel/cloudflare/staging/`), and DNS-01 tokens (`routing/dns/`). The run stops if any of those is in what it staged. So the data repository
holds every other installation secret, which is why its recovery key R is kept off this host.

**Plaintext on the way.** The objects and configuration pass through
`<STATE_ROOT>/<instance>/backup-staging/<run>/`, root's, mode 700, in the instance's own data
directory, so it is on the storage that storage encryption reports. It is removed when the run ends,
whether it succeeded or not; one a crashed run left is removed by the next run, which says so and
records it. Staged files keep their owners and modes (the database's TLS key is PostgreSQL's, for
example), and the snapshot records them, so a restore puts each back as it was; the job's container
is given one capability, `DAC_READ_SEARCH`, to read them, and sees nothing of the host but its
read-only mounts.

**Consistency.** The dump is one consistent snapshot of the database; the objects, module storage
and configuration are copied after it. An object deleted in between can be named by a restored row
and be missing, and one created in between can be present without its row. A quiesced run, which
stops every writer first, has every part from one state
([A quiesced backup](#a-quiesced-backup)).

#### A quiesced backup

`ekklesia-install backup --quiesced` stops everything that writes to the installation, takes the
run, and starts them again (ADR 0102 §5 step 4, §11). Every part comes from one state, at the cost of
a short outage, during which displays show their offline state (ADR 0043). Each upgrade's restore
point is taken this way, except that what it stops stays stopped for the upgrade
([Upgrading with the installer](#upgrading-with-the-installer)). Once the run is ready (the share
mounted with encryption, the backup service up), in this order:

1. **The API stops,** and every module with it: nothing writes the database or object storage.
2. **The audit worker stops,** after its orderly-shutdown checkpoint. First the run waits, up to 60
   seconds, until the worker has sealed every audit record the API wrote (its final checkpoint covers
   only what is sealed). The manifest names the checkpoint file's digest (`auditCheckpoints`), so a
   restore can tell which off-host anchors reach exactly this state. **The anchors uploader copies
   that file once** ([Off-host anchors](#off-host-anchors)), the very bytes the run read, afresh even
   when an earlier copy holds them, and the manifest names the copy (`anchors`: its newest checkpoint
   and its snapshot, read back the same). If it can't, nothing is backed up: a restore of the run
   would have nothing off this host to verify against.
3. **No one-shot service** (`migrate`, `migrations`, `provision`) may be running, `docker compose
   run` ones included. This is checked before anything stops, and again after; if one is, nothing is
   backed up. The nightly timer's tick does nothing while the run holds the instance's lock.
4. **The run**, as any other, with its kind `quiesced` in the manifest, in each snapshot's
   `ekklesia-kind` tag and in the status file.
5. **The audit worker, then the API, start again**, whatever became of the run, and are waited for
   until healthy. Only what was live is stopped, and only that is started.

**The final checkpoint is proved, not assumed.** A stop that succeeded is no evidence of it: Compose
kills a worker that outlasts its timeout, and a worker that was not running made none. So the
database part also reads the audit, as the backup role, in one read-only snapshot
(`scripts/audit-state.sh`): every record must be sealed, and the newest checkpoint, in the checkpoint
file the run read and in the database alike, must be at the chain's newest link. The run's copy of
the checkpoint file counts only as a restore will read it: Core's own reader
(`core/dist/cli/audit-checkpoint-file.js`, run in a throwaway container from the installation's image
with no network) must take the whole file, which must name the database's installation, and the
newest checkpoint's signature must hold. A damaged file whose newest checkpoint still reads is no
evidence. The checkpoint file must also be unchanged when the run ends. Otherwise the run fails, no
manifest is written, and the writers start again as they were.

A writer is live when its container runs, or when its restart policy is restarting it after a crash
(restart backoff): either is stopped, and one that was in restart backoff is started again as it
was, without waiting for it to become healthy, which it was not before. A paused writer is not
stopped: the run refuses, before anything stops, until it is unpaused or stopped.

**A stop is checked, not assumed.** Docker has been seen to report a writer running again right
after it said the writer stopped (issue #231). So, after each writer's stop, the run waits two
seconds and looks again, before it touches the next writer. One that did not stop, or is running or
restarting again, is stopped again (the audit worker once its sealer has sealed what is unsealed), up
to three stops in all; the run says so, naming each of its live containers, whether it is the
service's own or a `docker compose run` one, when it started, and how often its restart policy
restarted it. Then, if it is still live, the run fails with the same details and nothing is backed up.
So the API is found stopped before the audit worker seals its last records and stops, and what an
API that ran again wrote is sealed and covered by the worker's final checkpoint. The run fails at
once, with nothing backed up, when a writer is found paused after its stop, when the API is found
running again once the audit worker has stopped (what it wrote then could not be sealed), and when a
writer the run did not stop is found running. Nothing is copied until every writer is found stopped.

**The fence.** From the moment every writer is stopped until the manifest is written, the run
follows Docker's events for the installation's containers. If any starts, restarts or is unpaused,
however briefly (a `docker compose run` or `up`, a `docker start`, a restart policy), the copy may
not be from one state: the run fails, no manifest is written, so it is incomplete, and the writers
start again. The run's own export of object storage, which reads through the backup's read-only
identity, is the one exception. The run fails the same way if Docker's events could not be followed
for the whole run. Other installer commands wait for the instance's lock. What the installer cannot
see is the operator's boundary: **during a quiesced backup, run nothing inside the installation's
running containers** (`docker exec`, `docker compose exec`, for example `psql` in PostgreSQL's), and
connect nothing to PostgreSQL or object storage with the installation's credentials.

PostgreSQL and object storage stay up throughout. What was stopped is recorded in
`<STATE_ROOT>/<instance>/quiesced` before anything stops. If the run itself is killed, the next tick
of the timer, or the next backup, starts them again first, and `status` shows them as stopped until
then. A service that does not start again fails the command, and the record stays for the next tick.

```sh
sudo deploy/ekklesia-install backup --quiesced --instance main   # a quiesced backup now
```

#### The nightly backup

With a share, the install run's `backup-schedule` step sets up a **nightly backup run**, at
`BACKUP_TIME` (`02:30` unless you give another), in **this host's local time**, and Doctor's
`backup.recent` warns once the last successful, checked run is more than `BACKUP_WARN_HOURS` (`26`)
old. Give either on a later install run to change it.

systemd skips a calendar time that doesn't exist, as 02:30 doesn't on the night the clocks go
forward, so the timer doesn't name the backup's time. It is
`ekklesia-<instance>-<installation>-maintenance.timer`, under `/etc/systemd/system/`: it ticks
**every 15 minutes**, and catches up after the host was off, and each tick runs
`ekklesia-install maintenance due`, which decides in local time whether a run is due:

- **One run a night.** The night's slot is the latest `BACKUP_TIME` the local clock has passed. It is
  due until a run has been started for it: the first tick at or after `BACKUP_TIME`, then never again
  that night. The night the clocks go forward, the run starts at the first tick after the change
  (03:00 for 02:30); the night they go back, a time that shows twice runs at the first.
- **Missed nights, once.** A host that was off at `BACKUP_TIME` runs when it is back; one off for
  several nights runs once, not once for each.
- **The first at once.** A share is not yet a backup. The install run that makes the recovery kit
  starts the first backup as it ends, and that backup is then restored once to check it, as the
  [weekly check](#the-weekly-restore-check) does. Both go on by themselves, in a few minutes, whether the
  installation is new or taken over from another host. Until they end, another installer command is
  refused, because they hold the instance's lock; `status` says so. Each is tried once: a
  first backup that fails leaves the next to `BACKUP_TIME`, and the check to the first that succeeds.
- **Then from now.** Apart from that first one, a schedule set up, or given another time, starts with
  the next `BACKUP_TIME`. Run one at any time with `ekklesia-install backup`, or in the Dashboard
  ([Back up now](#back-up-now)).
- **One attempt.** The slot is recorded before the run starts. A run that fails waits for the next
  night, and the service shows the failure; `backup.recent` warns at once, and `ekklesia-install
  status` says why.
- **Never two at once.** The tick takes the instance's lock, which every install run and backup on
  demand holds: while one does, the tick does nothing and the next one tries again. Before the
  recovery keys are enrolled, a due night is recorded and nothing is backed up.
- **Then the certificates.** After the night's backup, whether it ran, failed or waited, the same
  tick runs the certificates' [daily task](#internal-certificates) once for that night, recorded
  before it starts like the backup. The service shows a failure when the backup failed or the
  certificates need you, but only until the next tick, 15 minutes later, succeeds: `status` keeps
  both, the last run's result and what the certificates last found.
- **Hourly, with the managed proxy.** Once an hour (UTC), the public certificates' task: each failed
  attempt to obtain or renew one is reported as it occurs ([The managed proxy](#the-managed-proxy)).

`status` shows the schedule, what the certificates last found, and the last run; the installation report gives Doctor the limit, the
last run's identifier, result and end, the last success, and whether a stopped run had left its
staging, never a failed run's reason, which may name a path on this host.

The service, which runs as root, never runs this checkout, which may belong to someone else and
which you may move or update. Each install run copies the `deploy` directory of the commit it
installs to `<ETC_ROOT>/<instance>/backup/maintenance-runner`, owned by root and writable by no one
else, and checks every file against the commit; the service runs that copy. Updating or moving the
checkout changes nothing until the next install run. The step refuses a configuration root that
someone other than root owns or can write to, at any level, or one reached through a link: give
`ETC_ROOT` its own path. A unit by those names that this installation did
not write, or one systemd loads from elsewhere or with drop-ins, stops the step, and nothing is
enabled; it is left as it is. `discard`, and an install run with `BACKUP_SHARE=later`, remove the
installation's own.

The same tick runs the weekly restore check, after the night's backup when both are due
([The weekly restore check](#the-weekly-restore-check)).

```sh
systemctl list-timers 'ekklesia-*-maintenance.timer'      # when the next tick is
journalctl -u 'ekklesia-main-*-maintenance.service'        # what each tick did
sudo deploy/ekklesia-install status --instance main        # the schedule and the last run
```

#### Back up now

A platform owner can start a backup in the Dashboard, on the Backups card in **Settings → System**, and
on the Overview when the last backup failed or is late (ADR 0167 §13). It is the same run as the night's:

- **At once, and once.** The API writes an empty file in `<STATE_ROOT>/<instance>/backup-requests/asked`.
  A systemd path unit beside the timer, `ekklesia-<instance>-<installation>-maintenance.path`, then starts
  the timer's own service, so there is one lock and never two backups. However many ask, it is one backup,
  and what is asked while a backup is under way is that backup.
- **It isn't the night's.** The next night's backup runs as always.
- **It waits its turn.** While a module is being installed, updated or removed, it waits up to 15 minutes,
  and for any other command up to a minute. After that the next tick takes it up. After a module change or an
  update that was cut off it waits too, because this server finishes or undoes both by itself.
- **It says why not.** When another server is in charge of the installation, when somebody has to finish an
  upgrade, a restore or another change first, or when there is no recovery kit yet, no backup is made, and the
  Dashboard says which of these it is.

The API can ask for nothing else: no part of a request is read, only that one is there. The answer is in
`backup-requests/told`, which the API reads and can't write, and `settings.backup.run` in the security
audit says who asked.

A request that can't be removed would ask again and again. The service then stops the path unit, the
Dashboard no longer offers the button, and the service's log says so. The next install run
sets it up again. The timer and the night's backup go on.

A run that is under way is shown in the Dashboard and in `status`, whoever started it. One that was stopped
before it ended, because the server lost its power, for example, is recorded as failed by the next tick.

#### The weekly restore check

Each week, at `BACKUP_CHECK` (`sun 04:30` unless you give another), the timer's tick also runs the
**restore check** (ADR 0102 §11). It proves that the newest backup restores into the schema this
installation runs, not only that its bytes are whole, which `restic check` proves after every run:

1. **The newest complete run:** the newest run this computer wrote a manifest for, judged as the
   prune judges runs ([Pruning](#pruning)): restic's listing and that manifest, each decoded and
   checked whole, the manifest exactly as a backup writes one and naming the run's own database and
   files snapshots. If the run is not complete the check fails; an older run is never checked in its
   place. It is read with the unattended key, never the recovery key.
2. **A disposable PostgreSQL** of its own: a Compose project, `<project>_check`, made from the
   installation's own Compose file, with its own internal network and its own data in
   `<STATE_ROOT>/<instance>/backup-check/<check>/`, in the instance's data directory, as backup
   staging is. Its superuser has no password: the installation's own `pg_hba.conf` lets it in through
   its socket alone.
3. **In the restore's order** (database-trust-boundaries §10.3): the roles provisioned, the run's
   dump restored as the owner role (`--no-owner --no-privileges`, in one transaction), streamed from
   the repository straight into `pg_restore` and never written to a disk, and the roles provisioned
   again.
4. **The migration plan** against it, made by this installation's image, must show nothing pending
   and nothing needing approval.
5. **The audit history against the anchors** (ADR 0102 §14, §15): copies of the checkpoint file are
   read from the anchors repository with the anchors' unattended key alone, never the data
   repository's: the newest copy, and the one a quiesced run took with it. `audit-verify.js
   --restore-check` compares the restored history with them, and with nothing else (not this
   server's own checkpoint file), trusting this server's public key. It finds the history
   *verified* (the anchors reach no further than the run), an *expected truncation* (an anchor holds
   links written after the run, and every link the run has agrees with them), or an *unanchored
   tail* (links after the newest copy): each passes. Anything else is a **stop**, and the check fails
   with the comparison's reasons: an anchor that disagrees at or before the run's head, a signature
   that fails, an anchor of another installation or signed by no trusted key, or a chain that does not
   recompute. The anchors repository's listing is decoded and checked whole: one that is not fails
   the check. Only when it holds no copy yet, and the run took none with it, is there nothing to
   compare (Doctor's `audit.anchors` says so), and the check says that; a copy the run names must be
   there and be read, or the check fails. Each copy is a restic process of its own, so the weekly
   check reads these two; a restore reads every one. A host that took the installation over first
   copies a checkpoint of its own, and the first check waits for it: until then the newest copy is the
   old host's, which can hold what the restore lost
   ([ADR 0122](../docs/architecture/decisions/0122-later-restore-checks-and-history-an-earlier-restore-lost.md)).

The disposable PostgreSQL and its data are removed when the check ends, whatever its result, and the
check then makes sure they are gone. A check whose disposable PostgreSQL or data is still there
afterwards has **not passed**: it records what is left, keeps it, and `status` shows it. One that a
check stopped part-way left is removed by the next check, which says so. The check removes only what
this installation made: everything Compose makes for the project carries the installation's id, and
the project's name alone is not proof. If a container, volume or network of `<project>_check` exists
that this installation did not make, the check removes nothing of that project, never starts in it,
and fails until that is removed. A week's check is tried once. The first
of all follows the [first backup](#the-nightly-backup) at once. A tick that finds a nightly backup due as well runs the backup first, so the check checks that
night's run. Run one now with `ekklesia-install backup --check`; it takes the instance's lock, as a
backup does.

The result goes to `<STATE_ROOT>/<instance>/backup-check-status`, a failure's with why, and what the
anchors showed (`anchors=verified`, `expected-truncation`, `unanchored-tail`, or `none`). `status`
shows it. The report gives Doctor's `backup.recent` the check's schedule and when it was scheduled,
the last check, and the last that passed, never a failure's reason. Recent nightly backups never stand
in for a restore check that has not run: `backup.recent` warns when no check is scheduled (a schedule
set up before the check; the next install run schedules it), when the last check failed, when none
has passed for more than eight days, and when none has passed within eight days of the check being
scheduled. Before the first is due, it says by when. **A failed check never stops the installation.**

```sh
sudo deploy/ekklesia-install backup --check --instance main     # a restore check now
```

#### Pruning

Nothing is ever removed from the backups on a schedule. The backup service is append-only for every
key the host keeps, and nothing on this host holds a credential that deletes: what is removed is
removed by **an operator at a terminal, with the recovery kit**
([The recovery kit](#the-recovery-kit); ADR 0102 §11). Run it every month or two,
or when the share fills:

```sh
sudo deploy/ekklesia-install maintenance prune --instance main
```

1. **The kit's code, typed,** gives R (or R itself, from a recovery record), which is checked first: it
   must open the data repository and be the key this installation recorded as R. The screen is cleared
   once it is typed. It reaches restic on its
   standard input alone, never an argument, a file, or the output, and the command refuses to run
   with shell tracing on.
2. **restic works on the data repository directly,** on the encrypted share, never through the
   append-only backup service, in a container with no network at all. Only the data repository is
   ever given to it: the anchors and keys repositories are **never pruned**. Its cache and temporary
   files (encrypted) are in `<STATE_ROOT>/<instance>/backup-prune/`, removed when it ends, whatever
   its result.
3. **The plan, by whole runs,** never single snapshots. A run is complete only when its manifest
   reads back exactly as the backup wrote it, every field checked, names the run, and names a
   database and a files snapshot that are the run's own snapshots of those parts (ADR 0102 §11), so
   a newer run that is not complete never takes a run's place. The list of snapshots and each
   manifest are decoded and checked whole, in the installation's own image with no network. A run
   from before backups tagged their kind is read as the online run it was, by its own manifest. A
   manifest that cannot be read, a list of snapshots that is not whole, or a repository with no
   complete run at all stops the prune before anything is removed. It keeps the newest complete run
   of each of the latest
   `BACKUP_KEEP_DAILY` days (`14`), `BACKUP_KEEP_WEEKLY` weeks (`8`) and `BACKUP_KEEP_MONTHLY` months
   (`12`) that have one, by this host's local calendar, as restic's own `--keep-daily` and the rest
   choose; and every upgrade's restore point younger than `BACKUP_KEEP_UPGRADE_DAYS` (`365`). The
   newest complete run is always kept. Every other complete run is removed, and so is every
   incomplete run (one that failed part-way, or whose manifest does not match it), which is never a
   restore source; the plan says why each is incomplete. A snapshot of this
   computer that belongs to no run is left as it is; another computer's are never listed.
4. **Nothing is removed until you type the instance's name.** The plan is shown first: what is kept
   and why, and what is removed.
5. **restic removes those runs' snapshots, prunes the data no snapshot uses any more** (a failed
   run's uploads too), **and checks the repository.**

It takes the instance's lock, so no backup, restore check or tick runs meanwhile. The result goes to
`<STATE_ROOT>/<instance>/backup-prune-status`, and `status` shows the retention and the last prune.
A prune interrupted part-way leaves the repository whole: run it again. It first removes the locks
restic finds stale in the repository: one an interrupted run left becomes stale 30 minutes after it
was last refreshed. A live lock is never removed, since another computer may be restoring from the
repository: while one remains, the prune stops and removes nothing. Run it again once that work has
finished.

#### Off-host anchors

The audit worker signs a checkpoint of the audit at most every 15 minutes, into its checkpoint file
(`<STATE_ROOT>/<instance>/audit/checkpoints.json`, [The audit signing key and the audit
directory](#the-audit-signing-key-and-the-audit-directory)). With a share, that file is copied **off
this host**, to the anchors repository (`/<computer>-anchors/ekklesia`), apart from the database's
backups (ADR 0102 §14):

- **Every 5 minutes** (decision B4), its own timer, `ekklesia-<instance>-<installation>-anchors.timer`,
  runs `ekklesia-install maintenance anchors`, from the same root-only copy of the installer as the
  nightly backup's service. When the file has changed since the last copy, one
  snapshot takes it, with the signing key's public half. The file keeps its newest 512 checkpoints,
  so each checkpoint reaches the repository, and again in every later copy.
- **A copy of the file, checked first.** Each copy is staged where only root can reach it, so what
  is checked is what is copied, whenever the audit worker replaces the file. The platform's own
  checkpoint reader reads that copy whole, as a restore reads it, with this installation's own public
  key (`signing-key.pem.pub` beside the signing key): the newest checkpoint must be one that key
  signed, and the signature covers the installation the file names. A file it refuses, however valid
  another installation's file is, is never copied (nothing in the repository is ever removed), the
  failure is recorded, and the last copy stands. The installation the first signed copy names is
  recorded, and a later file naming another is refused the same way. A file with no checkpoint yet is
  copied as such. The copy counts only once it is read back from the repository byte for byte the
  same.
- **With the anchors credential alone,** through the backup service, the staged copy mounted
  read-only. It never holds the data repository's credential, R or R′.
- **A lock of its own,** never the instance's: a long backup or an install run never holds the
  anchors back. It never starts or changes the backup service: while that is down, a copy fails, the
  failure is recorded, and the next tick tries again.
- **Never pruned,** and never restored into the audit directory: a restore reads them only as
  evidence, with `audit:verify --anchors` (ADR 0102 §15).

The result goes to `<STATE_ROOT>/<instance>/anchors-status`. `status` shows the last copy, and a
failed try with why. The report gives Doctor's `audit.anchors` the last attempt, the last copy and the
newest checkpoint in it, never a failure's reason. It **passes** only when no checkpoint older than 30
minutes is missing from the last copy and the storage's deletion protection is confirmed
(`confirm backup-storage --protection deletion-protection`), since root on this host could otherwise
delete the copies. Even then it says *reported*: Doctor never reads the repository, and the copies
are verified at a restore and in drills.

```sh
systemctl list-timers 'ekklesia-*-anchors.timer'          # when the next copy is tried
sudo deploy/ekklesia-install maintenance anchors --instance main   # copy now, if the file changed
```

#### Which server is in charge

One server at a time runs an installation. With a share, which one is written there, as **claims**
(ADR 0136), so an old server that is switched on after another took over stops by itself:

- **In `ekklesia-claims/<installation id>/` on the share,** beside the repositories and outside them.
  Each claim is one small file with a number (`00000001.claim`), and says which server is in charge, or
  has let go, since when and why. Beside it is what became of it (`00000001.outcome`): a **file** when it
  counts, a **directory** when it was given up. The share's server makes that name once, as one or the
  other, so of the servers that claim at once one succeeds, one that was held up or cut off halfway finds
  out there, and every server that looks reads the same. A server that wants the next number gives up one
  without an outcome first. The highest claim that counts says who is in charge, and nothing there is
  ever changed or removed. Each is authenticated with the installation's own key
  (`<ETC_ROOT>/<instance>/claims.key`), which every backup holds. Claims hold no secret.
- **The first claim** is made with the nightly backup's schedule, by the first install run of an
  installer that knows them. After an upgrade from a release without claims it is made once the upgrade
  is done and can't be rolled back any more. When the share already holds claims that this installation's
  key does not open, a copy of this server made them: the run stops there, until you have made sure that
  no other server runs it and give `--old-server-off`.
- **Every minute,** `ekklesia-<instance>-<installation>-claims.timer` runs `ekklesia-install
  maintenance claims`. While this server is in charge, it leaves a sign of life beside the claims, and
  mounts the share again if it was away when the host started.
- **Once another server is in charge, this one stops,** as `fence` stops one, but not for good: its
  services, tunnel, timers and backup service stop, the share is unmounted, and nothing is deleted. It
  leaves word on the share that it has stopped. `status` says which server is in charge, and from then
  on `install`, `backup` and every other command that would start or change it refuses.
- **At a start, `api` and `audit` wait** until the claims were read since this host started, so a
  server that was off finds out before it does anything. With the share away they start after five
  minutes: a storage that is down never keeps the installation offline. A running server goes on
  without the share, and stops when it is back and says that another is in charge.
- **A backup and a copy of the anchors** look at the claims first, so an old server never adds to the
  repositories of the one in charge.
- **What installs, removes and updates modules** starts with the host too, so it waits as `api` and
  `audit` do. It looks again before each run, and changes nothing while another server is in charge, or
  while a move or its cancel is not finished.
- **A server whose backups go to another place** from now on says so in its last claim here. It doesn't
  look here any more, so it would not stop by itself: a restore from here says that newer backups are
  elsewhere, and needs `--even-if-running`.

What it does not do: a server that cannot reach the share cannot know, and keeps running. So no sign of
life for a while does not show that a server is off: before another one takes over, you make sure. An
installation without a share has no claims. A copy of a virtual machine passes for its original: switch
one of them off. And whoever can write to the share can remove claims, or damage them: a server that runs
goes on, and `status` says so. It stops only for a claim that wasn't there beside its own, so an earlier
server's never stops it. While the newest claim that counts can't be read, nothing takes over or
comes back on the one before it, until you have made sure that no other server runs: a restore asks for
it, and on the server that ran all along `install --old-server-off` says so. Neither goes on while another
server still gives signs of life there. It guards against accidents, not against a stolen server: that needs
[recovering from a compromise](#recovering-from-a-compromise).

#### Planning a restore

A restore rebuilds an installation from a complete backup run, isolated, and lets it out of isolation
only once its audit history agrees with the off-host anchors (ADR 0102 §15). Its first part is its
plan: `restore --plan` reads the backup share **without the backup service or the host that made the
backups**, chooses the run, and says what a restore would take. It changes nothing on the share or in
any installation. Without `--plan`, a proof or takeover restore goes on to rebuild the installation
([Restoring](#restoring), [Taking over](#taking-over)), and an in-place restore puts the run in the
place of the installation's own data ([Restoring in place](#restoring-in-place)).

- **Three modes.** `proof` (another machine, the original still live) and `takeover` (another
  machine, once the old host is fenced) restore onto a host where the instance does not exist: no
  directory and no Docker container, volume or network of it. `in-place` (an upgrade's rollback)
  restores the instance onto itself, from its own share, a run of its own installation.
- **Attended.** At a terminal, under the instance's lock, it asks for the recovery kit's code, once
  ([The recovery kit](#the-recovery-kit)), and checks it against the kit's record on the share. With two
  recovery records instead, it asks for R and R′, from record 1. Each key reaches restic's standard
  input alone, and the code nothing: never an argument, the environment, a file or the output.
- **The share, read-only.** The restore mounts `RESTORE_SHARE` itself, read-only, over SMB 3 with
  encryption required (`seal`), at `<STATE_ROOT>/.restore/<instance>`, and unmounts it when it ends,
  whatever its result; a mount an interrupted restore left is unmounted first. Nothing is mounted over
  files or another mount. restic, from the pinned image, reads each repository's directory there,
  read-only, with no network, lock or cache.
- **The run.** The newest complete run of `RESTORE_COMPUTER`, or the one `--run` names. After a
  move to a new server (ADR 0136 §4), a takeover takes the run that the move ended with. Complete, as
  the prune judges it ([Pruning](#pruning)): its manifest, exactly as a
  backup writes one, naming the run's own database and files snapshots; then the files snapshot
  holding as many files as the manifest counted, and the dump read to its end, with as many entries in
  `pg_restore --list` as the manifest counted. A newer run that is not complete is passed over, and
  the plan says why; a run `--run` names that is not complete is refused. restic's listings and each
  manifest are decoded and checked whole by `deploy/scripts/backup-runs.mjs`, in the Node image
  `deploy/Dockerfile` pins, with no network: a listing that is not whole stops the plan.
- **The anchors.** With R′: how many copies the anchors repository holds, when the newest was made,
  and whether a quiesced run's own copy is among them. With none, a restore would stop at its anchors
  step. What the copies' checkpoints say is read later, by the platform's own reader, when a restore
  checks the audit history against them.
- **The keys repository.** Whether the share holds one for `RESTORE_COMPUTER`. A plan never opens it;
  without `--plan`, a proof or takeover restore does.

```sh
sudo deploy/ekklesia-install restore --mode proof --answers restore.env --plan
sudo deploy/ekklesia-install restore --mode in-place --answers answers.env --plan --run 20261207T023005Z-1a2b3c4d
```

#### Restoring

Without `--plan`, a `proof` restore rebuilds the chosen run as a new instance on this host, checks
its audit history against every anchors copy, and starts it isolated (ADR 0102 §15). It takes
everything that matters from the run, never generating or fetching it. A proof restore never leaves
isolation: `install` and `configure` refuse the instance for good, and it is wiped once the proof is
accepted. A `takeover` restore runs the same steps, and is then taken over by `install`
([Taking over](#taking-over)). The answers file adds this host's own names to the share's: `HOSTNAME`
and `STORAGE_HOSTNAME` (a proof restore refuses the live installation's; a takeover requires them),
with `PROXY=none` and `BACKUP_SHARE=later`, which a restore takes and refuses to change.

- **The run's files.** Restored with R into `<STATE_ROOT>/.restore/<instance>.files` (root's, mode
  700), every file read back as restic writes it, as many as the manifest counted. That directory is
  removed when the restore ends, whatever its result.
- **The run's composition, installation and modules.** The new instance is the run's installation (its
  id), of the run's composition: this installer's checkout must be the run's commit (and release), or
  the restore stops, since only that gives an empty migration plan (an upgrade is S9). Its modules are
  the run's selection, from the run's module storage, each checked by the image's own verifier against
  the run's modules record; nothing is fetched. Its initial owner and breach check are the run's.
  Answers may repeat any of these; one that differs is refused.
- **The audit signing key, proved (§15 step 4).** The kit gives K, and its record on the share the
  signing key's fingerprint, so nothing more is typed. Without a kit, or where its record is gone, the
  restore asks for K, from recovery record 2, or for the signing key's
  `ekklesia-audit-key-v1 <fingerprint> <public key>` line that `create-audit-key.sh` printed when the
  key was made and you kept off the server (or its fingerprint alone). K reads the keys repository's
  listing whole, as the prune reads a listing (every snapshot this computer's signing key, or the
  restore stops), then its newest copy; the key passes from restic to `openssl` through a pipe, never a
  file, and its fingerprint must be that one, or the restore stops before anything of the instance is
  composed. A proof restore keeps only the fingerprint (`<STATE_ROOT>/<instance>/restore-key`): its
  audit worker never runs with the key. A restore continued later reads the recorded copy again with
  the kit, or the K and the line typed then, and proves it again unless both still agree with it.
- **Restored, never generated.** Every env file, so the credentials match the dump's roles, the
  objects' identity and each other; the installation CA with its server certificates; and, where the
  run had one (`CERTIFICATES=private-ca`), the site CA, which every member's device trusts. Each must be
  whole or the restore stops (trust is never made again silently). The site certificate is not
  restored: the install run that takes the instance over issues it again from the site CA. A run with
  no site CA leaves none, and a takeover with `private-ca` then makes one, as a first install does.
  The restore's record says which (`site-ca=` in `<STATE_ROOT>/<instance>/restore`): a site CA that
  was restored, or made by the takeover, and is then lost before the takeover finishes stops it as any
  missing site CA does, and is never made again. A run whose network answers say
  `CERTIFICATES=private-ca` but whose files hold no site CA is incomplete: the restore stops, and never
  takes it for a run that had none.
  Only what this host's answers
  decide is set again: its host names and the settings made from them, and a superuser password for the
  new cluster alone, removed by its own step as an install run removes it. The storage-encryption
  verifications come back and are voided at once: what was attested of the old host's storage says
  nothing of this one's. Dashboard mail's settings, the audit signing key and the backup's credentials
  are not restored.
- **The database.** The roles provisioned; the run's dump streamed from the share into the empty
  database as the owner role (`scripts/restore-database.sh`: `pg_restore --no-owner --no-privileges`
  into psql), never written to a disk; the roles provisioned again. It is one transaction, which
  also records the run and its dump's snapshot as the comment on schema public, so the database
  itself says whether the dump committed: a restore interrupted just after it never restores it
  twice, and never refuses its own tables. A database that holds tables the restore did not commit
  is refused.
- **The objects.** Imported into the new object storage as the installation's own storage identity
  (`storage-import.js`), from a file only the image's user reads, removed when the import ends. A
  bucket's listing is read whole or not at all. An object already there with the backup's size,
  checksum and metadata (and content type, where the backup recorded one) is kept; any other is
  refused, and nothing is overwritten or removed: each object is written only where none has its key.
  Whenever the step is verified again, object storage itself is read back (`storage-import.js
  --check`, which writes nothing): an object missing since is imported again, and one that is no
  longer the backup's stops the restore.
- **The migration plan** against the restored database must be empty: nothing is migrated.
- **Isolated from the start.** From its Compose step on, the instance runs with an overlay of its
  own, `<ETC_ROOT>/<instance>/isolation.yaml` (mode 600), which every later command adds: its one
  outbound network is internal too, so nothing of it reaches beyond this host, and nothing is
  published. Its audit worker has no signing key: a proof never starts a signer with the live key, so
  its checkpoints are unsigned. No mail, backups, ingress or tunnel exist for it.
- **Every anchors copy.** Read with R′ from the anchors repository, oldest first, into
  `<STATE_ROOT>/<instance>/restore-anchors` (each read whole before it is kept), and kept there as the
  evidence the check used, with an inventory, `copies`, of each copy's whole snapshot id and the
  digest of its bytes. The repository's listing is read whole, as the plan reads it, or the restore
  stops. A restore interrupted once the inventory is written continues from it, reading nothing
  again, while every copy still matches it. Without evidence there is no check: a share with no anchors repository for the computer, a
  repository with no copy, or one without the copy the run's manifest names stops the restore here,
  as its plan says, before anything starts. Then the share is unmounted.
- **The check, before anything starts.** `audit-verify.js --restore-check`, with every copy, compares
  the restored database's audit history with the anchors (§15's table), before any restored service
  can add a link to it. `verified` and `unanchored-tail` proceed. `expected-truncation` (the anchors
  hold links written after the run) proceeds once each restore gap the check recorded is acknowledged,
  as `restored-from-backup`, in the audit service, each checked against its anchor among the same
  copies. Anything else **stops the restore for good**: the instance is recorded as stopped, never
  started, never continued and never acknowledged; discard it and restore a run whose history agrees
  with the anchors, or investigate. Once the check passes, whatever its result, each gap an earlier
  restore acknowledged is acknowledged again the same way when the database holds its
  acknowledgement and this host has no marker of it (#240): a backup carries the database and never
  the audit directory, so after a restore onto another host or as another instance Doctor would
  count it for nothing. On the host that made them, nothing is acknowledged again. One that cannot
  be checked against its anchor stops the restore, nothing started. Only a gap acknowledged as
  `restored-from-backup` alone is made again: one an operator acknowledged as `investigated` or
  `other` is named and left to an operator, and Doctor keeps the restore isolated until they
  acknowledge it in the new instance's audit service. The whole report is in
  `logs/restore-check.log`. The result,
  in `restore-check`, is bound to the inventory it was made against (`evidence=`): a restore
  continued later relies on it only while the inventory and every copy's bytes are unchanged. If they
  changed, the restore stops, nothing started, and is never checked again over other evidence:
  discard it and restore again.
- **Started isolated, then Doctor.** Every service starts, isolated, and Doctor must report READY with
  the checks an installation needs. The instance is then recorded as `proved`, with the check's result,
  how many anchors copies it read, and that it is wiped once the proof is accepted; `status` shows it.
- **Interrupted?** Run the same command again: it continues from the same run, in the same mode,
  verifying again every step it had finished. Its record is `<STATE_ROOT>/<instance>/restore`. An
  instance that was restored is never restored again; discard it first.
- **What it staged** (the run's files, and the storage identity's file, with the copy written
  before it is renamed into place) is removed before anything of the restore starts, and again
  however the restore ends; any that could not be removed is named, with the command that removes
  it, and the restore fails, starting nothing. A restore killed outright leaves them until it is run
  again, which removes them.

```sh
sudo deploy/ekklesia-install restore --mode proof --answers restore.env
```

#### Taking over

A `takeover` restore makes a verified backup run the live installation on this host, after a planned
migration or the loss of the old host (ADR 0102 §15). It runs the proof's steps, with these
differences, and then `install` takes it over.

- **The old host fenced first.** When the old host is reachable, fence it there (below, *Fencing the
  old host*). Before anything is made, the restore lists what fencing is, and you confirm it by typing
  the instance's name: the share account's password changed on the storage
  server (and `RESTORE_SHARE_CREDENTIALS` holding the new one), every connection the old host holds to
  the share ended there, the old host cut off from the network or stopped, and nothing of the
  installation served by it (its DNS name, tunnel connector or ingress gone or moved). The installer
  cannot see the storage server: this is your confirmation, and the restore stops without it.
- **An old server that still runs is seen** by its claim on the share ([Which server is in
  charge](#which-server-is-in-charge)): it gave a sign of life in the last three minutes. The restore
  then stops before anything is made, since what was added there since the run would be lost. Fence it,
  or turn it off and wait three minutes, or give `--even-if-running`: it then stops by itself once this
  one takes over. An account that can only read the share works too, and takes three minutes longer to
  tell. A run from before there were claims says nothing of it. Nor does a missing sign of life show that
  the old server is off: it may only be cut off from the share, and then it goes on running. One that
  falls silent before it has said that it stopped keeps the takeover isolated, until you have turned it
  off and run `install` with `--old-server-off`.
- **The installation's own names,** or new ones. `HOSTNAME` and `STORAGE_HOSTNAME` must be the run's: a
  takeover becomes the installation. `--new-address` restores it at others instead, for a church whose
  old address is gone or is to change (ADR 0135 §10). Everything in it comes back, but what belongs to
  the address does not: everyone signs in again, and every screen is paired again. The restore's record
  keeps the choice, so a restore continued later gives it again. At a new address:
  - **the site CA** of a run with `CERTIFICATES=private-ca` is not brought back, since it vouches for the
    old names alone. A takeover with `private-ca` makes a new one, which every device trusts once;
  - **a tunnel the installer made** comes back as below when `CLOUDFLARE_ACCOUNT_ID` and
    `CLOUDFLARE_ZONE_ID` are the ledger's, or left out. With others, or another `PROXY` or `TUNNEL`, it
    is left at Cloudflare: the install run writes down what is there in
    `<ETC_ROOT>/.cloudflare-cleanup/<instance>-<installation id>-old-address` (root's, mode 600, no
    credential), to delete in your account, and then forgets it here.
- **The live signing key.** Proved by its fingerprint as in a proof, then restored into
  `<ETC_ROOT>/<instance>/audit-key` in the form the audit worker reads, with its public half beside it
  as `create-audit-key.sh` leaves one (the anchors tick binds each copy to it). The instance runs isolated
  with it, so its checkpoints are signed, and the restore ends `verified`, still isolated.
- **Taken over by `install`.** `sudo deploy/ekklesia-install install --answers <file>`, with the
  installation's own answers: its `PROXY`, `PRIVATE` and ingress, and its `BACKUP_SHARE` with
  `BACKUP_SHARE_CREDENTIALS` holding the share's new password. The run makes every check that can
  refuse it first (the tunnel and proxy checks, and the host names claimed under the host name lock),
  claims the installation on the share, waits for an old server that still ran to say that it has
  stopped, and records how the installation is reached (its `PROXY` replaces the restore's `none`, and its
  `PRIVATE` the one recorded with it, which decided nothing there). Only then does it stop the
  isolated services and remove the isolation overlay, and it brings the instance onto the network
  through its normal steps, under their normal authorization. A refused run leaves it isolated and
  `verified`, and so does one that finds that another server took charge since the restore began. Until every step has run, `status` shows it as being taken over, not yet the live
  installation, and only `install` continues it, held to the `PROXY` and `PRIVATE` it began with; then
  it is recorded `taken-over`.
- **Its backups continue in the run's repositories, and only in them.** The restore records each
  repository it read the run from (data, anchors and keys) by its restic identifier, and a restore
  continued later reads only those. The install refuses a repository whose identifier differs before
  adding a key to it or backing up the signing key into it (the same paths on another share, or another
  repository the same key opens), and a keys repository that is gone: it never makes one in its place.
  `BACKUP_COMPUTER` is the run's (another is
  refused: new repositories belong to recovery from a compromise). The new backup service has new
  REST credentials and unattended keys. At a terminal, the install run asks for the recovery kit's code
  and adds this host's keys to the data and anchors repositories with it, each proved by opening its
  repository first. **The kit keeps working, with the same code.** Only the share's password on it
  changed, with the fencing: the run shows the new one, to write on every copy. From two recovery
  records instead, it asks for R and R′, then K, and makes both records again, with the same keys, the
  share's new password and a new keys REST password: write each down twice and type it back, then destroy
  the old copies, which hold the same keys. Without a terminal, the install run changes nothing,
  isolation included (or set `BACKUP_SHARE=later` to set backups up later).
- **A tunnel the installer made** (`TUNNEL=managed`) comes back closed. The restore puts back its
  journal and Cloudflare ledger, with the fence, and records the account and zone they were made in:
  never its connector's token or clearance (ADR 0123). Its restore check proves the ledger one
  `tunnel-provision` can work from, as a backup does, before anything starts; a ledger that fails it
  stops the restore. The journal stays bound to the old host, so no
  connector starts and nothing calls Cloudflare. Take it over with `PROXY=tunnel` and `TUNNEL=managed`
  (the account and zone are the ledger's; others are refused before it leaves isolation): the run takes
  over everything else, says the tunnel waits, and exits 4. Then stop the old host's installation if it
  still runs, and bind the tunnel here with `tunnel-provision`, the administrative token and the
  tunnel's name: it takes down at Cloudflare what the old host's generation made (its tunnel only once
  Cloudflare lists no connector of it), then makes a new one here. An install run with the token then
  publishes it ([A tunnel the installer makes](#a-tunnel-the-installer-makes)). A proof restore never
  puts the tunnel back.
- **The old host's keys** stay in the repositories: `status` lists each as a key the record does not
  name. The share's new password is what keeps the old host out until you remove them, at a terminal,
  once the old host is fenced ([Removing an old host's keys](#removing-an-old-hosts-keys)).

```sh
sudo deploy/ekklesia-install restore --mode takeover --answers restore.env
sudo deploy/ekklesia-install install --answers answers.env
```

#### Moving to another server

`move` takes an installation that runs off its server, to be restored on another (ADR 0136 §3). Unlike
`fence`, it can be undone until another server has taken over:

```sh
sudo deploy/ekklesia-install move --plan --instance main      # checks, and says for how long; changes nothing
sudo deploy/ekklesia-install move --instance main             # asks for the instance's name
sudo deploy/ekklesia-install move --cancel --instance main    # brings it back here
```

- **Before anything stops,** it checks that the installation has a share with claims ([Which server is
  in charge](#which-server-is-in-charge)), a recovery kit with its record there, that a backup of it was
  checked by restoring it, and that the share has room for another one. One from before the kit, with two
  recovery records, [makes a kit first](#making-a-new-recovery-kit).
- **One last backup,** with nothing running that could add to it, then checked by restoring it once, as
  [the weekly check](#the-weekly-restore-check) does. From here on nobody can use the installation. When
  the backup or its check fails, it runs again as before.
- **Then this server lets go:** its next claim says so and names that backup. The installation stops
  here as it does once another server is in charge, and stays stopped after a restart. Nothing is deleted.
- **On the new server,** a [takeover restore](#taking-over) brings that backup back. The old server needs
  no fence for it. Change the share account's password afterwards if the old server leaves your hands.
- **`--cancel`** claims to be in charge again, with the number a takeover would need, so only one of the
  two gets it. It then opens the tunnel path that the move closed, and runs `install` with the answers
  this server was last installed with. Once another server has taken over, it refuses.
- **Interrupted, it leaves one server that can go on.** Before the claim, the installation starts again
  by itself. After it, the server finishes stopping. While the share can't say whether the claim was
  written, nothing starts until it answers. A `--cancel` that was cut off goes on when it is run again,
  or by `install`, once the share says that no other server has taken over since.

#### Bringing it back to a server it left

Once another server has taken over, its data is newer, so the copy that stayed on the old server never
simply starts again (ADR 0136 §6). It stays there, stopped:

- **The installation comes back as it is by now:** move it away from the other server, then restore its
  newest backup here, or only restore it when that server is gone. It is a [takeover
  restore](#taking-over) as on any server, with `INSTANCE` a name that nothing here has: the setup page
  takes `main-2` after `main`. The copy's host names and address are free for it. The copy itself is not
  read or changed.
- **The copy can be discarded** (`discard --instance main`) once the installation runs here again and a
  backup of it was checked by restoring it. Until then `discard` refuses.
- **When the other server is gone and made no backup of its own,** `move --back` starts the copy with the
  data it stopped with. Everything entered on the other server is lost, and it asks for the instance's
  name first. It claims to be in charge, so the other server stops if it is ever switched on. A change of
  the modules that this server stopped in the middle of is finished or undone first. While it can't be,
  nothing else starts.
- **It refuses** when any of these isn't so, or can't be told:
  - no backup on the share is newer than this copy, also by the share's own clock;
  - no server since has taken its backups to another place, or was moved away from;
  - no server since has given a sign of life for three minutes;
  - nothing answers for the installation, at its host names or at the address it had;
  - the other server didn't replace a tunnel that the installer made.
- **None of that shows that the other server is off** (ADR 0136 §8). Switch it off, leave it off, and say
  so with `--old-server-off`. It needs `curl` on this server.

```sh
sudo deploy/ekklesia-install move --back --old-server-off --instance main
```

#### Fencing the old host

`fence` stops an installation on its old host for good, once another host is, or is about to become,
the live installation (ADR 0102 §15). Run it on the old host before the takeover, after you type the
instance's name (`--confirm <name>` in a script):

```sh
sudo deploy/ekklesia-install fence --answers answers.env
```

- **It records the fence first.** From then on, `install`, `configure`, `backup`, `maintenance`,
  `tunnel-provision`, `ca-rotate` and `proxy-client` (all but `list`) refuse the instance, so nothing
  starts again what the fence stops.
- **Then, in order,** it closes the tunnel's path (for `PROXY=tunnel`), removes the nightly
  maintenance's, the anchors', the claims' and the modules' timers, stops every container of the
  installation and of its backup service, and unmounts the backup share and removes its unit.
- **It reports only what it confirmed.** A timer counts as removed once systemd answers that it is
  stopped and no longer loaded, and the share as unmounted once the kernel's mount table, read whole,
  shows nothing at its mount point. Until then the fence stays unfinished, and this installation's
  claim on the timer or the share's unit stays, so a second run finds them and finishes.
- **Nothing is removed.** The containers, their volumes, configuration and logs stay, for an
  investigation. Nothing on the share is touched, and Cloudflare and the share's server are never
  contacted.
- **Change the share account's password on the share's server next,** and end the connections the old
  one opened. That is what keeps a copy of the old password out.
- **Interrupted, run it again.** It finishes the fence without asking again, and a second run on a
  fenced instance confirms that nothing of it runs. `status` shows the fence.
- **There is no undo.** A fenced instance comes back only by a restore. `discard` still removes it,
  under its own rules (below): an instance with a backup is never discarded.
- **An old host you can't reach** is cut off at the network instead: block its switch port or address.
  If it ever comes back, fence it off the network before you reconnect it.

#### Removing an old host's keys

After a takeover, the old host's unattended keys are still in the data and anchors repositories, and
whoever holds that host's key files could open them. The append-only backup service never removes a
key, so this, like a prune, is **an operator at a terminal, with the recovery kit** (ADR 0102 §15).
Run it on the new host once the old one is fenced or gone:

```sh
sudo deploy/ekklesia-install maintenance keys --instance main
```

1. **This host's own keys are read first,** through its backup service. They are never removed, nor
   is the recovery key that opens each repository.
2. **The kit's code, typed** (or R, then R′, from recovery record 1): each key must open its repository
   and be the one this installation recorded. The screen is cleared after it. They reach restic on its standard input
   alone, never an argument, a file, or the output, and the command refuses to run with shell tracing
   on.
3. **restic works on the repositories directly,** on the encrypted share, in the prune's container
   with no network at all. The keys repository is never given to it: K is its only key.
4. **Every other key is shown,** each with when it was added, and **nothing is removed until you type
   the instance's name.** Remove them only once the host that holds them is fenced or gone: a running
   host whose key is removed can no longer back up. Each repository's list of keys is read whole, as
   restic writes it: a list that is torn, or holds anything restic would not list, stops it.
5. **Both repositories' keys are read back,** whole again: what was removed is gone, and R, R′ and
   this host's own keys are still there.

It takes the instance's lock and the anchors' lock, so no backup, check, prune or anchors copy runs
meanwhile. Locks restic finds stale in a repository (one a stopped run left, 30 minutes after its last
refresh) are removed first; a live one never is, since another computer may be restoring from the
repository or checking it. While one remains in either repository, nothing is removed: run it again
once that restic has finished. The result goes to
`<STATE_ROOT>/<instance>/backup-keys-status`, and `status` shows the last removal. With nothing to
remove, it says so and asks nothing more.

#### Restoring in place

An `in-place` restore puts a complete run of the installation's own in the place of its data, on its
own host: what an upgrade's rollback goes back with once the upgrade has begun to change the database
(ADR 0102 §15). It replaces only the data, its database, its objects and its module storage, and keeps
what was replaced aside until you remove it. The installation's configuration, credentials, internal
trust, audit signing key, backups, proxy and tunnel stay as they are.

```sh
sudo deploy/ekklesia-install restore --mode in-place --instance main --plan
sudo deploy/ekklesia-install restore --mode in-place --instance main [--run <run>]
sudo deploy/ekklesia-install restore --mode in-place --instance main --put-back
sudo deploy/ekklesia-install restore --mode in-place --instance main --remove-replaced
```

`--instance` alone reads the default roots, as `status` does; `--answers <file>` names other roots,
and any answer it gives goes over the installation's saved ones. It reads the installation's own
backup share (`BACKUP_SHARE`) with the share account it already has, under its own `BACKUP_COMPUTER`.

- **Only a run of what the installation is now.** The run's composition and modules record must be
  the installation's, and this installer's checkout that composition: its migration plan is then empty.
  A rollback switches the composition back first. The plan says whether the run is the installation's
  own composition. So a run made before a module was added or removed is restored in place only once
  the same modules, at the same versions, are installed again.
- **Attended.** The recovery kit's code typed (or R and R′, from recovery record 1); the keys repository
  is never read: the signing key stays the installation's own.
  Once every check has passed, it says what is lost (everything the installation recorded since the
  run) and asks you to type the instance's name.
- **Room for what it keeps.** Object storage's volume is copied whole before it is emptied, so the
  filesystem Docker keeps its volumes on needs room for the copy, with 1 GiB to spare; the restore
  measures it before anything is set aside, and stops if there is not.
- **Set aside, never deleted.** Every service of the instance stops. Then, each once, its progress
  recorded so a run that goes on never sets aside what the restore has put in its place: the audit
  worker's state copied to `<STATE_ROOT>/<instance>/in-place/audit.before`; the database renamed
  `<database>_replaced_<id>`, which accepts no connection (`scripts/set-aside-database.sh`), and a new,
  empty one made and provisioned; the objects copied into the volume
  `<project>_object-storage-data-replaced-<id>`, read back and compared whole, then emptied where they
  were; module storage moved to `<STATE_ROOT>/<instance>/modules.replaced-<id>`.
- **Restored isolated, as a takeover is.** The run's database, objects and module storage, with
  `PROXY=none` for its own steps and the isolation overlay, never the proxy's or the tunnel's overlay:
  nothing reaches it. Its audit history is checked against every anchors copy and against this host's
  own checkpoint file as it was when the services stopped, which holds what was checkpointed after the
  run: the check names that as the expected truncation and acknowledges it, so the audit worker keeps
  the file in `retained/` and goes on from the restored head. A stop leaves it isolated
  (below). Then every service starts, isolated, and Doctor must report `READY`.
- **Out of isolation by an install run.** In the same command, an install run with the installation's
  own answers starts it again as it is set up, under its normal steps and authorization; only then is
  it recorded `restored`. Its record is `<STATE_ROOT>/<instance>/in-place/record`, its own: the record
  of a restore that made the instance stays as it is.
- **Nothing else runs meanwhile.** Until it is restored or put back, `install`, `configure`, `backup`,
  `maintenance`, `upgrade` and every other command that would start, change or back up the instance
  refuse it, and `status` says where the restore stands and the one command that goes on. Interrupted,
  run the same command again: it continues from the run it began with, checking every step.
- **`--put-back`** (with the instance's name typed, or `--confirm <name>`) works until the restore is
  recorded `restored`, a stopped one included: it puts the database, the objects, module storage and
  the audit worker's state back as they were, removes the run's, and starts the installation as it was
  by an install run. Interrupted, run it again: it goes on from where it stopped.
- **`--remove-replaced`**, once it is restored and you are satisfied, removes what was kept aside, for
  good, after you type the instance's name. Until then nothing is put back: the installation has
  written to the restored data since. A later in-place restore waits until it is removed.

#### Replacing credentials

`rotate` replaces every credential the installer generated and keeps on this host, on the live
installation, together (ADR 0102 §15). Use it when one may have been copied: someone who held this
host's configuration and should no longer, a lost copy of it, or a host that was looked into. It asks
you to type the instance's name (`--confirm <name>` in a script):

```sh
sudo deploy/ekklesia-install rotate --instance main
sudo deploy/ekklesia-install rotate --answers rotate.env   # with the share account's new password
```

It replaces:

- **the identity secret** (`EKKLESIA_IDENTITY_SECRET`): every sign-in cookie made with the old one is
  refused, so **everyone signs in again**;
- **the database roles' passwords** (runtime, sealer, backup and owner), and the secret each module's
  own password is made from, provisioned again. PostgreSQL starts again, which ends every session the old passwords opened;
- **object storage's keys** and the backup's own storage identity, which object storage reads as it
  starts again, keeping no other;
- with backups, **the backup service's two REST passwords**, its server started again and each
  repository opened with them; and, when you give it, **the share account's new password**: change it
  on the share's server first, then put `BACKUP_SHARE_CREDENTIALS=<file>` (a file like the one the
  install took) in an answers file of its own, which may also name `INSTANCE`, `ETC_ROOT` and
  `STATE_ROOT` and nothing else. The share is mounted again with it. The same password as before is
  refused;
- **the certificate authorities, and every certificate they issued** (ADR 0112 §8, "Compromise"):
  - **the installation CA**, with `ca-rotate`'s mechanism and none of its overlap: the new CA is
    trusted beside the old everywhere the installation controls, every server certificate is issued
    again from it and verified against it alone, then the old CA leaves every bundle and is archived,
    root-only, in `tls/archive/`. All in one run, with no confirmation between. A `ca-rotate` under
    way is set aside and archived the same way, since the CA it was bringing in was on this host too;
  - with backups, **the backup service's own CA** and its server's certificate;
  - with a listener for proxies on other machines, **its client CA**: the listener is closed, every
    proxy's certificate is revoked (and any key made here deleted), and the old CA is archived in
    `routing/client-ca.archive/`. The listener stays closed until a proxy is paired again with
    `proxy-client issue`, from a request made on that machine; it then opens as it does today, the
    address check still holding;
  - with `CERTIFICATES=private-ca`, **the site CA**, the same way as the installation CA: the site
    certificate is issued again from the new one and verified against it alone, then the old CA is
    archived in `routing/site-ca/archive/`. A `ca-rotate --site` under way is set aside the same way;
    the old CA that the site certificate in service needs stays trusted until it is reissued.

What else the env files hold stays as it is: settings, the mail relay's password, module secrets.

- **It checks first, and changes nothing if anything is wrong:** the install finished (Doctor passed),
  the instance is not fenced or being restored, its services are running and healthy, its
  credentials have the shape this installer writes, and its certificates are whole with no renewal
  waiting to be verified (`maintenance certificates` says what to do otherwise).
- **It stages the new set first,** in `<ETC_ROOT>/<instance>/rotate`, root's alone, and commits it in a
  journal, `<STATE_ROOT>/<instance>/rotate`. Until then nothing in service has changed. From then on,
  `install`, `configure`, `backup`, `maintenance`, `tunnel-provision`, `ca-rotate`, `proxy-client`
  (all but `list`) and `upgrade` refuse the instance until the rotation ends. `fence` and `discard`
  don't.
- **Then, in order,** it stops api and audit, writes the new files, provisions the roles, starts
  PostgreSQL and object storage again, then api and audit, rotates the installation CA (restarting
  each service as its certificate is issued again) and the site CA, replaces the client CA, starts
  the backup service again with its new CA, certificate and passwords (mounting the share again first
  when you gave its new password), and runs Doctor. The services are down or restarting for a few
  minutes. It holds the anchors' lock, so no anchors copy runs meanwhile.
- **The share is mounted again only through this installation's own mount unit,** as it wrote it, and
  only over its own share: that is checked before the new password is staged, and again before every
  restart. The rotation ends only when both repositories open with the new passwords **and** are the
  ones this installation made, by the identifiers it recorded: a share holding other repositories
  stops it, committed, until the right share is mounted and it is run again.
- **Interrupted, run it again.** It finishes the same set without asking again: every act repeats
  safely. If the staged set is gone or changed, it stages a new one and applies that whole. If the
  share refused its new password, run it again with the right file. `status` shows a rotation that
  didn't finish, and when the credentials were last replaced.
- **A backup made before the rotation** holds the old credentials in its copy of the configuration,
  beside the database as it was then. A restore from it brings both back together; run `rotate` again
  afterwards if the old ones may have been copied.

It doesn't change what this host doesn't hold alone, and lists each at the end, with where to change
it: the share account's password (unless you gave it), the mail relay's password (**Settings →
Email**, or `EKKLESIA_SMTP_PASSWORD`), module secrets, the tunnel's token (in Cloudflare, then
`tunnel-provision`), and a DNS provider's token. Nor the recovery keys R, R′ and K, or each
repository's unattended key: every key of a restic repository opens its one master key, so a new key
keeps out nothing that a copied old key opens with the repository's data. Only new repositories do
that, after a compromise.

**Then give the new installation CA to whatever outside the installation trusts it,** at once: until
it has it, it cannot verify the installation. The run lists each: your proxy (`PROXY=existing` reads
the copy in the routes directory, and `PROXY=other` the routing endpoint's; reload it), and each proxy
on another machine, which also needs pairing again. With `private-ca`, **every device that trusted the
old site CA** refuses the sites until it trusts the new one: remove the old one from each and trust
the new one, after checking the fingerprint the run printed
([Getting the site CA onto devices, securely](#getting-the-site-ca-onto-devices-securely)).

#### Recovering from a compromise

When the host, or a credential on it, is suspected or known to be exposed from a time *T*, the
installation is restored on a clean host from a backup made before *T*, and everything the attacker
could have read or held is replaced (ADR 0102 §15, compromise recovery). A takeover restore with
`--compromised-from` does the restore's part:

```sh
sudo deploy/ekklesia-install restore --mode takeover --compromised-from 2026-12-01T09:30Z --answers restore.env
```

Before you run it:

1. **Cut the old host off for good.** Block its switch port or address; it is never reconnected.
   Revoke its certificate for the installation's name, and move the name, a tunnel connector or any
   ingress away from it. Keep its disks as evidence if you want them.
2. **On the storage server:** change the share account's password, end every connection the old host
   holds, and expose the newest snapshot from **before *T*** read-only, or roll the share back to it.
   Point `RESTORE_SHARE` at it (or, if the snapshot can't be read, at a share holding the offsite
   copy's version from before *T*), with `RESTORE_SHARE_CREDENTIALS` holding the new password.

What it does, beyond a takeover's steps:

- **"Before *T*" comes from the storage server.** A backup's own times are set by the host that made
  it, which held the keys to add backups, so they cannot show what existed before *T*. The restore asks
  you to confirm that the share is that snapshot and that the old host is cut off, by typing the
  instance's name. It also stops before anything is made if the share holds any run, or any anchors
  copy, recorded at or after *T*: that share is not the snapshot from before *T*, or *T* is wrong.
  `--compromised-from` takes an ISO 8601 time with its zone, never one in the future, and continues
  only from the same *T*.
- **Every credential the installer generated is made new, never restored,** as `rotate` replaces
  them: the identity secret (so a cookie the old host signed is refused), each database role's
  password (provisioned on the new cluster), object storage's keys, and the backup's own credentials,
  which a takeover makes new anyway. The rest of the env files comes back as the run had it: settings,
  the mail relay's password and module secrets. The restore lists those at its end, with the tunnel's
  and a DNS provider's tokens: change each where it is kept before the installation serves again.
- **The installation CA and its server certificates are made new,** as an install makes them
  (`init-tls.sh`), never the run's: the CA's key was on the old host. A proxy of your own that
  verifies the installation (`PROXY=existing` or `other`) must trust the new `ca.crt` instead.
- **The site CA is made new too,** where the run had one (`CERTIFICATES=private-ca`), never the run's,
  for the same reason. The takeover issues the site certificate from it. Every device that trusted the
  old one must remove it and trust the new one, after checking the fingerprint the restore prints
  ([Getting the site CA onto devices, securely](#getting-the-site-ca-onto-devices-securely)); the
  restore lists it with what is held elsewhere.
- **The signing key is replaced, never restored.** The keys repository is not read: the key in it is
  the one to distrust, which the recovery kit's record names. Without a kit or its record, you type the
  old key's `ekklesia-audit-key-v1` line (or its fingerprint). A new key is made as
  `create-audit-key.sh` makes one, and its line is shown: keep it off the server, with the old one.
- **The old key is recorded as suspect from *T*,** after the history is checked against every anchors
  copy, in the audit service (`audit-suspect-key.js`, ADR 0080 A8): every anchors copy read from the
  snapshot is the evidence. A checkpoint the old key signed counts only where one of those copies holds
  it, never by its own time; Doctor and `audit:verify` apply the marker
  ([what it changes](../docs/development/security-audit.md#a-signing-key-suspected-exposed)).
- **Every session ends, and every password is replaced** with one nobody knows, before anything
  starts (`account-recovery.js --end-every-session`, then `--invalidate-passwords`, as the owner
  role). Accounts and their sign-in methods stay: each person sets a new password through password
  reset. The backup from before *T* held every password's hash too, so none of them is kept.
- **The storage-encryption attestations** come back voided as a recovery's (`void-recovery`).

It ends verified and isolated, and `status` shows it as a compromise recovery. Change what the
restore listed as held elsewhere, then take it over **at a terminal**, with the installation's own
answers, `BACKUP_SHARE` naming the backup share (never `later`), and a `BACKUP_COMPUTER` that is not
the old host's:

```sh
sudo deploy/ekklesia-install install --answers ekklesia.env
```

What the takeover does, beyond an ordinary takeover's:

- **New backup repositories, never the old ones.** An ordinary takeover continues in the run's
  repositories; this one makes new data, anchors and keys repositories under the new
  `BACKUP_COMPUTER`, with new unattended keys and a recovery kit of their own, which you write down as
  on a first install. The same `BACKUP_COMPUTER` as the run's is refused
  before anything is changed: the old host could open those repositories and add to them. They stay
  on the share, untouched, treated as readable by the attacker. Keep them, and their kit, for as
  long as you might need the history from before *T*. The new signing key goes into the new keys
  repository.
- **The owner sets a new password here, at the terminal,** before anything is published
  (`reset-owner-password.js --reason compromise`, ADR 0117): the restore replaced every password with
  one nobody knows, and mail, which a reset link needs, may not work until the relay's password is
  changed. The installer asks for the address the owner signs in with now (Enter for `OWNER_EMAIL`,
  the bootstrap's, which the owner may have changed in the Dashboard since), or takes it from
  `RECOVERY_OWNER_EMAIL`; the command resets it only if it is a platform owner's. The installer never
  reads the password; the command reads it from the terminal and records the reset in the audit
  history. Without a terminal the takeover stops before anything is changed. Everyone else sets a new
  password through password reset once the installation serves.
- **Nothing is published, and the takeover is not recorded, until all of it is made:** the owner's
  new password, the new repositories and their recovery kit, each verified as its own step
  verifies it. Until then every install run needs a terminal, and stops before publishing if one of
  them is missing; it continues where it stopped.
- **The record keeps what the recovery was:** `status` names the suspect key, the new computer, and
  that the old computer's repositories stay. The restore's record keeps `compromised-from` and
  `suspect` after the takeover.

#### Internal certificates

The installation's own CA, in `<ETC_ROOT>/<instance>/tls/`, signs the database's and object storage's
server certificates, and with `PROXY=other` or `PROXY=tunnel` the routing service's (ADR 0112 §8). It
is never the CA of a certificate a browser sees. The installer keeps these certificates current:

- **Renewed automatically.** Every install run's `tls` step, and `maintenance certificates` below,
  renew a server certificate once less than a third of its lifetime is left, or when it no longer
  matches its key, its CA or its names. The new pair is issued from `ca.key`, for exactly the same
  names, and written beside the old one. It is put in place by a journal and two renames, and the
  service that serves it is restarted. Only once the service is verified, from where its clients
  connect, to serve the new certificate by name and chain does the renewal count as done. The routing
  service's is served by `routing-remote` too, the listener for proxies on other machines
  (`PROXY_LISTEN`): it is restarted onto the new certificate, and checked to hold it, healthy, first.
  A configured `routing-remote` whose container is not running never counts as serving it, and the
  installer does not start a listener that was stopped: the renewal waits until it runs again.
  What this check proves, and what it does not: its listener refuses this host's own handshake by
  design (ADR 0114), so it is not a handshake. It reads, from inside `routing-remote`, the digests of
  the certificate and trust files it loaded when it started, and compares them with the ones on disk;
  the name and chain are the ones verified at the routing service, from the same file. A live
  handshake from a permitted proxy is the attended check's (`proxy-client verify-source`).
- **Pending until verified.** When the new certificate cannot be verified yet (the API, the tunnel's
  exposure gate or the installation's image is not running), or `routing-remote` is not running or does
  not hold it, the
  renewal is not counted as done. The previous pair is kept to put back, it is reported at once, as for
  a failure, and every run (and `maintenance certificates`) verifies it again until it is done; one
  the service turns out to refuse is rolled back then. While a renewal is pending, no other is begun,
  and the CA's rotation does not reissue or finish.
- **Never a mix.** A renewal interrupted at any point is finished by the next run: the old pair or
  the new one is in place, never a key beside another's certificate. A pair the service refuses is
  rolled back, and the old one served again.
- **Failures reported at once.** A renewal that fails keeps the certificate in use. It is reported in
  that run, by `status`, and by Doctor's `certificates.internal`, until a renewal succeeds. It fails
  when the CA's key is not on the server, or when the service refuses the new pair. A pending one is
  reported the same way until it is verified.
- **Expired is not damaged.** An expired certificate is renewed. Only missing or unreadable material
  stops a run. The run then says what to restore, or how to have a new pair issued from the CA:
  `maintenance certificates --reissue <certificate>`. It never advises discarding an installation
  whose CA can still renew or rotate.
- **Nothing is stopped** because a certificate is near its end, and TLS verification is never turned
  off. An expired certificate fails its clients' verification until it is renewed.
- **Keep `ca.key` on the server**, root-only: every renewal signs with it. Keep a copy offline as
  well. Without it, renewals fail and are reported, and what was issued keeps serving until it ends.

**The CA's end.** The CA lasts 3650 days, a server certificate 825. A server certificate is never
issued past its CA's end: once the CA has less than 825 days left, new certificates end with it.
Every run, `status`, Doctor and `maintenance certificates` report the CA's end date:

- a warning from 12 months before it;
- an error from 3 months before it. Doctor's result is then NOT READY, and an install run stops at
  its `doctor` step. The installation keeps running.

Rotate it before then.

**The daily task.** `maintenance certificates` runs unattended: it asks nothing, and needs no
terminal. It takes the instance's lock, so it never runs beside an install run, a backup or a
restore check. It:

- finishes any replacement an interruption left;
- renews what is due;
- reports the CA's end, and writes what Doctor reads;
- with the [managed proxy](#the-managed-proxy), does the hourly task's work for its public
  certificates too.

It exits 1 when you are needed: a failed or pending renewal, damaged material, or a CA within 3
months of its end (and, with the managed proxy, a public certificate's failed attempt, or one under 7
days from its end). Otherwise it exits 0, with any warning printed. With a backup share, the
[nightly backup's schedule](#the-nightly-backup) runs it once a night, after the backup. Without
one (`BACKUP_SHARE=later`), run it daily from a timer of your own, or hourly with the managed proxy.

```sh
sudo deploy/ekklesia-install maintenance certificates --instance main
sudo deploy/ekklesia-install maintenance certificates --instance main --reissue postgres
```

**Rotating the CA** (`ca-rotate`) is attended, because verifiers outside the installation trust the
CA too: your proxy, through the `ca.crt` the installer gives it (`<ETC_ROOT>/<instance>/routes/` with
`PROXY=existing`, the routing endpoint with `PROXY=other`), and each proxy on another machine
(`PROXY_LISTEN`), through the copy of `tls/ca.crt` you gave it. It has four phases. Running the same
command again resumes an interrupted one.

1. **Begin:** `ca-rotate --instance main`. A new CA is made beside the old one. A trust bundle of
   both is given to everything the installation controls: the database CA in the API's, the audit
   worker's and migrations' settings, the tunnel's connector (`PROXY=tunnel`), `routing-remote`
   (`PROXY_LISTEN`), and the copies your proxy reads. The services that read it are restarted, and
   every server is verified by name and chain. It lists the verifiers outside the installation that must take the bundle.
2. **Give the bundle to each of them.** A proxy reads its `ca.crt` when it starts or reloads.
3. **Confirm:** `ca-rotate --instance main --confirm main`, typing the instance's name. The new CA
   then signs, and every server certificate is reissued from it and verified against the new CA
   alone. It waits while any renewal is pending; a server that cannot be verified now, or
   `routing-remote` not holding its certificate, leaves the rotation where it is.
4. **Finish,** at least 24 hours later: `ca-rotate --instance main --finish --confirm main`. Every
   running server is verified against the new CA alone again first, as in step 3; if any is not, the
   old CA stays trusted and nothing changes. Then the old CA leaves every bundle, and is archived,
   root-only, in `tls/archive/`. Your proxies may then drop it.

Trust is never narrowed before the certificates that need the new CA exist, and never wider than the
old CA and the new.

**Backups keep all of it** (ADR 0112 §7): the CA's key and certificate, the server certificates and
keys, a rotation under way, and the archived CAs. A restore that finds this trust missing or damaged
never makes new trust silently.

#### Discard

`discard` removes the instance's containers, networks, volumes and directories, after you type its
name (`--confirm <name>` in a script). It is how to start again after a failed install.
- It refuses once the instance has an owner or any Account (ADR 0102 §5). Such an installation is
  the one an upgrade starts from, and is never discarded. A restore's copy is the exception, because its
  Accounts are the copy's: a proof's is discarded with them once the proof is accepted, and a
  takeover's, when it stopped or is not wanted, while no `install` has begun to take it over (ADR 0135
  §10). The installation it was taken from, and its backups, are not touched.
- It refuses, too, once the instance has a backup (ADR 0102 §5): a snapshot in its data or anchors
  repository, or its audit signing key backed up in its keys repository. When that can't be
  established, because the share isn't mounted with encryption, the backup service doesn't answer,
  or the keys repository's files on the share can't be read, it refuses as well. It decides this first, before anything is held or removed.
- It also refuses when that can't be established, for example:
  - the database volume exists but PostgreSQL won't start;
  - migrations have run but one of the Account or owner tables is missing;
  - a migration holds its lock;
  - Docker can't list the project's containers, volumes or networks, or can't say who created one.

  If an install was interrupted while applying migrations, run `install` again to finish it, then
  discard.
- **It tells an installation that was never migrated from a damaged one.** A database with no
  migration history and no Account table counts as never migrated only if this installation never
  recorded its migrations as complete. Otherwise it is damaged, and refused. Likewise, a missing
  database volume establishes nothing once the database was created.

  **A damaged installation is not discarded.** Restore what it lost, or remove it by hand, with care,
  using the Compose command `status` prints: `docker compose … down --volumes`. Then remove its two
  directories. That decision is yours, not the installer's.
- **It holds the Accounts still while it decides and removes** (`account-fence.sh`). In one
  transaction, it takes the migration runner's lock and an exclusive lock on the Account and owner
  tables. Nothing can add an Account or an owner, or start a migration, until PostgreSQL itself is
  removed. A write already under way finishes first, and is then counted.
- **With `PROXY=tunnel`, it closes the tunnel's path first,** before anything is removed, exactly as
  `tunnel-remove` does ([An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel)): every
  connection through the tunnel ends. It never touches Cloudflare: your tunnel and its routes remain
  in your account, to delete or rotate there. A tunnel the installer made is refused while its ledger
  records anything at Cloudflare, unless `LEAVE_CLOUDFLARE_RESOURCES` names it, and its cleanup record
  is then written first ([A tunnel the installer makes](#a-tunnel-the-installer-makes)).
- **The nightly backup's timer is stopped and removed** before the backup service, when it is the
  installation's own.
- **The backup service is removed and a backup share unmounted,** and its unit and empty mount point
  removed, before the instance's directories are: nothing on the share is touched, so its
  repositories stay there. It stops if the service can't be removed. It refuses, unmounting nothing,
  if the recorded unit is not one the installation wrote, if systemd loads it from elsewhere or adds
  drop-ins to it, if something other than the share is mounted on top of the mount point, or if the
  unmounted mount point holds files. **It checks this first, before it asks for the name,** so such a
  refusal leaves the database, every Docker resource and the tunnel as they were; and again just
  before it unmounts. It stops if the share can't be unmounted. Whenever it refuses or stops there,
  the report's reading of the share's transport is voided, and the voided reading is in the report
  before the unit is stopped.
- It keeps the image. Remove it with `docker image rm` once nothing uses it.
- It keeps the empty lock files, `<ETC_ROOT>/.<instance>.lock` and `.<instance>.prepare.lock`. Removing one while
  holding its lock could let two runs both believe they hold it.

#### Release compositions

`COMPOSITION=release` with `RELEASE=<version>` installs a published release (ADR 0102 §4), from a clean
checkout of its commit.

**Before anything is made,** the installer verifies the release on GitHub, never against local git
references or anything the checkout says about itself (ADR 0108 §11, §18):
- **the checkout's own files state that version;**
- **GitHub's tag and branch:** `git ls-remote` shows the tag `v<version>` (peeled, if it is
  annotated) and the branch `release/v<version>`, both at the checkout's commit. git's own
  configuration is ignored for this: no `insteadOf`, credential helper or certificate override
  applies, and only HTTPS, with certificates verified, is allowed;
- **the published release and its release authorization:** the release must be published and
  immutable (a draft is never installable), with its release manifest
  (`ekklesia-release-manifest.json`) and its release authorization's Sigstore bundle
  (`ekklesia-release-authorization.sigstore.json`) each listed once, uploaded, with GitHub's SHA-256.
  Both are downloaded and must have that SHA-256. The pinned verifier then requires everything
  [Verifying a release authorization](../docs/development/releases.md#verifying-a-release-authorization)
  lists: a signature through Sigstore's public-good instance, by
  `ZayinSoftware/Ekklesia/.github/workflows/release.yml` on `main`, started by hand on a GitHub-hosted
  runner, from the repository and owner the installer pins by their numeric IDs (a renamed,
  transferred or re-created repository fails), at the manifest's base commit; a statement covering
  exactly this manifest and its assets; and a manifest for this version that records `main`'s
  protection and CI evidence;
- **the verified manifest names the checkout's commit,** whose only parent is the manifest's base
  commit, and that base commit is in `main`'s history on GitHub. The installer fetches commits only
  (`--filter=tree:0`), never a tree or a file, and runs nothing it fetched;
- **a prerelease** needs `PRERELEASE=yes`. Whether a release is one is its signed manifest's to say:
  GitHub's pre-release flag can be edited after publication, so it is never read, and promoting a
  release changes nothing for an installation.

**What it reaches, and how.** Only GitHub's fixed origins: `api.github.com` for the release, anonymously
and at most 1 MiB; `github.com/<repository>/releases/download/<tag>/<file>` for each file, following
one redirect to GitHub's asset hosts, at most 1 MiB for the manifest and 256 MiB for a package; and
GitHub's Git, over HTTPS. A stale or failed read is refused, never retried; run the installer again
later. No credential is sent. Release reads run in
`deploy/scripts/release-authorization.mjs`, in the Node image `deploy/Dockerfile` pins by digest, on
the host's own network, as an unprivileged user with no capability and a read-only root.

**The pinned verifier** is the GitHub CLI 2.105.0's `gh attestation verify`, its archive pinned by
SHA-256 in the installer. The installer downloads it from the GitHub CLI's own release the first
time and checks it against its pin before every use. The verifier and its Sigstore trust state are
kept with the installation, in `<STATE_ROOT>/<instance>/release-verification` (owned by root, with
the two directories inside it owned by the unprivileged user the verifier runs as), so a later run
renews Sigstore's trust root from the last one it trusted. It reaches only `tuf-repo-cdn.sigstore.dev`
for that. A verifier that cannot be obtained, or a trust root that cannot be renewed, refuses the
run. Nothing in the answers can skip, weaken or replace a check, the trust root or the identity.

#### The release verifier's trust state

Once an installation has kept its verifier and trust state, `<ETC_ROOT>/<instance>/release-verification`
records it, and every later run uses only those. A run refuses, and changes nothing, when they are
missing, reached through a symbolic link, or not root's `700` directory holding `verifier` and
`trust`, each the unprivileged user's own with mode `700`. It never starts them again by itself: a
trust state started again trusts the pinned verifier's embedded root, not the last one this
installation renewed to. Restore them from a backup of the installation. Only once you know why they
were lost, remove that record, and the next run starts them again from the pinned verifier's own
trust root and keeps them.

A run interrupted while it kept them has written no record yet. The next run replaces what it left.

Each refusal says why, from a fixed list: no published release, not yet immutable, a file missing,
repeated, unfinished or too large, a signature or identity that does not verify
(`AUTHORIZATION_REFUSED`), an authorization that does not cover what was read
(`AUTHORIZATION_MISMATCH`), a manifest without `main`'s protection record (`MANIFEST_UNPROTECTED`),
or a commit that is not the base's only child on `main`. Nothing is made.

**A re-run verifies the release again,** with the kept verifier, so GitHub must be reachable. The composition
recorded in `<ETC_ROOT>/<instance>/composition` (the version, commit, manifest digest and release
repository) must match. A different release is an upgrade, which an install run refuses
([Upgrading with the installer](#upgrading-with-the-installer)). Changing an installation's kind is
refused too.

**The release repository is part of the composition.** A re-run without `RELEASE_REPOSITORY` keeps
the recorded one. A different one is refused before anything is contacted: an ordinary run never
changes an installation's trusted release source. `RELEASE_CA_FILE` may change, for a renewed CA,
and TLS verification stays on.

A release installed before the installer required release authorizations (Core up to 0.2.10) is
never acquired again by it: only a release from 0.2.11 on carries one.

The image is built with the release's version and commit. Doctor reports `Release <version>`.

#### Upgrading with the installer

ADR 0102 §5. `upgrade` upgrades the installation to a newer release. It plans the upgrade and shows
the plan; once you confirm it, it takes a restore point, starts the new release, applies its
migrations and checks the installation with Doctor. `upgrade --plan` shows the plan alone, and
changes nothing of the installation: it builds the new release's image beside the running one, and
keeps it for the upgrade.

There are two kinds, and the plan says which one it is:
- **An update that undoes itself** (ADR 0152), to a release that says it can be undone from the installed
  one. It is tried before it stays, and whatever goes wrong until then ends with the installed release and
  everything saved, by itself: [An update that undoes itself](#an-update-that-undoes-itself). A platform
  owner can start the same one from Settings → System
  ([Updating from the Dashboard](#updating-from-the-dashboard)).
- **An attended upgrade,** to any other release. One that stopped goes on when it is run again
  ([An upgrade that stopped](#an-upgrade-that-stopped)), or is rolled back by a person, until it has ended
  ([Rolling an upgrade back](#rolling-an-upgrade-back)).

```sh
sudo /path/to/its/checkout/deploy/ekklesia-install upgrade --plan --instance main      # the plan alone
sudo /path/to/its/checkout/deploy/ekklesia-install upgrade --instance main             # the newest release
sudo /path/to/its/checkout/deploy/ekklesia-install upgrade --instance main --to 0.3.1  # that release
```

**Run it with the installed release's own installer,** the checkout it was installed from. That
installer's kept verifier and trust state check the release it would go to before any of that
release's code is on the host, as an install verifies one (ADR 0108 §18). Any other installer, or
that checkout with uncommitted changes, is refused by its commit alone, before anything runs Docker
or is contacted, and told which one to run: every finished install run records its installer, in
`<ETC_ROOT>/<instance>/installed-with`. The plan verifies with a copy of the kept verifier and trust
state, removed when it ends, so whatever the verifier renews while it checks the release changes
nothing the installation keeps. An installation that keeps none is refused: an upgrade never starts
fresh ones.

**Its answers are the ones the installation was last installed with.** Every install run that goes
through its steps keeps the answers it was given (in its answers file, or typed at a terminal) in
`<ETC_ROOT>/<instance>/answers`, root's, mode `600`, beside the instance's name and roots. It leaves
out the answers that hold for one run: `CONFIRM_MIGRATIONS`, `PRERELEASE`, `RELEASE`, a restore's,
and the credential files a first run reads once (`BACKUP_SHARE_CREDENTIALS`, `TUNNEL_TOKEN_FILE`).
`PRERELEASE` is asked for again only by what may bring another release: a cancelled move and an in-place
restore bring back the one that is installed. A default is never kept, so the new release's defaults
apply. No answer is a secret. An answers file
given with `--answers` goes over them: each answer in it takes the saved one's place, so give only
what changes, with `INSTANCE`, `ETC_ROOT` and `STATE_ROOT` if they are not the defaults. An
installation without saved answers (installed before they were kept) needs its whole answers file,
or one more install run, which keeps them.

**The target** is the release `--to` names, or else the newest release the installation's release
repository has a tag for. A prerelease counts only with `PRERELEASE=yes`, given in an answers file
for this run. When the newest does not verify, the plan says why and stops: an older release is never
taken in its place, and `--to` names another. An upgrade never goes to an older release, and never
changes the installation's kind or its release repository. `RELEASE` in an answers file may name
only the release installed, or the one `--to` names.

**What it checks, and says.** Before anything else, the plan runs the installed release's Doctor,
which must pass with the audit's and the event log's protections (`audit.capture` and `events.log`)
among its required checks: an upgrade's migrations replace protections, and with them the evidence
of what they were. It also needs the install finished (every step but publishing) and backups set
up, since the upgrade starts from a restore point. Then it verifies the target exactly as an install
verifies a release, clones its tag at the verified commit into a directory it removes when it ends,
and checks the clone's files state that version.

**The new release's image,** built from that clone in the installation's builder, is tagged beside
the running one, as `<the running image's tag>-upgrade`, and kept for the upgrade; its build log is
`<STATE_ROOT>/<instance>/logs/upgrade-image.log`. A later plan of the same release and commit uses it
again; one of another release is replaced. Nothing else removes it: when you no longer mean to
upgrade, `docker image rm` it. An image under that tag that this installation did not
build stops the plan, and is neither used nor removed. With the new image, changing nothing, the plan
checks every installed module as the new release validates modules, and makes the new release's
migration plan for the database, read-only: a module it refuses, a migration that needs approval, or
a plan that cannot be made blocks the upgrade. What to do about a refused module is in
[The modules in an update](#the-modules-in-an-update). It shows what the plan would apply, never what is
applied already. With backups set up, it checks what the restore point needs: the backup service
running, both repositories there, opening with this host's keys, as the ones the installation
recorded, and room for it on this host. A backup run first copies the objects, module storage and the
configuration into its staging directory under `<STATE_ROOT>/<instance>` (the database's dump is
streamed, and needs none), so that much must be free there, with 1 GiB to spare: object storage's
volume is measured through a container, read-only and without a network. The backup share's own
room is yours to keep (its `capacity` protection, [The backup destination](#the-backup-destination)),
and the plan does not measure it: a restore point the share has no room for fails, and the upgrade
stops before it changes anything. The plan says, in plain words:
- the release installed and the one it would go to, verified, and which answers it would use;
- each thing the upgrade needs, and each check made with the new image, ✓ or ✗, and for each ✗ what
  to do;
- what the upgrade does, in order: the new release checked out into
  `<STATE_ROOT>/<instance>/releases/<version>`, and every installed module and the database's
  migration plan checked again with the image the plan built, all while the installation runs;
  then the Dashboard and its API stopped and a restore point taken, from when the Dashboard is
  unavailable and displays show their offline state; then the new release started, its migrations
  applied once you confirm them, and Doctor run;
- what a failure means: the upgrade stops and says what to run next. Until the new release first
  changes the database, a rollback only starts the old release again; after that, it restores the
  restore point, losing what changed since, and only when you choose it at a terminal.

With `--plan`, it exits 0 when the upgrade could go ahead, or when there is nothing to upgrade to,
and 1 when something blocks it or the target is refused. It ends by naming the command that upgrades.

**Confirming it.** `upgrade` without `--plan` makes the same plan, and goes on only when nothing
blocks it. It says that the Dashboard and its API stop until the upgrade ends, and how many
migrations it applies, then asks you to type the instance's name; `--confirm <instance>` confirms it
without a terminal, once you have read the plan. Nothing is changed before that. **One confirmation
covers the migrations the plan showed, and only those:** the upgrade records how many there were and
their digest, and the new release applies them, without asking again, only if its own migration plan,
made just before, shows exactly those; otherwise it applies none and stops. `CONFIRM_MIGRATIONS=no`
refuses an upgrade that has migrations to apply.

**What an attended upgrade does then, in order** (ADR 0102 §5 steps 4 to 8):
1. **Its journal,** `<STATE_ROOT>/<instance>/upgrade`, root's, mode `600`: the release it upgrades
   from and the one it upgrades to, with their commits, the migrations confirmed, when it began, the
   restore point's run, and the step it is at. While the journal is there, the upgrade is under way.
2. **The new release's checkout is kept,** in `<STATE_ROOT>/<instance>/releases/<version>`, root's,
   mode `700`: the clone the plan verified. An `--answers` file given is kept beside the journal, as
   `upgrade.answers`, for every run that goes on with the upgrade.
3. **The restore point:** a backup run of its own kind, `upgrade`, taken as a quiesced run is, with
   everything that writes stopped first ([A quiesced backup](#a-quiesced-backup)), complete and
   checked. Unlike `backup --quiesced`, it leaves them stopped for the upgrade: from here on, the
   Dashboard is unavailable and displays show their offline state. **No restore point, no upgrade:**
   when the run fails, what it stopped starts again, the journal and the kept checkout are removed,
   and the upgrade ends there, with the installed release running as before; the error says why and
   what to run once it is fixed.
4. **The hand-over.** The installed release's installer lets go of everything (its lock, its working
   directory) and runs the new release's installer, from the kept checkout, in its place: `upgrade
   --instance <instance>`, with the kept answers file and your terminal. No code of the new release
   runs before this, and none runs that the installed release's verifier did not check first.
5. **The new release's install run,** with the answers the installation was last installed with
   (and the kept answers file over them), runs every step whose inputs changed: among them the image,
   provisioning, migrations, services, Doctor and the backup schedule. Its composition must be exactly
   the one the upgrade began with, and the installation's record must name the release it upgrades
   from or the one it upgrades to: anything else is refused before anything changes. Then, before the
   first step, the installation is switched to the new release: the image the plan built becomes the
   installation's image, the installed release's is kept as `<the image's tag>-previous`, and the
   composition record names the new release. The first step that can write to PostgreSQL (cluster
   isolation when it runs again, else provisioning) is recorded in the journal before it runs: that
   is the rollback boundary, from which going back means the restore point. The migrations are
   shown, and applied under your confirmation. Doctor must pass with the audit's and the event log's
   protections among its required checks, as it did before the upgrade.
6. **The end.** The installation's history (`<STATE_ROOT>/<instance>/history`, and the record's)
   gets one `upgrade` entry: when, from which release, to which, and the restore point's run. The
   new release's answers and installer are saved: `installed-with` names the kept checkout's
   installer, the one to run from then on, and `status` says so. The previous image, any other kept
   checkout and the journal are removed. The restore point is kept as any upgrade's is
   (`BACKUP_KEEP_UPGRADE_DAYS`, [Pruning](#pruning)).

It exits 0 once the upgrade has ended, and 1 when it stopped. A run that leaves the owner step or the
backups' recovery step pending (both need a terminal) has not ended the upgrade: run it again at a
terminal.

##### An update that undoes itself

ADR 0152. `upgrade` makes one when the new release's authorization says that it can be reached from the
installed release and be undone, and names nothing in it that needs a person
([releases.md](../docs/development/releases.md)). It also needs the same PostgreSQL and object storage, or
the release's word that the old one opens what the new one writes. `upgrade --plan` says which kind it is
and, for an attended one, why.

**The installed release's installer stays in charge until it is decided.** What it does, in order:
1. **The restore point,** as in every upgrade: everything that writes is stopped, and a complete backup is
   made and checked. The door is closed: from here on nobody is answered.
2. **A copy on this host.** PostgreSQL is shut down, and its whole volume is copied into a volume of its own,
   `<project>_postgres-data-before-<number>`; the installation's configuration and records go into
   `<STATE_ROOT>/<instance>/upgrade-copy`. Both are compared with what they were copied from, and are on the
   disk before the journal says that the copy is good. The plan has checked that there is room for it: the
   database's size twice, and 1 GiB.
3. **The new release is tried.** Its installer runs as a child of the installed one's, for an hour at most: it
   provisions, applies the approved migrations, and starts the new API and audit worker behind the closed
   door and without a way out of this host. Every module has to start, Doctor may find nothing that it did
   not find before, and somebody who was signed in must still be. Its own proxy, where the installation has
   one, has to answer as the one that runs does ([below](#the-installations-own-proxy-in-an-update)).
4. **It is decided,** by one line of the journal. Until that line is written, an error, a kill, Ctrl-C or a power
   cut ends with the installed release. From there on it ends with the new one: nothing entered since is
   ever replaced by an older database.
5. **The copy goes, and only then the door opens.** Whatever reaches outside this host (the proxy, the tunnel,
   the backup's own parts, the timers) follows, by the new release's installer.

**Undoing it** needs nobody and no recovery code. The containers of the trial are removed, the database's
volume, the configuration and the records are put back exactly as they were copied, the installed release's own
install run checks and starts it, and the history gets an `undone` entry with the reason. **Nothing of the copy is
deleted before everything is put back,** so it can be cut off and begun again at any point.

**Meanwhile, whoever opens the Dashboard sees a page that says so** ([The waiting page](#the-waiting-page)).

**A run that was cut off** goes on by itself: this host looks when it starts, and every hour. At a terminal,
the command that `status` names does it at once, and `rollback` undoes at once what isn't decided yet; both
ask for no recovery code. An installation that couldn't be put back stays stopped, with everything kept, and
is tried again every hour: `status` and the Dashboard's history say so, and `logs/update.log` says why.

| In the journal (`step=`) | What runs | What a run that finds it does |
| --- | --- | --- |
| `restore-point`, `copying` | Nothing has been changed | Removes what is unfinished, starts the installed release |
| `trial`, `undoing` | The copy is good | Puts it back |
| `restored` | The installed release, as it was | Checks and starts it |
| `decided`, `finishing` | The new release | Finishes it |

Its log is `<STATE_ROOT>/<instance>/logs/update.log`. The terminal it was started at may be closed. **Don't
remove `upgrade`, `upgrade-copy` or that volume by hand** while an update is under way. A copy that is left
without one is reported by `status` and by Doctor (`platform.update`).

**What a service of a release says for itself.** The installer that makes an update is older than the release it
goes to, so it holds no list of services. A service's labels in `deploy/compose.yaml` say it:
- `org.ekklesia.update-start: trial`: it starts while the release is tried. One without the label starts only
  after the decision.
- `org.ekklesia.update-stop: "<order> <seconds>"`: it stops, and its container goes, before the database is
  copied: the lowest order first, each given that many seconds. The API and the audit worker have stopped by
  then.

Every service that keeps running has a health check of its own: a start waits until each is healthy, and with some
versions of Docker Compose one without fails it.

##### The modules in an update

ADR 0176. **An update can bring the modules along.** Then each installed module gets its newest version that the new
release accepts, in the same change: with one backup, one trial, one decision, and one undo. From the Dashboard it does so
by itself ([Updating from the Dashboard](#updating-from-the-dashboard)). At a terminal, `--with-modules` says it:

```sh
sudo /path/to/its/checkout/deploy/ekklesia-install upgrade --plan --with-modules --instance main
```

- **The plan has a line for each module:** it stays, it is updated and to which version, or it is taken out. The versions
  that the confirmed run finds are the ones it installs, so plan and confirm in one run, or read its plan again.
- **Without the option** every module stays as it is, and one that the new release refuses blocks the upgrade.
- **A module that has no version for the new release is taken out until it has one,** and so is one that requires it. That is
  what an owner's removal does ([Modules from the Dashboard](#modules-from-the-dashboard)): its data, files and settings
  stay, and its access is kept. The Dashboard goes on listing it, and offers its version once there is one.
- **Its places are changed after the copy on this host is made and before the new release is tried,** by the installed
  release's installer. The copy has module storage, the pins and the kept access, so undoing the update brings back
  the modules together with the database. Neither has an undo of its own.
- A module that is turned off is updated like the others, and stays off.
- An attended upgrade changes Core only, and refuses `--with-modules`.

**When a module fits and still doesn't work with the new release,** because it doesn't start or its migration fails, the
update is undone, and the command, its log and the page name the module. `update-offer/unfit` keeps which version didn't work with
which release, for each release until the installation has it or a newer one. With `--with-modules`, and from the Dashboard,
that version isn't tried with that release again: its next newest one is, or the one that is installed, or the update goes
without the module. Without the option, `upgrade` tries every module as it is once more. A module that never finishes
starting isn't named by anything: remove it, and update again.

**What a module's new version asks for** (ADR 0143 §9) is shown before an owner approves it, in the installed release's own
words. A version that asks for something that came with a newer release has none there, so it isn't brought along: an older
one is, or the module stays as it is, or it waits for its own update, which the new release can put into words.

##### The waiting page

ADR 0152 §9. While an update, or a change of the modules, has the API stopped or behind the closed door, a small
page answers in its place: the church's name and logo, what is happening, and since when. It opens the Dashboard
by itself once that is back, and an open page of the Dashboard is never reloaded. How an update ended it says only
when the installer told it, right before the server answers again: that the server is back doesn't say it.

It is a container of its own from the installed release's image, `<project>-waiting-own` or `-waiting-api`, with no
secret, no database, nothing it can write and no way out. **It has the API's names and its fixed address in turn
with the API, never at the same time,** so no proxy and no tunnel needs to know of it. A page is answered with
`503` and `Retry-After`; so is everything else, in a few plain words: never with a status that would sign somebody
out or have a screen paired again. It needs nothing from you.

- It stands only where the ingress network has the API's fixed address, which an installation gets with its first
  install run by this release.
- In `<STATE_ROOT>/<instance>/waiting`, root's, is what it shows. When a page can't be shown the change goes on
  without one, and the log says so.
- Neither a restore nor a move shows one.
- A request that is still being answered when the API stops, such as a large upload, gets up to half a minute to
  finish. Until then the page can't take the API's place, and whoever comes in meanwhile sees the proxy's error.
- **Screens.** One that is on goes on with what its module has stored there: with Signage, its slides, but no change
  to them. One that is switched on meanwhile says that it is connecting to the server, and shows what it is set to
  show within seconds of the server's return. Only a screen that never opened its page before sees the waiting page.
  Each one stays paired, and one that was removed stays removed.
- With `PROXY_LISTEN`, an update that changes the routes closes the listener for proxies on other machines while it
  is made, as an install run does. Whoever comes in that way gets their own proxy's error until it opens again.

##### The installation's own proxy in an update

With `PROXY=other`, `PROXY=tunnel` or `PROXY=caddy` people come in through services of the installation's own.
They run on during a trial and show the waiting page.

- **While the release is on trial,** its own routing service is started beside the one that runs, as
  `<project>-routing-tried`: at an address of its own on the ingress network, with no published port and no way
  out, and with the certificates' store read-only. It has to become ready, and both have to answer the readiness
  check, and the same. If they don't, the update is undone. A container of yours with that name is left as it is, and
  the update doesn't go on. With DNS-01, the proxy that is built on this host is built before anything stops.
- **After the decision,** once everybody is answered again, the new release's services take the place of the ones
  before. That takes a second or two, in which nobody comes in: the one before gets one second to finish, since a
  screen or an open Dashboard holds its connection for hours. **If they don't become healthy, a tunnel's connector
  doesn't start, or they don't answer as those did, the ones before are put back,** with the files they read, and stay: people come first. The update stays
  finished. `status`, Doctor (`platform.update`) and the installation report say that the proxy is still the one from
  before the update.
- The next update replaces it, and so does an install run: `ekklesia-install install`. What is needed to put it back
  is in `<STATE_ROOT>/<instance>/upgrade-proxy` until then; `logs/proxy.log` says why the new one was refused.

##### An upgrade that stopped

This is about an attended upgrade: one that undoes itself goes on by itself, as said above. An upgrade that
stopped, for whatever reason (an error, a lost connection, a restart of the host), is still under way, and its journal says where: `ekklesia-install status` shows it (`Upgrade: UNDER
WAY`, the step, and the command that goes on with it), and every error names that command. It is
the upgrade again, with the installation's installer:

```sh
sudo /path/to/its/checkout/deploy/ekklesia-install upgrade --instance main
```

- **Run again, it goes on where it stopped,** to the release it began with (`--to` may name only
  that one), with the answers it began with (a later `--answers` file is read only for the instance
  and its roots), and asks for nothing again.
- **Stopped while it took its restore point:** what the restore point stopped starts again, and the
  upgrade begins again with its plan, which you confirm again.
- **From the hand-over on,** the installed release's installer hands over again. When the kept
  checkout is gone or changed, it verifies and clones the release again, and goes on only if GitHub's
  release still names the commit the upgrade began with. The new release's installer, run itself,
  goes on too. No other installer goes on with it, and each says which ones do.
- **Until it ends, nothing else starts or changes the installation.** An install run, `configure`,
  `backup`, the maintenance commands (their timers fail, and say why, until it ends), `ca-rotate`,
  `tunnel-provision` and `remote` are refused, each naming the command that goes on with the upgrade.
  `status`, `fence` and `discard` are not; `discard` names the upgrade's images it leaves behind. A
  plan (`--plan`) is made only before an upgrade begins.
- **Or roll it back,** with the same installer: every error and `status` name that command too
  ([Rolling an upgrade back](#rolling-an-upgrade-back)).

##### Rolling an upgrade back

ADR 0102 §5. `rollback` undoes an upgrade that has not ended, and returns the installation to the
release it was upgraded from. For [an update that undoes itself](#an-update-that-undoes-itself) it does at once
what this host would do by itself, until it is decided, and nothing below applies to it. Run it with that release's installer, the same one an upgrade that
stopped goes on with (`status` names it, as `Roll back:`); any other installer is refused by its
commit, and says which one to run:

```sh
sudo /path/to/its/checkout/deploy/ekklesia-install rollback --instance main
```

- **Only while the upgrade is under way.** Once the installation's history records the upgrade (its
  last steps), it is not rolled back: run the upgrade again to finish it. An upgrade that has ended is
  not undone by an in-place restore either ([Restoring in place](#restoring-in-place)): that keeps the
  composition the installation records, which the upgrade changed, so it refuses the restore point,
  a run made by the release before. This release of the installer has no way back to an earlier
  release once an upgrade has ended.
- **It says what it does, and asks you to type the instance's name** (or give `--confirm
  <instance>`). Nothing is changed before that. Once confirmed, the journal records the rollback, and
  the upgrade never goes on: a rollback, stopped anywhere, goes on when it is run again, the same
  way, without asking again. You may upgrade again once it has ended.
- **Until the new release first changes the database** (the journal's step, before the rollback
  boundary): the installed release's image and composition record are put back, if the new release's
  install run had switched them, and the installed release's own install run, with the answers it was
  last installed with, starts it again, as it was, with its data. Doctor must pass, as for any install
  run.
- **From then on,** the restore point is restored in place, as `restore --mode in-place` restores a
  run ([Restoring in place](#restoring-in-place)), once the image and record are put back: it is
  attended, at a terminal, with the recovery kit's code, checked against the anchors and the
  host's checkpoint file, and isolated until it passes. **Everything recorded since the restore point
  was taken is lost from the installation**, the upgrade's own changes with it. What the upgrade left
  (the database, the objects and module storage as the new release had them) is kept aside, never
  deleted by the rollback, until you remove it, once you are satisfied, with `restore --mode in-place
  --remove-replaced`; it is not put back (`--put-back` is the restore's own, and is refused during a
  rollback). The restore point's modules record becomes the installation's again. A restore that
  STOPS (its audit history does not agree with the anchors) is never continued: the installation
  stays isolated, and is investigated (ADR 0102 §15).
- **Back to 0.2.14, with a module installed,** its installer can stop with `the services did not become
  healthy`. It gives the database's rights while module storage is still empty, so a module that uses its
  tables as it starts, as Signage does, stops the API. The restore point is restored by then, and nothing
  is lost. Give the rights again with that release's own script, then run the same `rollback` again: it
  goes on. Its `restore --mode in-place` stops the same way, and goes on the same way. Every later release
  gives them again by itself.

  ```sh
  sudo bash /path/to/0.2.14/deploy/scripts/provision-database.sh --project-name ekklesia-main \
    --project-directory /etc/ekklesia/main/compose --env-file /etc/ekklesia/main/compose.env \
    --file /etc/ekklesia/main/compose/compose.yaml --file /etc/ekklesia/main/resources.yaml
  ```
- **The end.** The installation's history gets one `rollback` entry: when the rollback began (as its
  journal records it, so that each attempt at an upgrade has its own), from which release, to which,
  the restore point's run (`-` when it stopped before it had one) and the way (`restart` or
  `in-place`). The upgrade's kept answers file, its checkout of the new release and, last, the
  journal are removed, and the `-previous` tag. The new release's image is kept as
  `<the image's tag>-upgrade`, which a later plan of that release uses again; `docker image rm` it
  when you no longer mean to upgrade. The installed release's installer stays the installation's.

#### Development builds

The image is labelled `org.ekklesia.build=development`, and the record calls its composition
`development`. Doctor reports `Development build, not a release`, so an installation made this way
reports `READY WITH WARNINGS`, never `READY`. It is not for production, and a development installation
never becomes a release one.

A development build is only of a development line, a checkout whose files state a `-development`
version. **A release commit is refused as a development build:** install it as a release, verified.

#### First use: the initial owner, the breach check, and first modules

ADR 0102 §8. The installer asks, and records, two first-use answers before anything is made:
- **`OWNER_EMAIL`**, the address the initial owner is bootstrapped with. It is kept as a record of
  the bootstrap, and an install run never changes it; the owner's Account email may still change
  later, in the Dashboard.
- **`PASSWORD_BREACH_CHECK`**, off unless you choose it. On a terminal it first says what the check
  sends, and to whom. An install run keeps the recorded answer and refuses another one. Change it
  only with `ekklesia-install configure --password-breach-check <value>`, which writes `ekklesia.env`
  and the record, and recreates the API.

**First modules are optional:** Core installs with none.
- **Pinning:** each is pinned (`MODULE_1` to `MODULE_9`) by its id, version, target, repository on
  GitHub and the SHA-256 of its package, copied from the module's release. Add `prerelease` to
  accept one whose signed release manifest classifies it as a prerelease.
- **Eligibility:** only a reviewed first-party module is installed. The module, with that
  repository, must be in `deploy/module-catalog` of the commit being installed; the catalog changes
  only in a reviewed pull request.
- **Before anything is made,** each package is fetched from its module's own release on GitHub,
  exactly as a Core release is read ([Release compositions](#release-compositions)): published and
  immutable, never a draft, at most the format's 256 MiB. Its release authorization must verify with
  the pinned verifier, signed by the module's own `release.yml` on its `main`, from the repository and
  owner pinned by their numeric IDs for each repository in `.github/first-party-modules.txt`, and
  covering the package. The release's tag and branch must name its verified release commit, whose
  only parent is its base commit, in its `main`'s history. Only then is its SHA-256 checked against
  the pin, a second check, and only then does anything open it. A module release from before its
  first GitHub release carries no authorization, and is never acquired.
- **Then, right after the image is built, and so before the first migration plan,** the image's own
  verifier checks each package again and extracts it. The package's identity, from its own files,
  must be the pin's. It is installed into module storage as [Installed modules](#installed-modules)
  describes.
- **The selection is always recorded,** in `<ETC_ROOT>/<instance>/modules`, an empty one too
  (`selection=0`). It holds each pin, and each package's identity: the SHA-256 of its
  `ekklesia.package.json`. The pins are recorded before the first package enters module storage, and
  from then on never change in an install run: once these first modules are installed, modules are
  added and removed in the Dashboard ([Modules from the Dashboard](#modules-from-the-dashboard)),
  which keeps this record. An install run then keeps what is installed, whatever pins its answers
  hold, and says so when they differ.
- **Every run verifies the exact inventory:**
  - the record complete, with a package entry for every pin;
  - module storage holding exactly the recorded modules;
  - each installed module's every file checked against its recorded package metadata, by the image's
    own verifier (`verify-module-package.js --installed`).

  A missing or incomplete record, an unexpected module, and a changed, missing or added file are each
  refused. The installer never repairs, replaces or adopts module storage.

**The initial owner comes last,** only after Doctor's required checks have passed.
- The installer runs `create-initial-owner.js` for `OWNER_EMAIL`, after saying whether the breach check
  sends anything.
- **The password** goes from your terminal (a hidden prompt), or from the installer's standard input
  when unattended, straight to that command. The installer never reads it. It is never in an
  argument, the answers, the environment, a record or a log, and no other command the installer runs
  can read its standard input.
- **No password given:** the installation stays healthy, the owner step stays pending, and the
  install exits 3. A later run resumes it. No default password is ever made.
- **Once the owner's bootstrap has completed,** a run never asks for a password, or runs the command,
  again. An Account that already exists for the address is adopted, as the command does.

**Interrupted, each part resumes safely:**
- **First modules never resume with other packages.**
  - Every package is verified and extracted first, with module storage untouched. A run stopped
    there, or a package the verifier refuses, installs nothing, so the pins may still be corrected.
  - Then the pins, and each package's identity, are recorded, before the first package enters module
    storage. From that moment, until they are installed, every run must give exactly those pins.
  - A module already in storage counts as installed only if every file is the recorded package's,
    by the same check. Storage that holds anything else is refused.
- **The initial owner:**
  - Killed before the command ran, the owner step is still pending, and the next run asks again.
  - Killed after the owner was created but before the step was recorded, the next run finds the
    bootstrap complete and asks for nothing.
  - A failure part-way through creating the owner leaves an Account the command adopts on the next
    run, without a password.
  - The password is never kept: a resumed run asks for it only if the Account still has to be created.
- **`configure`** first applies the installer's own safeguards: both directories, and every Docker
  resource of the project, must be this installation's. It then writes `ekklesia.env`, then the
  record, then recreates the API, each only if not yet done, and confirms the API runs with the new
  setting. A Docker listing or inspection that fails stops it, with nothing changed: it is never read
  as "no API".
  - Interrupted, an install run refuses before changing anything, saying a configure run was
    interrupted. It does so whether `ekklesia.env` and the record disagree, or agree while the running
    API still has the previous setting.
  - Running `configure` again with the same value finishes it.

#### Modules from the Dashboard

The platform's owner installs, updates and removes modules in the Dashboard, under **Discover** (ADR 0143).
The Dashboard's API can't do it: it has no root, no Docker, and module storage read-only. It asks, and
this host does it, as root, with `ekklesia-install maintenance modules`.

**What it can be asked.** The API writes an empty file in `<STATE_ROOT>/<instance>/module-requests/asked`.
The file's name is the whole request, and what is in it is never read:

| Name, after the request's own 32 hexadecimal characters | What it asks |
| --- | --- |
| `.look` | Look for modules now |
| `.install.<module>.<SHA-256 of the offer>` | Install exactly that offer |
| `.update.<module>.<SHA-256 of the offer>` | Put exactly that offer in the place of the version installed |
| `.remove.<module>` | Remove an installed module. Its data stays |
| `.restart.<module>` | Start the API again: that module was turned on or off |

A name of any other shape is removed and never acted on. So whoever controls the API can do no more
than the owner can: ask for a module of the reviewed catalog, from its own verified release, as this
host found it. The answers are in `module-requests/told`, which the API reads and can't write.

**What answers.** The install's `module-requests` step makes three systemd units, named
`ekklesia-<instance>-<first 8 characters of its id>-modules`:
- a path unit, which starts the service while anything is asked;
- a timer, which starts it every hour;
- the service, which runs `maintenance modules` as root, and starts with the host too. It runs a copy
  of the installed revision's `deploy` directory, never the checkout, as
  [the nightly backup](#the-nightly-backup) does.

A host without systemd has none of them.

**Looking.** About once a day, and whenever the owner asks, it looks at the releases of each module in
the installed revision's `deploy/module-catalog`. A module's newest release that suits is **offered**
only once all of this passed, with none of its code run and nothing stopped:
- its release authorization, verified exactly as a first module's is
  ([First use](#first-use-the-initial-owner-the-breach-check-and-first-modules));
- its package, by the image: its digest, its safety, every file, and what its manifest says of it;
- the migration plan of the database with it, read-only.

A prerelease is offered only where the platform itself is a prerelease or a development build. The
offer names the package by its SHA-256, and every migration by its own. The SHA-256 of the offer is
what the owner's click approves. It stands for the pin of a first install, and for the approval of
exactly those migrations. When GitHub can't be reached, what was found before stays.

Of a module that has no release that suits, Discover says why: its newest one needs a newer platform, or
it was made for older ones and the module has none for this platform yet.

**Making a change.** One change at a time, under the instance's lock. Waiting for a backup to
end is part of it.
1. **First, everything that can refuse it,** with nothing changed: the offer is still the one that was
   approved; the package's bytes; the image's own verifier, which loads the module once in a container
   of its own; every installed module's rules with it; room on the disk (512 MiB, twice the module's
   size, and what every module's tables take); the API, the database and object storage healthy. A module
   another one needs isn't removed.
2. **The change is recorded** in `<STATE_ROOT>/<instance>/module-change.journal`. While it is there, no
   other command starts or changes the instance, and `status` says so.
3. **The API stops,** and the Dashboard with it, for a few seconds. Paired screens keep playing.
   `scripts/module-tables.sh` copies every module's tables to `module-change/tables`, and puts them back
   once in a transaction that is rolled back, so the way back is known to work.
   The package is put in module storage, or taken out of it. The database is provisioned again, which
   makes the module's own database roles or closes its login ([Database roles](#database-roles)). The approved
   migrations are applied, in one transaction, and no others.
4. **The API starts behind a closed door:** the file `closed` in `module-requests/told`. It starts every
   module, says so with the file `started` in `module-requests/asked`, and answers nobody. Doctor has to
   find nothing it did not find before.
5. **The change is decided.** The journal says so, the copy of the tables goes, and only then is the
   door opened.
6. **The modules record** names what is installed, and the journal goes.

**Anything that fails before it is decided is undone:** module storage as it was, every module's tables as
they were, the migration history with them, the modules' database roles, and the API started again. The
tables go back in one transaction, which changes nothing when something that is no module's would be lost
with them. Provisioning then gives them to their modules again.
**Once it is decided it is only ever finished,** since people may be using it.

**What a module does as it starts.** Every module starts before the decision, and any of them may write
its own tables then. Everything else waits for the door: Core holds what a module stores, replaces or
deletes in its files, and the access it gives or takes away; the work a module does by itself begins
afterwards ([`start()` may be a trial](../docs/module-development/README.md#start-may-be-a-trial)). So
there is nothing of that to undo.

If the server stops in the middle, the service deals with it when the host is back. A change whose API
had not started yet is undone. A later one is finished, unless it isn't decided and the platform isn't
well with it. Until then nobody is answered by an API that isn't decided about, also when Docker starts
it again by itself. While the service can do neither, it tries again every two minutes, and the journal
stays. A removed module's tables stay ([Installed modules](#installed-modules)).

**When tables can't be put back.** The journal says `undoing`, and **the API stays stopped**: starting it
would run the old modules on tables that aren't theirs. The service tries again every two minutes, so
once the cause is gone, a full disk or a database that isn't healthy, it ends by itself. The cause is in
`logs/module-tables.log`. Don't remove `module-change.journal` or `module-change/` by hand: the only copy
of the tables is in there.

**Updating.** Nothing updates by itself. An update puts the approved version in the place of the one that is
installed.

**Going back after an update.** An owner can take back the version before when the update applied no migration
and the new version names that one in its manifest as able to work with whatever it stores
([`dataReadableBy`](../docs/module-development/README.md#manifest-version-11-rows-outside-services-and-going-back)).
After any other update there is no way back, and the Dashboard says so before the owner updates.
- Once such an update is decided, the version it replaced is kept in
  `<STATE_ROOT>/<instance>/module-back/<module>`, with the permissions that were active then.
- Going back is a change like any other: the kept files are checked against their package, everything
  installed is checked with them, and the steps above follow. It puts the package back, and nothing else:
  what people entered since stays.
- Who lost access with the update has it again: the kept permissions are given back by name. What already
  waited for review waits on. The window says either one before the owner decides.
- It ends with the module's next update, its removal, an update of the platform, or a restore: a backup doesn't hold
  the version before. It isn't offered while another module needs the newer version.
- Going back leaves nothing to go back to. The newer version is offered as an update again.

**Who can use it.** Removing a module suspends its permissions, and the roles that list them keep them.
- Right before a removal, the permissions that are active are written to
  `<STATE_ROOT>/<instance>/module-access/<module>`. One that waits for review isn't among them.
- An offer to install that module again names them in `returns`, so the owner approves them with it.
- Once the install is decided, and before anyone is answered, exactly those are reactivated, as `pnpm
  permissions:reactivate -- --permission <id>` does: what they were, as far as the module still
  declares it. If that fails, the module is installed all the same, and they wait in Permission review.
- Everything else waits there too: what waited before the removal, what the new version declares wider,
  and all of a module that was removed without such a record, for example at a terminal.

Access somebody took away in the meantime stays away. An update alone gives nobody anything new.

**A module that an update of the platform left behind** isn't installed any more, since no version of it
suited the new platform. Its data stays, and its access is kept as before a removal. What introduces it is in
`<STATE_ROOT>/<instance>/modules-left/<module>`, so Installed goes on listing it until it has a version that
suits. Its update is an install like any other, and the file goes with it. When an owner removes the module
instead, only the file goes, and nothing stops.

After a rollback to a release from before this, the units stay and do
nothing. To look at what it did, or to see why something was refused:

```sh
journalctl -u 'ekklesia-*-modules.service'
sudo deploy/ekklesia-install maintenance modules --instance main   # the same, at a terminal
```

**Backups.** A run holds the modules it was made with. A restore elsewhere brings those back. A restore
[in place](#restoring-in-place) takes only a run made with the modules installed now.

#### Updating from the Dashboard

A platform owner updates Ekklesia itself in the Dashboard, under **Settings → System** (ADR 0152): now, or at a
moment within the next 48 hours. It is asked for and answered as [modules](#modules-from-the-dashboard) are, in the
same two directories, and made with the steps of
[an update that undoes itself](#an-update-that-undoes-itself). Only an installation of a release, on a host with
systemd, has it. Nothing updates by itself.

| Name of the request, after its own 32 hexadecimal characters | What it asks |
| --- | --- |
| `.platform-look` | Look for a newer release now, and get it ready |
| `.platform-now.<SHA-256 of the offer>.<notice or at-once>` | Update to exactly that offer: in two minutes, or at once |
| `.platform-at.<SHA-256 of the offer>.<moment>` | Update to exactly that offer at that moment, such as `20261231T090000Z` |
| `.platform-cancel.<the plan's id>` | Don't |

A fifth name asks for nothing: `<the plan's id>.platform-recorded` is the API's answer that the security audit has
how that update ended.

**What the owner sees.** One card says that a version is ready, what stands in its way, or when it is planned.
*Tonight* is the next 3 AM in the church's time zone, sent as an exact moment, so that a later change of the time zone
or the clocks doesn't move it. The page asks once, for exactly the version and the moment it shows, with about how long
the Dashboard will be away. When either has changed by the time the owner answers, nothing is asked of the server: the
page says so, and the owner looks again first. The server works out how long it will be away from how long its last backup
took and how large its database is. Meanwhile the card says how far it is, as [the waiting page](#the-waiting-page) does.
No open page of the Dashboard goes there or reloads by itself, not even that of the owner who asked.

**Who else is working** is told on every page: two minutes ahead for *now*, which starts at once when nobody else has the
Dashboard open, and 15 minutes ahead for a planned one
([What an open Dashboard is told](../docs/development/api.md#what-an-open-dashboard-is-told)).

**Getting it ready.** Once a day and when an owner asks, `ekklesia-<instance>-<id>-prepare.service` looks at the
newest releases there are, takes the newest that the installed one can go to by itself, and, at low priority and
with nothing stopped:
- verifies it, clones it, builds its image and downloads every image it names;
- looks for each installed module's newest version that the new release accepts, checks it as a module's own update
  is checked, and keeps its package in `update-offer/modules`
  ([The modules in an update](#the-modules-in-an-update));
- asks everything that `upgrade --plan` asks: Doctor, the modules, the migrations, the room, the backup place.
  The last backup must be a good one;
- writes the **offer**, `update-offer/offer.json`: both releases with their commits and manifests, every image,
  every installed module with its package and what becomes of it, and every migration. Its SHA-256 is what the owner
  approves, the migrations included. When the release also accepts every module as it is, `update-offer/only.json`
  is the offer without the modules' updates, and the page has it as *Only* that version.

**No module stands in the way.** When one has no version for the new release, the page says so, advises to wait, and
names every module that would be off. *Update anyway* goes without them, until each has a version. A module whose
releases couldn't be asked for isn't called one without a version: then nothing is ready until they can be.

Neither a backup nor a change of the modules waits for the build. What stands in the way is told as a fixed word;
`journalctl -u 'ekklesia-*-prepare.service'` has it in full.

**The plan.** An approval is written to `update-offer/plan`, with its exact moment, and
`ekklesia-<instance>-<id>-update.timer` is set to it: it doesn't depend on the API or on an open page. Until it
begins, an owner can cancel it. Then everything is checked again and the offer is made again: unless it is the
same, byte for byte, nothing is stopped and it is got ready anew. The modules' versions are the approved ones, also
when a newer one has come out since. A backup or a change of modules that is under
way is waited for. After two hours, or when the host was off for as long, it doesn't begin, and it isn't moved to
another night: the history says `missed`, and why. The time is looked at once more right before the update's
journal is written, because the checks take time too. "Now" that the host only hears of after two hours isn't
planned at all.

**How each one ended** is kept in `update-offer/ended`, and told, until the API answers that the security audit has
it: one that was installed, undone, missed, cancelled or refused, also when several end while the API or its
database is away. None is given up, however many there are: the oldest 64 are told at once, and the next ones when
the audit has those. One pass takes 64 requests; what is more stays asked, and systemd starts the next pass for it.

**A release whose update was undone** isn't got ready again by itself, only when an owner asks, and at the soonest
an hour later. **One that was undone over a module** is got ready again at once, without that version of it
([The modules in an update](#the-modules-in-an-update)).

**What is kept** in `<STATE_ROOT>/<instance>/update-offer`, root's: `looked`, `found`, `offer.json`, `only.json`,
`modules/`, `plan`, `last`, `ended`, `missed` (what the history doesn't have yet), `unfit` and `withdrawn`. An update that is undone doesn't touch it. The Dashboard is told of it in
`module-requests/told/update.json`, in fixed words, versions, digests and moments. `status` has an `Update:` line,
and the installation report has the last 20 entries of the history.

**What whoever controls the API could do with it** is in the
[security model](../docs/development/security.md#updating-the-platform-from-the-dashboard-names-an-offer-and-nothing-else).

### Networking: a proxy, host names of their own, and exposure

How browsers reach an installation is chosen when it is installed, and kept (ADR 0104, ADR 0102 §7).
The networking answers are recorded in `<ETC_ROOT>/<instance>/network`. An install run never changes
them; one that omits them uses the recorded ones.

- **`PROXY=none`** (the default, and every installation made before this): nothing is published. The
  API and its health checks run on Docker's networks only. A proxy can be connected later.
- **`PROXY=existing`: a reverse proxy you already run.** The installation never joins your proxy's
  network: object storage's own endpoints answer any container on a network it is on (#357).
  Instead, it keeps an internal network of its own, `ekklesia-<instance>_ingress`:
  - only the API and object storage are on it, as `api.ekklesia-<instance>` and
    `object-storage.ekklesia-<instance>`: names of their own, so one proxy can serve several
    installations, each part within DNS's 63-character limit;
  - you connect **only your proxy** to it, at the one address the installer printed, which Docker
    never hands to anything else: `docker network connect --ip <address> ekklesia-<instance>_ingress
    <your proxy's container>`. The API trusts that address alone to say who the client is;
  - the installer writes your proxy's routes to `<ETC_ROOT>/<instance>/routes/Caddyfile`, from
    `Caddyfile.example` or, with split origins, `Caddyfile.split.example`, with the installation's
    CA beside them as `ca.crt` for the routes to object storage. For Caddy, import the file and make
    the CA readable at the path it names. Another proxy must do what they do
    ([Behind an existing reverse proxy](#behind-an-existing-reverse-proxy));
  - its subnet is a /24 of `10.249.220.0`–`10.249.249.0`, chosen clear of every network and route
    on the host, and recorded.
- **`PROXY=other`: a reverse proxy on this host** (nginx, Caddy, HAProxy, Apache), outside Docker.
  Your proxy never reaches the API or object storage directly. The installation runs a routing
  service of its own, and your proxy reaches that over a Unix socket, which only members of
  `PROXY_GROUP` can open. Nothing is published
  ([Behind a proxy on this host](#behind-a-proxy-on-this-host)).
  - **With `PROXY_LISTEN` and `PROXY_CLIENTS`, reverse proxies on other machines** reach the same
    routes through one published listener, which admits only those machines' addresses, each with a
    client certificate the installation issued. It opens only after an attended check from another
    machine ([A proxy on another machine](#a-proxy-on-another-machine)).
- **`PROXY=tunnel`, `TUNNEL=existing`: a Cloudflare Tunnel you made in Cloudflare's dashboard.** Its
  connector reaches the same routing service, over HTTPS verified against the installation's CA,
  through an exposure gate that keeps it closed until the installation is ready and its initial owner
  exists. Nothing is published, and Cloudflare is never called
  ([An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel)).
- **`PROXY=caddy`: the managed proxy.** The same routing service serves the installation itself, on
  `LISTEN_ADDRESS` ports 80 and 443, with certificates it obtains from Let's Encrypt. Until `publish`
  it answers only certificate challenges ([The managed proxy](#the-managed-proxy)).
- **`ADDRESS_ONLY=yes`: a trial, reached by this server's address alone,** with no host name, no DNS
  and no outside service: the managed proxy with the installation's own site CA, locked to that one
  address. It is for trying Ekklesia on your own network, never for a church's real data
  ([Trying it on your own network](#trying-it-on-your-own-network-reached-by-its-address-alone)).
- **`ORIGINS=split`** serves the Dashboard on `DASHBOARD_HOSTNAME` and the API on `HOSTNAME`
  ([Split Dashboard and API origins](#split-dashboard-and-api-origins)). The installer sets the
  identity settings ADR 0045 asks for.

**A host name of its own (#138).** Two installations on one host name sign each other out. Before
anything is made, every host name of a new installation, in any role (API, storage, Dashboard), is
compared with every host name of the other installations **under the same configuration root**: the
instances the installer made there, and a manually configured deployment's `env/ekklesia.env` at the
root itself. A used one is refused. Installations under other roots or on other hosts are not known
to it. A registry it cannot read fails closed. The host names are claimed under a lock, so two
installations started at once cannot both take one, and discarding an installation releases them.

**Private, or public by name.**
- **`PRIVATE=yes`** (the default): served on private networks only. On every run the installer checks
  that nothing of the installation publishes a port or uses the host's network. With
  `PROXY=existing` it also checks the proxy connected at its address: it must listen only on private
  addresses. A port bound to every address passes only when every address of the host is private.
  With `PROXY=other` it checks this host's TCP and UDP listeners on ports 80, 443 and `PROXY_PORTS`
  the same way (UDP 443 is HTTP/3). That is all it verifies: your proxy's other ports, and anything
  beyond this host (a firewall, NAT, port forwarding), are yours, and the run says so. Otherwise the
  run stops and says which address is public. With `PROXY=caddy` the managed proxy also closes the
  connection of every visitor whose address is not a private network's, whatever they ask for, on
  every port it listens on (ADR 0135 §6): RFC 1918's ranges, 100.64.0.0/10, which many VPNs use,
  link-local and this host's own are private. So a port forwarded on the router by mistake opens
  nothing: such a visitor learns the certificate's host names at most. A router that puts its own
  address in the place of a visitor's hides them from this check.
- **`PRIVATE=no`** makes a proxy path public, which needs `PUBLIC_HOSTNAMES` naming exactly the
  installation's host names. It is checked on every run, and refused when nothing is public.
- **A new installation can't be public yet (ADR 0160 §3).** An address that opens from anywhere comes in
  a later release, with checks of its own. Until then an installation of a release is refused with
  `PRIVATE=no` and any proxy, or with `PROXY=tunnel`, before anything is made, and setup in the browser
  says that *Anywhere* comes later. What is written below about public installations is for these:
  - one that is public already stays so. It is upgraded as before, and after a restore it opens at the
    address it had. A tunnel that `tunnel-remove` took away is not made again. The checks that a new one
    waits for aren't made for it yet, so keep its Dashboard to the owner's account, with no information
    about people in it;
  - a [development build](#development-builds) can open one, to try it with invented information.

  The installer can't see a router that forwards a port, or your own proxy that lets the internet in.
  Don't put either in front of a private installation.
- A database port, or an infrastructure or administrative endpoint, is never published, in any mode.

**Readiness, reported at the end of every install run:**
- **Local readiness:** through your proxy at its ingress address (`PROXY=existing`), or through the
  routing socket itself (`PROXY=other`), over HTTPS with the certificate verified (`PROXY_CA_FILE`
  for a private CA). The Dashboard must name the API's origin, and the API
  must report itself ready, with its database. A proxy not yet connected is reported with the command
  that connects it.
- **Externally verified:** from the host, by the installation's host names, with public trust. When
  that cannot succeed from the host (the names do not resolve here, or the path to your proxy is
  managed elsewhere), it says *not verified externally* rather than reporting the installation
  unreachable.

### First boot

1. **Get the image.** Build it ([Building](#building)) or pull it, and set `EKKLESIA_IMAGE` in
   `deploy/.env`.
2. **Create the TLS material**, as root:

   ```sh
   sudo sh deploy/scripts/init-tls.sh /etc/ekklesia/tls
   ```

   It creates the CA once and a certificate for each of `postgres` and `object-storage`, gives each
   key to its server's uid (PostgreSQL 70, SeaweedFS 1000) with mode 600, and prints the exact
   `EKKLESIA_DATABASE_CA="…"` line. It never overwrites an existing key or certificate and never
   prints a private key. `ca.key` signs every certificate issued later, so keep it, root-only, and a
   copy offline. The certificates last 825 days. The installer renews them
   ([Internal certificates](#internal-certificates)); without it, renew them yourself before then,
   with `scripts/server-certificate.sh`.
3. **Generate secrets** with `sh deploy/scripts/gen-secrets.sh`, and paste each line into the file
   named above it. It prints five different database passwords: the superuser's (`postgres.env`),
   the owner role's (`migrations.env`), the runtime role's (`ekklesia.env`), the sealer role's
   (`audit.env`), and the read-only backup role's (`backup.env`). `EKKLESIA_MODULE_DATABASE_SECRET`
   goes in `module-database.env`, even if you install no module yet.
4. **Write the env files** from [`env/`](env/), then install each one owned by root with mode 600:

   ```sh
   sudo install -d -m 755 /etc/ekklesia
   sudo install -o root -g root -m 600 ekklesia.env /etc/ekklesia/ekklesia.env
   ```

   `EKKLESIA_IDENTITY_BASE_URL` and `EKKLESIA_IDENTITY_TRUSTED_ORIGINS` are `https://` and your
   Ekklesia hostname. `S3_DELIVERY_ENDPOINT` is `https://` and your storage hostname. In
   `migrations.env`, copy `EKKLESIA_DATABASE_TLS_MODE` and `EKKLESIA_DATABASE_CA` from
   `ekklesia.env`: migrations connect with the same verified TLS.
5. **Create module storage**, empty, even if you install no module yet:

   ```sh
   sudo install -d -o root -g root -m 755 /var/lib/ekklesia/modules
   ```

   `api` and `migrate` refuse to start without it: Compose never creates it for you, so a mistyped
   path cannot quietly become an empty directory. `EKKLESIA_MODULES_HOST_DIR` in `deploy/.env`
   moves it.

   Create Dashboard mail's directory too, owned by the image's user, so the owner can set email up
   in Settings → Email ([Dashboard mail's directory](#dashboard-mails-directory)):

   ```sh
   sudo install -d -o 1000 -g 1000 -m 700 /var/lib/ekklesia/mail
   ```
6. **Configure the proxy:** copy `Caddyfile.example` to `Caddyfile`, and set `EKKLESIA_HOSTNAME`,
   `EKKLESIA_STORAGE_HOSTNAME`, and `EKKLESIA_ACME_EMAIL` in `deploy/.env`. Both hostnames must
   resolve to this host with ports 80 and 443 reachable for HTTP-01, or see [DNS-01](#dns-01).
7. **Start the data services, provision the database roles, then migrate explicitly:**

   ```sh
   docker compose -f compose.yaml -f compose.proxy.yaml up -d --wait postgres object-storage
   bash scripts/provision-database.sh                                   # the owner and runtime roles
   docker compose run --rm migrations                                   # plan: read-only
   docker compose run --rm migrations node core/dist/cli/apply-migrations.js
   ```

   Nothing ever applies migrations automatically: the API never does, and could not (it connects as
   the runtime role, which cannot change the schema). `migrations` runs only when you run it, as the
   owner role, and reconciles the runtime role's grants in the same transaction.
8. **Start everything:** `docker compose -f compose.yaml -f compose.proxy.yaml up -d --wait`.
9. **Check it:** `curl https://<hostname>/api/v1/health/ready` answers `{"status":"ready"}`, and
   `docker compose run --rm migrate node core/dist/cli/doctor.js` reports `READY` (with warnings
   for anything optional you left unconfigured, such as email). Its `Database roles` section shows
   the runtime and owner roles separated, the privileges matching the manifest, and no owner-rights
   object.

### The initial owner

> **Planned change:** [ADR 0077](../docs/architecture/decisions/0077-administrative-authority-without-a-permanent-owner.md)
> replaces this command with *initial-administrator enrollment* (same shape, with the password on
> standard input), and adds a host-side *recovery* command. Existing owners are converted by an
> explicit migration in the cutover release. Until then, use the command below.

```sh
docker compose run --rm -it migrate node core/dist/cli/create-initial-owner.js --email owner@example.org
```

The installer runs this for you, as its last step ([First use](#first-use-the-initial-owner-the-breach-check-and-first-modules)).

It prompts for the password with hidden input and never accepts it on the command line. The owner
is created already verified, so they can sign in before any email relay exists
([ADR 0035](../docs/architecture/decisions/0035-initial-platform-owner-bootstrap.md)). To supply the
password from a secret manager instead, pipe it on standard input and use `-T` instead of `-it`.

**The password policy applies**
([ADR 0101](../docs/architecture/decisions/0101-password-security-policy.md)).
- **What it needs:** at least 15 characters. A few unrelated words make a good one.
- **What it refuses:** a commonly used password or pattern, or anything made from the owner's name
  and email or the installation's domains. The list of common passwords ships in the image and is
  checked offline; nothing is sent anywhere.
- **On a terminal,** a refused password is asked for again, with the reason.
- **From a pipe,** the command stops with the reason, and changes nothing.
- **If the address already has an account,** no password is asked for: ownership is granted to it,
  and its password is left as it is. Nor is one asked for once bootstrap has completed.
- **Exit status:** 0 done; **3** when the Account had to be created and no password was given (an
  empty entry, or nothing on standard input), changing nothing; 1 anything else.
- **The domains come from `ekklesia.env`.** The command reads the installation's origins
  (`EKKLESIA_IDENTITY_BASE_URL` and the others) from it, and stops before asking for a password if
  one is invalid.
- **If the image's list of common passwords is damaged,** no password can be checked: the command
  stops, the API refuses every new password with a `503` while sign-in keeps working, and Doctor
  reports `identity.password-list` as failed. Pull the release's image again.

### The password breach check (optional)

**Off by default** ([ADR 0101](../docs/architecture/decisions/0101-password-security-policy.md) §6).
The local policy always applies: length, predictable passwords, and the bundled common-password list.
When you turn the check on, a password that passes it is also checked against known breaches.

- **To turn it on,** set `EKKLESIA_PASSWORD_BREACH_CHECK` in `ekklesia.env`, or, on an installation
  the installer made, run `ekklesia-install configure --password-breach-check <value>`. `api` and
  `migrate` (the initial-owner command) both read it:
  - `haveibeenpwned`: Have I Been Pwned's range API, reached over the `egress` network;
  - `https://<your range server>`: your own server, speaking the same protocol at
    `<address>/range/<prefix>`. Its certificate may come from the installation's private CA, which
    `NODE_EXTRA_CA_CERTS` already trusts. Keep request paths out of its access logs.
- **What is sent:** only the first 5 characters of a password's SHA-1 hash, with padding.
- **If the service is slow or down,** each password is judged by the local policy alone. Doctor's
  `identity.breach-check` warns, and each such check is recorded as `auth.password.check.degraded`.
  Account recovery never depends on it.
- **A malformed value stops the API,** and Doctor reports `PASSWORD_BREACH_CHECK_INVALID`. Only
  `off`, `haveibeenpwned`, or an `https://` address without credentials, a query, or a fragment is
  accepted.
- **Proxies:** the check connects directly, and doesn't use `HTTP_PROXY` or `HTTPS_PROXY`. If this
  host reaches the internet only through a forward proxy, run your own range server.

### Installed modules

The image contains no modules
([ADR 0048](../docs/architecture/decisions/0048-generic-image-and-installed-module-storage.md)).
Installed modules live on the host, in module storage: `/var/lib/ekklesia/modules`, or
`EKKLESIA_MODULES_HOST_DIR`. Compose mounts it **read-only** at `/var/lib/ekklesia/modules` in `api`
and `migrate`, which is where `EKKLESIA_MODULES_DIR` points. Ekklesia never writes there.
Installing, updating, or removing a module never needs a new image, only a restart.

**What belongs there.** One directory per module, each extracted from that module's **Ekklesia
Module Package**
([ADR 0049](../docs/architecture/decisions/0049-module-package-v1.md)): one archive,
`<id>-<version>-<target>.tar.gz`, and the SHA-256 published beside it. A package holds the module's
generated `package.json`, its manifest, `ekklesia.package.json`, bundled backend code, built browser
artifacts, migrations, and `THIRD_PARTY_NOTICES`
([Module development](../docs/module-development/README.md#an-installed-module-is-self-contained)).
Copying a module's `dist/` alone is not enough. Files are owned by root and readable by everyone
(directories 755, files 644), so the API's unprivileged user can read them and never change them.
The digest proves the archive is the one you were given; it does not prove who published it.

**Nothing else belongs there.** Every non-hidden directory must be a valid module, or the API does
not start. That includes `lost+found`, so if module storage is a file system of its own, mount it
one level up and point `EKKLESIA_MODULES_HOST_DIR` at a directory inside it. Hidden entries are
ignored, which is what makes staging possible.

**Changes take effect only at a restart.** A running API never notices module storage changing, and
never loads or unloads a module while it runs. Change module storage only while the API is stopped:
it reads browser artifacts from disk as it serves them, so files changed under a running API would
serve one version's browser code beside another's server code.

**With the installer, none of the rest is yours to do.** It installs first modules this way, pinned,
from the reviewed catalog
([First use](#first-use-the-initial-owner-the-breach-check-and-first-modules)), and adds and removes
them when the owner asks in the Dashboard
([Modules from the Dashboard](#modules-from-the-dashboard)). It never adopts a module put there by
hand, so on its installations don't follow the steps below. They are the manual deployment's.

To **install or update** a module, with `<id>` its module id and the package and its `.sha256` in
the current directory, first **verify** it with the image's own verifier. It checks the archive's
digest, its safety (no links, special files, or escaping paths), every file's digest, the package's
identity, target, and Node.js range against this platform, runs the platform's module and migration
validation, and loads the backend once in a short-lived process with no environment. Other modules
it requires aren't looked for here: `validate-modules.js`, below, checks them once it is installed.
Only then does it write the verified module directory, to a new directory outside module storage:

The backend probe executes the package's server-side code; the verifier container is its isolation
boundary. Keep the general-purpose `/tmp` mount `noexec`, and give only this one-shot verifier a
separate executable scratch tmpfs. The mount below is ephemeral, bounded at 1100 MiB (just above the
package format's 1 GiB expanded limit), `nodev`, `nosuid`, and writable only by the image's
unprivileged `node` user. `EKKLESIA_MODULE_VERIFIER_SCRATCH_DIR` tells the CLI where that mount is;
the verifier creates a unique child for each run and removes it on success or failure.

```sh
mkdir -m 777 staging        # writable by the image's unprivileged user; nothing else is
docker run --rm --network none --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
  --tmpfs /run/ekklesia-verifier:rw,nosuid,nodev,exec,size=1100m,mode=0700,uid=1000,gid=1000 \
  --cap-drop ALL --security-opt no-new-privileges \
  -e EKKLESIA_MODULE_VERIFIER_SCRATCH_DIR=/run/ekklesia-verifier \
  -v "$PWD:/package:ro" -v "$PWD/staging:/staging" \
  --entrypoint node "$EKKLESIA_IMAGE" core/dist/cli/verify-module-package.js \
  /package/<id>-<version>-any.tar.gz --sha256-file /package/<id>-<version>-any.tar.gz.sha256 \
  --extract-to /staging/<id>
```

Then install the verified directory:

```sh
docker compose stop api
# Stage under a hidden name, which discovery ignores, then rename it into place in one step.
sudo cp -R staging/<id> /var/lib/ekklesia/modules/.incoming-<id>
sudo chown -R root:root /var/lib/ekklesia/modules/.incoming-<id>
sudo chmod -R a+rX,go-w /var/lib/ekklesia/modules/.incoming-<id>
sudo mv /var/lib/ekklesia/modules/<id> /var/lib/ekklesia/modules/.previous-<id>   # update only
sudo mv /var/lib/ekklesia/modules/.incoming-<id> /var/lib/ekklesia/modules/<id>
docker compose run --rm migrate node core/dist/cli/validate-modules.js
bash scripts/provision-database.sh                                         # the module's own database login
docker compose run --rm migrations                                         # plan: review it
docker compose run --rm migrations node core/dist/cli/apply-migrations.js  # only when the plan is right
docker compose up -d --wait api
```

Applying also grants the module's own login exactly its tables, by their prefix: a module's tables are
reachable only once `migrations` has run with the module installed, and only by that login. Back up before an
update that brings migrations: migrations are forward-only. A newly installed
module is enabled unless an administrator disabled it before; set its configuration and grants as
its documentation says. Keep `.previous-<id>` until the update has proven itself, then delete it.

To **remove** a module, stop the API, delete (or move away) its directory, run
`bash scripts/provision-database.sh`, which closes the module's database login, and start the API again.
Remove first any module that *requires* it, or the API refuses to start. Removing a module's code
deletes nothing else. Its tables and rows, its buckets and objects, its enablement, configuration,
Dashboard placement, and grants all stay. Its applied migration history stays too, and the
migration plan and Doctor report it as `retained` history for a module that is not installed. That
is information, not a problem, and it blocks no other migration. To stop a module without removing
it, disable it instead (`set-module-enabled.js --disable`, [Operator commands](#operator-commands)).
There is no purge: deleting a module's data is a separate operation that does not exist yet.

To **restore** a removed module, verify and install its package again as above, at the same version
or a newer one. It
finds its data, its settings, and its history where it left them. Its history is strict again: a
package that no longer contains a migration that was applied, or contains one with different
contents, is refused by the migration plan, so an older version cannot be installed over newer data.

Module storage is installation state: back it up with the database and the buckets.

### Upgrading

1. **Pull or build the new image**, and change `EKKLESIA_IMAGE` in `deploy/.env`. Keep the old tag.
   Installed modules stay where they are, in module storage. Before you change it, run the old
   image's Doctor (`docker compose run --rm migrate node core/dist/cli/doctor.js`) and keep what it
   says: step 3 relies on its `audit.capture` and `events.log` passing.
2. **Back up** ([Backups](#backups)).
3. **Check the installed modules against the new platform:**
   `docker compose run --rm migrate node core/dist/cli/validate-modules.js`. A module whose
   `compatibility.platform` range excludes the new version, or whose id the new version reserves,
   fails here, and would stop the API from starting: update it first, or stay on the old image. This
   check reads only module storage and stops nothing.
   `docker compose run --rm migrate node core/dist/cli/doctor.js` also names each installed module
   that does not support the *next* minor release (`modules.compatibility`), before you get there.
   Until step 4, that Doctor also fails `audit.capture` and `events.log` when a pending Core
   migration replaces or adds a protection, and says the database is behind this release. Go on to
   step 4 only if the old image's Doctor passed both in step 1 and every object listed is one the new
   release's notes say its migrations replace or add. Otherwise, or if you can't tell, stop and
   preserve the database as it is: the migrations replace those objects, and with them the evidence
   of what they were. Then follow Doctor's remediation. Doctor passing after step 4 shows only that
   the protections match the new release, not that nothing went uncaptured before.
4. **Plan, review, then apply:** `docker compose run --rm migrations` with the new image, then
   `docker compose run --rm migrations node core/dist/cli/apply-migrations.js`.
   **Upgrading across migration `core:0017_device_module_audit`: stop the API first**
   (`docker compose stop api`). 0017 baselines the displays and module decisions that exist when it
   runs, so they are not reported as missing their records (ADR 0086 §5). One made by the old API
   after 0017 and before the restart is recorded as an unexplained change, and Doctor's
   `audit.integrity` then reports it as having no record of its creation. An installation that
   still runs as the superuser converts first ([Converting an existing installation](#converting-an-existing-installation-to-the-database-roles)).
5. **Restart on the new image:** `docker compose -f compose.yaml -f compose.proxy.yaml up -d --wait`.

**Upgrading to the release whose evaluator reads permission records (ADR 0090, Stage 2 task 16).**
From this release, a permission whose record is `dormant` or `pending_review` authorizes nobody but a
platform owner, and a role gives its permissions to its assignees. Earlier releases only kept the
records. Before upgrading an installation that has run any build with permission records (since
migration `core:0018_roles_permission_records`), list them with the old image:
`docker compose run --rm migrations node core/dist/cli/permission-records.js --list` (or, on an
image without that command, after the upgrade with the new one). Anything listed loses access at
the upgrade until you recover it
([Recovering suspended permission records](#recovering-suspended-permission-records)) or an
administrator reviews it.

**Upgrading to the release with migration `core:0024_account_identifier_alignment` (ADR 0100 §8,
#273 step 273e).**
- **It needs a UTF-8 database.** Check `postgresql.encoding` in step 3's Doctor first. On any other
  encoding, step 4's apply refuses and applies nothing (`Migration execution failed. Migration:
  core:0024_account_identifier_alignment.`); the database server's log records the reason. Core
  never converts an encoding; moving the data into a new UTF-8 database is a reviewed backup and
  restore. The reference deployment's `postgres` creates UTF-8 databases.
- **Until it is applied,** the new image's Doctor fails the event log's and the audit's protection
  checks, shows 0024 pending, and says the database is behind this release (#285, GitHub #44). It
  names the two capture functions as changed and the creation rule as missing. If those are all it
  lists and the old image's Doctor passed both checks (step 1), applying it clears both; otherwise
  preserve the database first (step 3).
- **From then on** the database refuses a new Account identifier outside the creation rule, for every
  role and every import, and no existing identifier is checked or changed.

**Upgrading to the release with migration `core:0025_installation_identity_branding` (ADR 0102 §9,
slice S4a).** It adds two tables for the church's name and branding, each with one row, both empty.
- **Until it is applied,** setting, changing, or resetting a password fails ("The password couldn't
  be checked"), because the password policy can't read the church's name and never skips it. Apply
  it in step 4 as usual; Doctor shows it pending until then.
- **From then on** the verification and reset emails use neutral wording, and name the church once a
  name is set.

**Upgrading to the release with Settings → Email's page (ADR 0107 §1, slice S5c).** It adds no
migration and no permission.
- **`email` is now a reserved module id,** for Settings → Email. A module installed with that id is
  refused (`MODULE_ID_RESERVED`) and stops the API from starting. Step 3's `validate-modules.js` on
  the new image names it before anything is stopped or migrated: it reads only module storage, so
  the installation keeps running on the current image. Stay on that image until step 3 passes.
- **A module's id is its identity, so changing it does not keep the module's data.** Its tables,
  migration history, buckets, enablement, configuration, Dashboard placement and grants are all kept
  under its id. The same module under another id is a different module, which starts without any of
  that, while the data stays under `email`, unused. Ask the module's author for a supported way
  forward before upgrading. Removing the module ([Installed modules](#installed-modules)) keeps its
  data, but nothing uses it.
- **A Dashboard tab open across the upgrade** may show Settings as unavailable until it is reloaded,
  as the platform owner's Settings now lists Email.
- **Rolling back** to the release before it removes the page and nothing else: the mail settings stay
  as saved, and a module named `email` that this release refused starts again if it is still
  installed.

**Upgrading to the release with the administrative Account reads (ADR 0097, Stage 2 task 19a).** It
adds no migration and no permission.
- **`accounts` and `access` are now reserved module ids,** for the Settings sections that follow. A
  module installed with either id is refused (`MODULE_ID_RESERVED`), and stops the API from starting:
  step 3's `validate-modules.js` on the new image names it, before anything is stopped. Changing a
  module's id does not keep its data, as for `email` above: ask its author for a supported way
  forward, or remove it, which keeps its data unused.
- **The platform owner can read every Account's name, email, and status** (Accounts directory), and
  role, grant, and inspection administrators can find one Account by its exact sign-in email. Each
  read is recorded in the security audit before it is answered, and limited per Account. The limits
  are kept in the API process: a restart resets them, and replicas do not share them.
- **A Dashboard tab open across the upgrade** may show Settings as unavailable until it is reloaded;
  nothing else in it changes. Settings now tells the Dashboard which access features the viewer has.

**Upgrading to the release with migration runner safety (ADR 0084 P3).** It adds no migration. Step
4's apply now refuses, before anything commits:
- **a module whose pending migrations change Core's objects** (`MIGRATION_CORE_OBJECTS_CHANGED`),
  **create an object no module may create** (`MIGRATION_OBJECTS_NOT_ALLOWED`), or **contain
  transaction control** (`Migration execution failed.`). The error names the module, and never
  contains SQL. Update or remove that module's package, then apply again;
- **any run, even with no module migration pending, while a deferrable trigger that isn't Core's
  exists** (`MIGRATION_OBJECTS_NOT_ALLOWED`, naming the trigger and its table). Remove that trigger,
  or update the module that created it, then apply again;
- **a database whose audit protections or grants are broken** in a way the apply cannot repair
  (`MIGRATION_PROTECTIONS_FAILED`). Step 3's Doctor names the cause in its `audit.*` and
  `database.*` checks.

An object that Doctor's `database.owner-rights` already reports does not block the upgrade, except a
trigger on a Core table: the audit's integrity check names it too (`MIGRATION_PROTECTIONS_FAILED`,
`trigger-unexpected`). Remove it as Doctor says, then apply again.

### Converting an existing installation to the database roles

An installation set up before ADR 0084 connects everything as the bootstrap superuser. It keeps
working that way, and Doctor's `database.roles` check warns about it, until you convert it. The
conversion changes ownership and grants only, never data, history, or the audit. Run it with the new
image, during a maintenance window:

1. **Back up** ([Backups](#backups)).
2. **Generate three new passwords and the modules' secret** with `sh deploy/scripts/gen-secrets.sh`; use
   its `DATABASE_URL`, `EKKLESIA_MIGRATION_DATABASE_URL`, `EKKLESIA_SEALER_DATABASE_URL`, and
   `EKKLESIA_MODULE_DATABASE_SECRET` lines, not its superuser password, which is already set. Put the
   sealer line in `audit.env`, replacing its `DATABASE_URL`, and the secret in `module-database.env`,
   root-owned with mode 600.
3. **Write `migrations.env`** from [`env/migrations.env.example`](env/migrations.env.example), with
   the owner URL and the TLS lines from `ekklesia.env`, and install it root-owned with mode 600.
4. **Change `DATABASE_URL` in `ekklesia.env`** to the runtime role's URL. The running API keeps its
   old connection until it restarts.
5. **Provision:** `bash scripts/provision-database.sh`. In one transaction it creates the three roles
   and each module's own, gives schema `public` and everything of Core's to the owner role and each module's
   tables to that module's, and applies the grants. If it refuses, nothing changed: it names the cause.
6. **Apply migrations as the owner:** `docker compose run --rm migrations node core/dist/cli/apply-migrations.js`.
   It applies anything pending and reconciles the grants again, which changes nothing new.
7. **Restart:** `docker compose -f compose.yaml -f compose.proxy.yaml up -d --wait`. The API now
   connects as the runtime role, and each module as itself.
8. **Check:** `docker compose run --rm migrate node core/dist/cli/doctor.js` passes all the
   `database.*` checks, `audit.privileges`, and `audit.worker`.

**If it goes wrong.** Every step is one transaction or a file change, and the superuser is never
altered, so there is always a way back:

- **Provisioning or applying failed.** Nothing they did was committed. Fix the cause and run the
  step again.
- **The API does not become ready after step 7.** Usually a wrong runtime password in
  `ekklesia.env`, or a skipped step 5. The API never tries another credential. Fix the file, or run
  step 5 again, and restart.
- **You need the old behaviour back.** That is *recovery mode*, below.

### Upgrading an installation already on the roles to the audit worker's own role (ADR 0084 P4)

An installation converted before P4 has the owner and runtime roles, and its `audit` service connects
as the runtime role. P4 adds the sealer role, and takes sealing away from the API. Grants and a
credential only: no migration, no data change. During a maintenance window:

1. **Back up** ([Backups](#backups)).
2. **Write the sealer's credential:** run `sh deploy/scripts/gen-secrets.sh`, take its
   `EKKLESIA_SEALER_DATABASE_URL` line, and put it in `audit.env` **instead of** the `DATABASE_URL`
   line there. Keep the TLS lines. `audit.env` stays root-owned, mode 600.
3. **Change `EKKLESIA_IMAGE`** to the new release and pull it.
4. **Provision:** `bash scripts/provision-database.sh`. It creates the sealer role and reconciles the
   grants in one transaction. From that commit the runtime role can no longer seal: an API still on
   the old image stops sealing (it logs it, and fails nothing else), and records wait for step 6.
5. **Plan, then apply:** `docker compose run --rm migrations`, then
   `docker compose run --rm migrations node core/dist/cli/apply-migrations.js`. It reports
   `Privileges reconciled for the runtime role … and the sealer role …`.
6. **Restart:** `docker compose -f compose.yaml -f compose.proxy.yaml up -d --wait`. The API logs that
   the audit worker seals; `audit` connects as the sealer role, seals the waiting records, and turns
   healthy.
7. **Check:** Doctor's `database.roles`, `database.privileges`, `audit.privileges`, and `audit.worker`
   pass.

`migrations:apply` before step 4 refuses with `MIGRATION_SEALER_ROLE_MISSING` and changes nothing. An
`audit.env` still holding the runtime role's `DATABASE_URL` stops the worker from starting, naming the
variable: it never runs with the API's credential. The worker checks the role it actually connected as
before it starts either job, so a credential that reaches the owner, the runtime role or a superuser is
refused whatever its URL says.

### Upgrading an installation already on the roles to modules' own database logins (ADR 0153)

The installer does this itself. By hand, during a maintenance window, in this order:

1. **Back up** ([Backups](#backups)).
2. **Write the modules' secret:** run `sh deploy/scripts/gen-secrets.sh`, take its
   `EKKLESIA_MODULE_DATABASE_SECRET` line alone, and put it in `module-database.env`, from
   [`env/module-database.env.example`](env/module-database.env.example), root-owned, mode 600. Use the new
   release's `compose.yaml`, which reads it.
3. **Change `EKKLESIA_IMAGE`** to the new release and pull it.
4. **Stop the API:** `docker compose stop api`. The next step takes modules' tables from the role the old
   API reads them as.
5. **Provision:** `bash scripts/provision-database.sh`. It makes each installed module's login, and gives
   every module its tables. No row is read or changed.
6. **Plan, then apply:** `docker compose run --rm migrations`, then
   `docker compose run --rm migrations node core/dist/cli/apply-migrations.js`.
7. **Restart:** `docker compose -f compose.yaml -f compose.proxy.yaml up -d --wait`.
8. **Check:** Doctor's `database.roles`, `database.privileges` and `database.modules` pass.

Step 5 refuses, and changes nothing, when one module's id continues another's after a hyphen, as `songs`
and `songs-import` do: nobody could say whose their tables are. A removed module counts, because its tables
stay. No two modules we publish are like that.

Without the secret, provisioning and the API refuse to run and name the variable. `apply-migrations.js`
before step 5 refuses with `MIGRATION_MODULE_ROLES_MISSING` and changes nothing.

**PostgreSQL's `max_connections`.** Each module has a small pool of its own, of up to five connections,
which it opens only when it needs them and closes when idle. With the default of 100 that is enough for
about a dozen modules. Doctor's `database.modules` warns before there are too few.

### Recovery mode

Recovery mode is a deliberate, temporary step, never a fallback: nothing in Ekklesia ever switches
to the superuser on its own (ADR 0084 §7).

**Trusted local administrative access comes first.** The `postgres` container's own socket trusts
local connections (`deploy/postgres/pg_hba.conf`): anyone who can `docker compose exec` into it is
the superuser already, which is host root (trust boundaries W11). Inspect and repair through it,
with no password and nothing over the network:

```sh
docker compose exec postgres sh -c 'exec psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"'
```

Provisioning runs this way too.

**Only when the API itself must run as the superuser:**

1. **Enter it.** Stop the API.
   - **On an installation whose superuser has no network password** (the installer removes it after
     initialization, ADR 0102 §6, trust boundaries §10.4), first give it a temporary one through the
     socket. `\password` asks for it with hidden input, and sends only a verifier:

     ```sh
     docker compose exec -it postgres sh -c 'exec psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "\\password $POSTGRES_USER"'
     ```

   - **On an installation made before that,** the password is the one in `postgres.env`.

   Then write the superuser's URL as `DATABASE_URL` in `ekklesia.env` by hand, and start the API.
2. **While it lasts:** the installation behaves as it did before the conversion. Doctor's
   `database.roles` check **fails** on a converted installation that connects as a superuser, on
   every run, so it can never read as ready.
3. **End it:**
   1. Repair the cause (`bash scripts/provision-database.sh` is idempotent).
   2. Put the runtime role's URL back, and restart.
   3. **Remove the temporary password again**, through the socket, so no network credential for the
      superuser stays behind:

      ```sh
      docker compose exec postgres sh -c 'exec psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "ALTER ROLE \"$POSTGRES_USER\" PASSWORD NULL"'
      ```

   4. Confirm Doctor passes.

Note in the installation's records that recovery mode was used, and when.

**Upgrading to a release with the security audit (migration `core:0011_security_audit`):** the
migration creates the audit store, imports the existing authorization history into it (marked
imported), and freezes the old `ekklesia_core_authorization_audit` table, which stays readable. Once
the API runs, it seals the imported records within seconds. Afterwards, `audit-verify.js`
([Operator commands](#operator-commands)) should report no problem, and Doctor gains four
`audit.*` checks. See [the security audit](../docs/development/security-audit.md) for what it does
and does not yet establish.

**Upgrading to a release with authentication records (migration `core:0012_security_audit_capture`):**
the migration adds functions and triggers only, no table or column. From then on, sign-ins, password
changes and reset requests, verifications, and changes to Accounts are recorded in the security audit
by triggers in the same transaction, so **a sign-in fails if its record cannot be written**, exactly as
a grant change already does. Failed sign-ins, sign-outs, and refused tokens are recorded after the
response, best effort. Every API response carries an `X-Request-Id`; quote it when reporting a
problem.

**Upgrading to a release whose `compose.yaml` checks PostgreSQL over TCP (issue #177):** the health
check changed from the Unix socket to `127.0.0.1`, so step 5 recreates the `postgres` container once.
PostgreSQL restarts as it would for any restart, on the same data volume; nothing else is needed.
The old check could call a fresh volume's temporary first-start server ready before the database
existed. Only a brand-new installation was exposed, and only for anything that used the socket.

**Upgrading to a release with Dashboard page addresses (ADR 0057):** compare your `Caddyfile` with
the new `Caddyfile.example` (or `Caddyfile.split.example`). Each gains a `@dashboardPage` matcher
and `handle` block that forward every top-level path shaped like a module id — `/settings`,
`/account`, and each installed module's page such as `/signage` — to the API, which answers with
the Dashboard page where one exists and its sanitized `404` elsewhere. Without it the Dashboard still
opens at `/`, but refreshing or bookmarking any other Dashboard page is the proxy's `404`. Reload the
proxy after editing it. Installing or removing a module needs no proxy change.

**If the API refuses to start because of a module.** The API's log and
`docker compose run --rm migrate node core/dist/cli/validate-modules.js` name the module, what it
requires (`MODULE_PLATFORM_INCOMPATIBLE` or `MODULE_SDK_INCOMPATIBLE`), and what is running. Nothing
of that module has run, and nothing has been written. Either go back to the previous image, or
install a release of the module that supports this platform, or remove the module's directory from
module storage (its data, settings, and grants are kept, and come back with it). Disabling it does
not help: compatibility is checked before enablement.

A module can also be compatible and still fail to load, register, or start, for example when its
server entrypoint declares another version than its manifest. Doctor never loads module code, so
it cannot see this. The API then prints which module, a fixed code, and the phase, one line each:
`Module example: MODULE_RUNTIME_VERSION_MISMATCH (load).` Update or remove that module's package,
then start the API again.

### Rolling back

Set `EKKLESIA_IMAGE` back to the previous tag and run `up -d --wait` again. That is enough only when
the upgrade applied no migrations (the plan in step 4 showed none pending). Migrations are
forward-only. If any were applied, restore the backup taken in step 2 before starting the previous
image, because it was not built for the newer schema. Module storage is not part of the image, so a
rollback does not change installed modules: remove (or downgrade) any module that requires the newer
platform first. A manifest version 10 module, for example, requires 0.2.10 or later.

**Rolling back past the security audit (`core:0011_security_audit`).** That migration cannot be
undone, and **writable rollback onto the migrated database is not supported**. The previous image
runs against it, but its grant and owner changes fail: it records them in the old authorization
audit table, which the migration froze, so nothing changes unrecorded. Never disable that table's
triggers to work around this: nothing would import what the previous release then wrote. To go back,
**restore the backup taken in step 2** (everything written since, and its audit records, is discarded
together), or roll forward with a fix. Upgrading the restored installation again imports its
authorization history afresh. See [the security audit](../docs/development/security-audit.md#upgrade-and-rollback).

**Rolling back past the strict audit privileges (`core:0016_security_audit_strict_privileges`,
ADR 0084 P2).** The previous image still records changes against the migrated database, but its
sealer stops, because the append function is no longer the one it was built with, and its Doctor
fails `audit.capture`. Its `migrations:apply` refuses the database (`MIGRATION_UNKNOWN_APPLIED`)
and changes nothing. `docker compose up` never runs `migrations` or `provision`, which are behind a
profile. **Do not run the previous image's `provision`** against it: its provisioning SQL applies
the previous release's grants, which gives the runtime role back a direct insert of audit records and
an update of the restore marker. If that happened, roll forward, and run this image's provisioning or
`migrations:apply` again; either revokes both. Otherwise restore the backup taken in step 2.

**Rolling back past the backup role (ADR 0102 §6, slice S1a).** It needs no migration, so the
previous image runs. But that image's Doctor doesn't know the backup role: its `database.privileges`
check reads the role's `CONNECT` as an unexpected grant, and fails. Its `provision` would revoke that
`CONNECT` without removing the role.
- **Prefer restoring the verified restore point the upgrade took before it changed anything**, which
  the installer's upgrade takes (ADR 0102 §5, slice S9), or **rolling forward** with a fix.
- **Until S9,** if the previous image must run: remove the role as the superuser through the socket
  (`DROP ROLE "<POSTGRES_DB>_backup"`), take `backup.env` away, and confirm the previous image's
  Doctor passes. Provision again once you upgrade.
- **Never run with Doctor failing** as the way to roll back.

**Rolling back past account status (`core:0019_account_status`, ADR 0088 §9).** The previous image
runs and signs active Accounts in. A deactivated Account still cannot sign in: the database refuses
its session, which the previous image reports as an error rather than a refusal. Its protection check
fails on the session table's new trigger, so **its sealer stops** and nothing is sealed until you
roll forward. Its `migrations:apply` refuses the database and changes nothing. **Do not run its
`provision`**: it revokes the runtime role's `SELECT` on account status, after which this image
refuses every signed-in request (`503`) until provisioning or `migrations:apply` restores it. Roll
forward, or restore the backup taken in step 2.

**Rolling back past the evaluator that reads permission records (ADR 0090).** It adds no migration,
so the previous image runs as before. Its evaluator ignores the records and roles: a grant holder
of a suspended permission is allowed again, and access given only by a role stops. Roll forward to
restore both.

**Rolling back past permission-record recovery (`core:0020_permission_reactivation`, ADR 0089
§7).** The previous image runs and is ready, and leaves recovered records as they are. Its protection
check fails on the replaced capture function, so **its sealer stops** and nothing is sealed until you
roll forward. Its `migrations:apply` refuses the database and changes nothing, and it has no recovery
command. 0020 adds no object and no privilege, so its provisioning changes nothing of it. Roll
forward, or restore the backup taken in step 2.

**Rolling back past authorization administration (`core:0021_grant_expiry_change`, ADR 0091
§10).**

- **What the previous image does.** It runs and is ready. Its start does not declare
  `core.authorization.roles.manage` or `core.authorization.roles.assign`, so it makes both
  `dormant`, and nobody but an owner holds them.
- **Its sealer stops.** Its protection check fails on the replaced capture function, so nothing is
  sealed until you roll forward.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing. 0021 adds
  no object and no privilege, so its provisioning changes nothing of it.
- **Rolling forward.** This image's start holds the two permissions for review rather than
  reinstating them. Return them with
  `permission-records.js --reactivate --core`
  ([Recovering suspended permission records](#recovering-suspended-permission-records)), or restore
  the backup taken in step 2.

**Rolling back past access inspection (ADR 0092, task 17b).** It adds no migration, so the
previous image runs as before. Its start does not declare `core.authorization.access.inspect`, so
it makes it `dormant`, and nobody but an owner can inspect access. Rolling forward holds it for
review. Return it with `permission-records.js --reactivate --core`
([Recovering suspended permission records](#recovering-suspended-permission-records)).

**Rolling back past permission review (`core:0022_permission_declaration_accept`, ADR 0093 §6).**
- **What the previous image does.** It runs, and suspends no Core permission, because it declares the
  same ones. Its protection check fails on the replaced capture function, so **its sealer stops**
  until you roll forward.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing.
- **Accepted expansions stay approved.** It has no start-fresh or accept-expansion command.
- **0022 adds no object and no privilege.**
- **To recover,** roll forward, or restore the backup taken in step 2.

**Rolling back past scoped delegation (ADR 0095, task 18b).** It adds no migration, so the previous
image runs, and **audit compatibility is not authorization compatibility**:
- **Its audit keeps working.** It verifies and seals the chain this release wrote, including
  `permission.management.restored` and a held permission's records. That is all a successful
  verification proves: it is not evidence that this release's authorization guarantees survive.
- **Its authorization is the previous release's.** Rolling back removes the safeguards this release
  added:
  - **The startup hold:** a permission the previous image records first approves its whole
    declaration, even where that restores preserved scoped management.
  - **The installed-owner rule:** a grant or assignment at a scope type no installed module owns
    counts again.
  - **Confirmed listings:** its scoped listings follow its own rules.

  A type this release held stays pending: the previous image approves nothing pending.
- **Before you roll back, assess** the scoped grants and assignments, and the module inventory. In
  particular, look for modules removed since, and for preserved management at a module's scope
  types. Revoke what should not return under the previous rules.
- **Rolling back is not security-equivalent** to running this release. Roll forward when you can.

**Rolling back past relationship grants (`core:0023_relationship_grants`, ADR 0096 §9).**
- **What the previous image does.** It runs and is ready. Without this release's module service, no
  module writes or revokes a relationship grant; a module that needs one answers as on any Core without
  it (the template answers `501`).
- **Its sealer stops.** Its protection check fails on the two replaced capture functions, so nothing
  is sealed until you roll forward. Its verifier still finds the chain intact, but counts relationship
  grants as having no record of their creation, a warning.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing. 0023 adds no
  privilege.
- **Audit compatibility is not authorization compatibility.** The previous image knows no
  relationship-grant flag: **it honours every relationship grant, whatever its permission's approved
  declaration**, so a grant this release kept but no longer counts (its flag withdrawn, or never
  accepted) counts again under it. **Before you roll back,** list the relationship grants of
  permissions whose flag is not approved (`ekklesia_core_grant` rows with `source_kind =
  'relationship'` and no revocation, against `ekklesia_core_permission_record.approved_relationship_grantable`),
  and revoke what should not count, or accept that it will.
- **To recover,** roll forward: every approved flag is kept, and recovery approves none. Or restore
  the backup taken in step 2.

**Rolling back past Account identifier alignment (`core:0024_account_identifier_alignment`, ADR
0100 §8).**
- **What the previous image does.** It runs and is ready; its Better Auth creates Accounts as before,
  and their identifiers meet the creation rule, which stays in force: the database refuses a new
  identifier outside it, whichever image runs.
- **Its sealer stops.** Its protection check fails on the two replaced capture functions and on the
  creation rule's trigger, which it doesn't know, so nothing is sealed until you roll forward. Its
  verifier still finds the chain intact.
- **Its Doctor fails `database.owner-rights`,** naming the creation rule's trigger and function as
  objects Core doesn't ship, and can't establish its capture finding.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing. 0024 adds
  no privilege.
- **To recover,** roll forward: nothing is applied again, and every check passes. Or restore the
  backup taken in step 2.

**Rolling back past the church's name and branding (`core:0025_installation_identity_branding`,
ADR 0102 §9).**
- **What the previous image does.** It runs, creates Accounts, seals, and verifies, including the
  `settings.identity.update` records this release wrote. It reads nothing 0025 added, so its emails
  and password policy ignore a name that was set.
- **Its Doctor fails `database.privileges` and `database.owner-rights`,** naming the two tables, which
  its manifest doesn't know. Never run with Doctor failing.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing.
- **To recover,** roll forward: nothing is applied again, every check passes, and the name, logo, and
  sidebar choice are as they were. Or restore the backup taken in step 2.

**Rolling back past the church's time zone (`core:0029_installation_time_zone`, ADR 0142).**
- **What the previous image does.** It runs, reads and saves the church's name, seals, and verifies,
  including the records this release wrote about the time zone. It leaves the time zone alone, and
  modules go back to their own setting, if they have one.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing, and its Doctor
  fails the migration plan for the same reason. Never run with Doctor failing.
- **To recover,** roll forward: nothing is applied again, and the time zone is as it was. Or restore the
  backup taken in step 2.

**Rolling back past the shortened sign-ins (`core:0031_session_client_reduced`, ADR 0081 §1).**
**Writable rollback onto the migrated database is not supported.**
- **What the previous image does.** It runs and signs people in, and records their sign-ins as before.
  Each new session holds the full network address and user agent again.
- **Its sealer stops.** Its protection check fails on the client-kind function, which the migration
  replaced, so nothing is sealed until you roll forward, and its Doctor fails `audit.capture`.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing.
- **To recover,** restore the backup taken in step 2: upgrading again then shortens every session in it. Or
  roll forward: nothing is applied again, sealing resumes with what waited, and this release shortens
  what the previous image stored as soon as its API runs, also in sessions still in use. Nobody is
  signed out.

**Rolling back past rooms and device names (`core:0032_rooms_and_device_names`, ADR 0138 §12).**
**Writable rollback onto the migrated database is not supported.**
- **What the previous image does.** It runs, and every screen stays paired. It lists screens under the
  names they have now, and pairs and removes them. It shows no rooms.
- **Its sealer stops.** Its protection check fails on the capture function that the migration replaced, so
  nothing is sealed until you roll forward. Its Doctor fails `audit.capture`, and names the rooms table,
  which it doesn't know.
- **It cannot migrate.** Its `migrations:apply` refuses the database and changes nothing.
- **To recover,** restore the backup taken in step 2, or roll forward: nothing is applied again, sealing
  resumes with what waited, and Settings → Devices asks for a new name for a screen that the previous
  image gave a name another one has.

**Rolling back past the administrative Account reads (ADR 0097 §16, task 19a).** It adds no
migration, so the previous image runs and is ready.
- **Its audit keeps working.** It seals and verifies the chain this release wrote, the
  `account.lookup` and `account.directory.read` records included, and its protection check passes.
- **The routes and their limits go,** and its Dashboard reads Settings as before.
- **A module named `accounts` or `access`** that this release refused starts again under it.

**Changing an Account's status** (ADR 0088): `docker compose run --rm migrations node
core/dist/cli/account-status.js --deactivate --account <account-id>` (or `--reactivate`). It runs as the
owner role, in the `migrations` service. Deactivation ends the Account's sessions at once; it refuses
the last active platform owner. Settings → Accounts shows the platform owner this exact command for
one Account, to copy and hand to the host operator; nothing in the Dashboard runs it. It builds the
command only for an id that begins with a letter or a digit and holds only letters, digits, `.`, `_`,
`:`, and `-`, as every id this platform creates does. For any other id it shows no command, and the
host operator finds the Account by its sign-in email instead. Such an id is named on the host by its
encoded form, never typed literally: `--account-encoded <encoded>` in place of `--account`, where
`<encoded>` is the part of the Account's Dashboard address after `~/` (ADR 0100 §8). The bootstrap
command takes `--user-id-encoded` and `--confirm-user-id-encoded` likewise, and `events:retry` and
`events:skip` take `--stream-account-encoded`, which `events:list -- --streams` shows.

**Resetting a platform owner's password** (ADR 0117): `docker compose run --rm -it migrate node
core/dist/cli/reset-owner-password.js --email owner@example.org --reason lost-access --operator
"<name>"`. It is for an owner who can't sign in when mail can't deliver a reset link, and for
compromise recovery (`--reason compromise`). It resets only a platform owner's password, asks for the
new one at the terminal without echo (never from an argument, a variable or a pipe), ends every session
and reset link the owner had, and signs nobody in. It is recorded as the operator's, and needs only the
database: no mail and no running API. In a compromise, run it with the API stopped or before the
installation is published.

**Rolling back past roles and permission records (`core:0018_roles_permission_records`,
ADR 0087 §9).** The previous image runs against the migrated database and is ready. It writes none of
the new tables, and its own grant changes are recorded as before. Its Doctor fails
`database.privileges` and `database.owner-rights`, naming the new objects, and its `migrations:apply`
refuses the database (`MIGRATION_UNKNOWN_APPLIED`) and changes nothing. **Do not run its
`provision`**: it revokes the runtime role's grants on the new tables, and this image's startup
comparison of permission records then fails until you roll forward. While the previous image runs,
nothing checks the new tables' triggers. Roll forward (this image's provisioning or `migrations:apply`
restores every grant), or restore the backup taken in step 2.

**Rolling back past the audit worker's own role (ADR 0084 P4).** P4 adds no migration, so the
previous image runs against the database, and still records changes. Under P4's grants its sealer
and its checkpoint worker cannot claim, so nothing is sealed or signed until you go one way or the
other:

- **Roll forward** (preferred): put the new image back and `up -d --wait`.
- **Roll back deliberately:** with the previous image, run its `migrations:apply`
  (`docker compose run --rm migrations node core/dist/cli/apply-migrations.js`). It succeeds and
  reconciles the previous release's grants: the runtime role regains link `INSERT`, the sealer's
  progress columns, and the re-baseline, claim, and checkpoint functions, and the sealer role loses
  its grants. The previous release then seals in the API again. **That reopens the P2–P4 interim**
  ([the security audit](../docs/development/security-audit.md#upgrade-and-rollback)); it is never
  done for you, and this release's Doctor fails `audit.privileges` and `database.privileges` while it
  lasts. Put the runtime role's `DATABASE_URL` back in `audit.env` for the previous image's worker.
- **Return to P4:** with the new image, run provisioning or `migrations:apply`; either restores P4's
  grants exactly.

**Rolling back past modules' own database logins (ADR 0153 §1).** The previous image starts, but reads
modules' tables as the runtime role, which this release took them from: every module fails until you go
one way or the other. The installer's rollback does all of this itself, from the upgrade's restore point.
- **Roll forward** (preferred): put the new image back, run `bash scripts/provision-database.sh`, and
  `up -d --wait`.
- **Roll back deliberately:** with the previous image and the API stopped, run
  `bash scripts/provision-database.sh`. It gives the owner role and the runtime role modules' tables again.
  Modules' own roles stay, unused.

### Recovering suspended permission records

Every API start compares the installed software's permissions with Core's permission records (ADR
0087). **One start with a different set decides:**
- a rollback to an older image that does not declare a newer Core permission;
- an empty or missing module mount;
- an instance started with the wrong `EKKLESIA_MODULES_DIR`.

Each makes the permissions it does not see `dormant`, and they come back only as `pending_review`. While a permission is suspended, **nothing new can be given that involves it, even by an owner**.
That covers a grant, an assignment, an extension, or unarchiving a role (`409`, naming the permission;
ADR 0091 §5). Access held before the suspension is kept, and works again once it is recovered.
From task 16 on, a permission that is not `active` authorizes nobody, and that can include the very
permission an administrator needs to review it. This command is the way back that depends on nothing
it repairs (ADR 0089). It needs no Account, no permission, and no platform owner.

**Where to see what waits.** An administrator with `roles.manage` sees each waiting permission in
**Settings → Roles & Access → Permission review**, with the commands that apply to it, ready to copy.
The Dashboard never runs them. On the host, `docker compose run --rm migrate node core/dist/cli/doctor.js`
lists the same permissions under **Permission review** (`permissions.review`), each with its first
command and its review link, as information that never affects readiness. Set
`EKKLESIA_DASHBOARD_ORIGIN` for the links to be absolute.

**Before you run it:**
1. **Fix the cause first.** Put the module mount back, or run the image you mean to keep, on every
   instance. Recovery does not stick: the next start with the old set makes the permissions dormant
   again (and records that).
2. **Stop any instance that still runs with the other set**, so it cannot start again behind you.
3. **Run it in the `migrations` service of the same image and Compose files as the API.** It reads
   the same `EKKLESIA_MODULES_DIR`, and it needs the owner role's credential, which only that service
   holds. It refuses the runtime role's.

**Then:**

```sh
cd deploy
# 1. See what is suspended, and what recovery would do with each (read-only):
docker compose run --rm migrations node core/dist/cli/permission-records.js --list
# 2. See exactly what one selection would change, changing nothing:
docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --core --dry-run
# 3. Recover it: Core's own permissions, a module's (--module <id>), or one (--permission <id>):
docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --core
# 4. Confirm: the listing no longer names them, and Doctor is ready.
docker compose run --rm migrations node core/dist/cli/permission-records.js --list
docker compose run --rm migrate node core/dist/cli/doctor.js
```

**What to expect.** Each recovered permission is listed on its own line:
- `active` under what its approved and its current declarations have in common, with its baseline
  and how many scope types and `implies` targets it keeps;
- what was **dropped**, because the installed software no longer declares it;
- what is **left pending** until accepted with `--accept-expansion` (below), because it is declared now
  and was never approved.

Each is recorded in the security audit as `permission.reactivate`, by the `operator`. A permission
the installed software does not declare is listed under "Left as they are" and stays dormant. A second
run changes nothing.

**Warnings:**
- **It never widens access.** It approves nothing the installed software adds (a new `implies` target,
  a new scope type, a looser baseline); accepting that is a separate decision (below). It never
  grants, assigns, or edits a role.
- **What it drops stays dropped.** If the current declaration is narrower than what was approved, the
  narrower one is what becomes active. Nothing in the command gives back the difference. Run the dry
  run first, and recover only with the image and modules you mean to keep.
- **There is no "everything".** Name Core, each module, or each permission.
- **It can restore Core's scoped management.** If it approves a scope type again, the management
  preserved there returns. The dry run counts it (*Core management can return with a scope type*,
  below).
- **If it says the records are in use**, an API instance is comparing them at startup. Nothing changed;
  run it again. If it says the database is not migrated, run `apply-migrations.js` first.

### Starting a permission fresh, and accepting an expansion

These are ADR 0076 §11's other two host decisions (ADR 0093). An administrator sees what waits, and
which of these apply, in **Settings → Roles & Access → Permission review**, which gives each one's
dry run and command to copy. The operator makes the decision here.
- **Same transaction and owner check** as the recovery above.
- **Named permissions only:** each takes `--permission` (repeatable), and refuses `--module` and
  `--core`.
- **All or nothing.** If any permission is refused, nothing changes. Run each with `--dry-run` first.

```sh
cd deploy
# Start fresh: remove a suspended permission from every role, revoke its grants, then make it
# active with no holders. Assignments keep their roles.
docker compose run --rm migrations node core/dist/cli/permission-records.js --start-fresh --permission <id> --dry-run
docker compose run --rm migrations node core/dist/cli/permission-records.js --start-fresh --permission <id>
# Accept an expansion: approve what an active permission's module now declares, exactly as pending.
docker compose run --rm migrations node core/dist/cli/permission-records.js --accept-expansion --permission <id> --dry-run
docker compose run --rm migrations node core/dist/cli/permission-records.js --accept-expansion --permission <id>
```

- **Starting fresh is refused:**
  - while another permission's approved declaration implies it, whether that permission is active
    or suspended, because its holders would hold it again;
  - unless it is suspended and declared by the installed software;
  - unless the declaration it would become active under is `restricted`. With an `authenticated` or
    `public` baseline, every signed-in Account or everyone holds it with no role or grant, so it
    cannot be left without holders. Reactivate it instead, or start it fresh after installing a
    version that declares it `restricted`: reactivation approves the stricter baseline. The review's
    `affects.baseline` shows which applies, and `hostActions` offers `start-fresh` only when it
    would be accepted.
- **"No holders" means through a role or a grant.** Platform owners still pass through the bypass, and
  a paired display holding it as its own permission is untouched.
- **What starting fresh records:** a `role.update` per role and a `grant.revoke` per grant, then
  `permission.reactivate` and `permission.dormant.purge`, all by the `operator`.
- **Accepting is refused:**
  - if the installed software declares anything other than what is pending (start the API with it
    first);
  - if the expansion would imply a permission that is suspended or not yet recorded.
- **What accepting records:** `permission.declaration.accept`, with the live references naming it
  and the Accounts that hold it, directly or through what implies it. Every one of them gains what it
  adds, at once. The dry run prints the same counts.
- **Core management can return with a scope type (ADR 0095 §3).** Reactivating, starting fresh, or
  accepting an expansion can be the first approval of a module's scope type. Each one, dry run
  included, then prints a `Core management (roles.assign, grants.manage)` line. The line counts the
  preserved scoped management that returns at the newly approved types:
  - the Accounts that regain delegable management;
  - the grants and assignments of each management permission;
  - the Accounts that regain it only through relationship grants;
  - the sources that stay ineffective: archived roles' assignments and deactivated Accounts.

  It names no Account and no scope. Starting fresh does **not** discard this management: revoke it
  separately if it should not return. Each operation that restores any records one
  `permission.management.restored`, with the counts.
- **Neither can be undone by a command.** Restore the backup taken before, if needed.

### Backups

The installer configures the backup destination, an encrypted SMB 3 share, and records its storage's
protections ([The backup destination](#the-backup-destination); ADR 0102 §11, ADR 0103), and runs
the backup service and makes its repositories there ([The backup service](#the-backup-service)),
and, at a terminal, their recovery kit ([The recovery kit](#the-recovery-kit)).
Backups then run nightly ([The nightly backup](#the-nightly-backup)), and each week the newest is
restored into a disposable PostgreSQL ([The weekly restore check](#the-weekly-restore-check)). Old
runs are removed only by an operator at a terminal ([Pruning](#pruning)).
Restoring an installation comes with ADR 0102's slice S8. Until then, take a quiesced backup before
each upgrade ([A quiesced backup](#a-quiesced-backup)); restoring its database by hand follows the
order below.

**Restoring with the database roles (ADR 0084 §7).** `pg_dump` carries no roles. Restore in this
order:

1. Start `postgres`, and run `bash scripts/provision-database.sh`. No login of a module is in the dump
   either: with the backed-up modules in module storage, provisioning makes them.
2. Restore as the owner role, with `pg_restore --no-owner --no-privileges`, into an empty UTF-8
   database. It loads the data before it creates triggers, so existing Accounts restore whatever
   their identifiers; a data-only restore into an existing schema isn't supported.
3. Run `bash scripts/provision-database.sh` again: it gives every restored object to the owner and
   reapplies the grants.
4. Restore neither audit directory from the same backup. Start the stack, and let the API run until
   Doctor's `audit.sealing` passes: after a restore onto another PostgreSQL cluster the sealer seals
   the restored records and re-baselines by itself.
5. Before reopening, verify the audit with **every** anchor you kept off this server:
   `docker compose run --rm -v /path/to/kept:/kept:ro migrate node core/dist/cli/audit-verify.js --anchors /kept/…`.
   If it reports records lost after the database's head when the restore was found (*truncated*, or
   *rewritten* once new records reuse their numbers), they were lost with the restore: the `audit`
   worker stops checkpointing until you acknowledge it with
   `docker compose run --rm --no-deps -v /path/to/kept:/kept:ro audit node core/dist/cli/audit-acknowledge-gap.js --record <id> --reason restored-from-backup --operator "<name>" --anchors /kept/…`,
   with the same kept files. That erases nothing. It must run in the `audit` service: it also marks
   the acknowledgement in the audit directory, and the worker resumes only when both exist. The command refuses
   `restored-from-backup`, recording nothing, when the anchor disagrees with the database at or
   before that head: the restored history is not the history the anchor saw. Don't reopen; restore a
   backup whose history agrees with the anchors, or investigate. `--reason investigated` lets the
   worker resume, but Doctor keeps failing the gap. If it reports that completeness cannot be established, nothing you hold
   covers the end of the history: record that with the restore.

### Split Dashboard and API origins

By default one hostname serves the Dashboard (`/`), the API (`/api/*`), and displays (`/display/*`).
An installation may instead give the Dashboard its own hostname, for example `dash.example.org`
beside `api.example.org` ([ADR 0045](../docs/architecture/decisions/0045-split-dashboard-and-api-origins.md)).
The same image serves both; only configuration differs.

| Hostname | Serves | Refuses (`404`) |
| --- | --- | --- |
| Dashboard (`EKKLESIA_DASHBOARD_HOSTNAME`) | `/`, `/assets/ekklesia-dashboard/*`, and every module-shaped top-level path (the Dashboard's pages, such as `/settings` and `/signage`; the API answers the rest with its `404`) | everything else, including `/api/*`, `/display/*`, and `/assets/*` |
| API (`EKKLESIA_HOSTNAME`) | `/api/*`, `/display/*`, `/assets/ekklesia-display/*` | everything else, including `/` |
| Storage (`EKKLESIA_STORAGE_HOSTNAME`) | signed object URLs, unchanged | |

Displays live on the API's hostname (`https://api.example.org/display/<module>`), because their
device cookies are bound to it and their offline cache keeps only same-origin responses. That
hostname is what every screen and paired device depends on: choose it once.

To run split:

1. Copy `Caddyfile.split.example` to `Caddyfile` instead of `Caddyfile.example`.
2. In `deploy/.env`, set `EKKLESIA_HOSTNAME` to the API's hostname and `EKKLESIA_DASHBOARD_HOSTNAME`
   to the Dashboard's.
3. In `ekklesia.env`, set `EKKLESIA_IDENTITY_BASE_URL` to `https://` and the API's hostname,
   `EKKLESIA_DASHBOARD_ORIGIN` to `https://` and the Dashboard's, and
   `EKKLESIA_IDENTITY_TRUSTED_ORIGINS` to the Dashboard's origin. The API always trusts its own
   origin, so it need not be listed.

**Both hostnames must belong to one registrable domain** (`dash.example.org` and `api.example.org`,
not `dash.example.org` and `api.example.net`). The session cookie stays host-only on the API's
hostname; browsers send it from the Dashboard only between origins of the same site. Doctor reports
the topology and warns when the two hostnames are not siblings.

The Dashboard learns the API's origin at run time: the API writes its identity base URL into the page
it serves (`<meta name="ekklesia-api-origin">`). Nothing about the topology is built into the image.

### Storage delivery: CORS is the deployment's

Browsers fetch objects directly from the storage hostname through signed, expiring URLs (ADR 0031).
**Which pages may read those bytes with `fetch()` is decided by the delivery layer, the proxy, and
never by the object store.** That policy therefore stays the same with SeaweedFS, R2, or any other
S3 backend behind it, and an installation that changes backends changes nothing about CORS.

The reference proxy's storage block:

- grants CORS only to the origins whose pages read objects with `fetch()`: the Ekklesia origin in the
  same-origin topology; the API origin (displays) and the Dashboard origin (a module's preview) in
  the split topology. An `<img>` needs no CORS and is unaffected;
- allows `GET` and `HEAD` only, and no request header beyond the CORS-safelisted ones, always with
  `Vary: Origin`;
- answers preflight `OPTIONS` requests itself, so they never reach storage;
- removes the object store's own CORS headers. SeaweedFS's default reflects any origin and
  advertises `PUT`, `POST`, and `DELETE`.

The proxy reaches storage over **HTTP/1.1 only**. Over HTTP/2, SeaweedFS answers a conditional
request with a `304` that declares a `Content-Length` it never sends. The proxy then resets the
browser's stream, and every reload of a cached image fails with `ERR_HTTP2_PROTOCOL_ERROR`.
Browsers still reach the proxy itself over HTTP/2 and HTTP/3.

### Behind a proxy on this host

With `PROXY=other` (ADR 0104 §12), a reverse proxy you run on the host itself serves the
installation's host names to browsers. It reaches the installation only through the installation's
own **routing service**, never the API or object storage directly. Use `PROXY=existing` instead for
a proxy that runs in Docker.

**What the installation runs.**
- **The routing service:** the Caddy that `compose.proxy.yaml` pins, without ACME. It serves the
  routes of `Caddyfile.example` (or `Caddyfile.split.example`), so the storage CORS rules, the
  forwarding-header rules and the split topology's paths are the same as with every other proxy.
- **Its certificate:** issued by the installation CA for exactly the installation's host names
  (`deploy/scripts/server-certificate.sh`), and renewed with the installation's other server
  certificates ([Internal certificates](#internal-certificates)). Keep the installation CA's `ca.key`
  in `<ETC_ROOT>/<instance>/tls/`. Without it, a renewal fails and is reported, and the certificate
  in use stays.
- **Its socket:** `<STATE_ROOT>/.routing/<instance>/routing.sock`. The directory holds only the
  socket, `ca.crt` (the installation CA, for your proxy) and the installer's marker. The installer
  checks on every run:
  - the directory is root's and the group's, mode 2750 (set-group-ID), and every directory above it
    is root's and writable by root alone, or has the sticky bit (as `/tmp`);
  - the marker and `ca.crt` are root's, and the socket is root's and the group's, mode 220, so it is
    never writable by anyone outside the group;
  - anything else in the directory, a link, or an entry of another owner is never trusted or changed:
    the run stops the routing service (fences it) and stops itself, saying what it found;
  - a group or mode of root's that drifted is fenced first, then set back, and the routing service
    starts again.
- **Which server it is:** each answer carries `Ekklesia-Server`, a digest that stands for this
  installation on this server and tells nothing else. An installation restored elsewhere has the same
  names and certificates' CA, and another value here, so the guided setup can tell which one your proxy
  leads to. Let the header through.
- **Nothing published:** no port, so the Docker version and the host's firewall play no part. The
  routing service sits on the installation's internal ingress network, at the one address the API
  trusts.

**The Docker daemon must run on this host.** The routing service's directory is bound into its
container, and the socket it makes there is checked by numeric owner and group. So the installer
proves, before anything is made, that the daemon sees this host's files with this host's ids: the
daemon's kernel must be this host's, and a file it writes, with the group's id, must read back the
same through a bind mount. A remote daemon (`DOCKER_HOST` elsewhere), or one remapping ids, is
refused. The storage-encryption check uses the same probe ([Storage encryption](#storage-encryption)).

**`PROXY_GROUP` is trusted-proxy authority.**
- Every process that runs as a member of the group can open the socket, and is believed when it
  names the client in `X-Forwarded-For`. The API's sign-in limits and records use that address.
- **Put only your proxy's user in the group.** Make a group for the purpose, for example
  `sudo groupadd ekklesia-proxy`, then add the proxy's user to it, for example
  `sudo usermod -aG ekklesia-proxy www-data`, and restart the proxy.
- Root's group is refused. The group is recorded by its number: renumbering it, or naming another,
  is refused by the next run.

**What your proxy must do**, whatever it is:
- terminate TLS for the installation's host names with a publicly trusted certificate;
- forward each request to the socket over HTTPS, keeping its `Host`;
- send the request's host name as the TLS server name, and verify the routing service's certificate
  against `<STATE_ROOT>/.routing/<instance>/ca.crt`, never with verification off;
- send the client's address as the last entry of `X-Forwarded-For`. The routing service takes the
  rightmost entry, and rewrites the header before it reaches the API.

**Caddy** (proven by the installer suite). Run it as a member of the group:

```caddyfile
ekklesia.example.org, storage.ekklesia.example.org {
	reverse_proxy unix//var/lib/ekklesia/.routing/main/routing.sock {
		header_up Host {http.request.host}
		transport http {
			tls
			tls_trust_pool file /var/lib/ekklesia/.routing/main/ca.crt
			tls_server_name {http.request.host}
		}
	}
}
```

With split origins, add the Dashboard's host name to the site addresses.

**nginx** (the installer suite checks the Dashboard and the API's readiness through it). Its worker
processes' user must be in the group:

```nginx
upstream ekklesia_main {
  server unix:/var/lib/ekklesia/.routing/main/routing.sock;
}
server {
  listen 443 ssl;
  server_name ekklesia.example.org storage.ekklesia.example.org;
  # ssl_certificate and ssl_certificate_key: your publicly trusted certificate.
  # The API enforces its own body limits, up to 32 MiB for a streamed module route.
  client_max_body_size 32m;
  location / {
    proxy_pass https://ekklesia_main;
    proxy_http_version 1.1;
    # Module realtime is Server-Sent Events: pass each event on as it comes.
    proxy_buffering off;
    proxy_read_timeout 1h;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_ssl_server_name on;
    proxy_ssl_name $host;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /var/lib/ekklesia/.routing/main/ca.crt;
  }
}
```

**Other proxies.** HAProxy (`server ... /var/lib/ekklesia/.routing/main/routing.sock ssl verify required
ca-file ... sni req.hdr(host)`) and Apache (`ProxyPass "unix:/…/routing.sock|https://ekklesia.example.org/"`
with `SSLProxyVerify require`) can do the same. They are not tested here, so check the list above
against your configuration.

**Readiness.** Every install run checks the application through the socket itself: the Dashboard
names the API's origin, and the API reports itself ready. It then checks from the host by the
installation's host names, which goes through your proxy if this host resolves them to it. Anything
it cannot reach from here is reported as *not verified externally*.

**Discard** removes the routing service, the ingress network and the socket's directory with the
rest of the instance.

### A proxy on another machine

With `PROXY=other`, `PROXY_LISTEN` and `PROXY_CLIENTS` add one listener for reverse proxies that run
on other machines (ADR 0104 §13, as ADR 0114 amends it). It is the only thing of the installation
that publishes a port. The socket for a proxy on this host stays as it is, and both can be used.

**What the installation runs.**
- **`routing-remote`:** the same pinned Caddy as the routing service, serving the same routes over
  HTTPS, with the routing service's certificate from the installation CA. Docker publishes it on
  exactly `PROXY_LISTEN`, and nowhere else. It serves HTTP/1.1 and HTTP/2, never HTTP/3.
- **Every connection must pass each check,** and any one refuses it:
  - **its source address,** the TCP peer's and nothing else, must be in `PROXY_CLIENTS`. It is checked
    during the TLS handshake: an unlisted address is refused before any certificate is sent, so it
    learns nothing, not even the server's certificate;
  - **a client certificate** from the installation's own **client CA**, which is trusted for nothing
    else;
  - **exactly that certificate:** its fingerprint must be an active pin;
  - **the source address again,** as the first thing its one route does.
- **`X-Forwarded-For`** is trusted only on those connections, and its rightmost entry is taken. A
  forwarded header never says where a connection comes from.
- **An exposure gate.** The listener listens only while `<ETC_ROOT>/<instance>/routing/gate/state`
  says `open` for exactly the configuration in `routing/remote/`. Inside the container, an enforcer,
  its init process, kills the listener within 3 seconds of anything else: the record closed, the
  configuration changed, the guard that reads them hung, blocked or dead. Every established
  connection ends with it.

**The answers.**
- **`PROXY_LISTEN`** is `<IPv4 address>:<port>`, such as `10.0.20.5:9443`: an address of this host's
  own, on the interface your proxies reach. Never every address (`0.0.0.0`), a host name, a loopback
  address, or one inside a Docker network. With `PRIVATE=yes`, a private address. IPv6
  (`[<address>]:<port>`) is deferred (ADR 0114 §2), and refused with a message saying so.
- **`PROXY_CLIENTS`** holds the proxies' own IPv4 addresses, separated by commas, such as
  `10.0.20.21,10.0.20.22`. Exact addresses, no ranges. It refuses an address that is:
  - loopback, unspecified, link-local, multicast or broadcast;
  - one of this host's own;
  - inside any Docker network, or a Docker gateway's;
  - `PROXY_LISTEN`'s own.

  Connections that this host or Docker relays carry such addresses, so one of them would admit
  anything.
- **Both are recorded** with the other networking answers. An install run never changes them.

**Docker must be root's, without user-id remapping.** The source check rests on Docker publishing the
port through its own packet filter rules, which keep a remote client's address. A rootless daemon,
or one that remaps user ids, relays connections instead: it is refused before anything is made. A
configuration that relays them some other way (Docker's `iptables` option turned off, for example) is
caught by the attended check, because the address the listener sees is then not the remote machine's.

**Every proxy with a certificate has trusted client-address authority.** It is believed when it names
the client in `X-Forwarded-For`, as a member of `PROXY_GROUP` is on the socket. Issue a certificate
only to your proxy, and keep its key on that machine.

**Setting it up, in order.**
1. **Install** with `PROXY=other`, `PROXY_LISTEN` and `PROXY_CLIENTS`. The listener's container
   exists, but its gate is closed, so nothing answers on `PROXY_LISTEN`. Every run reports *remote
   client address: unverified; the listener stays closed*.
2. **Issue each proxy a certificate.** Make its key on the proxy's machine, and bring only the
   request:

   ```sh
   # On the proxy's machine:
   openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -noenc \
     -keyout edge1.key -out edge1.csr -subj /CN=edge1
   # On this host:
   sudo deploy/ekklesia-install proxy-client issue --instance main --name edge1 --csr edge1.csr
   ```

   The request's key must be EC P-256, or RSA of 3072 bits or more. Its subject and extensions are
   ignored: the certificate is for client authentication alone, named for the proxy, and valid for
   397 days. It is written to `<ETC_ROOT>/<instance>/routing/clients/edge1/<serial>.crt`. Where a
   request is not practical, `--generate-key` makes the key on this host instead, root-only beside the
   certificate, to be moved to the proxy's machine and deleted here.
3. **Configure the proxy** (below), with its certificate and key, and the installation CA,
   `<ETC_ROOT>/<instance>/tls/ca.crt`, to verify the listener.
4. **Run the attended check,** `verify-source` (below), with that proxy and with a machine not in
   `PROXY_CLIENTS`.
5. **It opens** at the install run's final `publish` step, once Doctor's checks passed and the
   initial owner exists, as a tunnel does. After that step has run once, `proxy-client reopen` opens
   it too. A command never opens it before.

**The attended check: `proxy-client verify-source`.** Only another machine can show that the listener
sees each machine's own address, which the source check rests on (ADR 0114 §3). Run it on this host,
at a terminal, with both test machines at hand:

```sh
sudo deploy/ekklesia-install proxy-client verify-source --instance main
```

1. It closes the listener, issues a **verification certificate** valid for one hour, and starts the
   listener in its verify configuration: the same checks, and one route, which answers with the
   address it saw and the certificate's fingerprint. No application route runs.
2. It prints the files to carry to the test machines, and the commands to run there:
   - **from each authorized proxy machine,** with its own certificate, then with the verification
     certificate: each must answer `peer <that machine's own address>`;
   - **from a machine not in `PROXY_CLIENTS`,** with the verification certificate, which is valid:
     it must be refused during the handshake, with an alert and no server certificate.
3. When you press Enter, it shows every connection the listener accepted: its address and
   certificate. It fails if one came from an address not in `PROXY_CLIENTS`, or if it did not see
   both certificates.
4. You confirm, by typing `yes`, that each address shown is the authorized machine's own, as that
   machine reports it, and that the other machine was refused.
5. It reads the configuration the result depends on twice: once the verify listener runs, before your
   commands, and again after you confirm. If either read fails, or they differ (another interface for
   `PROXY_LISTEN`, another published binding, or another Docker), it records nothing and the listener
   stays closed: run it again. Otherwise it records the result in
   `<ETC_ROOT>/<instance>/routing/source-verified`: the date, the addresses
   seen, the Docker engine's version, and the networking configuration the result depends on (the
   answers, this host's addresses and the interface holding `PROXY_LISTEN`, the daemon's rootless and
   user-namespace state, every Docker network's subnet and gateway, and the published binding). It
   then closes the listener, revokes the verification certificate and deletes its key. Delete your
   copies.

A failed or interrupted check leaves the listener closed and the verification certificate revoked.
The next `proxy-client` command cleans up after an interrupted one. Accepting the feature for
operational use needs this check to have passed on the real machines.

**What keeps it verified, and what closes it** (ADR 0114 §3). Every install run, `status` and
`proxy-client` command compare the recorded configuration with the current one:
- **A restart** of the container, Docker or the host never changes anything.
- **A new Docker engine version** keeps the listener open, but marks the check as needing
  revalidation. Every run, `status` and Doctor say so, and recommend `verify-source` again. The record
  keeps the version it was verified under until the check passes again.
- **A networking or security change** the result depends on closes the listener until
  `verify-source` passes again: `PROXY_LISTEN` no longer this host's, or on another interface; the
  daemon now rootless or remapping ids; a `PROXY_CLIENTS` address now this host's own, or inside a
  Docker network; another published binding.
- **A detected enforcement failure** closes it at once, and holds it closed until
  `proxy-client reopen`, once its cause is fixed: another published binding, a running configuration
  without the handshake's source check, client authentication or the exact pins, a listener running
  without a current lease, or a gate record that cannot be read or validated.

**Certificates.**

```sh
sudo deploy/ekklesia-install proxy-client list --instance main
sudo deploy/ekklesia-install proxy-client renew --instance main --name edge1 --csr edge1-new.csr
sudo deploy/ekklesia-install proxy-client revoke --instance main --name edge1 --serial <serial>
sudo deploy/ekklesia-install proxy-client reopen --instance main
```

- **`list`** shows every certificate ever issued, with its serial, fingerprint, dates and state.
  Every install run and `status` warn from 30 days before an active one ends.
- **`renew`** issues a second certificate. Both are active until you revoke the old one, so the proxy
  is never cut off while it changes over.
- **`revoke`** asks you to type the instance's name, then: closes the listener, ending every
  connection; records the revocation, which is never undone, and deletes a key made here; regenerates
  the configuration without it; and reopens through every check above. With
  `--check-key <the revoked certificate's key>`, it also shows a real connection with that certificate
  being refused. Interrupted, the listener stays closed, and `revoke` or `reopen` finishes it.
- **`reopen`** finishes an interrupted revocation, or reopens after an enforcement failure once it is
  fixed. Never after a change that invalidated the attended check: that needs `verify-source`.
- **After a restore** (a later slice of the installer), the listener stays closed until you review the
  restored certificates, revoke any that must no longer connect, and run `proxy-client confirm`. A
  backup can be older than a revocation.

**Your proxy.** It connects to `PROXY_LISTEN` over HTTPS, with its client certificate and key, verifies
the listener against the installation CA with the request's host name as the TLS server name, keeps
the `Host` header, and sends the client's address as the last entry of `X-Forwarded-For`. For nginx:

```nginx
location / {
  proxy_pass https://10.0.20.5:9443;
  proxy_http_version 1.1;
  proxy_buffering off;
  proxy_read_timeout 1h;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_ssl_certificate /etc/nginx/ekklesia/edge1.crt;
  proxy_ssl_certificate_key /etc/nginx/ekklesia/edge1.key;
  proxy_ssl_trusted_certificate /etc/nginx/ekklesia/ca.crt;
  proxy_ssl_verify on;
  proxy_ssl_server_name on;
  proxy_ssl_name $host;
}
```

For Caddy, `reverse_proxy https://10.0.20.5:9443` with `header_up Host {http.request.host}` and a
`transport http` block of `tls_client_auth <certificate> <key>`, `tls_trust_pool file <ca.crt>` and
`tls_server_name {http.request.host}`. The installer suite drives the listener with clients of its
own, not with these proxies, so check them against your configuration.

**Your firewall: defense in depth.** The listener's own checks are what refuse other machines. The
installer never changes the host's firewall (R5). You can also drop other machines' connections
before they reach it. Docker forwards a published port before the host's `INPUT` rules see it, so a
rule for it must match the connection's original destination, after Docker's address translation.
With `PROXY_LISTEN=10.0.20.5:9443` and `PROXY_CLIENTS=10.0.20.21,10.0.20.22`:

- **iptables,** in Docker's `DOCKER-USER` chain, which Docker's own rules leave to you. A rule for each
  proxy, then one that drops every other new connection:

  ```sh
  sudo iptables -I DOCKER-USER 1 -p tcp -m conntrack --ctstate NEW --ctorigdst 10.0.20.5 \
    --ctorigdstport 9443 --ctorigsrc 10.0.20.21 -j RETURN
  sudo iptables -I DOCKER-USER 2 -p tcp -m conntrack --ctstate NEW --ctorigdst 10.0.20.5 \
    --ctorigdstport 9443 --ctorigsrc 10.0.20.22 -j RETURN
  sudo iptables -I DOCKER-USER 3 -p tcp -m conntrack --ctstate NEW --ctorigdst 10.0.20.5 \
    --ctorigdstport 9443 -j DROP
  ```

- **nftables,** in a table of your own, whose forward chain runs before Docker's. It does not depend
  on Docker's chains, so it suits Docker's nftables backend too, which has no `DOCKER-USER` chain:

  ```nft
  table ip ekklesia_remote_main {
  	chain forward {
  		type filter hook forward priority filter - 1; policy accept;
  		ct state new ct original ip daddr 10.0.20.5 ct original proto-dst 9443 meta l4proto tcp ip saddr != { 10.0.20.21, 10.0.20.22 } drop
  	}
  }
  ```

Both were checked on Docker 29, with its default iptables backend, against a published port and two
client addresses: the listed one was answered, the other dropped. Make them persistent the way your distribution keeps firewall rules. The listener
binds an IPv4 address alone, so Docker publishes nothing for it over IPv6, and IPv6 rules play no
part for it.

**Checking it from another machine.** From each proxy's machine,
`curl --cacert ca.crt --cert edge1.crt --key edge1.key --resolve ekklesia.example.org:9443:10.0.20.5
https://ekklesia.example.org:9443/` must reach the installation. From a machine not in
`PROXY_CLIENTS`, `openssl s_client -connect 10.0.20.5:9443 -servername ekklesia.example.org
</dev/null` must show no server certificate: an alert during the handshake or, with the firewall
rules above, no answer at all. This host is never in `PROXY_CLIENTS`, so from here it is always
refused at the handshake; every run checks that itself.

**Status and Doctor.** `status`, every install run and `proxy-client list` show whether the listener
is open, and the attended check's state: unverified, verified, needing revalidation, or invalidated.
The installer writes that to the installation report, so Doctor's `network.remote-proxy` reports it
too, with the last comparison's time: it passes only when the check is verified and the listener open,
and warns otherwise. Without the report, or without a listener, Doctor skips it.

**Its files,** in `<ETC_ROOT>/<instance>/routing/`:

| Path | What |
| --- | --- |
| `client-ca/` | The client CA, root-only. Its key is used only by `proxy-client`, on this host, and never mounted into a container |
| `clients/<proxy>/<serial>.crt` | Each issued certificate, and its key while one made here (`--generate-key`) has not been deleted |
| `clients.pins` | Every certificate ever issued: name, serial, fingerprint, dates, state |
| `gate/state` | The gate record: `closed`, `verify <digest>` or `open <digest>` |
| `remote/` | The listener's configuration and the pins it admits: never a key |
| `source-verified` | The attended check's record. It holds no secret |
| `source-assessment` | The last comparison with the current configuration |
| `remote-hold` | Present while something holds the listener closed, and what releases it |

**Discard** closes the listener first, then removes `routing-remote` and its network with the rest of
the instance.

### Behind an existing reverse proxy

**With the installer,** answer `PROXY=existing`
([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)). It keeps an internal ingress
network of the installation's own and writes your proxy's routes. You connect only your proxy to that
network.

**Never attach `api` or `object-storage` to a network your proxy shares with other containers** (#357).
Object storage's master, filer and admin endpoints answer any container on a network it is on, without
credentials. A shared proxy network, as Traefik, nginx-proxy or a shared Caddy often use, would let
every other container read and overwrite stored files.

**By hand,** do what the installer does. Make a network that only the deployment's `api` and
`object-storage` join, internal, with an explicit subnet whose dynamic range leaves room for one fixed
address. Then connect your proxy to it at that address. For example, as `compose.myproxy.yaml` on top
of the base:

```yaml
services:
  api:
    networks:
      ingress: {}
    environment:
      # Exactly one trusted peer: your proxy, at the fixed address below.
      EKKLESIA_CLIENT_ADDRESS_MODE: trusted-proxy
      EKKLESIA_CLIENT_ADDRESS_HEADER: x-forwarded-for
      EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES: 10.249.240.254/32
  object-storage:
    networks:
      ingress: {}

networks:
  ingress:
    internal: true
    ipam:
      config:
        - subnet: 10.249.240.0/24
          ip_range: 10.249.240.0/25
```

```sh
docker network connect --ip 10.249.240.254 <project>_ingress <your proxy's container>
```

**What every route must do.** The written routes do this; another proxy must do the same:

- forward `/`, `/api/*`, `/display/*`, and `/assets/*` on the Ekklesia hostname to the API (`api.ekklesia-<instance>:3000`; `api:3000` by hand),
  and every path whose first segment is shaped like a module id, `^/[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:/.*)?$` (ADR 0057): that is
  `/settings`, `/account`, and each installed module's page such as `/signage`, and the API answers
  anything that is not a real page with its sanitized `404`. Without it, refreshing any Dashboard page
  other than `/` is your proxy's `404`. Do not list module ids: they change as modules are installed;
- **overwrite** `X-Forwarded-For` with the one client address it resolved, and strip
  `CF-Connecting-IP`, `X-Real-IP`, `Forwarded`, and `True-Client-IP`;
- stream responses on `/api/v1/module-realtime/*` without buffering (Server-Sent Events);
- set no request-body limit below 32 MiB; the API enforces its own ceilings;
- forward the storage hostname to object storage (`https://object-storage.ekklesia-<instance>:8443`; `https://object-storage:8443` by hand), verifying it against
  `/etc/ekklesia/tls/ca.crt` with server name `object-storage`, and **pass the original `Host`
  through unchanged**, or every signed URL fails (ADR 0031).
- reach `object-storage` over **HTTP/1.1** only, and own the storage hostname's CORS as described in
  [Storage delivery](#storage-delivery-cors-is-the-deployments).

The proxy's address must be fixed and never handed to anything else, which the dynamic range above
ensures, as `compose.proxy.yaml` does for its own proxy.

### An existing Cloudflare Tunnel

`PROXY=tunnel` with `TUNNEL=existing` connects a tunnel you made in Cloudflare's dashboard, by its
connector token alone (ADR 0104 §7, §12; ADR 0109 §7–§8; ADR 0113). A new one needs a development build
for now ([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)). The installer never calls
Cloudflare and never needs an administrative credential: the tunnel, its public host names and their
origin settings are yours, in your dashboard. A tunnel is public, so it needs `PRIVATE=no` and
`PUBLIC_HOSTNAMES` naming exactly the installation's host names.

**Before the first install,** in Cloudflare Zero Trust, under **Networks → Tunnels**, create a
Cloudflared tunnel and copy its token into a file of root's, mode 600, such as `/root/tunnel-token`.
Give its path as `TUNNEL_TOKEN_FILE`. The installer opens that file once and checks it through the
opened file: a regular file, root's, mode 600 or stricter, one link, and the very file its path
names, not a link. Each failure says which. It copies the token to
`<ETC_ROOT>/<instance>/tunnel/connector/token` (root's, mode 400, in a directory only root can enter),
and never reads it into a variable, an argument, the environment, a log or the record. It never
deletes your file; once installed, you may delete it.

**Your routes' settings.** At the end of the `tunnel` step and of every run, the installer prints
the settings each public host name needs in the dashboard. It cannot read them back, so it never
claims that origin verification is on. For each of the installation's host names (two, or three with
`ORIGINS=split`):

| Setting | Value |
| --- | --- |
| Service | `https://tunnel-gate:8443` |
| Origin Server Name | the host name itself |
| CA Pool | `/etc/ekklesia/ca.crt` (the installation's CA, mounted read-only in the connector) |
| No TLS Verify | off |
| HTTP Host Header | left empty |

**How it is reached.** Nothing is published. The connector, the pinned `cloudflared` of
`compose.tunnel.yaml`, runs on two networks of its own: `ekklesia-<instance>_tunnel` (internal),
shared with the exposure gate alone, and `ekklesia-<instance>_tunnel-egress`, its way out. The gate
forwards each connection, unchanged, to the routing service's tunnel listener on
`ekklesia-<instance>_tunnel-origin` (internal, the gate and the routing service alone), port 8443:
the same routes and certificate as `PROXY=other`, over HTTP/1.1 and HTTP/2. TLS runs from the
connector to the routing service, verified against the installation's CA for the host name. The
routing service takes `CF-Connecting-IP` only from the gate's address.

**When it opens.** Only at `publish`, the last step, once Doctor's required checks have passed and
the initial owner exists (ADR 0113 §1). Until then, and whenever the tunnel is closed, the path is
closed:
- **The clearance and the fence.** `<ETC_ROOT>/<instance>/tunnel/state/` holds `clear`, which
  `publish` writes, and `fence`, which closing writes. The path is open only with a valid clearance
  for this installation and generation **and** a fence genuinely absent. A fence that cannot be
  looked up, or a directory that cannot be read, counts as closed.
- **The guard** (`tunnel-guard`, no network) copies the token into a memory-only volume the
  connector mounts, readable by the connector's user (uid 65532) alone, and renews a health lease,
  only while it has itself evaluated the path open and this host matches the installation's
  binding (its machine id, its hardware UUID where readable, and the instance's state directory).
  Otherwise it empties that volume and renews nothing. A delayed evaluation never renews.
- **The exposure gate** (`tunnel-gate`) admits a connection only while the path is open and the
  guard's lease is current, by its own clock. The moment either stops, it ends every connection it
  carries, WebSockets, event streams and downloads included: within 2 seconds of a close, and within
  12 seconds of the guard's last renewal if the guard hangs or dies, with no installer run. Its init
  process is a watchdog that kills it when its event loop stops for more than 2 seconds; its health
  check only reports.

Without a token the connector exits at once, and Docker starts it again, harmlessly, until `publish`.

**Readiness,** four lines, none inferred from another:
1. **Local readiness:** HTTPS through the gate, from where the connector stands, verified against
   the installation's CA for each host name: the Dashboard names the API's origin, and the API is
   ready.
2. **Connector:** the connector's own `/ready`: its ready connections to Cloudflare's edge and its
   connector id. Not checked at Cloudflare, which needs an administrative token.
3. **Public DNS and TLS:** each host name resolved through public resolvers (1.1.1.1 and 8.8.8.8,
   asked directly), then HTTPS to an address they returned, with public trust. A failure means *not
   verified*, never that the installation failed.
4. **Independent external accessibility:** always unverified. Check it from another network.

**Exit statuses.** As every install: 3 while the initial owner is pending, with the gate closed. A run
that finds the tunnel removed, or closed (its fence present, or a removal begun), completes the local
close, starts no connector, publishes nothing, names `tunnel-provision`, and exits 0. A run on a host
that does not match the installation's binding (a restore or a clone) starts nothing and exits 1.

**Removing it here: `tunnel-remove`.** Strictly local. After you type the instance's name
(`--confirm <name>` in a script), it writes the fence, removes the clearance, records the tunnel as
closing, empties the connector's token volume and stops the connector, then reads all of that back:
the gate ends every connection. It then deletes the stored token and records the tunnel removed. The
fence stays. Your tunnel and its routes remain in your Cloudflare account: delete the tunnel there, or
rotate its token, when it is no longer needed. Run again, it finishes an interrupted removal.

**A new token, or reopening: `tunnel-provision`.** The only way to replace the token, or to reopen a
removed or closed tunnel; a removed one only in a development build, for now. Its answers file holds `TUNNEL_TOKEN_FILE` and `PUBLIC_HOSTNAMES`, and it
asks you to type the instance's name. In order, it closes the path first, ending every connection;
starts a new generation; stores the new token; verifies the new configuration (the journal and the
gate agree, the stored token is the one given, the routing service's tunnel listener answers the
gate); requires Doctor's checks and the initial owner again; and only then writes the clearance and
removes the fence, last. Interrupted or failed, the path stays closed; running it again finishes it.
An ordinary install run given another token is refused, naming `tunnel-provision`.

**Restores and clones.** The connector's token is not backed up. A restored or cloned installation
does not match its host binding, so it stays closed until a later slice rebinds it (ADR 0102 S12), or
`tunnel-provision` connects a token you rotated in the dashboard.

### A tunnel the installer makes

`PROXY=tunnel` with `TUNNEL=managed` has the installer make a tunnel of the installation's own through
Cloudflare's API (ADR 0109). A new one needs a development build for now
([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)). It needs your Cloudflare account's and zone's ids and, for each run that
changes something at Cloudflare, an administrative token that Ekklesia never keeps. A tunnel is
public, so it needs `PRIVATE=no` and `PUBLIC_HOSTNAMES` naming exactly the installation's host names.
Everything of [An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel) about how it is reached,
the guard, the exposure gate, the clearance and the fence holds for it too.

**Not tried on a real Cloudflare account yet.** It has only been tested against a stand-in for
Cloudflare's API. Don't rely on it for an installation in real use until that has been done
(ADR 0123 §7).

**The installer provisions, publishes, removes and reprovisions it:** the tunnel, with its routes
closed, and its connector, at `tunnel`; its routes and DNS records at `publish`; everything it made at
Cloudflare taken down by `tunnel-remove`; a new tunnel by `tunnel-provision`. `discard` never changes
anything at Cloudflare. `discard` is refused when the tunnel's
journal is here but its ledger is missing: that is lost state, never taken to mean nothing was made.

**Before the first install:**
- `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_ZONE_ID`, from the zone's overview page in Cloudflare's
  dashboard. The zone must hold every host name of the installation.
- An API token (**My Profile → API Tokens → Create Token**, a custom token) with exactly: **Account,
  Cloudflare Tunnel, Edit** on that one account; **Zone, DNS, Edit** and **Zone, Zone, Read** on that
  one zone. Give it an expiry. Put it in a file of root's, mode 600, such as `/root/cloudflare-token`,
  and give its path as `CLOUDFLARE_API_TOKEN_FILE`. The installer checks that file as it checks
  `TUNNEL_TOKEN_FILE`, and that it holds one line of 20 to 256 letters, digits, hyphens and
  underscores. It never deletes your file. Once the runs that need the token are done, delete the file
  and revoke the token in the dashboard.

**What a run with the token does,** at the `tunnel` step:
1. It reads the zone: it must belong to the account, and every host name must be in it, judged label
   by label (`evilexample.org` is not in `example.org`). Nothing is changed before this check passes.
2. It makes one tunnel, named `ekklesia-<installation id>-<32 hexadecimal characters>`. Every attempt
   is recorded before it is sent. An attempt whose answer was lost is looked up by its exact name, and
   is never presumed absent: a later run looks it up again. A tunnel that appears late is kept as a
   spare, never used. At most three attempts are made in one run.
3. It writes the tunnel's routes closed, the catch-all rule `http_status:404` alone, and reads them
   back.
4. It fetches the connector's token and stores it as an existing tunnel's,
   `<ETC_ROOT>/<instance>/tunnel/connector/token` (root's, mode 400).
5. It writes the journal, the gate's configuration and the clearance, so that the connector connects.
   With the routes closed, nothing reaches the installation through it.

Every later run with the token does this again: what was made is read back, and what is already as it
should be is left alone. An attempt still unresolved is looked up again.

**At `publish`,** the last step, once Doctor's required checks have passed and the initial owner
exists, a run with the token:
1. Asks the connector which it is: its own `/ready` gives its connector id once it has a connection to
   Cloudflare's edge. Without one, nothing is published.
2. Reads the zone again, then the tunnel and its routes, which must still be as the installation made
   them.
3. Reads Cloudflare's list of the tunnel's connectors, which must hold exactly that one. Another
   connector there (a copy of the token run somewhere else) is an unexpected replica: nothing is
   published while it is connected, and it is never disconnected automatically. Find where it runs,
   or rotate the tunnel's token.
4. Checks each host name: a record of any type already at that exact name stops publication, and is
   never overwritten or adopted. A wildcard record that covers the name is reported, and never changed:
   the name resolves through it until the installation's own record exists, and again once that is
   removed.
5. Opens the routes: one rule per host name, to `https://tunnel-gate:8443` with the host name as the
   origin server name, verified against the installation's CA (No TLS Verify stays off), then the
   catch-all.
6. Makes one proxied CNAME per host name, to `<tunnel id>.cfargotunnel.com`, its comment naming the
   installation, one at a time. Each is recorded before it is sent and read back after. A run that stops
   part way has published some host names: it says "published: k of n host names", and the next run
   with the token resumes.

The connector is never restarted for this: the routes change at Cloudflare, not here. Other ways
Cloudflare can route a host name (Workers routes, Load Balancing, Spectrum) are not readable with this
token: check that none of them takes the installation's host names. Every later run with the token reads
the routes, the records and the list of connectors back, and stops on drift.

**The API client** runs, one phase at a time, in a short-lived container of the installation's own
image, as root with every capability dropped and a read-only root, on Docker's default bridge and on
no network of the installation's, with no Docker socket and nothing in its environment. It talks only
to `https://api.cloudflare.com`, verified against the image's public trust: no answer, variable or file
changes either, and it refuses to start if a variable that could (such as `NODE_EXTRA_CA_CERTS` or a
proxy variable) is set. It refuses redirects. The token reaches it on standard input alone: it is
never in an argument, the environment, a file the installer writes, the record or a log. Its errors
name the operation, the HTTP status and Cloudflare's error codes, never a response body.

**The ledger,** `<ETC_ROOT>/<instance>/tunnel/cloudflare/ledger` (root's, mode 600), records every
attempt and everything made at Cloudflare, with no token. Never edit or delete it: a ledger that is
damaged or not this installation's, or one missing once the tunnel was set up, stops every remote step
before it changes anything.

**Drift.** If the tunnel is deleted, renamed or switched to local configuration in the dashboard, its
routes are changed there, or one of its DNS records is changed or deleted, the next run with the token
stops and says so. It never repairs, overwrites or replaces anything, and never uses a spare instead.

**Readiness,** the four lines of an existing tunnel, with Cloudflare's view where a run has it: the
**Connector** line says that Cloudflare lists it as the tunnel's one connector when this run published
or read it back, and that Cloudflare was not re-read when the run had no token. **Public DNS and TLS**
is checked once the tunnel is published. Until then it says what the ledger records, never assumed from
the steps a run finished: nothing published yet, only partly published (the ledger's lines and the host
names still to publish, which a run with the token finishes), or unknown, when the ledger cannot be read.
Only the ledger's own record of the journal's generation says nothing is published: a missing ledger is
lost state, and a ledger whose latest generation is another records nothing of this one, so both are
unknown, like a damaged one. A published tunnel's run without the token ends by saying that the state at Cloudflare was not re-read.
`ekklesia-install status` reads the same ledger, with no token and no remote call: published, nothing
published, PARTLY published with the host names still to publish, or UNKNOWN. For a tunnel closed here
(its removal begun, or its fence present), status and the run's report say what the ledger records still
at Cloudflare, which `tunnel-remove` with the token takes down, or that it was removed there.

**Runs without the token** make no remote call:

| State | Exit status |
| --- | --- |
| Not provisioned yet, or its provisioning interrupted | 4: waiting for the administrative token |
| Provisioned, the initial owner pending | 3 |
| Provisioned, the initial owner in place, not published or only partly | 4 at `publish`, naming the host names that remain: waiting for the administrative token |
| Published | 0: the local parts checked, Cloudflare not re-read |
| Closed: its removal begun (`closing`), or its fence present | 4, naming `tunnel-remove` (and `tunnel-provision`): the local close completed, no connector started, nothing published |
| Taken over from a backup, still bound to the old host (below) | 4, naming `tunnel-provision`: every other step runs, and the takeover completes |
| On a host that does not match its binding otherwise (a clone) | 1 |

**Removing it: `tunnel-remove`.** It needs `CLOUDFLARE_API_TOKEN_FILE` in the answers, and the tunnel's
name typed (or `--confirm <name>`) once it has listed, from the ledger, everything it deletes: the
account and zone, the tunnel's name (`tunnel name`), then every tunnel (spares included) and DNS record,
each by id and name, and every attempt whose outcome is not known. Then, in order (ADR 0109 §8):
1. It closes the path here, as an existing tunnel's `tunnel-remove` does: the fence, the clearance
   removed, the connector stopped with no token, and the gate refusing.
2. It closes the tunnel's routes at Cloudflare to the catch-all rule alone, read back.
3. It deletes each DNS record the installation made, by id, after reading it back.
4. It removes the connector's container and deletes its stored token here.
5. It waits, for up to 30 seconds, until Cloudflare lists no connector for any tunnel it made. One
   still listed (a copy of the token running somewhere else included) stops removal before any tunnel is
   deleted: Ekklesia never disconnects a connector. Stop it where it runs, then run `tunnel-remove`
   again.
6. It deletes every tunnel it made, by id. The tunnel's own routes are read back first: one whose
   routes could not be closed, or changed since, is kept.
7. It looks up every attempt whose outcome is not known again; one found is deleted too.

A resource changed outside the installation (drift) is never deleted: every deletion, a retry after a
lost answer included, reads the resource back first, and removal goes on with the others and lists it. Routes changed outside the installation keep their tunnel too, since deleting the tunnel
would delete them. Removal is complete only when the ledger holds nothing that is not confirmed
removed, no unresolved attempt, and the run left nothing as it is: until then the tunnel stays closed
here (`closing`), the command exits 1 listing what is left, and running it again with the token
resumes. Every run goes through every generation again, the DNS records of a tunnel already deleted
included, so a record left by an earlier run, or one that appears late, is still deleted. A record put
back as the installation made it is deleted by the next run, and anything deleted at Cloudflare by
whoever looks after the account is found gone. Once complete, the journal records
it removed, and a later install run makes no remote call and starts no connector. Deleting a DNS record
does not prove traffic has stopped: resolvers may keep it for its time to live. `tunnel-remove` is
refused on a host the tunnel is not bound to (a restored or cloned installation): the installation it
came from may still be served by it.

**A new tunnel: `tunnel-provision`.** After `tunnel-remove`, only in a development build, for now. It needs `PUBLIC_HOSTNAMES`, `CLOUDFLARE_API_TOKEN_FILE` and the
tunnel's name typed, and never `TUNNEL_TOKEN_FILE`. It closes the path here, takes every earlier
generation down at Cloudflare in removal's order (steps 2 to 7 above), then makes a new generation: a
new tunnel, its routes closed, its connector's token stored, the gate's configuration verified, and,
once Doctor's required checks pass and the initial owner exists, the clearance, then the fence removed.
It stops, the path closed, while anything earlier is left at Cloudflare; attempts whose outcome is not
known stay in the ledger, and every `tunnel-remove` looks them up again. The routes at Cloudflare stay
closed until the next install run with the token publishes them. On a restored or cloned host,
`tunnel-provision` binds the tunnel here: stop the installation it came from first, since its tunnel is
deleted only once Cloudflare lists no connector of it.

**After a takeover.** A backup holds the journal and the ledger, never the connector's token, the
clearance or the fence, and a takeover puts them back closed and still bound to the old host
([Taking over](#taking-over), ADR 0123). Its install runs exit 4 until `tunnel-provision` binds the
tunnel here, as above: the old generation is taken down at Cloudflare, so its DNS records no longer
stand in the way of the new one's. Nothing needs deleting in the dashboard.

**Discard** never changes anything at Cloudflare, and never forgets what is there. While the ledger
records anything there not confirmed removed, or an attempt whose outcome is not known, discard is
refused, listing it and naming `tunnel-remove`. To leave it there instead, give
`LEAVE_CLOUDFLARE_RESOURCES=<the tunnel's name>` in the answers: discard then writes, before it removes
anything, a cleanup record, `<ETC_ROOT>/.cloudflare-cleanup/<instance>-<installation id>` (root's, mode
600), holding the account and zone, every tunnel and record by id and name with its last known state,
and the attempts to search for (by name, or by the record's comment). It holds no credential, survives
the discard, and its path is printed. Delete what it lists in the dashboard when it is no longer needed.
A copy restored or cloned onto this host, whose tunnel is still bound to the host it came from, is
discarded without either: what its ledger lists is that installation's, which may still use it.

### Fixed addresses on `edge`

`compose.proxy.yaml` gives `edge` the subnet `10.249.250.0/24` and lets Docker assign dynamic
addresses only from its lower half (`10.249.250.0/25`). The proxy (`.254`) and the tunnel connector
(`.253`) take fixed addresses from the top of the upper half, which Docker never assigns to anything
else. That is what makes "only the proxy" and "only the connector" expressible as `/32` trust
entries. If the subnet collides with one on your host, change `EKKLESIA_EDGE_SUBNET`,
`EKKLESIA_EDGE_DYNAMIC_RANGE`, `EKKLESIA_PROXY_ADDRESS`, and `EKKLESIA_TUNNEL_ADDRESS` together,
keeping the fixed addresses at the top and outside the dynamic range.

### Cloudflare Tunnel

`compose.tunnel.yaml` runs `cloudflared` with a token, so the tunnel is managed in the Cloudflare
dashboard. No Cloudflare API is called from here. The installer has its own tunnel path, with an
exposure gate in front of the routing it adds:
[An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel).

1. In Cloudflare Zero Trust, under **Networks → Tunnels**, create a Cloudflared tunnel. Put its
   token in a file of its own, `/etc/ekklesia/tunnel/token`, which only root and the connector's
   user (uid and gid 65532) can read. The connector reads it with `--token-file`, through its
   directory, never from the environment (`TUNNEL_TOKEN` would take precedence over the file):

   ```sh
   sudo install -d -m 0750 -o root -g 65532 /etc/ekklesia/tunnel
   sudo install -m 0440 -o root -g 65532 /dev/null /etc/ekklesia/tunnel/token.new
   sudo sh -c 'cat > /etc/ekklesia/tunnel/token.new'   # paste the token, then Ctrl-D
   sudo mv /etc/ekklesia/tunnel/token.new /etc/ekklesia/tunnel/token
   ```

   Keep group 65532 free of any other user on the host. Set `EKKLESIA_TUNNEL_TOKEN_DIR` to use
   another directory.

   **Coming from `tunnel.env`** (before ADR 0113): move the value of `TUNNEL_TOKEN` into the token
   file as above, without the `TUNNEL_TOKEN=` prefix, recreate the connector with the new overlay
   (`docker compose … up -d tunnel`), check that it connects, then delete `/etc/ekklesia/tunnel.env`.
2. Add a **public hostname** (shown as a *published application route* in newer dashboards) for
   the Ekklesia hostname. Service type **HTTPS**, URL `proxy:443`.
3. Under that hostname's **TLS** settings, set **Origin Server Name** to the same Ekklesia hostname,
   and leave **No TLS Verify** off. The connector then verifies the proxy's certificate for that name.
4. Add a public hostname for the storage hostname, the same way, with its own origin server name.
   In the [split topology](#split-dashboard-and-api-origins), add one for the Dashboard's hostname
   too: three in all, each with its own origin server name.
5. Start with all three files. The proxy honors `CF-Connecting-IP` only from the connector's fixed
   address. From any other peer it is stripped.

With this reference overlay, the proxy's certificate must still be publicly trusted, and an HTTP-01
challenge cannot reach the proxy through a tunnel, because Cloudflare terminates TLS at its edge. A
tunnel-only installation made this way therefore uses [DNS-01](#dns-01). A tunnel in itself does not
need DNS-01 (ADR 0104 §7). Its origin may be an isolated internal HTTP origin, or an HTTPS origin the
connector verifies against the installation's own CA (a route's *CA Pool*). The installer's tunnel
path uses the second ([An existing Cloudflare Tunnel](#an-existing-cloudflare-tunnel)). Origin TLS
verification is never turned off. An installation that also serves local displays should give the
same hostnames a LAN path to the proxy (split-horizon DNS), so displays do not depend on the
Internet link.

### The managed proxy

`PROXY=caddy` makes the installation its own reverse proxy (ADR 0112): its routing service, the one
every other path uses (ADR 0104 §12), serves the installation's host names on one address of this
host, `LISTEN_ADDRESS`, TCP ports 80 and 443 alone, with certificates it obtains and renews itself.
Nothing else of the installation is published. With `CERTIFICATES=http-01` the certificates come from
Let's Encrypt, which must reach this host on port 80, so the installation is public: `PRIVATE=no`,
and `PUBLIC_HOSTNAMES` naming exactly its host names. With `CERTIFICATES=dns-01` they come from Let's
Encrypt too, through the DNS provider's API, so the installation may be private
([Certificates through DNS-01](#certificates-through-dns-01)). With `CERTIFICATES=private-ca` they come
from the installation's own site CA, with no public DNS and no outside CA, for a private installation
alone ([Certificates from the installation's own site CA](#certificates-from-the-installations-own-site-ca)).

```text
INSTANCE=main
HOSTNAME=ekklesia.example.org
STORAGE_HOSTNAME=storage.example.org
PROXY=caddy
CERTIFICATES=http-01
LISTEN_ADDRESS=192.168.1.10
PRIVATE=no
PUBLIC_HOSTNAMES=ekklesia.example.org storage.example.org
```

**Before the first install:** both host names (three with split origins) resolve, in public DNS, to
the address that reaches this host, and TCP ports 80 and 443 there reach `LISTEN_ADDRESS`, directly
or through your router's port forwarding. Nothing else on this host may listen on `LISTEN_ADDRESS`
port 80 or 443, nor on every address: the first install refuses, and says what it found. Two
installations under one root cannot share the address: it is claimed under the root's lock, like
the host names. A rootless Docker daemon is refused: it relays every published connection, so every
visitor would seem to come from one address.

**Before `publish`, only certificate challenges.** The routing service starts with the other
services and begins obtaining the certificates at once. Port 80 answers only Let's Encrypt's
challenges and drops every other request; nothing answers on 443, and no page of the installation is
reachable. Doctor's required checks and the initial owner come first, as on every path. The `publish`
step then waits, up to three minutes, for every certificate, and checks each as the routing service
stored it: exactly its host name, a chain to the public roots, Let's Encrypt as its issuer, and its
dates. Only then does it write `<ETC_ROOT>/<instance>/managed-proxy/published`, restart the routing
service with the sites, and check each certificate again through the listener, with the
installation's own answers. Port 80 then redirects to HTTPS. When a certificate is missing, the run
says why, in plain words, from the routing service's own record of its attempts (DNS not pointing
here, port 80 not reaching it, a rate limit), and stops with nothing opened. The routing service keeps
trying on its own schedule, and is never restarted to hurry it, which would only spend attempts; run
the installer again once DNS and the ports are right.

**Renewal** is the routing service's own, with no restart: Caddy renews each certificate when Let's
Encrypt's renewal information says to, or when a third of its lifetime remains, and puts it in service
as it is. Every install run and `status` list each certificate's state:
- **valid**, with its end date;
- **warning** once less than a third of its lifetime remains;
- **error** under 7 days, or once expired. A certificate whose whole lifetime is under 45 days (a
  six-day profile, say) is an error in the same share of it instead, its last 7/45, not from the
  moment it is issued.

An expired certificate stays in service as it is until a renewal succeeds: the installation is never
served over plain HTTP, or with an unverified certificate, instead. Each host name whose last attempt
failed is named, with why.

**Reports.** Every install run (before Doctor, and at its end), `status`, and the hourly task write what
they read into the installation report, and Doctor reads it there:
- `certificates.public`: each site's certificate, by its place in `PUBLIC_HOSTNAMES` (the report names
  no host). A warning with a third of its lifetime left, or when an attempt to obtain or renew it
  failed, at once, until one succeeds. Once published, a **failure** (`NOT READY`) under 7 days, once
  expired, or when the listener does not serve it as it must. Before `publish` nothing is served, so
  what would fail is a warning, and `publish` is the gate.
- `network.managed-proxy`: before `publish` or published, and what the client addresses are (below).
  It passes once published with client addresses *verified*; *to check again* and *unverified* are
  warnings, and so is a trial whatever its check says.

**The hourly task** reads the routing service's certificate events (its own log, in its ACME volume,
from where it last read) and reports each failed attempt **once, as it occurs**, not when a threshold is
reached: its run fails, so its systemd unit shows the failure, and `status` keeps the outcome. Every
failed attempt is kept until the hourly task has reported it, so one that a success followed within the
hour is still reported, and two attempts for one host name are two reports, whatever an install run or
`status` read in between. At most the newest 1,000 wait; the report says how many earlier ones it let go. It also
fails while a certificate is under 7 days from its end, expired, or not served as it must be. With
backups, `maintenance due` runs it once an hour. Without backups, run
`sudo deploy/ekklesia-install maintenance certificates --instance NAME` hourly from a timer of your own:
it also does the installation's own certificates' daily work, and exits 1 when someone is needed.

**What the routing service runs with:**
- One CA, explicitly: Let's Encrypt's production directory, from `deploy/acme-endpoint.conf` in the
  checkout. There is no fallback to another CA, and no contact address is sent. The challenge chosen
  is the one challenge: HTTP-01, or DNS-01 (TLS-ALPN is always off). With `private-ca`, no ACME issuer
  at all: the site CA's certificate is the one it serves, and it obtains nothing.
- No administration endpoint, and its configuration is its two files alone, in
  `<ETC_ROOT>/<instance>/managed-proxy/`: `challenge.json` before publish, and `Caddyfile`, the routes
  of `Caddyfile.example` (or `Caddyfile.split.example`), once published. HTTP/1.1 and HTTP/2 only: no
  HTTP/3, so nothing on UDP.
- A read-only container with no capability beyond the one its binary carries. Its one writable place
  is the volume `ekklesia-<instance>_acme-data`, which holds Let's Encrypt's account key, the
  certificates and their keys, and its record of each attempt. It is replaceable, and never backed up
  (ADR 0112 §7): a restored installation obtains new certificates, and its published marker is not
  restored either, so it stays closed until its own `publish`.
- A network of its own, `ekklesia-<instance>_public`, through which its ports are published and it
  reaches Let's Encrypt. Nothing else of the installation is on it.

**Client addresses.** Every visitor reaches the routing service through Docker's publication, and it
trusts no forwarding header from anyone: the client address is the connection's own. Docker may
replace that with a gateway's address for some paths (ADR 0114 found local connections arrive that
way). Until the attended check from another machine has passed for this listener
([Checking client addresses](#checking-client-addresses)), every run and `status` say *client
addresses unverified: audit attribution reduced*. Rate limiting stays on all the while, never loosened
because addresses may be shared, and nothing about the listener changes with the check's result.

#### Checking client addresses

Only a request from another machine can show that the listener sees each visitor's own address (ADR
0112 §2, ADR 0126). Run the check once the sites are published, on this host, at a terminal, with a
second machine on the server's network at hand (a laptop is enough):

```sh
sudo deploy/ekklesia-install verify-client-addresses --instance main
```

The sites keep serving throughout; the routing service restarts twice, for a moment each time.

1. It adds a **one-time check address** to the main site, `https://<HOSTNAME>/.well-known/ekklesia-client-address/<token>`,
   with a token made for this run alone. It answers `peer <the address the listener saw>`, and it is
   the one address whose requests the routing service writes in its output, without their headers.
   Port 80 keeps redirecting to HTTPS meanwhile, exactly as always, but the check's configuration
   writes that redirect out for the main site so that it logs nothing: Caddy's own port-80 redirect
   would log every plain-HTTP request and every certificate challenge there under the check (#319).
   The check address answers for an hour at most: the routing service itself stops answering it then, whatever
   becomes of the command, and the command waits no longer for you.
2. It asks for it itself, from this host, which must be seen as this host's own address or Docker's.
3. It prints the request to make **from the second machine**, for example:

   ```sh
   curl --resolve ekklesia.example.org:443:192.168.1.10 \
     https://ekklesia.example.org/.well-known/ekklesia-client-address/<token>
   ```

   `--resolve` sends it to `LISTEN_ADDRESS` directly, so a router that cannot loop a request back to
   its own public address does not get in the way. With `CERTIFICATES=private-ca`, add
   `--cacert <file>` with the site CA from `site-ca export`. It must answer `peer <that machine's own
   address>`; read that machine's address on it (`ip -4 addr`, or `ipconfig` on Windows).
4. When you press Enter, it shows every address that asked for the check address since its own
   request. It fails, recording nothing, when none did, and also when one is this host's or Docker's:
   then the request was made on this server, or Docker's publication replaces visitors' addresses on
   this host, and any earlier result is removed too.
5. You confirm by **typing the second machine's own address**, which must be one of those shown.
6. It reads the configuration the result depends on before and after, and records nothing if they
   differ. Otherwise it records, in `<ETC_ROOT>/<instance>/managed-proxy/client-addresses` (root's,
   mode 600): the date, the addresses seen and the one you typed, the Docker engine's version, the
   daemon's rootless and user-namespace state, `LISTEN_ADDRESS` and the interface holding it, this
   host's addresses, every Docker network's subnet and gateway, and the routing service's published
   ports.
7. It removes the check address, restarts the routing service without it, and says the result.

A failed check removes the check address and records nothing, and an earlier result stands (except
as step 4 says). An interrupted one leaves its check address, which still answers nothing past its
hour, for the next `verify-client-addresses`, install run or hourly task to remove. Each says so if
it cannot confirm the routing service is running without it, or stopped, and the next one tries
again.

**What the result says afterwards.** Every install run, `status`, the hourly task and Doctor compare
the record with the configuration now:
- **verified**: nothing it depends on changed. Doctor's `network.managed-proxy` passes.
- **to check again**: only Docker's version changed. The result is not counted under the new version;
  run the check again.
- **unverified**, saying what changed: `LISTEN_ADDRESS`, the interface holding it, the published
  ports, or the daemon becoming rootless or remapping user ids. Run the check again.

The record is in a directory no backup holds, so a restored installation, or a takeover, starts
unverified: run the check again once it is published. Removing the record by hand makes the
installation unverified, never the other way round.

#### Certificates through DNS-01

`CERTIFICATES=dns-01` proves each host name to Let's Encrypt with a TXT record that the routing service
writes through the DNS provider's API, so nothing needs to reach this host for it. It serves a private
installation (`PRIVATE=yes`, on a private `LISTEN_ADDRESS`) as well as a public one. Cloudflare is the
one provider (`DNS_PROVIDER=cloudflare`).

```text
INSTANCE=main
HOSTNAME=ekklesia.example.org
STORAGE_HOSTNAME=storage.example.org
PROXY=caddy
CERTIFICATES=dns-01
LISTEN_ADDRESS=192.168.1.10
PRIVATE=yes
DNS_PROVIDER=cloudflare
DNS_TOKEN_FILE=/root/cloudflare-dns-token
```

**The token.** In Cloudflare's dashboard, create a custom API token with exactly two permissions,
*Zone · Zone · Read* and *Zone · DNS · Edit*, for one zone: the zone that answers the challenges (with
delegation, below, the challenge zone alone). Put it alone on one line of a file, root's and mode 600
(`sudo install -m 600 /dev/null /root/cloudflare-dns-token`, then paste it in), and give the file's path
as `DNS_TOKEN_FILE`. The installer checks the file as it checks a tunnel's token (a regular file,
root's, mode 600 or stricter, one link, no symbolic link) and that it holds one line of a token's
characters, then stores a copy, root's and mode 400, in `<ETC_ROOT>/<instance>/routing/dns/token`. Your
own file is never deleted: delete it once the run says the token is stored. The token is never in the
environment, a command's arguments, a log, the installation record or report, or a backup: Caddy reads
it, through its `{file.*}` placeholder, from that directory, mounted read-only into the routing service
alone. What the token may change is not checked, which only Cloudflare's API could tell, so keep it to
those two permissions on that one zone.

**Replacing it.** Give `DNS_TOKEN_FILE` again, naming a file with the new token, on any install run.
It is checked before anything changes: a file that fails a check is refused, and the stored token, the
certificates and the routing service stay exactly as they were. A new token is written atomically
(a temporary name, synced, renamed) and the routing service started again with it. If Cloudflare
refuses it, the certificates already obtained keep serving, and the failed attempt is named at once by
every run, `status` and the hourly task: give a corrected token. Nothing returns to an older token by
itself. A run without `DNS_TOKEN_FILE` keeps the stored one; while none is stored, it is required.

**Delegation (optional).** So that the token never needs your main zone, the challenges can be answered
in a zone of their own, `DNS_CHALLENGE_DOMAIN` (for example `challenges.example.net`, a zone of its own
on Cloudflare). Once, for each host name, add a CNAME in the host name's own zone:
`_acme-challenge.<host name>` → `_acme-challenge.<host name>.<DNS_CHALLENGE_DOMAIN>`, and scope the token
to the challenge zone alone. Let's Encrypt follows the CNAME, and the routing service writes the TXT
record in the challenge zone itself, so a stolen token can change only challenge records.
`DNS_CHALLENGE_DOMAIN` is recorded with the first install; an install run never moves it.

**The build.** The stock Caddy image has no DNS provider. The installer builds the routing service's
own Caddy from `deploy/caddy-dns/`: the Caddy version and image `compose.proxy.yaml` pins, with
Cloudflare's module (`github.com/caddy-dns/cloudflare`, pinned with every other Go module in `go.mod`
and `go.sum`), compiled with a Go toolchain image pinned by digest, in the installation's limited
builder (`BUILD_CPUS`, `BUILD_MEMORY`). The build needs Docker Hub and the Go module proxy
(`proxy.golang.org`, checked against `sum.golang.org`) reachable from this host. Its image,
`ekklesia-<instance>-routing-dns:<tree>`, is made once for each version of that directory, checked to
list exactly the modules `deploy/caddy-dns/modules` names, and recorded: in
`<ETC_ROOT>/<instance>/managed-proxy/dns-image`, and in the installation record's composition
(`routingBuild`, with the Go toolchain among its dependency images). `discard` keeps it, and says how
to remove it.

**Before `publish`, nothing at all.** The challenges never come to this host, so nothing answers on
port 80 or 443 until `publish`. Once published, port 80 only redirects to HTTPS.

**Failures**, named in plain words by every run, `status` and the hourly task: the provider refused the
record or could not be reached (the token, its permissions, or Cloudflare's API from this host); the
zone of the record was not found in DNS; the record did not appear at the zone's DNS servers in time;
or Let's Encrypt did not find the record (with delegation, check the CNAME).

**Private mode's host names become public.** Let's Encrypt's certificates are logged in Certificate
Transparency, so a private installation's host names are visible there, though nothing on them can be
reached from outside.

#### Certificates from the installation's own site CA

`CERTIFICATES=private-ca` serves a private installation over HTTPS with no public DNS and no outside
CA (ADR 0112 §3a). The installation makes a CA of its own for browsers, the **site CA**, and each
device that uses the installation trusts it once. It is only for `PRIVATE=yes`, on a private
`LISTEN_ADDRESS`; a public installation keeps publicly trusted certificates, and the installer refuses
`private-ca` without `PRIVATE=yes`. There is no fallback between modes, in either direction.

```text
PROXY=caddy
CERTIFICATES=private-ca
LISTEN_ADDRESS=192.168.1.10
PRIVATE=yes
```

**The site CA** is made by the first install, in `<ETC_ROOT>/<instance>/routing/site-ca/`:
- It is a CA of its own, never the installation CA that the database, object storage and the routing
  hops verify each other with.
- Its certificate is named *Site CA for* the installation's host name (`HOSTNAME`), and lasts 10 years. A
  certificate's name holds at most 64 characters, so a longer one is cut at its end behind `...`; its
  Name Constraints, below, always name every host name in full.
- It carries a critical **Name Constraints** extension permitting exactly the installation's host
  names and excluding every IP address, IPv4 and IPv6. A device that trusts it trusts it for those
  names alone, so its key, if it were ever stolen, could not impersonate any other site to the church's
  devices, nor anything reached by its address, such as a router's or a NAS's admin page. By the X.509
  rules a name constraint also covers names *under* each host name (`x.ekklesia.example.org`), which
  are the installation's own names anyway. A site CA made by an installer from before this exclusion
  carries none: `ekklesia-install ca-rotate --site` replaces it with one that does.
- Its key is root's, mode 600, in a 700 directory. The installer alone uses it, to issue the site
  certificate. It is never mounted into a container, never exported, and never printed.
- It is made once. If it is ever missing or damaged, the installer stops and says to restore it from a
  backup: a new one would have to be trusted again by every device. Backups keep it, as trust state,
  with the site certificate (`routing/` is backed up; only `routing/dns/` never is), and a takeover
  restore puts it back as it was. Only a rotation replaces it (below), and, after a compromise,
  `rotate` or a compromise recovery.

**The site certificate** (`routing/site/`) is for exactly the installation's host names, for 397 days,
never past the site CA's end. The installer renews it, as it renews the installation's own
certificates: in the last third of its life, by every install run and by
`maintenance certificates` (the daily task), restarting the routing service and checking the new
certificate through the listener by name and against the site CA alone. A renewal that fails keeps the
certificate in use, and is reported at once. The routing service reads `routing/site/` alone,
read-only, and never sees `routing/site-ca/`.

**Before `publish`, nothing at all:** nothing answers on port 80 or 443. At `publish` the sites open
with the site certificate, checked first from its file and then through the listener, and port 80
redirects to HTTPS.

**Reports.** Every install run, `status` and Doctor show the site CA's end date and its fingerprint:
a warning from 12 months before its end, an error from 3 months before it: rotate it before then
(below, "Rotating the site CA"). `certificates.public` and `certificates.internal` in Doctor show the
site certificate, and `certificates.internal` the site CA.

##### Getting the site CA onto devices, securely

Export its **public certificate**, on the server:

```sh
sudo deploy/ekklesia-install site-ca export --instance main --out /root/site-ca.crt
```

It writes the certificate alone, never the key, and prints its **SHA-256 fingerprint** on the server's
terminal. Copy the file to each device by any means (a USB drive, email, a file share): the file is
public. **Before trusting it on a device, check that the fingerprint the device shows is the one the
server printed**, ignoring spaces, colons and letter case. Never trust a certificate whose fingerprint
you have not checked against the server's: anyone could hand a device a certificate with the same
name. Never copy the site CA's key anywhere.

Trust it **for websites only**. Each platform, roughly (menu names change between versions):

- **Windows:** check the fingerprint with `certutil -dump site-ca.crt` (its `Cert Hash(sha256)` line).
  Then, as an administrator, `certutil -addstore -f Root site-ca.crt`, or open the file, choose
  *Install Certificate*, *Local Machine*, and place it in *Trusted Root Certification Authorities*.
  Remove it from `certlm.msc`, under *Trusted Root Certification Authorities*.
- **macOS:** open the file in Keychain Access, add it to the *System* keychain, check its SHA-256
  fingerprint in its details, then under *Trust* set *Secure Sockets Layer (SSL)* to *Always Trust*.
  Or: `sudo security add-trusted-cert -d -r trustRoot -p ssl -k /Library/Keychains/System.keychain site-ca.crt`
  after checking `openssl x509 -noout -fingerprint -sha256 -in site-ca.crt`. Remove it from Keychain
  Access.
- **iPhone and iPad:** open the file (AirDrop or Mail), then *Settings*, *Profile Downloaded*,
  *Install*; its details show the SHA-256 fingerprint before you install it. Then turn on full trust
  for it in *Settings*, *General*, *About*, *Certificate Trust Settings*. Remove it in *Settings*,
  *General*, *VPN & Device Management*.
- **Android:** *Settings*, *Security* (or *Security & privacy*), *Encryption & credentials*, *Install a
  certificate*, *CA certificate*. Check its fingerprint afterwards under *Trusted credentials*, *User*,
  and remove it there. Browsers trust it; many apps on Android 7 and later trust only the system's own
  CAs, so an app may still refuse the installation.
- **ChromeOS:** *Settings*, *Privacy and security*, *Security*, *Manage certificates*, *Authorities*
  (or *Local certificates*), *Import*, and tick *Trust this certificate for identifying websites*
  alone. Remove it there.
- **Linux:** Debian and Ubuntu: copy it to `/usr/local/share/ca-certificates/site-ca.crt` and run
  `sudo update-ca-certificates`; Fedora: copy it to `/etc/pki/ca-trust/source/anchors/` and run
  `sudo update-ca-trust`. Chrome and Chromium read their own store:
  `certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n "Site CA" -i site-ca.crt` (from `libnss3-tools`).
  Remove it the same ways (`--fresh`, `-D -n "Site CA"`).
- **Firefox**, which may keep a store of its own: *Settings*, *Privacy & Security*, *Certificates*,
  *View Certificates*, *Authorities*, *Import*, and tick *Trust this CA to identify websites* alone.
  Remove it there.
- **Many devices at once:** a device-management service can install it as a trusted root on the
  devices it manages; give it the exported file, and check the fingerprint the service shows.
- **Displays:** a screen that shows Signage must trust the site CA the same way, by its own platform,
  before it can reach the installation.

##### Rotating the site CA

The site CA lasts 10 years. Rotate it before then, when `status` or Doctor warns that its end is near,
or whenever you want a new one. Its devices are the ones that must take part, so the rotation waits
for you between its steps, and every device keeps working throughout: each trusts the old CA and the
new side by side until the site certificate comes from the new one.

1. **Begin**, on the server:

   ```bash
   sudo deploy/ekklesia-install ca-rotate --site --instance <instance>
   ```

   This makes the new site CA, constrained to the same host names. The site certificate still comes
   from the old one, so nothing changes for any device yet.
2. **Give every device the new CA.** `site-ca export` now writes the **new** CA, and says its
   fingerprint:

   ```bash
   sudo deploy/ekklesia-install site-ca export --instance <instance> --out site-ca-new.crt
   ```

   Install it on each device exactly as above, checking its fingerprint first, and **keep the old one**
   for now. `status` shows both fingerprints while the rotation is under way.
3. **Confirm**, once every device trusts the new CA, by typing the instance's name:

   ```bash
   sudo deploy/ekklesia-install ca-rotate --site --instance <instance> --confirm <instance>
   ```

   The site certificate is reissued from the new CA, served by the routing service, and checked
   through the listener against the new CA alone. A device that does not trust the new CA stops
   trusting the sites from here, so confirm only once every device does.
4. **Finish**, right after:

   ```bash
   sudo deploy/ekklesia-install ca-rotate --site --instance <instance> --finish --confirm <instance>
   ```

   The old CA leaves the installation's trust, and is archived, root-only, in
   `routing/site-ca/archive/`. Then remove the old site CA from every device, as above.

Each step can be interrupted and run again. A step run out of order is refused and changes nothing.

**After a compromise of the server,** the site CA is replaced at once, without this overlap: by
`rotate` on the same host ([Replacing credentials](#replacing-credentials)), or by a compromise
recovery's restore on a clean one ([Recovering from a compromise](#recovering-from-a-compromise)). Its
key was on the compromised host, so no device may keep trusting the old one. Until a device trusts the
new one, it refuses the sites' certificate: on every device, remove the old site CA and trust the new
one, after checking the fingerprint the run printed, as above.

**Which clients enforce the Name Constraints** on a CA you installed yourself is not yet confirmed for
every platform. The installer suite confirms that OpenSSL 3 and Node refuse a certificate from the site
CA for any other name or for an IP address; each platform above is confirmed in the attended
acceptance (S11). Until a platform is confirmed, treat the constraint as defence in depth: install the
site CA only on devices the church manages, and keep its key where the installer keeps it.

#### Names on your own network

Phones and computers look for a name ending in `.local` by asking the network they are on (multicast
DNS). With `ANNOUNCE=yes` this server answers them itself (ADR 0135 §6), so an installation can have
names with no domain, no DNS server and nothing typed into a router:

```text
HOSTNAME=church.local
STORAGE_HOSTNAME=church-files.local
PROXY=caddy
CERTIFICATES=private-ca
PRIVATE=yes
LISTEN_ADDRESS=192.168.1.10
ANNOUNCE=yes
```

- **Every host name is one word and `.local`.** Many Linux computers do not ask the network for a name
  with more, such as `storage.church.local`.
- **The names must be free.** At the first install the network is asked whether another device already
  answers for one of them, with an IPv4 or an IPv6 address. If one does, the installer names it and
  stops before anything is made.
- **Only on the network of `LISTEN_ADDRESS`,** and only once the installation is published. A device on
  another network, such as a guest Wi-Fi or a VPN, does not find the names.
- **The `announce` container answers.** It is the installation's one container on the host's own
  network, because these questions reach nothing else. It has no root, no capability, nothing it can
  write and no secret: it reads its own program and whether the installation is published, and it talks
  on UDP port 5353 alone. It runs beside Avahi, if the server has it. The checks that no container uses
  the host's network allow this one alone, made exactly so.
- **It gives way.** If another device answers for a name later, it stops answering for that name, tries
  again every minute, and every install run and `status` say which device it is. A browser led to that
  device shows a certificate warning: only this server has a certificate from the site CA.
- **A firewall on this server** has to let UDP port 5353 in. Ubuntu's own (`ufw`) does as it comes.

`status` says whether the names are found, and lead here:

```text
Names on your network: church-files.local, church.local, found, and leading here.
```

The server itself may not find them, so the last check is a phone or another computer on that network.

#### Trying it on your own network: reached by its address alone

To look at Ekklesia on a spare machine at home or at church, you need no domain name, no DNS and no
outside service: the installation can be reached by the server's own address on your network, such as
`https://192.168.1.10` (ADR 0125). **Such an installation is a trial:** every install run, `status`
and Doctor say so. It is for trying Ekklesia, never for a church's real data:
- passkeys and security keys, which a church's governance keyholders will use, need a host name;
- the address is its name for good, and an installation is never moved to another, so it cannot grow
  into a church's real one. A church installs again, with host names;
- its backups are never restored onto another installation: a proof restore or a takeover of one is
  refused. An upgrade's own roll back works, as for any installation.

Nothing else is relaxed: it has HTTPS, an initial owner, the password policy, Doctor's checks, the
`publish` step and backups like any installation.

**1. Reserve the server's address.** In your router's settings, give the server a fixed address (often
called a *DHCP reservation* or *static lease*). If the router later gave it another address, the trial
could no longer be reached.

**2. Write the answers file,** outside the checkout:

```text
INSTANCE=trial
COMPOSITION=release
RELEASE=0.2.12
PRERELEASE=yes
ADDRESS_ONLY=yes
LISTEN_ADDRESS=192.168.1.10
OWNER_EMAIL=you@example.org
```

`ADDRESS_ONLY=yes` chooses everything else: `PROXY=caddy`, `CERTIFICATES=private-ca`, `PRIVATE=yes`
and one origin. It refuses a host name answer, a tunnel's, a proxy's and DNS-01's. `LISTEN_ADDRESS` is
the reserved address: one private IPv4 address of this server. Run at a terminal with no answers file
and no host name, the installer offers this choice itself.

**3. Install, then publish,** as [The installer](#the-installer) says. The installation answers on:
- `https://<address>/`: the Dashboard and the API, on port 443 (port 80 redirects there);
- `https://<address>:8443/`: object storage, where browsers fetch pictures and files with signed links.
  `STORAGE_PORT` chooses another port, from 1024 to 65535 (not 2020), and is kept for good.

Nothing else on the server may listen on that address, or on every address, on any of the three
ports: the first install refuses, and says what it found.

**4. Trust the site CA on each device you use,** after checking its fingerprint, as
[Getting the site CA onto devices, securely](#getting-the-site-ca-onto-devices-securely) says. This
site CA is locked to the one address: it permits that address alone, as an IP address, and the host
name `invalid` alone, which can never exist (RFC 6761), so it can vouch for no other device on your
network and for no website. Its site certificate names the address and lasts 397 days, renewed as
every site certificate is. Then open `https://<address>/` and sign in as the initial owner.

**Object storage on its own port.** To a browser a different port is a different origin, so a page on
one cannot read the other. Cookies ignore ports, though, so the storage port's site removes the
`Cookie` header before a request reaches object storage and any `Set-Cookie` from its answers, and
sends every answer with `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`, so
nothing there runs as a page.

**Removing a trial.** [`discard`](#discard) removes one only until it has an initial owner, as for any
installation (ADR 0102 §5). How to remove one after that is open in #289.

### DNS-01

With the installer, choose `PROXY=caddy` and `CERTIFICATES=dns-01`
([Certificates through DNS-01](#certificates-through-dns-01)). By hand, for the reference deployment:
for an installation off the public Internet, LAN-only, or tunnel-only. DNS-01 needs a DNS provider
module, which the stock Caddy image does not contain:

1. Build a Caddy image with the module (for example
   `xcaddy build --with github.com/caddy-dns/cloudflare`) and pin it by digest.
2. Override the proxy's `image:` in an overlay of your own. Give it `CLOUDFLARE_API_TOKEN` (a token
   scoped to DNS edits for the zone) through a root-owned env file.
3. Enable the commented `acme_dns` line in your `Caddyfile`.

### Launch checklist

The ten items in [Security § launch checklist](../docs/development/security.md) mapped to this
deployment:

| # | Item | Where it is met |
| --- | --- | --- |
| 1 | The proxy forwards the Dashboard and `/api` on the intended origin | `Caddyfile.example` routes `/`, `/api/*`, `/display/*`, `/assets/*`, and every module-shaped top-level path (the Dashboard's pages) on one hostname to `api`; the API serves the Dashboard itself. In the split topology, `Caddyfile.split.example` gives each hostname exactly its own paths and the exact trusted-origin CORS of ADR 0045 covers the rest. |
| 2 | The origin port is unreachable from the Internet | The base publishes no port; only `proxy` publishes 80 and 443. An installation made by the installer is checked on every run: nothing of it publishes a port or uses the host's network (but for the managed proxy's own ports, and the container that answers for `.local` names), and with `PRIVATE=yes` an existing proxy listens only on private addresses, and the managed proxy closes the connection of a visitor from a public one ([Networking](#networking-a-proxy-host-names-of-their-own-and-exposure)). |
| 3 | The origin port is unreachable from untrusted networks | `api` is reachable only on Docker networks; `EKKLESIA_PUBLISH_ADDRESS` limits the proxy to one interface. Firewall the host itself. |
| 4 | The proxy overwrites the trusted client-IP header | `header_up X-Forwarded-For {client_ip}` in `Caddyfile.example`. |
| 5 | Rotating forwarding headers cannot rotate the rate-limit bucket | The same, plus stripping `CF-Connecting-IP`, `X-Real-IP`, `Forwarded`, and `True-Client-IP`; the API overwrites its internal header. Proven by the smoke test. |
| 6 | The proxy peer is the only trusted proxy | `compose.proxy.yaml` sets `EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES` to the proxy's fixed `/32`. |
| 7 | Proxy logs record no cookies, credentials, bodies, or forwarding chains | Caddy access logs are off in `Caddyfile.example`. If you enable them, exclude request headers. |
| 8 | PostgreSQL only from the API, over verified TLS | `postgres` is only on internal `data`; `pg_hba.conf` rejects non-TLS; `verify-full` with `EKKLESIA_DATABASE_CA`. Proven by the smoke test. |
| 9 | The deployed login and logout flow keeps its contract | Unchanged by the proxy; the smoke test signs in and out through it. |
| 10 | A supported way to create the first production identity | `create-initial-owner.js` through `migrate` ([The initial owner](#the-initial-owner)). Exercised by the smoke test. |

### Testing this deployment

- `pnpm deploy:config` validates the base, base + proxy, and base + proxy + tunnel with the example
  env files. CI runs it in `pnpm ci:verify`.
- `bash scripts/check-image.sh` builds the image and proves it is generic: no `/opt/ekklesia/modules`,
  no module template, no `ekklesia.module.json` outside installed dependencies, an empty root-owned
  `/var/lib/ekklesia/modules`, and `EKKLESIA_MODULES_DIR` set. It then builds again from a checkout
  with a populated `modules/` directory and requires an identical runtime file system. CI runs it.
- `pnpm deploy:smoke` (`scripts/smoke-deploy.sh`) runs the whole deployment end to end, against the
  generic image, empty module storage, and a disposable PostgreSQL and SeaweedFS that exist only for
  that run. It follows the first boot above and checks the following through the proxy:
  - readiness and the Dashboard;
  - a signed object URL fetched through the storage hostname, and the same image loaded twice over
    HTTP/2, the second time as a conditional request that must be a clean `304`;
  - storage CORS: exactly the allowed origins, `GET` and `HEAD` only, preflights answered by the
    proxy, and none of the object store's own CORS headers;
  - the client-address chain, both from an ordinary peer and from the tunnel connector's address;
  - initial-owner sign-in and sign-out;
  - that the API's database connection is TLS 1.3, and that it, and the `migrations` service's, are
    refused by a foreign CA and by a wrong host name;
  - the database roles (ADR 0084): provisioning, twice, before the first migration and again whenever a
    module comes or goes, without which applying is refused (ADR 0153); migrations applied
    by `migrations` as the owner, reconciling the runtime and sealer roles, while `migrate` (the
    runtime role) is refused; every API connection is `ekklesia_runtime`, or an installed module's own login, and
    neither is a superuser or owns anything; the API's environment, mounts, and container configuration hold neither the
    owner's, the sealer's, nor the superuser's password, and no private key or other service's
    credential file; `migrations` holds the owner's credential and no identity, storage, runtime, or
    sealer secret; `audit` holds the sealer's credential alone, and every one of its connections is
    `ekklesia_sealer`, which owns nothing and is a member of nothing; twenty-seven privileged
    operations, run with the deployed runtime credential, are refused, a link insert, every sealer
    progress update, and the re-baseline, claim, and checkpoint functions among them; the audit
    privileges are exactly ADR 0084's P4 for both roles (checked as privileges, without writing); the
    API refuses to start with the owner's credential;
  - the audit worker (P4): healthy by its readiness check, both claims held by `ekklesia_sealer`, and
    the API's log saying it does not seal;
  - Doctor: `READY`, with its role checks passing, `audit.privileges` passing, `audit.worker` passing,
    and the audit worker's separation named; and failing when the converted installation is connected
    as the superuser (recovery mode);
  - `audit-verify.js`, as the runtime role, once the audit worker has sealed every record.

  `EKKLESIA_SMOKE_SCENARIO=upgrade` starts from an installation the released 0.2.8 wrote instead of
  a fresh one. It restores the frozen 0.2.8 database (as the superuser, the way 0.2.8 ran), installs
  the released Signage 0.2.0, converts it to the database roles exactly as
  [Converting an existing installation](#converting-an-existing-installation-to-the-database-roles)
  says, migrates with this image as the owner, and proves, with the API as the runtime role, that
  people, live sessions, grants, Settings, Signage, and the paired display still work. `EKKLESIA_SMOKE_ROLLBACK_IMAGE` adds a rollback rehearsal. See
  [Testing → The upgrade path](../docs/development/testing.md#the-upgrade-path), which also lists what
  an operator checks before upgrading a real installation.

  `EKKLESIA_SMOKE_TOPOLOGY=split` runs the [split topology](#split-dashboard-and-api-origins)
  instead, on the **same generic image**, and also proves [Installed modules](#installed-modules)
  end to end:
  - the image boots with no module;
  - the repository's module template, packaged as an Ekklesia Module Package v1 by the canonical
    packager, is verified by the image itself and installed into module storage, its migration is
    planned and explicitly applied, the API restarts, and the module reads data it owns;
  - every hostname's served and refused paths, exact CORS for the Dashboard's origin and none for
    others;
  - a real headless Chromium (pinned by digest, driven over the DevTools protocol) signs in on the
    Dashboard's hostname, checks the session cookie lives only on the API's, mounts the module's UI
    from the API's origin and sees its own credentialed requests succeed, mounts its display on the
    API's hostname with its service worker, and signs out;
  - the module is removed and the API restarted: Core still runs, the module's routes are gone,
    migration planning and applying succeed and report its retained history, and its data is intact;
  - the exact same package is verified and installed again and the API restarted: its history
    validates strictly and it returns its previous data.

  CI runs both topologies on every change.
- **Test-only:** the smoke test runs Caddy with its internal CA (`local_certs`), because a test run
  has no public hostname. Never use it in an installation; `Caddyfile.example` does not contain it.

The smoke test uses no module, so it does not exercise realtime streams or large uploads. Through
this same proxy configuration, a scratch module confirmed both:

- a Server-Sent Event crossed the proxy in milliseconds;
- a 32 MiB streamed upload passed with and without `Content-Length`;
- one byte more was refused by the API's own `413 REQUEST_BODY_TOO_LARGE`.

## The production image

[`Dockerfile`](Dockerfile) builds **one image** for two jobs: the long-running `api` service, and
every operator-run command (migrations, Doctor, initial-owner creation, module enablement). There
is no second image and no second build.

### What it builds

The build context is **this repository**, and the image is the same for every installation
([ADR 0048](../docs/architecture/decisions/0048-generic-image-and-installed-module-storage.md)). It
contains **zero feature modules**: installed modules live in module storage outside it
([Installed modules](#installed-modules)). No input is specific to an installation: no module list,
no lockfile of its own, no branding, no configuration.

A `modules/` directory in the checkout never reaches the image. `.dockerignore` keeps it out of the
build context, and the build refuses a context that still contains one. The module template is a
workspace package, so it is built and validated with everything else, but neither its files nor its
dependencies reach the runtime image. `scripts/check-image.sh` proves all of this on every change
([Testing this deployment](#testing-this-deployment)).

| Stage | Does |
| --- | --- |
| `base` | `node:24.18.0-trixie-slim`, pinned by its multi-architecture index digest. Debian, so glibc, because module dependencies such as sharp ship glibc prebuilt binaries. Every stage starts here. |
| `toolchain` | Enables pnpm through Corepack, at exactly the root `packageManager` version. |
| `manifests` | Collects the lockfile, workspace configuration, `.npmrc`, and the `package.json` of every platform package (not the module template's) at its repository path. |
| `build` | Refuses a context containing `modules/`, then `pnpm install --frozen-lockfile`, `pnpm boundaries`, `pnpm modules:validate`, `pnpm migrations:validate`, and `pnpm build`. Never uses host `node_modules`: `.dockerignore` excludes them. |
| `prod-deps` | The same lockfile with `--prod`, for the platform packages only: production dependencies only. |
| `runtime` | Production dependencies plus built outputs, owned by root and run as the unprivileged `node` user (uid 1000), and an empty, root-owned `/var/lib/ekklesia/modules`. No pnpm, no compiler, no curl. |

The runtime keeps the repository layout at `/opt/ekklesia`, because that layout is how the platform
finds its files:

- the API takes the repository root as three directories above `apps/api/dist/`, and reads
  `package.json` and `packages/module-sdk/package.json` beneath it;
- every CLI takes its **working directory** as the root and also reads Core's migrations in
  `core/drizzle/`, so commands must run from `/opt/ekklesia`, the image's `WORKDIR`;
- the Dashboard and display host files are read from `surfaces/shell/dist/browser/`;
- installed modules are read from `EKKLESIA_MODULES_DIR`, `/var/lib/ekklesia/modules`, never from
  under `/opt/ekklesia`. With nothing mounted there, the image runs with no modules.

### Building

```sh
docker build \
  --file deploy/Dockerfile \
  --build-arg VERSION="$(node -p 'require("./package.json").version')" \
  --build-arg REVISION="$(git rev-parse HEAD)" \
  --build-arg SOURCE=https://git.example.org/your-org/ekklesia \
  --tag "ekklesia:$(node -p 'require("./package.json").version')" \
  .
```

Build from a release tag (`git checkout v0.2.12`) for a release image: its files state that release's
version. A checkout of `main` states a development version, `0.2.0-development` (ADR 0082), and the
image reports itself as a development build of that line, with its revision.

The three build arguments become the OCI labels `org.opencontainers.image.version`, `.revision`,
and `.source`. They have no defaults: the repository cannot know an installation's Git host. The
image also records its base image name and digest. BuildKit is required (Docker's default builder);
set `DOCKER_BUILDKIT=1` if your Docker CLI has no buildx plugin.

No secret is a build argument, and none enters any layer. `.env` files are excluded from the build
context entirely, and no registry credentials are needed.

### The runtime an installed module targets

An installed module runs on the image's Node.js, inside the API process, from its own directory
([ADR 0048](../docs/architecture/decisions/0048-generic-image-and-installed-module-storage.md)):

- **Node.js 24.18.0 on Debian 13, so glibc**, for the architecture the image was built for. A native
  dependency such as sharp must be built or downloaded for exactly that.
- **Its own dependencies only.** Node resolves a module's imports from the module's directory, and
  the platform's `node_modules` is never on that path. A module whose server code imports something
  its directory does not contain stops the API from starting, with a sanitized
  `MODULE_RUNTIME_IMPORT_FAILED`.
- **The platform's exact Drizzle version, for now.** Core runs a module's queries through its own
  Drizzle instance over tables the module defined with its own copy, so the two copies must be
  interchangeable. That is a constraint of the current implementation, not a permanent contract.

The repository's boundary checks (`pnpm boundaries`) prove only the source modules in a workspace.
An installed module's conformance is its own CI's job, so check a module before installing it:
`validate-modules.js` ([Operator commands](#operator-commands)) validates what can be checked on an
installed directory, and the API's startup refuses anything it cannot load.

### Configuration

Configuration comes **only from the container environment**, never from a file inside the image.
The image sets exactly four variables itself:

| Variable | Image value | Why |
| --- | --- | --- |
| `NODE_ENV` | `production` | Stated rather than relied on. Anything other than `development` already validates as production. |
| `EKKLESIA_API_HOST` | `0.0.0.0` | Reachable from other containers. Outside a container the platform default stays `127.0.0.1`. |
| `EKKLESIA_API_PORT` | `3000` | The platform default, made explicit; `EXPOSE 3000`. |
| `EKKLESIA_MODULES_DIR` | `/var/lib/ekklesia/modules` | Where installed modules are read from (ADR 0048). Outside a container, unset means the checkout's own `modules/`. Compose states the same value beside the mount. |

Everything else is the ordinary host configuration in
[API § Required configuration](../docs/development/api.md#required-configuration), supplied by the
reference deployment's `ekklesia.env`. `EKKLESIA_DATABASE_CA` is the CA's PEM text itself, on one
double-quoted line with `\n` escapes. Compose expands those escapes; plain `docker run --env-file`
does not, which is why every command here goes through Compose.

Never publish the API's port to the host or the Internet. Only the proxy publishes ports.

### Process, signals, and the read-only posture

`compose.yaml` runs `api` and `migrate` with `init: true`, `read_only: true`, `tmpfs: /tmp`,
`cap_drop: [ALL]`, and `no-new-privileges`. That is the supported production posture:

- **`init: true`** runs a minimal init as PID 1 that forwards signals and reaps children, so
  `docker stop` reaches the API's own SIGTERM handler promptly. The API then drains in-flight
  requests, stops modules in reverse order, and closes its pool.
- **Read-only:** the image was verified under exactly these flags. The API reached `healthy`, and
  the migration and Doctor commands ran. Nothing wrote to `/tmp`, which stays mounted as headroom
  for module code that needs scratch space. The installation, `/home/node` included, is not
  writable, and neither is module storage, which is mounted read-only. The one deliberate
  exception is Dashboard mail's directory, writable by `api` alone
  ([ADR 0102](../docs/architecture/decisions/0102-stage-2-5a-installation-and-operational-setup.md)
  §10, [ADR 0107](../docs/architecture/decisions/0107-dashboard-mail-settings.md)). Anything else that
  needs a writable path other than `/tmp` is a defect to report, not to work around.

### Health

The image's `HEALTHCHECK` calls `GET /api/v1/health/ready` on `127.0.0.1` with Node's built-in
`fetch`, every 30 seconds after a 30-second start period, with three retries. Readiness means the
database answered within 2 seconds and the instance is not shutting down; see
[API § Health](../docs/development/api.md#health). Because it probes `127.0.0.1`, keep
`EKKLESIA_API_HOST` at `0.0.0.0` (or any address that includes loopback) inside the container. The
API trusts only the proxy's address for client-address headers, so the loopback probe is an
ordinary direct peer.

An external monitor can use the same endpoint through the proxy. Use `/api/v1/health/live` to ask
only whether the process is serving.

### Operator commands

The same image runs every CLI, directly with `node core/dist/cli/<command>.js`, through the
`migrate` service, or, for migrations, the `migrations` service. The `pnpm` scripts of the same
names rebuild first and read `.env`, so they are for a development checkout, not for the image.

`migrate`, `migrations`, and `provision` have `profiles: ["ops"]`, so `up` never starts them. They
never restart and have no health check, and the default command of `migrate` and `migrations` is the
read-only plan. **Nothing applies migrations automatically.** `migrate` holds the runtime role, as
the API does, so it cannot apply a migration: `apply-migrations.js` there refuses
(`MIGRATION_ROLE_INVALID`) and names `migrations` instead.

Run operator commands with the same Compose files as the stack. `COMPOSE_FILE` in `deploy/.env`
(set in [`env/compose.env.example`](env/compose.env.example)) does that for every plain
`docker compose` command below. It matters for Doctor in particular: Doctor checks the
client-address configuration of the process it runs in. The proxy overlay gives `migrate` the
API's trusted-proxy settings, so Doctor reports what the API runs. Without the overlay, Doctor
reports direct mode for an API that trusts its proxy. The running API's own value is shown by
`docker compose exec api printenv EKKLESIA_CLIENT_ADDRESS_MODE`.

| Task | Command (from `deploy/`) |
| --- | --- |
| Plan migrations (read-only) | `docker compose run --rm migrations` |
| Apply migrations, and reconcile grants | `docker compose run --rm migrations node core/dist/cli/apply-migrations.js` |
| Provision or repair the database roles | `bash scripts/provision-database.sh` |
| Doctor (read-only report) | `docker compose run --rm migrate node core/dist/cli/doctor.js` |
| Create the initial owner (interactive) | `docker compose run --rm -it migrate node core/dist/cli/create-initial-owner.js --email owner@example.org` |
| Reset a platform owner's password at the terminal, with no mail needed (interactive only; records `account.password.operator-reset`) | `docker compose run --rm -it migrate node core/dist/cli/reset-owner-password.js --email owner@example.org --reason lost-access --operator "<name>"` (`--reason compromise` in compromise recovery) |
| Validate the installed modules (read-only) | `docker compose run --rm migrate node core/dist/cli/validate-modules.js` |
| Verify a module package (read-only unless extracting) | `node core/dist/cli/verify-module-package.js <archive> --sha256-file <archive>.sha256 [--extract-to <new directory>]`, in a `docker run` of the image ([Installed modules](#installed-modules)) |
| Enable or disable a module | `docker compose run --rm migrate node core/dist/cli/set-module-enabled.js --enable --module <id>` (or `--disable`) |
| List suspended permission records, and what recovery would do (read-only) | `docker compose run --rm migrations node core/dist/cli/permission-records.js --list` |
| Recover suspended permission records ([how](#recovering-suspended-permission-records); records `permission.reactivate`) | `docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --core` (or `--module <id>`, `--permission <id>`; add `--dry-run` first) |
| Verify the security audit's chain (read-only, except one `audit.verify.failed` record on a problem) | `docker compose run --rm migrate node core/dist/cli/audit-verify.js` (add `--anchors <files>` for anchors you kept, mounted in) |
| Check a restored database against the anchors kept off this server (ADR 0102 §15's classification; only the files given count as anchors; exits 0 to proceed, 1 to stop) | `docker compose run --rm -v /path/to/kept:/kept:ro migrate node core/dist/cli/audit-verify.js --restore-check --anchors /kept/…`; the last line is `Restore check: verified`, `expected-truncation`, `unanchored-tail` or `stop` |
| Create the audit signing key | `sudo sh scripts/create-audit-key.sh /etc/ekklesia/audit-key "$EKKLESIA_IMAGE"` |
| Show the key's fingerprint | `docker compose run --rm --no-deps audit node core/dist/cli/audit-signing-key.js show` |
| Record the key's registration (informational) | `docker compose run --rm --no-deps audit node core/dist/cli/audit-signing-key.js register --operator "<name>"` |
| Print the newest checkpoint to keep off this server | `docker compose run --rm migrate node core/dist/cli/audit-checkpoint.js --print` |
| Export the audit (records `audit.export`) | `docker compose run --rm -T migrate node core/dist/cli/audit-export.js --out - --operator "<name>" > audit.jsonl` |
| Verify an export anywhere, with no database | `node core/dist/cli/audit-verify-export.js audit.jsonl --public-key signing-key.pub --anchors <kept files>` |
| Acknowledge a restore gap (records `audit.gap.acknowledge` and marks it in the audit directory; erases nothing; `restored-from-backup` only for an expected truncation) | `docker compose run --rm --no-deps audit node core/dist/cli/audit-acknowledge-gap.js --record <id> --reason restored-from-backup --operator "<name>"` |
| Acknowledge again on this host every restore gap the database holds acknowledged with no marker here, as after a restore onto another host (each checked against its anchor among the files given; [#240](../docs/development/security-audit.md#restores)) | `docker compose run --rm --no-deps -v /path/to/kept:/kept:ro audit node core/dist/cli/audit-acknowledge-gap.js --acknowledged-elsewhere --reason restored-from-backup --operator "<name>" --anchors /kept/…` |
| Mark a replaced signing key suspect after a compromise (records `audit.signing-key.suspect` and writes the marker in the audit directory; [what it changes](../docs/development/security-audit.md#a-signing-key-suspected-exposed)) | `docker compose run --rm --no-deps -v /path/to/kept:/kept:ro audit node core/dist/cli/audit-suspect-key.js --key <fingerprint> --from <time> --evidence /kept/… --operator "<name>"` |

Every command reads installed modules from the same `EKKLESIA_MODULES_DIR` the API does. The plan,
apply, Doctor, and initial-owner commands are exercised by the smoke test, and so are installing,
removing, and restoring a module; module validation and enablement are not.

### Size

The image is about 378 MB, and it contains no module: the Debian slim Node base (about 230 MB), production
dependencies (about 141 MB), and built outputs (about 6 MB). A rebuild that reuses a warm pnpm store
cache can come out about 21 MB larger. When esbuild's install script runs, it hard-links its
`bin/esbuild` to the native binary it ships beside it; when pnpm restores esbuild from the store's
cached post-install state instead, that file is a second full copy. Both are esbuild, one of the
unused tools below.

About 57 MB of the production dependencies are development tools that no runtime code imports:
`vitest`, `vite`, `drizzle-kit`, `tsx`, `esbuild`, and their native bindings. They arrive as
optional peer dependencies of Better Auth (and `esbuild` through the module UI builder), which pnpm
resolves because the workspace already has them. Excluding them means changing dependency
resolution and the lockfile, which is separate work.
