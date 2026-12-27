import { designToken } from "@ekklesia/design-tokens";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
  SelectMenu,
  TextInput,
} from "@ekklesia/ui";
import {
  type FormEvent,
  type MouseEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { dashboardPath } from "../dashboard-routes.js";
import {
  approveDevicePairing,
  displaySetupUrl,
  type EkklesiaHostConfig,
  type HostDeviceList,
  type HostDeviceSummary,
  HostProtocolError,
  type HostRoom,
  lookupDevicePairing,
} from "../host-protocol.js";
import { DashboardLink } from "./DashboardLink.js";
import { DevicePage } from "./DevicePage.js";
import {
  currentTarget,
  DEVICE_ICON,
  DEVICE_NAME_MAX,
  deviceNameTaken,
  devicesIn,
  deviceStatus,
  NONE,
  roomOptions,
  targetOptions,
  tidyName,
} from "./devices.js";
import type { HostHistory } from "./host-history.js";
import { RoomsDialog } from "./RoomsDialog.js";
import { ShellPage } from "./settings-layout.js";
import { ShellIcon } from "./shell-icons.js";
import {
  DEVICES_REFRESH_MS,
  type DisplayModules,
  useDevices,
  useDisplayModules,
} from "./use-devices.js";

/**
 * Settings → Devices (ADR 0138): the platform's own administration of what is paired with this
 * installation. The list, every device under its room; the rooms, in a dialog; adding a device; and
 * each device's own page ({@link DevicePage}).
 *
 * Devices are the platform's, whatever is installed: a new screen opens the platform's own
 * `/display/setup`, so it can be paired with no module at all, and a module later shows content on a
 * display it is set to show rather than creating one (ADR 0065). One record per physical screen, named
 * once here, never a second name kept by a module. Only someone who holds `core.devices.manage`
 * reaches it; the server refuses everyone else whatever this page shows.
 *
 * Nothing on the list takes focus by itself. The code field is focused only once the administrator has
 * chosen **Add device**, because typing the code is then plainly the next thing to do.
 */

/** How long after a pairing is approved the page keeps checking for the screen to collect its
 * credential, which is when the device comes into being (ADR 0036). */
const AWAIT_PAIRED_MS = 60_000;

export interface DevicesSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  /** Back from the list: to Settings, or to where a validated return target says (ADR 0063). */
  readonly back: PageHeaderBack;
  /** The device whose own page is open; the list otherwise. */
  readonly deviceId?: string | undefined;
  /** A module's name, from the navigation, for "This screen is asking to show Signage". */
  readonly moduleName: (moduleId: string) => string | undefined;
  /** For tests: the clock "last seen" is measured against. */
  readonly now?: () => Date;
  /** For tests: how soon to check again for a device that was just approved. */
  readonly pollMs?: number;
  /** For tests: how often the list refreshes on its own (0 turns it off). */
  readonly refreshMs?: number;
}

/** What the administrator said of a screen that has just been approved. */
interface AddedDevice {
  readonly name: string;
  readonly roomId: string | undefined;
}

/**
 * A pairing approved a moment ago. The device itself comes into being only when the screen collects
 * its credential on its next poll (ADR 0036), a few seconds later, so the page checks again until a
 * device it did not have before appears — and shows a placeholder in its place meanwhile.
 */
interface Awaiting extends AddedDevice {
  readonly known: ReadonlySet<string>;
  readonly until: number;
}

/**
 * The whole of Settings → Devices: the list and each device's page over one reading of the devices, so
 * moving between them shows what is already known at once.
 */
