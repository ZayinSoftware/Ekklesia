import { InlineNotice } from "@ekklesia/ui";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AccessFailure,
  explainOwnAccess,
  HostAccessError,
  isAbort,
  isPermissionId,
} from "../access-protocol.js";
import type {
  DashboardSettings,
  DashboardSettingsAccess,
  EkklesiaHostConfig,
} from "../host-protocol.js";
import { failureDetails, isolate, type RefusalSubject, refusalText } from "./access-copy.js";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import { opensPermissionReview } from "./settings-catalog.js";

/**
 * What every access page shares (ADR 0097, task 19b): who is viewing, what the Settings response
 * lets them use, the clock and time zone ends are read in, and the one piece of session memory these
 * pages keep.
 */

/**
 * An Account found by Find an Account, remembered **only in this page's memory** while the viewer
 * stays in Roles & Access (ADR 0097 §4, design §3.5, §8 P1): the address they typed, to name it by
 * when they may not read names, and the status the lookup answered. Never in the URL, history state,
 * storage, a log, or telemetry. It is dropped when the viewer leaves Roles & Access, signs out, or
 * another Account signs in (the provider is keyed by the viewer), and a reload forgets it.
 */
export interface FoundAccount {
  readonly typed: string;
  readonly status: "active" | "deactivated";
}

export interface FoundAccounts {
  get(accountId: string): FoundAccount | undefined;
  remember(accountId: string, found: FoundAccount): void;
}

export interface AccessEnvironment {
  readonly config: EkklesiaHostConfig;
  readonly history: HostHistory;
  readonly settings: DashboardSettings;
  /** The signed-in Account's id: what keys the session memory, never shown. */
  readonly viewerId: string;
  readonly now: () => Date;
  /** Milliseconds on a clock that only moves forward, for a rate limit's wait (`retry-wait.tsx`):
   * `performance.now()` in a browser. */
  readonly monotonic: () => number;
  readonly timeZone: string;
  readonly locale?: string;
  /** A running module's name, from the navigation. */
  readonly moduleName: (moduleId: string) => string | undefined;
  readonly found: FoundAccounts;
}

const AccessContext = createContext<AccessEnvironment | undefined>(undefined);

/**
 * One access page's environment. Its caller keys it by the page, so each page visit has its own
 * denial descriptions (`DenialScope`): a named permission is described at most once per visit.
 */
export function AccessEnvironmentProvider(props: {
  readonly value: AccessEnvironment;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <AccessContext.Provider value={props.value}>
      <DenialScope config={props.value.config}>{props.children}</DenialScope>
    </AccessContext.Provider>
  );
}

export function useAccessEnvironment(): AccessEnvironment {
  const environment = useContext(AccessContext);
  if (environment === undefined) {
    throw new Error("The access pages need their environment.");
  }
  return environment;
}

export function useAccessFlags(): DashboardSettingsAccess {
  return useAccessEnvironment().settings.access;
}

/** The session memory of found Accounts, held by the shell while Roles & Access is open, for one
 * viewer: cleared on leaving Roles & Access, and whenever the signed-in Account changes. */
export function useFoundAccounts(active: boolean, viewerId: string | undefined): FoundAccounts {
  // A new viewer, or leaving Roles & Access, replaces the memory during the very render that sees the
  // change, so not even one render can name an Account by an address another viewer typed.
  const key = active && viewerId !== undefined ? `in|${viewerId}` : "out";
  const [memory, setMemory] = useState(() => ({ key, map: new Map<string, FoundAccount>() }));
  let current = memory;
  if (memory.key !== key) {
    current = { key, map: new Map<string, FoundAccount>() };
    setMemory(current);
  }
  const { map } = current;
  return useMemo(
    () => ({
      get: (accountId: string) => (key === "out" ? undefined : map.get(accountId)),
      remember: (accountId: string, found: FoundAccount) => {
        if (key !== "out") {
          map.set(accountId, found);
        }
      },
    }),
    [key, map],
  );
}

/** The viewer's own time zone. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

// ----- Reading -----------------------------------------------------------------------------------

export type Loadable<T> =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: T }
  | { readonly kind: "failed"; readonly failure: AccessFailure };

export function failureOf(error: unknown): AccessFailure {
  return error instanceof HostAccessError
    ? error.failure
    : { code: "HOST_REQUEST_FAILED", status: 0 };
}

/**
 * One read, run when `key` changes (or on `reload()`), never by itself again. A newer read cancels
 * the older, and an answer that arrives after the page moved on is dropped, so a stale or
 * out-of-order answer can never replace a newer one. `key` undefined reads nothing.
 */
export function useLoad<T>(
  key: string | undefined,
  load: (signal: AbortSignal) => Promise<T>,
): { readonly state: Loadable<T>; readonly reload: () => void } {
  const [state, setState] = useState<Loadable<T>>({ kind: key === undefined ? "idle" : "loading" });
  const [attempt, setAttempt] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    void attempt;
    if (key === undefined) {
      setState({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    setState({ kind: "loading" });
    loadRef.current(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) {
          setState({ kind: "ready", value });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted && !isAbort(error)) {
          setState({ failure: failureOf(error), kind: "failed" });
        }
      },
    );
    return () => controller.abort();
  }, [attempt, key]);
  const reload = useCallback(() => setAttempt((current) => current + 1), []);
  return { reload, state };
}

