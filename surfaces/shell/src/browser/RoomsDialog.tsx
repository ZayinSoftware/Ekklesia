import { Button, ConfirmationDialog, Dialog, InlineNotice, TextInput } from "@ekklesia/ui";
import {
  type FormEvent,
  Fragment,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  archiveHostRoom,
  createHostRoom,
  type EkklesiaHostConfig,
  type HostDeviceList,
  HostProtocolError,
  type HostRoom,
  orderHostRooms,
  renameHostRoom,
} from "../host-protocol.js";
import { ActionMenu } from "./ActionMenu.js";
import { ROOM_NAME_MAX, tidyName } from "./devices.js";
import { gapAtRow, type RowDragHandleProps, useRowDrag } from "./row-drag.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * The church's rooms (ADR 0138 §2), in the order the Devices page lists them: adding, renaming,
 * ordering, and removing them. Each change is saved as it is made, so there is nothing to save or
 * lose, and Done only closes.
 *
 * A row is moved by its handle or from its menu, which does everything a drag can. Removing a room
 * leaves its devices paired, in no room, and says so first: the room itself can't be brought back,
 * since whatever named it still names the one that was removed.
 */
export interface RoomsDialogProps {
  readonly config: EkklesiaHostConfig;
  readonly open: boolean;
  readonly list: HostDeviceList;
  readonly adopt: (change: (list: HostDeviceList) => HostDeviceList) => void;
  readonly refresh: () => Promise<HostDeviceList | undefined>;
  /** Says a change aloud that is plain to see. */
  readonly onAnnounce: (words: string) => void;
  readonly onDismiss: () => void;
}

/** The one name being typed: a new room's, or a room's new one. */
type Editing = { readonly kind: "add" } | { readonly kind: "rename"; readonly roomId: string };

function devicesInRoom(list: HostDeviceList, roomId: string): number {
  return list.devices.filter((device) => !device.revoked && device.roomId === roomId).length;
}

function deviceCount(count: number): string {
  return `${count} ${count === 1 ? "device" : "devices"}`;
}

