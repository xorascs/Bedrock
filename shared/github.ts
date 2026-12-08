// Shared GitHub + Unity repository helpers: validation, tree noise filtering, path matching, GDD reference extraction,
// drift calculation, and compact line diff. Pure (zero DOM / Node / Cloudflare dependencies).

export type GhTreeEntry = { path: string; sha: string; size?: number }
export type GhTreeResponse = { sha: string; etag?: string; truncated?: boolean; entries: GhTreeEntry[] }
export type GhCommitInfo = { sha: string; date: string; message: string; author: string; url: string }
export type GhItemKind = 'issue' | 'pr' | 'commit'
export type GhItemRef = { kind: GhItemKind; id: string; repo?: string }
export type GhItemInfo = {
  kind: GhItemKind
  id: string
  state: 'open' | 'closed' | 'merged' | 'commit'
  title: string
  author?: string
  url: string
}

const REPO_PART = /^[\w.-]{1,100}$/
const BRANCH_RE = /^[\w./-]{1,120}$/

/** Strict owner/repo validation (blocks path traversal and URL injection). */
export function isValidRepo(repo: string): boolean {
  const parts = repo.trim().split('/')
  if (parts.length !== 2) return false
  return parts.every((p) => REPO_PART.test(p) && p !== '.' && p !== '..' && !p.includes('..'))
}

export function isValidBranch(branch: string): boolean {
  const b = branch.trim()
  return (
    BRANCH_RE.test(b) &&
    !b.startsWith('/') &&
    !b.endsWith('/') &&
    !b.startsWith('-') &&
    !b.endsWith('.') &&
    !b.endsWith('.lock') &&
    !b.includes('..') &&
    !b.includes('//')
  )
}

export function isValidRepoPath(path: string): boolean {
  const p = path.trim()
  if (!p || p.length > 500 || p.includes('\0') || p.includes('\\') || p.startsWith('/') || /^[a-z]:/i.test(p)) return false
  const parts = p.split('/')
  return parts.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && !/[\r\n]/.test(seg))
}

export const PR_EXPORT_EXTS = ['.json', '.csv', '.txt']

/** Balance PRs may only write data files (.json/.csv/.txt) under a relative repo path. */
export function isAllowedPrExportPath(path: string): boolean {
  if (!isValidRepoPath(path)) return false
  const lower = path.trim().toLowerCase()
  return PR_EXPORT_EXTS.some((ext) => lower.endsWith(ext))
}

const NOISE_DIRS = /^(?:Library|Temp|Logs|obj|Build|Builds|UserSettings|MemoryCaptures|\.git|\.vs|\.idea|node_modules)\//i

/** Filters Unity generated folders and .meta sidecars out of GitHub recursive trees. */
export function isUnityNoisePath(path: string): boolean {
  return !path || /\.meta$/i.test(path) || NOISE_DIRS.test(path)
}

export function filterTreeEntries(raw: { path?: string; type?: string; sha?: string; size?: number }[]): GhTreeEntry[] {
  const out: GhTreeEntry[] = []
  for (const item of raw) {
    if (item.type !== 'blob' || typeof item.path !== 'string' || typeof item.sha !== 'string') continue
    if (isUnityNoisePath(item.path)) continue
    out.push(typeof item.size === 'number' ? { path: item.path, sha: item.sha, size: item.size } : { path: item.path, sha: item.sha })
  }
  return out
}

export type UnityRef = { raw: string; query: string; explicit: boolean }

export const UNITY_IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  gif: 'image/gif',
}

/** Returns image MIME type for supported Unity/GitHub image extensions, or undefined. */
export function unityImageMime(pathOrExt: string): string | undefined {
  const idx = pathOrExt.lastIndexOf('.')
  const ext = (idx >= 0 ? pathOrExt.slice(idx + 1) : pathOrExt).toLowerCase()
  return UNITY_IMAGE_MIME[ext]
}

const UNITY_ASSET_EXT = '(?:cs|prefab|unity|asset|wav|ogg|mp3|png|jpe?g|ico|svg|webp|gif|shader|hlsl|cginc|mat|anim|controller|inputactions|json)'
const EXPLICIT_UNITY_RE = /\[\[unity:([^\]|]+?)(?:\|[^\]]*)?\]\]/gi
const CODE_PATH_RE = new RegExp(`\`((?:Assets\\/[\\w./ -]+\\.${UNITY_ASSET_EXT}|[\\w.-]+\\.(?:cs|prefab|unity|asset|wav|shader)))\``, 'gi')

function stripFencedCode(markdown: string): string {
  return markdown.replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '$1')
}

/** Extracts explicit [[unity:...]] links and Unity asset paths in inline code (skipping fenced code blocks). */
export function extractUnityRefs(markdown: string): UnityRef[] {
  const stripped = stripFencedCode(markdown)
  const seen = new Set<string>()
  const out: UnityRef[] = []
  const push = (raw: string, query: string, explicit: boolean) => {
    const q = query.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/#L?\d+$/i, '')
    if (!q) return
    const key = q.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({ raw, query: q, explicit })
  }
  for (const m of stripped.matchAll(EXPLICIT_UNITY_RE)) push(m[0], m[1], true)
  for (const m of stripped.matchAll(CODE_PATH_RE)) push(m[0], m[1], false)
  return out
}

export type ResolveResult =
  | { status: 'found'; path: string; sha: string; size?: number }
  | { status: 'ambiguous'; matches: string[] }
  | { status: 'missing' }

