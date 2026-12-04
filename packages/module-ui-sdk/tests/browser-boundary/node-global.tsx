// The negative case. Importing the public SDK must NOT make Node globals visible. If this file
// ever typechecks, the browser boundary has regressed and `browser-boundary.test.ts` fails.
import type { ModuleUiHostContext } from "../../src/index.js";

export type Context = ModuleUiHostContext;
export const leaked: string | undefined = process.env.NODE_ENV;
