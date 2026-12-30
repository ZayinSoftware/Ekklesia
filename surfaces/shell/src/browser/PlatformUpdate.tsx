import { Badge, Button, Dialog, InlineNotice } from "@ekklesia/ui";
import { type ReactElement, useCallback, useId, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { readModuleInstaller } from "../module-installer-protocol.js";
import type { PlatformUpdateView } from "../platform-update-protocol.js";
import { PillChoiceGroup } from "./choice-group.js";
import { Details, Note, WhatsNew } from "./ModuleChangeDialog.js";
import { lookLine } from "./module-installer-copy.js";
import {
  askProblem,
  awayFor,
  nightLine,
  noWayBackTo,
  OLD_PROXY,
  othersLine,
  pastLines,
  TOO_SOON,
  updateCard,
} from "./platform-update-copy.js";
import type { PlatformUpdateControls, UpdateQuestion } from "./platform-update-state.js";
import { ShellIcon } from "./shell-icons.js";
import { TimeZoneDialog } from "./TimeZoneCard.js";
import { deviceTimeZone, placeOf } from "./time-zones.js";
import { clocksDiffer, comingNight, isTonight, timeThere } from "./tonight.js";
import { useSummary } from "./use-summary.js";

/**
 * The platform's own update on Settings → System (ADR 0152 §13): one card with one line and one button at most,
 * the window that asks when, and the updates there were.
 */

interface Shown {
  readonly controls: PlatformUpdateControls;
  readonly now: Date;
  /** The church's: `null` while none is set, `undefined` when that isn't known. */
  readonly timeZone: string | null | undefined;
  readonly view: PlatformUpdateView;
}

/** The newer version there is, and what can be done about it. */
export function PlatformUpdateCard(
  props: Shown & {
    readonly config: EkklesiaHostConfig;
    /** Opens Installed, where a module's own update is. */
    readonly onOpenModules: () => void;
  },
): ReactElement | null {
  const { config, controls, now, view } = props;
  const headingId = useId();
  const inTheWay = view.state === "blocked" && view.blockedBy[0]?.reason === "MODULE";
  const load = useCallback((signal: AbortSignal) => readModuleInstaller(config, signal), [config]);
  const modules = useSummary(inTheWay, load);
  const card = updateCard(view, now, {
    hasUpdate: (id) =>
      modules.kind === "ready" &&
      modules.value.installed.some((module) => module.id === id && module.update !== null),
    leaving: controls.leaving,
    meanwhile: controls.meanwhile,
    timeZone: props.timeZone ?? undefined,
  });
  if (card === undefined) {
    return null;
  }
  const { action } = card;
  const act = {
    ask: () => controls.open("ask"),
    cancel: controls.cancel,
    look: controls.lookAgain,
    modules: props.onOpenModules,
  };
  const looking = controls.look === "looking";
  // Which of the two it is isn't said before the modules' own updates are known.
  const undecided = inTheWay && modules.kind === "loading";
  const failed =
    controls.dialog === undefined && controls.problem !== undefined
      ? askProblem(controls.problem)
      : action?.kind === "look" && controls.look === "too-soon"
        ? TOO_SOON
        : undefined;
  const text = undecided ? undefined : (failed ?? card.text);
  return (
    <section
      aria-labelledby={headingId}
      className="ek-shell-update"
      data-attention={card.attention}
      data-icon={card.icon}
      data-testid="platform-update"
    >
      <span className="ek-shell-module-tile">
        <ShellIcon name={card.icon} size={24} />
      </span>
      <div className="ek-shell-update__copy">
        <h2 id={headingId}>{card.title}</h2>
        {/* What changes by itself is read out. */}
        <p aria-live="polite" data-testid="platform-update-text">
          {text}
        </p>
      </div>
      {action === undefined || undecided ? undefined : (
        <Button
          data-testid={`platform-update-${action.kind}`}
          disabled={controls.asking || looking}
          onClick={act[action.kind]}
          {...(action.kind === "ask" || action.kind === "modules" || card.attention === true
            ? { variant: "primary" as const }
            : {})}
        >
          {action.kind === "look" && looking ? "Checking…" : action.label}
        </Button>
      )}
    </section>
  );
}

/** What asks: to exactly that version, and when. What it shows is what is asked for, and it stays as it is until the
 * owner looks at what has taken its place. */
function AskDialog(props: Shown & { readonly question: UpdateQuestion }) {
  const { controls, now, question } = props;
  const { changed, since, view } = question;
  const { offer } = view;
  const version = view.version ?? "";
  // Who else is there now isn't part of the offer, so that is said as it is.
  const { others } = props.view;
  const problem = changed ? "OFFER_CHANGED" : controls.problem;
  const [when, setWhen] = useState<"now" | "tonight">("now");
  const [chosen, setChosen] = useState<string | undefined>(deviceTimeZone);
  const [choosing, setChoosing] = useState(false);
  const zoneLabel = useId();
  const isNew = typeof props.timeZone !== "string";
  const timeZone = props.timeZone ?? chosen;
  const night = timeZone === undefined ? undefined : comingNight(since, timeZone);
  const tonight = when === "tonight";
  if (choosing) {
    return (
      <TimeZoneDialog
        now={now}
        onChoose={(id) => {
          setChosen(id);
          setChoosing(false);
        }}
        onDismiss={() => setChoosing(false)}
        value={chosen ?? null}
      />
    );
  }
  return (
    <Dialog
      actions={
        <>
          <Button data-testid="platform-update-close" onClick={controls.close}>
            Cancel
          </Button>
          {problem === "OFFER_CHANGED" ? (
            <Button
              data-testid="platform-update-look-anew"
              disabled={controls.asking}
              onClick={() => controls.open("ask")}
              variant="primary"
            >
              Look again
            </Button>
          ) : (
            <Button
              data-testid="platform-update-confirm"
              disabled={controls.asking || (tonight && night === undefined)}
              onClick={() =>
                controls.update(
                  tonight && timeZone !== undefined && night !== undefined
                    ? { at: night, isNew, kind: "tonight", timeZone }
                    : { kind: "now", notice: others > 0 },
                )
              }
              variant="primary"
            >
              Update
            </Button>
          )}
        </>
      }
      className="ek-shell-module-dialog"
      data-testid="platform-update-dialog"
      onDismiss={controls.close}
      open
      title={`Update to ${version}?`}
    >
      {problem === undefined ? undefined : (
        <InlineNotice tone={problem === "OFFER_CHANGED" ? "info" : "danger"}>
          <span data-testid="platform-update-problem">{askProblem(problem)}</span>
        </InlineNotice>
      )}
      <WhatsNew update={{ repository: offer.repository, version }} />
      <PillChoiceGroup
        legend="When"
        look="segments"
        name="platform-update-when"
        onChange={setWhen}
        options={[
          { label: "Now", value: "now" },
          {
            label:
              night === undefined || isTonight(night, now, timeZone)
                ? `Tonight at ${night === undefined ? "3 AM" : timeThere(night, timeZone)}`
                : nightLine(night, now, timeZone),
            value: "tonight",
          },
        ]}
        testId="platform-update-when"
        value={when}
      />
      {tonight && isNew ? (
        <div className="ek-shell-update-zone">
          <span id={zoneLabel}>Your church’s time zone</span>
          <button
            aria-describedby={zoneLabel}
            className="ek-shell-update-zone__pick ek-focusable"
            data-testid="platform-update-zone"
            onClick={() => setChoosing(true)}
            type="button"
          >
            {chosen === undefined ? "Choose" : placeOf(chosen)}
            <ShellIcon name="disclosure" size={18} />
          </button>
        </div>
      ) : undefined}
      <Note icon="briefly" testId="platform-update-away">
        {awayFor(offer.seconds)}
      </Note>
      {tonight && night !== undefined && timeZone !== undefined && clocksDiffer(night, timeZone) ? (
        <Note icon="atNight" testId="platform-update-there">
          {`That’s ${timeThere(night, timeZone)} in ${placeOf(timeZone)}.`}
        </Note>
      ) : undefined}
      {!tonight && others > 0 ? (
        <Note icon="accessNames" testId="platform-update-others">
          {othersLine(others)}
        </Note>
      ) : undefined}
      {view.installed === null ? undefined : (
        <Note icon="noWayBack" testId="platform-update-no-way-back">
          {noWayBackTo(view.installed)}
        </Note>
      )}
      <Details
        rows={[
          ["Version", version],
          ["From", offer.repository],
          ["Database changes", String(offer.migrations)],
        ]}
        testId="platform-update-details"
      />
    </Dialog>
  );
}

function HistoryDialog(props: Shown): ReactElement {
  const { controls, now, view } = props;
  return (
    <Dialog
      actions={
        <Button data-testid="platform-update-history-close" onClick={controls.close}>
          Close
        </Button>
      }
      className="ek-shell-module-dialog"
      data-testid="platform-update-history"
      onDismiss={controls.close}
      open
      title="History"
    >
      <ul className="ek-shell-update-history">
        {pastLines(view, now).map((past) => (
          <li key={past.key}>
            <strong>{past.version}</strong>
            <span>
              {past.when}
              {past.text === undefined ? undefined : <small>{past.text}</small>}
            </span>
            <Badge tone={past.badge.tone}>{past.badge.label}</Badge>
          </li>
        ))}
      </ul>
      {view.oldProxy ? (
        <Note icon="attention" testId="platform-update-old-proxy">
          {OLD_PROXY}
        </Note>
      ) : undefined}
    </Dialog>
  );
}

/** The window that is open, if one is. */
export function PlatformUpdateDialog(props: Shown): ReactElement | null {
  const { controls } = props;
  switch (controls.dialog) {
    case "ask":
      return controls.question === undefined ? null : (
        <AskDialog {...props} question={controls.question} />
      );
    case "history":
      return <HistoryDialog {...props} />;
    case undefined:
      return null;
  }
}

/** In its place while that can't be read. The rest of the page doesn't depend on it. */
export function PlatformUpdateUnread(props: { readonly onRetry: () => void }): ReactElement {
  return (
    <div className="ek-shell-update-foot" data-testid="platform-update-unread">
      <p>Updates couldn’t be loaded</p>
      <Button data-testid="platform-update-retry" onClick={props.onRetry} size="sm" variant="quiet">
        Retry
      </Button>
    </div>
  );
}

/** For how long a look that has begun and hasn't found anything yet is still at it, and not one that failed. */
const LOOKING_MS = 10 * 60_000;

/** At the foot of the page: when the server last looked, and the updates there were. */
export function PlatformUpdateFoot(props: Shown): ReactElement | null {
  const { controls, now, view } = props;
  const looking = controls.look === "looking";
  const { completeAt, lookedAt } = view;
  const underWay = lookedAt !== null && now.getTime() - Date.parse(lookedAt) < LOOKING_MS;
  const line = lookLine(
    "installed",
    { completeAt, lookedAt: underWay ? completeAt : lookedAt },
    controls.look === "failed",
    now,
  );
  const past = view.history.length > 0 || view.running !== null;
  if (!view.available && !past) {
    return null;
  }
  return (
    <div className="ek-shell-update-foot">
      {view.available ? (
        <>
          <p aria-live="polite" data-testid="platform-update-looked">
            {controls.look === "too-soon" ? TOO_SOON : line}
          </p>
          <Button
            data-testid="platform-update-look-again"
            disabled={
              controls.asking || looking || view.plan !== null || view.state === "preparing"
            }
            onClick={controls.lookAgain}
            size="sm"
            variant="quiet"
          >
            {looking ? "Checking…" : "Check again"}
          </Button>
        </>
      ) : undefined}
      {past ? (
        <Button
          className="ek-shell-update-foot__history"
          data-testid="platform-update-open-history"
          onClick={() => controls.open("history")}
          size="sm"
          variant="quiet"
        >
          History
        </Button>
      ) : undefined}
    </div>
  );
}
