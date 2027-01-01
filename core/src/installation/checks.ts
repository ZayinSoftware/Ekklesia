/**
 * What may be the church's name and logo, without the store that keeps them: for a process that has no
 * database, such as the waiting page (ADR 0152 §9), and shouldn't load what reads one.
 */
export { checkInstallationLogo } from "./logo.js";
export {
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogoMediaType,
  isInstallationLogoMediaType,
} from "./logo-checks.js";
export { parseInstallationName } from "./name.js";
