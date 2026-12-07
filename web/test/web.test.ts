import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGoogleAuthUrl, consumeGoogleRedirectHash, createSessionSecrets, createWebNet, jwtClaims } from '../src/auth.ts'
import { createBlobCache, mimeForPath, type SimpleCache } from '../src/blobs.ts'
import { BLOB_CACHE_PREFIX, createMemoryBackend, createVaultStore, isIdleExpired, sha256Hex, wipeAllBrowserData } from '../src/idb.ts'
import { createVisibilityPauser } from '../src/lifecycle.ts'

function fakeStorage(): Storage {
  const map = new Map<string, string>()
  return new Proxy(
    {
      get length() {
        return map.size
      },
      clear: () => map.clear(),
      getItem: (k: string) => map.get(k) ?? null,
      key: (i: number) => [...map.keys()][i] ?? null,
      removeItem: (k: string) => void map.delete(k),
      setItem: (k: string, v: string) => void map.set(k, String(v)),
    },
    {
      ownKeys: () => [...map.keys()],
      getOwnPropertyDescriptor: (_t, prop) => (typeof prop === 'string' && map.has(prop) ? { enumerable: true, configurable: true, value: map.get(prop) } : undefined),
    },
  ) as Storage
}

test('web vault store: IndexedDB delta snapshots, file rules, rename, and vault delete', async () => {
  const kv = createMemoryBackend()
  const store = createVaultStore(kv)
  store.open('v1')

  await store.write('Notes/Hello.md', '# Hello')
  assert.equal(await store.read('Notes/Hello.md'), '# Hello')
  assert.deepEqual(await store.list(), ['Notes/Hello.md'])

  // Enforces shared vault path safety rules
  await assert.rejects(() => store.write('../escape.md', 'no'))
  await assert.rejects(() => store.write('bad.exe', 'no'))

  // Rename without overwrite
  await store.write('Notes/Other.md', 'x')
  await assert.rejects(() => store.rename('Notes/Hello.md', 'Notes/Other.md'))
  await store.rename('Notes/Hello.md', 'Notes/Renamed.md')
  assert.equal(await store.read('Notes/Renamed.md'), '# Hello')
  assert.equal(await store.read('Notes/Hello.md'), null)

  // Yjs delta snapshots persist and isolate by vault id
  const snap = new Uint8Array([1, 2, 3, 4])
  await store.writeState('doc-1', snap)
  assert.deepEqual(await store.readState('doc-1'), snap)
  await store.deleteVault('v1')
  assert.equal(await store.readState('doc-1'), null)
  assert.deepEqual(await store.list(), [])
})

test('web blob cache: on-demand Cache API with private immutable header and object URL lifecycle', async () => {
  const buckets = new Map<string, Map<string, Response>>()
  const revoked: string[] = []
  let seq = 0
  const blobs = createBlobCache({
    openCache: async (name): Promise<SimpleCache> => {
      let map = buckets.get(name)
      if (!map) buckets.set(name, (map = new Map()))
      return {
        match: async (u) => map!.get(u)?.clone(),
        put: async (u, r) => void map!.set(u, r.clone()),
        delete: async (u) => map!.delete(u),
      }
    },
    createUrl: () => `blob:test/${++seq}`,
    revokeUrl: (u) => void revoked.push(u),
  })
  blobs.open('v1')
  const bytes = new Uint8Array([137, 80, 78, 71])
  const hash = await sha256Hex(bytes)
  assert.equal(mimeForPath('a/pic.png'), 'image/png')
  assert.equal(blobs.url('pic.png'), '')

  await blobs.putByHash(hash, bytes, 'pic.png')
  assert.equal(blobs.url('pic.png'), 'blob:test/1')
  const storedRes = [...buckets.get(`${BLOB_CACHE_PREFIX}v1`)!.values()][0]
  assert.equal(storedRes.headers.get('Cache-Control'), 'private, max-age=31536000, immutable')

  // Simulate F5 reload (fresh cache wrapper against same Cache API bucket) -> hydrate hits Cache API without server!
  blobs.open('v2')
  blobs.open('v1')
  assert.equal(blobs.url('pic.png'), '')
  const hydrated = await blobs.hydrate('pic.png', hash)
  assert.deepEqual(hydrated, bytes)
  assert.equal(blobs.url('pic.png'), 'blob:test/2')
  blobs.removePath('pic.png')
  assert.ok(revoked.includes('blob:test/2'))
})

