// The negative case. Importing the approved design packages must NOT make Node globals visible. If
// this file ever typechecks, the browser boundary has regressed and `browser-boundary.test.ts`
// fails.
import { designToken } from "@ekklesia/design-tokens";
import { Button } from "../../src/index.js";

export const element = Button;
export const color = designToken("text.primary");
export const leaked: string | undefined = process.env.NODE_ENV;
