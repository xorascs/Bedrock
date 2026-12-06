// CORS for the Android app: its pages are served from https://localhost (Capacitor's WebView), so the sync API
// (/v/…, /admin/…) must answer that origin. Requests still need "Authorization": CORS only lets the page read the
// answer, and no cookies are allowed, so other local pages gain nothing without the person's token. Pure (tested).

/** Origins of the app's own WebView pages: Capacitor on Android (https by default, http with androidScheme 'http'). */
export const APP_ORIGINS = new Set(['https://localhost', 'http://localhost'])

const PATHS = /^\/(v|admin)\//

/** The answer to a preflight (OPTIONS) from the app, or null when the request is not one. */
export function preflight(req: Request): Response | null {
  const origin = req.headers.get('Origin')
  if (req.method !== 'OPTIONS' || !origin || !APP_ORIGINS.has(origin) || !PATHS.test(new URL(req.url).pathname)) return null
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    },
  })
}

/** `res` readable by the app's page when the request came from it (WebSocket upgrades pass through untouched). */
export function withCors(req: Request, res: Response): Response {
  const origin = req.headers.get('Origin')
  if (!origin || !APP_ORIGINS.has(origin) || !PATHS.test(new URL(req.url).pathname) || res.status === 101 || res.webSocket) return res
  const out = new Response(res.body, res) // a fetched response's headers are immutable
  out.headers.set('Access-Control-Allow-Origin', origin)
  out.headers.append('Vary', 'Origin')
  return out
}
