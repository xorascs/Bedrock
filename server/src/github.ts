// Stateless GitHub API proxy for Unity project integration (/v/<vault>/gh/*).
// Runs directly in the Cloudflare Worker WITHOUT waking the Durable Object.
// Security: GitHub PAT lives strictly in Worker secrets; GITHUB_ALLOWED_REPOS blocks SSRF; readOnly cannot open PRs/Issues.
import {
  filterTreeEntries,
  type GhCommitInfo,
  type GhItemInfo,
  type GhItemKind,
  isAllowedPrExportPath,
  isValidBranch,
  isValidRepo,
  isValidRepoPath,
  unityImageMime,
} from '../../shared/github.ts'
import type { Who } from './auth.ts'

declare global {
  interface Env {
    /** Global GitHub PAT secret (`wrangler secret put GITHUB_TOKEN`), or per-vault `GITHUB_<VAULT>`. */
    GITHUB_TOKEN?: string
    /** Comma-separated allowlist of `owner/repo` or `owner/*` (`wrangler secret put GITHUB_ALLOWED_REPOS`). */
    GITHUB_ALLOWED_REPOS?: string
    /** Dev/test override for GitHub API base URL (honoured strictly when DEV=1). */
    GITHUB_API_BASE?: string
  }
}

export type GhAction = 'tree' | 'file' | 'commits' | 'items' | 'pr' | 'issue'
export type AdminGithubRecord = { token: string; allowedRepos: string }
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_ITEMS_BATCH = 15
const MAX_ISSUE_BODY = 64 * 1024
const REF_ITEM = /^(issue|pr|commit):([0-9a-f]{7,40}|\d{1,7})$/i
const ALLOWED_REPO_PATTERN = /^[\w.-]{1,100}\/(\*|[\w.-]{1,100})$/

const CONTENT_TYPES: Record<string, string> = {
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  json: 'application/json; charset=utf-8',
}

