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

/** The same for bringing an installation back, whose data comes from its backup. */
const RESTORE_PARTS = {
  open: "Backup opened and checked",
  accounts: "Accounts and settings",
  files: "Files",
  address: "Web address",
} as const;
type RestorePart = keyof typeof RESTORE_PARTS;

const RESTORE_STEPS: readonly (readonly [step: string, part: RestorePart, share: number])[] = [
  ["directories", "open", 1],
  ["restore-configuration", "open", 2],
  ["image", "open", 44],
  ["modules", "open", 2],
  ["tls", "open", 1],
  ["secrets", "open", 1],
  ["restore-audit-key", "open", 1],
  ["compose", "accounts", 2],
  ["data-services", "accounts", 6],
  ["cluster-isolation", "accounts", 2],
  ["provision", "accounts", 4],
  ["restore-database", "accounts", 4],
  ["restore-objects", "files", 6],
  ["migrations", "files", 3],
  ["superuser-password", "files", 3],
  ["restore-anchors", "files", 1],
  ["restore-check", "files", 4],
  ["services", "files", 9],
  ["doctor", "files", 5],
];
/** The installation that is there then takes its address over: an install run, with nothing to download. */
const TAKEOVER = "takeover ";
const TAKEOVER_STEPS = STEPS.map(
  ([step, , share]) =>
    [`${TAKEOVER}${step}`, "address", step === "image" ? 1 : share] as const satisfies readonly [
      string,
      RestorePart,
      number,
    ],
);

export interface Progress {
  /** The part under way, as an index. */
  readonly at: number;
  readonly parts: readonly string[];
  readonly percent: number;
  readonly left: string;
}

function progress(
  steps: readonly (readonly [step: string, part: string, share: number])[],
  parts: Readonly<Record<string, string>>,
  step: string | undefined,
): Progress {
  const index = Math.max(
    0,
    steps.findIndex(([name]) => name === step),
  );
  const sum = (some: typeof steps): number => some.reduce((all, [, , share]) => all + share, 0);
  const before = sum(steps.slice(0, index));
  const minutes = Math.ceil(((sum(steps) - before) / sum(STEPS)) * MINUTES);
  const names = Object.keys(parts);
  const part = names.indexOf(steps[index]?.[1] ?? "");
  return {
    // Backups are no part of an installation without them, and what they do is its last one's.
    at: part < 0 ? names.length - 1 : part,
    left: minutes > 1 ? `About ${minutes} minutes.` : "About a minute.",
    parts: Object.values(parts),
    percent: Math.round((before / sum(steps)) * 100),
  };
}

export function progressAt(step: string | undefined, backups = false): Progress {
  const { backups: last, ...parts } = PARTS;
  return progress(STEPS, backups ? { ...parts, backups: last } : parts, step);
}

/** How far a restore is, and the install run after it. */
export const restoreProgressAt = (step: string | undefined, takeover = false): Progress =>
  progress(
    [...RESTORE_STEPS, ...TAKEOVER_STEPS],
    RESTORE_PARTS,
    takeover ? `${TAKEOVER}${step ?? "directories"}` : step,
  );
