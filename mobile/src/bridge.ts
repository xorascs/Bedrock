// window.bedrock for Android: what the desktop's preload (app/src/preload/index.ts) gives the renderer, built on Capacitor.
// Files: files.ts; settings and secrets: store.ts; server and sign-in: net.ts.
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { Network } from '@capacitor/network'
import { cleanPrefs, newVaultId, type StoredVault } from '../../app/src/main/config.ts'
import type { AdminGithubStatus, Api, BackgroundSyncStatus, Config, QuickCaptureItem, SharedContent, VaultExportResult, VaultImportResult, VaultInfo } from '../../app/src/preload/index.ts'
import { deleteVault, obsidianFiles, openVault, setAllTypes, vaultFiles, vaultState } from './files'
import * as net from './net'
import { activeVault, loadStored, readKey, saveStored, stored, writeKey } from './store'

/** What the setup screen shows as the vault's folder: on a phone the vault lives in the app's own storage. */
const APP_FOLDER = 'Память приложения'
const DEFAULT_SERVER = (import.meta.env.VITE_DEFAULT_SERVER as string | undefined)?.trim() || ''
const ID = /^[\w-]{1,64}$/
const KEY = /^[\w-]{20,200}$/
const noop = (): undefined => undefined

const ShareIntent = registerPlugin<{
  takePending(): Promise<{ share: SharedContent | null }>
  clearCache(): Promise<void>
  addListener(event: 'shareReceived', cb: (share: SharedContent) => void): Promise<{ remove(): Promise<void> }>
}>('ShareIntent')

const VaultTransfer = registerPlugin<{
  exportVault(opts: { vaultId: string }): Promise<VaultExportResult>
  importVault(opts: { vaultId: string; allFileTypes: boolean }): Promise<VaultImportResult>
}>('VaultTransfer')

const QuickCapture = registerPlugin<{
  takePending(): Promise<{ items: QuickCaptureItem[] }>
  configureSync(opts: {
    localVaultId?: string
    serverUrl?: string
    vaultId?: string
    userName?: string
    inboxPath?: string
    dailyFolder?: string
    dailyFormat?: string
    intervalMinutes?: number
    wifiOnly?: boolean
  }): Promise<BackgroundSyncStatus>
  getSyncStatus(): Promise<BackgroundSyncStatus>
  syncNow(): Promise<void>
}>('QuickCapture')

/** Subscribes to an app event (pause, resume, appUrlOpen); returns the unsubscribe function. */
function listen(event: 'pause' | 'resume', callback: () => void): () => undefined {
  const handle = event === 'pause' ? App.addListener('pause', callback) : App.addListener('resume', callback)
  return () => void handle.then((h) => h.remove())
}

/** The setup form's answer, as the desktop's validConfig checks it (the folder is the app's own here). */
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

async function vaultInfo(v: StoredVault): Promise<VaultInfo> {
  return { id: v.id, label: v.label, vaultPath: APP_FOLDER, serverUrl: v.serverUrl, vaultId: v.vaultId, userName: v.userName, hasAccessKey: !!(await readKey(v)), active: v.id === stored.active }
}

async function switchTo(id: string | null) {
  stored.active = id
  await saveStored()
  location.reload()
}

