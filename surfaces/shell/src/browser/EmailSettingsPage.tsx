import {
  Badge,
  Button,
  Checkbox,
  ConfirmationDialog,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
  Panel,
  Select,
  TextInput,
} from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  discardInstallationMailChange,
  HostMailError,
  type InstallationMail,
  type InstallationMailSettings,
  type MailFailure,
  type MailPasswordChange,
  type MailSecurity,
  type MailSecurityChoice,
  type MailTestOutcome,
  readInstallationMail,
  removeInstallationMail,
  saveInstallationMail,
  sendInstallationMailTest,
} from "../mail-protocol.js";

/**
 * Settings → Email (ADR 0107, slice S5c): how this installation sends email — account verification,
 * password resets, and invitations — and a test message to check it. The platform owner's alone:
 * Settings lists it for nobody else, and every route behind it refuses anyone else.
 *
 * - **Set up on the server** (D4): the server's own settings win. They are shown, never as a form,
 *   and the test message still works.
 * - **Set up here:** one form, saved against the revision it was read at, so two people can't
 *   overwrite each other unseen. The password is write-only: the page is told only whether one is
 *   saved, and a save keeps it, clears it, or replaces it.
 * - **Off for a reason:** a change still being finished (the page checks again on its own), one that
 *   couldn't be finished (the owner may discard it), settings that couldn't be confirmed after a
 *   restore (the owner reviews and saves them), and the server's mail folder not prepared or unsafe.
 * - **The test message** goes to the owner's own address, at most 3 an hour. Its result says whether
 *   the mail server **accepted** it, which is not the same as arriving: the page never says
 *   "delivered" (ADR 0107 §5).
 *
 * Plain words throughout: no codes, paths, or protocol terms beyond the ones an email provider's own
 * instructions use (server, port, STARTTLS, SSL/TLS).
 */

export interface EmailSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  readonly back: PageHeaderBack;
  /** How soon to check again while a change is being finished. */
  readonly pollMs?: number;
}

type ViewState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: InstallationMail }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

/** What the page last told the owner, after an action of theirs. */
type Outcome =
  | { readonly kind: "saved" }
  | { readonly kind: "removed" }
  | { readonly kind: "discarded" }
  | { readonly kind: "failed"; readonly copy: FailureCopy };

interface FailureCopy {
  readonly title: string;
  readonly text: string;
}

const SECURITY_LABEL: Readonly<Record<MailSecurity, string>> = Object.freeze({
  "implicit-tls": "Secure from the start (SSL/TLS)",
  plaintext: "Not secured (for testing only)",
  starttls: "Secure after connecting (STARTTLS)",
});

/** The port each mode usually uses, which the form offers until the owner types another. */
const USUAL_PORT: Readonly<Record<MailSecurityChoice, string>> = Object.freeze({
  "implicit-tls": "465",
  starttls: "587",
});

function failureOf(error: unknown): MailFailure {
  return error instanceof HostMailError
    ? error.failure
    : { code: "HOST_REQUEST_FAILED", status: 0 };
}

const NOT_DURABLE: FailureCopy = Object.freeze({
  text: "The database isn't set up to save changes safely, so email settings can't be changed or tested. Whoever manages the server can find this in its health check.",
  title: "Nothing was changed",
});

/**
 * How a refused save, removal, or discard reads, and whether the page should read the settings
 * again because what it shows is no longer current.
 */
