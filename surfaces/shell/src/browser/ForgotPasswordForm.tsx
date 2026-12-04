import { type ReactElement, useState } from "react";
import { AuthCard, authStyles, useSingleSubmission } from "./AuthCard.js";

export interface ForgotPasswordFormProps {
  /** Resolves for every syntactically valid address. See `requestPasswordReset`. */
  readonly onRequestReset: (email: string, signal: AbortSignal) => Promise<void>;
  readonly onReturnToSignIn: () => void;
}

/**
 * The host-owned "forgot password" screen.
 *
 * Its completion state is deliberately the same sentence for every address. The form does not know,
 * and cannot be made to reveal, whether an account exists — the server answers identically, this
 * component renders identically, and a delivery failure reaches the operator out of band rather than
 * the person at the keyboard (ADR 0038).
 */
export function ForgotPasswordForm(props: ForgotPasswordFormProps): ReactElement {
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const { errorMessage, pending, submit } = useSingleSubmission(
    "Unable to send a reset email right now.",
  );

  if (submitted) {
    return (
      <AuthCard
        heading="Check your email"
        headingId="ekklesia-forgot-sent-heading"
        testId="host-forgot-password-sent"
      >
        <p style={authStyles.introduction}>
          If an Ekklesia account exists for that address, a message with a link to choose a new
          password is on its way. The link expires in one hour.
        </p>
        <button
          data-testid="forgot-return-to-sign-in"
          onClick={props.onReturnToSignIn}
          style={authStyles.button}
          type="button"
        >
          Back to sign in
        </button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      heading="Reset your password"
      headingId="ekklesia-forgot-heading"
      testId="host-forgot-password"
    >
      <p style={authStyles.introduction}>
        Enter the email address for your Ekklesia account and we will send a link to choose a new
        password.
      </p>
      <form
        aria-busy={pending}
        onSubmit={(event) =>
          void submit(event, async (signal) => {
            await props.onRequestReset(email, signal);
            setSubmitted(true);
          })
        }
        style={authStyles.form}
      >
        <label style={authStyles.field}>
          <span style={authStyles.label}>Email</span>
          <input
            aria-describedby={errorMessage ? "ekklesia-forgot-error" : undefined}
            autoComplete="username"
            data-testid="forgot-email"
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
          <p id="ekklesia-forgot-error" role="alert" style={authStyles.error}>
            {errorMessage}
          </p>
        ) : undefined}
        <button disabled={pending} style={authStyles.button} type="submit">
          {pending ? "Sending…" : "Send reset link"}
        </button>
        <button
          data-testid="forgot-cancel"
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
