import {
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  useEffect,
  useRef,
  useState,
} from "react";
import { HostAuthError, type HostSignInCredentials } from "../auth-protocol.js";
import { AuthCard, type AuthIdentity, authStyles } from "./AuthCard.js";

export interface LoginFormProps {
  readonly onAuthenticate: (
    credentials: HostSignInCredentials,
    signal: AbortSignal,
  ) => Promise<void>;
  /** Opens the host-owned password-recovery screen. */
  readonly onForgotPassword: () => void;
  /**
   * Called when the credentials were correct but the address is unverified, so the shell can offer
   * verification instead of an error. The address is passed through because the person just typed
   * it — it is never learned from a response.
   */
  readonly onEmailNotVerified: (email: string) => void;
  /** The church's name and logo: "Sign in to <name>", or "Sign in" when none is set. */
  readonly identity?: AuthIdentity | undefined;
}

/** Host-owned email/password sign-in. Modules never render or call this component. */
export function LoginForm(props: LoginFormProps): ReactElement {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
  const pendingRef = useRef(false);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const attemptRef = useRef<AbortController | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    // React development effect replay cleans up and sets up the same mounted component again.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      attemptRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (errorMessage && !pending) {
      passwordRef.current?.focus();
    }
  }, [errorMessage, pending]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    // The ref closes the same-tick gap before React commits `pending`, while the disabled button
    // covers ordinary button and keyboard interaction after that commit.
    if (pendingRef.current) {
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setErrorMessage(undefined);
    const attempt = new AbortController();
    attemptRef.current = attempt;
    try {
      // Capture the submitted value for this one request, then remove it from React state and the
      // DOM as soon as the credential callback has begun. Principal/navigation resolution may take
      // much longer than the POST and must not keep the password resident in the form meanwhile.
      const authentication = props.onAuthenticate({ email, password }, attempt.signal);
      setPassword("");
      await authentication;
    } catch (error) {
      if (attempt.signal.aborted || !mountedRef.current) {
        return;
      }
      if (error instanceof HostAuthError && error.code === "AUTH_EMAIL_NOT_VERIFIED") {
        // Not an error state on this form: the password was right, and the next thing the person
        // needs is a verification link rather than a red message under a password box.
        props.onEmailNotVerified(email);
        return;
      }
      setErrorMessage(
        error instanceof HostAuthError ? error.message : "Unable to sign in right now.",
      );
    } finally {
      if (attemptRef.current === attempt) {
        attemptRef.current = undefined;
        pendingRef.current = false;
        if (mountedRef.current) {
          setPending(false);
        }
      }
    }
  };

  const submitOnEnter = (event: KeyboardEvent<HTMLFormElement>): void => {
    if (
      event.key !== "Enter" ||
      event.defaultPrevented ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      !(event.target instanceof HTMLInputElement)
    ) {
      return;
    }
    // Browsers implicitly submit a form from these fields. Calling requestSubmit explicitly keeps
    // that keyboard contract testable in DOM implementations that do not emulate the default key
    // action, while still using native constraint validation and the single onSubmit path.
    event.preventDefault();
    event.currentTarget.requestSubmit();
  };

  return (
    <AuthCard
      heading={props.identity?.name ? `Sign in to ${props.identity.name}` : "Sign in"}
      headingId="ekklesia-login-heading"
      identity={props.identity}
      nameInHeading
      testId="host-login"
    >
      <p style={authStyles.introduction}>Use your existing account.</p>
      <form aria-busy={pending} onKeyDown={submitOnEnter} onSubmit={submit} style={authStyles.form}>
        <label style={authStyles.field}>
          <span style={authStyles.label}>Email</span>
          <input
            autoComplete="username"
            data-testid="login-email"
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
        <label style={authStyles.field}>
          <span style={authStyles.label}>Password</span>
          <input
            aria-describedby={errorMessage ? "ekklesia-login-error" : undefined}
            autoComplete="current-password"
            data-testid="login-password"
            disabled={pending}
            name="password"
            onChange={(event) => setPassword(event.currentTarget.value)}
            ref={passwordRef}
            required
            style={authStyles.input}
            type="password"
            value={password}
          />
        </label>
        {errorMessage ? (
          <p id="ekklesia-login-error" role="alert" style={authStyles.error}>
            {errorMessage}
          </p>
        ) : undefined}
        <button disabled={pending} style={authStyles.button} type="submit">
          {pending ? "Signing in…" : "Sign in"}
        </button>
        <button
          data-testid="login-forgot-password"
          disabled={pending}
          onClick={props.onForgotPassword}
          style={authStyles.secondaryAction}
          type="button"
        >
          Forgot password?
        </button>
      </form>
    </AuthCard>
  );
}
