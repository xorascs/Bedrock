// The Android app and the server: sign-in (the vault's access key, or Google through Credential Manager), attachments,
// version history, WebSocket tickets. The server allows the WebView's origin (server/src/cors.ts).
import { CapacitorHttp, registerPlugin } from '@capacitor/core'
import { SocialLogin } from '@capgo/capacitor-social-login'
import { fromBase64, sha256, toBase64, vaultFiles } from './files'
import { activeVault, readKey, stored } from './store'

/** The "Web application" OAuth client the server accepts (server/wrangler.jsonc GOOGLE_CLIENT_ID); none: no Google sign-in. */
const WEB_CLIENT_ID = (import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID as string | undefined) || ''
export const googleAvailable = !!WEB_CLIENT_ID

const MAX_ATTACHMENT = 50 * 1024 * 1024 // the server refuses bigger files
const HASH = /^[0-9a-f]{64}$/
const DOC_ID = /^[\w-]{1,64}$/

let accessKey: string | null = null
/** Reads the active vault's access key from the Keystore (once at start; setConfig reloads the page). */
export async function loadKey() {
  const v = activeVault()
  accessKey = v ? await readKey(v) : null
}
export const hasKey = () => !!accessKey

// --- Google ---

const TOKEN_KEY = 'bedrock.google.idToken'
let idToken: { token: string; exp: number } | null = (() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) ?? 'null') as { token?: unknown; exp?: unknown } | null
    return saved && typeof saved.token === 'string' && typeof saved.exp === 'number' && saved.exp - Date.now() > 2 * 60_000
      ? { token: saved.token, exp: saved.exp }
      : null
  } catch {
    return null
  }
})()
let refreshing: Promise<string | null> | null = null
let initialized: Promise<void> | null = null

