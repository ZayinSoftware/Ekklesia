import { EmptyState, PageHeader } from "@ekklesia/ui";
import { type ReactElement, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { DashboardDestination, SettingsSection } from "../dashboard-routes.js";
import { type EkklesiaHostConfig, listHostDevices } from "../host-protocol.js";
import {
  type InstallationPresentation,
  type InstallationSystem,
  readInstallationSystem,
} from "../installation-protocol.js";
import { readInstallationMail } from "../mail-protocol.js";
import { BackupDone, BackupNow, backupLookAgainMs } from "./BackupNow.js";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import { SetupDialog } from "./SetupDialog.js";
import { settingsSectionDestination } from "./settings-catalog.js";
import { ShellPage } from "./settings-layout.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";
import { type BackupsNotice, backupsNotice, firstBackup } from "./system-copy.js";
import { useSummary } from "./use-summary.js";

/** How often this page looks again while the backups aren't known to be well: what it says then leaves by itself. */
const BACKUPS_MS = 60_000;

interface Item {
  readonly key: "branding" | "displays" | "email" | "modules";
  readonly icon: ShellIconName;
  readonly label: string;
  readonly to: DashboardDestination;
  /** Setup isn't finished without it. What a church may do without is offered beside these, and never alone. */
  readonly needed?: true;
}

interface Overview {
  /** `unknown` when this person may see them, and the server didn't say. */
  readonly backups?: InstallationSystem["backups"] | "unknown";
  /** "Back up now" (ADR 0167 §13), with `backups` when they are known. */
  readonly backupNow?: InstallationSystem["backupNow"];
  readonly modules?: number;
  /** Whether this server can open the guided setup from here. */
  readonly setup?: boolean;
  readonly left: readonly Item[];
}

const BRANDING: Item = {
  icon: "settingsBranding",
  key: "branding",
  label: "Church name and logo",
  to: settingsSectionDestination("branding"),
};
const MODULES: Item = {
  icon: "module",
  key: "modules",
  label: "Modules",
  to: settingsSectionDestination("discover"),
};

/**
 * What this person may see of it. What could not be read is left out, and its own page says why. Only the
 * backups are not: left out, they would look as good as those that are well.
 */
async function readOverview(
  config: EkklesiaHostConfig,
  sections: readonly SettingsSection[],
  signal: AbortSignal,
): Promise<Overview> {
  const may = <T,>(section: SettingsSection, read: () => Promise<T>): Promise<T | undefined> =>
    sections.includes(section) ? read().catch(() => undefined) : Promise.resolve(undefined);
  const [system, mail, displays] = await Promise.all([
    may("system", () => readInstallationSystem(config, signal)),
    may("email", () => readInstallationMail(config, signal)),
    may("displays", () => listHostDevices(config, signal)),
  ]);
  const left: Item[] = [];
  if (mail && mail.source !== "none" && mail.status !== "ready") {
    left.push({
      icon: "settingsEmail",
      key: "email",
      label: "Email",
      needed: true,
      to: settingsSectionDestination("email"),
    });
  }
  if (displays?.every((device) => device.revoked)) {
    left.push({
      icon: "settingsDisplays",
      key: "displays",
      label: "Displays",
      to: settingsSectionDestination("displays"),
    });
  }
  if (system === undefined) {
    return { left, ...(sections.includes("system") ? { backups: "unknown" as const } : {}) };
  }
  return {
    backupNow: system.backupNow,
    backups: system.backups,
    left,
    modules: system.modules.length,
    setup: system.setup,
  };
}

function Notice(props: {
  readonly history: HostHistory;
  readonly notice: BackupsNotice;
  /** The way out, where another backup is one. */
  readonly backupNow: ReactElement | undefined;
  /** Opens the guided setup, where backups are set up. */
  readonly setUp: (() => void) | undefined;
}): ReactElement {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="ek-shell-notice" data-testid="overview-backups">
      <ShellIcon name="attention" size={22} />
      <div className="ek-shell-notice__words">
        <h2 className="ek-shell-notice__title" id={headingId}>
          {props.notice.title}
        </h2>
        <p className="ek-shell-notice__text">{props.notice.text}</p>
        {props.backupNow}
        {props.setUp ? (
          <button
            className="ek-shell-summary__link ek-shell-notice__action"
            data-testid="overview-backups-action"
            onClick={props.setUp}
            type="button"
          >
            Set up backups
          </button>
        ) : (
          <DashboardLink
            className="ek-shell-summary__link"
            data-testid="overview-backups-action"
            history={props.history}
            to={settingsSectionDestination("system")}
            variant="text"
          >
            What to check
          </DashboardLink>
        )}
      </div>
    </section>
  );
}