export function DevicesSettingsPage(props: DevicesSettingsPageProps): ReactElement {
  const { config, deviceId, history } = props;
  const devices = useDevices(config, props.refreshMs ?? DEVICES_REFRESH_MS);
  const modules = useDisplayModules(config);
  const { refresh, state } = devices;
  const pollMs = props.pollMs ?? 1000;
  const [awaiting, setAwaiting] = useState<Awaiting | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  const list = state.kind === "ready" ? state.list : undefined;

  // The list as it was opened, with the place to come back to it was given, so that Back from a
  // device returns to exactly that.
  const listAddress = useRef(
    dashboardPath({ kind: "settings-section", section: "devices" } as const),
  );
  if (deviceId === undefined) {
    listAddress.current = `${history.pathname()}${history.search()}`;
  }

  // While a just-approved device has not appeared, check again shortly — each answer replaces the
  // list, so it can never appear twice — and stop once it is there, or after a while regardless.
  const arrived =
    awaiting !== undefined &&
    list?.devices.some((device) => !device.revoked && !awaiting.known.has(device.id)) === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new answer is what schedules the next check, so `state` is the trigger even though it is not read here.
  useEffect(() => {
    if (awaiting === undefined) {
      return;
    }
    if (arrived || Date.now() > awaiting.until) {
      if (arrived) {
        setAnnouncement(`${awaiting.name} was added.`);
      }
      setAwaiting(undefined);
      return;
    }
    const timer = setTimeout(() => void refresh(), pollMs);
    return () => clearTimeout(timer);
  }, [arrived, awaiting, pollMs, refresh, state]);

  const onAdded = (added: AddedDevice): void => {
    setAwaiting({
      ...added,
      known: new Set(list?.devices.map((device) => device.id)),
      until: Date.now() + AWAIT_PAIRED_MS,
    });
    // The new device appears without a page refresh (DESIGN.md §11.4).
    void refresh();
  };

  const now = props.now?.() ?? new Date();
  const back: PageHeaderBack =
    deviceId === undefined
      ? props.back
      : {
          href: listAddress.current,
          label: "Back to Devices",
          onBack: () => history.push(listAddress.current),
        };
  const title = deviceId === undefined ? "Devices" : "Device";
  return (
    <>
      <p
        className="ek-shell-visually-hidden"
        data-testid="devices-announcement"
        // The result of adding or removing is plain to see on the page; this says it aloud.
        role="status"
      >
        {announcement}
      </p>
      {list === undefined ? (
        <ShellPage testId="settings-section-devices" width="form">
          <PageHeader back={back} title={title} />
          {state.kind === "loading" ? (
            <LoadingState label="Loading devices…" />
          ) : state.kind === "denied" ? (
            <EmptyState
              description="Ask an administrator if you need access."
              title="Devices aren't available to you"
            />
          ) : (
            <ErrorState
              actions={<Button onClick={devices.retry}>Retry</Button>}
              description="Try again in a moment."
              title="The devices could not be loaded"
            />
          )}
        </ShellPage>
      ) : deviceId === undefined ? (
        <DeviceListPage
          adopt={devices.adopt}
          awaiting={arrived ? undefined : awaiting}
          back={back}
          config={config}
          history={history}
          list={list}
          moduleName={props.moduleName}
          modules={modules}
          now={now}
          onAdded={onAdded}
          onAnnounce={setAnnouncement}
          refresh={refresh}
        />
      ) : (
        <DevicePage
          adopt={devices.adopt}
          back={back}
          config={config}
          deviceId={deviceId}
          key={deviceId}
          list={list}
          modules={modules}
          now={now}
          onRemoved={(name) => {
            setAnnouncement(`${name} was removed.`);
            history.push(listAddress.current);
          }}
          refresh={refresh}
        />
      )}
    </>
  );
}

