import { defineModuleUi } from "@ekklesia/module-ui-sdk";
import { createRoot } from "react-dom/client";

export default defineModuleUi({
  id: "announcements",
  version: "0.0.0",
  mount(container, context) {
    const root = createRoot(container);
    root.render(context.moduleId);
    return () => root.unmount();
  },
});
