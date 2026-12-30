// Types for cloudflare-key.mjs, which runs in a container as plain JavaScript.

import type { Client, Zone } from "./cloudflare-api.mjs";

export type KeyProblem = "key" | "permission" | "zones" | "cloudflare";

export declare function usableZones(
  client: Pick<Client, "listTunnels" | "listZones">,
): Promise<{ zones: Pick<Zone, "account" | "id" | "name">[] } | { problem: KeyProblem }>;

export declare function takenNames(
  client: Pick<Client, "listRecords">,
  zone: string,
  names: readonly string[],
): Promise<{ taken: string[] } | { problem: KeyProblem }>;
