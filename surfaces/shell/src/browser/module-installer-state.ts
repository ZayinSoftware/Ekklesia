import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DiscoverView } from "../dashboard-routes.js";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { HostInstallationError, type InstallationFailure } from "../installation-protocol.js";
import {
  askToGoBack,
  askToInstall,
  askToLook,
  askToRemove,
  askToRestart,
  askToUpdate,
  type InstalledModule,
  type LeftModule,
  type ModuleBack,
  type ModuleInstaller,
  type ModuleOffer,
  type ModuleRequest,
  type ModuleUpdate,
  type NamedModule,
  readModuleInstaller,
  readModuleRequest,
  setModuleEnabled,
} from "../module-installer-protocol.js";
import type { ModuleActionKind } from "./module-installer-copy.js";

/**
 * What Discover and Installed know, and one change at a time from its question to its result
 * (ADR 0143).
 *
 * The server does the change, and is away for part of it. So once it is asked for, this only reads
 * where it stands, every second, and takes no answer for "not yet". A page opened, or opened again,
 * while a change runs finds it in the server's answer and follows it from there.
 *
 * Only the answer to asking says which request is this page's own. When that is lost, what the server is
 * doing may be someone else's, and what it did may be over: the page shows what there is, and says of
 * neither that this page's change was made.
 */

/** A change, as someone is asked about it. */
export type ModuleAction =
  | { readonly kind: "install" | "return"; readonly module: ModuleOffer }
  | { readonly kind: "update"; readonly module: InstalledModule & { update: ModuleUpdate } }
  | { readonly kind: "back"; readonly module: InstalledModule & { back: ModuleBack } }
  | { readonly kind: "remove"; readonly module: InstalledModule | LeftModule }
  | { readonly kind: "on" | "off"; readonly module: InstalledModule };

/** The change that is running. Its module is only a name when the page found it already running. */
export interface ModuleChange {
  readonly kind: ModuleActionKind;
  readonly module: NamedModule;
  readonly step: string | null;
  /** The server doesn't answer: it is starting again. */
  readonly away: boolean;
  /** It hasn't begun, because the server is busy; or it takes longer than any change should. */
  readonly slow?: "busy" | "long";
}

export interface ModuleChangeFailure {
  readonly kind: ModuleActionKind;
  readonly module: NamedModule;
  readonly reason: string;
  readonly blockedBy: NamedModule | null;
  readonly at: Date;
  /** What to ask for once more, when the page knows it. */
  readonly action?: ModuleAction;
}

export type ModuleDialog =
  | {
      readonly kind: "ask";
      readonly action: ModuleAction;
      /** The offer isn't the one that was approved: there is something newer to look at. */
      readonly changed?: boolean;
    }
  | { readonly kind: "changing" }
  | { readonly kind: "ready"; readonly module: NamedModule }
  | { readonly kind: "failed"; readonly failure: ModuleChangeFailure };

export type ModulesState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: ModuleInstaller }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

export interface ModuleInstallerTiming {
  readonly pollMs: number;
  /** When to read again after a change, and after the page opens, which may be right after one: the
   * server looks at what there is now once a change is done. */
  readonly rereadMs: readonly number[];
  readonly busyAfterMs: number;
  readonly longAfterMs: number;
}

const TIMING: ModuleInstallerTiming = {
  busyAfterMs: 10_000,
  longAfterMs: 180_000,
  pollMs: 1_000,
  rereadMs: [8_000, 20_000],
};

export interface ModuleInstallerControls {
  readonly state: ModulesState;
  readonly change: ModuleChange | undefined;
  readonly dialog: ModuleDialog | undefined;
  /** Looking for new releases, and whether the last time failed. */
  readonly look: "idle" | "looking" | "failed";
  readonly ask: (action: ModuleAction) => void;
  readonly begin: (action: ModuleAction) => void;
  readonly closeDialog: () => void;
  readonly lookAgain: () => void;
  readonly reload: () => void;
}

export const UNREACHABLE: InstallationFailure = { code: "UNREACHABLE", status: 0 };

/** A failure, with every answer that isn't the API's own as no answer. */
export function failureOf(error: unknown): InstallationFailure {
  if (!(error instanceof HostInstallationError)) {
    return UNREACHABLE;
  }
  const { failure } = error;
  return failure.code === "HOST_REQUEST_FAILED" || failure.code === "HOST_RESPONSE_INVALID"
    ? { code: UNREACHABLE.code, status: failure.status }
    : failure;
}

function kindOf(request: ModuleRequest, view: ModuleInstaller): ModuleActionKind {
  if (request.verb === "restart") {
    return view.installed.find(({ id }) => id === request.module)?.on === true ? "on" : "off";
  }
  if (request.verb === "install" && view.left.some(({ id }) => id === request.module)) {
    return "return";
  }
  return request.verb === "look" ? "install" : request.verb;
}

