// CORS and WebSocket Origin checks for Android (Capacitor WebView) and the Browser Web App.
// Requests still need "Authorization": CORS only lets allowed app origins read the answer, and no cookies are
// shared cross-origin. Checking Origin on WebSocket upgrades also blocks Cross-Site WebSocket Hijacking (CSWSH). Pure (tested).

declare global {
  interface Env {
    /** A secret (`wrangler secret put WEB_APP_ORIGIN`), so `wrangler types` doesn't list it and deploys don't overwrite it. */
    WEB_APP_ORIGIN?: string
  }
}

/** Built-in Capacitor WebView origins on Android (https by default, http with androidScheme 'http'). */
export const APP_ORIGINS = new Set(['https://localhost', 'http://localhost'])

const PATHS = /^\/(v|admin)\//
const LOCAL_DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i

export type CorsEnv = { WEB_APP_ORIGIN?: string; DEV?: string }

/** Extra web-app origins configured via `WEB_APP_ORIGIN` (comma-separated, normalized to scheme+host+port). */
export function configuredWebOrigins(env?: CorsEnv): Set<string> {
  const out = new Set<string>()
  const raw = env?.WEB_APP_ORIGIN ?? ''
  for (const part of raw.split(',')) {
    const s = part.trim()
    if (!s) continue
    try {
      const u = new URL(s)
      if (u.protocol === 'https:' || u.protocol === 'http:') out.add(u.origin)
    } catch {}
  }
  return out
}

/** True when `origin` belongs to Android WebView, an explicitly configured web app origin, or localhost during `DEV=1`. */
export function isAllowedOrigin(origin: string | null, env?: CorsEnv): boolean {
  if (!origin) return false
  if (APP_ORIGINS.has(origin)) return true
  if (configuredWebOrigins(env).has(origin)) return true
  if (env?.DEV && LOCAL_DEV_ORIGIN.test(origin)) return true
  return false
}

/**
 * CSWSH guard for `Upgrade: websocket`: browsers always send `Origin` and cannot set `Authorization` on `new WebSocket()`.
 * Desktop Electron loads from `file://` (or localhost in dev) and injects `Authorization: Bearer …` in the main process,
 * which `route()` immediately verifies via `authenticate()`. Any ticket/cookie browser upgrade must match an allowed origin.
 */
export function isAllowedSocketOrigin(req: Request, env?: CorsEnv): boolean {
  const origin = req.headers.get('Origin')
  if (!origin) return true
  if (req.headers.get('Authorization')) return true
  if (isAllowedOrigin(origin, env)) return true
  if (env?.DEV && origin === 'file://') return true
  try {
    if (origin === new URL(req.url).origin) return true
  } catch {}
  return false
}

/** The answer to a preflight (OPTIONS) from an allowed app origin, or null when the request is not one. */
export function preflight(req: Request, env?: CorsEnv): Response | null {
  const origin = req.headers.get('Origin')
  if (req.method !== 'OPTIONS' || !origin || !isAllowedOrigin(origin, env) || !PATHS.test(new URL(req.url).pathname)) return null
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
      'Access-Control-Max-Age': '86400',
      'Referrer-Policy': 'no-referrer',
      Vary: 'Origin',
    },
  })
}

/** `res` readable by an allowed app origin (WebSocket upgrades pass through untouched). */
export function withCors(req: Request, res: Response, env?: CorsEnv): Response {
  const origin = req.headers.get('Origin')
  if (!origin || !isAllowedOrigin(origin, env) || !PATHS.test(new URL(req.url).pathname) || res.status === 101 || res.webSocket) return res
  const out = new Response(res.body, res) // a fetched response's headers are immutable
  out.headers.set('Access-Control-Allow-Origin', origin)
  out.headers.set('Access-Control-Expose-Headers', 'ETag')
  out.headers.set('Referrer-Policy', 'no-referrer')
  out.headers.append('Vary', 'Origin')
  return out
}
