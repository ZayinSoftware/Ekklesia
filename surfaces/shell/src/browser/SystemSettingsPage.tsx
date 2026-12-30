import { designToken } from "@ekklesia/design-tokens";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
} from "@ekklesia/ui";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  HostInstallationError,
  type InstallationSystem,
  readInstallationSystem,
} from "../installation-protocol.js";
import { BackupDone, BackupNow, backupLookAgainMs } from "./BackupNow.js";
import { SetupDialog } from "./SetupDialog.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";
import {
  backupsFact,
  certificatesFact,
  moduleBadge,
  SYSTEM_ATTENTION_HINT,
  type SystemFact,
} from "./system-copy.js";
import { TimeZoneCard } from "./TimeZoneCard.js";

type SystemState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: InstallationSystem }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

/** How soon the page asks again when it could not read what it shows. */
const UNREAD_MS = 10_000;

/** One fact about the installation, as a Settings summary card: a heading, a badge or a plain
 * value, and a line. */
function FactCard(props: {
  readonly testId: string;
  readonly icon: ShellIconName;
  readonly title: string;
  readonly fact: SystemFact | { readonly value: string; readonly detail?: string };
  /** What can be done about it here. */
  readonly children?: ReactNode;
}): ReactElement {
  const headingId = useId();
  const badge = "badge" in props.fact ? props.fact.badge : undefined;
  const attention = "badge" in props.fact && props.fact.attention === true;
  return (
    <section
      aria-labelledby={headingId}
      className="ek-shell-summary ek-shell-summary--compact"
      data-testid={props.testId}
    >
      <h2 className="ek-shell-summary__heading" id={headingId}>
        <ShellIcon name={props.icon} />
        {props.title}
      </h2>
      <div style={{ alignContent: "start", display: "grid", gap: designToken("spacing.2xs") }}>
        <p className="ek-shell-summary__status" data-testid={`${props.testId}-status`}>
          {badge === undefined ? (
            "value" in props.fact ? (
              props.fact.value
            ) : undefined
          ) : (
            <Badge tone={badge.tone}>{badge.label}</Badge>
          )}
        </p>
        {props.fact.detail === undefined ? undefined : (
          <p className="ek-shell-summary__detail" data-testid={`${props.testId}-detail`}>
            {props.fact.detail}
          </p>
        )}
        {attention ? (
          <p className="ek-shell-summary__detail" data-testid={`${props.testId}-hint`}>
            {SYSTEM_ATTENTION_HINT}
          </p>
        ) : undefined}
      </div>
      {props.children}
    </section>
  );
}

/** What only the guided setup does (ADR 0135 §8), which an owner can have this server open from here. */
function ServerCard(props: {
  readonly config: EkklesiaHostConfig;
  readonly system: InstallationSystem;
}): ReactElement {
  const headingId = useId();
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-labelledby={headingId}
      className="ek-shell-summary ek-shell-summary--compact"
      data-testid="system-server"
    >
      <h2 className="ek-shell-summary__heading" id={headingId}>
        <ShellIcon name="settingsSystem" />
        This server
      </h2>
      <p className="ek-shell-summary__detail">
        {props.system.backups.state === "not-set-up"
          ? "Set up backups."
          : "Move to a new server, or make a new recovery kit."}
      </p>
      <Button data-testid="system-server-setup" onClick={() => setOpen(true)} variant="secondary">
        Open setup
      </Button>
      {open && (
        <SetupDialog config={props.config} onDismiss={() => setOpen(false)} title="Open setup" />
      )}
    </section>
  );
}

