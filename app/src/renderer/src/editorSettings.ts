// Personal editor settings (this computer only, not in the vault), as in Obsidian's Settings → Editor.
import { useSyncExternalStore } from 'react'

export type EditorSettings = {
  /** App shell: what a new tab shows. */
  defaultView: 'editing' | 'reading'
  /** App shell: editing mode of new tabs. */
  defaultMode: 'live' | 'source'
  /** App shell: show the editing mode in the status bar. */
  showModeInStatus: boolean
  /** App shell: the note name as an editable title above the text. */
  inlineTitle: boolean
  /** App shell: focus the editor of a newly opened tab. */
  alwaysFocus: boolean
  /** App shell: show Backlinks section at the bottom of every note. */
  backlinksInDoc: boolean
  /** Reading view: double-tap / double-click on note body switches to editing mode. */
  doubleTapToEdit: boolean
  /** Tabs: IDE-style deduplication — focus an already open tab instead of opening a duplicate. */
  reuseExistingTab: boolean
  /** Tabs: open clicked notes in a new tab by default instead of replacing the current tab. */
  openInNewTab: boolean
  foldHeading: boolean
  foldIndent: boolean
  lineNumbers: boolean
  indentGuides: boolean
  rtl: boolean
  autoPairBrackets: boolean
  autoPairMarkdown: boolean
  smartLists: boolean
  useTabs: boolean
  tabWidth: 2 | 4
  convertHtml: boolean
  spellcheck: boolean
  vim: boolean
}

export const EDITOR_DEFAULTS: EditorSettings = {
  defaultView: 'editing',
  defaultMode: 'live',
  showModeInStatus: true,
  inlineTitle: true,
  alwaysFocus: true,
  backlinksInDoc: false,
  doubleTapToEdit: true,
  reuseExistingTab: false,
  openInNewTab: false,
  foldHeading: true,
  foldIndent: true,
  lineNumbers: false,
  indentGuides: true,
  rtl: false,
  autoPairBrackets: true,
  autoPairMarkdown: true,
  smartLists: true,
  useTabs: true,
  tabWidth: 4,
  convertHtml: true,
  spellcheck: true,
  vim: false,
}

const KEY = 'bedrock.editor'
const listeners = new Set<() => void>()
let current: EditorSettings = read()

function read(): EditorSettings {
  try {
    return { ...EDITOR_DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return EDITOR_DEFAULTS
  }
}

export const getEditorSettings = () => current

export function setEditorSettings(patch: Partial<EditorSettings>) {
  current = { ...current, ...patch }
  localStorage.setItem(KEY, JSON.stringify(current))
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

/** The settings, re-rendering when they change. */
export const useEditorSettings = () => useSyncExternalStore(subscribe, getEditorSettings)
