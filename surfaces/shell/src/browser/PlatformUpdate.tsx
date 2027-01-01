import { Badge, Button, Dialog, InlineNotice } from "@ekklesia/ui";
import { type ReactElement, useId, useState } from "react";
import type { PlatformUpdateOffer, PlatformUpdateView } from "../platform-update-protocol.js";
import { PillChoiceGroup } from "./choice-group.js";
import { Details, Note, WhatsNew } from "./ModuleChangeDialog.js";
import { ModuleIcon } from "./module-icon.js";
import { accessLine, connectsTo, lookLine, together } from "./module-installer-copy.js";
import {
  askProblem,
  awayFor,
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
import type { PlatformUpdateControls, UpdateQuestion } from "./platform-update-state.js";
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
            <small key={"id" in access ? `${access.kind} ${access.id}` : access.kind}>
              <Badge tone="warning">New</Badge>
              {access.kind === "service" ? connectsTo(access) : accessLine(access).text}
            </small>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** Instead of the button that would approve what isn't there any more. */
function LookAnew(props: Pick<Shown, "controls">): ReactElement {
  return (
    <Button
      data-testid="platform-update-look-anew"
      disabled={props.controls.asking}
      onClick={props.controls.askAnew}
      variant="primary"
    >
      Look again
    </Button>
  );
}

function Problem(props: { readonly code: string | undefined }): ReactElement | null {
  return props.code === undefined ? null : (
    <InlineNotice tone={props.code === "OFFER_CHANGED" ? "info" : "danger"}>
      <span data-testid="platform-update-problem">{askProblem(props.code)}</span>
    </InlineNotice>
  );
}

/** Before an update that would leave a module behind: it says not to. */
function WarnDialog(
  props: Pick<Shown, "controls"> & { readonly question: UpdateQuestion },
): ReactElement {
  const { controls } = props;
  const { changed, view } = props.question;
  const { without } = view.offer;
  const version = view.version ?? "";
  return (
    <Dialog
      actions={
        <>
          {changed ? (
            <LookAnew controls={controls} />
          ) : (
            <Button
              data-testid="platform-update-anyway"
              onClick={() => controls.open("ask")}
              variant="danger"
            >
              Update anyway
            </Button>
          )}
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
      <Problem code={changed ? "OFFER_CHANGED" : undefined} />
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

/** What asks: to exactly that version, and when. What it shows is what is asked for, and it stays as it is until the
 * owner looks at what has taken its place. */
function AskDialog(props: Shown & { readonly question: UpdateQuestion }) {
  const { controls, now, question } = props;
  const { changed, since, view } = question;
  const { only } = view;
  /** Without the modules' updates, which is another offer: the window then shows that one. */
  const [alone, setAlone] = useState(false);
  const offer =
    alone && only !== null ? { ...view.offer, ...only, updates: [], without: [] } : view.offer;
  const { updates, without } = offer;
  const all = updates.length > 0;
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
  const unable = controls.asking || (tonight && night === undefined);
  const update = () =>
    controls.update(
      offer.digest,
      tonight && timeZone !== undefined && night !== undefined
        ? { at: night, isNew, kind: "tonight", timeZone }
        : { kind: "now", notice: others > 0 },
    );
  return (
    <Dialog
      actions={
        <>
          {only !== null && problem !== "OFFER_CHANGED" ? (
            <Button
              className="ek-shell-update-only"
              data-testid="platform-update-only"
              disabled={controls.asking}
              onClick={() => setAlone(!alone)}
              variant="quiet"
            >
              {alone ? "Update all" : `Only ${version}`}
            </Button>
          ) : undefined}
          <Button data-testid="platform-update-close" onClick={controls.close}>
            Cancel
          </Button>
          {problem === "OFFER_CHANGED" ? (
            <LookAnew controls={controls} />
          ) : (
            <Button
              data-testid="platform-update-confirm"
              disabled={unable}
              onClick={update}
              variant={without.length > 0 ? "danger" : "primary"}
            >
              {all && without.length === 0 ? "Update all" : "Update"}
            </Button>
          )}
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
      <Problem code={problem} />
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
      {!tonight && others > 0 ? (
        <Note icon="accessNames" testId="platform-update-others">
          {othersLine(others)}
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
  const { controls } = props;
  switch (controls.dialog) {
    case "ask":
      return controls.question === undefined ? null : (
        <AskDialog {...props} question={controls.question} />
      );
    case "warn":
      return controls.question === undefined ? null : (
        <WarnDialog controls={controls} question={controls.question} />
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
