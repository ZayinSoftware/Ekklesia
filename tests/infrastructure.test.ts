import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MAX_INTEGRATION_WORKERS } from "../scripts/integration-workers.ts";

interface ComposeService {
  command?: string[];
  environment?: Record<string, string>;
  healthcheck?: unknown;
  image?: string;
  ports?: string[];
  volumes?: string[];
}

interface ComposeDocument {
  services?: Record<string, ComposeService>;
  volumes?: Record<string, unknown>;
}

interface PackageDocument {
  scripts?: Record<string, string>;
}

interface WorkflowJob {
  needs?: string;
  steps?: WorkflowStep[];
  "timeout-minutes"?: number;
}

interface WorkflowStep {
  run?: string;
  uses?: string;
}

interface TurboDocument {
  tasks?: Record<string, unknown>;
}

interface WorkspaceDocument {
  packages?: string[];
}

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("development infrastructure", () => {
  it("has valid, local-only, version-pinned Compose services", async () => {
    const source = await readFile(
      path.join(repositoryRoot, "infrastructure", "compose.yaml"),
      "utf8",
    );
    const compose = parse(source) as ComposeDocument;
    const postgres = compose.services?.postgres;
    const objectStorage = compose.services?.["object-storage"];

    expect(postgres?.image).toBe("postgres:18.4-alpine3.24");
    // 4.53 or later (#45), and never reporting to SeaweedFS's project (on by default from 4.45).
    expect(objectStorage?.image).toBe("chrislusf/seaweedfs:4.53");
    expect(objectStorage?.command).toContain("-master.telemetry=false");
    expect(postgres?.healthcheck).toBeDefined();
    expect(objectStorage?.healthcheck).toBeDefined();
    expect(postgres?.environment?.POSTGRES_INITDB_ARGS).toContain("--auth-host=scram-sha-256");

    for (const service of [postgres, objectStorage]) {
      expect(service).toBeDefined();
      expect(service?.image).not.toMatch(/:latest$/u);
      expect(service?.ports?.every((port) => port.startsWith("127.0.0.1:"))).toBe(true);
      expect(service?.volumes?.length).toBeGreaterThan(0);
    }

    expect(compose.volumes).toHaveProperty("postgres-data");
    expect(compose.volumes).toHaveProperty("object-storage-data");
  });

  it("has a parseable CI workflow with static and live infrastructure gates", async () => {
    const source = await readFile(
      path.join(repositoryRoot, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    const workflow = parse(source) as {
      jobs?: Record<string, WorkflowJob>;
      name?: string;
    };
    const verify = workflow.jobs?.["verify-part"];
    const infrastructure = workflow.jobs?.["infrastructure-smoke"];
    const migration = workflow.jobs?.["migration-smoke"];
    const commands = verify?.steps?.flatMap((step) => step.run ?? []) ?? [];
    const infrastructureCommands = infrastructure?.steps?.flatMap((step) => step.run ?? []) ?? [];
    const migrationCommands = migration?.steps?.flatMap((step) => step.run ?? []) ?? [];
    const verifyActions = verify?.steps?.flatMap((step) => step.uses ?? []) ?? [];
    const migrationActions = migration?.steps?.flatMap((step) => step.uses ?? []) ?? [];

    expect(workflow.name).toBe("CI");
    expect(verify).toBeDefined();
    expect(commands).toContain("pnpm install --frozen-lockfile");
    expect(commands).toContain("pnpm ci:verify:code");
    // The gate took 14 to 21 minutes as one job, most of them the root test suite, and on a slow runner
    // it passed 25, where its limit cancelled a run with every test passing (#244). So it runs as three
    // parts at once (tests/ci-verify-parts.test.ts), the longest 8 to 12 minutes; the limit stays. No
    // coverage is reduced for time. `verify` itself only judges the parts.
    expect(verify?.["timeout-minutes"]).toBe(25);
    expect(workflow.jobs?.verify?.["timeout-minutes"]).toBe(5);
    expect(infrastructureCommands).toContain("bash scripts/smoke-infrastructure.sh");
    // Beside verify, on a runner of its own: it waits for no job but the queue's reuse verdict
    // (ADR 0120, tests/ci-independence.test.ts).
    expect(migration?.needs).toBe("queue-reuse");
    expect(migration?.["timeout-minutes"]).toBe(25);
    // The installer's whole acceptance suite took 23 to 38 minutes as one job (#345), so it runs as
    // parts at once (tests/ci-installer-parts.test.ts). The builder part grew to 21 to 26 minutes and
    // passed 30 on a slow runner, so the limit is 45; no coverage is reduced for time. Its tunnel
    // section is now a part of its own, and the limit stays.
    expect(workflow.jobs?.["installer-part"]?.["timeout-minutes"]).toBe(45);
    // The storage-encryption check also runs the backup share's host suite (S6 on), which took 19 to
    // 25 minutes as one job and grew with each recovery slice (#245), so it runs as two parts at once
    // (tests/ci-storage-parts.test.ts), the longer about 20 minutes; the limit leaves room for a slow
    // runner. No coverage is reduced for time. `storage-encryption` itself only judges the parts.
    expect(workflow.jobs?.["storage-part"]?.["timeout-minutes"]).toBe(40);
    expect(workflow.jobs?.["storage-encryption"]?.["timeout-minutes"]).toBe(5);
    expect(migrationActions).toEqual(verifyActions);
    expect(migrationCommands).toContain("pnpm install --frozen-lockfile");
    expect(migrationCommands).toContain("pnpm test:migrations:integration");
    // The parallel workers' lifecycle is proven against real Docker before the suite runs on them.
    expect(migrationCommands).toContain("bash scripts/test-integration-workers.sh");
    expect(migrationCommands.indexOf("bash scripts/test-integration-workers.sh")).toBeLessThan(
      migrationCommands.indexOf("pnpm test:migrations:integration"),
    );
  });

  it("routes containerized S3 smoke checks through the isolated Compose network", async () => {
    const source = await readFile(
      path.join(repositoryRoot, "scripts", "smoke-infrastructure.sh"),
      "utf8",
    );
    const helper = await readFile(
      path.join(repositoryRoot, "scripts", "lib", "compose-job-network.sh"),
      "utf8",
    );

    expect(source).toContain('source "$repository_root/scripts/lib/compose-job-network.sh"');
    expect(source).toContain(`compose_job_network_connect object-storage "\${compose[@]}"`);
    expect(source).toContain('s3_endpoint="http://object-storage:8333"');
    expect(source).toContain('s3_endpoint="http://127.0.0.1:$s3_port"');
    expect(source).not.toContain("0.0.0.0:${S3_PORT");
    expect(source.indexOf("compose_job_network_disconnect")).toBeLessThan(
      source.indexOf(`"\${compose[@]}" down`),
    );

    expect(helper).toContain("[[ ! -f /.dockerenv ]]");
    expect(helper).toContain('"$@" ps -q "$service"');
    expect(helper).toContain("docker inspect");
    expect(helper).toContain("docker network connect");
    expect(helper).toContain("docker network disconnect");
  });

  it("provisions isolated PostgreSQL for the live migration suite", async () => {
    const packageSource = await readFile(path.join(repositoryRoot, "package.json"), "utf8");
    const packageDocument = JSON.parse(packageSource) as PackageDocument;
    const source = await readFile(
      path.join(repositoryRoot, "scripts", "test-migrations-integration.sh"),
      "utf8",
    );

    expect(packageDocument.scripts?.["test:migrations:integration"]).toBe(
      "pnpm build && bash scripts/test-migrations-integration.sh",
    );
    expect(source).toContain('source "$repository_root/scripts/lib/compose-job-network.sh"');
    expect(source).toContain('export POSTGRES_PORT="0"');
    // Both live services come from the repository's own pinned Compose file, so the integration
    // suites exercise exactly what a developer runs locally (ADR 0030 added the object-storage half).
    expect(source).toContain("up --detach --wait --wait-timeout 180 postgres object-storage");
    expect(source).toContain(`compose_job_network_connect postgres "\${compose[@]}"`);
    expect(source).toContain(`compose_job_network_connect object-storage "\${compose[@]}"`);
    // The storage suite receives an endpoint and the same credentials the service was started with,
    // and never a hardcoded host.
    expect(source).toContain("EKKLESIA_TEST_STORAGE_ENDPOINT=");
    expect(source).toContain("EKKLESIA_TEST_STORAGE_ACCESS_KEY=");
    // Parallel workers (issue #298): each worker's PostgreSQL is the same Compose service in a
    // project of its own, and the job joins every worker's network. Each of those networks has a
    // service named `postgres`, so a containerized job reaches a worker's cluster by its address on
    // that worker's network, never by the shared service name.
    expect(source).not.toContain('database_host="postgres"');
    expect(source).toContain('--project-name "$project-w$1"');
    expect(source).toContain("up --detach --wait --wait-timeout 180 postgres >");
    expect(source).toContain(
      '{{with index .NetworkSettings.Networks \\"$COMPOSE_JOB_NETWORK_NAME\\"}}',
    );
    expect(source).toContain('database_port="5432"');
    expect(source).toContain('database_host="127.0.0.1"');
    // Each worker's environment names its own cluster only, with that cluster's own password.
    expect(source).toContain(
      `EKKLESIA_TEST_POSTGRES_ADMIN_URL="postgresql://$POSTGRES_USER:\${worker_password[k]}@\${worker_host[k]}:\${worker_port[k]}/$POSTGRES_DB"`,
    );
    expect(source).not.toContain("$POSTGRES_PASSWORD@");
    expect(source).toContain("--config vitest.migrations.integration.config.ts");
    // A full run is planned before Docker starts and checked after every worker has finished; a
    // targeted run (with arguments) is the serial suite, exactly as before.
    expect(source).toContain('scripts/integration-workers.ts" plan');
    expect(source).toContain('scripts/integration-workers.ts" check');
    expect(source).toContain(
      'exec setsid pnpm exec vitest run --config vitest.migrations.integration.config.ts "$@"',
    );
    expect(source).toContain(`max_workers=${MAX_INTEGRATION_WORKERS}`);
    expect(source).toMatch(/^default_workers=[1-9]$/mu);
    // Every worker runs to its end; nothing stops the others when one fails.
    expect(source).not.toMatch(/--bail|--fail-fast/u);
    // A signal during start-up: every `compose up` still running is stopped and awaited before the
    // stacks are removed, so nothing it was creating outlives the run.
    const cleanup = source.slice(source.indexOf("cleanup() {"));
    expect(cleanup.indexOf("stop_startup")).toBeGreaterThan(0);
    expect(cleanup.indexOf("stop_startup")).toBeLessThan(
      cleanup.indexOf("down --volumes --remove-orphans"),
    );
    expect(source).not.toContain("0.0.0.0");
    expect(source).not.toContain('compose[@]}" logs');
    expect(source.indexOf("compose_job_network_disconnect")).toBeLessThan(
      source.indexOf("down --volumes --remove-orphans"),
    );
  });

  it("includes every official platform layer in the workspace", async () => {
    const source = await readFile(path.join(repositoryRoot, "pnpm-workspace.yaml"), "utf8");
    const workspace = parse(source) as WorkspaceDocument;

    expect(workspace.packages).toEqual(
      expect.arrayContaining([
        "apps/*",
        "builders/*",
        "core",
        "modules/*",
        "surfaces/*",
        "templates/*",
      ]),
    );
  });

  it("dispatches root and future package quality tasks through Turborepo", async () => {
    const packageSource = await readFile(path.join(repositoryRoot, "package.json"), "utf8");
    const doctorSource = await readFile(
      path.join(repositoryRoot, "scripts", "run-doctor.ts"),
      "utf8",
    );
    const turboSource = await readFile(path.join(repositoryRoot, "turbo.json"), "utf8");
    const packageDocument = JSON.parse(packageSource) as PackageDocument;
    const turboDocument = JSON.parse(turboSource) as TurboDocument;

    expect(packageDocument.scripts?.lint).toBe("turbo run lint lint:root");
    expect(packageDocument.scripts?.test).toBe("turbo run test test:root");
    expect(packageDocument.scripts?.typecheck).toBe("turbo run typecheck typecheck:root");
    expect(packageDocument.scripts?.["modules:validate"]).toBe(
      "turbo run build && node core/dist/cli/validate-modules.js",
    );
    expect(packageDocument.scripts?.doctor).toBe("node scripts/run-doctor.ts");
    expect(doctorSource).toContain('runCommand("turbo", ["run", "build"])');
    expect(doctorSource).toContain('path.join(repositoryRoot, "core", "dist", "cli", "doctor.js")');
    expect(packageDocument.scripts?.verify).toContain("pnpm modules:validate");
    expect(turboDocument.tasks).toHaveProperty("//#lint:root");
    expect(turboDocument.tasks).toHaveProperty("//#test:root");
    expect(turboDocument.tasks).toHaveProperty("//#typecheck:root");
  });
});
