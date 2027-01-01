import { dashboardHostAssetUrls } from "../dashboard-assets.js";

export {
  WAITING_FONT_PATHS,
  WAITING_LOGO_PATH,
  WAITING_NOW_PATH,
  WAITING_STYLESHEET,
  type WaitingLook,
  type WaitingPageParts,
  waitingCard,
  waitingPage,
} from "./page.js";
export {
  parseWaitingState,
  WAITING_STATE_MAX_BYTES,
  WAITING_STATE_UNKNOWN,
  WAITING_NOW_HEADER,
  WAITING_UPDATE_HEADER,
  type WaitingState,
  waitingNow,
} from "./state.js";

/**
 * The built files that the waiting page's server reads (ADR 0152 §9), as `../display-assets.ts` names the
 * display's: exact file URLs, never a directory. The typeface is the Dashboard's, at the Dashboard's own
 * addresses, so a browser that has been there already has it.
 */
export const waitingPageAssetUrls = Object.freeze({
  script: new URL("../browser/waiting/app.js", import.meta.url).href,
  robotoLatin: dashboardHostAssetUrls.robotoLatin,
  robotoLatinExt: dashboardHostAssetUrls.robotoLatinExt,
});
