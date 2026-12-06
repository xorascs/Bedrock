/* eslint-disable @typescript-eslint/no-explicit-any */
// The `obsidian` module for Obsidian community plugins: the classes and functions of Obsidian's plugin API, built on
// Bedrock's vault, editor and plugin runtime (plugins.ts). Covers what most plugins use; the rest are harmless stubs.
import * as cmAutocomplete from '@codemirror/autocomplete'
import * as cmCommands from '@codemirror/commands'
import * as cmLanguage from '@codemirror/language'
import * as cmSearch from '@codemirror/search'
import * as cmState from '@codemirror/state'
import * as cmView from '@codemirror/view'
import * as lezerCommon from '@lezer/common'
import * as lezerHighlight from '@lezer/highlight'
import * as lezerLr from '@lezer/lr'
import DOMPurify from 'dompurify'
import { createElement as lucideSvg } from 'lucide'
import moment from 'moment'
import TurndownService from 'turndown'
import { parse as yamlParse, stringify as yamlStringify } from 'yaml'
import type { AppCtx } from './appContext'
import { isPluginOn } from './corePlugins'
import { type MenuItem as BedrockMenuItem, showContextMenu } from './ContextMenu'
import { displayName, resolveLink } from './links'
import { enhance, registerPostProcessor, renderMarkdown } from './markdown'
import { platformInfo } from './mobile'
import { notify } from './notice'
import { makeEl } from './obsidianDom'
import { iconByName, type PluginApi } from './plugins'
import { type CachedMetadata, computeMetadata, prepareFuzzySearch, prepareSimpleSearch, tagsOf } from './obsidianMetadata'
import { frontmatterProps, readFrontmatter, YAML_STYLE } from './properties'
import { docKind, fileUrl, type Vault } from './vault'

type Fn = (...args: any[]) => any

// ---------- the host: the open vault and the app shell ----------

export type ObsidianHost = { vault: Vault; vaultId: string; ctx: () => AppCtx; runCommand: (id: string) => boolean }
let host: ObsidianHost | null = null
let app: App | null = null
const need = () => {
  if (!host) throw new Error('No vault is open')
  return host
}

/** What the loader gives each plugin: its slot in plugins.ts and its folder under .obsidian. */
export type PluginHost = { id: string; api: PluginApi; fail: (e: unknown) => void; dir: string }
const hosts = new WeakMap<object, PluginHost>()
let constructing: PluginHost | null = null
/** Runs `make` (the plugin's constructor) with `ph` as the host the new Plugin picks up. */
export function construct<T>(ph: PluginHost, make: () => T): T {
  constructing = ph
  try {
    return make()
  } finally {
    constructing = null
  }
}
const hostOf = (p: object) => {
  const h = hosts.get(p)
  if (!h) throw new Error('This plugin was not loaded by Bedrock')
  return h
}

// ---------- events and components ----------

export type EventRef = { e: Events; name: string; fn: Fn; ctx?: unknown }

export class Events {
  private _events = new Map<string, Set<EventRef>>()
  on(name: string, callback: Fn, ctx?: unknown): EventRef {
    const ref: EventRef = { e: this, name, fn: callback, ctx }
    if (!this._events.has(name)) this._events.set(name, new Set())
    this._events.get(name)!.add(ref)
    return ref
  }
  off(name: string, callback: Fn) {
    for (const ref of this._events.get(name) ?? []) if (ref.fn === callback) this._events.get(name)!.delete(ref)
  }
  offref(ref: EventRef) {
    this._events.get(ref.name)?.delete(ref)
  }
  trigger(name: string, ...data: unknown[]) {
    for (const ref of [...(this._events.get(name) ?? [])]) {
      try {
        ref.fn.apply(ref.ctx, data)
      } catch (e) {
        console.error(`Obsidian event ${name}:`, e)
      }
    }
  }
  tryTrigger(evt: EventRef, args: unknown[]) {
    try {
      evt.fn.apply(evt.ctx, args)
    } catch (e) {
      console.error(e)
    }
  }
}

export class Component {
  _loaded = false
  _children: Component[] = []
  _cleanups: (() => void)[] = []
  load() {
    if (this._loaded) return
    this._loaded = true
    this.onload()
    for (const c of this._children) c.load()
  }
  onload(): void | Promise<void> {}
  unload() {
    if (!this._loaded) return
    this._loaded = false
    for (const c of this._children.splice(0)) c.unload()
    for (const fn of this._cleanups.splice(0).reverse()) {
      try {
        fn()
      } catch (e) {
        console.error(e)
      }
    }
    this.onunload()
  }
  onunload() {}
  addChild<T extends Component>(c: T): T {
    this._children.push(c)
    if (this._loaded) c.load()
    return c
  }
  removeChild<T extends Component>(c: T): T {
    const i = this._children.indexOf(c)
    if (i >= 0) {
      this._children.splice(i, 1)
      c.unload()
    }
    return c
  }
  register(cb: () => unknown) {
    this._cleanups.push(() => void cb())
  }
  registerEvent(ref: EventRef) {
    this.register(() => ref.e.offref(ref))
  }
  registerDomEvent(el: EventTarget, type: string, cb: Fn, options?: boolean | AddEventListenerOptions) {
    el.addEventListener(type, cb, options)
    this.register(() => el.removeEventListener(type, cb, options))
  }
  registerInterval(id: number) {
    this.register(() => clearInterval(id))
    return id
  }
}

// ---------- files ----------

let stats: Record<string, { ctime: number; mtime: number; size: number }> = {}
let statsTimer: ReturnType<typeof setTimeout> | undefined
function refreshStats() {
  clearTimeout(statsTimer)
  statsTimer = setTimeout(() => void window.bedrock.stats().then((s) => (stats = s)).catch(() => {}), 500)
}

export abstract class TAbstractFile {
  vault: ObsVault
  path: string
  name: string
  parent: TFolder | null = null
  constructor(vault: ObsVault, path: string) {
    this.vault = vault
    this.path = path
    this.name = path.slice(path.lastIndexOf('/') + 1)
  }
  _move(path: string) {
    this.path = path
    this.name = path.slice(path.lastIndexOf('/') + 1)
  }
}

export class TFile extends TAbstractFile {
  get basename() {
    const dot = this.name.lastIndexOf('.')
    return dot > 0 ? this.name.slice(0, dot) : this.name
  }
  get extension() {
    const dot = this.name.lastIndexOf('.')
    return dot > 0 ? this.name.slice(dot + 1).toLowerCase() : ''
  }
  get stat() {
    const id = need().vault.idByPath(this.path)
    return stats[this.path] ?? { ctime: 0, mtime: 0, size: id ? need().vault.text(id).length : 0 }
  }
}

export class TFolder extends TAbstractFile {
  get children(): TAbstractFile[] {
    const prefix = this.path === '/' ? '' : `${this.path}/`
    const v = this.vault
    const files = v.getAllLoadedFiles().filter((f) => f !== this && f.path.startsWith(prefix) && !f.path.slice(prefix.length).includes('/'))
    return files
  }
  isRoot() {
    return this.path === '/'
  }
}

const parentPath = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/')
export const normalizePath = (p: string) =>
  p
    .replace(/[\\/]+/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/ | /g, ' ')
    .normalize('NFC') || '/'

// ---------- Vault ----------

