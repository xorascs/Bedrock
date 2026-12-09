// Client-side GitHub + Unity cache and API layer (zero Unity files stored in Yjs/DO/R2).
// Uses window.bedrock.ghRequest() -> stateless Cloudflare Worker /v/<vault>/gh/* (0 DO wakeups)
// and optionally falls back to local disk on Electron when unityRoot is configured.
import {
  type GhCommitInfo,
  type GhItemInfo,
  type GhItemKind,
  type GhTreeEntry,
  type GhTreeResponse,
  isValidBranch,
  isValidRepo,
  resolveUnityPath,
  type ResolveResult,
} from '../../../../shared/github.ts'
import { isNonDesktop } from './mobile'
import type { Vault } from './vault'

export type GhConfig = { repo: string; branch: string; assetsRoot: string }
export type TreeState = {
  key: string
  sha: string
  etag?: string
  entries: GhTreeEntry[]
  fetchedAt: number
  loading: boolean
  error: string
}

const TREE_TTL_MS = 5 * 60_000
const ITEM_TTL_MS = 5 * 60_000

let activeVault: Vault | null = null
let version = 0
const listeners = new Set<() => void>()
const bump = () => {
  version++
  for (const fn of listeners) fn()
}

export const subscribeGithub = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn))
export const githubVersion = () => version

/** Binds the active vault so markdown renderers, Live Preview, Bases and panels read its GitHub settings. */
export function bindGithubVault(vault: Vault | null) {
  activeVault = vault
  bump()
}

export const isGithubReadOnly = () => !!activeVault?.client.readOnly

export function githubConfig(vault: Vault | null = activeVault): GhConfig | null {
  if (!vault) return null
  const s = vault.settings()
  const repo = (s.githubRepo ?? '').trim()
  if (!isValidRepo(repo)) return null
  const branch = isValidBranch(s.githubBranch ?? '') ? (s.githubBranch ?? 'main').trim() : 'main'
  const assetsRoot = (s.githubAssetsRoot ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return { repo, branch, assetsRoot }
}

// --- Tree cache (ETag + 5 min TTL, stored in localStorage without secrets) ---

const trees = new Map<string, TreeState>()
const inflightTrees = new Map<string, Promise<TreeState>>()
const cacheKey = (cfg: GhConfig) => `${cfg.repo.toLowerCase()}@${cfg.branch}`
const storageKey = (k: string) => `bedrock.gh.tree.${k}`

function loadStoredTree(k: string): TreeState | null {
  try {
    const raw = localStorage.getItem(storageKey(k))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<TreeState>
    if (!Array.isArray(parsed.entries)) return null
    return {
      key: k,
      sha: typeof parsed.sha === 'string' ? parsed.sha : '',
      etag: typeof parsed.etag === 'string' ? parsed.etag : undefined,
      entries: parsed.entries,
      fetchedAt: typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0,
      loading: false,
      error: '',
    }
  } catch {
    return null
  }
}

function saveStoredTree(state: TreeState) {
  try {
    // Cap storage footprint on very large repos (~2 MB JSON max)
    if (state.entries.length > 25_000) return
    localStorage.setItem(storageKey(state.key), JSON.stringify({ sha: state.sha, etag: state.etag, entries: state.entries, fetchedAt: state.fetchedAt }))
  } catch {
    // ignore quota errors
  }
}

export function getTreeState(cfg: GhConfig | null = githubConfig()): TreeState | null {
  if (!cfg) return null
  const k = cacheKey(cfg)
  let st = trees.get(k)
  if (!st) {
    const restored = loadStoredTree(k)
    if (restored) {
      trees.set(k, restored)
      st = restored
    }
  }
  return st ?? null
}

/** Clears cached GitHub trees, commits, and item statuses (e.g., after admin updates PAT or allowlist). */
export function resetGithubCache() {
  trees.clear()
  commitCache.clear()
  itemCache.clear()
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k?.startsWith('bedrock.gh.tree.')) localStorage.removeItem(k)
    }
  } catch {
    // ignore storage errors
  }
  bump()
}