function actionFailure(failure: MailFailure): FailureCopy & { readonly reload: boolean } {
  switch (failure.code) {
    case "MAIL_REVISION_STALE":
      return {
        reload: true,
        text: "Someone changed these settings since you opened this page, so yours weren't saved. The page now shows the current settings: check them and try again.",
        title: "The settings changed",
      };
    case "MAIL_CHANGE_PENDING":
      return {
        reload: true,
        text: "Another change is still being finished, so this one wasn't saved. Try again in a moment.",
        title: "Another change is in progress",
      };
    case "MAIL_CHANGE_UNRESOLVED":
      return {
        reload: true,
        text: "It isn't certain whether the change was saved, so email is off until it's sorted out. See below.",
        title: "The change couldn't be confirmed",
      };
    case "MAIL_CHANGE_ABANDONED":
      return {
        reload: true,
        text: "The change couldn't be recorded, so nothing changed. Try again in a moment.",
        title: "Nothing was changed",
      };
    case "MAIL_AUDIT_NOT_DURABLE":
      return { ...NOT_DURABLE, reload: false };
    case "MAIL_DIRECTORY_NOT_READY":
    case "MAIL_MANAGED_ON_SERVER":
    case "MAIL_DASHBOARD_UNAVAILABLE":
    case "MAIL_NOTHING_TO_CLEAR":
    case "MAIL_CHANGE_NOT_UNRESOLVED":
    case "MAIL_CHANGE_NOT_FOUND":
      return {
        reload: true,
        text: "The page now shows the current state. Check it and try again if you still need to.",
        title: "Nothing was changed",
      };
  }
  if (failure.status === 401) {
    return {
      reload: false,
      text: "You've been signed out. Sign in again to change these settings.",
      title: "Nothing was changed",
    };
  }
  if (failure.status === 403) {
    return {
      reload: false,
      text: "Email settings aren't available to you.",
      title: "Nothing was changed",
    };
  }
  // The server's mail folder failed a safety check (ADR 0107 §2).
  if (/^MAIL_(?:DIRECTORY|FILE)_/u.test(failure.code)) {
    return {
      reload: true,
      text: "There's a problem with the server's mail folder. Whoever manages the server can find it in its health check.",
      title: "Nothing was changed",
    };
  }
  return {
    reload: false,
    text: "The settings couldn't be saved, so nothing changed. Try again in a moment.",
    title: "Nothing was changed",
  };
}

type FieldName =
  | "host"
  | "port"
  | "security"
  | "username"
  | "password"
  | "fromAddress"
  | "fromName"
  | "heloName";

/** A refused value, named on its field. */
const FIELD_ERROR: Readonly<Record<string, readonly [FieldName, string]>> = Object.freeze({
  MAIL_FROM_ADDRESS_INVALID: [
    "fromAddress",
    "Enter a full email address, like office@example.org.",
  ],
  MAIL_FROM_ADDRESS_MISSING: ["fromAddress", "Enter the address email comes from."],
  MAIL_FROM_NAME_INVALID: [
    "fromName",
    "Use at most 128 characters, with no quotation marks or backslashes.",
  ],
  MAIL_HELO_NAME_INVALID: [
    "heloName",
    "Enter a full server name, like mail.example.org, or leave this empty.",
  ],
  MAIL_HOST_INVALID: [
    "host",
    "Enter just the server's name, like smtp.example.org, without https:// or a port.",
  ],
  MAIL_PASSWORD_MISSING: ["password", "Enter the password that goes with the username."],
  MAIL_PASSWORD_WITHOUT_USERNAME: ["username", "Enter the username that goes with the password."],
  MAIL_PORT_INVALID: ["port", "Enter a port number from 1 to 65535."],
  MAIL_SECURITY_INSECURE_IN_PRODUCTION: ["security", "Choose how the connection is secured."],
  MAIL_SECURITY_INVALID: ["security", "Choose how the connection is secured."],
  MAIL_USERNAME_WITHOUT_PASSWORD: ["password", "Enter the password that goes with the username."],
});

