/**
 * The church's name, the installation's branding (ADR 0102 §9, ADR 0046), and the church's time zone
 * (ADR 0142): their rules, their checks, and their store.
 */
export {
  createInstallationDrizzleView,
  type InstallationDrizzleDatabase,
} from "./database.js";
export {
  checkInstallationLogo,
  installationLogoDigest,
  isInstallationLogoDigest,
} from "./logo.js";
export {
  INSTALLATION_LOGO_MAX_BYTES,
  INSTALLATION_LOGO_MEDIA_TYPES,
  INSTALLATION_LOGO_REFUSAL_MESSAGES,
  type InstallationLogoCheck,
  type InstallationLogoMediaType,
  type InstallationLogoRefusal,
  isInstallationLogoMediaType,
} from "./logo-checks.js";
export { checkPngLogo, PNG_LOGO_MAX_DIMENSION } from "./logo-png.js";
export {
  checkSvgLogo,
  SVG_MAX_DEPTH,
  SVG_MAX_FILTER_PRIMITIVES,
  SVG_MAX_NODES,
  SVG_MAX_REFERENCE_DEPTH,
  SVG_MAX_RENDERED_ELEMENTS,
  SVG_MAX_STYLE_REFERENCE_RULES,
  SVG_MAX_USES,
} from "./logo-svg.js";
export {
  INSTALLATION_NAME_MAX_CODE_POINTS,
  INSTALLATION_NAME_REFUSAL_MESSAGES,
  type InstallationNameRefusal,
  type ParsedInstallationName,
  parseInstallationName,
} from "./name.js";
export {
  ekklesiaCoreInstallationBranding,
  ekklesiaCoreInstallationIdentity,
  installationSchema,
} from "./schema.js";
export {
  createInstallationStore,
  INSTALLATION_SIDEBAR_CHOICES,
  type InstallationLogo,
  type InstallationLogoReference,
  type InstallationNameSource,
  type InstallationPresentation,
  type InstallationSettings,
  type InstallationSidebar,
  type InstallationStore,
  InstallationStoreError,
  type InstallationStoreErrorCode,
  type InstallationTimeZone,
  isInstallationSidebar,
  type RemoveInstallationLogoInput,
  readInstallationName,
  type SetInstallationLogoInput,
  type SetInstallationNameInput,
  type SetInstallationSidebarInput,
  type SetInstallationTimeZoneInput,
} from "./store.js";
export { INSTALLATION_TIME_ZONE_MAX_LENGTH, isInstallationTimeZone } from "./time-zone.js";