function contentTypeFor(path: string): string {
  const img = unityImageMime(path)
  if (img) return img
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return CONTENT_TYPES[ext] ?? 'text/plain; charset=utf-8'
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Resolves per-vault `GITHUB_<VAULT>` first, falling back to `GITHUB_TOKEN`. */
export function githubTokenFor(env: Env, vault: string): string | null {
  const rec = env as unknown as Record<string, unknown>
  for (const key of [`GITHUB_${vault}`, `GITHUB_${vault.toUpperCase()}`]) {
    const v = rec[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return typeof env.GITHUB_TOKEN === 'string' && env.GITHUB_TOKEN.trim() ? env.GITHUB_TOKEN.trim() : null
}

/** Validates a GitHub PAT + allowed repos payload submitted to POST /admin/github. */
export function validateAdminGithub(
  body: unknown,
  hasExistingToken: boolean,
): { ok: true; token?: string; allowedRepos: string } | { ok: false; error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  const token = typeof b?.token === 'string' ? b.token.trim() : ''
  const rawRepos = typeof b?.allowedRepos === 'string' ? b.allowedRepos : ''
  const repos = [...new Set(rawRepos.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean))]
  for (const pat of repos) {
    const [owner, name] = pat.split('/')
    if (!ALLOWED_REPO_PATTERN.test(pat) || pat.includes('..') || owner === '.' || name === '.') {
      return { ok: false, error: `Некорректный шаблон репозитория «${pat}» (ожидается owner/repo или owner/*)` }
    }
  }
  if (token) {
    if (token.length < 10 || token.length > 300 || /[\s\0]/.test(token)) {
      return { ok: false, error: 'Некорректный формат GitHub токена' }
    }
  } else if (!hasExistingToken) {
    return { ok: false, error: 'Укажите GitHub токен' }
  }
  if (!repos.length) {
    return { ok: false, error: 'Укажите хотя бы один разрешённый репозиторий (owner/repo или owner/*)' }
  }
  return { ok: true, ...(token ? { token } : {}), allowedRepos: repos.join(', ') }
}

/**
 * Checks whether `repo` is allowed for server-side proxying.
 * Fail-closed when a GitHub PAT is configured: `GITHUB_ALLOWED_REPOS` (or admin allowlist for panel token) must match, preventing SSRF/token abuse.
 */
export function isRepoAllowed(repo: string, env: Env, hasToken: boolean, allowedOverride?: string): { ok: true } | { ok: false; error: string } {
  if (!isValidRepo(repo)) return { ok: false, error: 'Некорректное имя репозитория (ожидается owner/repo)' }
  const raw = (allowedOverride ?? env.GITHUB_ALLOWED_REPOS ?? '').trim()
  if (!raw) {
    return hasToken
      ? { ok: false, error: 'На сервере задан GITHUB_TOKEN, но не задан белый список GITHUB_ALLOWED_REPOS' }
      : { ok: true }
  }
  const lower = repo.trim().toLowerCase()
  const [owner] = lower.split('/')
  for (const entry of raw.split(',')) {
    const pat = entry.trim().toLowerCase()
    if (!pat) continue
    if (pat === lower || (pat.endsWith('/*') && pat.slice(0, -2) === owner)) return { ok: true }
  }
  return { ok: false, error: `Репозиторий «${repo}» не входит в GITHUB_ALLOWED_REPOS` }
}

function apiBase(env: Env): string {
  if ((env as { DEV?: string }).DEV === '1' && typeof env.GITHUB_API_BASE === 'string' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(env.GITHUB_API_BASE)) {
    return env.GITHUB_API_BASE.replace(/\/+$/, '')
  }
  return 'https://api.github.com'
}

function ghHeaders(token: string | null, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Bedrock-Unity-Proxy/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  }
}

async function ghError(res: Response): Promise<Response> {
  const data = (await res.json().catch(() => null)) as { message?: string } | null
  const msg = data?.message || `GitHub ответил ${res.status}`
  const status = res.status === 404 ? 404 : res.status === 403 || res.status === 429 ? res.status : res.status >= 400 && res.status < 500 ? 400 : 502
  return Response.json({ error: msg }, { status })
}

const NO_TOKEN = 'GitHub не подключён: токен не задан (Настройки → Сервер → Админ)'

/** Handles /v/<vault>/gh/<action> directly in the Worker (0 vault DO wakeups). */
export async function handleGithub(
  req: Request,
  env: Env,
  vault: string,
  action: GhAction,
  who: Who,
  fetcher: typeof fetch = fetch,
  adminGithub?: () => Promise<AdminGithubRecord | null>,
): Promise<Response> {
  const url = new URL(req.url)
  let token = githubTokenFor(env, vault)
  let allowedOverride: string | undefined
  if (!token && adminGithub) {
    const panel = await adminGithub().catch(() => null)
    if (panel?.token) {
      token = panel.token
      if (!(env.GITHUB_ALLOWED_REPOS ?? '').trim()) allowedOverride = panel.allowedRepos
    }
  }
  // No token: GitHub is not connected. Anonymous calls would still read public repos (and burn the shared IP's rate limit).
  if (!token) return Response.json({ error: NO_TOKEN }, { status: 501 })
  const base = apiBase(env)

  if (action === 'tree' || action === 'file' || action === 'commits' || action === 'items') {
    if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 })
    const repo = url.searchParams.get('repo')?.trim() ?? ''
    const check = isRepoAllowed(repo, env, true, allowedOverride)
    if (!check.ok) return Response.json({ error: check.error }, { status: isValidRepo(repo) ? 403 : 400 })

    if (action === 'tree') {
      const branch = (url.searchParams.get('branch') ?? 'main').trim()
      if (!isValidBranch(branch)) return Response.json({ error: 'Некорректное имя ветки' }, { status: 400 })
      const inm = req.headers.get('If-None-Match') ?? url.searchParams.get('etag') ?? ''
      const res = await fetcher(`${base}/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, {
        headers: ghHeaders(token, inm ? { 'If-None-Match': inm } : {}),
      })
      if (res.status === 304) return new Response(null, { status: 304 })
      if (!res.ok) return ghError(res)
      const data = (await res.json()) as { sha?: string; truncated?: boolean; tree?: { path?: string; type?: string; sha?: string; size?: number }[] }
      const etag = res.headers.get('ETag') ?? undefined
      const body = { sha: data.sha ?? '', etag, truncated: !!data.truncated, entries: filterTreeEntries(Array.isArray(data.tree) ? data.tree : []) }
      return Response.json(body, { headers: etag ? { ETag: etag, 'Cache-Control': 'private, max-age=60' } : { 'Cache-Control': 'private, max-age=60' } })
    }

    if (action === 'file') {
      const branch = (url.searchParams.get('branch') ?? 'main').trim()
      const path = (url.searchParams.get('path') ?? '').trim()
      if (!isValidBranch(branch) || !isValidRepoPath(path)) return Response.json({ error: 'Некорректный путь или ветка' }, { status: 400 })
      const res = await fetcher(`${base}/repos/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`, {
        headers: ghHeaders(token, { Accept: 'application/vnd.github.raw+json' }),
      })
      if (!res.ok) return ghError(res)
      const rawLen = Number(res.headers.get('Content-Length') ?? '0')
      if (rawLen > MAX_FILE_BYTES) return Response.json({ error: 'Файл больше 5 МБ' }, { status: 413 })
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength > MAX_FILE_BYTES) return Response.json({ error: 'Файл больше 5 МБ' }, { status: 413 })
      const ct = contentTypeFor(path)
      const headers: Record<string, string> = {
        'Content-Type': ct,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=300',
      }
      if (ct === 'image/svg+xml') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'"
      return new Response(bytes, { status: 200, headers })
    }

    if (action === 'commits') {
      const branch = (url.searchParams.get('branch') ?? 'main').trim()
      const path = (url.searchParams.get('path') ?? '').trim()
      if (!isValidBranch(branch) || !isValidRepoPath(path)) return Response.json({ error: 'Некорректный путь или ветка' }, { status: 400 })
      const res = await fetcher(`${base}/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=1`, {
        headers: ghHeaders(token),
      })
      if (!res.ok) return ghError(res)
      const list = (await res.json()) as {
        sha?: string
        html_url?: string
        commit?: { message?: string; author?: { name?: string; date?: string } }
      }[]
      const top = Array.isArray(list) ? list[0] : undefined
      const commit: GhCommitInfo | null = top?.sha
        ? {
            sha: top.sha,
            date: top.commit?.author?.date ?? '',
            message: (top.commit?.message ?? '').split('\n')[0],
            author: top.commit?.author?.name ?? '',
            url: top.html_url ?? `https://github.com/${repo}/commit/${top.sha}`,
          }
        : null
      return Response.json({ commit }, { headers: { 'Cache-Control': 'private, max-age=120' } })
    }

    // action === 'items' (batch issue/PR/commit statuses)
    const rawRefs = (url.searchParams.get('refs') ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, MAX_ITEMS_BATCH)
    const parsed = rawRefs.map((r) => REF_ITEM.exec(r)).filter((m): m is RegExpExecArray => !!m)
    const items: Record<string, GhItemInfo> = {}
    await Promise.all(
      parsed.map(async (m) => {
        const kind = m[1].toLowerCase() as GhItemKind
        const id = m[2]
        const key = `${kind}:${id}`
        try {
          if (kind === 'commit') {
            const r = await fetcher(`${base}/repos/${repo}/commits/${encodeURIComponent(id)}`, { headers: ghHeaders(token) })
            if (!r.ok) return
            const d = (await r.json()) as { sha?: string; html_url?: string; commit?: { message?: string; author?: { name?: string } } }
            items[key] = {
              kind: 'commit',
              id: (d.sha ?? id).slice(0, 7),
              state: 'commit',
              title: (d.commit?.message ?? '').split('\n')[0],
              author: d.commit?.author?.name,
              url: d.html_url ?? `https://github.com/${repo}/commit/${id}`,
            }
            return
          }
          const r = await fetcher(`${base}/repos/${repo}/issues/${encodeURIComponent(id)}`, { headers: ghHeaders(token) })
          if (!r.ok) return
          const d = (await r.json()) as {
            number?: number
            state?: string
            title?: string
            html_url?: string
            user?: { login?: string }
            pull_request?: { merged_at?: string | null }
          }
          const isPr = !!d.pull_request || kind === 'pr'
          let state: GhItemInfo['state'] = d.state === 'closed' ? 'closed' : 'open'
          if (isPr && state === 'closed') {
            if (d.pull_request?.merged_at) state = 'merged'
            else {
              const prRes = await fetcher(`${base}/repos/${repo}/pulls/${encodeURIComponent(id)}`, { headers: ghHeaders(token) })
              if (prRes.ok) {
                const pr = (await prRes.json()) as { merged?: boolean }
                if (pr.merged) state = 'merged'
              }
            }
          }
          items[key] = {
            kind: isPr ? 'pr' : 'issue',
            id: String(d.number ?? id),
            state,
            title: d.title ?? '',
            author: d.user?.login,
            url: d.html_url ?? `https://github.com/${repo}/${isPr ? 'pull' : 'issues'}/${id}`,
          }
        } catch {
          // skip failed item in batch
        }
      }),
    )
    return Response.json({ items }, { headers: { 'Cache-Control': 'private, max-age=120' } })
  }

  // Write endpoints: PR & Issue
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  if (who.readOnly) return Response.json({ error: 'Read-only: запись в GitHub запрещена' }, { status: 403 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const repo = typeof body?.repo === 'string' ? body.repo.trim() : ''
  const check = isRepoAllowed(repo, env, true, allowedOverride)
  if (!check.ok) return Response.json({ error: check.error }, { status: isValidRepo(repo) ? 403 : 400 })

  if (action === 'issue') {
    const title = typeof body?.title === 'string' ? body.title.trim() : ''
    const issueBody = typeof body?.body === 'string' ? body.body : ''
    const labels = Array.isArray(body?.labels) ? body.labels.filter((l): l is string => typeof l === 'string' && l.trim().length > 0).slice(0, 10) : undefined
    if (!title || title.length > 200) return Response.json({ error: 'Заголовок Issue: от 1 до 200 символов' }, { status: 400 })
    if (issueBody.length > MAX_ISSUE_BODY) return Response.json({ error: 'Текст Issue слишком длинный' }, { status: 413 })
    const res = await fetcher(`${base}/repos/${repo}/issues`, {
      method: 'POST',
      headers: ghHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title, body: issueBody, ...(labels?.length ? { labels } : {}) }),
    })
    if (!res.ok) return ghError(res)
    const d = (await res.json()) as { number: number; html_url: string; title: string; state: string }
    return Response.json({ number: d.number, url: d.html_url, title: d.title, state: d.state }, { status: 201 })
  }

  // action === 'pr'
  const baseBranch = typeof body?.baseBranch === 'string' && body.baseBranch.trim() ? body.baseBranch.trim() : 'main'
  let branchName = typeof body?.branchName === 'string' ? body.branchName.trim() : ''
  const path = typeof body?.path === 'string' ? body.path.trim() : ''
  const content = typeof body?.content === 'string' ? body.content : null
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  const prBody = typeof body?.body === 'string' ? body.body : ''
  if (!isValidBranch(baseBranch) || !isValidBranch(branchName)) return Response.json({ error: 'Некорректное имя ветки' }, { status: 400 })
  if (branchName === baseBranch) return Response.json({ error: 'Ветка PR должна отличаться от основной ветки' }, { status: 400 })
  if (!isAllowedPrExportPath(path)) return Response.json({ error: 'Для PR баланса разрешены только .json, .csv и .txt' }, { status: 400 })
  if (content === null || new TextEncoder().encode(content).byteLength > MAX_FILE_BYTES) return Response.json({ error: 'Некорректное содержимое файла' }, { status: 400 })
  if (!title || title.length > 200) return Response.json({ error: 'Укажите заголовок PR (до 200 символов)' }, { status: 400 })

  // 1. Get base branch SHA
  const refRes = await fetcher(`${base}/repos/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`, { headers: ghHeaders(token) })
  if (!refRes.ok) return ghError(refRes)
  const baseSha = ((await refRes.json()) as { object?: { sha?: string } }).object?.sha
  if (!baseSha) return Response.json({ error: 'Не удалось получить SHA основной ветки' }, { status: 502 })

  // 2. Create new branch (if already exists, add a short unique suffix)
  const createRef = (name: string) =>
    fetcher(`${base}/repos/${repo}/git/refs`, {
      method: 'POST',
      headers: ghHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ ref: `refs/heads/${name}`, sha: baseSha }),
    })
  let branchRes = await createRef(branchName)
  if (branchRes.status === 422) {
    branchName = `${branchName}-${crypto.randomUUID().slice(0, 4)}`
    branchRes = await createRef(branchName)
  }
  if (!branchRes.ok) return ghError(branchRes)

  // 3. Read existing file SHA on that branch (avoids 409 Conflict when updating an existing balance file)
  let existingSha: string | undefined
  const curRes = await fetcher(`${base}/repos/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(branchName)}`, {
    headers: ghHeaders(token),
  })
  if (curRes.ok) {
    const cur = (await curRes.json().catch(() => null)) as { sha?: string } | null
    if (typeof cur?.sha === 'string') existingSha = cur.sha
  }

  // 4. Commit file
  const putRes = await fetcher(`${base}/repos/${repo}/contents/${encodePath(path)}`, {
    method: 'PUT',
    headers: ghHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      message: `${title} (Bedrock: ${who.name})`,
      content: toBase64Utf8(content),
      branch: branchName,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  })
  if (!putRes.ok) return ghError(putRes)

  // 5. Open Pull Request
  const prRes = await fetcher(`${base}/repos/${repo}/pulls`, {
    method: 'POST',
    headers: ghHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title, body: prBody, head: branchName, base: baseBranch }),
  })
  if (!prRes.ok) return ghError(prRes)
  const pr = (await prRes.json()) as { number: number; html_url: string }
  return Response.json({ number: pr.number, url: pr.html_url, branch: branchName }, { status: 201 })
}
