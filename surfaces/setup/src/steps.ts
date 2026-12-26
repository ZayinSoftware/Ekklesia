import type { SetupReach, SetupState } from "@ekklesia/setup-link";

export const STEPS = ["Address", "Backups", "Setting up", "Account", "Recovery kit"] as const;
export type SetupStep = (typeof STEPS)[number];

/** The steps this setup has: a trial keeps no backups, and without them there is no kit. */
export function stepsOf(state: Pick<SetupState, "place" | "reach" | "stage">): SetupStep[] {
  const backups = state.reach !== "trial";
  const kit = backups && (state.stage === "start" || state.stage === "backups" || state.place);
  return STEPS.filter((step) =>
    step === "Backups" ? backups : step === "Recovery kit" ? kit : true,
  );
}

export type RestoreStep = "Recovery kit" | "Backup" | "Web address" | "Restoring";

/** Bringing an installation back. One that opens only at church takes its name along by itself. */
export const restoreSteps = (reach?: SetupReach): RestoreStep[] => [
  "Recovery kit",
  "Backup",
  ...(reach === "church" ? [] : (["Web address"] as const)),
  "Restoring",
];
