import {
  Badge,
  Button,
  ConfirmationDialog,
  Field,
  InlineNotice,
  PageHeader,
  type PageHeaderBack,
  Panel,
  SelectMenu,
  TextInput,
} from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useRef, useState } from "react";
import {
  type EkklesiaHostConfig,
  type HostDeviceList,
  type HostDeviceSummary,
  HostProtocolError,
  moveHostDevice,
  renameHostDevice,
  revokeHostDevice,
  setHostDisplayTarget,
} from "../host-protocol.js";
import {
  currentTarget,
  DEVICE_NAME_MAX,
  deviceNameTaken,
  deviceStatus,
  NONE,
  roomOptions,
  targetOptions,
  tidyName,
} from "./devices.js";
import { calendarDate, lastSeenPhrase } from "./display-time.js";
import { SaveStatus, ShellPage } from "./settings-layout.js";
import type { DisplayModules } from "./use-devices.js";
import { type ChoiceRefusal, useSavedChoice } from "./use-saved-choice.js";

/**
 * `/settings/devices/<id>` (ADR 0138 §1): one device. Its name, its room, and what it shows each save
 * as they are chosen, and say so beside them (DESIGN.md §7.6); then what is known about it, and
 * removing it.
 *
 * Removing revokes its credential. The interface says "remove", the platform's domain "revoke"; a
 * removed device's page says it isn't there, as a device that never existed does.
 */
export interface DevicePageProps {
  readonly config: EkklesiaHostConfig;
  readonly back: PageHeaderBack;
  readonly deviceId: string;
  readonly list: HostDeviceList;
  readonly modules: DisplayModules;
  readonly now: Date;
  readonly adopt: (change: (list: HostDeviceList) => HostDeviceList) => void;
  readonly refresh: () => Promise<HostDeviceList | undefined>;
  readonly onRemoved: (name: string) => void;
}

export function DevicePage(props: DevicePageProps): ReactElement {
  const device = props.list.devices.find(
    (candidate) => candidate.id === props.deviceId && !candidate.revoked,
  );
  return device === undefined ? (
    <ShellPage testId="settings-device-missing" width="form">
      <PageHeader
        back={props.back}
        description="It may have been removed."
        title="Device not found"
      />
    </ShellPage>
  ) : (
    <DeviceDetails {...props} device={device} />
  );
}

/** A phrase standing on its own: "Within the last hour", "Yesterday". */
function sentenceCase(phrase: string): string {
  return `${phrase.charAt(0).toLocaleUpperCase()}${phrase.slice(1)}`;
}

/** The page's list with one device changed. */
function withDevice(
  list: HostDeviceList,
  deviceId: string,
  change: Partial<HostDeviceSummary>,
): HostDeviceList {
  return {
    ...list,
    devices: list.devices.map((device) =>
      device.id === deviceId ? { ...device, ...change } : device,
    ),
  };
}

