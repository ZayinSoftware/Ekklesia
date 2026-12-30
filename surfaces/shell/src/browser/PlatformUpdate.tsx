import { Badge, Button, Dialog, InlineNotice } from "@ekklesia/ui";
import { type ReactElement, useId, useState } from "react";
import type { PlatformUpdateOffer, PlatformUpdateView } from "../platform-update-protocol.js";
import { PillChoiceGroup } from "./choice-group.js";
import { Details, Note, WhatsNew } from "./ModuleChangeDialog.js";
import { ModuleIcon } from "./module-icon.js";
import { lookLine, together } from "./module-installer-copy.js";
import {
  askProblem,
  awayFor,
  newAccessLine,
  nightLine,
  nothingLost,
  notYet,
  noWayBackTo,
  offUntil,
  OLD_PROXY,
  othersLine,
  pastLines,
  TOO_SOON,
  updateCard,
} from "./platform-update-copy.js";
import type { PlatformUpdateControls } from "./platform-update-state.js";
import { ShellIcon } from "./shell-icons.js";
import { TimeZoneDialog } from "./TimeZoneCard.js";
import { deviceTimeZone, placeOf } from "./time-zones.js";
import { clocksDiffer, comingNight, isTonight, timeThere } from "./tonight.js";

/**
 * The platform's own update on Settings → System (ADR 0152 §13): one card with one line and one button at most,
 * the window that asks when, the one before it that advises against leaving a module behind (ADR 0176), and the
 * updates there were.
 */

interface Shown {
  readonly controls: PlatformUpdateControls;
  readonly now: Date;
  /** The church's: `null` while none is set, `undefined` when that isn't known. */
  readonly timeZone: string | null | undefined;
  readonly view: PlatformUpdateView;
}

/** The newer version there is, and what can be done about it. */
export function PlatformUpdateCard(props: Shown): ReactElement | null {
  const { controls, now, view } = props;
  const headingId = useId();
  const card = updateCard(view, now, {
    leaving: controls.leaving,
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
    warn: () => controls.open("warn"),
  };
  const looking = controls.look === "looking";
  const failed =
    controls.dialog === undefined && controls.problem !== undefined
      ? askProblem(controls.problem)
      : action?.kind === "look" && controls.look === "too-soon"
        ? TOO_SOON
        : undefined;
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
          {failed ?? card.text}
        </p>
      </div>
      {action === undefined ? undefined : (
        <Button
          data-testid={`platform-update-${action.kind}`}
          disabled={controls.asking || looking}
          onClick={act[action.kind]}
          // What is advised against isn't the page's main thing to do.
          {...(action.kind === "ask" || (card.attention === true && action.kind !== "warn")
            ? { variant: "primary" as const }
            : {})}
        >
          {action.kind === "look" && looking ? "Checking…" : action.label}
        </Button>
      )}
    </section>
  );
}

