import { contextBridge, ipcRenderer } from 'electron'
import type { Prefs } from '../main/config.ts'

export type { Prefs }
/** `accessKey` is only sent when changing it; reading the config gives `hasAccessKey` instead. */
export type Config = { vaultPath: string; serverUrl: string; vaultId: string; userName: string; accessKey?: string; hasAccessKey?: boolean; needsSignIn?: boolean; forgetKey?: boolean }
/** The Google account of this computer; `available`: this build can sign in with Google. */
export type AccountInfo = { available: boolean; account: { email: string; name: string; picture?: string } | null }
export type AdminUser = { email: string; name: string; readOnly: boolean; vaults: string[]; source: 'secret' | 'panel' }
export type AdminGithubStatus = { hasToken: boolean; source: 'secret' | 'panel' | 'none'; allowedRepos: string; secretConfigured: boolean }
/** A vault this computer knows (Manage vaults). `label` is the name shown in the switcher. */
export type VaultInfo = { id: string; label: string; vaultPath: string; serverUrl: string; vaultId: string; userName: string; hasAccessKey: boolean; active: boolean }
export type UpdateStatus =
  | { state: 'off' | 'checking' | 'latest' }
  | { state: 'downloading'; version?: string; percent: number }
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string }
export type PdfOptions = { pageSize?: 'A3' | 'A4' | 'A5' | 'Legal' | 'Letter' | 'Tabloid'; landscape?: boolean; margins?: 'default' | 'small' | 'none'; scale?: number; showTitle?: boolean }
export type PdfRequest = { html: string; css: string; title: string; options?: PdfOptions }
export type SharedFile = { name: string; mimeType: string; uri: string; size: number }
export type SharedContent = { subject?: string; text?: string; files: SharedFile[] }
export type QuickCaptureItem = { id: string; text: string; target: 'inbox' | 'daily'; createdAt: number }
export type BackgroundSyncConfig = { intervalMinutes: number; wifiOnly: boolean; inboxPath: string }
export type BackgroundSyncStatus = BackgroundSyncConfig & { pending: number; lastSyncAt: number; lastSyncStatus: string }
export type VaultExportResult = { cancelled: boolean; exported: number; skipped: number }
export type VaultImportResult = { cancelled: boolean; imported: number; obsidian: number; skipped: number }
export type GhRequestInit = { method?: 'GET' | 'POST'; body?: string; etag?: string; binary?: boolean }
export type GhResponse = { status: number; etag?: string; contentType?: string; text?: string; bytes?: Uint8Array; error?: string }

