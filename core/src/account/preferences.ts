/**
 * A person's own preferences (DESIGN.md §9.2, ADR 0062): how the Dashboard looks and behaves *for
 * them*, on every device they sign in on.
 *
 * The model is deliberately a closed, typed record rather than a key/value bag or a JSON document.
 * Every preference has a fixed name, a closed set of values, and a default; a value outside the set
 * is refused at this boundary and again by the database's `CHECK` constraint. A new preference is a
 * new field here and a new nullable column in a migration — never a second table, and never a
 * free-form value a client could fill with anything.
 *
 * Core cannot import the design-token package that renders these, so the value sets are declared
 * here and an `apps/api` test holds them equal to `@ekklesia/design-tokens`' own
 * (`EKKLESIA_APPEARANCES`, `EKKLESIA_MOTION_PREFERENCES`): one list cannot change without the other.
 */

/** Light, dark, or following the operating system. `system` is the default. */
export const ACCOUNT_APPEARANCES = Object.freeze(["system", "light", "dark"] as const);
export type AccountAppearance = (typeof ACCOUNT_APPEARANCES)[number];

/** Following `prefers-reduced-motion`, always reducing, or always allowing the platform's subtle
 * motion. `system` is the default. */
export const ACCOUNT_MOTION_PREFERENCES = Object.freeze(["system", "reduce", "allow"] as const);
export type AccountMotionPreference = (typeof ACCOUNT_MOTION_PREFERENCES)[number];

export interface AccountPreferences {
  readonly appearance: AccountAppearance;
  readonly motion: AccountMotionPreference;
}

/** What a person who has never chosen anything gets: follow the system for both. */
export const DEFAULT_ACCOUNT_PREFERENCES: AccountPreferences = Object.freeze({
  appearance: "system",
  motion: "system",
});

/** A change to some of a person's preferences. Fields left out keep their stored value, so
 * changing motion on a phone never overwrites an appearance chosen a moment earlier on a laptop. */
export type AccountPreferencesUpdate = Partial<AccountPreferences>;

const PREFERENCE_VALUES: Readonly<Record<keyof AccountPreferences, readonly string[]>> =
  Object.freeze({
    appearance: ACCOUNT_APPEARANCES,
    motion: ACCOUNT_MOTION_PREFERENCES,
  });

/** The preference names, in a stable order. */
export const ACCOUNT_PREFERENCE_NAMES = Object.freeze(
  Object.keys(PREFERENCE_VALUES).sort() as (keyof AccountPreferences)[],
);

export function isAccountAppearance(value: unknown): value is AccountAppearance {
  return typeof value === "string" && ACCOUNT_APPEARANCES.includes(value as AccountAppearance);
}

export function isAccountMotionPreference(value: unknown): value is AccountMotionPreference {
  return (
    typeof value === "string" &&
    ACCOUNT_MOTION_PREFERENCES.includes(value as AccountMotionPreference)
  );
}

/**
 * Reads an untrusted update strictly: a plain object naming at least one known preference, each
 * with one of its allowed values, and nothing else. Returns `undefined` for anything else — an
 * unknown key, a wrong value, an empty object, an array, `null` — so a malformed request is refused
 * whole rather than partly applied, and no unexpected key can ever reach storage.
 */
export function parseAccountPreferencesUpdate(
  value: unknown,
): AccountPreferencesUpdate | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return undefined;
  }
  const update: { appearance?: AccountAppearance; motion?: AccountMotionPreference } = {};
  for (const [key, entry] of entries) {
    if (key === "appearance" && isAccountAppearance(entry)) {
      update.appearance = entry;
    } else if (key === "motion" && isAccountMotionPreference(entry)) {
      update.motion = entry;
    } else {
      return undefined;
    }
  }
  return Object.freeze(update);
}

/** Resolves stored columns, where `null` means "never chosen", to the preferences in effect. A
 * stored value the database constraint should have made impossible is treated as never chosen. */
export function resolveAccountPreferences(stored: {
  readonly appearance: string | null;
  readonly motion: string | null;
}): AccountPreferences {
  return Object.freeze({
    appearance: isAccountAppearance(stored.appearance)
      ? stored.appearance
      : DEFAULT_ACCOUNT_PREFERENCES.appearance,
    motion: isAccountMotionPreference(stored.motion)
      ? stored.motion
      : DEFAULT_ACCOUNT_PREFERENCES.motion,
  });
}
