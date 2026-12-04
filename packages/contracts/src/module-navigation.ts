import { z } from "zod";

/**
 * A module's Dashboard navigation (manifest v9, ADR 0063): the icon it is drawn with, and the
 * meaningful primary pages it contributes to the global sidebar beneath its own entry.
 *
 * Inert data, like every other manifest field. The host resolves the icon and draws the pages; a
 * manifest never supplies executable icon code, a URL, or a route outside its own namespace.
 */

/**
 * The Lucide icons a module may declare (DESIGN.md locked decision 94, ADR 0058), by their stable
 * Lucide names.
 *
 * A curated set rather than "any Lucide name", for two reasons. The host imports exactly these by
 * name, so the Dashboard never bundles the whole library to honour one manifest. And a manifest is
 * validated against it, so a typo is caught when a module is packaged or discovered instead of
 * silently drawing the generic icon. Growing the set is an additive platform change: the shell's
 * tests hold its icon map equal to this list, so a name cannot be added here without the Dashboard
 * being able to draw it.
 *
 * Generic subjects only. There is no "signage" or "calendar" entry tied to a particular module: a
 * module chooses what represents it.
 */
export const MODULE_NAVIGATION_ICONS = Object.freeze([
  "activity",
  "archive",
  "baby",
  "bell",
  "book-open",
  "book-open-text",
  "bookmark",
  "briefcase",
  "building",
  "bus",
  "calendar",
  "calendar-check",
  "calendar-days",
  "camera",
  "car",
  "chart-column",
  "chart-pie",
  "church",
  "clipboard-check",
  "clipboard-list",
  "clock",
  "coffee",
  "contact",
  "credit-card",
  "database",
  "door-open",
  "file-text",
  "files",
  "film",
  "flag",
  "folder",
  "gift",
  "globe",
  "graduation-cap",
  "hand-coins",
  "hand-heart",
  "handshake",
  "headphones",
  "heart",
  "heart-handshake",
  "house",
  "image",
  "images",
  "inbox",
  "key-round",
  "landmark",
  "layout-grid",
  "library",
  "list-checks",
  "list-todo",
  "mail",
  "map",
  "map-pin",
  "megaphone",
  "message-circle",
  "message-square",
  "mic",
  "monitor",
  "monitor-play",
  "music",
  "newspaper",
  "notebook",
  "package",
  "palette",
  "party-popper",
  "phone",
  "play",
  "plug",
  "presentation",
  "printer",
  "projector",
  "radio",
  "receipt",
  "school",
  "send",
  "shield",
  "shopping-bag",
  "sparkles",
  "star",
  "sun",
  "tablet-smartphone",
  "tag",
  "tent",
  "ticket",
  "trophy",
  "truck",
  "tv",
  "user-check",
  "user-round",
  "users",
  "users-round",
  "utensils",
  "video",
  "wallet",
  "wrench",
] as const);

export type ModuleNavigationIcon = (typeof MODULE_NAVIGATION_ICONS)[number];

const navigationIcons: ReadonlySet<string> = new Set(MODULE_NAVIGATION_ICONS);

export function isModuleNavigationIcon(value: unknown): value is ModuleNavigationIcon {
  return typeof value === "string" && navigationIcons.has(value);
}

/** The most primary pages one module may contribute. A sidebar entry with more than this is a
 * module that needs its own information architecture, not a longer list. */
export const MODULE_NAVIGATION_PAGES_MAX = 12;
export const MODULE_NAVIGATION_PAGE_LABEL_MAX_LENGTH = 60;
export const MODULE_NAVIGATION_PAGE_PATH_MAX_SEGMENTS = 4;

const PAGE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const PATH_SEGMENT_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

/**
 * A page path, relative to the module's own root: one to four lowercase kebab-case segments joined
 * by `/` — `timelines`, `media/library`. There is no leading slash, no empty segment, no `.` or
 * `..`, no percent-encoding, no query, and no scheme, so a declared path can never escape
 * `/<module-id>/` or name anything but a page of this module. The module root itself is not a page
 * path: it is the module's landing view (ADR 0063).
 */
export function isModuleNavigationPagePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 120) {
    return false;
  }
  const segments = value.split("/");
  return (
    segments.length <= MODULE_NAVIGATION_PAGE_PATH_MAX_SEGMENTS &&
    segments.every((segment) => PATH_SEGMENT_PATTERN.test(segment))
  );
}

