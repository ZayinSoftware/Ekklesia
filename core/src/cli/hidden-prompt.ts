import { NewPasswordPromptError } from "./new-password-prompt.js";

/**
 * Reads one line from the terminal without echoing it, for the host commands that ask for a new
 * password (ADR 0101 §8): the initial owner, and the owner's terminal reset (ADR 0117 §5). No
 * dependency is added for this: a hidden field needs only Node's own raw-mode standard input.
 *
 * Ctrl-C cancels with "Cancelled. No changes were made."; backspace and delete correct a mistyped
 * character in a field nobody can see. The caller checks that standard input is a terminal first.
 */
export function promptHidden(prompt: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const input = process.stdin;
    // Echo goes off before the prompt appears, so nothing typed ahead of it is ever shown.
    input.setRawMode(true);
    process.stdout.write(prompt);
    input.resume();
    input.setEncoding("utf8");
    let value = "";
    const finish = (settle: () => void): void => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write("\n");
      settle();
    };
    const onData = (chunk: string): void => {
      for (const character of chunk) {
        if (character === "\r" || character === "\n" || character === "\u0004") {
          finish(() => resolve(value));
          return;
        }
        if (character === "\u0003") {
          finish(() => reject(new NewPasswordPromptError("Cancelled. No changes were made.")));
          return;
        }
        // Backspace and delete, so a mistyped character can be corrected in a field nobody can see.
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };
    input.on("data", onData);
  });
}
