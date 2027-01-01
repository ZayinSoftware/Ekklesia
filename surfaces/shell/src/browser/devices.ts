import type { EkklesiaStatusTone } from "@ekklesia/ui";
import type {
  HostDeviceKind,
  HostDeviceSummary,
  HostDisplayModule,
  HostRoom,
} from "../host-protocol.js";
import { lastSeenPhrase } from "./display-time.js";
import type { ShellIconName } from "./shell-icons.js";

/** How Settings → Devices words a device, on its row, on its own page, and while it is added. */

/** The longest names the server keeps, in characters (`DEVICE_NAME_MAX_LENGTH`,
 * `ROOM_NAME_MAX_LENGTH`). */
export const DEVICE_NAME_MAX = 128;
export const ROOM_NAME_MAX = 80;

/** The "No room" and "Nothing yet" choices: what a menu holds for none. */
export const NONE = "";

export const DEVICE_ICON: Readonly<Record<HostDeviceKind, ShellIconName>> = Object.freeze({
  computer: "deviceComputer",
  screen: "deviceScreen",
});

/** How long after it was last in touch a device still counts as online. The server records
 * last-seen at most every 15 minutes (`DEVICE_LAST_SEEN_THROTTLE_MS`), so anything finer would
 * claim more than is known. */
const ONLINE_WITHIN_MS = 30 * 60_000;

export interface DeviceStatus {
  readonly label: string;
  readonly tone: EkklesiaStatusTone;
  /** When it was last in touch, for a device that isn't now. */
  readonly lastSeen?: string;
}

/** Whether a device is online, coarsely (see {@link ONLINE_WITHIN_MS}). */
export function deviceStatus(device: HostDeviceSummary, now: Date): DeviceStatus {
  const seen = device.lastSeenAt;
  if (seen === undefined) {
    return { label: "Not connected yet", tone: "neutral" };
  }
  return now.getTime() - seen.getTime() <= ONLINE_WITHIN_MS
    ? { label: "Online", tone: "success" }
    : { label: "Offline", lastSeen: `Last seen ${lastSeenPhrase(seen, now)}`, tone: "warning" };
}

/** The module a screen shows now: the one installed display module whose permission it holds. In
 * this single-target model a display's active display permission is its current target (ADR 0065). */
export function currentTarget(
  device: HostDeviceSummary,
  modules: readonly HostDisplayModule[],
): HostDisplayModule | undefined {
  return modules.find((module) => device.permissions.includes(module.permissionId));
}

/** "Shows": nothing yet, or one of the installed display modules. */
export function targetOptions(modules: readonly HostDisplayModule[]) {
  return [
    { label: "Nothing yet", value: NONE },
    ...modules.map((module) => ({ label: module.name, value: module.moduleId })),
  ];
}

/** "Room": the rooms in their order, and none. */
export function roomOptions(rooms: readonly HostRoom[]) {
  return [
    ...rooms.map((room) => ({ label: room.name, value: room.id })),
    { label: "No room", value: NONE },
  ];
}

/** The devices in one place, by name, as a person looks for them. */
export function devicesIn(
  devices: readonly HostDeviceSummary[],
  roomId: string | undefined,
): readonly HostDeviceSummary[] {
  return devices
    .filter((device) => device.roomId === roomId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** A name as it is kept: composed, with single spaces and none around it. */
export function tidyName(value: string): string {
  return value.normalize("NFC").replaceAll(/\s+/gu, " ").trim();
}

/** Close to how the server compares two names. It only picks a suggestion: whether a name is taken is
 * the server's to say. */
function comparable(name: string): string {
  return tidyName(name).toLowerCase();
}

/**
 * What to say when another device has the name (DESIGN.md §11.2), with one that is free: "Foyer TV 2"
 * after "Foyer TV", "Hall 4" after "Hall 3". None is offered when it would be too long to keep.
 */
export function deviceNameTaken(name: string, devices: readonly HostDeviceSummary[]): string {
  const taken = new Set(
    devices.filter((device) => !device.revoked).map((device) => comparable(device.name)),
  );
  const [, stem = tidyName(name), number] = /^(.*\S) (\d{1,3})$/u.exec(tidyName(name)) ?? [];
  let next = number === undefined ? 2 : Number(number) + 1;
  while (taken.has(comparable(`${stem} ${next}`))) {
    next += 1;
  }
  const free = `${stem} ${next}`;
  return [...free].length > DEVICE_NAME_MAX
    ? "Another device has this name."
    : `Another device has this name. Try “${free}”.`;
}