/**
 * An optional Lucide icon for one navigation entry — the module's own (`navigation.icon`), its
 * landing view's (`navigation.landingIcon`), or a declared page's (`pages[].icon`). One validator,
 * one curated registry: an entry's icon is never a second icon system (ADR 0069).
 */
const navigationIconSchema = z.custom<ModuleNavigationIcon>(
  (value) => isModuleNavigationIcon(value),
  { message: "The navigation icon must be one of the Lucide names in MODULE_NAVIGATION_ICONS." },
);

/** A sidebar label — a declared page's, or the landing view's: plain text, trimmed and bounded. */
const navigationLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(MODULE_NAVIGATION_PAGE_LABEL_MAX_LENGTH)
  .refine((label) => !CONTROL_CHARACTER_PATTERN.test(label), {
    message: "A navigation label must not contain control characters.",
  });

export const moduleNavigationPageSchema = z
  .object({
    /** Stable, never displayed: what the host and the module call this page. Renaming a label never
     * changes it, and the module's navigation API reports it as the current page. */
    id: z.string().max(64).regex(PAGE_ID_PATTERN),
    /** What a person reads in the sidebar. */
    label: navigationLabelSchema,
    /** The Lucide icon drawn beside the label. Omitted, the page is text only. */
    icon: navigationIconSchema.optional(),
    path: z.string().refine(isModuleNavigationPagePath, {
      message:
        "A page path must be one to four lowercase kebab-case segments relative to the module root.",
    }),
  })
  .strict();

export const moduleNavigationDeclarationSchema = z
  .object({
    /** The Lucide icon this module is drawn with. Omitted, the host draws its generic module icon. */
    icon: navigationIconSchema.optional(),
    /**
     * What the sidebar calls the module's landing view — its root, `/<module-id>` — in the entry
     * that opens it ("Playback", "Directory", "Dashboard"). Optional: omitted, the host uses the
     * module's own display name. It names the existing root view; it is not a page, has no path,
     * and adds no route (ADR 0069). Shown only for a module that declares pages.
     */
    landingLabel: navigationLabelSchema.optional(),
    /** The Lucide icon drawn beside the landing entry. Omitted, the entry is text only. */
    landingIcon: navigationIconSchema.optional(),
    /** Primary pages, in the order the sidebar shows them. */
    pages: z
      .array(moduleNavigationPageSchema)
      .max(MODULE_NAVIGATION_PAGES_MAX)
      .default(() => []),
  })
  .strict()
  .superRefine((navigation, context) => {
    const ids = new Set<string>();
    const paths = new Set<string>();
    navigation.pages.forEach((page, index) => {
      if (ids.has(page.id)) {
        context.addIssue({
          code: "custom",
          message: `${page.id} is declared more than once.`,
          path: ["pages", index, "id"],
        });
      }
      ids.add(page.id);
      if (paths.has(page.path)) {
        context.addIssue({
          code: "custom",
          message: "Two pages must not declare the same path.",
          path: ["pages", index, "path"],
        });
      }
      paths.add(page.path);
    });
    // A page beneath another would make "which page is open" ambiguous for every path under both,
    // and the sidebar's list is flat. Deeper routes belong to a page, not to a second page.
    navigation.pages.forEach((page, index) => {
      if (
        navigation.pages.some((other) => other !== page && page.path.startsWith(`${other.path}/`))
      ) {
        context.addIssue({
          code: "custom",
          message: "A page path must not lie beneath another declared page's path.",
          path: ["pages", index, "path"],
        });
      }
    });
  });

export type ModuleNavigationPage = Readonly<z.output<typeof moduleNavigationPageSchema>>;

/** A module's navigation as every consumer reads it, parsed or deeply frozen alike. */
export interface ModuleNavigationDeclaration {
  readonly icon?: ModuleNavigationIcon | undefined;
  readonly landingLabel?: string | undefined;
  readonly landingIcon?: ModuleNavigationIcon | undefined;
  readonly pages: readonly ModuleNavigationPage[];
}

/** What a module declared, as every consumer reads it: no icon and no pages for a module that
 * declares no navigation — every manifest-v8 module, and a v9 module that omits the field. */
export const EMPTY_MODULE_NAVIGATION: ModuleNavigationDeclaration = Object.freeze({
  pages: Object.freeze([]),
});
