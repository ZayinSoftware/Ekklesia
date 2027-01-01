export type DeviceStoreErrorCode =
  | "DEVICE_NAME_TAKEN"
  | "DEVICE_NOT_FOUND"
  | "DEVICE_PAIRING_CODE_UNAVAILABLE"
  | "DEVICE_STORE_FAILED"
  | "ROOM_LIMIT_REACHED"
  | "ROOM_NAME_TAKEN"
  | "ROOM_NOT_FOUND"
  | "ROOM_ORDER_STALE";

const deviceStoreMessages: Readonly<Record<DeviceStoreErrorCode, string>> = Object.freeze({
  DEVICE_NAME_TAKEN: "Another device has this name.",
  DEVICE_NOT_FOUND: "The device does not exist.",
  DEVICE_PAIRING_CODE_UNAVAILABLE: "A pairing code could not be allocated. Try again.",
  DEVICE_STORE_FAILED: "The device operation could not be completed.",
  ROOM_LIMIT_REACHED: "There are already as many rooms as there may be.",
  ROOM_NAME_TAKEN: "Another room has this name.",
  ROOM_NOT_FOUND: "The room does not exist.",
  ROOM_ORDER_STALE: "The rooms changed since they were read.",
});

/** The device and room stores' failure. Never carries a credential, a claim secret, a name, SQL, a
 * driver error, or a cause. */
export class DeviceStoreError extends Error {
  readonly code: DeviceStoreErrorCode;

  constructor(code: DeviceStoreErrorCode) {
    super(deviceStoreMessages[code]);
    this.name = "DeviceStoreError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function rethrowAsStoreError(error: unknown): never {
  if (error instanceof DeviceStoreError) {
    throw error;
  }
  throw new DeviceStoreError("DEVICE_STORE_FAILED");
}
