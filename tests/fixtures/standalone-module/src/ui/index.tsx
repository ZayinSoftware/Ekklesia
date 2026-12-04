import { designTokenVariableName } from "@ekklesia/design-tokens";
import { defineModuleUi, ekklesiaUserIdReference } from "@ekklesia/module-ui-sdk";
import { EKKLESIA_UI_STYLESHEET, EmptyState, Panel } from "@ekklesia/ui";
import { createRoot } from "react-dom/client";

const accent = `var(${designTokenVariableName("color.accent")})`;
// The Account identifier URL form bundles into browser code (ADR 0100 §8): "." travels as "Lg".
const exampleReference = ekklesiaUserIdReference(".");

export default defineModuleUi({
  id: "standalone-proof",
  version: "0.1.0",
  styles: EKKLESIA_UI_STYLESHEET,
  mount(container) {
    const root = createRoot(container);
    root.render(
      <Panel title="Notes">
        <div data-account-reference={exampleReference.value} style={{ borderColor: accent }}>
          <EmptyState title="No notes yet" />
        </div>
      </Panel>,
    );
    return () => root.unmount();
  },
});
