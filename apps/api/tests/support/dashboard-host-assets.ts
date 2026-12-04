import {
  createDashboardHostAssets,
  type DashboardHostAssets,
} from "../../src/dashboard-host-assets.js";

/** A small, internally consistent Dashboard snapshot for compositions whose tests do not exercise
 * the Dashboard host. Its own behavior is tested in `../dashboard-host-routes.test.ts`. */
export function testDashboardHostAssets(): DashboardHostAssets {
  return createDashboardHostAssets(
    '<!doctype html><div id="ekklesia-host"></div><script src="/assets/ekklesia-dashboard/app.js" type="module"></script>',
    "export const dashboardHost = true;\n",
    "(() => {})();\n",
    testDashboardFonts(),
  );
}

/** Two tiny byte strings that carry the WOFF2 signature, standing in for the Roboto files. */
export function testDashboardFonts(): {
  readonly robotoLatin: Uint8Array;
  readonly robotoLatinExt: Uint8Array;
} {
  return {
    robotoLatin: new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3]),
    robotoLatinExt: new Uint8Array([0x77, 0x4f, 0x46, 0x32, 4, 5, 6]),
  };
}
