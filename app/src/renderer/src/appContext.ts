// What feature modules get from the app shell (App.tsx builds it every render) and how they plug in.
// Modules export commands, panels and buttons built from an AppCtx; App.tsx wires them in.
import type { EditorView } from '@codemirror/view'
import type { ReactNode } from 'react'
import type { IconNode } from 'lucide'
import type { View } from './Tabs'
import type { DocKind, Vault } from './vault'

export type AppCtx = {
  vault: Vault
  /** Opens a file by id in the active pane (at a line for notes); `inNewTab` opens a new tab. */
  openNote: (id: string, line?: number, inNewTab?: boolean) => void
  /** Follows a [[link]] target (creates a missing note, as a click does). */
  open: (target: string) => void
  /** Shows a view (note, graph…) in the active pane. */
  setView: (view: View | null, inNewTab?: boolean) => void
  /** Opens `view` in a separate window. */
  openInWindow: (view: View) => void
  /** Splits the active pane and shows `view` in the new one. */
  openInSplit: (view: View, dir: 'row' | 'column') => void
  /** The file shown in the active pane (any kind), if any. */
  activeFile: { id: string; path: string } | undefined
  /** The CodeMirror view of the active pane's note editor (null in reading view or for non-notes). */
  activeEditor: () => EditorView | null
  /** Creates a note / canvas / base in `folder` ('' or 'Folder/'), opens it and starts renaming it. */
  createFile: (folder?: string, kind?: DocKind) => void
  /** Left sidebar: show a tab ('files' | 'search' | 'tags' | 'bookmarks' | 'trash' or a module's panel id). */
  showLeft: (tab: string) => void
  /** Right sidebar: show a tab ('backlinks' | 'outgoing' | 'outline' or a module's panel id). */
  showRight: (tab: string) => void
  /** Runs a search in the search panel. */
  search: (query: string) => void
  /** Opens a modal; `close` removes it. Only one at a time. */
  showModal: (render: (close: () => void) => ReactNode) => void
  /** The user's name (as colleagues see it). */
  userName: string
}

/** A command for the palette (Ctrl+P) and, with `hotkey`, the keyboard ("Mod+Shift+K", "Alt+D", "F2"). */
export type Command = { id: string; label: string; hotkey?: string; run: () => void }

/** A tab in the left or right sidebar. */
export type SidePanel = { id: string; side: 'left' | 'right'; title: string; icon: IconNode; render: () => ReactNode }
