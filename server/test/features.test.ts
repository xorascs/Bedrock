// End to end against `wrangler dev`: read-only users, settings history, REST API, MCP and the public site.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import * as Y from 'yjs'
import { SyncClient } from '../../shared/sync-client.ts'

const PORT = 8793
const BASE = `http://127.0.0.1:${PORT}`
const serverDir = fileURLToPath(new URL('..', import.meta.url))
const wrangler = fileURLToPath(new URL('../../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex')
const BOT = 'b'.repeat(40)
const READER = 'r'.repeat(40)

async function startServer(): Promise<ChildProcess> {
  const vars = [`TOKEN_bot:${sha(BOT)}`, `TOKEN_reader:ro:${sha(READER)}`, 'TIMEZONE:Europe/Moscow', 'WEB_APP_ORIGIN:https://app.bedrock.pages.dev'].flatMap((v) => ['--var', v])
  const proc = spawn(process.execPath, [wrangler, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', mkdtempSync(join(tmpdir(), 'bedrock-feat-')), ...vars], {
    cwd: serverDir,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    stdio: 'ignore',
  })
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/`)).status === 404) return proc
    } catch {}
    await sleep(500)
  }
  await stopServer(proc)
  throw new Error('wrangler dev did not start')
}

async function stopServer(proc: ChildProcess) {
  if (proc.exitCode !== null) return
  const exited = new Promise((resolve) => proc.once('exit', resolve))
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
  else proc.kill('SIGTERM')
  await exited
}

async function until(what: string, check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await sleep(50)
  assert.ok(check(), `timed out waiting for: ${what}`)
}

const clients: SyncClient[] = []
function connect(query: string) {
  const meta = new Y.Doc()
  const client = new SyncClient(`ws://127.0.0.1:${PORT}/v/feat?${query}`, meta)
  clients.push(client) // stopped in `finally`, so a failed assertion doesn't leave the test process hanging
  client.connect()
  return { client, meta, files: meta.getMap<{ path: string; hash?: string }>('files') }
}

const api = (path: string, init: RequestInit = {}, token = BOT) => fetch(`${BASE}/api/feat/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } })
const mcp = async (method: string, params: unknown, token = BOT) =>
  (await (await fetch(`${BASE}/mcp/feat`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as {
    result: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[]; serverInfo?: unknown }
  }
const history = async (id: string) => (await (await fetch(`${BASE}/v/feat/history/${id}?user=carol`)).json()) as { author: string; before: string; after: string }[]

test('read-only users, settings history, REST API, MCP and the public site', { timeout: 180_000 }, async () => {
  const server = await startServer()
  try {
    // --- read-only users ---
    const alice = connect('user=alice')
    const bob = connect('user=bob&ro=1')
    await until('both online', () => alice.client.status === 'online' && bob.client.user === 'bob')
    assert.equal(bob.client.readOnly, true)
    assert.equal(alice.client.readOnly, false)
    const aliceNote = new Y.Doc()
    alice.client.addDoc('note-1', aliceNote)
    alice.files.set('note-1', { path: 'Hello.md' })
    aliceNote.getText('text').insert(0, 'hello')
    const bobNote = new Y.Doc()
    bob.client.addDoc('note-1', bobNote)
    await until('bob reads the note', () => bobNote.getText('text').toString() === 'hello')
    bob.client.readOnly = false // a modified client sends anyway: the server must drop it
    bobNote.getText('text').insert(0, 'HACK ')
    bob.files.set('evil', { path: 'Evil.md' })
    await sleep(1500)
    assert.equal(aliceNote.getText('text').toString(), 'hello')
    assert.equal(alice.files.has('evil'), false)
    assert.equal((await fetch(`${BASE}/v/feat/create?user=bob&ro=1`, { method: 'POST', body: '{"id":"x","path":"x.md"}' })).status, 403)
    assert.equal((await fetch(`${BASE}/v/feat/blob/${sha('x')}?user=bob&ro=1`, { method: 'PUT', body: 'x' })).status, 403)
    bob.client.stop()

    // --- settings history ---
    alice.meta.getMap('settings').set('dailyFolder', 'Daily')
    await sleep(800)
    const settingsHistory = await history('meta:settings')
    assert.equal(settingsHistory[0]?.author, 'alice')
    assert.match(settingsHistory[0].after, /"dailyFolder": "Daily"/)

    // --- REST API ---
    assert.equal((await fetch(`${BASE}/api/feat/files`)).status, 401)
    assert.equal((await api('files', {}, 'x'.repeat(40))).status, 401)
    const put = (await (await api('file?path=Inbox/Idea.md', { method: 'PUT', body: 'first line' })).json()) as { id: string; created: boolean }
    assert.equal(put.created, true)
    await until('alice sees the new file', () => alice.files.get(put.id)?.path === 'Inbox/Idea.md')
    const idea = new Y.Doc()
    alice.client.addDoc(put.id, idea)
    await until('alice gets its text', () => idea.getText('text').toString() === 'first line')
    assert.equal((await api('append?path=Inbox/Idea.md', { method: 'POST', body: '#work more' })).status, 200)
    await until('alice sees the append live', () => idea.getText('text').toString() === 'first line\n#work more')
    assert.equal(await (await api('file?path=Inbox/Idea.md')).text(), 'first line\n#work more')
    assert.equal((await history(put.id))[0].author, 'bot')
    await api('file?path=Links.md', { method: 'PUT', body: '---\nstatus: done\n---\nsee [[Idea]]' })
    assert.deepEqual(await (await api('backlinks?path=Inbox/Idea.md')).json(), ['Links.md'])
    assert.deepEqual(await (await api('search?q=MORE')).json(), [{ path: 'Inbox/Idea.md', lines: ['#work more'] }])
    assert.deepEqual(await (await api('tags')).json(), { work: 1 })
    assert.deepEqual(await (await api('properties?path=Links.md')).json(), { status: 'done' })
    const daily = (await (await api('daily/append', { method: 'POST', body: 'from bot' })).json()) as { path: string }
    assert.match(daily.path, /^Daily\/\d{4}-\d{2}-\d{2}\.md$/)
    const list = (await (await api('files')).json()) as { path: string }[]
    assert.deepEqual(list.map((f) => f.path), [daily.path, 'Hello.md', 'Inbox/Idea.md', 'Links.md'])
    assert.equal((await api('file?path=Links.md', { method: 'PUT', body: 'x' }, READER)).status, 403)
    assert.equal((await api('file?path=Links.md', {}, READER)).status, 200)
    assert.equal((await api('file?path=../x.md', { method: 'PUT', body: 'x' })).status, 400)
    assert.equal((await api('file?path=Links.md', { method: 'DELETE' })).status, 200)
    const trash = alice.meta.getMap<{ path: string; by: string }>('trash')
    await until('the deleted file is in the shared trash', () => [...trash.values()].some((t) => t.path === 'Links.md' && t.by === 'bot'))
    assert.equal((await api('file?path=Links.md')).status, 404)

    // --- MCP ---
    const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    assert.deepEqual(init.result.serverInfo, { name: 'bedrock', version: '1.0.0' })
    const tools = (await mcp('tools/list', {})).result.tools!.map((t) => t.name)
    assert.deepEqual(tools, ['list_files', 'read_file', 'write_file', 'append_to_file', 'search', 'get_backlinks', 'daily_append', 'delete_file'])
    assert.equal((await mcp('tools/call', { name: 'write_file', arguments: { path: 'Blog/Post.md', content: 'Пост: [[Secret]] и ![[pic.png]]' } })).result.isError, undefined)
    assert.equal((await mcp('tools/call', { name: 'read_file', arguments: { path: 'Blog/Post.md' } })).result.content![0].text, 'Пост: [[Secret]] и ![[pic.png]]')
    assert.equal((await mcp('tools/call', { name: 'write_file', arguments: { path: 'x.md', content: 'x' } }, READER)).result.isError, true)
    assert.equal((await fetch(`${BASE}/mcp/feat`, { method: 'POST', body: '{}' })).status, 401)

    // --- public site ---
    await mcp('tools/call', { name: 'write_file', arguments: { path: 'Secret.md', content: 'тайна' } })
    const pic = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
    const other = new Uint8Array([9, 9, 9])
    for (const bytes of [pic, other]) assert.equal((await fetch(`${BASE}/v/feat/blob/${sha(bytes)}?user=alice`, { method: 'PUT', body: bytes })).status, 201)
    // R2 verifies SHA-256 natively on upload: mismatched bytes for a new hash must be rejected with 400
    assert.equal((await fetch(`${BASE}/v/feat/blob/${sha('mismatched-hash')}?user=alice`, { method: 'PUT', body: other })).status, 400)
    const r2Get = await fetch(`${BASE}/v/feat/blob/${sha(pic)}?user=alice`)
    assert.equal(r2Get.status, 200)
    assert.equal(r2Get.headers.get('Content-Length'), String(pic.byteLength))
    assert.equal(r2Get.headers.get('Cache-Control'), 'private, max-age=31536000, immutable')
    assert.deepEqual(new Uint8Array(await r2Get.arrayBuffer()), pic)
    alice.files.set('pic', { path: 'pic.png', hash: sha(pic) })
    alice.files.set('other', { path: 'other.png', hash: sha(other) })
    await sleep(400)
    const filesWithBlobs = (await (await api('files')).json()) as { path: string; kind: string; size?: number }[]
    assert.equal(filesWithBlobs.find((f) => f.path === 'pic.png')?.size, pic.byteLength)
    assert.deepEqual(new Uint8Array(await (await api('file?path=pic.png')).arrayBuffer()), pic)
    assert.equal((await fetch(`${BASE}/site/feat/`)).status, 404) // publishing is off
    const publish = alice.meta.getMap('publish')
    alice.meta.transact(() => {
      publish.set('enabled', true)
      publish.set('title', 'Наш сайт')
      publish.set('includeFolders', ['Blog'])
    })
    await sleep(800)
    const page = await fetch(`${BASE}/site/feat/Blog/Post`)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /Пост: Secret и <img src="\/site\/feat\/file\/[0-9a-f]{64}"/)
    assert.equal((await fetch(`${BASE}/site/feat/Secret`)).status, 404)
    assert.equal((await fetch(`${BASE}/site/feat/file/${sha(pic)}`)).status, 200)
    assert.equal((await fetch(`${BASE}/site/feat/file/${sha(other)}`)).status, 404) // not used by a published note
    assert.doesNotMatch(await (await fetch(`${BASE}/site/feat/search.json`)).text(), /тайна/)
    assert.match(await (await fetch(`${BASE}/site/feat/`)).text(), /Наш сайт/)

    publish.set('password', sha('secret'))
    await sleep(800)
    // pages that were public stay in the edge cache for their max-age (60 s); a new URL shows the object's answer
    assert.equal((await fetch(`${BASE}/site/feat/Blog/Post?after-password`)).status, 401)
    const login = (password: string) =>
      fetch(`${BASE}/site/feat/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password, next: '/site/feat/Blog/Post' }) })
    assert.equal((await login('wrong')).status, 401)
    const ok = await login('secret')
    assert.equal(ok.status, 303)
    const cookie = ok.headers.get('Set-Cookie')!.split(';')[0]
    assert.equal((await fetch(`${BASE}/site/feat/Blog/Post`, { headers: { Cookie: cookie } })).status, 200)
    assert.equal((await fetch(`${BASE}/site/feat/Blog/Post`, { headers: { Cookie: `${cookie}0` } })).status, 401)

    // --- the Android app: its WebView can't send "Authorization" on a WebSocket, so it opens one with a ticket ---
    const pre = await fetch(`${BASE}/v/feat/ticket`, { method: 'OPTIONS', headers: { Origin: 'https://localhost', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' } })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'https://localhost')
    const issued = await fetch(`${BASE}/v/feat/ticket?user=dora&ro=1`, { method: 'POST', headers: { Origin: 'https://localhost' } })
    assert.equal(issued.headers.get('Access-Control-Allow-Origin'), 'https://localhost')
    const { ticket } = (await issued.json()) as { ticket: string }
    assert.equal((await fetch(`${BASE}/v/feat/ticket?user=dora`)).status, 405) // POST only
    const opens = (query: string) =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${PORT}/v/feat?${query}`)
        ws.onopen = () => (ws.close(), resolve(true))
        ws.onerror = () => resolve(false)
      })
    const dora = connect(`ticket=${ticket}`) // no ?user=: who it is comes from the ticket alone
    await until('dora online by ticket', () => dora.client.user === 'dora')
    assert.equal(dora.client.readOnly, true) // the ticket keeps the read-only role
    await until('dora reads the vault', () => dora.files.has('note-1'))
    dora.client.stop()
    assert.equal(await opens(`ticket=${ticket}`), false) // used once already
    assert.equal(await opens(`ticket=${ticket.slice(0, -2)}xx`), false) // forged
    const otherVault = (await (await fetch(`${BASE}/v/other/ticket?user=dora`, { method: 'POST' })).json()) as { ticket: string }
    assert.equal(await opens(`ticket=${otherVault.ticket}`), false) // another vault's

    // --- Android Quick Capture / WorkManager: POST /v/<vault>/append writes live CRDT diff ---
    assert.equal((await fetch(`${BASE}/v/feat/append?user=alice`)).status, 405) // POST only
    assert.equal(
      (await fetch(`${BASE}/v/feat/append?user=dora&ro=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'Inbox.md', text: '- blocked' }) })).status,
      403,
    )
    assert.equal(
      (await fetch(`${BASE}/v/feat/append?user=alice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '../evil.md', text: '- nope' }) })).status,
      400,
    )
    const app1 = await fetch(`${BASE}/v/feat/append?user=alice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'Inbox.md', text: '- 09:15 Quick idea' }),
    })
    assert.equal(app1.status, 200)
    const { id: inboxId, created } = (await app1.json()) as { id: string; created: boolean }
    assert.equal(created, true)
    const app2 = await fetch(`${BASE}/v/feat/append?user=alice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'Inbox.md', text: '- 09:20 Follow up' }),
    })
    assert.equal(app2.status, 200)
    assert.equal(((await app2.json()) as { created: boolean }).created, false)
    await until('alice sees quick-capture Inbox.md', () => alice.files.has(inboxId))
    const inboxDoc = new Y.Doc()
    alice.client.addDoc(inboxId, inboxDoc)
    await until('alice receives appended quick-capture lines', () => inboxDoc.getText('text').toString().includes('Follow up'))
    assert.equal(inboxDoc.getText('text').toString(), '- 09:15 Quick idea\n- 09:20 Follow up')

    // --- Web App CORS, Referrer-Policy, CSWSH Origin guard (including mixed-case Upgrade), and live .base/.canvas site ---
    const webPre = await fetch(`${BASE}/v/feat/ticket`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.bedrock.pages.dev', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' },
    })
    assert.equal(webPre.status, 204)
    assert.equal(webPre.headers.get('Access-Control-Allow-Origin'), 'https://app.bedrock.pages.dev')
    assert.equal(webPre.headers.get('Referrer-Policy'), 'no-referrer')
    const webTicketRes = await fetch(`${BASE}/v/feat/ticket?user=dora`, { method: 'POST', headers: { Origin: 'https://app.bedrock.pages.dev' } })
    assert.equal(webTicketRes.headers.get('Referrer-Policy'), 'no-referrer')
    const { ticket: webTicket } = (await webTicketRes.json()) as { ticket: string }

    const rawWsStatus = (upgradeValue: string, origin: string, path: string, extraHeaders: Record<string, string> = {}) =>
      new Promise<number>((resolve, reject) => {
        const r = httpRequest(
          {
            host: '127.0.0.1',
            port: PORT,
            path,
            headers: { Upgrade: upgradeValue, Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: origin, ...extraHeaders },
          },
          (res) => {
            res.resume()
            resolve(res.statusCode ?? 0)
          },
        )
        r.on('upgrade', (_res, sock) => {
          sock.destroy()
          resolve(101)
        })
        r.on('error', reject)
        r.end()
      })
    assert.equal(await rawWsStatus('websocket', 'https://evil.example', `/v/feat?ticket=${webTicket}`), 403)
    assert.equal(await rawWsStatus('WebSocket', 'https://evil.example', `/v/feat?ticket=${webTicket}`), 403)
    // Packaged Electron sends Origin: file:// + Authorization header — must upgrade cleanly (101) instead of 403
    assert.equal(await rawWsStatus('websocket', 'file://', '/v/feat?user=alice', { Authorization: 'Bearer tok' }), 101)

    // Live published .base and .canvas on /site/feat/ (turn off password first for clean GET verification)
    alice.meta.getMap('publish').set('password', '')
    const baseDoc = new Y.Doc()
    baseDoc.getText('text').insert(0, 'publish: true\nviews:\n  - type: table\n    name: Main\n')
    alice.client.addDoc('base-1', baseDoc)
    alice.files.set('base-1', { path: 'Board.base' })
    const canvasDoc = new Y.Doc()
    canvasDoc.getMap('nodes').set('c1', { id: 'c1', type: 'text', x: 0, y: 0, width: 200, height: 100, text: 'Canvas live card' })
    canvasDoc.getMap('properties').set('publish', true)
    alice.client.addDoc('canvas-1', canvasDoc)
    alice.files.set('canvas-1', { path: 'Diagram.canvas' })
    await sleep(600)

    const liveBase = await fetch(`${BASE}/site/feat/Board.base`)
    assert.equal(liveBase.status, 200)
    assert.equal(liveBase.headers.get('Referrer-Policy'), 'no-referrer')
    assert.match(liveBase.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/)
    assert.match(await liveBase.text(), /class="site-base"/)

    const liveCanvas = await fetch(`${BASE}/site/feat/Diagram.canvas`)
    assert.equal(liveCanvas.status, 200)
    assert.match(await liveCanvas.text(), /Canvas live card/)

    // --- Admin GitHub PAT & allowlist (/admin/github on :admin DO) ---
    assert.equal((await fetch(`${BASE}/admin/github?user=alice`)).status, 403)
    assert.equal((await fetch(`${BASE}/admin/github?user=alice`, { method: 'POST', body: '{}' })).status, 403)
    const ghSave = await fetch(`${BASE}/admin/github?user=alice&admin=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'github_pat_live_secret_1234', allowedRepos: 'team/game' }),
    })
    assert.equal(ghSave.status, 200)
    const ghGet = await fetch(`${BASE}/admin/github?user=alice&admin=1`)
    assert.equal(ghGet.status, 200)
    const ghRaw = await ghGet.text()
    assert.doesNotMatch(ghRaw, /github_pat_live_secret_1234/) // never leaks raw PAT back to client
    assert.deepEqual(JSON.parse(ghRaw), { hasToken: true, source: 'panel', allowedRepos: 'team/game', secretConfigured: false })
    // Update allowedRepos only, keeping stored token
    assert.equal(
      (await fetch(`${BASE}/admin/github?user=alice&admin=1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowedRepos: 'team/game, studio/*' }),
      })).status,
      200,
    )
    const ghGet2 = (await (await fetch(`${BASE}/admin/github?user=alice&admin=1`)).json()) as { hasToken: boolean; allowedRepos: string }
    assert.deepEqual({ hasToken: ghGet2.hasToken, allowedRepos: ghGet2.allowedRepos }, { hasToken: true, allowedRepos: 'team/game, studio/*' })
    assert.equal((await fetch(`${BASE}/admin/github?user=alice&admin=1`, { method: 'DELETE' })).status, 200)
    const ghGet3 = (await (await fetch(`${BASE}/admin/github?user=alice&admin=1`)).json()) as { hasToken: boolean; source: string }
    assert.equal(ghGet3.hasToken, false)
    assert.equal(ghGet3.source, 'none')

    // --- Deleting the whole vault from the server: admins only, wipes docs, history and R2 blobs ---
    assert.equal((await fetch(`${BASE}/v/feat?user=alice`, { method: 'DELETE' })).status, 403)
    let aliceTold = false
    alice.client.onDeleted = () => (aliceTold = true)
    assert.equal((await fetch(`${BASE}/v/feat?user=alice&admin=1`, { method: 'DELETE' })).status, 200)
    await until('open clients told the vault is gone', () => aliceTold && alice.client.status === 'offline')
    assert.equal((await fetch(`${BASE}/v/feat/blob/${sha(pic)}?user=alice`)).status, 404)
    assert.deepEqual(await history('meta:settings'), [])
    assert.notEqual((await fetch(`${BASE}/site/feat/Diagram.canvas`, { headers: { Cookie: 'nocache=1' } })).status, 200) // the cookie skips the edge cache

    // A device still holding the deleted copy is refused before anything is merged; a new vault of that name works.
    assert.ok(alice.files.size > 0)
    const stale = new Y.Doc()
    Y.applyUpdate(stale, Y.encodeStateAsUpdate(alice.meta))
    const old = new SyncClient(`ws://127.0.0.1:${PORT}/v/feat?user=alice`, stale)
    clients.push(old)
    let refused = false
    old.onDeleted = () => (refused = true)
    old.connect()
    await until('the old copy refused', () => refused)
    const fresh = connect('user=carol')
    await until('a new copy accepted', () => fresh.client.status === 'online')
    await sleep(500)
    assert.equal(fresh.files.size, 0)
    fresh.files.set('n1', { path: 'Fresh.md' })
    const again = connect('user=dave')
    await until('the new vault syncs', () => again.files.get('n1')?.path === 'Fresh.md')

    alice.client.stop()
  } finally {
    for (const c of clients) c.stop()
    await stopServer(server)
  }
})