/**
 * A deliberate action's request (a Find, a change, an inspection): run only by `run`, from a click
 * or a submit, never from an effect. A newer run cancels the older one, and unmounting cancels
 * whatever is in flight, so its answer reaches nothing.
 */
export function useAction(): {
  readonly run: <T>(
    work: (signal: AbortSignal) => Promise<T>,
  ) => Promise<
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly failure: AccessFailure }
    | undefined
  >;
  readonly cancel: () => void;
} {
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  const run = useCallback(async <T,>(work: (signal: AbortSignal) => Promise<T>) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    try {
      const value = await work(controller.signal);
      return controller.signal.aborted ? undefined : { ok: true as const, value };
    } catch (error) {
      if (controller.signal.aborted || isAbort(error)) {
        return undefined;
      }
      return { failure: failureOf(error), ok: false as const };
    }
  }, []);
  const cancel = useCallback(() => current.current?.abort(), []);
  return { cancel, run };
}

/**
 * A deliberate question whose answer only counts while it is still the one asked (an inspector's
 * Check, Can I…?): `run` from a click, `cancel` when the question changes. A newer run, or a cancel,
 * abandons the older one: its answer is dropped, and it can never clear the busy state of the request
 * that replaced it. Nothing is ever asked by itself.
 */
export function useLatestRequest(): {
  readonly busy: boolean;
  readonly run: <T>(
    work: (signal: AbortSignal) => Promise<T>,
  ) => Promise<
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly failure: AccessFailure }
    | undefined
  >;
  readonly cancel: () => void;
} {
  const action = useAction();
  const latest = useRef(0);
  const [busy, setBusy] = useState(false);
  const { run: runAction, cancel: cancelAction } = action;
  const run = useCallback(
    async <T,>(work: (signal: AbortSignal) => Promise<T>) => {
      latest.current += 1;
      const mine = latest.current;
      setBusy(true);
      const result = await runAction(work);
      if (mine !== latest.current) {
        return undefined;
      }
      setBusy(false);
      return result;
    },
    [runAction],
  );
  const cancel = useCallback(() => {
    latest.current += 1;
    cancelAction();
    setBusy(false);
  }, [cancelAction]);
  return { busy, cancel, run };
}

// ----- A denial's permission (ADR 0097 §10, design §3.16) -----------------------------------------

type DenialDescription = "pending" | "generic" | { readonly description: string };

interface DenialDescriptions {
  /** What is known of the permission now, without asking. */
  readonly describe: (permission: string) => DenialDescription;
  /** Asks for the permission's description unless it was already asked for during this visit. */
  readonly request: (permission: string) => void;
}

const DenialContext = createContext<DenialDescriptions | undefined>(undefined);

/**
 * The description of the permission a route-level denial named, from the viewer's **own**
 * explanation (`/api/v1/account/access/explain?permission=`, unrecorded), asked **at most once per
 * permission during one page visit**, however many panels or dialogs show that denial. Anything that
 * goes wrong is the generic copy, and is never explained, retried, or asked again: an explanation's
 * own failure never sends another request.
 */
function useDenialDescriptions(config: EkklesiaHostConfig): DenialDescriptions {
  const [known, setKnown] = useState<ReadonlyMap<string, DenialDescription>>(new Map());
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const request = useCallback(
    (permission: string) => {
      if (!isPermissionId(permission) || asked.current.has(permission)) {
        return;
      }
      asked.current.add(permission);
      const settle = (value: DenialDescription) => {
        if (mounted.current) {
          setKnown((previous) => new Map(previous).set(permission, value));
        }
      };
      explainOwnAccess(config, permission, undefined).then(
        (explanation) =>
          settle(
            explanation.description === null || explanation.description.trim() === ""
              ? "generic"
              : { description: explanation.description },
          ),
        () => settle("generic"),
      );
    },
    [config],
  );
  return useMemo(
    () => ({
      describe: (permission: string) =>
        known.get(permission) ?? (isPermissionId(permission) ? "pending" : "generic"),
      request,
    }),
    [known, request],
  );
}

function DenialScope(props: {
  readonly config: EkklesiaHostConfig;
  readonly children: ReactNode;
}): ReactElement {
  const denials = useDenialDescriptions(props.config);
  return <DenialContext.Provider value={denials}>{props.children}</DenialContext.Provider>;
}

/** The refusals that a permission waits for review (ADR 0091 §5): each names it, when it can. */
const SUSPENDED_CODES: ReadonlySet<string> = new Set([
  "ROLE_PERMISSION_NOT_ACTIVE",
  "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
]);

/** Whether a refusal says a permission waits for review, so it can't be given now. */
export function suspendedRefusal(failure: AccessFailure): boolean {
  return SUSPENDED_CODES.has(failure.code);
}

