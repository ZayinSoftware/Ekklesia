// Types for tunnel-check.mjs, which runs in the installation's image as plain JavaScript.

export declare const PUBLIC_RESOLVERS: readonly string[];
export declare const REFUSAL_WINDOW_MS: number;
export declare function classify(error: unknown): string;
export declare function readiness(
  body: string,
): { connections: number; connectorId: string | null } | null;