test('web security: zero secrets in localStorage, idleDays expiry, and full cache wipe on sign-out', async () => {
  const sess = fakeStorage()
  const loc = fakeStorage()
  loc.setItem('bedrock.lang', 'ru')
  loc.setItem('other.site.key', 'keep')

  const secrets = createSessionSecrets(sess)
  secrets.setKey('v1', 'secret-key-123456789012345')
  const payload = Buffer.from(JSON.stringify({ email: 'a@b.c', name: 'Alice', exp: Math.floor((Date.now() + 3600_000) / 1000) })).toString('base64url')
  const fakeJwt = `hdr.${payload}.sig`
  assert.equal(jwtClaims(fakeJwt).email, 'a@b.c')
  secrets.setGoogleToken({ token: fakeJwt, exp: Date.now() + 3600_000 })

  // Secrets live in sessionStorage only — never in localStorage
  assert.equal(secrets.getKey('v1'), 'secret-key-123456789012345')
  assert.equal(secrets.getGoogleToken()?.token, fakeJwt)
  assert.equal(loc.getItem('bedrock.web.key.v1'), null)
  assert.equal(loc.getItem('bedrock.web.googleToken'), null)

  // idleDays check
  const now = 20 * 86_400_000
  assert.equal(isIdleExpired(now - 15 * 86_400_000, 14, now), true)
  assert.equal(isIdleExpired(now - 10 * 86_400_000, 14, now), false)
  assert.equal(isIdleExpired(now - 99 * 86_400_000, 0, now), false)

  // Full wipe clears IndexedDB, Cache API bedrock-blobs-*, sessionStorage, and bedrock.* localStorage keys
  const kv = createMemoryBackend()
  await kv.set('states', 'v1:doc', new Uint8Array([9]))
  const deletedCaches: string[] = []
  const fakeCaches = {
    keys: async () => [`${BLOB_CACHE_PREFIX}v1`, 'unrelated-cache'],
    delete: async (name: string) => (deletedCaches.push(name), true),
  } as unknown as CacheStorage

  secrets.clearAll()
  await wipeAllBrowserData(kv, { caches: fakeCaches, session: sess, local: loc })
  assert.equal(await kv.get('states', 'v1:doc'), undefined)
  assert.deepEqual(deletedCaches, [`${BLOB_CACHE_PREFIX}v1`])
  assert.equal(secrets.getKey('v1'), null)
  assert.equal(loc.getItem('bedrock.lang'), null)
  assert.equal(loc.getItem('other.site.key'), 'keep')
})

test('web visibility pauser: pauses WebSocket after hidden idle timeout and resumes on return', () => {
  let pauses = 0
  let resumes = 0
  const timers: (() => void)[] = []
  const pauser = createVisibilityPauser({
    idleMs: 300_000,
    onPause: () => pauses++,
    onResume: () => resumes++,
    setTimer: (fn) => (timers.push(fn), timers.length),
    clearTimer: () => void timers.pop(),
  })

  // Quick tab switch (< 5 min) cancels timer without disconnecting
  pauser.onVisibilityChange(true)
  assert.equal(timers.length, 1)
  pauser.onVisibilityChange(false)
  assert.equal(timers.length, 0)
  assert.equal(pauses, 0)
  assert.equal(resumes, 0)

  // Staying hidden >= 5 min pauses; returning resumes once
  pauser.onVisibilityChange(true)
  timers.pop()!()
  assert.equal(pauses, 1)
  assert.equal(pauser.isPaused(), true)
  pauser.onVisibilityChange(false)
  assert.equal(resumes, 1)
  assert.equal(pauser.isPaused(), false)
})

