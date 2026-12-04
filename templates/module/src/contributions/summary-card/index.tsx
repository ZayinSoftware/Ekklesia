import { defineModuleContribution } from "@ekklesia/module-ui-sdk";
import { createRoot, type Root } from "react-dom/client";
import styles from "./styles.css";
import { SummaryCard, type SummaryInput } from "./SummaryCard.js";

/**
 * A **browser contribution**: a renderer this module offers to a capability *another* module
 * provides (ADR 0041).
 *
 * The manifest declares it as `example.summary-card`, targeting `example-host.summary-card`. That
 * capability belongs to whichever module provides it — this module neither imports it nor knows
 * anything about it beyond the id and the input shape that module published. If no installed module
 * provides it within the declared range, the platform simply does not publish this artifact; nothing
 * here has to notice.
 *
 * `pnpm build` compiles this file from the fixed source location the contribution id implies:
 * `src/contributions/<local-name>/index.tsx`. Module authors configure no paths.
 */
export default defineModuleContribution({
  id: "example.summary-card",
  version: "1.0.0",
  styles,
  mount(container, context) {
    const root: Root = createRoot(container);
    // The consumer's input is opaque to the platform and typed by the *consumer's* published
    // contract, not by Ekklesia. Validate it here rather than trusting its shape.
    root.render(<SummaryCard input={context.input as SummaryInput} />);
    return {
      // Updating in place is what lets a long-running screen change content without restarting
      // animations or reloading media on every tick.
      update(input) {
        root.render(<SummaryCard input={input as SummaryInput} />);
      },
      unmount() {
        root.unmount();
      },
    };
  },
});
