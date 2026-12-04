/**
 * The breach check's one setting (ADR 0101 §6, decision D): off, Have I Been Pwned, or a local range
 * server's HTTPS address. The API and the host commands read it from the same variable, in the same
 * env file.
 *
 * - **Off by default.** Unset, empty, or `off`: nothing about a password ever leaves the
 *   installation. Only the operator's explicit choice turns it on.
 * - **`haveibeenpwned`:** Have I Been Pwned's range API.
 * - **An `https://` address:** a local range server speaking the same protocol, at
 *   `<address>/range/<prefix>`. HTTPS only, and never with credentials, a query, or a fragment, so
 *   nothing secret is ever configured or shown.
 *
 * A malformed value is an error that names the variable, never its value.
 */

/** The environment variable, in `ekklesia.env` (deploy/env/ekklesia.env.example). */
export const PASSWORD_BREACH_CHECK_VARIABLE = "EKKLESIA_PASSWORD_BREACH_CHECK";

/** Have I Been Pwned's range API, for the `haveibeenpwned` value. */
export const HAVE_I_BEEN_PWNED_RANGE_BASE = "https://api.pwnedpasswords.com";

export type PasswordBreachCheckSetting =
  | { readonly mode: "off" }
  | {
      readonly mode: "on";
      /** Which service, for Doctor and the operator: never the address itself. */
      readonly service: "haveibeenpwned" | "local-range-server";
      /** The base every request goes under, as `<base>/range/<prefix>`. No trailing slash. */
      readonly rangeBase: string;
    };

export const PASSWORD_BREACH_CHECK_OFF: PasswordBreachCheckSetting = Object.freeze({ mode: "off" });

export class PasswordBreachCheckSettingError extends Error {
  readonly code = "PASSWORD_BREACH_CHECK_INVALID";

  constructor() {
    super(
      `${PASSWORD_BREACH_CHECK_VARIABLE} must be off, haveibeenpwned, or an https:// address without credentials, a query, or a fragment.`,
    );
    this.name = "PasswordBreachCheckSettingError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** Reads the raw setting. Throws {@link PasswordBreachCheckSettingError}, never naming the value. */
export function parsePasswordBreachCheckSetting(
  raw: string | undefined,
): PasswordBreachCheckSetting {
  const value = (raw ?? "").trim();
  if (value === "" || value.toLowerCase() === "off") {
    return PASSWORD_BREACH_CHECK_OFF;
  }
  if (value.toLowerCase() === "haveibeenpwned") {
    return Object.freeze({
      mode: "on",
      rangeBase: HAVE_I_BEEN_PWNED_RANGE_BASE,
      service: "haveibeenpwned",
    });
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PasswordBreachCheckSettingError();
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.hostname === ""
  ) {
    throw new PasswordBreachCheckSettingError();
  }
  return Object.freeze({
    mode: "on",
    rangeBase: `${url.origin}${url.pathname.replace(/\/+$/u, "")}`,
    service: "local-range-server",
  });
}

/** How Doctor and the host commands name the configured service: never its address. */
export function describePasswordBreachCheckService(setting: PasswordBreachCheckSetting): string {
  if (setting.mode === "off") {
    return "off";
  }
  return setting.service === "haveibeenpwned" ? "Have I Been Pwned" : "a local range server";
}
