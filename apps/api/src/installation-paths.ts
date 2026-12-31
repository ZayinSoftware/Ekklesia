/**
 * Where the API answers for the church's name and logo, and how a logo is delivered: beside the routes
 * themselves (`installation-routes.ts`), for the waiting page, which answers without any of the API.
 */
export const INSTALLATION_PRESENTATION_PATH = "/api/v1/installation/presentation";
export const INSTALLATION_LOGO_PATH_PREFIX = "/api/v1/installation/logo/";

/** ADR 0102 §9's delivery policy for the logo: nothing in it may load or run. */
export const INSTALLATION_LOGO_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; sandbox";
