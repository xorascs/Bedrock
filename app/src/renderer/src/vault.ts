import * as Y from 'yjs'
import { applyTextDiff } from '../../../../shared/diff.ts'
import { applyCanvasJson, canvasNodes, canvasProperties, canvasText, canvasToJson } from '../../../../shared/canvas.ts'
import { META } from '../../../../shared/protocol.ts'
import { SyncClient } from '../../../../shared/sync-client.ts'
import type { Config } from '../../preload/index.ts'
import { displayName, extractSection, findFolderNote, inlineTags, linkTargets, noteDisplayTitle, orphanedAttachments, relink, relinkBaseFolder, relinkBaseLinks, relinkHeading, relinkMarkdownBaseBlocks, renameHeadingLine, resolveLink, linkResolver, stripTarget } from './links'
import type { FileInfo } from './bases/expr'
import type { WidgetSpec } from './markdown'
import { frontmatterProps, frontmatterTags, readFrontmatter, setProperty } from './properties'
import { type NoteTitleSource, renderSettings } from './renderSettings'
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
export type EmbedTarget = { id: string; markdown: string; sub?: string } | { id: string; url: string; media: Media } | { id: string; widget: WidgetSpec }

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
  /** Linked Unity GitHub repository ("owner/repo"), branch and optional Assets root (shared safe metadata; PAT stays on server). */
  githubRepo: '',
  githubBranch: 'main',
  githubAssetsRoot: 'Assets/_Project',
}
export type VaultSettings = typeof DEFAULT_SETTINGS
export type Peer = { clientId: number; name: string; color: string; picture?: string; doc?: string }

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

let open: Vault | null = null // the window's vault (one per window)
/**
 * URL the window can load an attachment from (the main process, or the app's storage on a phone). One not on this device
 * yet is fetched now (a phone may wait for Wi-Fi or for this) and gets another URL once it is, so views show it then.
 */
