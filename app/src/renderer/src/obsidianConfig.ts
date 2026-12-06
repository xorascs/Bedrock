// Obsidian's .obsidian/*.json settings ↔ Bedrock's settings, both ways. Pure (tested): obsidianSync.ts reads and writes.
import type { Bookmark } from './bookmarkModel'

/** Bedrock's settings as the bridge sees them: each section a flat record (or a list). */
export type BridgeState = {
  vault: Record<string, string>
  editor: Record<string, unknown>
  render: Record<string, unknown>
  appearance: Record<string, unknown>
  core: Record<string, boolean>
  graph: Record<string, unknown>
  /** command id → hotkeys like "Mod+Shift+K" (the user's overrides). */
  hotkeys: Record<string, string[]>
  /** Enabled CSS snippets (names). */
  snippets: string[]
  /** Enabled community plugins (ids). */
  community: string[]
  /** Bookmarks in Obsidian's shape (paths); obsidianSync.ts converts to and from Bedrock's (ids). */
  bookmarks: ObsidianBookmark[]
}
export type Section = keyof BridgeState
export type Patch = { [S in Section]?: S extends 'snippets' | 'community' | 'bookmarks' ? BridgeState[S] : Record<string, unknown> }

export type ObsidianBookmark =
  | { type: 'file'; path: string; subpath?: string; title?: string }
  | { type: 'folder'; path: string; title?: string }
  | { type: 'search'; query: string; title?: string }
  | { type: 'graph'; title?: string }
  | { type: 'url'; url: string; title?: string }
  | { type: 'group'; title: string; items: ObsidianBookmark[] }

export const OBSIDIAN_FILES = ['app.json', 'appearance.json', 'hotkeys.json', 'daily-notes.json', 'templates.json', 'zk-prefixer.json', 'core-plugins.json', 'graph.json', 'community-plugins.json', 'bookmarks.json'] as const
export type ObsidianFile = (typeof OBSIDIAN_FILES)[number]

/** Obsidian core plugin id → Bedrock module id. */
export const CORE_IDS: Record<string, string> = {
  graph: 'graph', canvas: 'canvas', bases: 'bases', 'daily-notes': 'daily', templates: 'templates', 'zk-prefixer': 'unique', bookmarks: 'bookmarks',
  backlink: 'backlinks', 'outgoing-link': 'outgoing', outline: 'outline', 'tag-pane': 'tags', 'page-preview': 'preview', 'word-count': 'wordcount',
  'note-composer': 'composer', 'audio-recorder': 'recorder', slides: 'slides', webviewer: 'webviewer', 'file-recovery': 'history', publish: 'publish',
  'random-note': 'random', switcher: 'switcher', workspaces: 'workspaces',
}

/** Obsidian command id → Bedrock command id (hotkeys.json); community plugins' "<plugin>:<command>" map to "plugin:<plugin>:<command>". */
export const COMMAND_IDS: Record<string, string> = {
  'switcher:open': 'switcher', 'command-palette:open': 'palette', 'daily-notes': 'daily', 'daily-notes:goto-prev': 'daily-prev', 'daily-notes:goto-next': 'daily-next',
  'graph:open': 'graph', 'graph:open-local': 'local-graph', 'random-note': 'random', 'zk-prefixer': 'unique', 'insert-template': 'template',
  'editor:toggle-source': 'source', 'markdown:toggle-preview': 'reading', 'workspace:split-vertical': 'split-right', 'workspace:split-horizontal': 'split-down',
  'workspace:toggle-pin': 'pin-tab', 'file-explorer:new-file': 'new', 'canvas:new-file': 'new-canvas', 'bases:new-file': 'new-base', 'audio-recorder:start': 'audio-record',
  'slides:start': 'slides', 'editor:toggle-fold': 'toggle-fold', 'editor:fold-all': 'fold-all', 'editor:unfold-all': 'unfold-all', 'global-search:open': 'search',
  'editor:insert-callout': 'insert-callout', 'editor:insert-table': 'insert-table', 'editor:insert-link': 'add-internal-link', 'workspace:open-in-new-window': 'open-in-window',
  'file-explorer:move-file': 'move-file', 'workspace:edit-file-title': 'rename', 'app:delete-file': 'delete', 'publish:view-changes': 'publish',
}
const COMMANDS_BACK = Object.fromEntries(Object.entries(COMMAND_IDS).map(([o, b]) => [b, o]))
export const bedrockCommand = (id: string) => COMMAND_IDS[id] ?? (id.includes(':') && !id.startsWith('plugin:') ? `plugin:${id}` : id)
export const obsidianCommand = (id: string) => COMMANDS_BACK[id] ?? (id.startsWith('plugin:') ? id.slice('plugin:'.length) : id)

