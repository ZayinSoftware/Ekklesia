import { Field, IconButton, TextInput } from "@ekklesia/ui";
import { type ReactElement, type ReactNode, useState } from "react";
import { Icon } from "./icons.js";

/** A password, which can be looked at: a phone's keyboard makes slips that dots hide. */
export function PasswordField(props: {
  readonly autoComplete: "current-password" | "new-password" | "off";
  readonly change: (password: string) => void;
  readonly error?: string | undefined;
  readonly hint?: ReactNode;
  readonly value: string;
}): ReactElement {
  const [visible, setVisible] = useState(false);
  return (
    <Field error={props.error} hint={props.hint} label="Password">
      {(control) => (
        <span className="setup-password">
          <TextInput
            {...control}
            autoCapitalize="none"
            autoComplete={props.autoComplete}
            autoCorrect="off"
            onChange={({ target }) => props.change(target.value)}
            spellCheck={false}
            type={visible ? "text" : "password"}
            value={props.value}
          />
          <IconButton
            aria-pressed={visible}
            label="Show the password"
            onClick={() => setVisible(!visible)}
            type="button"
            variant="quiet"
          >
            <Icon name={visible ? "hide" : "show"} />
          </IconButton>
        </span>
      )}
    </Field>
  );
}
