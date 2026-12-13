// Google PKCE OAuth, encrypted/local MCP session persistence, and server vault verification.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { profileOf, type Profile } from '../../app/src/main/google.ts'
import { authCallbackPage } from '../../app/src/main/googlePage.ts'
import { ToolError } from './protocol.ts'

const execFileAsync = promisify(execFile)

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const SIGNIN_TIMEOUT_MS = 5 * 60 * 1000
const REFRESH_BUFFER_MS = 2 * 60 * 1000

export type GoogleAccountSession = Profile & {
  refreshToken: string
}

export type McpSession = {
  serverUrl?: string
  vaultId?: string
  vaultPath?: string
  unityRoot?: string
  account?: GoogleAccountSession
  updatedAt?: number
}

export type OAuthConfig = {
  clientId: string
  clientSecret: string
  defaultServerUrl?: string
  source: 'override' | 'env' | 'app-env' | 'none'
}

export type GoogleAuthOptions = {
  sessionPath?: string
  profile?: string
  clientId?: string
  clientSecret?: string
  defaultServerUrl?: string
  fetch?: typeof fetch
  openBrowser?: (url: string) => Promise<void>
  timeoutMs?: number
}

export type VaultWhoamiResult = {
  ok: boolean
  status: number
  user?: { email?: string; name?: string; picture?: string }
  error?: string
}

export type PendingGoogleLogin = {
  authUrl: string
  redirectUri: string
  waitForCompletion: () => Promise<{ account: Profile; expires: number; session: McpSession }>
  handleCallback: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  cancel: (reason?: string) => void
}

const b64url = (b: Buffer) => b.toString('base64url')

export async function launchOsTarget(target: string): Promise<void> {
  if (process.platform === 'win32') {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:BEDROCK_OPEN_TARGET'],
      { env: { ...process.env, BEDROCK_OPEN_TARGET: target } },
    )
    return
  }
  if (process.platform === 'darwin') {
    await execFileAsync('open', [target])
    return
  }
  await execFileAsync('xdg-open', [target])
}

export function defaultMcpSessionPath(profile?: string): string {
  const suffix = profile && /^[\w-]{1,64}$/.test(profile) ? `-${profile}` : ''
  const dirName = `Bedrock-MCP${suffix}`
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, dirName, 'session.json')
}

function parseDotEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

function readRepoAppEnv(): Record<string, string> {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const candidate = resolve(here, '..', '..', 'app', '.env.local')
    if (!existsSync(candidate)) return {}
    return parseDotEnv(readFileSync(candidate, 'utf8'))
  } catch {
    return {}
  }
}

export function resolveOAuthConfig(overrides?: { clientId?: string; clientSecret?: string; serverUrl?: string }): OAuthConfig {
  const envClientId = process.env.BEDROCK_GOOGLE_CLIENT_ID || process.env.MAIN_VITE_GOOGLE_CLIENT_ID || ''
  const envSecret = process.env.BEDROCK_GOOGLE_CLIENT_SECRET || process.env.MAIN_VITE_GOOGLE_CLIENT_SECRET || ''
  const envServer = process.env.BEDROCK_SERVER_URL || process.env.VITE_DEFAULT_SERVER || ''

  const appEnv = !envClientId || !envServer ? readRepoAppEnv() : {}

  const clientId = (overrides?.clientId || envClientId || appEnv.MAIN_VITE_GOOGLE_CLIENT_ID || '').trim()
  const clientSecret = (overrides?.clientSecret || envSecret || appEnv.MAIN_VITE_GOOGLE_CLIENT_SECRET || '').trim()
  const defaultServerUrl = (overrides?.serverUrl || envServer || appEnv.VITE_DEFAULT_SERVER || '').trim().replace(/\/+$/, '') || undefined

  const source: OAuthConfig['source'] = overrides?.clientId
    ? 'override'
    : envClientId
      ? 'env'
      : appEnv.MAIN_VITE_GOOGLE_CLIENT_ID
        ? 'app-env'
        : 'none'

  return { clientId, clientSecret, defaultServerUrl, source }
}