export class ObsVault extends Events {
  configDir = '.obsidian'
  private files = new Map<string, TFile>()
  private folders = new Map<string, TFolder>()
  adapter: DataAdapter
  constructor() {
    super()
    this.adapter = new DataAdapter(this)
  }
  get v() {
    return need().vault
  }
  getName() {
    return need().vaultId
  }
  getBasePath() {
    return ''
  }
  /** One TFile per path, so plugins can compare them with ===. */
  _file(path: string): TFile {
    let f = this.files.get(path)
    if (!f) this.files.set(path, (f = new TFile(this, path)))
    f.parent = this._folder(parentPath(path))
    return f
  }
  _folder(path: string): TFolder {
    let f = this.folders.get(path)
    if (!f) this.folders.set(path, (f = new TFolder(this, path)))
    if (path !== '/') f.parent = this._folder(parentPath(path))
    return f
  }
  _renamed(oldPath: string, path: string) {
    const f = this.files.get(oldPath)
    if (!f) return this._file(path)
    this.files.delete(oldPath)
    f._move(path)
    this.files.set(path, f)
    f.parent = this._folder(parentPath(path))
    return f
  }
  getRoot() {
    return this._folder('/')
  }
  getFiles(): TFile[] {
    return this.v.allFiles().map((f) => this._file(f.path))
  }
  getMarkdownFiles(): TFile[] {
    return this.v.list().map((f) => this._file(f.path))
  }
  getAllFolders(includeRoot = false): TFolder[] {
    const out = [...this.v.folderPaths()].map((p) => this._folder(p.replace(/\/+$/, '')))
    return includeRoot ? [this.getRoot(), ...out] : out
  }
  getAllLoadedFiles(): TAbstractFile[] {
    return [...this.getAllFolders(true), ...this.getFiles()]
  }
  getAbstractFileByPath(path: string): TAbstractFile | null {
    path = normalizePath(path)
    if (path === '/') return this.getRoot()
    if (this.v.idByPath(path)) return this._file(path)
    return this.v.folderPaths().has(`${path}/`) ? this._folder(path) : null
  }
  getFileByPath(path: string): TFile | null {
    const f = this.getAbstractFileByPath(path)
    return f instanceof TFile ? f : null
  }
  getFolderByPath(path: string): TFolder | null {
    const f = this.getAbstractFileByPath(path)
    return f instanceof TFolder ? f : null
  }
  private idOf(file: TAbstractFile) {
    const id = this.v.idByPath(file.path)
    if (!id) throw new Error(`File not found: ${file.path}`)
    return id
  }
  async read(file: TFile): Promise<string> {
    const id = this.idOf(file)
    if (docKind(file.path)) return this.v.text(id)
    return (await window.bedrock.read(file.path)) ?? ''
  }
  cachedRead(file: TFile) {
    return this.read(file)
  }
  async readBinary(file: TFile): Promise<ArrayBuffer> {
    const bytes = await window.bedrock.readBytes(file.path)
    if (!bytes) throw new Error(`File not found: ${file.path}`)
    return bytes.slice().buffer
  }
  getResourcePath(file: TFile) {
    return fileUrl(file.path)
  }
  async modify(file: TFile, data: string) {
    const id = this.idOf(file)
    if (!docKind(file.path)) return window.bedrock.write(file.path, data)
    if (!this.v.doc(id)) throw new Error(`Not loaded yet: ${file.path}`)
    this.v.replaceText(id, data)
  }
  async modifyBinary(file: TFile, data: ArrayBuffer) {
    await window.bedrock.writeBytes(file.path, new Uint8Array(data))
  }
  async append(file: TFile, data: string) {
    await this.modify(file, (await this.read(file)) + data)
  }
  async process(file: TFile, fn: (data: string) => string) {
    const next = fn(await this.read(file))
    await this.modify(file, next)
    return next
  }
  async create(path: string, data: string): Promise<TFile> {
    path = normalizePath(path)
    if (this.v.idByPath(path)) throw new Error('File already exists.')
    const kind = docKind(path)
    if (!kind) {
      await window.bedrock.write(path, data)
      return this._file(path)
    }
    const made = this.v.createAt(path, data)
    if ('error' in made) throw new Error(made.error)
    return this._file(path)
  }
  async createBinary(path: string, data: ArrayBuffer): Promise<TFile> {
    path = normalizePath(path)
    await window.bedrock.writeBytes(path, new Uint8Array(data))
    return this._file(path)
  }
  async createFolder(path: string) {
    const problem = this.v.createFolder(normalizePath(path))
    if (problem) throw new Error(problem)
    return this._folder(normalizePath(path))
  }
  async delete(file: TAbstractFile) {
    if (file instanceof TFolder) this.v.deleteFolder(`${file.path}/`)
    else this.v.remove(this.idOf(file))
  }
  trash(file: TAbstractFile) {
    return this.delete(file)
  }
  async rename(file: TAbstractFile, newPath: string) {
    newPath = normalizePath(newPath)
    const problem = file instanceof TFolder ? this.v.renameFolder(`${file.path}/`, `${newPath}/`) : this.v.rename(this.idOf(file), newPath)
    if (problem) throw new Error(problem)
  }
  async copy(file: TFile, newPath: string) {
    return this.create(newPath, await this.read(file))
  }
  static recurseChildren(root: TFolder, cb: (f: TAbstractFile) => void) {
    cb(root)
    for (const c of root.children) c instanceof TFolder ? ObsVault.recurseChildren(c, cb) : cb(c)
  }
}

/** vault.adapter: files by path; inside .obsidian only what main/obsidianPaths.ts allows (a plugin's data.json…). */
export class DataAdapter {
  constructor(private vault: ObsVault) {}
  private inConfig = (p: string) => (normalizePath(p).startsWith('.obsidian/') ? normalizePath(p).slice('.obsidian/'.length) : null)
  getName() {
    return need().vaultId
  }
  getBasePath() {
    return ''
  }
  async exists(path: string) {
    const c = this.inConfig(path)
    if (c !== null) return (await window.bedrock.obsidian.read(c).catch(() => null)) !== null
    return !!this.vault.getAbstractFileByPath(path)
  }
  async read(path: string) {
    const c = this.inConfig(path)
    const text = c !== null ? await window.bedrock.obsidian.read(c) : await window.bedrock.read(normalizePath(path))
    if (text === null) throw new Error(`ENOENT: ${path}`)
    return text
  }
  async write(path: string, data: string) {
    const c = this.inConfig(path)
    if (c !== null) return window.bedrock.obsidian.write(c, data)
    const f = this.vault.getFileByPath(path)
    if (f) return this.vault.modify(f, data)
    await this.vault.create(path, data)
  }
  async append(path: string, data: string) {
    const old = (await this.exists(path)) ? await this.read(path) : ''
    await this.write(path, old + data)
  }
  async readBinary(path: string) {
    const bytes = await window.bedrock.readBytes(normalizePath(path))
    if (!bytes) throw new Error(`ENOENT: ${path}`)
    return bytes.slice().buffer
  }
  writeBinary(path: string, data: ArrayBuffer) {
    return window.bedrock.writeBytes(normalizePath(path), new Uint8Array(data))
  }
  async list(path: string) {
    const folder = this.vault.getFolderByPath(path)
    const children = folder?.children ?? []
    return { files: children.filter((c) => c instanceof TFile).map((c) => c.path), folders: children.filter((c) => c instanceof TFolder).map((c) => c.path) }
  }
  async mkdir(path: string) {
    if (this.inConfig(path) === null && !this.vault.getFolderByPath(path)) await this.vault.createFolder(path)
  }
  async remove(path: string) {
    const c = this.inConfig(path)
    if (c !== null) return window.bedrock.obsidian.remove(c)
    const f = this.vault.getAbstractFileByPath(path)
    if (f) await this.vault.delete(f)
  }
  async stat(path: string) {
    const f = this.vault.getAbstractFileByPath(path)
    if (!f) return null
    return f instanceof TFile ? { type: 'file', ...f.stat } : { type: 'folder', ctime: 0, mtime: 0, size: 0 }
  }
  getResourcePath(path: string) {
    return fileUrl(normalizePath(path))
  }
}

// ---------- metadata ----------

export class MetadataCache extends Events {
  private memo = new Map<string, { text: string; cache: CachedMetadata }>()
  private links: { version: number; resolved: Record<string, Record<string, number>>; unresolved: Record<string, Record<string, number>> } | null = null
  constructor(private vault: ObsVault) {
    super()
  }
  getFileCache(file: TFile | null): CachedMetadata | null {
    return file ? this.getCache(file.path) : null
  }
  getCache(path: string): CachedMetadata | null {
    const v = need().vault
    const id = v.idByPath(path)
    if (!id || docKind(path) !== 'note') return null
    const text = v.text(id)
    const hit = this.memo.get(path)
    if (hit?.text === text) return hit.cache
    const cache = computeMetadata(text)
    this.memo.set(path, { text, cache })
    return cache
  }
  getFirstLinkpathDest(linkpath: string, sourcePath: string): TFile | null {
    const hit = resolveLink(linkpath.split('#')[0], need().vault.allFiles(), sourcePath)
    return hit ? this.vault._file(hit.path) : null
  }
  fileToLinktext(file: TFile, sourcePath: string, omitMdExtension = true) {
    const text = need().vault.linkTo(file.path, sourcePath).replace(/^!?\[\[|\]\]$/g, '')
    return omitMdExtension ? text.replace(/\.md$/, '') : text
  }
  private linkMaps() {
    const v = need().vault
    if (this.links?.version === v.version) return this.links
    const resolved: Record<string, Record<string, number>> = {}
    const unresolved: Record<string, Record<string, number>> = {}
    const all = v.allFiles()
    for (const n of v.list()) {
      const c = this.getCache(n.path)
      resolved[n.path] = {}
      unresolved[n.path] = {}
      for (const l of [...(c?.links ?? []), ...(c?.embeds ?? [])]) {
        const target = l.link.split('#')[0]
        if (!target) continue
        const hit = resolveLink(target, all, n.path)
        const map = hit ? resolved[n.path] : unresolved[n.path]
        const key = hit ? hit.path : target
        map[key] = (map[key] ?? 0) + 1
      }
    }
    return (this.links = { version: v.version, resolved, unresolved })
  }
  get resolvedLinks() {
    return this.linkMaps().resolved
  }
  get unresolvedLinks() {
    return this.linkMaps().unresolved
  }
  getBacklinksForFile(file: TFile) {
    const data = new Map<string, unknown[]>()
    for (const [from, to] of Object.entries(this.resolvedLinks)) if (to[file.path]) data.set(from, [])
    return { data, keys: () => [...data.keys()] }
  }
  getTags(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const n of need().vault.list()) for (const t of this.getCache(n.path)?.tags ?? []) out[t.tag] = (out[t.tag] ?? 0) + 1
    return out
  }
}

// ---------- file manager ----------

export class FileManager {
  constructor(private app: App) {}
  async renameFile(file: TAbstractFile, newPath: string) {
    await this.app.vault.rename(file, newPath) // Bedrock updates the links to it
  }
  async processFrontMatter(file: TFile, fn: (fm: Record<string, any>) => void) {
    const text = await this.app.vault.read(file)
    const fm = readFrontmatter(text)
    const data = ((fm ? yamlParse(fm.yaml) : null) ?? {}) as Record<string, any>
    fn(data)
    const body = fm ? text.slice(fm.end) : text
    const yaml = Object.keys(data).length ? `---\n${yamlStringify(data, YAML_STYLE)}---\n` : ''
    await this.app.vault.modify(file, yaml + body)
  }
  generateMarkdownLink(file: TFile, sourcePath: string, subpath = '', alias = '') {
    return need().vault.linkTo(file.path, sourcePath, alias, subpath)
  }
  getNewFileParent(sourcePath: string) {
    return this.app.vault._folder(parentPath(sourcePath))
  }
  trashFile(file: TAbstractFile) {
    return this.app.vault.delete(file)
  }
  async createNewMarkdownFile(folder: TFolder, name = 'Untitled') {
    const base = folder.isRoot() ? '' : `${folder.path}/`
    let path = `${base}${name}.md`
    for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = `${base}${name} ${n}.md`
    return this.app.vault.create(path, '')
  }
}

