// window.bedrock for browsers (Zero-install Web App):
// - Local Yjs BDRST delta snapshots & metadata in IndexedDB (idb.ts)
// - On-demand attachments (`autoDownload = false`) cached in Cache API (blobs.ts)
// - Auto-pause WebSocket after 5 min in hidden tab via visibilitychange (lifecycle.ts)
// - Zero secrets in localStorage; full IndexedDB + Cache API wipe on sign-out and idleDays expiry (auth.ts)
import { cleanPrefs, DEFAULT_PREFS, migrate, newVaultId, type Stored, type StoredVault } from '../../app/src/main/config.ts'
import type { AdminGithubStatus, Api, Config, VaultInfo } from '../../app/src/preload/index.ts'
import { consumeGoogleRedirectHash, createSessionSecrets, createWebNet, googleAvailable, isLocalServer, startGoogleRedirectSignIn } from './auth.ts'
import { createBlobCache } from './blobs.ts'
import { createIndexedDbBackend, createVaultStore, isIdleExpired, sha256Hex, wipeAllBrowserData } from './idb.ts'
import { createVisibilityPauser } from './lifecycle.ts'

const WEB_FOLDER = 'Память браузера (IndexedDB)'
const DEFAULT_SERVER = ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_DEFAULT_SERVER ?? '').trim()
const ID = /^[\w-]{1,64}$/
const KEY = /^[\w-]{20,200}$/
const noop = (): undefined => undefined

function problemWith(next: Config): string | null {
  if (!next || typeof next !== 'object') return 'Нет настроек'
  for (const key of ['serverUrl', 'vaultId', 'userName'] as const) {
    if (typeof next[key] !== 'string' || !next[key].trim()) return `Не заполнено поле ${key}`
  }
  if (!ID.test(next.vaultId)) return 'Имя хранилища: латиница, цифры, «-» и «_», до 64 символов'
  try {
    if (!/^(http|ws)s?:$/.test(new URL(next.serverUrl).protocol)) return 'Адрес сервера должен начинаться с http(s):// или ws(s)://'
  } catch {
    return 'Неверный адрес сервера'
  }
  if (next.accessKey && !KEY.test(next.accessKey.trim())) return 'Ключ доступа выглядит неверно: скопируйте его целиком'
  return null
}

