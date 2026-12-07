// Google sign-in for a desktop app: the system browser, a one-time loopback address and PKCE (RFC 8252).
// The ID token (a JWT Google signs) is what the sync server checks; the refresh token keeps the session.
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { authCallbackPage } from './googlePage.ts'

export { authCallbackPage }

export type SignInOptions = { lang?: 'ru' | 'en'; theme?: 'light' | 'dark' | 'auto' }

// "Desktop app" clients in Google Cloud. Google treats their secret as public: it ships inside every installed app.
const CLIENT_ID = import.meta.env?.MAIN_VITE_GOOGLE_CLIENT_ID ?? ''
const CLIENT_SECRET = import.meta.env?.MAIN_VITE_GOOGLE_CLIENT_SECRET ?? '' // env is undefined in node tests
export const googleConfigured = !!CLIENT_ID

export type Tokens = { idToken: string; refreshToken?: string; expires: number }
export type Profile = { email: string; name: string; picture?: string }

const b64url = (b: Buffer) => b.toString('base64url')

/** The account in an ID token (not verified here: it came straight from Google over TLS; the server verifies it). */
export function profileOf(idToken: string): Profile & { exp: number } {
  const p = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>
  const email = typeof p.email === 'string' ? p.email : ''
  const rawPic = typeof p.picture === 'string' ? p.picture.trim() : ''
  const picture = rawPic.length <= 500 && /^https:\/\/[^\s"'<>]+$/.test(rawPic) ? rawPic : undefined
  return {
    email,
    name: (typeof p.name === 'string' && p.name) || email.split('@')[0],
    ...(picture ? { picture } : {}),
    exp: typeof p.exp === 'number' ? p.exp * 1000 : 0,
  }
}

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...body }),
  })
  const json = (await res.json().catch(() => ({}))) as { id_token?: string; refresh_token?: string; error?: string }
  if (!res.ok || !json.id_token) throw Object.assign(new Error(json.error || `Google: ${res.status}`), { code: json.error })
  return { idToken: json.id_token, refreshToken: json.refresh_token, expires: profileOf(json.id_token).exp }
}

const CALLBACK_CSP =
  "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; script-src 'unsafe-inline'"

function sendHtml(res: ServerResponse, html: string): Promise<void> {
  return new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    res.once('close', finish)
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': CALLBACK_CSP,
    })
    res.end(html, finish)
  })
}

/** Opens Google's sign-in page in the system browser (`open`) and waits up to 5 minutes for the answer. */
export function signIn(open: (url: string) => void, opts?: SignInOptions): Promise<Tokens> {
  const verifier = b64url(randomBytes(32))
  const state = b64url(randomBytes(16))
  return new Promise((resolve, reject) => {
    let handled = false
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/favicon.ico') return void res.writeHead(204).end()
      if (url.pathname !== '/') return void res.writeHead(404).end()
      if (handled) return void res.writeHead(409).end()
      handled = true
      clearTimeout(timer)

      const code = url.searchParams.get('code')
      const ok = !!code && url.searchParams.get('state') === state
      void (async () => {
        if (!ok) {
          const err = url.searchParams.get('error') || ''
          await sendHtml(res, authCallbackPage({ ok: false, error: err || undefined, lang: opts?.lang, theme: opts?.theme }))
          finish()
          return reject(new Error(err || 'Вход отменён'))
        }
        try {
          const tokens = await tokenRequest({ grant_type: 'authorization_code', code: code!, code_verifier: verifier, redirect_uri: redirect })
          const { email, name } = profileOf(tokens.idToken)
          await sendHtml(res, authCallbackPage({ ok: true, profile: { email, name }, lang: opts?.lang, theme: opts?.theme }))
          finish()
          resolve(tokens)
        } catch (e) {
          const msg = (e as Error).message || 'Не удалось завершить вход'
          await sendHtml(res, authCallbackPage({ ok: false, error: msg, lang: opts?.lang, theme: opts?.theme }))
          finish()
          reject(e)
        }
      })()
    })
    let redirect = ''
    const timer = setTimeout(() => (finish(), reject(new Error('Время входа истекло'))), 5 * 60_000)
    const finish = () => (clearTimeout(timer), server.close())
    server.listen(0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}`
      const params = new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: redirect,
        response_type: 'code',
        scope: 'openid email profile',
        code_challenge: b64url(createHash('sha256').update(verifier).digest()),
        code_challenge_method: 'S256',
        state,
        access_type: 'offline', // a refresh token: the session survives restarts
        prompt: 'select_account consent',
      })
      open(`https://accounts.google.com/o/oauth2/v2/auth?${params}`)
    })
    server.on('error', (e) => (finish(), reject(e)))
  })
}

/** A fresh ID token. Fails with code 'invalid_grant' when the session was revoked or expired. */
export const refresh = (refreshToken: string) => tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken })

/** Ends the session at Google too (best effort). */
export async function revoke(token: string) {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => {})
}

/** True when the account was not used for longer than `days` (0: never signs out). */
export const idleExpired = (lastActive: number, now: number, days: number) => days > 0 && now - lastActive > days * 86_400_000