// ---------- editor ----------

export type EditorPosition = { line: number; ch: number }

/** Obsidian's Editor over a CodeMirror 6 view (lines and characters are 0-based). */
export class Editor {
  constructor(public cm: cmView.EditorView) {}
  private get doc() {
    return this.cm.state.doc
  }
  posToOffset(p: EditorPosition) {
    const line = this.doc.line(Math.min(this.doc.lines, Math.max(1, p.line + 1)))
    return Math.min(line.to, line.from + Math.max(0, p.ch))
  }
  offsetToPos(offset: number): EditorPosition {
    const line = this.doc.lineAt(Math.max(0, Math.min(offset, this.doc.length)))
    return { line: line.number - 1, ch: offset - line.from }
  }
  getValue() {
    return this.doc.toString()
  }
  setValue(text: string) {
    this.cm.dispatch({ changes: { from: 0, to: this.doc.length, insert: text } })
  }
  getLine(n: number) {
    return n >= 0 && n < this.doc.lines ? this.doc.line(n + 1).text : ''
  }
  setLine(n: number, text: string) {
    const line = this.doc.line(n + 1)
    this.cm.dispatch({ changes: { from: line.from, to: line.to, insert: text } })
  }
  lineCount() {
    return this.doc.lines
  }
  lastLine() {
    return this.doc.lines - 1
  }
  getSelection() {
    const s = this.cm.state.selection.main
    return this.cm.state.sliceDoc(s.from, s.to)
  }
  somethingSelected() {
    return !this.cm.state.selection.main.empty
  }
  replaceSelection(text: string) {
    this.cm.dispatch(this.cm.state.replaceSelection(text))
  }
  getRange(from: EditorPosition, to: EditorPosition) {
    return this.cm.state.sliceDoc(this.posToOffset(from), this.posToOffset(to))
  }
  replaceRange(text: string, from: EditorPosition, to?: EditorPosition) {
    const a = this.posToOffset(from)
    this.cm.dispatch({ changes: { from: a, to: to ? this.posToOffset(to) : a, insert: text } })
  }
  getCursor(which: 'from' | 'to' | 'head' | 'anchor' = 'head'): EditorPosition {
    const s = this.cm.state.selection.main
    return this.offsetToPos(which === 'from' ? s.from : which === 'to' ? s.to : which === 'anchor' ? s.anchor : s.head)
  }
  setCursor(pos: EditorPosition | number, ch?: number) {
    const p = typeof pos === 'number' ? { line: pos, ch: ch ?? 0 } : pos
    this.cm.dispatch({ selection: { anchor: this.posToOffset(p) }, scrollIntoView: true })
  }
  setSelection(anchor: EditorPosition, head?: EditorPosition) {
    this.cm.dispatch({ selection: { anchor: this.posToOffset(anchor), head: head ? this.posToOffset(head) : undefined } })
  }
  listSelections() {
    return this.cm.state.selection.ranges.map((r) => ({ anchor: this.offsetToPos(r.anchor), head: this.offsetToPos(r.head) }))
  }
  getWordAt(pos: EditorPosition) {
    const w = this.cm.state.wordAt(this.posToOffset(pos))
    return w ? { from: this.offsetToPos(w.from), to: this.offsetToPos(w.to) } : null
  }
  focus() {
    this.cm.focus()
  }
  blur() {
    this.cm.contentDOM.blur()
  }
  hasFocus() {
    return this.cm.hasFocus
  }
  scrollIntoView(range: { from: EditorPosition; to: EditorPosition }, center = false) {
    this.cm.dispatch({ effects: cmView.EditorView.scrollIntoView(this.posToOffset(range.from), { y: center ? 'center' : 'nearest' }) })
  }
  transaction(tx: { changes?: { from: EditorPosition; to?: EditorPosition; text: string }[]; selection?: { from: EditorPosition; to?: EditorPosition } }) {
    this.cm.dispatch({
      changes: (tx.changes ?? []).map((c) => ({ from: this.posToOffset(c.from), to: c.to ? this.posToOffset(c.to) : undefined, insert: c.text })),
      selection: tx.selection ? { anchor: this.posToOffset(tx.selection.from), head: tx.selection.to ? this.posToOffset(tx.selection.to) : undefined } : undefined,
    })
  }
  undo() {
    cmCommands.undo(this.cm)
  }
  redo() {
    cmCommands.redo(this.cm)
  }
  exec(command: string) {
    if (command === 'undo') this.undo()
    else if (command === 'redo') this.redo()
    else if (command === 'selectAll') cmCommands.selectAll(this.cm)
  }
  refresh() {}
}

// ---------- views and the workspace ----------

export class View extends Component {
  app: App
  leaf: WorkspaceLeaf
  containerEl: HTMLElement
  icon = 'puzzle'
  navigation = false
  constructor(leaf: WorkspaceLeaf) {
    super()
    this.leaf = leaf
    this.app = leaf.app
    this.containerEl = makeEl('div', { cls: 'workspace-leaf-content obsidian-view' })
  }
  getViewType(): string {
    return ''
  }
  getDisplayText(): string {
    return ''
  }
  getIcon() {
    return this.icon
  }
  getState(): Record<string, unknown> {
    return {}
  }
  async setState(_state: unknown, _result: unknown) {}
  async onOpen() {}
  async onClose() {}
  onPaneMenu() {}
}

export class ItemView extends View {
  contentEl: HTMLElement
  private actionsEl: HTMLElement
  constructor(leaf: WorkspaceLeaf) {
    super(leaf)
    const header = makeEl('div', { cls: 'view-header', parent: this.containerEl })
    this.actionsEl = makeEl('div', { cls: 'view-actions', parent: header })
    this.contentEl = makeEl('div', { cls: 'view-content', parent: this.containerEl })
  }
  addAction(icon: string, title: string, callback: (e: MouseEvent) => void) {
    const b = makeEl('button', { cls: 'clickable-icon view-action', attr: { 'aria-label': title, title }, parent: this.actionsEl })
    setIcon(b, icon)
    b.addEventListener('click', callback)
    return b
  }
}

/** Obsidian's base for MarkdownView (instanceof checks). */
export class FileView extends ItemView {
  file: TFile | null = null
}
export class EditableFileView extends FileView {}
export class TextFileView extends EditableFileView {
  get data() {
    return ''
  }
  set data(_v: string) {}
}

/** The note in the active pane, as Obsidian's MarkdownView. */
export class MarkdownView extends TextFileView {
  editor: Editor
  previewMode = { rerender: () => {} }
  private hasEditor: boolean
  constructor(leaf: WorkspaceLeaf, cm?: cmView.EditorView, file?: TFile) {
    super(leaf)
    this.hasEditor = !!cm
    this.editor = new Editor(cm ?? new cmView.EditorView())
    this.file = file ?? null
  }
  getViewType() {
    return 'markdown'
  }
  getDisplayText() {
    return this.file?.basename ?? ''
  }
  getMode() {
    return this.hasEditor ? 'source' : 'preview'
  }
  getViewData() {
    return this.editor.getValue()
  }
  setViewData(data: string) {
    this.editor.setValue(data)
  }
  get data() {
    return this.editor.getValue()
  }
  set data(v: string) {
    this.editor.setValue(v)
  }
}

export class WorkspaceLeaf extends Events {
  view: View
  app: App
  /** side: a plugin's view shown as a sidebar panel; main: a note in a pane. */
  constructor(app: App, readonly side: 'left' | 'right' | 'main' = 'main') {
    super()
    this.app = app
    this.view = new View(this)
  }
  async setViewState(state: { type: string; state?: Record<string, unknown>; active?: boolean }) {
    if (state.type === 'markdown' && typeof state.state?.file === 'string') {
      const f = this.app.vault.getFileByPath(state.state.file)
      if (f) await this.openFile(f)
      return
    }
    this.app.workspace._showView(state.type)
  }
  getViewState() {
    return { type: this.view.getViewType(), state: this.view.getState() }
  }
  async openFile(file: TFile, opts?: { active?: boolean }) {
    void opts
    const id = need().vault.idByPath(file.path)
    if (id) need().ctx().openNote(id, undefined, this.side === 'main' && this._newTab)
  }
  _newTab = false
  getDisplayText() {
    return this.view.getDisplayText()
  }
  detach() {}
  setPinned() {}
  togglePinned() {}
  getIcon() {
    return this.view.getIcon()
  }
}

type ViewEntry = { creator: (leaf: WorkspaceLeaf) => View; owner: PluginHost; panelId: string }