export const fileUrl = (path: string) => open?.attachmentUrl(path) ?? api.fileUrl(path)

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
  private saving = new Map<string, Promise<void>>() // serialized save chain per doc id
  private externalRenames = new Set<string>() // `${id}\0${path}` moved on disk outside the app (skip api.rename)
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined
  private reconciling = false
  private reconcileAgain = false
  private paused = false
  private offChanged: (() => void) | undefined
  private listeners = new Set<() => void>()
  private scanned = false
  private scanDone = false
  private scanWaiters: (() => void)[] = []
  private prepared = new Map<string, { path: string; text: string }>() // claimed on the server, not filled yet
  private uploads = new Set<string>() // attachment ids still to upload
  private downloads = new Set<string>() // attachment ids still to download
  private wanted = new Set<string>() // of those, shown on screen: fetched even when the phone waits for Wi-Fi
  private pumping = false
  private pumpAgain = false
  private retryTimer: ReturnType<typeof setInterval> | undefined
  private snapTimer: ReturnType<typeof setInterval> | undefined
  private snapped = new Map<string, { text: string; at: number }>() // note -> its text at the last local snapshot

  /** The vault's name on the server (keys this computer's per-vault settings). */
  readonly vaultId: string
  /** The server refused this copy: the vault was deleted there, and syncing stopped. */
  deletedOnServer = false
  private readonly socketUrl: () => Promise<string>

  /** Opens and closes a test sync socket ("Проверить": a sign-in check alone passes even when the socket can't open). */
  async probeSocket(): Promise<boolean> {
    const url = await this.socketUrl().catch(() => null)
    if (!url) return false
    return new Promise((done) => {
      const ws = new WebSocket(url)
      const end = (ok: boolean) => (clearTimeout(timer), ws.close(), done(ok))
      const timer = setTimeout(() => end(false), 8000)
      ws.onopen = () => end(true)
      ws.onerror = () => end(false)
    })
  }

  constructor(config: Config) {
    this.vaultId = config.vaultId
    this.userName = config.userName
    open = this
    const url = new URL(`/v/${config.vaultId}`, config.serverUrl.replace(/^http/, 'ws'))
    url.searchParams.set('user', config.userName) // only read by the local dev server; keys name users in production
    this.socketUrl = () => api.socketUrl(url.toString())
    this.client = new SyncClient(this.socketUrl, this.meta)
    this.client.onStatus = (status) => {
      if (status === 'online') void this.pump()
      this.emit()
    }
    this.client.onSynced = (id) => void this.onSynced(id)
    this.client.onHello = () => this.emit() // the server says whether we may edit (read-only users)
    this.client.onDeleted = () => ((this.deletedOnServer = true), this.emit())
    this.client.awareness.setLocalStateField('user', userStyle(config.userName))
    this.client.awareness.on('change', () => this.emit())
  }

  async start() {
    const metaState = await api.readState(META)
    if (metaState) Y.applyUpdate(this.meta, metaState)

    const attachments: string[] = []
    const notes: [string, string][] = []
    for (const [id, { path, hash }] of this.files.entries()) (hash ? attachments.push(id) : notes.push([id, path]))
    const missingNotes: { id: string; path: string; doc: Y.Doc; text: string }[] = []
    // 32 at a time: on a phone every read is a trip over the native bridge, and a vault has thousands of notes
    for (let i = 0; i < notes.length; i += 32) await Promise.all(notes.slice(i, i + 32).map(([id, path]) => this.load(id, path, missingNotes)))

    const missingAttachments: { id: string; path: string; hash: string }[] = []
    for (const id of attachments) await this.checkAttachment(id, missingAttachments)
    if (missingNotes.length || missingAttachments.length) await this.reconcileStartupMissing(missingNotes, missingAttachments)

    this.meta.on('update', (update: Uint8Array, origin: unknown) => {
      this.schedule(META)
      this.emitSoon() // settings and bookmarks
      if (origin !== 'remote' && origin !== 'local-peer') api.sendLocalUpdate?.(META, update)
    })
    this.files.observe((event) => this.onFilesChanged(event))
    this.offChanged = api.onChanged((path) => void this.onDiskChanged(path))
    api.onLocalUpdate?.((docId, update) => {
      if (docId === META) Y.applyUpdate(this.meta, update, 'local-peer')
      else {
        const doc = this.client.docs.get(docId)
        if (doc) Y.applyUpdate(doc, update, 'local-peer')
      }
    })
    api.onClosing(async () => {
      this.paused = true
      this.client.flush()
      clearInterval(this.retryTimer) // Android: the app went to the background; no work until it is back
      clearInterval(this.snapTimer)
      clearTimeout(this.reconcileTimer)
      this.reconcileTimer = undefined
      await this.saveAll()
      if (!this.paused) return // resumed while saveAll() was still running (e.g. Android onNewIntent / Share / dialog)
      this.client.stop()
      api.closeNow()
    })
    api.onResume(() => {
      this.paused = false
      clearInterval(this.retryTimer)
      clearInterval(this.snapTimer)
      this.retryTimer = setInterval(() => void this.pump(), RETRY_MS)
      this.snapTimer = setInterval(() => void this.snapshot(), SNAP_MS)
      this.client.resume()
    })
    addEventListener('beforeunload', () => {
      this.client.flush()
      void this.saveAll()
    }) // Ctrl+R
    await api.writeState(META, Y.encodeStateAsUpdate(this.meta))
    this.retryTimer = setInterval(() => void this.pump(), RETRY_MS)
    this.snapTimer = setInterval(() => void this.snapshot(), SNAP_MS)
    void this.snapshot() // baseline: what the notes say now
    this.client.connect()
    this.emit()
  }

  /** Start-up: a note's saved state and its file, reconciled without duplicating edits after a mid-save crash. */
  private async load(id: string, path: string, missing: { id: string; path: string; doc: Y.Doc; text: string }[]) {
    const doc = new Y.Doc()
    const [rawState, disk] = await Promise.all([api.readState(id), api.read(path)])
    const state = rawState ? decodeDocState(rawState) : null
    if (state) Y.applyUpdate(doc, state.update)
    if (disk === null && state) {
      if (state.hasDisk === false) {
        // Crashed before the new note was written to disk: keep the Yjs state and flush it now.
        this.attach(id, doc)
        this.schedule(id)
        return
      }
      missing.push({ id, path, doc, text: content(path, doc) })
      return
    }
    if (disk !== null && !state) this.adopt.set(id, disk)
    if (disk !== null && state) {
      const current = content(path, doc)
      if (disk !== current) {
        if (state.diskHash && sameBytes(textFingerprint(disk), state.diskHash)) {
          // Crashed after writeState and before writing .md: disk still holds our previous write, not an external edit.
          this.lastDisk.set(id, disk)
          this.attach(id, doc)
          this.schedule(id)
          return
        }
        setContent(path, doc, disk) // edited by another program while the app was closed
        await api.writeState(id, encodeDocState(doc, disk))
      }
      this.lastDisk.set(id, disk)
    }
    this.attach(id, doc)
  }

  /** Matches files missing at start-up against untracked files on disk (external folder renames while closed). */
  private async reconcileStartupMissing(
    missingNotes: { id: string; path: string; doc: Y.Doc; text: string }[],
    missingAttachments: { id: string; path: string; hash: string }[],
  ) {
    const onDisk = await api.list()
    const untracked = onDisk.filter((p) => !this.idByPath(p))
    const added: AddedItem[] = []
    for (const p of untracked) {
      if (docKind(p)) {
        const text = await api.read(p)
        if (text !== null) added.push({ path: p, isAttachment: false, key: text })
      } else {
        const info = await api.fileInfo(p)
        if (info) added.push({ path: p, isAttachment: true, key: info.hash })
      }
    }
    const missing: MissingItem[] = [
      ...missingNotes.map((m) => ({ id: m.id, path: m.path, isAttachment: false, key: m.text })),
      ...missingAttachments.map((m) => ({ id: m.id, path: m.path, isAttachment: true, key: m.hash })),
    ]
    const { matched, folderRenames } = matchExternalRenames(missing, added)
    const noteById = new Map(missingNotes.map((m) => [m.id, m]))
    const attById = new Map(missingAttachments.map((m) => [m.id, m]))
    this.meta.transact(() => {
      for (const [id, newPath] of matched) {
        const entry = this.files.get(id)
        if (entry) this.files.set(id, { ...entry, path: newPath })
      }
      this.applyFolderRenames(folderRenames)
      for (const m of missingNotes) if (!matched.has(m.id)) this.discard(m.id)
      for (const m of missingAttachments) if (!matched.has(m.id)) this.discard(m.id)
    })
    for (const [id, newPath] of matched) {
      const note = noteById.get(id)
      if (note) {
        this.lastDisk.set(id, note.text)
        this.attach(id, note.doc)
      } else {
        const att = attById.get(id)
        if (att && newPath) await this.setKnownHash(id, att.hash)
      }
    }
    for (const m of missingNotes) if (!matched.has(m.id)) void api.deleteState(m.id)
  }

  stop() {
    clearInterval(this.retryTimer)
    clearInterval(this.snapTimer)
    clearTimeout(this.reconcileTimer)
    this.reconcileTimer = undefined
    this.offChanged?.()
    this.offChanged = undefined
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

  /** Sets the current user's Google profile photo in live awareness and caches it in shared vault metadata for history/mentions. */
  setUserPicture(picture?: string) {
    const clean = safeHttpsAvatar(picture)
    this.client.awareness.setLocalStateField('user', userStyle(this.userName, clean))
    if (clean && !this.client.readOnly) {
      const avatars = this.meta.getMap<string>('avatars')
      if (avatars.get(this.userName) !== clean) avatars.set(this.userName, clean)
    }
  }

  /** Known HTTPS avatar URL for `name` (live awareness first, then shared vault metadata). */
  avatarOf(name: string): string | undefined {
    for (const [, state] of this.client.awareness.getStates()) {
      const u = state.user as { name?: string; picture?: string } | undefined
      if (u?.name === name) {
        const pic = safeHttpsAvatar(u.picture)
        if (pic) return pic
      }
    }
    return safeHttpsAvatar(this.meta.getMap<string>('avatars').get(name))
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
    return section === null ? null : { id: hit.id, markdown: section, sub }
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

  /** Display title for any file id, respecting the user's `noteTitleSource` setting for `.md` notes. */
  noteTitle(id: string, mode: NoteTitleSource = renderSettings().noteTitleSource): string {
    const path = this.files.get(id)?.path ?? ''
    if (!path) return ''
    if (mode === 'filename' || docKind(path) !== 'note') return displayName(path)
    const text = this.text(id)
    const propsTitle = mode === 'title' || mode === 'auto' ? frontmatterProps(text).title : undefined
    return noteDisplayTitle(path, text, mode, propsTitle)
  }

  /** Folder note for `folder` (`<folder>/<FolderName>.md` or `<folder>/index.md`), if one exists. */
  folderNote(folder: string) {
    return findFolderNote(folder, this.list())
  }

  /** Every `.canvas` file with its searchable text, properties, and combined card + property tags. */
  canvasesWithMeta() {
    return this.allFiles()
      .filter((f) => docKind(f.path) === 'canvas')
      .map((f) => {
        const doc = this.client.docs.get(f.id)
        const text = doc ? canvasText(doc) : ''
        const props = doc ? canvasProperties(doc) : {}
        const rawTags = props.tags
        const propTags = (Array.isArray(rawTags) ? rawTags : rawTags ? [rawTags] : []).map((t) => String(t).replace(/^#/, '')).filter(Boolean)
        return { ...f, text, props, tags: [...new Set([...propTags, ...inlineTags(text)])] }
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
    const resolve = linkResolver(files)
    const path = (t: string) => resolve(t)?.path ?? t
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
    const resolve = linkResolver(this.allFiles())
    return this.list().filter((n) => n.id !== id && linkTargets(this.text(n.id)).some((t) => resolve(t)?.id === id)).length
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
    const oldName = baseName(from)
    const newName = baseName(to)
    const oldFolderNote = oldName !== newName ? moving.find((n) => n.path.toLowerCase() === `${from}${oldName}.md`.toLowerCase()) : undefined
    const targetFolderNote = `${to}${newName}.md`
    const keepSameNameNote = oldFolderNote && !moving.some((n) => n.id !== oldFolderNote.id && (to + n.path.slice(from.length)).toLowerCase() === targetFolderNote.toLowerCase())
    this.meta.transact(() => {
      for (const n of moving) {
        const nextPath = n === oldFolderNote && keepSameNameNote ? targetFolderNote : to + n.path.slice(from.length)
        this.rename(n.id, nextPath)
      }
      for (const f of [...this.folders.keys()]) {
        if (!f.startsWith(from)) continue
        this.folders.delete(f)
        this.folders.set(to + f.slice(from.length), true)
      }
      this.relinkFolderInBases(from, to)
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
      let after = relink(before, pointsHere, nextWiki, nextHref)
      after = relinkMarkdownBaseBlocks(after, (yaml) => relinkBaseLinks(yaml, pointsHere, nextWiki, nextHref))
      if (after !== before) applyTextDiff(ytext, after)
    }
    const old = this.files.get(id)!.path
    for (const f of this.allFiles()) {
      const kind = docKind(f.path)
      if (kind === 'base') {
        const ytext = this.client.docs.get(f.id)?.getText('text')
        if (!ytext) continue
        const before = ytext.toString()
        const pointsHere = (t: string) => resolveLink(t, files, f.path)?.id === id
        const nextHref = linkTargetPath(path, f.path, nextFiles, linkFormat)
        const nextWiki = isNote ? nextHref.replace(/\.md$/i, '') : nextHref
        const after = relinkBaseLinks(before, pointsHere, nextWiki, nextHref)
        if (after !== before) applyTextDiff(ytext, after)
      } else if (kind === 'canvas') {
        const doc = this.client.docs.get(f.id)
        if (!doc) continue
        const nodes = canvasNodes(doc)
        doc.transact(() => {
          for (const n of nodes.values()) if (n.file === old) nodes.set(n.id, { ...n, file: path })
        })
      }
    }
  }

  /** Updates `file.inFolder(...)` filters inside `.base` files and embedded ```` ```base ```` blocks when a folder is renamed/moved. */
  private relinkFolderInBases(from: string, to: string) {
    for (const f of this.allFiles()) {
      const kind = docKind(f.path)
      if (kind !== 'base' && kind !== 'note') continue
      const ytext = this.client.docs.get(f.id)?.getText('text')
      if (!ytext) continue
      const before = ytext.toString()
      const after = kind === 'base' ? relinkBaseFolder(before, from, to) : relinkMarkdownBaseBlocks(before, (yaml) => relinkBaseFolder(yaml, from, to))
      if (after !== before) applyTextDiff(ytext, after)
    }
  }

  /**
   * Renames the heading on 0-based `line` of note `id` and updates all `[[Note#Old]]`, `![[Note#Old]]`, `[[#Old]]`,
   * and Markdown `#Old` links across the vault via minimal CRDT diffs.
   */
  renameHeading(id: string, line: number, nextTitle: string): { updatedFiles: number; updatedLinks: number } | null {
    const entry = this.files.get(id)
    if (!entry || docKind(entry.path) !== 'note') return null
    const targetYtext = this.client.docs.get(id)?.getText('text')
    if (!targetYtext) return null
    const renamed = renameHeadingLine(targetYtext.toString(), line, nextTitle)
    if (!renamed) return null

    const files = this.allFiles()
    let updatedFiles = 0
    let updatedLinks = 0
    for (const n of this.list()) {
      const ytext = this.client.docs.get(n.id)?.getText('text')
      if (!ytext) continue
      const isSameNote = n.id === id
      const base = isSameNote ? renamed.text : ytext.toString()
      const pointsHere = (t: string) => resolveLink(t, files, n.path)?.id === id
      const res = relinkHeading(base, {
        isSameNote,
        pointsHere,
        oldTitle: renamed.oldTitle,
        newTitle: renamed.newTitle,
        ancestorPath: renamed.ancestorPath,
        isFirstMatch: renamed.isFirstMatch,
      })
      if (isSameNote || res.text !== base) {
        applyTextDiff(ytext, res.text)
        if (res.count > 0) updatedFiles++
        updatedLinks += res.count
      }
    }
    // Also update `.canvas` file node subpaths (`subpath: "#Old"` / `"#Parent#Old"`) pointing at this note
    for (const f of files) {
      if (docKind(f.path) !== 'canvas') continue
      const doc = this.client.docs.get(f.id)
      if (!doc) continue
      const nodes = canvasNodes(doc)
      let canvasHits = 0
      doc.transact(() => {
        for (const n of nodes.values()) {
          if (n.type !== 'file' || n.file !== entry.path || !n.subpath?.startsWith('#')) continue
          const probe = `[[${n.subpath}]]`
          const res = relinkHeading(probe, {
            isSameNote: true,
            pointsHere: () => false,
            oldTitle: renamed.oldTitle,
            newTitle: renamed.newTitle,
            ancestorPath: renamed.ancestorPath,
            isFirstMatch: renamed.isFirstMatch,
          })
          if (res.count > 0) {
            nodes.set(n.id, { ...n, subpath: res.text.slice(2, -2) })
            canvasHits += res.count
          }
        }
      })
      if (canvasHits > 0) {
        updatedFiles++
        updatedLinks += canvasHits
      }
    }
    return { updatedFiles, updatedLinks }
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
        if (old.path !== now!.path && !this.externalRenames.delete(`${id}\0${now!.path}`)) {
          api.rename(old.path, now!.path).catch((e) => console.error(e))
        }
        if (remote && now!.hash && now!.hash !== old.hash) void this.checkAttachment(id) // a colleague replaced the file
      } else {
        api.trash((change.oldValue as FileEntry).path).catch((e) => console.error(e))
        this.drop(id)
      }
    }
    // our own change shows at once; a first sync or import brings thousands of files: redraw at most every 300 ms
    if (remote || !this.scanDone) this.emitSoon()
    else this.emit()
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
    if (path.endsWith('/')) {
      this.scheduleReconcile()
      return
    }
    if (!docKind(path)) return this.onAttachmentChanged(path)
    const id = this.idByPath(path)
    let disk = await api.read(path)
    if (!id) {
      if (disk === null || !this.scanned || this.idByPath(path)) return
      if (this.reconcileTimer || this.reconciling) return // folder rename reconcile will match or import it
      if (await this.tryClaimExternalRename(path, false, disk)) return
      if (!this.idByPath(path)) this.createFile(path, disk, true)
      return
    }
    const doc = this.client.docs.get(id)
    if (!doc || this.adopt.has(id)) return
    if (disk === null) {
      // Some editors save by deleting and re-creating; external moves also drop the old path first.
      await sleep(1000)
      disk = await api.read(path)
      if (disk === null && this.files.get(id)?.path === path) {
        await this.reconcileDisk()
        if (this.files.get(id)?.path === path && (await api.read(path)) === null) this.discard(id)
      }
      if (disk === null) return
    }
    if (disk === this.lastDisk.get(id)) return // our own write
    if (setContent(path, doc, disk)) this.lastDisk.set(id, disk) // else half-written: the next change event retries
  }

  /** Fast path when a renamed file's new path event arrives before the old path's delete finishes. */
  private async tryClaimExternalRename(newPath: string, isAttachment: boolean, key: string): Promise<boolean> {
    const name = baseName(newPath)
    const candidates = this.allFiles().filter((f) => Boolean(f.hash) === isAttachment && baseName(f.path) === name)
    for (const c of candidates) {
      if (isAttachment) {
        if (c.hash !== key || this.downloads.has(c.id)) continue
        if (await api.fileInfo(c.path)) continue
      } else {
        const doc = this.client.docs.get(c.id)
        if (!doc || !this.lastDisk.has(c.id) || this.adopt.has(c.id)) continue
        if ((this.lastDisk.get(c.id) ?? content(c.path, doc)) !== key) continue
        if ((await api.read(c.path)) !== null) continue
      }
      const entry = this.files.get(c.id)
      if (!entry || entry.path !== c.path || this.idByPath(newPath)) return false
      this.externalRenames.add(`${c.id}\0${newPath}`)
      this.files.set(c.id, { ...entry, path: newPath })
      if (!isAttachment) this.lastDisk.set(c.id, key)
      return true
    }
    return false
  }

  private scheduleReconcile() {
    clearTimeout(this.reconcileTimer)
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = undefined
      void this.reconcileDisk()
    }, 250)
  }

  /** Reconciles disk changes after a folder rename/move/delete outside the app, preserving file ids and Yjs history. */
  private async reconcileDisk() {
    if (this.reconciling) return void (this.reconcileAgain = true)
    this.reconciling = true
    this.reconcileAgain = false
    try {
      const onDisk = new Set(await api.list())
      const missing: MissingItem[] = []
      for (const [id, entry] of [...this.files.entries()]) {
        if (onDisk.has(entry.path)) continue
        if (entry.hash) {
          if (!this.downloads.has(id) && (await this.knownHash(id)) === entry.hash) {
            missing.push({ id, path: entry.path, isAttachment: true, key: entry.hash })
          }
        } else {
          const doc = this.client.docs.get(id)
          if (doc && this.lastDisk.has(id) && !this.adopt.has(id)) {
            missing.push({ id, path: entry.path, isAttachment: false, key: this.lastDisk.get(id) ?? content(entry.path, doc) })
          }
        }
      }
      const addedPaths = [...onDisk].filter((p) => !this.idByPath(p))
      const added: AddedItem[] = []
      for (const p of addedPaths) {
        if (docKind(p)) {
          const text = await api.read(p)
          if (text !== null) added.push({ path: p, isAttachment: false, key: text })
        } else {
          const info = await api.fileInfo(p)
          if (info) added.push({ path: p, isAttachment: true, key: info.hash })
        }
      }
      const { matched, folderRenames } = matchExternalRenames(missing, added)
      if (matched.size || folderRenames.length) {
        const addedByPath = new Map(added.map((a) => [a.path, a]))
        this.meta.transact(() => {
          for (const [id, newPath] of matched) {
            const entry = this.files.get(id)
            if (!entry || this.idByPath(newPath)) continue
            this.externalRenames.add(`${id}\0${newPath}`)
            this.files.set(id, { ...entry, path: newPath })
            const item = addedByPath.get(newPath)
            if (item && !item.isAttachment) this.lastDisk.set(id, item.key)
          }
          this.applyFolderRenames(folderRenames)
        })
      }
      // Import truly new files once the initial server sync has scanned the vault (e.g. a folder pasted from outside).
      if (this.scanned) {
        const claimed = new Set(matched.values())
        for (const a of added) {
          if (claimed.has(a.path) || this.idByPath(a.path)) continue
          if (a.isAttachment) await this.addAttachment(a.path)
          else this.createFile(a.path, a.key, true)
        }
      }
      // Unmatched missing files: confirm after the editor grace window, then discard.
      const stillMissing = missing.filter((m) => !matched.has(m.id))
      if (stillMissing.length) {
        await sleep(1000)
        const nowOnDisk = new Set(await api.list())
        this.meta.transact(() => {
          for (const m of stillMissing) {
            if (!nowOnDisk.has(m.path) && this.files.get(m.id)?.path === m.path) this.discard(m.id)
          }
        })
      }
    } finally {
      this.reconciling = false
      if (this.reconcileAgain) void this.reconcileDisk()
    }
  }

  private applyFolderRenames(renames: [string, string][]) {
    for (const [from, to] of renames) {
      for (const f of [...this.folders.keys()]) {
        if (!f.startsWith(from)) continue
        this.folders.delete(f)
        this.folders.set(to + f.slice(from.length), true)
      }
    }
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
      if (!info && id && this.files.get(id)?.path === path) {
        await this.reconcileDisk()
        if (this.files.get(id)?.path === path && !(await api.fileInfo(path))) this.discard(id) // deleted outside the app
      }
      return
    }
    if (!id) {
      if (!this.scanned) return
      if (this.reconcileTimer || this.reconciling) return
      if (await this.tryClaimExternalRename(path, true, info.hash)) return
      if (!this.idByPath(path)) await this.addAttachment(path)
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
  private async checkAttachment(id: string, missing?: { id: string; path: string; hash: string }[]) {
    const entry = this.files.get(id)
    if (!entry?.hash) return
    const known = await this.knownHash(id) // what this file was when we last saw it
    const disk = await api.fileInfo(entry.path)
    if (!disk) {
      if (known === entry.hash) {
        if (missing) missing.push({ id, path: entry.path, hash: entry.hash })
        else this.discard(id) // we had it and it is gone: deleted while the app was closed
      } else this.downloads.add(id)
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

  /** fileUrl for this vault: queues a download still waiting for Wi-Fi when something shows the file. */
  attachmentUrl(path: string): string {
    const id = this.idByPath(path)
    if (!id || !this.downloads.has(id)) return api.fileUrl(path)
    if (!this.wanted.has(id)) (this.wanted.add(id), void this.pump())
    return `${api.fileUrl(path)}?pending` // not here yet: the next render, after the download, loads the file afresh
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
      const all = this.downloads.size > this.wanted.size && (await api.autoDownload()) // else a phone off Wi-Fi: only what is shown
      for (const id of [...this.downloads]) {
        const entry = this.files.get(id)
        if (!entry?.hash) {
          this.downloads.delete(id)
          this.wanted.delete(id)
          continue
        }
        if (!all && !this.wanted.has(id)) continue
        const result = await api.downloadBlob(entry.path, entry.hash)
        if (result === 'ok') {
          await this.setKnownHash(id, entry.hash)
          this.downloads.delete(id)
          this.wanted.delete(id)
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

  private save(id: string): Promise<void> {
    const prev = this.saving.get(id)
    const next = prev ? prev.then(() => this.saveNow(id), () => this.saveNow(id)) : this.saveNow(id)
    this.saving.set(id, next)
    void next.finally(() => {
      if (this.saving.get(id) === next) this.saving.delete(id)
    })
    return next
  }

  private async saveNow(id: string) {
    this.timers.delete(id)
    const doc = id === META ? this.meta : this.client.docs.get(id)
    if (!doc) return
    try {
      if (id === META) {
        await api.writeState(META, Y.encodeStateAsUpdate(doc))
        return
      }
      const path = this.files.get(id)?.path
      if (!path || this.adopt.has(id)) {
        await api.writeState(id, encodeDocState(doc, this.lastDisk.get(id) ?? null))
        return
      }
      const next = content(path, doc)
      const prevDisk = this.lastDisk.get(id) ?? null
      if (next === prevDisk) {
        await api.writeState(id, encodeDocState(doc, prevDisk))
        return
      }
      // Crash-safe 3-step save:
      // 1) Persist Yjs state with the hash of what is currently on disk (prevDisk).
      await api.writeState(id, encodeDocState(doc, prevDisk))
      // 2) Write the .md file (if it fails, roll back lastDisk so the next save retries).
      this.lastDisk.set(id, next)
      try {
        await api.write(path, next)
      } catch (e) {
        if (prevDisk === null) this.lastDisk.delete(id)
        else this.lastDisk.set(id, prevDisk)
        throw e
      }
      // 3) Confirm `next` on disk so subsequent external edits while closed are recognized.
      await api.writeState(id, encodeDocState(doc, next))
    } catch (e) {
      console.error('Bedrock: could not save', id, e)
    }
  }

  async saveAll() {
    const pending = [...this.timers.keys()]
    for (const id of pending) clearTimeout(this.timers.get(id))
    const waits: Promise<void>[] = pending.map((id) => this.save(id))
    for (const [id, p] of this.saving) if (!pending.includes(id)) waits.push(p)
    await Promise.all(waits)
  }

  private drop(id: string) {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    this.lastDisk.delete(id)
    this.adopt.delete(id)
    this.uploads.delete(id)
    this.downloads.delete(id)
    this.wanted.delete(id)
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

function safeHttpsAvatar(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s.length <= 500 && /^https:\/\/[^\s"'<>]+$/.test(s) ? s : undefined
}

export function userStyle(name: string, picture?: string) {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const hue = hash % 360
  const pic = safeHttpsAvatar(picture)
  return { name, color: `hsl(${hue} 70% 45%)`, colorLight: `hsl(${hue} 70% 45% / 0.25)`, ...(pic ? { picture: pic } : {}) }
}

// --- crash-safe state envelope (Yjs update + 128-bit fingerprint of the last confirmed .md text on disk) ---

const STATE_MAGIC = new Uint8Array([0x00, 0x42, 0x44, 0x52, 0x53, 0x54, 0x00, 0x01]) // \0BDRST\0\x01
const STATE_HEADER = STATE_MAGIC.length + 1 + 16 + 4

function textFingerprint(text: string): Uint8Array {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  let h3 = 0x85ebca6b
  let h4 = 0xc2b2ae35
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b)
    h3 = Math.imul(h3 ^ (c ^ (i << 5)), 0xc2b2ae35)
    h4 = Math.imul(h4 ^ (c * 31 + i), 0x27d4eb2d)
  }
  h1 ^= text.length
  h2 ^= text.length * 3
  h3 ^= text.length * 7
  h4 ^= text.length * 13
  const out = new Uint8Array(16)
  const v = new DataView(out.buffer)
  v.setUint32(0, h1 >>> 0)
  v.setUint32(4, h2 >>> 0)
  v.setUint32(8, h3 >>> 0)
  v.setUint32(12, h4 >>> 0)
  return out
}

export function encodeDocState(doc: Y.Doc, diskText: string | null): Uint8Array {
  const update = Y.encodeStateAsUpdate(doc)
  const out = new Uint8Array(STATE_HEADER + update.length)
  out.set(STATE_MAGIC, 0)
  out[8] = diskText !== null ? 1 : 0
  if (diskText !== null) out.set(textFingerprint(diskText), 9)
  new DataView(out.buffer).setUint32(25, update.length)
  out.set(update, STATE_HEADER)
  return out
}

export function decodeDocState(bytes: Uint8Array): { update: Uint8Array; hasDisk: boolean | null; diskHash: Uint8Array | null } {
  if (bytes.length >= STATE_HEADER && STATE_MAGIC.every((b, i) => bytes[i] === b)) {
    const len = new DataView(bytes.buffer, bytes.byteOffset + 25, 4).getUint32(0)
    if (STATE_HEADER + len === bytes.length) {
      const hasDisk = bytes[8] === 1
      return {
        update: bytes.subarray(STATE_HEADER),
        hasDisk,
        diskHash: hasDisk ? bytes.subarray(9, 25) : null,
      }
    }
  }
  return { update: bytes, hasDisk: null, diskHash: null }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

// --- external folder / file rename matching ---

type MissingItem = { id: string; path: string; isAttachment: boolean; key: string }
type AddedItem = { path: string; isAttachment: boolean; key: string }

/**
 * Pairs vanished tracked paths with newly appeared untracked paths having identical content/hash, prioritizing
 * common folder prefix renames (so empty or identical notes in a renamed folder still match cleanly).
 */
export function matchExternalRenames(
  missing: MissingItem[],
  added: AddedItem[],
): { matched: Map<string, string>; folderRenames: [string, string][] } {
  const matched = new Map<string, string>()
  const folderRenames: [string, string][] = []
  if (!missing.length || !added.length) return { matched, folderRenames }

  const usedMissing = new Set<string>()
  const usedAdded = new Set<string>()

  // Pass 1: vote for folder prefix renames (OldDir/ -> NewDir/) across matching (suffix, content/hash) pairs.
  const votes = new Map<string, { from: string; to: string; count: number }>()
  for (const m of missing) {
    const mp = m.path.split('/')
    for (const a of added) {
      if (m.isAttachment !== a.isAttachment || m.key !== a.key) continue
      const ap = a.path.split('/')
      if (mp.at(-1) !== ap.at(-1)) continue
      let common = 1
      while (common < mp.length && common < ap.length && mp[mp.length - 1 - common] === ap[ap.length - 1 - common]) common++
      // Vote for every shared suffix up to the longest common one (so nested subfolders reinforce the top renamed folder).
      for (let k = 1; k <= common; k++) {
        const from = mp.slice(0, mp.length - k).join('/')
        const to = ap.slice(0, ap.length - k).join('/')
        if (!from || !to || from === to) continue
        const pair = `${from}/\0${to}/`
        const v = votes.get(pair)
        if (v) v.count++
        else votes.set(pair, { from: `${from}/`, to: `${to}/`, count: 1 })
      }
    }
  }

  const addedByPath = new Map(added.map((a) => [a.path, a]))
  const ranked = [...votes.values()].sort((a, b) => b.count - a.count || a.from.length - b.from.length)
  for (const { from, to } of ranked) {
    let hits = 0
    for (const m of missing) {
      if (usedMissing.has(m.id) || !m.path.startsWith(from)) continue
      const target = to + m.path.slice(from.length)
      const a = addedByPath.get(target)
      if (!a || usedAdded.has(a.path) || m.isAttachment !== a.isAttachment || m.key !== a.key) continue
      usedMissing.add(m.id)
      usedAdded.add(a.path)
      matched.set(m.id, a.path)
      hits++
    }
    if (hits > 0) folderRenames.push([from, to])
  }

  // Pass 2: unique non-empty content/hash match for single files renamed or moved individually.
  const remainingMissing = missing.filter((m) => !usedMissing.has(m.id) && m.key.length > 0)
  const remainingAdded = added.filter((a) => !usedAdded.has(a.path) && a.key.length > 0)
  const missingByKey = new Map<string, MissingItem[]>()
  const addedByKey = new Map<string, AddedItem[]>()
  for (const m of remainingMissing) {
    const k = `${m.isAttachment ? '1' : '0'}:${m.key}`
    ;(missingByKey.get(k) ?? (missingByKey.set(k, []), missingByKey.get(k)!)).push(m)
  }
  for (const a of remainingAdded) {
    const k = `${a.isAttachment ? '1' : '0'}:${a.key}`
    ;(addedByKey.get(k) ?? (addedByKey.set(k, []), addedByKey.get(k)!)).push(a)
  }
  for (const [k, ms] of missingByKey) {
    const as = addedByKey.get(k)
    if (!as) continue
    if (ms.length === 1 && as.length === 1) {
      matched.set(ms[0].id, as[0].path)
    } else {
      // Multiple files with identical content: still match unambiguously when base names are unique.
      for (const m of ms) {
        const name = baseName(m.path)
        const sameName = as.filter((a) => !usedAdded.has(a.path) && baseName(a.path) === name)
        if (sameName.length === 1 && ms.filter((x) => baseName(x.path) === name).length === 1) {
          usedAdded.add(sameName[0].path)
          matched.set(m.id, sameName[0].path)
        }
      }
    }
  }

  return { matched, folderRenames }
}
