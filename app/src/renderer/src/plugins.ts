// Team plugins (FEATURES §3.21): ES modules stored in the vault (meta map 'plugins'), run only for people who enabled
// them. One vault per window, so the runtime is module state; startPlugins() binds it to the open vault.
import * as cmState from '@codemirror/state'
import * as cmView from '@codemirror/view'
import type { IconNode } from 'lucide'
import type * as Y from 'yjs'
import type { AppCtx, Command } from './appContext'
import { iconByName } from './lucideIcons'
import { hasCodeBlock, registerCodeBlock } from './markdown'
import { isWeb } from './mobile'
import { notify } from './notice'
import { codeHash, type EnabledMap, type PluginManifest, pluginState, setEnabled } from './pluginModel'
import { docKind, type FileEntry, type Vault } from './vault'
import { tx } from './i18n.ts'

export type VaultEvent = 'create' | 'modify' | 'rename' | 'delete'
/** `oldPath` only for 'rename'. Fired for colleagues' changes too. */
export type VaultEventInfo = { id: string; path: string; oldPath?: string }
type Render = (el: HTMLElement) => void | (() => void)

/** What a plugin's default export receives: `export default (api) => { …; return () => { /* unload *\/ } }`. */
export type PluginApi = {
  plugin: { id: string; name: string; version: string; author: string }
  /** A command in the palette (Ctrl+P), labelled "Plugin name: name". */
  addCommand(command: { id: string; name: string; hotkey?: string; callback: () => void }): void
  /** A sidebar tab; `icon` is a Lucide icon name ("list-checks"); `render` may return a cleanup. */
  addSidePanel(panel: { id: string; title: string; icon: string; side: 'left' | 'right'; render: Render }): void
  /** Draws ```lang blocks in reading view and Live Preview. */
  registerCodeBlock(lang: string, render: (el: HTMLElement, source: string) => void): void
  /** A CodeMirror 6 extension added to every note editor (build it with `api.codemirror`). */
  registerEditorExtension(extension: cmState.Extension): void
  /** An element in the status bar; fill it yourself. */
  addStatusBarItem(): HTMLElement
  /** A block shown under the plugin in Settings → Plugins. */
  addSettingsTab(tab: { name: string; render: Render }): void
  on(event: VaultEvent, handler: (e: VaultEventInfo) => void): void
  off(event: VaultEvent, handler: (e: VaultEventInfo) => void): void
  vault: {
    /** Notes (.md): id and path. */
    list(): { id: string; path: string }[]
    /** A note's text, or null when there is no such note. */
    read(path: string): string | null
    /** Sets a note's text (smallest edit, so colleagues' concurrent edits survive); creates the note if missing. */
    write(path: string, text: string): void
  }
  /** A button on the ribbon (left edge); `icon` is a Lucide icon name. */
  addRibbonIcon(icon: string, title: string, callback: (e: MouseEvent) => void): void
  /** A toast in the corner. */
  notice(text: string): void
  /** Opens a file by path; false when there is none. */
  openFile(path: string): boolean
  /** The app's own CodeMirror modules: an extension must use these instances, not its own copy. */
  codemirror: { state: typeof cmState; view: typeof cmView }
}

type Loaded = {
  id: string
  name: string
  hash: string
  alive: boolean
  unload?: () => void
  disposers: (() => void)[]
  commands: Command[]
  panels: PluginPanel[]
  statusItems: HTMLElement[]
  settingsTabs: { name: string; render: Render }[]
  handlers: Map<VaultEvent, Set<(e: VaultEventInfo) => void>>
  ribbon: PluginRibbonItem[]
  /** An Obsidian community plugin (communityPlugins.ts runs it), not a team plugin from the vault. */
  external?: boolean
}
export type PluginRibbonItem = { id: string; title: string; icon: IconNode; run: (e: MouseEvent) => void }
export type PluginPanel = { id: string; title: string; icon: IconNode; side: 'left' | 'right'; render: Render; plugin: string }

const loaded = new Map<string, Loaded>()
const errors = new Map<string, string>()
let host: { vault: Vault; vaultId: string; ctx: () => AppCtx; sync: () => void } | null = null

// --- change notifications (React reads them through useSyncExternalStore) ---
let version = 0
const listeners = new Set<() => void>()
export const subscribePlugins = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export const pluginsVersion = () => version
function bump() {
  version++
  for (const l of listeners) l()
}

export const pluginMap = (vault: Vault) => vault.meta.getMap<PluginManifest>('plugins')
const enabledKey = () => `bedrock.plugins.${host?.vaultId}`