export async function createBridge(): Promise<Api> {
  await loadStored()
  await net.loadKey()
  const active = activeVault()
  if (active) await openVault(active.id)
  if (active) await net.allowHomeNetwork(active.serverUrl)

  return {
    platform: 'android',
    socketUrl: net.socketUrl,
    autoDownload: async () => {
      const mode = stored.prefs.attachments ?? 'wifi'
      return mode === 'all' || (mode === 'wifi' && (await Network.getStatus()).connectionType === 'wifi')
    },
    getConfig: async () => {
      const v = activeVault()
      if (!v) return null
      return { vaultPath: APP_FOLDER, serverUrl: v.serverUrl, vaultId: v.vaultId, userName: v.userName, hasAccessKey: net.hasKey(), needsSignIn: !net.hasKey() && !stored.account && net.googleAvailable && !net.isLocal(v.serverUrl) }
    },
    setConfig: async (next) => {
      const problem = problemWith(next)
      if (problem) return problem
      let v = activeVault()
      if (!v) {
        v = { id: newVaultId(stored.vaults), label: next.vaultId, vaultPath: APP_FOLDER, serverUrl: '', vaultId: '', userName: '' }
        stored.vaults.push(v)
        stored.active = v.id
      }
      Object.assign(v, { vaultPath: APP_FOLDER, serverUrl: next.serverUrl.trim(), vaultId: next.vaultId, userName: next.userName.trim() })
      if (next.accessKey?.trim()) await writeKey(v, next.accessKey.trim()) // empty field keeps the saved key
      else if (next.forgetKey) await writeKey(v, null) // sign in with Google instead
      await saveStored()
      return null
    },
    pickFolder: async () => APP_FOLDER,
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
      available: net.googleAvailable,
      account: stored.account ? { email: stored.account.email, name: stored.account.name, ...(stored.account.picture ? { picture: stored.account.picture } : {}) } : null,
    }),
    signIn: async () => {
      if (!net.googleAvailable) return 'Вход через Google не настроен в этой сборке'
      try {
        const { email, name, picture } = net.jwtClaims(await net.googleSignIn(false))
        // the refresh token stays with Google Play services; any non-empty value, or migrate() drops the account
        stored.account = { email, name, ...(picture ? { picture } : {}), refresh: 'google-play', lastActive: Date.now() }
        // On Android storage is always app-private: auto-create the vault on first sign-in instead of asking for a folder.
        if (!activeVault() && DEFAULT_SERVER) {
          const v: StoredVault = { id: newVaultId(stored.vaults), label: 'main', vaultPath: APP_FOLDER, serverUrl: DEFAULT_SERVER, vaultId: 'main', userName: name || email }
          stored.vaults.push(v)
          stored.active = v.id
        }
        await saveStored()
        location.reload()
        return null
      } catch (e) {
        return (e as Error).message
      }
    },
    signOut: async () => {
      await net.googleSignOut()
      stored.account = null
      await saveStored()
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

    listVaults: async () => Promise.all(stored.vaults.map(vaultInfo)),
    addVault: async (next) => {
      const problem = problemWith(next)
      if (problem) return problem
      const v: StoredVault = { id: newVaultId(stored.vaults), label: '', vaultPath: APP_FOLDER, serverUrl: next.serverUrl.trim(), vaultId: next.vaultId, userName: next.userName.trim() }
      v.label = (typeof next.label === 'string' && next.label.trim().slice(0, 100)) || v.vaultId
      stored.vaults.push(v)
      if (next.accessKey?.trim()) await writeKey(v, next.accessKey.trim())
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
      const v = stored.vaults.find((x) => x.id === id)
      if (!v) return
      stored.vaults = stored.vaults.filter((x) => x.id !== id)
      await writeKey(v, null)
      await deleteVault(id)
      if (stored.active === id) await switchTo(stored.vaults[0]?.id ?? null)
      else await saveStored()
    },
    switchVault: async (id) => {
      if (id !== stored.active && stored.vaults.some((v) => v.id === id)) await switchTo(id)
    },

    list: vaultFiles.list,
    setAllFileTypes: async (on) => setAllTypes(on),
    read: vaultFiles.read,
    write: vaultFiles.write,
    readBytes: vaultFiles.readBytes,
    writeBytes: vaultFiles.writeBytes,
    stats: vaultFiles.stats,
    fileInfo: vaultFiles.fileInfo,
    uploadBlob: net.uploadBlob,
    createOnce: net.createOnce,
    history: net.history,
    downloadBlob: net.downloadBlob,
    rename: vaultFiles.rename,
    trash: vaultFiles.trash,
    reveal: async () => {},
    openExternal: async () => {
      throw new Error('Открывать файлы в других приложениях пока нельзя')
    },
    onChanged: () => noop, // nothing else writes the app's private files
    fileUrl: vaultFiles.url,

    obsidian: { ...obsidianFiles, onChanged: () => noop, request: net.pluginRequest },

    readState: vaultState.read,
    writeState: vaultState.write,
    deleteState: vaultState.delete,
    sendLocalUpdate: noop, // one window
    onLocalUpdate: () => noop,

    // Android may stop a backgrounded app at any time: going to the background is when the vault saves and goes quiet
    onClosing: (callback) => listen('pause', callback),
    closeNow: noop,
    onResume: (callback) => listen('resume', callback),
    onBackButton: (callback) => {
      const handle = App.addListener('backButton', callback)
      return () => void handle.then((h) => h.remove())
    },
    minimizeApp: () => void App.minimizeApp().catch(() => {}),
    onShare: (callback) => {
      void ShareIntent.takePending().then((r) => r?.share && callback(r.share)).catch(() => {})
      const handle = ShareIntent.addListener('shareReceived', callback)
      return () => void handle.then((h) => h.remove())
    },
    readSharedFile: async (uri) => {
      try {
        const res = await fetch(Capacitor.convertFileSrc(uri))
        return res.ok ? new Uint8Array(await res.arrayBuffer()) : null
      } catch {
        return null
      }
    },
    clearShareCache: async () => void (await ShareIntent.clearCache().catch(() => {})),
    exportVault: async () => {
      const v = activeVault()
      if (!v) return { cancelled: true, exported: 0, skipped: 0 }
      return VaultTransfer.exportVault({ vaultId: v.id })
    },
    importVault: async (allFileTypes = false) => {
      const v = activeVault()
      if (!v) return { cancelled: true, imported: 0, obsidian: 0, skipped: 0 }
      return VaultTransfer.importVault({ vaultId: v.id, allFileTypes })
    },
    takeQuickCaptures: async () => {
      try {
        const res = await QuickCapture.takePending()
        return Array.isArray(res?.items) ? res.items : []
      } catch {
        return []
      }
    },
    configureBackgroundSync: async (cfg) => {
      const v = activeVault()
      return QuickCapture.configureSync({
        ...(v ? { localVaultId: v.id, serverUrl: v.serverUrl, vaultId: v.vaultId, userName: v.userName } : {}),
        ...cfg,
      })
    },
    getBackgroundSyncStatus: async () => QuickCapture.getSyncStatus(),
    triggerBackgroundSync: async () => void (await QuickCapture.syncNow().catch(() => {})),

    reload: async () => location.reload(),
    getPrefs: async () => ({ ...stored.prefs, languages: [] }),
    setPrefs: async (patch) => {
      stored.prefs = cleanPrefs(patch, stored.prefs, [])
      await saveStored()
      return { ...stored.prefs, languages: [] }
    },

    // updates come from Google Play (or a new APK); no PDF printer, pop-out windows or outside files on a phone
    getUpdateStatus: async () => ({ state: 'off' }),
    checkUpdates: async () => ({ state: 'off' }),
    installUpdate: async () => {},
    onUpdate: () => noop,
    exportPdf: async () => null,
    openWindow: async () => {},
    readOutside: async () => null,
    writeOutside: async () => {},

    onOpenUri: (callback) => {
      void App.getLaunchUrl().then((launch) => launch?.url.startsWith('bedrock:') && callback(launch.url))
      const handle = App.addListener('appUrlOpen', (e) => e.url.startsWith('bedrock:') && callback(e.url))
      return () => void handle.then((h) => h.remove())
    },
    onOpenWebLink: () => noop,
    onEditorAction: () => noop,
    openInBrowser: async (url) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('Not a web address')
      await Browser.open({ url })
    },
    openCallback: async () => {
      throw new Error('Ответ другой программе с телефона пока не отправляется')
    },

    setTheme: (theme) => void SystemBars.setStyle({ style: theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {}),
    minimize: noop,
    toggleMaximize: noop,
    close: noop,
    isMaximized: async () => false,
    onMaximized: () => noop,
  }
}