export class Workspace extends Events {
  layoutReady = true
  containerEl = document.body
  private views = new Map<string, ViewEntry>()
  private open = new Map<string, Set<WorkspaceLeaf>>()
  private lastFile: string | undefined
  private watcher: ReturnType<typeof setInterval>
  constructor(private app: App) {
    super()
    // file-open / active-leaf-change: the app shell has no event for them, so look a few times a second
    this.watcher = setInterval(() => {
      const path = need().ctx().activeFile?.path
      if (path === this.lastFile) return
      this.lastFile = path
      const file = path ? this.app.vault.getFileByPath(path) : null
      this.trigger('active-leaf-change', this.activeLeaf)
      this.trigger('file-open', file)
      this.trigger('layout-change')
    }, 300)
  }
  _stop() {
    clearInterval(this.watcher)
  }
  _register(type: string, entry: ViewEntry) {
    this.views.set(type, entry)
  }
  _unregister(type: string) {
    for (const l of this.open.get(type) ?? []) {
      Promise.resolve(l.view.onClose()).catch(() => {})
      l.view.unload()
    }
    this.views.delete(type)
    this.open.delete(type)
  }
  /** A plugin view: its panel in the right sidebar (registered by registerView), now shown. */
  _showView(type: string) {
    const v = this.views.get(type)
    if (!v) throw new Error(`No view registered for ${type}`)
    need().ctx().showRight(v.panelId)
  }
  /** Draws a plugin view into a sidebar panel element; returns the cleanup. */
  _mount(type: string, el: HTMLElement): () => void {
    const v = this.views.get(type)
    if (!v) return () => {}
    const leaf = new WorkspaceLeaf(this.app, 'right')
    const view = v.creator(leaf)
    leaf.view = view
    if (!this.open.has(type)) this.open.set(type, new Set())
    this.open.get(type)!.add(leaf)
    el.append(view.containerEl)
    view.load()
    Promise.resolve(view.onOpen()).catch(v.owner.fail)
    return () => {
      this.open.get(type)?.delete(leaf)
      Promise.resolve(view.onClose()).catch(v.owner.fail)
      view.unload()
      view.containerEl.remove()
    }
  }
  getLeavesOfType(type: string): WorkspaceLeaf[] {
    return [...(this.open.get(type) ?? [])]
  }
  detachLeavesOfType(_type: string) {}
  get activeLeaf(): WorkspaceLeaf | null {
    const view = this.getActiveViewOfType(MarkdownView)
    return view?.leaf ?? null
  }
  get activeEditor() {
    const view = this.getActiveViewOfType(MarkdownView)
    return view ? { editor: view.editor, file: view.file } : null
  }
  getActiveFile(): TFile | null {
    const path = need().ctx().activeFile?.path
    return path ? this.app.vault.getFileByPath(path) : null
  }
  getActiveViewOfType<T extends View>(type: abstract new (...args: any[]) => T): T | null {
    if (type === (MarkdownView as unknown) || type === (TextFileView as unknown) || type === (EditableFileView as unknown) || type === (FileView as unknown) || type === (ItemView as unknown) || type === (View as unknown)) {
      const cm = need().ctx().activeEditor()
      const file = this.getActiveFile()
      if (!file) return null
      const leaf = new WorkspaceLeaf(this.app)
      const view = new MarkdownView(leaf, cm ?? undefined, file)
      leaf.view = view
      return view as unknown as T
    }
    for (const leaves of this.open.values()) for (const l of leaves) if (l.view instanceof type) return l.view as T
    return null
  }
  getLeaf(newLeaf?: boolean | 'tab' | 'split' | 'window') {
    const leaf = new WorkspaceLeaf(this.app, 'main')
    leaf._newTab = !!newLeaf
    return leaf
  }
  getMostRecentLeaf() {
    return this.getLeaf(false)
  }
  getRightLeaf(_split?: boolean) {
    return new WorkspaceLeaf(this.app, 'right')
  }
  getLeftLeaf(_split?: boolean) {
    return new WorkspaceLeaf(this.app, 'left')
  }
  createLeafBySplit() {
    return this.getLeaf('split')
  }
  revealLeaf(leaf: WorkspaceLeaf) {
    const type = leaf.view.getViewType()
    if (this.views.has(type)) this._showView(type)
    return Promise.resolve()
  }
  setActiveLeaf() {}
  iterateAllLeaves(cb: (leaf: WorkspaceLeaf) => void) {
    for (const leaves of this.open.values()) leaves.forEach(cb)
  }
  iterateRootLeaves(cb: (leaf: WorkspaceLeaf) => void) {
    this.iterateAllLeaves(cb)
  }
  onLayoutReady(cb: () => void) {
    setTimeout(cb)
  }
  updateOptions() {}
  async openLinkText(linktext: string, _sourcePath: string, _newLeaf?: boolean) {
    need().ctx().open(linktext)
  }
  requestSaveLayout() {}
  getLayout() {
    return {}
  }
}

// ---------- the app ----------

export class App {
  vault = new ObsVault()
  workspace: Workspace
  metadataCache: MetadataCache
  fileManager: FileManager
  keymap = new Keymap()
  scope = new Scope()
  lastEvent: Event | null = null
  /** Plugins look each other up here (app.plugins.plugins['dataview']). */
  plugins = { plugins: {} as Record<string, Plugin>, enabledPlugins: new Set<string>(), getPlugin: (id: string) => this.plugins.plugins[id] ?? null }
  /** Core plugin settings (daily-notes, templates, zk-prefixer…) read by Calendar, Templater, Periodic Notes. */
  internalPlugins = {
    getPluginById: (id: string) => {
      const v = need().vault
      const s = v.settings()
      const map: Record<string, [Parameters<typeof isPluginOn>[1], Record<string, unknown>]> = {
        'daily-notes': ['daily', { folder: s.dailyFolder, format: s.dailyFormat || 'YYYY-MM-DD', template: s.dailyTemplate }],
        templates: ['templates', { folder: s.templateFolder }],
        'zk-prefixer': ['unique', { folder: s.uniqueFolder, format: s.uniqueFormat }],
      }
      const hit = map[id]
      if (!hit) return null
      return { enabled: isPluginOn(v, hit[0]), instance: { options: hit[1] } }
    },
  }
  /** app.commands.executeCommandById('editor:toggle-bold') and the like: Obsidian ids map to Bedrock's (obsidianConfig.ts). */
  commands = { executeCommandById: (id: string) => need().runCommand(id) }
  constructor() {
    this.metadataCache = new MetadataCache(this.vault)
    this.fileManager = new FileManager(this)
    this.workspace = new Workspace(this)
  }
  loadLocalStorage(key: string) {
    const raw = localStorage.getItem(`bedrock.obsidian.ls.${need().vaultId}.${key}`)
    return raw === null ? null : JSON.parse(raw)
  }
  saveLocalStorage(key: string, value: unknown) {
    const k = `bedrock.obsidian.ls.${need().vaultId}.${key}`
    if (value === null || value === undefined) localStorage.removeItem(k)
    else localStorage.setItem(k, JSON.stringify(value))
  }
  isDarkMode() {
    return document.body.classList.contains('theme-dark')
  }
}

/** Binds the API to the open vault (null when it closes); vault events reach plugins as Obsidian's vault events. */
export function bindObsidianApi(h: ObsidianHost | null): App | null {
  app?.workspace._stop()
  host = h
  app = h ? new App() : null
  if (typeof window !== 'undefined') {
    const g = window as any
    if (h) {
      g.moment ??= moment
      g._bundledLocaleWeekSpec ??= { dow: moment.localeData().firstDayOfWeek(), doy: moment.localeData().firstDayOfYear() }
      g.CodeMirror ??= { defineMode() {}, defineSimpleMode() {}, defineMIME() {}, getMode: () => ({}), overlayMode: () => ({}), registerHelper() {}, modes: {}, mimeModes: {} }
      g.app = app
    } else if (g.app) g.app = undefined
  }
  if (h) refreshStats()
  return app
}
export const obsidianApp = () => app

/** Feeds Bedrock's vault events (from plugins.ts via a hidden host) into app.vault and app.metadataCache. */
export function vaultEvent(kind: 'create' | 'modify' | 'rename' | 'delete', path: string, oldPath?: string) {
  if (!app) return
  refreshStats()
  const v = app.vault
  const file = kind === 'rename' && oldPath ? v._renamed(oldPath, path) : v._file(path)
  if (kind === 'rename') v.trigger('rename', file, oldPath)
  else v.trigger(kind, file)
  if (kind !== 'delete' && docKind(path) === 'note') {
    const cache = app.metadataCache.getFileCache(file)
    app.metadataCache.trigger('changed', file, need().vault.text(need().vault.idByPath(path) ?? ''), cache)
    app.metadataCache.trigger('resolved')
  } else if (kind === 'delete') app.metadataCache.trigger('deleted', file)
}

// ---------- plugins ----------

export type PluginManifest = { id: string; name: string; version: string; minAppVersion?: string; description?: string; author?: string; authorUrl?: string; isDesktopOnly?: boolean; dir?: string }
export type Command = {
  id: string
  name: string
  icon?: string
  hotkeys?: { modifiers: string[]; key: string }[]
  callback?: () => unknown
  checkCallback?: (checking: boolean) => boolean | void
  editorCallback?: (editor: Editor, view: MarkdownView) => unknown
  editorCheckCallback?: (checking: boolean, editor: Editor, view: MarkdownView) => boolean | void
}

