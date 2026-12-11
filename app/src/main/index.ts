import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, powerMonitor, protocol, safeStorage, session, shell, type WebContents } from 'electron'
import { autoUpdater } from 'electron-updater'
import { createHash, randomUUID } from 'node:crypto'
import { type FSWatcher, watch } from 'node:fs'
import { access, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Config, GhRequestInit, GhResponse, PdfRequest, UpdateStatus, VaultInfo } from '../preload/index.ts'
import { cleanPrefs, DEFAULT_PREFS, migrate, newVaultId, resolveUpdateFeed, type Stored, type StoredVault } from './config.ts'
import * as google from './google.ts'
import { pacToRules, SWITCH_AFTER } from './proxy.ts'
import { readUnityLocalFile, resolveUnityLocalPath, writeUnityExport } from './unityExport.ts'
import { OBSIDIAN_LISTS, type ObsidianAccess, obsidianAllowed } from './obsidianPaths.ts'
import { accepted as acceptedName, EXECUTABLE, hidden, vaultPathOk } from './vaultPaths.ts'

protocol.registerSchemesAsPrivileged([{ scheme: 'bedrock-file', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])

/** Hosts the web viewer doesn't load (ads and trackers). */
const AD_HOSTS = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com', 'google-analytics.com', 'googletagmanager.com',
  'amazon-adsystem.com', 'adnxs.com', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'scorecardresearch.com', 'quantserve.com',
  'adsrvr.org', 'rubiconproject.com', 'pubmatic.com', 'openx.net', 'casalemedia.com', 'moatads.com', 'yandexadexchange.net', 'an.yandex.ru',
  'mc.yandex.ru', 'ads.yahoo.com', 'advertising.com', 'zedo.com', 'hotjar.com', 'facebook.net', 'ads-twitter.com', 'adform.net',
]

const ID = /^[\w-]{1,64}$/
// Run several "users" on one machine: BEDROCK_PROFILE=bob npm run app
if (process.env.BEDROCK_PROFILE && ID.test(process.env.BEDROCK_PROFILE)) {
  app.setPath('userData', `${app.getPath('userData')}-${process.env.BEDROCK_PROFILE}`)
}
/** Everything in config.json: the vault list and personal settings. */
let stored: Stored = { vaults: [], active: null, prefs: DEFAULT_PREFS, account: null }
/** The active vault, as the window sees it. */
let config: Config | null = null
/** Personal key for the server; kept out of `config` so the window never sees it. */
let accessKey: string | null = null
/** The main window: the only one that writes the vault folder. */
let win: BrowserWindow | null = null
let windowTheme: 'light' | 'dark' | undefined
let watcher: FSWatcher | null = null
let quitting = false

/** Pop-out windows (webContents ids): they show the vault over the network but never write the disk (two writers would duplicate edits). */
const popouts = new Set<number>()
/** Windows editing one file outside the vault: webContents id → the only path that window may read and write. */
const outsideFiles = new Map<number, string>()
/** Bumped when the vault changes; a window may use vault IPC only for the vault it loaded (late saves of the old one are refused). */
let generation = 0
const loadedGeneration = new Map<number, number>()

const configFile = () => join(app.getPath('userData'), 'config.json')
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
/** The vault's shared "show all file types": then any non-hidden, non-executable file is listed and synced. Set by the window. */
let allTypes = false
const accepted = (name: string) => acceptedName(name, allTypes)
const synced = (rel: string) => accepted(rel) && !hidden(rel)

/** Resolves a vault-relative path; refuses anything outside the vault, hidden, or of a type the vault does not sync (paths come from the network). */
function vaultFile(rel: unknown): string {
  if (!config || !vaultPathOk(rel, allTypes)) {
    throw new Error(`Refused path: ${String(rel)}`)
  }
  const root = resolve(config.vaultPath)
  const abs = resolve(root, rel)
  if (!abs.startsWith(root + sep)) throw new Error(`Refused path: ${rel}`)
  return abs
}

function stateFile(id: unknown): string {
  if (!config || typeof id !== 'string' || !ID.test(id)) throw new Error(`Refused id: ${String(id)}`)
  const vault = createHash('sha256').update(resolve(config.vaultPath)).digest('hex').slice(0, 12)
  return join(app.getPath('userData'), 'state', `${config.vaultId}-${vault}`, `${id}.bin`)
}