function DeviceListPage(props: {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  readonly back: PageHeaderBack;
  readonly list: HostDeviceList;
  readonly modules: DisplayModules;
  readonly moduleName: (moduleId: string) => string | undefined;
  readonly now: Date;
  readonly awaiting: AddedDevice | undefined;
  readonly adopt: (change: (list: HostDeviceList) => HostDeviceList) => void;
  readonly refresh: () => Promise<HostDeviceList | undefined>;
  readonly onAdded: (added: AddedDevice) => void;
  readonly onAnnounce: (words: string) => void;
}): ReactElement {
  const { awaiting, list } = props;
  const [adding, setAdding] = useState(false);
  const [arranging, setArranging] = useState(false);
  const dismissAdding = useCallback(() => setAdding(false), []);
  const dismissArranging = useCallback(() => setArranging(false), []);

  /** Removed devices are history, not something to manage: the list shows the others only. */
  const active = list.devices.filter((device) => !device.revoked);
  const places: readonly (HostRoom | undefined)[] = [...list.rooms, undefined];
  const awaitingRoom = list.rooms.find((room) => room.id === awaiting?.roomId);

  /** Focuses the control that opens a dialog before it opens, so the dialog returns focus there —
   * some browsers (Safari) do not focus a clicked button — without scrolling the page. */
  const opener =
    (open: (value: true) => void) =>
    (event: MouseEvent<HTMLButtonElement>): void => {
      event.currentTarget.focus({ preventScroll: true });
      open(true);
    };

  return (
    <ShellPage testId="settings-section-devices" width="form">
      <PageHeader
        actions={
          <>
            <Button data-testid="open-rooms" onClick={opener(setArranging)}>
              Rooms
            </Button>
            <Button data-testid="add-device" onClick={opener(setAdding)} variant="primary">
              <ShellIcon name="addDevice" size={18} />
              Add device
            </Button>
          </>
        }
        back={props.back}
        title="Devices"
      />
      {active.length === 0 && awaiting === undefined ? (
        <div data-testid="device-list-empty">
          <EmptyState description="Add a screen with the code it shows." title="No devices yet" />
        </div>
      ) : (
        <div className="ek-shell-device-rooms" data-testid="device-list">
          {places.map((room) => {
            const waiting =
              awaiting !== undefined && awaitingRoom?.id === room?.id ? awaiting : undefined;
            const here = devicesIn(active, room?.id);
            return here.length === 0 && waiting === undefined ? undefined : (
              <DeviceGroup
                devices={here}
                history={props.history}
                key={room?.id ?? NONE}
                modules={props.modules}
                now={props.now}
                room={room}
                // With no rooms there is one list, which the page's title already names.
                titled={list.rooms.length > 0}
                waiting={waiting}
              />
            );
          })}
        </div>
      )}
      <AddDeviceDialog
        config={props.config}
        list={list}
        moduleName={props.moduleName}
        modules={props.modules}
        onAdded={(added) => {
          setAdding(false);
          props.onAdded(added);
        }}
        onDismiss={dismissAdding}
        onRoomsChanged={props.refresh}
        open={adding}
      />
      <RoomsDialog
        adopt={props.adopt}
        config={props.config}
        list={list}
        onAnnounce={props.onAnnounce}
        onDismiss={dismissArranging}
        open={arranging}
        refresh={props.refresh}
      />
    </ShellPage>
  );
}