export class Plugin extends Component {
  app: App
  manifest: PluginManifest
  constructor(app: App, manifest: PluginManifest) {
    super()
    this.app = app
    this.manifest = manifest
    if (constructing) hosts.set(this, constructing)
  }
  private get h() {
    return hostOf(this)
  }
  addCommand(cmd: Command): Command {
    const run = () => {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView)
      if (cmd.editorCheckCallback || cmd.editorCallback) {
        if (!view) return notify('Откройте заметку в редакторе')
        if (cmd.editorCheckCallback) return void (cmd.editorCheckCallback(true, view.editor, view) && cmd.editorCheckCallback(false, view.editor, view))
        return void cmd.editorCallback!(view.editor, view)
      }
      if (cmd.checkCallback) return void (cmd.checkCallback(true) !== false && cmd.checkCallback(false))
      return void cmd.callback?.()
    }
    const hk = cmd.hotkeys?.[0]
    this.h.api.addCommand({ id: cmd.id, name: cmd.name, hotkey: hk ? [...hk.modifiers, hk.key].join('+') : undefined, callback: run })
    return { ...cmd, id: `${this.manifest.id}:${cmd.id}` }
  }
  removeCommand(_id: string) {}
  addRibbonIcon(icon: string, title: string, callback: (e: MouseEvent) => unknown): HTMLElement {
    this.h.api.addRibbonIcon(icon, title, callback)
    return makeEl('div', { cls: 'side-dock-ribbon-action', attr: { 'aria-label': title } })
  }
  addStatusBarItem(): HTMLElement {
    const el = this.h.api.addStatusBarItem()
    el.classList.add('status-bar-item')
    return el
  }
  addSettingTab(tab: PluginSettingTab) {
    this.h.api.addSettingsTab({
      name: this.manifest.name,
      render: (el) => {
        tab.containerEl = el
        el.classList.add('vertical-tab-content', 'obsidian-settings')
        try {
          tab.display()
        } catch (e) {
          this.h.fail(e)
        }
        return () => tab.hide()
      },
    })
  }
  registerView(type: string, creator: (leaf: WorkspaceLeaf) => View) {
    const panelId = `plugin:${this.manifest.id}:${type}`
    this.app.workspace._register(type, { creator, owner: this.h, panelId })
    let title = this.manifest.name
    let icon = 'puzzle'
    let probe: View | null = null
    try {
      probe = creator(new WorkspaceLeaf(this.app, 'right'))
      title = probe.getDisplayText() || title
      icon = probe.getIcon() || icon
    } catch {
      // a view that needs more to construct: the plugin's name and a generic icon
    } finally {
      probe?.unload()
    }
    this.h.api.addSidePanel({ id: type, title, icon, side: 'right', render: (el) => this.app.workspace._mount(type, el) })
    this.register(() => this.app.workspace._unregister(type))
  }
  registerExtensions(_extensions: string[], _viewType: string) {}
  registerHoverLinkSource() {}
  registerObsidianProtocolHandler() {}
  registerEditorSuggest() {}
  registerEditorExtension(ext: cmState.Extension) {
    this.h.api.registerEditorExtension(ext)
  }
  registerMarkdownCodeBlockProcessor(lang: string, handler: (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => unknown) {
    this.h.api.registerCodeBlock(lang, (el, source) => {
      const div = makeEl('div', { cls: `block-language-${lang}`, parent: el })
      const r = handler(source, div, postContext(div))
      if (r instanceof Promise) r.catch(this.h.fail)
    })
    return Object.assign((el: HTMLElement, ctx: MarkdownPostProcessorContext) => handler('', el, ctx), { sortOrder: 0 })
  }
  registerMarkdownPostProcessor(fn: (el: HTMLElement, ctx: MarkdownPostProcessorContext) => unknown) {
    this.register(
      registerPostProcessor((el) => {
        const r = fn(el, postContext(el))
        if (r instanceof Promise) r.catch(this.h.fail)
      }),
    )
    return Object.assign(fn, { sortOrder: 0 })
  }
  async loadData(): Promise<any> {
    const text = await window.bedrock.obsidian.read(`${this.h.dir}/data.json`).catch(() => null)
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }
  async saveData(data: unknown) {
    await window.bedrock.obsidian.write(`${this.h.dir}/data.json`, JSON.stringify(data, null, 2))
  }
  onExternalSettingsChange() {}
}

export type MarkdownPostProcessorContext = { docId: string; sourcePath: string; frontmatter: Record<string, unknown> | undefined; addChild(c: Component): void; getSectionInfo(el: HTMLElement): null }
function postContext(el: HTMLElement): MarkdownPostProcessorContext {
  const sourcePath = el.closest<HTMLElement>('[data-path]')?.dataset.path ?? need().ctx().activeFile?.path ?? ''
  const id = need().vault.idByPath(sourcePath)
  return { docId: id ?? '', sourcePath, frontmatter: id ? frontmatterProps(need().vault.text(id)) : undefined, addChild: (c) => c.load(), getSectionInfo: () => null }
}

export class MarkdownRenderChild extends Component {
  constructor(public containerEl: HTMLElement) {
    super()
  }
}

export class MarkdownRenderer {
  static async render(_app: App, markdown: string, el: HTMLElement, sourcePath: string, _component?: Component) {
    const holder = document.createElement('div')
    holder.innerHTML = renderMarkdown(markdown)
    enhance(holder, (t) => need().vault.embedSource(t, need().vault.idByPath(sourcePath)))
    el.append(...holder.childNodes)
  }
  static renderMarkdown(markdown: string, el: HTMLElement, sourcePath: string, component?: Component) {
    return MarkdownRenderer.render(app!, markdown, el, sourcePath, component)
  }
}

// ---------- UI: modals, suggestions, settings, menus, notices ----------

export class Modal {
  app: App
  containerEl: HTMLElement
  modalEl: HTMLElement
  titleEl: HTMLElement
  contentEl: HTMLElement
  shouldRestoreSelection = true
  scope = new Scope()
  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      this.close()
    }
  }
  constructor(app: App) {
    this.app = app
    this.containerEl = makeEl('div', { cls: 'modal-backdrop modal-container obsidian-modal' })
    this.modalEl = makeEl('div', { cls: 'modal', parent: this.containerEl })
    const head = makeEl('div', { cls: 'modal-head', parent: this.modalEl })
    this.titleEl = makeEl('h2', { cls: 'modal-title', parent: head })
    const close = makeEl('button', { cls: 'modal-close-button', attr: { 'aria-label': 'Close' }, parent: head })
    setIcon(close, 'x')
    close.addEventListener('click', () => this.close())
    this.contentEl = makeEl('div', { cls: 'modal-content', parent: this.modalEl })
    this.containerEl.addEventListener('mousedown', (e) => e.target === this.containerEl && this.close())
  }
  open() {
    document.body.append(this.containerEl)
    addEventListener('keydown', this.onKey, true)
    void this.onOpen()
  }
  close() {
    removeEventListener('keydown', this.onKey, true)
    this.containerEl.remove()
    void this.onClose()
  }
  setTitle(title: string) {
    this.titleEl.textContent = title
    return this
  }
  setContent(content: string | DocumentFragment) {
    this.contentEl.replaceChildren(content)
    return this
  }
  onOpen(): void | Promise<void> {}
  onClose(): void | Promise<void> {}
}

export class ConfirmationModal extends Modal {}

export abstract class SuggestModal<T> extends Modal {
  inputEl: HTMLInputElement
  resultContainerEl: HTMLElement
  limit = 100
  emptyStateText = 'No results found.'
  private items: T[] = []
  private selected = 0
  constructor(app: App) {
    super(app)
    this.modalEl.classList.add('prompt')
    this.titleEl.parentElement!.remove()
    this.inputEl = makeEl('input', { cls: 'prompt-input', attr: { type: 'text', spellcheck: false }, parent: this.modalEl })
    this.resultContainerEl = makeEl('div', { cls: 'prompt-results', parent: this.modalEl })
    this.modalEl.append(this.contentEl)
    this.inputEl.addEventListener('input', () => void this.update())
    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        this.select(this.selected + (e.key === 'ArrowDown' ? 1 : -1))
      } else if (e.key === 'Enter' && this.items.length) {
        e.preventDefault()
        this.choose(this.items[this.selected], e)
      }
    })
  }
  setPlaceholder(text: string) {
    this.inputEl.placeholder = text
  }
  setInstructions(list: { command: string; purpose: string }[]) {
    const el = makeEl('div', { cls: 'prompt-instructions', parent: this.modalEl })
    for (const i of list) makeEl('span', { cls: 'prompt-instruction', text: `${i.command} ${i.purpose}`, parent: el })
  }
  open() {
    super.open()
    this.inputEl.focus()
    void this.update()
  }
  private async update() {
    this.items = (await this.getSuggestions(this.inputEl.value)).slice(0, this.limit)
    this.resultContainerEl.replaceChildren()
    if (!this.items.length) makeEl('div', { cls: 'suggestion-empty', text: this.emptyStateText, parent: this.resultContainerEl })
    this.items.forEach((item, i) => {
      const el = makeEl('div', { cls: 'suggestion-item', parent: this.resultContainerEl })
      this.renderSuggestion(item, el)
      el.addEventListener('mousemove', () => this.select(i))
      el.addEventListener('click', (e) => this.choose(item, e))
    })
    this.select(0)
  }
  private select(i: number) {
    const els = this.resultContainerEl.querySelectorAll('.suggestion-item')
    if (!els.length) return
    this.selected = (i + els.length) % els.length
    els.forEach((el, j) => el.classList.toggle('is-selected', j === this.selected))
    els[this.selected].scrollIntoView({ block: 'nearest' })
  }
  private choose(item: T, e: MouseEvent | KeyboardEvent) {
    this.close()
    void this.onChooseSuggestion(item, e)
  }
  selectSuggestion(item: T, e: MouseEvent | KeyboardEvent) {
    this.choose(item, e)
  }
  abstract getSuggestions(query: string): T[] | Promise<T[]>
  abstract renderSuggestion(value: T, el: HTMLElement): void
  abstract onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): unknown
}

export type FuzzyMatch<T> = { item: T; match: { score: number; matches: [number, number][] } }

