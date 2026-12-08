// What the Android app needs from the server: WebSocket tickets, CORS for its WebView origin, several Google clients.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleAudiences } from '../src/auth.ts'
import { isAllowedSocketOrigin, preflight, withCors } from '../src/cors.ts'
import { makeTicket, readTicket, TICKET_TTL_MS } from '../src/tickets.ts'

test('tickets: signed, for one vault, short-lived, tamper-proof', async () => {
  const now = 1_000_000
  const { ticket, expires } = await makeTicket('s3cret', { vault: 'main', user: 'Ann', ro: true }, now)
  assert.equal(expires, now + TICKET_TTL_MS)
  assert.match(ticket, /^[\w-]+\.[\w-]{43}$/) // URL-safe as it is
  const data = await readTicket('s3cret', ticket, 'main', now + 1000)
  assert.deepEqual({ ...data, id: undefined }, { vault: 'main', user: 'Ann', ro: true, exp: now + TICKET_TTL_MS, id: undefined })
  assert.ok(data!.id.length >= 16)
  assert.equal(await readTicket('s3cret', ticket, 'other', now), null) // another vault
  assert.equal(await readTicket('s3cret', ticket, 'main', now + TICKET_TTL_MS + 1), null) // expired
  assert.equal(await readTicket('other secret', ticket, 'main', now), null) // not ours
  const [payload, sig] = ticket.split('.')
  const forged = Buffer.from(JSON.stringify({ vault: 'main', user: 'Admin', ro: false, exp: now + 9e9, id: 'x' })).toString('base64url')
  assert.equal(await readTicket('s3cret', `${forged}.${sig}`, 'main', now), null) // someone else's payload under our signature
  assert.equal(await readTicket('s3cret', `${payload}.${'A'.repeat(43)}`, 'main', now), null)
  assert.equal(await readTicket('s3cret', 'garbage', 'main', now), null)
  assert.notEqual((await makeTicket('s3cret', { vault: 'main', user: 'Ann', ro: true }, now)).ticket, ticket) // each one unique
})

test('CORS: only the app origin, only the sync API, WebSockets untouched', async () => {
  const req = (path: string, origin: string | null, method = 'GET') => new Request(`https://srv${path}`, { method, headers: origin ? { Origin: origin } : {} })
  const pre = preflight(req('/v/main/ticket', 'https://localhost', 'OPTIONS'))!
  assert.equal(pre.status, 204)
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'https://localhost')
  assert.match(pre.headers.get('Access-Control-Allow-Headers')!, /Authorization/)
  assert.equal(pre.headers.get('Access-Control-Allow-Credentials'), null) // no cookies
  assert.equal(preflight(req('/v/main/ticket', 'https://evil.example', 'OPTIONS')), null)
  assert.equal(preflight(req('/site/main/', 'https://localhost', 'OPTIONS')), null)
  assert.equal(preflight(req('/v/main/ticket', 'https://localhost', 'POST')), null)
  const ok = withCors(req('/v/main/blob/' + 'a'.repeat(64), 'https://localhost'), new Response('x'))
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://localhost')
  assert.equal(withCors(req('/v/main/whoami', 'https://evil.example'), new Response('x')).headers.get('Access-Control-Allow-Origin'), null)
  assert.equal(withCors(req('/api/main/notes', 'https://localhost'), new Response('x')).headers.get('Access-Control-Allow-Origin'), null)
  assert.equal(await withCors(req('/admin/users', 'https://localhost'), new Response('body')).text(), 'body')
})

test('Google: one client id or several, comma-separated', () => {
  assert.deepEqual(googleAudiences({ GOOGLE_CLIENT_ID: 'desk.apps.googleusercontent.com' } as Env), ['desk.apps.googleusercontent.com'])
  assert.deepEqual(googleAudiences({ GOOGLE_CLIENT_ID: ' desk , android-web ,' } as Env), ['desk', 'android-web'])
  assert.deepEqual(googleAudiences({ GOOGLE_CLIENT_ID: '' } as Env), [])
})

test('CORS + CSWSH: WEB_APP_ORIGIN allowlist and WebSocket Origin guard', () => {
  const env = { WEB_APP_ORIGIN: 'https://app.bedrock.pages.dev, https://team.example.org/extra' }
  const req = (path: string, origin: string | null, method = 'GET') =>
    new Request(`https://srv.workers.dev${path}`, { method, headers: origin ? { Origin: origin } : {} })

  const pre = preflight(req('/v/main/ticket', 'https://app.bedrock.pages.dev', 'OPTIONS'), env)!
  assert.equal(pre.status, 204)
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'https://app.bedrock.pages.dev')
  assert.equal(pre.headers.get('Referrer-Policy'), 'no-referrer')
  assert.match(pre.headers.get('Access-Control-Allow-Headers')!, /If-None-Match/)
  const ghCors = withCors(req('/v/main/gh/tree?repo=team/game', 'https://app.bedrock.pages.dev'), new Response('{}', { headers: { ETag: '"e1"' } }), env)
  assert.equal(ghCors.headers.get('Access-Control-Allow-Origin'), 'https://app.bedrock.pages.dev')
  assert.match(ghCors.headers.get('Access-Control-Expose-Headers')!, /ETag/)
  assert.equal(preflight(req('/v/main/ticket', 'https://team.example.org', 'OPTIONS'), env)?.status, 204)
  assert.equal(preflight(req('/v/main/ticket', 'https://evil.example', 'OPTIONS'), env), null)

  // CSWSH WebSocket origin guard: browsers send Origin and cannot set Authorization; desktop Electron sends Origin: file:// + Authorization
  assert.equal(isAllowedSocketOrigin(req('/v/main', null), env), true)
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'https://app.bedrock.pages.dev'), env), true)
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'https://localhost'), env), true)
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'https://srv.workers.dev'), env), true)
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'https://evil.example'), env), false)
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'file://'), env), false) // local HTML without Authorization is blocked on prod
  assert.equal(
    isAllowedSocketOrigin(new Request('https://srv.workers.dev/v/main', { headers: { Origin: 'file://', Authorization: 'Bearer tok' } }), env),
    true,
  )
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'file://'), { ...env, DEV: '1' }), true)
  // Dev localhost ports only allowed when DEV=1 (or with Authorization header)
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'http://localhost:5173'), env), false)
  assert.equal(isAllowedSocketOrigin(req('/v/main', 'http://localhost:5173'), { ...env, DEV: '1' }), true)
})
