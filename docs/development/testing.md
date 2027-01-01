# Testing

Ekklesia separates fast code-level evidence from live infrastructure evidence.

## Unit and repository verification

```bash
pnpm test
pnpm verify
```

These commands exercise package tests, repository boundaries, type checking, offline Core and
module migration discovery, identity schema drift detection, formatting, linting, and builds.
Migration-runner unit tests use a narrow database/session port to prove deterministic planning,
approval, transaction orchestration, cleanup, and sanitized errors. They do not claim to prove
PostgreSQL behavior. Identity unit tests cover branded opaque-ID contracts, principal shapes,
configuration validation (secret rules, canonical-origin-only base URL and trusted origins, and the
full loopback/unspecified classifier production rejects — `.localhost`, all of `127.0.0.0/8`,
`0.0.0.0`, `::1` compressed and expanded, `::`, and IPv4-mapped forms), bounded/validated
connection and operation (`query_timeout`/`statement_timeout`) database timeouts, the Core identity
runtime (explicit construction, exact schema mapping, only email/password and rate limiting
enabled, an explicit `advanced.disableCSRFCheck`/`disableOriginCheck: false` pair, an explicit
error-only sanitized logger that strips Better Auth's own message and arguments regardless of what
they contain, the password policy's outer bounds (15 and 512) and seam (ADR 0101), sanitized failures, exact whole-name
session-cookie detection that never fires on a prefixed, suffixed, or differently-cased lookalike,
and that a broken session store during principal resolution is never silently reported as anonymous
while an unrelated cookie performs no identity database work at all), the PostgreSQL transport
policy (`core/tests/database-transport.test.ts`: mode validation including every loose or aliased
spelling, production's plaintext refusal with no loopback exception, connection-string
TLS-parameter rejection, and that no configuration path yields `rejectUnauthorized: false` or leaks
CA material into an error), and Core migration discovery (deterministic ordering, the reserved
`core` identity, and collision rejection) — all without a live database. `apps/api`'s own unit tests cover its pure Hono app factory (route shapes, module
route mounting/enforcement/CORS/response sanitization, CORS allow/deny/preflight, deterministic 404
and sanitized error responses), its runtime configuration, its idempotent shutdown lifecycle
(concurrent callers share one server-close-then-module-runtime-stop-then-pool-close promise; a
module-stop failure never prevents pool cleanup; a startup failure after the pool was already
created still closes it, stopping the module runtime first if it had already started;
`SIGINT`/`SIGTERM` wiring is exercised through an injectable exit function rather than the real
`process.exit`), and that importing any of its modules — including the executable server module
without calling its exported `main` — never reads the environment, connects to PostgreSQL, imports
a module entrypoint, or starts a server. Real, working (non-throwing) module fixtures prove
production module-runtime startup/shutdown ordering and cleanup against a mocked pool/Better
Auth/server — see [Authorization](authorization.md#tests).

Phase 7B pass 1 adds browser-authentication evidence
([ADR 0034](../architecture/decisions/0034-host-owned-browser-authentication.md)). API tests pin the
two exact browser-boundary exceptions. Any body-bearing successful `2xx` from
`POST /api/auth/sign-in/email` preserves Better Auth's `Set-Cookie` and status but returns fixed
`{"ok":true}`, with no token/user body. `/api/auth/get-session`, `/api/auth/list-sessions`,
`/api/auth/update-session`, and `/api/auth/change-password` each receive the identical sanitized
`404` without invoking the identity handler; failures and every other supported auth route retain
their native semantics. The live browser transport additionally proves the host-only cookie and
that no token, session, user, or email appears in the sign-in body.

Shell protocol and React tests cover principal-first anonymous/authenticated/failure states; the
labelled email/password form and keyboard submission; autocomplete, pending state, and same-tick
duplicate suppression; password clearing; fixed credential-versus-service errors; no credential or
raw exception logging; fresh principal and navigation resolution after login; sign-out followed by
principal resolution; and retry without a full-page reload.

**Shell tests on a loaded runner** (issue #180). The shell's React files share one root and container
between tests. Vitest does not stop a test that times out, so its body used to keep running: it
unmounted the next test's root and overlapped its `act` calls, and one slow test failed every test
after it. Those files now take `act`, `beginSteps`, and `endSteps` from
`surfaces/shell/tests/support/react-steps.ts`, which stops an abandoned test at its next step before
the next test begins; `tests/react-steps.test.ts` proves it, including through Vitest itself on a
fixture whose first test genuinely times out. A new shell file that shares a root between tests uses
the same helper. The suite's limit is 20 s per test and per hook (`surfaces/shell/vitest.config.ts`),
lighter than the 60 s of suites that spawn Git and bundlers; `tests/vitest-timeouts.test.ts` keeps
both policies in place.

**`verify` in CI** is three parts at once, one `verify-part` job each (#244): `code`
(`pnpm ci:verify:code`), which is everything but the root test suite, and that suite in two halves,
`tests-1` and `tests-2` (`pnpm ci:verify:tests -- --shard=1/2`, and `2/2`). Vitest divides the files,
so a new one is in exactly one half without being listed anywhere. The required check is `verify`,
which passes only when every part has. `pnpm ci:verify` runs all of it in one go. When a half comes
near the job's limit, divide the suite into more: only the matrix in `ci.yml` names the shards, and
`tests/ci-verify-parts.test.ts` proves that they hold every root test file once.

**Test parallelism in `pnpm verify`** (issue #181). Turbo runs up to ten test tasks at once, and each
`vitest run` starts one worker per CPU less one, unless `maxWorkers` or `VITEST_MAX_WORKERS` says
otherwise; no configuration here does. On the previous tracker's 8-CPU CI runner that was 7 workers
per suite, and `verify` alone held the CPUs at or near 100% for about 40 s. Every job shared that one
machine, so `verify` ran first and alone (#183 there). On GitHub each job has a hosted runner of its
own, a fresh virtual machine, so `verify`'s parts start with the other jobs and none competes with them
(`tests/ci-independence.test.ts`); waiting for it had added 7 to 12 minutes to every run.

Capping the workers was measured on that runner (2026-11-12): a complete `pnpm verify` in a fresh
`node:24.18.0` container, Turbo's cache cleared, twice per setting, nothing else running:

| Workers per suite | `pnpm verify` | Peak memory | Peak load | Time at ≥ 95% CPU | Failures |
| --- | --- | --- | --- | --- | --- |
| default (7) | 70–71 s | 6.8–6.9 GiB | 17–21 | 40–42 s | 0 |
| 4 | 70 s | 4.9–5.4 GiB | 18–21 | 42–44 s | 0 |
| 2 | 71–72 s | 4.1 GiB | 15–16 | 34–36 s | 0 |

The total does not move, because the critical path is one subprocess-heavy test: the root suite's
release-commit check, 42–48 s against its own 240 s limit. Fewer workers slow the large suites (`core`
37 s → 47 s) and speed the small ones. No test came near its limit in any setting: the slowest are 7 s
in module-pack and 6 s in core (60 s limits), 4 s in the shell (20 s), and 1 s in `packages/ui` (the
5 s default). The differences in individual slow tests between settings were within run-to-run
variation. So the default stays: a cap bought memory the runner does not need, and nothing measurable
in time or reliability. To repeat the measurement, declare `"globalPassThroughEnv":
["VITEST_MAX_WORKERS"]` in `turbo.json` (Turbo's strict environment mode drops the variable
otherwise), and run `pnpm verify` with and without it set.

The same shell suites exercise session transitions under repeated timing: active module cleanup and
realtime teardown on sign-out/verified expiry; stale attempts after unmount; platform bootstrap
`401` mapping directly to unauthenticated; and deduplicated principal revalidation for both module
`401` and `403`. They prove an authenticated recheck preserves the module's original response,
session, and mounted UI; an anonymous recheck unmounts once and shows login; a revalidation failure
is a sanitized host failure; and a response from an already-unmounted frame cannot overwrite a newer
transition. Return/callback input is not part of the browser contract, and tests pin that external,
protocol-relative, backslash-prefixed, and scheme-bearing values cannot become navigation.
Modularity checks keep authentication out of the module UI SDK/context and Dashboard login code out
of the separate display bundle.

Phase 8 adds evidence for the five platform prerequisites.

**Design tokens and shared elements** (ADR 0039). The token registry's tests prove it is
deterministic and enumerable, that every token derives a unique `--ekklesia-*` identifier from its
name and carries a label, description, and category, that each status family pairs a colour with a
non-colour symbol, and that a duplicate name, an unknown category, an invalid or single-segment name,
and a value carrying a declaration terminator, a rule block, a comment, an at-rule, `url(`,
`!important`, an escape, a control character, or markup are each rejected — with an error that never
echoes the rejected declaration. The elements' tests assert accessible structure (label/hint/error
association, icon-button naming, tab roles and arrow-key movement, announced error and loading
states), that status never depends on colour alone, that a dialog renders in place rather than
portalling out of an isolated root, and — mechanically — that the stylesheet and every component
source contain no literal colour, font stack, or theme value and reference only registered tokens.
Both packages compile module-shaped source under the exact browser project a module uses, where
`process.env` must fail to typecheck, so the browser boundary is measured rather than asserted.

**Module stylesheets and artifact isolation** (ADR 0040). The builder's tests prove a plain
stylesheet is compiled into the declared artifact with no `.css` emitted beside it, that a local
`@import` is inlined, and that an unresolved `@import`, a stylesheet declaring an `--ekklesia-*`
variable, and a non-CSS dialect are each rejected with their own sanitized code — while a private
alias derived from a registered token is accepted. The loader's tests prove every artifact mounts
inside an open shadow root, that the artifact receives that root rather than the host's element, that
exactly one `<style>` is installed per mount and never accumulates across remounts, that the host's
base rules precede the artifact's so a display can override `:host`, that unmount removes the whole
root even when the module's cleanup throws, that a failed mount leaves neither DOM nor styles behind,
that an environment without Shadow DOM fails closed rather than mounting unisolated, and that an
artifact built against the previous ABI is refused with `MODULE_UI_ABI_UNSUPPORTED`. The template's
suite builds real React artifacts through the canonical pipeline and asserts the compiled stylesheet
travels inside the one declared file.

**Browser contributions** (ADR 0041). Manifest tests cover namespacing, the single local segment,
duplicate ids and artifact paths, collision with an entrypoint, and a contribution targeting a
capability its own module provides. Discovery tests prove a contribution artifact inherits the exact
path, symlink, containment, extension, and file-kind protections every other compiled entrypoint has,
including two contributions linked to one file. Publication tests prove a contribution is published
only when another eligible module provides its capability *within the declared range*, that the
contributing module never sees its own contribution, that a lookup fails closed on an unknown,
mismatched, or non-string identity, and that the published record carries no domain vocabulary at
all. Route tests prove the artifact is served byte-for-byte at a URL that cannot select a neighbour,
and that an unknown id, another module's id, a traversal, a source map, a wrong version, an absent
provider, and an incompatible provider all collapse into one indistinguishable `404`. The loader's
tests cover mount, update-without-remount, a renderer that declares no `update`, deterministic and
idempotent unmount, a sanitized update failure, and input that is not genuinely JSON — a `Date`, a
function, `NaN`, `undefined`, and a cycle — refused *before* anything is imported and without ever
echoing the consumer's data. The flagship shell fixture drives the whole relationship: a `signage`
module discovers, mounts, updates, and unmounts an `announcements` React renderer with neither module
importing the other, the consumer seeing identity but never a URL, the host resolving publication,
and a contribution id the server withheld refused without a fetch.

**Bounded streaming uploads** (ADR 0042). Contract tests pin the two ceilings, that `maxBodyBytes` is
checked against the ceiling the declared mode selects, that 32 MiB holds a 25 MiB image and one byte
more is refused, and that no mode admits an unbounded body. HTTP tests cover exact-boundary success,
a declared `Content-Length` refused before the handler runs, a misleading smaller `Content-Length`
that cannot smuggle a megabyte past the limit, a chunked overflow, a `413` that still wins when the
handler swallowed the stream error, proof that the body is genuinely not buffered (a handler sees the
first chunk before the last is produced), an aborted upload surfacing as an ordinary failure rather
than a `413`, an unread body being released, authorization ordering in both directions, and a
rejection that names no limit, size, or body content. The live suite uploads a real 25 MiB body over
a real socket end to end and proves the server is healthy immediately afterwards.

**Display offline fallback** (ADR 0043). The worker's caching logic is exercised directly, because it
touches no global: first online load, offline reload after one successful visit, a proxy that answers
`502`, `503` or `504` for an API that is away (the stored copy is used, while every other answer is
passed on), a missing uncached artifact failing honestly, contributed-renderer fallback, version upgrade with pruning that keeps
every artifact of the current version and never touches another module's, superseded cache
generations removed while unrelated ones survive, network-first behaviour picking up rebuilt bytes,
and an explicit inventory proving the descriptor, principal, module API, realtime stream, pairing
exchange, auth routes, cross-origin signed object URLs, and the worker itself are **never** stored —
so a revoked device's refusal is what a reconnected display sees. Page-level tests cover the quiet
offline indicator, a cache fallback reported while the browser still claims to be online, automatic
re-resolution when the network returns, and a revoked device dropping back to pairing on reconnect.

`pnpm verify` is intentionally Docker-free. It never plans or applies migrations against a live
database.

## Live PostgreSQL migration evidence

Docker and the Docker Compose plugin are required for the live suite:

```bash
pnpm test:migrations:integration
```

The command first builds the workspace through the repository's Turbo build graph. It then:
1. starts the repository's pinned PostgreSQL image in unique Compose projects, one for each worker (below);
2. waits for bounded health readiness;
3. runs the production PostgreSQL adapter and migration services;
4. removes every container, network, and volume.

A build failure occurs before Docker provisioning. Each scenario also receives a safely named
disposable database.

How each cluster is reached:
- **Direct host runs** use a Docker-assigned random port bound only to `127.0.0.1`.
- **A containerized Gitea job** joins each worker's isolated Compose network. It reaches the worker's
  PostgreSQL by its address on that network. Every worker's network has a service named `postgres`,
  so that name would be ambiguous.

### Parallel workers

A full run (`pnpm test:migrations:integration` with no arguments) splits the suites into
**workers**. Each worker has its **own disposable PostgreSQL cluster**, and runs an ordinary,
serial `vitest run` over the files planned for it (issue #298).

**Durability.** Every cluster keeps PostgreSQL's full durability settings: nothing changes `fsync`,
`synchronous_commit`, or `full_page_writes`.

**Teardown hooks.** A suite's `afterAll` that drops its databases has its own 120-second timeout,
not the configuration's 30-second `hookTimeout` (issue #230). Each `DROP DATABASE … WITH (FORCE)`
forces an immediate checkpoint, so a burst of drops can outlast 30 seconds while other jobs, such as
`installer`, load the same disk. Every other hook keeps 30 seconds, so a hook that hangs for another
reason still fails fast. `tests/integration-teardown-timeouts.test.ts` holds every such hook to the
longer limit.

**Configuration.**
- **`EKKLESIA_INTEGRATION_WORKERS`** is a whole number from 1 to 8. The default is 3, in
  `scripts/test-migrations-integration.sh`, and was chosen from measured runs on the CI runner
  (issue #298). Four workers made `migration-smoke` about a minute shorter than three, but left the
  whole workflow no faster and the shared runner busier.
- **One worker** is the serial suite. Use it to debug, on a constrained machine, or to compare with the
  behaviour before workers existed:

  ```bash
  EKKLESIA_INTEGRATION_WORKERS=1 pnpm test:migrations:integration
  ```
- **A targeted run** (with arguments, for example a single suite) always uses one worker and the
  arguments exactly as before:

  ```bash
  pnpm test:migrations:integration core/tests/event-log.integration.ts
  ```

  So does the historical compatibility runner.
- **An invalid value** is refused before anything starts.

**Planning.** `scripts/integration-workers.ts plan` assigns every file the configuration selects to
exactly one worker, deterministically:
- the longest expected time goes first, each file to the worker expected to finish soonest;
- ties go to the lowest-numbered worker;
- equal times are ordered by path.

The expected seconds are in `scripts/lib/integration-file-weights.json`. `tests/integration-workers.test.ts`
holds that file to exactly the configured suites, so a new suite needs a weight as it needs a role
classification. Weights only balance the workers: which files run comes from
`vitest.migrations.integration.config.ts` alone. To refresh them from a full run:

```bash
EKKLESIA_INTEGRATION_REPORT_DIR=/tmp/integration-run pnpm test:migrations:integration
node scripts/integration-workers.ts weights --workdir . --run /tmp/integration-run
```

**Isolation.** This is operational test isolation, so that parallel workers cannot interfere with
one another by accident. It is not a security sandbox, and adds no trust boundary: every cluster runs
on the same Docker host, and a containerized job is attached to every worker's network. What it
guarantees:
- **Each worker receives only its own assignment.** A worker's environment holds only its own
  cluster's endpoint and credentials, in `EKKLESIA_TEST_POSTGRES_ADMIN_URL`, with a password generated
  for that cluster alone. No other worker's endpoint or password is passed to it.
- **The harnesses use only that assignment.** Both copies of the restricted-database harness and the
  TLS suite read that one variable, and need no knowledge of workers.
- **No mutable PostgreSQL state is shared.** No two workers ever share a cluster, because several
  suites act on the whole cluster: they terminate backends by advisory lock or application name
  (`security-audit`, `event-dispatcher`, `snapshot-reader`).
- **So accidental interference between workers is prevented.** A worker's suites act only on their
  own cluster, so they do not see, lock, terminate, or drop another worker's databases or roles.
- **Scenarios are unchanged.** Inside a cluster, files still run one at a time, and every scenario
  still provisions its own database, roles, and migration history, with its own installation
  identity.
- **The restore and TLS suites** keep creating their own PostgreSQL instances.
- **One SeaweedFS serves every worker.** Each storage suite works only under a random bucket prefix of
  its own, and nothing lists or removes buckets it did not create.

**Failure.**
- **No worker stops another:** each runs to its end, as the serial suite always did, and only a
  signal stops them all.
- **Exit statuses:** a worker that fails or exits abnormally fails the run.
- **The check:** `scripts/integration-workers.ts check` then holds the run to the plan and the
  configuration. Each selected file must run exactly once, in its planned worker, and pass or be
  skipped by its own condition. A missing report (a worker that did not finish), an omitted file, or
  a file run twice also fails the run.
- **No retries:** nothing is retried.

**Resources and cleanup.**
- **Naming.** Worker 1's stack is the run's Compose project, holding PostgreSQL and object storage.
  Worker *k*'s stack is that name followed by `-w<k>`, holding PostgreSQL only. Every stack therefore
  carries the run's own `ekklesia-ci-` prefix, and `scripts/ci-sweep.sh` finds it by job (`--job`) and
  by age (`--stale`), as before.
- **No fixed values.** Ports, container names, networks, volumes, and credentials are never fixed.
- **Networks.** Each worker's stack is one Docker network, and the restore and TLS suites start a
  network of their own while they run. Docker's default address pools allow only about thirty
  user-defined networks per daemon. On a daemon already crowded with other stacks, run fewer workers.
  A worker that cannot get a network fails startup with Docker's `could not find an available,
  non-overlapping IPv4 address pool`.
- **Measured network use on the CI runner** (issue #298, Docker's default pools). During one workflow
  run, with the jobs that run beside `migration-smoke`, the runner peaked at 23–24 networks with three
  workers and 25 with four. Two workflow runs overlapping on the runner were not measured, and neither
  were the serial suite's networks before parallel workers.
- **Exit and signals.** On exit, SIGINT, or SIGTERM, the script first stops and awaits any `compose
  up` still starting a stack. It then stops every worker's whole process group (Vitest, its forks, and
  anything a suite started), leaves every network it joined, and removes every stack it started, and
  only those. The cleanup's duration is printed.

**Debugging.**
- **Log prefixes.** Each worker's output is prefixed `[worker <k>]`. Before the run, the script prints
  each worker's PostgreSQL endpoint, without credentials.
- **Re-running a failure.** Re-run a failing suite as a targeted run, or the whole run with one
  worker.

**Lifecycle test.** `bash scripts/test-integration-workers.sh` (CI `migration-smoke`, before the
suite) proves this lifecycle against real Docker, with disposable fixture suites run through
`EKKLESIA_INTEGRATION_WORKDIR`. It covers:
- isolation, proven from inside each worker by its cluster's identity and databases;
- a failed test, and a killed worker;
- a worker killed after writing a passing report;
- a planned file Vitest leaves out;
- a worker's PostgreSQL that does not become ready;
- SIGTERM and SIGINT, including SIGTERM while the stacks are still starting;
- single-worker and targeted runs;
- invalid worker counts;
- that nothing is left behind afterwards.

Exit statuses and the report are both checked because each catches a failure the other cannot:
- a worker killed after writing a passing report fails only its exit status;
- a file Vitest silently leaves out fails only the report check.

In CI, a stack whose job was killed before its own cleanup ran is still removed: by that job's final
`if: always()` step, or by the stale sweep before a later job starts (`scripts/ci-sweep.sh`, see
[Disposable stacks never outlive their job](security.md#disposable-stacks-never-outlive-their-job)).
`bash scripts/test-ci-sweep.sh` proves what the sweep removes and what it leaves alone, against real
Docker resources.

Every CI job that uses Docker first points the runner's daemon at a Docker Hub mirror,
`mirror.gcr.io` (`scripts/ci-docker-hub-mirror.sh`, #117). Docker Hub limits anonymous pulls per
source address, and GitHub's hosted runners share addresses, so a job could fail for a reason
outside the code. Every image is pinned by digest, so the mirror can't change what runs, and the
daemon falls back to Docker Hub when the mirror doesn't have an image. The installer's own
`docker-container` builders resolve their base image themselves, past the daemon, so the step also
sets `EKKLESIA_TEST_REGISTRY_MIRROR` for the job. With it, `scripts/test-installer.sh` writes buildx's
default BuildKit configuration, `buildkitd.default.toml`, into the installer's `<ETC_ROOT>/.buildx`
before the first install, naming the same mirror. The installer itself is unchanged. Unset, as on a
workstation, the builders pull from Docker Hub. `tests/ci-docker-hub-mirror.test.ts` holds every Docker
job to the step.

**The merge queue reuses a pull request run that passed on the same files** (ADR 0120). Every CI
run starts with `queue-reuse`. In a merge queue run it runs `scripts/ci-already-passed.ts`, which
decides from GitHub's own records alone whether the newest pull request run of `ci.yml` on the pull
request's head tested exactly the queue commit's files: the head contains the queue's base, no other
pull request from the branch and no retarget came after the head arrived, `main` was not rewritten
since, the run started after GitHub's first record of the head arriving, and every job of that run
passed, every required check among them. Nothing a run says about
itself counts. A release's pull request evidence (ADR 0071, #207) reads the same records through the
same function, `pullRequestRunIntoMain` in `scripts/release-github.ts`. Its `QUEUE_REUSE` setting is
`reuse`: when the files match, every other job runs one step that names that run and reports success
under its own name. It was `report` first, running every job and noting what it would have reused,
until 28 live queue verdicts had been compared with real queue runs (ADR 0120 §5); setting it back to
`report` turns reuse off, in a reviewed change like any other. A pull request's run and `main`'s push
run always run everything. `tests/ci-already-passed.test.ts` holds the workflow to that wiring (every
step guarded, no job skipped, `installer` still `always()`, the setting pinned) and proves the decision
against a stubbed GitHub, every way it must decline included. To see what a queue run decided, open
its `queue-reuse` job.

**Database roles (ADR 0084, phase P1a).** Each scenario's database is provisioned exactly as an
installation is, with the SQL `pnpm database:provision` emits: migrations run as its owner role and
everything else as its runtime role, which is neither a superuser nor an owner. The disposable
cluster's superuser URL (`EKKLESIA_TEST_POSTGRES_ADMIN_URL`) only creates, provisions, and drops
databases and roles, and is used by the few suites `tests/integration-roles.test.ts` names with
their reasons (the TLS transport suite). The historical upgrade suites restore their old installation
with that authority, then convert it and run the upgraded Core as the roles (phase P1b). A fixture that needs
DDL runs it as the owner. `core/tests/database-roles.integration.ts` proves what each role can and
cannot do, Doctor's `database.*` checks, and the owner-rights objects of D10; see
[Database roles](database-roles.md).

**PostgreSQL readiness.** Both Compose files (`infrastructure/compose.yaml` and
`deploy/compose.yaml`) check PostgreSQL's health over TCP, not the Unix socket. On a fresh volume the
image first runs a temporary server that listens only on the socket, before it creates
`POSTGRES_DB`. A socket check called that server ready, so `up --wait` could return before the
database existed (issue #177). Only the real server listens on TCP. A healthy container still is not
proof that a particular database exists: a script that writes into one through `compose exec` first
calls `postgres_wait_for_database` (`scripts/lib/postgres-readiness.sh`). That waits, bounded, until
the database answers a query over TCP, using the container's own password inside the container.
`pnpm test:postgres-readiness` (CI `infrastructure-smoke`) proves both against a real PostgreSQL. It
holds the image's first start at the moment its database does not exist, so the check does not
depend on timing.

The live suite proves fresh read-only planning, initial and incremental application, genuine
no-op behavior, exact applied checksums and history, edited or corrupt history rejection,
whole-batch DDL rollback, Drizzle breakpoint execution, real advisory-lock concurrency and
timeouts, lock release after failure, exact destructive approvals, and public-error sanitization.
It does not make migrations automatic during Core startup.

It also proves ADR 0048's retained history for an uninstalled module end to end, with real
discovery: Core's committed migrations (the newest one withheld at first) and the module template
installed in a modules directory outside the repository are applied, the module writes a row, and
its directory is removed. Planning then reports the module's history as retained, and the withheld
Core migration applies with the module absent. The module's table and row survive. Reinstalled, the
module's history validates strictly again with nothing pending, its row is intact, and a reinstalled
package whose applied migration changed is refused. A history row for an absent module is retained
and reported, never fatal, while an unknown row belonging to an installed module is still rejected
without repair.

A dedicated set of scenarios exercises the committed Core identity migration against real
PostgreSQL: read-only planning on a fresh database, applying it and confirming exactly the four
expected `ekklesia_core_*` tables and their indexes exist, a genuine no-op on a second apply, Core
executing before a fixture module migration in one batch, previously applied module-only history
staying byte-for-byte unchanged once Core is introduced, and a later module migration's failure
rolling back cleanly without damaging the already-committed Core identity migration or leaking the
advisory lock.

**Migration runner safety (ADR 0084 P3).** `core/tests/migration-runner-safety.integration.ts`
starts each case from an installation with this release's Core, provisioned with owner and runtime
roles, and presents one module whose single migration is the case. It proves:

- each transaction-control statement, in a module migration and in a Core migration, is refused, and
  nothing commits;
- each change to Core's objects that `database-trust-boundaries.md` §14.4 lists is refused, including
  the ones undone within the migration, and a module's own `md5` put first on the path cannot hide
  one;
- a deferrable constraint trigger is refused, including one that defers itself again when fired
  early, one an earlier release left (in a run of Core's migrations only, before work a Core
  migration queued for it runs at commit, in a run that only reconciles the grants, and before any
  module's migrations, naming none), one on a Core table the integrity check does not cover, and one
  whose table is moved into Core's namespace; a module's deferrable foreign key still defers to
  commit, and Core's own capture still runs at commit in a migration run, a module's change to a
  captured Core table included;
- each kind Doctor's `database.owner-rights` fails is refused when a migration adds it, an object
  already present is not, and a module's own allowed kinds apply;
- a broken protection left by a Core migration rolls the run back;
- an interrupted run leaves no history row and no module object;
- the data-change limit stays as stated.

Every refusal leaves Core's catalog unchanged, and its error contains no migration text. Run against
`main` before P3, 47 of its 60 tests fail. `core/tests/migration-runner-safety.test.ts` holds the
runner's order of checks and its errors on a scripted database, and
`core/tests/postgres-migration-database.test.ts` the containment's quoting.
`core/tests/database-roles.integration.ts` shows that owner-rights objects left from before P3 stay
Doctor's to report, and that only a trigger on a Core table among them blocks `migrations:apply`.

A second dedicated suite (`apps/api/tests/api-http.integration.ts`, included in the same
`pnpm test:migrations:integration` run) starts the real `apps/api` HTTP server against a freshly
migrated disposable database and exercises it with real HTTP requests: public sign-up (with no
automatic session, per `autoSignIn: false`), explicit sign-in producing a host-only
`HttpOnly`/`SameSite=Lax`/secure session cookie and fixed `{"ok":true}` body containing no token,
`/api/v1/principal` for both the authenticated and anonymous shapes, sign-out actually invalidating
the session, a malformed or missing cookie
resolving as anonymous, duplicate sign-up creating no second identity row, two distinct accounts
producing identical principal shapes with no elevation and no owner/role/permission data at the
database level, no plaintext password ever stored, the password policy's exact length boundary (14
rejected, 15 accepted, 128 accepted, 129 rejected; ADR 0101 §3), CORS never returning an allow-origin header for
an untrusted origin, Better Auth's handler being unreachable outside `/api/auth/*`, a database
outage during principal resolution producing a sanitized `503` rather than a false anonymous `200`,
starting the API against an unmigrated database creating no tables at all, and a clean listener/pool
shutdown.

The browser-authentication chain in that live suite also creates a development identity, invokes
Core's real single-use platform-owner bootstrap for that existing id, signs in through the real HTTP
transport, presents the returned cookie to `/api/v1/principal`, and reaches protected Dashboard
navigation with the owner authority. It proves composition across identity, authorization, and the
Dashboard resource; because production signup is prohibited, it deliberately does **not** claim to
prove a production first-user enrollment path.

A dedicated group within that suite proves session-store readiness against the real database rather
than a mock, since that is the only place a broken store looks exactly like an anonymous request: a
request carrying no cookies and one carrying only an unrelated cookie both resolve as anonymous
while issuing **no** identity database work at all; a request presenting the configured session
cookie against a dropped session table, a dropped column, and a revoked `SELECT` privilege each
produce a sanitized `503 PRINCIPAL_RESOLUTION_FAILED` with no relation name, column name, SQL, or
driver text in the body or the logs; and a genuinely expired or unknown session against a healthy
store still resolves as anonymous.

The same suite also proves Better Auth's own origin/CSRF protection is production-equivalent under
the test runner, not just in a plain Node script: a no-cookie first authentication attempt succeeds
from a trusted browser origin and is rejected (`403`, no permissive CORS header, no leaked detail)
from an untrusted one; a cookie-bearing state-changing request (sign-out) is rejected the same way
from an untrusted origin, and the presented session remains valid afterward, proving the rejected
request never reached sign-out logic. See
[ADR 0012](../architecture/decisions/0012-identity-origin-csrf-protection-under-test.md) for why
this previously could not be reproduced reliably under Vitest (Better Auth's own default silently
skips these checks whenever `isTest()` is true, unless `advanced.disableOriginCheck` is set
explicitly) and how the fix removes that gap entirely. A further scenario forces a real identity
database failure and asserts, against actual `console.error`/`warn`/`log` output, that Better
Auth's own internal error logging — configured explicitly in `core/src/identity/runtime.ts` — never
emits a raw exception, SQL, connection detail, or the rejected request's origin.

A dedicated group in the API suite also drives Pass 3's explicit-grant invariants through a real
authorized grants-management session: a malformed non-UUID revoke returning a sanitized `400` with
no database work, a canonical unknown UUID returning `404`, a scoped create body returning `400`
with nothing written, normalized-impossible/non-canonical/past expirations returning `400`, an
equivalent creation returning a sanitized `409` that names no existing grant, a bounded paginated
list traversed across three pages with relationship grants absent from every one, and one HTTP
revocation clearing every unrevoked legacy equivalent with a per-row audit entry.

A third dedicated suite (`apps/api/tests/module-database.integration.ts`, included in the same
`pnpm test:migrations:integration` run) proves `context.services.database` against a real,
installed test module (`core/tests/fixtures/module-database-integration/db-facade/` — never the
repository's live `modules/` directory, and invisible to normal discovery/Doctor/`modules:validate`
unless a test explicitly points discovery at it): the module's own table does not exist until its
migration is explicitly applied, and constructing the pool or an executor never creates it; `start`,
`stop`, and an authorized HTTP handler all receive the identical `ModuleRuntimeServices` object,
proven by reference equality; a real authorized mutation persists and a later read observes it,
gated by the same permission/trusted-Origin enforcement every other module route uses; a real
committed transaction persists and a real rollback (a deliberate unique-constraint violation)
leaves no partial mutation; a module deliberately catching a real PostgreSQL failure returns its
own response untouched, while an uncaught one sanitizes to the existing
`MODULE_HANDLER_FAILED` boundary with no leaked SQL, error text, or path; and a `stop` hook's write
completes and is independently verifiable, through the harness's own administrative connection —
never the API's own pool — before that pool closes. See
[ADR 0016](../architecture/decisions/0016-module-database-access.md).

**A change of modules that isn't decided yet** changes nothing that undoing it couldn't take back
([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md) §6):

- `apps/api/tests/module-changes-undecided.integration.ts` runs the real API as a process of its own. A
  new version of a module writes its own tables and another module's, replaces and deletes stored files,
  gives and takes away access, and has work that calls an outside service. The API is cut off and starts
  again by itself, is stopped as when the change is undone, and at last the change is decided: until
  then only tables have changed, and from then on all of it is done, once.
- `core/tests/module-tables.integration.ts`, on a PostgreSQL of its own, copies every module's tables,
  lets a migration and starting modules change them, and puts them back: the same dump as before, with
  who may use them, and nothing of Core's touched. Provisioning then gives them back to their modules.
- `core/tests/module-hold.test.ts`, `module-door.test.ts` and `module-storage.test.ts` cover the order of
  what waits, a start that waits for it, and a failure of the work itself.
- `tests/installer-modules.test.ts` cuts a change off after every step, and the installer suite's
  `releases` part does it all with real packages.

A fourth dedicated suite (`core/tests/database-tls.integration.ts`, included in the same
`pnpm test:migrations:integration` run) proves the production PostgreSQL transport policy against a
real TLS-enabled PostgreSQL rather than against the shape of an options object: a trusted
certificate whose identity matches the host connects and is confirmed encrypted through
`pg_stat_ssl`; a certificate that does not chain to the configured CA is refused
(`UNABLE_TO_VERIFY_LEAF_SIGNATURE`); the same server reached through an address its certificate does
not cover is refused (`ERR_TLS_CERT_ALTNAME_INVALID`); the identical connection *without* the
policy's pinned `checkServerIdentity` succeeds, which is the concrete gap the policy closes; and
`verify-full` cannot be satisfied by a plaintext-only endpoint. Every CA, certificate, and private
key is generated at test runtime into a temporary directory and deleted afterwards — **no private
key material is ever committed to this repository** — and the disposable container is removed in
`afterAll` even when an assertion fails. See
[ADR 0018](../architecture/decisions/0018-identity-session-resolution-and-database-transport.md).

`core/tests/database-pool.integration.ts` (in the same run) holds Core's three connection pools
(`createValidatedPostgresPool`, the identity database, the authorization database) to what a
database restart does to a connection a caller holds for a transaction (#229). pg's pool listens
for errors only on its idle clients, so a checked-out client whose connection ends emits an `error`
nothing hears, an uncaught exception. For each pool it ends the session from outside, once between
two statements of a transaction and once during a statement that the caller then rolls back, and
requires the transaction to fail, no uncaught exception, and the pool to serve the next query.

A fifth dedicated suite (`core/tests/module-lifecycle-store.integration.ts`, included in the same
`pnpm test:migrations:integration` run) proves the module enablement store against real PostgreSQL:
that migration `0004` really creates `ekklesia_core_module_state` with exactly the four columns and
the one declared CHECK constraint the schema states — and, load-bearingly, that `enabled` has **no
column default**, so the platform's default for a newly discovered module is genuinely the absence of
a row rather than a materialized decision nobody made; that a decision survives a completely new
connection; that the upsert is idempotent on `module_id` and bumps `updated_at` in place rather than
inserting a second row; that a malformed identifier is rejected before it reaches PostgreSQL and the
empty-string case is refused by the database too; and that a record for a module which is no longer
deployed is retained and simply ignored by resolution, so redeploying restores the decision.

The API suite additionally drives the whole lifecycle end to end against a real database and real
fixture modules: a disabled module's compiled entrypoint is never imported (proven by its
`register`/`start`/`stop` markers staying empty), its routes return the platform's ordinary `404`,
its UI artifact and inventory and navigation entries are all absent, and its neighbours run normally;
a module blocked by a disabled required dependency is explained over HTTP with a structured reason
naming that dependency and no filesystem path anywhere in the payload; a change made through
`PUT /api/v1/module-lifecycle/<id>/enabled` reports `restartRequired: true` while the module
demonstrably keeps serving, and is applied only by the next start; and a disabled module's migrations
are still discovered, because deployed schema ownership is not runtime enabled state. See
[ADR 0028](../architecture/decisions/0028-module-operational-lifecycle.md).

A sixth dedicated suite (`core/tests/module-configuration-store.integration.ts`, included in the same
`pnpm test:migrations:integration` run) proves the module configuration store against real
PostgreSQL: that migration `0005` really creates `ekklesia_core_module_configuration` with the
composite `(module_id, key)` primary key, the declared CHECK constraints, and **no column that could
hold secret material**; that a replace is transactional, whole-document, and scoped to one module so
another module's rows are untouched; that stored values survive a completely new connection; that an
oversized value is refused by the application *and* by the database; that a store error never carries
the offending value; and — the security-relevant one — that a module id or key is only ever data in a
parameterized column, so an injection attempt is a validation error and the table still exists
afterwards.

The API suite additionally proves the configuration boundary end to end: a secret's value never
appears in any response (including when a row for that key is planted directly in storage), a
declared-but-undeclared key, a wrong JSON type, a constraint violation, and a `secret` key each fail
with a distinct sanitized code and store nothing, a reserved property name such as `__proto__` is
rejected without touching `Object.prototype`, and a module blocked by its own configuration is absent
from the mountable UI inventory exactly like a disabled one. See
[ADR 0029](../architecture/decisions/0029-module-configuration-and-secrets.md).

A seventh dedicated suite (`core/tests/module-storage.integration.ts`, included in the same
`pnpm test:migrations:integration` run) proves the object-storage contract against a **real
S3-compatible server** — the SeaweedFS service the repository's Compose file already pins, brought up
alongside PostgreSQL by the same harness, so this adds no new CI infrastructure.

It exists because mocking would have hidden a real divergence: probing the pinned SeaweedFS 4.28 image
directly showed that `CreateBucket` on an existing bucket reports `BucketAlreadyExists`, **not** AWS's
`BucketAlreadyOwnedByYou`. A provider treating only the AWS spelling as success would have failed on
every second boot against this repository's own development storage, and no unit test would have
caught it. (SeaweedFS 4.53, pinned since #45, answers with the AWS spelling;
`core/tests/module-storage.test.ts` now holds the 4.28 spelling, through the real SDK reading a real
409.) The suite pins that idempotency, plus a real round trip with content type and unquoted
ETag preserved, streaming a body without buffering, a Web stream going straight into a `Response`,
prefix listing and real pagination, a missing object mapping to a structured not-found error carrying
no endpoint or XML, two modules declaring the same logical bucket staying genuinely isolated on one
server, the longest bucket name the mapping can produce being accepted, a real connection failure
mapping to `STORAGE_PROVIDER_UNAVAILABLE`, and a bucket surviving the deletion of every object in it.

Beside it, `core/tests/module-storage-traversal.integration.ts` (same harness) proves that an object
key cannot leave its bucket (#201). It provisions two modules' buckets and first shows the threat is
real on the pinned server: a raw SDK client, configured like Core's, reads bucket B's object through
bucket A with `../<B>/…`, both directly and through a presigned URL fetched without path
normalization. It then pins that every traversal, aliasing, and percent-encoded dot or separator form
is refused with `STORAGE_KEY_INVALID` by `get`, `head`, `put`, `delete`, and `createReadUrl`, through
the facade and directly at the provider, leaving B's objects byte-for-byte unchanged and A empty of
planted objects. Look-alike characters (fullwidth dots and solidus, the two-dot leader) stay literal
names inside A. Ordinary, nested, dotted, and Signage-shaped keys (`assets/<uuid>/original.png`)
still read, sign, deliver, and delete, and so does an object written straight to the bucket as an
earlier release would have written it.

An eighth suite (`core/tests/module-delivery.integration.ts`, same harness) proves direct browser
delivery against that same live server, because every claim it makes is a property of the agreement
between the signer and the provider rather than of code in this repository
([ADR 0031](../architecture/decisions/0031-direct-object-delivery.md)). It pins: a delivery URL
returning the object with its content type intact to an ordinary credential-free `fetch`; the same
object being refused **without** the URL's authorization, so delivery can never be quietly "fixed" by
making a bucket public; tampered signatures, swapped keys, and swapped buckets all rejected; expiry
actually enforced; a `Range` request answered directly with `206` and a correct `Content-Range`;
repeated calls inside a window returning a byte-identical URL so browser caches and URL-keyed DOM
elements hold; `Cache-Control` never outliving the URL; an optional download filename; and two
modules' identical logical bucket names resolving to different objects.

Its most load-bearing tests concern the **browser delivery origin**. They sign for a public origin and
replay the request against the real backend through `node:http` with an explicit `Host` header —
which `fetch` cannot do, since `Host` is a forbidden header name there and it would silently send the
wrong one and prove nothing. Together they establish that a signature survives a reverse proxy that
preserves `Host` (even across TLS termination, because the scheme is not signed), that it fails when
a proxy rewrites `Host`, and that a URL signed for the internal endpoint cannot be rewritten to the
public one afterwards — which is the entire reason the delivery origin is a signing input rather than
a post-processing step.

An Announcements-shaped fixture in the same file models the real slideshow: it lists its own slides,
filters images, builds a delivery URL for each, and fetches every one directly. It is written to
demonstrate what it *cannot* say — its whole world is a `ModuleStorage` and two names from its own
manifest — and it asserts that the module's durable state holds keys while only the URL carries
host detail. It also proves that forty URLs cost no provider round trips.

A ninth suite (`apps/api/tests/email-verification.integration.ts`, same harness) proves email
verification and password recovery **end to end**
([ADR 0038](../architecture/decisions/0038-email-verification-and-password-recovery.md)). Everything
in it is real: a disposable PostgreSQL, the actual HTTP transport, the actual Better Auth endpoints,
the actual SMTP provider, and an in-process `smtp-server` accepting the message. The verification and
reset links are **extracted from the delivered message** and then followed verbatim — the API is
bound to a port reserved before it is configured, precisely so the emailed URL is the one the test
resolves rather than one it had to rewrite. A fake mail function would have proved that a callback
ran and nothing about whether the resulting link works.

It pins: an unverified account refused a session with `403 EMAIL_NOT_VERIFIED` and no cookie; the
full unverified → emailed link → verified → signed in path; a malformed and an expired token
reported as separate reasons on the host's own landing; verification replay as an idempotent no-op
that mints nothing; a reset link that changes the password, invalidates the old one, is consumed on
use, and signs every existing session out; the password policy (ADR 0101) enforced at reset
through the same seam as every other path; an unknown address answered byte-identically to a real one; a
mail-less installation answering identically while recording `MAIL_NOT_CONFIGURED` out of band;
attacker-supplied `redirectTo`/`callbackURL` values refused, and a *trusted* one still ignored
because the link is rebuilt from configuration; public signup still refused; and a paired device row
untouched across a human password reset.

The expired-token case is the one place any test constructs a token rather than reading one from a
delivered message: the verification token is a plain HS256 JWS over the auth secret this suite
configured, so an already-expired one is forged from that secret with `node:crypto` rather than by
waiting an hour.

**Nothing here reaches the internet and no live credential exists anywhere in it.**

`apps/api/tests/initial-owner.integration.ts` additionally proves the trusted-bootstrap exception:
that the owner is created verified (asserted in the database *and* through a real browser sign-in),
that neither bootstrap nor sign-in needs any mail configuration, that an adopted identity is marked
verified too, and that the exception is narrow — an ordinary account created by the identical trusted
creator stays unverified and is refused.

Browser-side, `surfaces/shell/tests/auth-recovery.test.tsx` proves the host-owned screens: that an
unverified sign-in offers verification rather than a credentials error and never renders the
Dashboard, that recovery shows one generic completion state whatever the address, that a repeated
submit sends one email, that a mismatched confirmation is blocked before anything is sent, and that a
reset token never reaches `localStorage`, `sessionStorage`, the DOM, or the address bar. The landing
parser is exercised as the pure function it is, including that it names no destination at all.

`core/tests/identity-verification-boundaries.test.ts` reads the repository itself for the properties
no runtime assertion can make: that the identity feature names no SMTP detail, that no Ekklesia
schema gained a token column and no identity code hashes or compares a token, that nothing
interpolates a token, link, address, or body into a log line, that a device has no email, password,
or verification concept, that no browser source imports Better Auth or Core's mail, and that the
shell's uses of browser storage are exactly three: the sidebar's expanded/collapsed mode
([ADR 0058](../architecture/decisions/0058-dashboard-shell-navigation-and-lucide-icons.md)), the
pre-paint appearance cache
([ADR 0062](../architecture/decisions/0062-account-area-and-synced-appearance-preferences.md)), and
which navigation groups this browser keeps folded shut
([ADR 0067](../architecture/decisions/0067-administrator-owned-navigation-groups.md)).
`localStorage` is named once by the entry point and once, read-only, by the pre-paint script. There is
one write of each fixed key, one removal of the appearance key, and no storage API in any file that
holds the reset token.

Module navigation
([ADR 0063](../architecture/decisions/0063-module-navigation-contract-manifest-v9.md)) is proven at
each layer:

- `packages/contracts/tests/module-navigation.test.ts` covers manifest v9: icons, pages, order, every
  unsafe path, duplicates, nesting, and bounds. It also accepts the byte-exact released Signage 0.1.5
  manifest (`tests/fixtures/`) as version 8 with no navigation, and refuses `navigation` in a
  version 8 document. It also accepts the byte-exact released Signage 0.2.0 manifest as version 9
  with no `landingLabel` or icons, and holds the optional landing label, the optional landing and
  page icons (the curated registry, malformed names refused),
  ([ADR 0069](../architecture/decisions/0069-module-landing-entry-and-single-page-modules.md)) to the
  page-label grammar.
- `core/tests/module-discovery.test.ts` discovers that released v8 module and a v9 module side by
  side, and refuses an escaping page path.
- `apps/api/tests/dashboard-routes.test.ts` serves a v9 module's icon, resolved landing label, and
  pages and their icons beside its descriptor, the module's own name as the landing label when none is
  declared, and `{ icon: null, landingIcon: null, landingLabel: <name>, pages: [] }` for v8.
- `apps/api/tests/dashboard-host-routes.test.ts` holds the shell's icon names equal to the contract's
  set, and the host namespaces plus platform pages equal to Core's reserved top-level names.
- `surfaces/shell/tests/module-navigation.test.tsx` mounts real module artifacts through the loader's
  Shadow DOM boundary. It covers:
  - roots, declared pages, detail routes, unknown pages, and disabled modules;
  - Back and Forward and refresh with no remount;
  - the sidebar's icons and nested pages, collapsed, and in the drawer;
  - the navigation capability, including refused paths;
  - module → Settings → Back to the exact page, and every unsafe return target falling back.
- `templates/module/tests/module-ui.test.ts` renders the v9 template's pages from the host's
  location.
- The deploy smoke's real Chromium drives the v9 template through its pages, a deep link, refresh,
  Back and Forward, the drawer, and module → Settings → Back. With
  `EKKLESIA_SMOKE_MODULE_RELEASE_DIR` it runs the released v8 Signage package as well.

Navigation groups
([ADR 0067](../architecture/decisions/0067-administrator-owned-navigation-groups.md)) are proven at
each layer:

- `core/tests/dashboard-groups.test.ts` covers group names (composition, length, control and
  direction-override characters, look-alike collisions), the platform icon set, whole-arrangement
  validation, and migration `0010`'s exact, additive statements.
- `core/tests/dashboard-navigation.test.ts` and `dashboard-flat-modules.test.ts` keep ADR 0027's
  resolution rules and flatness invariant, plus group icons and leaving out empty groups.
- `core/tests/dashboard-store.integration.ts` uses real PostgreSQL. It creates, renames, re-icons,
  and deletes groups; applies whole arrangements atomically; refuses stale and invalid ones without
  writing; serializes concurrent creates and arrangements; and upgrades an installation arranged
  under migration `0009` to `0010` without changing a row.
- `apps/api/tests/dashboard-routes.test.ts` covers every endpoint: empty and turned-off-only groups
  left out, the editor's view (turned-off modules kept, stale placements and display-only modules
  never shown), each body's closed validation, `409`s, one write per arrangement, unchanged module
  descriptors and addresses across moves, and every mutation refused without the permission or from
  an untrusted origin.
- `surfaces/shell/tests/module-focused-navigation.test.tsx` drives the real `HostApp` through the
  module context
  ([ADR 0068](../architecture/decisions/0068-module-focused-dashboard-navigation.md),
  [ADR 0069](../architecture/decisions/0069-module-landing-entry-and-single-page-modules.md)). For a
  module with pages: the non-interactive, never-selected header; the landing entry first, labelled by
  `landingLabel` or the module's name (never a generic "Home" or "Overview"), selected at the root;
  optional entry icons in the sidebar, the rail menu, and the drawer, and none (no placeholder) for
  an older module; pages in order at their routes; the back arrow;
  Settings and its return target; deep links, refresh, Back and Forward; ungrouped and grouped
  modules; no remounts; the collapsed rail's menu; and the drawer. For a module with none: the global
  navigation, with no back arrow or header, in the sidebar, the rail, the drawer, and Settings.
- `surfaces/shell/tests/navigation-groups.test.tsx` drives the real shell: three levels and their
  active states, addresses that never include a group, per-browser folding and its storage,
  revealing a deep link's group, the collapsed rail's group menu, and the drawer.
- `surfaces/shell/tests/navigation-settings.test.tsx` drives Settings → Navigation against a stateful
  fake API: creating, renaming, and deleting groups; every Move menu action with focus kept on the
  moved item; pointer and touch dragging, including Escape and cancel; undo on failure; stale
  reload; the sidebar following; and the Settings overview card.

The account area
([ADR 0062](../architecture/decisions/0062-account-area-and-synced-appearance-preferences.md)) is
proven at each layer:

- `core/tests/account-preferences.test.ts` covers the closed preference model, its strict parser, the
  table's typed columns, and that the migration's `CHECK` lists equal the model.
- `core/tests/account-store.integration.ts` uses real PostgreSQL. It proves defaults without writing a
  row, saving each value, partial updates, isolation between two people, persistence across a new
  connection, the database refusing an out-of-model value, and the cascade on delete.
- `apps/api/tests/account-routes.test.ts` covers the routes. Anonymous and device callers are refused,
  only the session's account is ever read or written whatever the request names, there is no route
  that addresses another person, and validation, `Origin`, body limit, failures, and CORS preflight
  all behave as specified. It also holds Core's value sets equal to the design tokens'.
- `apps/api/tests/api-http.integration.ts` runs two real accounts over real HTTP sessions, with the
  same isolation proven end to end.
- `surfaces/shell/tests/appearance-preference.test.ts` covers the cache, the pre-paint script (run in
  the DOM), and the one handle over the ADR 0060 controller.
- `surfaces/shell/tests/account-appearance.test.tsx` covers the account control's identity, both
  pages, live switching, saving, reverting on failure, reconciling with the account, cross-tab
  following, sign-out forgetting, and the phone drawer.
- The deploy smoke's real Chromium checks Light and Dark rendering, reload persistence, an emulated OS
  change, reduced motion, a module's Shadow DOM following the theme, and phone width.

The Stage 1 review corrections
([ADR 0064](../architecture/decisions/0064-stage-1-shell-review-corrections.md)) are proven here:

- `surfaces/shell/tests/dashboard-routes.test.ts` reads Discover's own page at `/settings/discover`,
  Installed beneath it, and `/settings/discover/browse` and `/settings/discover/updates` only as
  aliases that respell to `/settings/discover` and `/settings/discover/installed` (ADR 0127); and
  `/settings/general` only as an alias for Branding, which respells to `/settings/branding` (ADR 0129).
- `surfaces/shell/tests/settings-navigation.test.tsx` covers:
  - the Settings overview's summaries, read only for what the person may see;
  - Discover with no Browse child, its parent and child marking, and the collapsed rail showing
    Discover alone;
  - the aliases respelled in place, keeping `?return=`, and General listed nowhere (ADR 0129);
  - no display-pairing block in the sidebar or drawer, and no field focused on arrival;
  - the collapsed geometry left to the stylesheet;
  - the sticky phone header and the drawer opening from it.
- `surfaces/shell/tests/devices-settings.test.tsx` covers Settings → Devices (ADR 0138): the list by
  room, empty and refused states, the Add device flow focusing each next step and keeping what was typed
  through each refusal, a device's own page saving each field, removal behind a product dialog, and the
  Rooms dialog, by keyboard, by menu, and by dragging.
- `packages/ui/tests/tokens.test.ts` holds the checkbox and radio indicators to tokens: never
  `accent-color`, and the strong accent for the selected state.
- None of these defects showed until the product was assembled, so a change to the shell's layout
  also gets a real-browser look at wide, collapsed, and phone widths in Light and Dark.

Installing, updating and removing modules from the Dashboard
([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)) is proven here:

- `surfaces/shell/tests/modules-pages.test.tsx` covers Discover and Installed: what each person may
  do, each change followed from its question to its result, a page opened while a change runs, and
  every way a change ends.
- `surfaces/shell/tests/module-installer-protocol.test.ts` holds what the Dashboard reads and asks for
  to the exact answers of the API, and `apps/api/tests/module-installer-routes.test.ts` runs those
  same requests against the real routes.
- `surfaces/shell/tests/server-presence.test.ts` and `server-away.test.tsx` cover the short absence of
  a server that starts again: which answers mean it, the line that says so, and what is read again
  once it is back.
- `tests/installer-modules.test.ts` and `tests/installer-module-updates.test.ts` run the server's side
  against stand-ins for Docker, GitHub and systemd (`tests/fixtures/module-requests/host.sh`): what is
  refused, what an interruption at each step leaves, and that every failure puts everything back.
- Updating the platform itself ([ADR
  0152](../architecture/decisions/0152-the-platform-is-updated-from-the-dashboard.md)) is proven the same way:
  `tests/installer-update-copy.test.ts` (the copy, and putting it back),
  `tests/installer-update-trial.test.ts` (the trial, the decision and the undo, with an end at every line of
  the journal) and `tests/installer-platform-update.test.ts` (getting ready, what is asked, the plan and its
  timer). That last one holds what the installer writes to the documents in
  `core/tests/fixtures/platform-update/`, which `core/tests/platform-update.test.ts` and
  `apps/api/tests/platform-update-routes.test.ts` read. `core/tests/kept-session.integration.ts` covers who stays signed in.
- The page that answers meanwhile (ADR 0152 §9): `surfaces/shell/tests/waiting-page.test.ts` and
  `waiting-client.test.ts` (its words, and when it opens the Dashboard), `apps/api/tests/waiting-server.test.ts` (what
  each request is answered with), and `tests/installer-waiting-page.test.ts` (who has the API's name and address at
  every step, that there is never nobody and never both, and that nothing of it stays). The installer and the page are
  tested with the same states, `surfaces/shell/tests/fixtures/waiting-states.jsonl`.
- What an owner sees and asks for on **Settings → System**: `surfaces/shell/tests/platform-update-page.test.tsx` (every
  step, against a server that answers as the API does), `platform-update-copy.test.ts` (every state in words) and
  `tonight.test.ts` (3 AM in the church's time zone, also over a change of the clocks).
  `apps/api/tests/platform-update-routes.test.ts` has the page's own code read every state that the installer writes.
- People who are working meanwhile (ADR 0152 §10): `apps/api/tests/server-notice-routes.test.ts` (what they are told and
  when), `surfaces/shell/tests/server-return.test.tsx` (that they are told, that nothing they typed is lost or sent twice
  or for someone else, and that only they reload the page), `server-presence.test.ts` and `unanswered-changes.test.ts`.
- `tests/installer-update-proxy.test.ts` covers the installation's own proxy in an update: how the new one is tried
  beside the old one, and that the old one comes back, with its files, when the new one doesn't answer as it did.
- `apps/api/tests/permission-records-startup.integration.ts` proves that a start that fails suspends
  nobody's access. `core/tests/permission-review.integration.ts` and
  `core/tests/permission-recovery.integration.ts` cover what comes back with a module and what waits.
- `apps/api/tests/http-drain.test.ts` holds the API to a prompt stop while an open page keeps asking:
  every change of a module stops it once.
- The rest is in [the API's guide](api.md) and `deploy/README.md`.

The second review's corrections
([ADR 0065](../architecture/decisions/0065-display-setup-phone-forms-and-drawer-scroll-lock.md)) are
proven here:

- `apps/api/tests/device-pairing.integration.ts`, on real PostgreSQL:
  - with **zero** modules installed, a screen at `/display/setup` pairs as a platform display with
    no permission;
  - the display can describe itself, an administrator cannot impersonate it, and revocation works;
  - an administrator can choose the module a platform display shows at approval;
  - a module display's own request cannot be redirected, and unknown keys and modules are refused.
- `apps/api/tests/module-display-routes.test.ts` serves `/display/setup` and the display host with
  zero display modules, and only with device support.
- `core/tests/device-pairing-schema.test.ts` pins migration `0009` to its three additive statements.
- `apps/api/tests/device-pairing.integration.ts` also changes a display from nothing to a module,
  between two modules, and back. It checks that the display keeps one identity, name, and credential,
  that the module descriptors follow, that the history rows are kept, and that revoked displays and
  bad requests are refused.
- `packages/ui/tests/select-menu.test.tsx` covers `SelectMenu`:
  - its combobox and listbox semantics, and no native select;
  - the keyboard: arrows, Home, End, type-ahead, Enter, Space, and Tab;
  - Escape closing it without closing a surrounding dialog;
  - pointer and outside presses, the disabled state, and token-only styling.
- `surfaces/shell/tests/display-app.test.tsx` covers a running module display:
  - moved to another module, or refused while still paired, it goes to `/display/setup`;
  - an unpaired screen still shows a code;
  - a person previewing the page is never moved;
  - while the server doesn't answer it says that it is connecting, asks again at least every ten seconds, and
    doesn't blink meanwhile.
- `surfaces/shell/tests/display-setup-app.test.tsx` covers the setup page:
  - it pairs with no module and waits, named;
  - it opens the module it is set to show;
  - it opens a module as soon as one is set;
  - it returns to a code when revoked;
  - it never pairs on a server failure.
- `surfaces/shell/tests/scroll-lock.test.ts` covers:
  - the root locked and its previous styles restored;
  - drags outside the drawer cancelled, and drags inside it allowed except past its ends;
  - pinch left alone;
  - the scroll position restored unless a new page opened.
- `surfaces/shell/tests/settings-navigation.test.tsx` covers the drawer locking and releasing the
  page, and a wide screen never locking.
- `surfaces/shell/tests/viewport.test.ts` keeps zoom available on both shell pages.
- `packages/ui/tests/tokens.test.ts` holds text controls at 16px or more on phones and touch screens.
- `packages/ui/tests/interaction.test.tsx` checks that the focus trap returns focus without scrolling.
- The deploy smoke checks:
  - `/display/setup` and a module-less pairing request through the proxy, in both topologies, so in
    the same-origin run with no module at all;
  - in real Chromium, a screen in its own browser context at `/display/setup` showing a code, being
    added through Settings, and then opening its chosen module, or waiting, named;
  - the setup steps on the API origin;
  - the page locked behind the open drawer and released after;
  - the pairing field at 16px or more on a phone.
- The display-device step `server-away` (`scripts/lib/deploy-smoke-display.mjs`) stops the API under a display that
  plays: with Signage it must go on changing its pictures, without a black or an error frame. A second screen that is
  switched on meanwhile says that it is connecting, and plays by itself afterwards. Signage's repository runs the steps
  it lists in its `ci/display-scenarios` against a pinned platform.
- iOS Safari's own zoom and pull-to-refresh are not reproducible in Chromium, so a change here also
  needs a look on a real iPhone.

Unit suites (`core/tests/module-storage.test.ts`, `core/tests/module-storage-lifecycle.test.ts`) use an
injected in-memory provider and never touch the network. They prove the parts the protocol cannot:
binding determinism and collision-safety, scoping and cross-module isolation, key validation, lazy
provisioning and retry-after-failure, configuration validation and credential redaction, and the
lifecycle integration including dependency propagation. They also own the delivery bounds, which need
no server at all: every out-of-range lifetime refused rather than clamped, every download filename
that could inject a response header refused, and the module-facing surface pinned so a new accessor
cannot appear unnoticed. See
[ADR 0030](../architecture/decisions/0030-host-provided-module-object-storage.md) and
[ADR 0031](../architecture/decisions/0031-direct-object-delivery.md).

Phase 7A pass 5 adds realtime evidence at every boundary
([ADR 0032](../architecture/decisions/0032-native-module-realtime-transport.md)). Contract and Core
unit suites prove channel grammar, module/permission scoping, staged registration, mandatory initial
snapshots, atomic snapshot-plus-subscribe, sequence ordering, payload/container limits, latest-state
coalescing, subscriber limits, exact shutdown behavior, per-module publisher deactivation, sanitized
errors, and that modules declaring no realtime continue unchanged. Browser SDK/shell suites prove
that the public contract has no server dependency or transport vocabulary, descriptors and local
channels are strictly contained, credentials are host-owned, reconnect requires a fresh snapshot,
terminal EventSource failure cleans up listeners, and explicit unmount is idempotent.

`apps/api/tests/module-realtime-routes.test.ts` exercises permission-before-allocation, the
snapshot/update wire envelope, lack of replay ids, stream headers, comment keepalives, forced
five-minute reauthorization through a short test-only override, shutdown closure, sanitized
subscriber failures, and the explicit `HEAD` refusal that prevents an infinite discarded body from
retaining a subscriber. `apps/api/tests/module-realtime-live.test.ts` binds an actual Node
HTTP server on an OS-assigned loopback port and drives an Announcements-shaped module through real
discovery, registration, startup, two live SSE clients, fanout, disconnect cleanup, reconnect with a
fresh latest snapshot, and shutdown. Every bind, fetch, stream read, cancellation, cleanup poll, and
listener close is bounded; the test also pins an opaque signed delivery URL byte-for-byte. It uses no
PostgreSQL or object-store double because neither belongs in realtime transport.

The live PostgreSQL API suite adds lifecycle composition evidence: an enabled module's realtime route
is live while disabled and dependency-blocked modules have no route, just like their HTTP/UI
surfaces. Its real SSE fetch/read/cancel path is bounded and migrations remain independent of runtime
enablement. During realtime development, run the focused live Node suite repeatedly as well as
`pnpm verify` and `pnpm test:migrations:integration`; consecutive runs are specifically intended to
catch retained timers, listeners, subscribers, or loopback servers.

Phase 7A pass 6 adds display evidence across the same boundaries
([ADR 0033](../architecture/decisions/0033-display-kiosk-host-contract.md)). Contract tests prove the
manifest v6 hard cutover, optional role combinations, module-owned non-public display permission,
and collision rejection. Discovery tests prove inert compiled-artifact validation, containment,
symlink collision detection, deterministic diagnostics, and that modules without a display remain
valid. Builder tests prove the exact `src/ui/index.tsx` / `src/display/index.tsx` sources,
deterministic role order, preflight/compile atomicity, no runtime-entrypoint overwrite, and identical
browser/CSS boundaries.

Core/API tests prove independently frozen primary and display publication records, exact anonymous
artifact routing, permission-gated stable page and descriptor routes, eligible/running lifecycle
filtering, sanitized failures, and startup-time frozen host assets. Surface tests prove principal-
first descriptor bootstrap, the role-neutral host context, full-viewport mounting without Dashboard
chrome or static module imports, late-import cleanup, manual retry, realtime reuse, and unmount.
The canonical template builds and mounts both artifacts through `parseModuleUiExport`; contract
fixtures also retain no-display and backend-only cases. These are code-only tests: display hosting
adds no PostgreSQL, object-store, or Docker requirement beyond the existing suites.

A further suite (`apps/api/tests/initial-owner.integration.ts`, same harness) covers the initial
platform-owner bootstrap ([ADR 0035](../architecture/decisions/0035-initial-platform-owner-bootstrap.md)).
It deliberately does not stop at asserting rows: a fresh installation is bootstrapped and the
resulting account is then signed in through the exact browser-facing login transport, its principal
read from `GET /api/v1/principal`, and used to open a platform-owner-protected resource that stays
closed to an anonymous caller. Anything less would prove a user was written, not that an operator can
reach their dashboard.

Every scenario runs with `publicSignupEnabled: false` — the production posture — so nothing can
accidentally depend on the signup route a real deployment does not have, and one scenario asserts
that a freshly bootstrapped deployment still refuses `POST /api/auth/sign-up/email`. The suite also
pins the guard (a second run creates no owner, changes no password, and leaves no stray identity),
the password policy (ADR 0101) and email validation coming from the identity system rather than a
CLI-specific policy, a refused piped password changing nothing, an adopted Account and a completed bootstrap
never asking for a password, the installation's domains applied from a base URL alone, an invalid
origin stopping the command before any password, adoption of an existing identity without touching its password, refusal of a
credential-less row *without* consuming the single-use sentinel, a partial failure that stays
recoverable by rerunning, and five racing invocations yielding exactly one owner, one sentinel, and
one user row.

The command itself is exercised as a real child process — success and failure exit codes, the
password arriving on standard input and never in `argv`, `--password` refused, a missing
`DATABASE_URL`, and an unmigrated database refused rather than silently migrated — with assertions
that neither stdout nor stderr contains the password or the connection string.

A further suite (`apps/api/tests/device-pairing.integration.ts`, same harness) proves display device
pairing end to end against real PostgreSQL and the real HTTP transport
([ADR 0036](../architecture/decisions/0036-managed-device-identity-and-pairing.md)). None of it is
mocked: a screen with no identity is refused the descriptor but served the page it needs, asks to be
paired, and receives a code; a real platform owner — created by the Pass 1B bootstrap and signed in
through the real login transport — looks the code up and approves it by name; the screen collects its
credential from a real `Set-Cookie` and then opens the real display descriptor and a real realtime
stream; and the owner revokes it, after which both fail while the device still holds its cookie.

The suite also pins the properties that make the design safe rather than merely working: that the
raw credential appears nowhere in the database or in any response body, that the permission is taken
from the display declaration and not from a request that tried to name `core.devices.manage`, that
someone who knows only the code (an onlooker reading a television) is issued nothing, that anonymous
callers, a paired device, and a cross-origin administrator are all refused approval, that one code
cannot be approved twice or claimed into two credentials under a race, that re-pairing produces a
fresh identity while the old credential stays dead, and that a browser holding both a human session
and a device cookie remains a person.

Device authority itself is proven without a database in `core/tests/authorization-device.test.ts`,
which is mostly a list of things a device must *not* acquire: authority from being a principal, from
an `authenticated` baseline, from platform ownership, or from a user grant. Its ports are wired to
answer "yes" to every human question, so any accidental fall-through into a human path would flip
those assertions.

A further suite (`core/tests/module-database-abi.integration.ts`, same harness) proves Core's Module
Database ABI v1 executor against real PostgreSQL
([ADR 0050](../architecture/decisions/0050-module-database-abi-v1.md)). Nothing it asserts is mocked,
because every claim is a property of PostgreSQL or of the protocol:
- one statement per `query`, enforced by PostgreSQL's extended protocol rather than by parsing, so
  semicolons inside literals, identifiers, and comments are never mistaken for a second statement;
- every allowed parameter category bound exactly, and every refused one refused before PostgreSQL
  sees it;
- the decoding table for each type the ADR names;
- PostgreSQL's SQLSTATE preserved while its message, detail, constraint, and values are hidden;
- commit, rollback, isolation levels, read-only, no retries, and an aborted transaction never being
  committed;
- callback-scoped savepoints;
- a forgotten `await` rolling back instead of committing, while a rejected callback (one half of a
  failed `Promise.all`) keeps its own error;
- transaction-control SQL sent through `query` detected only after PostgreSQL has run it: Core
  cannot undo a module's own `COMMIT`, so the suite pins what it does do: it refuses everything
  after, never commits, and destroys the connection;
- duplicate object-mode columns found only after a mutation ran, unless it ran in a transaction;
- revoked executors reaching nothing.

The suite's database is created with deliberately hostile defaults: a non-UTC time zone, a non-ISO
date style, `sql_standard` intervals, `escape` bytea output, and reduced float digits. So every
decoding assertion also proves the executor pins its own session settings. The pool-safety cases use
a one-connection pool, which proves the next borrower gets a connection with exactly the database's
defaults after every failure class: no transaction, setting, temporary table, listener, or advisory
lock carries over. The same is true after a connection the server terminated. Parameter validation,
decoding from text, option validation, error sanitization, and scope bookkeeping are also unit-tested
without a database in `core/tests/module-database-abi.test.ts`.

Outbound email is proven against a **real SMTP server** rather than a mock
(`core/tests/mail-smtp.integration.test.ts`, [ADR 0037](../architecture/decisions/0037-host-provided-outbound-email.md)).
`smtp-server` — the reference implementation from the same project as the client — runs in-process,
so this needs no container and adds no CI infrastructure. **No test sends real email, and no live
credential exists in this repository or in CI.**

It pins the things only a server can settle: a delivered message whose envelope sender and `From:`
header are the *host's* configured address rather than anything a caller chose; both bodies and a
reply-to arriving intact; authentication succeeding and its refusal mapping to a sanitized
`MAIL_REJECTED` that echoes neither the password nor the server's response text; a mailbox refused at
`RCPT TO` mapping to `MAIL_RECIPIENT_INVALID` rather than a generic failure; a refused connection
mapping to `MAIL_PROVIDER_UNAVAILABLE`; a server that accepts a connection and never greets hitting
its deadline instead of hanging; a `starttls` transport refusing to continue when the upgrade is not
offered; `verify()` connecting without sending anything; and one `send` producing exactly one
message.

`core/tests/mail-contract.test.ts` covers the boundary with no network at all, and is mostly
negative — the contract's job is to make an impossible message impossible to construct. It also pins
that a validated message has no `from` key, which is the structural reason no feature can spoof a
sender. `core/tests/mail-boundaries.test.ts` asserts the properties no runtime test can: the SMTP
dependency exists in Core alone, no browser-facing package imports it, module SDKs have no way to
send, no HTTP route references the mail module, Core's mail code names no provider hostname and
never mentions disabling certificate verification, and `.env.example` documents the variables with
no password value.

The shared snapshot-window reader (`core/src/events/`, Stage 2 plan task 7) is proven by
`core/tests/snapshot-reader.integration.ts` in the same run. It creates fixture tables shaped like
ADR 0075's event log and ADR 0080's audit store in a disposable database (no Core migration), and
steps every concurrency case on separate connections so the test, never timing, decides commit
order: out-of-order commits by position and by transaction id, a transaction committing mid-window,
a crash mid-window, two readers with fencing, restore checks A and B, and connection cleanup.
`core/tests/snapshot-reader.test.ts` covers the PostgreSQL 13 floor at its seam and the reader's
definitions in `pnpm verify`. What it guarantees is in [snapshot-reader.md](snapshot-reader.md).

The event log's storage (Stage 2 plan task 10) is proven by `core/tests/event-log.integration.ts`
in the same run, as the runtime role, against Core's real migrations. It covers:
- an event if and only if its change committed: Better Auth's sign-up, update, and deletion, Core's
  bootstrap command, and direct SQL;
- no version gap after a rollback, and same-stream contention resolved in commit order, including a
  waiting transaction with the smaller transaction id;
- one event per row for `COPY`, `MERGE`, `INSERT … ON CONFLICT`, and multi-row statements;
- every direct write, `TRUNCATE`, and function call refused with `42501`, and the capture function
  refused on any other table or trigger;
- `TRUNCATE` of the Account table refused in every form, and identifier changes refused, for the
  owner too;
- the protection check and Doctor failing, sanitized, on a disabled, missing, altered, or unexpected
  protection, and Doctor's exact privilege check;
- restore check A;
- the stated shared-role limit.

`core/tests/event-log.test.ts` checks the migration against the release's constants in
`pnpm verify`. What it guarantees is in [event-log.md](event-log.md).

The event dispatcher (Stage 2 plan task 11) is proven in the same run, as the runtime role, by four
suites that share `core/tests/support/event-installation.ts`:
- `core/tests/event-delivery-transitions.integration.ts`: every delivery transition and its refusals
  as plain SQL, the way any runtime-role caller could make them; the stated shared-role limit; the
  retry schedule and parking under an injected clock; the bounds, including the deferred-stream limit
  under two concurrent callers; operator records in the same transaction; restore, re-baseline,
  retention, expiry, and the ceiling;
- `core/tests/event-dispatcher.integration.ts`: ADR 0075 slice 3's concurrency tests through the
  dispatcher, each stepping commits explicitly, with an in-process probe module. It also proves that
  a reconciler past its deadline, or whose claim was lost, can change nothing;
- `core/tests/snapshot-reader-functions.integration.ts`: task 7's reader cases against the
  function-backed consumer cursor;
- `core/tests/event-template.integration.ts`: the built template module, through the module runtime
  and the dispatcher: `created` once across a restart and a simulated restore, `deleted` only once
  `absent`;
- `core/tests/event-restore.integration.ts`: the restore tests on real clusters. It starts its own
  PostgreSQL containers, as the TLS suite does, using the job container's network in CI. A `pg_dump`
  is restored into a new cluster and re-baselined there; a same-cluster restore and a physical copy
  of the data directory are shown never to be mistaken for one. `core/tests/event-delivery.test.ts` and
`core/tests/account-event-registration.test.ts` run in `pnpm verify`. What it guarantees is in
[event-delivery.md](event-delivery.md).

Each module's own database login (ADR 0153) is proven in the same run by
`core/tests/module-logins.integration.ts`, on databases provisioned as an installation's is:
- the login is a bounded role without attributes, memberships, or anything it owns;
- it reads and writes its own tables, no other module's, one whose name begins the same included, and none
  of Core's, and may execute only Core's functions for a module's transaction;
- the runtime role reaches no module's table;
- another module's password, and one session more than its bound, are refused;
- provisioning again closes a removed module's login, opens it when the module is back, repairs one that
  somebody changed, and changes every password with a new secret;
- a role that has a login's name without its marker is never taken over, and no migration is applied for a
  module without a login.

That a module's migrations run as the owner of its tables (ADR 0153 §5) is proven beside it by
`core/tests/module-migrations-as-module.integration.ts`:
- everything they make belongs to that role, and the module's login uses it, a cascade included;
- PostgreSQL refuses each of 19 ways out, with its SQLSTATE: another module's tables, Core's, a schema, a
  role, and every way back to the owner role;
- one that replaces the function it runs in gains nothing, a type named like one of PostgreSQL's never runs in
  Core's own checks, a name without the module's prefix is refused, and no setting outlasts the module's turn;
- a run stops where a module's roles or the owner of its tables aren't right, a removed module's included,
  and provisioning repairs it without touching a row;
- while that owner may do more than it should, through a grant, everybody's rights, a membership or an
  attribute, none of the module's SQL runs, so another module's row stays as it was;
- the SQL that names a removed module's role gives the same names as the code, for long names too.

`core/tests/migration-runner-safety.integration.ts` runs the runner's own rules both ways, with the separate
roles and with one role for everything.

`apps/api/tests/module-start-failure.integration.ts` shows that the API stops, naming the module, before
any module's code runs when a login is missing or refused. `core/tests/module-roles.test.ts` and
`tests/installer-module-logins.test.ts` cover the names, the secret, and the installer's part in `pnpm
verify`.

Core's part of a module's transaction (ADR 0153 §4, migration 0030) is proven in the same run by
`core/tests/module-transaction-functions.integration.ts`, on such logins:
- the functions work there with the module's own change, together or not at all, though the login can
  read none of Core's tables;
- they act as the module the login's marker names, and refuse every other session, a superuser's too;
- another module's consumer is `E1N01`, and the runtime role can't execute these forms;
- they decide as the code they replaced: the same suspended permission for 280 random cases, the same
  record, and the same refusals.

The security audit (`core/src/audit/`, Stage 2 plan task 8) is proven by
`core/tests/security-audit.integration.ts` in the same run, against Core's real migrations, stepping
every concurrency case on separate connections: a record rolls back with its change and a failed
append fails the grant; every grant change yields exactly one record, sealed once; appends never
wait on each other; update, delete, and truncate are refused, also as a replica; out-of-order and
mid-window commits are sealed exactly once; bounded batches; two sealers and a fenced one; an
interrupted batch and a dead holder; a disabled, re-enabled, dropped, or replaced protection stops
sealing; an altered, missing, removed, or reordered entry is reported at its sequence number, while a
consistent rewrite is honestly *completeness cannot be established*; restore checks A and B; and the
import of the authorization audit. `core/tests/security-audit.test.ts` pins the canonical form and a
known record hash, the action schemas, the writer's refusals, and the migration's agreement with the
code, in `pnpm verify`. What it guarantees, and what it cannot yet, is in
[security-audit.md](security-audit.md).

Its capture path (task 9) is proven by `core/tests/security-audit-capture.integration.ts`: every row
of ADR 0080 §5's coverage table, operation by operation, with no token, hash, or address stored; a
service write recorded once, not twice, while an unrelated change in the same transaction is still
recorded; a rolled-back write leaving nothing and a committed one
surviving its connection's death; a record that cannot be written failing the write; firing as a
replica; concurrent sign-ins; forged attribution caught by the consistency check; table and boundary
records sealed into one chain; and the SQL and TypeScript client functions agreeing.
`apps/api/tests/auth-audit.integration.ts` runs Better Auth for real: one record per sign-in,
sign-out, reset request, password change, and verification; failed sign-ins with and without an
Account (no address stored); refused and expired tokens; a flood bounded with its suppression record;
a refused grant change leaving only its boundary record under the response's `X-Request-Id`; failed
sign-in timing with the store blocked; and sign-in latency with and without the trigger. Their unit
counterparts are `core/tests/security-audit-boundary.test.ts` (the recorder's bounds and accounting)
and `apps/api/tests/auth-audit.test.ts` (request ids and which exchanges are recorded).

**The password policy** (Stage 2 task 24a, pull requests 1 to 3;
[ADR 0101](../architecture/decisions/0101-password-security-policy.md)):
- **`core/tests/password-policy.test.ts`** (unit), the policy function:
  - length in code points of the NFKC form: 14 refused, 15 and 128 accepted, 129 refused, an emoji
    counted once, a combining mark joined to its letter;
  - the address rule, and the derived rule with its bounded decoration and substitutions: the
    allowance counted at both ends together and never removed only in part, a character at a context
    word's edge kept as the word's, and `@` read as `a` as well as nothing;
  - passphrases that hold context words, accepted;
  - only the context sources that are present;
  - the expected constructions, including passwords of nothing but whitespace and separators;
  - no candidate in an evaluation.
- **`core/tests/password-enforcement.test.ts`** (unit), the seam:
  - the outer bounds;
  - every path's classification: evaluated, passed through, or refused, including path-less and
    unclassified calls;
  - §2a's context, from the body, the token, or the session, and each resolution failure failing
    closed with a `503`;
  - the refusal hook's trusted client address;
  - a failing hook changing nothing;
  - **the upgrade guard,** pinning the pinned Better Auth's `password.hash(` call sites.
  - **the common-password list at the seam:** a listed password refused as `PASSWORD_COMMON` and
    reported as `common`; a damaged list failing closed with a `503`, hashing and reporting nothing,
    while sign-in's hash still works.
- **`core/tests/password-list.test.ts`** (unit), the bundled list (§4):
  - listed passwords that §5's rules accept, refused, with their upper-case, capitalized, and
    full-width (NFKC) variants;
  - passphrases accepted;
  - a list with one byte changed, one entry short, one byte too many, or empty, and a missing or
    unreadable one, each refusing every password before any rule, in fixed words with no path;
  - loading and lookup with `fetch`, `net` and `dns` refused.
- **`core/tests/password-list-pin.test.ts`** (unit): the list file, its manifest, and the digest
  pinned in source agree; the size is within decision B's 1,000,000; the entries are sorted without
  duplicates.
- **`tests/password-list-build.test.ts`:** the build script over a fixture corpus of 256 ranges, with
  no network:
  - each response validated whole (an empty, cut-off, out-of-order, or zero-count range is refused,
    and nothing from it kept);
  - byte-identical results at any parallelism, through injected faults and retries;
  - a range that keeps failing stops the walk; an interrupted walk resumes and ends identical;
  - a resume only under the walk's own parameters: a larger or smaller `--keep`, another
    `--count-hashes`, or a result recording no parameters is refused, and so is a reused result whose
    snapshot breaks its invariants;
  - the selection: the N most prevalent, truncated, sorted, with a manifest recording how and from
    which snapshot;
  - a selection only from a checked walk: a snapshot that isn't the one `walk.json` pins, one that
    breaks an invariant (out of order, a hash twice, a zero count, too few records, a partial record)
    even with its digest pinned, a `walk.json` that doesn't describe a whole walk, and a missing walk
    are each refused, and no list or manifest is written.
- **Doctor:** `core/tests/doctor.test.ts` covers `identity.password-list` passing with the bundled
  list, failing (and the installation not ready) for a missing, unreadable, or damaged one, and a
  reader that throws.
- **`core/tests/new-password-prompt.test.ts`** (unit), the host commands' prompt: re-asking a
  refused password with its reason, stopping after 3, the confirmation, and the piped path; and
  stopping at once, on a terminal or from a pipe, when the list is damaged.
  With the breach check on: a compromised entry asked for again, and a degraded check printed once.
- **The breach check** (`core/src/password-breach/`, ADR 0101 §6):
  - **`core/tests/password-breach-checker.test.ts`** (unit, a fake transport and a fake clock, so no
    real time):
    - at most two variants, sent together, as 5-character prefixes only;
    - found by either variant, even when the other failed;
    - count 0 is padding;
    - each failure degraded, never thrown;
    - one 2-second deadline shared by both requests and the wait for a slot;
    - 4 in flight, with every slot released after timeouts;
    - 60 a minute, all or nothing for two requests;
    - the breaker's 3 checks, 60 seconds, and single probe;
    - `busy` neither counting nor resetting it;
    - *the breaker under concurrency* (review of #316), each step driven by hand: an evaluation
      queued behind four in flight rechecks the breaker and sends nothing once it has opened;
      results from evaluations that began before it opened neither close it nor extend it; only the
      designated probe closes it, and nothing else is sent while the probe is out; and a result from
      an earlier generation never counts toward opening it again;
    - *the rolling budget* (review of #316): requests counted from when they are sent, not when
      reserved (waiters that send at 1.5 s still count at 61,499 ms, and free their capacity at
      61,500 ms, not 60,000 ms); the 61st request busy at 59,999 ms and sent at 60,000 ms; 70
      evaluations at the same instant sending exactly 60; and a reservation that sent nothing
      returned.
  - **`core/tests/password-breach-client.test.ts`** (a real local HTTPS server, its certificate made
    by `openssl` for the run):
    - exactly `GET /range/<prefix>` with padding, the product's User-Agent, and `Connection: close`;
    - HTTPS only;
    - no redirect followed;
    - 503 invalid;
    - at most 1 MiB;
    - a trickling body ended by the deadline;
    - unreachable and untrusted servers unavailable;
    - a cancelled request's late error absorbed;
    - nothing but the cause class returned;
    - the padded-answer grammar;
    - Doctor's fixed-prefix probe.
  - **`core/tests/password-breach-policy.test.ts`** (unit):
    - no request for a password a local check refuses;
    - compromised, accepted and degraded outcomes;
    - a throwing checker failing open;
    - the handoff: made only by the early check, reused once for the identical candidate, ignored
      for another candidate, when expired, or outside its scope (concurrently too), never made from
      outside, printing nothing, and never standing in for a local check;
    - fully offline with the check off, with `fetch`, `http`, `https`, `tls`, `net` and `dns`
      refused.
  - **The seam** (`password-enforcement.test.ts`):
    - a degraded check reported once;
    - a found password refused as compromised;
    - a throwing checker never stopping a reset;
    - a handoff reused with no request;
    - nothing in a request's body, query or headers supplying one.
  - **Doctor:** off passes; reachable passes, unreachable warns; a throwing probe warns; a malformed
    setting fails, never showing its value.
  - **The API's setting** (`apps/api/tests/config.test.ts`), and its documentation in the env
    example (`tests/deploy.test.ts`).
- **`core/tests/identity-reset-limiter.test.ts`** (unit, the real runtime): the reset rule's bucket,
  shared when no trusted address is present whatever a forwarded header says, and one per trusted
  address.
- **`tests/password-policy-builder.test.ts`:** every Better Auth instance in Core and the API takes
  the options builder, and nothing else sets password bounds.
- **`apps/api/tests/password-policy-mirror.test.ts`:** the shell's mirrored bounds and messages equal
  Core's.
- **`apps/api/tests/password-policy.integration.ts`** (live PostgreSQL, the runtime role, the real
  API), ADR 0101 §2's mandatory proofs and the maintainer's named points:
  - **the seam's proofs:**
    - a reset evaluated with the Account its token names;
    - development sign-up evaluated the same way for a new and an existing address;
    - sign-in's timing hash passed through;
    - an authenticated change evaluated with the session's Account;
  - **reset tokens and sessions:**
    - a refused reset spends no token and ends no session;
    - a context lookup that throws a raw error fails closed with a `503`, spends no token, ends no
      session, reports nothing, and leaks nothing;
  - **concurrent request isolation:** concurrent resets each evaluated and recorded against their
    own Account and correlation id;
  - **the reset limiter:** 5 submissions a minute per trusted client address, in direct mode
    (socket peers; a spoofed `X-Forwarded-For` ignored) and behind a trusted proxy, and the emailed
    link never counted;
  - **audit and privacy:**
    - one `auth.password.refused` per refusal, with its reason class and correlation id;
    - a burst flood-bounded to 20, with its suppression record;
    - no candidate in any audit row, log line, or response;
    - nothing recorded for a password either of Better Auth's outer bounds refuses before the
      seam, under 15 or over 512 code units, and its token left unspent;
  - **existing passwords:** an Account whose stored password has 8 characters still signs in.
  - **the breach check (§6),** against a stub HTTPS range server:
    - a compromised password refused at reset, recorded as `compromised`, with one 5-character
      prefix sent and the token left usable;
    - a `503`: the password set, one `auth.password.check.degraded` (`invalid-response`, outcome
      `failed`), and no prefix, path or address in any audit row, log line, or response;
    - recovery while the service is down, through the API's own setting;
    - no handoff taken from a request;
    - off by default: nothing sent.
  - **the common-password list (§4):**
    - a listed password refused at reset as `PASSWORD_COMMON`, recorded as `common`, with the token
      still usable;
    - an API started with a damaged list: one fixed `[PASSWORD_LIST_UNAVAILABLE]` line and no path,
      every reset a `503 PASSWORD_CHECK_FAILED` with the token unspent and nothing recorded, and
      sign-in still working.
- **Compromise recovery's credential commands (ADR 0102 §15):**
  `core/tests/account-recovery.integration.ts` (live PostgreSQL, the owner role) proves that
  `accounts:end-every-session` ends every session and outstanding token with one record per run,
  that `accounts:invalidate-passwords` gives each Account a different hash nobody knows and keeps
  other sign-in methods, that a failure part way changes and records nothing, that a sign-in in
  flight commits and is then ended, and that the built command refuses the runtime role and any
  reason but `recovery` and prints no secret. `apps/api/tests/recovery-credentials.integration.ts`
  (the real API) proves an ended session refused on its next request, a cookie signed under a
  replaced identity secret refused (and accepted again under the old one, as the control), the old
  password and an earlier reset link refused after invalidation, and the ordinary reset working.
- **In the image:** `scripts/check-image.sh` loads the list inside the built image, as its runtime
  user, with no network, and requires the pinned list.
- **The ADR 0079 instance:** `core/tests/identity-transaction-adapter.integration.ts` proves the seam
  on a sign-up instance built over a Core-owned transaction (mandatory proof 2), and on real Better
  Auth over PostgreSQL refuses the server-only, path-less `setPassword`, changing nothing.
- **The initial-owner command:** its tests are in `apps/api/tests/initial-owner.integration.ts`,
  above. With the breach check on, run as the real command trusting a stub range server through
  `NODE_EXTRA_CA_CERTS`:
  - the early check makes the only request (one 5-character prefix), and creation makes none;
  - a degraded check printed once, with the owner still created;
  - a compromised piped password refused, with nothing changed;
  - the owner created while the service is down, promptly;
  - a malformed setting stopping it before any password is read.
- **The owner's terminal reset** (ADR 0117): `core/tests/owner-password-reset.integration.ts`
  proves, on a pool of one connection so nothing can escape the transaction, Better Auth's own reset
  through the seam; the owner's sessions and outstanding reset tokens ended and nobody else's; exactly
  the operator's three records, with the audit verifying; nothing else changed; every non-owner
  refused before and inside the transaction; a predictable or short password refused by the seam with
  everything rolled back; a breach check that can't be reached degrading to the local rules; and a
  deactivation already holding the owner's row seen once it commits.
  `apps/api/tests/owner-password-reset.integration.ts` runs the compiled command on a pseudo-terminal
  (util-linux `script`) against an API with no mail configured: the password never echoed, the
  owner's cookies refused afterwards, the old password refused and the new one signing in, and a pipe,
  `--password`, and a non-owner refused with nothing asked for or changed.
- **The 8-character Account of the 0.2.8 upgrade fixture** still signs in after the upgrade
  (`apps/api/tests/upgrade-0.2.8.integration.ts`, `apps/api/tests/identity-upgrade-compatibility.integration.ts`).

**The administrative Account reads** (task 19a, ADR 0097 §2–§6):
- `core/tests/account-directory.integration.ts` (live PostgreSQL, as the restricted runtime role) —
  the directory's case-insensitive order and its cursor pages, nothing repeated or skipped and no
  totals; search as literal text, `%`, `_`, and `\` included; the status filter; one Account's details
  and whether it is the only active owner; the exact-email lookup finding deactivated Accounts and
  nothing partial; each record's exact fields and no address in any column; a record that cannot be
  written throwing; ADR 0088 §3 still refusing the runtime role any change to Account status; and the
  cursor at the bounds of stored Accounts: paging one, two, and three at a time through display names
  of 4,000 ASCII, 2,000 emoji, 2,600 CJK, and 20,000 characters (the CLI's, unbounded), one built from
  the characters this database's `lower()` lengthens (it asks), and the contract's longest
  identifier, every cursor accepted back and at most 1,032 characters; the database refusing any
  identifier outside 1–128 code points, a new one by migration 0024's creation rule and an existing
  one by the capture, the bound that cursor size rests on; and a cursor whose Account was deleted
  refused rather than ending the list.
- `core/tests/sign-in-email.test.ts` — the lookup's normalization is sign-in's, and the address
  shape check.
- `apps/api/tests/account-read-limiter.test.ts` — both rolling windows at their exact boundaries,
  `Retry-After`, refused requests not counted, one refusal record per Account per hour reserved
  before it is tried, Accounts and limiters kept apart, bounded storage, the sweep, and an
  unreferenced timer. The production clock: with the wall clock (`Date.now`) and the monotonic one
  (`performance.now`) driven apart by hand, a forward or backward wall-clock change expires no
  history, no refusal slot, and nothing in a sweep, undercounts no window, and changes no
  `Retry-After`; the real default clock, unmocked; and an injected clock starting at zero, or one
  that goes back, holding time still.
- `apps/api/tests/account-directory-routes.test.ts` — every route's authorization matrix (the owner,
  each admitted lookup holder, scoped holders, display-name holders without reach, and Accounts
  with none); the order of checks, with what each step counts and records; concurrent requests at
  the limit; malformed bodies, an explicit `null` `status` or `limit` (alone or together) among them,
  each counted with nothing read or recorded, and defaults only for absent fields; read failures; records that cannot be written (`…_NOT_RECORDED`,
  nothing answered); the gate swapped for a stand-in permission; and nothing logged.
- `apps/api/tests/auth-audit.integration.ts`, "Account reads over live HTTP" — the lookup, the
  directory, display names, the catalog, and scope choices through a real API on real PostgreSQL;
  their records; no address in any record; the lookup's limit reached, with `429`, `Retry-After`,
  and one `rate-limited` record; and a database trigger refusing the records so that nothing is
  answered. "Settings contracts over live HTTP" does the same for the catalog, scope choices,
  listing labels, and Settings flags with the built template module
  ([authorization](authorization.md#tests)).

**Your access and Roles & Access** (task 19b, ADR 0097 design §3.4–3.13):
- `apps/api/tests/api-http.integration.ts`, "the shell's access client against the real routes" —
  the shell's own access client (`@ekklesia/shell`), exactly as the pages call it, against a migrated
  API over split-origin HTTP: the Settings flags, the catalog, scope choices, roles, the lookup and
  names, the assignment and grant lifecycle, inspection and the Account's own explanations, a named
  and an unnamed denial, a gone row, and a rate-limited lookup whose `Retry-After` the API's CORS
  answer does not expose. Run it alone with
  `bash scripts/test-migrations-integration.sh apps/api/tests/api-http.integration.ts -t "the shell's access client"`.
- `apps/api/tests/app.test.ts`, "browser-readable response headers" (ADR 0098) — a trusted
  Dashboard origin may read exactly `Retry-After` and `X-Request-Id`; an untrusted origin, a request
  with no `Origin`, and every preflight get no exposed header; methods and request headers unchanged.
  The split deploy smoke's browser (`scripts/lib/deploy-smoke-browser.mjs`, Roles & Access) reads
  `X-Request-Id` from a script on the Dashboard's origin and drives Find to a real rate limit, seeing
  its countdown and its request id.
- `surfaces/shell/tests/access-corrections.test.tsx` (review of #265) — stale explanations, failed
  repeat inspections, typed confirmations with unknown classification, status freshness, coverage
  copy, and the limited Find's headers with their fallback.
- `surfaces/shell/tests/access-invariants.test.tsx` and `access-pages.test.tsx` (unit, no Docker) —
  the pages against `tests/support/access-server.ts`, a fetch-level fake that records every request
  and answers the shapes the parity test proves. The invariants: no inspection unless asked,
  Everywhere only by a deliberate choice, no raw scope or looked-up address anywhere it could leak, no
  link to an unshipped page, no browser-native dialog, a named denial described once per visit, and
  no change retried by itself. Removing the deliberate Where choice, preselecting Everywhere,
  inspecting on mount, or showing a raw scope each fail them; check that again after changing the
  pages by applying such a change and watching the invariants fail.
**Settings → Accounts** (task 19c, ADR 0097 design §3.2, §3.3, §3.17):
- The same parity block, "the directory, its search and filter, its own cursor, and one Account" —
  the shell's `listAccountDirectory` and `loadAccountDetails` against the real routes: the Settings
  response listing `accounts` for the owner only, a literal case-insensitive search, both status
  filters, a cursor passed back untouched, a refused cursor as `400 INVALID_REQUEST`, a detail with
  `onlyActivePlatformOwner`, a missing Account, and an ordinary Account refused both.
- `surfaces/shell/tests/accounts-pages.test.tsx` (unit, no Docker) — against the same fetch-level
  fake, which answers the directory and detail routes as 19a checks them, and can sign out and in as
  another Account. It counts requests exactly, because every read is recorded: one per opening,
  Search, filter change, Show more, Try again, and Start again; none while typing, for a search the
  API would refuse, or when a wait ends. It covers visibility from the Settings response with no
  owner check, the search kept out of the address, history, storage, titles, and every console
  method, the `?status=` filter, focus and the polite count after Show more, an invalidated cursor,
  late and out-of-order answers (also from a fetch that answers a cancelled request), every failure
  state, the rate-limit wait on an injected monotonic clock, details, lifecycle guidance, the last
  owner, copy-only commands and unsafe ids, no lifecycle request, and return targets across tabs.
  The details' defaults are asserted directly (concise by default, design §3.3): the instructions
  are a closed `<details>` holding every consequence and the command, the last-owner warning sits
  outside it, and the page has one link to the Account's access. A closed disclosure's content is
  still in the DOM, so text assertions alone would not prove the default.
  The corrections from the review of #268 have their own regression tests:
  - Find an Account keeps a known wait's countdown and Details (the same elements) while the
    address is edited, and asks nothing; an unknown wait and a found result still clear on edit;
  - an Account's details carry `?status=` from the list and back, and never the search;
  - a later page's `AUTHORIZATION_DENIED` discards the rows and moves focus, while other failures
    keep them;
  - a countdown's text, watched by a MutationObserver over a full wait, changes only inside its
    `aria-live="off"` span until it ends, and every announceable change is held by exactly one
    live region;
  - no live region on the Accounts pages sits inside another (#272), in every failure state of the
    directory's first page, a later page, and an Account's details. A warning is written into the
    area's status notice that was there, empty and hidden, before it, and a danger is an alert. The
    denial's focus target is a group named by its sentence, and the count is not left behind.
- `surfaces/shell/tests/account-commands.test.ts` — the exact templates, ids that may not appear in
  a command (a leading hyphen, quotes, spaces, `$`, newlines, control characters), and a drift test
  holding the templates to `package.json`, `deploy/README.md`, `docs/development/identity.md`, and the
  command's own argument parser.
- **Mutation check.** Apply one of these to the source and run the suites above, expecting a failure
  each time: a command for an unsafe or hyphen-led id, the id before the mode flag, the search in the
  URL, storage, a log, or the request URL, Show more sending the field's text or dropping the filter,
  an invalidated cursor read as a failure, a last page, or restarted by itself, a request while
  typing, a stale answer shown, the directory remounted by the filter, a wall-clock or invented wait,
  a request when the wait ends, another Account's detail shown, the Status panel's instructions open
  by default, the last-owner warning dropped from view, a second link to the Account's access, a
  blank name's email shown twice, a return target to another Account or kept across tabs wrongly,
  the access link without a tab to show, the last-owner notice counted in the browser, Find clearing
  a known wait on edit, the status filter not carried to or from the details, a later page's denial
  keeping the rows (or any `403` discarding them), a live countdown, a status area that is itself
  a live region again, a warning's notice added together with its words, an empty notice left
  visible or an idle area keeping its row, a danger shown as a status, a live region nested in the
  generic failure, the denial's focus target unnamed (or named without a denial), and the count
  left behind by a denial. Keying the directory
  by viewer is defense in depth: every viewer change passes through the sign-in screen today.
- The split deploy smoke's browser (`scripts/lib/deploy-smoke-browser.mjs`, Accounts; the browser
  checks run in the split topology only) opens the directory
  once, proves typing sends nothing, finds the owner by an upper-cased email, keeps it out of the
  address, history state, and storage, and opens their details with the command to copy, with no
  read refused by CORS.
**Permission review, the System card, and Doctor's `permissions.review`** (task 19d, ADR 0097
design §3.14, §3.15, §10):
- The same parity block, "reads the permission review and keeps a switched-off permission switched
  off". The shell's `listPermissionReviews`, `loadPermissionReview`, and `keepPermissionDormant`
  are run against the real routes, after records are shaped by real reconciliations into one of
  each kind:
  - every field the route answers survives parsing, and the parsed list equals the raw JSON;
  - Keep switched off answers the item, and leaves it listed;
  - an expansion is refused with `409`, and a permission nothing waits for with `404`;
  - an Account without `roles.manage` is refused by the gate, which names it.
- "Doctor's permission review agrees with the route": one migrated database, with a real installed
  module and the records shaped by real starts. Each item's kind, module, first host action, and
  absolute link, as Doctor prints them, are the route's own.
- `surfaces/shell/tests/permission-review.test.tsx` (unit, no Docker), against the fetch-level fake,
  which answers the review routes as their `roles.manage` gate does:
  - **States:** every kind, loading, empty, failure, retry, and the calm denial on a direct address.
  - **Requests:** none for anyone without `access.review`, on any surface.
  - **What changed:** the declaration diffs, with the warning tone only for a looser baseline and a
    newly automatic grant. A waiting declaration is never labelled approved.
  - **Who it affects:** every count, none summed. An expansion's counts read "would", never "has".
  - **The rest of an item:** the management panel only when non-zero; host commands only for the
    item's `hostActions`, the dry run first and the source checkout's form under a disclosure.
  - **Keep switched off:** one empty `POST` however often it is pressed. A failure is never retried
    by itself; a `403`, `404`, or `409` reads the item again.
  - **Leaks:** an Account or a scope in an answer never reaches the page.
  - **Stale answers:** a late answer for another permission is dropped, and nothing is kept across
    viewers.
  - **Counts:** on the landing page, the overview, and System, never zero when they failed.
  - **Links:** from refusals, the catalog, Your access, and inspections, for reviewers only.
  - **From the review of #293:**
    - the list explains each kind present once, in a legend, and no card repeats it;
    - a switched-off permission reads the same whether its module was removed or an installed
      version stopped declaring it;
    - Start fresh keeps assignments, and its disclosure names what it leaves alone;
    - a module id that isn't the contract's (in a list, a detail, or a decision's answer) refuses
      the whole answer, with no card, count, or command;
    - Platform's group never collides with a module named `platform`;
    - a stale or refused decision stops showing the item and its actions in the very render that
      sends the replacement request, proven by recording the page when that request is made.
- `surfaces/shell/tests/review-commands.test.ts`: the exact templates, held to `package.json`,
  `deploy/README.md`, and `core/src/cli/permission-records.ts`'s argument rules. Every id the
  contract's grammar refuses gets no command.
- `apps/api/tests/shell-identifier-grammar.test.ts`: the shell's permission, scope-type, and module
  id checks, held equal to `@ekklesia/contracts`' schemas over a fixed and a seeded random corpus.
- `core/tests/permission-review-check.test.ts` and `core/tests/doctor.test.ts`'s
  `permissions.review` block:
  - nothing waiting, each kind, and mixed kinds;
  - a dormant permission with no host action;
  - unreadable records skipped and sanitized, never zero;
  - no database, and no module discovery;
  - the API's input: every installed module, and the running modules' scope types;
  - the Dashboard origin unset, valid, refused, and never the API's;
  - readiness unchanged, and nothing printed beyond ids, kinds, and links;
  - a record whose ids aren't the contract's (shell text, an escape, an option) counted, and never
    printed;
  - a removed module's permission and one an installed module no longer declares, read alike (also
    in the live agreement test).
- **Mutation check.** Apply one of these and run the suites above, expecting a failure each time:
  - **The gate:** the review flag bypassed; the landing count, the overview card, the System card,
    or a refusal's or the picker's link given to everyone.
  - **Declarations:** the waiting declaration shown as approved, an expansion's counts said to hold
    now, a warning for a stricter baseline or none for a newly automatic grant, or a removal badged
    as a fault.
  - **Commands:** every host action offered, or the command's id not validated.
  - **Keep switched off:** offered for an expansion, sent with a body, sent twice, retried, or a
    refusal or stale answer left on screen.
  - **Counts and answers:** a failed count shown as nothing waiting, or an answer's extra fields
    kept.
  - **Pages and routes:** an item page not keyed by its permission, or a review segment
    percent-decoded.
  - **Doctor:** the origin inferred from the API's, unreadable records reported as nothing waiting,
    a warning for what waits, every host action printed, the description printed, or a record's ids
    printed unvalidated.

- **Visual verification** of a page change is a real browser against a real stack, not jsdom: a
  disposable PostgreSQL provisioned with `core/dist/cli/provision-database.js`, migrations applied
  with the template module installed, `apps/api/dist/server.js` behind a TLS proxy on a non-loopback
  test hostname (the identity base URL may not be loopback), and a headless Chromium driven over CDP
  at 360×800, 820×1180, and 1440×900 in light and dark, with axe-core, keyboard-only, forced-colours,
  reduced-motion, and 200% zoom passes.

The protection check (#189) is proven by `core/tests/security-audit-integrity.integration.ts`. Every
case first shows its change really defeats a protection, in a transaction it rolls back: a change
that commits with no record, or a sealed row that can be changed. Then the one shared check names
exactly that change, the sealer stops and logs it, Doctor fails `audit.capture` and does not pass the
chain, and `pnpm audit:verify` fails. Recovery from the release's own migration text resumes sealing
with the earlier links unchanged. The cases are the four reproductions in #189, and a rewritten
recorded digest. Triggers keep their names but change their events, column list, timing, level,
deferral, condition, arguments, or enabled state, or are dropped or pointed at a copy. Functions are
replaced, made `STRICT`, `SECURITY DEFINER`, or of another volatility or `search_path`, dropped,
shadowed earlier on the search path, or overloaded. An extra trigger, a rule, or row security lands
on an audit or captured table. A recorded digest is deleted or changed, and a database, role, or
connection default supplies an attribution flag. A freshly migrated database is clean, each probe is
recorded once under unchanged protections, a reviewed migration that replaces a function is clean
once the release states its digest, and a 0.2.8 database upgraded through the runner is clean
(`upgrade-0.2.8.integration.ts`). `security-audit.test.ts` holds each trigger's definition and each
function's volatility equal to the migration text. Since ADR 0084's P2 the same suite also removes the
append function's definer status, changes its owner, and grants `EXECUTE` on a definer to `PUBLIC`, to
the runtime role where the release does not let it call that definer, or to a third role where it
does; each is named (`function-security-changed`,
`function-owner-changed`, `function-public-execute`, `function-execute-unexpected`) and recovered.
Its last section covers the sealer's and the audit worker's single rows (migration 0015). Each
`DELETE` and `TRUNCATE` refusal on them is listed in the release's constants and refuses the owner,
and a superuser in replica mode too, because it is `ENABLE ALWAYS` (the same trigger enabled for
origin sessions only lets the statement through there). Each refusal disabled, set to
`ENABLE REPLICA`, or dropped is named by every reader and recovered. With the sealer's row absent and
every protection intact, an audited change is refused with the append function's own message and
nothing is written, Doctor fails `audit.sealing` ("Sealer state missing") while `audit.capture`
passes, and `pnpm audit:verify` fails, reporting a restore it cannot rule out.

The strict form itself (ADR 0084 P2, migration 0016) is proven by
`core/tests/security-audit-privileges.integration.ts`, with separate owner and runtime credentials:
the runtime role's direct insert of a record is refused with `42501` before the guard runs; it cannot
set or clear the restore marker, while restore check A still sets it through the definer; appends stay
transactional, a rollback leaves none and a commit exactly one, through Account capture, sign-in, and
grants; a failed append rolls back the change it records; the append function's owner, definer status,
search path, and ACL are exactly the release's, and no Core function is executable by `PUBLIC`; the
runtime role's remaining interim powers (links, the five progress columns, a re-baseline, and the
worker's claim and checkpoint) still work and are named; and Doctor's `audit.privileges` warns, both
for the runtime role and for the owner; and a column grant of the restore marker fails Doctor's
`database.privileges` and is revoked by the next `migrations:apply`. Run against the code before P2, four of its eight tests fail.

The audit worker under its own role (ADR 0084 P4) is proven three ways, with separate owner, runtime,
and sealer credentials.
- **`core/tests/security-audit-privileges.integration.ts`.** The P2–P4 interim's probes are kept as
  refusals for the runtime role, which once succeeded and now fail with `42501`:
  - a link insert;
  - an update of each of the five progress columns;
  - the re-baseline, the claim, and the checkpoint function, even holding the advisory lock;
  - the whole spurious re-baseline sequence, which leaves no marker, no rewritten `xid`, and no
    `audit.restore.detected`.

  The sealer role holds exactly the worker's grants, reads no identity, module, device, or event table,
  and is no superuser, owner, or member. Doctor's `audit.privileges` passes for the runtime role and
  fails for the owner and for a grant restored by hand. `audit.worker` fails while the runtime role
  holds the sealer's lock. A column grant of the restore marker, to either role, is drift that
  reconciliation removes.
- **`core/tests/security-audit-worker.integration.ts`.** It runs the worker process itself as the
  sealer role:
  - one worker seals every record once and signs the head at an orderly stop, releasing both claims;
  - two workers at once seal 200 records with nothing doubled or reordered;
  - a worker killed with `SIGKILL` mid-run is named by `audit.worker`, and the next continues,
    skipping and repeating nothing;
  - the runtime role's and the owner's credentials are refused;
  - a changed protection stops both jobs until it is restored;
  - single-role mode seals with the one role;
  - behind the installer's closed door it changes nothing, in the database or on the host, also when it is
    stopped there; it begins once the door opens; and it says when the chain would keep it from beginning
    (ADR 0152 §6).
- **`security-audit-integrity.integration.ts`.** It names a sealer-only definer granted to the runtime
  role, an event transition granted to the sealer role, and a definer granted to another
  installation's runtime role.

`apps/api/tests/api-http.integration.ts` shows that the API, as the runtime role, takes no sealer claim.

Checkpoints, anchors, and restores (task 12, ADR 0080 slice 3) are proven by
`core/tests/security-audit-checkpoints.integration.ts`, as the runtime role, with a clock the test
moves: the audit worker checkpoints at start, after 15 minutes of new links, daily without them, and at
shutdown, writing no record of its own; it commits to the database before the file, and a crash between
the two is repaired on the next start; an unreadable file is retained and a partial one removed; one
worker holds the claim and a superseded generation is refused; a chain rewritten with every hash
recomputed fails against the signed host file and is never signed; a key registered by a database write
is never trusted; deleting the newest records and checkpoints is *completeness cannot be established*
without an anchor and *truncated* with one, the worker records `audit.restore.detected` and stops until
an acknowledgement that erases nothing; only the re-baseline's own update of a record is allowed, and a
missing sealer row refuses appends (#219); an export verifies with the standalone verifier copied alone
into an empty directory and run with no environment, and a tampered one fails; and the worker process
refuses an unsafe key file and checkpoints with no mail configured. `core/tests/security-audit-restore.integration.ts`
restores real dumps onto real clusters, like the event log's restore suite: onto a fresh cluster with
unsealed records, detected, swept, re-baselined, and a record committed during the re-baseline sealed
exactly once; and an older dump onto the same cluster, found only by the newer anchor on the host, as a
lower bound, and never reported verified without one. `core/tests/security-audit-checkpoints.test.ts`
covers the formats' exact bytes, signature binding, the verification engine's every tamper case, the
export, the checkpoint file and the key file's refusals, Doctor's `audit.checkpoints` and
`audit.anchors`, and the import graphs that keep the key out of the API and the standalone verifier free
of the database and of Ekklesia's packages, in `pnpm verify`. `tests/deploy.test.ts` holds the `audit`
service and its mounts, and the deploy smoke proves the API cannot reach the key.

The export's line reader (#274), in `pnpm verify` with no database:
- **`core/tests/security-audit-export-lines.test.ts`:** the reader against Node's `readline`, kept as
  an oracle. It yields identical lines on 300 generated exports under random chunking. Each deliberate
  difference is pinned by name: U+2028 and U+2029 inside a line, a lone CR refused, malformed UTF-8
  refused. Also every chunk boundary (inside each multibyte character, between CR and LF, either side
  of an LF), the exact 1 MiB bound, a line that never ends refused within one chunk past it, stream
  errors passed through, and early stops closing the stream.
- **`core/tests/security-audit-export-compatibility.test.ts`:** both readers, through
  `audit:verify-export`'s own `main` and `loadSuppliedEvidence`.
  - **The real historical export** (`core/tests/fixtures/security-audit-export-586380d/`, SHA-256
    pinned): it verifies, its signature intact; it serves as an anchor; and rewritten by this
    release's serializer it has identical records, hashes, and links.
  - **Exports written before and after #274:** raw and escaped separators, LF and CRLF, with and
    without a final line ending.
  - **Every refusal kept:** malformed JSON and records, alterations, truncation, the bound, and
    unreadable files.
  - **The two narrowings:** CR or a separator between records, and malformed UTF-8 the earlier reader
    accepted.

The writer's identifier domains (#267, ADR 0099 reconciled by ADR 0100 decision 6):
- **`core/tests/security-audit-account-identifiers.test.ts`** (in `pnpm verify`): each of the three
  Account fields, alone, accepts the matrix ADR 0100 allows (whitespace at an end, NFC and NFD, case
  variants, URL-sensitive punctuation, controls and bidirectional controls, U+FFFD, U+2028 and U+2029,
  128 code points including 128 astral characters) and refuses empty, more than 128 code points, lone
  surrogates, U+0000, and non-strings. Every accepted value is in the envelope exactly. A fixed-seed
  generator holds the writer to `isEkklesiaUserId` and to the rule as stated. Every other identifier
  field of all 66 actions keeps the shared rule, an actor's kind and a target's registered kind alone
  choose the Account rule, and a caller can't bring a target kind of its own.
- **`core/tests/security-audit-boundary.test.ts`:** a refused record is logged as refused, never
  counted as lost, and never starts or ends an outage; legacy Accounts' sign-outs are written.
- **`core/tests/account-audit-identifiers.integration.ts`** (live PostgreSQL, as the runtime role,
  and the owner for host operations): Accounts created before migration 0024, outside the old rule,
  as subject, target, and actor of the bootstrap, directory reads, inspection, grants, roles, status
  changes with sessions ended, device and module decisions, keep-dormant, and the dormant-permission
  purge. Each asserts the change, exactly one record attributed exactly, and nothing unattributed;
  the last-owner rule still holds; a record that can't be written still rolls its change back.
- **Flipped from #267's refusal:** `event-dispatcher` (retry and skip of parked legacy streams),
  `host-commands-exact` (status changes, and the bootstrap's safely shown success line),
  `relationship-grants`, `account-identifier-alignment`, `auth-audit` (sign-in, revoke, sign-out, and
  failed sign-in, nothing lost), and `api-http` (a legacy platform owner administering legacy Accounts
  through the shell's own client, with delegation and deactivation still enforced).

The same suite pins the Better Auth allow list (#193) against the real server. At production rate
limits, a signed-in session gets the same `404` from `verify-password` for the right and a wrong
password, through 300 guesses, with no audit record. Its client uses a source address of its own,
127.0.0.2, because Better Auth 1.7.19's in-memory limiter is one map shared by every instance in the
process. Every other unsupported route is refused identically, and the user, credential, and sessions
are left unchanged. Raw-socket requests try 27 spellings of the path, among them encoded, cased,
slash-padded, dot-segment, `;`, `%00`, and absolute forms, plus five other methods. Each gets a byte-identical
`404` whatever the password, and an `OPTIONS` preflight is answered by CORS alone. Every supported
flow is then driven end to end with its audit record: sign-in, the three revocations, sign-out, the
emailed reset, the resend, and refused sign-up. `apps/api/tests/auth-endpoints.test.ts` fails if the
installed Better Auth publishes a route that is neither allowed nor reviewed. `app.test.ts` proves
that a refused request reads no body and runs no identity code.

### Which kind of timing proof lives where

Pass 4 introduced several deadlines, and their tests deliberately differ in kind:

- **Unit deadline tests** (`core/tests/module-runtime.test.ts`) drive module stop and rollback
  hooks through a short, test-only `hookTimeoutMs` override with manually controlled
  never-settling promises — no real waiting, no sleeps, and an explicit `unhandledRejection` check
  proving a hook that rejects after its deadline stays handled.
- **Real raw-HTTP force-close** (`apps/api/tests/api-http.integration.ts`) binds the real listener,
  opens a real socket, writes a deliberately incomplete request, and proves shutdown force-closes
  it at a short `drainTimeoutMsOverride` and still reaches pool closure.
- **Real TCP connection timeout** (`core/tests/postgres-migration.integration.ts`) binds a loopback
  blackhole listener that accepts the socket and never completes PostgreSQL startup, proving the
  configured connection deadline; the listener and every accepted socket close in `finally`.
- **Real PostgreSQL operation timeout and SQL batching** (same file) use a bounded server-side
  delay only because the deadline itself is what is under test, and disposable databases to prove
  that marker bytes inside literals, dollar-quoted bodies, comments, and quoted identifiers execute
  intact, and that a failure rolls the whole batch back.

Every one of these uses a short **test-only override**; the production defaults (10 s per module
hook, 30 s HTTP drain, 10 s migration connection/query/statement) are asserted separately as
constants and are never waited out.

CI runs the same command in the dedicated `migration-smoke` job. After this change is merged, add
the following pull-request status context to `main` branch protection:

```text
CI / migration-smoke (pull_request)
```

## Module packages

Ekklesia Module Package v1 (ADR 0049) is proven at three levels, all in `pnpm verify`:

- `packages/contracts/tests/module-package.test.ts`: the `ekklesia.package.json` schema, required
  SPDX expression and `LICENSE` inventory entry, target names, and the generated runtime
  `package.json`.
- `core/tests/module-package-verification.test.ts`: the verifier against hand-built archives,
  including what the packager never produces. A valid package verifies and extracts with normalized
  modes. A wrong digest, a corrupted or missing or unlisted file, disagreeing identities, an unknown
  format, unknown transitional metadata, an incompatible target, Node.js range, SDK, or legacy
  database runtime, ABI metadata carrying a forbidden transitional runtime, malformed ABI schema
  metadata, missing or malformed license metadata, missing, unlisted, duplicated, or corrupted
  `LICENSE`, a missing entrypoint, a backend that imports something the package lacks, absolute and
  `..` paths, symbolic and hard links, device nodes and FIFOs, setuid and setgid entries, a second
  top-level directory, and a duplicate entry each fail with their own sanitized code. The backend
  load check runs in a real child process and selects the schema contract from the manifest.
- `packages/module-pack/tests/native-target.test.ts`: the `linux-x64-glibc` target, with a real
  native dependency (`sharp`). The checked-in proof module (`tests/fixtures/native-module`) is
  packed, and the test proves:
  - the package carries exactly sharp's discovered runtime closure, as real files;
  - nothing from another platform, and no development dependency, is included;
  - `runtime` matches what the binaries declare;
  - the reviewed libvips supplement is merged and labelled;
  - two packs from unrelated copies are byte-identical.

  Core's own verifier then accepts the package, and the extracted package runs a real image
  operation in a separate process with an empty environment. Node's resolution hooks and the
  process's memory map show that nothing resolves or loads from outside the package except the
  host's system libraries.
- `packages/module-pack/tests/native-closure.test.ts` breaks the closure rules one at a time, with
  fake native packages built around the real sharp addon's bytes:
  - which platform packages are kept and which are left out;
  - missing and foreign-platform dependencies;
  - version conflicts, links, a foreign machine, and Node.js range conflicts;
  - an unneeded native target.
- `packages/module-pack/tests/supplements.test.ts` proves ADR 0052's mechanism:
  - the documented content-digest algorithm;
  - that the loader refuses anything unreviewed;
  - that supplement material is merged after the package's own and labelled;
  - that a supplement for another version, digest, or licence fails closed;
  - that the shipped libvips supplement is intact and pins the installed package exactly.
- `packages/module-pack/tests/`: the packager against generated fixture modules (payload contents,
  generated `package.json`, metadata, bundled backend with only built-in imports, refusal of native
  and platform-specific dependencies and of unknown or textless third-party licences, explicit
  module SPDX and license-file validation, unchanged `LICENSE` bytes and inventory digest, notices,
  byte-identical archives, normalized tar and gzip headers), and end to end against the built module template:
  packed twice to identical bytes without changing the workspace's install state, verified by Core's
  verifier with a deliberately different Core Drizzle version, extracted elsewhere, and loaded with
  Node's own resolution hooks proving nothing outside the package is resolved. The package contains
  the repository's exact AGPL `LICENSE`, authoritative `AGPL-3.0-or-later` metadata, module-side
  Drizzle but no `transitional.databaseRuntime`, and no tooling-only SPDX parser dependency. Turbo
  builds the template and Core first, and runs the template's own tests (which rebuild its UI in
  place) before these.

## The public package train

`pnpm test:package-release` (the CI `package-release` job) builds the public `@ekklesia/*` package
train, proves a second build from another checkout of the commit byte-identical, and installs
exactly those tarballs into the standalone fixture module, offline, which must typecheck with
`skipLibCheck: false`, build, package, and verify. It needs a clean source tree; pass
`-- --allow-modified` to try uncommitted changes locally. The release rules themselves (set,
versions, manifest inspection, release directory, manifest bytes, the pack hook) are unit-tested in
`tests/public-packages.test.ts`, part of `pnpm verify`. See
[Releases and the public package train](releases.md).

`pnpm test:package-publication` (the CI `package-publication` job, given the `package-release` job's
artifact) runs the publication tool's phases with the real npm 11.21.3 through the npm staging shim
and a disposable, offline Verdaccio 6.11.4 (Docker), never the real registry: the first publication
with the stage-only token, an interrupted run resumed from its evidence, a partial approval, the
placeholders' deprecation, trusted publishing, `latest` moving forward only and never to a
pre-release, the hard stop on a spent version, a submission the run did not record, the
maintainer's attended inspection (`scripts/inspect-staged.ts`, which lists and downloads with the
maintainer's own login and never approves, and trusts the draft's release manifest and evidence only
at the SHA-256 the run's summary states; only a test gives it a registry other than npm's), the
release workflow's own invocation, and npm provenance
verification (`scripts/verify-provenance.ts`) with the Sigstore libraries inside the pinned npm
against a real provenance bundle npm made (`tests/fixtures/provenance/`), offline, with the trust root
that npm embeds (`tests/package-publication.integration.ts`). The tool's own rules are unit-tested
with a stand-in npm and registry in `tests/package-publication.test.ts`, and the verifier's and the
inspection's in `tests/verify-provenance.test.ts` and `tests/inspect-staged.test.ts`, all part of
`pnpm verify`. The verifier's signer identity (the repository's numeric IDs, workflow, ref, trigger
and runner) is built from the one definition the release authorization pins
(`deploy/scripts/release-authorization.mjs`), and a test proves the two agree. Both scripts share `scripts/lib/npm-staging/registry.sh`, which fetches the pinned npm
and starts Verdaccio.

`pnpm test:npm-staging` (a step of the same CI job) proves the npm registry the GitHub-native release
tooling will publish to ([ADR 0108](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)
§15). The real npm 11.21.3, checked against its published integrity, stages, approves and moves
dist-tags through the staging shim in `scripts/lib/npm-staging/`, in front of a disposable, offline
Verdaccio 6.11.4 (Docker): the one-day stage-only token of the first publication, a maintainer's
approval with a one-time password, trusted publishing with an Actions ID token from the fake GitHub,
and the refusals (`tests/npm-staging.integration.ts`). The shim's rules are unit-tested in
`tests/npm-staging.test.ts`, part of `pnpm verify`.

The release automation ([ADR 0070](../architecture/decisions/0070-one-workflow-releases.md),
[ADR 0108](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md),
[Releasing a version](releases.md#releasing-a-version)) is proven at three levels:

- `tests/release-version.test.ts` (part of `pnpm verify`) holds the version rules: a plain
  `MAJOR.MINOR.PATCH`, the next patch only, no downgrade, no existing tag or published version, no new
  minor line without its reviewed change. It also holds the version edit against this repository's
  real files: exactly the sixteen files the manual pull request changed, internal ranges consistent,
  the lockfile untouched, and every drift refused before anything is written.
- `tests/release-github.test.ts` (part of `pnpm verify`) holds the release tooling's GitHub transport,
  against stubbed and loopback servers: a write (and Git) never follows a redirect, so its method,
  body and credential reach only the URL it named; a read follows one only to its own origin or an
  approved HTTPS download origin (GitHub's release storage, fixed in the code); and the credential
  never crosses to another origin.
- `tests/release.test.ts`, `tests/release-module-ranges.test.ts` and `tests/release-workflow.test.ts`
  (part of `pnpm verify`) run the release phases against the in-process fake GitHub
  (`scripts/lib/fake-github/`), with the real repository's rulesets and a release App, and a stand-in
  registry: who may release (both actors) and from where, the releases made before the move to
  GitHub, CI checked by the identity of the app and workflow that reported it (and ADR 0071's
  pull-request evidence), one release at a time decided by durable state and the maintainer's record
  of unfinished releases (never a draft), the state a version is in (fresh, resumable, recorded, or
  refused), the release commit being exactly the version edit, the sealed release
  manifest, recording the draft, branch and tag before npm (concurrently, and with a ruleset that
  would stop it), the staging evidence kept in the draft and used again only at the SHA-256 the
  earlier run's summary states, or on a rerun that of the copy the run kept as its own artifact
  (never one swapped in, nor one removed), one release authorization per version (the statement
  built by its one definition from the checked records, an earlier authorization in the kept copy or
  GitHub's attestation store handed on only when it covers exactly this release and refused
  otherwise, a draft manifest that was authorized never replaced, the copy kept on
  `release-authorization/v<version>` only under rules the release App itself cannot bypass, and
  never moved or deleted by the App or an owner, a new run of a kept version finishing it with the
  kept manifest, evidence and records instead of its own, and a kept copy of another release, with
  another sealed file or with files missing or added publishing nothing), finalizing to an
  immutable release that carries exactly the authorized files and the bundle, the
  module-ranges gate's verified releases and reviewed records with no way to override a refusal (the
  command the workflow runs, whatever its variables, with the pinned verifier), what the gate's
  verifier requires of a module release before it reads the range from the package's own manifest
  (`tests/release-module-verifier.test.ts`), an `unavailable` record resolving its version
  only once main's bundle verifies over the release manifest main keeps beside it at the digest the
  line names (never read from the kept copy or a draft, and refused when missing or altered), its
  packages on npm are the authorized ones and no release was published for it, and then refused by
  `plan` and `finalize` and abandoned by deleting the draft alone, a version signed but never kept
  still resolved once that draft, its only other copy, is deleted (ADR 0116) (the pinned verifier is
  stood in for here, and proved by `pnpm test:release-authorization`), no credential sent off
  GitHub's API hosts, and the workflow's
  own guarantees (manual start only, read-only `prepare` and `verify`, no job with write access to
  contents of its own, `attestations: write` and the pinned `actions/attest` only in `authorize`,
  which signs only when no authorization exists and verifies what it hands on with the pinned
  verifier, the release App's token minted only in `publish`, `approval`, `finalize` and `abandon`
  and given only to the release tool's writing steps, the `release` environment only in those jobs
  and `authorize`,
  the npm token in the staging and promoting steps only, only the pinned npm and the allowed actions
  pinned by commit,
  no install or cache after `prepare`, every handed-on file checked at the digest its job reported
  before use, each attempt's staging evidence kept as the run's own artifact for a rerun, no
  staging from a run that is not at the base, the classification from the sealed
  manifest, inputs never in shell text, and the order that records before staging, verifies before
  promoting, and publishes the release last).
- `pnpm test:release-automation` (the CI `release-automation` job) runs every phase as real processes,
  in a checkout of the committed tree, against the fake GitHub and the npm staging shim in front of a
  disposable Verdaccio, with the real npm 11.21.3 (`tests/release.integration.ts`). It proves that
  a push to `main` is refused, every refusal and a dry run change nothing, a credential that cannot
  write leaves nothing behind, the first publication with the stage-only token survives an
  interrupted stage and a new job (resuming from the evidence in the draft, only at the SHA-256 the
  earlier run's summary states: a draft copy with one stage ID swapped stages nothing and gets no
  SHA-256 in the summary), the release is authorized once (a rerun of `authorize` finds the
  authorization in GitHub's attestation store, then in the copy `finalize` keeps on
  `release-authorization/v<version>` before promoting) and published immutable, with the bundle,
  only after the maintainer's approval, a lost run is finished by a new one from the
  recorded commit with trusted publishing and the notes a maintainer wrote, and a run lost once its
  authorization was kept is finished by a third, which publishes the kept release manifest and
  records rather than its own, an unresolved version
  stops every other one (a deleted draft changes nothing) until the maintainer's record on `main`
  resolves it, an abandoned version is spent, a version someone published by hand is never
  overwritten and is withdrawn only once deprecated, a later job refuses files that are not the ones
  an earlier job reported, a minor line is released from its reviewed change, and only the release
  App ever created a tag, a release branch or a kept authorization, each holding the bundle the
  release carries. The disposable registry and GitHub have no Sigstore, so the provenance record
  stands in for `scripts/verify-provenance.ts`'s, and a bundle that carries the statement unsigned
  for `actions/attest`'s; their own tests prove both against signed bundles.
- The release authorization (ADR 0108 §18): `tests/release-authorization.test.ts` judges what the
  verifier requires of a verified result (every identity field from the certificate, the public-good
  authority and a log time, and a predicate that agrees with the release manifest and with every
  file the caller read), the statement `authorize` signs, the manifest's protection record, the
  pinned archives, gh's exact arguments and environment, and that its source names no other trust
  root, credential or identity. `pnpm test:release-authorization`
  (`tests/release-authorization.integration.ts`, the first step of the `release-automation` job)
  runs the real pinned GitHub CLI, downloaded through GitHub's release origins and checked against its
  pin, against bundles signed by a test Sigstore instance (`tests/test-sigstore.ts`: a certificate
  authority, a certificate transparency log and a transparency log, each with its own key). Only the
  test's own copy of the verifier trusts that instance. It refuses a missing bundle, a bad signature,
  a changed statement, another workflow, ref, commit, trigger or repository (by name or numeric ID), a
  self-hosted runner, a wrong digest, a manifest without the protection record, an incomplete
  composition, build provenance, a disagreeing predicate and an archive that does not match its pin;
  the shipped verifier refuses the same bundles and, in CI, keeps Sigstore's TUF state where it is
  told. Set `EKKLESIA_TEST_GH_ARCHIVE` to a downloaded archive to run it without the download.
- `pnpm test:module-release` (the next step of the same job) proves the release tool every first-party
  module runs, `scripts/module-release/` (ADR 0141,
  [Releasing a module](../module-development/releasing.md)). It is Python, with no dependency, and its
  tests need Python 3.11 or later. They run every phase as a module's workflow does, for a repository
  laid out as Announcements is, against a fake GitHub that enforces the rulesets, with this
  repository's own verifier, the pinned GitHub CLI, and the same test Sigstore instance: a clean module
  checkout that fetches the tool it pins with the workflow's own commands and runs it, a first
  release and later ones, a module Ekklesia does not list refused before anything is built, reruns,
  one release at a time, one authorization per version, abandoning a version, a release refused while
  its environments would not ask the maintainer or would give the key to another branch (ADR 0159), and
  every refusal in between. `tests/module-release-workflow.test.ts`, in `pnpm test`, checks the release workflow every
  module keeps a copy of (`scripts/module-release/release.yml`): which job holds which credential, in
  which order, that one approval stands before everything that writes or signs, and that only the pinned
  release's code runs.

## The generic platform image and the reference deployment

These need Docker and build images locally; nothing is pushed or published.

- `bash scripts/check-image.sh` builds the production image and proves it is the one generic
  platform artifact ADR 0048 requires. It checks that the image has:
  - no `/opt/ekklesia/modules`;
  - no module template;
  - no `ekklesia.module.json` outside installed dependencies;
  - an empty, root-owned `/var/lib/ekklesia/modules`;
  - `EKKLESIA_MODULES_DIR` set, in the image configuration and in a running process.

  It then builds again from the same checkout with a populated `modules/` directory, and requires
  the same checks and an identical runtime file system. CI's `image-build` job runs it.
- `bash scripts/test-setup-page.sh` proves the browser setup's page and its pairing (ADR 0135 §3, §4)
  as a person meets them. It builds the setup connector's image, runs it as the installer does (unprivileged, read-only,
  no capabilities, one published UDP port) and pairs the built page with it in Chromium, Firefox and
  WebKit: the code typed and scanned, a wrong code, five wrong codes, a second browser, a second tab, a
  reload, a lost connection, a release's own page, no server at all, and, on a computer with IPv6, a
  page that came over it. It then goes through a trial installation on the page, with the installer's
  side played by the test: the choice, the browser's Back, progress, work that stopped and is tried
  again, a refused password, the certificate, and the end. Then through one only at church: a name
  that is taken, the storage that was found, a login and a folder that don't work, and the recovery
  kit, downloaded and read back. And through two that can be opened from anywhere, which only a
  development build offers for now (ADR 0160 §3): a key from Cloudflare, and a router whose names and
  ports become right while the page waits. The browsers are Playwright's own image, by digest. CI's `image-build` job
  runs it. Real Safari, on a Mac and an iPhone, is checked by hand before a release that changes the
  pairing. The installer's real side is proved without a browser by `tests/installer-setup.test.ts`.

  `tests/installer-setup.test.ts` also covers the one line (`setup`): what it adds to a server, what it
  refuses, the release it takes, and coming back after a restart, with `apt-get`, GitHub, Docker and
  systemd faked. Nothing in CI installs Docker with it yet.

  To go through it by hand on a server of your own, with a checkout whose changes are committed:
  `sudo deploy/ekklesia-setup open --development` prints the server's address and the code. Build the
  page from the same commit (`node surfaces/setup/scripts/build-page.mjs --out <directory>`), serve that
  directory on your own computer (`python3 -m http.server --bind 127.0.0.1 --directory <directory>`),
  and open it with `#` and the server's address at the end. `sudo deploy/ekklesia-setup close` ends it,
  and never touches an installation.

  A web address can be gone through without a real one. In a commit that is never pushed, let
  `deploy/scripts/cloudflare-endpoint.mjs` name `scripts/lib/cloudflare-fake-server.mjs`, and
  `deploy/acme-endpoint.conf` and `deploy/public-check.conf` a Pebble and a DNS server of your own, as
  `scripts/test-installer.sh` does for its managed parts.
- `sudo bash scripts/test-setup-servers.sh replace`, `… move`, `… upgrade` and `… back` are the guided setup's acceptance runs
  (ADR 0135, ADR 0136): virtual servers with Ubuntu's own image, a storage machine, and a phone-sized
  browser that answers the real pages as a person would. `replace` sets a church up, cuts its power
  twice, destroys it, brings it back on a new server from the kit, and switches the old server on again.
  `move` sets backups up later, from the Dashboard, makes a new kit, changes the backup place, moves,
  cancels, moves again, and restores at another web address. What a page says is then compared with
  every row of the database, what runs, and what the network answers. `upgrade` and `back` begin at a
  published release, with the published modules, both from GitHub itself. `upgrade` takes 0.2.13 to the commit
  through two power cuts. `back` proves modules' own database roles (ADR 0153 §10): from 0.2.14 to the commit,
  back with 0.2.14's own installer after a power cut, and forward again, then a restore in place cut off and put
  back, an older backup restored in place, and a module's removal undone. After each, the modules are used, and the
  database says which roles there are, what each reaches, and whose the modules' tables are; each login is also
  tried with its password (`first-logins.log` among what is kept).

  They need a computer that can run virtual machines (KVM), root, and about half an hour, or an hour and a half
  for the last two, so no other pull request waits for them: `.github/workflows/setup-servers.yml` runs them on
  `main` every night, by hand on any branch, all or one alone, and when they change themselves, and keeps the
  screenshots and the servers' journals. Build the page first
  (`pnpm --filter "@ekklesia/setup..." run build`). The servers build the commit that is checked out, so
  what is not committed is not tested. `replace` reaches setup in its development mode. `move` starts from
  a release of the commit, as a church does, with a stand-in for GitHub that signs it as an early version,
  so it needs the repository's whole history. An installation from anywhere is not in them yet.
- `sudo bash scripts/test-setup-release.sh` runs what the one line does against GitHub itself: it finds the
  newest release that is published and verifies it. It changes the server it runs on, so it needs one that
  is thrown away; the same workflow runs it.
- `pnpm deploy:smoke` (`scripts/smoke-deploy.sh`) runs the reference deployment end to end on the
  generic image with empty module storage. With `EKKLESIA_SMOKE_TOPOLOGY=split`, the same image also
  runs the installed-module lifecycle:
  - the module template is packaged by the canonical packager (Module Package v1, ADR 0049 and
    ADR 0051), with its explicit AGPL declaration and license bytes, as ABI v1, verified by the
    image's own verifier, and installed into module storage;
  - its migration is planned and explicitly applied, and the API restarted;
  - a real browser mounts it;
  - it is removed and the API restarted, and Core still runs, migrations still plan and apply, and
    its data survives;
  - the exact same package is verified and installed again, and the module returns with its data.

  The split lifecycle is two independent halves. `EKKLESIA_SMOKE_SCENARIO=restarts` proves the full
  browser pass, an API restart, and a container recreation; `EKKLESIA_SMOKE_SCENARIO=lifecycle` proves
  disabling and re-enabling the module, then removing and reinstalling it. The default (`all`) runs both
  in order, which is what a developer runs. CI runs the halves as two parallel jobs on their own fresh
  stacks, `deploy-smoke-split (restarts)` and `deploy-smoke-split (lifecycle)`. Branch protection
  requires each by its own check, so a failure in either blocks a merge with no aggregate job
  (`tests/ci-split-smoke.test.ts` holds the names and the coverage). The display-device
  run (`EKKLESIA_SMOKE_DISPLAY_DEVICE`) needs the whole lifecycle, so it refuses a single half.

  **The modules that were really published** run too, unchanged (ADR 0175):
  `EKKLESIA_SMOKE_TOPOLOGY=split EKKLESIA_SMOKE_SCENARIO=released bash scripts/smoke-deploy.sh` fetches the
  packages in `.github/released-modules.json` from their release pages, checks their SHA-256, and installs them all
  on one installation. A real browser stores something through each and reads it back, then opens every page the
  module's own package declares and its display. What has to be there is never taken from Core's answer: a page Core had
  lost would then be one nobody looks for. The modules are turned off and on, the API's container is made again, and
  everything is looked at again; what each has in its tables must be the same, row for row. CI runs it in
  `deploy-smoke (same-origin)`. `tests/released-modules.test.ts` shows that each kind of break fails it. If it fails,
  Core broke a module that churches have: fix Core, and leave the list as it is.

  **The image is tested as one exact release.** `main` states a development version
  (`0.2.0-development`, ADR 0082), and a development build is never presented as a release, so the
  smoke gives its image an explicit version: it applies the release workflow's own version edit to a
  copy of the checkout (`scripts/lib/release-version-context.Dockerfile`) for the version
  `smoke_platform_version` decides. A release commit is its own release; a development checkout is the
  next release of its line, read from the release tags (never `git describe`, and never `main`'s
  files); with no readable tag the smoke fails rather than guess (`tests/smoke-version.test.ts`).
  `EKKLESIA_SMOKE_PLATFORM_VERSION` chooses another version.

  See [deploy/README.md](../../deploy/README.md#testing-this-deployment).
- `pnpm test:installer` (`scripts/test-installer.sh`, CI `installer-part` and `installer`, a
  required check: `CI / installer (pull_request)` in `main`'s branch protection) tests the installer,
  `deploy/ekklesia-install` (ADR 0102 slice S1), on disposable instances. It tests the **committed**
  state of the checkout, a shallow clone of `HEAD`, which the installer builds and runs from. It runs
  the installer in a harness container (`scripts/installer-harness.Dockerfile`) that sees the Docker
  daemon's paths, so it works the same on a workstation and in a CI job container. It proves:
  - refusals before anything is made: unknown and malformed answers, Compose older than 2.24 (a stub
    CLI reports each version), too little free space in Docker's own storage, a dirty checkout, and a
    directory, volume or backup service network the installer didn't create;
  - one instance killed at every step: before a step acts, in the middle of writing a file, after it
    acted, and once by its own process id while Compose starts the services. It is re-run each time,
    and converges on Doctor passing the five checks ADR 0102 §6 requires. The lock is free straight
    after the kill;
  - a re-run changes no file, mode, owner, digest or container. The storage-encryption inspection,
    which every run makes again, and the report and record built from it, change only in its time;
  - **storage encryption (S10c), reported and never required:** inside the harness's container every
    location is inspected as cannot be confirmed, and every install still succeeds. The record,
    `status` and Doctor show each location and the inspection's time. The report is root's, holds no
    path or storage identity, and reaches `migrate` and `api` alone, read-only (ADR 0130).
    `confirm storage-encryption` refuses words out of bounds, the backup share, a location this host
    could not judge, and a second verification without `--replace`, void or not. A verification another installation recorded is
    voided by the next inspection, kept void, never applied, and removed only by `--revoke`. A
    `confirm` killed part way leaves the report with no storage-encryption section, and `status` and
    the record say a change was interrupted, until `--revoke` completes one. An installation from
    before the report gains it on the next run, with only `api` recreated, to mount it. That a verification
    applies only over the installation, host and storage it was recorded against, and stays void once
    void, is proved by `tests/storage-encryption-report.test.ts`. The installer's own handling, with
    Docker, the host and the check stubbed, is proved by `tests/installer-storage-encryption.test.ts`:
    a daemon on another kernel, one that sees other directories at the installation's configuration
    path, or one that can't be reached or can't mount them, leaves every location uninspected; a
    volume kept by another driver, with options, or outside the data root, or a data root a container
    sees as other directories, leaves `docker` uninspected; a void survives the earlier storage, host
    or installation coming back, and an interrupted inspection's void is kept by the next; a restore or
    recovery voids every verification; and a kill at each fault point (`storage-encryption:inspected`,
    `:verified`, `:reported`) of an install run, `confirm` and `--revoke` never leaves an earlier
    result in the report. Doctor's reader accepts what the report builder writes
    (`core/tests/installation-report.test.ts`);
  - an uninterrupted second instance beside it ends in the same state;
  - the superuser has no network password; the backup role can `pg_dump` and reach no other
    database; no container running Ekklesia's code holds the backup credential; every service runs
    under its limit;
  - no generated secret appears in any output, the record, the answers, the logs or the settings;
  - another installation's deployment settings and Compose settings in the caller's environment
    reach nothing;
  - **the image builder:**
    - it carries its limits on its own container, with no swap (Docker's record, and the memory and
      swap the kernel applies, read from the builder's own cgroup, #68), and its configuration root's
      mark;
    - refused before anything is made, and left as they are: a builder the installer didn't create,
      one marked for another configuration root, and a build cache without its builder, planted or
      left when a builder's container was removed by hand;
    - a build in a 256 MiB builder is stopped for memory, and the time it took is printed;
    - **its lock:**
      - while another installation holds it, a run that would replace the builder waits, and the
        builder stays as it was;
      - the lock is held while the build runs, and freed once the image step is recorded;
      - **an installer killed mid-build:** its instance lock is free at once, and its build goes on
        running with the builder's lock. Another installation, whose limits would replace the
        builder, waits for as long as that build runs, and replaces the builder only after it ends;
  - **release compositions (S2a; ADR 0108 §18)**, against a disposable GitHub
    (`scripts/lib/installer-github.ts`, ADR 0108 §15): the fake GitHub
    (`scripts/lib/fake-github`) in a container on a Docker network of its own, whose aliases are
    GitHub's host names, on port 443 with the test's own CA. The installer reaches it exactly as it
    reaches GitHub, through name resolution and the CA file it is given (`RELEASE_CA_FILE`,
    `MODULE_CA_FILE`), so product code has no test-only switch. The fake holds `ZayinSoftware/Ekklesia`
    with a release commit per case, its tag, branch and release, each authorized by a release
    authorization a test Sigstore instance signs (`tests/test-sigstore.ts`); the module's releases in
    `ZayinSoftware/Signage`; and the pinned verifier's real archive in `cli/cli`. The archive is
    downloaded from the GitHub CLI's release (or given as `EKKLESIA_TEST_GH_ARCHIVE`), and the fake
    serves it only if its SHA-256 is the installer's pin. The harness runs its own copy of the
    installer, committed in each fixture checkout, that differs from the shipped one in two lines
    only: its release helpers run on the test's network, and its verifier is given the test
    Sigstore instance's trust root. `tests/installer.test.ts` proves the shipped installer passes no
    custom trust root.
    - Refused before anything is made, leaving no working directory behind: no prerelease opt-in, no
      CA, a release server other than GitHub (`http://`, another host, a `.git` address), a version
      the files don't state, a tag only on this host, a tag or branch at another commit, no release,
      a draft, a manifest for another commit, a mutable release; a manifest malformed, oversized or
      missing; a missing bundle; a bad signature; another workflow, ref or runner (self-hosted); a
      re-created repository (another repository ID); an authorization signed for another manifest (a
      wrong digest); a manifest without `main`'s protection record; an incomplete composition; a
      run started by another trigger; a train missing a package; a repository whose Git redirects
      (never followed); a prerelease GitHub flags as a full release; a release commit whose parent
      is not its base; a base commit not in `main`'s history; and a development build of a release
      commit.
    - **`verify-release`**, run from a release checkout's own copy of the installer as `main`'s would
      be: it checks the verified release's tag out into a new directory, at the verified commit,
      clean, and keeps nothing of any installation. No tag, a mutable release, another trigger, a
      partial train, a redirecting repository, and an `--into` that exists are each refused, without
      saying the release verified and without leaving a directory or a working directory behind.
    - The release then installs, verified, labelled and recorded as that release, its verifier and
      trust state kept with it, and passes Doctor.
    - **Its kept trust state fails closed:** missing, a symbolic link, or another mode, a re-run
      refuses and changes nothing. With the record removed and a keep left half done, a re-run keeps
      them again, whole.
    - A re-run verifies it again with the kept verifier and changes nothing. GitHub's prerelease flag
      changed after publication changes nothing either: the signed manifest classifies a release.
      Another release, or a change of kind, is refused as an upgrade.
    - A re-run without `RELEASE_REPOSITORY` keeps the recorded one. Another repository is refused
      before GitHub is contacted;
  - **first use (S2b):**
    - every converging run without a password ends with the owner pending, exit status 3;
    - **the breach check** is off by default and recorded. An install run that would change it is
      refused, changing nothing. `configure` changes it, in `ekklesia.env` and the record, and
      recreates the API;
    - **the owner** is created only with a password on standard input, after Doctor. A later run
      never runs the command again, nor does one after an owner made outside the installer. A random
      per-run password appears in no output, answers, configuration, state, record, container
      environment, arguments or log;
    - **first modules**, from a disposable module: the template, packaged by the canonical packager,
      released as a prerelease of `ZayinSoftware/Signage` on the disposable GitHub, authorized for
      Signage's identity, and named in a fixture catalog committed on a copy of the commit under
      test. The same mechanism as a real module, with no test-only path.
      - Refused before anything is made: a wrong digest, a module or repository not in the catalog,
        a server other than GitHub, a prerelease without its opt-in, an unverified server, a package
        its authorization does not cover, an authorization signed by another repository's workflow,
        and no release.
      - A package the verifier refuses installs nothing, and its pin may be corrected.
      - Killed once its pins were recorded, and again once its package was in module storage, a run
        with other pins is refused, changing nothing. The run with the recorded pins resumes, and
        installs it before the first migration plan.
      - The exact inventory and every installed file are verified against the record, with the image's
        own verifier. A changed file, an unexpected module, an incomplete record and a missing one are
        each refused, and nothing is repaired, replaced or adopted.
      - With no modules, the empty selection is recorded explicitly, and a module in storage the
        record does not name is refused.
      - A re-run keeps the pins and fetches nothing, and a changed pin is refused;
    - **interruptions:**
      - an owner created but its step not yet recorded is found complete, and nothing is asked for;
      - a configure run killed after `ekklesia.env`, or after the record, makes an install run refuse
        and say how to finish it, whether the file and the record disagree or the running API still has
        the old setting. A Docker inspection that fails stops `configure`, changing nothing.
        `configure`, run again, finishes it and recreates the API;
  - committed material is never made again: a lost `env/` directory, a lost backup credential or a
    lost audit signing key is refused. With the image gone and the checkout moved to another
    commit, nothing is built;
  - while the account fence holds, creating the initial owner establishes none; once it is
    released, the owner can be created;
  - discard refuses a mistyped or missing name, and a missing credential. It refuses, and removes
    nothing:
    - when a Docker listing fails;
    - when the configuration is gone;
    - when a migrated database is missing an Account table;
    - when a migration holds its lock;
    - when a Docker inspection fails;
    - when the database has lost its migration history and every Account table after migrations
      completed;
    - when the database volume of an installation whose database was created is gone;
    - when it is killed while it holds the fence.

    A lost object storage volume is refused by `install`, and no empty one takes its place.

    It leaves nothing behind but the lock file after interruptions at four points, and refuses once
    an owner exists.

  CI runs the suite in six parts at once, one `installer-part` job each, on its own runner:
  `lifecycle` (the refusals, instance A killed at every step, B beside it, credentials and limits,
  discard, and the damaged installation), `builder` (the image builder, and a proxy on this host
  with its certificates), `tunnel` (an existing Cloudflare Tunnel), `managed` (a tunnel the
  installer makes, through a TEST-ONLY fake of Cloudflare's API that the part starts, never
  Cloudflare), `remote` (a proxy on another machine), and `releases` (release composition, first
  modules, modules from the Dashboard, first use, and networking). Each part makes every instance it uses.
  The required check is `installer`, which passes only when every part has, so branch
  protection names one check. `EKKLESIA_INSTALLER_PART=builder pnpm test:installer` runs one part;
  without it, every part runs in one go, as CI ran it before the split. Each part prints its
  duration and its number of installer runs, and the parts' runs add up to one full run's, but for
  H's install, which `tunnel` and `remote` each make again when they run without `builder`. A seventh
  leg, `upgrade`, runs `scripts/test-upgrade-host.sh` (below) instead of a part of the suite.
  The `tunnel` and `managed` parts restart Docker itself, for ADR 0109 §10's proof that a tunnel's
  fence holds across a Docker restart, but only on a GitHub Actions runner, which is the job's own
  machine. Run anywhere else, they say so and leave out only those checks: the suite never restarts
  a workstation's Docker.

  It prints the services' memory peaks under their limits.
- `sudo bash scripts/test-upgrade-host.sh` (CI `installer-part (upgrade)`, a leg of the
  `installer-part` job, so the required check `installer` covers it) proves the upgrade (ADR 0102
  §5, slices S9-2 and S9-2b) on a real host: real systemd, a real SMB 3 backup share, and real
  releases of the commit under test on a disposable GitHub under GitHub's names (the installer reaches
  it through a hosts file in a mount namespace of its own, never the host's), the newer one carrying
  one real Core migration. It installs the older release with backups and recovery keys, plans the
  upgrade, then kills the upgrade at each stage (while the restore point has the writers stopped,
  before the hand-over, in the image switch, before provisioning, after the migration, after the
  history line, and just before the end) and runs it again each time with the command `status`
  names, until it ends: the newer release runs with its migration applied, Doctor passes, and the
  upgrade leaves nothing behind. Then two more releases, which say that an update to them can be undone
  (ADR 0152): one is tried at the terminal and killed just before the decision, then asked for through the
  Dashboard's API as the owner, got ready, planned, cancelled and made; the other doesn't start, is undone by
  itself, and is killed in the middle of that. Each time the host's own units bring the right release back.
  For these the test's GitHub is in the host's own `/etc/hosts` until the script ends, since systemd's
  services run in no namespace of the test's. It runs as root and changes the machine's systemd units, mounts
  and Docker, so it runs only on a disposable machine.
- `sudo bash scripts/test-update-power-cuts.sh [<cuts>]` (CI `installer-part (upgrade)`, before the
  script above) pulls the plug on the part of a platform update that touches the database (ADR 0152 §7).
  It runs the installer's own functions with a real PostgreSQL on a disk of its own, ext4 and XFS, for an
  update that is undone and one that stays. `scripts/lib/power-cuts.py` serves that disk and logs every
  write and every flush. Then it makes the disk again as 25 power cuts in each run leave it: everything up
  to the last flush, and none, half, most or all of what was written since, at random. The server must
  end with exactly the files and settings from before, or with the new ones and everything entered since
  the decision. Once more without syncing anything, some must come out damaged, or the test could not
  tell. Run it with a larger number after any change to `update_copy_make`, `update_go_back`, or the
  functions they use.
- `sudo bash scripts/test-storage-encryption-host.sh` (CI `storage-part (proof)`, judged with the
  backup share's suite by `storage-encryption`, a required check: `CI / storage-encryption
  (pull_request)` in `main`'s branch protection) proves the
  storage-encryption check, `deploy/scripts/storage-encryption.sh` (ADR 0102 §16, slice S10), on a
  real kernel. It runs as root and changes the machine's mounts and swap, so it runs only on a
  disposable machine. It compares the check's view of the machine with `lsblk` and
  `systemd-detect-virt`, without expecting any particular result for the machine's own disks. Then it
  builds storage on loop devices (dm-crypt, a null cipher, a device-mapper device with no UUID,
  nested, bind and overlapping mounts, a symlink, a loop file inside an encrypted filesystem,
  two-device and degraded btrfs, memory and swap) and judges each. It also proves that a location's
  identity survives a move to another loop device and changes with a new filesystem. The fixture
  tests in `tests/storage-encryption.test.ts` (part of `pnpm verify`) cover what one machine can't
  build: virtual machines, containers, every disk bus, RAID, ZFS, and missing identifiers.
- `sudo bash scripts/test-backup-share-host.sh` (CI `storage-part`, also judged by
  `storage-encryption`) proves the backup share, the backups, anchors, restores, takeover and the
  recoveries after it on a real host, against disposable SMB 3 servers; its header lists every
  section. It runs as root, so only on a disposable machine. CI runs it as three parts at once:
  `EKKLESIA_BACKUP_SHARE_PART=proof` runs sections 1 to 14, with the proof restore;
  `EKKLESIA_BACKUP_SHARE_PART=takeover` runs sections 1 to 12 again, then the takeover and the
  recoveries after it; `EKKLESIA_BACKUP_SHARE_PART=tunnel` runs only its last sections, where a
  managed Cloudflare tunnel's installation, made against a TEST-ONLY fake of Cloudflare's API as the
  installer suite's managed part makes one, is backed up, taken over onto another host and bound
  there by `tunnel-provision` (ADR 0123). Unset, it runs every section in one run
  (`tests/ci-storage-parts.test.ts`).

## The upgrade path

An installation running a released version must keep working when it upgrades: nobody signed out,
locked out, or given or denied anything they were not ([Stage 2 implementation plan](stage-2-implementation-plan.md),
task 1). The upgrade-path harness proves that against a database the **released code itself** wrote.

**The fixture.** [`core/tests/fixtures/upgrade-0.2.8`](../../core/tests/fixtures/upgrade-0.2.8/README.md)
is a `pg_dump` of an installation built once by the real 0.2.8 release: its image built from the
`v0.2.8` tag, its own commands and HTTP API, and the released Signage 0.2.0 package. It holds:
- eight accounts, one with a legacy 8-character password, and three live sessions;
- the platform owner and a revoked owner;
- explicit, scoped, relationship, expired, and revoked grants, including Signage permissions held by
  a non-owner;
- a paired display with a Signage viewer, and a revoked display;
- Signage content, module configuration and lifecycle, a Dashboard group, and preferences;
- 0.2.8's own authorization decision for every account, display, and anonymous visitor on every Core
  and Signage permission.

It is **frozen**: `apps/api/tests/upgrade-fixture.test.ts` pins its bytes, and its generator
(`scripts/fixtures/upgrade-0.2.8/generate.sh`) refuses to overwrite it. A later release that needs its
own baseline adds a new fixture beside it. Every credential in it is synthetic and test-only.

### What it proves automatically

Two layers, both in CI, neither a job of its own:

| | `apps/api/tests/upgrade-0.2.8.integration.ts` (`pnpm test:migrations:integration`, CI `migration-smoke`) | `EKKLESIA_SMOKE_SCENARIO=upgrade bash scripts/smoke-deploy.sh` (CI `deploy-smoke (same-origin)`, second step) |
| --- | --- | --- |
| Runs | The current code in-process, against disposable PostgreSQL | This commit's image, the reference Compose deployment, the proxy, and the released Signage 0.2.0 installed from its package |
| Upgrade | Converted to the owner and runtime roles (provisioning), then the supported migration runner, as the owner, applied twice: the second apply must do nothing. Everything after runs as the runtime role. | Doctor's legacy warning first; then `scripts/provision-database.sh`, twice; then the image's own `migrations` service, as the owner: plan, apply, apply again, plan with nothing pending. `migrate` (the runtime role) is refused an apply. The API runs as the runtime role. |
| PostgreSQL, directly | No 0.2.8 table, column, constraint, or index dropped or changed, but a change listed with its rollback stance (`EXPECTED_CHANGES_SINCE_0_2_8`: since migration 0023, the grant table's two actor checks, widened to admit a module). Every 0.2.8 row unchanged, over 0.2.8's own columns, so an added column is not a change. The migration history only grows. The Better Auth duplicate sign-in method check passes. | The restore succeeds, once the database itself answers over TCP, not merely a healthy container (issue #177). The Better Auth duplicate check passes |
| Authorization | Every 0.2.8 decision, recomputed by the current evaluator over the upgraded rows, is identical but those the test lists with why: an escalation or a lost permission is named. Four are listed: a scoped grant of a permission that accepts no scope type (ADR 0090 §2), and the fixture's relationship grant, of a permission not approved for them (ADR 0096 §7, three decisions) | An explicit Signage grant opens Signage, and a grant scoped elsewhere does not |
| Through the API | Every account signs in with its 0.2.8 password; live sessions stay signed in as their owner; each account sees exactly 0.2.8's Settings, the owner all of them; a Core grant reaches its route; the display is still itself and the revoked one is not; preferences are kept | The same sign-ins and sessions over HTTPS; Settings including module settings; the Dashboard group; the paired display reads its Signage channel and the revoked one cannot; the initial-owner command refuses; Doctor `READY` |
| Rollback | Every schema change since 0.2.8 is additive or a listed widening, so the previous image runs against the upgraded database | With `EKKLESIA_SMOKE_ROLLBACK_IMAGE`, it runs that image's provisioning, which gives the runtime role modules' tables again (ADR 0153), then that image against the upgraded database, and checks everything again; then it rolls forward and checks again |

**Harness authority versus Core's.** Restoring the fixture, comparing schemas and rows, and reviving
sessions use the disposable cluster's superuser: they build and inspect the historical installation.
Nothing the upgraded installation runs does: migrations use the owner role, and the API, the
authorization evaluator, the integrity check, and the smoke's every check through the proxy use the
runtime role. `tests/integration-roles.test.ts` requires each upgrade suite to prove its runtime role
is restricted (`assertRestrictedRuntime`).

One adjustment is made to restored data, after every comparison: the fixture's live sessions had
Better Auth's seven-day lifetime when 0.2.8 issued them, so their expiry is moved to seven days from
now. That models an upgrade made while they are live. Nothing else is changed.

The harness has been checked against deliberate breakage. Each of these fails it, naming what broke:
- a migration falsely declared non-destructive that deletes sessions and drops a column;
- a migration that restores the revoked owner (13 escalations named);
- a changed session cookie name;
- a changed password verifier.

A purely additive migration, a new table and a new nullable column, passes.

### When a Stage 2 change alters a 0.2.8 table

`EXPECTED_CHANGES_SINCE_0_2_8` in the integration test is the only place an upgrade may change
something 0.2.8 had. Each entry names the change exactly as the test reports it (`column …`,
`rows of …`) and says why the previous code still works, or that it does not and how to recover. A
change not listed there fails the test.

- **Additive changes keep rollback safe.** New tables and nullable or defaulted columns are ignored
  by the previous code, so the previous image runs against the upgraded database.
- **A change that is not additive has no code rollback.** The recovery is to restore the pre-upgrade
  backup, or to roll forward, and the release notes say which. Prove the restore path in the change's
  own PR: restore the fixture, upgrade, then restore the fixture into a fresh database and run the
  previous image against it.

### What still needs a deployment rehearsal

Run these by hand before a release whose migrations change existing tables, or that the plan marks
for a rehearsal (the owner cutover, R2a and R2b):

- **Rollback to the previous release's image.** CI has no previous image. Build one from its tag and
  run the smoke with it:
  `git worktree add /tmp/prev v0.2.9 && docker build -f /tmp/prev/deploy/Dockerfile -t ekklesia-prev /tmp/prev`,
  then `EKKLESIA_SMOKE_SCENARIO=upgrade EKKLESIA_SMOKE_ROLLBACK_IMAGE=ekklesia-prev bash scripts/smoke-deploy.sh`.
  Task 1 ran it against the 0.2.8 image, and it passed.
- **A copy of a real installation's data.** The fixture is small and synthetic. Restore a backup of
  the real database into a disposable PostgreSQL, run `migrate` (the plan) and `apply` there with the
  new image, and time the apply.
- **The browser and kiosk paths.** The upgrade scenario uses HTTP. The split smoke's browser pass and
  the display-device scenarios (`EKKLESIA_SMOKE_DISPLAY_DEVICE`) run on fresh installations only.

### What an operator checks before deploying to production

These are not automated, because they read the real installation:

1. Take a backup and check that it restores (`pg_dump`). It is the recovery for any change that is
   not additive.
2. Run the Better Auth duplicate sign-in method check
   ([Identity](identity.md#upgrading-the-better-auth-package-itself)). It must return no rows.
3. Run the read-only plan (`docker compose run --rm migrate`) with the new image. It must list only
   the migrations the release notes name, and nothing approval-blocked that the notes do not explain.
4. Check every installed module's `compatibility.platform` range includes the new version. Stage 2
   task 2 adds a check that does this.
5. After the upgrade, run Doctor (`docker compose run --rm migrate node core/dist/cli/doctor.js`),
   which must report `READY`, and sign in.

## Historical compatibility

Each `core/tests/earlier-release-00NN.integration.ts` runs an earlier release's own build
(`EKKLESIA_EARLIER_CORE_DIST`) against a database the current release migrated through `00NN`
(*Upgrade and rollback* in [the security audit](security-audit.md#upgrade-and-rollback)). Several of
them also drive the current release's permission-record code against that database. From migration
`core:0023_relationship_grants` on, that code needs 0023 (ADR 0096 §9), so five suites can no longer
run as the current release: they skip themselves in the current tree, and run instead **as they
were**, each pinned to two revisions:

| Suite | Source revision (the suite and the code it drives) | Earlier-release revision (`EKKLESIA_EARLIER_CORE_DIST`) |
| --- | --- | --- |
| `earlier-release-0018` | `0d8fd13`, the last `main` before 0023 | `8359e25`, `main` before migration 0018 |
| `earlier-release-0020` | `0d8fd13` | `5f5dcb4`, `main` before migration 0020 |
| `earlier-release-0021` | `0d8fd13` | `41729de`, `main` before migration 0021 |
| `earlier-release-0022` | `0d8fd13` | `4cded82`, `main` before migration 0022 |
| `earlier-release-management-restored` | `0d8fd13` | `9f52c9b`, `main` before task 18b |

```sh
pnpm test:historical-compatibility                        # all five
pnpm test:historical-compatibility earlier-release-0022   # one, by name
```

`scripts/historical-compatibility.sh` checks each revision out into a disposable worktree (under
`EKKLESIA_HISTORICAL_DIR`, by default `$TMPDIR/ekklesia-historical`), installs it from its own
lockfile, builds it with its own scripts, and runs the suite from the source worktree against this
checkout's disposable PostgreSQL (`scripts/test-migrations-integration.sh` with
`EKKLESIA_INTEGRATION_WORKDIR`). A suite that fails, or is skipped because a build did not fit, fails
the run. The worktrees are removed afterwards unless `EKKLESIA_HISTORICAL_KEEP=1`. It needs Docker and
the network for `pnpm install`, and takes about half an hour.

**Historical, not current.** This is evidence that each earlier decision still holds as it was made.
It is not part of `pnpm test:migrations:integration` or CI, and a pass says nothing about the current
release. The current release's earlier-release evidence is the suites that still run in the current
tree: `earlier-release-0017`, `-0019`, `-0023`, `-0024`, `-0025`, `-0029`, `-0032`, and `-account-reads`.

`earlier-release-0024` (#273, step 273e) needs the build of `586380d`, the `main` before migration
0024, and skips itself without it:

```sh
git worktree add --detach /tmp/ekklesia-586380d 586380d
(cd /tmp/ekklesia-586380d && pnpm install --frozen-lockfile && pnpm build)
EKKLESIA_EARLIER_CORE_DIST=/tmp/ekklesia-586380d/core/dist \
  bash scripts/test-migrations-integration.sh core/tests/earlier-release-0024.integration.ts
```

`earlier-release-0025` (ADR 0102 §9, slice S4a) needs the build of `c144ed6`, the `main` before
migration 0025, and skips itself without it:

```sh
git worktree add --detach /tmp/ekklesia-c144ed6 c144ed6
(cd /tmp/ekklesia-c144ed6 && pnpm install --frozen-lockfile && pnpm --filter "@ekklesia/core..." build)
EKKLESIA_EARLIER_CORE_DIST=/tmp/ekklesia-c144ed6/core/dist \
  bash scripts/test-migrations-integration.sh core/tests/earlier-release-0025.integration.ts
```

`earlier-release-0029` (ADR 0142) needs the build of `0ad5369`, a `main` before migration 0029, in the
same way.

`earlier-release-0032` (ADR 0138) needs the build of `3ff57ef`, a `main` before migration 0032, and
skips itself without it:

```sh
git worktree add --detach /tmp/ekklesia-3ff57ef 3ff57ef
(cd /tmp/ekklesia-3ff57ef && pnpm install --frozen-lockfile && pnpm --filter "@ekklesia/core..." build)
EKKLESIA_EARLIER_CORE_DIST=/tmp/ekklesia-3ff57ef/core/dist \
  bash scripts/test-migrations-integration.sh core/tests/earlier-release-0032.integration.ts
```

### Devices, rooms, and names (migration 0032)

- **`core/tests/rooms-and-device-names.integration.ts`**: what the migration does to devices that share
  a name; what two names are compared by, in several scripts; one of two people getting a name both
  choose at once; rooms ordered, archived, and never more than their limit; a waiting screen never
  turned away because its name or room changed since; and one audit record for each change, by id and
  never by name, with a direct SQL change beside a service's still recorded as unattributed.
- **`core/tests/device-names.test.ts`**: what a name may be, and that the migration and every write since
  compute what names are compared by with one expression.
- **`apps/api/tests/device-pairing.integration.ts`**: the routes over HTTP. A screen added into a room,
  renamed, and moved, with its credential and what it shows untouched; each refusal, changing nothing;
  and every change refused to nobody, to a paired screen, and from another site.

### The church's name and branding (migration 0025)

- **`core/tests/installation-store.integration.ts`**: the seeded rows, which the runtime role can
  change but not add to or remove; the database's own checks on the logo's type, size, and digest
  and on the name's length; each field's revision, a stale change refused, an unchanged save
  recording nothing, and one of two concurrent changes committed; one audit record per changed field,
  never a value; and a row written outside the store (an unsafe SVG, a name with a direction
  override) neither shown nor delivered.
- **The checks themselves** are unit tests: `installation-name.test.ts`,
  `installation-logo-png.test.ts`, and `installation-logo-svg.test.ts`. The PNG and SVG suites also
  accept every file in `core/tests/fixtures/installation-logo/`: PNGs written by ImageMagick and
  Pillow, and SVGs in the style of common editors' exports.
- **`apps/api/tests/installation-http.integration.ts`** (slice S4b): one running API, the real store
  and real sessions. The owner sets the name and the presentation returns it, uploads a logo and its
  URL serves it with ADR 0102's delivery headers, hides the sidebar's card, and removes the logo; a
  member and an anonymous caller are refused every change and change nothing; each change writes one
  record with the owner's session and the request's id, never a value; and a hostile SVG written
  straight into the database is never served. `apps/api/tests/installation-routes.test.ts` covers
  every answer with a fake store, and CORS in the composed app.
- **The Dashboard's side** (slice S4c) is unit-tested in `surfaces/shell`, against a fake of the
  installation routes (`tests/support/installation-platform.ts`) that keeps revisions, refuses a
  stale one, and can answer a change with anything: a refusal, a server error, a proxy's page, or no
  answer, after or without making the change.
  - `installation-protocol.test.ts`: every route's request, the strict parsing of both answers, a
    logo URL that isn't the API's own logo path refused, and failures that carry no cause.
  - `installation-identity.test.tsx`: each of the four sidebar choices against each combination of
    a name and a logo, on the full sidebar, the collapsed rail, and the phone drawer, with no card
    and no space for one when nothing is shown, and with Hidden no identity row at all, the collapse
    button above the account area (ADR 0134 §4); the sidebar taking its new width at once when
    collapsed or expanded, with no slide; sign-in, recovery, and verification with the name
    and the logo for **every** choice, `name` and `hidden` included; neutral wording when nothing is
    set or the presentation can't be read; a presentation request that stalls, which neither keeps
    sign-in or the Dashboard from starting nor is waited on past its bound, and one that answers
    late but within it; the tab title; a logo that fails to load; and the pairing screen.
  - `identity-settings.test.tsx`: Settings → Branding and the sidebar choice at the top of Settings →
    Navigation (ADR 0134) through the real `HostApp`: the church's name
    saved once it is complete, when its field is left or Enter is pressed, never while it is typed,
    with Undo, Escape, a too-long name said while typed, a refused name kept in the field with no
    Retry, and a name the server keeps spelled another way sent once (ADR 0129); the field keeping
    one width while it is edited, with no list of earlier entries; a logo uploaded
    through the upload dialog, with its rules said only there or when a dropped file is wrong, and
    its round buttons named for a screen reader with no tag drawn beside them; each
    of the four choices saved as it is picked on Navigation, with no Save button, and shown in the
    sidebar at once; the choice shown to the owner alone, and not on Branding; its live picture of
    the sidebar, with the church's own name and logo and the first two running modules; Undo, which puts back what was stored before; picks made while one is on its way, of which
    only the newest is sent next; a pick that still saves when the owner leaves straight after it; a
    refusal that keeps the pick on screen with Retry (issue #296); a logo dropped on the logo's tile,
    checked as a chosen one is, and a drop while a change is on its way taken from the browser but
    ignored; the name cleared, and a
    logo uploaded and removed, with each refusal in words; a stale revision; a change with an
    unknown outcome, which shows no control until the settings are read again and offers only Retry
    if that read fails; the explicit list of refusals that say nothing changed, for each change, with
    every other answer, an unknown `4xx` code included, an unknown outcome; a name and a sidebar
    choice on their way at once, neither of whose answers puts back the other's older value; and a
    change the server made whose answer is lost after the owner left the page, for Branding or
    Navigation opened again (which shows no control until the shell's own read of the settings
    answers, then the change, and only Retry if that read fails), for a page outside Settings (the sidebar still shows
    it), and for a page opened after that read failed (which reads again first).

### Account identifiers in the database (migration 0024)

- **`core/tests/account-identifier-alignment.integration.ts`** runs on each locale configuration
  ADR 0100 measured (`DATABASE_LOCALES`: libc `C`, libc `en_US.utf8`, builtin `C.UTF-8`). Every legacy
  Account is created **before** 0024, at the point of the release history where such a row could be:
  an identifier outside the contract before the audit (0011), a valid one the locale's class refuses
  before the event capture (0013), the rest through the capture at 0023. It reproduces the restriction,
  applies 0024, compares every Core table before and after, and proves each operation; the creation
  rule against the application's predicate on boundaries and 600 generated cases; a real SQL_ASCII
  database refused; and Doctor's reading of each transition state.
- **`core/tests/account-identifier-restore.integration.ts`** starts its own clusters, each initialised
  by initdb with its locale, and runs the supported backup and restore (as the owner role) from a
  libc `en_US.utf8` source onto each: an earlier installation restored then upgraded, and one already
  at 0024.
- **`core/tests/earlier-release-0024.integration.ts`** (with the `586380d` build): the history that
  release sealed keeps every link through this release's upgrade; then its own code against the 0024
  database, and the roll-forward.
- **`core/tests/support/legacy-accounts.ts`** is how other suites hold an Account created before 0024:
  the table's owner lifts the creation rule for one transaction and restores it `ENABLE ALWAYS`. A
  fixture only: the rule has no exception in production.

### Earlier-release Account reads

`core/tests/earlier-release-account-reads.integration.ts` (task 19a) runs in the current tree. It
needs the build of `8e72493`, the `main` before 19a, and skips itself without it, as in CI:

```sh
git worktree add --detach /tmp/ekk-before-19a 8e72493
(cd /tmp/ekk-before-19a && pnpm install --frozen-lockfile \
  && pnpm turbo run build --filter=@ekklesia/core --filter=@ekklesia/api)
EKKLESIA_EARLIER_CORE_DIST=/tmp/ekk-before-19a/core/dist \
  bash scripts/test-migrations-integration.sh core/tests/earlier-release-account-reads.integration.ts
git worktree remove --force /tmp/ekk-before-19a
```

The current release writes every succeeded and refused shape of `account.lookup` and
`account.directory.read`; the earlier release's protection check, sealer, and verifier then pass over
them ([security audit](security-audit.md#upgrade-and-rollback)).

## Safe troubleshooting

Confirm the prerequisites without printing configuration:

```bash
docker info
docker compose version
```

Then rerun `pnpm test:migrations:integration`. The harness emits fixed failure messages and does
not dump PostgreSQL logs, SQL, container inspection output, or the generated database URL. Do not
enable query logging, print the test environment, run `docker compose config` without redaction,
or paste Docker inspection output into an issue. If the Docker daemon itself stopped during
cleanup, restore it before rerunning so the harness can create a fresh uniquely named project.