type Json = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
/** Keeps only defined values, so a missing key changes nothing. */
/** Obsidian names templates without ".md" ("Templates/day"); Bedrock keeps the file's path. */
const templateIn = (v: unknown) => (typeof v === 'string' ? (v && !/\.md$/i.test(v) ? `${v}.md` : v) : undefined)
const templateOut = (v: string | undefined) => (v ?? '').replace(/\.md$/i, '')
const defined = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))

/** Obsidian's attachmentFolderPath ("/", "./", "./sub", "folder") as Bedrock's location settings. */
export function attachmentFromObsidian(p: string): Json {
  if (p === '/' || p === '') return { attachmentLocation: 'root' }
  if (p === './' || p === '.') return { attachmentLocation: 'current' }
  if (p.startsWith('./')) return { attachmentLocation: 'subfolder', attachmentSubfolder: p.slice(2).replace(/\/+$/, '') }
  return { attachmentLocation: 'folder', attachmentFolder: p.replace(/^\/+|\/+$/g, '') }
}
export function attachmentToObsidian(v: Record<string, string>): string {
  if (v.attachmentLocation === 'root') return '/'
  if (v.attachmentLocation === 'current') return './'
  if (v.attachmentLocation === 'subfolder') return `./${v.attachmentSubfolder || 'attachments'}`
  return v.attachmentFolder || '/'
}

/** "Mod+Shift+K" ↔ { modifiers: ['Mod', 'Shift'], key: 'K' }. */
export function hotkeyToObsidian(h: string): { modifiers: string[]; key: string } {
  const parts = h.split('+')
  const key = h.endsWith('++') ? '+' : parts.pop()!
  return { modifiers: parts.filter(Boolean).map((m) => (m === 'Ctrl' ? 'Mod' : m)), key }
}
export function hotkeyFromObsidian(h: unknown): string | null {
  if (!h || typeof h !== 'object') return null
  const { modifiers, key } = h as { modifiers?: unknown; key?: unknown }
  if (typeof key !== 'string' || !key) return null
  const order = ['Mod', 'Alt', 'Shift']
  const mods = (Array.isArray(modifiers) ? modifiers : []).map((m) => (m === 'Ctrl' || m === 'Meta' ? 'Mod' : String(m)))
  return [...order.filter((m) => mods.includes(m)), key.length === 1 ? key.toUpperCase() : key].join('+')
}

/** Obsidian colour group colour {a, rgb} ↔ "#rrggbb". */
const rgbToHex = (rgb: unknown) => (typeof rgb === 'number' ? `#${(rgb & 0xffffff).toString(16).padStart(6, '0')}` : undefined)
const hexToRgb = (hex: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : 0)

