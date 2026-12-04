// An Account identifier's rule and its one URL form (ADR 0100, steps 273b and 273c), the same file
// `@ekklesia/contracts` holds. Without Zod's brand here, the guard narrows to `string`.
export {
  decodeEkklesiaUserId,
  EKKLESIA_USER_ID_MAX_CODE_POINTS,
  type EkklesiaUserIdReference,
  ekklesiaUserIdReference,
  encodeEkklesiaUserId,
  isEkklesiaUserIdString as isEkklesiaUserId,
  isPlainEkklesiaUserId,
} from "./account-identifier-transport.js";
export * from "./contribution.js";
export * from "./define-module-ui.js";
export * from "./host-context.js";
export * from "./json.js";
export * from "./module-ui.js";
export * from "./navigation.js";
export * from "./realtime.js";
