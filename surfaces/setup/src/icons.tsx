import {
  ArchiveRestore,
  Check,
  ChevronRight,
  Church,
  CircleAlert,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileKey,
  FileUp,
  FlaskConical,
  Globe,
  HardDrive,
  Info,
  LoaderCircle,
  type LucideIcon,
  MoveRight,
  Network,
  Printer,
  Router,
  Server,
  Sparkles,
} from "lucide-react";
import type { ReactElement } from "react";

/** Every icon the page uses, imported from Lucide in this one file, as the shell does (ADR 0058). */
const ICONS = {
  anywhere: Globe,
  atChurch: Church,
  backup: ArchiveRestore,
  busy: LoaderCircle,
  cloudflare: Cloud,
  choose: FileUp,
  copy: Copy,
  done: Check,
  download: Download,
  elsewhere: Network,
  goes: ChevronRight,
  hide: EyeOff,
  kit: FileKey,
  moves: MoveRight,
  new: Sparkles,
  note: Info,
  opens: ExternalLink,
  print: Printer,
  router: Router,
  server: Server,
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
