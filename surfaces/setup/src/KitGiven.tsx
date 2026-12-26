import {
  type BackupPlace,
  isKitGroup,
  KIT_GROUPS,
  LARGEST_KIT_FILE,
  type RecoveryKit,
  readKitGroup,
  readKitGroups,
  readRecoveryKitFile,
  type SetupRequest,
  wrongKitGroups,
} from "@ekklesia/setup-link";
import { Button, TextInput } from "@ekklesia/ui";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { type Ask, Refused, useAsk } from "./asking.js";
import { KIT_PROBLEM } from "./copy.js";
import { Icon } from "./icons.js";
import { Actions, Step } from "./layout.js";

/** A kit as a person gave it. Its file knows where the backups are too. */
export interface GivenKit {
  readonly code: string;
  readonly place?: Omit<BackupPlace, "label">;
}

const given = ({ code, domain, password, share, username }: RecoveryKit): GivenKit => {
  const [server = "", ...folder] = share.slice(2).split("/");
  return {
    code,
    place: {
      folder: folder.join("/"),
      password,
      server: server.toLowerCase(),
      username: domain === undefined ? username : `${domain}\\${username}`,
    },
  };
};

/** The kit in a file, or nothing: a photo, say, or a page that another program saved again. */
async function readKit(file: File): Promise<GivenKit | undefined> {
  try {
    const kit =
      file.size > LARGEST_KIT_FILE
        ? undefined
        : readRecoveryKitFile(new Uint8Array(await file.arrayBuffer()));
    return kit && given(kit);
  } catch {
    // It was moved or taken away since it was chosen.
    return undefined;
  }
}

/** A step of whichever steps these are: the kit is asked for before a restore, and after a restart. */
interface KitStep {
  readonly current: string;
  readonly steps: readonly string[];
  /** What else can be done than to give it. */
  readonly otherwise?: ReactNode;
}

/** The kit's file, chosen, or dropped anywhere on the page. It is read in the browser. */
export function KitFileScreen(
  props: KitStep & {
    readonly children?: ReactNode;
    /** What is being done with the kit that was given. */
    readonly doing?: string | undefined;
    readonly give: (kit: GivenKit) => void;
    readonly note?: string;
    readonly paper: () => void;
  },
): ReactElement {
  const { doing, give } = props;
  const [wrong, setWrong] = useState(false);
  const [over, setOver] = useState(false);
  const busy = doing !== undefined;
  const take = useCallback(
    async (file: File | undefined): Promise<void> => {
      if (busy || file === undefined) {
        return;
      }
      setWrong(false);
      const kit = await readKit(file);
      if (kit === undefined) {
        setWrong(true);
      } else {
        give(kit);
      }
    },
    [busy, give],
  );
  // Beside the box too: there the browser would leave this page and open the file.
  useEffect(() => {
    function drag(event: DragEvent): void {
      event.preventDefault();
      setOver(event.type === "dragover");
      if (event.type === "drop") {
        void take(event.dataTransfer?.files[0]);
      }
    }
    const names = ["dragover", "dragleave", "drop"] as const;
    for (const name of names) {
      window.addEventListener(name, drag);
    }
    return () => {
      for (const name of names) {
        window.removeEventListener(name, drag);
      }
    };
  }, [take]);
  return (
    <Step current={props.current} steps={props.steps} title="Your recovery kit">
      {props.note && <p>{props.note}</p>}
      {busy ? (
        <p aria-live="polite" className="setup-waiting">
          <Icon name="busy" />
          {doing}
        </p>
      ) : (
        <>
          <label className="setup-file" data-over={over || undefined}>
            <input
              accept="application/pdf,.pdf"
              className="ek-visually-hidden"
              onChange={({ target }) => {
                void take(target.files?.[0]);
                // So that the same file can be chosen once more.
                target.value = "";
              }}
              type="file"
            />
            <Icon name="choose" size={34} />
            <span className="setup-file__choose">Choose the file</span>
            <span className="setup-file__drop">Drop the file here</span>
          </label>
          <p className="setup-refused" role="alert">
            {wrong ? KIT_PROBLEM.file : undefined}
          </p>
          {props.children}
          <Button onClick={props.paper} size="lg" variant="secondary">
            Type it from paper
          </Button>
          {props.otherwise}
        </>
      )}
    </Step>
  );
}

export const NO_GROUPS: readonly string[] = Array.from({ length: KIT_GROUPS }, () => "");

