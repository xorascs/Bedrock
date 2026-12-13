// Multi-backend Bedrock vault store: local vault disk + .obsidian + read-only state/*.bin,
// optional live WebSocket Yjs CRDT sync, optional server REST API, Unity folder, and bedrock:// URI control.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import * as Y from 'yjs'
import { migrate, type Prefs, type Stored, type StoredVault } from '../../app/src/main/config.ts'
import { OBSIDIAN_LISTS, obsidianAllowed, type ObsidianAccess } from '../../app/src/main/obsidianPaths.ts'
import { accepted as acceptedName, EXECUTABLE, hidden, vaultPathOk } from '../../app/src/main/vaultPaths.ts'
import { allFolders, baseName, excludedMatcher, folderOf, folderPrefix, linkTargetPath, type LastEdit } from '../../app/src/renderer/src/fileOps.ts'
import { inlineTags, linkResolver, linkTargets, relink, relinkBaseFolder, relinkBaseLinks, relinkMarkdownBaseBlocks, resolveLink } from '../../app/src/renderer/src/links.ts'
import { bookmarksFromObsidian, fromObsidian, OBSIDIAN_FILES, toObsidian, type BridgeState, type ObsidianBookmark, type ObsidianFile } from '../../app/src/renderer/src/obsidianConfig.ts'
import { frontmatterProps, frontmatterTags } from '../../app/src/renderer/src/properties.ts'
import { applyCanvasJson, canvasNodes, canvasProperties, canvasText, canvasToJson } from '../../shared/canvas.ts'
import { applyTextDiff } from '../../shared/diff.ts'
import { META } from '../../shared/protocol.ts'
import { SyncClient } from '../../shared/sync-client.ts'
import type { FileInfo } from '../../app/src/renderer/src/bases/expr.ts'
import type { Bookmark } from '../../app/src/renderer/src/bookmarkModel.ts'
import type { PluginManifest } from '../../app/src/renderer/src/pluginModel.ts'
import type { PropertyKind } from '../../app/src/renderer/src/propertyTypes.ts'
import type { SearchNote } from '../../app/src/renderer/src/search.ts'
import type { CorePluginId } from '../../app/src/renderer/src/corePlugins.ts'
import { CORE_PLUGINS } from '../../app/src/renderer/src/corePlugins.ts'
import { GoogleAuthManager, launchOsTarget, verifyVaultAccess, type VaultWhoamiResult } from './google-auth.ts'
import { ToolError } from './protocol.ts'

const execFileAsync = promisify(execFile)

export type FileKind = 'note' | 'canvas' | 'base' | 'attachment' | 'other'

export type VaultSettings = {
  templateFolder: string
  dateFormat: string
  timeFormat: string
  dailyFolder: string
  dailyFormat: string
  dailyTemplate: string
  uniqueFolder: string
  uniqueTemplate: string
  uniqueFormat: string
  dailyOnStartup: string
  startupFile: string
  attachmentFolder: string
  timezone: string
  newNoteLocation: string
  newNoteFolder: string
  newNoteTemplate: string
  attachmentLocation: string
  attachmentSubfolder: string
  linkFormat: string
  useWikilinks: string
  excludedFiles: string
  showAllFiles: string
  githubRepo: string
  githubBranch: string
  githubAssetsRoot: string
}

export const DEFAULT_VAULT_SETTINGS: VaultSettings = {
  templateFolder: 'Templates',
  dateFormat: 'YYYY-MM-DD',
  timeFormat: 'HH:mm',
  dailyFolder: '',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: '',
  uniqueFolder: '',
  uniqueTemplate: '',
  uniqueFormat: 'YYYYMMDDHHmm',
  dailyOnStartup: '',
  startupFile: '',
  attachmentFolder: '',
  timezone: '',
  newNoteLocation: 'root',
  newNoteFolder: '',
  newNoteTemplate: '',
  attachmentLocation: 'folder',
  attachmentSubfolder: 'attachments',
  linkFormat: 'shortest',
  useWikilinks: '1',
  excludedFiles: '',
  showAllFiles: '',
  githubRepo: '',
  githubBranch: 'main',
  githubAssetsRoot: 'Assets/_Project',
}

export type FileEntry = { path: string; hash?: string; lastEdit?: LastEdit }
export type TrashEntry = FileEntry & { deletedAt: number; by: string }
export type ListedFile = { path: string; kind: FileKind; id?: string; size?: number; ctime?: number; mtime?: number; excluded: boolean; lastEdit?: LastEdit }

export type BedrockMcpOptions = {
  vaultPath?: string
  vault?: string
  profile?: string
  configPath?: string
  sessionPath?: string
  serverUrl?: string
  vaultId?: string
  token?: string
  userKey?: string
  userName?: string
  unityRoot?: string
  googleClientId?: string
  googleClientSecret?: string
  fetch?: typeof fetch
  openBrowser?: (url: string) => Promise<void>
  oauthTimeoutMs?: number
}

const MAX_TEXT = 1_000_000
const MAX_ATTACHMENT = 50 * 1024 * 1024
const STATE_MAGIC = new Uint8Array([0x00, 0x42, 0x44, 0x52, 0x53, 0x54, 0x00, 0x01])
const STATE_HEADER = STATE_MAGIC.length + 1 + 16 + 4
const LOCAL_TRASH = '.trash'
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

export function docKindOf(path: string): 'note' | 'canvas' | 'base' | null {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase()
  return ext === '.md' ? 'note' : ext === '.canvas' ? 'canvas' : ext === '.base' ? 'base' : null
}

export function fileKindOf(path: string): FileKind {
  const doc = docKindOf(path)
  if (doc) return doc
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus', 'weba', 'mp4', 'webm', 'mov', 'mkv', 'ogv', '3gp', 'pdf'].includes(ext)) {
    return 'attachment'
  }
  return 'other'
}

export function isLocalDevServer(url: string): boolean {
  try {
    const u = new URL(url)
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1'
  } catch {
    return false
  }
}

export function decodeDocState(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= STATE_HEADER && STATE_MAGIC.every((b, i) => bytes[i] === b)) {
    const len = new DataView(bytes.buffer, bytes.byteOffset + 25, 4).getUint32(0)
    if (STATE_HEADER + len === bytes.length) return bytes.subarray(STATE_HEADER)
  }
  return bytes
}

function userDataDir(profile?: string): string {
  const suffix = profile && /^[\w-]{1,64}$/.test(profile) ? `-${profile}` : ''
  const name = `Bedrock${suffix}`
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), name)
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', name)
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), name)
}

