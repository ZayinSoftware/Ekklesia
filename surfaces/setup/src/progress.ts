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
  ["backup-destination", "backups", 3],
  ["backup-service", "backups", 3],
  ["backup-repositories", "backups", 5],
  ["backup-job", "backups", 4],
  ["backup-schedule", "backups", 4],
  ["module-requests", "backups", 1],
  ["doctor", "backups", 8],
  ["owner", "backups", 1],
  ["backup-recovery", "backups", 6],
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
  ["doctor", "files", 8],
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
  /** How long all of it takes. */
  minutes?: number,
): Progress {
  const index = Math.max(
    0,
    steps.findIndex(([name]) => name === step),
  );
  const sum = (some: typeof steps): number => some.reduce((all, [, , share]) => all + share, 0);
  const before = sum(steps.slice(0, index));
  const all = minutes ?? (sum(steps) / sum(STEPS)) * MINUTES;
  const left = Math.ceil((1 - before / sum(steps)) * all);
  const names = Object.keys(parts);
  const part = names.indexOf(steps[index]?.[1] ?? "");
  return {
    // Backups are no part of an installation without them, and what they do is its last one's.
    at: part < 0 ? names.length - 1 : part,
    left: left > 1 ? `About ${left} minutes.` : "About a minute.",
    parts: Object.values(parts),
    percent: Math.round((before / sum(steps)) * 100),
  };
}

export function progressAt(step: string | undefined, backups = false): Progress {
  const { backups: last, ...parts } = PARTS;
  return progress(STEPS, backups ? { ...parts, backups: last } : parts, step);
}

/** How far this server is on its way back after a move that was cancelled: all of it is here already. */
export function cancelProgressAt(step: string | undefined): Progress {
  const { download: _, ...parts } = PARTS;
  const steps = STEPS.map(
    ([name, part, share]) =>
      [name, part === "download" ? "data" : part, name === "image" ? 1 : share] as const,
  );
  return progress(steps, parts, step);
}

/** How far an installation is that gets its backups later: all it has is looked at once more, then left. */
export function backupsProgressAt(step: string | undefined): Progress {
  const steps = STEPS.map(
    ([name, part, share]) =>
      [
        name,
        part === "backups" ? part : "check",
        part === "backups" ? share : Math.min(share, 2),
      ] as const,
  );
  return progress(steps, { check: "This server checked", backups: PARTS.backups }, step);
}

/** How far a restore is, and the install run after it. */
export const restoreProgressAt = (step: string | undefined, takeover = false): Progress =>
  progress(
    [...RESTORE_STEPS, ...TAKEOVER_STEPS],
    RESTORE_PARTS,
    takeover ? `${TAKEOVER}${step ?? "directories"}` : step,
  );

/** Taking the installation off this server (ADR 0136 §3). */
const MOVE_PARTS = {
  backup: "One last backup",
  check: "Backup checked",
  offline: "This server goes offline",
} as const;
const MOVE_STEPS = [
  ["move-backup", "backup", 40],
  ["move-check", "check", 50],
  ["move-offline", "offline", 10],
] as const;

/** How far that is. The rest of the minutes it was said to take are the new server's. */
export const moveProgressAt = (step: string | undefined, minutes = 20): Progress =>
  progress(MOVE_STEPS, MOVE_PARTS, step, Math.max(2, (minutes - 10) * 0.7));
