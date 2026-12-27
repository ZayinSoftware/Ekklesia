/** The installer's steps, in the parts the page shows. */
export const PARTS = {
  download: "Download checked",
  data: "Database and files",
  address: "Web address",
  backups: "Backups",
} as const;
type Part = keyof typeof PARTS;

/**
 * What comes last belongs to backups, where there are any, and to the address where there are none.
 *
 * Each step of the installer in its own order, its part, and its share of the time an ordinary server
 * takes. Only the bar and the minutes come from the shares, so one that is off is a bar that is off.
 */
const STEPS: readonly (readonly [step: string, part: Part, share: number])[] = [
  ["directories", "download", 1],
  ["image", "download", 44],
  ["modules", "download", 2],
  ["tls", "data", 2],
  ["secrets", "data", 1],
  ["audit-key", "data", 1],
  ["compose", "data", 2],
  ["data-services", "data", 6],
  ["cluster-isolation", "data", 2],
  ["provision", "data", 4],
  ["migrations", "data", 7],
  ["superuser-password", "data", 3],
  ["services", "data", 9],
  ["ingress", "address", 4],
  ["tunnel", "address", 1],
  ["backup-destination", "backups", 1],
  ["backup-service", "backups", 1],
  ["backup-repositories", "backups", 1],
  ["backup-job", "backups", 1],
  ["backup-schedule", "backups", 1],
  ["module-requests", "backups", 1],
  ["doctor", "backups", 5],
  ["owner", "backups", 1],
  ["backup-recovery", "backups", 1],
  ["publish", "backups", 1],
];
const MINUTES = 6;

export interface Progress {
  /** The part under way, as an index. */
  readonly at: number;
  readonly parts: readonly string[];
  readonly percent: number;
  readonly left: string;
}

export function progressAt(step: string | undefined, backups = false): Progress {
  const parts = (Object.keys(PARTS) as Part[]).filter((part) => backups || part !== "backups");
  const index = Math.max(
    0,
    STEPS.findIndex(([name]) => name === step),
  );
  const before = STEPS.slice(0, index).reduce((sum, [, , share]) => sum + share, 0);
  const total = STEPS.reduce((sum, [, , share]) => sum + share, 0);
  const minutes = Math.ceil((1 - before / total) * MINUTES);
  return {
    at: Math.min(Object.keys(PARTS).indexOf(STEPS[index]?.[1] ?? "download"), parts.length - 1),
    left: minutes > 1 ? `About ${minutes} minutes.` : "About a minute.",
    parts: parts.map((part) => PARTS[part]),
    percent: Math.round((before / total) * 100),
  };
}