/** "edit roles" from "Edit roles", for "You don't have permission to «edit roles»". */
function asAction(description: string): string {
  const trimmed = description.trim().replace(/\.$/u, "");
  return `${trimmed[0]?.toLowerCase() ?? ""}${trimmed.slice(1)}`;
}

/**
 * A refusal or failure, in the panel or dialog where it happened (design §3.12): the plain message,
 * what to do, and the technical code under Details. A denial naming a permission is phrased once its
 * description resolves; otherwise, and until then, the generic message.
 */
export function FailureNotice(props: {
  readonly failure: AccessFailure;
  readonly subject?: RefusalSubject;
  readonly title?: string;
  readonly tone?: "danger" | "warning";
  readonly children?: ReactNode;
  readonly testId?: string;
}): ReactElement {
  const environment = useContext(AccessContext);
  const denials = useContext(DenialContext);
  const { failure } = props;
  const named =
    failure.code === "AUTHORIZATION_DENIED" && failure.permission !== undefined
      ? failure.permission
      : undefined;
  useEffect(() => {
    if (named !== undefined) {
      denials?.request(named);
    }
  }, [denials, named]);
  const denial = named === undefined || denials === undefined ? undefined : denials.describe(named);
  const message =
    denial !== undefined && typeof denial === "object"
      ? `You don't have permission to ${isolate(asAction(denial.description))}. Ask someone who manages access.`
      : refusalText(failure, props.subject);
  return (
    <InlineNotice
      tone={props.tone ?? "danger"}
      {...(props.title === undefined ? {} : { title: props.title })}
    >
      <span data-testid={props.testId ?? "access-failure"} role="status">
        {message}
      </span>
      {denial !== undefined && typeof denial === "object" && environment !== undefined ? (
        <>
          {" "}
          <DashboardLink
            className="ek-shell-access-link"
            data-testid="access-failure-your-access"
            history={environment.history}
            style={{ textDecoration: "underline" }}
            to={{ kind: "account-section", section: "access" }}
            variant="text"
          >
            See your access
          </DashboardLink>
        </>
      ) : undefined}
      {environment !== undefined &&
      suspendedRefusal(failure) &&
      opensPermissionReview(environment.settings) ? (
        // A permission waiting for review can't be given now (design §3.12, §9): its message stays,
        // and a viewer who may review it gets the way to its review. Nobody else does.
        <>
          {" "}
          <DashboardLink
            className="ek-shell-access-link"
            data-testid="access-failure-review"
            history={environment.history}
            style={{ textDecoration: "underline" }}
            to={
              failure.permission === undefined
                ? { kind: "access-review" }
                : { kind: "access-review-item", permissionId: failure.permission }
            }
            variant="text"
          >
            Open the review
          </DashboardLink>
        </>
      ) : undefined}
      {props.children}
      <details className="ek-shell-access-details">
        <summary>Details</summary>
        <pre className="ek-shell-access-details__text">{failureDetails(failure)}</pre>
      </details>
    </InlineNotice>
  );
}

/**
 * "Open the review", for a permission that waits for review (ADR 0097 design §9): its own review when
 * it is itself switched off or waiting, otherwise Permission review. Only for a viewer who may review
 * (`opensPermissionReview`); nothing for anyone else, and nothing is asked for.
 */
export function ReviewLink(props: {
  readonly target: ReviewTarget | undefined;
  readonly testId?: string;
}): ReactElement | null {
  const environment = useContext(AccessContext);
  if (
    props.target === undefined ||
    environment === undefined ||
    !opensPermissionReview(environment.settings)
  ) {
    return null;
  }
  return (
    <DashboardLink
      className="ek-shell-access-link"
      data-testid={props.testId ?? "access-review-link"}
      history={environment.history}
      style={{ textDecoration: "underline" }}
      to={
        props.target.kind === "item"
          ? { kind: "access-review-item", permissionId: props.target.permission }
          : { kind: "access-review" }
      }
      variant="text"
    >
      Open the review
    </DashboardLink>
  );
}

/** Where a permission's review is, for one that waits: its own, or the list. */
export type ReviewTarget =
  | { readonly kind: "item"; readonly permission: string }
  | { readonly kind: "list" };

/**
 * The review an effective-access answer points to: the permission's own when the evaluator says it
 * is switched off or waiting (`dormant`, `pending-review`); the list when it would apply again once a
 * permission is restored (`permission-suspended`); otherwise none.
 */
export function reviewTargetOf(access: {
  readonly permission: string;
  readonly outcome: string;
  readonly allowed: boolean;
  readonly nearMisses: readonly { readonly why: string }[];
}): ReviewTarget | undefined {
  if (!access.allowed && (access.outcome === "dormant" || access.outcome === "pending-review")) {
    return isPermissionId(access.permission)
      ? { kind: "item", permission: access.permission }
      : { kind: "list" };
  }
  return access.nearMisses.some((nearMiss) => nearMiss.why === "permission-suspended")
    ? { kind: "list" }
    : undefined;
}