/** Ensures the GitHub tree is loaded (uses 5 min TTL + ETag 304); call with `force=true` on manual refresh. */
export async function ensureGithubTree(force = false, cfg: GhConfig | null = githubConfig()): Promise<TreeState | null> {
  if (!cfg) return null
  const k = cacheKey(cfg)
  const existing = getTreeState(cfg)
  if (!force && existing && existing.entries.length > 0 && Date.now() - existing.fetchedAt < TREE_TTL_MS) return existing
  const pending = inflightTrees.get(k)
  if (pending) return pending

  const base: TreeState = existing ?? { key: k, sha: '', entries: [], fetchedAt: 0, loading: true, error: '' }
  trees.set(k, { ...base, loading: true, error: '' })
  bump()

  const p = (async () => {
    const qs = new URLSearchParams({ repo: cfg.repo, branch: cfg.branch })
    const res = await window.bedrock.ghRequest(`/gh/tree?${qs}`, { etag: base.etag })
    if (res.status === 304 && existing) {
      const next: TreeState = { ...existing, fetchedAt: Date.now(), loading: false, error: '' }
      trees.set(k, next)
      saveStoredTree(next)
      bump()
      return next
    }
    if (res.status === 200 && res.text) {
      const parsed = JSON.parse(res.text) as GhTreeResponse
      const next: TreeState = {
        key: k,
        sha: parsed.sha ?? '',
        etag: res.etag ?? parsed.etag,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        fetchedAt: Date.now(),
        loading: false,
        error: '',
      }
      trees.set(k, next)
      saveStoredTree(next)
      bump()
      return next
    }
    const off = res.status === 501 // the token was removed on the server: a cached tree must not look connected
    if (off) {
      try {
        localStorage.removeItem(storageKey(k))
      } catch {
        // ignore storage errors
      }
    }
    const next: TreeState = { ...base, ...(off ? { sha: '', etag: undefined, entries: [] } : {}), loading: false, error: res.error || `Ошибка GitHub (${res.status})` }
    trees.set(k, next)
    bump()
    return next
  })().finally(() => inflightTrees.delete(k))

  inflightTrees.set(k, p)
  return p
}

/** Synchronous path status for rendering badges in notes; triggers background tree fetch if stale. */
export function checkUnityPathStatus(query: string): { status: 'found' | 'missing' | 'ambiguous' | 'offline'; path?: string; matches?: string[] } {
  const cfg = githubConfig()
  if (!cfg) return { status: 'offline' }
  const st = getTreeState(cfg)
  if (!st || (!st.entries.length && !st.error)) {
    void ensureGithubTree(false, cfg)
    if (!st?.entries.length) return { status: 'offline' }
  } else if (Date.now() - st.fetchedAt > TREE_TTL_MS && !st.loading) {
    void ensureGithubTree(false, cfg)
  }
  if (!st.entries.length) return { status: 'offline' }
  const r: ResolveResult = resolveUnityPath(query, st.entries, cfg.assetsRoot)
  if (r.status === 'found') return { status: 'found', path: r.path }
  if (r.status === 'ambiguous') return { status: 'ambiguous', matches: r.matches }
  return { status: 'missing' }
}

export function githubBlobUrl(path: string, line?: number, cfg: GhConfig | null = githubConfig()): string | null {
  if (!cfg) return null
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  return `https://github.com/${cfg.repo}/blob/${encodeURIComponent(cfg.branch)}/${encoded}${line ? `#L${line}` : ''}`
}

// --- On-demand file loading (local disk first on Electron, then GitHub proxy) ---

export async function loadUnityFile(
  relPath: string,
  binary = false,
  cfg: GhConfig | null = githubConfig(),
): Promise<{ text?: string; bytes?: Uint8Array; contentType?: string; source: 'local' | 'github'; error?: string }> {
  if (!isNonDesktop()) {
    try {
      const local = await window.bedrock.readUnityFile(relPath, binary)
      if (local) return { ...local, source: 'local' }
    } catch (e) {
      return { source: 'local', error: (e as Error).message }
    }
  }
  if (!cfg) return { source: 'github', error: 'Репозиторий GitHub не настроен' }
  const qs = new URLSearchParams({ repo: cfg.repo, branch: cfg.branch, path: relPath })
  const res = await window.bedrock.ghRequest(`/gh/file?${qs}`, { binary })
  if (res.status !== 200) return { source: 'github', error: res.error || `Ошибка ${res.status}` }
  return { text: res.text, bytes: res.bytes, contentType: res.contentType, source: 'github' }
}

// --- Commits cache for GDD drift (keyed by tree SHA, so 0 repeat calls while branch HEAD stays the same) ---

const commitCache = new Map<string, GhCommitInfo | null>()
const inflightCommits = new Map<string, Promise<GhCommitInfo | null>>()

