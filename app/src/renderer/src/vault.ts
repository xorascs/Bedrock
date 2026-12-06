import * as Y from 'yjs'
import { applyTextDiff } from '../../../../shared/diff.ts'
import { applyCanvasJson, canvasNodes, canvasToJson } from '../../../../shared/canvas.ts'
import { META } from '../../../../shared/protocol.ts'
import { SyncClient } from '../../../../shared/sync-client.ts'
import type { Config } from '../../preload/index.ts'
import { displayName, extractSection, inlineTags, linkTargets, orphanedAttachments, relink, resolveLink, stripTarget } from './links'
import type { FileInfo } from './bases/expr'
import type { WidgetSpec } from './markdown'
import { frontmatterProps, frontmatterTags, readFrontmatter, setProperty } from './properties'
import { fillTemplate, formatDate } from './templates'
import { bookmarkKey, groupMembers, isInGroup, type Bookmark } from './bookmarkModel'
import { allFolders, attachmentFolderFor, baseName, excludedMatcher, folderPrefix, type LastEdit, linkTargetPath, linkText, newNoteFolder, shouldRecordEdit } from './fileOps'
import { notify } from './notice'
import { tx } from './i18n.ts'

export type { Bookmark } from './bookmarkModel'

/** A note (`.md`), or an attachment when it has a `hash` (SHA-256 of its bytes, stored on the server). */
export type FileEntry = { path: string; hash?: string; lastEdit?: LastEdit }
/** A deleted file, kept for everyone to restore (its content stays on the server). */
export type TrashEntry = FileEntry & { deletedAt: number; by: string }
const TRASH_DAYS = 30
export type Media = 'image' | 'audio' | 'video' | 'pdf'
/** What a ![[link]] shows: a note's text, or an attachment. */
export type EmbedTarget = { id: string; markdown: string } | { id: string; url: string; media: Media } | { id: string; widget: WidgetSpec }

/** Shared by the whole team (they live in the vault, not on one computer). */
export const DEFAULT_SETTINGS = {
  templateFolder: 'Templates',
  dateFormat: 'YYYY-MM-DD',
  timeFormat: 'HH:mm',
  dailyFolder: '',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: '',
  uniqueFolder: '',
  uniqueTemplate: '',
  /** Moment format of a unique note's name. */
  uniqueFormat: 'YYYYMMDDHHmm',
  /** '1': open today's daily note when the vault opens. */
  dailyOnStartup: '',
  /** A note (path) opened when the vault opens; '' for the last open ones. */
  startupFile: '',
  attachmentFolder: '',
  /** The team's time zone (IANA, e.g. Europe/Moscow): what "today" is for daily notes written by the server API. */
  timezone: '',
  /** Files and links: 'root' | 'current' (the current file's folder) | 'folder' (newNoteFolder). */
  newNoteLocation: 'root',
  newNoteFolder: '',
  /** Template (path) for every new note; '' for none. */
  newNoteTemplate: '',
  /** 'root' | 'folder' (attachmentFolder) | 'current' | 'subfolder' (attachmentSubfolder next to the current file). */
  attachmentLocation: 'folder',
  attachmentSubfolder: 'attachments',
  /** 'shortest' | 'relative' | 'absolute'. */
  linkFormat: 'shortest',
  /** '1' for [[wikilinks]], '' for [markdown](links). */
  useWikilinks: '1',
  /** One rule per line: path prefix, glob or /regex/. */
  excludedFiles: '',
  /** '1': show files of every type (generic icon, open in the default program). */
  showAllFiles: '',
}
export type VaultSettings = typeof DEFAULT_SETTINGS
export type Peer = { clientId: number; name: string; color: string; doc?: string }

const api = window.bedrock
const SAVE_MS = 500
const RETRY_MS = 20_000
const SNAP_MS = 5 * 60_000
const SNAP_KEEP = 20
const MAX_ATTACHMENT = 50 * 1024 * 1024
/** Files kept as shared documents (edited live); every other synced file is an attachment. */
export type DocKind = 'note' | 'canvas' | 'base'
export function docKind(path: string): DocKind | null {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase()
  return ext === '.md' ? 'note' : ext === '.canvas' ? 'canvas' : ext === '.base' ? 'base' : null
}
/** The file's content as written to disk. */
const content = (path: string, doc: Y.Doc) => (docKind(path) === 'canvas' ? canvasToJson(doc) : doc.getText('text').toString())
/** Applies a file's content to its document with the smallest change; false when it can't be read (half-written JSON). */
function setContent(path: string, doc: Y.Doc, next: string): boolean {
  if (docKind(path) === 'canvas') return applyCanvasJson(doc, next)
  applyTextDiff(doc.getText('text'), next)
  return true
}

export function mediaKind(path: string): Media | null {
  const ext = path.split('.').pop()!.toLowerCase()
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp'].includes(ext)) return 'image'
  if (['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus', 'weba'].includes(ext)) return 'audio'
  if (['mp4', 'webm', 'mov', 'mkv', 'ogv', '3gp'].includes(ext)) return 'video'
  if (ext === 'pdf') return 'pdf'
  return null
}

/** URL the window can load an attachment from (served by the main process, vault files only). */
export const fileUrl = (path: string) => `bedrock-file://vault/${path.split('/').map(encodeURIComponent).join('/')}`

/**
 * A vault folder on disk kept in sync with the server. Notes: the Yjs documents are the source of truth; every change
 * (ours or a colleague's) is written to the .md file, and files changed by other programs are diffed back in.
 * Attachments: content-addressed files; the file list says which hash each path should have.
 */
