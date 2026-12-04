import { designToken } from "@ekklesia/design-tokens";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
  LoadingState,
  PageHeader,
  type PageHeaderBack,
  Panel,
  SelectMenu,
  TextInput,
} from "@ekklesia/ui";
import {
  type FormEvent,
  type MouseEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  approveDevicePairing,
  displaySetupUrl,
  type EkklesiaHostConfig,
  type HostDeviceSummary,
  type HostDisplayModule,
  HostProtocolError,
  listHostDevices,
  listHostDisplayModules,
  lookupDevicePairing,
  revokeHostDevice,
  setHostDisplayTarget,
} from "../host-protocol.js";
import { calendarDate, lastSeenPhrase } from "./display-time.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * Settings → Displays (ADR 0064, ADR 0065): the platform's own administration page for the screens
 * paired with this installation — how to set up a new screen, the paired displays, adding one with
 * the code its screen shows (and, optionally, which module it shows), and revoking one.
 *
 * Displays are the platform's, whatever is installed: a new screen opens the platform's own
 * `/display/setup`, so it can be paired with no module at all, and a module later shows content on a
 * display it is set to show rather than creating one.
 *
 * It is the device surface that used to sit in the sidebar, moved rather than rebuilt: the same
 * platform-owned identity, the same endpoints, and the same rules (ADR 0036). One record per
 * physical screen, named once here, never a second name kept by a module. Deliberately still small —
 * no grouping, filtering, bulk action, health, or remote control — and only reachable by someone who
 * holds `core.devices.manage`; the server refuses everyone else whatever this page shows.
 *
 * Nothing on this page takes focus by itself. The code field is focused only once the administrator
 * has chosen **Add display**, because typing the code is then plainly the next thing to do.
 */

type ListState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly devices: readonly HostDeviceSummary[] }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

/** The modules a display can be set to show, or `undefined` while unknown (loading or failed). */
type DisplayModules = readonly HostDisplayModule[] | undefined;

/**
 * Where the Add display flow is. Once a screen is found, `asked` is the module display it asked
 * from, or `undefined` for a platform display from `/display/setup`, which the administrator may set
 * to show one of the installed display modules.
 */
type PairingStep =
  | { readonly step: "code"; readonly error?: string }
  | { readonly step: "finding" }
  | { readonly step: "found"; readonly asked: string | undefined; readonly error?: string }
  | { readonly step: "approving"; readonly asked: string | undefined };

/** The "Nothing yet" choice: a platform display that shows nothing until a module is set for it. */
const NO_MODULE = "";

/** "Show on this screen": nothing yet, or one of the installed display modules. */
function targetOptions(modules: readonly HostDisplayModule[]) {
  return [
    { label: "Nothing yet", value: NO_MODULE },
    ...modules.map((module) => ({ label: module.name, value: module.moduleId })),
  ];
}

/** The module a display shows now: the one installed display module whose permission it holds. In
 * this single-target model a display's active display permission is its current target (ADR 0065). */
function currentTarget(
  device: HostDeviceSummary,
  modules: readonly HostDisplayModule[],
): HostDisplayModule | undefined {
  return modules.find((module) => device.permissions.includes(module.permissionId));
}

/** How long after it was last in touch a display still counts as online. The server records
 * last-seen at most every 15 minutes (`DEVICE_LAST_SEEN_THROTTLE_MS`), so anything finer would
 * claim more than is known. */
const ONLINE_WITHIN_MS = 30 * 60_000;

/** How long after a pairing is approved the page keeps checking for the screen to collect its
 * credential, which is when the display comes into being (ADR 0036). */
const AWAIT_PAIRED_MS = 60_000;

/** How often the page refreshes its list on its own, so status and changes made elsewhere show. */
const LIST_REFRESH_MS = 30_000;

export interface DisplaysSettingsPageProps {
  readonly config: EkklesiaHostConfig;
  /** Back to Settings, or to where a validated return target says (ADR 0063). */
  readonly back: PageHeaderBack;
  /** A module's name, from the navigation, for "a display is asking to show Signage". */
  readonly moduleName: (moduleId: string) => string | undefined;
  /** For tests: the clock "last seen" is measured against. */
  readonly now?: () => Date;
  /** For tests: how soon to check again for a display that was just approved. */
  readonly pollMs?: number;
  /** For tests: how often the list refreshes on its own (0 turns it off). */
  readonly refreshMs?: number;
}