/** A JWT's claims (the server verifies it; here only to know the account and when it expires). */
export function jwtClaims(token: string): { email: string; name: string; picture?: string; exp: number } {
  const payload = token.split('.')[1] ?? '' // base64url; atob forgives the missing "=" padding
  const p = JSON.parse(new TextDecoder().decode(fromBase64(payload.replace(/-/g, '+').replace(/_/g, '/')))) as Record<string, unknown>
  const email = typeof p.email === 'string' ? p.email : ''
  const rawPic = typeof p.picture === 'string' ? p.picture.trim() : ''
  const picture = rawPic.length <= 500 && /^https:\/\/[^\s"'<>]+$/.test(rawPic) ? rawPic : undefined
  return { email, name: (typeof p.name === 'string' && p.name) || email.split('@')[0], ...(picture ? { picture } : {}), exp: typeof p.exp === 'number' ? p.exp * 1000 : 0 }
}

/** Signs in with Google; `silent`: with the account already chosen, without asking (to renew the ID token). */
export async function googleSignIn(silent: boolean): Promise<string> {
  initialized ??= SocialLogin.initialize({ google: { webClientId: WEB_CLIENT_ID, skipAuthOnlyAuthorizationAfterSignIn: true } })
  await initialized
  // style: 'bottom' is required on Android so GoogleProvider uses GetGoogleIdOption (autoSelectEnabled) instead of GetSignInWithGoogleOption.
  const options = silent ? { style: 'bottom' as const, filterByAuthorizedAccounts: true, autoSelectEnabled: true } : {}
  const res = await SocialLogin.login({ provider: 'google', options })
  const token = (res.result as { idToken?: string | null }).idToken
  if (!token) throw new Error('Google не выдал вход')
  idToken = { token, exp: jwtClaims(token).exp }
  try {
    sessionStorage.setItem(TOKEN_KEY, JSON.stringify(idToken))
  } catch {}
  return token
}

export async function googleSignOut() {
  idToken = null
  try {
    sessionStorage.removeItem(TOKEN_KEY)
  } catch {}
  await SocialLogin.logout({ provider: 'google' }).catch(() => {})
}

/** What the server gets as "Authorization: Bearer": the vault's key, else a fresh Google ID token. */
async function bearer(): Promise<string | null> {
  if (accessKey) return accessKey
  if (!stored.account || !googleAvailable) return null
  if (idToken && idToken.exp - Date.now() > 2 * 60_000) return idToken.token
  refreshing ??= googleSignIn(true)
    .catch((e) => (console.warn('Bedrock: Google sign-in renewal failed', e), null))
    .finally(() => (refreshing = null))
  return refreshing
}
const auth = async (): Promise<Record<string, string>> => {
  const token = await bearer()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

// --- server ---

function server(path: string): URL {
  const v = activeVault()
  if (!v) throw new Error('Нет хранилища')
  const url = new URL(path, v.serverUrl.replace(/^ws/, 'http'))
  url.searchParams.set('user', v.userName) // read by the local dev server only
  return url
}
const vaultPath = (rest: string) => `/v/${activeVault()?.vaultId}/${rest}`

/** A server on this computer or the emulator's host (wrangler dev) needs no sign-in. */
export const isLocal = (serverUrl: string) => /^(http|ws):\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)[:/]/.test(serverUrl)

/** A server at home or on this computer: Android 17+ lets the app reach it only after the person allows it. */
const onHomeNetwork = (serverUrl: string) =>
  /^(http|ws)s?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|[^/:]+\.local[:/]|\[f[cd])/i.test(serverUrl)
const LocalNetwork = registerPlugin<{ requestPermissions(): Promise<unknown> }>('LocalNetwork') // android/…/LocalNetworkPlugin.java
/** Asks for "nearby devices / local network" when the vault's server is there (no prompt once allowed, or on older Android). */
export async function allowHomeNetwork(serverUrl: string) {
  if (onHomeNetwork(serverUrl)) await LocalNetwork.requestPermissions().catch((e) => console.warn('Bedrock: local network permission', e))
}

export async function checkServer(): Promise<{ name: string; readOnly: boolean; isAdmin?: boolean } | string> {
  if (!activeVault()) return 'Нет хранилища'
  try {
    const res = await fetch(server(vaultPath('whoami')), { headers: await auth() })
    if (res.status === 401) return stored.account && !accessKey ? `Сервер не пускает ${stored.account.email}: попросите владельца добавить этот аккаунт` : 'Сервер не принял ключ доступа'
    if (!res.ok) return `Сервер ответил ${res.status}`
    return (await res.json()) as { name: string; readOnly: boolean; isAdmin?: boolean }
  } catch {
    return 'Сервер недоступен'
  }
}

export async function admin(path: string, init: RequestInit = {}): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  if (!activeVault()) return { ok: false, error: 'Нет хранилища' }
  try {
    const res = await fetch(server(path), { ...init, headers: { ...(await auth()), ...(init.headers as Record<string, string>) } })
    const data = (await res.json().catch(() => null)) as { error?: string } | null
    return res.ok ? { ok: true, data } : { ok: false, error: data?.error || `Сервер ответил ${res.status}` }
  } catch {
    return { ok: false, error: 'Сервер недоступен' }
  }
}

export async function createOnce(id: string, path: string): Promise<{ id: string; created: boolean }> {
  if (!DOC_ID.test(id) || typeof path !== 'string') throw new Error('Bad file')
  const res = await fetch(server(vaultPath('create')), { method: 'POST', headers: { ...(await auth()), 'Content-Type': 'application/json' }, body: JSON.stringify({ id, path }) })
  if (!res.ok) throw new Error(`Сервер ответил ${res.status}`)
  return res.json()
}

export async function history(docId: string) {
  if (!/^[\w-]{1,64}(:[\w-]{1,32})?$/.test(docId)) throw new Error('Bad document')
  const res = await fetch(server(vaultPath(`history/${docId}`)), { headers: await auth() })
  if (!res.ok) throw new Error(`Сервер ответил ${res.status}`)
  return res.json()
}

