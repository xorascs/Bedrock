// Resolves Lucide icon names for team plugins, Obsidian community plugins and CSS callouts without pulling all ~1,500
// icons into the eager bundle: common icons are static; uncommon names load the full catalog lazily on first use.
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Bookmark,
  BookOpen,
  Bug,
  Calendar,
  CalendarCheck,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  ClipboardList,
  Clock,
  Code,
  Compass,
  Copy,
  Database,
  Dices,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FilePlus,
  Files,
  FileText,
  Filter,
  Flame,
  Folder,
  FolderOpen,
  Globe,
  Hash,
  Heart,
  Home,
  type IconNode,
  Image,
  Info,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Link,
  Link2,
  List,
  ListChecks,
  Lock,
  Mail,
  Map as MapIcon,
  Mic,
  Minus,
  Music,
  Paperclip,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  Puzzle,
  Quote,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Settings2,
  Share2,
  SlidersHorizontal,
  Sparkles,
  SquareCheck,
  Star,
  StickyNote,
  Table,
  Tag,
  Tags,
  Terminal,
  Trash2,
  TriangleAlert,
  Unlock,
  Upload,
  Users,
  Video,
  Waypoints,
  X,
  Zap,
} from 'lucide'

const COMMON_ICONS: Record<string, IconNode> = {
  ArrowLeft,
  ArrowRight,
  Bell,
  Bookmark,
  BookOpen,
  Bug,
  Calendar,
  CalendarCheck,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  ClipboardList,
  Clock,
  Code,
  Compass,
  Copy,
  Database,
  Dices,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FilePlus,
  Files,
  FileText,
  Filter,
  Flame,
  Folder,
  FolderOpen,
  Globe,
  Hash,
  Heart,
  Home,
  Image,
  Info,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Link,
  Link2,
  List,
  ListChecks,
  Lock,
  Mail,
  Map: MapIcon,
  Mic,
  Minus,
  Music,
  Paperclip,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  Puzzle,
  Quote,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Settings2,
  Share2,
  SlidersHorizontal,
  Sparkles,
  SquareCheck,
  Star,
  StickyNote,
  Table,
  Tag,
  Tags,
  Terminal,
  Trash2,
  TriangleAlert,
  Unlock,
  Upload,
  Users,
  Video,
  Waypoints,
  X,
  Zap,
}

/** Legacy Obsidian icon ids mapped to Lucide PascalCase names. */
const OBSIDIAN_ALIASES: Record<string, string> = {
  'calendar-with-checkmark': 'CalendarCheck',
  'checkbox-glyph': 'SquareCheck',
  checkmark: 'Check',
  cross: 'X',
  dice: 'Dices',
  document: 'FileText',
  documents: 'Files',
  'down-chevron-glyph': 'ChevronDown',
  gear: 'Settings',
  'magnifying-glass': 'Search',
  'popup-open': 'ExternalLink',
  reset: 'RotateCcw',
  'right-triangle': 'ChevronRight',
  'star-list': 'Star',
  trash: 'Trash2',
  vault: 'FolderOpen',
}

let allIcons: Record<string, IconNode> | null = null
let loadingAll: Promise<Record<string, IconNode>> | null = null

function pascalName(raw: string): string {
  const clean = raw.trim().replace(/^lucide-/, '')
  const alias = OBSIDIAN_ALIASES[clean.toLowerCase()]
  if (alias) return alias
  return clean.replace(/(^|[-_\s])([a-z0-9])/gi, (_m, _s, c: string) => c.toUpperCase())
}

function loadAllIcons(): Promise<Record<string, IconNode>> {
  if (allIcons) return Promise.resolve(allIcons)
  // Import iconsAndAliases directly (not 'lucide', which is statically imported across the UI) so Vite splits the full catalog into a lazy chunk.
  return (loadingAll ??= import(
    // @ts-expect-error lucide ships a single root .d.ts without subpath types
    'lucide/dist/esm/iconsAndAliases.mjs'
  ).then((m: Record<string, IconNode>) => (allIcons = m)))
}

/** Synchronous icon lookup: returns immediately for common/loaded icons, or Puzzle while lazily loading rare names. */
export function iconByName(name: string, onLoad?: (icon: IconNode) => void): IconNode {
  const key = pascalName(name)
  const hit = COMMON_ICONS[key] ?? allIcons?.[key]
  if (hit) return hit
  if (key && !allIcons) {
    void loadAllIcons()
      .then((all) => {
        const loaded = all[key]
        if (loaded) onLoad?.(loaded)
      })
      .catch(() => {})
  }
  return Puzzle
}

/** Async icon lookup for callouts and DOM helpers: skips loading the full Lucide chunk for common icons. */
export async function resolveIcon(name: string): Promise<IconNode | null> {
  const key = pascalName(name)
  if (!key) return null
  const hit = COMMON_ICONS[key] ?? allIcons?.[key]
  if (hit) return hit
  try {
    const all = await loadAllIcons()
    return all[key] ?? null
  } catch {
    return null
  }
}