/** The devices in one room, or in none: one card, a row for each. */
function DeviceGroup(props: {
  readonly room: HostRoom | undefined;
  readonly titled: boolean;
  readonly devices: readonly HostDeviceSummary[];
  readonly waiting: AddedDevice | undefined;
  readonly modules: DisplayModules;
  readonly now: Date;
  readonly history: HostHistory;
}): ReactElement {
  const headingId = useId();
  const { room, waiting } = props;
  const name = room?.name ?? "No room";
  return (
    <section
      className="ek-shell-device-room"
      data-testid={room === undefined ? "devices-without-room" : `devices-in-${room.id}`}
      {...(props.titled ? { "aria-labelledby": headingId } : { "aria-label": "Devices" })}
    >
      {props.titled ? (
        <h2 className="ek-shell-device-room__name" id={headingId}>
          {name}
        </h2>
      ) : undefined}
      <ul className="ek-shell-rows">
        {props.devices.map((device) => (
          <DeviceRow
            device={device}
            history={props.history}
            key={device.id}
            modules={props.modules}
            now={props.now}
          />
        ))}
        {waiting === undefined ? undefined : (
          <li data-testid="device-awaiting">
            <div className="ek-shell-device-row">
              <span aria-hidden="true" className="ek-shell-device-row__icon">
                <ShellIcon name={DEVICE_ICON.screen} />
              </span>
              <span className="ek-shell-device-row__copy">
                <span className="ek-shell-device-row__name">{waiting.name}</span>
                <span className="ek-shell-device-row__details" role="status">
                  Waiting for the screen to connect…
                </span>
              </span>
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}

/** One device: what it is and shows, whether it is online, and the way to its own page. Its name is the
 * link, and the rest of the row opens it too. */
function DeviceRow(props: {
  readonly device: HostDeviceSummary;
  readonly modules: DisplayModules;
  readonly now: Date;
  readonly history: HostHistory;
}): ReactElement {
  const { device, modules } = props;
  const status = deviceStatus(device, props.now);
  const shows =
    modules === undefined || device.kind !== "screen"
      ? undefined
      : (currentTarget(device, modules)?.name ?? "Nothing to show yet");
  const details = [shows, status.lastSeen].filter((part) => part !== undefined);
  return (
    <li data-testid={`device-${device.id}`}>
      <div className="ek-shell-device-row">
        <span aria-hidden="true" className="ek-shell-device-row__icon">
          <ShellIcon name={DEVICE_ICON[device.kind]} />
        </span>
        <span className="ek-shell-device-row__copy">
          <DashboardLink
            className="ek-shell-device-row__name ek-shell-device-row__link"
            data-testid={`open-device-${device.id}`}
            history={props.history}
            to={{ deviceId: device.id, kind: "device" }}
            variant="text"
          >
            {device.name}
          </DashboardLink>
          {device.needsNewName ? (
            <span
              className="ek-shell-device-row__details ek-shell-device-row__details--attention"
              data-testid={`device-${device.id}-name-shared`}
            >
              Another device has this name
            </span>
          ) : undefined}
          {details.length === 0 ? undefined : (
            <span
              className="ek-shell-device-row__details"
              data-testid={`device-${device.id}-details`}
            >
              {details.join(" · ")}
            </span>
          )}
        </span>
        <Badge tone={status.tone}>{status.label}</Badge>
        <span aria-hidden="true" className="ek-shell-device-row__open">
          <ShellIcon name="openItem" />
        </span>
      </div>
    </li>
  );
}

/** The setup address to open on a screen, with a way to copy it there. */
function SetupLink(props: { readonly url: string }): ReactElement {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="ek-shell-setup-link">
      <span className="ek-shell-setup-link__row">
        <span className="ek-shell-setup-link__url" data-testid="display-setup-url">
          {props.url}
        </span>
        <Button
          data-testid="display-setup-copy"
          onClick={(event) => {
            // The clipboard of this page's own window: the shell reads no browser global here.
            const clipboard = event.currentTarget.ownerDocument.defaultView?.navigator.clipboard;
            if (clipboard === undefined) {
              setCopy("failed");
              return;
            }
            clipboard.writeText(props.url).then(
              () => setCopy("copied"),
              () => setCopy("failed"),
            );
          }}
          size="sm"
        >
          Copy link
        </Button>
      </span>
      <span aria-live="polite" className="ek-shell-setup-link__status">
        {copy === "copied"
          ? "Link copied."
          : copy === "failed"
            ? "This browser couldn't copy it. Select the address and copy it instead."
            : ""}
      </span>
    </div>
  );
}

/**
 * Where the Add device flow is. Once a screen is found, `asked` is the module display it asked
 * from, or `undefined` for a platform display from `/display/setup`, which the administrator may set
 * to show one of the installed display modules.
 */
type AddingStep =
  | { readonly step: "code"; readonly error?: string }
  | { readonly step: "finding" }
  | {
      readonly step: "found" | "adding";
      readonly asked: string | undefined;
      /** What is wrong with the name, beside it; or with the whole attempt, beneath everything. */
      readonly nameError?: string;
      readonly error?: string;
    };

/**
 * Adding a screen, start to finish, in one place (ADR 0065): the platform's own setup address to open
 * on it, the code it then shows, and its name, its room, and what it shows. The step-by-step version
 * is there for whoever wants it, folded away.
 *
 * It is the same whatever is installed. The address is `/display/setup` on the API origin, which pairs
 * a platform display with no module; which module it shows, if any, is a choice made here.
 *
 * What was typed survives a refusal: a name another device has, a room that is gone, and a code that
 * ran out each say so where they belong, and the rest stays as it was.
 */
function AddDeviceDialog(props: {
  readonly config: EkklesiaHostConfig;
  readonly open: boolean;
  readonly list: HostDeviceList;
  readonly modules: DisplayModules;
  readonly moduleName: (moduleId: string) => string | undefined;
  readonly onDismiss: () => void;
  readonly onAdded: (added: AddedDevice) => void;
  readonly onRoomsChanged: () => Promise<unknown>;
}): ReactElement {
  const { config, list, modules } = props;
  const formId = useId();
  const codeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [roomId, setRoomId] = useState(NONE);
  const [shows, setShows] = useState(NONE);
  const [progress, setProgress] = useState<AddingStep>({ step: "code" });

  // A fresh flow every time it opens.
  useEffect(() => {
    if (props.open) {
      setCode("");
      setName("");
      setRoomId(NONE);
      setShows(NONE);
      setProgress({ step: "code" });
    }
  }, [props.open]);

  // Once the screen is found, naming it is the next thing to do; back at the code, typing it is.
  const { step } = progress;
  const before = useRef(step);
  useEffect(() => {
    if (step === "found" && before.current !== "found") {
      nameRef.current?.focus();
    } else if (step === "code" && before.current !== "code") {
      codeRef.current?.focus();
    }
    before.current = step;
  }, [step]);

  const busy = step === "finding" || step === "adding";
  const naming = progress.step === "found" || progress.step === "adding";

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (progress.step === "code") {
      setProgress({ step: "finding" });
      try {
        const lookup = await lookupDevicePairing(config, code.trim());
        setProgress({ asked: lookup.moduleId, step: "found" });
      } catch {
        // One message for expired, consumed, mistyped, and never-existed alike.
        setProgress({
          error: "That code isn't waiting. Check the code on the screen.",
          step: "code",
        });
      }
      return;
    }
    if (progress.step !== "found") {
      return;
    }
    const { asked } = progress;
    const deviceName = tidyName(name);
    const room = roomId === NONE ? undefined : roomId;
    setProgress({ asked, step: "adding" });
    try {
      await approveDevicePairing(config, {
        code: code.trim(),
        deviceName,
        // A screen that asked from a module's own display already shows that module; a platform
        // display shows what the administrator chose, if anything.
        moduleId: asked === undefined && shows !== NONE ? shows : undefined,
        roomId: room,
      });
      props.onAdded({ name: deviceName, roomId: room });
    } catch (error) {
      const refusal = error instanceof HostProtocolError ? error.code : undefined;
      if (refusal === "DEVICE_NAME_TAKEN") {
        setProgress({
          asked,
          nameError: deviceNameTaken(deviceName, list.devices),
          step: "found",
        });
      } else if (refusal === "ROOMS_CHANGED") {
        setRoomId(NONE);
        await props.onRoomsChanged();
        setProgress({ asked, error: "That room was removed. Choose another.", step: "found" });
      } else if (refusal === "DEVICE_NOT_FOUND") {
        setCode("");
        setProgress({
          error: "That code ran out. Enter the one the screen shows now.",
          step: "code",
        });
      } else {
        setProgress({ asked, error: "The device couldn't be added. Try again.", step: "found" });
      }
    }
  };

  const error = "error" in progress ? progress.error : undefined;
  const asked = naming ? progress.asked : undefined;
  return (
    <Dialog
      actions={
        <>
          <Button data-testid="add-device-cancel" disabled={busy} onClick={props.onDismiss}>
            Cancel
          </Button>
          {naming ? (
            <Button
              data-testid="device-pairing-approve"
              disabled={busy || tidyName(name).length === 0}
              form={formId}
              type="submit"
              variant="primary"
            >
              Add device
            </Button>
          ) : (
            <Button
              data-testid="device-pairing-lookup"
              disabled={busy || code.trim().length === 0}
              form={formId}
              type="submit"
              variant="primary"
            >
              Find device
            </Button>
          )}
        </>
      }
      className="ek-shell-devices-dialog"
      data-testid="add-device-dialog"
      dismissible={!busy}
      initialFocusRef={codeRef}
      onDismiss={props.onDismiss}
      open={props.open}
      title="Add device"
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => void submit(event)}
        style={{ display: "grid", gap: designToken("spacing.lg") }}
      >
        {naming ? (
          <>
            <p data-testid="device-pairing-found" style={{ margin: 0 }}>
              {asked === undefined ? (
                "The screen is ready to add."
              ) : (
                <>
                  This screen is asking to show{" "}
                  <strong>
                    {modules?.find((module) => module.moduleId === asked)?.name ??
                      props.moduleName(asked) ??
                      asked}
                  </strong>
                  .
                </>
              )}
            </p>
            <Field error={"nameError" in progress ? progress.nameError : undefined} label="Name">
              {(control) => (
                <TextInput
                  {...control}
                  autoComplete="off"
                  data-testid="device-pairing-name"
                  disabled={busy}
                  maxLength={DEVICE_NAME_MAX}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (progress.step === "found" && progress.nameError !== undefined) {
                      setProgress({ asked, step: "found" });
                    }
                  }}
                  placeholder="Foyer TV"
                  ref={nameRef}
                  value={name}
                />
              )}
            </Field>
            {list.rooms.length === 0 ? undefined : (
              <Field label="Room">
                {(control) => (
                  <SelectMenu
                    {...control}
                    data-testid="device-pairing-room"
                    disabled={busy}
                    onChange={setRoomId}
                    options={roomOptions(list.rooms)}
                    value={roomId}
                  />
                )}
              </Field>
            )}
            {asked !== undefined || modules === undefined ? undefined : modules.length > 0 ? (
              <Field label="Shows">
                {(control) => (
                  <SelectMenu
                    {...control}
                    data-testid="device-pairing-shows"
                    disabled={busy}
                    onChange={setShows}
                    options={targetOptions(modules)}
                    value={shows}
                  />
                )}
              </Field>
            ) : (
              <p className="ek-shell-device-note" data-testid="device-pairing-no-modules">
                Nothing can show on screens yet. It shows its name until something can.
              </p>
            )}
          </>
        ) : (
          <>
            <div style={{ display: "grid", gap: designToken("spacing.sm") }}>
              <p style={{ margin: 0 }}>Open this address on the screen.</p>
              <SetupLink url={displaySetupUrl(config)} />
              <details className="ek-shell-setup__more" data-testid="display-setup-steps">
                <summary className="ek-focusable">Step-by-step instructions</summary>
                <ol className="ek-shell-setup-steps">
                  <li>
                    On the screen, open the address above in its web browser. Opening it on this
                    device only previews it.
                  </li>
                  <li>The screen shows a six-digit code.</li>
                  <li>
                    Enter the code here and choose <strong>Find device</strong>. Then give the
                    screen the name everyone will know it by. You can also choose its room and what
                    it shows.
                  </li>
                  <li>It appears under Devices a few seconds after you add it.</li>
                </ol>
              </details>
            </div>
            <Field label="The code it shows">
              {(control) => (
                <TextInput
                  {...control}
                  autoComplete="off"
                  data-testid="device-pairing-code-input"
                  disabled={busy}
                  inputMode="numeric"
                  maxLength={6}
                  onChange={(event) => setCode(event.target.value)}
                  ref={codeRef}
                  value={code}
                />
              )}
            </Field>
          </>
        )}
        {error === undefined ? undefined : (
          <InlineNotice tone="danger">
            <span data-testid="device-pairing-error">{error}</span>
          </InlineNotice>
        )}
      </form>
    </Dialog>
  );
}
