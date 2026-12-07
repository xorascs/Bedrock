// Browser authentication and server calls for Bedrock Web App.
// Security invariant: access keys and Google ID tokens are NEVER written to localStorage or IndexedDB.
// They live in JS memory + tab-scoped sessionStorage only and are cleared on tab close, sign-out, or idleDays expiry.
import type { StoredVault } from '../../app/src/main/config.ts'
import type { createBlobCache } from './blobs.ts'
import { type createVaultStore, sha256Hex } from './idb.ts'

const WEB_CLIENT_ID = ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_GOOGLE_WEB_CLIENT_ID ?? '').trim()
export const googleAvailable = !!WEB_CLIENT_ID

const MAX_ATTACHMENT = 50 * 1024 * 1024
const HASH = /^[0-9a-f]{64}$/
const DOC_ID = /^[\w-]{1,64}$/
const SESSION_KEY_PREFIX = 'bedrock.web.key.'
const SESSION_GOOGLE_TOKEN = 'bedrock.web.googleToken'

export type AuthSession = {
  getKey(localVaultId: string): string | null
  setKey(localVaultId: string, key: string | null): void
  getGoogleToken(): { token: string; exp: number } | null
  setGoogleToken(tok: { token: string; exp: number } | null): void
  clearAll(): void
}

/** Memory + tab-scoped sessionStorage secret holder (never touches localStorage). */
export function createSessionSecrets(storage?: Storage): AuthSession {
  const memKeys = new Map<string, string>()
  let memGoogle: { token: string; exp: number } | null = null
  const sess = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : undefined)

  const readSess = (k: string): string | null => {
    try {
      return sess?.getItem(k) ?? null
    } catch {
      return null
    }
  }
  const writeSess = (k: string, v: string | null) => {
    try {
      if (v === null) sess?.removeItem(k)
      else sess?.setItem(k, v)
    } catch {}
  }

  return {
    getKey(localVaultId: string) {
      const m = memKeys.get(localVaultId)
      if (m) return m
      const s = readSess(SESSION_KEY_PREFIX + localVaultId)
      if (s) memKeys.set(localVaultId, s)
      return s
    },
    setKey(localVaultId: string, key: string | null) {
      if (key) {
        memKeys.set(localVaultId, key)
        writeSess(SESSION_KEY_PREFIX + localVaultId, key)
      } else {
        memKeys.delete(localVaultId)
        writeSess(SESSION_KEY_PREFIX + localVaultId, null)
      }
    },
    getGoogleToken() {
      if (memGoogle && memGoogle.exp - Date.now() > 2 * 60_000) return memGoogle
      const raw = readSess(SESSION_GOOGLE_TOKEN)
      if (!raw) return null
      try {
        const parsed = JSON.parse(raw) as { token?: unknown; exp?: unknown }
        if (typeof parsed.token === 'string' && typeof parsed.exp === 'number' && parsed.exp - Date.now() > 2 * 60_000) {
          memGoogle = { token: parsed.token, exp: parsed.exp }
          return memGoogle
        }
      } catch {}
      return null
    },
    setGoogleToken(tok) {
      memGoogle = tok
      writeSess(SESSION_GOOGLE_TOKEN, tok ? JSON.stringify(tok) : null)
    },
    clearAll() {
      memKeys.clear()
      memGoogle = null
      try {
        if (sess) {
          for (const k of Object.keys(sess)) {
            if (k.startsWith(SESSION_KEY_PREFIX) || k === SESSION_GOOGLE_TOKEN) sess.removeItem(k)
          }
        }
      } catch {}
    },
  }
}

export function jwtClaims(token: string): { email: string; name: string; exp: number } {
  const payload = token.split('.')[1] ?? ''
  const pad = payload.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(pad)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const p = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
  const email = typeof p.email === 'string' ? p.email : ''
  return { email, name: (typeof p.name === 'string' && p.name) || email.split('@')[0], exp: typeof p.exp === 'number' ? p.exp * 1000 : 0 }
}

type GisApi = {
  accounts?: {
    id?: {
      initialize(opts: { client_id: string; callback: (res: { credential?: string }) => void; auto_select?: boolean; cancel_on_tap_outside?: boolean }): void
      prompt(cb?: (n: { isNotDisplayed?: () => boolean; isSkippedMoment?: () => boolean }) => void): void
      renderButton(el: HTMLElement, opts: Record<string, unknown>): void
      disableAutoSelect(): void
    }
  }
}

let gisLoad: Promise<GisApi> | null = null
function loadGis(): Promise<GisApi> {
  const w = window as unknown as { google?: GisApi }
  if (w.google?.accounts?.id) return Promise.resolve(w.google)
  return (gisLoad ??= new Promise<GisApi>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.defer = true
    s.referrerPolicy = 'no-referrer'
    s.onload = () => (w.google?.accounts?.id ? resolve(w.google) : reject(new Error('Google Identity Services unavailable')))
    s.onerror = () => {
      gisLoad = null
      reject(new Error('Не удалось загрузить Google Sign-In'))
    }
    document.head.append(s)
  }))
}

