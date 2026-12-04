import type { ReactElement } from "react";

/**
 * The shape the **consuming** module publishes alongside its capability, restated here as this
 * module's understanding of it. Ekklesia neither defines nor validates it: a contribution's input is
 * a domain contract between two modules, versioned by the consumer's capability version, and the
 * platform carries it as opaque JSON (ADR 0041).
 */
export interface SummaryInput {
  readonly heading?: unknown;
  readonly count?: unknown;
}

export function SummaryCard({ input }: { readonly input: SummaryInput }): ReactElement {
  const heading = typeof input.heading === "string" ? input.heading : "Example";
  const count = typeof input.count === "number" ? input.count : 0;

  return (
    <section className="summary-card" data-testid="summary-card">
      <h2 className="summary-card__heading">{heading}</h2>
      <p className="summary-card__count">{`${count} record(s)`}</p>
    </section>
  );
}
