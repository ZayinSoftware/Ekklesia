import { formatSetupLink, readSetupLink } from "@ekklesia/setup-link";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { connectToServer } from "./connection.js";
import { createReturnKeys } from "./return-keys.js";
import { SetupSession } from "./setup-session.js";

/** Where `main`'s page is: this directory, or the one above a release's own. */
const ROOT = SETUP_PAGE === "main" ? "./" : "../";

function start(container: HTMLElement): void {
  const session = new SetupSession({
    connect: connectToServer,
    openPage: (page, server) => {
      const address = new URL(page === "main" ? ROOT : `${ROOT}${page}/`, window.location.href);
      address.hash = formatSetupLink(server);
      window.location.replace(address);
    },
    page: SETUP_PAGE,
    returnKeys: createReturnKeys(() => window.localStorage),
  });

  function read(): void {
    const { hash, pathname, search } = window.location;
    const link = readSetupLink(hash);
    if (link?.code !== undefined) {
      // The code leaves the address bar, and this browser's history, before anything else happens.
      const { code: _code, ...server } = link;
      window.history.replaceState(null, "", `${pathname}${search}#${formatSetupLink(server)}`);
    }
    session.open(hash);
  }

  read();
  // Another link opened in the same tab changes only the fragment.
  window.addEventListener("hashchange", read);
  // A phone that was put away finds its way back by itself.
  document.addEventListener("visibilitychange", () => {
    const view = session.view();
    if (document.visibilityState === "visible" && view.kind === "trouble") {
      if (view.problem === "lost" || view.problem === "unreachable") {
        session.retry();
      }
    }
  });
  createRoot(container).render(<App session={session} />);
}

const container = document.getElementById("setup");
// GitHub Pages can't send the header that forbids framing. Inside another page this one does nothing:
// what a person types here is a church's, and the page around it could be anyone's.
if (container && window.top === window.self) {
  start(container);
}
