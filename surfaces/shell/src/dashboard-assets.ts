/**
 * Exact built files a deployable app may publish for the Ekklesia Dashboard (ADR 0044).
 *
 * The same shape as `./display-assets.ts`, for the same reason: these are file URLs relative to this
 * package's compiled `dist/dashboard-assets.js`, not repository paths and not request-derived
 * selectors. `apps/api` reads these exact two files before binding and serves their bytes at fixed
 * host-owned routes on the same origin as `/api`. Nothing here exposes a directory or a generic
 * static-file root, and the source map beside the script is deliberately not listed.
 *
 * `appearance` is the small classic script the page loads in `<head>` before anything paints, which
 * applies this browser's cached appearance (ADR 0062). The two `roboto*` files are the interface
 * typeface (ADR 0073), served so that no installation depends on a font CDN.
 */
const packageRoot = new URL("../", import.meta.url);

export const dashboardHostAssetUrls = Object.freeze({
  html: new URL("dist/browser/index.html", packageRoot).href,
  script: new URL("dist/browser/assets/ekklesia-dashboard/app.js", packageRoot).href,
  appearance: new URL("dist/browser/assets/ekklesia-dashboard/appearance.js", packageRoot).href,
  /** Roboto, the interface typeface (ADR 0073): variable weight, Latin and Latin Extended. */
  robotoLatin: new URL(
    "dist/browser/assets/ekklesia-dashboard/fonts/roboto-latin.woff2",
    packageRoot,
  ).href,
  robotoLatinExt: new URL(
    "dist/browser/assets/ekklesia-dashboard/fonts/roboto-latin-ext.woff2",
    packageRoot,
  ).href,
});