/** What setup leaves to the Dashboard, for as long as there is any of it (ADR 0135 §9). */
function FinishPanel(props: {
  readonly history: HostHistory;
  readonly items: readonly Item[];
  readonly running: string | undefined;
  readonly kit: boolean;
}): ReactElement {
  const headingId = useId();
  const { items, running } = props;
  return (
    <section aria-labelledby={headingId} className="ek-shell-finish" data-testid="overview-finish">
      <h2 className="ek-shell-finish__title" id={headingId}>
        {items.length > 0 ? "Finish setting up" : "Your first backup"}
      </h2>
      <ul className="ek-shell-finish__done">
        <li>
          <ShellIcon name="done" size={18} />
          Web address
        </li>
        {props.kit && (
          <li>
            <ShellIcon name="done" size={18} />
            Recovery kit
          </li>
        )}
        {running !== undefined && (
          <li data-running>
            <ShellIcon name="busy" size={18} />
            {running}
          </li>
        )}
      </ul>
      {running !== undefined && (
        <p className="ek-shell-finish__note">Not protected until it is done and checked.</p>
      )}
      {items.length > 0 && (
        <ul className="ek-shell-finish__left">
          {items.map(({ icon, key, label, to }) => (
            <li key={key}>
              <DashboardLink
                className="ek-shell-finish__link"
                data-testid={`overview-left-${key}`}
                history={props.history}
                to={to}
                variant="text"
              >
                <ShellIcon name={icon} />
                <span>{label}</span>
                <ShellIcon name="disclosure" size={18} />
              </DashboardLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The Dashboard's landing page (DESIGN.md §5, ADR 0057).
 *
 * It shows what setup has left to do and what is wrong with the backups, to whoever may do something
 * about it, for as long as it is so: it is worked out each time, and kept nowhere (ADR 0135 §9). Its
 * cards will come from modules through a contract that does not exist yet, so for now it honestly
 * says it is empty rather than inventing content.
 *
 * When the sidebar lists no module pages, someone who may open Discover is offered it here; the
 * sidebar itself stays navigation only. The words don't say why the list is empty: modules may be
 * installed without pages of their own, or this person may not be allowed to see them.
 */
export function OverviewPage(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  /** Offer Discover: the sidebar lists no module pages, and this person may open Discover. */
  readonly offerDiscover: boolean;
  /** The church's name and logo, as the whole Dashboard shows them. */
  readonly presentation: Pick<InstallationPresentation, "logo" | "name">;
  /** The platform's settings this person may open. */
  readonly sections: readonly SettingsSection[];
  /** For tests: the clock "last backup" is measured against. */
  readonly now?: () => Date;
}): ReactElement {
  const { config, history, presentation, sections } = props;
  const [round, setRound] = useState(0);
  const [settingUp, setSettingUp] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) => {
      void round;
      return readOverview(config, sections, signal);
    },
    [config, sections, round],
  );
  const overview = useSummary(true, load);
  const {
    backupNow,
    backups,
    left: others = [],
    modules,
    setup,
  } = overview.kind === "ready" ? overview.value : {};
  const { logo, name } = presentation;
  const left = [
    ...(sections.includes("branding") && (name === null || logo === null)
      ? [name === null ? { ...BRANDING, needed: true as const } : BRANDING]
      : []),
    ...others,
    ...(sections.includes("discover") &&
    (modules === undefined ? props.offerDiscover : modules === 0)
      ? [MODULES]
      : []),
  ];
  const running = backups && backups !== "unknown" ? firstBackup(backups) : undefined;
  const now = props.now?.() ?? new Date();
  const notice = backups && backupsNotice(backups, now);
  const system = useMemo(
    () => (backupNow && backups && backups !== "unknown" ? { backupNow, backups } : undefined),
    [backupNow, backups],
  );
  // Another backup is no answer to a check that failed.
  const mayBackUp = system?.backups.problem === "backup" ? system : undefined;
  const lookAgain = (mayBackUp && backupLookAgainMs(mayBackUp, now)) ?? BACKUPS_MS;
  const unwell = running !== undefined || notice !== undefined;
  const readAgain = useCallback(() => setRound((value) => value + 1), []);
  const done = useRef<HTMLParagraphElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each answer is waited for anew
  useEffect(() => {
    if (!unwell) {
      return;
    }
    const timer = setTimeout(readAgain, lookAgain);
    return () => clearTimeout(timer);
  }, [unwell, lookAgain, overview]);
  const items = overview.kind !== "loading" && left.some((item) => item.needed) ? left : [];
  const finish = items.length > 0 || running !== undefined;
  return (
    <ShellPage testId="host-overview" width="full">
      <PageHeader title="Overview" />
      <BackupDone place={done} system={system} />
      {notice && (
        <Notice
          backupNow={
            mayBackUp && (
              <BackupNow
                config={config}
                now={now}
                onAsked={readAgain}
                onGone={() => done.current?.focus({ preventScroll: true })}
                system={mayBackUp}
              />
            )
          }
          history={history}
          notice={notice}
          setUp={
            setup && backups !== "unknown" && backups?.state === "not-set-up"
              ? () => setSettingUp(true)
              : undefined
          }
        />
      )}
      {settingUp && (
        <SetupDialog config={config} onDismiss={() => setSettingUp(false)} title="Set up backups" />
      )}
      {finish && (
        <FinishPanel
          history={history}
          items={items}
          kit={backups !== undefined && notice?.kit !== false}
          running={running}
        />
      )}
      {!finish && notice === undefined && overview.kind !== "loading" && (
        <EmptyState
          action={
            props.offerDiscover ? (
              <DashboardLink
                data-testid="host-overview-discover"
                history={history}
                to={{ kind: "discover", view: "browse" }}
                variant="action"
              >
                Open Discover
              </DashboardLink>
            ) : undefined
          }
          description="Module summaries will show here."
          title="Nothing to show yet"
        />
      )}
    </ShellPage>
  );
}
