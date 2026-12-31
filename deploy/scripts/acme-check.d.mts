// Types for acme-check.mjs, which runs in the installation's image as plain JavaScript.

import type { X509Certificate } from "node:crypto";

export declare const ERROR_WITHIN_MS: number;
export declare function errorWithin(lifetime: number): number;
export declare function parseEndpoint(text: string): Record<string, string> | null;
export declare function issuerMatches(issuer: string, wanted: string): boolean;
export declare function certificates(pem: string): X509Certificate[] | null;
export declare function chainsTo(
  leaf: X509Certificate,
  intermediates: X509Certificate[],
  roots: X509Certificate[],
  now: number,
): boolean;
export declare function datesState(
  notBefore: number,
  notAfter: number,
  now: number,
): "not-yet-valid" | "expired" | "error" | "warning" | "valid";
export declare function namesAre(leaf: X509Certificate, hosts: string[]): boolean;
export declare function judge(
  host: string,
  leaf: X509Certificate,
  chained: boolean,
  issuer: string,
  now: number,
  site?: { authorities: X509Certificate[]; hosts: string[] },
): string;
export declare function addressHost(
  name: string,
): { address: string; port: number | undefined } | null;
export declare function hostValid(name: string): boolean;