/**
 * The "Add display" flow: the code from the screen, then the display's one name — and, for a screen
 * set up at `/display/setup`, which installed module it shows, or nothing yet — then approval.
 */
function AddDisplayDialog(props: {
  readonly config: EkklesiaHostConfig;
  readonly open: boolean;
  readonly modules: DisplayModules;
  readonly moduleName: (moduleId: string) => string | undefined;
  readonly onDismiss: () => void;
  readonly onPaired: (name: string, shows: string | undefined) => void;
}): ReactElement {
  const { config, onPaired } = props;
  const formId = useId();
  const codeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [shows, setShows] = useState<string>(NO_MODULE);
  const [pairing, setPairing] = useState<PairingStep>({ step: "code" });

  // A fresh flow every time it opens.
  useEffect(() => {
    if (props.open) {
      setCode("");
      setName("");
      setShows(NO_MODULE);
      setPairing({ step: "code" });
    }
  }, [props.open]);

  // Once the display is found, naming it is the next thing to do.
  const found = pairing.step === "found";
  useEffect(() => {
    if (found) {
      nameRef.current?.focus();
    }
  }, [found]);

  const busy = pairing.step === "finding" || pairing.step === "approving";

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (pairing.step === "code") {
      setPairing({ step: "finding" });
      try {
        const lookup = await lookupDevicePairing(config, code.trim());
        setPairing({ asked: lookup.moduleId, step: "found" });
      } catch {
        // One message for expired, consumed, mistyped, and never-existed alike.
        setPairing({
          error: "That code is not waiting for approval. Check the code on the screen.",
          step: "code",
        });
        codeRef.current?.focus();
      }
      return;
    }
    if (pairing.step === "found") {
      const displayName = name.trim();
      const asked = pairing.asked;
      // A screen that asked from a module's own display already shows that module; a platform
      // display shows what the administrator chose, if anything.
      const chosen = asked === undefined && shows !== NO_MODULE ? shows : undefined;
      setPairing({ asked, step: "approving" });
      try {
        await approveDevicePairing(config, code.trim(), displayName, chosen);
        onPaired(displayName, asked ?? chosen);
      } catch {
        setPairing({
          asked,
          error: "That display could not be approved. Its code may have expired.",
          step: "found",
        });
      }
    }
  };

  const naming = pairing.step === "found" || pairing.step === "approving";
  const asked = naming ? pairing.asked : undefined;
  const modules = props.modules;
  const error = pairing.step === "code" || pairing.step === "found" ? pairing.error : undefined;
  return (
    <Dialog
      actions={
        <>
          <Button data-testid="add-display-cancel" disabled={busy} onClick={props.onDismiss}>
            Cancel
          </Button>
          {naming ? (
            <Button
              data-testid="device-pairing-approve"
              disabled={busy || name.trim().length === 0}
              form={formId}
              type="submit"
              variant="primary"
            >
              Pair display
            </Button>
          ) : (
            <Button
              data-testid="device-pairing-lookup"
              disabled={busy || code.trim().length === 0}
              form={formId}
              type="submit"
              variant="primary"
            >
              Find display
            </Button>
          )}
        </>
      }
      data-testid="add-display-dialog"
      description={
        naming
          ? "Give it the name everyone will know it by. Every module that uses this screen shows the same name."
          : "Enter the six-digit code the new screen shows."
      }
      dismissible={!busy}
      initialFocusRef={codeRef}
      onDismiss={props.onDismiss}
      open={props.open}
      title="Add display"
    >
      <form
        id={formId}
        onSubmit={(event) => void submit(event)}
        style={{ display: "grid", gap: designToken("spacing.md") }}
      >
        <Field label="Pairing code">
          {(control) => (
            <TextInput
              {...control}
              autoComplete="off"
              data-testid="device-pairing-code-input"
              disabled={naming || busy}
              inputMode="numeric"
              maxLength={6}
              onChange={(event) => setCode(event.target.value)}
              ref={codeRef}
              value={code}
            />
          )}
        </Field>
        {naming ? (
          <>
            {asked !== undefined ? (
              <p data-testid="device-pairing-found" style={{ margin: 0 }}>
                A display is asking to show <strong>{props.moduleName(asked) ?? asked}</strong>.
              </p>
            ) : (
              <p data-testid="device-pairing-found" style={{ margin: 0 }}>
                A new screen is waiting to be paired.
              </p>
            )}
            <Field label="Display name">
              {(control) => (
                <TextInput
                  {...control}
                  autoComplete="off"
                  data-testid="device-pairing-name"
                  disabled={busy}
                  maxLength={128}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Foyer TV"
                  ref={nameRef}
                  value={name}
                />
              )}
            </Field>
            {asked === undefined && modules !== undefined && modules.length > 0 ? (
              <Field
                hint="You can change this later from the display's Change action."
                label="Show on this screen"
              >
                {(control) => (
                  <SelectMenu
                    {...control}
                    data-testid="device-pairing-shows"
                    disabled={busy}
                    onChange={setShows}
                    options={targetOptions(modules)}
                    value={shows}
                  />
                )}
              </Field>
            ) : undefined}
            {asked === undefined && modules !== undefined && modules.length === 0 ? (
              <p className="ek-shell-display-card__facts" data-testid="device-pairing-no-modules">
                No installed module shows content on screens yet. The display is paired now and
                waits, showing its name, until one is.
              </p>
            ) : undefined}
          </>
        ) : undefined}
        {error === undefined ? undefined : (
          <InlineNotice tone="danger">
            <span data-testid="device-pairing-error">{error}</span>
          </InlineNotice>
        )}
      </form>
    </Dialog>
  );
}