function DeviceDetails(
  props: DevicePageProps & { readonly device: HostDeviceSummary },
): ReactElement {
  const { config, device, list, modules, now } = props;
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  const status = deviceStatus(device, now);

  /** Words for a change that didn't happen. A device removed elsewhere is read again, and the page
   * then says so itself. */
  const refusal = (error: unknown): ChoiceRefusal => {
    const code = error instanceof HostProtocolError ? error.code : undefined;
    if (code === "ROOMS_CHANGED") {
      void props.refresh();
      return { kind: "gone", reason: "That room was removed." };
    }
    if (code === "DEVICE_NOT_FOUND") {
      void props.refresh();
    }
    return { kind: "failed", text: "Try again in a moment." };
  };

  /** This device as the server has it now, or nothing when it can't be read. */
  const readAgain = async (): Promise<HostDeviceSummary | undefined> =>
    (await props.refresh())?.devices.find(
      (candidate) => candidate.id === device.id && !candidate.revoked,
    );
  const show = (change: Partial<HostDeviceSummary>): void =>
    props.adopt((current) => withDevice(current, device.id, change));

  const name = useSavedChoice<string>({
    refusal: (error, value) =>
      error instanceof HostProtocolError && error.code === "DEVICE_NAME_TAKEN"
        ? { kind: "refused", reason: deviceNameTaken(value, list.devices) }
        : refusal(error),
    reread: async () => {
      const found = await readAgain();
      if (found !== undefined) {
        show({ name: found.name, needsNewName: found.needsNewName });
      }
      return found?.name;
    },
    save: async (value) => {
      const kept = await renameHostDevice(config, device.id, value);
      show({ name: kept, needsNewName: false });
      return kept;
    },
    stored: device.name,
    // A name another device has can't be put back.
    undoable: !device.needsNewName,
  });
  const room = useSavedChoice<string>({
    refusal,
    reread: async () => {
      const found = await readAgain();
      if (found !== undefined) {
        show({ roomId: found.roomId });
      }
      return found && (found.roomId ?? NONE);
    },
    save: async (value) => {
      const roomId = value === NONE ? undefined : value;
      await moveHostDevice(config, device.id, roomId);
      show({ roomId });
      return value;
    },
    stored: device.roomId ?? NONE,
    undoable: true,
  });
  const shows = useSavedChoice<string>({
    refusal,
    reread: async () => {
      const found = await readAgain();
      if (found !== undefined) {
        show({ permissions: found.permissions });
      }
      return found && ((modules && currentTarget(found, modules)?.moduleId) ?? NONE);
    },
    save: async (value) => {
      const module = modules?.find((candidate) => candidate.moduleId === value);
      await setHostDisplayTarget(config, device.id, module?.moduleId);
      show({ permissions: module === undefined ? [] : [module.permissionId] });
      return value;
    },
    stored: (modules && currentTarget(device, modules)?.moduleId) ?? NONE,
    undoable: true,
  });

  const remove = async (): Promise<void> => {
    setRemoving(true);
    setRemoveFailed(false);
    try {
      await revokeHostDevice(config, device.id);
    } catch {
      // It may have been removed all the same, here or elsewhere: the list says.
    }
    const after = await props.refresh();
    setRemoving(false);
    setConfirming(false);
    const gone =
      after?.devices.some((candidate) => candidate.id === device.id && !candidate.revoked) ===
      false;
    if (gone) {
      props.onRemoved(device.name);
    } else {
      setRemoveFailed(true);
    }
  };

  return (
    <ShellPage testId="settings-device" width="form">
      <PageHeader
        actions={<Badge tone={status.tone}>{status.label}</Badge>}
        back={props.back}
        title={device.name}
      />
      <Panel>
        <div className="ek-shell-access-form ek-shell-access-form--page">
          <NameField
            // Said until it has a name of its own, and again for each one that is taken.
            shared={device.needsNewName ? deviceNameTaken(device.name, list.devices) : undefined}
            choice={name}
            stored={device.name}
          />
          <div className="ek-shell-access-stack">
            <Field
              error={room.status.kind === "refused" ? room.status.reason : undefined}
              label="Room"
            >
              {(control) => (
                <SelectMenu
                  {...control}
                  data-testid="device-room"
                  onChange={room.choose}
                  options={roomOptions(list.rooms)}
                  value={room.value}
                />
              )}
            </Field>
            <SaveStatus
              onRetry={room.retry}
              onUndo={room.choose}
              status={room.status}
              testId="device-room"
            />
          </div>
          {device.kind !== "screen" || modules === undefined || modules.length === 0 ? undefined : (
            <div className="ek-shell-access-stack">
              <Field hint="The screen switches within a minute." label="Shows">
                {(control) => (
                  <SelectMenu
                    {...control}
                    data-testid="device-shows"
                    onChange={shows.choose}
                    options={targetOptions(modules)}
                    value={shows.value}
                  />
                )}
              </Field>
              <SaveStatus
                onRetry={shows.retry}
                onUndo={shows.choose}
                status={shows.status}
                testId="device-shows"
              />
            </div>
          )}
        </div>
      </Panel>
      <dl className="ek-shell-account-facts" data-testid="device-facts">
        {device.lastSeenAt === undefined ? undefined : (
          <div>
            <dt>Last seen</dt>
            <dd>{sentenceCase(lastSeenPhrase(device.lastSeenAt, now))}</dd>
          </div>
        )}
        {device.pairedAt === undefined ? undefined : (
          <div>
            <dt>Added</dt>
            <dd>{calendarDate(device.pairedAt)}</dd>
          </div>
        )}
      </dl>
      <div className="ek-shell-mail-actions">
        <Button
          data-testid="device-remove"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            setRemoveFailed(false);
            setConfirming(true);
          }}
          variant="danger"
        >
          Remove
        </Button>
        {removeFailed ? (
          <InlineNotice tone="danger">
            <span data-testid="device-remove-error">It couldn't be removed. Try again.</span>
          </InlineNotice>
        ) : undefined}
      </div>
      {/* Removing strands the screen until someone pairs it again in person, so what follows is said
          before it happens. */}
      <ConfirmationDialog
        busy={removing}
        confirmLabel="Remove device"
        data-testid="device-remove-dialog"
        description="It stops showing content within a few seconds, and its screen goes back to a pairing code. This can't be undone. To use it again, add it with a new code."
        onCancel={() => setConfirming(false)}
        onConfirm={() => void remove()}
        open={confirming}
        title={`Remove ${device.name}?`}
        tone="destructive"
      />
    </ShellPage>
  );
}

/** The name, kept once it is complete: on leaving the field, or Enter. Escape puts back what is
 * stored. */
function NameField(props: {
  readonly choice: ReturnType<typeof useSavedChoice<string>>;
  readonly stored: string;
  readonly shared: string | undefined;
}): ReactElement {
  const { choice, stored } = props;
  const { status } = choice;
  const field = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const empty = draft !== undefined && tidyName(draft).length === 0;
  const error = empty
    ? "Give it a name."
    : draft !== undefined
      ? undefined
      : status.kind === "refused"
        ? status.reason
        : status.kind === "idle"
          ? props.shared
          : undefined;

  const commit = (): void => {
    if (draft === undefined || empty) {
      return;
    }
    setDraft(undefined);
    const next = tidyName(draft);
    // The same name again is still a change for a device that shares it, and the server's to refuse.
    if (next !== choice.value) {
      choice.choose(next);
    }
  };
  return (
    <form
      className="ek-shell-access-stack"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        commit();
      }}
    >
      <Field error={error} label="Name">
        {(control) => (
          <TextInput
            {...control}
            autoComplete="off"
            data-testid="device-name"
            maxLength={DEVICE_NAME_MAX}
            onBlur={() => {
              // Left empty, it keeps the name it has.
              if (empty) {
                setDraft(undefined);
              } else {
                commit();
              }
            }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && (draft !== undefined || status.kind === "refused")) {
                event.preventDefault();
                setDraft(undefined);
                choice.choose(stored);
              }
            }}
            ref={field}
            value={draft ?? choice.value}
          />
        )}
      </Field>
      <SaveStatus
        onRetry={() => {
          choice.retry();
          field.current?.focus();
        }}
        onUndo={(previous) => {
          setDraft(undefined);
          choice.choose(previous);
          field.current?.focus();
        }}
        status={status}
        testId="device-name"
      />
    </form>
  );
}
