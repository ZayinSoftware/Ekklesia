import {
  Check,
  Church,
  CircleAlert,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  Globe,
  Info,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react";
import type { ReactElement } from "react";

/** Every icon the page uses, imported from Lucide in this one file, as the shell does (ADR 0058). */
const ICONS = {
  anywhere: Globe,
  atChurch: Church,
  busy: LoaderCircle,
  done: Check,
  download: Download,
  hide: EyeOff,
  note: Info,
  show: Eye,
  trial: FlaskConical,
  trouble: CircleAlert,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** An icon beside words that say the same: it is never read out. */
export function Icon(props: { readonly name: IconName; readonly size?: number }): ReactElement {
  const Drawn = ICONS[props.name];
  return (
    <Drawn
      aria-hidden="true"
      className={`setup-icon setup-icon--${props.name}`}
      size={props.size ?? 20}
      strokeWidth={2}
    />
  );
}