/** The setup address to open on a screen, with a way to copy it there. */
function SetupLink(props: { readonly url: string }): ReactElement {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="ek-shell-setup-link">
      <span className="ek-shell-setup-link__row">
        <span className="ek-shell-setup-link__url" data-testid="display-setup-url">
          {props.url}
        </span>
        <Button
          data-testid="display-setup-copy"
          onClick={(event) => {
            // The clipboard of this page's own window: the shell reads no browser global here.
            const clipboard = event.currentTarget.ownerDocument.defaultView?.navigator.clipboard;
            if (clipboard === undefined) {
              setCopy("failed");
              return;
            }
            clipboard.writeText(props.url).then(
              () => setCopy("copied"),
              () => setCopy("failed"),
            );
          }}
          size="sm"
        >
          Copy setup link
        </Button>
        <span aria-live="polite" className="ek-shell-setup-link__status">
          {copy === "copied"
            ? "Link copied."
            : copy === "failed"
              ? "This browser couldn't copy it. Select the address and copy it instead."
              : ""}
        </span>
      </span>
    </div>
  );
}

/**
 * Setting up a new screen, start to finish, in one place (ADR 0065): the platform's own setup
 * address to open on the screen, then **Add display** to enter the code it shows — so the next step
 * is always right under the one before, never back up the page. One sentence says what to do; the
 * step-by-step version is there for whoever wants it, folded away.
 *
 * It is the same whatever is installed. The address is `/display/setup` on the API origin, which
 * pairs a platform display with no module; which module it shows, if any, is a choice made when it
 * is approved.
 */
