import { type ReactElement, useState } from "react";
import { WAITS } from "./copy.js";
import { Icon } from "./icons.js";
import { Step } from "./layout.js";
import type { Progress } from "./progress.js";

/** Work that takes minutes: how far it is, and that nobody has to wait for it here. */
export function ProgressScreen(props: {
  readonly current: string;
  readonly progress: Progress;
  readonly steps: readonly string[];
  readonly title: string;
  readonly waits?: boolean | undefined;
}): ReactElement {
  const { progress, title } = props;
  // Work that goes over its steps a second time, as after a new tunnel, is as far as it was.
  const [farthest, setFarthest] = useState({ progress, title });
  if (title !== farthest.title || progress.percent > farthest.progress.percent) {
    setFarthest({ progress, title });
  }
  const { at, left, parts, percent } = farthest.progress;
  return (
    <Step current={props.current} steps={props.steps} title={title}>
      <div
        aria-label="Progress"
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="setup-track"
        role="progressbar"
      >
        <svg aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 100 1">
          <rect height="1" width={Math.max(percent, 2)} />
        </svg>
      </div>
      <ol className="setup-panel setup-parts">
        {parts.map((part, index) => (
          <li
            aria-current={index === at ? "step" : undefined}
            data-later={index > at || undefined}
            key={part}
          >
            {index > at ? (
              <span className="setup-parts__later" />
            ) : (
              <Icon name={index < at ? "done" : "busy"} />
            )}
            {part}
          </li>
        ))}
      </ol>
      <p aria-live="polite" className="ek-visually-hidden">
        {parts[at]}
      </p>
      <p>{props.waits ? WAITS : left} You can close this page and come back.</p>
    </Step>
  );
}