export async function createWebBridge(): Promise<Api> {
  const kv = createIndexedDbBackend()
  const store = createVaultStore(kv)
  const blobs = createBlobCache()
  const secrets = createSessionSecrets()

  let stored: Stored = { vaults: [], active: null, prefs: { ...DEFAULT_PREFS }, account: null }
  const rawStored = await kv.get<unknown>('meta', 'stored').catch(() => undefined)
  if (rawStored) stored = migrate(rawStored)
  // Strip any legacy/accidental refresh field — browsers never persist refresh tokens.
  const lastActive = await kv.get<number>('meta', 'lastActive').catch(() => undefined)
  if (isIdleExpired(lastActive ?? stored.account?.lastActive, stored.prefs.idleDays)) {
    await wipeAllBrowserData(kv)
    secrets.clearAll()
    stored = { vaults: [], active: null, prefs: { ...DEFAULT_PREFS }, account: null }
  }

  const saveStored = async () => {
    const cleanAccount = stored.account ? { ...stored.account, refresh: 'web-session', lastActive: Date.now() } : null
    await kv.set('meta', 'stored', { ...stored, account: cleanAccount })
    await kv.set('meta', 'lastActive', Date.now())
  }
  const activeVault = (): StoredVault | null => stored.vaults.find((v) => v.id === stored.active) ?? stored.vaults[0] ?? null

  // Complete direct Google OAuth redirect (`#id_token=...`) before mounting the app and scrub the hash from the URL bar.
  if (typeof location !== 'undefined' && location.hash) {
    const authRes = consumeGoogleRedirectHash(location.hash)
    if (authRes) {
      history.replaceState(null, '', location.pathname + location.search)
      if (authRes.ok) {
        secrets.setGoogleToken({ token: authRes.token, exp: authRes.claims.exp })
        stored.account = {
          email: authRes.claims.email,
          name: authRes.claims.name,
          ...(authRes.claims.picture ? { picture: authRes.claims.picture } : {}),
          refresh: 'web-session',
          lastActive: Date.now(),
        }
        if (!activeVault() && DEFAULT_SERVER) {
          const v: StoredVault = { id: newVaultId(stored.vaults), label: 'main', vaultPath: WEB_FOLDER, serverUrl: DEFAULT_SERVER, vaultId: 'main', userName: authRes.claims.name || authRes.claims.email }
          stored.vaults.push(v)
          stored.active = v.id
        }
        await saveStored()
      }
    }
  }

  const active = activeVault()
  if (active) {
    store.open(active.id)
    blobs.open(active.id)
    await kv.set('meta', 'lastActive', Date.now()).catch(() => {})
  }

  const net = createWebNet({
    activeVault,
    hasAccount: () => !!stored.account,
    accountEmail: () => stored.account?.email ?? null,
    secrets,
    store,
    blobs,
  })

  // Visibility auto-pause + pagehide flush: lets Cloudflare DO hibernate when the tab sits idle in background.
  const closingListeners = new Set<() => void>()
  const resumeListeners = new Set<() => void>()
  const fireClosing = () => closingListeners.forEach((cb) => cb())
  const fireResume = () => resumeListeners.forEach((cb) => cb())
  const pauser = createVisibilityPauser({ onPause: fireClosing, onResume: fireResume })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => pauser.onVisibilityChange(document.hidden))
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', fireClosing)
  }

  const vaultInfo = (v: StoredVault): VaultInfo => ({
    id: v.id,
    label: v.label,
    vaultPath: WEB_FOLDER,
    serverUrl: v.serverUrl,
    vaultId: v.vaultId,
    userName: v.userName,
    hasAccessKey: !!secrets.getKey(v.id),
    active: v.id === stored.active,
  })

  const switchTo = async (id: string | null) => {
    stored.active = id
    await saveStored()
    location.reload()
  }

  return {
    platform: 'web',
    socketUrl: net.socketUrl,
    // Strictly on-demand in browsers (protects Cloudflare Free DO read budget & device storage)
    autoDownload: async () => false,
    getConfig: async () => {
      const v = activeVault()
      if (!v) return null
      const hasKey = net.hasKey()
      const hasToken = !!secrets.getGoogleToken()
      const needsSignIn = !hasKey && !isLocalServer(v.serverUrl) && (!stored.account || (!hasToken && !googleAvailable))
      return { vaultPath: WEB_FOLDER, serverUrl: v.serverUrl, vaultId: v.vaultId, userName: v.userName, hasAccessKey: hasKey, needsSignIn }
    },
    setConfig: async (next) => {
      const problem = problemWith(next)
      if (problem) return problem
      let v = activeVault()
      if (!v) {
        v = { id: newVaultId(stored.vaults), label: next.vaultId, vaultPath: WEB_FOLDER, serverUrl: '', vaultId: '', userName: '' }
        stored.vaults.push(v)
        stored.active = v.id
      }
      Object.assign(v, { vaultPath: WEB_FOLDER, serverUrl: next.serverUrl.trim(), vaultId: next.vaultId, userName: next.userName.trim() })
      if (next.accessKey?.trim()) secrets.setKey(v.id, next.accessKey.trim())
      else if (next.forgetKey) secrets.setKey(v.id, null)
      await saveStored()
      return null
    },
    pickFolder: async () => WEB_FOLDER,
    // calc "Export to Unity" writes a desktop folder; here the menu offers copy / download instead
    unityRoot: async () => null,
    pickUnityRoot: async () => null,
    writeUnityExport: async () => {
      throw new Error('Только в десктопном приложении')
    },
    readUnityFile: async () => null,
    openUnityFile: async () => false,
    ghRequest: net.ghRequest,

    getAccount: async () => ({
      available: googleAvailable,
      account: stored.account ? { email: stored.account.email, name: stored.account.name, ...(stored.account.picture ? { picture: stored.account.picture } : {}) } : null,
    }),
    signIn: async () => {
      if (!googleAvailable) return 'Вход через Google не настроен в этой веб-сборке'
      try {
        startGoogleRedirectSignIn()
        return null
      } catch (e) {
        return (e as Error).message
      }
    },
    signOut: async () => {
      fireClosing()
      secrets.clearAll()
      try {
        ;(window as unknown as { google?: { accounts?: { id?: { disableAutoSelect?: () => void } } } }).google?.accounts?.id?.disableAutoSelect?.()
      } catch {}
      await wipeAllBrowserData(kv)
      stored = { vaults: [], active: null, prefs: { ...DEFAULT_PREFS }, account: null }
      location.reload()
    },
    checkServer: net.checkServer,
    adminListUsers: async () => {
      const r = await net.admin('/admin/users')
      return r.ok ? (r.data as { users: [] }) : r.error
    },
    adminAddUser: async (user) => {
      const r = await net.admin('/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(user) })
      return r.ok ? null : r.error
    },
    adminRemoveUser: async (email) => {
      const r = await net.admin(`/admin/users?email=${encodeURIComponent(email)}`, { method: 'DELETE' })
      return r.ok ? null : r.error
    },
    adminGetGithub: async () => {
      const r = await net.admin('/admin/github')
      return r.ok ? (r.data as AdminGithubStatus) : r.error
    },
    adminSetGithub: async (cfg) => {
      const r = await net.admin('/admin/github', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg) })
      return r.ok ? null : r.error
    },
    adminClearGithub: async () => {
      const r = await net.admin('/admin/github', { method: 'DELETE' })
      return r.ok ? null : r.error
    },
    purgeVaultOnServer: async () => {
      const v = activeVault()
      if (!v) return 'Нет хранилища'
      const r = await net.admin(`/v/${v.vaultId}`, { method: 'DELETE' })
      return r.ok ? null : r.error
    },

    listVaults: async () => stored.vaults.map(vaultInfo),
    addVault: async (next) => {
      const problem = problemWith(next)
      if (problem) return problem
      const v: StoredVault = { id: newVaultId(stored.vaults), label: '', vaultPath: WEB_FOLDER, serverUrl: next.serverUrl.trim(), vaultId: next.vaultId, userName: next.userName.trim() }
      v.label = (typeof next.label === 'string' && next.label.trim().slice(0, 100)) || v.vaultId
      stored.vaults.push(v)
      if (next.accessKey?.trim()) secrets.setKey(v.id, next.accessKey.trim())
      await switchTo(v.id)
      return null
    },
    renameVault: async (id, label) => {
      const v = stored.vaults.find((x) => x.id === id)
      if (!v || typeof label !== 'string' || !label.trim()) return
      v.label = label.trim().slice(0, 100)
      await saveStored()
    },
    removeVault: async (id) => {
      if (!stored.vaults.some((x) => x.id === id)) return
      stored.vaults = stored.vaults.filter((x) => x.id !== id)
      secrets.setKey(id, null)
      await store.deleteVault(id)
      await blobs.deleteVaultBucket(id)
      if (stored.active === id) await switchTo(stored.vaults[0]?.id ?? null)
      else await saveStored()
    },
    switchVault: async (id) => {
      if (id !== stored.active && stored.vaults.some((v) => v.id === id)) await switchTo(id)
    },

    list: store.list,
    setAllFileTypes: async (on) => store.setAllTypes(on),
    read: store.read,
    write: store.write,
    readBytes: async (path) => {
      const meta = await store.getMeta(path)
      if (!meta) return null
      if (meta.hash) return blobs.hydrate(path, meta.hash)
      if (typeof meta.text === 'string') return new TextEncoder().encode(meta.text)
      return null
    },
    writeBytes: async (path, bytes) => {
      const hash = await sha256Hex(bytes)
      await blobs.putByHash(hash, bytes, path)
      await store.putBinaryMeta(path, hash, bytes.byteLength)
    },
    stats: store.stats,
    fileInfo: async (path) => {
      const meta = await store.getMeta(path)
      if (!meta?.hash) return null
      const cached = await blobs.hydrate(path, meta.hash)
      return cached ? { hash: meta.hash, size: cached.byteLength } : null
    },
    uploadBlob: net.uploadBlob,
    createOnce: net.createOnce,
    history: net.history,
    downloadBlob: net.downloadBlob,
    rename: async (from, to) => {
      await store.rename(from, to)
      blobs.renamePath(from, to)
    },
    trash: async (path) => {
      await store.trash(path)
      blobs.removePath(path)
    },
    reveal: async () => {},
    openExternal: async () => {
      throw new Error('В веб-версии нельзя открывать файлы во внешних приложениях')
    },
    onChanged: () => noop,
    fileUrl: blobs.url,

    // .obsidian / community plugins disabled in web mode
    obsidian: {
      read: async () => null,
      write: async () => {},
      remove: async () => {},
      list: async () => null,
      onChanged: () => noop,
      request: async () => {
        throw new Error('requestUrl недоступен в веб-версии')
      },
    },

    readState: store.readState,
    writeState: store.writeState,
    deleteState: store.deleteState,
    sendLocalUpdate: noop,
    onLocalUpdate: () => noop,

    onClosing: (cb) => {
      closingListeners.add(cb)
      return () => void closingListeners.delete(cb)
    },
    closeNow: noop,
    onResume: (cb) => {
      resumeListeners.add(cb)
      return () => void resumeListeners.delete(cb)
    },
    onBackButton: () => noop,
    minimizeApp: noop,
    onShare: () => noop,
    readSharedFile: async () => null,
    clearShareCache: async () => {},
    exportVault: async () => ({ cancelled: true, exported: 0, skipped: 0 }),
    importVault: async () => ({ cancelled: true, imported: 0, obsidian: 0, skipped: 0 }),
    takeQuickCaptures: async () => [],
    configureBackgroundSync: async () => ({ intervalMinutes: 0, wifiOnly: false, inboxPath: 'Inbox.md', pending: 0, lastSyncAt: 0, lastSyncStatus: '' }),
    getBackgroundSyncStatus: async () => ({ intervalMinutes: 0, wifiOnly: false, inboxPath: 'Inbox.md', pending: 0, lastSyncAt: 0, lastSyncStatus: '' }),
    triggerBackgroundSync: async () => {},

    reload: async () => void location.reload(),
    getPrefs: async () => ({ ...stored.prefs, languages: [] }),
    setPrefs: async (patch) => {
      stored.prefs = cleanPrefs(patch, stored.prefs, [])
      await saveStored()
      return { ...stored.prefs, languages: [] }
    },

    getUpdateStatus: async () => ({ state: 'off' }),
    checkUpdates: async () => ({ state: 'off' }),
    installUpdate: async () => {},
    onUpdate: () => noop,
    exportPdf: async () => null,
    openWindow: async () => {},
    readOutside: async () => null,
    writeOutside: async () => {},
    onOpenUri: () => noop,
    onOpenWebLink: () => noop,
    onEditorAction: () => noop,
    openInBrowser: async (url) => {
      if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
    },
    openCallback: async () => {
      throw new Error('Внешние x-callback-url недоступны в веб-версии')
    },

    setTheme: (theme) => {
      const meta = document.querySelector('meta[name="theme-color"]')
      if (meta) meta.setAttribute('content', theme === 'dark' ? '#18242a' : '#eef2f4')
    },
    minimize: noop,
    toggleMaximize: noop,
    close: noop,
    isMaximized: async () => false,
    onMaximized: () => noop,
  }
}