function DisplaySetupPanel(props: {
  readonly url: string;
  readonly onAdd: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  return (
    <Panel title="Set up a new screen">
      <div data-testid="display-setup" style={{ display: "grid", gap: designToken("spacing.md") }}>
        <p className="ek-shell-setup__lead">
          Open this address on the new screen, then add it with the code it shows.
        </p>
        <SetupLink url={props.url} />
        <div>
          <Button data-testid="add-display" onClick={props.onAdd} variant="primary">
            <ShellIcon name="addDisplay" size={18} />
            Add display
          </Button>
        </div>
        <details className="ek-shell-setup__more" data-testid="display-setup-steps">
          <summary className="ek-focusable">Step-by-step instructions</summary>
          <ol className="ek-shell-setup-steps">
            <li>
              On the screen, open the address above in its web browser. Opening it on this device
              only previews it.
            </li>
            <li>The screen shows a six-digit pairing code.</li>
            <li>
              Choose <strong>Add display</strong>, enter the code, and give the screen the name
              everyone will know it by. You can also choose what it shows.
            </li>
            <li>It appears under Paired displays once it's approved.</li>
          </ol>
        </details>
      </div>
    </Panel>
  );
}

/**
 * One active display: its one name, whether it is online (coarsely — see {@link ONLINE_WITHIN_MS}),
 * what it shows now, and the two things an administrator does with it — change what it shows, and
 * remove it. Removing a display revokes its credential; revoked displays are not listed: they are
 * history, not something to manage. The interface says "remove", the platform's domain "revoke".
 */
function DisplayCard(props: {
  readonly device: HostDeviceSummary;
  readonly now: Date;
  readonly modules: DisplayModules;
  readonly onChange: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onRevoke: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  const { device, now, modules } = props;
  const seen = device.lastSeenAt;
  const status =
    seen === undefined
      ? { label: "Not connected yet", tone: "neutral" as const }
      : now.getTime() - seen.getTime() <= ONLINE_WITHIN_MS
        ? { label: "Online", tone: "success" as const }
        : { label: "Offline", tone: "warning" as const };
  const target = modules === undefined ? undefined : currentTarget(device, modules);
  const facts: string[] = [];
  if (seen !== undefined) {
    facts.push(`Last seen ${lastSeenPhrase(seen, now)}`);
  }
  if (device.pairedAt !== undefined) {
    facts.push(`Paired ${calendarDate(device.pairedAt)}`);
  }
  return (
    <li className="ek-shell-display-card" data-testid={`device-${device.id}`}>
      <span aria-hidden="true" className="ek-shell-display-card__icon">
        <ShellIcon name="settingsDisplays" />
      </span>
      <div className="ek-shell-display-card__copy">
        <div className="ek-shell-display-card__title">
          <span className="ek-shell-display-card__name">{device.name}</span>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        {modules === undefined ? undefined : (
          <p className="ek-shell-display-card__showing" data-testid={`device-${device.id}-showing`}>
            Showing: <strong>{target?.name ?? "Nothing yet"}</strong>
          </p>
        )}
        {facts.length === 0 ? undefined : (
          <p className="ek-shell-display-card__facts">{facts.join(" · ")}</p>
        )}
      </div>
      <div className="ek-shell-display-card__actions">
        {modules === undefined ? undefined : (
          <Button data-testid={`device-change-${device.id}`} onClick={props.onChange} size="sm">
            Change
          </Button>
        )}
        <Button data-testid={`device-revoke-${device.id}`} onClick={props.onRevoke} size="sm">
          Remove
        </Button>
      </div>
    </li>
  );
}

/** "Change what Foyer TV shows": the one current target, nothing yet or an installed module. */
function ChangeTargetDialog(props: {
  readonly config: EkklesiaHostConfig;
  readonly device: HostDeviceSummary | undefined;
  readonly modules: readonly HostDisplayModule[];
  readonly onDismiss: () => void;
  readonly onChanged: (device: HostDeviceSummary, shows: HostDisplayModule | undefined) => void;
}): ReactElement {
  const { config, device, modules, onChanged } = props;
  const initial =
    device === undefined ? NO_MODULE : (currentTarget(device, modules)?.moduleId ?? NO_MODULE);
  const [shows, setShows] = useState<string>(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const selectRef = useRef<HTMLDivElement>(null);
  const initialFocusRef = useRef<HTMLElement | null>(null);

  // Each time it opens, it starts from what the display shows now.
  useEffect(() => {
    setShows(initial);
    setFailed(false);
    setSaving(false);
    initialFocusRef.current =
      selectRef.current?.querySelector<HTMLElement>('[role="combobox"]') ?? null;
  }, [initial]);

  const save = async (): Promise<void> => {
    if (device === undefined) {
      return;
    }
    setSaving(true);
    setFailed(false);
    try {
      await setHostDisplayTarget(config, device.id, shows === NO_MODULE ? undefined : shows);
      onChanged(
        device,
        modules.find((module) => module.moduleId === shows),
      );
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  return (
    <Dialog
      actions={
        <>
          <Button data-testid="device-change-cancel" disabled={saving} onClick={props.onDismiss}>
            Cancel
          </Button>
          <Button
            data-testid="device-change-save"
            disabled={saving || shows === initial}
            onClick={() => void save()}
            variant="primary"
          >
            Save
          </Button>
        </>
      }
      data-testid="device-change-dialog"
      description="The screen switches on its own within a minute. It stays the same display, with the same name."
      dismissible={!saving}
      initialFocusRef={initialFocusRef}
      onDismiss={props.onDismiss}
      open={device !== undefined}
      title={`Change what ${device?.name ?? "this display"} shows`}
    >
      <div ref={selectRef}>
        <Field label="Show on this screen">
          {(control) => (
            <SelectMenu
              {...control}
              data-testid="device-change-shows"
              disabled={saving}
              onChange={setShows}
              options={targetOptions(modules)}
              value={shows}
            />
          )}
        </Field>
      </div>
      {failed ? (
        <InlineNotice tone="danger">
          <span data-testid="device-change-error">
            That change could not be saved. Try again in a moment.
          </span>
        </InlineNotice>
      ) : undefined}
    </Dialog>
  );
}

/** What the page last told the administrator, after a pairing, a change, or a revocation. */
type Outcome =
  | { readonly kind: "paired"; readonly name: string; readonly shows: string | undefined }
  | { readonly kind: "changed"; readonly name: string; readonly shows: string | undefined }
  | { readonly kind: "revoked"; readonly name: string };

/**
 * A pairing approved a moment ago. The display itself comes into being only when the screen
 * collects its credential on its next poll (ADR 0036), a few seconds later, so the page checks again
 * until a display it did not have before appears — and shows a placeholder in its place meanwhile.
 */
interface Awaiting {
  readonly name: string;
  readonly known: ReadonlySet<string>;
  readonly until: number;
}

export function DisplaysSettingsPage(props: DisplaysSettingsPageProps): ReactElement {
  const { config } = props;
  const pollMs = props.pollMs ?? 1000;
  const refreshMs = props.refreshMs ?? LIST_REFRESH_MS;
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [modules, setModules] = useState<DisplayModules>(undefined);
  const [adding, setAdding] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [awaiting, setAwaiting] = useState<Awaiting | undefined>(undefined);
  /** The display whose content an administrator is changing. */
  const [changing, setChanging] = useState<HostDeviceSummary | undefined>(undefined);
  /** The display an administrator asked to revoke and has not yet confirmed. */
  const [confirming, setConfirming] = useState<HostDeviceSummary | undefined>(undefined);
  const [revoking, setRevoking] = useState(false);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const dismissConfirmation = useCallback(() => setConfirming(undefined), []);
  const dismissAdding = useCallback(() => setAdding(false), []);
  const dismissChanging = useCallback(() => setChanging(undefined), []);

  const refresh = useCallback(async (): Promise<readonly HostDeviceSummary[] | undefined> => {
    try {
      const devices = await listHostDevices(config);
      setList({ devices, kind: "ready" });
      return devices;
    } catch (error) {
      setList({
        kind:
          error instanceof HostProtocolError && error.code === "HOST_ACCESS_DENIED"
            ? "denied"
            : "failed",
      });
      return undefined;
    }
  }, [config]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The page keeps itself current — status, and changes made from another tab — on its own.
  useEffect(() => {
    if (refreshMs <= 0) {
      return;
    }
    const timer = setInterval(() => void refresh(), refreshMs);
    return () => clearInterval(timer);
  }, [refresh, refreshMs]);

  useEffect(() => {
    const controller = new AbortController();
    // What a display can be set to show. If it cannot be read, pairing still works — the display is
    // paired showing nothing yet — so a failure here only hides the choice.
    listHostDisplayModules(config, controller.signal).then(
      (found) => {
        if (!controller.signal.aborted) {
          setModules(found);
        }
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [config]);

  /** Revoked displays are history, not something to manage: the list shows active ones only. */
  const active = list.kind === "ready" ? list.devices.filter((device) => !device.revoked) : [];

  // While a just-approved display has not appeared, check again shortly — each answer replaces the
  // list, so it can never appear twice — and stop once it is there, or after a while regardless.
  const arrived = awaiting !== undefined && active.some((device) => !awaiting.known.has(device.id));
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new list answer is what schedules the next check, so `list` is the trigger even though it is not read here.
  useEffect(() => {
    if (awaiting === undefined) {
      return;
    }
    if (arrived || Date.now() > awaiting.until) {
      setAwaiting(undefined);
      return;
    }
    const timer = setTimeout(() => void refresh(), pollMs);
    return () => clearTimeout(timer);
  }, [arrived, awaiting, list, pollMs, refresh]);

  // The control that started a revocation is gone with its card, so focus lands on what happened
  // once it is on screen, without scrolling the page.
  const focusOutcome = useRef(false);
  useEffect(() => {
    if (outcome !== undefined && focusOutcome.current) {
      focusOutcome.current = false;
      outcomeRef.current?.focus({ preventScroll: true });
    }
  }, [outcome]);
  const showOutcome = (next: Outcome): void => {
    focusOutcome.current = true;
    setOutcome(next);
  };

  const revoke = async (device: HostDeviceSummary): Promise<void> => {
    setRevoking(true);
    try {
      await revokeHostDevice(config, device.id);
    } catch {
      // Left to the refresh below rather than asserting a failure the operator cannot act on.
    }
    const devices = await refresh();
    setRevoking(false);
    setConfirming(undefined);
    if (devices?.find((candidate) => candidate.id === device.id)?.revoked ?? true) {
      showOutcome({ kind: "revoked", name: device.name });
    }
  };

  const onPaired = (name: string, shows: string | undefined): void => {
    setAdding(false);
    setOutcome({ kind: "paired", name, shows });
    setAwaiting({
      known: new Set(list.kind === "ready" ? list.devices.map((device) => device.id) : []),
      name,
      until: Date.now() + AWAIT_PAIRED_MS,
    });
    // The new display appears without a page refresh (DESIGN.md §11.4).
    void refresh();
  };

  const onChanged = (device: HostDeviceSummary, shows: HostDisplayModule | undefined): void => {
    setChanging(undefined);
    setOutcome({ kind: "changed", name: device.name, shows: shows?.moduleId });
    void refresh();
  };

  /** Focuses the control that opens a dialog before it opens, so the dialog returns focus there —
   * some browsers (Safari) do not focus a clicked button — without scrolling the page. */
  const opener =
    (open: () => void) =>
    (event: MouseEvent<HTMLButtonElement>): void => {
      event.currentTarget.focus({ preventScroll: true });
      open();
    };

  const moduleLabel = (moduleId: string | undefined): string | undefined =>
    moduleId === undefined
      ? undefined
      : (modules?.find((module) => module.moduleId === moduleId)?.name ??
        props.moduleName(moduleId) ??
        moduleId);

  const now = props.now?.() ?? new Date();
  const canAdd = list.kind === "ready";
  return (
    <div
      data-testid="settings-section-displays"
      style={{ display: "grid", gap: designToken("spacing.xl") }}
    >
      <PageHeader
        back={props.back}
        description="The screens paired with this installation. Each has one name, used by every module that shows content on it."
        title="Displays"
      />

      {outcome === undefined ? undefined : (
        <div data-testid="device-outcome" ref={outcomeRef} tabIndex={-1}>
          {outcome.kind === "paired" ? (
            <InlineNotice title="Display paired" tone="success">
              <span data-testid="device-pairing-success">
                {outcome.shows === undefined
                  ? `${outcome.name} is paired. It shows its name until a module is set to show on it.`
                  : `${outcome.name} is paired and shows ${moduleLabel(outcome.shows)}.`}
              </span>
            </InlineNotice>
          ) : outcome.kind === "changed" ? (
            <InlineNotice title="Display changed" tone="success">
              <span data-testid="device-change-success">
                {outcome.shows === undefined
                  ? `${outcome.name} now shows nothing. It shows its name until a module is set.`
                  : `${outcome.name} now shows ${moduleLabel(outcome.shows)}.`}
              </span>
            </InlineNotice>
          ) : (
            <InlineNotice title="Display removed" tone="info">
              <span data-testid="device-revoke-success">
                {outcome.name} was removed. Its screen returns to its pairing code.
              </span>
            </InlineNotice>
          )}
        </div>
      )}

      {canAdd ? (
        <DisplaySetupPanel
          onAdd={opener(() => {
            setOutcome(undefined);
            setAdding(true);
          })}
          url={displaySetupUrl(config)}
        />
      ) : undefined}

      {list.kind === "loading" ? <LoadingState label="Loading displays…" /> : undefined}
      {list.kind === "denied" ? (
        <EmptyState
          description="If you need to add or remove displays, ask an administrator."
          title="Displays aren't available to you"
        />
      ) : undefined}
      {list.kind === "failed" ? (
        <ErrorState
          actions={
            <Button
              onClick={() => {
                setList({ kind: "loading" });
                void refresh();
              }}
            >
              Retry
            </Button>
          }
          description="Try again in a moment."
          title="The displays could not be loaded"
        />
      ) : undefined}
      {list.kind === "ready" ? (
        <Panel title="Paired displays">
          {active.length === 0 && awaiting === undefined ? (
            <div data-testid="device-list-empty">
              <EmptyState
                description="Set up a screen above, and it appears here once it's approved."
                title="No displays are paired yet"
              />
            </div>
          ) : (
            <ul className="ek-shell-display-list" data-testid="device-list">
              {active.map((device) => (
                <DisplayCard
                  device={device}
                  key={device.id}
                  modules={modules}
                  now={now}
                  onChange={opener(() => {
                    setOutcome(undefined);
                    setChanging(device);
                  })}
                  onRevoke={opener(() => setConfirming(device))}
                />
              ))}
              {awaiting !== undefined && !arrived ? (
                <li
                  className="ek-shell-display-card ek-shell-display-card--pending"
                  data-testid="device-awaiting"
                >
                  <span aria-hidden="true" className="ek-shell-display-card__icon">
                    <ShellIcon name="settingsDisplays" />
                  </span>
                  <div className="ek-shell-display-card__copy">
                    <span className="ek-shell-display-card__name">{awaiting.name}</span>
                    <p className="ek-shell-display-card__facts" role="status">
                      Waiting for the screen to connect…
                    </p>
                  </div>
                </li>
              ) : undefined}
            </ul>
          )}
        </Panel>
      ) : undefined}

      <AddDisplayDialog
        config={config}
        moduleName={props.moduleName}
        modules={modules}
        onDismiss={dismissAdding}
        onPaired={onPaired}
        open={adding}
      />

      {modules === undefined ? undefined : (
        <ChangeTargetDialog
          config={config}
          device={changing}
          modules={modules}
          onChanged={onChanged}
          onDismiss={dismissChanging}
        />
      )}

      {/* Removing (revoking its credential) strands the screen until someone re-pairs it in person, so the consequence is
          spelled out before it happens — never a browser-native confirm. */}
      <Dialog
        actions={
          <>
            <Button
              data-testid="device-revoke-cancel"
              disabled={revoking}
              onClick={dismissConfirmation}
            >
              Cancel
            </Button>
            <Button
              data-testid="device-revoke-confirm"
              disabled={revoking}
              onClick={() => (confirming ? void revoke(confirming) : undefined)}
              variant="danger"
            >
              Remove display
            </Button>
          </>
        }
        onDismiss={dismissConfirmation}
        open={confirming !== undefined}
        title="Remove display?"
      >
        <p style={{ margin: 0 }}>
          {confirming?.name ?? "This display"} stops showing content within a few seconds and its
          screen returns to its pairing code. This cannot be undone: to use it again, pair it from
          the screen with a new code.
        </p>
      </Dialog>
    </div>
  );
}