/** Write to a temp file and rename, so the watcher (ours or another app's) never reads half a file. */
async function writeAtomic(file: string, data: string | Uint8Array) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`)
  await writeFile(tmp, data)
  try {
    await rename(tmp, file)
  } catch {
    // Windows refuses the rename while another program holds the file open.
    await writeFile(file, data)
    await rm(tmp, { force: true })
  }
}

async function listFiles(dir: string, root: string, accept: (name: string) => boolean, out: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue // .obsidian, .git, .trash, our temp files
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) await listFiles(abs, root, accept, out)
    else if (entry.isFile() && accept(entry.name)) out.push(relative(root, abs).split(sep).join('/'))
  }
  return out
}

function startWatching() {
  watcher?.close()
  watcher = null
  if (!config) return
  const timers = new Map<string, NodeJS.Timeout>()
  const root = resolve(config.vaultPath)
  const emitChange = (rel: string) => {
    clearTimeout(timers.get(rel))
    timers.set(rel, setTimeout(() => {
      timers.delete(rel)
      win?.webContents.send('vault:changed', rel)
    }, 150))
  }
  try {
    watcher = watch(root, { recursive: true }, (_event, name) => {
      if (!name) return
      const rel = name.toString().split(sep).join('/')
      // Obsidian's settings, snippets, themes and plugins: the window re-reads the file
      if (rel.startsWith('.obsidian/') && obsidianAllowed(rel.slice('.obsidian/'.length), 'read')) {
        clearTimeout(timers.get(rel))
        timers.set(rel, setTimeout(() => {
          timers.delete(rel)
          win?.webContents.send('obsidian:changed', rel.slice('.obsidian/'.length))
        }, 300))
        return
      }
      if (synced(rel)) {
        emitChange(rel)
        return
      }
      // Folder created, renamed or removed outside the app: notify with a trailing '/' so the vault reconciles moves.
      if (!rel.split('/').some((p) => !p || p.startsWith('.'))) {
        void stat(join(root, rel))
          .then((s) => {
            if (s.isDirectory()) emitChange(`${rel}/`)
          })
          .catch(() => emitChange(`${rel}/`))
      }
    })
    watcher.on('error', (e) => console.error('Vault watcher failed', e))
  } catch (e) {
    console.error('Cannot watch the vault folder', e) // e.g. the folder was removed; the setup screen lets the user pick another
  }
}

async function validConfig(next: Config): Promise<string | null> {
  if (!next || typeof next !== 'object') return 'Нет настроек'
  for (const key of ['vaultPath', 'serverUrl', 'vaultId', 'userName'] as const) {
    if (typeof next[key] !== 'string' || !next[key].trim()) return `Не заполнено поле ${key}`
  }
  if (!ID.test(next.vaultId)) return 'Имя хранилища: латиница, цифры, «-» и «_», до 64 символов'
  try {
    if (!/^(http|ws)s?:$/.test(new URL(next.serverUrl).protocol)) return 'Адрес сервера должен начинаться с http(s):// или ws(s)://'
  } catch {
    return 'Неверный адрес сервера'
  }
  try {
    if (!(await stat(next.vaultPath)).isDirectory()) return 'Папка хранилища не найдена'
  } catch {
    return 'Папка хранилища не найдена'
  }
  if (next.accessKey !== undefined && typeof next.accessKey !== 'string') return 'Неверный ключ доступа'
  if (next.accessKey && !KEY.test(next.accessKey.trim())) return 'Ключ доступа выглядит неверно: скопируйте его целиком'
  return null
}

const KEY = /^[\w-]{20,200}$/

/** Encrypted with the OS keychain (DPAPI on Windows) when available. */
function sealKey(key: string): string {
  return safeStorage.isEncryptionAvailable() ? `enc:${safeStorage.encryptString(key).toString('base64')}` : `plain:${key}`
}

function openKey(sealed: unknown): string | null {
  if (typeof sealed !== 'string') return null
  try {
    if (sealed.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(sealed.slice(4), 'base64'))
    if (sealed.startsWith('plain:')) return sealed.slice(6)
  } catch (e) {
    console.error('Cannot decrypt the access key; enter it again in the connection settings', e)
  }
  return null
}

const activeVault = () => stored.vaults.find((v) => v.id === stored.active)

/** Points `config` and `accessKey` at the active vault. */
function applyActive() {
  const v = activeVault()
  config = v ? { vaultPath: v.vaultPath, serverUrl: v.serverUrl, vaultId: v.vaultId, userName: v.userName } : null
  accessKey = v ? openKey(v.accessKey) : null
  allTypes = false // until the newly loaded window passes the vault's setting
  void routeServer()
}

/** A request to the active vault's sync server. */
function isServer(url: string): boolean {
  try {
    return !!config && new URL(url).host === new URL(config.serverUrl).host
  } catch {
    return false // unparsable URL
  }
}

/** The sync server goes direct, like "Проверить" (see proxy.ts), or through the system proxy after direct kept failing. */
let serverDirect = true
let socketFailures = 0
async function routeServer() {
  if (!app.isReady()) return // called again once it is
  const s = session.defaultSession
  await s.setProxy({ mode: 'system' })
  if (!serverDirect || !config) return
  try {
    const rules = pacToRules(await s.resolveProxy(config.serverUrl.replace(/^ws/, 'http')))
    // shortcut: a PAC script's answer for our server is applied to every host; read the PAC per host if that bites
    if (rules) await s.setProxy({ proxyRules: rules, proxyBypassRules: `<local>,${new URL(config.serverUrl).host}` })
  } catch (e) {
    console.error('Cannot route the sync server past the proxy', e)
  }
}

async function loadConfig() {
  try {
    stored = migrate(JSON.parse(await readFile(configFile(), 'utf8')))
  } catch {
    stored = migrate(null)
  }
  if (stored.account && google.idleExpired(stored.account.lastActive, Date.now(), stored.prefs.idleDays)) await signOut(false)
  applyActive()
}

/** The Google ID token in use (refreshed before it expires; not saved). */
let idToken: google.Tokens | null = null
let refreshing: Promise<string | null> | null = null

/** What the server gets as "Authorization: Bearer": the vault's own key, else the Google session's ID token. */
async function bearer(): Promise<string | null> {
  if (accessKey) return accessKey
  const account = stored.account
  if (!account) return null
  if (idToken && idToken.expires - Date.now() > 2 * 60_000) return idToken.idToken
  refreshing ??= (async () => {
    try {
      const token = openKey(account.refresh)
      if (!token) throw Object.assign(new Error('no refresh token'), { code: 'invalid_grant' })
      idToken = await google.refresh(token)
      const prof = google.profileOf(idToken.idToken)
      if (prof.picture && stored.account && stored.account.picture !== prof.picture) {
        stored.account.picture = prof.picture
        void saveStored()
      }
      return idToken.idToken
    } catch (e) {
      if ((e as { code?: string }).code === 'invalid_grant') await signOut(true) // revoked, or the 7-day limit of a "Testing" Google app
      else console.error('Cannot refresh the Google sign-in', e) // offline: sync retries later
      return null
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

/** Forgets the Google session; `reload`: show the sign-in screen in open windows. */
async function signOut(reload: boolean) {
  const token = stored.account && openKey(stored.account.refresh)
  stored.account = null
  idToken = null
  if (token) void google.revoke(token)
  await saveStored()
  if (reload) for (const w of BrowserWindow.getAllWindows()) w.webContents.reload()
}

/** Marks the account as used (focused window, user not away); signs out after `idleDays` without use. */
function watchIdle() {
  setInterval(() => {
    const account = stored.account
    if (!account) return
    if (BrowserWindow.getFocusedWindow() && powerMonitor.getSystemIdleTime() < 600) {
      account.lastActive = Date.now()
      void saveStored()
    } else if (google.idleExpired(account.lastActive, Date.now(), stored.prefs.idleDays)) void signOut(true)
  }, 10 * 60_000)
}

const saveStored = () => writeAtomic(configFile(), JSON.stringify(stored, null, 2))

/** Asks a window to save pending edits (the 'app:closing' handshake); resolves when it says so, or after 2 s. */
const flushing = new Map<number, () => void>()
function flush(w: BrowserWindow): Promise<void> {
  if (w.isDestroyed()) return Promise.resolve()
  const id = w.webContents.id
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer)
      flushing.delete(id)
      done()
    }
    const timer = setTimeout(finish, 2000)
    flushing.set(id, finish)
    w.webContents.send('app:closing')
  })
}

/** A full reload of the calling window (language switch: module-level strings must be evaluated again). */
ipcMain.handle('app:reload', (e) => e.sender.reloadIgnoringCache())

/** Makes another vault active (null: none, the setup screen): saves the open one, then reloads the main window. */
async function switchVault(id: string | null) {
  if (win && config) await flush(win)
  stored.active = id
  generation++
  applyActive()
  await saveStored()
  startWatching()
  for (const w of BrowserWindow.getAllWindows()) if (popouts.has(w.webContents.id)) w.destroy()
  if (win) win.webContents.reload()
  else createWindow()
}

function vaultInfo(v: StoredVault): VaultInfo {
  return { id: v.id, label: v.label, vaultPath: v.vaultPath, serverUrl: v.serverUrl, vaultId: v.vaultId, userName: v.userName, hasAccessKey: !!openKey(v.accessKey), active: v.id === stored.active }
}

ipcMain.handle('config:get', (e) => {
  loadedGeneration.set(e.sender.id, generation)
  // A server on this computer (wrangler dev) needs no sign-in.
  const local = !!config && /^(http|ws):\/\/(localhost|127\.0\.0\.1)[:/]/.test(config.serverUrl)
  return config ? { ...config, hasAccessKey: !!accessKey, needsSignIn: !accessKey && !stored.account && google.googleConfigured && !local } : null
})

/** The Google account signed in on this computer, and whether this build can sign in with Google at all. */
ipcMain.handle('account:get', () => ({
  available: google.googleConfigured,
  account: stored.account ? { email: stored.account.email, name: stored.account.name, ...(stored.account.picture ? { picture: stored.account.picture } : {}) } : null,
}))
/** Resolves to an error message, or null when signed in. */
ipcMain.handle('account:sign-in', async () => {
  if (!google.googleConfigured) return 'Вход через Google не настроен в этой сборке'
  try {
    const tokens = await google.signIn((url) => void shell.openExternal(url), { lang: stored.prefs.lang, theme: windowTheme })
    if (!tokens.refreshToken) return 'Google не выдал постоянный вход; попробуйте ещё раз'
    const { email, name, picture } = google.profileOf(tokens.idToken)
    stored.account = { email, name, ...(picture ? { picture } : {}), refresh: sealKey(tokens.refreshToken), lastActive: Date.now() }
    idToken = tokens
    await saveStored()
    // The browser has the focus now: reload immediately, then bring Bedrock back once the ~1.1s entrance lands.
    for (const w of BrowserWindow.getAllWindows()) w.webContents.reload()
    setTimeout(() => {
      if (win && !win.isDestroyed()) (win.isMinimized() && win.restore(), win.focus())
    }, 1800)
    return null
  } catch (e) {
    return (e as Error).message
  }
})
ipcMain.handle('account:sign-out', () => signOut(true))
/** Asks the server who we are on the active vault: { name, readOnly } or an error message. */
ipcMain.handle('server:check', async () => {
  if (!config) return 'Нет хранилища'
  try {
    const url = new URL(`/v/${config.vaultId}/whoami`, config.serverUrl.replace(/^ws/, 'http'))
    url.searchParams.set('user', config.userName) // read by the local dev server only
    const res = await fetch(url, { headers: await authHeaders() })
    if (res.status === 401) return stored.account && !accessKey ? `Сервер не пускает ${stored.account.email}: попросите владельца добавить этот аккаунт` : 'Сервер не принял ключ доступа'
    if (!res.ok) return `Сервер ответил ${res.status}`
    return (await res.json()) as { name: string; readOnly: boolean; isAdmin?: boolean }
  } catch {
    return 'Сервер недоступен'
  }
})
async function adminFetch(path: string, init: RequestInit = {}) {
  if (!config) return { ok: false as const, error: 'Нет хранилища' }
  try {
    const url = new URL(path, config.serverUrl.replace(/^ws/, 'http'))
    const res = await fetch(url, { ...init, headers: { ...(await authHeaders()), ...init.headers } })
    const data = (await res.json().catch(() => null)) as { error?: string; users?: unknown } | null
    if (!res.ok) return { ok: false as const, error: data?.error || `Сервер ответил ${res.status}` }
    return { ok: true as const, data }
  } catch {
    return { ok: false as const, error: 'Сервер недоступен' }
  }
}
ipcMain.handle('admin:list', async () => {
  const r = await adminFetch('/admin/users')
  return r.ok ? (r.data as { users: unknown[] }) : r.error
})
ipcMain.handle('admin:add', async (_e, user: { email: string; name: string; readOnly: boolean; vaults: string }) => {
  const r = await adminFetch('/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(user) })
  return r.ok ? null : r.error
})
ipcMain.handle('admin:remove', async (_e, email: string) => {
  const r = await adminFetch(`/admin/users?email=${encodeURIComponent(email)}`, { method: 'DELETE' })
  return r.ok ? null : r.error
})
ipcMain.handle('admin:github:get', async () => {
  const r = await adminFetch('/admin/github')
  return r.ok ? r.data : r.error
})
ipcMain.handle('admin:github:set', async (_e, cfg: { token?: string; allowedRepos: string }) => {
  const r = await adminFetch('/admin/github', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg) })
  return r.ok ? null : r.error
})
ipcMain.handle('admin:github:clear', async () => {
  const r = await adminFetch('/admin/github', { method: 'DELETE' })
  return r.ok ? null : r.error
})
ipcMain.handle('vaults:purge-server', async () => {
  if (!config) return 'Нет хранилища'
  const r = await adminFetch(`/v/${config.vaultId}?user=${encodeURIComponent(config.userName)}`, { method: 'DELETE' })
  return r.ok ? null : r.error
})
/** Changes the active vault's connection (or adds the first vault). */
ipcMain.handle('config:set', async (_e, next: Config) => {
  const error = await validConfig(next)
  if (error) return error
  let v = activeVault()
  if (!v) {
    v = { id: newVaultId(stored.vaults), label: next.vaultId, vaultPath: '', serverUrl: '', vaultId: '', userName: '' }
    stored.vaults.push(v)
    stored.active = v.id
  }
  Object.assign(v, { vaultPath: next.vaultPath, serverUrl: next.serverUrl.trim(), vaultId: next.vaultId, userName: next.userName.trim() })
  if (next.accessKey?.trim()) v.accessKey = sealKey(next.accessKey.trim()) // empty field keeps the saved key
  else if (next.forgetKey) delete v.accessKey // sign in with Google instead
  generation++ // the window reloads next; its late writes must not land in the new folder
  applyActive()
  await saveStored()
  startWatching()
  return null
})

ipcMain.handle('vaults:list', () => stored.vaults.map(vaultInfo))
/** Adds a vault and switches to it. Resolves to an error message, or null. */
ipcMain.handle('vaults:add', async (_e, next: Config & { label?: unknown }) => {
  const error = await validConfig(next)
  if (error) return error
  const v: StoredVault = { id: newVaultId(stored.vaults), label: '', vaultPath: next.vaultPath, serverUrl: next.serverUrl.trim(), vaultId: next.vaultId, userName: next.userName.trim() }
  v.label = (typeof next.label === 'string' && next.label.trim().slice(0, 100)) || v.vaultId
  if (next.accessKey?.trim()) v.accessKey = sealKey(next.accessKey.trim())
  stored.vaults.push(v)
  await switchVault(v.id)
  return null
})
ipcMain.handle('vaults:rename', async (_e, id, label) => {
  const v = stored.vaults.find((x) => x.id === id)
  if (!v || typeof label !== 'string' || !label.trim()) return
  v.label = label.trim().slice(0, 100)
  await saveStored()
})
/** Forgets a vault (its folder stays on disk). */
ipcMain.handle('vaults:remove', async (_e, id) => {
  if (!stored.vaults.some((v) => v.id === id)) return
  stored.vaults = stored.vaults.filter((v) => v.id !== id)
  if (stored.active === id) await switchVault(stored.vaults[0]?.id ?? null)
  else await saveStored()
})
ipcMain.handle('vaults:switch', async (_e, id) => {
  if (id !== stored.active && stored.vaults.some((v) => v.id === id)) await switchVault(id)
})

// calc "Export to Unity": the main window only, into the active vault's Unity project folder.
ipcMain.handle('unity:root', (e) => (e.sender === win?.webContents ? (activeVault()?.unityRoot ?? null) : null))
ipcMain.handle('unity:pick-root', async (e) => {
  const v = activeVault()
  if (!v || e.sender !== win?.webContents) return null
  const result = await dialog.showOpenDialog(win, { title: 'Папка проекта Unity', properties: ['openDirectory'] })
  if (result.canceled) return v.unityRoot ?? null
  v.unityRoot = result.filePaths[0]
  await saveStored()
  return v.unityRoot
})
ipcMain.handle('unity:write-export', async (e, rel: unknown, content: unknown) => {
  const root = activeVault()?.unityRoot
  if (e.sender !== win?.webContents) throw new Error('Только из главного окна')
  if (!root) throw new Error('Не выбрана папка проекта Unity')
  return writeUnityExport(root, rel, content)
})
ipcMain.handle('unity:read-file', async (_e, rel: unknown, binary?: boolean) => {
  const root = activeVault()?.unityRoot
  if (!root) return null
  return readUnityLocalFile(root, rel, !!binary)
})
ipcMain.handle('unity:open-file', async (_e, rel: unknown, reveal?: boolean) => {
  const root = activeVault()?.unityRoot
  if (!root) return false
  const full = await resolveUnityLocalPath(root, rel)
  if (!full) return false
  if (reveal) shell.showItemInFolder(full)
  else await shell.openPath(full)
  return true
})
ipcMain.handle('gh:request', async (_e, endpoint: unknown, init?: GhRequestInit): Promise<GhResponse> => {
  if (!config) return { status: 0, error: 'Нет хранилища' }
  if (typeof endpoint !== 'string' || !endpoint.startsWith('/gh/')) return { status: 400, error: 'Некорректный адрес' }
  try {
    const url = new URL(`/v/${config.vaultId}${endpoint}`, config.serverUrl.replace(/^ws/, 'http'))
    url.searchParams.set('user', config.userName) // local dev server only
    const headers: Record<string, string> = { ...(await authHeaders()) }
    if (init?.etag) headers['If-None-Match'] = init.etag
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(url, { method: init?.method ?? 'GET', headers, body: init?.body })
    const etag = res.headers.get('ETag') ?? undefined
    const contentType = res.headers.get('Content-Type') ?? undefined
    if (res.status === 304) return { status: 304, etag }
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null
      return { status: res.status, error: data?.error || `Сервер ответил ${res.status}` }
    }
    if (init?.binary) {
      const bytes = new Uint8Array(await res.arrayBuffer())
      return { status: res.status, etag, contentType, bytes }
    }
    return { status: res.status, etag, contentType, text: await res.text() }
  } catch {
    return { status: 0, error: 'Сервер недоступен' }
  }
})

ipcMain.handle('dialog:pickFolder', async (e) => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender)!, { properties: ['openDirectory', 'createDirectory'] })
  return result.canceled ? null : result.filePaths[0]
})

/** Vault IPC: refused from a window that loaded another vault; `write` calls from pop-outs do nothing (the main window writes). */
function vaultHandle(channel: string, fn: (...args: any[]) => unknown, write = false) {
  ipcMain.handle(channel, (e, ...args) => {
    if (loadedGeneration.get(e.sender.id) !== generation) throw new Error('Хранилище сменилось')
    if (write && popouts.has(e.sender.id)) return null
    return fn(...args)
  })
}

// ---------- .obsidian/: Obsidian's settings, themes, snippets and plugins (this computer only, never synced) ----------
function obsidianFile(rel: unknown, access: ObsidianAccess): string {
  if (!config || typeof rel !== 'string' || !obsidianAllowed(rel, access)) throw new Error(`Refused .obsidian path: ${String(rel)}`)
  const root = resolve(config.vaultPath, '.obsidian')
  const abs = resolve(root, rel)
  if (!abs.startsWith(root + sep)) throw new Error(`Refused .obsidian path: ${rel}`)
  return abs
}
vaultHandle('obsidian:read', async (rel) => {
  try {
    return await readFile(obsidianFile(rel, 'read'), 'utf8')
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
})
vaultHandle('obsidian:write', (rel, text) => writeAtomic(obsidianFile(rel, 'write'), String(text)), true)
vaultHandle('obsidian:delete', (rel) => rm(obsidianFile(rel, 'delete'), { force: true }), true)
/** Names in .obsidian/snippets (css files), themes or plugins (folders); null when the vault has no .obsidian folder. */
vaultHandle('obsidian:list', async (dir) => {
  if (!config || (dir !== '' && !OBSIDIAN_LISTS.includes(dir))) throw new Error('Refused .obsidian folder')
  try {
    const entries = await readdir(resolve(config.vaultPath, '.obsidian', dir), { withFileTypes: true })
    return entries.filter((e) => !e.name.startsWith('.') && (dir === 'snippets' ? e.isFile() && /\.css$/i.test(e.name) : dir === '' || e.isDirectory())).map((e) => e.name)
  } catch (e) {
    if (isMissing(e)) return dir === '' ? null : []
    throw e
  }
})

/** requestUrl() of Obsidian community plugins: web addresses only, from the main process (pages' CORS rules don't apply). */
vaultHandle('obsidian:request', async (req) => {
  if (!req || typeof req.url !== 'string' || !isWeb(req.url)) throw new Error('Only web addresses')
  const headers = req.headers && typeof req.headers === 'object' ? (req.headers as Record<string, string>) : undefined
  const res = await net.fetch(req.url, { method: typeof req.method === 'string' ? req.method : 'GET', headers, body: req.body ?? undefined })
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.arrayBuffer() }
})

vaultHandle('vault:list', () => (config ? listFiles(resolve(config.vaultPath), resolve(config.vaultPath), accepted) : []))
/** The vault's shared "show all file types" setting; the window passes it on start and on change. */
vaultHandle('vault:set-all-types', (on) => {
  if (typeof on !== 'boolean') throw new Error('Boolean expected')
  allTypes = on
})
vaultHandle('vault:read', async (rel) => {
  try {
    return await readFile(vaultFile(rel), 'utf8')
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
})
vaultHandle('vault:write', (rel, text) => writeAtomic(vaultFile(rel), String(text)), true)
vaultHandle('vault:read-bytes', async (rel) => {
  try {
    return new Uint8Array(await readFile(vaultFile(rel)))
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
})
vaultHandle('vault:write-bytes', (rel, bytes) => {
  if (!(bytes instanceof Uint8Array)) throw new Error('Bytes expected')
  return writeAtomic(vaultFile(rel), bytes)
}, true)
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const BLOB_HASH = /^[0-9a-f]{64}$/
const DOC_ID = /^[\w-]{1,64}$/ // as in shared/protocol.ts
const MAX_ATTACHMENT = 50 * 1024 * 1024 // the server refuses bigger files

/** Created / modified time and size of every synced file (Bases' file.ctime, file.mtime, file.size). */
vaultHandle('vault:stats', async () => {
  if (!config) return {}
  const root = resolve(config.vaultPath)
  const out: Record<string, { ctime: number; mtime: number; size: number }> = {}
  for (const rel of await listFiles(root, root, accepted)) {
    const s = await stat(vaultFile(rel)).catch(() => null)
    if (s) out[rel] = { ctime: s.birthtimeMs || s.ctimeMs, mtime: s.mtimeMs, size: s.size }
  }
  return out
})
/** SHA-256 and size of a file (attachments are stored on the server under the hash), or null when missing. */
vaultHandle('vault:file-info', async (rel) => {
  try {
    const data = await readFile(vaultFile(rel))
    return { hash: sha256(data), size: data.length }
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
})

// Attachment transfer runs here, not in the window: the server sends no CORS headers, and bytes stay out of IPC.
function blobUrl(hash: string, kind = 'blob'): URL {
  const url = new URL(`/v/${config!.vaultId}/${kind}/${hash}`, config!.serverUrl.replace(/^ws/, 'http'))
  url.searchParams.set('user', config!.userName) // read by the local dev server only
  return url
}
const authHeaders = async (): Promise<Record<string, string>> => {
  const token = await bearer()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/** 'ok' | 'changed' (the file no longer has that hash) | 'too-large' | 'error <status>'; throws when offline. */
vaultHandle('blob:upload', async (rel, hash) => {
  if (!config || typeof hash !== 'string' || !BLOB_HASH.test(hash)) throw new Error('Bad upload')
  const data = await readFile(vaultFile(rel))
  if (data.length > MAX_ATTACHMENT) return 'too-large'
  if (sha256(data) !== hash) return 'changed'
  const head = await fetch(blobUrl(hash), { method: 'HEAD', headers: await authHeaders() })
  if (head.status === 200) return 'ok'
  if (head.status !== 404) return `error ${head.status}`
  const put = await fetch(blobUrl(hash), { method: 'PUT', headers: await authHeaders(), body: data })
  return put.ok ? 'ok' : `error ${put.status}`
})

/** Claims a path for a new file on the server: which id holds it now, and whether it is ours. Throws when offline. */
vaultHandle('server:create-once', async (id, path) => {
  if (!config || typeof id !== 'string' || !DOC_ID.test(id) || typeof path !== 'string') throw new Error('Bad file')
  const url = new URL(`/v/${config.vaultId}/create`, config.serverUrl.replace(/^ws/, 'http'))
  url.searchParams.set('user', config.userName) // read by the local dev server only
  const res = await fetch(url, { method: 'POST', headers: { ...(await authHeaders()), 'Content-Type': 'application/json' }, body: JSON.stringify({ id, path }) })
  if (!res.ok) throw new Error(`Сервер ответил ${res.status}`)
  return res.json()
})

/** A file's last changes (who, when, text before and after), newest first; throws when offline. */
vaultHandle('history:get', async (docId) => {
  if (!config || typeof docId !== 'string' || !/^[\w-]{1,64}(:[\w-]{1,32})?$/.test(docId)) throw new Error('Bad document') // also 'meta:settings'
  const res = await fetch(blobUrl(docId, 'history'), { headers: await authHeaders() })
  if (!res.ok) throw new Error(`Сервер ответил ${res.status}`)
  return res.json()
})

/** 'ok' | 'missing' (not uploaded yet) | 'corrupt' | 'error <status>'; throws when offline. */
vaultHandle('blob:download', async (rel, hash) => {
  if (!config || typeof hash !== 'string' || !BLOB_HASH.test(hash)) throw new Error('Bad download')
  const file = vaultFile(rel)
  const res = await fetch(blobUrl(hash), { headers: await authHeaders() })
  if (res.status === 404) return 'missing'
  if (!res.ok) return `error ${res.status}`
  const data = new Uint8Array(await res.arrayBuffer())
  if (sha256(data) !== hash) return 'corrupt'
  await writeAtomic(file, data)
  return 'ok'
}, true)
vaultHandle('vault:rename', async (from, to) => {
  const source = vaultFile(from)
  const target = vaultFile(to)
  const taken = await access(target).then(() => true, () => false)
  if (taken) throw new Error(`Not renaming ${from}: ${to} already exists`) // never overwrite someone's note
  await mkdir(dirname(target), { recursive: true })
  await rename(source, target).catch((e) => {
    if (!isMissing(e)) throw e
  })
  await pruneEmptyFolders(dirname(source))
}, true)
/** Shows a vault file in Explorer / Finder. */
vaultHandle('vault:reveal', (rel) => shell.showItemInFolder(vaultFile(rel)))
/** Opens a vault file in the program the OS uses for it (vaultFile never accepts executables). */
// Files any colleague could have put in the vault are opened by other programs only after asking (here in main,
// so neither the page nor a plugin can skip it); common documents and media open straight away.
const OPEN_WITHOUT_ASKING = /\.(md|txt|csv|pdf|png|jpe?g|gif|webp|svg|avif|bmp|mp3|wav|m4a|ogg|flac|webm|mp4|mov|mkv|ogv|3gp|odt|ods|odp|rtf)$/i
vaultHandle('vault:open-external', async (rel) => {
  const file = vaultFile(rel)
  if (EXECUTABLE.test(file)) throw new Error('Refused: a program or script')
  if (!OPEN_WITHOUT_ASKING.test(file)) {
    const en = stored.prefs.lang === 'en'
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: en ? ['Open', 'Cancel'] : ['Открыть', 'Отмена'],
      defaultId: 1,
      cancelId: 1,
      message: en ? `Open “${basename(file)}” in its default program?` : `Открыть «${basename(file)}» в программе по умолчанию?`,
      detail: en
        ? 'This file came from the shared vault. Open it only if you trust whoever added it: documents can contain macros.'
        : 'Файл пришёл из общего хранилища. Открывайте, только если доверяете тому, кто его добавил: документы могут содержать макросы.',
    })
    if (response !== 0) return
  }
  const problem = await shell.openPath(file)
  if (problem) throw new Error(problem)
})

vaultHandle('vault:trash', async (rel) => {
  const file = vaultFile(rel)
  try {
    await shell.trashItem(file)
  } catch (e) {
    if (await access(file).then(() => true, () => false)) console.error('Could not move to trash', file, e)
  }
  await pruneEmptyFolders(dirname(file))
}, true)

/** Folders exist only through their notes here, so a folder left empty by a move or delete goes too. */
async function pruneEmptyFolders(dir: string) {
  const root = resolve(config!.vaultPath)
  while (dir.startsWith(root + sep)) {
    try {
      await rmdir(dir) // fails unless truly empty (images, .obsidian etc. keep a folder)
    } catch {
      return
    }
    dir = dirname(dir)
  }
}

vaultHandle('state:read', async (id) => {
  try {
    return new Uint8Array(await readFile(stateFile(id)))
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
})
vaultHandle('state:write', (id, state) => {
  if (!(state instanceof Uint8Array)) throw new Error('State must be bytes')
  return writeAtomic(stateFile(id), state)
}, true)
vaultHandle('state:delete', (id) => rm(stateFile(id), { force: true }), true)

// ---------- personal settings of this computer ----------

const languages = () => session.defaultSession.availableSpellCheckerLanguages
function applySpellcheck() {
  if (process.platform === 'darwin') return // macOS picks languages itself
  const langs = stored.prefs.spellcheck.filter((l) => languages().includes(l))
  session.defaultSession.setSpellCheckerLanguages(langs)
  session.defaultSession.setSpellCheckerEnabled(langs.length > 0)
}
ipcMain.handle('prefs:get', () => ({ ...stored.prefs, languages: languages() }))
ipcMain.handle('prefs:set', async (_e, patch) => {
  const before = stored.prefs
  stored.prefs = cleanPrefs(patch, before, languages())
  applySpellcheck()
  if (stored.prefs.autoUpdate !== before.autoUpdate) void checkUpdates()
  await saveStored()
  return { ...stored.prefs, languages: languages() }
})

// ---------- auto-update (electron-updater: fixed GitHub Releases feed xorascs/Bedrock) ----------

let updateStatus: UpdateStatus = { state: 'off' }
function setUpdate(status: UpdateStatus) {
  updateStatus = status
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('update:status', status)
}
let updaterReady = false
async function checkUpdates(): Promise<UpdateStatus> {
  const feed = resolveUpdateFeed(stored.prefs)
  if (!feed) {
    setUpdate({ state: 'off' })
    return updateStatus
  }
  if (!app.isPackaged) {
    setUpdate({ state: 'error', message: 'Обновления работают только в установленном приложении' })
    return updateStatus
  }
  if (updateStatus.state === 'downloading' || updateStatus.state === 'ready') return updateStatus
  if (!updaterReady) {
    updaterReady = true
    autoUpdater.on('update-not-available', () => setUpdate({ state: 'latest' }))
    autoUpdater.on('update-available', (info) => setUpdate({ state: 'downloading', version: info.version, percent: 0 }))
    autoUpdater.on('download-progress', (p) => setUpdate({ state: 'downloading', version: (updateStatus as { version?: string }).version, percent: Math.round(p.percent) }))
    autoUpdater.on('update-downloaded', (info) => setUpdate({ state: 'ready', version: info.version }))
    autoUpdater.on('error', (e) => setUpdate({ state: 'error', message: e.message }))
  }
  autoUpdater.setFeedURL(feed)
  setUpdate({ state: 'checking' })
  try {
    await autoUpdater.checkForUpdates()
  } catch (e) {
    setUpdate({ state: 'error', message: (e as Error).message })
  }
  return updateStatus
}
ipcMain.handle('update:status', () => updateStatus)
ipcMain.handle('update:check', () => checkUpdates())
ipcMain.handle('update:install', async () => {
  if (updateStatus.state !== 'ready') return
  await Promise.all(BrowserWindow.getAllWindows().map(flush))
  quitting = true // windows close without the save handshake: it just ran
  autoUpdater.quitAndInstall()
})

// ---------- export to PDF ----------

const PAGE_SIZES = ['A3', 'A4', 'A5', 'Legal', 'Letter', 'Tabloid'] as const
const MARGINS = { default: 0.4, small: 0.2, none: 0 } // inches
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** Renders the note's HTML (already sanitised by the window) in a hidden window without scripts and saves it as PDF. */
ipcMain.handle('pdf:export', async (e, req: PdfRequest) => {
  if (!req || typeof req.html !== 'string' || typeof req.css !== 'string' || typeof req.title !== 'string' || req.html.length + req.css.length > 50e6) throw new Error('Bad export')
  const o = req.options ?? {}
  const pageSize = PAGE_SIZES.includes(o.pageSize as never) ? o.pageSize : 'A4'
  const margin = MARGINS[o.margins as keyof typeof MARGINS] ?? MARGINS.default
  const scale = typeof o.scale === 'number' && o.scale >= 0.1 && o.scale <= 2 ? o.scale : 1
  const name = req.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'Заметка'
  const parent = BrowserWindow.fromWebContents(e.sender)!
  const { canceled, filePath } = await dialog.showSaveDialog(parent, { defaultPath: join(app.getPath('documents'), `${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] })
  if (canceled || !filePath) return null
  const page = `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>${escapeHtml(req.title)}</title><style>${req.css.replace(/<\/style/gi, '<\\/style')}</style>
<style>html,body{height:auto!important;overflow:visible!important;background:#fff!important;margin:0}.markdown-body{max-width:none!important;padding:0!important}</style></head>
<body><div class="markdown-body">${o.showTitle ? `<h1>${escapeHtml(req.title)}</h1>` : ''}${req.html}</div></body></html>`
  const tmp = join(app.getPath('temp'), `bedrock-pdf-${randomUUID()}.html`)
  const pdf = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } })
  pdf.webContents.on('will-navigate', (ev) => ev.preventDefault())
  pdf.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    await writeFile(tmp, page)
    await pdf.loadFile(tmp)
    await new Promise((r) => setTimeout(r, 300)) // web fonts
    const data = await pdf.webContents.printToPDF({
      pageSize,
      landscape: o.landscape === true,
      scale,
      printBackground: true,
      generateDocumentOutline: true,
      margins: { top: margin, bottom: margin, left: margin, right: margin },
    })
    await writeFile(filePath, data)
    return filePath
  } finally {
    pdf.destroy()
    void rm(tmp, { force: true })
  }
})