export class Vault {
  readonly meta = new Y.Doc()
  readonly files = this.meta.getMap<FileEntry>('files')
  readonly sharedSettings = this.meta.getMap<string>('settings')
  readonly bookmarks = this.meta.getArray<Bookmark>('bookmarks')
  readonly trash = this.meta.getMap<TrashEntry>('trash')
  /** Folders made in the app ('A/B/'), so empty ones show for everyone; folders holding files need no entry. */
  readonly folders = this.meta.getMap<boolean>('folders')
  private readonly userName: string
  private excluded = { rules: '', test: (_path: string) => false }
  readonly client: SyncClient
  version = 0

  private lastDisk = new Map<string, string>() // id -> text the .md file holds as far as we know
  private adopt = new Map<string, string>() // id -> text of a local file found at a path the server already knows
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private listeners = new Set<() => void>()
  private scanned = false
  private scanDone = false
  private scanWaiters: (() => void)[] = []
  private prepared = new Map<string, { path: string; text: string }>() // claimed on the server, not filled yet
  private uploads = new Set<string>() // attachment ids still to upload
  private downloads = new Set<string>() // attachment ids still to download
  private pumping = false
  private pumpAgain = false
  private retryTimer: ReturnType<typeof setInterval> | undefined
  private snapTimer: ReturnType<typeof setInterval> | undefined
  private snapped = new Map<string, { text: string; at: number }>() // note -> its text at the last local snapshot

  /** The vault's name on the server (keys this computer's per-vault settings). */
  readonly vaultId: string

  constructor(config: Config) {
    this.vaultId = config.vaultId
    this.userName = config.userName
    const url = new URL(`/v/${config.vaultId}`, config.serverUrl.replace(/^http/, 'ws'))
    url.searchParams.set('user', config.userName) // only read by the local dev server; keys name users in production
    this.client = new SyncClient(url.toString(), this.meta)
    this.client.onStatus = (status) => {
      if (status === 'online') void this.pump()
      this.emit()
    }
    this.client.onSynced = (id) => void this.onSynced(id)
    this.client.onHello = () => this.emit() // the server says whether we may edit (read-only users)
    this.client.awareness.setLocalStateField('user', userStyle(config.userName))
    this.client.awareness.on('change', () => this.emit())
  }

  async start() {
    const metaState = await api.readState(META)
    if (metaState) Y.applyUpdate(this.meta, metaState)

    const attachments: string[] = []
    for (const [id, { path, hash }] of [...this.files.entries()]) {
      if (hash) {
        attachments.push(id)
        continue
      }
      const doc = new Y.Doc()
      const state = await api.readState(id)
      if (state) Y.applyUpdate(doc, state)
      const disk = await api.read(path)
      if (disk === null && state) {
        this.discard(id) // deleted on disk while the app was closed
        void api.deleteState(id)
        continue
      }
      if (disk !== null && !state) this.adopt.set(id, disk)
      if (disk !== null && state) {
        if (disk !== content(path, doc)) {
          setContent(path, doc, disk) // edited by another program while the app was closed
          await api.writeState(id, Y.encodeStateAsUpdate(doc)) // or a crash now would apply the same edit twice
        }
        this.lastDisk.set(id, disk)
      }
      this.attach(id, doc)
    }

    this.meta.on('update', (update: Uint8Array, origin: unknown) => {
      this.schedule(META)
      this.emitSoon() // settings and bookmarks
      if (origin !== 'remote' && origin !== 'local-peer') api.sendLocalUpdate?.(META, update)
    })
    this.files.observe((event) => this.onFilesChanged(event))
    api.onChanged((path) => void this.onDiskChanged(path))
    api.onLocalUpdate?.((docId, update) => {
      if (docId === META) Y.applyUpdate(this.meta, update, 'local-peer')
      else {
        const doc = this.client.docs.get(docId)
        if (doc) Y.applyUpdate(doc, update, 'local-peer')
      }
    })
    api.onClosing(async () => {
      this.client.flush()
      await this.saveAll()
      this.client.stop()
      api.closeNow()
    })
    addEventListener('beforeunload', () => {
      this.client.flush()
      void this.saveAll()
    }) // Ctrl+R
    await api.writeState(META, Y.encodeStateAsUpdate(this.meta))
    for (const id of attachments) await this.checkAttachment(id)
    this.retryTimer = setInterval(() => void this.pump(), RETRY_MS)
    this.snapTimer = setInterval(() => void this.snapshot(), SNAP_MS)
    void this.snapshot() // baseline: what the notes say now
    this.client.connect()
    this.emit()
  }

  stop() {
    clearInterval(this.retryTimer)
    clearInterval(this.snapTimer)
    this.client.stop()
    void this.saveAll()
  }

  // --- for the UI ---

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Excluded files (Settings → Files and links): left out of search, graph and suggestions. */
  isExcluded(path: string): boolean {
    const rules = this.settings().excludedFiles
    if (rules !== this.excluded.rules) this.excluded = { rules, test: excludedMatcher(rules) }
    return this.excluded.test(path)
  }

  /** Shown in the explorer and switcher: notes, canvases, bases and media; every file with "Show all file types". */
  isShown(path: string): boolean {
    return !!docKind(path) || !!mediaKind(path) || !!this.settings().showAllFiles
  }

  /** The link to insert into `fromPath` for `targetPath`, as the link settings say ([[…]] or […](…)); "!" + it embeds. */
  linkTo(targetPath: string, fromPath: string, alias = '', sub = ''): string {
    return linkText(targetPath, fromPath, this.allFiles(), this.settings(), alias, sub)
  }

  /** Who last edited a file and when (recorded by the editing client). */
  lastEdit(id: string): LastEdit | undefined {
    return this.files.get(id)?.lastEdit
  }

  /** Every folder ('A/', 'A/B/'): those holding files and the empty ones made in the app. */
  folderPaths(): Set<string> {
    return allFolders(this.allFiles(), this.folders.keys())
  }

