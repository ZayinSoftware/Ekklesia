import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { readTimeZoneSettings, saveTimeZone } from "../installation-protocol.js";
import {
  askToCancelUpdate,
  askToLookForUpdate,
  askToUpdatePlatform,
  type PlatformUpdateOffer,
  type PlatformUpdateView,
  readPlatformUpdate,
  readPlatformUpdateRequest,
} from "../platform-update-protocol.js";
import { parseWaitingNow, WAITING_NOW_HEADER, type WaitingNow } from "../waiting/state.js";
import { failureOf, UNREACHABLE } from "./module-installer-state.js";
import { ServerReturnContext } from "./server-return.js";
import { comingNight } from "./tonight.js";

/**
 * What Settings → System knows of the platform's own update, and asking for one (ADR 0152).
 *
 * The server does it, and takes the Dashboard away for minutes. So this page only asks, and reads what the
 * server says: every few seconds while something is near or under way, and otherwise when it opens or the
 * server was away. Whoever opens it meanwhile, on any device, finds the same.
 *
 * While the server is away this page asks what stands in its place how far it is, and says the same. It never goes
 * anywhere by itself, not for whoever pressed the button either: what is typed elsewhere in the Dashboard would go
 * with it (ADR 0152 §10).
 *
 * **What is asked for is what the window showed**: that offer by its digest, and that moment. Neither is worked out
 * again once the button is pressed. When either isn't true any more, the window says so and asks anew.
 */

/** Where the waiting page answers for itself (`waiting/page.ts`). */
export const WAITING_NOW_PATH = "/assets/ekklesia-waiting/now";

export type PlatformUpdateState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: PlatformUpdateView }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

export type UpdateTime =
  /** `notice`: the others are given time to finish. */
  | { readonly kind: "now"; readonly notice: boolean }
  /** At that moment, 3 AM in the church's time zone. `isNew`: it has none yet, and this is the one that was chosen here. */
  | {
      readonly kind: "tonight";
      readonly at: Date;
      readonly timeZone: string;
      readonly isNew: boolean;
    };

/** What the window that asks shows. */
export interface UpdateQuestion {
  /** As it was when the window opened: what there is now takes its place only when the owner asks for that. */
  readonly view: PlatformUpdateView & { readonly offer: PlatformUpdateOffer };
  /** The moment by which "tonight" is worked out. */
  readonly since: Date;
  /** Another offer has taken its place meanwhile, so nothing can be approved here. */
  readonly changed: boolean;
}

/** Whether something else would be approved now than what was shown: with the modules, or without them. */
function isAnother(shown: PlatformUpdateView, now: PlatformUpdateView | undefined): boolean {
  return now?.offer?.digest !== shown.offer?.digest || now?.only?.digest !== shown.only?.digest;
}

/** `warn`: it advises against leaving a module behind, before `ask`. */
export type UpdateDialog = "ask" | "warn" | "history";

export interface PlatformUpdateTiming {
  /** Between two reads of something that was asked. */
  readonly askMs: number;
  /** …of an update that is near or under way. */
  readonly nearMs: number;
  /** …of one that is got ready. */
  readonly preparingMs: number;
}

const TIMING: PlatformUpdateTiming = { askMs: 1_000, nearMs: 3_000, preparingMs: 10_000 };
const IDLE_READS = 5;
/** What is planned sooner than this is followed. */
const NEAR_MS = 16 * 60_000;

export interface PlatformUpdateControls {
  readonly state: PlatformUpdateState;
  readonly dialog: UpdateDialog | undefined;
  /** What the window asks about, or warns of, while it does. */
  readonly question: UpdateQuestion | undefined;
  /** Something was asked, and the server hasn't taken it yet. */
  readonly asking: boolean;
  /** This page asked for "now", and the server goes off to do it. */
  readonly leaving: boolean;
  /** How far it is, as what stands in the server's place says. */
  readonly meanwhile: WaitingNow | undefined;
  /** Why the last thing that was asked didn't happen: a code, for `askProblem`. */
  readonly problem: string | undefined;
  readonly look: "idle" | "looking" | "failed" | "too-soon";
  /** `warn` comes first where there is something to warn of, and `ask` after it is about the same. */
  readonly open: (dialog: UpdateDialog) => void;
  /** Asks about what there is now, from the start. */
  readonly askAnew: () => void;
  readonly close: () => void;
  /** To exactly the offer that was shown, by its digest. */
  readonly update: (digest: string, time: UpdateTime) => void;
  readonly cancel: () => void;
  readonly lookAgain: () => void;
  readonly reload: () => void;
}