// ---------- windows ----------

const TITLEBAR_HEIGHT = 34
const HEX = /^#[0-9a-f]{6}$/i
function overlayColours(dark: boolean, colors?: { color?: unknown; symbolColor?: unknown }) {
  const base = dark ? { color: '#18242a', symbolColor: '#9ea9ae' } : { color: '#eef2f4', symbolColor: '#5d6b72' }
  return {
    color: typeof colors?.color === 'string' && HEX.test(colors.color) ? colors.color : base.color,
    symbolColor: typeof colors?.symbolColor === 'string' && HEX.test(colors.symbolColor) ? colors.symbolColor : base.symbolColor,
    height: TITLEBAR_HEIGHT,
  }
}

const isWeb = (url: string) => /^https?:\/\//i.test(url)

function setZoom(contents: WebContents, level: number) {
  stored.prefs = cleanPrefs({ zoom: level }, stored.prefs)
  contents.setZoomLevel(stored.prefs.zoom) // Chromium shares it with our other windows (same origin)
  void saveStored()
}

/** A window of the app: the main one, a pop-out (`popout` = view JSON) or one file outside the vault (`file` = absolute path). */
function createWindow(opts: { popout?: string; file?: string } = {}): BrowserWindow {
  const w = new BrowserWindow({
    width: opts.popout || opts.file ? 900 : 1200,
    height: 800,
    minWidth: 480,
    minHeight: 360,
    show: false,
    title: opts.file ? basename(opts.file) : 'Bedrock',
    // Our own title bar. Windows draws its caption buttons over it in our colours (that keeps Snap Layouts on hover);
    // macOS keeps its traffic lights; Linux gets the buttons the page draws.
    ...(process.platform === 'linux'
      ? { frame: false }
      : { titleBarStyle: process.platform === 'darwin' ? ('hiddenInset' as const) : ('hidden' as const) }),
    ...(process.platform === 'win32' ? { titleBarOverlay: overlayColours(nativeTheme.shouldUseDarkColors) } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#131d22' : '#f7f9fa', // no white/black flash before the page paints
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      plugins: true, // the built-in PDF viewer
      spellcheck: true,
      webviewTag: true, // the web viewer; locked down in 'will-attach-webview' below
    },
  })
  const contents = w.webContents
  const id = contents.id
  if (!opts.popout && !opts.file) win = w
  if (opts.popout) popouts.add(id)
  if (opts.file) outsideFiles.set(id, opts.file)

  w.on('ready-to-show', () => w.show())
  const sendMaximized = () => !w.isDestroyed() && contents.send('window:maximized', w.isMaximized())
  w.on('maximize', sendMaximized)
  w.on('unmaximize', sendMaximized)
  contents.on('did-finish-load', () => contents.setZoomLevel(stored.prefs.zoom))
  contents.setWindowOpenHandler(({ url }) => {
    if (isWeb(url)) {
      if (stored.prefs.linksInViewer) contents.send('webviewer:open', url)
      else void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  contents.on('will-navigate', (e) => e.preventDefault())
  // <webview> gets no preload or Node, its own cookie jar, and only web pages.
  contents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true })
    params.partition = 'persist:webviewer'
    if (!isWeb(params.src) && params.src !== 'about:blank') e.preventDefault()
  })
  // No 'zoom-changed' handler: Ctrl+wheel must not zoom the window (Electron applies nothing unhandled); the canvas zooms itself.
  // Editor & spellcheck context menu (Obsidian-style: spelling suggestions + Cut/Copy/Paste + Format + Insert).
  contents.on('context-menu', (_e, p) => {
    const en = stored.prefs.lang === 'en'
    const items: Electron.MenuItemConstructorOptions[] = []
    if (p.misspelledWord) {
      const fixes = p.dictionarySuggestions.slice(0, 6).map((s) => ({ label: s, click: () => contents.replaceMisspelling(s) }))
      items.push(
        ...(fixes.length ? fixes : [{ label: en ? 'No suggestions' : 'Нет вариантов', enabled: false }]),
        { label: en ? 'Add to dictionary' : 'Добавить в словарь', click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) },
        { type: 'separator' },
      )
    }
    if (p.isEditable) {
      const send = (action: string) => () => contents.send('editor:context-action', action)
      items.push(
        { label: en ? 'Cut' : 'Вырезать', role: 'cut', enabled: p.editFlags.canCut },
        { label: en ? 'Copy' : 'Копировать', role: 'copy', enabled: p.editFlags.canCopy },
        { label: en ? 'Paste' : 'Вставить', role: 'paste', enabled: p.editFlags.canPaste },
        { label: en ? 'Paste as plain text' : 'Вставить без форматирования', role: 'pasteAndMatchStyle', enabled: p.editFlags.canPaste },
        { type: 'separator' },
        {
          label: en ? 'Format' : 'Формат',
          submenu: [
            { label: en ? 'Bold' : 'Жирный', click: send('bold') },
            { label: en ? 'Italic' : 'Курсив', click: send('italic') },
            { label: en ? 'Strikethrough' : 'Зачёркнутый', click: send('strike') },
            { label: en ? 'Highlight' : 'Выделение', click: send('highlight') },
            { label: en ? 'Code' : 'Код', click: send('code') },
            { label: en ? 'Underline' : 'Подчёркнутый', click: send('underline') },
          ],
        },
        {
          label: en ? 'Insert' : 'Вставить…',
          submenu: [
            { label: en ? 'Internal link' : 'Внутреннюю ссылку', click: send('link') },
            { label: en ? 'Callout' : 'Callout', click: send('callout') },
            { label: en ? 'Table' : 'Таблица', click: send('table') },
            { label: en ? 'Property' : 'Свойство', click: send('property') },
          ],
        },
      )
    } else if (p.selectionText.trim()) {
      items.push({ label: en ? 'Copy' : 'Копировать', role: 'copy' })
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w })
  })

  // The menu bar is gone, so its shortcuts live here.
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const mod = input.control || input.meta
    if (input.key === 'F12' || (mod && input.shift && input.code === 'KeyI')) contents.toggleDevTools()
    else if (mod && !input.shift && input.code === 'KeyR') contents.reloadIgnoringCache() // after a rebuild, the new code
    else if (mod && (input.code === 'Equal' || input.code === 'NumpadAdd')) setZoom(contents, contents.getZoomLevel() + 0.5)
    else if (mod && (input.code === 'Minus' || input.code === 'NumpadSubtract')) setZoom(contents, contents.getZoomLevel() - 0.5)
    else if (mod && (input.code === 'Digit0' || input.code === 'Numpad0')) setZoom(contents, 0)
    else return
    event.preventDefault()
  })

  // Give the window a moment to save/flush pending edits before it goes away.
  let closing = false
  w.on('close', (e) => {
    if (closing || quitting || (!config && !opts.file)) return
    e.preventDefault()
    closing = true
    void flush(w).then(() => !w.isDestroyed() && w.destroy())
  })
  w.on('closed', () => {
    if (win === w) win = null
    popouts.delete(id)
    outsideFiles.delete(id)
    loadedGeneration.delete(id)
  })

  const hash = opts.popout ? `popout=${encodeURIComponent(opts.popout)}` : opts.file ? `file=${encodeURIComponent(opts.file)}` : ''
  if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}${hash ? `#${hash}` : ''}`)
  else void w.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : undefined)
  return w
}

/** The main window, created when only pop-outs or file windows are open. */
function mainWindow(): BrowserWindow {
  const w = win ?? createWindow()
  if (w.isMinimized()) w.restore()
  w.focus()
  return w
}

const senderWindow = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender)

ipcMain.on('app:closed', (e) => {
  const done = flushing.get(e.sender.id)
  if (done) done()
  else senderWindow(e)?.destroy()
})
// Mirror live Yjs edits across windows of the same vault (keeps pop-out edits synced offline so the main window persists them).
ipcMain.on('vault:local-sync', (e, docId: string, update: Uint8Array) => {
  if (loadedGeneration.get(e.sender.id) !== generation) return
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.webContents.id !== e.sender.id && loadedGeneration.get(w.webContents.id) === generation) {
      w.webContents.send('vault:local-sync', docId, update)
    }
  }
})
ipcMain.on('window:theme', (e, theme, colors) => {
  if (theme === 'dark' || theme === 'light') {
    windowTheme = theme
    if (process.platform === 'win32') senderWindow(e)?.setTitleBarOverlay(overlayColours(theme === 'dark', colors))
  }
})
ipcMain.on('window:minimize', (e) => senderWindow(e)?.minimize())
ipcMain.on('window:toggle-maximize', (e) => {
  const w = senderWindow(e)
  if (w?.isMaximized()) w.unmaximize()
  else w?.maximize()
})
ipcMain.on('window:close', (e) => senderWindow(e)?.close()) // goes through the save-before-close handshake
ipcMain.handle('window:is-maximized', (e) => senderWindow(e)?.isMaximized() ?? false)

/** Opens a view (the window's own JSON, e.g. {kind:'note',id}) in a separate window. */
ipcMain.handle('window:open', (_e, view) => {
  if (typeof view !== 'string' || view.length > 100_000) throw new Error('Bad view')
  JSON.parse(view) // must be JSON; the pop-out validates the view itself
  createWindow({ popout: view })
})

/** x-callback-url: the program that sent a bedrock:// link gets its answer (the window asks the person first for non-web ones). */
ipcMain.handle('shell:open-callback', (_e, url) => {
  if (typeof url !== 'string' || url.length > 8192 || !/^[a-z][a-z0-9+.-]*:/i.test(url) || /^(file|javascript|data|vbscript|ms-msdt|search-ms|search|ms-officecmd|ms-word|ms-excel|ms-powerpoint):/i.test(url)) throw new Error('Refused callback')
  return shell.openExternal(url)
})

/** A web page in the system browser (whatever "open links in the built-in browser" says). */
ipcMain.handle('shell:open-url', (_e, url) => {
  if (typeof url !== 'string' || !isWeb(url)) throw new Error('Not a web address')
  return shell.openExternal(url)
})

/** The single file a file window edits. */
ipcMain.handle('outside:read', async (e) => {
  const file = outsideFiles.get(e.sender.id)
  if (!file) throw new Error('Not a file window')
  return readFile(file, 'utf8').catch((err) => (isMissing(err) ? null : Promise.reject(err)))
})
ipcMain.handle('outside:write', (e, text) => {
  const file = outsideFiles.get(e.sender.id)
  if (!file || typeof text !== 'string') throw new Error('Not a file window')
  return writeAtomic(file, text)
})

// ---------- bedrock:// links and files opened from the OS ----------

const pendingUris: string[] = []
/** Queues a bedrock:// link for the main window; switches vault first when the link names another known vault. */
function deliverUri(url: string) {
  if (url.length > 20_000) return
  pendingUris.push(url)
  let wanted: string | null = null
  try {
    wanted = new URL(url).searchParams.get('vault')
  } catch {
    return void pendingUris.pop()
  }
  const target = wanted ? stored.vaults.find((v) => v.vaultId === wanted || v.label === wanted) : undefined
  if (target && target.id !== stored.active) return void switchVault(target.id) // the reloaded window takes the link
  mainWindow().webContents.send('uri:pending')
}
ipcMain.handle('uri:take', (e) => (e.sender === win?.webContents ? pendingUris.splice(0) : []))

/** A Markdown file opened from Explorer: in the vault it opens there, otherwise in its own window. */
async function openPath(file: string) {
  const abs = resolve(file)
  if (!/\.(md|markdown)$/i.test(abs) || !(await stat(abs).then((s) => s.isFile(), () => false))) return
  if (config) {
    const rel = relative(resolve(config.vaultPath), abs)
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return deliverUri(`bedrock://open?file=${encodeURIComponent(rel.split(sep).join('/'))}`)
  }
  const open = [...outsideFiles].find(([, path]) => path === abs)
  const existing = open && BrowserWindow.getAllWindows().find((w) => w.webContents.id === open[0])
  if (existing) existing.focus()
  else createWindow({ file: abs })
}