export function enabledPlugins(): EnabledMap {
  try {
    return JSON.parse(localStorage.getItem(enabledKey()) ?? '{}') as EnabledMap
  } catch {
    return {}
  }
}

/** Every plugin in the vault with this user's state and its last error. */
export function pluginList() {
  if (!host) return []
  const enabled = enabledPlugins()
  return [...pluginMap(host.vault).entries()]
    .map(([id, p]) => ({ id, ...p, state: pluginState(enabled, id, p.code), error: errors.get(id), settingsTabs: loaded.get(id)?.settingsTabs ?? [] }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Runs `code` from now on (pass the code the user saw in the warning, so a concurrent edit is not trusted). */
export function enablePlugin(id: string, code: string) {
  localStorage.setItem(enabledKey(), JSON.stringify(setEnabled(enabledPlugins(), id, code)))
  host?.sync()
}

export function disablePlugin(id: string) {
  localStorage.setItem(enabledKey(), JSON.stringify(setEnabled(enabledPlugins(), id, null)))
  errors.delete(id)
  host?.sync()
}

export function installPlugin(id: string, manifest: PluginManifest) {
  if (host) pluginMap(host.vault).set(id, manifest)
}

/** Deletes the plugin from the vault: it stops for everyone. */
export function removePlugin(id: string) {
  if (host) pluginMap(host.vault).delete(id)
  disablePlugin(id)
}

// --- what the app shows ---
export const pluginCommands = (): Command[] => [...loaded.values()].flatMap((p) => p.commands)
export const pluginPanels = (): PluginPanel[] => [...loaded.values()].flatMap((p) => p.panels)
export const pluginStatusItems = (): HTMLElement[] => [...loaded.values()].flatMap((p) => p.statusItems)
export const pluginRibbon = (): PluginRibbonItem[] => [...loaded.values()].flatMap((p) => p.ribbon)
/** Settings tabs and the last error of an Obsidian community plugin (by id). */
export const externalPluginInfo = (id: string) => ({ settingsTabs: loaded.get(id)?.external ? loaded.get(id)!.settingsTabs : [], error: errors.get(id) })

// --- editor extensions: Editor.tsx puts pluginEditorExtensions() in a Compartment and reconfigures on change ---
let editorExts: { owner: string; ext: cmState.Extension }[] = []
const extListeners = new Set<() => void>()
export const pluginEditorExtensions = (): cmState.Extension => editorExts.map((e) => e.ext)
export const onPluginEditorExtensions = (l: () => void) => (extListeners.add(l), () => void extListeners.delete(l))
const extsChanged = () => extListeners.forEach((l) => l())

// --- ```lang blocks: markdown.ts has no unregister, so each language gets one dispatcher that asks the live plugins ---
const blocks = new Map<string, { owner: string; render: (el: HTMLElement, source: string) => void }[]>()
function addCodeBlock(owner: string, lang: string, render: (el: HTMLElement, source: string) => void): () => void {
  const key = lang.toLowerCase()
  if (!blocks.has(key)) {
    if (hasCodeBlock(key)) throw new Error(tx("Блоки «{0}» уже рисует Bedrock", lang))
    blocks.set(key, [])
    registerCodeBlock(key, (el, source) => {
      const top = blocks.get(key)!.at(-1)
      if (!top) {
        // shortcut: the plugin is off but markdown.ts keeps the language registered; shows the source as plain code
        const pre = el.appendChild(document.createElement('pre'))
        pre.appendChild(document.createElement('code')).textContent = source
        return
      }
      try {
        top.render(el, source)
      } catch (e) {
        fail(top.owner, e)
        throw e // markdown.ts shows it in place of the block
      }
    })
  }
  const entry = { owner, render }
  blocks.get(key)!.push(entry)
  return () => blocks.set(key, blocks.get(key)!.filter((b) => b !== entry))
}

function fail(id: string, e: unknown) {
  console.error(`Bedrock plugin ${id}:`, e)
  errors.set(id, e instanceof Error ? e.message : String(e))
  bump()
}

/** Runs plugin code so that its errors land in the settings list, not in the app. */
function guard<A extends unknown[]>(id: string, fn: (...args: A) => unknown) {
  return (...args: A) => {
    try {
      const r = fn(...args)
      if (r instanceof Promise) r.catch((e) => fail(id, e))
    } catch (e) {
      fail(id, e)
    }
  }
}

export { iconByName } from './lucideIcons'

function makeApi(rec: Loaded, p: PluginManifest, vault: Vault, ctx: () => AppCtx): PluginApi {
  const owned = (dispose: () => void) => (rec.alive ? rec.disposers.push(dispose) : dispose())
  const changed = () => rec.alive && bump()
  const noteId = (path: string) => {
    const id = vault.idByPath(path)
    return id && docKind(path) === 'note' ? id : undefined
  }
  return {
    plugin: { id: rec.id, name: p.name, version: p.version, author: p.author },
    addCommand: (c) => {
      rec.commands.push({ id: `plugin:${rec.id}:${c.id}`, label: `${p.name}: ${c.name}`, hotkey: c.hotkey, run: guard(rec.id, c.callback) })
      changed()
    },
    addSidePanel: (panel) => {
      const item: PluginPanel = {
        id: `plugin:${rec.id}:${panel.id}`,
        title: panel.title,
        icon: iconByName(panel.icon, (loadedIcon) => {
          item.icon = loadedIcon
          changed()
        }),
        side: panel.side,
        render: panel.render,
        plugin: rec.id,
      }
      rec.panels.push(item)
      changed()
    },
    registerCodeBlock: (lang, render) => owned(addCodeBlock(rec.id, lang, render)),
    registerEditorExtension: (ext) => {
      cmState.EditorState.create({ extensions: ext }) // throws here, in the plugin, rather than in every editor
      const entry = { owner: rec.id, ext }
      editorExts = [...editorExts, entry]
      extsChanged()
      owned(() => {
        editorExts = editorExts.filter((e) => e !== entry)
        extsChanged()
      })
    },
    addStatusBarItem: () => {
      const el = document.createElement('span')
      el.className = 'plugin-status-item'
      rec.statusItems.push(el)
      changed()
      return el
    },
    addSettingsTab: (tab) => {
      rec.settingsTabs.push(tab)
      changed()
    },
    on: (event, handler) => {
      if (!rec.handlers.has(event)) rec.handlers.set(event, new Set())
      rec.handlers.get(event)!.add(handler)
    },
    off: (event, handler) => void rec.handlers.get(event)?.delete(handler),
    vault: {
      list: () => vault.list(),
      read: (path) => {
        const id = noteId(path)
        return id ? vault.text(id) : null
      },
      write: (path, text) => {
        let id = noteId(path)
        if (!id) {
          if (docKind(path) !== 'note') throw new Error(tx("Плагины пишут только заметки (.md): {0}", path))
          if (vault.idByPath(path)) throw new Error(tx("Не заметка: {0}", path))
          const slash = path.lastIndexOf('/')
          id = vault.newNote(path.slice(0, slash + 1))
          const problem = vault.rename(id, path)
          if (problem) {
            vault.remove(id)
            throw new Error(problem)
          }
        }
        if (!vault.doc(id)) throw new Error(tx("Заметка ещё не загружена: {0}", path))
        vault.replaceText(id, text)
      },
    },
    addRibbonIcon: (icon, title, callback) => {
      const item: PluginRibbonItem = {
        id: `plugin:${rec.id}:ribbon:${rec.ribbon.length}`,
        title,
        icon: iconByName(icon, (loadedIcon) => {
          item.icon = loadedIcon
          changed()
        }),
        run: guard(rec.id, callback),
      }
      rec.ribbon.push(item)
      changed()
    },
    notice: (text: string) => void notify(text, 'info'),
    openFile: (path) => {
      const id = vault.idByPath(path)
      if (id) ctx().openNote(id)
      return !!id
    },
    codemirror: { state: cmState, view: cmView },
  }
}

async function load(id: string, p: PluginManifest) {
  if (!host) return
  const { vault, ctx } = host
  const rec: Loaded = { id, name: p.name, hash: codeHash(p.code), alive: true, disposers: [], commands: [], panels: [], statusItems: [], settingsTabs: [], handlers: new Map(), ribbon: [] }
  loaded.set(id, rec)
  errors.delete(id)
  const url = URL.createObjectURL(new Blob([p.code], { type: 'text/javascript' }))
  try {
    const mod = (await import(/* @vite-ignore */ url)) as { default?: unknown }
    if (typeof mod.default !== 'function') throw new Error(tx('Нет export default (api) => …'))
    if (!rec.alive) return // disabled while the module was loading
    const unload: unknown = await mod.default(makeApi(rec, p, vault, ctx))
    if (typeof unload === 'function') rec.unload = unload as () => void
    if (!rec.alive) dispose(rec) // disabled while it was starting
  } catch (e) {
    fail(id, e)
    dispose(rec)
  } finally {
    URL.revokeObjectURL(url)
  }
  bump()
}

function dispose(rec: Loaded) {
  rec.alive = false
  if (loaded.get(rec.id) === rec) loaded.delete(rec.id)
  const run = (fn: () => void) => {
    try {
      fn()
    } catch (e) {
      fail(rec.id, e)
    }
  }
  if (rec.unload) run(rec.unload)
  rec.unload = undefined
  rec.disposers.splice(0).forEach(run)
  rec.handlers.clear()
  bump()
}

/**
 * Hosts an Obsidian community plugin with the same machinery as team plugins (commands, panels, status bar, ribbon,
 * settings, editor extensions, code blocks, vault events). Returns its API and the function that unloads it.
 */
export function hostPlugin(id: string, meta: { name: string; version: string; author: string }): { api: PluginApi; fail: (e: unknown) => void; dispose: () => void } | null {
  if (!host) return null
  const old = loaded.get(id)
  if (old) dispose(old)
  const rec: Loaded = { id, name: meta.name, hash: '', alive: true, disposers: [], commands: [], panels: [], statusItems: [], settingsTabs: [], handlers: new Map(), ribbon: [], external: true }
  loaded.set(id, rec)
  errors.delete(id)
  bump()
  return { api: makeApi(rec, { ...meta, description: '', code: '' }, host.vault, host.ctx), fail: (e) => fail(id, e), dispose: () => dispose(rec) }
}

/** Runs `fn` so a throw is recorded as the plugin's error instead of breaking the caller. */
export const guarded = <A extends unknown[]>(id: string, fn: (...args: A) => unknown) => guard(id, fn)

function emit(event: VaultEvent, info: VaultEventInfo) {
  for (const rec of [...loaded.values()]) for (const h of rec.handlers.get(event) ?? []) guard(rec.id, h)(info)
}

/** Loads the plugins this user enabled in `vault` and keeps them in step with the vault; returns the stop function. */
export function startPlugins(vault: Vault, vaultId: string, ctx: () => AppCtx): () => void {
  const map = pluginMap(vault)
  const sync = () => {
    if (isWeb()) {
      // Arbitrary JS team plugins stay disabled in the browser to protect in-memory auth tokens and IndexedDB.
      for (const rec of [...loaded.values()]) if (!rec.external) dispose(rec)
      bump()
      return
    }
    const enabled = enabledPlugins()
    for (const rec of [...loaded.values()]) {
      if (rec.external) continue // Obsidian community plugins come and go through communityPlugins.ts
      const p = map.get(rec.id)
      if (!p || pluginState(enabled, rec.id, p.code) !== 'on' || codeHash(p.code) !== rec.hash) dispose(rec)
    }
    for (const [id, p] of map.entries()) if (!loaded.has(id) && pluginState(enabled, id, p.code) === 'on') void load(id, p)
    bump() // the list in Settings
  }

  // 'modify': every note's Y.Doc, debounced per file (a burst of keystrokes is one event)
  const hooked = new Map<string, { doc: Y.Doc; off: () => void }>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const modified = (id: string) => {
    if (![...loaded.values()].some((r) => r.handlers.get('modify')?.size)) return
    clearTimeout(timers.get(id))
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id)
        const path = vault.entry(id)?.path
        if (path) emit('modify', { id, path })
      }, 500),
    )
  }
  const hookDocs = () => {
    const docs = vault.client.docs
    for (const [id, h] of hooked) if (docs.get(id) !== h.doc) (h.off(), hooked.delete(id))
    for (const [id, doc] of docs) {
      if (hooked.has(id)) continue
      const listener = () => modified(id)
      doc.on('update', listener)
      hooked.set(id, { doc, off: () => doc.off('update', listener) })
    }
  }
  const onFiles = (event: Y.YMapEvent<FileEntry>) => {
    for (const [id, change] of event.changes.keys) {
      const now = vault.files.get(id)
      const old = change.oldValue as FileEntry | undefined
      if (change.action === 'add' && now) emit('create', { id, path: now.path })
      else if (change.action === 'update' && now && old && old.path !== now.path) emit('rename', { id, path: now.path, oldPath: old.path })
      else if (change.action === 'delete' && old) emit('delete', { id, path: old.path })
    }
    hookDocs()
  }

  host = { vault, vaultId, ctx, sync }
  map.observe(sync)
  vault.files.observe(onFiles)
  const unsubscribe = vault.subscribe(hookDocs) // docs attach after the files map changes (sync, colleagues' notes)
  hookDocs()
  sync()
  return () => {
    map.unobserve(sync)
    vault.files.unobserve(onFiles)
    unsubscribe()
    for (const h of hooked.values()) h.off()
    for (const t of timers.values()) clearTimeout(t)
    for (const rec of [...loaded.values()]) dispose(rec)
    errors.clear()
    if (host?.vault === vault) host = null
    bump()
  }
}