/** Resolves a Unity path or short filename (e.g. VanController.cs) against the cached GitHub tree. */
export function resolveUnityPath(query: string, entries: GhTreeEntry[], assetsRoot = ''): ResolveResult {
  const clean = query.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/#L?\d+$/i, '')
  if (!clean) return { status: 'missing' }
  const lower = clean.toLowerCase()
  const exact = entries.find((e) => e.path.toLowerCase() === lower)
  if (exact) return { status: 'found', path: exact.path, sha: exact.sha, size: exact.size }
  const root = assetsRoot.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (root && !lower.startsWith(`${root.toLowerCase()}/`)) {
    const rooted = entries.find((e) => e.path.toLowerCase() === `${root.toLowerCase()}/${lower}`)
    if (rooted) return { status: 'found', path: rooted.path, sha: rooted.sha, size: rooted.size }
  }
  // Suffix / basename match (prefer matches inside assetsRoot when unique there)
  const suffix = `/${lower}`
  const bySuffix = entries.filter((e) => e.path.toLowerCase().endsWith(suffix))
  if (bySuffix.length === 1) return { status: 'found', path: bySuffix[0].path, sha: bySuffix[0].sha, size: bySuffix[0].size }
  if (bySuffix.length > 1 && root) {
    const inRoot = bySuffix.filter((e) => e.path.toLowerCase().startsWith(`${root.toLowerCase()}/`))
    if (inRoot.length === 1) return { status: 'found', path: inRoot[0].path, sha: inRoot[0].sha, size: inRoot[0].size }
  }
  return bySuffix.length > 1 ? { status: 'ambiguous', matches: bySuffix.map((e) => e.path) } : { status: 'missing' }
}

const GH_URL_RE = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull|commit)\/([0-9a-f]{7,40}|\d+)/gi
const GH_SHORT_RE = /\b(gh|pr)\s*#(\d{1,7})\b/gi

export function ghRefKey(ref: GhItemRef): string {
  return `${ref.kind}:${ref.id}`
}

/** Extracts GitHub issue/PR/commit references from note text (explicit URLs and gh#123 / PR#123; never collides with #tags). */
export function extractGhRefs(text: string, defaultRepo = ''): GhItemRef[] {
  const stripped = stripFencedCode(text)
  const out: GhItemRef[] = []
  const seen = new Set<string>()
  const add = (ref: GhItemRef) => {
    const k = `${ref.repo ?? defaultRepo}:${ref.kind}:${ref.id}`
    if (seen.has(k)) return
    seen.add(k)
    out.push(ref)
  }
  for (const m of stripped.matchAll(GH_URL_RE)) {
    const kind: GhItemKind = m[2].toLowerCase() === 'pull' ? 'pr' : m[2].toLowerCase() === 'commit' ? 'commit' : 'issue'
    add({ kind, id: m[3], repo: m[1] })
  }
  if (defaultRepo) {
    for (const m of stripped.matchAll(GH_SHORT_RE)) {
      add({ kind: m[1].toLowerCase() === 'pr' ? 'pr' : 'issue', id: m[2], repo: defaultRepo })
    }
  }
  return out
}

export type DriftItem = { path: string; commit: GhCommitInfo }

/** Returns referenced Unity files whose latest commit is newer than the note's baseline timestamp (verified_at or lastEdit.at). */
export function computeDrift(commits: Record<string, GhCommitInfo | null>, baselineMs: number): DriftItem[] {
  if (!Number.isFinite(baselineMs) || baselineMs <= 0) return []
  const out: DriftItem[] = []
  for (const [path, commit] of Object.entries(commits)) {
    if (!commit?.date) continue
    const ts = Date.parse(commit.date)
    if (Number.isFinite(ts) && ts > baselineMs + 60_000) out.push({ path, commit }) // 1 min slack for clock skew
  }
  return out.sort((a, b) => Date.parse(b.commit.date) - Date.parse(a.commit.date))
}

export type DiffLine = { kind: 'same' | 'del' | 'add'; text: string }

/** Compact line diff for PR preview (keeps context around changed lines, caps huge tables cleanly). */
export function lineDiff(before: string | null, after: string, maxLines = 120): DiffLine[] {
  const a = before == null ? [] : before.replace(/\r\n/g, '\n').split('\n')
  const b = after.replace(/\r\n/g, '\n').split('\n')
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const out: DiffLine[] = []
  const ctxStart = Math.max(0, pre - 2)
  for (let i = ctxStart; i < pre; i++) out.push({ kind: 'same', text: a[i] })
  const aMid = a.slice(pre, a.length - suf)
  const bMid = b.slice(pre, b.length - suf)
  // Small middle block: Myers/DP LCS for crisp per-line diff; huge middle block: del+add summary
  if (aMid.length * bMid.length <= 20_000) {
    const m = aMid.length, n = bMid.length
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
      }
    }
    let i = 0, j = 0
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        out.push({ kind: 'same', text: aMid[i++] })
        j++
      } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ kind: 'del', text: aMid[i++] })
      else out.push({ kind: 'add', text: bMid[j++] })
    }
    while (i < m) out.push({ kind: 'del', text: aMid[i++] })
    while (j < n) out.push({ kind: 'add', text: bMid[j++] })
  } else {
    for (const line of aMid) out.push({ kind: 'del', text: line })
    for (const line of bMid) out.push({ kind: 'add', text: line })
  }
  const ctxEnd = Math.min(a.length, a.length - suf + 2)
  for (let i = a.length - suf; i < ctxEnd; i++) out.push({ kind: 'same', text: a[i] })
  return out.slice(0, maxLines)
}

/** Suggests a clean branch name for a balance PR (ASCII-safe, git ref compliant). */
export function prBranchName(filePath: string, now = new Date()): string {
  const base = (filePath.split('/').pop() ?? 'balance').replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'balance'
  const y = now.getFullYear(), m = String(now.getMonth() + 1).padStart(2, '0'), d = String(now.getDate()).padStart(2, '0')
  return `balance/${base.slice(0, 32)}-${y}${m}${d}`
}