/** What a .obsidian file says, as Bedrock settings. Unknown or invalid values are left out. */
export function fromObsidian(file: ObsidianFile, raw: unknown): Patch {
  const j = (raw && typeof raw === 'object' ? raw : {}) as Json
  switch (file) {
    case 'app.json': {
      const vault = defined({
        newNoteLocation: ['root', 'current', 'folder'].includes(j.newFileLocation as string) ? j.newFileLocation : undefined,
        newNoteFolder: str(j.newFileFolderPath),
        linkFormat: ['shortest', 'relative', 'absolute'].includes(j.newLinkFormat as string) ? j.newLinkFormat : undefined,
        useWikilinks: bool(j.useMarkdownLinks) === undefined ? undefined : j.useMarkdownLinks ? '' : '1',
        excludedFiles: Array.isArray(j.userIgnoreFilters) ? j.userIgnoreFilters.map(String).join('\n') : undefined,
        showAllFiles: bool(j.showUnsupportedFiles) === undefined ? undefined : j.showUnsupportedFiles ? '1' : '',
        ...(typeof j.attachmentFolderPath === 'string' ? attachmentFromObsidian(j.attachmentFolderPath) : {}),
      })
      const editor = defined({
        defaultMode: bool(j.livePreview) === undefined ? undefined : j.livePreview ? 'live' : 'source',
        defaultView: j.defaultViewMode === 'preview' ? 'reading' : j.defaultViewMode === 'source' ? 'editing' : undefined,
        vim: bool(j.vimMode), lineNumbers: bool(j.showLineNumber), foldHeading: bool(j.foldHeading), foldIndent: bool(j.foldIndent),
        indentGuides: bool(j.showIndentGuide), rtl: bool(j.rightToLeft), autoPairBrackets: bool(j.autoPairBrackets), autoPairMarkdown: bool(j.autoPairMarkdown),
        smartLists: bool(j.smartIndentList), useTabs: bool(j.useTab), tabWidth: j.tabSize === 2 || j.tabSize === 4 ? j.tabSize : undefined,
        convertHtml: bool(j.autoConvertHtml), spellcheck: bool(j.spellcheck), inlineTitle: bool(j.showInlineTitle),
      })
      const render = defined({
        strictLineBreaks: bool(j.strictLineBreaks),
        propertiesMode: ['visible', 'hidden', 'source'].includes(j.propertiesInDocument as string) ? j.propertiesInDocument : undefined,
      })
      return { vault, editor, render, appearance: defined({ readableWidth: bool(j.readableLineLength) }) }
    }
    case 'appearance.json':
      return {
        appearance: defined({
          theme: j.theme === 'obsidian' ? 'dark' : j.theme === 'moonstone' ? 'light' : j.theme === 'system' ? 'system' : undefined,
          accent: typeof j.accentColor === 'string' && /^(#[0-9a-f]{6})?$/i.test(j.accentColor) ? j.accentColor : undefined,
          fontSize: num(j.baseFontSize),
          textFont: str(j.textFontFamily),
          monoFont: str(j.monospaceFontFamily),
          interfaceFont: str(j.interfaceFontFamily),
          cssTheme: str(j.cssTheme),
        }),
        ...(Array.isArray(j.enabledCssSnippets) ? { snippets: j.enabledCssSnippets.map(String) } : {}),
      }
    case 'hotkeys.json': {
      const hotkeys: Json = {}
      for (const [id, list] of Object.entries(j)) if (Array.isArray(list)) hotkeys[bedrockCommand(id)] = list.map(hotkeyFromObsidian).filter(Boolean)
      return { hotkeys }
    }
    case 'daily-notes.json':
      return { vault: defined({ dailyFolder: str(j.folder), dailyFormat: str(j.format), dailyTemplate: templateIn(j.template), dailyOnStartup: bool(j.autorun) === undefined ? undefined : j.autorun ? '1' : '' }) }
    case 'templates.json':
      return { vault: defined({ templateFolder: str(j.folder), dateFormat: str(j.dateFormat), timeFormat: str(j.timeFormat) }) }
    case 'zk-prefixer.json':
      return { vault: defined({ uniqueFolder: str(j.folder), uniqueFormat: str(j.format), uniqueTemplate: templateIn(j.template) }) }
    case 'core-plugins.json': {
      // Obsidian 1.x: { id: true/false }; before: a list of the enabled ids
      const entries: [string, boolean][] = Array.isArray(raw) ? Object.keys(CORE_IDS).map((id) => [id, (raw as unknown[]).includes(id)]) : Object.entries(j).filter((e): e is [string, boolean] => typeof e[1] === 'boolean')
      return { core: Object.fromEntries(entries.filter(([id]) => CORE_IDS[id]).map(([id, on]) => [CORE_IDS[id], on])) }
    }
    case 'graph.json':
      return {
        graph: defined({
          search: str(j.search), tags: bool(j.showTags), attachments: bool(j.showAttachments), existingOnly: bool(j.hideUnresolved), orphans: bool(j.showOrphans),
          arrows: bool(j.showArrow), textFade: num(j.textFadeMultiplier), nodeSize: num(j.nodeSizeMultiplier), linkWidth: num(j.lineSizeMultiplier),
          center: num(j.centerStrength), repel: num(j.repelStrength), linkForce: num(j.linkStrength), linkDistance: num(j.linkDistance),
          groups: Array.isArray(j.colorGroups)
            ? j.colorGroups.flatMap((g) => (g && typeof g === 'object' && typeof (g as Json).query === 'string' ? [{ query: (g as Json).query as string, color: rgbToHex(((g as Json).color as Json | undefined)?.rgb) ?? '#0d7480' }] : []))
            : undefined,
        }),
      }
    case 'community-plugins.json':
      return Array.isArray(raw) ? { community: raw.filter((x): x is string => typeof x === 'string') } : {}
    case 'bookmarks.json':
      return Array.isArray(j.items) ? { bookmarks: (j.items as unknown[]).flatMap(bookmarkFrom) } : {}
  }
}

function bookmarkFrom(raw: unknown): ObsidianBookmark[] {
  if (!raw || typeof raw !== 'object') return []
  const b = raw as Json
  const title = str(b.title)
  const t = title ? { title } : {}
  switch (b.type) {
    case 'file':
      return typeof b.path === 'string' ? [{ type: 'file', path: b.path, ...(str(b.subpath) ? { subpath: b.subpath as string } : {}), ...t }] : []
    case 'folder':
      return typeof b.path === 'string' ? [{ type: 'folder', path: b.path, ...t }] : []
    case 'search':
      return typeof b.query === 'string' ? [{ type: 'search', query: b.query, ...t }] : []
    case 'graph':
      return [{ type: 'graph', ...t }]
    case 'url':
      return typeof b.url === 'string' ? [{ type: 'url', url: b.url, ...t }] : []
    case 'group':
      return [{ type: 'group', title: title ?? '', items: Array.isArray(b.items) ? b.items.flatMap(bookmarkFrom) : [] }]
  }
  return []
}

/** The file's new content: `existing` with Bedrock's values written over the keys Bedrock knows (others kept). */
export function toObsidian(file: ObsidianFile, s: BridgeState, existing: unknown): unknown {
  const base = (existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}) as Json
  const v = s.vault, e = s.editor, a = s.appearance
  switch (file) {
    case 'app.json':
      return {
        ...base,
        newFileLocation: v.newNoteLocation, newFileFolderPath: v.newNoteFolder, attachmentFolderPath: attachmentToObsidian(v),
        newLinkFormat: v.linkFormat, useMarkdownLinks: !v.useWikilinks, userIgnoreFilters: (v.excludedFiles ?? '').split('\n').map((x) => x.trim()).filter(Boolean),
        showUnsupportedFiles: !!v.showAllFiles, strictLineBreaks: s.render.strictLineBreaks, propertiesInDocument: s.render.propertiesMode,
        livePreview: e.defaultMode !== 'source', defaultViewMode: e.defaultView === 'reading' ? 'preview' : 'source', vimMode: e.vim, showLineNumber: e.lineNumbers,
        foldHeading: e.foldHeading, foldIndent: e.foldIndent, showIndentGuide: e.indentGuides, rightToLeft: e.rtl, autoPairBrackets: e.autoPairBrackets,
        autoPairMarkdown: e.autoPairMarkdown, smartIndentList: e.smartLists, useTab: e.useTabs, tabSize: e.tabWidth, autoConvertHtml: e.convertHtml,
        spellcheck: e.spellcheck, showInlineTitle: e.inlineTitle, readableLineLength: a.readableWidth,
      }
    case 'appearance.json':
      return {
        ...base,
        theme: a.theme === 'dark' ? 'obsidian' : a.theme === 'light' ? 'moonstone' : 'system',
        accentColor: a.accent ?? '', baseFontSize: a.fontSize, textFontFamily: a.textFont ?? '', monospaceFontFamily: a.monoFont ?? '',
        interfaceFontFamily: a.interfaceFont ?? '', cssTheme: a.cssTheme ?? '', enabledCssSnippets: s.snippets,
      }
    case 'hotkeys.json': {
      const out: Json = {}
      for (const [id, keys] of Object.entries(s.hotkeys)) out[obsidianCommand(id)] = keys.map(hotkeyToObsidian)
      return out
    }
    case 'daily-notes.json':
      return { ...base, folder: v.dailyFolder, format: v.dailyFormat, template: templateOut(v.dailyTemplate), autorun: !!v.dailyOnStartup }
    case 'templates.json':
      return { ...base, folder: v.templateFolder, dateFormat: v.dateFormat, timeFormat: v.timeFormat }
    case 'zk-prefixer.json':
      return { ...base, folder: v.uniqueFolder, format: v.uniqueFormat, template: templateOut(v.uniqueTemplate) }
    case 'core-plugins.json': {
      const out: Json = Array.isArray(existing) ? {} : { ...base }
      for (const [obs, ours] of Object.entries(CORE_IDS)) out[obs] = s.core[ours] !== false
      return out
    }
    case 'graph.json': {
      const g = s.graph
      return {
        ...base,
        search: g.search, showTags: g.tags, showAttachments: g.attachments, hideUnresolved: g.existingOnly, showOrphans: g.orphans, showArrow: g.arrows,
        textFadeMultiplier: g.textFade, nodeSizeMultiplier: g.nodeSize, lineSizeMultiplier: g.linkWidth, centerStrength: g.center, repelStrength: g.repel,
        linkStrength: g.linkForce, linkDistance: g.linkDistance,
        colorGroups: ((g.groups as { query: string; color: string }[] | undefined) ?? []).map((x) => ({ query: x.query, color: { a: 1, rgb: hexToRgb(x.color) } })),
      }
    }
    case 'community-plugins.json':
      return s.community
    case 'bookmarks.json':
      return { ...base, items: s.bookmarks }
  }
}