/** How the test message's answer reads. `accepted` is never "delivered" (ADR 0107 §5). */
function testOutcomeCopy(outcome: MailTestOutcome): FailureCopy & {
  readonly tone: "success" | "warning" | "danger" | "info";
} {
  switch (outcome.result) {
    case "accepted":
      return {
        text: "Check your inbox for it. It can take a few minutes, and it may be in spam or junk. Accepted means your mail server took it, not that it has arrived.",
        title: "The mail server accepted the test message",
        tone: "success",
      };
    case "rejected":
      return outcome.code === "MAIL_RECIPIENT_INVALID"
        ? {
            text: "The mail server refused your own email address. Check it in your account, then try again.",
            title: "The mail server refused the test message",
            tone: "danger",
          }
        : {
            text: "Check the sender address, username, and password, then try again.",
            title: "The mail server refused the test message",
            tone: "danger",
          };
    case "not-sent":
      if (outcome.code === "MAIL_SETTINGS_CHANGED") {
        return {
          text: "The settings changed just before it was sent, so nothing was sent. Try again.",
          title: "Nothing was sent",
          tone: "info",
        };
      }
      if (outcome.code === "MAIL_NOT_CONFIGURED" || outcome.code === "MAIL_MESSAGE_INVALID") {
        return {
          text: "Email isn't ready to send right now, so nothing was sent.",
          title: "Nothing was sent",
          tone: "warning",
        };
      }
      return {
        text: "The mail server couldn't be reached. Check the mail server, port, and security. For safety, a server on this installation's own internal network can't be used.",
        title: "Nothing was sent",
        tone: "danger",
      };
    case "unknown":
      return {
        text: "The connection to the mail server ended before it answered. Check your inbox before sending another.",
        title: "It isn't known whether the test message was sent",
        tone: "warning",
      };
  }
}

/** How a refused test message reads: nothing was sent in any of these. */
function testFailureCopy(failure: MailFailure): FailureCopy {
  if (failure.code === "MAIL_TEST_RATE_LIMITED") {
    const minutes =
      failure.retryAfterSeconds === undefined
        ? undefined
        : Math.max(1, Math.ceil(failure.retryAfterSeconds / 60));
    return {
      text:
        minutes === undefined
          ? "Up to 3 can be sent an hour. Try again later."
          : `Up to 3 can be sent an hour. Try again in ${minutes === 1 ? "about a minute" : `about ${minutes} minutes`}.`,
      title: "You've sent 3 test messages in the last hour",
    };
  }
  if (failure.code === "MAIL_TEST_RECIPIENT_UNVERIFIED") {
    return {
      text: "Your own email address isn't verified yet, so there's nowhere to send the test. Verify it from your account, then try again.",
      title: "Nothing was sent",
    };
  }
  if (failure.code === "MAIL_NOT_CONFIGURED") {
    return { text: "Email isn't ready to send right now.", title: "Nothing was sent" };
  }
  if (failure.code === "MAIL_AUDIT_NOT_DURABLE") {
    return { ...NOT_DURABLE, title: "Nothing was sent" };
  }
  return {
    text:
      failure.status === 401
        ? "You've been signed out. Sign in again to send a test message."
        : "Try again in a moment.",
    title: "Nothing was sent",
  };
}

/** The server's settings as a list of facts, shown instead of a form. Without a sender name of
 * their own, they send with the address alone: the church's name is Dashboard mail's fallback only. */