export abstract class FuzzySuggestModal<T> extends SuggestModal<FuzzyMatch<T>> {
  getSuggestions(query: string): FuzzyMatch<T>[] {
    const search = prepareFuzzySearch(query)
    return this.getItems()
      .flatMap((item) => {
        const match = query ? search(this.getItemText(item)) : { score: 0, matches: [] }
        return match ? [{ item, match }] : []
      })
      .sort((a, b) => b.match.score - a.match.score)
  }
  renderSuggestion(value: FuzzyMatch<T>, el: HTMLElement) {
    el.textContent = this.getItemText(value.item)
  }
  onChooseSuggestion(value: FuzzyMatch<T>, evt: MouseEvent | KeyboardEvent) {
    return this.onChooseItem(value.item, evt)
  }
  abstract getItems(): T[]
  abstract getItemText(item: T): string
  abstract onChooseItem(item: T, evt: MouseEvent | KeyboardEvent): unknown
}

/** Suggestions under a text field (settings' folder and file pickers). */
export abstract class AbstractInputSuggest<T> {
  limit = 100
  private list: HTMLElement | null = null
  private onSelectCb: ((value: T, evt: MouseEvent | KeyboardEvent) => unknown) | null = null
  constructor(
    public app: App,
    public textInputEl: HTMLInputElement | HTMLDivElement,
  ) {
    textInputEl.addEventListener('input', () => void this.show())
    textInputEl.addEventListener('focus', () => void this.show())
    textInputEl.addEventListener('blur', () => setTimeout(() => this.close(), 150))
  }
  private async show() {
    const items = (await this.getSuggestions(this.getValue())).slice(0, this.limit)
    this.close()
    if (!items.length) return
    const r = this.textInputEl.getBoundingClientRect()
    this.list = makeEl('div', { cls: 'suggestion-container obsidian-input-suggest', parent: document.body })
    Object.assign(this.list.style, { position: 'fixed', left: `${r.left}px`, top: `${r.bottom + 2}px`, minWidth: `${r.width}px` })
    for (const item of items) {
      const el = makeEl('div', { cls: 'suggestion-item', parent: this.list })
      this.renderSuggestion(item, el)
      el.addEventListener('mousedown', (e) => {
        e.preventDefault()
        this.selectSuggestion(item, e)
      })
    }
  }
  getValue() {
    return 'value' in this.textInputEl ? this.textInputEl.value : (this.textInputEl.textContent ?? '')
  }
  setValue(v: string) {
    if ('value' in this.textInputEl) this.textInputEl.value = v
    else this.textInputEl.textContent = v
  }
  onSelect(cb: (value: T, evt: MouseEvent | KeyboardEvent) => unknown) {
    this.onSelectCb = cb
    return this
  }
  selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent) {
    this.onSelectCb?.(value, evt)
    this.close()
  }
  close() {
    this.list?.remove()
    this.list = null
  }
  abstract getSuggestions(query: string): T[] | Promise<T[]>
  abstract renderSuggestion(value: T, el: HTMLElement): void
}

export abstract class PopoverSuggest<T> {
  limit = 100
  scope = new Scope()
  constructor(public app: App) {}
  setInstructions(_instructions: { command: string; purpose: string }[]) {}
  open() {}
  close() {}
  abstract renderSuggestion(value: T, el: HTMLElement): void
  abstract selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void
}

export abstract class EditorSuggest<T> extends PopoverSuggest<T> {
  context: { editor: Editor; file: TFile; start: { line: number; ch: number }; end: { line: number; ch: number }; query: string } | null = null
  abstract onTrigger(cursor: { line: number; ch: number }, editor: Editor, file: TFile | null): { start: { line: number; ch: number }; end: { line: number; ch: number }; query: string } | null
  abstract getSuggestions(context: NonNullable<EditorSuggest<T>['context']>): T[] | Promise<T[]>
}

export class PluginSettingTab {
  containerEl: HTMLElement = makeEl('div')
  constructor(
    public app: App,
    public plugin: Plugin,
  ) {}
  display(): void {}
  hide(): void {}
}
export class SettingTab extends PluginSettingTab {}
export class SettingPage {
  containerEl: HTMLElement = makeEl('div')
  display(): void {}
}

export class BaseComponent {
  disabled = false
  setDisabled(disabled: boolean) {
    this.disabled = disabled
    return this
  }
  then(cb: (c: this) => unknown) {
    cb(this)
    return this
  }
}
export class ValueComponent<T> extends BaseComponent {
  protected changed: ((v: T) => unknown) | null = null
  onChange(cb: (v: T) => unknown) {
    this.changed = cb
    return this
  }
  registerOptionListener(_listeners: Record<string, (v?: T) => T>, _key: string) {
    return this
  }
}

export class TextComponent extends ValueComponent<string> {
  inputEl: HTMLInputElement
  constructor(containerEl: HTMLElement) {
    super()
    this.inputEl = makeEl('input', { attr: { type: 'text' }, parent: containerEl })
    this.inputEl.addEventListener('input', () => this.changed?.(this.inputEl.value))
  }
  setValue(v: string) {
    this.inputEl.value = v ?? ''
    return this
  }
  getValue() {
    return this.inputEl.value
  }
  setPlaceholder(p: string) {
    this.inputEl.placeholder = p
    return this
  }
  setDisabled(d: boolean) {
    this.inputEl.disabled = d
    return super.setDisabled(d)
  }
  onChanged() {
    this.changed?.(this.inputEl.value)
  }
}
export class SearchComponent extends TextComponent {
  constructor(containerEl: HTMLElement) {
    super(containerEl)
    this.inputEl.type = 'search'
  }
  clearButtonEl = makeEl('div')
}
export class TextAreaComponent extends ValueComponent<string> {
  inputEl: HTMLTextAreaElement
  constructor(containerEl: HTMLElement) {
    super()
    this.inputEl = makeEl('textarea', { parent: containerEl })
    this.inputEl.addEventListener('input', () => this.changed?.(this.inputEl.value))
  }
  setValue(v: string) {
    this.inputEl.value = v ?? ''
    return this
  }
  getValue() {
    return this.inputEl.value
  }
  setPlaceholder(p: string) {
    this.inputEl.placeholder = p
    return this
  }
  setDisabled(d: boolean) {
    this.inputEl.disabled = d
    return super.setDisabled(d)
  }
}
export class ToggleComponent extends ValueComponent<boolean> {
  toggleEl: HTMLInputElement
  constructor(containerEl: HTMLElement) {
    super()
    this.toggleEl = makeEl('input', { cls: 'checkbox-container', attr: { type: 'checkbox' }, parent: containerEl })
    this.toggleEl.addEventListener('change', () => this.changed?.(this.toggleEl.checked))
  }
  setValue(v: boolean) {
    this.toggleEl.checked = !!v
    return this
  }
  getValue() {
    return this.toggleEl.checked
  }
  setTooltip(t: string) {
    this.toggleEl.title = t
    return this
  }
  setDisabled(d: boolean) {
    this.toggleEl.disabled = d
    return super.setDisabled(d)
  }
  onClick() {
    this.toggleEl.click()
  }
}
export class DropdownComponent extends ValueComponent<string> {
  selectEl: HTMLSelectElement
  constructor(containerEl: HTMLElement) {
    super()
    this.selectEl = makeEl('select', { cls: 'dropdown', parent: containerEl })
    this.selectEl.addEventListener('change', () => this.changed?.(this.selectEl.value))
  }
  addOption(value: string, display: string) {
    makeEl('option', { value, text: display, parent: this.selectEl })
    return this
  }
  addOptions(options: Record<string, string>) {
    for (const [v, d] of Object.entries(options)) this.addOption(v, d)
    return this
  }
  setValue(v: string) {
    this.selectEl.value = v
    return this
  }
  getValue() {
    return this.selectEl.value
  }
  setDisabled(d: boolean) {
    this.selectEl.disabled = d
    return super.setDisabled(d)
  }
}
export class SliderComponent extends ValueComponent<number> {
  sliderEl: HTMLInputElement
  constructor(containerEl: HTMLElement) {
    super()
    this.sliderEl = makeEl('input', { cls: 'slider', attr: { type: 'range' }, parent: containerEl })
    this.sliderEl.addEventListener('input', () => this.changed?.(Number(this.sliderEl.value)))
  }
  setLimits(min: number | null, max: number | null, step: number | 'any') {
    if (min !== null) this.sliderEl.min = String(min)
    if (max !== null) this.sliderEl.max = String(max)
    this.sliderEl.step = String(step)
    return this
  }
  setValue(v: number) {
    this.sliderEl.value = String(v)
    return this
  }
  getValue() {
    return Number(this.sliderEl.value)
  }
  setDynamicTooltip() {
    this.sliderEl.addEventListener('input', () => (this.sliderEl.title = this.sliderEl.value))
    return this
  }
  showTooltip() {}
  setInstant() {
    return this
  }
  setDisabled(d: boolean) {
    this.sliderEl.disabled = d
    return super.setDisabled(d)
  }
}
export class ColorComponent extends ValueComponent<string> {
  colorPickerEl: HTMLInputElement
  constructor(containerEl: HTMLElement) {
    super()
    this.colorPickerEl = makeEl('input', { attr: { type: 'color' }, parent: containerEl })
    this.colorPickerEl.addEventListener('input', () => this.changed?.(this.colorPickerEl.value))
  }
  setValue(v: string) {
    this.colorPickerEl.value = v
    return this
  }
  getValue() {
    return this.colorPickerEl.value
  }
}
export class ButtonComponent extends BaseComponent {
  buttonEl: HTMLButtonElement
  constructor(containerEl: HTMLElement) {
    super()
    this.buttonEl = makeEl('button', { parent: containerEl })
  }
  setButtonText(t: string) {
    this.buttonEl.textContent = t
    return this
  }
  setIcon(icon: string) {
    setIcon(this.buttonEl, icon)
    return this
  }
  setTooltip(t: string) {
    this.buttonEl.title = t
    this.buttonEl.setAttribute('aria-label', t)
    return this
  }
  setCta() {
    this.buttonEl.classList.add('mod-cta')
    return this
  }
  removeCta() {
    this.buttonEl.classList.remove('mod-cta')
    return this
  }
  setWarning() {
    this.buttonEl.classList.add('mod-warning')
    return this
  }
  setClass(c: string) {
    this.buttonEl.classList.add(c)
    return this
  }
  setDisabled(d: boolean) {
    this.buttonEl.disabled = d
    return super.setDisabled(d)
  }
  onClick(cb: (e: MouseEvent) => unknown) {
    this.buttonEl.addEventListener('click', cb)
    return this
  }
}
export class ExtraButtonComponent extends ButtonComponent {
  extraSettingsEl: HTMLButtonElement
  constructor(containerEl: HTMLElement) {
    super(containerEl)
    this.buttonEl.classList.add('clickable-icon', 'extra-setting-button')
    this.extraSettingsEl = this.buttonEl
  }
}
export class MomentFormatComponent extends TextComponent {
  sampleEl: HTMLElement = makeEl('span')
  setDefaultFormat(f: string) {
    this.inputEl.placeholder = f
    return this
  }
  setSampleEl(el: HTMLElement) {
    this.sampleEl = el
    return this
  }
}
export class ProgressBarComponent extends BaseComponent {
  private el: HTMLProgressElement
  constructor(containerEl: HTMLElement) {
    super()
    this.el = makeEl('progress', { attr: { max: 100 }, parent: containerEl })
  }
  setValue(v: number) {
    this.el.value = v
    return this
  }
  getValue() {
    return this.el.value
  }
}