/** The (section, key) pairs whose values differ between two patches: what changed in a file since it was last seen. */
export function changedEntries(before: Patch | null, after: Patch): [Section, string | null, unknown][] {
  const out: [Section, string | null, unknown][] = []
  for (const [section, value] of Object.entries(after) as [Section, unknown][]) {
    const old = before?.[section]
    if (Array.isArray(value) || !value || typeof value !== 'object') {
      if (JSON.stringify(old) !== JSON.stringify(value)) out.push([section, null, value])
      continue
    }
    for (const [k, v] of Object.entries(value)) if (JSON.stringify((old as Json | undefined)?.[k]) !== JSON.stringify(v)) out.push([section, k, v])
  }
  return out
}

/** Bedrock's bookmarks (ids, groups by id) ↔ Obsidian's (paths, nested groups). */
export function bookmarksToObsidian(items: Bookmark[], pathOf: (id: string) => string | undefined): ObsidianBookmark[] {
  const one = (b: Bookmark): ObsidianBookmark[] => {
    const t = b.title ? { title: b.title } : {}
    switch (b.kind) {
      case 'note':
      case 'file': {
        const path = pathOf(b.id)
        return path ? [{ type: 'file', path, ...t }] : []
      }
      case 'heading':
      case 'block': {
        const path = pathOf(b.id)
        return path ? [{ type: 'file', path, subpath: b.kind === 'heading' ? `#${b.heading}` : `#^${b.block}`, ...t }] : []
      }
      case 'folder':
        return [{ type: 'folder', path: b.path.replace(/\/+$/, ''), ...t }]
      case 'search':
        return [{ type: 'search', query: b.query, ...t }]
      case 'graph':
        return b.id ? [] : [{ type: 'graph', ...t }]
      case 'link':
        return [{ type: 'url', url: b.url, ...t }]
      case 'group':
        return [{ type: 'group', title: b.title, items: items.filter((m) => m.group === b.id).flatMap(one) }]
    }
  }
  return items.filter((b) => !b.group).flatMap(one)
}