function ModulesCard(props: { readonly system: InstallationSystem }): ReactElement {
  const headingId = useId();
  const { modules } = props.system;
  return (
    <section aria-labelledby={headingId} className="ek-shell-summary" data-testid="system-modules">
      <h2 className="ek-shell-summary__heading" id={headingId}>
        <ShellIcon name="module" />
        Modules
      </h2>
      {modules.length === 0 ? (
        <p className="ek-shell-summary__status" data-testid="system-modules-none">
          No modules installed
        </p>
      ) : (
        <ul className="ek-shell-system-modules">
          {modules.map((module) => {
            const badge = moduleBadge(module);
            return (
              <li data-testid={`system-module-${module.id}`} key={module.id}>
                <span className="ek-shell-system-modules__name">
                  <bdi dir="auto">{module.name}</bdi>
                </span>
                <span className="ek-shell-system-modules__version">{module.version}</span>
                <Badge tone={badge.tone}>{badge.label}</Badge>
                {module.restartRequired ? <Badge tone="info">Restart needed</Badge> : undefined}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const systemClock = (): Date => new Date();

/**
 * `/settings/system` (ADR 0130): what this installation runs, and whether its backups and
 * certificates are fine, as the installer last recorded them. The church's time zone is the one thing
 * this page changes (ADR 0142, `TimeZoneCard`), and an owner can ask for a backup (ADR 0167 §13). What
 * else an owner does with the server itself is done in its guided setup, which this can open (ADR 0135
 * §8). Permission review's card stays on top when something waits (design §3.15).
 */
export function SystemSettingsPage(props: {
  readonly back: PageHeaderBack;
  readonly config: EkklesiaHostConfig;
  /** Shown above the facts: Permission review's card. */
  readonly children?: ReactNode;
  /** Told the church's time zone whenever this page reads or saves it. */
  readonly onTimeZone?: ((timeZone: string | null) => void) | undefined;
  /** For tests: the clock "last backup" is measured against. */
  readonly now?: () => Date;
}): ReactElement {
  const { config } = props;
  const [state, setState] = useState<SystemState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setState({ kind: "loading" });
    setAttempt((value) => value + 1);
  }, []);
  const readAgain = useCallback(() => setAttempt((value) => value + 1), []);

  const clock = props.now ?? systemClock;
  /** Whether something is shown, which stays when it can't be read again. */
  const shown = useRef(false);
  useEffect(() => {
    void attempt;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      const again = (after: number | undefined): void => {
        if (after !== undefined) timer = setTimeout(read, after);
      };
      readInstallationSystem(config, controller.signal).then(
        (value) => {
          if (controller.signal.aborted) return;
          shown.current = true;
          setState({ kind: "ready", value });
          again(backupLookAgainMs(value, clock()));
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          if (error instanceof HostInstallationError && error.failure.status === 403) {
            shown.current = false;
            setState({ kind: "denied" });
          } else if (shown.current) {
            again(UNREAD_MS);
          } else {
            setState({ kind: "failed" });
          }
        },
      );
    };
    read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [config, attempt, clock]);

  const now = clock();
  return (
    <div
      data-testid="settings-section-system"
      style={{ display: "grid", gap: designToken("spacing.xl") }}
    >
      <PageHeader back={props.back} title="System" />
      {props.children}
      {state.kind === "loading" ? <LoadingState label="Loading…" /> : undefined}
      {state.kind === "denied" ? (
        <EmptyState
          description="Ask an administrator if you need access."
          title="System isn't available to you"
        />
      ) : undefined}
      {state.kind === "failed" ? (
        <div data-testid="system-load-failed">
          <ErrorState
            actions={
              <Button data-testid="system-retry" onClick={retry}>
                Retry
              </Button>
            }
            description="Try again in a moment."
            title="System details could not be loaded"
          />
        </div>
      ) : undefined}
      {state.kind === "ready" ? (
        <>
          <div className="ek-shell-overview ek-shell-overview--compact">
            <FactCard
              fact={
                state.value.channel === "release"
                  ? { value: state.value.version }
                  : {
                      badge: { label: "Development build", tone: "info" },
                      detail: state.value.version,
                    }
              }
              icon="systemVersion"
              testId="system-version"
              title="Version"
            />
            <TimeZoneCard config={config} now={props.now} onTimeZone={props.onTimeZone} />
            <FactCard
              fact={backupsFact(state.value.backups, now)}
              icon="systemBackups"
              testId="system-backups"
              title="Backups"
            >
              <BackupNow config={config} now={now} onAsked={readAgain} system={state.value} />
            </FactCard>
            <FactCard
              fact={certificatesFact(state.value.certificates)}
              icon="systemCertificates"
              testId="system-certificates"
              title="Certificates"
            />
            {state.value.setup ? <ServerCard config={config} system={state.value} /> : undefined}
          </div>
          <ModulesCard system={state.value} />
        </>
      ) : undefined}
      <BackupDone system={state.kind === "ready" ? state.value : undefined} />
    </div>
  );
}
