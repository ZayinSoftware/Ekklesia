import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Blocks,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleUserRound,
  Clock,
  Compass,
  DatabaseBackup,
  EllipsisVertical,
  Folder,
  FolderInput,
  FolderOutput,
  FolderPlus,
  FolderTree,
  Globe,
  GripVertical,
  Image,
  ImagePlus,
  KeyRound,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  type LucideIcon,
  Mail,
  Menu,
  MonitorPlay,
  MonitorSmartphone,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PcCase,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  RotateCw,
  Server,
  Settings,
  ShieldCheck,
  SunMoon,
  Tag,
  Trash2,
  TriangleAlert,
  Tv,
  Undo2,
  Upload,
  UserPlus,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import type { ReactElement } from "react";

/**
 * Every icon the shell uses, imported from Lucide in this one file (ADR 0058).
 *
 * Lucide is Ekklesia's icon vocabulary. Importing each icon by name keeps the bundle to exactly the
 * icons named here, and keeping them in one place keeps the vocabulary reviewable: an icon is chosen
 * for a meaning, once, rather than per call site.
 *
 * There is deliberately **no per-module entry**. Every module is drawn with the one generic
 * {@link SHELL_ICONS.module} until modules can declare their own icon through the module navigation
 * contract; a table of known module ids here would be a second, host-owned answer to a question the
 * module should own.
 */
export const SHELL_ICONS = Object.freeze({
  /** What a module can do (ADR 0143 §9): each beside its words, in Install's window. */
  accessAccounts: UserRound,
  accessFiles: Image,
  accessNames: UsersRound,
  accessScreens: MonitorPlay,
  accessService: Globe,
  accessSignUp: UserPlus,
  account: CircleUserRound,
  /** Settings → Devices: adding a device. */
  addDevice: Plus,
  /** Leaving a module's own navigation for the list of every module. */
  allModules: ArrowLeft,
  appearance: SunMoon,
  /** Something is wrong, or missing, beside the words that say what. */
  attention: CircleAlert,
  /** An update that is planned for the night. */
  atNight: Moon,
  /** The server is back, and has what got no answer when it went away. */
  backAndSaved: CircleCheck,
  /** The Dashboard is away for a moment. */
  briefly: Clock,
  /** The server is doing it now. Turns, unless motion is reduced. */
  busy: LoaderCircle,
  closeNavigation: X,
  collapseSidebar: PanelLeftClose,
  /** A navigation item that opens in place into the pages beneath it: points right while closed,
   * down while open. */
  disclosure: ChevronRight,
  /** On the Overview: a part of setup that is done. */
  done: Check,
  /** Going back to the version before an update. */
  goBack: Undo2,
  /** The Dashboard goes away soon. */
  goesAway: Clock,
  /** Grabbing an item to drag it to a new place (Settings → Navigation). */
  dragHandle: GripVertical,
  /** At the end of a row that opens something. */
  openItem: ChevronRight,
  /** What a device is, on its row (ADR 0138 §1). */
  deviceComputer: PcCase,
  deviceScreen: Tv,
  roomRemove: Trash2,
  roomRename: Pencil,
  /** Opening a menu of actions on one item. */
  moreActions: EllipsisVertical,
  expandSidebar: PanelLeftOpen,
  /** An administrator's navigation group with no icon of its own (ADR 0067). */
  group: Folder,
  groupDelete: Trash2,
  groupEdit: Pencil,
  groupNew: FolderPlus,
  /** The box a church's logo is dropped on or chosen through (Settings → Branding). */
  logoUpload: ImagePlus,
  /** On a logo in Settings → Branding: upload another, and remove it. */
  logoChoose: Upload,
  logoRemove: Trash2,
  module: Blocks,
  moveDown: ArrowDown,
  moveIntoGroup: FolderInput,
  moveOutOfGroup: FolderOutput,
  moveUp: ArrowUp,
  /** Beside the church's name in Settings → Branding, which is edited where it is shown. */
  nameEdit: Pencil,
  openNavigation: Menu,
  overview: LayoutDashboard,
  /** A link that leaves the Dashboard, in a tab of its own. */
  opensElsewhere: ArrowUpRight,
  /** What an update can't undo; turning a module on or off, and removing it. */
  noWayBack: Undo2,
  power: Power,
  /** The server has a newer Dashboard than this page. */
  reload: RefreshCw,
  remove: Trash2,
  restart: RotateCw,
  /** A change stored on the server: beside the word Saved, never instead of it. */
  saved: Check,
  /** The picked pill of a group of choices, before its name (`PillChoiceGroup`). */
  selectedChoice: Check,
  settings: Settings,
  /** Accounts, the directory of everyone who can sign in (ADR 0097 design §3.2). */
  settingsAccounts: UsersRound,
  /** Roles & Access (ADR 0097). */
  settingsAccess: ShieldCheck,
  settingsBranding: Palette,
  settingsDevices: MonitorSmartphone,
  settingsDiscover: Compass,
  /** Email, how the installation sends it (ADR 0107). */
  settingsEmail: Mail,
  settingsNavigation: FolderTree,
  settingsSystem: Server,
  /** Settings → System's facts (ADR 0130): backups, certificates, and the version. */
  systemBackups: DatabaseBackup,
  systemCertificates: LockKeyhole,
  systemTimeZone: Clock,
  systemVersion: Tag,
  signOut: LogOut,
  /** There is a newer version of the platform (ADR 0152). */
  update: ArrowUp,
  /** Something didn't go as it should. */
  warning: TriangleAlert,
  /** Your access, in the account area (ADR 0097 design §3.13). */
  yourAccess: KeyRound,
} satisfies Record<string, LucideIcon>);

export type ShellIconName = keyof typeof SHELL_ICONS;

/** The size every navigation icon is drawn at, which the stylesheet lines nested items up against. */
export const SHELL_ICON_SIZE = 20;

/**
 * A decorative icon. Always hidden from assistive technology: every control that shows one also
 * has a text name, visible or not, so an icon never carries meaning on its own. The stroke follows
 * the surrounding text colour, so icons take their colour from the design tokens like text does.
 */
export function ShellIcon(props: {
  readonly name: ShellIconName;
  readonly size?: number;
}): ReactElement {
  const Icon = SHELL_ICONS[props.name];
  return (
    <Icon
      aria-hidden="true"
      data-icon={props.name}
      focusable="false"
      size={props.size ?? SHELL_ICON_SIZE}
      strokeWidth={1.75}
    />
  );
}
