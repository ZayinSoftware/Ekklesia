import type { RecoveryKit } from "@ekklesia/setup-link";

export interface Paper {
  readonly address: string;
  readonly computer: string;
  readonly folder: string;
  readonly groups: readonly string[];
  readonly login: string;
  readonly number: number;
  readonly password: string;
  readonly storage: string;
}
export function readPaper(text: string): Paper;
export function onPaper(kit: Omit<RecoveryKit, "made">): Paper;