/** What comes along: the platform's own version first, then each module's. */
function Everything(props: {
  readonly offer: PlatformUpdateOffer;
  readonly version: string;
}): ReactElement {
  const { offer, version } = props;
  return (
    <ul className="ek-shell-update-all" data-testid="platform-update-everything">
      <li>
        <ShellIcon name="settingsSystem" size={20} />
        <span>{`Version ${version}`}</span>
        <WhatsNew update={{ repository: offer.repository, version }} />
      </li>
      {offer.updates.map((module) => (
        <li key={module.id}>
          <ModuleIcon icon={module.icon} />
          <span>{`${module.name} ${module.version}`}</span>
          <WhatsNew update={module} />
          {module.newAccess.map((access) => (
            <small key={access.kind === "module" ? access.id : access.kind}>
              <Badge tone="warning">New</Badge>
              {newAccessLine(access)}
            </small>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** Before an update that would leave a module behind: it says not to. */
function WarnDialog(
  props: Pick<Shown, "controls"> & {
    readonly offer: PlatformUpdateOffer;
    readonly version: string;
  },
): ReactElement {
  const { controls, version } = props;
  const { without } = props.offer;
  return (
    <Dialog
      actions={
        <>
          <Button
            data-testid="platform-update-anyway"
            onClick={() => controls.open("ask")}
            variant="danger"
          >
            Update anyway
          </Button>
          <Button data-testid="platform-update-wait" onClick={controls.close} variant="primary">
            Wait
          </Button>
        </>
      }
      className="ek-shell-module-dialog"
      data-testid="platform-update-warning"
      onDismiss={controls.close}
      open
      title={`Update without ${together(without)}?`}
    >
      <InlineNotice title="Better wait" tone="warning">
        {notYet(without, version)}
      </InlineNotice>
      <Note icon="power">{offUntil(without)}</Note>
      {without.some(({ screens }) => screens) ? (
        <Note icon="accessScreens" testId="platform-update-warning-screens">
          {`Your screens stop showing ${without.length === 1 ? "it" : together(without.filter(({ screens }) => screens))}.`}
        </Note>
      ) : undefined}
      <Note icon="saved">{nothingLost(without)}</Note>
    </Dialog>
  );
}

/** What asks: to exactly that version, and when. */
function AskDialog(props: Shown & { readonly offer: PlatformUpdateOffer }) {
  const { controls, now, offer, view } = props;
  const { only } = view;
  const { updates, without } = offer;
  const all = updates.length > 0;
  const version = view.version ?? "";
  const [when, setWhen] = useState<"now" | "tonight">("now");
  const [chosen, setChosen] = useState<string | undefined>(deviceTimeZone);
  const [choosing, setChoosing] = useState(false);
  const zoneLabel = useId();
  const isNew = typeof props.timeZone !== "string";
  const timeZone = props.timeZone ?? chosen;
  const night = timeZone === undefined ? undefined : comingNight(now, timeZone);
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
  const unable = controls.asking || (tonight && timeZone === undefined);
  const update = (digest: string) =>
    controls.update(
      digest,
      tonight && timeZone !== undefined ? { isNew, kind: "tonight", timeZone } : { kind: "now" },
    );
  return (
    <Dialog
      actions={
        <>
          {only !== null ? (
            <Button
              className="ek-shell-update-only"
              data-testid="platform-update-only"
              disabled={unable}
              onClick={() => update(only.digest)}
              variant="quiet"
            >
              {`Only ${version}`}
            </Button>
          ) : undefined}
          <Button data-testid="platform-update-close" onClick={controls.close}>
            Cancel
          </Button>
          <Button
            data-testid="platform-update-confirm"
            disabled={unable}
            onClick={() => update(offer.digest)}
            variant={without.length > 0 ? "danger" : "primary"}
          >
            {all && without.length === 0 ? "Update all" : "Update"}
          </Button>
        </>
      }
      className="ek-shell-module-dialog"
      data-testid="platform-update-dialog"
      onDismiss={controls.close}
      open
      title={
        without.length > 0
          ? `Update without ${together(without)}?`
          : all
            ? "Update all?"
            : `Update to ${version}?`
      }
    >
      {controls.problem === undefined ? undefined : (
        <InlineNotice tone={controls.problem === "OFFER_CHANGED" ? "info" : "danger"}>
          <span data-testid="platform-update-problem">{askProblem(controls.problem)}</span>
        </InlineNotice>
      )}
      {without.length > 0 ? (
        <InlineNotice tone="warning">{notYet(without, version)}</InlineNotice>
      ) : undefined}
      {all ? (
        <Everything offer={offer} version={version} />
      ) : (
        <WhatsNew update={{ repository: offer.repository, version }} />
      )}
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
      {!tonight && view.others > 0 ? (
        <Note icon="accessNames" testId="platform-update-others">
          {othersLine(view.others)}
        </Note>
      ) : undefined}
      {view.installed === null ? undefined : (
        <Note icon="noWayBack" testId="platform-update-no-way-back">
          {noWayBackTo(all ? undefined : view.installed)}
        </Note>
      )}
      <Details
        rows={[
          ["Version", version],
          ["From", offer.repository],
          ...updates.map(({ name, sha256 }) => [`${name} package`, sha256] as const),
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
  const { controls, view } = props;
  switch (controls.dialog) {
    case "ask":
      return view.offer === null ? null : <AskDialog {...props} offer={view.offer} />;
    case "warn":
      return view.offer === null || view.offer.without.length === 0 ? null : (
        <WarnDialog controls={controls} offer={view.offer} version={view.version ?? ""} />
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
