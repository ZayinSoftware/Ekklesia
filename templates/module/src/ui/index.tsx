import { defineModuleUi } from "@ekklesia/module-ui-sdk";
import { EKKLESIA_UI_STYLESHEET } from "@ekklesia/ui";
import { createRoot } from "react-dom/client";
import { ExampleApp } from "./ExampleApp.js";
import ownStyles from "./styles.css";

/**
 * The module's compiled UI entrypoint. `pnpm build` bundles this file, and everything it imports,
 * into the single browser artifact this module's manifest declares as `entrypoints.ui`.
 *
 * `id` and `version` must match the manifest: a host verifies both before mounting, so a stale
 * artifact is caught rather than rendered.
 *
 * `styles` is this artifact's complete stylesheet: the shared elements' rules plus this module's own
 * (ADR 0040). Both are compiled into the artifact as text and installed by the host into the
 * artifact's isolated root at mount, so nothing here leaks into the Dashboard and nothing in the
 * Dashboard reaches in. The design tokens both stylesheets reference are inherited from the host's
 * root rather than bundled (ADR 0039).
 */
export default defineModuleUi({
  id: "example",
  version: "0.1.0",
  styles: `${EKKLESIA_UI_STYLESHEET}\n${ownStyles}`,
  mount(container, context) {
    const root = createRoot(container);
    root.render(<ExampleApp context={context} />);
    // React owns a root here, so the mount must return an unmount that releases it.
    return () => root.unmount();
  },
});
