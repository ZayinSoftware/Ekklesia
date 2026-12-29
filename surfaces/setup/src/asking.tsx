import type { SetupAnswer, SetupRequest } from "@ekklesia/setup-link";
import { type ReactElement, useCallback, useState } from "react";
import { REFUSED } from "./copy.js";

export type Ask = (request: SetupRequest) => Promise<SetupAnswer | undefined>;
export type Refusal = Extract<SetupAnswer, { ok: false }>;

/** Asks, and holds the button until there is an answer. What was refused is said beside it. */
export function useAsk(ask: Ask) {
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<Refusal>();
  const forget = useCallback(() => setRefused(undefined), []);
  const send = useCallback(
    async (request: SetupRequest): Promise<SetupAnswer | undefined> => {
      setAsking(true);
      setRefused(undefined);
      const answer = await ask(request);
      setAsking(false);
      // `stage` means that setup has moved on, and the screen with it.
      if (answer?.ok === false && answer.problem !== "stage") {
        setRefused(answer);
      }
      return answer;
    },
    [ask],
  );
  return { asking, forget, refused, send };
}

export function Refused(props: { readonly refusal: Refusal | undefined }): ReactElement {
  return (
    <p className="setup-refused" role="alert">
      {props.refusal && (REFUSED[props.refusal.problem] ?? REFUSED.server)}
    </p>
  );
}
