// Types for remote-config.mjs, which runs in the installation's image as plain JavaScript.

export declare const ACTIVE_DIRECTORY: string;
export declare const CLIENT_CA_FILE: string;
export declare const PINS_FOLDER: string;
export declare const CERTIFICATE_TAG: string;
export declare const MODES: readonly ("open" | "verify" | "check")[];
export declare const VERIFY_LOGGER: string;
export declare class RemoteConfigError extends Error {}
export declare function remoteConfig(
  adapted: unknown,
  options: { mode: string; port: number; clients: readonly string[] },
): Record<string, unknown>;
export declare function assertRemoteConfig(config: unknown, clients: readonly string[]): void;
