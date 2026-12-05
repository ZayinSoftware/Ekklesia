import { type ReactElement, useEffect, useRef, useState } from "react";
import {
  HOST_PASSWORD_GUIDANCE,
  HOST_PASSWORD_MAX_LENGTH,
  HOST_PASSWORD_MIN_LENGTH,
  HostAuthError,
  hostPasswordLength,
} from "../auth-protocol.js";
import { AuthCard, type AuthIdentity, authStyles, useSingleSubmission } from "./AuthCard.js";

const PASSWORD_MISMATCH_MESSAGE = "The two passwords do not match.";

export interface ResetPasswordFormProps {
  /** The opaque token captured from the emailed link. Never rendered and never stored. */
  readonly token: string;
  readonly onResetPassword: (
    input: { readonly token: string; readonly newPassword: string },
    signal: AbortSignal,
  ) => Promise<void>;
  readonly onReturnToSignIn: () => void;
  /** The church's name and logo, shown above the heading whenever set (ADR 0102 §9). */
  readonly identity?: AuthIdentity | undefined;
}

/**
 * The host-owned "choose a new password" screen.
 *
 * The token reaches this component as a prop and goes straight into a request body. It is never
 * placed in a URL this component builds, never written to storage, and never rendered — and the
 * shell strips it from the address bar before this screen is even mounted (`browser/main.tsx`).
 *
 * Confirmation is required here even though the server needs one value: mistyping a password you
 * cannot see, in the one flow whose whole purpose is that you have lost access, locks you out again.
 * The mismatch check is a courtesy in the browser.
 *
 * The password policy (ADR 0101 §8): the length is shown while typing, counted as the server counts
 * it, and a password outside the bounds is not sent. Everything else, and the final say, is the
 * server's. The fields carry no `maxLength`, which would silently cut a pasted or filled password,
 * and no `minLength`, which counts differently from the server. Paste and password managers work,
 * and the password can be shown.
 */
export function ResetPasswordForm(props: ResetPasswordFormProps): ReactElement {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [completed, setCompleted] = useState(false);
  const [shown, setShown] = useState(false);
  const length = hostPasswordLength(password);
  const { errorMessage, pending, setErrorMessage, submit } = useSingleSubmission(
    "Unable to set a new password right now.",
  );
  const passwordRef = useRef<HTMLInputElement>(null);

  // The fields are disabled while a submission is in flight, which drops keyboard focus. When it
  // ends with a refusal, focus returns to the new password, whose description includes the message.
  useEffect(() => {
    if (errorMessage && !pending) {
      passwordRef.current?.focus();
    }
  }, [errorMessage, pending]);

  if (completed) {
    return (
      <AuthCard
        identity={props.identity}
        heading="Password updated"
        headingId="ekklesia-reset-done-heading"
        testId="host-reset-password-complete"
      >
        <p style={authStyles.introduction}>
          Your password has been changed and every existing session for this account has been signed
          out. Sign in with the new password.
        </p>
        <button
          data-testid="reset-return-to-sign-in"
          onClick={props.onReturnToSignIn}
          style={authStyles.button}
          type="button"
        >
          Go to sign in
        </button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      identity={props.identity}
      heading="Choose a new password"
      headingId="ekklesia-reset-heading"
      testId="host-reset-password"
    >
      <p style={authStyles.introduction}>Use at least {HOST_PASSWORD_MIN_LENGTH} characters.</p>
      <form
        aria-busy={pending}
        onSubmit={(event) =>
          void submit(event, async (signal) => {
            if (length < HOST_PASSWORD_MIN_LENGTH) {
              setErrorMessage(new HostAuthError("AUTH_PASSWORD_TOO_SHORT").message);
              return;
            }
            if (length > HOST_PASSWORD_MAX_LENGTH) {
              setErrorMessage(new HostAuthError("AUTH_PASSWORD_TOO_LONG").message);
              return;
            }
            if (password !== confirmation) {
              // Rejected before anything is sent: the server cannot detect a typo it never receives,
              // and a mismatched confirmation is the one failure the browser genuinely does know
              // about. Reported directly rather than thrown, because it is not a protocol failure.
              setErrorMessage(PASSWORD_MISMATCH_MESSAGE);
              return;
            }
            await props.onResetPassword({ newPassword: password, token: props.token }, signal);
            setPassword("");
            setConfirmation("");
            setCompleted(true);
          })
        }
        style={authStyles.form}
      >
        <label style={authStyles.field}>
          <span style={authStyles.label}>New password</span>
          <input
            aria-describedby={
              errorMessage ? "ekklesia-reset-length ekklesia-reset-error" : "ekklesia-reset-length"
            }
            autoComplete="new-password"
            data-testid="reset-password"
            disabled={pending}
            name="newPassword"
            onChange={(event) => {
              setPassword(event.currentTarget.value);
              setErrorMessage(undefined);
            }}
            ref={passwordRef}
            required
            style={authStyles.input}
            type={shown ? "text" : "password"}
            value={password}
          />
        </label>
        {/* Outside the label, so the field's accessible name never changes while typing. */}
        <span
          aria-live="polite"
          data-testid="reset-password-length"
          id="ekklesia-reset-length"
          style={authStyles.introduction}
        >
          {length === 0
            ? ""
            : length < HOST_PASSWORD_MIN_LENGTH
              ? `${HOST_PASSWORD_MIN_LENGTH - length} more needed`
              : length > HOST_PASSWORD_MAX_LENGTH
                ? `${length - HOST_PASSWORD_MAX_LENGTH} too many`
                : "Long enough"}
        </span>
        <label style={authStyles.field}>
          <span style={authStyles.label}>Confirm new password</span>
          <input
            autoComplete="new-password"
            data-testid="reset-password-confirmation"
            disabled={pending}
            name="confirmPassword"
            onChange={(event) => {
              setConfirmation(event.currentTarget.value);
              setErrorMessage(undefined);
            }}
            required
            style={authStyles.input}
            type={shown ? "text" : "password"}
            value={confirmation}
          />
        </label>
        <label style={authStyles.introduction}>
          <input
            checked={shown}
            data-testid="reset-password-show"
            disabled={pending}
            onChange={(event) => setShown(event.currentTarget.checked)}
            type="checkbox"
          />{" "}
          Show password
        </label>
        <details data-testid="reset-password-guidance" style={authStyles.introduction}>
          <summary>How to choose one</summary>
          {HOST_PASSWORD_GUIDANCE}
        </details>
        {errorMessage ? (
          <p id="ekklesia-reset-error" role="alert" style={authStyles.error}>
            {errorMessage}
          </p>
        ) : undefined}
        <button disabled={pending} style={authStyles.button} type="submit">
          {pending ? "Saving…" : "Set new password"}
        </button>
        <button
          data-testid="reset-cancel"
          onClick={props.onReturnToSignIn}
          style={authStyles.secondaryAction}
          type="button"
        >
          Back to sign in
        </button>
      </form>
    </AuthCard>
  );
}