export function bookmarksFromObsidian(items: ObsidianBookmark[], idOf: (path: string) => string | undefined, newId: () => string, group?: string): Bookmark[] {
  const g = group ? { group } : {}
  return items.flatMap((b): Bookmark[] => {
    const t = b.title ? { title: b.title } : {}
    switch (b.type) {
      case 'file': {
        const id = idOf(b.path)
        if (!id) return []
        if (b.subpath?.startsWith('#^')) return [{ kind: 'block', id, block: b.subpath.slice(2), ...t, ...g }]
        if (b.subpath?.startsWith('#')) return [{ kind: 'heading', id, heading: b.subpath.slice(1), ...t, ...g }]
        return [{ kind: 'file', id, ...t, ...g }]
      }
      case 'folder':
        return [{ kind: 'folder', path: b.path, ...t, ...g }]
      case 'search':
        return [{ kind: 'search', query: b.query, ...t, ...g }]
      case 'graph':
        return [{ kind: 'graph', ...t, ...g }]
      case 'url':
        return [{ kind: 'link', url: b.url, ...t, ...g }]
      case 'group': {
        if (group) return bookmarksFromObsidian(b.items, idOf, newId, group) // Bedrock groups don't nest: inner items join the outer group
        const id = newId()
        return [{ kind: 'group', id, title: b.title }, ...bookmarksFromObsidian(b.items, idOf, newId, id)]
      }
    }
  })
}