/** The code, a box for each of its groups, and at once which one was read wrong. */
function KitCode(props: {
  readonly change: (groups: readonly string[]) => void;
  readonly groups: readonly string[];
}): ReactElement {
  const { groups } = props;
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const wrong = wrongKitGroups(groups).filter((place) => groups[place]?.length === 4);

  function type(place: number, typed: string): void {
    const pasted = readKitGroups(typed);
    if (pasted.length === KIT_GROUPS) {
      props.change(pasted.map((group) => group.slice(0, 4)));
      boxes.current.at(-1)?.focus();
      return;
    }
    // What is more than a group goes on in the next box, unless that has something already.
    const [group = "", ...more] = readKitGroup(typed).match(/.{1,4}/gu) ?? [];
    const next = [...groups];
    next[place] = group;
    for (const [index, rest] of more.entries()) {
      const to = place + 1 + index;
      if (to < KIT_GROUPS && !groups[to]) {
        next[to] = rest;
      }
    }
    props.change(next);
    if (group.length === 4) {
      const open = next.findIndex((one, index) => index > place && one.length < 4);
      boxes.current[open]?.focus();
    }
  }
  return (
    <>
      <fieldset className="setup-groups">
        <legend className="ek-visually-hidden">Code</legend>
        {groups.map((group, place) => (
          <TextInput
            aria-invalid={wrong.includes(place) || undefined}
            aria-label={`Group ${place + 1}`}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            className="setup-code"
            data-right={isKitGroup(group, place) || undefined}
            // biome-ignore lint/suspicious/noArrayIndexKey: a group is its place
            key={place}
            onChange={({ target }) => type(place, target.value)}
            onKeyDown={({ key }) => {
              if (key === "Backspace" && group === "") {
                boxes.current[place - 1]?.focus();
              }
            }}
            ref={(box) => {
              boxes.current[place] = box;
            }}
            spellCheck={false}
            value={group}
          />
        ))}
      </fieldset>
      <p className="setup-refused" role="alert">
        {wrong.length > 0 && (
          <>
            <Icon name="trouble" size={18} />
            {KIT_PROBLEM.groups(wrong)}
          </>
        )}
      </p>
    </>
  );
}

/** The kit's code, typed from its page. */
export function KitPaperScreen(
  props: KitStep & {
    readonly asking?: boolean;
    readonly change: (groups: readonly string[]) => void;
    readonly children?: ReactNode;
    readonly give: (kit: GivenKit) => void;
    readonly groups: readonly string[];
  },
): ReactElement {
  const { groups } = props;
  const whole = wrongKitGroups(groups).length === 0;
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (whole) {
      props.give({ code: groups.join("") });
    }
  }
  return (
    <Step current={props.current} steps={props.steps} title="Type the code">
      <form className="setup-form" noValidate onSubmit={submit}>
        <KitCode change={props.change} groups={groups} />
        {props.children}
        <Actions>
          <Button disabled={!whole || props.asking} size="lg" type="submit" variant="primary">
            Continue
          </Button>
          {props.otherwise}
        </Actions>
      </form>
    </Step>
  );
}

/** The kit for a server that knows which one it has to be: its code is all that is sent. */
export function KitAskScreen(
  props: KitStep & {
    readonly ask: Ask;
    readonly note?: string;
    readonly request: (code: string) => SetupRequest;
    readonly taken?: () => void;
  },
): ReactElement {
  const { current, otherwise, request, steps, taken } = props;
  const [paper, setPaper] = useState(false);
  const [groups, setGroups] = useState(NO_GROUPS);
  const { asking, forget, refused, send } = useAsk(props.ask);
  const give = useCallback(
    ({ code }: GivenKit): void =>
      void send(request(code)).then((answer) => {
        if (answer?.ok) {
          taken?.();
        }
      }),
    [request, send, taken],
  );
  const problem =
    refused?.problem === "kit" ? (
      <p className="setup-refused" role="alert">
        {KIT_PROBLEM.code}
      </p>
    ) : (
      <Refused refusal={refused} />
    );
  return paper ? (
    <KitPaperScreen
      asking={asking}
      change={(typed) => {
        setGroups(typed);
        forget();
      }}
      current={current}
      give={give}
      groups={groups}
      otherwise={otherwise}
      steps={steps}
    >
      {problem}
    </KitPaperScreen>
  ) : (
    <KitFileScreen
      current={current}
      doing={asking ? "Checking the kit" : undefined}
      give={give}
      {...(props.note === undefined ? {} : { note: props.note })}
      otherwise={otherwise}
      paper={() => {
        setPaper(true);
        forget();
      }}
      steps={steps}
    >
      {problem}
    </KitFileScreen>
  );
}
