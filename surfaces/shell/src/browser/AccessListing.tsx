import { type ReactElement, useId } from "react";
import type {
  HostCatalogPermission,
  HostEffectiveAccess,
  HostPermissionAccess,
} from "../access-protocol.js";
import {
  type AccessVoice,
  type CopyContext,
  endsText,
  nearMissText,
  outcomeText,
  sourceText,
} from "./access-copy.js";
import { ReviewLink, reviewTargetOf, useAccessEnvironment } from "./access-shared.js";
import {
  type AccessFilter,
  groupedAccess,
  isHolding,
  isOwnerListing,
  joined,
} from "./access-view.js";

/**
 * An effective-access listing, in plain words (ADR 0092, ADR 0097 design §3.5, §3.13), for Your
 * access ("you") and an inspector's "What they can do" ("they"). It renders the evaluator's own
 * answer, arranged by `access-view.ts`; it decides nothing.
 *
 * Every string from a module or a person (a description, a role's name, a label) is text, never
 * markup, and isolated for bidirectional text (design §8 P9). A permission's id, and the Account's
 * own unlabelled scope (Your access only), are under Technical details. An inspector never sees a
 * scope id (design §8 P8).
 */

export const FILTER_LABEL: Readonly<Record<AccessFilter, string>> = Object.freeze({
  all: "Everything",
  can: "",
  limited: "Limited or ended",
});

export function copyContext(
  voice: AccessVoice,
  catalog?: ReadonlyMap<string, HostCatalogPermission>,
  access?: HostEffectiveAccess,
) {
  const descriptions = new Map<string, string>();
  for (const entry of access?.permissions ?? []) {
    if (entry.description !== null) descriptions.set(entry.permission, entry.description);
  }
  return (environment: ReturnType<typeof useAccessEnvironment>): CopyContext => ({
    describe: (id) => descriptions.get(id) ?? catalog?.get(id)?.description,
    now: environment.now(),
    timeZone: environment.timeZone,
    voice,
    ...(environment.locale === undefined ? {} : { locale: environment.locale }),
  });
}