/** Subscribes to an event from the main process; returns the unsubscribe function. */
function on<T extends unknown[]>(channel: string, callback: (...args: T) => void) {
  const listener = (_event: unknown, ...args: unknown[]) => callback(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => void ipcRenderer.off(channel, listener)
}

/** Everything the window may do with the disk. Paths are vault-relative with '/' separators; notes and attachments only. */
const api = {
  /** The sync WebSocket's address for each connect. Desktop: as it is (the main process adds the key as a header);
   *  Android adds a single-use ticket, since its WebView can't send headers on a WebSocket. */
  socketUrl: async (url: string): Promise<string> => url,
  /** Download every colleague's attachment now? Desktop: yes; a phone: per its setting (Wi-Fi only by default). */
  autoDownload: async (): Promise<boolean> => true,
  /** Call first in every window: vault IPC works only for the vault the window loaded. */
  getConfig: (): Promise<Config | null> => ipcRenderer.invoke('config:get'),
  /** Resolves to an error message, or null when saved. */
  setConfig: (config: Config): Promise<string | null> => ipcRenderer.invoke('config:set', config),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder'),
  /** The active vault's Unity project folder for calc exports (desktop only; null elsewhere or unset). */
  unityRoot: (): Promise<string | null> => ipcRenderer.invoke('unity:root'),
  pickUnityRoot: (): Promise<string | null> => ipcRenderer.invoke('unity:pick-root'),
  /** Writes a .json/.csv/.txt under the Unity folder; resolves to the absolute path written. */
  writeUnityExport: (relPath: string, content: string): Promise<string> => ipcRenderer.invoke('unity:write-export', relPath, content),
  /** Reads a file from the local Unity project folder (desktop only; null when missing or on web/mobile). */
  readUnityFile: (relPath: string, binary?: boolean): Promise<{ text?: string; bytes?: Uint8Array; size: number } | null> =>
    ipcRenderer.invoke('unity:read-file', relPath, binary),
  /** Opens a file in the default IDE or reveals it in Explorer (desktop only). */
  openUnityFile: (relPath: string, reveal?: boolean): Promise<boolean> => ipcRenderer.invoke('unity:open-file', relPath, reveal),
  /** Authenticated proxy call to /v/<vault>/gh/<endpoint> on the Bedrock Cloudflare Worker (0 DO wakeups). */
  ghRequest: (endpoint: string, init?: GhRequestInit): Promise<GhResponse> => ipcRenderer.invoke('gh:request', endpoint, init),

  getAccount: (): Promise<AccountInfo> => ipcRenderer.invoke('account:get'),
  /** Opens Google in the system browser; resolves to an error message, or null when signed in. */
  signIn: (): Promise<string | null> => ipcRenderer.invoke('account:sign-in'),
  /** Signs out of Google and reloads every window. */
  signOut: (): Promise<void> => ipcRenderer.invoke('account:sign-out'),
  /** Who the server says we are on the active vault, or an error message. */
  checkServer: (): Promise<{ name: string; readOnly: boolean; isAdmin?: boolean } | string> => ipcRenderer.invoke('server:check'),
  /** Server owner admin panel: list, grant, or revoke Google access on the active server. */
  adminListUsers: (): Promise<{ users: AdminUser[] } | string> => ipcRenderer.invoke('admin:list'),
  adminAddUser: (user: { email: string; name: string; readOnly: boolean; vaults: string }): Promise<string | null> => ipcRenderer.invoke('admin:add', user),
  adminRemoveUser: (email: string): Promise<string | null> => ipcRenderer.invoke('admin:remove', email),
  adminGetGithub: (): Promise<AdminGithubStatus | string> => ipcRenderer.invoke('admin:github:get'),
  adminSetGithub: (cfg: { token?: string; allowedRepos: string }): Promise<string | null> => ipcRenderer.invoke('admin:github:set', cfg),
  adminClearGithub: (): Promise<string | null> => ipcRenderer.invoke('admin:github:clear'),

  /** Several vaults: add (and switch to it), rename the label, remove from the list (files stay), switch (reloads the window). */
  listVaults: (): Promise<VaultInfo[]> => ipcRenderer.invoke('vaults:list'),
  addVault: (config: Config & { label?: string }): Promise<string | null> => ipcRenderer.invoke('vaults:add', config),
  renameVault: (id: string, label: string): Promise<void> => ipcRenderer.invoke('vaults:rename', id, label),
  removeVault: (id: string): Promise<void> => ipcRenderer.invoke('vaults:remove', id),
  /** Deletes the active vault's data from the server (admins only): error text or null. */
  purgeVaultOnServer: (): Promise<string | null> => ipcRenderer.invoke('vaults:purge-server'),
  switchVault: (id: string): Promise<void> => ipcRenderer.invoke('vaults:switch', id),

  list: (): Promise<string[]> => ipcRenderer.invoke('vault:list'),
  /** The vault's shared "show all file types": then any non-hidden file except programs and scripts is listed and synced. */
  setAllFileTypes: (on: boolean): Promise<void> => ipcRenderer.invoke('vault:set-all-types', on),
  read: (path: string): Promise<string | null> => ipcRenderer.invoke('vault:read', path),
  write: (path: string, text: string): Promise<void> => ipcRenderer.invoke('vault:write', path, text),
  readBytes: (path: string): Promise<Uint8Array | null> => ipcRenderer.invoke('vault:read-bytes', path),
  writeBytes: (path: string, bytes: Uint8Array): Promise<void> => ipcRenderer.invoke('vault:write-bytes', path, bytes),
  stats: (): Promise<Record<string, { ctime: number; mtime: number; size: number }>> => ipcRenderer.invoke('vault:stats'),
  fileInfo: (path: string): Promise<{ hash: string; size: number } | null> => ipcRenderer.invoke('vault:file-info', path),
  /** Attachment transfer with the server (main process). */
  uploadBlob: (path: string, hash: string): Promise<string> => ipcRenderer.invoke('blob:upload', path, hash),
  createOnce: (id: string, path: string): Promise<{ id: string; created: boolean }> => ipcRenderer.invoke('server:create-once', id, path),
  history: (docId: string): Promise<{ author: string; started: number; ended: number; before: string; after: string }[]> => ipcRenderer.invoke('history:get', docId),
  downloadBlob: (path: string, hash: string): Promise<string> => ipcRenderer.invoke('blob:download', path, hash),
  rename: (from: string, to: string): Promise<void> => ipcRenderer.invoke('vault:rename', from, to),
  trash: (path: string): Promise<void> => ipcRenderer.invoke('vault:trash', path),
  reveal: (path: string): Promise<void> => ipcRenderer.invoke('vault:reveal', path),
  openExternal: (path: string): Promise<void> => ipcRenderer.invoke('vault:open-external', path),
  onChanged: (callback: (path: string) => void) => on('vault:changed', callback),
  /** Address of a vault file for <img>, <audio>, PDF.js… (main serves bedrock-file:; Android maps it to its WebView's files). */
  fileUrl: (path: string) => `bedrock-file://vault/${path.split('/').map(encodeURIComponent).join('/')}`,

  /** The vault's .obsidian/ folder (paths relative to it; main/obsidianPaths.ts decides what is allowed). */
  obsidian: {
    read: (path: string): Promise<string | null> => ipcRenderer.invoke('obsidian:read', path),
    write: (path: string, text: string): Promise<void> => ipcRenderer.invoke('obsidian:write', path, text),
    remove: (path: string): Promise<void> => ipcRenderer.invoke('obsidian:delete', path),
    /** '' (null when there is no .obsidian folder), 'snippets', 'themes' or 'plugins'. */
    list: (dir: '' | 'snippets' | 'themes' | 'plugins'): Promise<string[] | null> => ipcRenderer.invoke('obsidian:list', dir),
    onChanged: (callback: (path: string) => void) => on('obsidian:changed', callback),
    /** Obsidian's requestUrl for community plugins: a web request from the main process (no CORS). */
    request: (req: { url: string; method?: string; headers?: Record<string, string>; body?: string | ArrayBuffer }): Promise<{ status: number; headers: Record<string, string>; body: ArrayBuffer }> =>
      ipcRenderer.invoke('obsidian:request', req),
  },

  /** Local Yjs state per document, kept outside the vault folder. */
  readState: (id: string): Promise<Uint8Array | null> => ipcRenderer.invoke('state:read', id),
  writeState: (id: string, state: Uint8Array): Promise<void> => ipcRenderer.invoke('state:write', id, state),
  deleteState: (id: string): Promise<void> => ipcRenderer.invoke('state:delete', id),
  /** Relays Yjs updates between the main window and pop-out windows of the same vault (works offline). */
  sendLocalUpdate: (docId: string, update: Uint8Array) => ipcRenderer.send('vault:local-sync', docId, update),
  onLocalUpdate: (callback: (docId: string, update: Uint8Array) => void) => on('vault:local-sync', callback),

  /** The window waits for `closeNow` (or 2 s) before closing or switching vault, so pending saves can finish. */
  onClosing: (callback: () => void) => on('app:closing', callback),
  closeNow: () => ipcRenderer.send('app:closed'),
  /** The app is back after onClosing without being closed (Android: back from the background); never on desktop. */
  onResume: (_callback: () => void) => () => {},
  /** Android system Back button / gesture; never fires on desktop. */
  onBackButton: (_callback: () => void) => () => {},
  /** Sends the Android app to the background when Back has nothing left to close. */
  minimizeApp: () => {},
  /** Android ACTION_SEND / ACTION_SEND_MULTIPLE shares (text, URLs, images, PDFs); never fires on desktop. */
  onShare: (_callback: (share: SharedContent) => void) => () => {},
  /** Reads bytes of a shared temporary file on Android; null on desktop. */
  readSharedFile: async (_uri: string): Promise<Uint8Array | null> => null,
  /** Clears cached temporary files from Android Share intents. */
  clearShareCache: async (): Promise<void> => {},
  /** Exports the active vault (and .obsidian/) to a user-picked SAF folder on Android. */
  exportVault: async (): Promise<VaultExportResult> => ({ cancelled: true, exported: 0, skipped: 0 }),
  /** Imports notes, attachments and allowed .obsidian/ files from a user-picked SAF folder on Android. */
  importVault: async (_allFileTypes?: boolean): Promise<VaultImportResult> => ({ cancelled: true, imported: 0, obsidian: 0, skipped: 0 }),
  /** Drains notes captured from the Android home-screen Quick Capture widget; empty on desktop. */
  takeQuickCaptures: async (): Promise<QuickCaptureItem[]> => [],
  /** Configures WorkManager background sync & widget Inbox/Daily paths on Android. */
  configureBackgroundSync: async (_cfg: Partial<BackgroundSyncConfig> & { dailyFolder?: string; dailyFormat?: string }): Promise<BackgroundSyncStatus> => ({
    intervalMinutes: 0,
    wifiOnly: false,
    inboxPath: 'Inbox.md',
    pending: 0,
    lastSyncAt: 0,
    lastSyncStatus: '',
  }),
  /** Reads current WorkManager background sync settings and last run status on Android. */
  getBackgroundSyncStatus: async (): Promise<BackgroundSyncStatus> => ({
    intervalMinutes: 0,
    wifiOnly: false,
    inboxPath: 'Inbox.md',
    pending: 0,
    lastSyncAt: 0,
    lastSyncStatus: '',
  }),
  /** Requests an immediate one-shot WorkManager sync on Android. */
  triggerBackgroundSync: async (): Promise<void> => {},

  /** Personal settings of this computer (spellcheck languages, update address…); `languages`: what the spellchecker offers. */
  /** Reloads this window from scratch (no cache). */
  reload: (): Promise<void> => ipcRenderer.invoke('app:reload'),
  getPrefs: (): Promise<Prefs & { languages: string[] }> => ipcRenderer.invoke('prefs:get'),
  setPrefs: (patch: Partial<Prefs>): Promise<Prefs & { languages: string[] }> => ipcRenderer.invoke('prefs:set', patch),

  getUpdateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:status'),
  checkUpdates: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:check'),
  /** Saves, quits and runs the downloaded installer. */
  installUpdate: (): Promise<void> => ipcRenderer.invoke('update:install'),
  onUpdate: (callback: (status: UpdateStatus) => void) => on('update:status', callback),

  /** Saves the HTML as PDF (asks where); resolves to the saved path, or null when cancelled. */
  exportPdf: (request: PdfRequest): Promise<string | null> => ipcRenderer.invoke('pdf:export', request),

  /** Opens a view in a new window (it loads with `#popout=<view JSON>`). */
  openWindow: (view: unknown): Promise<void> => ipcRenderer.invoke('window:open', JSON.stringify(view)),
  /** File windows (`#file=<path>`): the one file outside the vault this window edits. */
  readOutside: (): Promise<string | null> => ipcRenderer.invoke('outside:read'),
  writeOutside: (text: string): Promise<void> => ipcRenderer.invoke('outside:write', text),

  /** bedrock:// links (main window only), including ones that arrived before this call. */
  onOpenUri: (callback: (url: string) => void) => {
    const pull = () => void ipcRenderer.invoke('uri:take').then((urls: string[]) => urls.forEach(callback))
    pull()
    return on('uri:pending', pull)
  },
  /** A web link to show in the built-in browser (when that setting is on). */
  onOpenWebLink: (callback: (url: string) => void) => on('webviewer:open', callback),
  /** Editor Format/Insert action chosen from the native right-click menu. */
  onEditorAction: (callback: (action: string) => void) => on('editor:context-action', callback),
  /** Opens an http(s) address in the system browser. */
  openInBrowser: (url: string): Promise<void> => ipcRenderer.invoke('shell:open-url', url),
  /** x-success / x-error of a bedrock:// link (another program's address). */
  openCallback: (url: string): Promise<void> => ipcRenderer.invoke('shell:open-callback', url),

  /** Custom title bar ('win32', 'darwin'…); Android says 'android', Browser Web App says 'web'. */
  platform: process.platform as NodeJS.Platform | 'web',
  /** Repaints the Windows caption buttons in the theme's colours ('#rrggbb'). */
  setTheme: (theme: 'light' | 'dark', colors?: { color: string; symbolColor: string }) => ipcRenderer.send('window:theme', theme, colors),
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  close: () => ipcRenderer.send('window:close'),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
  onMaximized: (callback: (maximized: boolean) => void) => on('window:maximized', callback),
}

contextBridge.exposeInMainWorld('bedrock', api)

export type Api = typeof api
