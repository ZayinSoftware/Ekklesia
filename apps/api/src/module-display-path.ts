/**
 * Canonical browser routes owned by the platform's display host.
 *
 * Kept separate from the route registration module so both the display host and module-UI
 * inventory can publish the same path without introducing a dependency cycle.
 */
export const MODULE_DISPLAY_DESCRIPTOR_PREFIX = "/api/v1/module-displays";
export const MODULE_DISPLAY_PAGE_PREFIX = "/display";

export function moduleDisplayPageUrl(moduleId: string): string {
  return `${MODULE_DISPLAY_PAGE_PREFIX}/${encodeURIComponent(moduleId)}`;
}

export function moduleDisplayDescriptorUrl(moduleId: string): string {
  return `${MODULE_DISPLAY_DESCRIPTOR_PREFIX}/${encodeURIComponent(moduleId)}`;
}

/**
 * Where a new screen starts pairing as a platform display, before any module is chosen for it (ADR
 * 0065). `setup` is a reserved module id (`RESERVED_DISPLAY_HOST_NAMES`), so no module's display can
 * take this address.
 */
export const DISPLAY_SETUP_PAGE_URL = `${MODULE_DISPLAY_PAGE_PREFIX}/setup`;
