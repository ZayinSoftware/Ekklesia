/// <reference lib="webworker" />
import {
  classifyDisplayRequest,
  DISPLAY_CACHE_NAMES,
  type DisplayOfflineEnvironment,
  type DisplayOfflineStatus,
  handleDisplayFetch,
  pruneSupersededCaches,
} from "./offline-cache.js";

/**
 * The Ekklesia display's service worker: thin wiring, and nothing else.
 *
 * Every decision lives in `offline-cache.ts`, which touches no global and is therefore exercised
 * directly by tests. This file exists to hand that logic the real `caches`, the real `fetch`, and a
 * way to reach the page — the three things a test runner cannot host a real worker to provide.
 *
 * Scope is `/display/`, because this script is served from `/display/sw.js`. It therefore controls
 * display pages only: the Dashboard is never controlled by it, and no Dashboard request is ever
 * intercepted. A controlled page's requests are intercepted wherever they point, which is how an
 * artifact under `/api/v1/module-ui/` is cached without widening the worker's scope to the whole
 * origin.
 */

declare const self: ServiceWorkerGlobalScope;

function broadcast(status: DisplayOfflineStatus): void {
  void self.clients.matchAll({ type: "window" }).then((clients) => {
    for (const client of clients) {
      client.postMessage({ ekklesiaDisplayOffline: status });
    }
  });
}

const environment: DisplayOfflineEnvironment = {
  caches: self.caches as unknown as DisplayOfflineEnvironment["caches"],
  fetch: (request) => fetch(request),
  notify: broadcast,
};

self.addEventListener("install", () => {
  // Nothing is precached. A display's shell and artifacts are stored the first time they are
  // genuinely fetched, so this worker never downloads code a screen has not been told to run, and an
  // install can never fail because an asset a future version needs did not exist yet.
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await pruneSupersededCaches(environment);
      // Claim immediately so the first load after an update is already controlled, rather than
      // leaving an unattended screen one reload behind its own worker.
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  // Classified synchronously, and `respondWith` is called **only** for what this worker actually
  // handles. Answering every request — even by re-issuing it — would route the whole page through
  // the worker, re-send request bodies from a different context, and make the worker's presence
  // observable on requests it has no interest in. Not responding leaves the browser doing exactly
  // what it would have done without a worker at all.
  if (!classifyDisplayRequest(event.request, self.location.origin)) {
    return;
  }
  event.respondWith(
    handleDisplayFetch(event.request, self.location.origin, environment).then((response) => {
      if (!response) {
        // Unreachable: the classification above is the same one `handleDisplayFetch` performs. A
        // network error is the honest answer if that ever stops being true.
        throw new TypeError("Ekklesia display request was not handled.");
      }
      return response;
    }),
  );
});

self.addEventListener("message", (event) => {
  if ((event.data as { readonly ekklesiaDisplayQuery?: unknown } | null)?.ekklesiaDisplayQuery) {
    (event.source as Client | null)?.postMessage({
      ekklesiaDisplayCaches: DISPLAY_CACHE_NAMES,
    });
  }
});