/** Interactive or silent Google ID token via Google Identity Services (no client secret, no localStorage refresh token). */
export async function requestGoogleIdToken(silent: boolean): Promise<string> {
  if (!WEB_CLIENT_ID) throw new Error('Вход через Google не настроен в этой веб-сборке')
  const g = await loadGis()
  const idApi = g.accounts?.id
  if (!idApi) throw new Error('Google Identity Services unavailable')
  return new Promise<string>((resolve, reject) => {
    let settled = false
    let overlay: HTMLDivElement | null = null
    const cleanup = () => {
      overlay?.remove()
      overlay = null
    }
    const finish = (err: Error | null, token?: string) => {
      if (settled) return
      settled = true
      cleanup()
      if (err) reject(err)
      else if (token) resolve(token)
      else reject(new Error('Google не выдал вход'))
    }
    idApi.initialize({
      client_id: WEB_CLIENT_ID,
      auto_select: silent,
      cancel_on_tap_outside: true,
      callback: (res) => finish(res.credential ? null : new Error('Google не выдал вход'), res.credential),
    })
    if (silent) {
      const timer = setTimeout(() => finish(new Error('Сессия Google истекла — войдите снова')), 6000)
      idApi.prompt((n) => {
        if (n.isNotDisplayed?.() || n.isSkippedMoment?.()) {
          clearTimeout(timer)
          finish(new Error('Сессия Google истекла — войдите снова'))
        }
      })
      return
    }
    // Interactive sign-in modal with official Google button so browsers blocking One Tap still work reliably.
    overlay = document.createElement('div')
    overlay.style.cssText = 'position:fixed;inset:0;z-index:999;background:rgba(13,26,30,.55);display:grid;place-items:center;padding:24px'
    const card = document.createElement('div')
    card.style.cssText = 'background:var(--surface,#fff);color:var(--text,#1f3038);border:1px solid var(--border,#d9e1e5);border-radius:16px;padding:24px;display:flex;flex-direction:column;align-items:center;gap:14px;min-width:280px;box-shadow:0 24px 60px rgba(0,0,0,.25)'
    const btnHost = document.createElement('div')
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = 'Отмена'
    cancel.style.cssText = 'padding:6px 14px;border-radius:8px;border:1px solid var(--border,#d9e1e5);background:transparent;color:inherit;cursor:pointer'
    cancel.onclick = () => finish(new Error('Вход отменён'))
    card.append(btnHost, cancel)
    overlay.append(card)
    overlay.onclick = (e) => e.target === overlay && finish(new Error('Вход отменён'))
    document.body.append(overlay)
    idApi.renderButton(btnHost, { theme: 'outline', size: 'large', width: 260 })
    idApi.prompt()
  })
}

export const isLocalServer = (serverUrl: string) => /^(http|ws):\/\/(localhost|127\.0\.0\.1)[:/]/.test(serverUrl)

