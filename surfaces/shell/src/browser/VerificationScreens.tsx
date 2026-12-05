import { type ReactElement, useState } from "react";
import { AuthCard, type AuthIdentity, authStyles, useSingleSubmission } from "./AuthCard.js";

export interface VerificationNoticeProps {
  /**
   * The address the person just tried to sign in with, when this notice followed a sign-in attempt.
   *
   * Present only because they typed it moments ago: it is never learned from the server, and the
   * resend it enables reveals nothing, because the server answers identically for an address with no
   * account (ADR 0038).
   */
  readonly email?: string;
  readonly onResend: (email: string, signal: AbortSignal) => Promise<void>;
  readonly onReturnToSignIn: () => void;
  /** The church's name and logo, shown above the heading whenever set (ADR 0102 §9). */
  readonly identity?: AuthIdentity | undefined;
}

/** Shown after a correct password on an address that has not been verified. No session exists at
 * this point — the identity system refused to create one — so nothing here is authenticated. */
export function VerificationNotice(props: VerificationNoticeProps): ReactElement {
  const [email, setEmail] = useState(props.email ?? "");
  const [sent, setSent] = useState(false);
  const { errorMessage, pending, submit } = useSingleSubmission(
    "Unable to send a verification email right now.",
  );

  return (
    <AuthCard
      identity={props.identity}
      heading="Verify your email"
      headingId="ekklesia-verify-heading"
      testId="host-verification-required"
    >
      <p style={authStyles.introduction}>
        Your password was accepted, but this address has not been confirmed yet. Open the
        verification link we sent you, then sign in again.
      </p>
      {sent ? (
        <p data-testid="verification-resent" style={authStyles.introduction}>
          If an unverified account exists for that address, a new verification link is on its way.
          It expires in one hour.
        </p>
      ) : (
        <form
          aria-busy={pending}
          onSubmit={(event) =>
            void submit(event, async (signal) => {
              await props.onResend(email, signal);
              setSent(true);
            })
          }
          style={authStyles.form}
        >
          <label style={authStyles.field}>
            <span style={authStyles.label}>Email</span>
            <input
              aria-describedby={errorMessage ? "ekklesia-verify-error" : undefined}
              autoComplete="username"
              data-testid="verification-email"
              disabled={pending}
              inputMode="email"
              name="email"
              onChange={(event) => setEmail(event.currentTarget.value)}
              required
              style={authStyles.input}
              type="email"
              value={email}
            />
          </label>
          {errorMessage ? (
            <p id="ekklesia-verify-error" role="alert" style={authStyles.error}>
              {errorMessage}
            </p>
          ) : undefined}
          <button
            data-testid="verification-resend"
            disabled={pending}
            style={authStyles.button}
            type="submit"
          >
            {pending ? "Sending…" : "Send a new verification link"}
          </button>
        </form>
      )}
      <button
        data-testid="verification-return-to-sign-in"
        onClick={props.onReturnToSignIn}
        style={authStyles.secondaryAction}
        type="button"
      >
        Back to sign in
      </button>
    </AuthCard>
  );
}

export interface VerificationResultProps {
  readonly outcome:
    | { readonly kind: "verified" }
    | { readonly kind: "failed"; readonly expired: boolean };
  readonly onReturnToSignIn: () => void;
  /** The church's name and logo, shown above the heading whenever set (ADR 0102 §9). */
  readonly identity?: AuthIdentity | undefined;
}

/**
 * Where an emailed verification link lands.
 *
 * The identity system has already acted by the time this renders — it verified the address and
 * redirected here, or refused and redirected here with a reason. Nothing on this screen is
 * authenticated: following a link deliberately does not mint a session (ADR 0038), so the only
 * offer is to go and sign in.
 */
export function VerificationResult(props: VerificationResultProps): ReactElement {
  if (props.outcome.kind === "verified") {
    return (
      <AuthCard
        identity={props.identity}
        heading="Email verified"
        headingId="ekklesia-verified-heading"
        testId="host-verification-succeeded"
      >
        <p style={authStyles.introduction}>This address is confirmed. Sign in to continue.</p>
        <button
          data-testid="verified-continue"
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
      heading={props.outcome.expired ? "This link has expired" : "This link is not valid"}
      headingId="ekklesia-verify-failed-heading"
      testId="host-verification-failed"
    >
      <p style={authStyles.introduction}>
        {props.outcome.expired
          ? "Verification links last one hour. Sign in with your password and we will send a new one."
          : "This verification link could not be used. Sign in with your password and we will send a new one."}
      </p>
      <button
        data-testid="verification-failed-continue"
        onClick={props.onReturnToSignIn}
        style={authStyles.button}
        type="button"
      >
        Go to sign in
      </button>
    </AuthCard>
  );
}

export interface ResetLinkInvalidProps {
  readonly onReturnToSignIn: () => void;
  /** The church's name and logo, shown above the heading whenever set (ADR 0102 §9). */
  readonly identity?: AuthIdentity | undefined;
}

/** Where an expired or malformed password-reset link lands. It offers the recovery form again
 * rather than a dead end, and says nothing about whether an account exists. */
export function ResetLinkInvalid(props: ResetLinkInvalidProps): ReactElement {
  return (
    <AuthCard
      identity={props.identity}
      heading="This reset link is not valid"
      headingId="ekklesia-reset-invalid-heading"
      testId="host-reset-link-invalid"
    >
      <p style={authStyles.introduction}>
        Password reset links last one hour and can be used once. Request a new one from the sign-in
        page.
      </p>
      <button
        data-testid="reset-invalid-continue"
        onClick={props.onReturnToSignIn}
        style={authStyles.button}
        type="button"
      >
        Go to sign in
      </button>
    </AuthCard>
  );
}