  /** Notes (.md) only. */
  list(): { id: string; path: string }[] {
    return this.allFiles().filter((f) => docKind(f.path) === 'note')
  }

  /** Notes, canvases, bases and attachments. */
  allFiles(): { id: string; path: string; hash?: string }[] {
    return [...this.files.entries()].map(([id, f]) => ({ id, path: f.path, hash: f.hash })).sort((a, b) => a.path.localeCompare(b.path))
  }

  entry(id: string): FileEntry | undefined {
    return this.files.get(id)
  }

  doc(id: string): Y.Doc | undefined {
    return this.client.docs.get(id)
  }

  /** Other people (not us), each with the note they have open. */
  peers(): Peer[] {
    const peers: Peer[] = []
    for (const [clientId, state] of this.client.awareness.getStates()) {
      if (clientId !== this.client.awareness.clientID && state.user) peers.push({ clientId, ...state.user, doc: state.doc ?? undefined })
    }
    return peers
  }

  settings(): VaultSettings {
    return { ...DEFAULT_SETTINGS, ...Object.fromEntries([...this.sharedSettings.entries()].filter(([k]) => k in DEFAULT_SETTINGS)) }
  }

  setSetting(key: keyof VaultSettings, value: string) {
    if (value === DEFAULT_SETTINGS[key]) this.sharedSettings.delete(key)
    else this.sharedSettings.set(key, value.trim())
  }

  /** Notes in the template folder. */
  templates(): { id: string; path: string }[] {
    const folder = folderPrefix(this.settings().templateFolder)
    return folder ? this.list().filter((n) => n.path.startsWith(folder)) : []
  }

  /** Template text with its variables filled for a note called `title`. */
  renderTemplate(templatePath: string, title: string, date?: Date): string {
    const id = this.idByPath(templatePath.endsWith('.md') ? templatePath : `${templatePath}.md`)
    return id ? fillTemplate(this.text(id), title, this.settings(), date) : ''
  }

  /**
   * Today's daily note, created from its template when missing. Online, the server decides who creates it, so people
   * opening "today" at the same moment get one note (the others open the winner's).
   */
  async dailyNote(date = new Date()): Promise<string | undefined> {
    const s = this.settings()
    const name = formatDate(date, s.dailyFormat || DEFAULT_SETTINGS.dailyFormat)
    const path = `${folderPrefix(s.dailyFolder)}${name}.md`
    const existing = this.idByPath(path)
    if (existing) return existing
    if (this.pathError(path)) return undefined
    // {{date}} is the note's day, not today (a note for last Monday says last Monday)
    const text = s.dailyTemplate ? this.renderTemplate(s.dailyTemplate, displayName(path), date) : ''
    // shortcut: offline there is no one to ask, so two people offline can still each create it
    if (this.client.status !== 'online') return this.createFile(path, text, false)
    const id = crypto.randomUUID()
    this.prepared.set(id, { path, text })
    try {
      const claim = await api.createOnce(id, path)
      if (!claim.created) {
        this.prepared.delete(id)
        return claim.id // a colleague's note: its entry arrives with the file list
      }
      this.fill(id)
      return id
    } catch {
      this.prepared.delete(id) // connection lost meanwhile: create it here
      return this.idByPath(path) ?? this.createFile(path, text, false)
    }
  }

  /** A note the server let us create: its document with the template text (once, whichever comes first). */
  private fill(id: string) {
    const p = this.prepared.get(id)
    if (!p) return
    this.prepared.delete(id)
    this.createFile(p.path, p.text, false, id)
  }

  /** A note named by the current time (Zettelkasten). */
  uniqueNote(): string | undefined {
    const s = this.settings()
    const path = this.freePath(`${folderPrefix(s.uniqueFolder)}${formatDate(new Date(), s.uniqueFormat || DEFAULT_SETTINGS.uniqueFormat)}.md`)
    if (this.pathError(path)) return undefined
    return this.createFile(path, s.uniqueTemplate ? this.renderTemplate(s.uniqueTemplate, displayName(path)) : '', false)
  }