export function FilterChoice(props: {
  readonly voice: AccessVoice;
  readonly filters: readonly AccessFilter[];
  readonly value: AccessFilter;
  readonly onChange: (filter: AccessFilter) => void;
}): ReactElement {
  const name = useId();
  return (
    <fieldset className="ek-shell-access-filter" data-testid="access-filter">
      <legend className="ek-shell-access-filter__legend">Show</legend>
      {props.filters.map((filter) => (
        <label
          className="ek-shell-access-filter__option"
          data-checked={props.value === filter ? "true" : undefined}
          key={filter}
        >
          <input
            checked={props.value === filter}
            className="ek-radio__input ek-focusable"
            data-testid={`access-filter-${filter}`}
            name={name}
            onChange={() => props.onChange(filter)}
            type="radio"
          />
          <span>
            {filter === "can"
              ? props.voice === "you"
                ? "What you can do"
                : "What they can do"
              : FILTER_LABEL[filter]}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function AccessListing(props: {
  readonly access: HostEffectiveAccess;
  readonly voice: AccessVoice;
  readonly filter: AccessFilter;
  readonly catalog?: ReadonlyMap<string, HostCatalogPermission>;
  /** The level of each module's heading: one below the heading the listing sits under. */
  readonly headingLevel: 2 | 3;
}): ReactElement {
  const environment = useAccessEnvironment();
  const context = copyContext(props.voice, props.catalog, props.access)(environment);
  const groups = groupedAccess(
    props.access,
    context,
    {
      ...(props.catalog === undefined ? {} : { catalog: props.catalog }),
      moduleName: environment.moduleName,
    },
    props.filter,
  );
  const owner = isOwnerListing(props.access);
  const byPermission = new Map(props.access.permissions.map((entry) => [entry.permission, entry]));
  return (
    <div className="ek-shell-access-listing" data-testid="access-listing">
      {owner ? (
        <p className="ek-shell-access-owner" data-testid="access-owner">
          {props.voice === "you"
            ? "You're a platform owner, so you can do everything."
            : "They're a platform owner, so they can do everything."}
        </p>
      ) : undefined}
      {groups.length === 0 ? (
        <p className="ek-shell-access-note" data-testid="access-listing-empty">
          {props.filter === "limited" ? "Nothing is limited or ended." : "Nothing to show here."}
        </p>
      ) : (
        groups.map((group) => (
          <section className="ek-shell-access-group" key={group.key || "platform"}>
            {props.headingLevel === 2 ? (
              <h2 className="ek-shell-access-group__name">
                <bdi>{group.name}</bdi>
              </h2>
            ) : (
              <h3 className="ek-shell-access-group__name">
                <bdi>{group.name}</bdi>
              </h3>
            )}
            <ul className="ek-shell-access-entries">
              {group.entries.map((entry) => {
                const lines =
                  props.filter === "can"
                    ? entry.can
                    : props.filter === "limited"
                      ? entry.limited
                      : [...entry.can, ...entry.limited];
                const own = lines
                  .map((line) => line.ownScope)
                  .filter((scope): scope is string => scope !== undefined);
                return (
                  <li
                    className="ek-shell-access-entry"
                    data-permission={entry.permission}
                    data-testid="access-entry"
                    key={entry.permission}
                  >
                    <span className="ek-shell-access-entry__title" dir="auto">
                      {entry.title}
                    </span>
                    <ul className="ek-shell-access-entry__lines">
                      {lines.map((line, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: lines are a fixed, ordered list for one entry.
                        <li dir="auto" key={index}>
                          {line.text}
                        </li>
                      ))}
                    </ul>
                    {props.filter === "can" ? undefined : (
                      <ReviewLink
                        target={(() => {
                          const access = byPermission.get(entry.permission);
                          return access === undefined ? undefined : reviewTargetOf(access);
                        })()}
                        testId="access-entry-review"
                      />
                    )}
                    <details className="ek-shell-access-details">
                      <summary>Technical details</summary>
                      <p className="ek-shell-access-details__text">
                        Permission: {entry.permission}
                      </p>
                      {props.voice === "you"
                        ? own.map((scope) => (
                            <p className="ek-shell-access-details__text" key={scope}>
                              Your area: {scope}
                            </p>
                          ))
                        : undefined}
                    </details>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

/** One explanation, in a sentence or two: "Yes. From your role Media team · ends 30 Nov." or "No.
 * Nothing gives you this." With `where`, an `other-scope` near miss reads "not here". */
export function explanationText(
  explanation: HostPermissionAccess,
  context: CopyContext,
  where: "anywhere" | "at-scope",
): { readonly answer: string; readonly reasons: readonly string[]; readonly hint?: string } {
  if (explanation.allowed) {
    return {
      answer: "Yes.",
      reasons: explanation.sources.map((source) =>
        joined([
          sourceText({ ...source, baseline: explanation.baseline }, context),
          endsText(source.expiresAt, context),
        ]),
      ),
    };
  }
  const nearMisses = explanation.nearMisses.map((nearMiss) =>
    joined([
      nearMissText(nearMiss, context, where === "at-scope" ? "explanation" : "listing"),
      sourceText(nearMiss, context),
    ]),
  );
  // Asked about anywhere, a holding at a scope is something they can do there (design §1.5): not
  // "nothing gives you this", but "only in some areas", and where.
  if (
    where === "anywhere" &&
    explanation.outcome === "no-source" &&
    explanation.nearMisses.some(isHolding)
  ) {
    return {
      answer: "Only in some areas.",
      reasons: nearMisses,
      ...(context.voice === "you"
        ? { hint: "To check one of those areas, choose it under Where." }
        : {}),
    };
  }
  const reasons = [outcomeText(explanation.outcome, context.voice), ...nearMisses];
  return {
    answer: "No.",
    reasons,
    ...(explanation.outcome === "no-source" ? { hint: "Ask someone who manages access." } : {}),
  };
}
