// Types for cloudflare-fake.mjs, a TEST-ONLY fake of Cloudflare's API, plain JavaScript so that the
// installer suite can run it in a container too.

import type { Server } from "node:https";
import type { Transport } from "../../deploy/scripts/cloudflare-api.mjs";

export type FakeAction =
  | "lose-response"
  | "late"
  | "reset-before"
  | "duplicate"
  | { status: number; retryAfter?: number | string; codes?: number[]; apply?: boolean }
  | { redirect: string }
  | { delayMs: number; apply?: boolean }
  | { oversize: number }
  | {
      paging: {
        perPage?: number;
        info?: Record<string, unknown>;
        omit?: boolean;
        repeat?: boolean;
      };
    };

export interface FakeTunnelView {
  id: string;
  account_tag: string;
  name: string;
  created_at: string;
  deleted_at: string | null;
  config_src: string;
  status: string;
  config?: { ingress: Record<string, unknown>[] } | null;
  version?: number;
}
export interface FakeRecord {
  id: string;
  zone_id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  comment: string | null;
}
export interface FakeRequest {
  method: string;
  path: string;
  query: string;
  authorized: boolean;
}

export interface CloudflareFake {
  transport: Transport;
  serve(options: {
    key: string | Buffer;
    cert: string | Buffer;
    port?: number;
    host?: string;
  }): Promise<Server>;
  requests: FakeRequest[];
  inject(
    action: FakeAction,
    match?: { method?: string; path?: string | RegExp; times?: number },
  ): void;
  landLate(): (string | null)[];
  tunnels(): FakeTunnelView[];
  tunnel(id: string): {
    id: string;
    account: string;
    name: string;
    created_at: string;
    deleted_at: string | null;
    config_src: string;
    token: string;
    config: unknown;
    version: number;
    connectors: Map<string, unknown>;
  };
  records(zone: string): FakeRecord[];
  addTunnel(options: {
    account: string;
    name: string;
    configSource?: string;
    createdAt?: Date;
  }): FakeTunnelView;
  changeTunnel(id: string, changes: Record<string, unknown>): void;
  deleteTunnel(id: string): void;
  setConfiguration(id: string, config: unknown): void;
  addRecord(
    zone: string,
    record: {
      name: string;
      type: string;
      content: string;
      proxied?: boolean;
      comment?: string | null;
    },
  ): FakeRecord;
  changeRecord(zone: string, id: string, changes: Record<string, unknown>): void;
  deleteRecord(zone: string, id: string): void;
  connect(id: string, options?: { connector?: string; originIp?: string }): string;
  disconnect(id: string, connector?: string): void;
}

export declare function createCloudflareFake(options: {
  token: string;
  accounts: { id: string; zones: { id: string; name: string; status?: string }[] }[];
  clock?: () => Date;
  nameFilter?: "exact" | "prefix";
}): CloudflareFake;
