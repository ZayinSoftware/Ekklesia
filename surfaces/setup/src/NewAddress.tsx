import { Button } from "@ekklesia/ui";
import type { ReactElement } from "react";

/** Where a screen about the web address is, and how it goes on. */
export interface AddressStep {
  readonly current: string;
  readonly steps: readonly string[];
  /** What the button says, once the address is chosen. */
  readonly label: string;
  /** The name it had, for an installation that is brought back. */
  readonly was?: string | undefined;
}

/** What another web address means for an installation that people use already (ADR 0135 §10). */
export function NewAddress(props: {
  readonly address: string;
  readonly was?: string | undefined;
}): ReactElement | undefined {
  return props.was === undefined ||
    props.address === "" ||
    props.address === props.was ? undefined : (
    <p>This is a new address. Everyone signs in again, and screens are paired again.</p>
  );
}

/** The way there, beside the button that brings it back to the address it had. */
export function OtherAddress(props: {
  readonly disabled: boolean;
  readonly open: () => void;
}): ReactElement {
  return (
    <Button disabled={props.disabled} onClick={props.open} size="lg" type="button" variant="quiet">
      Use a different address
    </Button>
  );
}