export async function verifyVaultAccess(
  serverUrl: string,
  vaultId: string,
  bearer: string | null,
  opts?: { devUser?: string; fetchFn?: typeof fetch },
): Promise<VaultWhoamiResult> {
  const fetchFn = opts?.fetchFn ?? fetch
  const base = serverUrl.replace(/\/+$/, '')
  const url = new URL(`/v/${encodeURIComponent(vaultId)}/whoami`, base)
  const headers: Record<string, string> = {}
  if (bearer) headers.Authorization = `Bearer ${bearer}`
  else if (opts?.devUser) url.searchParams.set('user', opts.devUser)

  let res: Response
  try {
    res = await fetchFn(url.toString(), { headers, signal: AbortSignal.timeout(10_000) })
  } catch (e) {
    return {
      ok: false,
      status: 0,
      error: `Не удалось подключиться к серверу ${base}: ${e instanceof Error ? e.message : String(e)}`,
    }
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    body = {}
  }

  if (!res.ok) {
    const serverMsg = typeof body.error === 'string' ? body.error : res.statusText
    return { ok: false, status: res.status, error: serverMsg || `HTTP ${res.status}` }
  }

  return {
    ok: true,
    status: res.status,
    user: {
      ...(typeof body.email === 'string' ? { email: body.email } : {}),
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.picture === 'string' ? { picture: body.picture } : {}),
    },
  }
}

export class GoogleAuthManager {
  readonly sessionPath: string
  private opts: GoogleAuthOptions
  private session: McpSession = {}
  private cachedToken: { idToken: string; expires: number } | null = null
  private refreshPromise: Promise<string> | null = null
  private pending: PendingGoogleLogin | null = null
  private completedPending: { account: Profile; expires: number; session: McpSession; at: number } | null = null
  private fetchFn: typeof fetch
  private openBrowser: (url: string) => Promise<void>

  constructor(opts: GoogleAuthOptions = {}) {
    this.opts = { ...opts }
    this.sessionPath = opts.sessionPath || process.env.BEDROCK_MCP_SESSION || defaultMcpSessionPath(opts.profile)
    this.fetchFn = opts.fetch ?? fetch
    this.openBrowser = opts.openBrowser ?? launchOsTarget
    this.reloadSession()
  }

  reloadSession(): McpSession {
    if (!existsSync(this.sessionPath)) {
      this.session = {}
      return this.session
    }
    try {
      const parsed = JSON.parse(readFileSync(this.sessionPath, 'utf8')) as McpSession
      if (parsed && typeof parsed === 'object') {
        this.session = {
          ...(typeof parsed.serverUrl === 'string' ? { serverUrl: parsed.serverUrl.replace(/\/+$/, '') } : {}),
          ...(typeof parsed.vaultId === 'string' ? { vaultId: parsed.vaultId } : {}),
          ...(typeof parsed.vaultPath === 'string' ? { vaultPath: parsed.vaultPath } : {}),
          ...(typeof parsed.unityRoot === 'string' ? { unityRoot: parsed.unityRoot } : {}),
          ...(parsed.account && typeof parsed.account.refreshToken === 'string' && parsed.account.refreshToken
            ? {
                account: {
                  email: String(parsed.account.email ?? ''),
                  name: String(parsed.account.name ?? ''),
                  ...(typeof parsed.account.picture === 'string' ? { picture: parsed.account.picture } : {}),
                  refreshToken: parsed.account.refreshToken,
                },
              }
            : {}),
          ...(typeof parsed.updatedAt === 'number' ? { updatedAt: parsed.updatedAt } : {}),
        }
      } else {
        this.session = {}
      }
    } catch {
      this.session = {}
    }
    return this.session
  }