export async function fetchFileCommit(path: string, cfg: GhConfig | null = githubConfig()): Promise<GhCommitInfo | null> {
  if (!cfg) return null
  const tree = await ensureGithubTree(false, cfg)
  const sha = tree?.sha || 'head'
  const key = `${cfg.repo.toLowerCase()}@${sha}:${path}`
  if (commitCache.has(key)) return commitCache.get(key) ?? null
  const pending = inflightCommits.get(key)
  if (pending) return pending
  const p = (async () => {
    const qs = new URLSearchParams({ repo: cfg.repo, branch: cfg.branch, path })
    const res = await window.bedrock.ghRequest(`/gh/commits?${qs}`)
    if (res.status !== 200 || !res.text) return null
    const data = JSON.parse(res.text) as { commit?: GhCommitInfo | null }
    const info = data.commit ?? null
    commitCache.set(key, info)
    return info
  })().finally(() => inflightCommits.delete(key))
  inflightCommits.set(key, p)
  return p
}

// --- Batch Issue / PR / Commit status cache (5 min TTL) ---

type CachedItem = { info: GhItemInfo | null; at: number }
const itemCache = new Map<string, CachedItem>()
const queuedItems = new Map<string, Set<string>>() // repo -> Set<"kind:id">
let flushScheduled = false

function itemCacheKey(repo: string, kind: GhItemKind, id: string) {
  return `${repo.toLowerCase()}#${kind}:${id}`
}

async function flushItemBatches() {
  flushScheduled = false
  const batches = [...queuedItems.entries()]
  queuedItems.clear()
  for (const [repo, set] of batches) {
    const refs = [...set]
    for (let i = 0; i < refs.length; i += 15) {
      const slice = refs.slice(i, i + 15)
      const qs = new URLSearchParams({ repo, refs: slice.join(',') })
      const res = await window.bedrock.ghRequest(`/gh/items?${qs}`)
      const now = Date.now()
      const map = res.status === 200 && res.text ? ((JSON.parse(res.text) as { items?: Record<string, GhItemInfo> }).items ?? {}) : {}
      for (const ref of slice) {
        const [kind, id] = ref.split(':') as [GhItemKind, string]
        itemCache.set(itemCacheKey(repo, kind, id), { info: map[ref] ?? null, at: now })
      }
      bump()
    }
  }
}

/** Returns cached Issue/PR/Commit info immediately or queues a batched fetch. */
export function getGhItemCached(repo: string, kind: GhItemKind, id: string): GhItemInfo | null | undefined {
  if (!isValidRepo(repo)) return null
  const key = itemCacheKey(repo, kind, id)
  const hit = itemCache.get(key)
  if (hit && Date.now() - hit.at < ITEM_TTL_MS) return hit.info
  let set = queuedItems.get(repo)
  if (!set) queuedItems.set(repo, (set = new Set()))
  set.add(`${kind}:${id}`)
  if (!flushScheduled) {
    flushScheduled = true
    queueMicrotask(() => void flushItemBatches())
  }
  return hit ? hit.info : undefined
}

// --- Write actions: Balance PR & Create Issue ---

export async function createBalancePr(req: {
  repo: string
  baseBranch: string
  branchName: string
  path: string
  content: string
  title: string
  body?: string
}): Promise<{ ok: true; number: number; url: string; branch: string } | { ok: false; error: string }> {
  const res = await window.bedrock.ghRequest('/gh/pr', { method: 'POST', body: JSON.stringify(req) })
  if (res.status >= 200 && res.status < 300 && res.text) {
    const data = JSON.parse(res.text) as { number: number; url: string; branch: string }
    return { ok: true, ...data }
  }
  return { ok: false, error: res.error || `Ошибка ${res.status}` }
}

export async function createGithubIssue(req: {
  repo: string
  title: string
  body?: string
  labels?: string[]
}): Promise<{ ok: true; number: number; url: string; title: string } | { ok: false; error: string }> {
  const res = await window.bedrock.ghRequest('/gh/issue', { method: 'POST', body: JSON.stringify(req) })
  if (res.status >= 200 && res.status < 300 && res.text) {
    const data = JSON.parse(res.text) as { number: number; url: string; title: string }
    return { ok: true, ...data }
  }
  return { ok: false, error: res.error || `Ошибка ${res.status}` }
}

// --- Modal openers registered by App.tsx (avoids circular imports from markdown/calc/BaseView) ---

type UnityPreviewOpener = (query: string) => void
type BalancePrOpener = (opts: { suggestedPath: string; content: string; defaultTitle: string }) => void
let openUnityPreviewFn: UnityPreviewOpener | null = null
let openBalancePrFn: BalancePrOpener | null = null

export function setUnityPreviewOpener(fn: UnityPreviewOpener | null) {
  openUnityPreviewFn = fn
}
export function openUnityPreview(query: string) {
  openUnityPreviewFn?.(query)
}
export function setBalancePrOpener(fn: BalancePrOpener | null) {
  openBalancePrFn = fn
}
export function openBalancePrDialog(opts: { suggestedPath: string; content: string; defaultTitle: string }) {
  openBalancePrFn?.(opts)
}