/** Command line of a launch (ours or a second instance): a bedrock:// link or a .md path. Returns whether it had one. */
function handleArgs(argv: string[]): boolean {
  const uri = argv.find((a) => a.startsWith('bedrock:'))
  if (uri) return deliverUri(uri), true
  const file = argv.slice(1).find((a) => /\.(md|markdown)$/i.test(a))
  if (file) return void openPath(file), true
  return false
}

if (process.defaultApp) {
  // Development: Windows must start electron.exe with our app folder.
  if (process.argv[1]) app.setAsDefaultProtocolClient('bedrock', process.execPath, [resolve(process.argv[1])])
} else app.setAsDefaultProtocolClient('bedrock')

if (!app.requestSingleInstanceLock()) app.quit() // per userData, so BEDROCK_PROFILE instances still run side by side
else {
  app.on('second-instance', (_e, argv) => {
    if (!handleArgs(argv)) mainWindow()
  })
  // macOS sends links and files as events (possibly before 'ready').
  const early: (() => void)[] = []
  app.on('open-url', (e, url) => {
    e.preventDefault()
    if (app.isReady()) deliverUri(url)
    else early.push(() => deliverUri(url))
  })
  app.on('open-file', (e, path) => {
    e.preventDefault()
    if (app.isReady()) void openPath(path)
    else early.push(() => void openPath(path))
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null) // no File/Edit/View bar (Alt no longer shows one); copy/paste/undo still work in the page
    await loadConfig()
    applySpellcheck()
    // Attachments shown in the window: bedrock-file://vault/<path>, only files the vault syncs.
    protocol.handle('bedrock-file', async (req) => {
      try {
        const rel = decodeURIComponent(new URL(req.url).pathname.slice(1))
        const res = await net.fetch(pathToFileURL(vaultFile(rel)).toString())
        const headers = new Headers(res.headers)
        headers.set('Access-Control-Allow-Origin', '*')
        return new Response(res.body, { status: res.status, headers })
      } catch {
        return new Response('Not found', { status: 404 })
      }
    })
    // The key or Google token goes only to our sync server, as a header on the WebSocket handshake (never in the URL).
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://*/*', 'wss://*/*', 'http://*/*', 'https://*/*'] }, (details, callback) => {
      if (!isServer(details.url)) return callback({ requestHeaders: details.requestHeaders })
      void bearer().then((token) => {
        if (token) details.requestHeaders.Authorization = `Bearer ${token}`
        callback({ requestHeaders: details.requestHeaders })
      })
    })
    const sockets = { urls: ['ws://*/*', 'wss://*/*'] }
    session.defaultSession.webRequest.onErrorOccurred(sockets, (d) => {
      if (!isServer(d.url) || d.error === 'net::ERR_ABORTED' || ++socketFailures < SWITCH_AFTER) return
      socketFailures = 0
      serverDirect = !serverDirect // that route fails too: try the other one
      void routeServer()
    })
    session.defaultSession.webRequest.onCompleted(sockets, (d) => {
      if (isServer(d.url)) socketFailures = 0
    })
    void routeServer()
    watchIdle()
    // Web viewer pages: no camera, microphone, notifications etc.
    session.fromPartition('persist:webviewer').setPermissionRequestHandler((_wc, _perm, allow) => allow(false))
    // Web viewer ad blocking: requests to well-known ad and tracking hosts are cancelled.
    // shortcut: a fixed host list, not EasyList filters; load a filter list if pages still show ads
    session.fromPartition('persist:webviewer').webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      let host = ''
      try {
        host = new URL(details.url).hostname
      } catch {
        // not a URL we can read: let it through
      }
      callback({ cancel: details.resourceType !== 'mainFrame' && AD_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) })
    })
    startWatching()
    // A .md double-clicked outside the vault opens just that file; anything else shows the main window.
    const startFile = process.argv.slice(1).find((a) => /\.(md|markdown)$/i.test(a))
    if (!startFile || process.argv.some((a) => a.startsWith('bedrock:'))) createWindow()
    handleArgs(process.argv)
    for (const run of early) run()
    if (app.isPackaged && resolveUpdateFeed(stored.prefs)) setTimeout(() => void checkUpdates(), 5000)
  })
}

// Pages inside <webview>: links that open a new window load in the same viewer; only web addresses.
app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return
  contents.setWindowOpenHandler(({ url }) => {
    if (isWeb(url)) void contents.loadURL(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (e, url) => {
    if (!isWeb(url)) e.preventDefault()
  })
})

app.on('window-all-closed', () => app.quit())
