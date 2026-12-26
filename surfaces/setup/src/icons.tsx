import {
  Check,
  Church,
  CircleAlert,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileKey,
  FlaskConical,
  Globe,
  HardDrive,
  Info,
  LoaderCircle,
  type LucideIcon,
  Network,
  Printer,
  Router,
} from "lucide-react";
import type { ReactElement } from "react";

/** Every icon the page uses, imported from Lucide in this one file, as the shell does (ADR 0058). */
const ICONS = {
  anywhere: Globe,
  atChurch: Church,
  busy: LoaderCircle,
  cloudflare: Cloud,
  done: Check,
  download: Download,
  elsewhere: Network,
  hide: EyeOff,
  kit: FileKey,
  note: Info,
  opens: ExternalLink,
  print: Printer,
  router: Router,
  show: Eye,
  storage: HardDrive,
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
