import { Button, Dialog, IconButton, InlineNotice } from "@ekklesia/ui";
import { type DragEvent, type ReactElement, useRef, useState } from "react";
import { ShellIcon } from "./shell-icons.js";

/** Whether a drag carries files, the only thing an upload takes. */
export function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return [...event.dataTransfer.types].includes("Files");
}

/**
 * The shell's one way to upload a file (Settings → Branding first): a dialog with a place to drop it
 * and a button to choose it, and, in one small line, which files it takes. That line is the only
 * place those rules are always shown: a page shows them otherwise only when a file breaks them.
 * Where there is no pointer to drag with (a phone), the dialog doesn't offer to drop.
 *
 * The file input itself is the page's own (`onChoose` opens it), so a file chosen there is taken the
 * same way whether or not the dialog is open. While a file is on its way, the dialog says so and
 * can't be closed; a file it can't use is named inside it, and it stays open for another.
 */
export function UploadDialog(props: {
  readonly open: boolean;
  /** "Upload logo": what is uploaded, in two words. */
  readonly title: string;
  /** Which files it takes, in one short line: "PNG or SVG, up to 256 KB". */
  readonly rules: string;
  /** Opens the page's file chooser. */
  readonly onChoose: () => void;
  readonly onDrop: (file: File | undefined) => void;
  readonly onDismiss: () => void;
  readonly busy: boolean;
  /** Why the last file can't be used, while the dialog shows it. */
  readonly error?: string;
  readonly testId: string;
}): ReactElement {
  const [dragging, setDragging] = useState(false);
  const choose = useRef<HTMLButtonElement>(null);
  const over = (event: DragEvent<HTMLDivElement>): void => {
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = props.busy ? "none" : "copy";
    setDragging(!props.busy);
  };
  return (
    <Dialog
      className="ek-shell-upload-dialog"
      data-testid={props.testId}
      dismissible={!props.busy}
      initialFocusRef={choose}
      onDismiss={props.onDismiss}
      open={props.open}
      title={props.title}
    >
      <IconButton
        className="ek-shell-upload-dialog__close"
        data-testid={`${props.testId}-close`}
        disabled={props.busy}
        label="Close"
        onClick={props.onDismiss}
        variant="quiet"
      >
        <ShellIcon name="closeNavigation" />
      </IconButton>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only a drop target; Choose a file, inside it, is how a keyboard or a touch screen uploads. */}
      <div
        className="ek-shell-upload-dialog__drop"
        data-dragging={dragging ? "true" : undefined}
        data-testid={`${props.testId}-drop`}
        onDragEnter={over}
        onDragLeave={() => setDragging(false)}
        onDragOver={over}
        onDrop={(event) => {
          // Always taken from the browser, so a drop never opens the file in the Dashboard's place.
          event.preventDefault();
          setDragging(false);
          if (!props.busy) {
            props.onDrop(event.dataTransfer.files[0]);
          }
        }}
      >
        <ShellIcon name="logoChoose" size={28} />
        {props.busy ? (
          <span className="ek-shell-upload-dialog__lead" role="status">
            Uploading…
          </span>
        ) : (
          <>
            <span className="ek-shell-upload-dialog__lead ek-shell-upload-dialog__pointer">
              Drop an image here
            </span>
            <span className="ek-shell-upload-dialog__or ek-shell-upload-dialog__pointer">or</span>
          </>
        )}
        <Button
          data-testid={`${props.testId}-choose`}
          disabled={props.busy}
          onClick={props.onChoose}
          ref={choose}
        >
          Choose a file
        </Button>
        <span className="ek-shell-upload-dialog__rules">{props.rules}</span>
      </div>
      {props.error === undefined ? undefined : (
        <InlineNotice title="This file can't be used" tone="danger">
          <span data-testid={`${props.testId}-error`}>{props.error}</span>
        </InlineNotice>
      )}
    </Dialog>
  );
}