/** A settings row (name, description, controls), styled as Bedrock's own settings. */
export class Setting {
  settingEl: HTMLElement
  infoEl: HTMLElement
  nameEl: HTMLElement
  descEl: HTMLElement
  controlEl: HTMLElement
  components: BaseComponent[] = []
  constructor(containerEl: HTMLElement) {
    this.settingEl = makeEl('div', { cls: 'setting setting-item', parent: containerEl })
    this.infoEl = makeEl('div', { cls: 'setting-item-info', parent: this.settingEl })
    this.nameEl = makeEl('div', { cls: 'setting-item-name', parent: this.infoEl })
    this.descEl = makeEl('div', { cls: 'setting-item-description muted', parent: this.infoEl })
    this.controlEl = makeEl('div', { cls: 'setting-item-control', parent: this.settingEl })
  }
  setName(name: string | DocumentFragment) {
    this.nameEl.replaceChildren(name)
    return this
  }
  setDesc(desc: string | DocumentFragment) {
    this.descEl.replaceChildren(desc)
    return this
  }
  setHeading() {
    this.settingEl.classList.add('setting-item-heading')
    return this
  }
  setClass(c: string) {
    this.settingEl.classList.add(c)
    return this
  }
  setTooltip(t: string) {
    this.nameEl.title = t
    return this
  }
  setDisabled(d: boolean) {
    this.settingEl.classList.toggle('is-disabled', d)
    for (const c of this.components) c.setDisabled(d)
    return this
  }
  private add<C extends BaseComponent>(c: C, cb: (c: C) => unknown) {
    this.components.push(c)
    cb(c)
    return this
  }
  addText(cb: (c: TextComponent) => unknown) {
    return this.add(new TextComponent(this.controlEl), cb)
  }
  addSearch(cb: (c: SearchComponent) => unknown) {
    return this.add(new SearchComponent(this.controlEl), cb)
  }
  addTextArea(cb: (c: TextAreaComponent) => unknown) {
    return this.add(new TextAreaComponent(this.controlEl), cb)
  }
  addToggle(cb: (c: ToggleComponent) => unknown) {
    return this.add(new ToggleComponent(this.controlEl), cb)
  }
  addDropdown(cb: (c: DropdownComponent) => unknown) {
    return this.add(new DropdownComponent(this.controlEl), cb)
  }
  addSlider(cb: (c: SliderComponent) => unknown) {
    return this.add(new SliderComponent(this.controlEl), cb)
  }
  addColorPicker(cb: (c: ColorComponent) => unknown) {
    return this.add(new ColorComponent(this.controlEl), cb)
  }
  addButton(cb: (c: ButtonComponent) => unknown) {
    return this.add(new ButtonComponent(this.controlEl), cb)
  }
  addExtraButton(cb: (c: ExtraButtonComponent) => unknown) {
    return this.add(new ExtraButtonComponent(this.controlEl), cb)
  }
  addMomentFormat(cb: (c: MomentFormatComponent) => unknown) {
    return this.add(new MomentFormatComponent(this.controlEl), cb)
  }
  addProgressBar(cb: (c: ProgressBarComponent) => unknown) {
    return this.add(new ProgressBarComponent(this.controlEl), cb)
  }
  then(cb: (s: this) => unknown) {
    cb(this)
    return this
  }
}

export class MenuItem {
  title = ''
  icon = ''
  run: ((e: MouseEvent | KeyboardEvent) => unknown) | null = null
  disabled = false
  checked = false
  isSeparator = false
  warning = false
  setTitle(t: string | DocumentFragment) {
    this.title = typeof t === 'string' ? t : (t.textContent ?? '')
    return this
  }
  setIcon(icon: string | null) {
    this.icon = icon ?? ''
    return this
  }
  setChecked(c: boolean | null) {
    this.checked = !!c
    return this
  }
  setDisabled(d: boolean) {
    this.disabled = d
    return this
  }
  setIsLabel(_l: boolean) {
    return this
  }
  setSection(_s: string) {
    return this
  }
  setWarning(w: boolean) {
    this.warning = w
    return this
  }
  setSubmenu(): Menu {
    return new Menu()
  }
  onClick(cb: (e: MouseEvent | KeyboardEvent) => unknown) {
    this.run = cb
    return this
  }
}

export class Menu extends Component {
  private items: MenuItem[] = []
  addItem(cb: (item: MenuItem) => unknown) {
    const item = new MenuItem()
    cb(item)
    this.items.push(item)
    return this
  }
  addSeparator() {
    const s = new MenuItem()
    s.isSeparator = true
    this.items.push(s)
    return this
  }
  setNoIcon() {
    return this
  }
  setUseNativeMenu() {
    return this
  }
  private toBedrock(): BedrockMenuItem[] {
    return this.items.map((i) =>
      i.isSeparator
        ? { separator: true as const }
        : { label: (i.checked ? '✓ ' : '') + i.title, icon: i.icon ? iconByName(i.icon) : undefined, disabled: i.disabled, danger: i.warning, run: () => void i.run?.(new MouseEvent('click')) },
    )
  }
  showAtMouseEvent(e: MouseEvent) {
    showContextMenu({ clientX: e.clientX, clientY: e.clientY }, this.toBedrock())
    return this
  }
  showAtPosition(p: { x: number; y: number }) {
    showContextMenu({ clientX: p.x, clientY: p.y }, this.toBedrock())
    return this
  }
  hide() {
    return this
  }
  close() {}
  onHide(_cb: () => unknown) {}
}

export class Notice {
  noticeEl = makeEl('div', { cls: 'notice' })
  messageEl = this.noticeEl
  constructor(message: string | DocumentFragment, duration?: number) {
    const text = typeof message === 'string' ? message : (message.textContent ?? '')
    this.noticeEl.textContent = text
    notify(text, 'info', duration && duration > 0 ? duration : undefined)
  }
  setMessage(message: string | DocumentFragment) {
    this.noticeEl.replaceChildren(message)
    return this
  }
  hide() {}
}

export class Keymap {
  static isModEvent(e?: MouseEvent | KeyboardEvent | null) {
    return !!e && (e.ctrlKey || e.metaKey) ? 'tab' : false
  }
  static isModifier(e: MouseEvent | KeyboardEvent, mod: string) {
    return mod === 'Mod' ? e.ctrlKey || e.metaKey : mod === 'Shift' ? e.shiftKey : mod === 'Alt' ? e.altKey : mod === 'Ctrl' ? e.ctrlKey : e.metaKey
  }
  pushScope() {}
  popScope() {}
}
export class Scope {
  register(_modifiers: string[] | null, _key: string | null, _func: Fn) {
    return {}
  }
  unregister() {}
}

// ---------- functions ----------

