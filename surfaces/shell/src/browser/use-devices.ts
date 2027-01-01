import { useCallback, useEffect, useRef, useState } from "react";
import {
  type EkklesiaHostConfig,
  type HostDeviceList,
  type HostDisplayModule,
  HostProtocolError,
  listHostDevices,
  listHostDisplayModules,
} from "../host-protocol.js";

/** The devices and rooms as Settings → Devices holds them. */
export type DevicesState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly list: HostDeviceList }
  | { readonly kind: "denied" }
  | { readonly kind: "failed" };

/** The modules a display can be set to show, or `undefined` while unknown (loading or failed). */
export type DisplayModules = readonly HostDisplayModule[] | undefined;

export interface SharedDevices {
  readonly state: DevicesState;
  /** Reads the list again, and answers with it, or nothing when it could not be read. */
  readonly refresh: () => Promise<HostDeviceList | undefined>;
  /** Shows a change the server has made, at once. The next read is the server's own word for it. */
  readonly adopt: (change: (list: HostDeviceList) => HostDeviceList) => void;
  /** Starts over after a failure, from Loading. */
  readonly retry: () => void;
}

/** How often a page refreshes the list on its own, so status and changes made elsewhere show. */
export const DEVICES_REFRESH_MS = 30_000;

/**
 * The devices and rooms, read when the page opens and again every so often.
 *
 * - **A read that started before a change is dropped,** so an answer already on its way never puts
 *   back what someone just changed.
 * - **A page that is showing the list keeps it** when a later read fails: what someone is typing never
 *   disappears because the network did, for a moment. Losing the permission does take it away.
 */
export function useDevices(config: EkklesiaHostConfig, refreshMs: number): SharedDevices {
  const [state, setState] = useState<DevicesState>({ kind: "loading" });
  const alive = useRef(true);
  /** Counts reads and changes: a read's answer is used only if nothing newer has been. */
  const clock = useRef(0);
  const newest = useRef(0);

  const refresh = useCallback(async (): Promise<HostDeviceList | undefined> => {
    clock.current += 1;
    const started = clock.current;
    const settle = (next: (before: DevicesState) => DevicesState): void => {
      if (alive.current && started > newest.current) {
        newest.current = started;
        setState(next);
      }
    };
    try {
      const list = await listHostDevices(config);
      settle(() => ({ kind: "ready", list }));
      return list;
    } catch (error) {
      const denied = error instanceof HostProtocolError && error.code === "HOST_ACCESS_DENIED";
      settle((before) =>
        denied ? { kind: "denied" } : before.kind === "ready" ? before : { kind: "failed" },
      );
      return undefined;
    }
  }, [config]);

  const adopt = useCallback((change: (list: HostDeviceList) => HostDeviceList) => {
    clock.current += 1;
    newest.current = clock.current;
    setState((before) =>
      before.kind === "ready" ? { kind: "ready", list: change(before.list) } : before,
    );
  }, []);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    void refresh();
  }, [refresh]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  useEffect(() => {
    if (refreshMs <= 0) {
      return;
    }
    const timer = setInterval(() => void refresh(), refreshMs);
    return () => clearInterval(timer);
  }, [refresh, refreshMs]);

  return { adopt, refresh, retry, state };
}

/** What a display can be set to show. If it cannot be read, pairing still works (the screen is paired
 * showing nothing yet), so a failure here only hides the choice. */
export function useDisplayModules(config: EkklesiaHostConfig): DisplayModules {
  const [modules, setModules] = useState<DisplayModules>(undefined);
  useEffect(() => {
    const controller = new AbortController();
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
  return modules;
}