export function RoomsDialog(props: RoomsDialogProps): ReactElement {
  const { adopt, config, list, onAnnounce } = props;
  const { rooms } = list;
  const [typing, setEditing] = useState<Editing | undefined>(undefined);
  // A room removed somewhere else takes the renaming of it along.
  const editing =
    typing?.kind === "rename" && !rooms.some((room) => room.id === typing.roomId)
      ? undefined
      : typing;
  const [removing, setRemoving] = useState<HostRoom | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const addRef = useRef<HTMLButtonElement>(null);
  const refocusAdd = useRef(false);

  // A fresh start every time it opens. With no room yet, the first one's name is what comes next.
  const none = rooms.length === 0;
  const startsEmpty = useRef(none);
  startsEmpty.current = none;
  useEffect(() => {
    if (props.open) {
      setEditing(startsEmpty.current ? { kind: "add" } : undefined);
      setRemoving(undefined);
      setProblem(undefined);
    }
  }, [props.open]);

  // The control someone was on is gone with its row or its field, so the one that is always there
  // takes the focus.
  useEffect(() => {
    if (refocusAdd.current && addRef.current !== null) {
      refocusAdd.current = false;
      addRef.current.focus({ preventScroll: true });
    }
  });

  /** Makes one change, and answers whether it was made. After a failure what the page shows is the
   * server's, which may have made the change all the same: `made` tells from its list. What went wrong
   * is said here. */
  const change = async (
    make: () => Promise<void>,
    made: (rooms: readonly HostRoom[]) => boolean,
    failed: string,
  ): Promise<boolean> => {
    setBusy(true);
    setProblem(undefined);
    try {
      await make();
      return true;
    } catch (error) {
      const after = await props.refresh();
      if (after !== undefined && made(after.rooms)) {
        return true;
      }
      const stale = error instanceof HostProtocolError && error.code === "ROOMS_CHANGED";
      setProblem(stale ? "The rooms were changed somewhere else. Try again." : failed);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const move = async (roomId: string, to: number): Promise<void> => {
    const from = rooms.findIndex((room) => room.id === roomId);
    const moved = rooms[from];
    if (moved === undefined || to === from || to < 0 || to >= rooms.length) {
      return;
    }
    const next = rooms.filter((room) => room.id !== roomId);
    next.splice(to, 0, moved);
    // Shown at once, and read again from the server if it can't be saved.
    adopt((current) => ({ ...current, rooms: next }));
    const order = next.map((room) => room.id);
    const kept = await change(
      () => orderHostRooms(config, order),
      (after) =>
        after.length === order.length && after.every((room, index) => room.id === order[index]),
      "The order couldn't be saved.",
    );
    if (kept) {
      onAnnounce(`${moved.name} is now ${to + 1} of ${next.length}.`);
    }
  };

  const remove = async (room: HostRoom): Promise<void> => {
    const removed = await change(
      async () => {
        await archiveHostRoom(config, room.id);
        adopt((current) => ({
          devices: current.devices.map((device) =>
            device.roomId === room.id ? { ...device, roomId: undefined } : device,
          ),
          rooms: current.rooms.filter((candidate) => candidate.id !== room.id),
        }));
      },
      (after) => !after.some((candidate) => candidate.id === room.id),
      `${room.name} couldn't be removed.`,
    );
    if (removed) {
      onAnnounce(`${room.name} was removed.`);
    }
    refocusAdd.current = removed;
    setRemoving(undefined);
  };

  const { drag, handleProps } = useRowDrag<number>({
    disabled: busy || editing !== undefined,
    locate: (element, y) => {
      const row = element?.closest<HTMLElement>("[data-room-index]");
      const index = Number(row?.dataset.roomIndex);
      return row && Number.isInteger(index) ? gapAtRow(row, index, y) : undefined;
    },
    onDrop: (roomId, gap) => {
      const from = rooms.findIndex((room) => room.id === roomId);
      // Once the room has left its own place, every gap after it is one earlier.
      void move(roomId, gap > from ? gap - 1 : gap);
    },
    sameTarget: (left, right) => left === right,
  });
  const from = rooms.findIndex((room) => room.id === drag?.id);
  /** The gap the dragged room would land in, unless that is where it already is. */
  const gap =
    drag?.target === undefined || drag.target === from || drag.target === from + 1
      ? undefined
      : drag.target;

  const closeEditing = (): void => {
    refocusAdd.current = true;
    setEditing(undefined);
  };
  const removingCount = removing === undefined ? 0 : devicesInRoom(list, removing.id);
  return (
    <>
      <Dialog
        actions={
          <Button
            data-testid="rooms-done"
            disabled={busy}
            onClick={props.onDismiss}
            variant="primary"
          >
            Done
          </Button>
        }
        className="ek-shell-access-dialog"
        data-testid="rooms-dialog"
        dismissible={!busy}
        onDismiss={props.onDismiss}
        open={props.open}
        title="Rooms"
      >
        {none ? undefined : (
          <ul
            aria-label="Rooms"
            className="ek-shell-rows"
            data-dragging={drag === undefined ? undefined : "true"}
            data-testid="room-list"
          >
            {rooms.map((room, index) => (
              <Fragment key={room.id}>
                {gap === index ? <DropLine /> : undefined}
                <li
                  className="ek-shell-row ek-shell-row--movable"
                  data-dragging={drag?.id === room.id ? "true" : undefined}
                  data-room-index={index}
                  data-testid={`room-${room.id}`}
                >
                  {editing?.kind === "rename" && editing.roomId === room.id ? (
                    <RoomNameForm
                      initial={room.name}
                      label={`New name for ${room.name}`}
                      onCancel={closeEditing}
                      made={(after, name) =>
                        after.find((candidate) => candidate.id === room.id)?.name === name
                      }
                      onDone={(name) => {
                        onAnnounce(`${room.name} is now ${name}.`);
                        closeEditing();
                      }}
                      onSubmit={async (name) => {
                        const kept = await renameHostRoom(config, room.id, name);
                        adopt((current) => ({
                          ...current,
                          rooms: current.rooms.map((candidate) =>
                            candidate.id === room.id ? { ...candidate, name: kept } : candidate,
                          ),
                        }));
                        return kept;
                      }}
                      refresh={props.refresh}
                      submitLabel="Save"
                    />
                  ) : (
                    <RoomRow
                      busy={busy}
                      devices={devicesInRoom(list, room.id)}
                      handleProps={handleProps(room.id)}
                      index={index}
                      onMove={(to) => void move(room.id, to)}
                      onRemove={() => setRemoving(room)}
                      onRename={() => {
                        setProblem(undefined);
                        setEditing({ kind: "rename", roomId: room.id });
                      }}
                      room={room}
                      rooms={rooms.length}
                    />
                  )}
                </li>
              </Fragment>
            ))}
            {gap === rooms.length ? <DropLine /> : undefined}
          </ul>
        )}
        {problem === undefined ? undefined : (
          <InlineNotice tone="danger">
            <span data-testid="rooms-problem">{problem}</span>
          </InlineNotice>
        )}
        {editing?.kind === "add" ? (
          <RoomNameForm
            initial=""
            label="New room"
            onCancel={closeEditing}
            made={(after, name) =>
              after.some(
                (candidate) =>
                  candidate.name === name && !rooms.some((room) => room.id === candidate.id),
              )
            }
            onDone={(name) => onAnnounce(`${name} was added.`)}
            onSubmit={async (name) => {
              const room = await createHostRoom(config, name);
              adopt((current) => ({ ...current, rooms: [...current.rooms, room] }));
              return room.name;
            }}
            placeholder={none ? "Sanctuary" : undefined}
            refresh={props.refresh}
            submitLabel="Add"
          />
        ) : (
          <div>
            <Button
              data-testid="room-add"
              disabled={busy}
              onClick={() => {
                setProblem(undefined);
                setEditing({ kind: "add" });
              }}
              ref={addRef}
              size="sm"
            >
              Add room
            </Button>
          </div>
        )}
      </Dialog>
      <ConfirmationDialog
        busy={busy}
        confirmLabel="Remove room"
        data-testid="room-remove-dialog"
        description={
          removingCount === 0
            ? "No device is in it. This can't be undone."
            : `Its ${deviceCount(removingCount)} ${removingCount === 1 ? "stays" : "stay"} paired, in no room. This can't be undone.`
        }
        onCancel={() => setRemoving(undefined)}
        onConfirm={() => (removing === undefined ? undefined : void remove(removing))}
        open={props.open && removing !== undefined}
        title={`Remove ${removing?.name ?? "this room"}?`}
        tone="destructive"
      />
    </>
  );
}

/** Where the dragged room would land. */
function DropLine(): ReactElement {
  return (
    <li aria-hidden="true" className="ek-shell-rows__drop" data-testid="room-drop-indicator" />
  );
}

function RoomRow(props: {
  readonly room: HostRoom;
  readonly index: number;
  readonly rooms: number;
  readonly devices: number;
  readonly busy: boolean;
  readonly handleProps: RowDragHandleProps;
  readonly onMove: (to: number) => void;
  readonly onRename: () => void;
  readonly onRemove: () => void;
}): ReactElement {
  const { index, room } = props;
  return (
    <>
      <span
        aria-hidden="true"
        className="ek-shell-arrange__handle"
        data-disabled={props.busy ? "true" : undefined}
        data-testid={`drag-room-${room.id}`}
        title="Drag to move"
        {...props.handleProps}
      >
        <ShellIcon name="dragHandle" />
      </span>
      <span className="ek-shell-row__copy">
        <span className="ek-shell-row__name">{room.name}</span>
        <span className="ek-shell-row__details">{deviceCount(props.devices)}</span>
      </span>
      <ActionMenu
        disabled={props.busy}
        items={[
          {
            icon: "roomRename",
            id: "rename",
            label: "Rename",
            onSelect: props.onRename,
            testId: `room-${room.id}-rename`,
          },
          {
            disabled: index === 0,
            icon: "moveUp",
            id: "up",
            label: "Move up",
            movesItem: true,
            onSelect: () => props.onMove(index - 1),
            testId: `room-${room.id}-up`,
          },
          {
            disabled: index === props.rooms - 1,
            icon: "moveDown",
            id: "down",
            label: "Move down",
            movesItem: true,
            onSelect: () => props.onMove(index + 1),
            testId: `room-${room.id}-down`,
          },
          {
            icon: "roomRemove",
            id: "remove",
            label: "Remove room",
            onSelect: props.onRemove,
            separatorBefore: true,
            testId: `room-${room.id}-remove`,
          },
        ]}
        label={`${room.name} actions`}
        testId={`room-${room.id}-actions`}
      />
    </>
  );
}

/**
 * Typing a room's name, in place. A refusal says why beneath it and keeps what was typed. After a new
 * room is added the field is ready for the next one, since a church usually has several to name.
 */
function RoomNameForm(props: {
  readonly label: string;
  readonly initial: string;
  readonly submitLabel: string;
  readonly placeholder?: string | undefined;
  /** Answers with the name as the server keeps it, or rejects with its refusal. */
  readonly onSubmit: (name: string) => Promise<string>;
  /** After a failure that says nothing about the change, whether the rooms read again have it. */
  readonly made: (rooms: readonly HostRoom[], name: string) => boolean;
  readonly refresh: () => Promise<HostDeviceList | undefined>;
  /** The name is stored. */
  readonly onDone: (name: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const errorId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(props.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    field.current?.select();
    field.current?.focus();
  }, []);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const next = tidyName(name);
    if (busy || next === "") {
      return;
    }
    if (next === props.initial) {
      props.onCancel();
      return;
    }
    setBusy(true);
    setError(undefined);
    const done = (kept: string): void => {
      setName("");
      props.onDone(kept);
    };
    try {
      done(await props.onSubmit(next));
    } catch (caught) {
      const code = caught instanceof HostProtocolError ? caught.code : undefined;
      if (code === "ROOM_NAME_TAKEN" || code === "ROOM_LIMIT_REACHED") {
        setError(
          code === "ROOM_NAME_TAKEN"
            ? "Another room has this name."
            : "No more rooms can be added.",
        );
        return;
      }
      const after = await props.refresh();
      if (after !== undefined && props.made(after.rooms, next)) {
        done(next);
      } else {
        setError(
          code === "ROOMS_CHANGED" ? "That room was removed." : "It couldn't be saved. Try again.",
        );
      }
    } finally {
      setBusy(false);
      field.current?.focus();
    }
  };
  return (
    <form
      className="ek-shell-room-form"
      data-testid="room-name-form"
      noValidate
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // Closes the field, not the dialog around it.
          event.preventDefault();
          event.stopPropagation();
          props.onCancel();
        }
      }}
      onSubmit={(event) => void submit(event)}
    >
      <TextInput
        aria-describedby={error === undefined ? undefined : errorId}
        aria-invalid={error === undefined ? undefined : true}
        aria-label={props.label}
        autoComplete="off"
        className="ek-shell-room-form__field"
        data-testid="room-name"
        maxLength={ROOM_NAME_MAX}
        onChange={(event) => {
          setName(event.target.value);
          setError(undefined);
        }}
        placeholder={props.placeholder}
        readOnly={busy}
        ref={field}
        value={name}
      />
      <Button data-testid="room-name-save" disabled={busy || tidyName(name) === ""} type="submit">
        {props.submitLabel}
      </Button>
      <Button
        data-testid="room-name-cancel"
        disabled={busy}
        onClick={props.onCancel}
        variant="quiet"
      >
        Cancel
      </Button>
      {error === undefined ? undefined : (
        <span
          className="ek-field__error ek-shell-room-form__error"
          data-testid="room-name-error"
          id={errorId}
          role="alert"
        >
          {error}
        </span>
      )}
    </form>
  );
}
