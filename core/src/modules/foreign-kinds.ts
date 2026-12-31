import {
  type InformationClass,
  informationClassRank,
  type ModuleDataDeclaration,
  parseKindReference,
  recordedClassOf,
} from "@ekklesia/contracts";

/**
 * What a manifest says of other modules' kinds of information, held against what those modules declare
 * themselves (ADR 0156 §1). One manifest can't be checked for this by itself, so it is asked of every set of
 * modules that is to run together: before a church is offered a version, and at each start.
 */

export type ForeignKindIssueCode =
  /** The other module is there, and has no such kind. */
  | "MODULE_KIND_MISSING"
  /** A stored copy has a lower class than what it is a copy of, or its history is kept like a lower one's. */
  | "MODULE_KIND_INCOMPATIBLE";

export interface ForeignKindIssue {
  readonly code: ForeignKindIssueCode;
  /** Names ids, versions and classes that the two manifests declare, and nothing else. */
  readonly message: string;
  readonly path: string;
}

/** What is read of a manifest of any version. One before version 12 declares no kinds. */
export interface KindOwner {
  readonly id: string;
  readonly version: string;
}

type Declared = Pick<ModuleDataDeclaration, "kinds" | "passesOn">;
type DeclaredKind = Declared["kinds"][number];

const declaredBy = (manifest: KindOwner): Declared =>
  (manifest as { readonly data?: Declared }).data ?? { kinds: [], passesOn: [] };

/**
 * `ownerOf` gives the module of that id in the same set. **Without it there is nothing to compare, and nothing
 * to copy from:** a required module that is missing is refused as that, and an optional one is compared as
 * soon as it comes, before it is installed.
 */
export function foreignKindIssues(
  manifest: KindOwner,
  ownerOf: (moduleId: string) => KindOwner | undefined,
): readonly ForeignKindIssue[] {
  const { kinds, passesOn } = declaredBy(manifest);
  const named = [
    ...passesOn.map((reference, index) => ({
      copy: undefined,
      path: `data.passesOn.${index}`,
      reference,
    })),
    ...kinds.flatMap((kind, index) =>
      kind.copyOf === undefined
        ? []
        : [{ copy: kind, path: `data.kinds.${index}.copyOf`, reference: kind.copyOf }],
    ),
  ];
  return named.flatMap(({ copy, path, reference }): readonly ForeignKindIssue[] => {
    const { kindId, moduleId } = parseKindReference(reference);
    const owner = moduleId === undefined ? undefined : ownerOf(moduleId);
    if (owner === undefined) return [];
    const original = declaredBy(owner).kinds.find(({ id }) => id === kindId);
    if (original === undefined) {
      return [
        {
          code: "MODULE_KIND_MISSING",
          message: `${manifest.id} ${manifest.version} names ${reference}, and ${owner.id} ${owner.version} has no such kind of information.`,
          path,
        },
      ];
    }
    if (copy === undefined) return [];
    const lower = (of: (kind: DeclaredKind) => InformationClass) =>
      informationClassRank(of(copy)) < informationClassRank(of(original));
    if (lower(({ dataClass }) => dataClass)) {
      return [
        {
          code: "MODULE_KIND_INCOMPATIBLE",
          message: `${manifest.id} ${manifest.version} stores ${reference} as ${copy.dataClass}, and in ${owner.id} ${owner.version} it is ${original.dataClass}. A copy never has a lower class.`,
          path,
        },
      ];
    }
    // Moving to another kind shortens no history either (ADR 0162 §3).
    return lower(recordedClassOf)
      ? [
          {
            code: "MODULE_KIND_INCOMPATIBLE",
            message: `${manifest.id} ${manifest.version} stores ${reference}, whose history ${owner.id} ${owner.version} keeps like that of ${recordedClassOf(original)} information. A copy has to say recordedLike too.`,
            path,
          },
        ]
      : [];
  });
}