test('web network layer: HMAC tickets with no-referrer, Cache API blob hit, corrupt SHA-256 rejection, and upload dedup', async () => {
  const kv = createMemoryBackend()
  const store = createVaultStore(kv)
  store.open('v1')
  const buckets = new Map<string, Map<string, Response>>()
  let urlSeq = 0
  const blobs = createBlobCache({
    openCache: async (name): Promise<SimpleCache> => {
      let map = buckets.get(name)
      if (!map) buckets.set(name, (map = new Map()))
      return {
        match: async (u) => map!.get(u)?.clone(),
        put: async (u, r) => void map!.set(u, r.clone()),
        delete: async (u) => map!.delete(u),
      }
    },
    createUrl: () => `blob:net/${++urlSeq}`,
    revokeUrl: () => {},
  })
  blobs.open('v1')
  const secrets = createSessionSecrets(fakeStorage())
  secrets.setKey('v1', 'secret-key-123456789012345')
  const vault = { id: 'v1', label: 'main', vaultPath: 'web', serverUrl: 'https://srv.example', vaultId: 'team', userName: 'Alice' }
  const net = createWebNet({
    activeVault: () => vault,
    hasAccount: () => false,
    accountEmail: () => null,
    secrets,
    store,
    blobs,
  })

  const payloadBytes = new Uint8Array([10, 20, 30, 40])
  const goodHash = await sha256Hex(payloadBytes)
  const calls: { url: string; method: string; auth: string | null; ref?: ReferrerPolicy }[] = []
  let headStatus = 404
  let blobBytes = payloadBytes
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    calls.push({ url, method, auth: headers.get('Authorization'), ref: init?.referrerPolicy })
    if (url.includes('/ticket')) return Response.json({ ticket: 'tkt123.sig456' })
    if (url.includes('/whoami')) return new Response('Unauthorized', { status: 401 })
    if (url.includes('/blob/') && method === 'HEAD') return new Response(null, { status: headStatus })
    if (url.includes('/blob/') && method === 'PUT') return new Response(null, { status: 201 })
    if (url.includes('/blob/') && method === 'GET') return new Response(blobBytes.slice().buffer, { status: 200 })
    return new Response('Not found', { status: 404 })
  }) as typeof fetch

  try {
    // 1. Ticket acquisition uses Bearer auth + referrerPolicy: no-referrer
    const wsUrl = await net.socketUrl('wss://srv.example/v/team')
    assert.equal(wsUrl, 'wss://srv.example/v/team?ticket=tkt123.sig456')
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].auth, 'Bearer secret-key-123456789012345')
    assert.equal(calls[0].ref, 'no-referrer')

    // 2. checkServer surfaces 401 cleanly
    assert.match(String(await net.checkServer()), /не принял ключ/)

    // 3. downloadBlob fetches once, verifies SHA-256, and serves 2nd call from Cache API (0 network!)
    assert.equal(await net.downloadBlob('img/a.png', goodHash), 'ok')
    const countAfterFirst = calls.length
    assert.equal(await net.downloadBlob('img/a.png', goodHash), 'ok')
    assert.equal(calls.length, countAfterFirst, 'Second downloadBlob must hit Cache API without fetching')

    // 4. Corrupt bytes (SHA-256 mismatch) are rejected
    blobBytes = new Uint8Array([99, 99, 99])
    const otherHash = await sha256Hex(new Uint8Array([1, 2, 3]))
    assert.equal(await net.downloadBlob('img/corrupt.png', otherHash), 'corrupt')

    // 5. uploadBlob deduplicates on HEAD 200 and uploads on HEAD 404
    const upCallsBefore = calls.length
    assert.equal(await net.uploadBlob('img/a.png', goodHash), 'ok')
    assert.deepEqual(
      calls.slice(upCallsBefore).map((c) => c.method),
      ['HEAD', 'PUT'],
    )
    headStatus = 200
    const dedupBefore = calls.length
    assert.equal(await net.uploadBlob('img/a.png', goodHash), 'ok')
    assert.deepEqual(
      calls.slice(dedupBefore).map((c) => c.method),
      ['HEAD'],
    )
  } finally {
    globalThis.fetch = origFetch
  }
})

test('web Google OAuth direct redirect: builds account-chooser URL and validates state + nonce in hash', () => {
  const url = new URL(buildGoogleAuthUrl('cid-123', 'https://bedrock-web.workers.dev/', 'st-abc', 'nc-xyz'))
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(url.searchParams.get('client_id'), 'cid-123')
  assert.equal(url.searchParams.get('redirect_uri'), 'https://bedrock-web.workers.dev/')
  assert.equal(url.searchParams.get('response_type'), 'id_token')
  assert.equal(url.searchParams.get('prompt'), 'select_account')
  assert.equal(url.searchParams.get('state'), 'st-abc')
  assert.equal(url.searchParams.get('nonce'), 'nc-xyz')

  const makeJwt = (payload: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`
  const sess = fakeStorage()
  sess.setItem('bedrock.web.oauthPending', JSON.stringify({ state: 'st-abc', nonce: 'nc-xyz' }))
  const goodJwt = makeJwt({ email: 'ann@gmail.com', name: 'Ann', picture: 'https://lh3.googleusercontent.com/ann', exp: 9_999_999_999, nonce: 'nc-xyz' })
  const ok = consumeGoogleRedirectHash(`#state=st-abc&id_token=${goodJwt}`, sess)
  assert.deepEqual(ok, { ok: true, token: goodJwt, claims: { email: 'ann@gmail.com', name: 'Ann', picture: 'https://lh3.googleusercontent.com/ann', exp: 9_999_999_999_000 } })
  assert.equal(sess.getItem('bedrock.web.oauthPending'), null, 'pending state cleared after use')

  // Wrong state or wrong nonce rejected
  sess.setItem('bedrock.web.oauthPending', JSON.stringify({ state: 'st-abc', nonce: 'nc-xyz' }))
  assert.equal(consumeGoogleRedirectHash(`#state=wrong&id_token=${goodJwt}`, sess)?.ok, false)
  sess.setItem('bedrock.web.oauthPending', JSON.stringify({ state: 'st-abc', nonce: 'nc-other' }))
  assert.equal(consumeGoogleRedirectHash(`#state=st-abc&id_token=${goodJwt}`, sess)?.ok, false)
  assert.equal(consumeGoogleRedirectHash('#error=access_denied', sess)?.ok, false)
  assert.equal(consumeGoogleRedirectHash('#note=abc', sess), null)
})