export function createWebNet(deps: {
  activeVault: () => StoredVault | null
  hasAccount: () => boolean
  accountEmail: () => string | null
  secrets: AuthSession
  store: ReturnType<typeof createVaultStore>
  blobs: ReturnType<typeof createBlobCache>
}) {
  let refreshing: Promise<string | null> | null = null

  const currentKey = () => {
    const v = deps.activeVault()
    return v ? deps.secrets.getKey(v.id) : null
  }

  async function bearer(): Promise<string | null> {
    const key = currentKey()
    if (key) return key
    if (!deps.hasAccount() || !googleAvailable) return null
    const cached = deps.secrets.getGoogleToken()
    if (cached) return cached.token
    refreshing ??= requestGoogleIdToken(true)
      .then((token) => {
        deps.secrets.setGoogleToken({ token, exp: jwtClaims(token).exp })
        return token
      })
      .catch(() => null)
      .finally(() => (refreshing = null))
    return refreshing
  }

  const authHeaders = async (): Promise<Record<string, string>> => {
    const token = await bearer()
    return token ? { Authorization: `Bearer ${token}` } : {}
  }

  const serverUrl = (path: string): URL => {
    const v = deps.activeVault()
    if (!v) throw new Error('Нет хранилища')
    const url = new URL(path, v.serverUrl.replace(/^ws/, 'http'))
    url.searchParams.set('user', v.userName) // read by local dev server only
    return url
  }
  const vaultPath = (rest: string) => `/v/${deps.activeVault()?.vaultId}/${rest}`

  return {
    hasKey: () => !!currentKey(),
    async socketUrl(base: string): Promise<string> {
      const v = deps.activeVault()
      if (!v) return base
      const headers = await authHeaders()
      if (!headers.Authorization) return base // local dev server without auth
      const res = await fetch(serverUrl(vaultPath('ticket')), { method: 'POST', headers, referrerPolicy: 'no-referrer' })
      if (!res.ok) throw new Error(res.status === 401 ? 'Сервер не принял вход' : `Сервер ответил ${res.status}`)
      const { ticket } = (await res.json()) as { ticket: string }
      const url = new URL(base)
      url.searchParams.set('ticket', ticket)
      return url.toString()
    },
    async checkServer(): Promise<{ name: string; readOnly: boolean; isAdmin?: boolean } | string> {
      if (!deps.activeVault()) return 'Нет хранилища'
      try {
        const res = await fetch(serverUrl(vaultPath('whoami')), { headers: await authHeaders(), referrerPolicy: 'no-referrer' })
        if (res.status === 401) {
          const email = deps.accountEmail()
          return email && !currentKey() ? `Сервер не пускает ${email}: попросите владельца добавить этот аккаунт` : 'Сервер не принял ключ доступа'
        }
        if (!res.ok) return `Сервер ответил ${res.status}`
        return (await res.json()) as { name: string; readOnly: boolean; isAdmin?: boolean }
      } catch {
        return 'Сервер недоступен (проверьте WEB_APP_ORIGIN и адрес сервера)'
      }
    },
    async admin(path: string, init: RequestInit = {}): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
      if (!deps.activeVault()) return { ok: false, error: 'Нет хранилища' }
      try {
        const res = await fetch(serverUrl(path), {
          ...init,
          referrerPolicy: 'no-referrer',
          headers: { ...(await authHeaders()), ...(init.headers as Record<string, string>) },
        })
        const data = (await res.json().catch(() => null)) as { error?: string } | null
        return res.ok ? { ok: true, data } : { ok: false, error: data?.error || `Сервер ответил ${res.status}` }
      } catch {
        return { ok: false, error: 'Сервер недоступен' }
      }
    },
    async createOnce(id: string, path: string): Promise<{ id: string; created: boolean }> {
      if (!DOC_ID.test(id) || typeof path !== 'string') throw new Error('Bad file')
      const res = await fetch(serverUrl(vaultPath('create')), {
        method: 'POST',
        referrerPolicy: 'no-referrer',
        headers: { ...(await authHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, path }),
      })
      if (!res.ok) throw new Error(`Сервер ответил ${res.status}`)
      return res.json()
    },
    async history(docId: string) {
      if (!/^[\w-]{1,64}(:[\w-]{1,32})?$/.test(docId)) throw new Error('Bad document')
      const res = await fetch(serverUrl(vaultPath(`history/${docId}`)), { headers: await authHeaders(), referrerPolicy: 'no-referrer' })
      if (!res.ok) throw new Error(`Сервер ответил ${res.status}`)
      return res.json()
    },
    async uploadBlob(rel: string, hash: string): Promise<string> {
      if (!HASH.test(hash)) throw new Error('Bad upload')
      const meta = await deps.store.getMeta(rel)
      const bytes = meta?.hash ? await deps.blobs.getByHash(meta.hash) : null
      if (!bytes) return 'changed'
      if (bytes.length > MAX_ATTACHMENT) return 'too-large'
      if ((await sha256Hex(bytes)) !== hash) return 'changed'
      const url = serverUrl(vaultPath(`blob/${hash}`))
      const head = await fetch(url, { method: 'HEAD', headers: await authHeaders(), referrerPolicy: 'no-referrer' })
      if (head.status === 200) return 'ok'
      if (head.status !== 404) return `error ${head.status}`
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const put = await fetch(url, { method: 'PUT', headers: await authHeaders(), body: copy.buffer, referrerPolicy: 'no-referrer' })
      return put.ok ? 'ok' : `error ${put.status}`
    },
    async downloadBlob(rel: string, hash: string): Promise<string> {
      if (!HASH.test(hash)) throw new Error('Bad download')
      // Cache API hit avoids waking the Cloudflare Durable Object at all
      const cached = await deps.blobs.hydrate(rel, hash)
      if (cached) {
        await deps.store.putBinaryMeta(rel, hash, cached.byteLength)
        return 'ok'
      }
      const res = await fetch(serverUrl(vaultPath(`blob/${hash}`)), { headers: await authHeaders(), referrerPolicy: 'no-referrer' })
      if (res.status === 404) return 'missing'
      if (!res.ok) return `error ${res.status}`
      const bytes = new Uint8Array(await res.arrayBuffer())
      if ((await sha256Hex(bytes)) !== hash) return 'corrupt'
      await deps.blobs.putByHash(hash, bytes, rel)
      await deps.store.putBinaryMeta(rel, hash, bytes.byteLength)
      return 'ok'
    },
  }
}