  /** What ![[target]] shows: "Note", "Note#Heading", "Note#^block", "#Heading", "image.png", "doc.pdf#page=2". */
  embedSource(target: string, fromId?: string): EmbedTarget | null {
    const hash = target.search(/[#^]/)
    const name = (hash < 0 ? target : target.slice(0, hash)).trim()
    const sub = hash < 0 ? '' : target.slice(hash)
    const hit = name ? resolveLink(name, this.allFiles(), fromId ? this.files.get(fromId)?.path : undefined) : fromId && this.files.has(fromId) ? { id: fromId, path: this.files.get(fromId)!.path } : undefined
    if (!hit) return null
    const entry = this.files.get(hit.id)!
    if (entry.hash) {
      const media = mediaKind(entry.path)
      if (media === 'pdf') return { id: hit.id, widget: { kind: 'pdf', path: entry.path, sub: sub || undefined } }
      return media ? { id: hit.id, url: fileUrl(entry.path), media } : null
    }
    const kind = docKind(entry.path)
    if (kind === 'base') return { id: hit.id, widget: { kind, path: entry.path, view: sub.replace(/^#/, '').trim() || undefined } }
    if (kind === 'canvas') return { id: hit.id, widget: { kind, path: entry.path } }
    const text = this.text(hit.id)
    const section = extractSection(text.slice(readFrontmatter(text)?.end ?? 0), sub)
    return section === null ? null : { id: hit.id, markdown: section }
  }

  isBookmarked(b: Bookmark): boolean {
    const key = bookmarkKey(b)
    return this.bookmarks.toArray().some((x) => bookmarkKey(x) === key)
  }

  toggleBookmark(b: Bookmark) {
    const key = bookmarkKey(b)
    const i = this.bookmarks.toArray().findIndex((x) => bookmarkKey(x) === key)
    if (i >= 0) this.bookmarks.delete(i, 1)
    else this.bookmarks.push([b])
  }

  /** Adds a bookmark (into group `group`, a group bookmark's id); an existing one is left where it is. */
  addBookmark(b: Bookmark, group?: string) {
    if (b.kind !== 'group' && this.isBookmarked(b)) return
    const { group: _old, ...rest } = b
    this.bookmarks.push([group ? { ...rest, group } : rest])
  }

  /** Removes the bookmark at `index` (a group with everything in it). */
  removeBookmark(index: number) {
    const items = this.bookmarks.toArray()
    const b = items[index]
    if (!b) return
    const gone = [index, ...(b.kind === 'group' ? groupMembers(items, b.id) : [])].sort((x, y) => y - x)
    this.meta.transact(() => gone.forEach((i) => this.bookmarks.delete(i, 1)))
  }

  /** Changes a bookmark in place (rename: `{ title }`). */
  updateBookmark(index: number, patch: Partial<{ title: string }>) {
    const b = this.bookmarks.get(index)
    if (!b) return
    this.meta.transact(() => {
      this.bookmarks.delete(index, 1)
      this.bookmarks.insert(index, [{ ...b, ...patch }])
    })
  }

  /** Moves the bookmark at `index` into `group` (undefined: top level), before the item at `before` or at the end. */
  moveBookmark(index: number, group: string | undefined, before?: number) {
    const items = this.bookmarks.toArray()
    const b = items[index]
    if (!b || index === before || (b.kind === 'group' && isInGroup(items, group, b.id))) return
    const { group: _old, ...rest } = b
    let at = before ?? items.length
    if (at > index) at--
    this.meta.transact(() => {
      this.bookmarks.delete(index, 1)
      this.bookmarks.insert(at, [group ? { ...rest, group } : rest])
    })
  }

  /**
   * A new note, canvas or base in `folder` ('' or 'Folder/'). Without a folder it goes where Settings → Files and links
   * says (next to `fromPath`, the current file, if so); new notes get the default template.
   */
  newNote(folder?: string, kind: DocKind = 'note', fromPath?: string): string {
    const s = this.settings()
    const ext = kind === 'note' ? 'md' : kind
    let path = this.freePath(`${folder ?? newNoteFolder(s, fromPath)}Untitled.${ext}`)
    if (this.pathError(path)) path = this.freePath(`Untitled.${ext}`) // a bad folder in the settings
    const text = kind === 'base' ? NEW_BASE : kind === 'note' && s.newNoteTemplate ? this.renderTemplate(s.newNoteTemplate, displayName(path)) : ''
    return this.createFile(path, text, false)
  }

  /**
   * A pasted or dropped file: saved where the attachment settings say (next to `fromPath`, the file it goes into, if
   * so) and shared. Returns the name to link with.
   */
  async saveAttachment(name: string, bytes: Uint8Array, fromPath?: string): Promise<string | null> {
    if (!mediaKind(name) && !this.settings().showAllFiles) return null
    if (bytes.length > MAX_ATTACHMENT) {
      notify(tx('Файлы больше 50 МБ не синхронизируются'))
      return null
    }
    const safe = name.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/^\.+/, '')
    let path = this.freePath(`${attachmentFolderFor(this.settings(), fromPath)}${safe}`)
    if (badPath(path)) path = this.freePath(safe)
    try {
      await api.writeBytes(path, bytes)
    } catch (e) {
      console.error(e)
      notify(tx("Файл «{0}» не сохранён: этот тип файлов не синхронизируется", safe))
      return null
    }
    await this.addAttachment(path)
    return path
  }

  text(id: string): string {
    return this.client.docs.get(id)?.getText('text').toString() ?? ''
  }

  notesWithText() {
    return this.list().map((n) => {
      const text = this.text(n.id)
      return { ...n, text, tags: [...new Set([...frontmatterTags(text), ...inlineTags(text)])], props: frontmatterProps(text) }
    })
  }

  /** Sets a note's text with the smallest edit (keeps colleagues' concurrent edits elsewhere in the note). */
  replaceText(id: string, next: string) {
    const ytext = this.client.docs.get(id)?.getText('text')
    if (ytext) applyTextDiff(ytext, next)
  }

  /** Puts back an earlier version of a note, canvas or base (a normal edit: everyone gets it, and it can be undone). */
  restore(id: string, content: string) {
    const doc = this.client.docs.get(id)
    const path = this.files.get(id)?.path
    if (doc && path) setContent(path, doc, content)
  }

  /** Sets one property of a note (Bases' cell editing); null or '' removes it. */
  setProperty(id: string, key: string, value: unknown) {
    this.replaceText(id, setProperty(this.text(id), key, value))
  }

  /** Every file as Bases sees it: properties, tags and links of notes, and times / sizes from disk. */
  baseFiles(stats: Record<string, { ctime: number; mtime: number; size: number }>): FileInfo[] {
    const files = this.allFiles()
    const path = (t: string) => resolveLink(t, files)?.path ?? t
    return files.map((f) => {
      const s = stats[f.path] ?? { ctime: 0, mtime: 0, size: 0 }
      if (docKind(f.path) !== 'note') return { path: f.path, ...s, tags: [], links: [], embeds: [], props: {} }
      const text = this.text(f.id)
      return {
        path: f.path,
        ...s,
        tags: [...new Set([...frontmatterTags(text), ...inlineTags(text)])],
        links: [...new Set(linkTargets(text).map(path))],
        embeds: [...text.matchAll(/!\[\[([^\]|#^]+)/g)].map((m) => path(m[1].trim())),
        props: frontmatterProps(text),
      }
    })
  }

  /** Replaces one line of a note (used to turn a mention into a link). */
  editLine(id: string, line: number, edit: (text: string) => string) {
    const ytext = this.client.docs.get(id)?.getText('text')
    if (!ytext) return
    const lines = ytext.toString().split('\n')
    if (line >= lines.length) return
    lines[line] = edit(lines[line])
    applyTextDiff(ytext, lines.join('\n'))
  }

  /** Note or attachment a [[link]] points to; with `create`, makes a missing note (as Obsidian does on click). */
  resolve(target: string, create = false, fromPath?: string): string | undefined {
    const clean = stripTarget(target)
    if (!clean) return undefined
    const hit = resolveLink(clean, this.allFiles(), fromPath)
    if (hit || !create) return hit?.id
    const path = `${clean.replace(/\.md$/i, '')}.md`
    return this.pathError(path) ? undefined : this.createFile(path, '', false)
  }

  /** Names to offer after [[: non-excluded notes (path when two share a name) and attachments with their extension. */
  linkNames(includeExcluded = false): string[] {
    const files = this.allFiles().filter((f) => includeExcluded || !this.isExcluded(f.path))
    const count = new Map<string, number>()
    for (const f of files) count.set(displayName(f.path), (count.get(displayName(f.path)) ?? 0) + 1)
    return files.map((f) => (count.get(displayName(f.path))! > 1 ? f.path.replace(/\.md$/, '') : displayName(f.path)))
  }

  backlinkCount(id: string): number {
    const files = this.allFiles()
    return this.list().filter((n) => n.id !== id && linkTargets(this.text(n.id)).some((t) => resolveLink(t, files)?.id === id)).length
  }

  /** Returns an error message, or null when renamed. Every file keeps its extension (a note stays .md). */
  rename(id: string, path: string): string | null {
    const entry = this.files.get(id)
    if (!entry) return null
    path = path.trim()
    const ext = `.${entry.path.split('.').pop()}`
    if (!path.toLowerCase().endsWith(ext.toLowerCase())) path += ext
    if (path === entry.path) return null
    const problem = this.pathError(path)
    if (problem) return problem
    this.relinkTo(id, path)
    this.files.set(id, { ...entry, path })
    return null
  }

  /** Moves every file and empty folder under `from` ('Folder/') to `to` ('Other/'), updating links. */
  renameFolder(from: string, to: string): string | null {
    to = folderPrefix(to)
    if (to === from) return null
    if (!to || badPath(to.slice(0, -1))) return NAME_ERROR
    if (to.startsWith(from)) return tx('Нельзя переместить папку внутрь неё самой')
    if (this.folderPaths().has(to)) return tx('Папка с таким именем уже есть')
    const moving = this.allFiles().filter((n) => n.path.startsWith(from))
    const problem = moving.map((n) => this.pathError(to + n.path.slice(from.length))).find(Boolean)
    if (problem) return problem
    this.meta.transact(() => {
      for (const n of moving) this.rename(n.id, to + n.path.slice(from.length))
      for (const f of [...this.folders.keys()]) {
        if (!f.startsWith(from)) continue
        this.folders.delete(f)
        this.folders.set(to + f.slice(from.length), true)
      }
    })
    return null
  }

  /** "Move file to…": keeps the name, changes the folder ('' or 'Folder/'). */
  moveFile(id: string, folder: string): string | null {
    const path = this.files.get(id)?.path
    return path ? this.rename(id, folder + baseName(path)) : null
  }

  /** Moves folder `from` ('A/B/') into folder `into` ('' or 'C/'). */
  moveFolder(from: string, into: string): string | null {
    return this.renameFolder(from, `${into}${baseName(from)}/`)
  }

  /** A new folder (stays visible to everyone while empty). Returns an error message, or null. */
  createFolder(path: string): string | null {
    const prefix = folderPrefix(path)
    if (!prefix || badPath(prefix.slice(0, -1))) return NAME_ERROR
    if (this.folderPaths().has(prefix)) return tx('Папка с таким именем уже есть')
    this.folders.set(prefix, true)
    return null
  }

  /** Deletes a folder for everyone: its files go to the shared trash. */
  deleteFolder(folder: string) {
    this.meta.transact(() => {
      for (const f of this.allFiles()) if (f.path.startsWith(folder)) this.discard(f.id)
      for (const k of [...this.folders.keys()]) if (k.startsWith(folder)) this.folders.delete(k)
    })
  }

  /** A copy next to the file ("Name 1.md"): notes, canvases and bases copy their content, attachments their bytes. */
  async duplicate(id: string): Promise<string | undefined> {
    const entry = this.files.get(id)
    if (!entry) return
    const path = this.freePath(entry.path)
    if (!entry.hash) {
      const doc = this.client.docs.get(id)
      return doc ? this.createFile(path, content(entry.path, doc), false) : undefined
    }
    const bytes = await api.readBytes(entry.path)
    if (!bytes) return
    await api.writeBytes(path, bytes)
    await this.addAttachment(path)
    return this.idByPath(path)
  }

  /**
   * Rebuild vault cache: saves pending edits, re-reads every file on disk (taking in changes the watcher missed,
   * writing back missing notes, re-downloading missing attachments) and adds files not in the vault yet.
   */
  async rebuild() {
    await this.saveAll()
    for (const [id, { path, hash }] of [...this.files.entries()]) {
      if (hash) {
        if (await api.fileInfo(path)) await this.checkAttachment(id)
        else this.downloads.add(id)
        continue
      }
      const doc = this.client.docs.get(id)
      if (!doc || this.adopt.has(id)) continue
      const disk = await api.read(path)
      if (disk === null) {
        this.lastDisk.delete(id)
        this.schedule(id)
      } else if (disk !== this.lastDisk.get(id) && disk !== content(path, doc)) {
        // only a change made outside the app wins; our own (older) write must not undo a colleague's newer edit
        if (setContent(path, doc, disk)) this.lastDisk.set(id, disk)
      }
    }
    await this.importNewFiles()
    void this.pump()
    this.emit()
  }

  /**
   * Obsidian's "Automatically update internal links": the person who renames rewrites the links in every note
   * (normal shared edits, so everyone gets them once). Renames made outside the app don't relink.
   */
  private relinkTo(id: string, path: string) {
    const files = this.allFiles()
    const nextFiles = files.map((f) => (f.id === id ? { ...f, path } : f))
    const linkFormat = this.settings().linkFormat
    const isNote = /\.md$/i.test(path)
    for (const n of this.list()) {
      const ytext = this.client.docs.get(n.id)?.getText('text')
      if (!ytext) continue
      const before = ytext.toString()
      const pointsHere = (t: string) => resolveLink(t, files, n.path)?.id === id
      const nextHref = linkTargetPath(path, n.path, nextFiles, linkFormat)
      const nextWiki = isNote ? nextHref.replace(/\.md$/i, '') : nextHref
      const after = relink(before, pointsHere, nextWiki, nextHref)
      if (after !== before) applyTextDiff(ytext, after)
    }
    const old = this.files.get(id)!.path
    for (const f of this.allFiles()) {
      const doc = docKind(f.path) === 'canvas' ? this.client.docs.get(f.id) : undefined
      if (!doc) continue
      const nodes = canvasNodes(doc)
      doc.transact(() => {
        for (const n of nodes.values()) if (n.file === old) nodes.set(n.id, { ...n, file: path })
      })
    }
  }

  private pathError(path: string): string | null {
    if (badPath(path)) return NAME_ERROR
    return this.idByPath(path) ? tx('Файл с таким именем уже есть') : null
  }

  /** Attachments only these notes use (offered for deletion with them). */
  orphanAttachments(ids: string[]): string[] {
    const gone = new Set(ids)
    const docs = this.allFiles().filter((f) => !f.hash)
    const removed = docs.filter((f) => gone.has(f.id)).map((f) => ({ path: f.path, text: this.text(f.id) }))
    return orphanedAttachments(removed, docs.filter((f) => !gone.has(f.id)).map((f) => this.text(f.id)), this.allFiles())
  }

  /**
   * File Recovery: every few minutes the notes that changed get a local snapshot on this computer (works offline;
   * the server's version history needs a connection). The text before the first change is kept too.
   */
  private async snapshot() {
    const now = Date.now()
    for (const n of this.list()) {
      const text = this.text(n.id)
      const last = this.snapped.get(n.id)
      if (!last) {
        this.snapped.set(n.id, { text, at: now })
        continue
      }
      if (last.text === text) continue
      this.snapped.set(n.id, { text, at: now })
      const old = await this.localSnapshots(n.id)
      const next = old.at(-1)?.text === last.text ? [...old, { at: now, text }] : [...old, { at: last.at, text: last.text }, { at: now, text }]
      const bytes = new TextEncoder().encode(JSON.stringify(next.slice(-SNAP_KEEP)))
      await api.writeState(`snap-${n.id}`, bytes).catch(() => {}) // a pop-out window, or the disk is full: nothing to lose yet
    }
  }

  /** This computer's snapshots of a note, oldest first. */
  async localSnapshots(id: string): Promise<{ at: number; text: string }[]> {
    try {
      const bytes = await api.readState(`snap-${id}`)
      return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : []
    } catch {
      return []
    }
  }

  /** A note, canvas or base at exactly `path` (Obsidian plugins' vault.create); returns its id, or the problem. */
  createAt(path: string, text: string): { id: string } | { error: string } {
    if (!docKind(path)) return { error: tx('Не заметка, холст или база') }
    const problem = this.pathError(path)
    return problem ? { error: problem } : { id: this.createFile(path, text, false) }
  }

  /** Resolves once the team's shared state has arrived and the disk was scanned (every file has its entry). */
  whenScanned(): Promise<void> {
    return this.scanDone ? Promise.resolve() : new Promise((r) => this.scanWaiters.push(r))
  }

  /** Deletes for everyone; the file goes to the shared trash. */
  remove(id: string) {
    this.discard(id)
  }

  private discard(id: string) {
    const entry = this.files.get(id)
    if (!entry) return
    this.meta.transact(() => {
      this.trash.set(id, { ...entry, deletedAt: Date.now(), by: this.userName })
      this.files.delete(id)
    })
  }

  /** Brings a deleted file back for everyone (under a free name if its path was taken meanwhile). */
  restoreFromTrash(id: string): string {
    const t = this.trash.get(id)
    if (!t) return id
    const path = this.idByPath(t.path) ? this.freePath(t.path) : t.path
    this.meta.transact(() => {
      this.trash.delete(id)
      this.files.set(id, t.hash ? { path, hash: t.hash } : { path })
    })
    return id
  }

  /** Deleted files, newest first. */
  trashed(): (TrashEntry & { id: string })[] {
    return [...this.trash.entries()].map(([id, t]) => ({ ...t, id })).sort((a, b) => b.deletedAt - a.deletedAt)
  }

  // --- notes: documents <-> disk ---

  private attach(id: string, doc: Y.Doc) {
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.schedule(id)
      this.emitSoon() // word count, backlinks, graph
      if (origin !== 'remote' && origin !== 'local-peer') {
        this.recordEdit(id)
        api.sendLocalUpdate?.(id, update)
      }
    })
    this.client.addDoc(id, doc)
  }

  /** "Who edited last": our name on a file we changed (not on every keystroke, see shouldRecordEdit). */
  private recordEdit(id: string) {
    const entry = this.files.get(id)
    const now = Date.now()
    if (entry && shouldRecordEdit(entry.lastEdit, this.userName, now)) this.files.set(id, { ...entry, lastEdit: { by: this.userName, at: now } })
  }

  private createFile(path: string, text: string, onDisk: boolean, id: string = crypto.randomUUID()): string {
    const doc = new Y.Doc()
    if (text) setContent(path, doc, text)
    if (onDisk) this.lastDisk.set(id, text)
    this.attach(id, doc)
    this.files.set(id, { path })
    this.schedule(id)
    return id
  }

  private onFilesChanged(event: Y.YMapEvent<FileEntry>) {
    const remote = event.transaction.origin === 'remote'
    for (const [id, change] of event.changes.keys) {
      const now = this.files.get(id)
      if (change.action === 'add') {
        if (now?.hash) {
          void this.checkAttachment(id) // a colleague's file, or one restored from the trash: download it
        } else void this.onAdded(id)
      } else if (change.action === 'update') {
        const old = change.oldValue as FileEntry
        if (old.path !== now!.path) api.rename(old.path, now!.path).catch((e) => console.error(e))
        if (remote && now!.hash && now!.hash !== old.hash) void this.checkAttachment(id) // a colleague replaced the file
      } else {
        api.trash((change.oldValue as FileEntry).path).catch((e) => console.error(e))
        this.drop(id)
      }
    }
    this.emit()
  }

  /** A note someone else created. */
  private async onAdded(id: string) {
    if (this.prepared.has(id)) return this.fill(id) // our claim, echoed by the server before its answer came
    if (this.client.docs.has(id)) return // created here
    const path = this.files.get(id)?.path
    if (!path) return
    const disk = await api.read(path)
    if (this.client.docs.has(id) || !this.files.has(id)) return
    if (disk !== null) this.adopt.set(id, disk) // compare once the server's copy arrives, before overwriting
    this.attach(id, new Y.Doc())
  }

  private async onSynced(id: string) {
    if (id === META) {
      if (!this.scanned) {
        this.scanned = true
        // the first app to see this vault records its time zone for the server's "today" (editable in vault settings)
        if (!this.settings().timezone) this.setSetting('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone)
        const old = Date.now() - TRASH_DAYS * 864e5
        for (const [tid, t] of [...this.trash.entries()]) if (t.deletedAt < old) this.trash.delete(tid)
        await this.importNewFiles()
        this.scanDone = true
        this.scanWaiters.splice(0).forEach((f) => f())
      }
      return
    }
    const local = this.adopt.get(id)
    this.adopt.delete(id)
    const doc = this.client.docs.get(id)
    const path = this.files.get(id)?.path
    if (local !== undefined && doc && path && local !== content(path, doc)) {
      this.createFile(this.freePath(path.replace(/(\.[^./]+)$/, ' (conflicted copy)$1')), local, false) // keep the local version too
    }
    if (!this.lastDisk.has(id)) this.schedule(id) // first copy of this note on our disk
  }

  /** Files that are on disk but not in the vault yet (new vault, or created while the app was closed). */
  private async importNewFiles() {
    const known = new Set(this.allFiles().map((f) => f.path))
    for (const path of await api.list()) {
      if (known.has(path) || this.idByPath(path)) continue
      if (!docKind(path)) {
        await this.addAttachment(path)
        continue
      }
      const content = await api.read(path)
      if (content !== null && !this.idByPath(path)) this.createFile(path, content, true)
    }
  }

  private async onDiskChanged(path: string) {
    if (!docKind(path)) return this.onAttachmentChanged(path)
    const id = this.idByPath(path)
    let disk = await api.read(path)
    if (!id) {
      if (disk !== null && this.scanned && !this.idByPath(path)) this.createFile(path, disk, true)
      return
    }
    const doc = this.client.docs.get(id)
    if (!doc || this.adopt.has(id)) return
    if (disk === null) {
      // Some editors save by deleting and re-creating: make sure it is really gone before deleting it for everyone.
      await sleep(1000)
      disk = await api.read(path)
      if (disk === null && this.files.get(id)?.path === path) this.discard(id)
      if (disk === null) return
    }
    if (disk === this.lastDisk.get(id)) return // our own write
    if (setContent(path, doc, disk)) this.lastDisk.set(id, disk) // else half-written: the next change event retries
  }

  // --- attachments: files <-> server ---

  /** Adds a file on disk to the vault and queues its upload (the entry goes in at once, so links work offline). */
  private async addAttachment(path: string) {
    const info = await api.fileInfo(path)
    if (!info || this.idByPath(path)) return
    if (info.size > MAX_ATTACHMENT) return console.warn(`Bedrock: ${path} is over 50 MB and is not synced`)
    const id = crypto.randomUUID()
    this.files.set(id, { path, hash: info.hash, lastEdit: { by: this.userName, at: Date.now() } })
    await this.setKnownHash(id, info.hash)
    this.uploads.add(id)
    void this.pump()
  }

  private async onAttachmentChanged(path: string) {
    const id = this.idByPath(path)
    let info = await api.fileInfo(path)
    if (!info) {
      await sleep(1000)
      info = await api.fileInfo(path)
      if (!info && id && this.files.get(id)?.path === path) this.discard(id) // deleted outside the app
      return
    }
    if (!id) {
      if (this.scanned) await this.addAttachment(path)
      return
    }
    const entry = this.files.get(id)!
    if (entry.hash === info.hash || this.downloads.has(id)) return // our own download, or no change
    if (info.size > MAX_ATTACHMENT) return
    this.files.set(id, { ...entry, hash: info.hash, lastEdit: { by: this.userName, at: Date.now() } }) // replaced by another program: a new version for everyone
    await this.setKnownHash(id, info.hash)
    this.uploads.add(id)
    void this.pump()
  }

  /** Brings one attachment on disk in line with the vault (start-up and colleagues' changes). */
  private async checkAttachment(id: string) {
    const entry = this.files.get(id)
    if (!entry?.hash) return
    const known = await this.knownHash(id) // what this file was when we last saw it
    const disk = await api.fileInfo(entry.path)
    if (!disk) {
      if (known === entry.hash) this.discard(id) // we had it and it is gone: deleted while the app was closed
      else this.downloads.add(id)
    } else if (disk.hash === entry.hash) {
      await this.setKnownHash(id, disk.hash)
    } else if (known === entry.hash) {
      this.files.set(id, { ...entry, hash: disk.hash, lastEdit: { by: this.userName, at: Date.now() } }) // changed here while the app was closed
      await this.setKnownHash(id, disk.hash)
      this.uploads.add(id)
    } else {
      if (disk.hash !== known) {
        // Changed here and elsewhere (or a different local file at this path): keep ours as a copy.
        const copy = this.freePath(entry.path.replace(/(\.[^./]+)$/, ' (conflicted copy)$1'))
        await api.writeBytes(copy, (await api.readBytes(entry.path))!)
        await this.addAttachment(copy)
      }
      this.downloads.add(id)
    }
    void this.pump()
  }

  /** Runs queued uploads and downloads; retried when back online and every 20 s. */
  private async pump() {
    if (this.pumping) return void (this.pumpAgain = true) // files queued meanwhile: one more pass right after
    if (this.client.status !== 'online' || (!this.uploads.size && !this.downloads.size)) return
    this.pumping = true
    this.pumpAgain = false
    try {
      for (const id of [...this.uploads]) {
        const entry = this.files.get(id)
        if (!entry?.hash) {
          this.uploads.delete(id)
          continue
        }
        const result = await api.uploadBlob(entry.path, entry.hash)
        if (result === 'ok' || result === 'changed' || result === 'too-large') this.uploads.delete(id)
        else console.warn('Bedrock: upload failed', entry.path, result)
      }
      for (const id of [...this.downloads]) {
        const entry = this.files.get(id)
        if (!entry?.hash) {
          this.downloads.delete(id)
          continue
        }
        const result = await api.downloadBlob(entry.path, entry.hash)
        if (result === 'ok') {
          await this.setKnownHash(id, entry.hash)
          this.downloads.delete(id)
          this.emit()
        } else if (result !== 'missing') console.warn('Bedrock: download failed', entry.path, result) // missing: not uploaded yet
      }
    } catch (e) {
      console.warn('Bedrock: attachment transfer paused (offline?)', e)
    } finally {
      this.pumping = false
      if (this.pumpAgain) void this.pump()
    }
  }

  private async knownHash(id: string): Promise<string | null> {
    const bytes = await api.readState(`a-${id}`)
    return bytes ? new TextDecoder().decode(bytes) : null
  }

  private setKnownHash(id: string, hash: string) {
    return api.writeState(`a-${id}`, new TextEncoder().encode(hash))
  }

  // --- saving notes ---

  private schedule(id: string) {
    clearTimeout(this.timers.get(id))
    this.timers.set(id, setTimeout(() => void this.save(id), SAVE_MS))
  }

  private async save(id: string) {
    this.timers.delete(id)
    const doc = id === META ? this.meta : this.client.docs.get(id)
    if (!doc) return
    try {
      const path = this.files.get(id)?.path
      if (path && !this.adopt.has(id)) {
        const next = content(path, doc)
        // shortcut: the .md is written before the state; a crash in between makes the next start re-apply this edit
        // as an external change (duplicated text). Store the written text in the state file if that ever happens.
        if (next !== this.lastDisk.get(id)) {
          this.lastDisk.set(id, next)
          await api.write(path, next)
        }
      }
      await api.writeState(id, Y.encodeStateAsUpdate(doc))
    } catch (e) {
      console.error('Bedrock: could not save', id, e)
    }
  }

  async saveAll() {
    const ids = [...this.timers.keys()]
    for (const id of ids) clearTimeout(this.timers.get(id))
    await Promise.all(ids.map((id) => this.save(id)))
  }

  private drop(id: string) {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    this.lastDisk.delete(id)
    this.adopt.delete(id)
    this.uploads.delete(id)
    this.downloads.delete(id)
    this.client.removeDoc(id)
    void api.deleteState(id)
    void api.deleteState(`a-${id}`)
  }

  idByPath(path: string): string | undefined {
    for (const [id, f] of this.files.entries()) if (f.path === path) return id
  }

  /** "Name.ext", or "Name 1.ext", "Name 2.ext"… when taken. */
  private freePath(path: string): string {
    const dot = path.lastIndexOf('.')
    const base = dot > path.lastIndexOf('/') ? path.slice(0, dot) : path
    const ext = dot > path.lastIndexOf('/') ? path.slice(dot) : ''
    let candidate = path
    for (let i = 1; this.idByPath(candidate); i++) candidate = `${base} ${i}${ext}`
    return candidate
  }

  private emitTimer: ReturnType<typeof setTimeout> | undefined
  private emitSoon() {
    this.emitTimer ??= setTimeout(() => {
      this.emitTimer = undefined
      this.emit()
    }, 300)
  }

  private emit() {
    this.version++
    for (const listener of this.listeners) listener()
  }
}

const NEW_BASE = tx('views:\n  - type: table\n    name: Таблица\n')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const badPath = (path: string) => path.split('/').some((p) => !p.trim() || p.startsWith('.') || /[\\:*?"<>|#^[\]]/.test(p))
const NAME_ERROR = tx('Недопустимое имя: без пустых частей, точки в начале и символов \\ : * ? " < > | # ^ [ ]')

export function userStyle(name: string) {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const hue = hash % 360
  return { name, color: `hsl(${hue} 70% 45%)`, colorLight: `hsl(${hue} 70% 45% / 0.25)` }
}
