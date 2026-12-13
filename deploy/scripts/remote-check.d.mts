// Types for remote-check.mjs, which runs in the installation's image as plain JavaScript.

export declare class RemoteCheckError extends Error {}
export declare function clientList(text: string): string[];
export declare function hexSerial(decimal: unknown): string;
export declare function seenConnections(
  lines: readonly string[],
  clients: readonly string[],
): {
  seen: { address: string; serial: string; name: string }[];
  unlisted: string[];
};
export declare function handshake(options: {
  address: string;
  port: number;
  servername: string;
  ca?: string | Buffer | undefined;
  cert?: string | Buffer | undefined;
  key?: string | Buffer | undefined;
  timeoutMs?: number;
}): Promise<"accepted" | "refused" | "nothing">;