const customIcons = new Map<string, string>()
export function addIcon(id: string, svgContent: string) {
  customIcons.set(id, svgContent)
}
function makeIconSvg(id: string, node: ReturnType<typeof iconByName>): SVGSVGElement {
  const svg = lucideSvg(node)
  svg.classList.add('svg-icon', `lucide-${id.replace(/^lucide-/, '')}`)
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  return svg as SVGSVGElement
}
export function getIcon(id: string): SVGSVGElement | null {
  const custom = customIcons.get(id)
  if (custom) {
    const holder = document.createElement('div')
    holder.innerHTML = DOMPurify.sanitize(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="16" height="16" fill="currentColor">${custom}</svg>`, { USE_PROFILES: { svg: true } })
    return holder.firstElementChild as SVGSVGElement | null
  }
  return makeIconSvg(id, iconByName(id))
}
export function setIcon(el: HTMLElement, id: string) {
  if (customIcons.has(id)) {
    const svg = getIcon(id)
    el.replaceChildren(...(svg ? [svg] : []))
    return
  }
  const svg = makeIconSvg(
    id,
    iconByName(id, (loadedIcon) => {
      if (el.isConnected && el.firstElementChild === svg) el.replaceChildren(makeIconSvg(id, loadedIcon))
    }),
  )
  el.replaceChildren(svg)
}
export const getIconIds = () => [...customIcons.keys()]
export function setTooltip(el: HTMLElement, tooltip: string) {
  el.title = tooltip
  el.setAttribute('aria-label', tooltip)
}

export function debounce<T extends Fn>(fn: T, wait = 0, resetTimer = false) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let last: unknown[] = []
  const run = () => {
    timer = undefined
    return fn(...last)
  }
  const d = (...args: unknown[]) => {
    last = args
    if (timer && !resetTimer) return d
    clearTimeout(timer)
    timer = setTimeout(run, wait)
    return d
  }
  d.cancel = () => {
    clearTimeout(timer)
    timer = undefined
    return d
  }
  d.run = () => (timer ? (clearTimeout(timer), run()) : undefined)
  return d
}

export function renderMatches(el: HTMLElement, text: string, matches: [number, number][] | null) {
  el.replaceChildren()
  let at = 0
  for (const [a, b] of matches ?? []) {
    el.append(text.slice(at, a), makeEl('span', { cls: 'suggestion-highlight', text: text.slice(a, b) }))
    at = b
  }
  el.append(text.slice(at))
}

export function parseLinktext(linktext: string): { path: string; subpath: string } {
  const i = linktext.search(/[#^]/)
  return i < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, i), subpath: linktext.slice(i) }
}
export const getLinkpath = (linktext: string) => parseLinktext(linktext).path
export const stripHeading = (s: string) => s.replace(/[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\]/g, ' ').replace(/\s+/g, ' ').trim()
export function parseFrontMatterTags(fm: Record<string, any> | null): string[] | null {
  if (!fm) return null
  const tags = tagsOf(fm).map((t) => `#${t}`)
  return tags.length ? tags : null
}
export function parseFrontMatterAliases(fm: Record<string, any> | null): string[] | null {
  const raw = fm?.aliases ?? fm?.alias
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/,\s*/) : []
  return list.length ? list : null
}
export function parseFrontMatterEntry(fm: Record<string, any> | null, key: string | RegExp) {
  if (!fm) return null
  const k = typeof key === 'string' ? key : Object.keys(fm).find((x) => key.test(x))
  return k === undefined ? null : (fm[k] ?? null)
}
export function getAllTags(cache: CachedMetadata): string[] | null {
  const tags = (cache.tags ?? []).map((t) => t.tag)
  return tags.length ? [...new Set(tags)] : null
}
export function getFrontMatterInfo(content: string) {
  const fm = readFrontmatter(content)
  return fm ? { exists: true, frontmatter: fm.yaml, from: 4, to: 4 + fm.yaml.length, contentStart: fm.end } : { exists: false, frontmatter: '', from: 0, to: 0, contentStart: 0 }
}
export const parseYaml = (text: string) => yamlParse(text)
export const stringifyYaml = (obj: unknown) => yamlStringify(obj, YAML_STYLE)
export function htmlToMarkdown(html: string | HTMLElement | Document | DocumentFragment) {
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
  if (typeof html === 'string' || html instanceof HTMLElement) return service.turndown(html)
  const box = document.createElement('div')
  box.append((html instanceof Document ? html.body : html).cloneNode(true))
  return service.turndown(box)
}
export function sanitizeHTMLToDom(html: string): DocumentFragment {
  return DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true }) ?? document.createDocumentFragment()
}
export function arrayBufferToBase64(buf: ArrayBuffer) {
  let s = ''
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
  return btoa(s)
}
export function base64ToArrayBuffer(b64: string) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer
}
export const arrayBufferToHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
export const hexToArrayBuffer = (hex: string) => new Uint8Array((hex.match(/../g) ?? []).map((h) => parseInt(h, 16))).buffer

export type RequestUrlParam = { url: string; method?: string; contentType?: string; body?: string | ArrayBuffer; headers?: Record<string, string>; throw?: boolean }
/** Obsidian's requestUrl: from the main process, so pages' CORS rules don't apply. */
export function requestUrl(req: RequestUrlParam | string) {
  const r: RequestUrlParam = typeof req === 'string' ? { url: req } : req
  const headers = { ...(r.headers ?? {}), ...(r.contentType ? { 'Content-Type': r.contentType } : {}) }
  const p = window.bedrock.obsidian.request({ url: r.url, method: r.method, headers, body: r.body }).then((res) => {
    const text = new TextDecoder().decode(res.body)
    if (r.throw !== false && res.status >= 400) throw Object.assign(new Error(`Request failed, status ${res.status}`), { status: res.status, text })
    return {
      status: res.status,
      headers: res.headers,
      arrayBuffer: res.body,
      text,
      get json() {
        return JSON.parse(text)
      },
    }
  })
  return Object.assign(p, {
    arrayBuffer: p.then((x) => x.arrayBuffer),
    text: p.then((x) => x.text),
    json: p.then((x) => x.json),
  })
}
export const request = async (req: RequestUrlParam | string) => (await requestUrl(req)).text

export const Platform = (() => {
  const info = platformInfo(typeof window !== 'undefined' ? window.bedrock?.platform : undefined, typeof window !== 'undefined' ? window.innerWidth : 1024)
  return Object.defineProperty(info, 'resourcePathPrefix', {
    enumerable: true,
    get: () => (typeof window !== 'undefined' && window.bedrock?.fileUrl ? window.bedrock.fileUrl('') : 'bedrock-file://vault/'),
  })
})()

export const apiVersion = '1.8.0'
const cmpVersion = (a: string, b: string) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}
export const requireApiVersion = (version: string) => cmpVersion(apiVersion, version) >= 0

/** CodeMirror state fields some plugins read (state.field(editorInfoField)); registered by communityPlugins.ts. */
export const editorInfoField = cmState.StateField.define<MarkdownView>({
  create: () => ({ get file() { return app?.workspace.getActiveFile() ?? null } }) as unknown as MarkdownView,
  update: (v) => v,
})
export const editorViewField = editorInfoField
export const editorLivePreviewField = cmState.StateField.define<boolean>({ create: () => true, update: (v) => v })
export const editorEditorField = cmState.StateField.define<cmView.EditorView | null>({ create: () => null, update: (v) => v })

export { moment, prepareFuzzySearch, prepareSimpleSearch }
export type { CachedMetadata }

/** Pure JS util.promisify and a refusing child_process stub (plugins run in a sandboxed renderer with no shell access). */
const NODE_UTIL = {
  promisify: (fn: Fn) => (...args: any[]) =>
    new Promise((ok, fail) => fn(...args, (err: unknown, ...res: any[]) => (err ? fail(err) : ok(res.length > 1 ? res : res[0])))),
}
const NODE_CHILD_PROCESS = {
  exec: (...args: any[]) => {
    const cb = args.find((a) => typeof a === 'function')
    cb?.(new Error('Shell commands are disabled in Bedrock'))
  },
}

/** Obsidian-specific CM6 node prop (absent from upstream @codemirror/language; Dataview reads type.prop(tokenClassNodeProp)). */
const tokenClassNodeProp = new lezerCommon.NodeProp<string>()

/** What `require(name)` gives a community plugin: the obsidian module, Bedrock's own CodeMirror and moment. */
export function obsidianRequire(name: string): unknown {
  const modules: Record<string, unknown> = {
    obsidian: OBSIDIAN_MODULE,
    '@codemirror/state': cmState,
    '@codemirror/view': cmView,
    '@codemirror/language': { ...cmLanguage, tokenClassNodeProp },
    '@codemirror/commands': cmCommands,
    '@codemirror/search': cmSearch,
    '@codemirror/autocomplete': cmAutocomplete,
    '@lezer/common': lezerCommon,
    '@lezer/highlight': lezerHighlight,
    '@lezer/lr': lezerLr,
    moment,
    util: NODE_UTIL,
    child_process: NODE_CHILD_PROCESS,
  }
  if (name in modules) return modules[name]
  throw new Error(`Cannot find module '${name}' (Bedrock gives plugins: ${Object.keys(modules).join(', ')})`)
}

const OBSIDIAN_MODULE = {
  AbstractInputSuggest, App, BaseComponent, ButtonComponent, ColorComponent, Component, ConfirmationModal, DataAdapter, DropdownComponent, Editor, EditorSuggest, EditableFileView, Events, ExtraButtonComponent,
  FileManager, FileSystemAdapter: DataAdapter, FileView, FuzzySuggestModal, ItemView, Keymap, MarkdownRenderChild, MarkdownRenderer, MarkdownView, Menu, MenuItem,
  MetadataCache, Modal, MomentFormatComponent, Notice, Platform, Plugin, PluginSettingTab, PopoverSuggest, ProgressBarComponent, Scope, SearchComponent, Setting, SettingPage, SettingTab,
  SliderComponent, SuggestModal, TAbstractFile, TextAreaComponent, TextComponent, TextFileView, TFile, TFolder, ToggleComponent, ValueComponent, Vault: ObsVault, View, Workspace,
  WorkspaceLeaf, addIcon, apiVersion, arrayBufferToBase64, arrayBufferToHex, base64ToArrayBuffer, debounce, editorEditorField, editorInfoField,
  editorLivePreviewField, editorViewField, getAllTags, getFrontMatterInfo, getIcon, getIconIds, getLinkpath, hexToArrayBuffer, htmlToMarkdown, moment, normalizePath,
  parseFrontMatterAliases, parseFrontMatterEntry, parseFrontMatterTags, parseLinktext, parseYaml, prepareFuzzySearch, prepareSimpleSearch, renderMatches, request,
  requestUrl, requireApiVersion, sanitizeHTMLToDom, setIcon, setTooltip, stringifyYaml, stripHeading,
}

/** The plugin's display name for a file path (for the UI). */
export const fileTitle = (path: string) => displayName(path)
