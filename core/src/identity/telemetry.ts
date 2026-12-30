/**
 * Better Auth can report about the installation it runs in: which of its options are set, the
 * database, framework, and host system, and an id made from the base URL. The platform reports nothing
 * about an installation to anyone, so that stays off in every Better Auth instance it builds.
 *
 * The pinned release already reports nothing unless asked to, and knows no address of its own to
 * report to. This keeps it so whatever its environment says or a later release defaults to. It takes
 * two halves, because the library's variables don't yield to its option: `BETTER_AUTH_TELEMETRY`
 * switches reporting on beside `enabled: false`, and `BETTER_AUTH_TELEMETRY_ENDPOINT` says where to.
 */

const TELEMETRY_VARIABLE = "BETTER_AUTH_TELEMETRY";

/** Better Auth's `telemetry` options, which every Core Better Auth instance takes from here. */
export function identityTelemetryOptions(): { readonly debug: false; readonly enabled: false } {
  return { debug: false, enabled: false };
}

/**
 * Switches Better Auth's reporting off in the environment it will read, and forgets everything else
 * that environment says about it. Every executable that builds an instance calls this first, with its
 * own environment. It never stops the process: a leftover variable is no reason to keep a church out.
 */
export function switchOffIdentityTelemetry(environment: Record<string, string | undefined>): void {
  for (const name of Object.keys(environment)) {
    if (name.startsWith(TELEMETRY_VARIABLE)) {
      delete environment[name];
    }
  }
  environment[TELEMETRY_VARIABLE] = "0";
}
