import {
  createEkklesiaThemeController,
  type EkklesiaThemeController,
  type EkklesiaThemeTarget,
} from "@ekklesia/design-tokens";
import type { AppearanceCache, AppearanceChoice } from "./appearance-cache.js";

/**
 * The signed-in person's appearance and motion, as this Dashboard applies them (ADR 0062).
 *
 * The **account** is the source of truth; this is the shell's one handle for putting a choice into
 * effect. It drives the ADR 0060 theme controller — never a second implementation of the theme —
 * and keeps this browser's pre-paint cache in step, so whatever is applied now is also what the next
 * page load paints first.
 */
export interface AppearancePreference {
  /** What is in effect now. */
  current(): AppearanceChoice;
  /** Puts a choice into effect at once, with no reload, and remembers it for the next first paint. */
  apply(choice: AppearanceChoice): void;
  /** Another tab of this Dashboard applied a choice: take it up, without writing it back. */
  syncFromCache(): void;
  /** Sign-out: follow the system again and forget the cached choice, so the next person to use this
   * browser does not inherit it. */
  forget(): void;
  /** Notifies after the choice in effect changes. */
  subscribe(listener: () => void): () => void;
}

export const SYSTEM_APPEARANCE: AppearanceChoice = Object.freeze({
  appearance: "system",
  motion: "system",
});

export interface CreateAppearancePreferenceOptions {
  readonly theme: EkklesiaThemeController;
  readonly cache: AppearanceCache;
  /** `<meta name="color-scheme">`, narrowed with an explicit choice exactly as the pre-paint script
   * narrows it, so the two never disagree. */
  readonly colorSchemeMeta?: Pick<EkklesiaThemeTarget, "setAttribute">;
}

export function createAppearancePreference(
  options: CreateAppearancePreferenceOptions,
): AppearancePreference {
  const listeners = new Set<() => void>();
  // One frozen snapshot per distinct choice, so a React external-store read is stable between
  // changes.
  let snapshot: AppearanceChoice = Object.freeze({
    appearance: options.theme.appearance(),
    motion: options.theme.motion(),
  });
  const current = (): AppearanceChoice => snapshot;
  const put = (choice: AppearanceChoice): void => {
    options.theme.setAppearance(choice.appearance);
    options.theme.setMotion(choice.motion);
    options.colorSchemeMeta?.setAttribute(
      "content",
      options.theme.appearance() === "system" ? "light dark" : options.theme.appearance(),
    );
    const appearance = options.theme.appearance();
    const motion = options.theme.motion();
    if (appearance !== snapshot.appearance || motion !== snapshot.motion) {
      snapshot = Object.freeze({ appearance, motion });
      for (const listener of [...listeners]) {
        listener();
      }
    }
  };

  return {
    apply(choice) {
      put(choice);
      options.cache.write(current());
    },
    current,
    forget() {
      options.cache.clear();
      put(SYSTEM_APPEARANCE);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncFromCache() {
      put(options.cache.read() ?? SYSTEM_APPEARANCE);
    },
  };
}

/** A self-contained preference over a detached target: for tests, and for a host composed without a
 * document. */
export function createDetachedAppearancePreference(
  cache: AppearanceCache,
  initial: AppearanceChoice = SYSTEM_APPEARANCE,
): AppearancePreference {
  const attributes = new Map<string, string>();
  return createAppearancePreference({
    cache,
    theme: createEkklesiaThemeController({
      appearance: initial.appearance,
      motion: initial.motion,
      target: { setAttribute: (name, value) => attributes.set(name, value) },
    }),
  });
}