function SettingsFacts(props: { readonly settings: InstallationMailSettings }): ReactElement {
  const { settings } = props;
  const rows: readonly (readonly [string, string, string])[] = [
    ["host", "Mail server", settings.host],
    ["port", "Port", String(settings.port)],
    ["security", "Security", SECURITY_LABEL[settings.security]],
    ["username", "Username", settings.username ?? "None"],
    ["password", "Password", settings.passwordSet ? "Saved" : "None"],
    ["from-address", "Sender address", settings.fromAddress],
    ["from-name", "Sender name", settings.fromName ?? "None"],
    ["helo-name", "Server greeting name", settings.heloName ?? "Automatic"],
  ];
  return (
    <dl className="ek-shell-account-facts" data-testid="mail-facts">
      {rows.map(([key, label, value]) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd data-testid={`mail-fact-${key}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface FormValues {
  readonly host: string;
  readonly port: string;
  readonly security: MailSecurityChoice;
  readonly username: string;
  readonly password: string;
  readonly clearPassword: boolean;
  readonly fromAddress: string;
  readonly fromName: string;
  readonly heloName: string;
}

function initialValues(settings: InstallationMailSettings | null): FormValues {
  const security: MailSecurityChoice =
    settings?.security === "implicit-tls" ? "implicit-tls" : "starttls";
  return {
    clearPassword: false,
    fromAddress: settings?.fromAddress ?? "",
    fromName: settings?.fromName ?? "",
    heloName: settings?.heloName ?? "",
    host: settings?.host ?? "",
    password: "",
    port: settings === null ? USUAL_PORT[security] : String(settings.port),
    security,
    username: settings?.username ?? "",
  };
}

/** Empty, or only spaces, is "not given". */
function given(value: string): string | undefined {
  return value.trim() === "" ? undefined : value.trim();
}

/**
 * The settings form. Mounted afresh for each revision it is shown (its `key`), so a save or someone
 * else's change replaces what it holds, and the password field always starts empty.
 */
function MailSettingsForm(props: {
  readonly config: EkklesiaHostConfig;
  readonly view: InstallationMail;
  readonly onSaved: (view: InstallationMail) => void;
  readonly onStale: (copy: FailureCopy) => void;
}): ReactElement {
  const { view } = props;
  const saved = view.settings;
  const [values, setValues] = useState<FormValues>(() => initialValues(saved));
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [failure, setFailure] = useState<FailureCopy | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]): void =>
    setValues((current) => ({ ...current, [key]: value }));

  const chooseSecurity = (security: MailSecurityChoice): void =>
    setValues((current) => ({
      ...current,
      // Follow the mode's usual port, unless the owner typed one of their own.
      port: current.port === USUAL_PORT[current.security] ? USUAL_PORT[security] : current.port,
      security,
    }));

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const host = given(values.host);
    const fromAddress = given(values.fromAddress);
    const port = /^\d{1,5}$/u.test(values.port.trim()) ? Number(values.port.trim()) : Number.NaN;
    const found: Partial<Record<FieldName, string>> = {};
    if (host === undefined) {
      found.host = "Enter the mail server's name, like smtp.example.org.";
    }
    if (!(port >= 1 && port <= 65535)) {
      found.port = "Enter a port number from 1 to 65535.";
    }
    if (fromAddress === undefined) {
      found.fromAddress = "Enter the address email comes from.";
    }
    if (values.clearPassword && values.password === "" && given(values.username) !== undefined) {
      found.username =
        "A username needs a password. Clear the username too, or keep the saved password.";
    }
    setFailure(undefined);
    setErrors(found);
    if (host === undefined || fromAddress === undefined || Object.keys(found).length > 0) {
      return;
    }
    const password: MailPasswordChange =
      values.password !== ""
        ? { kind: "set", value: values.password }
        : saved?.passwordSet === true && values.clearPassword
          ? { kind: "clear" }
          : { kind: "keep" };
    const username = given(values.username);
    const fromName = given(values.fromName);
    const heloName = given(values.heloName);
    setBusy(true);
    try {
      const next = await saveInstallationMail(props.config, view.revision, {
        fromAddress,
        host,
        password,
        port,
        security: values.security,
        ...(username === undefined ? {} : { username }),
        ...(fromName === undefined ? {} : { fromName }),
        ...(heloName === undefined ? {} : { heloName }),
      });
      props.onSaved(next);
    } catch (error) {
      setBusy(false);
      const refused = failureOf(error);
      const field = FIELD_ERROR[refused.code];
      if (refused.status === 400 && field !== undefined) {
        setErrors({ [field[0]]: field[1] });
        return;
      }
      const copy = actionFailure(refused);
      if (copy.reload) {
        props.onStale(copy);
        return;
      }
      setFailure(copy);
    }
  };

  const text = (
    name: FieldName,
    label: string,
    hint: ReactNode,
    options: {
      readonly autoComplete?: string;
      readonly inputMode?: "text" | "email" | "numeric";
      readonly type?: string;
      readonly value: string;
      readonly onChange: (value: string) => void;
      readonly disabled?: boolean;
    },
  ): ReactElement => (
    <Field
      {...(errors[name] === undefined ? {} : { error: errors[name] })}
      hint={hint}
      label={label}
    >
      {(control) => (
        <TextInput
          {...control}
          autoCapitalize="off"
          autoComplete={options.autoComplete ?? "off"}
          data-testid={`mail-field-${name}`}
          disabled={busy || options.disabled === true}
          inputMode={options.inputMode ?? "text"}
          onChange={(event) => options.onChange(event.target.value)}
          spellCheck={false}
          type={options.type ?? "text"}
          value={options.value}
        />
      )}
    </Field>
  );

  return (
    <form
      aria-busy={busy || undefined}
      className="ek-shell-mail-form"
      data-testid="mail-form"
      noValidate
      onSubmit={(event) => void submit(event)}
    >
      {text("host", "Mail server", "Your email provider's sending server, like smtp.example.org.", {
        onChange: (value) => set("host", value),
        value: values.host,
      })}
      <div className="ek-shell-mail-form__pair">
        <Field
          {...(errors.security === undefined ? {} : { error: errors.security })}
          hint="Your provider's instructions say which to use."
          label="Security"
        >
          {(control) => (
            <Select
              {...control}
              data-testid="mail-field-security"
              disabled={busy}
              onChange={(event) =>
                chooseSecurity(event.target.value === "implicit-tls" ? "implicit-tls" : "starttls")
              }
              value={values.security}
            >
              <option value="starttls">{SECURITY_LABEL.starttls}</option>
              <option value="implicit-tls">{SECURITY_LABEL["implicit-tls"]}</option>
            </Select>
          )}
        </Field>
        {text("port", "Port", `Usually ${USUAL_PORT[values.security]}.`, {
          inputMode: "numeric",
          onChange: (value) => set("port", value),
          value: values.port,
        })}
      </div>
      {text("username", "Username", "Leave empty if your provider doesn't need one.", {
        onChange: (value) => set("username", value),
        value: values.username,
      })}
      {text(
        "password",
        "Password",
        saved?.passwordSet === true
          ? "A password is saved. It's never shown. Leave this empty to keep it, or type a new one."
          : "It's never shown again once saved.",
        {
          // Never the browser's saved sign-in password for this site.
          autoComplete: "new-password",
          disabled: saved?.passwordSet === true && values.clearPassword,
          onChange: (value) => set("password", value),
          type: "password",
          value: values.password,
        },
      )}
      {saved?.passwordSet === true ? (
        <Checkbox
          checked={values.clearPassword}
          data-testid="mail-field-clear-password"
          disabled={busy || values.password !== ""}
          label="Remove the saved password"
          onChange={(event) => set("clearPassword", event.target.checked)}
        />
      ) : undefined}
      {text(
        "fromAddress",
        "Sender address",
        "The address email comes from, like office@example.org. Your provider must allow it.",
        {
          autoComplete: "off",
          inputMode: "email",
          onChange: (value) => set("fromAddress", value),
          value: values.fromAddress,
        },
      )}
      {text(
        "fromName",
        "Sender name",
        "Who email says it's from. Leave empty to use your church's name.",
        { onChange: (value) => set("fromName", value), value: values.fromName },
      )}
      {text("heloName", "Server greeting name", "Leave empty unless your provider asks for one.", {
        onChange: (value) => set("heloName", value),
        value: values.heloName,
      })}
      {failure === undefined ? undefined : (
        <InlineNotice title={failure.title} tone="danger">
          <span data-testid="mail-save-failure">{failure.text}</span>
        </InlineNotice>
      )}
      <div className="ek-shell-mail-actions">
        <Button data-testid="mail-save" disabled={busy} type="submit" variant="primary">
          {busy ? "Saving…" : view.status === "unconfirmed" ? "Confirm and save" : "Save"}
        </Button>
      </div>
    </form>
  );
}

/** The test message: one button, and what came of the last one. */
function MailTestPanel(props: { readonly config: EkklesiaHostConfig }): ReactElement {
  const [state, setState] = useState<
    | { readonly kind: "idle" }
    | { readonly kind: "sending" }
    | { readonly kind: "sent"; readonly outcome: MailTestOutcome }
    | { readonly kind: "refused"; readonly copy: FailureCopy }
  >({ kind: "idle" });
  const send = async (): Promise<void> => {
    setState({ kind: "sending" });
    try {
      setState({ kind: "sent", outcome: await sendInstallationMailTest(props.config) });
    } catch (error) {
      setState({ copy: testFailureCopy(failureOf(error)), kind: "refused" });
    }
  };
  const sentCopy = state.kind === "sent" ? testOutcomeCopy(state.outcome) : undefined;
  return (
    <Panel
      description="Sends a short message to your own email address, using the saved settings. Up to 3 an hour."
      title="Send a test message"
    >
      <div className="ek-shell-mail-section">
        <div className="ek-shell-mail-actions">
          <Button
            data-testid="mail-test-send"
            disabled={state.kind === "sending"}
            onClick={() => void send()}
          >
            {state.kind === "sending" ? "Sending…" : "Send test message"}
          </Button>
        </div>
        <div aria-live="polite" data-testid="mail-test-outcome">
          {sentCopy === undefined ? undefined : (
            <InlineNotice title={sentCopy.title} tone={sentCopy.tone}>
              <span data-testid={`mail-test-${state.kind === "sent" ? state.outcome.result : ""}`}>
                {sentCopy.text}
              </span>
            </InlineNotice>
          )}
          {state.kind === "refused" ? (
            <InlineNotice title={state.copy.title} tone="warning">
              <span data-testid="mail-test-refused">{state.copy.text}</span>
            </InlineNotice>
          ) : undefined}
        </div>
      </div>
    </Panel>
  );
}

/** Why Dashboard mail is off, when it is, in plain words. */
function statusNotice(view: InstallationMail): ReactElement | undefined {
  switch (view.status) {
    case "invalid":
      return (
        <InlineNotice title="Email is off" tone="warning">
          <span data-testid="mail-status-invalid">
            The saved settings can't be read. Enter them again and save to turn email back on.
          </span>
        </InlineNotice>
      );
    case "unconfirmed":
      return (
        <InlineNotice title="Email is off until you confirm these settings" tone="warning">
          <span data-testid="mail-status-unconfirmed">
            These settings weren't confirmed, which can happen after the server is restored from a
            backup. Check them and save to use them again.
          </span>
        </InlineNotice>
      );
    case "database-unavailable":
      return (
        <InlineNotice title="Email is paused" tone="warning">
          <span data-testid="mail-status-database">
            The database can't be reached, so email can't be checked or sent right now. It comes
            back on its own once the database does.
          </span>
        </InlineNotice>
      );
    default:
      return undefined;
  }
}

export function EmailSettingsPage(props: EmailSettingsPageProps): ReactElement {
  const { config } = props;
  const pollMs = props.pollMs ?? 2000;
  const [state, setState] = useState<ViewState>({ kind: "loading" });
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [removing, setRemoving] = useState<"asking" | "busy" | undefined>(undefined);
  const [discarding, setDiscarding] = useState<"asking" | "busy" | undefined>(undefined);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const focusOutcome = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const view = await readInstallationMail(config);
      setState({ kind: "ready", view });
    } catch (error) {
      setState({ kind: failureOf(error).status === 403 ? "denied" : "failed" });
    }
  }, [config]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const view = state.kind === "ready" ? state.view : undefined;
  const settling =
    view?.pending !== undefined &&
    (view.pending.state === "in-progress" ||
      view.pending.state === "waiting" ||
      view.pending.state === "unexamined");
  // A change being finished settles by itself: check again until it has.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new answer is what schedules the next check, so `view` is the trigger even though it is not read here.
  useEffect(() => {
    if (!settling) {
      return;
    }
    const timer = setTimeout(() => void refresh(), pollMs);
    return () => clearTimeout(timer);
  }, [settling, view, pollMs, refresh]);

  // The control that started an action may be gone with it, so focus lands on what happened.
  useEffect(() => {
    if (outcome !== undefined && focusOutcome.current) {
      focusOutcome.current = false;
      outcomeRef.current?.focus({ preventScroll: true });
    }
  }, [outcome]);
  const show = (next: Outcome): void => {
    focusOutcome.current = true;
    setOutcome(next);
  };

  const onSaved = (next: InstallationMail): void => {
    setState({ kind: "ready", view: next });
    show({ kind: "saved" });
  };
  const onStale = (copy: FailureCopy): void => {
    show({ copy, kind: "failed" });
    void refresh();
  };

  const remove = async (): Promise<void> => {
    if (view?.revision === null || view === undefined) {
      return;
    }
    setRemoving("busy");
    try {
      setState({ kind: "ready", view: await removeInstallationMail(config, view.revision) });
      show({ kind: "removed" });
    } catch (error) {
      const copy = actionFailure(failureOf(error));
      show({ copy, kind: "failed" });
      if (copy.reload) {
        void refresh();
      }
    }
    setRemoving(undefined);
  };

  const discard = async (): Promise<void> => {
    if (view?.pending === undefined) {
      return;
    }
    setDiscarding("busy");
    try {
      setState({
        kind: "ready",
        view: await discardInstallationMailChange(config, view.pending.changeId),
      });
      show({ kind: "discarded" });
    } catch (error) {
      const copy = actionFailure(failureOf(error));
      show({ copy, kind: "failed" });
      if (copy.reload) {
        void refresh();
      }
    }
    setDiscarding(undefined);
  };

  const stuck =
    view?.pending !== undefined &&
    (view.pending.state === "unresolved" || view.pending.state === "unreadable");
  const ready = view?.status === "ready";
  const editable =
    view !== undefined &&
    view.source === "dashboard" &&
    view.editable &&
    view.pending === undefined &&
    view.status !== "not-set-up" &&
    view.status !== "fault";

  return (
    <div className="ek-shell-mail-page" data-testid="settings-section-email">
      <PageHeader
        back={props.back}
        description="How this installation sends email, such as address verification and password resets."
        title="Email"
      />

      {outcome === undefined ? undefined : (
        <div data-testid="mail-outcome" ref={outcomeRef} tabIndex={-1}>
          {outcome.kind === "saved" ? (
            <InlineNotice title="Email settings saved" tone="success">
              <span data-testid="mail-saved">
                {ready
                  ? "Send a test message below to check them."
                  : "They're saved, but email isn't on yet. See below."}
              </span>
            </InlineNotice>
          ) : outcome.kind === "removed" ? (
            <InlineNotice title="Email settings removed" tone="info">
              <span data-testid="mail-removed">
                This installation doesn't send email until settings are saved again.
              </span>
            </InlineNotice>
          ) : outcome.kind === "discarded" ? (
            <InlineNotice title="The unfinished change was discarded" tone="info">
              <span data-testid="mail-discarded">
                {ready
                  ? "It will never be used. Email is on again with the settings below."
                  : "It will never be used. Check the settings below and save them to turn email back on."}
              </span>
            </InlineNotice>
          ) : (
            <InlineNotice title={outcome.copy.title} tone="danger">
              <span data-testid="mail-action-failure">{outcome.copy.text}</span>
            </InlineNotice>
          )}
        </div>
      )}

      {state.kind === "loading" ? <LoadingState label="Loading email settings…" /> : undefined}
      {state.kind === "denied" ? (
        <EmptyState
          description="If you need to change how email is sent, ask whoever owns this installation."
          title="Email settings aren't available to you"
        />
      ) : undefined}
      {state.kind === "failed" ? (
        <ErrorState
          actions={
            <Button
              data-testid="mail-retry"
              onClick={() => {
                setState({ kind: "loading" });
                void refresh();
              }}
            >
              Retry
            </Button>
          }
          description="Try again in a moment."
          title="The email settings could not be loaded"
        />
      ) : undefined}

      {view?.source === "none" ? (
        <div data-testid="mail-source-none">
          <EmptyState
            description="This server isn't set up for email. Whoever manages the server can turn it on, and then it's set up here."
            title="Email isn't available on this installation"
          />
        </div>
      ) : undefined}

      {view?.source === "host" && view.settings !== null ? (
        <Panel actions={<Badge tone="success">Sending email</Badge>} title="Set up on the server">
          <div className="ek-shell-mail-section" data-testid="mail-source-host">
            <p>
              Whoever manages the server set these, and they take the place of any set here. They
              can only be changed on the server.
            </p>
            <SettingsFacts settings={view.settings} />
          </div>
        </Panel>
      ) : undefined}

      {view?.source === "dashboard" ? (
        <>
          {view.status === "not-set-up" ? (
            <InlineNotice title="Email can't be set up yet" tone="warning">
              <span data-testid="mail-status-not-set-up">
                The server's mail folder hasn't been prepared. Whoever manages the server can
                prepare it, and then email is set up here.
              </span>
            </InlineNotice>
          ) : undefined}
          {view.status === "fault" || view.fault ? (
            <InlineNotice title="Email is off" tone="danger">
              <span data-testid="mail-status-fault">
                There's a problem with the server's mail folder. Whoever manages the server can find
                it in its health check.
              </span>
            </InlineNotice>
          ) : undefined}
          {settling ? (
            <InlineNotice title="A change is being finished" tone="info">
              <span data-testid="mail-status-settling">
                Email is off until it's done. This page checks again by itself.
              </span>
            </InlineNotice>
          ) : undefined}
          {stuck ? (
            <InlineNotice title="A change couldn't be finished" tone="warning">
              <div className="ek-shell-mail-section" data-testid="mail-status-unresolved">
                <p>
                  It isn't certain whether the last change to these settings was saved, so email is
                  off. Discard the change to go on: it will never be used, and you can then save the
                  settings again.
                </p>
                <div className="ek-shell-mail-actions">
                  <Button
                    data-testid="mail-discard"
                    disabled={discarding !== undefined}
                    onClick={() => setDiscarding("asking")}
                  >
                    Discard the change
                  </Button>
                </div>
              </div>
            </InlineNotice>
          ) : undefined}
          {statusNotice(view)}
          {editable ? (
            <Panel
              actions={
                ready ? (
                  <Badge tone="success">Sending email</Badge>
                ) : view.status === "not-configured" ? (
                  <Badge tone="neutral">Not set up</Badge>
                ) : (
                  <Badge tone="warning">Off</Badge>
                )
              }
              description={
                view.status === "not-configured"
                  ? "Enter the details from your email provider. Nothing is sent until you save."
                  : undefined
              }
              title={view.status === "not-configured" ? "Set up email" : "Mail server"}
            >
              <MailSettingsForm
                config={config}
                key={view.revision ?? "new"}
                onSaved={onSaved}
                onStale={onStale}
                view={view}
              />
            </Panel>
          ) : undefined}
        </>
      ) : undefined}

      {ready ? <MailTestPanel config={config} /> : undefined}

      {editable && view?.revision !== null && view?.revision !== undefined ? (
        <Panel title="Remove email settings">
          <div className="ek-shell-mail-section">
            <p>
              This installation stops sending email, including address verification and password
              resets, until settings are saved again.
            </p>
            <div className="ek-shell-mail-actions">
              <Button
                data-testid="mail-remove"
                disabled={removing !== undefined}
                onClick={() => setRemoving("asking")}
                variant="danger"
              >
                Remove email settings
              </Button>
            </div>
          </div>
        </Panel>
      ) : undefined}

      <ConfirmationDialog
        busy={removing === "busy"}
        confirmLabel="Remove email settings"
        data-testid="mail-remove-dialog"
        description="This installation stops sending email, including address verification and password resets, until settings are saved again. The saved password is removed too."
        onCancel={() => setRemoving(undefined)}
        onConfirm={() => void remove()}
        open={removing !== undefined}
        title="Remove email settings?"
        tone="destructive"
      />
      <ConfirmationDialog
        busy={discarding === "busy"}
        confirmLabel="Discard the change"
        data-testid="mail-discard-dialog"
        description="The unfinished change is set aside for good and never used. Email stays off until settings are saved."
        onCancel={() => setDiscarding(undefined)}
        onConfirm={() => void discard()}
        open={discarding !== undefined}
        title="Discard the unfinished change?"
      />
    </div>
  );
}
