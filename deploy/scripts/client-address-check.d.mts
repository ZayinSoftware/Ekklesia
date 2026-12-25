// Types for client-address-check.mjs, which runs in the installation's image as plain JavaScript.

export declare const CHECK_LOGGER: string;
export declare const CHECK_PATH: RegExp;
export declare function peerFrom(body: unknown): string | undefined;
export declare function seenAddresses(lines: readonly string[], path: string): string[];
export declare function probe(options: {
  host: string;
  address: string;
  path: string;
  ca?: string | undefined;
  port?: number;
  timeoutMs?: number;
}): Promise<{ peer: string; failed?: undefined } | { peer?: undefined; failed: string }>;