/** How long until the next read, or nothing to wait for. */
function nextRead(
  view: PlatformUpdateView | undefined,
  now: number,
  timing: PlatformUpdateTiming,
): number | undefined {
  if (
    view?.running !== undefined &&
    (view.running !== null || (view.plan !== null && Date.parse(view.plan.at) - now < NEAR_MS))
  ) {
    return timing.nearMs;
  }
  return view?.state === "preparing" ? timing.preparingMs : undefined;
}

export function usePlatformUpdate(options: {
  readonly config: EkklesiaHostConfig;
  /** There is an update, or there is none any more: the Dashboard's settings are read again. */
  readonly onChanged: () => Promise<void>;
  /** The church's time zone was chosen here, or turned out to be chosen. */
  readonly onTimeZone: (timeZone: string) => void;
  /** Another value reads everything again: the server was away and is back. */
  readonly revision: number;
  /** It is away now, perhaps for an update that began somewhere else. */
  readonly away: boolean;
  readonly now: () => Date;
  readonly timing?: PlatformUpdateTiming | undefined;
}): PlatformUpdateControls {
  const { away, now, onChanged, onTimeZone, revision } = options;
  const serverReturn = useContext(ServerReturnContext);
  /** One press can take several requests, with the time zone first. Each is only for whoever opened this page. */
  const config = useMemo(
    () => serverReturn?.mine(options.config) ?? options.config,
    [options.config, serverReturn],
  );
  const timing = options.timing ?? TIMING;
  const [state, setState] = useState<PlatformUpdateState>({ kind: "loading" });
  const [dialog, setDialog] = useState<PlatformUpdateControls["dialog"]>();
  const [question, setQuestion] = useState<Omit<UpdateQuestion, "changed">>();
  const [meanwhile, setMeanwhile] = useState<WaitingNow>();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [look, setLook] = useState<PlatformUpdateControls["look"]>("idle");
  /** Ends every wait and read when the page closes. */
  const life = useRef<AbortController>(undefined);
  /** The same as `isLeaving`, for what goes on between two renders. */
  const leaving = useRef(false);
  const [isLeaving, setIsLeaving] = useState(false);
  const isAway = useRef(false);
  const following = useRef(false);
  const busy = useRef(false);
  const reads = useRef({ begun: 0, denied: 0, ended: 0 });

  const startOver = useCallback(
    (since: Date): void =>
      setQuestion((shown) => (shown === undefined ? shown : { ...shown, since })),
    [],
  );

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

    const leave = (now_: boolean): void => {
      leaving.current = now_;
      setIsLeaving(now_);
    };

    /** What there is, nothing when that isn't known just now, or that it isn't for whoever is signed in. */
    const read = async (): Promise<PlatformUpdateView | "denied" | undefined> => {
      const reading = signal();
      reads.current.begun += 1;
      const mine = reads.current.begun;
      /** Whether nothing newer was read meanwhile: an answer that took longer never replaces a later one. */
      const isNewest = (): boolean => {
        const newest = mine > reads.current.ended;
        reads.current.ended = Math.max(mine, reads.current.ended);
        return newest;
      };
      /** Asked before the server said no: it doesn't tell whether this is still the person's to see. */
      const wasDenied = (): boolean => mine <= reads.current.denied;
      try {
        const view = await readPlatformUpdate(config, reading);
        if (reading.aborted) {
          return undefined;
        }
        if (wasDenied()) {
          return "denied";
        }
        if (!isNewest()) {
          return view;
        }
        setState({ kind: "ready", view });
        setMeanwhile(undefined);
        if (view.offer === null) {
          // Nothing to ask about any more, and the page says why.
          setDialog((open) => (open === "history" ? open : undefined));
        }
        return view;
      } catch (error) {
        const { status } = failureOf(error);
        const denied = status === 401 || status === 403;
        if (!denied && wasDenied()) {
          return "denied";
        }
        if (!reading.aborted) {
          if (denied) {
            reads.current.denied = reads.current.begun;
            // Not this person's to see any more, nor to ask for: nothing of it stays on the page.
            leave(false);
            setMeanwhile(undefined);
            setDialog(undefined);
            setQuestion(undefined);
            setProblem(undefined);
            setLook("idle");
          }
          setState((shown) =>
            denied
              ? { kind: "denied" }
              : // What is already shown stays: a later read replaces it.
                shown.kind === "ready"
                ? shown
                : { kind: "failed" },
          );
        }
        return denied ? "denied" : undefined;
      }
    };

    /** What stands in the server's place says how far it is; nothing when that isn't there either. */
    const waitingPageSays = async (): Promise<WaitingNow | undefined> => {
      try {
        const send = config.fetch ?? fetch;
        const answer = await send(new URL(WAITING_NOW_PATH, window.location.href), {
          cache: "no-store",
          redirect: "error",
          signal: signal(),
        });
        return answer.ok ? parseWaitingNow(answer.headers.get(WAITING_NOW_HEADER)) : undefined;
      } catch {
        return undefined;
      }
    };

    /** Reads again for as long as an update is near, under way, or got ready, or the server is away. */
    const follow = async (found: PlatformUpdateView | undefined): Promise<void> => {
      if (following.current) {
        return;
      }
      following.current = true;
      const running = signal();
      let view = found;
      let idle = 0;
      for (;;) {
        const ms = leaving.current
          ? timing.askMs
          : isAway.current
            ? timing.nearMs
            : nextRead(view, now().getTime(), timing);
        if (ms === undefined) {
          break;
        }
        await wait(ms);
        if (running.aborted) {
          return;
        }
        const read_ = await read();
        if (running.aborted) {
          return;
        }
        if (read_ === "denied") {
          break;
        }
        if (read_ === undefined) {
          const says = await waitingPageSays();
          if (running.aborted) {
            return;
          }
          // Between the two that answer in turn nobody does for a moment.
          setMeanwhile((said) => says ?? said);
          continue;
        }
        // It ended, or it doesn't begin: between the two the server says neither for a moment.
        idle = read_.plan === null && read_.running === null ? idle + 1 : 0;
        if (idle > IDLE_READS || (idle > 0 && read_.last?.at !== view?.last?.at)) {
          leave(false);
        }
        if (view?.state !== read_.state || (view.plan === null) !== (read_.plan === null)) {
          void onChanged();
        }
        view = read_;
      }
      following.current = false;
    };

    const load = async (): Promise<PlatformUpdateView | "denied" | undefined> => {
      const view = await read();
      if (view !== "denied") {
        void follow(view);
      }
      return view;
    };

    /** Whether the server did what `id` asks: its reason when it didn't. While it is away, as it is soon after it
     * was asked for "now", that isn't known here. */
    const answered = async (id: string): Promise<string | undefined> => {
      const asked = signal();
      let missed = 0;
      while (!asked.aborted) {
        try {
          const request = await readPlatformUpdateRequest(config, id, asked);
          missed = 0;
          if (request.state === "done") {
            return undefined;
          }
          if (request.state === "failed") {
            return request.reason ?? "FAILED";
          }
        } catch (error) {
          const { status } = failureOf(error);
          if (status >= 400 && status < 500) {
            return "LOST";
          }
          missed += 1;
          if (missed > 2) {
            return leaving.current ? undefined : UNREACHABLE.code;
          }
        }
        await wait(timing.askMs);
      }
      return undefined;
    };

    /** Asks for one thing, and says why when it didn't happen. */
    const ask = async (what: () => Promise<string>): Promise<string | undefined> => {
      try {
        return await answered(await what());
      } catch (error) {
        const { code, status } = failureOf(error);
        return status === 403 ? "AUTHORIZATION_DENIED" : code;
      }
    };

    const once = async (doing: () => Promise<void>): Promise<void> => {
      if (busy.current) {
        return;
      }
      const running = signal();
      busy.current = true;
      setAsking(true);
      setProblem(undefined);
      try {
        await doing();
      } finally {
        busy.current = false;
        if (!running.aborted) {
          setAsking(false);
        }
      }
    };

    /** The church's time zone is this one now; a code when it isn't. */
    const zoneSet = async (timeZone: string): Promise<string | undefined> => {
      try {
        const settings = await readTimeZoneSettings(config);
        if (settings.timeZone !== null) {
          onTimeZone(settings.timeZone);
          return settings.timeZone === timeZone ? undefined : "TIME_ZONE_CHOSEN";
        }
        await saveTimeZone(config, settings.revision, timeZone);
        onTimeZone(timeZone);
        return undefined;
      } catch (error) {
        const { code, status } = failureOf(error);
        return status === 403 ? "AUTHORIZATION_DENIED" : code;
      }
    };

    const update = (digest: string, time: UpdateTime): Promise<void> =>
      once(async () => {
        const running = signal();
        const { denied } = reads.current;
        let failed: string | undefined;
        if (time.kind === "tonight") {
          const pressed = now();
          if (comingNight(pressed, time.timeZone).getTime() !== time.at.getTime()) {
            // The window was open for so long that this night is over. It says which one is next, and asks again.
            startOver(pressed);
            setProblem("TIME");
            return;
          }
          if (time.isNew) {
            failed = await zoneSet(time.timeZone);
          }
          if (denied !== reads.current.denied) {
            // Meanwhile the server said that this isn't theirs to ask for any more.
            return;
          }
        }
        if (failed === undefined && !running.aborted) {
          leave(time.kind === "now");
          failed = await ask(() =>
            askToUpdatePlatform(
              config,
              digest,
              time.kind === "now" ? { at: null, notice: time.notice } : { at: time.at },
            ),
          );
        }
        if (running.aborted) {
          return;
        }
        const after = await load();
        if (running.aborted || after === "denied") {
          return;
        }
        void onChanged();
        // Its answer was lost, or someone else asked first: what the server says now is what there is.
        const planned = after !== undefined && (after.plan !== null || after.running !== null);
        if (failed === undefined || planned) {
          leave(leaving.current && (failed === undefined || failed === UNREACHABLE.code));
          setDialog(undefined);
          return;
        }
        leave(false);
        setProblem(failed);
        if (failed === "TIME") {
          startOver(now());
        }
      });

    const cancel = (planId: string): Promise<void> =>
      once(async () => {
        const running = signal();
        const failed = await ask(() => askToCancelUpdate(config, planId));
        const after = await load();
        if (running.aborted || after === "denied") {
          return;
        }
        void onChanged();
        if (after?.plan === null) {
          leave(false);
        }
        if (failed !== undefined && after?.plan?.id === planId) {
          setProblem(failed);
        }
      });

    const lookAgain = async (): Promise<void> => {
      if (busy.current) {
        return;
      }
      const running = signal();
      setLook("looking");
      await once(async () => {
        const failed = await ask(() => askToLookForUpdate(config));
        const after = await load();
        if (!running.aborted && after !== "denied") {
          void onChanged();
          setLook(failed === undefined ? "idle" : failed === "TOO_SOON" ? "too-soon" : "failed");
        }
      });
    };

    return { cancel, load, lookAgain, update };
  }, [config, now, onChanged, onTimeZone, startOver, timing]);

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    following.current = false;
    busy.current = false;
    leaving.current = false;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    void revision;
    void work.load();
  }, [revision, work]);

  useEffect(() => {
    isAway.current = away;
    if (away) {
      void work.load();
    }
  }, [away, work]);

  const view = state.kind === "ready" ? state.view : undefined;
  const askAnew = (): void => {
    if (view?.offer) {
      setQuestion({ since: now(), view: { ...view, offer: view.offer } });
      setProblem(undefined);
      setDialog(view.offer.without.length > 0 ? "warn" : "ask");
      // Who else is there now, and whether this is still the offer.
      void work.load();
    }
  };
  return {
    askAnew,
    asking,
    cancel: () => {
      if (view?.plan) {
        void work.cancel(view.plan.id);
      }
    },
    close: useCallback(() => {
      setDialog(undefined);
      setProblem(undefined);
    }, []),
    dialog,
    leaving: isLeaving,
    look,
    lookAgain: useCallback(() => void work.lookAgain(), [work]),
    meanwhile,
    open: (opened) => {
      if (opened !== "history" && !(opened === "ask" && dialog === "warn")) {
        askAnew();
        return;
      }
      if (opened === "ask") {
        startOver(now());
      }
      setProblem(undefined);
      setDialog(opened);
    },
    problem,
    question:
      dialog !== "history" && question !== undefined
        ? { ...question, changed: isAnother(question.view, view) }
        : undefined,
    reload: useCallback(() => {
      setState({ kind: "loading" });
      void work.load();
    }, [work]),
    state,
    update: (digest, time) => {
      if (question !== undefined && !isAnother(question.view, view)) {
        void work.update(digest, time);
      }
    },
  };
}