async function writeAtomic(file: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`)
  await writeFile(tmp, data)
  try {
    await rename(tmp, file)
  } catch {
    await writeFile(file, data)
    await rm(tmp, { force: true })
  }
}

export class BedrockStore {
  readonly auth: GoogleAuthManager
  private opts: BedrockMcpOptions
  private stored: Stored | null = null
  private resolvedConfigPath: string | null = null
  private activeVaultEntry: StoredVault | null = null
  private syncClient: SyncClient | null = null
  private syncMeta: Y.Doc | null = null
  private syncPromise: Promise<SyncClient> | null = null

  constructor(opts: BedrockMcpOptions = {}) {
    this.opts = { ...opts }
    this.auth = new GoogleAuthManager({
      sessionPath: opts.sessionPath,
      profile: opts.profile,
      clientId: opts.googleClientId,
      clientSecret: opts.googleClientSecret,
      defaultServerUrl: opts.serverUrl,
      fetch: opts.fetch,
      openBrowser: opts.openBrowser,
      timeoutMs: opts.oauthTimeoutMs,
    })
    this.reloadDiscoverySync()
  }

  private reloadDiscoverySync() {
    this.resolvedConfigPath = this.opts.configPath || join(userDataDir(this.opts.profile), 'config.json')
    if (this.resolvedConfigPath && existsSync(this.resolvedConfigPath)) {
      try {
        // Sync read only at startup/switch so discovery is immediate; non-fatal on bad/unreadable config.
        const raw = JSON.parse(requireFsReadSync(this.resolvedConfigPath))
        this.stored = migrate(raw)
      } catch {
        this.stored = null
      }
    } else {
      this.stored = null
    }
    this.pickVault()
  }

  private pickVault() {
    const vaults = this.stored?.vaults ?? []
    if (this.opts.vault) {
      this.activeVaultEntry =
        vaults.find((v) => v.id === this.opts.vault || v.vaultId === this.opts.vault || v.label.toLowerCase() === this.opts.vault!.toLowerCase()) ?? null
      return
    }
    if (this.opts.vaultPath) {
      const norm = resolve(this.opts.vaultPath)
      this.activeVaultEntry = vaults.find((v) => resolve(v.vaultPath) === norm) ?? null
      return
    }
    if (this.opts.vaultId || this.opts.serverUrl) {
      this.activeVaultEntry = this.opts.vaultId ? (vaults.find((v) => v.vaultId === this.opts.vaultId) ?? null) : null
      return
    }
    const session = this.auth.getSession()
    if (session.vaultPath) {
      const norm = resolve(session.vaultPath)
      this.activeVaultEntry = vaults.find((v) => resolve(v.vaultPath) === norm) ?? null
      return
    }
    if (session.vaultId || session.serverUrl) {
      // Do not inherit an unrelated desktop vault's local folder when the saved session points to another remote vault.
      this.activeVaultEntry = session.vaultId ? (vaults.find((v) => v.vaultId === session.vaultId) ?? null) : null
      return
    }
    this.activeVaultEntry = vaults.find((v) => v.id === this.stored?.active) ?? vaults[0] ?? null
  }

  get vaultPath(): string | null {
    const p = this.opts.vaultPath || this.auth.getSession().vaultPath || this.activeVaultEntry?.vaultPath || null
    return p ? resolve(p) : null
  }

  get serverUrl(): string | null {
    const s = this.opts.serverUrl || this.auth.getSession().serverUrl || this.activeVaultEntry?.serverUrl || null
    return s ? s.replace(/\/+$/, '') : null
  }

  get vaultId(): string | null {
    return this.opts.vaultId || this.auth.getSession().vaultId || this.activeVaultEntry?.vaultId || null
  }

  get userName(): string {
    const acct = this.auth.getSession().account
    return this.opts.userName || acct?.name || acct?.email || this.activeVaultEntry?.userName || 'agent'
  }

  get unityRoot(): string | null {
    const u = this.opts.unityRoot || this.auth.getSession().unityRoot || this.activeVaultEntry?.unityRoot || null
    return u ? resolve(u) : null
  }

  get token(): string | null {
    return this.opts.token || null
  }

  get userKey(): string | null {
    return this.opts.userKey || null
  }

  async getUserBearer(): Promise<string | null> {
    if (this.userKey) return this.userKey
    return this.auth.getIdToken()
  }

  get hasLocal(): boolean {
    return Boolean(this.vaultPath && existsSync(this.vaultPath))
  }

  get hasRest(): boolean {
    return Boolean(this.serverUrl && this.vaultId && (this.token || isLocalDevServer(this.serverUrl)))
  }

  get hasSync(): boolean {
    return Boolean(this.serverUrl && this.vaultId && (this.userKey || this.auth.isSignedIn() || isLocalDevServer(this.serverUrl)))
  }

  get appPrefs(): Prefs | null {
    return this.stored?.prefs ?? null
  }

  listConfiguredVaults(): { configPath: string | null; activeId: string | null; vaults: StoredVault[] } {
    return {
      configPath: this.resolvedConfigPath,
      activeId: this.stored?.active ?? null,
      vaults: this.stored?.vaults ?? [],
    }
  }

  async switchVault(target: { vault?: string; vaultPath?: string; serverUrl?: string; vaultId?: string; unityRoot?: string }) {
    await this.close()
    if (target.vaultPath !== undefined) this.opts.vaultPath = target.vaultPath || undefined
    if (target.vault !== undefined) {
      this.opts.vault = target.vault || undefined
      if (!target.vaultPath) this.opts.vaultPath = undefined
    }
    if (target.serverUrl !== undefined) this.opts.serverUrl = target.serverUrl || undefined
    if (target.vaultId !== undefined) this.opts.vaultId = target.vaultId || undefined
    if (target.unityRoot !== undefined) this.opts.unityRoot = target.unityRoot || undefined
    this.reloadDiscoverySync()
    if (!this.hasLocal && !this.hasRest && !this.hasSync) {
      throw new ToolError(
        'Хранилище не найдено: укажите существующий vault_path или подключите аккаунт (auth_google_login + select_vault / serverUrl + vaultId).',
      )
    }
  }

  async selectVault(target: {
    vault?: string
    vaultId?: string
    serverUrl?: string
    vaultPath?: string
    unityRoot?: string
    verify?: boolean
  }): Promise<{ whoami?: VaultWhoamiResult }> {
    const vaults = this.stored?.vaults ?? []
    const matched = target.vault
      ? vaults.find((v) => v.id === target.vault || v.vaultId === target.vault || v.label.toLowerCase() === target.vault!.toLowerCase())
      : target.vaultId
        ? vaults.find((v) => v.vaultId === target.vaultId)
        : target.vaultPath
          ? vaults.find((v) => resolve(v.vaultPath) === resolve(target.vaultPath!))
          : undefined

    if (target.vault && !matched) {
      throw new ToolError(`Хранилище "${target.vault}" не найдено в конфигурации компьютера (${vaults.length} доступно).`)
    }

    const nextServer = (target.serverUrl ?? matched?.serverUrl ?? this.auth.getSession().serverUrl ?? this.auth.getOAuthConfig().defaultServerUrl)?.replace(
      /\/+$/,
      '',
    )
    const nextVaultId = target.vaultId ?? matched?.vaultId
    const nextVaultPath = target.vaultPath !== undefined ? target.vaultPath || null : (matched?.vaultPath ?? null)
    const nextUnityRoot = target.unityRoot !== undefined ? target.unityRoot || null : (matched?.unityRoot ?? null)

    if (!nextVaultPath && !(nextServer && nextVaultId)) {
      throw new ToolError('Укажите vault (имя/id из десктопа), либо server_url + vault_id, либо локальный vault_path.')
    }
    if (nextVaultPath && !existsSync(resolve(nextVaultPath))) {
      throw new ToolError(`Локальная папка хранилища не найдена: ${resolve(nextVaultPath)}`)
    }

    let whoami: VaultWhoamiResult | undefined
    if (target.verify !== false && nextServer && nextVaultId && (this.auth.isSignedIn() || this.userKey || isLocalDevServer(nextServer))) {
      const bearer = await this.getUserBearer()
      whoami = await verifyVaultAccess(nextServer, nextVaultId, bearer, {
        devUser: isLocalDevServer(nextServer) ? this.userName : undefined,
        fetchFn: this.opts.fetch,
      })
      if (!whoami.ok) {
        throw new ToolError(
          `Сервер ${nextServer} отклонил доступ к хранилищу "${nextVaultId}" (HTTP ${whoami.status}: ${whoami.error ?? 'нет доступа'}).`,
        )
      }
    }

    await this.close()
    this.opts.vault = undefined
    this.opts.vaultPath = undefined
    this.opts.serverUrl = undefined
    this.opts.vaultId = undefined
    this.opts.unityRoot = undefined

    this.auth.saveSelection({
      serverUrl: nextServer ?? null,
      vaultId: nextVaultId ?? null,
      vaultPath: nextVaultPath,
      unityRoot: nextUnityRoot,
    })
    this.reloadDiscoverySync()
    return { ...(whoami ? { whoami } : {}) }
  }

  async reloadContext(): Promise<void> {
    await this.close()
    this.reloadDiscoverySync()
  }

  async close(): Promise<void> {
    if (this.syncClient) {
      this.syncClient.stop()
      this.syncClient = null
    }
    this.syncMeta?.destroy()
    this.syncMeta = null
    this.syncPromise = null
  }

  // ---------- Path safety & state folder ----------

  private stateFolder(): string | null {
    if (!this.vaultPath || !this.vaultId) return null
    const hash = createHash('sha256').update(resolve(this.vaultPath)).digest('hex').slice(0, 12)
    return join(userDataDir(this.opts.profile), 'state', `${this.vaultId}-${hash}`)
  }

  async resolveLocalFile(rel: string, allowAllTypes?: boolean): Promise<string> {
    if (!this.vaultPath) throw new ToolError('Локальная папка хранилища не задана.')
    const allTypes = allowAllTypes ?? (await this.isAllTypes())
    if (!vaultPathOk(rel, allTypes)) {
      throw new ToolError(`Недопустимый или запрещённый путь хранилища: ${rel}`)
    }
    const realRoot = await realpath(this.vaultPath)
    const abs = resolve(realRoot, rel)
    if (!abs.startsWith(realRoot + sep)) throw new ToolError(`Путь выходит за пределы хранилища: ${rel}`)
    let existing = dirname(abs)
    while (!existsSync(existing) && existing !== dirname(existing)) existing = dirname(existing)
    if (!(await realpath(existing)).startsWith(realRoot)) throw new ToolError(`Выход по симлинку запрещён: ${rel}`)
    if (existsSync(abs) && (await lstat(abs)).isSymbolicLink()) throw new ToolError(`Симлинк внутри хранилища запрещён: ${rel}`)
    return abs
  }

  private async resolveObsidianFile(rel: string, access: ObsidianAccess): Promise<string> {
    if (!this.vaultPath) throw new ToolError('Локальная папка хранилища не задана.')
    if (!obsidianAllowed(rel, access)) throw new ToolError(`Недопустимый путь в .obsidian/: ${rel}`)
    const realRoot = await realpath(this.vaultPath)
    const obsRoot = join(realRoot, '.obsidian')
    const abs = resolve(obsRoot, rel)
    if (!abs.startsWith(obsRoot + sep)) throw new ToolError(`Путь выходит за .obsidian/: ${rel}`)
    return abs
  }

  private async isAllTypes(): Promise<boolean> {
    const s = await this.getVaultSettings()
    return Boolean(s.showAllFiles)
  }

  // ---------- Read-only Electron state/*.bin & live WS CRDT ----------

  async readStateDocReadOnly(docId: string): Promise<Y.Doc | null> {
    const dir = this.stateFolder()
    if (!dir) return null
    const file = join(dir, `${docId}.bin`)
    if (!existsSync(file)) return null
    try {
      const raw = new Uint8Array(await readFile(file))
      const update = docId === META ? raw : decodeDocState(raw)
      const doc = new Y.Doc()
      Y.applyUpdate(doc, update)
      return doc
    } catch {
      return null
    }
  }

  async readLocalSnapshots(docId: string): Promise<{ at: number; text: string }[]> {
    const dir = this.stateFolder()
    if (!dir) return []
    const file = join(dir, `snap-${docId}.bin`)
    if (!existsSync(file)) return []
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  async ensureSync(): Promise<SyncClient> {
    if (!this.hasSync || !this.serverUrl || !this.vaultId) {
      throw new ToolError(
        'WebSocket CRDT недоступен: выполните auth_google_login + select_vault (или задайте serverUrl, vaultId и userKey).',
      )
    }
    if (this.syncClient?.status === 'online') return this.syncClient
    if (this.syncPromise) return this.syncPromise

    this.syncPromise = (async () => {
      const meta = (this.syncMeta ??= new Y.Doc())
      const httpBase = this.serverUrl!.replace(/^ws/, 'http')
      const wsBase = this.serverUrl!.replace(/^http/, 'ws')
      const urlOrFn =
        this.userKey || this.auth.isSignedIn()
          ? async () => {
              const bearer = await this.getUserBearer()
              if (!bearer) throw new ToolError('Требуется вход через Google (auth_google_login) или BEDROCK_USER_KEY.')
              const res = await (this.opts.fetch ?? fetch)(`${httpBase}/v/${this.vaultId}/ticket`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${bearer}` },
              })
              if (!res.ok) throw new ToolError(`Не удалось получить ticket у сервера (${res.status})`)
              const data = (await res.json()) as { ticket?: string }
              if (!data.ticket) throw new ToolError('Сервер вернул пустой ticket')
              return `${wsBase}/v/${this.vaultId}?ticket=${encodeURIComponent(data.ticket)}`
            }
          : `${wsBase}/v/${this.vaultId}?user=${encodeURIComponent(this.userName)}`

      const client = this.syncClient ?? new SyncClient(urlOrFn, meta)
      this.syncClient = client
      client.awareness.setLocalStateField('user', { name: this.userName, color: 'hsl(188 70% 40%)' })

      await new Promise<void>((resolveReady, rejectReady) => {
        let settled = false
        let sawConnecting = false
        const prevSynced = client.onSynced
        const prevDeleted = client.onDeleted
        const prevStatus = client.onStatus
        const finishErr = (msg: string) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          client.onSynced = prevSynced
          client.onDeleted = prevDeleted
          client.onStatus = prevStatus
          client.stop()
          this.syncClient = null
          rejectReady(new ToolError(msg))
        }
        const timer = setTimeout(() => finishErr('Таймаут подключения WebSocket CRDT к серверу Bedrock.'), 10_000)

        client.onStatus = (status) => {
          prevStatus(status)
          if (status === 'connecting') sawConnecting = true
          else if (status === 'offline' && sawConnecting) finishErr('Сервер Bedrock недоступен для WebSocket CRDT.')
        }
        client.onSynced = (docId) => {
          prevSynced(docId)
          if (!settled && docId === META) {
            settled = true
            clearTimeout(timer)
            client.onStatus = prevStatus
            resolveReady()
          }
        }
        client.onDeleted = () => {
          prevDeleted()
          finishErr('Хранилище удалено на сервере.')
        }
        client.connect()
      })
      return client
    })().catch((e) => {
      this.syncPromise = null
      throw e
    })
    return this.syncPromise
  }

  async syncDoc(docId: string): Promise<Y.Doc> {
    const client = await this.ensureSync()
    const existing = client.docs.get(docId)
    if (existing) return existing
    const doc = new Y.Doc()
    await new Promise<void>((resolveReady, rejectReady) => {
      const prev = client.onSynced
      const timer = setTimeout(() => {
        client.onSynced = prev
        rejectReady(new ToolError(`Таймаут синхронизации документа ${docId}.`))
      }, 10_000)
      client.onSynced = (syncedId) => {
        prev(syncedId)
        if (syncedId === docId) {
          clearTimeout(timer)
          client.onSynced = prev
          resolveReady()
        }
      }
      client.addDoc(docId, doc)
    })
    return doc
  }

  async flushSync(): Promise<void> {
    if (!this.syncClient) return
    this.syncClient.flush()
    await new Promise((r) => setTimeout(r, 250))
  }

  /** Gets META Y.Doc either live (if online or explicitly requested) or read-only from state/META.bin when local. */
  async getMetaDoc(opts: { live?: boolean } = {}): Promise<{ doc: Y.Doc; writable: boolean; cleanup?: () => void } | null> {
    if (this.syncClient?.status === 'online' && this.syncMeta) {
      return { doc: this.syncMeta, writable: !this.syncClient.readOnly }
    }
    if (opts.live) {
      if (!this.hasSync) return null
      await this.ensureSync()
      return this.syncMeta ? { doc: this.syncMeta, writable: !this.syncClient?.readOnly } : null
    }
    if (this.hasLocal) {
      const doc = await this.readStateDocReadOnly(META)
      return doc ? { doc, writable: false, cleanup: () => doc.destroy() } : null
    }
    if (this.hasRest) return null
    if (this.hasSync) {
      await this.ensureSync()
      if (this.syncMeta) return { doc: this.syncMeta, writable: !this.syncClient?.readOnly }
    }
    return null
  }

  /** Best-effort live META connection: returns null if offline when local storage can handle the operation. */
  async tryLiveMeta(): Promise<{ doc: Y.Doc; writable: boolean; cleanup?: () => void } | null> {
    if (!this.hasSync) return null
    try {
      return await this.getMetaDoc({ live: true })
    } catch {
      return null
    }
  }

  async idByPathFromMeta(path: string): Promise<string | undefined> {
    const m = await this.getMetaDoc()
    if (!m) return undefined
    try {
      const files = m.doc.getMap<FileEntry>('files')
      for (const [id, entry] of files.entries()) {
        if (entry?.path === path) return id
      }
      return undefined
    } finally {
      m.cleanup?.()
    }
  }

  // ---------- HTTP Server Helpers (/api/<vault>/... & /v/<vault>/...) ----------

  async apiRequest(endpoint: string, init: RequestInit = {}): Promise<Response> {
    if (!this.serverUrl || !this.vaultId) throw new ToolError('Сервер Bedrock не настроен.')
    const url = new URL(`/api/${this.vaultId}/${endpoint.replace(/^\/+/, '')}`, this.serverUrl)
    const headers = new Headers(init.headers)
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`)
    else if (isLocalDevServer(this.serverUrl)) url.searchParams.set('user', this.userName)
    else throw new ToolError('Нужен API-токен (BEDROCK_TOKEN) для обращения к /api/.')
    return (this.opts.fetch ?? fetch)(url, { ...init, headers })
  }

  async vaultServerRequest(subpath: string, init: RequestInit = {}): Promise<Response> {
    if (!this.serverUrl || !this.vaultId) throw new ToolError('Сервер Bedrock не настроен. Вызовите select_vault.')
    const url = new URL(`/v/${this.vaultId}/${subpath.replace(/^\/+/, '')}`, this.serverUrl)
    const headers = new Headers(init.headers)
    const bearer = await this.getUserBearer()
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`)
    else if (isLocalDevServer(this.serverUrl)) url.searchParams.set('user', this.userName)
    else throw new ToolError('Требуется вход через Google (auth_google_login) или BEDROCK_USER_KEY для обращения к /v/.')
    return (this.opts.fetch ?? fetch)(url, { ...init, headers })
  }

  // ---------- Files & Folders ----------

  private async walkLocalFiles(dir: string, root: string, allTypes: boolean, out: string[] = []): Promise<string[]> {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (e) {
      if (isMissing(e)) return out
      throw e
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) await this.walkLocalFiles(abs, root, allTypes, out)
      else if (entry.isFile() && acceptedName(entry.name, allTypes) && !hidden(relative(root, abs).split(sep).join('/'))) {
        out.push(relative(root, abs).split(sep).join('/'))
      }
    }
    return out
  }

  private async walkLocalFolders(dir: string, root: string, out: Set<string>): Promise<void> {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (e) {
      if (isMissing(e)) return
      throw e
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isDirectory()) continue
      const abs = join(dir, entry.name)
      const rel = relative(root, abs).split(sep).join('/') + '/'
      out.add(rel)
      await this.walkLocalFolders(abs, root, out)
    }
  }

  async listFiles(opts: { folder?: string; kind?: FileKind | 'all'; includeExcluded?: boolean } = {}): Promise<ListedFile[]> {
    const settings = await this.getVaultSettings()
    const excludedTest = excludedMatcher(settings.excludedFiles)
    const allTypes = Boolean(settings.showAllFiles)
    const prefix = opts.folder ? folderPrefix(opts.folder) : ''
    const kindFilter = opts.kind && opts.kind !== 'all' ? opts.kind : null

    const meta = await this.getMetaDoc()
    const metaByPath = new Map<string, { id: string; lastEdit?: LastEdit }>()
    if (meta) {
      try {
        for (const [id, entry] of meta.doc.getMap<FileEntry>('files').entries()) {
          metaByPath.set(entry.path, { id, lastEdit: entry.lastEdit })
        }
      } finally {
        meta.cleanup?.()
      }
    }

    const out: ListedFile[] = []
    if (this.hasLocal && this.vaultPath) {
      const root = resolve(this.vaultPath)
      const paths = await this.walkLocalFiles(root, root, allTypes)
      for (const path of paths) {
        if (prefix && !path.startsWith(prefix)) continue
        const kind = fileKindOf(path)
        if (kindFilter && kind !== kindFilter) continue
        const excluded = excludedTest(path)
        if (!opts.includeExcluded && excluded) continue
        const s = await stat(join(root, path)).catch(() => null)
        const m = metaByPath.get(path)
        out.push({
          path,
          kind,
          ...(m?.id ? { id: m.id } : {}),
          ...(s ? { size: s.size, ctime: s.birthtimeMs || s.ctimeMs, mtime: s.mtimeMs } : {}),
          excluded,
          ...(m?.lastEdit ? { lastEdit: m.lastEdit } : {}),
        })
      }
    } else if (this.hasRest) {
      const res = await this.apiRequest(`files${prefix ? `?folder=${encodeURIComponent(prefix.slice(0, -1))}` : ''}`)
      if (!res.ok) throw new ToolError(`Ошибка сервера при получении списка файлов: ${res.status}`)
      const rows = (await res.json()) as { path: string; kind: FileKind; size?: number }[]
      for (const r of rows) {
        if (prefix && !r.path.startsWith(prefix)) continue
        const kind = fileKindOf(r.path)
        if (kindFilter && kind !== kindFilter) continue
        const excluded = excludedTest(r.path)
        if (!opts.includeExcluded && excluded) continue
        const m = metaByPath.get(r.path)
        out.push({ path: r.path, kind, size: r.size, excluded, ...(m?.id ? { id: m.id } : {}), ...(m?.lastEdit ? { lastEdit: m.lastEdit } : {}) })
      }
    } else if (meta) {
      for (const [path, info] of metaByPath) {
        if (prefix && !path.startsWith(prefix)) continue
        const kind = fileKindOf(path)
        if (kindFilter && kind !== kindFilter) continue
        const excluded = excludedTest(path)
        if (!opts.includeExcluded && excluded) continue
        out.push({ path, kind, id: info.id, excluded, ...(info.lastEdit ? { lastEdit: info.lastEdit } : {}) })
      }
    } else {
      throw new ToolError(
        'Хранилище не подключено. Войдите через Google (auth_google_login) и выберите хранилище (select_vault), либо укажите BEDROCK_VAULT_PATH.',
      )
    }
    return out.sort((a, b) => a.path.localeCompare(b.path))
  }

  async listFolders(): Promise<string[]> {
    const folders = new Set<string>()
    const files = await this.listFiles({ includeExcluded: true })
    for (const f of allFolders(files)) folders.add(f)
    if (this.hasLocal && this.vaultPath) {
      await this.walkLocalFolders(resolve(this.vaultPath), resolve(this.vaultPath), folders)
    }
    const meta = await this.getMetaDoc()
    if (meta) {
      try {
        for (const k of meta.doc.getMap<boolean>('folders').keys()) folders.add(k)
      } finally {
        meta.cleanup?.()
      }
    }
    return [...folders].sort((a, b) => a.localeCompare(b))
  }

  async fileExists(path: string): Promise<boolean> {
    if (this.hasLocal) {
      try {
        const abs = await this.resolveLocalFile(path)
        return existsSync(abs)
      } catch {
        return false
      }
    }
    const files = await this.listFiles({ includeExcluded: true })
    return files.some((f) => f.path === path)
  }

  async readText(path: string): Promise<string> {
    if (!docKindOf(path) && !/(?:^|\/)publish\.css$/i.test(path)) {
      throw new ToolError(`Файл не является текстовым документом Bedrock (.md, .base, .canvas, publish.css): ${path}`)
    }
    if (this.hasLocal) {
      const abs = await this.resolveLocalFile(path)
      try {
        return await readFile(abs, 'utf8')
      } catch (e) {
        if (isMissing(e)) throw await this.missingFileError(path)
        throw e
      }
    }
    if (this.hasRest) {
      const res = await this.apiRequest(`file?path=${encodeURIComponent(path)}`)
      if (res.status === 404) throw await this.missingFileError(path)
      if (!res.ok) throw new ToolError(`Ошибка чтения файла (${res.status})`)
      return res.text()
    }
    const id = await this.idByPathFromMeta(path)
    if (!id) throw await this.missingFileError(path)
    const doc = await this.syncDoc(id)
    return docKindOf(path) === 'canvas' ? canvasToJson(doc) : doc.getText('text').toString()
  }

  async readBytes(path: string): Promise<Uint8Array> {
    if (this.hasLocal) {
      const abs = await this.resolveLocalFile(path)
      try {
        return new Uint8Array(await readFile(abs))
      } catch (e) {
        if (isMissing(e)) throw await this.missingFileError(path)
        throw e
      }
    }
    if (this.hasRest) {
      const res = await this.apiRequest(`file?path=${encodeURIComponent(path)}`)
      if (res.status === 404) throw await this.missingFileError(path)
      if (!res.ok) throw new ToolError(`Ошибка чтения вложения (${res.status})`)
      return new Uint8Array(await res.arrayBuffer())
    }
    if (this.hasSync) {
      const meta = await this.getMetaDoc()
      let hash: string | undefined
      if (meta) {
        try {
          for (const entry of meta.doc.getMap<FileEntry>('files').values()) {
            if (entry?.path === path) {
              hash = entry.hash
              break
            }
          }
        } finally {
          meta.cleanup?.()
        }
      }
      if (!hash) throw await this.missingFileError(path)
      const res = await this.vaultServerRequest(`blob/${encodeURIComponent(hash)}`)
      if (res.status === 404) throw await this.missingFileError(path)
      if (!res.ok) throw new ToolError(`Ошибка загрузки blob-вложения (${res.status})`)
      return new Uint8Array(await res.arrayBuffer())
    }
    throw new ToolError('Для чтения вложений подключите локальную папку, REST API или Google/CRDT-доступ.')
  }

  async writeText(path: string, text: string, opts: { append?: boolean } = {}): Promise<{ created: boolean }> {
    if (!docKindOf(path) && !/(?:^|\/)publish\.css$/i.test(path)) {
      throw new ToolError('Можно записывать только заметки (.md), базы (.base), холсты (.canvas) и publish.css')
    }
    if (text.length > MAX_TEXT) throw new ToolError(`Текст превышает максимум (${MAX_TEXT} символов)`)
    if (docKindOf(path) === 'canvas') {
      if (opts.append) throw new ToolError('Режим append не поддерживается для .canvas')
      try {
        JSON.parse(text)
      } catch {
        throw new ToolError('Содержимое .canvas должно быть валидным JSON')
      }
    }
    if (this.hasLocal) {
      const abs = await this.resolveLocalFile(path)
      const created = !existsSync(abs)
      let finalContent = text
      if (opts.append && !created) {
        const before = await readFile(abs, 'utf8')
        finalContent = before + (before && text && !before.endsWith('\n') ? '\n' : '') + text
      }
      await writeAtomic(abs, finalContent)
      return { created }
    }
    if (this.hasRest) {
      const endpoint = opts.append ? `append?path=${encodeURIComponent(path)}` : `file?path=${encodeURIComponent(path)}`
      const res = await this.apiRequest(endpoint, { method: opts.append ? 'POST' : 'PUT', body: text })
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null
        throw new ToolError(err?.error ?? `Ошибка записи файла (${res.status})`)
      }
      const data = (await res.json().catch(() => ({}))) as { created?: boolean }
      return { created: Boolean(data.created) }
    }
    // Live CRDT fallback when neither disk nor REST token is present.
    const meta = (await this.getMetaDoc({ live: true }))!
    const files = meta.doc.getMap<FileEntry>('files')
    let id = [...files.entries()].find(([, f]) => f.path === path)?.[0]
    const created = !id
    id ??= crypto.randomUUID()
    const doc = created ? new Y.Doc() : await this.syncDoc(id)
    if (created) this.syncClient!.addDoc(id, doc)
    const before = docKindOf(path) === 'canvas' ? canvasToJson(doc) : doc.getText('text').toString()
    const next = opts.append ? before + (before && text && !before.endsWith('\n') ? '\n' : '') + text : text
    if (docKindOf(path) === 'canvas') applyCanvasJson(doc, next)
    else applyTextDiff(doc.getText('text'), next)
    if (created) files.set(id, { path })
    await this.flushSync()
    return { created }
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    if (bytes.length > MAX_ATTACHMENT) throw new ToolError('Размер вложения превышает лимит 50 МБ')
    if (EXECUTABLE.test(path)) throw new ToolError(`Запись исполняемого файла запрещена: ${path}`)
    if (this.hasLocal) {
      const abs = await this.resolveLocalFile(path)
      await writeAtomic(abs, bytes)
      return
    }
    if (this.hasSync) {
      const meta = (await this.getMetaDoc({ live: true }))!
      if (!meta.writable) throw new ToolError('Нет прав на запись в этом хранилище (режим только чтение).')
      const hash = createHash('sha256').update(bytes).digest('hex')
      const putRes = await this.vaultServerRequest(`blob/${hash}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength) },
        body: new Blob([new Uint8Array(bytes)]),
      })
      if (!putRes.ok) throw new ToolError(`Ошибка загрузки вложения на сервер (${putRes.status})`)
      const files = meta.doc.getMap<FileEntry>('files')
      const hit = [...files.entries()].find(([, f]) => f.path === path)?.[0]
      files.set(hit ?? crypto.randomUUID(), { path, hash })
      await this.flushSync()
      return
    }
    throw new ToolError('Запись бинарных вложений требует локальную папку или Google/CRDT-подключение.')
  }

  async createFolder(folder: string): Promise<string> {
    const prefix = folderPrefix(folder)
    if (!prefix || prefix.split('/').slice(0, -1).some((p) => !p.trim() || p.startsWith('.') || /[\\:*?"<>|#^[\]]/.test(p))) {
      throw new ToolError(`Недопустимое имя папки: ${folder}`)
    }
    if (this.hasLocal && this.vaultPath) {
      const realRoot = await realpath(this.vaultPath)
      const abs = resolve(realRoot, prefix.slice(0, -1))
      if (!abs.startsWith(realRoot + sep)) throw new ToolError(`Путь выходит за хранилище: ${folder}`)
      await mkdir(abs, { recursive: true })
    }
    if (this.hasSync) {
      const m = this.hasLocal ? await this.tryLiveMeta() : await this.getMetaDoc({ live: true })
      if (m?.writable) {
        m.doc.getMap<boolean>('folders').set(prefix, true)
        await this.flushSync()
      }
    }
    return prefix
  }

  async renameRawFile(fromPath: string, toPath: string): Promise<void> {
    if (fromPath === toPath) return
    if (this.hasLocal) {
      const src = await this.resolveLocalFile(fromPath)
      const dst = await this.resolveLocalFile(toPath)
      if (!existsSync(src)) throw await this.missingFileError(fromPath)
      if (existsSync(dst)) throw new ToolError(`Целевой файл уже существует: ${toPath}`)
      await mkdir(dirname(dst), { recursive: true })
      await rename(src, dst)
      await this.pruneEmptyLocalFolders(dirname(src))
      return
    }
    if (docKindOf(fromPath)) {
      const text = await this.readText(fromPath)
      await this.writeText(toPath, text)
      await this.deleteFile(fromPath)
      return
    }
    throw new ToolError('Переименование бинарных вложений без локальной папки не поддерживается.')
  }

  async deleteFile(path: string): Promise<{ trashedTo: 'crdt' | 'local-trash' | 'rest-trash' }> {
    if (this.hasLocal && this.vaultPath) {
      const abs = await this.resolveLocalFile(path)
      if (!existsSync(abs)) throw await this.missingFileError(path)
      const trashRoot = join(resolve(this.vaultPath), LOCAL_TRASH)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const target = join(trashRoot, `${stamp}__${path.replace(/\//g, '__')}`)
      await mkdir(dirname(target), { recursive: true })
      await rename(abs, target)
      await this.pruneEmptyLocalFolders(dirname(abs))
      return { trashedTo: 'local-trash' }
    }
    if (this.hasRest) {
      const res = await this.apiRequest(`file?path=${encodeURIComponent(path)}`, { method: 'DELETE' })
      if (res.status === 404) throw await this.missingFileError(path)
      if (!res.ok) throw new ToolError(`Ошибка удаления файла (${res.status})`)
      return { trashedTo: 'rest-trash' }
    }
    const m = await this.getMetaDoc({ live: true })
    if (m?.writable) {
      const files = m.doc.getMap<FileEntry>('files')
      const hit = [...files.entries()].find(([, f]) => f.path === path)
      if (!hit) throw await this.missingFileError(path)
      m.doc.transact(() => {
        m.doc.getMap<TrashEntry>('trash').set(hit[0], { ...hit[1], deletedAt: Date.now(), by: this.userName })
        files.delete(hit[0])
      })
      await this.flushSync()
      return { trashedTo: 'crdt' }
    }
    throw new ToolError('Нет прав или канала для удаления файла.')
  }

  async listTrash(): Promise<{ source: 'crdt' | 'local-trash'; id: string; path: string; deletedAt: number; by?: string; hash?: string }[]> {
    const items: { source: 'crdt' | 'local-trash'; id: string; path: string; deletedAt: number; by?: string; hash?: string }[] = []
    const meta = await this.getMetaDoc()
    if (meta) {
      try {
        for (const [id, entry] of meta.doc.getMap<TrashEntry>('trash').entries()) {
          items.push({ source: 'crdt', id, path: entry.path, deletedAt: entry.deletedAt, by: entry.by, hash: entry.hash })
        }
      } finally {
        meta.cleanup?.()
      }
    }
    if (this.hasLocal && this.vaultPath) {
      const trashRoot = join(resolve(this.vaultPath), LOCAL_TRASH)
      if (existsSync(trashRoot)) {
        for (const entry of await readdir(trashRoot, { withFileTypes: true })) {
          if (!entry.isFile()) continue
          const st = await stat(join(trashRoot, entry.name)).catch(() => null)
          const idx = entry.name.indexOf('__')
          const restoredRel = idx >= 0 ? entry.name.slice(idx + 2).replace(/__/g, '/') : entry.name
          items.push({
            source: 'local-trash',
            id: entry.name,
            path: restoredRel,
            deletedAt: st?.mtimeMs ?? 0,
          })
        }
      }
    }
    return items.sort((a, b) => b.deletedAt - a.deletedAt)
  }

  async restoreFromTrash(idOrPath: string): Promise<{ path: string; source: 'crdt' | 'local-trash' }> {
    if (this.hasLocal && this.vaultPath) {
      const trashRoot = join(resolve(this.vaultPath), LOCAL_TRASH)
      if (existsSync(trashRoot)) {
        const entries = await readdir(trashRoot, { withFileTypes: true })
        const match = entries.find((e) => {
          if (!e.isFile()) return false
          if (e.name === idOrPath) return true
          const idx = e.name.indexOf('__')
          const orig = idx >= 0 ? e.name.slice(idx + 2).replace(/__/g, '/') : e.name
          return orig === idOrPath
        })
        if (match) {
          const idx = match.name.indexOf('__')
          const desired = idx >= 0 ? match.name.slice(idx + 2).replace(/__/g, '/') : match.name
          const free = await this.freePath(desired)
          const dst = await this.resolveLocalFile(free)
          await mkdir(dirname(dst), { recursive: true })
          await rename(join(trashRoot, match.name), dst)
          return { path: free, source: 'local-trash' }
        }
      }
    }
    if (this.hasSync) {
      const m = await this.getMetaDoc({ live: true })
      if (m?.writable) {
        const trash = m.doc.getMap<TrashEntry>('trash')
        const files = m.doc.getMap<FileEntry>('files')
        const entry = trash.get(idOrPath)
        const hit = entry ? ([idOrPath, entry] as const) : [...trash.entries()].find(([, t]) => t.path === idOrPath)
        if (hit) {
          const [id, t] = hit
          const taken = new Set([...files.values()].map((f) => f.path))
          let candidate = t.path
          if (taken.has(candidate)) {
            const dot = candidate.lastIndexOf('.')
            const base = dot > candidate.lastIndexOf('/') ? candidate.slice(0, dot) : candidate
            const ext = dot > candidate.lastIndexOf('/') ? candidate.slice(dot) : ''
            for (let i = 1; taken.has(candidate); i++) candidate = `${base} ${i}${ext}`
          }
          m.doc.transact(() => {
            trash.delete(id)
            files.set(id, t.hash ? { path: candidate, hash: t.hash } : { path: candidate })
          })
          await this.flushSync()
          return { path: candidate, source: 'crdt' }
        }
      }
    }
    throw new ToolError(`Файл не найден в корзине: ${idOrPath}`)
  }

  private async pruneEmptyLocalFolders(dir: string) {
    if (!this.vaultPath) return
    const root = resolve(this.vaultPath)
    while (dir.startsWith(root + sep)) {
      try {
        await rmdir(dir)
      } catch {
        return
      }
      dir = dirname(dir)
    }
  }

  async freePath(desired: string): Promise<string> {
    const dot = desired.lastIndexOf('.')
    const slash = desired.lastIndexOf('/')
    const base = dot > slash ? desired.slice(0, dot) : desired
    const ext = dot > slash ? desired.slice(dot) : ''
    let candidate = desired
    for (let i = 1; await this.fileExists(candidate); i++) candidate = `${base} ${i}${ext}`
    return candidate
  }

  async missingFileError(path: string): Promise<ToolError> {
    if (!this.hasLocal && !this.hasRest && !this.hasSync) {
      return new ToolError(
        `Хранилище не подключено (файл ${path} недоступен). Выполните auth_google_login + select_vault или list_vaults.`,
      )
    }
    const files = await this.listFiles({ includeExcluded: true }).catch(() => [])
    const low = path.toLowerCase()
    const base = baseName(path).toLowerCase().replace(/\.md$/i, '')
    const suggestions = files
      .filter((f) => f.path.toLowerCase().includes(base) || baseName(f.path).toLowerCase().includes(low))
      .slice(0, 5)
      .map((f) => f.path)
    return new ToolError(
      suggestions.length ? `Файл не найден: ${path}. Возможно вы имели в виду: ${suggestions.join(', ')}` : `Файл не найден: ${path}`,
    )
  }

  // ---------- High-level Vault Helpers (Resolve, Link Rewrite, Search Corpus, Stats) ----------

  async resolvePath(target: string, fromPath?: string): Promise<string | null> {
    const files = await this.listFiles({ includeExcluded: true })
    if (files.some((f) => f.path === target)) return target
    const asNotes = files.map((f, i) => ({ id: f.id ?? String(i), path: f.path }))
    const hit = resolveLink(target, asNotes, fromPath)
    return hit?.path ?? null
  }

  async getStats(): Promise<Record<string, { ctime: number; mtime: number; size: number }>> {
    const files = await this.listFiles({ includeExcluded: true })
    return Object.fromEntries(files.map((f) => [f.path, { ctime: f.ctime ?? 0, mtime: f.mtime ?? 0, size: f.size ?? 0 }]))
  }

  async allNotesWithText(): Promise<SearchNote[]> {
    const files = await this.listFiles()
    const notes = files.filter((f) => f.kind === 'note')
    return Promise.all(
      notes.map(async (f, i) => {
        const text = await this.readText(f.path)
        return {
          id: f.id ?? String(i),
          path: f.path,
          text,
          tags: [...new Set([...frontmatterTags(text), ...inlineTags(text)])],
          props: frontmatterProps(text),
        }
      }),
    )
  }

  async allCanvasesWithMeta(): Promise<SearchNote[]> {
    const files = await this.listFiles()
    const canvases = files.filter((f) => f.kind === 'canvas')
    return Promise.all(
      canvases.map(async (f, i) => {
        const raw = await this.readText(f.path)
        const doc = new Y.Doc()
        applyCanvasJson(doc, raw)
        const text = canvasText(doc)
        const props = canvasProperties(doc)
        doc.destroy()
        const rawTags = props.tags
        const propTags = (Array.isArray(rawTags) ? rawTags : rawTags ? [rawTags] : []).map((t) => String(t).replace(/^#/, '')).filter(Boolean)
        return {
          id: f.id ?? String(i),
          path: f.path,
          text,
          tags: [...new Set([...propTags, ...inlineTags(text)])],
          props,
        }
      }),
    )
  }

  async allBaseFiles(): Promise<FileInfo[]> {
    const files = await this.listFiles({ includeExcluded: true })
    const asNotes = files.map((f, i) => ({ id: f.id ?? String(i), path: f.path }))
    const resolve = linkResolver(asNotes)
    const resolvePathOnly = (t: string) => resolve(t)?.path ?? t
    return Promise.all(
      files.map(async (f) => {
        const base = { path: f.path, ctime: f.ctime ?? 0, mtime: f.mtime ?? 0, size: f.size ?? 0 }
        if (f.kind !== 'note') return { ...base, tags: [], links: [], embeds: [], props: {} }
        const text = await this.readText(f.path)
        return {
          ...base,
          tags: [...new Set([...frontmatterTags(text), ...inlineTags(text)])],
          links: [...new Set(linkTargets(text).map(resolvePathOnly))],
          embeds: [...text.matchAll(/!\[\[([^\]|#^]+)/g)].map((m) => resolvePathOnly(m[1].trim())),
          props: frontmatterProps(text),
        }
      }),
    )
  }

  /** Relinks all notes, bases, and canvases pointing at `oldPath` so they point to `newPath` (like vault.rename). */
  async relinkReferences(oldPath: string, newPath: string): Promise<{ updatedFiles: number; files: string[] }> {
    const files = await this.listFiles({ includeExcluded: true })
    const oldFiles = files.map((f, i) => ({ id: f.id ?? String(i), path: f.path }))
    const oldEntry = oldFiles.find((f) => f.path === oldPath) ?? { id: '__moved__', path: oldPath }
    if (!oldFiles.some((f) => f.path === oldPath)) oldFiles.push(oldEntry)
    const nextFiles = oldFiles.map((f) => (f.path === oldPath ? { ...f, path: newPath } : f))
    const linkFormat = (await this.getVaultSettings()).linkFormat
    const isNote = /\.md$/i.test(newPath)
    const updated: string[] = []

    for (const f of files) {
      if (f.path === oldPath || f.path === newPath) continue
      if (f.kind === 'note') {
        const before = await this.readText(f.path)
        const pointsHere = (t: string) => resolveLink(t, oldFiles, f.path)?.id === oldEntry.id
        const nextHref = linkTargetPath(newPath, f.path, nextFiles, linkFormat)
        const nextWiki = isNote ? nextHref.replace(/\.md$/i, '') : nextHref
        let after = relink(before, pointsHere, nextWiki, nextHref)
        after = relinkMarkdownBaseBlocks(after, (yaml) => relinkBaseLinks(yaml, pointsHere, nextWiki, nextHref))
        if (after !== before) {
          await this.writeText(f.path, after)
          updated.push(f.path)
        }
      } else if (f.kind === 'base') {
        const before = await this.readText(f.path)
        const pointsHere = (t: string) => resolveLink(t, oldFiles, f.path)?.id === oldEntry.id
        const nextHref = linkTargetPath(newPath, f.path, nextFiles, linkFormat)
        const nextWiki = isNote ? nextHref.replace(/\.md$/i, '') : nextHref
        const after = relinkBaseLinks(before, pointsHere, nextWiki, nextHref)
        if (after !== before) {
          await this.writeText(f.path, after)
          updated.push(f.path)
        }
      } else if (f.kind === 'canvas') {
        const before = await this.readText(f.path)
        const doc = new Y.Doc()
        applyCanvasJson(doc, before)
        const nodes = canvasNodes(doc)
        let changed = false
        doc.transact(() => {
          for (const n of nodes.values()) {
            if (n.file === oldPath) {
              nodes.set(n.id, { ...n, file: newPath })
              changed = true
            }
          }
        })
        if (changed) {
          await this.writeText(f.path, canvasToJson(doc))
          updated.push(f.path)
        }
        doc.destroy()
      }
    }
    return { updatedFiles: updated.length, files: updated }
  }

  /** Rewrites `file.inFolder(...)` inside `.base` files and ```` ```base ```` blocks when renaming a folder. */
  async relinkBaseFolders(fromFolder: string, toFolder: string): Promise<string[]> {
    const files = await this.listFiles({ includeExcluded: true })
    const updated: string[] = []
    for (const f of files) {
      if (f.kind !== 'base' && f.kind !== 'note') continue
      const before = await this.readText(f.path)
      const after = f.kind === 'base' ? relinkBaseFolder(before, fromFolder, toFolder) : relinkMarkdownBaseBlocks(before, (y) => relinkBaseFolder(y, fromFolder, toFolder))
      if (after !== before) {
        await this.writeText(f.path, after)
        updated.push(f.path)
      }
    }
    return updated
  }

  // ---------- Settings, .obsidian/, Bookmarks, Snippets, Plugins ----------

  async hasObsidianFolder(): Promise<boolean> {
    return Boolean(this.hasLocal && this.vaultPath && existsSync(join(this.vaultPath, '.obsidian')))
  }

  async readObsidianFile(rel: string): Promise<string | null> {
    if (!this.hasLocal) return null
    const abs = await this.resolveObsidianFile(rel, 'read')
    try {
      return await readFile(abs, 'utf8')
    } catch (e) {
      if (isMissing(e)) return null
      throw e
    }
  }

  async writeObsidianFile(rel: string, text: string): Promise<void> {
    const abs = await this.resolveObsidianFile(rel, 'write')
    await writeAtomic(abs, text)
  }

  async deleteObsidianFile(rel: string): Promise<void> {
    const abs = await this.resolveObsidianFile(rel, 'delete')
    await rm(abs, { force: true })
  }

  async listObsidianDir(dir: '' | 'snippets' | 'themes' | 'plugins'): Promise<string[] | null> {
    if (!this.hasLocal || !this.vaultPath) return null
    if (dir !== '' && !OBSIDIAN_LISTS.includes(dir)) throw new ToolError(`Недопустимая папка .obsidian/: ${dir}`)
    const target = join(this.vaultPath, '.obsidian', dir)
    try {
      const entries = await readdir(target, { withFileTypes: true })
      return entries
        .filter((e) => !e.name.startsWith('.') && (dir === 'snippets' ? e.isFile() && /\.css$/i.test(e.name) : dir === '' || e.isDirectory()))
        .map((e) => e.name)
    } catch (e) {
      if (isMissing(e)) return dir === '' ? null : []
      throw e
    }
  }

  async readObsidianJson(file: ObsidianFile): Promise<Record<string, unknown> | unknown[]> {
    const text = await this.readObsidianFile(file)
    if (!text) return file === 'community-plugins.json' ? [] : {}
    try {
      return JSON.parse(text) as Record<string, unknown> | unknown[]
    } catch {
      return file === 'community-plugins.json' ? [] : {}
    }
  }

  async getVaultSettings(): Promise<VaultSettings> {
    const out: VaultSettings = { ...DEFAULT_VAULT_SETTINGS }
    const meta = await this.getMetaDoc()
    if (meta) {
      try {
        for (const [k, v] of meta.doc.getMap<string>('settings').entries()) {
          if (k in out && typeof v === 'string') (out as Record<string, string>)[k] = v
        }
      } finally {
        meta.cleanup?.()
      }
    }
    if (await this.hasObsidianFolder()) {
      for (const file of ['app.json', 'daily-notes.json', 'templates.json', 'zk-prefixer.json'] as const) {
        const raw = await this.readObsidianFile(file)
        if (!raw) continue
        try {
          const patch = fromObsidian(file, JSON.parse(raw))
          if (patch.vault) {
            for (const [k, v] of Object.entries(patch.vault)) {
              if (k in out && typeof v === 'string') (out as Record<string, string>)[k] = v
            }
          }
        } catch {}
      }
    }
    if (!out.timezone) {
      out.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    }
    return out
  }

  async buildBridgeState(): Promise<BridgeState> {
    const vault = await this.getVaultSettings()
    const appearance: Record<string, unknown> = {}
    const editor: Record<string, unknown> = {}
    const render: Record<string, unknown> = {}
    const graph: Record<string, unknown> = {}
    let hotkeys: Record<string, string[]> = {}
    let snippets: string[] = []
    let community: string[] = []
    let bookmarks: ObsidianBookmark[] = []
    const core: Record<string, boolean> = Object.fromEntries(CORE_PLUGINS.map((p) => [p.id, true]))

    if (await this.hasObsidianFolder()) {
      for (const file of OBSIDIAN_FILES) {
        const raw = await this.readObsidianFile(file)
        if (!raw) continue
        try {
          const patch = fromObsidian(file, JSON.parse(raw))
          if (patch.editor) Object.assign(editor, patch.editor)
          if (patch.render) Object.assign(render, patch.render)
          if (patch.appearance) Object.assign(appearance, patch.appearance)
          if (patch.core) Object.assign(core, patch.core)
          if (patch.graph) Object.assign(graph, patch.graph)
          if (patch.hotkeys) hotkeys = patch.hotkeys as Record<string, string[]>
          if (patch.snippets) snippets = patch.snippets
          if (patch.community) community = patch.community
          if (patch.bookmarks) bookmarks = patch.bookmarks
        } catch {}
      }
    }
    const meta = await this.getMetaDoc()
    if (meta) {
      try {
        for (const [k, v] of meta.doc.getMap<boolean>('corePlugins').entries()) {
          core[k as CorePluginId] = v
        }
      } finally {
        meta.cleanup?.()
      }
    }
    return {
      vault: vault as unknown as Record<string, string>,
      editor,
      render,
      appearance,
      core,
      graph,
      hotkeys,
      snippets,
      community,
      bookmarks,
    }
  }

  async setVaultSettings(patch: Partial<VaultSettings>): Promise<VaultSettings> {
    const current = await this.getVaultSettings()
    const next = { ...current, ...patch }
    if (this.hasSync) {
      const m = this.hasLocal ? await this.tryLiveMeta() : await this.getMetaDoc({ live: true })
      if (m?.writable) {
        const map = m.doc.getMap<string>('settings')
        m.doc.transact(() => {
          for (const [k, v] of Object.entries(patch)) {
            if (!(k in DEFAULT_VAULT_SETTINGS) || typeof v !== 'string') continue
            if (v === DEFAULT_VAULT_SETTINGS[k as keyof VaultSettings]) map.delete(k)
            else map.set(k, v.trim())
          }
        })
        await this.flushSync()
      }
    }
    if (await this.hasObsidianFolder()) {
      const state = await this.buildBridgeState()
      state.vault = next as unknown as Record<string, string>
      for (const file of ['app.json', 'daily-notes.json', 'templates.json', 'zk-prefixer.json'] as const) {
        const existing = await this.readObsidianJson(file)
        await this.writeObsidianFile(file, JSON.stringify(toObsidian(file, state, existing), null, 2) + '\n')
      }
    }
    return next
  }

  async getPropertyTypes(): Promise<Record<string, PropertyKind>> {
    const meta = await this.getMetaDoc()
    if (!meta) return {}
    try {
      const out: Record<string, PropertyKind> = {}
      for (const [k, v] of meta.doc.getMap<string>('propertyTypes').entries()) {
        out[k] = v as PropertyKind
      }
      return out
    } finally {
      meta.cleanup?.()
    }
  }

  async getBookmarks(): Promise<{ source: 'crdt' | 'obsidian'; items: Bookmark[] }> {
    const meta = await this.getMetaDoc()
    if (meta) {
      try {
        const items = meta.doc.getArray<Bookmark>('bookmarks').toArray()
        if (items.length || !(await this.hasObsidianFolder())) return { source: 'crdt', items }
      } finally {
        meta.cleanup?.()
      }
    }
    if (await this.hasObsidianFolder()) {
      const raw = await this.readObsidianFile('bookmarks.json')
      if (raw) {
        const parsed = fromObsidian('bookmarks.json', JSON.parse(raw)).bookmarks as ObsidianBookmark[] | undefined
        if (parsed) {
          const files = await this.listFiles({ includeExcluded: true })
          const pathToId = new Map(files.map((f) => [f.path, f.id ?? f.path]))
          const items = bookmarksFromObsidian(
            parsed,
            (p) => pathToId.get(p) ?? p,
            () => crypto.randomUUID().slice(0, 8),
          )
          return { source: 'obsidian', items }
        }
      }
    }
    return { source: 'obsidian', items: [] }
  }

  // ---------- Desktop App / OS Actions ----------

  async openExternalUri(uri: string): Promise<void> {
    if (!/^bedrock:/i.test(uri)) throw new ToolError('Разрешены только ссылки bedrock://')
    await launchOsTarget(uri)
  }

  async revealFileInOs(relPath: string): Promise<string> {
    const abs = await this.resolveLocalFile(relPath)
    if (!existsSync(abs)) throw await this.missingFileError(relPath)
    if (process.platform === 'win32') await execFileAsync('explorer.exe', [`/select,${abs}`])
    else if (process.platform === 'darwin') await execFileAsync('open', ['-R', abs])
    else await execFileAsync('xdg-open', [dirname(abs)])
    return abs
  }

  async openFileExternal(relPath: string): Promise<string> {
    const abs = await this.resolveLocalFile(relPath)
    if (!existsSync(abs)) throw await this.missingFileError(relPath)
    if (EXECUTABLE.test(abs)) throw new ToolError(`Запрещено открывать исполняемый файл: ${relPath}`)
    await launchOsTarget(abs)
    return abs
  }

  async listTeamPlugins(): Promise<{ id: string; manifest: PluginManifest }[]> {
    const meta = await this.getMetaDoc()
    if (!meta) return []
    try {
      return [...meta.doc.getMap<PluginManifest>('plugins').entries()].map(([id, manifest]) => ({ id, manifest }))
    } finally {
      meta.cleanup?.()
    }
  }
}

import { readFileSync } from 'node:fs'
function requireFsReadSync(file: string): string {
  return readFileSync(file, 'utf8')
}