/** Installing or updating a module, or going back, as it is offered now, if it is. */
function offeredNow(action: ModuleAction, view: ModuleInstaller | undefined) {
  const { id } = action.module;
  if (action.kind === "install" || action.kind === "return") {
    const module =
      action.kind === "install"
        ? view?.found.find((found) => found.id === id)
        : view?.left.find((left) => left.id === id)?.found;
    return module?.state === "ready" ? ({ kind: action.kind, module } as const) : undefined;
  }
  const module = view?.installed.find((installed) => installed.id === id);
  if (action.kind === "back" && module !== undefined && module.back !== null) {
    return { kind: "back", module: { ...module, back: module.back } } as const;
  }
  return action.kind === "update" && module !== undefined && module.update !== null
    ? ({ kind: "update", module: { ...module, update: module.update } } as const)
    : undefined;
}

function moduleNamed(id: string, view: ModuleInstaller): NamedModule {
  const known = [...view.found, ...view.installed, ...view.left];
  return { id, name: known.find((module) => module.id === id)?.name ?? id };
}

export function useModuleInstaller(options: {
  readonly config: EkklesiaHostConfig;
  /** The Dashboard's navigation and settings are read again, since the modules aren't the same. */
  readonly onModulesChanged: () => Promise<void>;
  /** Another value of either reads everything again: the other page opened, or the server was away and
   * is back. */
  readonly view: DiscoverView;
  readonly revision: number;
  /** For tests. */
  readonly timing?: ModuleInstallerTiming;
}): ModuleInstallerControls {
  const { config, onModulesChanged, revision, view } = options;
  const timing = options.timing ?? TIMING;
  const [state, setState] = useState<ModulesState>({ kind: "loading" });
  const [change, setChange] = useState<ModuleChange>();
  const [dialog, setDialog] = useState<ModuleDialog>();
  const [look, setLook] = useState<ModuleInstallerControls["look"]>("idle");
  /** Ends every wait and read when the page closes. */
  const life = useRef<AbortController>(undefined);
  const changing = useRef(false);
  const looking = useRef(false);

  const work = useMemo(() => {
    const signal = (): AbortSignal => (life.current ?? new AbortController()).signal;
    const wait = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        const ending = signal();
        const timer = setTimeout(done, ms);
        function done(): void {
          clearTimeout(timer);
          ending.removeEventListener("abort", done);
          resolve();
        }
        ending.addEventListener("abort", done);
      });

    const read = async (): Promise<ModuleInstaller | undefined> => {
      const reading = signal();
      try {
        const view = await readModuleInstaller(config, reading);
        if (!reading.aborted) {
          setState({ kind: "ready", view });
        }
        return view;
      } catch (error) {
        if (!reading.aborted) {
          // What is already shown stays: a later read replaces it.
          setState((shown) =>
            shown.kind === "ready"
              ? shown
              : { kind: failureOf(error).status === 403 ? "denied" : "failed" },
          );
        }
        return undefined;
      }
    };

    /** Reads where a request stands until it is over, or until the page closes. */
    const follow = async (
      id: string,
      onStep: (request: ModuleRequest | undefined) => void,
    ): Promise<Pick<ModuleRequest, "state" | "reason" | "blockedBy"> | undefined> => {
      const following = signal();
      while (!following.aborted) {
        try {
          const request = await readModuleRequest(config, id, following);
          if (request.state === "done" || request.state === "failed") {
            return request;
          }
          onStep(request);
        } catch (error) {
          const { status } = failureOf(error);
          if (status >= 400 && status < 500) {
            // The server answers, but not about this.
            return { blockedBy: null, reason: "LOST", state: "failed" };
          }
          onStep(undefined);
        }
        await wait(timing.pollMs);
      }
      return undefined;
    };

    const failed = (failure: Omit<ModuleChangeFailure, "at">): void => {
      setDialog({ failure: { ...failure, at: new Date() }, kind: "failed" });
    };

    /** Reads again a little later, and goes on with what the server is doing by then. */
    const loadLater = (): void => {
      const running = signal();
      for (const after of timing.rereadMs) {
        void wait(after).then(() => (running.aborted || changing.current ? undefined : load()));
      }
    };

    /** Follows a change to its end, with what it was asked as when this page asked for it. */
    const followChange = async (
      id: string,
      kind: ModuleActionKind,
      module: NamedModule,
      action?: ModuleAction,
    ): Promise<void> => {
      const running = signal();
      changing.current = true;
      let waited = 0;
      let missed = 0;
      setChange({ away: false, kind, module, step: null });
      const outcome = await follow(id, (request) => {
        waited = request?.state === "waiting" ? waited + timing.pollMs : 0;
        missed = request === undefined ? missed + timing.pollMs : 0;
        const slow =
          missed > timing.longAfterMs ? "long" : waited > timing.busyAfterMs ? "busy" : undefined;
        setChange({
          away: request === undefined,
          kind,
          module,
          step: request?.step ?? null,
          ...(slow === undefined ? {} : { slow }),
        });
      });
      if (outcome === undefined) {
        return;
      }
      // The Dashboard shows the modules there are now before this says it is done.
      await Promise.all([onModulesChanged(), read()]);
      if (running.aborted) {
        return;
      }
      changing.current = false;
      setChange(undefined);
      if (outcome.state === "failed") {
        failed({
          blockedBy: outcome.blockedBy,
          kind,
          module,
          reason: outcome.reason ?? "FAILED",
          ...(action === undefined ? {} : { action }),
        });
      } else {
        // Someone who closed the window finds the module on the page; nothing comes up over it.
        setDialog((shown) =>
          shown?.kind !== "changing"
            ? shown
            : action?.kind === "install" || action?.kind === "return"
              ? { kind: "ready", module }
              : undefined,
        );
      }
      loadLater();
    };

    const followLook = async (id: string): Promise<void> => {
      const running = signal();
      looking.current = true;
      setLook("looking");
      const outcome = await follow(id, () => undefined);
      // The navigation counts the updates there are.
      await Promise.all([onModulesChanged(), read()]);
      looking.current = false;
      if (!running.aborted) {
        setLook(outcome?.state === "failed" ? "failed" : "idle");
      }
    };

    /** Reads everything, and goes on with what the server is already doing. */
    const load = async (): Promise<void> => {
      const view = await read();
      const open = view?.open;
      if (view === undefined || open === undefined || open === null) {
        return;
      }
      if (open.verb === "look" || open.module === null) {
        await (looking.current ? undefined : followLook(open.id));
      } else if (!changing.current) {
        await followOpen(open, open.module, view);
      }
    };

    /** Follows what the server is doing by its own words: it may not be what this page asked for. */
    const followOpen = (open: ModuleRequest, id: string, view: ModuleInstaller): Promise<void> =>
      followChange(open.id, kindOf(open, view), moduleNamed(id, view));

    const begin = async (action: ModuleAction): Promise<void> => {
      if (changing.current) {
        // Found meanwhile, and one at a time.
        setDialog({ kind: "changing" });
        return;
      }
      const { kind, module } = action;
      const running = signal();
      changing.current = true;
      setDialog({ kind: "changing" });
      setChange({ away: false, kind, module, step: null });
      try {
        let id: string | undefined;
        if (action.kind === "install" || action.kind === "return") {
          id = await askToInstall(config, module.id, action.module.digest);
        } else if (action.kind === "update") {
          id = await askToUpdate(config, module.id, action.module.update.digest);
        } else if (action.kind === "back") {
          id = await askToGoBack(config, module.id, action.module.back.digest);
        } else if (action.kind === "remove") {
          id = await askToRemove(config, module.id);
        } else if (await setModuleEnabled(config, module.id, action.kind === "on")) {
          id = await askToRestart(config, module.id);
        }
        if (running.aborted) {
          return;
        }
        if (id !== undefined) {
          await followChange(id, kind, module, action);
          return;
        }
        // It already runs, or doesn't, as was decided: nothing has to start again.
        await read();
        setDialog(undefined);
      } catch (error) {
        const { code, status } = failureOf(error);
        const lost = code === UNREACHABLE.code;
        // What was asked may have been done by now.
        const [view] = await Promise.all([read(), lost ? onModulesChanged() : undefined]);
        if (running.aborted) {
          return;
        }
        const open = view?.open;
        if (lost && view !== undefined && open?.module === module.id) {
          await followOpen(open, module.id, view);
          return;
        }
        const offered = offeredNow(action, view);
        if (code === "OFFER_CHANGED" && offered !== undefined) {
          setDialog({ action: offered, changed: true, kind: "ask" });
        } else if (code === "MODULE_INSTALLER_UNAVAILABLE" && (kind === "on" || kind === "off")) {
          // The decision is kept, and the page says it takes effect after a restart.
          setDialog(undefined);
        } else {
          failed({
            action,
            blockedBy: null,
            kind,
            module,
            reason: status === 403 ? "AUTHORIZATION_DENIED" : code,
          });
          if (lost) {
            loadLater();
          }
        }
      }
      changing.current = false;
      setChange(undefined);
    };

    const lookAgain = async (): Promise<void> => {
      if (looking.current) {
        return;
      }
      setLook("looking");
      try {
        await followLook(await askToLook(config));
      } catch {
        setLook("failed");
      }
    };

    return { begin, load, loadLater, lookAgain };
  }, [config, onModulesChanged, timing]);

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    changing.current = false;
    looking.current = false;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    void [revision, view];
    void work.load();
    work.loadLater();
  }, [revision, view, work]);

  return {
    ask: useCallback((action) => setDialog({ action, kind: "ask" }), []),
    begin: useCallback((action) => void work.begin(action), [work]),
    change,
    closeDialog: useCallback(() => setDialog(undefined), []),
    dialog,
    look,
    lookAgain: useCallback(() => void work.lookAgain(), [work]),
    reload: useCallback(() => {
      setState({ kind: "loading" });
      void work.load();
    }, [work]),
    state,
  };
}
