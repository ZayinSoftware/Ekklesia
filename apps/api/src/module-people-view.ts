import { parseKindReference } from "@ekklesia/contracts";
import type { PermissionHolders } from "@ekklesia/core/authorization";
import {
  type DiscoveredModule,
  type ModulePeopleReview,
  type ModulePeopleStatement,
  modulePeopleStatement,
  type ReviewedKind,
  type ReviewedPart,
  type ReviewedService,
  type ReviewedTask,
  reviewModulePeople,
} from "@ekklesia/core/modules";

/**
 * What an owner reads about a module and people before installing or updating it (ADR 0156 §8): Core's
 * review, with names in place of ids, and with who can read each kind now.
 */

/** A kind by its name, and the module it comes from when that is another one. */
export interface NamedKindView {
  readonly name: string;
  readonly module: string | null;
}

export interface ModulePeopleView {
  /** Whether the version that is there says all this too. If it doesn't, everything here is new, though the
   * module may have known it for long. */
  readonly compared: boolean;
  /** Empty: the module says that it keeps no records about people. */
  readonly kinds: readonly (Omit<ReviewedKind, "copyOf" | "permission" | "recordedLike"> & {
    readonly recordedLike: NonNullable<ReviewedKind["recordedLike"]> | null;
    readonly copyOf: NamedKindView | null;
    /** Who can read it as things are; `null` when the permission itself is new, and nobody has it yet. */
    readonly readBy: PermissionHolders | null;
  })[];
  readonly passesOn: readonly (NamedKindView & Pick<ReviewedPart, "changes" | "id">)[];
  readonly tasks: readonly (Omit<ReviewedTask, "effect" | "kinds"> & {
    readonly kinds: readonly NamedKindView[];
    /** What becomes of it: a fixed word, or the service it is sent to. */
    readonly effect: string;
    readonly service: string | null;
  })[];
  readonly services: readonly (Omit<
    ReviewedService,
    "alsoLearns" | "countries" | "keeps" | "receives"
  > & {
    readonly receives: readonly NamedKindView[];
    readonly alsoLearns: string | null;
    /** `null` when the module doesn't say, `unknown` when it doesn't know. */
    readonly countries: ReviewedService["countries"] | null;
    readonly keeps: string | null;
  })[];
  /** `kinds`: all that a hit says about somebody. */
  readonly searched: readonly (ReviewedPart & { readonly kinds: readonly NamedKindView[] })[];
  readonly readable: ModulePeopleReview["readable"];
  readonly content: ModulePeopleReview["content"];
  readonly aboutNobody: ModulePeopleReview["aboutNobody"];
  /** What the version that is there says in any of these parts, and this one doesn't. */
  readonly ended: readonly (ModulePeopleReview["ended"][number] & NamedKindView)[];
  readonly children: boolean;
  readonly noticeChanges: boolean;
}

type Manifest = DiscoveredModule["manifest"];

export interface ModulePeopleViewFacts {
  readonly manifests: ReadonlyMap<string, Manifest>;
  readonly named: (id: string) => { readonly name: string };
  readonly holders: ReadonlyMap<string, PermissionHolders>;
}

const asWords = (id: string) =>
  id.replaceAll(/[-.]/gu, " ").replace(/^./u, (first) => first.toUpperCase());

/** `installed`: the version that would be replaced, when there is one. */
export function modulePeopleView(
  statement: ModulePeopleStatement,
  installed: Manifest | undefined,
  { holders, manifests, named }: ModulePeopleViewFacts,
): ModulePeopleView {
  const before = installed && modulePeopleStatement(installed);
  const review = reviewModulePeople(statement, before);
  const own = new Map(review.kinds.map(({ id, name }) => [id, name]));
  const kind = (reference: string): NamedKindView => {
    const { kindId, moduleId } = parseKindReference(reference);
    if (moduleId === undefined) return { module: null, name: own.get(kindId) ?? asWords(kindId) };
    const owner = manifests.get(moduleId);
    const theirs = owner && modulePeopleStatement(owner)?.data.kinds;
    return {
      module: named(moduleId).name,
      name: theirs?.find(({ id }) => id === kindId)?.name ?? asWords(kindId),
    };
  };
  const services = new Map(review.services.map(({ id, name }) => [id, name]));
  return {
    aboutNobody: review.aboutNobody,
    children: review.children,
    compared: before !== undefined,
    content: review.content,
    ended: review.ended.map((gone) => ({
      ...gone,
      ...(gone.part === "passesOn" ? kind(gone.id) : { module: null, name: gone.name }),
    })),
    kinds: review.kinds.map(({ copyOf, permission, recordedLike = null, ...rest }) => ({
      ...rest,
      recordedLike,
      copyOf: copyOf === undefined ? null : kind(copyOf),
      readBy: holders.get(permission) ?? null,
    })),
    noticeChanges: review.noticeChanges,
    passesOn: review.passesOn.map(({ changes, id }) => ({ ...kind(id), changes, id })),
    readable: review.readable,
    searched: review.searched.map(({ kinds, ...rest }) => ({ ...rest, kinds: kinds.map(kind) })),
    services: review.services.map(
      ({ alsoLearns = null, countries = null, keeps = null, receives, ...rest }) => ({
        ...rest,
        alsoLearns,
        countries,
        keeps,
        receives: receives.map(kind),
      }),
    ),
    tasks: review.tasks.map(({ effect, kinds, ...rest }) => ({
      ...rest,
      effect: typeof effect === "string" ? effect : "service",
      kinds: kinds.map(kind),
      service: typeof effect === "string" ? null : (services.get(effect.service) ?? effect.service),
    })),
  };
}