  private persistSession(): void {
    const clean: McpSession = {
      ...(this.session.serverUrl ? { serverUrl: this.session.serverUrl } : {}),
      ...(this.session.vaultId ? { vaultId: this.session.vaultId } : {}),
      ...(this.session.vaultPath ? { vaultPath: this.session.vaultPath } : {}),
      ...(this.session.unityRoot ? { unityRoot: this.session.unityRoot } : {}),
      ...(this.session.account ? { account: this.session.account } : {}),
      updatedAt: Date.now(),
    }
    this.session = clean
    mkdirSync(dirname(this.sessionPath), { recursive: true, mode: 0o700 })
    const tmp = `${this.sessionPath}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    try {
      renameSync(tmp, this.sessionPath)
    } catch {
      writeFileSync(this.sessionPath, JSON.stringify(clean, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      try {
        rmSync(tmp, { force: true })
      } catch {
        /* best effort cleanup */
      }
    }
  }

  getSession(): Readonly<McpSession> {
    return this.session
  }

  isSignedIn(): boolean {
    return Boolean(this.session.account?.refreshToken)
  }

  getOAuthConfig(overrides?: { clientId?: string; clientSecret?: string; serverUrl?: string }): OAuthConfig {
    return resolveOAuthConfig({
      clientId: overrides?.clientId ?? this.opts.clientId,
      clientSecret: overrides?.clientSecret ?? this.opts.clientSecret,
      serverUrl: overrides?.serverUrl ?? this.session.serverUrl ?? this.opts.defaultServerUrl,
    })
  }

  getPendingLogin(): PendingGoogleLogin | null {
    return this.pending
  }

  consumeCompletedLogin(): { account: Profile; expires: number; session: McpSession } | null {
    const done = this.completedPending
    this.completedPending = null
    if (!done || Date.now() - done.at >= (this.opts.timeoutMs ?? SIGNIN_TIMEOUT_MS)) return null
    return { account: done.account, expires: done.expires, session: done.session }
  }

  saveSelection(selection: { serverUrl?: string | null; vaultId?: string | null; vaultPath?: string | null; unityRoot?: string | null }): McpSession {
    if (selection.serverUrl !== undefined) {
      this.session.serverUrl = selection.serverUrl ? selection.serverUrl.replace(/\/+$/, '') : undefined
    }
    if (selection.vaultId !== undefined) {
      this.session.vaultId = selection.vaultId || undefined
    }
    if (selection.vaultPath !== undefined) {
      this.session.vaultPath = selection.vaultPath || undefined
    }
    if (selection.unityRoot !== undefined) {
      this.session.unityRoot = selection.unityRoot || undefined
    }
    this.persistSession()
    return this.session
  }

  async getIdToken(): Promise<string | null> {
    const refreshToken = this.session.account?.refreshToken
    if (!refreshToken) return null
    if (this.cachedToken && Date.now() < this.cachedToken.expires - REFRESH_BUFFER_MS) {
      return this.cachedToken.idToken
    }
    if (!this.refreshPromise) {
      this.refreshPromise = this.performRefresh(refreshToken).finally(() => {
        this.refreshPromise = null
      })
    }
    return this.refreshPromise
  }

  private async performRefresh(refreshToken: string): Promise<string> {
    const { clientId, clientSecret } = this.getOAuthConfig()
    if (!clientId) {
      throw new ToolError('Google OAuth Client ID не настроен (укажите BEDROCK_GOOGLE_CLIENT_ID или MAIN_VITE_GOOGLE_CLIENT_ID).')
    }
    const body = new URLSearchParams({
      client_id: clientId,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    })
    const res = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    const data = (await res.json()) as { id_token?: string; expires_in?: number; error?: string; error_description?: string }
    if (!res.ok || !data.id_token) {
      if (data.error === 'invalid_grant' || data.error === 'unauthorized_client') {
        this.cachedToken = null
        delete this.session.account
        this.persistSession()
        throw new ToolError(`Google-сессия истекла или была отозвана (${data.error}). Войдите заново через auth_google_login.`)
      }
      throw new ToolError(`Не удалось обновить Google ID token: ${data.error_description || data.error || res.status}`)
    }
    const prof = profileOf(data.id_token)
    const expires = prof.exp ? prof.exp * 1000 : Date.now() + (data.expires_in ?? 3600) * 1000
    this.cachedToken = { idToken: data.id_token, expires }
    if (this.session.account) {
      this.session.account = {
        email: prof.email || this.session.account.email,
        name: prof.name || this.session.account.name,
        ...(prof.picture ? { picture: prof.picture } : {}),
        refreshToken,
      }
      this.persistSession()
    }
    return data.id_token
  }

  async startLogin(opts?: {
    lang?: 'ru' | 'en'
    clientId?: string
    clientSecret?: string
    skipListen?: boolean
    openBrowser?: boolean
  }): Promise<PendingGoogleLogin> {
    if (this.pending) return this.pending
    this.completedPending = null

    const cfg = this.getOAuthConfig({ clientId: opts?.clientId, clientSecret: opts?.clientSecret })
    if (!cfg.clientId) {
      throw new ToolError(
        'Google OAuth не настроен: задайте BEDROCK_GOOGLE_CLIENT_ID (и опционально BEDROCK_GOOGLE_CLIENT_SECRET) или передайте client_id.',
      )
    }

    const lang = opts?.lang ?? 'ru'
    const verifier = b64url(randomBytes(32))
    const challenge = b64url(createHash('sha256').update(verifier).digest())
    const state = b64url(randomBytes(16))
    const timeoutMs = this.opts.timeoutMs ?? SIGNIN_TIMEOUT_MS

    let server: ReturnType<typeof createServer> | null = null
    let redirectUri = 'http://127.0.0.1/callback'

    let resolveWait!: (res: { account: Profile; expires: number; session: McpSession }) => void
    let rejectWait!: (err: Error) => void
    const waitPromise = new Promise<{ account: Profile; expires: number; session: McpSession }>((resolveFn, rejectFn) => {
      resolveWait = resolveFn
      rejectWait = rejectFn
    })
    // Avoid UnhandledRejection crashes if caller started with mode='start' and timed out before polling wait.
    waitPromise.catch(() => undefined)

    let finished = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (this.pending === pending) this.pending = null
      try {
        server?.close()
      } catch {
        /* ignore */
      }
      server = null
    }

    const fail = (err: Error) => {
      if (finished) return
      finished = true
      cleanup()
      rejectWait(err)
    }

    const handleCallback = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const sendHtml = (status: number, html: string) => {
        res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
        res.end(html)
      }
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404)
        res.end()
        return
      }
      const err = reqUrl.searchParams.get('error')
      if (err) {
        sendHtml(200, authCallbackPage({ ok: false, error: err, lang }))
        fail(new ToolError(err === 'access_denied' ? 'Вход через Google отменён пользователем.' : `Google OAuth: ${err}`))
        return
      }
      const code = reqUrl.searchParams.get('code')
      const returnedState = reqUrl.searchParams.get('state')
      if (!code || returnedState !== state) {
        sendHtml(400, authCallbackPage({ ok: false, error: 'Некорректный параметр авторизации (state/code)', lang }))
        fail(new ToolError('Некорректный ответ авторизации Google'))
        return
      }
      try {
        const body = new URLSearchParams({
          client_id: cfg.clientId,
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
        })
        const tokenRes = await this.fetchFn(TOKEN_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        })
        const tokenData = (await tokenRes.json()) as {
          id_token?: string
          refresh_token?: string
          expires_in?: number
          error?: string
          error_description?: string
        }
        if (!tokenRes.ok || !tokenData.id_token) {
          throw new Error(tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`)
        }
        if (!tokenData.refresh_token) {
          throw new Error('Google не выдал refresh_token — попробуйте войти снова и подтвердить доступ.')
        }
        const profile = profileOf(tokenData.id_token)
        const expires = profile.exp ? profile.exp * 1000 : Date.now() + (tokenData.expires_in ?? 3600) * 1000
        this.cachedToken = { idToken: tokenData.id_token, expires }
        this.session.account = {
          email: profile.email,
          name: profile.name,
          ...(profile.picture ? { picture: profile.picture } : {}),
          refreshToken: tokenData.refresh_token,
        }
        if (!this.session.serverUrl && cfg.defaultServerUrl) {
          this.session.serverUrl = cfg.defaultServerUrl
        }
        this.persistSession()
        sendHtml(200, authCallbackPage({ ok: true, profile: { email: profile.email, name: profile.name }, lang }))
        if (!finished) {
          finished = true
          cleanup()
          const result = { account: profile, expires, session: this.session }
          this.completedPending = { ...result, at: Date.now() }
          resolveWait(result)
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        sendHtml(400, authCallbackPage({ ok: false, error: msg, lang }))
        fail(new ToolError(`Ошибка обмена кода Google OAuth: ${msg}`))
      }
    }

    if (!opts?.skipListen) {
      server = createServer((req, res) => {
        void handleCallback(req, res)
      })
      await new Promise<void>((resolveBind, rejectBind) => {
        server!.once('error', rejectBind)
        server!.listen(0, '127.0.0.1', () => {
          server!.off('error', rejectBind)
          resolveBind()
        })
      })
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      redirectUri = `http://127.0.0.1:${port}/callback`
    }

    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      prompt: 'consent',
    })
    const authUrl = `${AUTH_URL}?${params}`

    timer = setTimeout(() => {
      fail(new ToolError('Время ожидания входа через Google истекло (5 минут). Повторите auth_google_login.'))
    }, timeoutMs)
    timer.unref?.()

    const pending: PendingGoogleLogin = {
      authUrl,
      redirectUri,
      waitForCompletion: () => waitPromise,
      handleCallback,
      cancel: (reason) => fail(new ToolError(reason || 'Вход через Google отменён.')),
    }
    this.pending = pending

    if (opts?.openBrowser !== false) {
      try {
        await this.openBrowser(authUrl)
      } catch (e) {
        cleanup()
        throw new ToolError(`Не удалось открыть браузер для Google-авторизации: ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    return pending
  }

  async login(opts?: { lang?: 'ru' | 'en'; clientId?: string; clientSecret?: string }): Promise<{ account: Profile; expires: number; session: McpSession }> {
    const flow = await this.startLogin(opts)
    const res = await flow.waitForCompletion()
    this.completedPending = null
    return res
  }

  async logout(opts?: { clearVault?: boolean }): Promise<void> {
    this.pending?.cancel('Выход из аккаунта')
    this.completedPending = null
    const refreshToken = this.session.account?.refreshToken
    this.cachedToken = null
    delete this.session.account
    if (opts?.clearVault) {
      delete this.session.serverUrl
      delete this.session.vaultId
      delete this.session.vaultPath
      delete this.session.unityRoot
    }
    this.persistSession()
    if (refreshToken) {
      await this.fetchFn(REVOKE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken }).toString(),
      }).catch(() => undefined)
    }
  }
}