export async function ghRequest(endpoint: string, init?: { method?: 'GET' | 'POST'; body?: string; etag?: string; binary?: boolean }) {
  if (!activeVault()) return { status: 0, error: 'Нет хранилища' }
  if (!endpoint.startsWith('/gh/')) return { status: 400, error: 'Некорректный адрес' }
  try {
    const headers: Record<string, string> = { ...(await auth()) }
    if (init?.etag) headers['If-None-Match'] = init.etag
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(server(vaultPath(endpoint.slice(1))), { method: init?.method ?? 'GET', headers, body: init?.body, cache: 'no-store' })
    const etag = res.headers.get('ETag') ?? undefined
    const contentType = res.headers.get('Content-Type') ?? undefined
    if (res.status === 304) return { status: 304, etag }
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null
      return { status: res.status, error: data?.error || `Сервер ответил ${res.status}` }
    }
    if (init?.binary) return { status: res.status, etag, contentType, bytes: new Uint8Array(await res.arrayBuffer()) }
    return { status: res.status, etag, contentType, text: await res.text() }
  } catch {
    return { status: 0, error: 'Сервер недоступен' }
  }
}

// shortcut: attachments pass through JS memory (fetch + base64, up to ~3× a 50 MB file); move to @capacitor/file-transfer if low-memory phones struggle
/** 'ok' | 'changed' | 'too-large' | 'error <status>'; throws when offline. */
export async function uploadBlob(rel: string, hash: string): Promise<string> {
  if (!HASH.test(hash)) throw new Error('Bad upload')
  const bytes = await vaultFiles.readBytes(rel)
  if (!bytes) return 'changed'
  if (bytes.length > MAX_ATTACHMENT) return 'too-large'
  if ((await sha256(bytes)) !== hash) return 'changed'
  const url = server(vaultPath(`blob/${hash}`))
  const head = await fetch(url, { method: 'HEAD', headers: await auth() })
  if (head.status === 200) return 'ok'
  if (head.status !== 404) return `error ${head.status}`
  const put = await fetch(url, { method: 'PUT', headers: await auth(), body: bytes as Uint8Array<ArrayBuffer> })
  return put.ok ? 'ok' : `error ${put.status}`
}

/** 'ok' | 'missing' (not uploaded yet) | 'corrupt' | 'error <status>'; throws when offline. */
export async function downloadBlob(rel: string, hash: string): Promise<string> {
  if (!HASH.test(hash)) throw new Error('Bad download')
  const res = await fetch(server(vaultPath(`blob/${hash}`)), { headers: await auth() })
  if (res.status === 404) return 'missing'
  if (!res.ok) return `error ${res.status}`
  const bytes = new Uint8Array(await res.arrayBuffer())
  if ((await sha256(bytes)) !== hash) return 'corrupt'
  await vaultFiles.writeBytes(rel, bytes)
  return 'ok'
}

/** The sync socket's address with a fresh single-use ticket (the WebView can't send "Authorization" on a WebSocket). */
export async function socketUrl(url: string): Promise<string> {
  const ws = new URL(url)
  const ticketUrl = new URL(`${ws.pathname}/ticket${ws.search}`, url.replace(/^ws/, 'http'))
  const res = await fetch(ticketUrl, { method: 'POST', headers: await auth() })
  if (!res.ok) throw new Error(`No ticket: ${res.status}`)
  ws.searchParams.set('ticket', ((await res.json()) as { ticket: string }).ticket)
  return ws.toString()
}

/** Obsidian plugins' requestUrl: native HTTP, so web pages' CORS rules don't apply. Web addresses only. */
export async function pluginRequest(req: { url: string; method?: string; headers?: Record<string, string>; body?: string | ArrayBuffer }) {
  if (!/^https?:\/\//i.test(req.url)) throw new Error('Only web addresses')
  // shortcut: a binary body is sent as base64 text; plugins rarely post bytes, give it a native path if one does
  const data = typeof req.body === 'string' || req.body === undefined ? req.body : await toBase64(new Uint8Array(req.body))
  const res = await CapacitorHttp.request({ url: req.url, method: req.method ?? 'GET', headers: req.headers, data, responseType: 'arraybuffer' })
  const body = typeof res.data === 'string' ? fromBase64(res.data) : new TextEncoder().encode(JSON.stringify(res.data))
  return { status: res.status, headers: res.headers as Record<string, string>, body: body.buffer as ArrayBuffer }
}
