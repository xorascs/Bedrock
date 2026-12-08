// The config file: several vaults (one active) and personal settings of this computer. Pure, so it can be tested.

/** One vault this computer knows. `accessKey` is sealed (see sealKey in index.ts). */
export type StoredVault = { id: string; label: string; vaultPath: string; serverUrl: string; vaultId: string; userName: string; accessKey?: string; /** Personal: the Unity project folder calc exports write into (never synced). */ unityRoot?: string }

/** Personal settings kept by the main process (it needs them before any window exists). */
export type Prefs = {
  /** Check GitHub Releases (github.com/xorascs/Bedrock) for app updates. */
  autoUpdate: boolean
  spellcheck: string[]
  /** Links to web pages open in the built-in browser instead of the system one. */
  linksInViewer: boolean
  zoom: number
  /** Interface language (the renderer keeps its own copy; main needs it for native menus). */
  lang: 'ru' | 'en'
  /** Sign out of Google after this many days without using the app (0: never). */
  idleDays: number
  /** Which attachments a phone downloads by itself (none: its default, Wi-Fi only); the rest when shown. Desktop: all. */
  attachments?: 'all' | 'wifi' | 'demand'
}

export type UpdateFeed = { provider: 'github'; owner: string; repo: string }

export const DEFAULT_UPDATE_REPO = { owner: 'xorascs', repo: 'Bedrock' } as const

/** Resolves the fixed GitHub Releases electron-updater feed; null when auto-updates are disabled. */
export function resolveUpdateFeed(
  prefs: Pick<Prefs, 'autoUpdate'>,
  repo: { owner: string; repo: string } = DEFAULT_UPDATE_REPO,
): UpdateFeed | null {
  if (!prefs.autoUpdate) return null
  return { provider: 'github', owner: repo.owner, repo: repo.repo }
}

/** The Google session of this computer. `refresh` is sealed like access keys; `lastActive`: ms, for idle sign-out. */
export type Account = { email: string; name: string; picture?: string; refresh: string; lastActive: number }

/** Allows only HTTPS avatar URLs (e.g. Google profile photos). */
export function safeAvatarUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const url = v.trim()
  return url.length <= 500 && /^https:\/\/[^\s"'<>]+$/.test(url) ? url : undefined
}

export type Stored = { vaults: StoredVault[]; active: string | null; prefs: Prefs; account: Account | null }

export const DEFAULT_PREFS: Prefs = { autoUpdate: true, spellcheck: ['ru', 'en-US'], linksInViewer: false, zoom: 0, lang: 'ru', idleDays: 14 }

const str = (v: unknown) => (typeof v === 'string' ? v : '')

function vaultOf(raw: Record<string, unknown>, id: string): StoredVault | null {
  const v: StoredVault = {
    id,
    label: str(raw.label) || str(raw.vaultId),
    vaultPath: str(raw.vaultPath),
    serverUrl: str(raw.serverUrl),
    vaultId: str(raw.vaultId),
    userName: str(raw.userName),
  }
  if (typeof raw.accessKey === 'string') v.accessKey = raw.accessKey
  if (typeof raw.unityRoot === 'string' && raw.unityRoot) v.unityRoot = raw.unityRoot
  return v.vaultPath && v.vaultId ? v : null
}

/** Reads any version of the config file; the old single-vault file becomes a list with one active vault. */
export function migrate(raw: unknown): Stored {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const prefs = cleanPrefs(obj.prefs, DEFAULT_PREFS)
  const a = obj.account && typeof obj.account === 'object' ? (obj.account as Record<string, unknown>) : null
  const pic = a ? safeAvatarUrl(a.picture) : undefined
  const account = a && str(a.email) && str(a.refresh)
    ? { email: str(a.email), name: str(a.name), ...(pic ? { picture: pic } : {}), refresh: str(a.refresh), lastActive: Number(a.lastActive) || 0 }
    : null
  if (typeof obj.vaultPath === 'string') {
    const v = vaultOf(obj, 'v1')
    return { vaults: v ? [v] : [], active: v ? v.id : null, prefs, account }
  }
  const vaults: StoredVault[] = []
  for (const item of Array.isArray(obj.vaults) ? obj.vaults : []) {
    const id = item && typeof item === 'object' ? str((item as Record<string, unknown>).id) : ''
    const v = /^[\w-]{1,64}$/.test(id) && !vaults.some((x) => x.id === id) ? vaultOf(item as Record<string, unknown>, id) : null
    if (v) vaults.push(v)
  }
  const active = vaults.some((v) => v.id === obj.active) ? (obj.active as string) : (vaults[0]?.id ?? null)
  return { vaults, active, prefs, account }
}

/** Applies a patch from the window, keeping only valid values. `languages`: what the spellchecker offers (null = don't check). */
export function cleanPrefs(patch: unknown, current: Prefs, languages: string[] | null = null): Prefs {
  const p = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
  const next = { ...current }
  if (typeof p.autoUpdate === 'boolean') next.autoUpdate = p.autoUpdate
  if (Array.isArray(p.spellcheck)) {
    next.spellcheck = [...new Set(p.spellcheck.filter((l): l is string => typeof l === 'string' && /^[\w-]{2,12}$/.test(l) && (!languages || languages.includes(l))))].slice(0, 5)
  }
  if (typeof p.linksInViewer === 'boolean') next.linksInViewer = p.linksInViewer
  if (p.lang === 'ru' || p.lang === 'en') next.lang = p.lang
  if (typeof p.idleDays === 'number' && [0, 1, 7, 14, 30].includes(p.idleDays)) next.idleDays = p.idleDays
  if (p.attachments === 'all' || p.attachments === 'wifi' || p.attachments === 'demand') next.attachments = p.attachments
  if (typeof p.zoom === 'number' && Number.isFinite(p.zoom)) next.zoom = Math.min(5, Math.max(-3, p.zoom))
  return next
}

/** A free id for a new vault entry. */
export function newVaultId(vaults: StoredVault[]): string {
  let n = vaults.length + 1
  while (vaults.some((v) => v.id === `v${n}`)) n++
  return `v${n}`
}
