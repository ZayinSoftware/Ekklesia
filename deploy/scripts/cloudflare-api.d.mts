// Types for cloudflare-api.mjs, which runs in the installation's image as plain JavaScript.

export declare const FORBIDDEN_ENVIRONMENT: readonly string[];
export declare function forbiddenEnvironment(
  environment: Record<string, string | undefined>,
): string[];

export interface Limits {
  requestTimeoutMs: number;
  phaseMs: number;
  responseBytes: number;
  pages: number;
  perPage: number;
  retries: number;
  retryAfterMaxMs: number;
  backoffMs: number;
}
export declare const LIMITS: Readonly<Limits>;
export declare const TOKEN_MAX_BYTES: number;

export declare function isAccountId(value: unknown): value is string;
export declare function isZoneId(value: unknown): value is string;
export declare function isTunnelId(value: unknown): value is string;
export declare function isRecordId(value: unknown): value is string;
export declare function isHostName(value: unknown): value is string;
export declare function parseToken(bytes: Buffer | null): string | null;
export declare function retryAfterMs(
  header: string | string[] | undefined,
  wallNow?: number,
): number | null;

export type ErrorKind =
  | "refused"
  | "ambiguous"
  | "redirect"
  | "rate-limited"
  | "unavailable"
  | "trust"
  | "shape"
  | "paging"
  | "bounds";

export declare class CloudflareError extends Error {
  readonly operation: string;
  readonly kind: ErrorKind;
  readonly status: number | null;
  readonly codes: number[];
  readonly applied: "no" | "unknown";
  readonly notFound: boolean;
}

export interface TransportRequest {
  method: string;
  url: URL;
  headers: Record<string, string | number>;
  body: string | undefined;
  timeoutMs: number;
  maxBytes: number;
  ca: readonly string[];
}
export interface TransportResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}
export type Transport = (request: TransportRequest) => Promise<TransportResponse>;
export declare const httpsTransport: Transport;

export interface IngressRule {
  hostname?: string;
  path?: string;
  service: string;
  originRequest?: Record<string, unknown>;
}
export declare function canonicalRule(rule: IngressRule): Record<string, unknown>;
export declare function sameRules(
  a: readonly IngressRule[] | null,
  b: readonly IngressRule[] | null,
): boolean;

export interface Tunnel {
  id: string;
  name: string;
  createdAt: string;
  deletedAt: string | null;
  configSource: string | null;
}
export interface Zone {
  id: string;
  name: string;
  account: string;
}
export interface ListedZone extends Zone {
  status: string;
}
export interface DnsRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  comment: string | null;
}
export interface Connector {
  id: string;
  connections: { client: string | null; originIp: string | null }[];
}
export interface Configuration {
  rules: IngressRule[] | null;
  version: number | null;
  otherSettings: boolean;
}

export interface Client {
  listZones(): Promise<ListedZone[]>;
  getZone(zone: string): Promise<Zone>;
  listTunnels(account: string, name: string): Promise<Tunnel[]>;
  getTunnel(account: string, id: string): Promise<Tunnel>;
  createTunnel(account: string, name: string): Promise<Tunnel>;
  deleteTunnel(account: string, id: string): Promise<true>;
  getConfiguration(account: string, id: string): Promise<Configuration>;
  putConfiguration(account: string, id: string, rules: IngressRule[]): Promise<Configuration>;
  getConnectorToken(account: string, id: string): Promise<string>;
  listConnections(account: string, id: string): Promise<Connector[]>;
  listRecords(zone: string, name: string): Promise<DnsRecord[]>;
  getRecord(zone: string, id: string): Promise<DnsRecord>;
  createRecord(
    zone: string,
    record: { type: string; name: string; content: string; proxied: boolean; comment: string },
  ): Promise<DnsRecord>;
  deleteRecord(zone: string, id: string): Promise<true>;
}

export declare function createClient(options: {
  token: string;
  origin: string;
  apiPath: string;
  trust: readonly string[];
  transport?: Transport;
  limits?: Limits;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Client;
