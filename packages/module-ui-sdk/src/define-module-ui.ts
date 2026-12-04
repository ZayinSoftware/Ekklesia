import {
  MODULE_UI_ABI_VERSION,
  type ModuleUiDefinition,
  type ModuleUiDefinitionInput,
  parseModuleUiDefinition,
} from "./module-ui.js";

/**
 * The module author's entry point, mirroring `defineModuleRuntime` (ADR 0006): validate at authoring
 * time, freeze, and stamp the browser mount ABI this artifact was built against. A malformed
 * definition fails where it was written rather than in a host, at mount time, in a browser.
 *
 * The ABI marker is added here rather than written by the author, so it can never drift from the SDK
 * the artifact actually compiled against — which is the whole point of having one (ADR 0040).
 */
export function defineModuleUi(definition: ModuleUiDefinitionInput): ModuleUiDefinition {
  return parseModuleUiDefinition({ ...definition, abi: MODULE_UI_ABI_VERSION });
}
